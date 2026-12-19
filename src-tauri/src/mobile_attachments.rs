//! Streaming chunked attachment receiver for paired mobile companions.
//!
//! Shared by both QUIC LAN (`mobile_access::handle`) and E2EE Relay
//! (`mobile_access::handle_forwarded`). Chunks are streamed directly to
//! owner-only temp files inside the app-private data directory; whole files
//! are never buffered in RAM, and file handles are closed after every write
//! so Windows never blocks renames or deletes.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// Matches the official mobile client's total raw payload ceiling (~18 MiB from
/// 24 MiB base64). `pickFiles` keeps its stricter 10 MiB per-file limit on the
/// phone, while pasted/re-encoded images can be 10–18 MiB on a single attachment.
pub const DEFAULT_MAX_FILE_BYTES: u64 = DEFAULT_MAX_TOTAL_MESSAGE_BYTES;
pub const DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE: usize = 10;
pub const DEFAULT_MAX_TOTAL_MESSAGE_BYTES: u64 = 18 * 1024 * 1024;
pub const DEFAULT_DESKTOP_MAX_EMBED_BYTES: u64 = 20 * 1024 * 1024;
pub const DEFAULT_MAX_CONCURRENT_UPLOADS_PER_DEVICE: usize = 4;
pub const DEFAULT_MAX_TOTAL_PENDING_BYTES: u64 = 64 * 1024 * 1024;
pub const DEFAULT_UPLOAD_TTL: Duration = Duration::from_secs(5 * 60);
pub const DEFAULT_COMMITTED_TTL: Duration = Duration::from_secs(30 * 60);
pub const DEFAULT_CHUNK_SIZE: u64 = 512 * 1024;
pub const MIN_CHUNK_SIZE: u64 = 64 * 1024;
pub const MAX_CHUNK_SIZE: u64 = 1024 * 1024;
pub const DEFAULT_MAX_IN_FLIGHT: u32 = 3;
const HASH_BUFFER_BYTES: usize = 64 * 1024;
const MAX_UPLOAD_ID_LEN: usize = 128;
const MAX_MIME_LEN: usize = 128;
const MAX_NAME_LEN: usize = 120;

#[derive(Clone, Debug)]
pub struct UploadConfig {
    pub max_file_bytes: u64,
    pub max_attachments_per_message: usize,
    pub max_total_message_bytes: u64,
    pub desktop_max_embed_bytes: u64,
    pub max_concurrent_uploads_per_device: usize,
    pub max_total_pending_bytes: u64,
    pub upload_ttl: Duration,
    pub committed_ttl: Duration,
    pub min_chunk_size: u64,
    pub max_chunk_size: u64,
    pub max_in_flight: u32,
}

