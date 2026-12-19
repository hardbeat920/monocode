//! Resolution, classification, fast dimension probing, and safe bounded
//! decoding for inline chat media (images, SVGs, videos, and HTML files).
//!
//! All resolution helpers are pure (zero filesystem I/O) so markdown parsing
//! and rendering never touch disk on the UI thread. Loading and probing
//! helpers are designed to run on background executors.
use crate::files::{document, remote};
use crate::scm::expand_home;
use base64::Engine;
use image::{AnimationDecoder, ImageReader};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

pub const MAX_INLINE_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_INLINE_SVG_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_INLINE_HTML_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_DATA_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_REMOTE_MEDIA_BYTES: usize = 10 * 1024 * 1024;

/// Display-matched Retina decode caps for inline chat cards.
/// Full originals still load on demand in the image lightbox.
pub const INLINE_RETINA_2X_SIDE: u32 = 1600;
pub const INLINE_RETINA_3X_SIDE: u32 = 1920;

/// Per-frame and aggregate bounds for animated GIF / WebP inline cards.
pub const MAX_ANIMATED_SIDE: u32 = 800;
pub const MAX_ANIMATED_FRAMES: usize = 120;
pub const MAX_ANIMATED_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MediaKind {
    Image,
    Svg,
    Video,
    Html,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum MediaSource {
    LocalPath(PathBuf),
    RemotePath(String),
    DataImage { mime: String, data: String },
}

impl MediaSource {
    /// Stable canonical string key for cache lookups and deduplication.
    pub fn canonical_key(&self) -> String {
        match self {
            Self::LocalPath(path) => format!("local:{}", path.to_string_lossy()),
            Self::RemotePath(path) => format!("remote:{path}"),
            Self::DataImage { mime, data } => {
                use sha2::{Digest, Sha256};
                let mut hasher = Sha256::new();
                hasher.update(mime.as_bytes());
                hasher.update(b":");
                hasher.update(data.as_bytes());
                let digest = hasher.finalize();
                format!("data:{mime}:{digest:x}")
            }
        }
    }

    pub fn local_path(&self) -> Option<&Path> {
        match self {
            Self::LocalPath(path) => Some(path.as_path()),
            _ => None,
        }
    }

    pub fn openable_path(&self) -> Option<String> {
        match self {
            Self::LocalPath(path) => Some(path.to_string_lossy().into_owned()),
            Self::RemotePath(path) => Some(path.clone()),
            Self::DataImage { .. } => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedMedia {
    pub kind: MediaKind,
    pub source: MediaSource,
    pub display_name: String,
}

/// File version metadata used to invalidate cached renders when an agent
/// overwrites a file in place.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FileVersion {
    pub size: u64,
    pub modified_ns: Option<i128>,
}

impl FileVersion {
    fn from_metadata(meta: &std::fs::Metadata) -> Self {
        let modified_ns = meta.modified().ok().and_then(|time| {
            time.duration_since(UNIX_EPOCH)
                .ok()
                .map(|d| d.as_nanos() as i128)
        });
        Self {
            size: meta.len(),
            modified_ns,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaProbe {
    pub dimensions: Option<(u32, u32)>,
    pub version: Option<FileVersion>,
}

pub struct DecodedFrame {
    /// BGRA pixel buffer sized for GPUI Metal sprites.
    pub bgra: image::RgbaImage,
    pub delay_ms: u32,
}

pub struct DecodedImage {
    pub frames: Vec<DecodedFrame>,
    pub natural_width: u32,
    pub natural_height: u32,
    pub format: &'static str,
    pub original_bytes: usize,
    pub version: Option<FileVersion>,
    pub truncated_animation: bool,
}

#[derive(Clone, Debug)]
pub struct LoadedSvg {
    pub bytes: Vec<u8>,
    pub original_bytes: usize,
    pub version: Option<FileVersion>,
}

#[derive(Clone, Debug)]
pub struct LoadedHtml {
    pub html: String,
    pub title: Option<String>,
    pub has_relative_assets: bool,
    pub original_bytes: usize,
    pub version: Option<FileVersion>,
}

#[derive(Debug)]
pub struct LoadedVideo {
    pub local_path: PathBuf,
    pub size: u64,
    pub version: Option<FileVersion>,
    pub temp: Option<Arc<document::TemporaryMedia>>,
}

/// System-prompt rule so agents embed media they produce without being asked.
/// Mirrors what `resolve_markdown_media` accepts: local paths, not http(s).
pub const AGENT_INSTRUCTIONS: &str = "### Inline media\n\nMonocode renders images, SVGs, videos and HTML files inline in the chat. Whenever you create, edit, download or screenshot one of these files, or the user asks to see one, show it directly in your chat reply on its own line as `![short description](/absolute/path/to/file.png)` without waiting to be asked. This applies to HTML files too. A plain `[name](path)` link inside a sentence does not render, so always add the `![...]` line. Never put images or screenshots into a separate markdown file, artifact, or walkthrough document and link to it instead of embedding each `![...]` directly in your reply (this overrides any default artifact or carousel instructions for visual previews). Use absolute local paths and wrap paths containing spaces in `<...>`. http(s) URLs do not render inline. Do not open the file in an external viewer or browser to show it. When capturing screenshots for visual verification, downscale to <=900px width (JPEG when opaque) and cap autonomous edit-capture loops to 3 passes before summarizing.";

/// Fast, pure check used by the markdown parser to decide whether a markdown
/// image or standalone link destination should become `Block::Media`.
/// Performs zero filesystem I/O.
pub fn is_inline_media_dest(dest_url: &str) -> bool {
    resolve_markdown_media(dest_url, Some("/")).is_some()
}

/// Resolve a markdown image or standalone media link destination into a
/// renderable inline media target without touching the filesystem.
///
/// Explicitly ignores `visual:*` (handled by native QuickJS visuals),
/// `http://`/`https://` remote URLs, and unknown URI schemes.
pub fn resolve_markdown_media(dest_url: &str, base_dir: Option<&str>) -> Option<ResolvedMedia> {
    let raw = strip_angle_brackets(dest_url.trim());
    if raw.is_empty() {
        return None;
    }

    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("visual:")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || lower.starts_with("javascript:")
        || raw.starts_with('#')
    {
        return None;
    }

    if lower.starts_with("data:") {
        return resolve_data_image(raw);
    }

    if lower.starts_with("file://") {
        let local_path = parse_file_url(raw)?;
        let kind = classify_path(&local_path)?;
        let display_name = leaf_display_name(&local_path);
        return Some(ResolvedMedia {
            kind,
            source: MediaSource::LocalPath(local_path),
            display_name,
        });
    }

    if lower.starts_with("remote://") {
        let cleaned = strip_query_and_fragment(raw);
        let kind = classify_path(Path::new(cleaned))?;
        let display_name = leaf_display_name(Path::new(cleaned));
        return Some(ResolvedMedia {
            kind,
            source: MediaSource::RemotePath(cleaned.to_owned()),
            display_name,
        });
    }

    // Reject arbitrary non-file URI schemes (e.g., `ftp://`, `tel:`, `monocode:`),
    // while keeping Windows drive paths like `C:\...` or `C:/...`.
    if has_uri_scheme(raw) {
        return None;
    }

    let cleaned = strip_query_and_fragment(raw);
    let kind = classify_path(Path::new(cleaned))?;

    let resolved = if let Some(base) = base_dir.filter(|b| !b.is_empty()) {
        document::resolve_path(Path::new(cleaned), Path::new(base))
    } else {
        let candidate = expand_home(Path::new(cleaned));
        if !candidate.is_absolute() {
            return None;
        }
        clean_path(&candidate)
    };

    let display_name = leaf_display_name(&resolved);
    let source = if remote::is_remote(&resolved) {
        MediaSource::RemotePath(resolved.to_string_lossy().into_owned())
    } else {
        MediaSource::LocalPath(resolved)
    };

    Some(ResolvedMedia {
        kind,
        source,
        display_name,
    })
}

fn strip_angle_brackets(input: &str) -> &str {
    input
        .strip_prefix('<')
        .and_then(|s| s.strip_suffix('>'))
        .map(str::trim)
        .unwrap_or(input)
}

fn has_uri_scheme(input: &str) -> bool {
    let bytes = input.as_bytes();
    // Allow Windows drive letters like `C:\foo` or `C:/foo`.
    if bytes.len() >= 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes.get(2), Some(b'/' | b'\\'))
    {
        return false;
    }
    let Some(colon) = input.find(':') else {
        return false;
    };
    if colon == 0 {
        return false;
    }
    let prefix = &input[..colon];
    if prefix.contains('/') || prefix.contains('\\') || prefix.contains(' ') {
        return false;
    }
    prefix
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

fn strip_query_and_fragment(input: &str) -> &str {
    if classify_path(Path::new(input)).is_some() {
        return input;
    }
    let base = input.split(['?', '#']).next().unwrap_or(input);
    if classify_path(Path::new(base)).is_some() {
        base
    } else {
        input
    }
}

fn resolve_data_image(raw: &str) -> Option<ResolvedMedia> {
    let rest = &raw[5..]; // after "data:"
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next()?.trim().to_ascii_lowercase();
    if !mime.starts_with("image/") {
        return None;
    }
    let is_base64 = parts.any(|p| p.trim().eq_ignore_ascii_case("base64"));

    let (kind, ext) = match mime.as_str() {
        "image/png" => (MediaKind::Image, "png"),
        "image/jpeg" | "image/jpg" => (MediaKind::Image, "jpg"),
        "image/webp" => (MediaKind::Image, "webp"),
        "image/gif" => (MediaKind::Image, "gif"),
        "image/bmp" => (MediaKind::Image, "bmp"),
        "image/x-icon" | "image/vnd.microsoft.icon" => (MediaKind::Image, "ico"),
        "image/avif" => (MediaKind::Image, "avif"),
        "image/tiff" => (MediaKind::Image, "tiff"),
        "image/svg+xml" => (MediaKind::Svg, "svg"),
        _ => return None,
    };

    if kind == MediaKind::Image && !is_base64 {
        return None;
    }

    let max_encoded_len = if is_base64 {
        MAX_DATA_IMAGE_BYTES.div_ceil(3) * 4 + 64
    } else {
        MAX_INLINE_SVG_BYTES as usize * 3
    };
    if payload.is_empty() || payload.len() > max_encoded_len {
        return None;
    }

    let data = if is_base64 {
        payload.to_owned()
    } else {
        raw.to_owned()
    };

    Some(ResolvedMedia {
        kind,
        source: MediaSource::DataImage { mime, data },
        display_name: format!("image.{ext}"),
    })
}

fn parse_file_url(raw: &str) -> Option<PathBuf> {
    if let Ok(url) = url::Url::parse(raw) {
        if let Ok(path) = url.to_file_path() {
            return Some(clean_path(&path));
        }
    }
    // Fallback for unescaped spaces in `file:///Users/me/my file.png`.
    let stripped = raw
        .strip_prefix("file://")
        .or_else(|| raw.strip_prefix("FILE://"))?;
    let path_str = stripped.strip_prefix("localhost").unwrap_or(stripped);
    let path_str = strip_query_and_fragment(path_str);
    let decoded = percent_decode(path_str);
    if decoded.is_empty() {
        return None;
    }
    Some(clean_path(Path::new(&decoded)))
}

fn clean_path(path: &Path) -> PathBuf {
    let mut clean = PathBuf::new();
    for component in path.components() {
        if component == std::path::Component::ParentDir {
            clean.pop();
        } else if component != std::path::Component::CurDir {
            clean.push(component);
        }
    }
    clean
}

fn leaf_display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| "media".to_owned())
}

pub fn classify_path(path: &Path) -> Option<MediaKind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "ico" | "tif" | "tiff" | "avif" => {
            Some(MediaKind::Image)
        }
        "svg" => Some(MediaKind::Svg),
        "mp4" | "mov" | "webm" | "m4v" | "ogv" => Some(MediaKind::Video),
        "html" | "htm" => Some(MediaKind::Html),
        _ => None,
    }
}

/// Sniff raster image format from magic bytes.
pub fn sniff_image_format(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else if bytes.starts_with(b"\x00\x00\x01\x00") {
        Some("ico")
    } else if bytes.get(4..8) == Some(b"ftyp")
        && matches!(bytes.get(8..12), Some(b"avif" | b"avis"))
    {
        Some("avif")
    } else if bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*") {
        Some("tiff")
    } else if bytes.starts_with(b"BM") {
        Some("bmp")
    } else {
        None
    }
}

/// Lightweight off-thread file version check for cache invalidation.
pub fn file_version(path: &Path) -> Option<FileVersion> {
    let resolved = resolve_existing_local_path(path)?;
    let meta = std::fs::metadata(resolved).ok()?;
    meta.is_file().then(|| FileVersion::from_metadata(&meta))
}

/// Fast off-thread header probe (~64-byte header read for raster images) so the
/// UI can reserve exact final aspect ratio before full pixel decode starts.
pub fn probe_local_media(path: &Path, kind: MediaKind) -> Option<MediaProbe> {
    let resolved = resolve_existing_local_path(path)?;
    let meta = std::fs::metadata(&resolved).ok()?;
    if !meta.is_file() {
        return None;
    }
    let version = Some(FileVersion::from_metadata(&meta));
    let dimensions = match kind {
        MediaKind::Image => image::image_dimensions(&resolved).ok(),
        MediaKind::Svg | MediaKind::Video | MediaKind::Html => None,
    };
    Some(MediaProbe {
        dimensions,
        version,
    })
}

/// Read raw image bytes with magic-byte verification and strict size caps.
/// Useful when a platform decoder (e.g., macOS `NSImage` for AVIF/TIFF) needs
/// the original encoded bytes.
pub fn read_raw_image_bytes(
    source: &MediaSource,
) -> Result<(Vec<u8>, &'static str, Option<FileVersion>), String> {
    let (bytes, version) = match source {
        MediaSource::LocalPath(path) => read_local_capped(path, MAX_INLINE_IMAGE_BYTES)?,
        MediaSource::RemotePath(path) => (read_remote_capped(Path::new(path))?, None),
        MediaSource::DataImage { data, .. } => {
            let trimmed: String = data.chars().filter(|c| !c.is_whitespace()).collect();
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(&trimmed)
                .map_err(|e| format!("Invalid embedded image data: {e}"))?;
            if decoded.len() > MAX_DATA_IMAGE_BYTES {
                return Err("Embedded image exceeds 10 MB limit.".into());
            }
            (decoded, None)
        }
    };
    let format =
        sniff_image_format(&bytes).ok_or_else(|| "Unsupported or invalid image.".to_owned())?;
    Ok((bytes, format, version))
}

/// Load and decode an inline raster image to display-matched BGRA frames.
pub fn load_image(source: &MediaSource, max_side: u32) -> Result<DecodedImage, String> {
    let (bytes, format, version) = read_raw_image_bytes(source)?;
    decode_image_bytes(&bytes, format, max_side, version)
}

/// Decode already-loaded raster image bytes to display-matched BGRA frames.
/// Handles animated GIF and animated WebP with per-frame downscaling and a
/// strict aggregate byte cap (`MAX_ANIMATED_BYTES`).
pub fn decode_image_bytes(
    bytes: &[u8],
    format: &'static str,
    max_side: u32,
    version: Option<FileVersion>,
) -> Result<DecodedImage, String> {
    let max_side = max_side.max(64);
    let original_bytes = bytes.len();

    if format == "gif" {
        return decode_gif(bytes, max_side, version);
    }
    if format == "webp" {
        if let Some(decoded) = try_decode_animated_webp(bytes, max_side, version)? {
            return Ok(decoded);
        }
    }

    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let image = reader.decode().map_err(|e| e.to_string())?;
    let natural_width = image.width();
    let natural_height = image.height();
    if natural_width == 0 || natural_height == 0 {
        return Err("Image has zero dimensions.".into());
    }
    let bgra = downscale_to_bgra(image.into_rgba8(), max_side);
    Ok(DecodedImage {
        frames: vec![DecodedFrame { bgra, delay_ms: 0 }],
        natural_width,
        natural_height,
        format,
        original_bytes,
        version,
        truncated_animation: false,
    })
}

fn decode_gif(
    bytes: &[u8],
    max_side: u32,
    version: Option<FileVersion>,
) -> Result<DecodedImage, String> {
    let decoder =
        image::codecs::gif::GifDecoder::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    decode_animation_frames(decoder.into_frames(), "gif", bytes.len(), max_side, version)
}

fn try_decode_animated_webp(
    bytes: &[u8],
    max_side: u32,
    version: Option<FileVersion>,
) -> Result<Option<DecodedImage>, String> {
    let decoder =
        image::codecs::webp::WebPDecoder::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    if !decoder.has_animation() {
        return Ok(None);
    }
    decode_animation_frames(
        decoder.into_frames(),
        "webp",
        bytes.len(),
        max_side,
        version,
    )
    .map(Some)
}

fn decode_animation_frames(
    frames_iter: image::Frames<'_>,
    format: &'static str,
    original_bytes: usize,
    max_side: u32,
    version: Option<FileVersion>,
) -> Result<DecodedImage, String> {
    let anim_side = max_side.min(MAX_ANIMATED_SIDE);
    let mut frames: Vec<DecodedFrame> = Vec::new();
    let mut natural_width = 0u32;
    let mut natural_height = 0u32;
    let mut total_bytes = 0usize;
    let mut truncated_animation = false;

    for frame_result in frames_iter {
        if frames.len() >= MAX_ANIMATED_FRAMES {
            truncated_animation = true;
            break;
        }
        let frame = frame_result.map_err(|e| e.to_string())?;
        let delay = frame.delay().numer_denom_ms();
        let delay_ms = delay
            .0
            .checked_div(delay.1)
            .filter(|&ms| ms >= 20)
            .unwrap_or(100);
        let rgba = frame.into_buffer();
        if natural_width == 0 {
            natural_width = rgba.width();
            natural_height = rgba.height();
            if natural_width == 0 || natural_height == 0 {
                return Err("Image has zero dimensions.".into());
            }
        }
        let bgra = downscale_to_bgra(rgba, anim_side);
        let frame_bytes = bgra.as_raw().len();
        if !frames.is_empty() && total_bytes.saturating_add(frame_bytes) > MAX_ANIMATED_BYTES {
            // Fall back to a crisp first-frame poster instead of half-looping.
            frames.truncate(1);
            frames[0].delay_ms = 0;
            truncated_animation = true;
            break;
        }
        total_bytes = total_bytes.saturating_add(frame_bytes);
        frames.push(DecodedFrame { bgra, delay_ms });
    }

    if frames.is_empty() {
        return Err("Animation contains no frames.".into());
    }
    if frames.len() == 1 {
        frames[0].delay_ms = 0;
    }

    Ok(DecodedImage {
        frames,
        natural_width,
        natural_height,
        format,
        original_bytes,
        version,
        truncated_animation,
    })
}

fn downscale_to_bgra(rgba: image::RgbaImage, max_side: u32) -> image::RgbaImage {
    let (width, height) = (rgba.width(), rgba.height());
    let longest = width.max(height);
    let mut out = if longest > max_side {
        let scale = f64::from(max_side) / f64::from(longest);
        let tw = ((f64::from(width) * scale).round() as u32).max(1);
        let th = ((f64::from(height) * scale).round() as u32).max(1);
        image::imageops::resize(&rgba, tw, th, image::imageops::FilterType::Triangle)
    } else {
        rgba
    };
    for pixel in out.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    out
}

/// Load bounded SVG bytes for rendering with GPUI's image-stripped SVG parser.
pub fn load_svg(source: &MediaSource) -> Result<LoadedSvg, String> {
    let (bytes, version) = match source {
        MediaSource::LocalPath(path) => read_local_capped(path, MAX_INLINE_SVG_BYTES)?,
        MediaSource::RemotePath(path) => {
            let bytes = read_remote_capped(Path::new(path))?;
            if bytes.len() as u64 > MAX_INLINE_SVG_BYTES {
                return Err("SVG exceeds 4 MB limit.".into());
            }
            (bytes, None)
        }
        MediaSource::DataImage { data, .. } => {
            let bytes = if let Some(rest) = data.strip_prefix("data:") {
                let (_, payload) = rest
                    .split_once(',')
                    .ok_or_else(|| "Invalid embedded SVG data.".to_owned())?;
                percent_decode(payload).into_bytes()
            } else {
                let trimmed: String = data.chars().filter(|c| !c.is_whitespace()).collect();
                base64::engine::general_purpose::STANDARD
                    .decode(&trimmed)
                    .map_err(|e| format!("Invalid embedded SVG base64: {e}"))?
            };
            if bytes.len() as u64 > MAX_INLINE_SVG_BYTES {
                return Err("SVG exceeds 4 MB limit.".into());
            }
            (bytes, None)
        }
    };
    let text = std::str::from_utf8(&bytes).map_err(|_| "SVG is not valid UTF-8.".to_owned())?;
    if !text.to_ascii_lowercase().contains("<svg") {
        return Err("File is not a valid SVG document.".into());
    }
    let original_bytes = bytes.len();
    Ok(LoadedSvg {
        bytes,
        original_bytes,
        version,
    })
}

/// Load a bounded HTML visualization file and inspect its title and sibling asset refs.
pub fn load_html(source: &MediaSource) -> Result<LoadedHtml, String> {
    let (bytes, version) = match source {
        MediaSource::LocalPath(path) => read_local_capped(path, MAX_INLINE_HTML_BYTES)?,
        MediaSource::RemotePath(path) => {
            let bytes = read_remote_capped(Path::new(path))?;
            if bytes.len() as u64 > MAX_INLINE_HTML_BYTES {
                return Err("HTML file exceeds 2 MB limit.".into());
            }
            (bytes, None)
        }
        MediaSource::DataImage { .. } => {
            return Err("HTML cannot be loaded from an image data URI.".into());
        }
    };
    let raw = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    let html = std::str::from_utf8(raw)
        .map_err(|_| "HTML file is not valid UTF-8.".to_owned())?
        .to_owned();
    let title = extract_html_title(&html);
    let has_relative_assets = has_relative_asset_refs(&html);
    let original_bytes = bytes.len();
    Ok(LoadedHtml {
        html,
        title,
        has_relative_assets,
        original_bytes,
        version,
    })
}

/// Resolve a local or remote video file so native playback/poster generation
/// always receives a local path.
pub fn load_video(source: &MediaSource) -> Result<LoadedVideo, String> {
    match source {
        MediaSource::LocalPath(path) => {
            let resolved = resolve_existing_local_path(path)
                .ok_or_else(|| "Video file not found.".to_owned())?;
            let meta = std::fs::metadata(&resolved).map_err(|e| e.to_string())?;
            if !meta.is_file() {
                return Err("Not a regular file.".into());
            }
            Ok(LoadedVideo {
                local_path: resolved,
                size: meta.len(),
                version: Some(FileVersion::from_metadata(&meta)),
                temp: None,
            })
        }
        MediaSource::RemotePath(path) => match document::read_document(Path::new(path))? {
            document::Document::Video {
                size,
                modified,
                source: Some(temp),
            } => {
                let modified_ns = modified.and_then(|t| {
                    t.duration_since(UNIX_EPOCH)
                        .ok()
                        .map(|d| d.as_nanos() as i128)
                });
                Ok(LoadedVideo {
                    local_path: temp.path().to_path_buf(),
                    size,
                    version: Some(FileVersion { size, modified_ns }),
                    temp: Some(temp),
                })
            }
            _ => Err("Could not load remote video.".into()),
        },
        MediaSource::DataImage { .. } => Err("Video cannot be loaded from a data URI.".into()),
    }
}

/// Extract `<title>...</title>` from an HTML document, if non-empty.
pub fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = lower.find("<title")?;
    let after_open = html[open..].find('>')? + open + 1;
    let close = lower[after_open..].find("</title>")? + after_open;
    let raw = html[after_open..close].trim();
    if raw.is_empty() {
        return None;
    }
    let decoded = raw
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'");
    let collapsed: String = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    (!collapsed.is_empty()).then_some(collapsed)
}

