use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{
    webview::{PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Webview, WebviewUrl,
};
use tokio::sync::oneshot;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "windows")]
use windows as platform;

const INSPECTOR_TEMPLATE: &str = include_str!("inspector.js");
const MAX_OUTER_HTML_LEN: usize = 4096;
const MAX_CONSOLE_ERROR_LEN: usize = 512;
const MAX_SELECTOR_LEN: usize = 1024;
const MAX_STYLES_COUNT: usize = 24;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ViewportSize {
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_dpr")]
    pub dpr: f64,
}

fn default_dpr() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElementPickPayload {
    pub url: String,
    pub selector: String,
    pub tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_name: Option<String>,
    pub outer_html: String,
    pub styles: HashMap<String, String>,
    pub rect: PreviewBounds,
    pub viewport: ViewportSize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleErrorPayload {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasurePayload {
    pub request_id: String,
    pub rect: Option<PreviewBounds>,
    pub viewport: ViewportSize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCaptureResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub width: u32,
    pub height: u32,
    pub byte_size: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewPickEvent {
    preview_id: String,
    url: String,
    selector: String,
    tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    component_name: Option<String>,
    outer_html: String,
    styles: HashMap<String, String>,
    rect: PreviewBounds,
    viewport: ViewportSize,
    #[serde(skip_serializing_if = "Option::is_none")]
    capture: Option<PreviewCaptureResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewConsoleErrorEvent {
    preview_id: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    request_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewNavigatedEvent {
    preview_id: String,
    url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewTitleEvent {
    preview_id: String,
    title: String,
}

#[derive(Debug, Clone)]
struct PreviewEntry {
    window_label: String,
    webview_label: String,
    nonce: String,
    url: String,
    last_viewport: Option<ViewportSize>,
}

#[derive(Default)]
pub struct PreviewHost {
    entries: Mutex<HashMap<String, PreviewEntry>>,
    measures: Arc<Mutex<HashMap<String, oneshot::Sender<MeasurePayload>>>>,
}

#[derive(Debug, PartialEq)]
pub enum PreviewIpcMessage {
    Pick(ElementPickPayload),
    ConsoleError(ConsoleErrorPayload),
    Measure(MeasurePayload),
}

impl PartialEq for ElementPickPayload {
    fn eq(&self, other: &Self) -> bool {
        self.url == other.url
            && self.selector == other.selector
            && self.tag == other.tag
            && self.component_name == other.component_name
            && self.outer_html == other.outer_html
            && self.styles == other.styles
            && self.rect == other.rect
            && self.viewport == other.viewport
    }
}

impl PartialEq for MeasurePayload {
    fn eq(&self, other: &Self) -> bool {
        self.request_id == other.request_id
            && self.rect == other.rect
            && self.viewport == other.viewport
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawIpcEnvelope {
    #[serde(rename = "__pulseNonce")]
    pulse_nonce: String,
    #[serde(rename = "type")]
    kind: String,
    payload: serde_json::Value,
}

pub fn validate_preview_url(raw: &str) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Preview URL cannot be empty.".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|err| format!("Invalid preview URL: {err}"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        scheme => Err(format!(
            "Unsupported preview URL scheme \"{scheme}\"; only http:// and https:// are allowed."
        )),
    }
}

fn sanitize_preview_id(id: &str) -> Result<String, String> {
    let clean: String = id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(64)
        .collect();
    if clean.is_empty() {
        return Err("Preview ID must contain at least one alphanumeric character.".into());
    }
    Ok(clean)
}

fn preview_webview_label(clean_id: &str) -> String {
    format!("preview-{clean_id}")
}

fn truncate_chars(text: &str, max_len: usize) -> String {
    if text.chars().count() <= max_len {
        return text.to_string();
    }
    text.chars().take(max_len).collect()
}

pub fn validate_ipc_message(expected_nonce: &str, raw: &str) -> Result<PreviewIpcMessage, String> {
    let env: RawIpcEnvelope =
        serde_json::from_str(raw).map_err(|err| format!("Invalid preview IPC JSON: {err}"))?;
    if expected_nonce.is_empty() || env.pulse_nonce != expected_nonce {
        return Err("Preview IPC nonce mismatch.".into());
    }
    match env.kind.as_str() {
        "pick" => {
            let mut payload: ElementPickPayload = serde_json::from_value(env.payload)
                .map_err(|err| format!("Invalid pick payload: {err}"))?;
            payload.selector = truncate_chars(&payload.selector, MAX_SELECTOR_LEN);
            payload.outer_html = truncate_chars(&payload.outer_html, MAX_OUTER_HTML_LEN);
            payload.tag = truncate_chars(&payload.tag, 64);
            payload.component_name = payload
                .component_name
                .map(|name| truncate_chars(&name, 120))
                .filter(|name| !name.is_empty());
            if payload.styles.len() > MAX_STYLES_COUNT {
                payload.styles = payload.styles.into_iter().take(MAX_STYLES_COUNT).collect();
            }
            Ok(PreviewIpcMessage::Pick(payload))
        }
        "consoleError" => {
            let mut payload: ConsoleErrorPayload = serde_json::from_value(env.payload)
                .map_err(|err| format!("Invalid consoleError payload: {err}"))?;
            payload.message = truncate_chars(&payload.message, MAX_CONSOLE_ERROR_LEN);
            payload.source = payload.source.map(|src| truncate_chars(&src, 256));
            payload.kind = payload.kind.and_then(|kind| {
                let normalized = kind.trim().to_ascii_lowercase();
                match normalized.as_str() {
                    "runtime" | "console" | "network" | "resource" => Some(normalized),
                    _ => None,
                }
            });
            payload.method = payload.method.and_then(|method| {
                let trimmed = truncate_chars(method.trim(), 16).to_ascii_uppercase();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            });
            payload.request_url = payload.request_url.and_then(|url| {
                let trimmed = truncate_chars(url.trim(), 256);
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            });
            Ok(PreviewIpcMessage::ConsoleError(payload))
        }
        "measure" => {
            let payload: MeasurePayload = serde_json::from_value(env.payload)
                .map_err(|err| format!("Invalid measure payload: {err}"))?;
            Ok(PreviewIpcMessage::Measure(payload))
        }
        other => Err(format!("Unsupported preview IPC type \"{other}\".")),
    }
}

pub fn crop_png_rect(
    png_bytes: &[u8],
    rect: PreviewBounds,
    viewport: ViewportSize,
) -> Result<(Vec<u8>, u32, u32), String> {
    let decoder = png::Decoder::new(Cursor::new(png_bytes));
    let mut reader = decoder
        .read_info()
        .map_err(|err| format!("Failed decoding PNG header: {err}"))?;
    let mut raw = vec![0u8; reader.output_buffer_size().unwrap_or(0)];
    let info = reader
        .next_frame(&mut raw)
        .map_err(|err| format!("Failed decoding PNG frame: {err}"))?;
    let src_w = info.width;
    let src_h = info.height;
    if src_w == 0 || src_h == 0 {
        return Err("Captured PNG image has zero dimensions.".into());
    }
    let bpp = match info.color_type {
        png::ColorType::Rgba => 4usize,
        png::ColorType::Rgb => 3usize,
        png::ColorType::GrayscaleAlpha => 2usize,
        png::ColorType::Grayscale => 1usize,
        png::ColorType::Indexed => {
            return Err("Indexed PNG capture is unsupported for cropping.".into());
        }
    };
    if info.bit_depth != png::BitDepth::Eight {
        return Err(format!("Unsupported PNG bit depth: {:?}", info.bit_depth));
    }

    let vp_w = if viewport.width > 1.0 {
        viewport.width
    } else {
        f64::from(src_w)
    };
    let vp_h = if viewport.height > 1.0 {
        viewport.height
    } else {
        f64::from(src_h)
    };
    let scale_x = f64::from(src_w) / vp_w;
    let scale_y = f64::from(src_h) / vp_h;

    let x0 = ((rect.x * scale_x).floor() as i64).clamp(0, i64::from(src_w) - 1) as u32;
    let y0 = ((rect.y * scale_y).floor() as i64).clamp(0, i64::from(src_h) - 1) as u32;
    let crop_w = ((rect.width * scale_x).ceil() as i64)
        .max(1)
        .min(i64::from(src_w - x0)) as u32;
    let crop_h = ((rect.height * scale_y).ceil() as i64)
        .max(1)
        .min(i64::from(src_h - y0)) as u32;

    let stride = src_w as usize * bpp;
    let row_bytes = crop_w as usize * bpp;
    let mut cropped = Vec::with_capacity(row_bytes * crop_h as usize);
    for row in y0..(y0 + crop_h) {
        let start = row as usize * stride + x0 as usize * bpp;
        let end = start + row_bytes;
        if end > raw.len() {
            return Err("Corrupt PNG buffer while cropping preview.".into());
        }
        cropped.extend_from_slice(&raw[start..end]);
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, crop_w, crop_h);
        encoder.set_color(info.color_type);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|err| format!("Failed writing cropped PNG header: {err}"))?;
        writer
            .write_image_data(&cropped)
            .map_err(|err| format!("Failed writing cropped PNG body: {err}"))?;
    }
    Ok((out, crop_w, crop_h))
}

fn png_dimensions(png_bytes: &[u8]) -> Result<(u32, u32), String> {
    let reader = png::Decoder::new(Cursor::new(png_bytes))
        .read_info()
        .map_err(|err| format!("Failed reading PNG dimensions: {err}"))?;
    Ok((reader.info().width, reader.info().height))
}

pub(crate) fn handle_raw_ipc_message(app: &AppHandle, preview_id: &str, raw: &str) {
    let host = app.state::<PreviewHost>();
    let (nonce, window_label) = {
        let entries = host.entries.lock().unwrap();
        let Some(entry) = entries.get(preview_id) else {
            return;
        };
        (entry.nonce.clone(), entry.window_label.clone())
    };
    let Ok(message) = validate_ipc_message(&nonce, raw) else {
        return;
    };
    match message {
        PreviewIpcMessage::Pick(pick) => {
            if let Ok(mut entries) = host.entries.lock() {
                if let Some(entry) = entries.get_mut(preview_id) {
                    entry.last_viewport = Some(pick.viewport);
                }
            }
            let app_handle = app.clone();
            let id = preview_id.to_string();
            tauri::async_runtime::spawn(async move {
                let capture = capture_preview_internal(
                    &app_handle,
                    &id,
                    Some((pick.rect, pick.viewport)),
                    true,
                    false,
                )
                .await
                .ok();
                let _ = app_handle.emit_to(
                    &window_label,
                    "preview:pick",
                    PreviewPickEvent {
                        preview_id: id,
                        url: pick.url,
                        selector: pick.selector,
                        tag: pick.tag,
                        component_name: pick.component_name,
                        outer_html: pick.outer_html,
                        styles: pick.styles,
                        rect: pick.rect,
                        viewport: pick.viewport,
                        capture,
                    },
                );
            });
        }
        PreviewIpcMessage::ConsoleError(err) => {
            let _ = app.emit_to(
                &window_label,
                "preview:console-error",
                PreviewConsoleErrorEvent {
                    preview_id: preview_id.to_string(),
                    message: err.message,
                    source: err.source,
                    line: err.line,
                    kind: err.kind,
                    method: err.method,
                    status: err.status,
                    duration_ms: err.duration_ms,
                    request_url: err.request_url,
                },
            );
        }
        PreviewIpcMessage::Measure(measure) => {
            if let Ok(mut pending) = host.measures.lock() {
                if let Some(tx) = pending.remove(&measure.request_id) {
                    let _ = tx.send(measure);
                }
            }
        }
    }
}

fn get_child_webview<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Webview<R>, String> {
    let clean_id = sanitize_preview_id(id)?;
    let label = preview_webview_label(&clean_id);
    app.get_webview(&label)
        .ok_or_else(|| format!("Preview \"{clean_id}\" is not open."))
}

pub async fn capture_preview_internal(
    app: &AppHandle,
    id: &str,
    crop: Option<(PreviewBounds, ViewportSize)>,
    save_to_temp: bool,
    return_base64: bool,
) -> Result<PreviewCaptureResult, String> {
    let clean_id = sanitize_preview_id(id)?;
    let webview = get_child_webview(app, &clean_id)?;
    let raw_png = platform::capture_webview_png(&webview).await?;

    let (final_png, width, height) = if let Some((rect, viewport)) = crop {
        crop_png_rect(&raw_png, rect, viewport)?
    } else {
        let (w, h) = png_dimensions(&raw_png)?;
        (raw_png, w, h)
    };

    let byte_size = final_png.len();
    let path = if save_to_temp {
        Some(crate::fs::write_attachment_bytes_sync(
            &format!("preview-{clean_id}.png"),
            &final_png,
        )?)
    } else {
        None
    };
    let data_url = if return_base64 {
        Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&final_png)
        ))
    } else {
        None
    };

    Ok(PreviewCaptureResult {
        path,
        width,
        height,
        byte_size,
        data_url,
    })
}

