use std::sync::mpsc;

use tauri::{AppHandle, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2WebMessageReceivedEventArgs,
    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
};
use webview2_com::{take_pwstr, CapturePreviewCompletedHandler, WebMessageReceivedEventHandler};
use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::SHCreateMemStream;

pub(crate) fn install_ipc_bridge(webview: &Webview, preview_id: String, app: AppHandle) {
    let _ = webview.with_webview(move |wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let handler = WebMessageReceivedEventHandler::create(Box::new(
            move |_sender: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2WebMessageReceivedEventArgs>| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut pwstr = windows::core::PWSTR::null();
                if args.TryGetWebMessageAsString(&mut pwstr).is_ok() {
                    let raw = take_pwstr(pwstr);
                    super::handle_raw_ipc_message(&app, &preview_id, &raw);
                }
                Ok(())
            },
        ));
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

fn read_all_stream(stream: &IStream) -> Result<Vec<u8>, String> {
    unsafe {
        let _ = stream.Seek(0, STREAM_SEEK_SET, None);
        let mut out = Vec::with_capacity(64 * 1024);
        let mut buf = [0u8; 32 * 1024];
        loop {
            let mut read_len = 0u32;
            let hr = stream.Read(
                buf.as_mut_ptr().cast(),
                buf.len() as u32,
                Some(&mut read_len),
            );
            if hr.is_err() {
                return Err(format!("Failed reading WebView2 preview stream: {hr:?}"));
            }
            if read_len == 0 {
                break;
            }
            out.extend_from_slice(&buf[..read_len as usize]);
        }
        Ok(out)
    }
}

pub(crate) async fn capture_webview_png(webview: &Webview) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |wv| unsafe {
            let core = match wv.controller().CoreWebView2() {
                Ok(core) => core,
                Err(err) => {
                    let _ = tx.send(Err(format!("CoreWebView2 unavailable: {err}")));
                    return;
                }
            };
            let Some(stream) = SHCreateMemStream(None) else {
                let _ = tx.send(Err("Failed to allocate WebView2 preview stream.".into()));
                return;
            };
            let stream_for_cb = stream.clone();
            let tx_cb = tx.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |hr| {
                if let Err(err) = hr {
                    let _ = tx_cb.send(Err(format!("CapturePreview failed: {err}")));
                } else {
                    let _ = tx_cb.send(read_all_stream(&stream_for_cb));
                }
                Ok(())
            }));
            if let Err(err) = core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &handler,
            ) {
                let _ = tx.send(Err(format!("CapturePreview dispatch failed: {err}")));
            }
        })
        .map_err(|err| err.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "Timed out waiting for WebView2 snapshot.".to_string())?
    })
    .await
    .map_err(|err| err.to_string())?
}
