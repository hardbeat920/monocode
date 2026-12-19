/// Auto-allow microphone permission requests inside Windows WebView2 so the raw
/// `http://tauri.localhost wants to Use your microphones` browser prompt does not appear.
/// User consent is gated instead by PulseCode's own in-app GUI modal before capture starts.
#[cfg(target_os = "windows")]
pub(crate) fn install_mic_permission(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        };
        use webview2_com::PermissionRequestedEventHandler;

        let Ok(core) = webview.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let handler = PermissionRequestedEventHandler::create(Box::new(
            move |_sender: Option<ICoreWebView2>,
                  args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = Default::default();
                if args.PermissionKind(&mut kind).is_ok()
                    && kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                {
                    let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                }
                Ok(())
            },
        ));
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}