impl Default for UploadConfig {
    fn default() -> Self {
        Self {
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
            max_attachments_per_message: DEFAULT_MAX_ATTACHMENTS_PER_MESSAGE,
            max_total_message_bytes: DEFAULT_MAX_TOTAL_MESSAGE_BYTES,
            desktop_max_embed_bytes: DEFAULT_DESKTOP_MAX_EMBED_BYTES,
            max_concurrent_uploads_per_device: DEFAULT_MAX_CONCURRENT_UPLOADS_PER_DEVICE,
            max_total_pending_bytes: DEFAULT_MAX_TOTAL_PENDING_BYTES,
            upload_ttl: DEFAULT_UPLOAD_TTL,
            committed_ttl: DEFAULT_COMMITTED_TTL,
            min_chunk_size: MIN_CHUNK_SIZE,
            max_chunk_size: MAX_CHUNK_SIZE,
            max_in_flight: DEFAULT_MAX_IN_FLIGHT,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttachmentError {
    pub code: &'static str,
    pub message: String,
}

impl AttachmentError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn to_wire_string(&self) -> String {
        format!("[{}] {}", self.code, self.message)
    }
}

impl From<AttachmentError> for String {
    fn from(err: AttachmentError) -> Self {
        err.to_wire_string()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeginAck {
    pub upload_id: String,
    pub accepted: bool,
    pub chunk_size: u64,
    pub chunk_count: u32,
    pub max_in_flight: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkAck {
    pub upload_id: String,
    pub index: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusResult {
    pub upload_id: String,
    pub received_indexes: Vec<u32>,
    pub chunk_size: u64,
    pub chunk_count: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub upload_id: String,
    pub attachment_id: String,
    pub verified: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbortResult {
    pub upload_id: String,
    pub aborted: bool,
}

#[derive(Debug)]
pub struct ConsumedAttachment {
    pub name: String,
    pub mime_type: String,
    pub size: u64,
    pub temp_path: PathBuf,
}

impl Drop for ConsumedAttachment {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.temp_path);
    }
}

struct ActiveUpload {
    owner_device_id: String,
    name: String,
    mime_type: String,
    total_bytes: u64,
    chunk_size: u64,
    chunk_count: u32,
    expected_sha256: Option<String>,
    temp_path: PathBuf,
    received: BTreeSet<u32>,
    last_activity: Instant,
}

struct CommittedAttachment {
    owner_device_id: String,
    name: String,
    mime_type: String,
    size: u64,
    temp_path: PathBuf,
    committed_at: Instant,
}

pub struct UploadManager {
    temp_dir: PathBuf,
    config: UploadConfig,
    active: HashMap<String, ActiveUpload>,
    committed: HashMap<String, CommittedAttachment>,
}

impl UploadManager {
    pub fn new(temp_dir: PathBuf, config: UploadConfig) -> Self {
        Self {
            temp_dir,
            config,
            active: HashMap::new(),
            committed: HashMap::new(),
        }
    }

    /// Removes stale temp files left behind by an earlier crash or exit.
    pub fn cleanup_stale_dir(temp_dir: &Path) {
        let Ok(entries) = fs::read_dir(temp_dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let _ = fs::remove_file(&path);
            }
        }
    }

    fn ensure_temp_dir(&self) -> Result<(), AttachmentError> {
        fs::create_dir_all(&self.temp_dir).map_err(|e| {
            AttachmentError::new("INTERNAL", format!("Cannot create temp dir: {e}"))
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.temp_dir, fs::Permissions::from_mode(0o700));
        }
        Ok(())
    }

    fn pending_bytes(&self) -> u64 {
        let active_bytes: u64 = self.active.values().map(|u| u.total_bytes).sum();
        let committed_bytes: u64 = self.committed.values().map(|c| c.size).sum();
        active_bytes.saturating_add(committed_bytes)
    }

    fn prune_expired_at(&mut self, now: Instant) {
        let upload_ttl = self.config.upload_ttl;
        let expired_active: Vec<String> = self
            .active
            .iter()
            .filter(|(_, upload)| now.saturating_duration_since(upload.last_activity) >= upload_ttl)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired_active {
            if let Some(upload) = self.active.remove(&id) {
                let _ = fs::remove_file(&upload.temp_path);
            }
        }

        let committed_ttl = self.config.committed_ttl;
        let expired_committed: Vec<String> = self
            .committed
            .iter()
            .filter(|(_, item)| now.saturating_duration_since(item.committed_at) >= committed_ttl)
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired_committed {
            if let Some(item) = self.committed.remove(&id) {
                let _ = fs::remove_file(&item.temp_path);
            }
        }
    }

    pub fn begin(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        raw_name: &str,
        raw_mime: &str,
        total_bytes: u64,
        requested_chunk_size: u64,
        requested_chunk_count: u32,
        sha256: Option<String>,
    ) -> Result<BeginAck, AttachmentError> {
        self.begin_at(
            owner_device_id,
            upload_id,
            raw_name,
            raw_mime,
            total_bytes,
            requested_chunk_size,
            requested_chunk_count,
            sha256,
            Instant::now(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn begin_at(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        raw_name: &str,
        raw_mime: &str,
        total_bytes: u64,
        requested_chunk_size: u64,
        _requested_chunk_count: u32,
        sha256: Option<String>,
        now: Instant,
    ) -> Result<BeginAck, AttachmentError> {
        self.prune_expired_at(now);
        validate_upload_id(upload_id)?;
        let owner = owner_device_id.trim();
        if owner.is_empty() || owner.len() > 128 {
            return Err(AttachmentError::new(
                "UNSUPPORTED",
                "Missing device identity.",
            ));
        }
        if total_bytes > self.config.max_file_bytes {
            return Err(AttachmentError::new(
                "TOO_LARGE",
                format!(
                    "File exceeds the {} MB limit.",
                    self.config.max_file_bytes / (1024 * 1024)
                ),
            ));
        }

        let name = sanitize_attachment_name(raw_name);
        let mime_type = sanitize_mime(raw_mime);
        let expected_sha256 = normalize_sha256(sha256)?;
        let chunk_size = if requested_chunk_size == 0 {
            DEFAULT_CHUNK_SIZE
        } else {
            requested_chunk_size
        }
        .clamp(self.config.min_chunk_size, self.config.max_chunk_size);
        let chunk_count = expected_chunk_count(total_bytes, chunk_size)?;

        // Idempotent retry of `begin` from the same paired device.
        if let Some(existing) = self.active.get_mut(upload_id) {
            if existing.owner_device_id != owner {
                return Err(AttachmentError::new("EXPIRED", "Upload ID is unavailable."));
            }
            if existing.total_bytes != total_bytes
                || existing.name != name
                || existing.mime_type != mime_type
                || existing.expected_sha256 != expected_sha256
            {
                return Err(AttachmentError::new(
                    "BAD_INDEX",
                    "Upload ID is already in use with different metadata.",
                ));
            }
            existing.last_activity = now;
            return Ok(BeginAck {
                upload_id: upload_id.to_string(),
                accepted: true,
                chunk_size: existing.chunk_size,
                chunk_count: existing.chunk_count,
                max_in_flight: self.config.max_in_flight,
            });
        }

        let device_uploads = self
            .active
            .values()
            .filter(|u| u.owner_device_id == owner)
            .count();
        if device_uploads >= self.config.max_concurrent_uploads_per_device {
            return Err(AttachmentError::new(
                "TOO_MANY_UPLOADS",
                "Too many uploads are already in progress. Wait for one to finish.",
            ));
        }

        if self.pending_bytes().saturating_add(total_bytes) > self.config.max_total_pending_bytes {
            return Err(AttachmentError::new(
                "QUOTA_EXCEEDED",
                "Desktop upload queue is full. Try again in a moment.",
            ));
        }

        self.ensure_temp_dir()?;
        let temp_path = self
            .temp_dir
            .join(format!("{}.part", uuid::Uuid::new_v4().simple()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        {
            let file = options.open(&temp_path).map_err(|e| {
                AttachmentError::new("INTERNAL", format!("Cannot create upload file: {e}"))
            })?;
            file.set_len(total_bytes).map_err(|e| {
                let _ = fs::remove_file(&temp_path);
                AttachmentError::new("INTERNAL", format!("Cannot allocate upload file: {e}"))
            })?;
            // Handle dropped here before returning.
        }

        self.active.insert(
            upload_id.to_string(),
            ActiveUpload {
                owner_device_id: owner.to_string(),
                name,
                mime_type,
                total_bytes,
                chunk_size,
                chunk_count,
                expected_sha256,
                temp_path,
                received: BTreeSet::new(),
                last_activity: now,
            },
        );

        Ok(BeginAck {
            upload_id: upload_id.to_string(),
            accepted: true,
            chunk_size,
            chunk_count,
            max_in_flight: self.config.max_in_flight,
        })
    }

    pub fn write_chunk(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        index: u32,
        data_base64: &str,
    ) -> Result<ChunkAck, AttachmentError> {
        self.write_chunk_at(
            owner_device_id,
            upload_id,
            index,
            data_base64,
            Instant::now(),
        )
    }

    pub fn write_chunk_at(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        index: u32,
        data_base64: &str,
        now: Instant,
    ) -> Result<ChunkAck, AttachmentError> {
        self.prune_expired_at(now);
        let upload = self
            .active
            .get_mut(upload_id)
            .filter(|u| u.owner_device_id == owner_device_id.trim())
            .ok_or_else(|| AttachmentError::new("EXPIRED", "Upload expired or was not found."))?;

        if index >= upload.chunk_count {
            return Err(AttachmentError::new(
                "BAD_INDEX",
                format!("Chunk index {index} is out of range."),
            ));
        }

        let expected_len = expected_chunk_len(upload.total_bytes, upload.chunk_size, index);
        let max_b64_len = expected_len.div_ceil(3) * 4;
        if data_base64.len() > max_b64_len {
            return Err(AttachmentError::new(
                "BAD_INDEX",
                "Chunk payload exceeds expected size.",
            ));
        }

        let bytes = BASE64
            .decode(data_base64.as_bytes())
            .map_err(|_| AttachmentError::new("BAD_INDEX", "Chunk payload is not valid base64."))?;
        if bytes.len() != expected_len {
            return Err(AttachmentError::new(
                "BAD_INDEX",
                format!(
                    "Chunk {index} size mismatch: expected {expected_len} bytes, got {}.",
                    bytes.len()
                ),
            ));
        }

        let offset = (index as u64)
            .checked_mul(upload.chunk_size)
            .ok_or_else(|| AttachmentError::new("BAD_INDEX", "Chunk offset overflow."))?;
        if offset.saturating_add(bytes.len() as u64) > upload.total_bytes {
            return Err(AttachmentError::new(
                "TOO_LARGE",
                "Chunk exceeds declared file size.",
            ));
        }

        if upload.received.contains(&index) {
            // Idempotent duplicate check: verify contents match existing bytes.
            let mut existing = vec![0u8; bytes.len()];
            {
                let mut file = File::open(&upload.temp_path).map_err(|e| {
                    AttachmentError::new("INTERNAL", format!("Cannot verify chunk: {e}"))
                })?;
                file.seek(SeekFrom::Start(offset)).map_err(|e| {
                    AttachmentError::new("INTERNAL", format!("Cannot seek chunk: {e}"))
                })?;
                file.read_exact(&mut existing).map_err(|e| {
                    AttachmentError::new("INTERNAL", format!("Cannot read chunk: {e}"))
                })?;
            }
            if existing != bytes {
                return Err(AttachmentError::new(
                    "BAD_INDEX",
                    "Duplicate chunk does not match previously uploaded bytes.",
                ));
            }
            upload.last_activity = now;
            return Ok(ChunkAck {
                upload_id: upload_id.to_string(),
                index,
            });
        }

        {
            let mut file = OpenOptions::new()
                .write(true)
                .open(&upload.temp_path)
                .map_err(|e| {
                    AttachmentError::new("INTERNAL", format!("Cannot open upload file: {e}"))
                })?;
            file.seek(SeekFrom::Start(offset)).map_err(|e| {
                AttachmentError::new("INTERNAL", format!("Cannot seek upload file: {e}"))
            })?;
            file.write_all(&bytes).map_err(|e| {
                AttachmentError::new("INTERNAL", format!("Cannot write upload chunk: {e}"))
            })?;
            // Handle dropped here immediately.
        }

        upload.received.insert(index);
        upload.last_activity = now;

        Ok(ChunkAck {
            upload_id: upload_id.to_string(),
            index,
        })
    }

    pub fn status(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
    ) -> Result<StatusResult, AttachmentError> {
        self.status_at(owner_device_id, upload_id, Instant::now())
    }

    pub fn status_at(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        now: Instant,
    ) -> Result<StatusResult, AttachmentError> {
        self.prune_expired_at(now);
        let upload = self
            .active
            .get_mut(upload_id)
            .filter(|u| u.owner_device_id == owner_device_id.trim())
            .ok_or_else(|| AttachmentError::new("EXPIRED", "Upload expired or was not found."))?;
        upload.last_activity = now;
        Ok(StatusResult {
            upload_id: upload_id.to_string(),
            received_indexes: upload.received.iter().copied().collect(),
            chunk_size: upload.chunk_size,
            chunk_count: upload.chunk_count,
        })
    }

    pub fn commit(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
    ) -> Result<CommitResult, AttachmentError> {
        self.commit_at(owner_device_id, upload_id, Instant::now())
    }

    pub fn commit_at(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
        now: Instant,
    ) -> Result<CommitResult, AttachmentError> {
        self.prune_expired_at(now);
        let owner = owner_device_id.trim();
        let Some(upload) = self.active.get(upload_id) else {
            return Err(AttachmentError::new(
                "EXPIRED",
                "Upload expired or was not found.",
            ));
        };
        if upload.owner_device_id != owner {
            return Err(AttachmentError::new(
                "EXPIRED",
                "Upload expired or was not found.",
            ));
        }

        let missing: Vec<u32> = (0..upload.chunk_count)
            .filter(|i| !upload.received.contains(i))
            .collect();
        if !missing.is_empty() {
            let preview: Vec<String> = missing.iter().take(16).map(|i| i.to_string()).collect();
            let suffix = if missing.len() > 16 { ", ..." } else { "" };
            return Err(AttachmentError::new(
                "INCOMPLETE",
                format!("Missing chunks: {}{}", preview.join(", "), suffix),
            ));
        }

        let meta_len = fs::metadata(&upload.temp_path)
            .map_err(|e| AttachmentError::new("INTERNAL", format!("Cannot stat upload file: {e}")))?
            .len();
        if meta_len != upload.total_bytes {
            if let Some(removed) = self.active.remove(upload_id) {
                let _ = fs::remove_file(&removed.temp_path);
            }
            return Err(AttachmentError::new(
                "INCOMPLETE",
                "Uploaded file size does not match declared size.",
            ));
        }

        // Remove active entry before finalizing; handles are already closed.
        let upload = self
            .active
            .remove(upload_id)
            .ok_or_else(|| AttachmentError::new("EXPIRED", "Upload expired or was not found."))?;

        let verified = if let Some(ref expected) = upload.expected_sha256 {
            let actual = sha256_file_streaming(&upload.temp_path)?;
            if !actual.eq_ignore_ascii_case(expected) {
                let _ = fs::remove_file(&upload.temp_path);
                return Err(AttachmentError::new(
                    "HASH_MISMATCH",
                    "Uploaded file checksum did not match.",
                ));
            }
            true
        } else {
            false
        };

        // 128-bit cryptographic random unguessable attachment ID.
        let attachment_id = uuid::Uuid::new_v4().simple().to_string();
        let committed_path = self.temp_dir.join(format!("{attachment_id}.bin"));
        fs::rename(&upload.temp_path, &committed_path).map_err(|e| {
            let _ = fs::remove_file(&upload.temp_path);
            AttachmentError::new("INTERNAL", format!("Cannot finalize upload file: {e}"))
        })?;

        self.committed.insert(
            attachment_id.clone(),
            CommittedAttachment {
                owner_device_id: upload.owner_device_id,
                name: upload.name,
                mime_type: upload.mime_type,
                size: upload.total_bytes,
                temp_path: committed_path,
                committed_at: now,
            },
        );

        Ok(CommitResult {
            upload_id: upload_id.to_string(),
            attachment_id,
            verified,
        })
    }

    pub fn abort(
        &mut self,
        owner_device_id: &str,
        upload_id: &str,
    ) -> Result<AbortResult, AttachmentError> {
        self.prune_expired_at(Instant::now());
        let owner = owner_device_id.trim();
        let matches = self
            .active
            .get(upload_id)
            .is_some_and(|u| u.owner_device_id == owner);
        if matches {
            if let Some(removed) = self.active.remove(upload_id) {
                let _ = fs::remove_file(&removed.temp_path);
            }
            return Ok(AbortResult {
                upload_id: upload_id.to_string(),
                aborted: true,
            });
        }
        Ok(AbortResult {
            upload_id: upload_id.to_string(),
            aborted: false,
        })
    }

    /// Validates, binds to `owner_device_id`, and atomically consumes a single-use
    /// list of committed `attachment_ids`. Returned `ConsumedAttachment` values
    /// delete their temp files automatically on drop (whether staging succeeds or fails).
    pub fn consume_committed(
        &mut self,
        owner_device_id: &str,
        attachment_ids: &[String],
    ) -> Result<Vec<ConsumedAttachment>, AttachmentError> {
        self.consume_committed_at(owner_device_id, attachment_ids, Instant::now())
    }

    pub fn consume_committed_at(
        &mut self,
        owner_device_id: &str,
        attachment_ids: &[String],
        now: Instant,
    ) -> Result<Vec<ConsumedAttachment>, AttachmentError> {
        self.prune_expired_at(now);
        if attachment_ids.is_empty() {
            return Ok(Vec::new());
        }
        if attachment_ids.len() > self.config.max_attachments_per_message {
            return Err(AttachmentError::new(
                "TOO_LARGE",
                format!(
                    "Attach up to {} files per message.",
                    self.config.max_attachments_per_message
                ),
            ));
        }

        let owner = owner_device_id.trim();
        let mut seen = BTreeSet::new();
        let mut total_bytes: u64 = 0;

        // Validate everything before removing anything from `committed`.
        for id in attachment_ids {
            if !seen.insert(id.as_str()) {
                return Err(AttachmentError::new(
                    "BAD_INDEX",
                    "Duplicate attachment ID in request.",
                ));
            }
            let item = self
                .committed
                .get(id)
                .filter(|c| c.owner_device_id == owner)
                .ok_or_else(|| {
                    AttachmentError::new("EXPIRED", "Attachment expired or was not found.")
                })?;
            if item.size > self.config.max_file_bytes
                || item.size > self.config.desktop_max_embed_bytes
            {
                return Err(AttachmentError::new(
                    "TOO_LARGE",
                    format!(
                        "Attachment exceeds the {} MB limit.",
                        self.config.max_file_bytes / (1024 * 1024)
                    ),
                ));
            }
            total_bytes = total_bytes.saturating_add(item.size);
        }

        if total_bytes > self.config.max_total_message_bytes {
            return Err(AttachmentError::new(
                "TOO_LARGE",
                format!(
                    "Attachments exceed the {} MB total message limit.",
                    self.config.max_total_message_bytes / (1024 * 1024)
                ),
            ));
        }

        let mut consumed = Vec::with_capacity(attachment_ids.len());
        for id in attachment_ids {
            if let Some(item) = self.committed.remove(id) {
                consumed.push(ConsumedAttachment {
                    name: item.name,
                    mime_type: item.mime_type,
                    size: item.size,
                    temp_path: item.temp_path,
                });
            }
        }
        Ok(consumed)
    }
}

fn validate_upload_id(upload_id: &str) -> Result<(), AttachmentError> {
    let valid = !upload_id.is_empty()
        && upload_id.len() <= MAX_UPLOAD_ID_LEN
        && upload_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !valid {
        return Err(AttachmentError::new("BAD_INDEX", "Invalid upload ID."));
    }
    Ok(())
}

pub fn sanitize_attachment_name(raw_name: &str) -> String {
    // Strip both POSIX and Windows separators regardless of host OS.
    let leaf = raw_name.rsplit(['/', '\\']).next().unwrap_or("attachment");
    let cleaned: String = leaf
        .chars()
        .filter(|ch| !ch.is_control())
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_' || ch == ' ' {
                ch
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim_matches('-').trim();
    if trimmed.is_empty() || trimmed == ".." {
        "attachment".to_string()
    } else {
        trimmed.chars().take(MAX_NAME_LEN).collect()
    }
}

fn sanitize_mime(raw_mime: &str) -> String {
    let trimmed = raw_mime.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_MIME_LEN {
        return "application/octet-stream".to_string();
    }
    if trimmed.chars().any(|ch| ch.is_control()) {
        return "application/octet-stream".to_string();
    }
    trimmed.to_string()
}

fn normalize_sha256(sha256: Option<String>) -> Result<Option<String>, AttachmentError> {
    let Some(raw) = sha256 else {
        return Ok(None);
    };
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AttachmentError::new(
            "BAD_INDEX",
            "SHA-256 digest must be 64 hex characters.",
        ));
    }
    Ok(Some(trimmed))
}

fn expected_chunk_count(total_bytes: u64, chunk_size: u64) -> Result<u32, AttachmentError> {
    if total_bytes == 0 {
        return Ok(0);
    }
    let count = total_bytes.div_ceil(chunk_size);
    u32::try_from(count).map_err(|_| AttachmentError::new("TOO_LARGE", "Too many chunks."))
}

fn expected_chunk_len(total_bytes: u64, chunk_size: u64, index: u32) -> usize {
    let start = (index as u64).saturating_mul(chunk_size);
    total_bytes.saturating_sub(start).min(chunk_size) as usize
}

fn sha256_file_streaming(path: &Path) -> Result<String, AttachmentError> {
    let file = File::open(path).map_err(|e| {
        AttachmentError::new("INTERNAL", format!("Cannot open file for hashing: {e}"))
    })?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; HASH_BUFFER_BYTES];
    loop {
        let read = reader.read(&mut buf).map_err(|e| {
            AttachmentError::new("INTERNAL", format!("Cannot read file for hashing: {e}"))
        })?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sha256_hex(bytes: &[u8]) -> String {
        let digest = Sha256::digest(bytes);
        digest.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn make_manager(config: UploadConfig) -> (tempfile::TempDir, UploadManager) {
        let dir = tempfile::tempdir().unwrap();
        let mgr = UploadManager::new(dir.path().to_path_buf(), config);
        (dir, mgr)
    }

    fn upload_bytes_with_order(
        mgr: &mut UploadManager,
        device: &str,
        upload_id: &str,
        data: &[u8],
        chunk_size: u64,
        sha256: Option<String>,
        order: &[usize],
    ) -> CommitResult {
        let ack = mgr
            .begin(
                device,
                upload_id,
                "report.pdf",
                "application/pdf",
                data.len() as u64,
                chunk_size,
                0,
                sha256,
            )
            .unwrap();
        for &idx in order {
            let start = idx * ack.chunk_size as usize;
            let end = (start + ack.chunk_size as usize).min(data.len());
            let b64 = BASE64.encode(&data[start..end]);
            mgr.write_chunk(device, upload_id, idx as u32, &b64)
                .unwrap();
        }
        mgr.commit(device, upload_id).unwrap()
    }

    #[test]
    fn supports_in_order_and_out_of_order_chunks_with_sha256() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            min_chunk_size: 4,
            ..Default::default()
        });
        let data = b"hello-world-chunked-upload-data";
        let hash = sha256_hex(data);

        let res1 = upload_bytes_with_order(
            &mut mgr,
            "dev-1",
            "up-in-order",
            data,
            8,
            Some(hash.clone()),
            &[0, 1, 2, 3],
        );
        assert!(res1.verified);
        assert_eq!(res1.attachment_id.len(), 32);

        let res2 = upload_bytes_with_order(
            &mut mgr,
            "dev-1",
            "up-out-of-order",
            data,
            8,
            Some(hash),
            &[3, 1, 0, 2],
        );
        assert!(res2.verified);

        let consumed = mgr
            .consume_committed("dev-1", &[res1.attachment_id, res2.attachment_id])
            .unwrap();
        assert_eq!(consumed.len(), 2);
        let paths: Vec<PathBuf> = consumed.iter().map(|c| c.temp_path.clone()).collect();
        assert_eq!(fs::read(&paths[0]).unwrap(), data);
        assert_eq!(fs::read(&paths[1]).unwrap(), data);
        drop(consumed);
        // Temp files must be deleted after drop/consume.
        assert!(!paths[0].exists());
        assert!(!paths[1].exists());
    }

    #[test]
    fn handles_duplicate_chunks_idempotently_and_rejects_mismatched_duplicate() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            min_chunk_size: 4,
            ..Default::default()
        });
        let data = b"abcdefgh";
        mgr.begin(
            "dev-1",
            "up-dup",
            "a.bin",
            "application/octet-stream",
            8,
            4,
            2,
            None,
        )
        .unwrap();
        let c0 = BASE64.encode(&data[..4]);
        mgr.write_chunk("dev-1", "up-dup", 0, &c0).unwrap();
        mgr.write_chunk("dev-1", "up-dup", 0, &c0).unwrap();
        let bad = mgr.write_chunk("dev-1", "up-dup", 0, &BASE64.encode(b"XXXX"));
        assert_eq!(bad.unwrap_err().code, "BAD_INDEX");
    }

    #[test]
    fn reports_incomplete_missing_chunks_and_supports_resume_via_status() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            min_chunk_size: 4,
            ..Default::default()
        });
        let data = b"0123456789ab";
        mgr.begin("dev-1", "up-resume", "a.txt", "text/plain", 12, 4, 3, None)
            .unwrap();
        mgr.write_chunk("dev-1", "up-resume", 0, &BASE64.encode(&data[0..4]))
            .unwrap();
        mgr.write_chunk("dev-1", "up-resume", 2, &BASE64.encode(&data[8..12]))
            .unwrap();

