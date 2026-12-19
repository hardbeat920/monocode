use tauri::{AppHandle, Webview};

pub(crate) fn install_ipc_bridge(_webview: &Webview, _preview_id: String, _app: AppHandle) {}

pub(crate) async fn capture_webview_png(_webview: &Webview) -> Result<Vec<u8>, String> {
    Err("Native preview screenshot capture is not implemented on Linux yet.".into())
}