/// Detect whether an HTML document references relative local sibling assets
/// (e.g., `<script src="./app.js">`, `<link href="styles.css">`, `<img src="logo.png">`)
/// which cannot load inside an opaque `srcdoc` sandbox.
pub fn has_relative_asset_refs(html: &str) -> bool {
    let lower = html.to_ascii_lowercase();
    for attr in ["src=", "href="] {
        let mut cursor = 0;
        while let Some(pos) = lower[cursor..].find(attr) {
            let start = cursor + pos + attr.len();
            let rest = html[start..].trim_start();
            let (value, quote_advance) = if let Some(after) = rest.strip_prefix('"') {
                let Some(end) = after.find('"') else { break };
                (&after[..end], end + 2)
            } else if let Some(after) = rest.strip_prefix('\'') {
                let Some(end) = after.find('\'') else { break };
                (&after[..end], end + 2)
            } else {
                let end = rest
                    .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                    .unwrap_or(rest.len());
                (&rest[..end], end)
            };
            cursor = start.saturating_add(quote_advance);

            // Check the opening tag name just before this attribute so we ignore
            // `<a href="#anchor">` or `<a href="docs.html">` hyperlinks and only
            // flag external subresources (`script`, `link`, `img`, `source`, `video`, `audio`).
            let before = &lower[..start.saturating_sub(attr.len())];
            let Some(lt) = before.rfind('<') else {
                continue;
            };
            let tag_header = before[lt + 1..].trim_start();
            let tag_name = tag_header
                .split(|c: char| c.is_whitespace() || c == '>' || c == '/')
                .next()
                .unwrap_or("");
            if !matches!(
                tag_name,
                "script" | "link" | "img" | "source" | "video" | "audio"
            ) {
                continue;
            }
            if is_relative_asset_url(value.trim()) {
                return true;
            }
        }
    }
    false
}