        let status = mgr.status("dev-1", "up-resume").unwrap();
        assert_eq!(status.received_indexes, vec![0, 2]);

        let err = mgr.commit("dev-1", "up-resume").unwrap_err();
        assert_eq!(err.code, "INCOMPLETE");
        assert!(err.message.contains('1'));

        mgr.write_chunk("dev-1", "up-resume", 1, &BASE64.encode(&data[4..8]))
            .unwrap();
        let committed = mgr.commit("dev-1", "up-resume").unwrap();
        assert!(!committed.verified);
    }

    #[test]
    fn rejects_bad_index_oversize_hash_mismatch_and_cleans_up() {
        let (dir, mut mgr) = make_manager(UploadConfig {
            max_file_bytes: 16,
            min_chunk_size: 4,
            ..Default::default()
        });

        let oversize = mgr.begin("dev-1", "up-big", "big.bin", "", 17, 4, 5, None);
        assert_eq!(oversize.unwrap_err().code, "TOO_LARGE");

        mgr.begin(
            "dev-1",
            "up-bad",
            "f.bin",
            "",
            8,
            4,
            2,
            Some("0".repeat(64)),
        )
        .unwrap();
        assert_eq!(
            mgr.write_chunk("dev-1", "up-bad", 2, &BASE64.encode(b"abcd"))
                .unwrap_err()
                .code,
            "BAD_INDEX"
        );
        mgr.write_chunk("dev-1", "up-bad", 0, &BASE64.encode(b"abcd"))
            .unwrap();
        mgr.write_chunk("dev-1", "up-bad", 1, &BASE64.encode(b"efgh"))
            .unwrap();
        assert_eq!(
            mgr.commit("dev-1", "up-bad").unwrap_err().code,
            "HASH_MISMATCH"
        );
        // Temp file deleted on hash mismatch.
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn enforces_device_binding_single_use_and_abort() {
        let (dir, mut mgr) = make_manager(UploadConfig {
            min_chunk_size: 4,
            ..Default::default()
        });
        let data = b"secret!!";
        let committed = upload_bytes_with_order(&mut mgr, "dev-A", "up-1", data, 4, None, &[0, 1]);

        // Different paired device cannot consume another device's attachment.
        assert_eq!(
            mgr.consume_committed("dev-B", &[committed.attachment_id.clone()])
                .unwrap_err()
                .code,
            "EXPIRED"
        );

        // Owning device consumes once; second consume fails.
        let consumed = mgr
            .consume_committed("dev-A", &[committed.attachment_id.clone()])
            .unwrap();
        drop(consumed);
        assert_eq!(
            mgr.consume_committed("dev-A", &[committed.attachment_id])
                .unwrap_err()
                .code,
            "EXPIRED"
        );

        // Abort deletes temp file immediately.
        mgr.begin("dev-A", "up-abort", "x.bin", "", 8, 4, 2, None)
            .unwrap();
        assert!(mgr.abort("dev-A", "up-abort").unwrap().aborted);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn enforces_pending_quota_including_committed_files_and_ttl_expiry() {
        let (dir, mut mgr) = make_manager(UploadConfig {
            max_file_bytes: 16,
            max_total_pending_bytes: 20,
            min_chunk_size: 4,
            upload_ttl: Duration::from_secs(10),
            committed_ttl: Duration::from_secs(30),
            ..Default::default()
        });
        let t0 = Instant::now();
        mgr.begin_at("dev-1", "up-1", "a.bin", "", 12, 4, 3, None, t0)
            .unwrap();
        for idx in 0..3 {
            mgr.write_chunk_at("dev-1", "up-1", idx, &BASE64.encode(b"abcd"), t0)
                .unwrap();
        }
        mgr.commit_at("dev-1", "up-1", t0).unwrap();

        // 12 committed + 12 new > 20 pending cap -> QUOTA_EXCEEDED
        assert_eq!(
            mgr.begin_at("dev-1", "up-2", "b.bin", "", 12, 4, 3, None, t0)
                .unwrap_err()
                .code,
            "QUOTA_EXCEEDED"
        );

        // Active upload expires after upload_ttl
        mgr.begin_at("dev-1", "up-active", "c.bin", "", 4, 4, 1, None, t0)
            .unwrap();
        assert_eq!(
            mgr.status_at("dev-1", "up-active", t0 + Duration::from_secs(11))
                .unwrap_err()
                .code,
            "EXPIRED"
        );

        // Committed file expires after committed_ttl and quota frees up
        mgr.begin_at(
            "dev-1",
            "up-3",
            "d.bin",
            "",
            12,
            4,
            3,
            None,
            t0 + Duration::from_secs(31),
        )
        .unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn enforces_concurrent_upload_limit_and_sanitizes_names() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            max_concurrent_uploads_per_device: 2,
            min_chunk_size: 4,
            ..Default::default()
        });
        mgr.begin("dev-1", "u1", "a", "", 4, 4, 1, None).unwrap();
        mgr.begin("dev-1", "u2", "b", "", 4, 4, 1, None).unwrap();
        assert_eq!(
            mgr.begin("dev-1", "u3", "c", "", 4, 4, 1, None)
                .unwrap_err()
                .code,
            "TOO_MANY_UPLOADS"
        );

        assert_eq!(sanitize_attachment_name("../../etc/passwd"), "passwd");
        assert_eq!(
            sanitize_attachment_name(r"C:\Windows\System32\cmd.exe"),
            "cmd.exe"
        );
        assert_eq!(sanitize_attachment_name("..."), "attachment");
        assert_eq!(sanitize_attachment_name("a\x00b/c.pdf"), "c.pdf");
    }

    #[test]
    fn supports_zero_byte_upload_and_stale_dir_cleanup() {
        let (dir, mut mgr) = make_manager(UploadConfig::default());
        let stale = dir.path().join("leftover.part");
        fs::write(&stale, b"stale").unwrap();
        UploadManager::cleanup_stale_dir(dir.path());
        assert!(!stale.exists());

        let ack = mgr
            .begin(
                "dev-1",
                "up-empty",
                "empty.txt",
                "text/plain",
                0,
                512,
                0,
                None,
            )
            .unwrap();
        assert_eq!(ack.chunk_count, 0);
        let committed = mgr.commit("dev-1", "up-empty").unwrap();
        let consumed = mgr
            .consume_committed("dev-1", &[committed.attachment_id])
            .unwrap();
        assert_eq!(fs::read(&consumed[0].temp_path).unwrap().len(), 0);
    }

    #[test]
    fn allows_same_device_resume_across_transports_and_enforces_message_total_cap() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            max_file_bytes: 10 * 1024 * 1024,
            max_total_message_bytes: 12,
            min_chunk_size: 4,
            ..Default::default()
        });
        // Simulated QUIC begin + chunk 0, then Relay status + chunk 1 + commit using same device ID.
        mgr.begin(
            "paired-dev-1",
            "up-x",
            "doc.pdf",
            "application/pdf",
            8,
            4,
            2,
            None,
        )
        .unwrap();
        mgr.write_chunk("paired-dev-1", "up-x", 0, &BASE64.encode(b"1234"))
            .unwrap();
        let status = mgr.status("paired-dev-1", "up-x").unwrap();
        assert_eq!(status.received_indexes, vec![0]);
        mgr.write_chunk("paired-dev-1", "up-x", 1, &BASE64.encode(b"5678"))
            .unwrap();
        let c1 = mgr.commit("paired-dev-1", "up-x").unwrap();
        let c2 = upload_bytes_with_order(
            &mut mgr,
            "paired-dev-1",
            "up-y",
            b"abcdefgh",
            4,
            None,
            &[0, 1],
        );

        // 8 + 8 = 16 > 12 max_total_message_bytes -> rejected without consuming!
        assert_eq!(
            mgr.consume_committed("paired-dev-1", &[c1.attachment_id, c2.attachment_id])
                .unwrap_err()
                .code,
            "TOO_LARGE"
        );
    }

    #[test]
    fn streams_8mib_pdf_with_every_chunk_frame_under_2mib_relay_cap() {
        const RELAY_CAP: usize = 2 * 1024 * 1024;
        const CHUNK_SIZE: usize = (512 * 1024 / 3) * 3; // 524,286 B (mult of 3)
        let (dir, mut mgr) = make_manager(UploadConfig::default());
        let total = 8 * 1024 * 1024;
        let data: Vec<u8> = (0..total).map(|i| (i % 251) as u8).collect();
        let expected_hash = sha256_hex(&data);

        let ack = mgr
            .begin(
                "dev-relay",
                "up-8mib",
                "big.pdf",
                "application/pdf",
                total as u64,
                CHUNK_SIZE as u64,
                0,
                Some(expected_hash),
            )
            .unwrap();
        assert_eq!(ack.chunk_size, CHUNK_SIZE as u64);

        for idx in 0..ack.chunk_count {
            let start = idx as usize * CHUNK_SIZE;
            let end = (start + CHUNK_SIZE).min(total);
            let b64 = BASE64.encode(&data[start..end]);
            // Double-base64 envelope frame upper bound: JSON wrapper + base64(AES-GCM(plaintext + 16))
            let rpc_json = format!(
                r#"{{"jsonrpc":"2.0","id":"req-{idx}","method":"attachments.chunk","params":{{"uploadId":"up-8mib","index":{idx},"dataBase64":"{b64}"}}}}"#
            );
            let ciphertext_b64_len = (rpc_json.len() + 16).div_ceil(3) * 4;
            let estimated_wire_frame = ciphertext_b64_len + 260;
            assert!(
                estimated_wire_frame <= RELAY_CAP,
                "chunk {idx} wire frame {estimated_wire_frame} exceeded 2 MiB relay cap"
            );
            mgr.write_chunk("dev-relay", "up-8mib", idx, &b64).unwrap();
        }

        let committed = mgr.commit("dev-relay", "up-8mib").unwrap();
        assert!(committed.verified);
        let consumed = mgr
            .consume_committed("dev-relay", &[committed.attachment_id])
            .unwrap();
        let staged_path =
            crate::fs::stage_attachment_from_file_sync(&consumed[0].name, &consumed[0].temp_path)
                .unwrap();
        let staged_bytes = fs::read(&staged_path).unwrap();
        assert_eq!(staged_bytes.len(), total);
        assert_eq!(sha256_hex(&staged_bytes), sha256_hex(&data));
        let _ = fs::remove_file(&staged_path);
        drop(consumed);
        // Temp dir must be completely empty after consume/drop.
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn allows_single_file_up_to_18mib_total_cap_and_rejects_over_18mib() {
        let (dir, mut mgr) = make_manager(UploadConfig::default());
        const CHUNK_SIZE: usize = (512 * 1024 / 3) * 3;
        let twelve_mib = 12 * 1024 * 1024;
        let data = vec![0xab_u8; twelve_mib];

        let ack = mgr
            .begin(
                "dev-1",
                "up-12mib",
                "pasted.jpg",
                "image/jpeg",
                twelve_mib as u64,
                CHUNK_SIZE as u64,
                0,
                None,
            )
            .unwrap();
        for idx in 0..ack.chunk_count {
            let start = idx as usize * CHUNK_SIZE;
            let end = (start + CHUNK_SIZE).min(twelve_mib);
            mgr.write_chunk("dev-1", "up-12mib", idx, &BASE64.encode(&data[start..end]))
                .unwrap();
        }
        let committed = mgr.commit("dev-1", "up-12mib").unwrap();
        let consumed = mgr
            .consume_committed("dev-1", &[committed.attachment_id])
            .unwrap();
        assert_eq!(consumed[0].size, twelve_mib as u64);
        drop(consumed);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);

        let over = mgr.begin(
            "dev-1",
            "up-over-18mib",
            "too-big.jpg",
            "image/jpeg",
            DEFAULT_MAX_TOTAL_MESSAGE_BYTES + 1,
            CHUNK_SIZE as u64,
            0,
            None,
        );
        assert_eq!(over.unwrap_err().code, "TOO_LARGE");
    }

    #[test]
    fn isolates_uploads_and_single_use_attachments_between_devices_on_quic_and_relay() {
        let (_dir, mut mgr) = make_manager(UploadConfig {
            min_chunk_size: 4,
            ..Default::default()
        });
        for (owner, attacker, label) in [
            ("device-quic-A", "device-quic-B", "quic"),
            ("device-relay-A", "device-relay-B", "relay"),
        ] {
            let up_id = format!("up-authz-{label}");
            mgr.begin(
                owner,
                &up_id,
                "secret.bin",
                "application/octet-stream",
                8,
                4,
                2,
                None,
            )
            .unwrap();
            mgr.write_chunk(owner, &up_id, 0, &BASE64.encode(b"abcd"))
                .unwrap();

            // Attacker device cannot inspect, mutate, commit, or abort owner's active upload.
            assert_eq!(mgr.status(attacker, &up_id).unwrap_err().code, "EXPIRED");
            assert_eq!(
                mgr.write_chunk(attacker, &up_id, 1, &BASE64.encode(b"efgh"))
                    .unwrap_err()
                    .code,
                "EXPIRED"
            );
            assert_eq!(mgr.commit(attacker, &up_id).unwrap_err().code, "EXPIRED");
            assert!(!mgr.abort(attacker, &up_id).unwrap().aborted);

            // Owner completes upload and commits.
            mgr.write_chunk(owner, &up_id, 1, &BASE64.encode(b"efgh"))
                .unwrap();
            let committed = mgr.commit(owner, &up_id).unwrap();

            // Attacker cannot consume owner's committed attachmentId.
            assert_eq!(
                mgr.consume_committed(attacker, &[committed.attachment_id.clone()])
                    .unwrap_err()
                    .code,
                "EXPIRED"
            );

            // Owner consumes once; second consume must fail (single-use).
            let first = mgr
                .consume_committed(owner, &[committed.attachment_id.clone()])
                .unwrap();
            assert_eq!(first.len(), 1);
            drop(first);
            assert_eq!(
                mgr.consume_committed(owner, &[committed.attachment_id])
                    .unwrap_err()
                    .code,
                "EXPIRED"
            );
        }
    }
}