pub async fn snapshot_selector_internal(
    app: &AppHandle,
    id: &str,
    selector: Option<&str>,
    save_to_temp: bool,
    return_base64: bool,
) -> Result<PreviewCaptureResult, String> {
    let clean_id = sanitize_preview_id(id)?;
    let crop = if let Some(sel) = selector.map(str::trim).filter(|s| !s.is_empty()) {
        let webview = get_child_webview(app, &clean_id)?;
        let req_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel::<MeasurePayload>();
        {
            let host = app.state::<PreviewHost>();
            host.measures.lock().unwrap().insert(req_id.clone(), tx);
        }
        let req_json = serde_json::to_string(&req_id).unwrap_or_default();
        let sel_json = serde_json::to_string(sel).unwrap_or_default();
        let script = format!(
            "window.__pulsePreviewMeasureSelector && window.__pulsePreviewMeasureSelector({req_json}, {sel_json});"
        );
        if let Err(err) = webview.eval(&script) {
            app.state::<PreviewHost>()
                .measures
                .lock()
                .unwrap()
                .remove(&req_id);
            return Err(format!("Failed evaluating selector measurement: {err}"));
        }
        let measured = tokio::time::timeout(std::time::Duration::from_secs(2), rx)
            .await
            .map_err(|_| "Timed out waiting for selector bounds.".to_string())?
            .map_err(|_| "Selector measurement channel closed.".to_string())?;
        measured.rect.map(|r| (r, measured.viewport))
    } else {
        None
    };

    capture_preview_internal(app, &clean_id, crop, save_to_temp, return_base64).await
}

