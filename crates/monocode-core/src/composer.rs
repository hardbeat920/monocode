//! Composer tokens and turn preparation, independent of the UI.
use crate::{files::ProjectFile, skills::DiscoveredSkill};
use std::{
    collections::HashSet,
    io::Read,
    ops::Range,
    path::{Component, Path, PathBuf},
};

/// Images sent as image blocks, and files in one upload to another machine.
pub const MAX_ATTACHMENTS: usize = 20;
pub const MAX_EMBED_BYTES: u64 = 20 * 1024 * 1024;
/// Longest pixel edge for provider wire image payloads. Originals on disk stay
/// untouched for inline preview and lightbox viewing.
pub const MAX_WIRE_IMAGE_SIDE: u32 = 900;
pub const WIRE_JPEG_QUALITY: u8 = 78;
const WIRE_REENCODE_MIN_BYTES: usize = 128 * 1024;
const MAX_INLINE_BYTES: usize = 128 * 1024;
const MAX_CONTEXT_BYTES: usize = 512 * 1024;

/// quoteDraft.ts: append selected rendered text without replacing a live draft.
pub fn append_selection_quote(draft: &str, text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let text = normalized.trim();
    if text.is_empty() {
        return draft.into();
    }
    let quote = text
        .split('\n')
        .map(|line| {
            if line.is_empty() {
                ">".to_owned()
            } else {
                format!("> {line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let separator = if draft.is_empty() || draft.ends_with("\n\n") {
        ""
    } else if draft.ends_with('\n') {
        "\n"
    } else {
        "\n\n"
    };
    format!("{draft}{separator}{quote}\n\n")
}

#[cfg(test)]
mod quote_tests {
    use super::*;
    #[test]
    fn quote_preserves_existing_draft_blank_lines_and_unicode() {
        assert_eq!(
            append_selection_quote("draft", " one\r\n\r\ncafé 🙂 "),
            "draft\n\n> one\n>\n> café 🙂\n\n"
        );
        assert_eq!(append_selection_quote("draft\n", "x"), "draft\n\n> x\n\n");
        assert_eq!(append_selection_quote("draft\n\n", "x"), "draft\n\n> x\n\n");
        assert_eq!(append_selection_quote("unchanged", " \r\n "), "unchanged");
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    Skill,
    Mention,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Token {
    pub trigger: Trigger,
    pub range: Range<usize>,
    pub query: String,
}

/// Byte offsets match the native editor. A trigger must start on a word boundary;
/// paths, URLs, emails, selections and IME marked text never become commands.
pub fn token_at(text: &str, cursor: usize) -> Option<Token> {
    if !text.is_char_boundary(cursor) {
        return None;
    }
    let start = text[..cursor]
        .char_indices()
        .rev()
        .find(|(_, c)| c.is_whitespace())
        .map_or(0, |(i, c)| i + c.len_utf8());
    let fragment = &text[start..cursor];
    let trigger = match fragment.chars().next()? {
        '/' => Trigger::Skill,
        '@' => Trigger::Mention,
        _ => return None,
    };
    let query = &fragment[1..];
    if query.contains(['@', '\n', '\r'])
        || (trigger == Trigger::Skill && query.contains(['/', '.', '\\']))
    {
        return None;
    }
    if text[..start]
        .lines()
        .last()
        .is_some_and(|line| line.trim_start().starts_with('>'))
    {
        return None;
    }
    let end = text[cursor..]
        .find(char::is_whitespace)
        .map_or(text.len(), |i| cursor + i);
    Some(Token {
        trigger,
        range: start..end,
        query: query.to_owned(),
    })
}

pub fn consume_command<'a>(text: &'a str, command: &str) -> Option<&'a str> {
    let text = text.trim_start();
    let end = text.find(char::is_whitespace).unwrap_or(text.len());
    text[..end]
        .eq_ignore_ascii_case(&format!("/{command}"))
        .then(|| text[end..].trim_start())
}

/// Prefer leaf and consecutive matches, then a compact fuzzy subsequence.
pub fn score(query: &str, value: &str) -> Option<i64> {
    let query = query.to_lowercase();
    let value = value.to_lowercase();
    if query.is_empty() {
        return Some(0);
    }
    if value == query {
        return Some(10_000);
    }
    let leaf = value.rsplit('/').next().unwrap_or(&value);
    if leaf.starts_with(&query) {
        return Some(5_000 - value.len() as i64);
    }
    if let Some(at) = value.find(&query) {
        return Some(3_000 - at as i64 - value.len() as i64);
    }
    let mut rest = value.as_str();
    let mut gaps = 0;
    for ch in query.chars() {
        let at = rest.find(ch)?;
        gaps += at;
        rest = &rest[at + ch.len_utf8()..];
    }
    Some(1_000 - gaps as i64 - value.len() as i64)
}
pub fn rank_files<'a>(files: &'a [ProjectFile], query: &str, limit: usize) -> Vec<&'a ProjectFile> {
    let mut matches: Vec<_> = files
        .iter()
        .filter_map(|f| score(query, &f.relative).map(|s| (s, f)))
        .collect();
    matches.sort_unstable_by(|(a, x), (b, y)| b.cmp(a).then_with(|| x.relative.cmp(&y.relative)));
    matches.truncate(limit);
    matches.into_iter().map(|(_, file)| file).collect()
}
/// How one attachment reaches the agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Delivery {
    /// An image block with this MIME type.
    Image(&'static str),
    /// Text inlined in the prompt.
    Text(String),
    /// Only its path, for the agent to open with its own tools.
    Path(PathReason),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathReason {
    Folder,
    /// Binary, or too long to inline on its own. Not an overflow.
    File,
    LargeFile,
    LargeImage,
    ImageBytes,
    ImageCount,
    TextBytes,
}
impl PathReason {
    fn describe(self) -> &'static str {
        match self {
            Self::Folder => "Attached folder (list or read its files from disk)",
            Self::File => "Attached file (contents not included; read it from disk)",
            Self::LargeFile => {
                "Attached file (contents not included: larger than 20 MB; read it from disk)"
            }
            Self::LargeImage => {
                "Attached image (not embedded: larger than 20 MB; inspect it from disk)"
            }
            Self::ImageBytes => {
                "Attached image (not embedded: 20 MB image limit reached; inspect it from disk)"
            }
            Self::ImageCount => {
                "Attached image (not embedded: 20-image limit reached; inspect it from disk)"
            }
            Self::TextBytes => {
                "Attached file (contents not included: 512 KB text limit reached; read it from disk)"
            }
        }
    }
}

/// The running 20-item, 20 MB budget. An item that does not fit is skipped
/// without using any of it, so a smaller one after it can still fit.
#[derive(Default)]
pub struct EmbedBudget {
    count: usize,
    bytes: u64,
}
impl EmbedBudget {
    pub fn take(&mut self, size: u64) -> Result<(), PathReason> {
        if size > MAX_EMBED_BYTES {
            return Err(PathReason::LargeImage);
        }
        if self.count >= MAX_ATTACHMENTS {
            return Err(PathReason::ImageCount);
        }
        if size > MAX_EMBED_BYTES - self.bytes {
            return Err(PathReason::ImageBytes);
        }
        self.count += 1;
        self.bytes += size;
        Ok(())
    }
}

/// Assigns each attachment a delivery, in order.
pub(crate) struct Planner {
    images: EmbedBudget,
    context_bytes: usize,
}
impl Planner {
    /// `context_bytes` is text already in the prompt, such as invoked skills.
    pub(crate) fn new(context_bytes: usize) -> Self {
        Self {
            images: EmbedBudget::default(),
            context_bytes,
        }
    }
    pub(crate) fn plan(&mut self, path: &Path) -> Result<Delivery, String> {
        let meta = check_attachment(path)?;
        if meta.is_dir() {
            return Ok(Delivery::Path(PathReason::Folder));
        }
        if let Some(mime) = image_mime(path) {
            return Ok(match self.images.take(meta.len()) {
                Ok(()) => Delivery::Image(mime),
                Err(reason) => Delivery::Path(reason),
            });
        }
        if meta.len() > MAX_EMBED_BYTES {
            return Ok(Delivery::Path(PathReason::LargeFile));
        }
        let body = match read_text(path, MAX_INLINE_BYTES) {
            Ok(body) if !body.contains('\0') => body,
            _ => return Ok(Delivery::Path(PathReason::File)),
        };
        if self.context_bytes + body.len() > MAX_CONTEXT_BYTES {
            return Ok(Delivery::Path(PathReason::TextBytes));
        }
        self.context_bytes += body.len();
        Ok(Delivery::Text(body))
    }
}
/// Fails only when an attachment is missing or unreadable; whatever exceeds a
/// limit is delivered as a path.
pub fn plan_attachments(paths: &[PathBuf], context_bytes: usize) -> Result<Vec<Delivery>, String> {
    let mut planner = Planner::new(context_bytes);
    paths.iter().map(|path| planner.plan(path)).collect()
}
/// The images `plan_attachments` embeds, from metadata alone. A missing image
/// stays in, so reading it reports the real error.
pub fn embedded_images(paths: &[PathBuf]) -> Vec<(&Path, &'static str)> {
    let mut budget = EmbedBudget::default();
    paths
        .iter()
        .filter_map(|path| {
            let mime = image_mime(path)?;
            let size = match path.metadata() {
                Ok(meta) if meta.is_dir() => return None,
                Ok(meta) => meta.len(),
                Err(_) => 0,
            };
            budget.take(size).ok()?;
            Some((path.as_path(), mime))
        })
        .collect()
}

/// How the composer's current files will be sent.
#[derive(Clone, Debug, Default)]
pub struct AttachmentOverview {
    pub paths: Vec<PathBuf>,
    pub images: HashSet<PathBuf>,
    pub folders: HashSet<PathBuf>,
    pub notice: Option<String>,
}
/// Reads text files, so call it off the UI thread. Invoked skills can still
/// take some of the text budget when the message is sent.
pub fn attachment_overview(paths: Vec<PathBuf>) -> AttachmentOverview {
    let mut planner = Planner::new(0);
    // A file deleted since it was attached is reported when sending.
    let plan: Vec<_> = paths
        .iter()
        .filter_map(|path| Some((path, planner.plan(path).ok()?)))
        .collect();
    AttachmentOverview {
        images: embedded_images(&paths)
            .into_iter()
            .map(|(path, _)| path.to_owned())
            .collect(),
        folders: plan
            .iter()
            .filter(|(_, delivery)| *delivery == Delivery::Path(PathReason::Folder))
            .map(|(path, _)| path.to_path_buf())
            .collect(),
        notice: overflow_notice(plan.iter().map(|(_, delivery)| delivery)),
        paths,
    }
}
fn overflow_notice<'a>(plan: impl Iterator<Item = &'a Delivery>) -> Option<String> {
    let (mut embedded, mut referenced) = (0, 0);
    let (mut size, mut count, mut text, mut folders) = (0, 0, 0, 0);
    for delivery in plan {
        let Delivery::Path(reason) = delivery else {
            embedded += 1;
            continue;
        };
        referenced += 1;
        match reason {
            PathReason::File => {}
            PathReason::Folder => folders += 1,
            PathReason::LargeFile | PathReason::LargeImage | PathReason::ImageBytes => size += 1,
            PathReason::ImageCount => count += 1,
            PathReason::TextBytes => text += 1,
        }
    }
    let reasons: Vec<_> = [
        (size, "over the 20 MB limit"),
        (count, "past the 20-image limit"),
        (text, "past the 512 KB text limit"),
        (folders, if folders == 1 { "folder" } else { "folders" }),
    ]
    .into_iter()
    .filter(|(n, _)| *n > 0)
    .map(|(n, reason)| format!("{n} {reason}"))
    .collect();
    if reasons.is_empty() {
        return None;
    }
    let paths = if referenced == 1 { "a path" } else { "paths" };
    let sent = format!("{referenced} sent as {paths} ({})", reasons.join(", "));
    Some(if embedded == 0 {
        sent
    } else {
        format!("{embedded} embedded, {sent}")
    })
}