fn is_relative_asset_url(value: &str) -> bool {
    if value.is_empty() || value.starts_with('#') || value.starts_with("//") {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
        || lower.starts_with("javascript:"))
}

fn resolve_existing_local_path(path: &Path) -> Option<PathBuf> {
    let expanded = expand_home(path);
    if expanded.exists() {
        return Some(expanded);
    }
    // Markdown authors often percent-encode spaces (`my%20chart.png`) in links.
    let raw = expanded.to_string_lossy();
    if raw.contains('%') {
        let decoded = PathBuf::from(percent_decode(&raw));
        if decoded.exists() {
            return Some(decoded);
        }
    }
    None
}

fn read_local_capped(
    path: &Path,
    max_bytes: u64,
) -> Result<(Vec<u8>, Option<FileVersion>), String> {
    let resolved = resolve_existing_local_path(path).ok_or_else(|| "File not found.".to_owned())?;
    let file = std::fs::File::open(&resolved).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Not a regular file.".into());
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "File exceeds {} MB inline limit.",
            max_bytes / (1024 * 1024)
        ));
    }
    let version = Some(FileVersion::from_metadata(&meta));
    let mut bytes = Vec::with_capacity(meta.len().min(max_bytes) as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!(
            "File exceeds {} MB inline limit.",
            max_bytes / (1024 * 1024)
        ));
    }
    Ok((bytes, version))
}

