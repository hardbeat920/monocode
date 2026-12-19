use std::sync::mpsc;

use block2::RcBlock;
use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{msg_send, sel};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError, NSObject, NSString};
use tauri::{AppHandle, Webview};

fn ensure_handler_class() -> &'static AnyClass {
    static ONCE: std::sync::OnceLock<&'static AnyClass> = std::sync::OnceLock::new();
    *ONCE.get_or_init(|| {
        let superclass = NSObject::class();
        let mut builder = ClassBuilder::new(c"PulsePreviewScriptMessageHandler", superclass)
            .expect("register PulsePreviewScriptMessageHandler");

        extern "C" fn handle_script_message(
            this: &AnyObject,
            _sel: Sel,
            _controller: &AnyObject,
            message: &AnyObject,
        ) {
            unsafe {
                let ptr_ptr: *const std::ffi::c_void = *this
                    .class()
                    .instance_variable(c"_ctx")
                    .unwrap()
                    .load_ptr(this);
                if ptr_ptr.is_null() {
                    return;
                }
                let ctx = &*(ptr_ptr as *const (AppHandle, String));
                let body: *mut AnyObject = msg_send![message, body];
                if body.is_null() {
                    return;
                }
                let utf8: *const std::ffi::c_char = msg_send![body, UTF8String];
                if utf8.is_null() {
                    return;
                }
                if let Ok(raw) = std::ffi::CStr::from_ptr(utf8).to_str() {
                    super::handle_raw_ipc_message(&ctx.0, &ctx.1, raw);
                }
            }
        }

        extern "C" fn dealloc(this: &mut AnyObject, _sel: Sel) {
            unsafe {
                if let Some(ivar) = this.class().instance_variable(c"_ctx") {
                    let ptr: *mut (AppHandle, String) =
                        *ivar.load::<*mut (AppHandle, String)>(this);
                    if !ptr.is_null() {
                        drop(Box::from_raw(ptr));
                    }
                }
                let superclass = NSObject::class();
                let _: () = msg_send![super(this, superclass), dealloc];
            }
        }

        builder.add_ivar::<*mut std::ffi::c_void>(c"_ctx");
        unsafe {
            builder.add_method(
                sel!(userContentController:didReceiveScriptMessage:),
                handle_script_message as extern "C" fn(&AnyObject, Sel, &AnyObject, &AnyObject),
            );
            builder.add_method(sel!(dealloc), dealloc as extern "C" fn(&mut AnyObject, Sel));
        }
        builder.register()
    })
}

pub(crate) fn install_ipc_bridge(webview: &Webview, preview_id: String, app: AppHandle) {
    let _ = webview.with_webview(move |wv| unsafe {
        let wk: *mut AnyObject = wv.inner().cast();
        if wk.is_null() {
            return;
        }
        let config: *mut AnyObject = msg_send![wk, configuration];
        if config.is_null() {
            return;
        }
        let ucc: *mut AnyObject = msg_send![config, userContentController];
        if ucc.is_null() {
            return;
        }
        let cls = ensure_handler_class();
        let handler: *mut AnyObject = msg_send![cls, new];
        if handler.is_null() {
            return;
        }
        let boxed = Box::into_raw(Box::new((app, preview_id)));
        if let Some(ivar) = (*handler).class().instance_variable(c"_ctx") {
            *ivar.load_mut::<*mut std::ffi::c_void>(&mut *handler) = boxed.cast();
        }
        let name = NSString::from_str("__pulsePreview");
        let _: () = msg_send![ucc, removeScriptMessageHandlerForName: &*name];
        let _: () = msg_send![ucc, addScriptMessageHandler: handler, name: &*name];
        let _: () = msg_send![handler, release];
    });
}

pub(crate) async fn capture_webview_png(webview: &Webview) -> Result<Vec<u8>, String> {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();
    webview
        .with_webview(move |wv| unsafe {
            let wk: *mut AnyObject = wv.inner().cast();
            if wk.is_null() {
                let _ = tx.send(Err("WKWebView handle unavailable.".into()));
                return;
            }
            let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                if !error.is_null() {
                    let desc = (*error).localizedDescription().to_string();
                    let _ = tx.send(Err(format!("WKWebView snapshot failed: {desc}")));
                    return;
                }
                if image.is_null() {
                    let _ = tx.send(Err("WKWebView snapshot returned empty image.".into()));
                    return;
                }
                let Some(tiff) = (*image).TIFFRepresentation() else {
                    let _ = tx.send(Err("WKWebView TIFFRepresentation failed.".into()));
                    return;
                };
                let Some(rep) = NSBitmapImageRep::imageRepWithData(&tiff) else {
                    let _ = tx.send(Err("WKWebView NSBitmapImageRep decode failed.".into()));
                    return;
                };
                let empty_dict = NSDictionary::new();
                let Some(png_data) =
                    rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &empty_dict)
                else {
                    let _ = tx.send(Err("WKWebView PNG encoding failed.".into()));
                    return;
                };
                let bytes =
                    std::slice::from_raw_parts(msg_send![&*png_data, bytes], png_data.length())
                        .to_vec();
                let _ = tx.send(Ok(bytes));
            });
            let null_cfg: *const AnyObject = std::ptr::null();
            let _: () =
                msg_send![wk, takeSnapshotWithConfiguration: null_cfg, completionHandler: &*block];
        })
        .map_err(|err| err.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "Timed out waiting for WKWebView snapshot.".to_string())?
    })
    .await
    .map_err(|err| err.to_string())?
}