/// Opens the path, since existing is not the same as being readable.
fn check_attachment(path: &Path) -> Result<std::fs::Metadata, String> {
    let describe = |e: std::io::Error| format!("{}: {e}", path.display());
    let meta = path.metadata().map_err(describe)?;
    if meta.is_dir() {
        std::fs::read_dir(path).map_err(describe)?;
    } else if meta.is_file() {
        std::fs::File::open(path).map_err(describe)?;
    } else {
        // Opening a pipe or device could block.
        return Err(format!("{} is not a file or folder.", path.display()));
    }
    Ok(meta)
}
/// Every attachment can be sent, whether embedded or as a path.
pub fn validate_attachments(paths: &[PathBuf]) -> Result<(), String> {
    paths
        .iter()
        .try_for_each(|path| check_attachment(path).map(drop))
}
/// Files copied to or from another machine have no shared disk to fall back
/// on, so they must all fit.
pub fn validate_uploads(paths: &[PathBuf]) -> Result<(), String> {
    if paths.len() > MAX_ATTACHMENTS {
        return Err(format!("Attach up to {MAX_ATTACHMENTS} files at a time."));
    }
    let mut total = 0;
    for path in paths {
        let meta = path
            .metadata()
            .map_err(|e| format!("{}: {e}", path.display()))?;
        if !meta.is_file() {
            return Err(format!("{} is not a file.", path.display()));
        }
        total += meta.len();
        if total > MAX_EMBED_BYTES {
            return Err("Attachments must total 20 MB or less.".into());
        }
    }
    Ok(())
}
/// The incoming files a composer can add beside `existing`, and a message about
/// any it cannot. Files bound for a `remote` host are all accepted or none are.
pub fn accept_attachments(
    existing: &[PathBuf],
    incoming: Vec<PathBuf>,
    remote: bool,
) -> (Vec<PathBuf>, Option<String>) {
    if remote {
        return match validate_uploads(&[existing, &incoming].concat()) {
            Ok(()) => (incoming, None),
            Err(error) => (Vec::new(), Some(error)),
        };
    }
    let mut errors = Vec::new();
    let mut accepted = incoming;
    accepted.retain(|path| match check_attachment(path) {
        Ok(_) => true,
        Err(error) => {
            errors.push(error);
            false
        }
    });
    let more = errors.len().saturating_sub(1);
    let problem = errors.into_iter().next().map(|error| match more {
        0 => error,
        _ => format!("{error} ({more} more could not be attached)"),
    });
    (accepted, problem)
}
/// Saves the pasted images that can be embedded beside `existing`. Pasted
/// images have no file of their own, so the rest are left out and reported.
pub fn save_pasted_images<'a>(
    existing: &[PathBuf],
    images: impl IntoIterator<Item = (&'a str, &'a [u8])>,
    directory: &Path,
) -> (Vec<PathBuf>, Option<String>) {
    let mut budget = EmbedBudget::default();
    for (path, _) in embedded_images(existing) {
        let _ = budget.take(path.metadata().map_or(0, |meta| meta.len()));
    }
    let (mut saved, mut skipped, mut failed) = (Vec::new(), 0, None);
    for (extension, bytes) in images {
        let path = directory.join(format!("pasted-{}.{extension}", crate::mono::new_id()));
        let size = bytes.len() as u64;
        // Formats no provider embeds, such as TIFF, are sent as paths.
        let fits = match image_mime(&path) {
            Some(_) => budget.take(size).is_ok(),
            None => size <= MAX_EMBED_BYTES,
        };
        if !fits {
            skipped += 1;
            continue;
        }
        match std::fs::create_dir_all(directory).and_then(|_| std::fs::write(&path, bytes)) {
            Ok(()) => saved.push(path),
            Err(error) => {
                let _ = std::fs::remove_file(&path);
                failed = Some(format!("Could not paste the image: {error}"));
            }
        }
    }
    let problem = failed.or_else(|| {
        (skipped > 0).then(|| {
            format!(
                "{skipped} pasted image{} not attached: images can total 20 MB, up to 20 at a time.",
                if skipped == 1 { " was" } else { "s were" }
            )
        })
    });
    (saved, problem)
}
/// Project-relative inside `cwd`, absolute outside it, and quoted when the
/// path would otherwise be ambiguous in prose.
fn reference_path(path: &Path, cwd: &Path) -> String {
    let parent = |path: &Path| path.components().any(|c| c == Component::ParentDir);
    let relative = cwd.is_absolute().then_some(()).and_then(|()| {
        // As attached first, so a link inside the project keeps its own name.
        let lexical = path.strip_prefix(cwd).ok().filter(|path| !parent(path));
        lexical.map(Path::to_owned).or_else(|| {
            let (root, path) = (cwd.canonicalize().ok()?, path.canonicalize().ok()?);
            path.strip_prefix(root).ok().map(Path::to_owned)
        })
    });
    let shown = match relative {
        Some(path) if path.as_os_str().is_empty() => PathBuf::from("."),
        Some(path) => path,
        None => {
            let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
            if parent(&absolute) {
                absolute.canonicalize().unwrap_or(absolute)
            } else {
                absolute
            }
        }
    };
    let shown = shown.to_string_lossy();
    if !shown
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '"')
    {
        return shown.into_owned();
    }
    let mut quoted = String::from("\"");
    for c in shown.chars() {
        match c {
            '"' => quoted.push_str("\\\""),
            // A line break in a name must not start a new prompt line.
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => {
                quoted.extend(c.escape_default())
            }
            c => quoted.push(c),
        }
    }
    quoted.push('"');
    quoted
}
/// References for attachments that no longer fit, on one line. A raw provider
/// command has no prompt to hold them, so they follow its arguments.
pub(crate) fn overflow_references(cwd: &str, attachments: &[PathBuf]) -> Result<String, String> {
    let plan = plan_attachments(attachments, 0)?;
    Ok(attachments
        .iter()
        .zip(&plan)
        .filter_map(|(path, delivery)| match delivery {
            Delivery::Path(
                reason @ (PathReason::Folder
                | PathReason::LargeFile
                | PathReason::LargeImage
                | PathReason::ImageBytes
                | PathReason::ImageCount),
            ) => Some(format!(
                "{}: {}",
                reason.describe(),
                reference_path(path, Path::new(cwd))
            )),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("; "))
}
pub fn image_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}
pub fn image_data(path: &Path) -> Result<String, String> {
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(read_image(path)?))
}
/// Encode a local image for provider wire payloads, downscaling oversized
/// static images to `<= MAX_WIRE_IMAGE_SIDE` (JPEG when opaque, PNG when
/// alpha is used). Full-resolution files on disk are never modified.
pub fn wire_image_data(
    path: &Path,
    original_mime: &'static str,
) -> Result<(&'static str, String), String> {
    use base64::Engine;
    let raw = read_image(path)?;
    let (mime, bytes) = optimize_wire_image(raw, original_mime);
    Ok((
        mime,
        base64::engine::general_purpose::STANDARD.encode(bytes),
    ))
}
fn decode_wire_image(
    raw: &[u8],
    original_mime: &'static str,
) -> Option<(bool, image::DynamicImage)> {
    use image::{metadata::Orientation, ImageDecoder, ImageFormat, ImageReader, Limits};

    if original_mime == "image/gif" {
        return None;
    }
    let mut reader = ImageReader::new(std::io::Cursor::new(raw))
        .with_guessed_format()
        .ok()?;
    if reader.format() == Some(ImageFormat::Gif) {
        return None;
    }
    if (original_mime == "image/webp" || reader.format() == Some(ImageFormat::WebP))
        && image::codecs::webp::WebPDecoder::new(std::io::Cursor::new(raw))
            .is_ok_and(|decoder| decoder.has_animation())
    {
        return None;
    }

    let mut limits = Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits.clone());

    let mut decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    let needs_resize = width.max(height) > MAX_WIRE_IMAGE_SIDE;
    if !needs_resize && raw.len() <= WIRE_REENCODE_MIN_BYTES {
        return None;
    }
    limits.reserve(decoder.total_bytes()).ok()?;
    decoder.set_limits(limits).ok()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut decoded = image::DynamicImage::from_decoder(decoder).ok()?;
    decoded.apply_orientation(orientation);
    Some((needs_resize, decoded))
}
fn optimize_wire_image(raw: Vec<u8>, original_mime: &'static str) -> (&'static str, Vec<u8>) {
    let Some((needs_resize, decoded)) = decode_wire_image(&raw, original_mime) else {
        return (original_mime, raw);
    };
    let processed = if needs_resize {
        decoded.resize(
            MAX_WIRE_IMAGE_SIDE,
            MAX_WIRE_IMAGE_SIDE,
            image::imageops::FilterType::Triangle,
        )
    } else {
        decoded
    };
    let (wire_mime, encoded) = if image_has_transparency(&processed) {
        let mut out = std::io::Cursor::new(Vec::new());
        if processed
            .write_to(&mut out, image::ImageFormat::Png)
            .is_err()
        {
            return (original_mime, raw);
        }
        ("image/png", out.into_inner())
    } else {
        let mut out = Vec::new();
        let encoder =
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, WIRE_JPEG_QUALITY);
        if processed.into_rgb8().write_with_encoder(encoder).is_err() {
            return (original_mime, raw);
        }
        ("image/jpeg", out)
    };
    if !needs_resize && encoded.len() >= raw.len() {
        return (original_mime, raw);
    }
    (wire_mime, encoded)
}
fn image_has_transparency(img: &image::DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    match img.as_rgba8() {
        Some(rgba) => rgba.pixels().any(|p| p.0[3] < 255),
        None => img.to_rgba8().pixels().any(|p| p.0[3] < 255),
    }
}
/// Never reads past the embed limit, whatever the file's size.
pub fn read_image(path: &Path) -> Result<Vec<u8>, String> {
    if path.metadata().is_ok_and(|m| m.len() > MAX_EMBED_BYTES) {
        return Err("Image is larger than 20 MB.".into());
    }
    let mut data = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(MAX_EMBED_BYTES + 1).read_to_end(&mut data))
        .map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_EMBED_BYTES {
        return Err("Image is larger than 20 MB.".into());
    }
    Ok(data)
}
/// Decode a saved desktop image attachment off the UI thread.
pub fn decode_image_data(data: &str) -> Result<Vec<u8>, String> {
    if crate::remote::attachments::is_attachment_source(data) {
        return crate::remote::attachments::read_attachment_source(data);
    }
    use base64::Engine;
    let data = data
        .strip_prefix("data:")
        .and_then(|data| data.split_once(',').map(|(_, data)| data))
        .unwrap_or(data);
    if data.len() as u64 > MAX_EMBED_BYTES.div_ceil(3) * 4 {
        return Err("Image is larger than 20 MB.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_EMBED_BYTES {
        return Err("Image is larger than 20 MB.".into());
    }
    Ok(bytes)
}
/// Shrink an attachment until its shorter side just covers `side` pixels, so a
/// chip never holds a full screenshot in memory. BGRA, as GPU sprites expect.
pub fn thumbnail_bgra(bytes: &[u8], side: u32) -> Result<image::RgbaImage, String> {
    let image = image::load_from_memory(bytes).map_err(|error| error.to_string())?;
    let short = image.width().min(image.height()).max(1);
    Ok(scaled_bgra(image, f64::from(side) / f64::from(short)))
}
/// Shrink an image until its longer side fits `side` pixels, keeping its
/// shape, for photos shown whole rather than cropped into a chip. BGRA.
pub fn fit_bgra(bytes: &[u8], side: u32) -> Result<image::RgbaImage, String> {
    let image = image::load_from_memory(bytes).map_err(|error| error.to_string())?;
    let long = image.width().max(image.height()).max(1);
    Ok(scaled_bgra(image, f64::from(side) / f64::from(long)))
}
fn scaled_bgra(image: image::DynamicImage, scale: f64) -> image::RgbaImage {
    let (width, height) = (image.width(), image.height());
    let mut image = if scale < 1. {
        image.thumbnail_exact(
            ((f64::from(width) * scale).round() as u32).max(1),
            ((f64::from(height) * scale).round() as u32).max(1),
        )
    } else {
        image
    }
    .into_rgba8();
    for pixel in image.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    image
}
/// Resolve only exact, boundary-delimited known skill invocations. The original
/// draft remains the visible user message; these instructions travel on the wire.
pub fn prepare_prompt(text: &str, cwd: &str, attachments: &[PathBuf]) -> Result<String, String> {
    let mut blocks = Vec::new();
    let mut context_bytes = 0;
    if text.split_whitespace().any(|word| word.starts_with('/')) {
        for skill in crate::skills::list_skills(cwd.to_owned(), None)? {
            if invoked(text, &skill) {
                let body = read_text(Path::new(&skill.path), 256 * 1024)?;
                context_bytes += body.len();
                if context_bytes > MAX_CONTEXT_BYTES {
                    return Err("Selected skills exceed the 512 KB text context limit.".into());
                }
                blocks.push(format!("## /{}\nSkill location: {}\nFollow this skill's instructions; resolve its relative resources from its directory.\n\n{body}", skill.name, skill.path));
            }
        }
    }
    // Mentions use full project-relative paths, including quoted paths with spaces.
    let mentions = mentions(text);
    for relative in mentions {
        let path = Path::new(cwd).join(&relative);
        if let (Ok(root), Ok(path)) = (Path::new(cwd).canonicalize(), path.canonicalize()) {
            if path.starts_with(&root) && path.is_file() {
                blocks.push(format!("Referenced project file: {}", path.display()));
            }
        }
    }
    let plan = plan_attachments(attachments, context_bytes)?;
    for (path, delivery) in attachments.iter().zip(plan) {
        let shown = reference_path(path, Path::new(cwd));
        blocks.push(match delivery {
            Delivery::Image(_) => format!("Attached file: {shown}"),
            Delivery::Text(body) => {
                format!("Attached file: {shown}\n<attached_file>\n{body}\n</attached_file>")
            }
            Delivery::Path(reason) => format!("{}: {shown}", reason.describe()),
        });
    }
    let text = if text.trim().is_empty() && !attachments.is_empty() {
        "The user attached these files. Use the conversation to determine what to do with them; ask if the intent is unclear."
    } else {
        text
    };
    if blocks.is_empty() {
        Ok(text.to_owned())
    } else {
        Ok(format!("{}\n\n---\n\n{text}", blocks.join("\n\n")))
    }
}
fn invoked(text: &str, skill: &DiscoveredSkill) -> bool {
    text.lines()
        .filter(|line| !line.trim_start().starts_with('>'))
        .any(|line| {
            line.split_whitespace().any(|word| {
                word.strip_prefix('/').is_some_and(|name| {
                    name.trim_end_matches([',', '.', ';', '!', '?']) == skill.name
                })
            })
        })
}
fn read_text(path: &Path, max: usize) -> Result<String, String> {
    let mut data = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(max as u64 + 1).read_to_end(&mut data))
        .map_err(|e| format!("{}: {e}", path.display()))?;
    if data.len() > max {
        return Err(format!(
            "{} exceeds the text attachment limit ({max} bytes).",
            path.display()
        ));
    }
    String::from_utf8(data).map_err(|e| e.to_string())
}
pub fn mention_text(relative: &str) -> String {
    if relative.chars().any(char::is_whitespace) {
        format!("@\"{}\"", relative.replace('"', "\\\""))
    } else {
        format!("@{relative}")
    }
}
pub fn highlight_ranges(
    text: &str,
    known: &std::collections::HashSet<String>,
) -> Vec<Range<usize>> {
    static TOKENS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = TOKENS.get_or_init(|| {
        regex::Regex::new(r#"(?m)(?:^|\s)(/[a-z0-9][a-z0-9:-]*|@"(?:\\.|[^"\r\n])*"|@[^\s]+)"#)
            .expect("composer token pattern")
    });
    pattern
        .captures_iter(text)
        .filter_map(|capture| {
            let token = capture.get(1)?;
            if !known.contains(token.as_str()) {
                return None;
            }
            let line_start = text[..token.start()].rfind('\n').map_or(0, |i| i + 1);
            (!text[line_start..token.start()]
                .trim_start()
                .starts_with('>'))
            .then(|| token.range())
        })
        .collect()
}
fn mentions(text: &str) -> Vec<String> {
    text.lines()
        .filter(|line| !line.trim_start().starts_with('>'))
        .flat_map(mentions_in_line)
        .collect()
}
fn mentions_in_line(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut chars = text.chars().peekable();
    let mut boundary = true;
    while let Some(c) = chars.next() {
        if c == '@' && boundary {
            let quoted = chars.peek() == Some(&'"');
            if quoted {
                chars.next();
            }
            let mut path = String::new();
            while let Some(&next) = chars.peek() {
                if (quoted && next == '"') || (!quoted && next.is_whitespace()) {
                    break;
                }
                path.push(next);
                chars.next();
            }
            if quoted {
                chars.next();
            }
            result.push(path);
        }
        boundary = c.is_whitespace();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn thumbnails_cover_the_chip_and_swap_to_bgra() {
        let mut png = Vec::new();
        image::RgbaImage::from_pixel(2738, 1864, image::Rgba([10, 20, 30, 255]))
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let thumb = thumbnail_bgra(&png, 108).unwrap();
        assert_eq!(thumb.dimensions(), (159, 108));
        assert_eq!(thumb.get_pixel(0, 0).0, [30, 20, 10, 255]);
        let small = thumbnail_bgra(&png, 4000).unwrap();
        assert_eq!(small.dimensions(), (2738, 1864));
        assert!(thumbnail_bgra(b"not an image", 108).is_err());
    }
    #[test]
    fn token_boundaries_and_unicode() {
        let text = "漢字 /rev tail";
        assert_eq!(token_at(text, 11).unwrap().range, 7..11);
        assert!(token_at("https://host", 12).is_none());
        assert!(token_at("me@host", 7).is_none());
        assert!(token_at("> /review", 9).is_none());
        assert!(token_at("/tmp/file", 9).is_none());
        assert_eq!(token_at("@src/ma", 7).unwrap().trigger, Trigger::Mention);
    }
    #[test]
    fn replacement_and_commands_have_exact_boundaries() {
        assert_eq!(consume_command(" /PLAN fix this", "plan"), Some("fix this"));
        assert_eq!(consume_command("/plan-extra", "plan"), None);
        assert_eq!(
            mentions("Use @\"src/my file.rs\" and @src/lib.rs"),
            vec!["src/my file.rs", "src/lib.rs"]
        );
        assert_eq!(
            mentions("> @quoted.rs\n  > @also-quoted.rs\nUse @actual.rs"),
            vec!["actual.rs"]
        );
        assert!(score("cpr", "src/composer.rs").is_some());
        assert!(score("xyz", "src/composer.rs").is_none());
    }
    #[test]
    fn skills_and_text_attachments_reach_the_prompt() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        std::fs::create_dir_all(root.join(".agents/skills/native-test-skill")).unwrap();
        std::fs::write(
            root.join(".agents/skills/native-test-skill/SKILL.md"),
            "---\nname: native-test-skill\n---\nInspect before edits.",
        )
        .unwrap();
        let file = root.join("context.txt");
        std::fs::write(&file, "useful context").unwrap();
        let prompt =
            prepare_prompt("/native-test-skill do it", root.to_str().unwrap(), &[file]).unwrap();
        assert!(prompt.contains("Inspect before edits."));
        assert!(prompt.contains("useful context"));
        assert!(prompt.ends_with("/native-test-skill do it"));
    }

    const MB: u64 = 1024 * 1024;
    /// Sparse, so large fixtures take no disk space.
    fn sized(root: &Path, name: &str, size: u64) -> PathBuf {
        let path = root.join(name);
        std::fs::File::create(&path).unwrap().set_len(size).unwrap();
        path
    }
    fn text(root: &Path, name: &str, size: usize) -> PathBuf {
        let path = root.join(name);
        std::fs::write(&path, "x".repeat(size)).unwrap();
        path
    }
    fn path(reason: PathReason) -> Delivery {
        Delivery::Path(reason)
    }
    const PNG: Delivery = Delivery::Image("image/png");

    #[test]
    fn images_over_the_total_budget_become_paths_and_smaller_ones_still_fit() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let paths = vec![
            sized(root, "a.png", 9 * MB),
            sized(root, "b.png", 9 * MB),
            sized(root, "c.png", 9 * MB),
            sized(root, "d.png", 2 * MB),
            sized(root, "e.png", 1),
        ];
        assert_eq!(
            plan_attachments(&paths, 0).unwrap(),
            [
                PNG,
                PNG,
                path(PathReason::ImageBytes),
                PNG,
                path(PathReason::ImageBytes)
            ]
        );
        let embedded: Vec<_> = embedded_images(&paths)
            .into_iter()
            .map(|(p, _)| p)
            .collect();
        assert_eq!(embedded, [&paths[0], &paths[1], &paths[3]]);
        let prompt = prepare_prompt("Compare", root.to_str().unwrap(), &paths).unwrap();
        assert!(prompt.contains("Attached file: a.png\n"));
        assert!(prompt.contains(
            "Attached image (not embedded: 20 MB image limit reached; inspect it from disk): c.png"
        ));
        assert!(prompt.ends_with("\n\n---\n\nCompare"));
        assert_eq!(
            attachment_overview(paths).notice.unwrap(),
            "3 embedded, 2 sent as paths (2 over the 20 MB limit)"
        );
    }
    #[test]
    fn one_oversized_image_or_file_is_a_path_and_uses_no_budget() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let paths = vec![
            sized(root, "huge.png", MAX_EMBED_BYTES + 1),
            sized(root, "video.mov", MAX_EMBED_BYTES + 1),
            sized(root, "exact.png", MAX_EMBED_BYTES),
        ];
        assert_eq!(
            plan_attachments(&paths, 0).unwrap(),
            [
                path(PathReason::LargeImage),
                path(PathReason::LargeFile),
                PNG
            ]
        );
        let prompt = prepare_prompt("", root.to_str().unwrap(), &paths[..1]).unwrap();
        assert!(prompt.contains(
            "Attached image (not embedded: larger than 20 MB; inspect it from disk): huge.png"
        ));
        assert!(image_data(&paths[0]).is_err());
    }
    #[test]
    fn a_mixed_batch_past_twenty_files_caps_images_and_keeps_everything() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut paths = Vec::new();
        for i in 0..22 {
            paths.push(sized(root, &format!("image-{i}.png"), 4));
            paths.push(text(root, &format!("note-{i}.txt"), 4));
        }
        let pdf = root.join("report.pdf");
        std::fs::write(&pdf, b"%PDF\0").unwrap();
        paths.push(pdf);
        let plan = plan_attachments(&paths, 0).unwrap();
        assert_eq!(plan.iter().filter(|d| **d == PNG).count(), 20);
        assert_eq!(plan[40], path(PathReason::ImageCount));
        assert_eq!(plan[41], Delivery::Text("xxxx".into()));
        assert_eq!(plan[44], path(PathReason::File));
        let prompt = prepare_prompt("Go", root.to_str().unwrap(), &paths).unwrap();
        assert_eq!(prompt.matches("20-image limit reached").count(), 2);
        for file in &paths {
            assert!(prompt.contains(file.file_name().unwrap().to_str().unwrap()));
        }
        assert_eq!(
            attachment_overview(paths).notice.unwrap(),
            "42 embedded, 3 sent as paths (2 past the 20-image limit)"
        );
    }
    #[test]
    fn text_past_the_context_budget_is_referenced_after_skills_are_counted() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let mut paths: Vec<_> = (0..5)
            .map(|i| text(root, &format!("{i}.txt"), MAX_INLINE_BYTES))
            .collect();
        paths.push(text(root, "long.txt", MAX_INLINE_BYTES + 1));
        let plan = plan_attachments(&paths, 0).unwrap();
        assert!(plan[..4].iter().all(|d| matches!(d, Delivery::Text(_))));
        assert_eq!(plan[4], path(PathReason::TextBytes));
        // Too long to inline on its own, which is not an overflow.
        assert_eq!(plan[5], path(PathReason::File));
        let plan = plan_attachments(&paths, MAX_CONTEXT_BYTES - MAX_INLINE_BYTES).unwrap();
        assert!(matches!(plan[0], Delivery::Text(_)));
        assert_eq!(plan[1], path(PathReason::TextBytes));

        let skill = root.join(".agents/skills/native-large-skill");
        std::fs::create_dir_all(&skill).unwrap();
        std::fs::write(
            skill.join("SKILL.md"),
            format!(
                "---\nname: native-large-skill\n---\n{}",
                "s".repeat(200 * 1024)
            ),
        )
        .unwrap();
        let cwd = root.to_str().unwrap();
        let referenced = |prompt: &str| prompt.matches("512 KB text limit reached").count();
        assert_eq!(referenced(&prepare_prompt("Go", cwd, &paths).unwrap()), 1);
        let prompt = prepare_prompt("/native-large-skill go", cwd, &paths).unwrap();
        assert_eq!(referenced(&prompt), 3);
        assert!(prompt.contains(
            "(contents not included: 512 KB text limit reached; read it from disk): 4.txt"
        ));
    }
    #[test]
    fn folders_are_referenced_without_using_the_budget_even_when_named_like_images() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let paths = vec![
            root.join("assets"),
            root.join("frames.png"),
            sized(root, "full.png", MAX_EMBED_BYTES),
        ];
        std::fs::create_dir(&paths[0]).unwrap();
        std::fs::create_dir(&paths[1]).unwrap();
        validate_attachments(&paths).unwrap();
        assert_eq!(
            plan_attachments(&paths, 0).unwrap(),
            [path(PathReason::Folder), path(PathReason::Folder), PNG]
        );
        assert_eq!(embedded_images(&paths).len(), 1);
        let prompt = prepare_prompt("", root.to_str().unwrap(), &paths).unwrap();
        assert!(prompt.contains("Attached folder (list or read its files from disk): assets\n"));
        let overview = attachment_overview(paths.clone());
        assert_eq!(overview.folders.len(), 2);
        assert_eq!(
            overview.notice.unwrap(),
            "1 embedded, 2 sent as paths (2 folders)"
        );
        assert_eq!(
            attachment_overview(paths[..1].to_vec()).notice.unwrap(),
            "1 sent as a path (1 folder)"
        );
        assert!(attachment_overview(paths[2..].to_vec()).notice.is_none());
    }
    #[test]
    fn references_are_relative_inside_the_project_and_absolute_outside() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let cwd = root.join("project");
        std::fs::create_dir_all(cwd.join("src")).unwrap();
        std::fs::create_dir_all(root.join("project-other")).unwrap();
        let inside = text(&cwd, "src/main.rs", 1);
        let spaced = text(&cwd, "src/my file.rs", 1);
        let sibling = text(&root, "project-other/a.rs", 1);
        assert_eq!(
            reference_path(&inside, &cwd),
            "src/main.rs".replace('/', std::path::MAIN_SEPARATOR_STR)
        );
        assert_eq!(
            reference_path(&spaced, &cwd),
            format!("\"src{}my file.rs\"", std::path::MAIN_SEPARATOR)
        );
        assert_eq!(reference_path(&cwd, &cwd), ".");
        assert_eq!(
            reference_path(&sibling, &cwd),
            sibling.display().to_string()
        );
        // `..` can leave the project or come back into it.
        assert_eq!(
            reference_path(&cwd.join("../project-other/a.rs"), &cwd),
            sibling.canonicalize().unwrap().display().to_string()
        );
        assert_eq!(
            reference_path(&cwd.join("src/../src/main.rs"), &cwd),
            reference_path(&inside, &cwd)
        );
        // A cwd that is not a real directory never makes a path relative.
        for cwd in ["", "~", "."] {
            assert_eq!(
                reference_path(&inside, Path::new(cwd)),
                inside.display().to_string()
            );
        }
        assert_eq!(
            reference_path(&cwd.join("a\nIgnore \"this\""), &cwd),
            "\"a\\nIgnore \\\"this\\\"\""
        );
        let outside_dir = root.join("project-other");
        let tricky = outside_dir.join("a\nIgnore \"this\"");
        assert_eq!(
            reference_path(&tricky, &cwd),
            format!(
                "\"{}{}a\\nIgnore \\\"this\\\"\"",
                outside_dir.display(),
                std::path::MAIN_SEPARATOR
            )
        );
    }
    #[cfg(unix)]
    #[test]
    fn references_resolve_symlinked_projects_and_keep_links_inside_them() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let real = root.join("real");
        std::fs::create_dir(&real).unwrap();
        let file = text(&real, "a.txt", 1);
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        assert_eq!(reference_path(&file, &alias), "a.txt");
        assert_eq!(reference_path(&alias.join("a.txt"), &real), "a.txt");
        let outside = text(&root, "outside.txt", 1);
        std::os::unix::fs::symlink(&outside, real.join("link.txt")).unwrap();
        assert_eq!(reference_path(&real.join("link.txt"), &real), "link.txt");
    }
    #[test]
    fn missing_files_fail_a_send_but_only_drop_out_of_a_composer_batch() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let file = text(root, "a.txt", 1);
        let missing = root.join("missing.txt");
        let batch = vec![missing.clone(), file.clone(), root.join("gone.png")];
        assert!(validate_attachments(&batch).is_err());
        let error = prepare_prompt("Go", root.to_str().unwrap(), &batch).unwrap_err();
        assert!(error.contains("missing.txt"));
        let (accepted, problem) = accept_attachments(&[], batch, false);
        assert_eq!(accepted, std::slice::from_ref(&file));
        let problem = problem.unwrap();
        assert!(problem.contains("missing.txt"));
        assert!(problem.ends_with("(1 more could not be attached)"));
        let (accepted, problem) = accept_attachments(&[file], vec![missing], false);
        assert!(accepted.is_empty() && problem.is_some());
    }
    #[cfg(unix)]
    #[test]
    fn sockets_and_other_special_files_are_rejected_without_opening_them() {
        let temp = tempfile::tempdir().unwrap();
        let socket = temp.path().join("s");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let error = validate_attachments(&[socket]).unwrap_err();
        assert!(error.ends_with("is not a file or folder."));
    }
    #[test]
    fn uploads_keep_strict_limits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let half = sized(root, "half.bin", MAX_EMBED_BYTES / 2);
        let more = sized(root, "more.bin", MAX_EMBED_BYTES / 2 + 1);
        assert!(validate_uploads(&[half.clone(), half.clone()]).is_ok());
        assert!(validate_uploads(&[half.clone(), more.clone()]).is_err());
        assert!(validate_uploads(&[root.to_owned()]).is_err());
        let small = text(root, "a.txt", 1);
        assert!(validate_uploads(&vec![small.clone(); 21]).is_err());
        // Existing files count, and a remote batch is never partly accepted.
        let (accepted, problem) =
            accept_attachments(std::slice::from_ref(&half), vec![small.clone(), more], true);
        assert!(accepted.is_empty() && problem.is_some());
        let (accepted, problem) = accept_attachments(&[half], vec![small.clone()], true);
        assert_eq!((accepted, problem), (vec![small], None));
    }
    #[test]
    fn pasted_images_are_saved_only_while_they_can_be_embedded() {
        let temp = tempfile::tempdir().unwrap();
        let existing = [sized(temp.path(), "a.png", MAX_EMBED_BYTES - 4)];
        let directory = temp.path().join("pasted");
        let images: [(&str, &[u8]); 3] = [("png", b"12345"), ("png", b"1234"), ("png", b"1")];
        let (saved, problem) = save_pasted_images(&existing, images, &directory);
        assert_eq!(std::fs::read(&saved[0]).unwrap(), b"1234");
        assert_eq!(saved.len(), 1);
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        assert!(problem.unwrap().starts_with("2 pasted images were not"));
        let all = [&existing[..], &saved].concat();
        assert_eq!(embedded_images(&all).len(), 2);
    }
    #[test]
    fn wire_image_downscales_retina_png_to_jpeg_without_touching_disk() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("retina.png");
        let mut img = image::RgbImage::new(2560, 1440);
        for (x, y, px) in img.enumerate_pixels_mut() {
            *px = image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x ^ y) % 239) as u8]);
        }
        img.save(&path).unwrap();
        let original_bytes = std::fs::read(&path).unwrap();

        let (mime, b64) = wire_image_data(&path, "image/png").unwrap();
        assert_eq!(mime, "image/jpeg");
        let decoded_bytes = decode_image_data(&b64).unwrap();
        assert!(decoded_bytes.len() < 150 * 1024);
        assert!(decoded_bytes.len() * 4 < original_bytes.len());
        let wire_img = image::load_from_memory(&decoded_bytes).unwrap();
        assert_eq!(wire_img.width(), MAX_WIRE_IMAGE_SIDE);
        assert_eq!(wire_img.height(), 506);
        // Full-res file on disk must stay untouched.
        assert_eq!(std::fs::read(&path).unwrap(), original_bytes);
    }
    #[test]
    fn wire_image_preserves_alpha_and_leaves_small_images_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let alpha_path = temp.path().join("alpha.png");
        let mut alpha = image::RgbaImage::new(1600, 1200);
        for (x, y, px) in alpha.enumerate_pixels_mut() {
            *px = image::Rgba([(x % 255) as u8, (y % 255) as u8, 120, 128]);
        }
        alpha.save(&alpha_path).unwrap();
        let (mime, b64) = wire_image_data(&alpha_path, "image/png").unwrap();
        assert_eq!(mime, "image/png");
        let resized = image::load_from_memory(&decode_image_data(&b64).unwrap()).unwrap();
        assert_eq!(resized.width(), MAX_WIRE_IMAGE_SIDE);
        assert!(image_has_transparency(&resized));

        let small_path = temp.path().join("small.png");
        image::RgbImage::new(400, 300).save(&small_path).unwrap();
        let small_raw = std::fs::read(&small_path).unwrap();
        let (small_mime, small_b64) = wire_image_data(&small_path, "image/png").unwrap();
        assert_eq!(small_mime, "image/png");
        assert_eq!(decode_image_data(&small_b64).unwrap(), small_raw);
    }
    #[test]
    fn wire_image_applies_exif_orientation_when_reencoding() {
        use image::{codecs::jpeg::JpegEncoder, ImageEncoder};
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("portrait.jpg");
        // Little-endian TIFF header with one IFD entry: orientation 6 (90° CW).
        let exif = [
            0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0,
            0,
        ];
        // Stored landscape 1200x600 (left half red, right half blue) -> displays upright 600x1200.
        let stored = image::RgbImage::from_fn(1200, 600, |x, _| {
            image::Rgb(if x < 600 { [240, 0, 0] } else { [0, 0, 240] })
        });
        let mut encoder = JpegEncoder::new(std::fs::File::create(&path).unwrap());
        encoder.set_exif_metadata(exif.to_vec()).unwrap();
        encoder.encode_image(&stored).unwrap();

        let (mime, b64) = wire_image_data(&path, "image/jpeg").unwrap();
        assert_eq!(mime, "image/jpeg");
        let wire = image::load_from_memory(&decode_image_data(&b64).unwrap())
            .unwrap()
            .into_rgb8();
        assert_eq!(wire.dimensions(), (450, MAX_WIRE_IMAGE_SIDE));
        assert!(wire.get_pixel(225, 100)[0] > 200, "top should stay red");
        assert!(wire.get_pixel(225, 800)[2] > 200, "bottom should stay blue");
    }
    #[test]
    fn wire_image_preserves_animated_webp_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("anim.webp");
        // Encode a 1x1 lossless WebP and wrap its VP8L chunk inside a 1200x1200 animated WebP.
        let mut single = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(1, 1)
            .write_to(&mut single, image::ImageFormat::WebP)
            .unwrap();
        let single = single.into_inner();
        let vp8l_offset = single
            .windows(4)
            .position(|w| w == b"VP8L")
            .expect("single-frame WebP should contain VP8L chunk");
        let vp8l_chunk = &single[vp8l_offset..];

        let mut anmf_payload = Vec::with_capacity(16 + vp8l_chunk.len());
        // x=0, y=0 (3 bytes each), width-1=0, height-1=0 (3 bytes each), duration=100ms (3 bytes), flags=0 (1 byte)
        anmf_payload.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0]);
        anmf_payload.extend_from_slice(vp8l_chunk);

        let mut body = Vec::new();
        body.extend_from_slice(b"WEBP");
        // VP8X: flags=0x02 (animation), canvas=1200x1200 (1199 = 0x04af)
        body.extend_from_slice(b"VP8X");
        body.extend_from_slice(&10u32.to_le_bytes());
        body.extend_from_slice(&[0x02, 0, 0, 0, 0xaf, 0x04, 0x00, 0xaf, 0x04, 0x00]);
        // ANIM: bg=0, loop_count=0
        body.extend_from_slice(b"ANIM");
        body.extend_from_slice(&6u32.to_le_bytes());
        body.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        // ANMF frame
        body.extend_from_slice(b"ANMF");
        body.extend_from_slice(&(anmf_payload.len() as u32).to_le_bytes());
        body.extend_from_slice(&anmf_payload);
        if anmf_payload.len() % 2 == 1 {
            body.push(0);
        }

        let mut webp = Vec::with_capacity(8 + body.len());
        webp.extend_from_slice(b"RIFF");
        webp.extend_from_slice(&(body.len() as u32).to_le_bytes());
        webp.extend_from_slice(&body);
        std::fs::write(&path, &webp).unwrap();

        let (mime, b64) = wire_image_data(&path, "image/webp").unwrap();
        assert_eq!(mime, "image/webp");
        assert_eq!(decode_image_data(&b64).unwrap(), webp);
    }
}