fn read_remote_capped(path: &Path) -> Result<Vec<u8>, String> {
    let encoded: String = remote::command("read_binary_file", serde_json::json!({ "path": path }))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("Invalid remote file content: {error}"))?;
    if bytes.len() > MAX_REMOTE_MEDIA_BYTES {
        return Err("Remote file exceeds 10 MB inline limit.".into());
    }
    Ok(bytes)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageEncoder, Rgba, RgbaImage};

    fn make_png(width: u32, height: u32, rgba: [u8; 4]) -> Vec<u8> {
        let img = RgbaImage::from_pixel(width, height, Rgba(rgba));
        let mut out = Vec::new();
        image::codecs::png::PngEncoder::new(&mut out)
            .write_image(img.as_raw(), width, height, image::ExtendedColorType::Rgba8)
            .unwrap();
        out
    }

    fn make_animated_gif(width: u32, height: u32, frame_count: usize) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut out);
            for i in 0..frame_count {
                let frame = image::Frame::from_parts(
                    RgbaImage::from_pixel(width, height, Rgba([i as u8, 100, 200, 255])),
                    0,
                    0,
                    image::Delay::from_numer_denom_ms(40, 1),
                );
                encoder.encode_frame(frame).unwrap();
            }
        }
        out
    }

    #[test]
    fn resolves_local_file_url_remote_spaced_and_data_images() {
        let base = Some("/workspace/project");

        let rel = resolve_markdown_media("./charts/out.png", base).unwrap();
        assert_eq!(rel.kind, MediaKind::Image);
        assert_eq!(
            rel.source,
            MediaSource::LocalPath(PathBuf::from("/workspace/project/charts/out.png"))
        );
        assert_eq!(rel.display_name, "out.png");

        let spaced = resolve_markdown_media("<./my charts/Q4 report.html>", base).unwrap();
        assert_eq!(spaced.kind, MediaKind::Html);
        assert_eq!(
            spaced.source,
            MediaSource::LocalPath(PathBuf::from("/workspace/project/my charts/Q4 report.html"))
        );
        assert_eq!(spaced.display_name, "Q4 report.html");

        let file_url = resolve_markdown_media("file:///tmp/my%20diagram.svg", None).unwrap();
        assert_eq!(file_url.kind, MediaKind::Svg);
        assert_eq!(
            file_url.source,
            MediaSource::LocalPath(PathBuf::from("/tmp/my diagram.svg"))
        );

        let remote =
            resolve_markdown_media("media/demo.mp4", Some("remote://linux/home/dev")).unwrap();
        assert_eq!(remote.kind, MediaKind::Video);
        assert_eq!(
            remote.source,
            MediaSource::RemotePath("remote://linux/home/dev/media/demo.mp4".into())
        );

        let png_b64 =
            base64::engine::general_purpose::STANDARD.encode(make_png(4, 4, [10, 20, 30, 255]));
        let data =
            resolve_markdown_media(&format!("data:image/png;base64,{png_b64}"), base).unwrap();
        assert_eq!(data.kind, MediaKind::Image);
        assert!(matches!(data.source, MediaSource::DataImage { .. }));

        let data_svg = resolve_markdown_media(
            "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>",
            base,
        )
        .unwrap();
        assert_eq!(data_svg.kind, MediaKind::Svg);
    }

    #[test]
    fn ignores_visual_http_unknown_schemes_and_non_media() {
        let base = Some("/workspace/project");
        assert!(resolve_markdown_media("visual:abc123", base).is_none());
        assert!(resolve_markdown_media("https://example.com/chart.png", base).is_none());
        assert!(resolve_markdown_media("http://example.com/viz.html", base).is_none());
        assert!(resolve_markdown_media("ftp://example.com/a.png", base).is_none());
        assert!(resolve_markdown_media("./README.md", base).is_none());
        assert!(
            resolve_markdown_media("data:text/html;base64,PGgxPkhlbGxvPC9oMT4=", base).is_none()
        );
    }

    #[test]
    fn probes_dimensions_decodes_bgra_downscaled_and_caps_gif_frames() {
        let dir = tempfile::tempdir().unwrap();
        let png_path = dir.path().join("wide image.png");
        // RGBA [R=255, G=0, B=16, A=255] -> BGRA [B=16, G=0, R=255, A=255]
        let png = make_png(2400, 1200, [255, 0, 16, 255]);
        std::fs::write(&png_path, &png).unwrap();

        let probe = probe_local_media(&png_path, MediaKind::Image).unwrap();
        assert_eq!(probe.dimensions, Some((2400, 1200)));
        assert!(probe.version.is_some());

        let decoded = load_image(&MediaSource::LocalPath(png_path.clone()), 800).unwrap();
        assert_eq!(decoded.natural_width, 2400);
        assert_eq!(decoded.natural_height, 1200);
        assert_eq!(decoded.format, "png");
        assert_eq!(decoded.frames.len(), 1);
        assert_eq!(decoded.frames[0].bgra.width(), 800);
        assert_eq!(decoded.frames[0].bgra.height(), 400);
        assert_eq!(decoded.frames[0].bgra.get_pixel(0, 0).0, [16, 0, 255, 255]);

        // Percent-encoded lookup fallback for files with spaces.
        let encoded_path = dir.path().join("wide%20image.png");
        let probe_encoded = probe_local_media(&encoded_path, MediaKind::Image).unwrap();
        assert_eq!(probe_encoded.dimensions, Some((2400, 1200)));

        // Animated GIF downscaling and frame/memory capping.
        let gif_bytes = make_animated_gif(1000, 500, 5);
        let decoded_gif = decode_image_bytes(&gif_bytes, "gif", 1600, None).unwrap();
        assert_eq!(decoded_gif.frames.len(), 5);
        assert_eq!(decoded_gif.frames[0].bgra.width(), MAX_ANIMATED_SIDE);
        assert_eq!(decoded_gif.frames[0].bgra.height(), 400);
        assert!(!decoded_gif.truncated_animation);

        // Oversized animation falls back to crisp first frame when aggregate bytes exceed 16 MiB.
        let huge_gif = make_animated_gif(800, 800, 10);
        let capped = decode_image_bytes(&huge_gif, "gif", 1600, None).unwrap();
        assert_eq!(capped.frames.len(), 1);
        assert!(capped.truncated_animation);
    }

    #[test]
    fn html_title_and_relative_asset_detection() {
        let standalone =
            "<!doctype html><html><head><title>  Sales &amp; Growth </title><script src=\"https://cdn.example.com/chart.js\"></script></head><body><a href=\"./other.html\">Link</a><img src=\"data:image/png;base64,AA==\"></body></html>";
        assert_eq!(
            extract_html_title(standalone).as_deref(),
            Some("Sales & Growth")
        );
        assert!(!has_relative_asset_refs(standalone));

        let multi_file = "<!doctype html><script src=\"./app.js\"></script><div>Hi</div>";
        assert!(has_relative_asset_refs(multi_file));

        let css_sibling = "<link rel=\"stylesheet\" href=\"styles.css\">";
        assert!(has_relative_asset_refs(css_sibling));
    }

    #[test]
    fn rejects_mislabeled_non_image_files() {
        let dir = tempfile::tempdir().unwrap();
        let fake_png = dir.path().join("fake.png");
        std::fs::write(&fake_png, b"<html>not a png</html>").unwrap();
        assert!(load_image(&MediaSource::LocalPath(fake_png), 1600).is_err());
    }
}