pub fn default_preview_id(host: &PreviewHost) -> Option<String> {
    host.entries.lock().ok()?.keys().next().cloned()
}

pub(crate) fn window_closed<R: Runtime>(app: &AppHandle<R>, window_label: &str) {
    let Some(host) = app.try_state::<PreviewHost>() else {
        return;
    };
    let to_close: Vec<(String, String)> = {
        let mut entries = host.entries.lock().unwrap();
        let ids: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.window_label == window_label)
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| entries.remove(&id).map(|e| (id, e.webview_label)))
            .collect()
    };
    for (_, webview_label) in to_close {
        if let Some(webview) = app.get_webview(&webview_label) {
            let _ = webview.close();
        }
    }
}

pub(crate) fn close_all<R: Runtime>(app: &AppHandle<R>) {
    let Some(host) = app.try_state::<PreviewHost>() else {
        return;
    };
    let to_close: Vec<String> = {
        let mut entries = host.entries.lock().unwrap();
        entries
            .drain()
            .map(|(_, entry)| entry.webview_label)
            .collect()
    };
    for webview_label in to_close {
        if let Some(webview) = app.get_webview(&webview_label) {
            let _ = webview.close();
        }
    }
}

pub(crate) fn open_or_update_preview(
    app: &AppHandle,
    window_label: &str,
    id: &str,
    url: &str,
    bounds: PreviewBounds,
    visible: bool,
) -> Result<String, String> {
    let clean_id = sanitize_preview_id(id)?;
    let parsed_url = validate_preview_url(url)?;
    let webview_label = preview_webview_label(&clean_id);
    let host = app.state::<PreviewHost>();

    if let Some(existing) = app.get_webview(&webview_label) {
        let needs_navigate = {
            let mut entries = host.entries.lock().unwrap();
            let entry = entries.get_mut(&clean_id);
            let changed = entry.as_ref().is_none_or(|e| e.url != parsed_url.as_str());
            if let Some(e) = entry {
                e.url = parsed_url.to_string();
            }
            changed
        };
        let _ = existing.set_position(LogicalPosition::new(bounds.x, bounds.y));
        let _ = existing.set_size(LogicalSize::new(
            bounds.width.max(1.0),
            bounds.height.max(1.0),
        ));
        if visible {
            let _ = existing.show();
        } else {
            let _ = existing.hide();
        }
        if needs_navigate {
            existing
                .navigate(parsed_url)
                .map_err(|err| err.to_string())?;
        }
        return Ok(clean_id);
    }

    let window = app
        .get_window(window_label)
        .ok_or_else(|| format!("Parent window \"{window_label}\" not found."))?;

    let nonce = uuid::Uuid::new_v4().to_string();
    let script = INSPECTOR_TEMPLATE.replace("__PULSE_NONCE__", &nonce);

    let app_for_nav = app.clone();
    let id_for_nav = clean_id.clone();
    let win_for_nav = window_label.to_string();

    let app_for_title = app.clone();
    let id_for_title = clean_id.clone();
    let win_for_title = window_label.to_string();

    let builder = WebviewBuilder::new(&webview_label, WebviewUrl::External(parsed_url.clone()))
        .initialization_script(&script)
        .on_navigation(|target| matches!(target.scheme(), "http" | "https"))
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let url_str = payload.url().to_string();
                if let Some(host) = app_for_nav.try_state::<PreviewHost>() {
                    if let Ok(mut entries) = host.entries.lock() {
                        if let Some(entry) = entries.get_mut(&id_for_nav) {
                            entry.url = url_str.clone();
                        }
                    }
                }
                let _ = app_for_nav.emit_to(
                    &win_for_nav,
                    "preview:navigated",
                    PreviewNavigatedEvent {
                        preview_id: id_for_nav.clone(),
                        url: url_str,
                    },
                );
            }
        })
        .on_document_title_changed(move |_, title| {
            let _ = app_for_title.emit_to(
                &win_for_title,
                "preview:title-changed",
                PreviewTitleEvent {
                    preview_id: id_for_title.clone(),
                    title,
                },
            );
        });

    {
        let mut entries = host.entries.lock().unwrap();
        entries.insert(
            clean_id.clone(),
            PreviewEntry {
                window_label: window_label.to_string(),
                webview_label: webview_label.clone(),
                nonce,
                url: parsed_url.to_string(),
                last_viewport: None,
            },
        );
    }

    let child = window
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
        )
        .map_err(|err| {
            host.entries.lock().unwrap().remove(&clean_id);
            format!("Failed creating embedded preview webview: {err}")
        })?;

    if !visible {
        let _ = child.hide();
    }
    platform::install_ipc_bridge(&child, clean_id.clone(), app.clone());
    Ok(clean_id)
}

#[tauri::command]
pub async fn preview_open(
    window: tauri::Window,
    app: AppHandle,
    id: String,
    url: String,
    bounds: PreviewBounds,
    visible: Option<bool>,
) -> Result<String, String> {
    open_or_update_preview(
        &app,
        window.label(),
        &id,
        &url,
        bounds,
        visible.unwrap_or(true),
    )
}

#[tauri::command]
pub fn preview_sync_bounds(
    app: AppHandle,
    id: String,
    bounds: PreviewBounds,
    visible: bool,
) -> Result<(), String> {
    let webview = get_child_webview(&app, &id)?;
    webview
        .set_position(LogicalPosition::new(bounds.x, bounds.y))
        .map_err(|err| err.to_string())?;
    webview
        .set_size(LogicalSize::new(
            bounds.width.max(1.0),
            bounds.height.max(1.0),
        ))
        .map_err(|err| err.to_string())?;
    if visible {
        webview.show().map_err(|err| err.to_string())?;
    } else {
        webview.hide().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn preview_navigate(
    app: AppHandle,
    id: String,
    action: String,
    url: Option<String>,
) -> Result<(), String> {
    let webview = get_child_webview(&app, &id)?;
    match action.as_str() {
        "url" => {
            let next_url = validate_preview_url(url.as_deref().unwrap_or(""))?;
            webview.navigate(next_url).map_err(|err| err.to_string())
        }
        "reload" => webview.reload().map_err(|err| err.to_string()),
        "back" => webview
            .eval("window.history.back()")
            .map_err(|err| err.to_string()),
        "forward" => webview
            .eval("window.history.forward()")
            .map_err(|err| err.to_string()),
        other => Err(format!("Unknown preview navigate action \"{other}\".")),
    }
}

#[tauri::command]
pub fn preview_set_inspect(app: AppHandle, id: String, enabled: bool) -> Result<(), String> {
    let webview = get_child_webview(&app, &id)?;
    let flag = if enabled { "true" } else { "false" };
    webview
        .eval(format!(
            "window.__pulsePreviewSetInspect && window.__pulsePreviewSetInspect({flag});"
        ))
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn preview_capture(
    app: AppHandle,
    id: String,
    rect: Option<PreviewBounds>,
    viewport: Option<ViewportSize>,
    selector: Option<String>,
    save_to_temp: Option<bool>,
    return_base64: Option<bool>,
) -> Result<PreviewCaptureResult, String> {
    let save = save_to_temp.unwrap_or(true);
    let b64 = return_base64.unwrap_or(false);
    if let Some(sel) = selector.as_deref().filter(|s| !s.trim().is_empty()) {
        return snapshot_selector_internal(&app, &id, Some(sel), save, b64).await;
    }
    let crop = match (rect, viewport) {
        (Some(r), Some(v)) => Some((r, v)),
        (Some(r), None) => {
            let last_vp = app
                .state::<PreviewHost>()
                .entries
                .lock()
                .ok()
                .and_then(|e| e.get(&id).and_then(|entry| entry.last_viewport))
                .unwrap_or(ViewportSize {
                    width: r.width.max(1.0),
                    height: r.height.max(1.0),
                    dpr: 1.0,
                });
            Some((r, last_vp))
        }
        (None, _) => None,
    };
    capture_preview_internal(&app, &id, crop, save, b64).await
}

#[tauri::command]
pub fn preview_close(app: AppHandle, id: String) -> Result<(), String> {
    let clean_id = sanitize_preview_id(&id)?;
    let label = {
        let host = app.state::<PreviewHost>();
        let removed = host
            .entries
            .lock()
            .unwrap()
            .remove(&clean_id)
            .map(|e| e.webview_label);
        removed.unwrap_or_else(|| preview_webview_label(&clean_id))
    };
    if let Some(webview) = app.get_webview(&label) {
        webview.close().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_png(width: u32, height: u32) -> Vec<u8> {
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        for y in 0..height {
            for x in 0..width {
                let idx = ((y * width + x) * 4) as usize;
                pixels[idx] = (x % 256) as u8;
                pixels[idx + 1] = (y % 256) as u8;
                pixels[idx + 2] = 0x55;
                pixels[idx + 3] = 0xFF;
            }
        }
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&pixels).unwrap();
        }
        out
    }

    #[test]
    fn validate_preview_url_allows_http_and_https_only() {
        assert_eq!(
            validate_preview_url("http://localhost:4100/app")
                .unwrap()
                .as_str(),
            "http://localhost:4100/app"
        );
        assert_eq!(
            validate_preview_url("https://example.com")
                .unwrap()
                .as_str(),
            "https://example.com/"
        );
        for bad in [
            "",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<h1>x</h1>",
            "tauri://localhost",
            "monoartifact://123",
        ] {
            assert!(
                validate_preview_url(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
    }

    #[test]
    fn validate_ipc_message_enforces_nonce_and_truncates_bounds() {
        let valid = serde_json::json!({
            "__pulseNonce": "nonce-123",
            "type": "pick",
            "payload": {
                "url": "http://localhost:4100/",
                "selector": "button.primary",
                "tag": "button",
                "componentName": "SubmitButton",
                "outerHtml": "<button>".repeat(1000),
                "styles": { "display": "flex" },
                "rect": { "x": 10.0, "y": 20.0, "width": 100.0, "height": 40.0 },
                "viewport": { "width": 1000.0, "height": 800.0, "dpr": 1.25 }
            }
        })
        .to_string();

        let err = validate_ipc_message("wrong-nonce", &valid).unwrap_err();
        assert!(err.contains("nonce"));

        let parsed = validate_ipc_message("nonce-123", &valid).unwrap();
        match parsed {
            PreviewIpcMessage::Pick(pick) => {
                assert_eq!(pick.outer_html.chars().count(), MAX_OUTER_HTML_LEN);
                assert_eq!(pick.component_name.as_deref(), Some("SubmitButton"));
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }

    #[test]
    fn crop_png_rect_handles_hidpi_scaling_1x_125x_2x() {
        for dpr in [1.0f64, 1.25, 2.0] {
            let vp = ViewportSize {
                width: 400.0,
                height: 200.0,
                dpr,
            };
            let img_w = (vp.width * dpr).round() as u32;
            let img_h = (vp.height * dpr).round() as u32;
            let src = fixture_png(img_w, img_h);
            let rect = PreviewBounds {
                x: 40.0,
                y: 20.0,
                width: 80.0,
                height: 40.0,
            };
            let (cropped, w, h) = crop_png_rect(&src, rect, vp).unwrap();
            assert_eq!(w, (80.0 * dpr).round() as u32);
            assert_eq!(h, (40.0 * dpr).round() as u32);

            let mut decoder = png::Decoder::new(Cursor::new(&cropped))
                .read_info()
                .unwrap();
            let mut pixels = vec![0u8; decoder.output_buffer_size().unwrap()];
            decoder.next_frame(&mut pixels).unwrap();
            let expected_x = (40.0 * dpr) as u8;
            let expected_y = (20.0 * dpr) as u8;
            assert_eq!(&pixels[0..4], &[expected_x, expected_y, 0x55, 0xFF]);
        }
    }

    #[test]
    fn validate_ipc_message_accepts_legacy_and_extended_console_errors() {
        let legacy = serde_json::json!({
            "__pulseNonce": "nonce-1",
            "type": "consoleError",
            "payload": {
                "message": "ReferenceError: foo is not defined",
                "source": "http://localhost:3000/main.js",
                "line": 12
            }
        })
        .to_string();
        match validate_ipc_message("nonce-1", &legacy).unwrap() {
            PreviewIpcMessage::ConsoleError(err) => {
                assert_eq!(err.message, "ReferenceError: foo is not defined");
                assert_eq!(err.kind, None);
                assert_eq!(err.status, None);
            }
            other => panic!("unexpected variant: {other:?}"),
        }

        let network = serde_json::json!({
            "__pulseNonce": "nonce-1",
            "type": "consoleError",
            "payload": {
                "kind": "NETWORK",
                "message": "POST 500 Internal Server Error",
                "method": "post_very_long_method_name",
                "status": 500,
                "durationMs": 42,
                "requestUrl": format!("https://api.example.com/{}", "a".repeat(300))
            }
        })
        .to_string();
        match validate_ipc_message("nonce-1", &network).unwrap() {
            PreviewIpcMessage::ConsoleError(err) => {
                assert_eq!(err.kind.as_deref(), Some("network"));
                assert_eq!(err.method.as_deref(), Some("POST_VERY_LONG_M"));
                assert_eq!(err.status, Some(500));
                assert_eq!(err.duration_ms, Some(42));
                assert_eq!(
                    err.request_url.as_ref().map(|s| s.chars().count()),
                    Some(256)
                );
            }
            other => panic!("unexpected variant: {other:?}"),
        }

        let unknown_kind = serde_json::json!({
            "__pulseNonce": "nonce-1",
            "type": "consoleError",
            "payload": {
                "kind": "unknown_category",
                "message": "Something happened"
            }
        })
        .to_string();
        match validate_ipc_message("nonce-1", &unknown_kind).unwrap() {
            PreviewIpcMessage::ConsoleError(err) => {
                assert_eq!(err.kind, None);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }
}
