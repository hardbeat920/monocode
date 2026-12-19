//! Shared macOS `AVPlayerView` host and off-thread `AVAssetImageGenerator`
//! poster extraction, used by both `file_editor::media` and inline transcript
//! video cards.
#[cfg(target_os = "macos")]
use gpui::{AnyElement, Bounds, Pixels, canvas, prelude::*};
#[cfg(target_os = "macos")]
use objc2::{
    MainThreadMarker, MainThreadOnly, class, msg_send,
    rc::{Allocated, Retained},
    runtime::AnyObject,
};
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSView, NSWindowOrderingMode};
#[cfg(target_os = "macos")]
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSURL};
#[cfg(target_os = "macos")]
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
#[cfg(target_os = "macos")]
use std::{cell::RefCell, ffi::c_void, path::Path, rc::Rc};

#[cfg(target_os = "macos")]
#[link(name = "AVKit", kind = "framework")]
unsafe extern "C" {}
#[cfg(target_os = "macos")]
#[link(name = "AVFoundation", kind = "framework")]
unsafe extern "C" {}

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
#[repr(C)]
struct MediaTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}
#[cfg(target_os = "macos")]
unsafe impl objc2::Encode for MediaTime {
    const ENCODING: objc2::Encoding = objc2::Encoding::Struct(
        "?",
        &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING],
    );
}
#[cfg(target_os = "macos")]
unsafe impl objc2::RefEncode for MediaTime {
    const ENCODING_REF: objc2::Encoding =
        objc2::Encoding::Pointer(&<Self as objc2::Encode>::ENCODING);
}

#[cfg(target_os = "macos")]
const CM_TIME_ZERO: MediaTime = MediaTime {
    value: 0,
    timescale: 600,
    flags: 1, // kCMTimeFlags_Valid
    epoch: 0,
};

#[cfg(target_os = "macos")]
struct Hosted {
    clip: Retained<NSView>,
    view: Retained<NSView>,
    player: Retained<AnyObject>,
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
pub(crate) struct Video {
    path: String,
    host: Rc<RefCell<Option<Hosted>>>,
}

#[cfg(target_os = "macos")]
impl Video {
    pub(crate) fn new(path: String) -> Self {
        Self {
            path,
            host: Rc::new(RefCell::new(None)),
        }
    }

    pub(crate) fn play(&self) {
        if let Some(host) = self.host.borrow().as_ref() {
            unsafe {
                let _: () = msg_send![&host.player, play];
            }
        }
    }

    pub(crate) fn pause(&self) {
        if let Some(host) = self.host.borrow().as_ref() {
            unsafe {
                let _: () = msg_send![&host.player, pause];
            }
        }
    }

    pub(crate) fn hide(&self) {
        self.pause();
        if let Some(host) = self.host.borrow().as_ref() {
            host.clip.setHidden(true);
        }
    }

    pub(crate) fn metadata(&self) -> Option<(u32, u32, f64, bool)> {
        let host = self.host.borrow();
        let host = host.as_ref()?;
        unsafe {
            let item: Option<Retained<AnyObject>> = msg_send![&host.player, currentItem];
            let item = item?;
            let status: isize = msg_send![&item, status];
            if status == 0 {
                return None;
            }
            let size: NSSize = msg_send![&item, presentationSize];
            let time: MediaTime = msg_send![&item, duration];
            Some((
                size.width as u32,
                size.height as u32,
                if time.timescale > 0 {
                    time.value as f64 / time.timescale as f64
                } else {
                    0.
                },
                status == -1,
            ))
        }
    }

    pub(crate) fn element(&self) -> AnyElement {
        self.element_clipped(None, false)
    }

    pub(crate) fn element_clipped(
        &self,
        extra_clip: Option<Bounds<Pixels>>,
        obscured: bool,
    ) -> AnyElement {
        let host = self.host.clone();
        let path = self.path.clone();
        canvas(
            |_, _, _| {},
            move |bounds, _, window, _| {
                let Ok(handle) = HasWindowHandle::window_handle(window) else {
                    return;
                };
                let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
                    return;
                };
                let parent = unsafe { &*handle.ns_view.as_ptr().cast::<NSView>() };
                let zoom = window.content_zoom();
                let mut mask = window.content_mask().bounds;
                if let Some(extra) = extra_clip {
                    mask = mask.intersect(&extra);
                }
                let clipped = bounds.intersect(&mask).map(|v| v * zoom);
                let bounds = bounds.map(|v| v * zoom);
                let mut host = host.borrow_mut();
                if obscured
                    || clipped.size.width <= gpui::px(0.)
                    || clipped.size.height <= gpui::px(0.)
                {
                    if let Some(host) = host.as_ref() {
                        if obscured {
                            unsafe {
                                let _: () = msg_send![&host.player, pause];
                            }
                        }
                        if !host.clip.isHidden() {
                            host.clip.setHidden(true);
                        }
                    }
                    return;
                }
                let y = if parent.isFlipped() {
                    f64::from(clipped.top())
                } else {
                    parent.bounds().size.height - f64::from(clipped.bottom())
                };
                let rect = NSRect::new(
                    NSPoint::new(f64::from(clipped.left()), y),
                    NSSize::new(
                        f64::from(clipped.size.width),
                        f64::from(clipped.size.height),
                    ),
                );
                let video_rect = NSRect::new(
                    NSPoint::new(
                        f64::from(bounds.left() - clipped.left()),
                        f64::from(clipped.bottom() - bounds.bottom()),
                    ),
                    NSSize::new(f64::from(bounds.size.width), f64::from(bounds.size.height)),
                );
                if host.is_none() {
                    let Some(mtm) = MainThreadMarker::new() else {
                        return;
                    };
                    unsafe {
                        let clip = NSView::initWithFrame(NSView::alloc(mtm), rect);
                        clip.setWantsLayer(true);
                        clip.setClipsToBounds(true);
                        let allocated: Allocated<NSView> = msg_send![class!(AVPlayerView), alloc];
                        let view: Retained<NSView> =
                            msg_send![allocated, initWithFrame: video_rect];
                        let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
                        let player: Retained<AnyObject> =
                            msg_send![class!(AVPlayer), playerWithURL: &*url];
                        let _: () = msg_send![&view, setPlayer: &*player];
                        let _: () = msg_send![&view, setControlsStyle: 1isize];
                        let _: () = msg_send![&view, setShowsFullScreenToggleButton: false];
                        let _: () = msg_send![
                            &view,
                            setVideoGravity: &*NSString::from_str("AVLayerVideoGravityResizeAspect")
                        ];
                        clip.addSubview(&view);
                        *host = Some(Hosted { clip, view, player });
                    }
                }
                if let Some(host) = host.as_ref() {
                    // Reparenting or resetting an unchanged frame on every GPUI
                    // paint resets AVPlayerView's hover tracking and hides controls.
                    if unsafe { host.clip.superview() }
                        .as_deref()
                        .is_none_or(|view| !std::ptr::eq(view, parent))
                    {
                        parent.addSubview_positioned_relativeTo(
                            &host.clip,
                            NSWindowOrderingMode::Above,
                            None,
                        );
                    }
                    if host.clip.frame() != rect {
                        host.clip.setFrame(rect);
                    }
                    if host.view.frame() != video_rect {
                        host.view.setFrame(video_rect);
                    }
                    if host.clip.isHidden() {
                        host.clip.setHidden(false);
                    }
                }
            },
        )
        .size_full()
        .into_any_element()
    }
}

#[cfg(target_os = "macos")]
impl Drop for Video {
    fn drop(&mut self) {
        if let Some(host) = self.host.borrow_mut().take() {
            unsafe {
                let _: () = msg_send![&host.player, pause];
            }
            host.clip.removeFromSuperview();
        }
    }
}

/// Extract a crisp poster thumbnail + duration off-thread using macOS
/// `AVAssetImageGenerator` (zero `NSView` overhead while scrolling).
#[cfg(target_os = "macos")]
pub(crate) fn extract_poster_bgra(
    path: &Path,
    max_side: u32,
) -> Option<(image::RgbaImage, u32, u32, f64)> {
    let path_str = path.to_str()?;
    unsafe {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));
        let asset: Option<Retained<AnyObject>> = msg_send![class!(AVURLAsset), assetWithURL: &*url];
        let asset = asset?;
        let duration_time: MediaTime = msg_send![&asset, duration];
        let duration = if duration_time.timescale > 0 {
            (duration_time.value as f64 / duration_time.timescale as f64).max(0.0)
        } else {
            0.0
        };
        let generator: Option<Retained<AnyObject>> =
            msg_send![class!(AVAssetImageGenerator), assetImageGeneratorWithAsset: &*asset];
        let generator = generator?;
        let _: () = msg_send![&generator, setAppliesPreferredTrackTransform: true];
        let max_size = NSSize::new(f64::from(max_side), f64::from(max_side));
        let _: () = msg_send![&generator, setMaximumSize: max_size];

        // Try ~0.5s in (if video is > 1s) to avoid black fade-in first frames; fall back to 0s.
        let sample_time = if duration > 1.0 {
            MediaTime {
                value: 300,
                timescale: 600,
                flags: 1,
                epoch: 0,
            }
        } else {
            CM_TIME_ZERO
        };

        let mut error: *mut AnyObject = std::ptr::null_mut();
        let mut cg_ptr: *const c_void = msg_send![
            &generator,
            copyCGImageAtTime: sample_time,
            actualTime: std::ptr::null_mut::<MediaTime>(),
            error: &mut error
        ];
        if cg_ptr.is_null() && sample_time.value != 0 {
            error = std::ptr::null_mut();
            cg_ptr = msg_send![
                &generator,
                copyCGImageAtTime: CM_TIME_ZERO,
                actualTime: std::ptr::null_mut::<MediaTime>(),
                error: &mut error
            ];
        }
        let owned = crate::native_view_gate::cg::OwnedCgImage::from_owned(cg_ptr)?;
        let (bgra, nw, nh) = owned.into_bgra(max_side)?;
        Some((bgra, nw, nh, duration))
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2::{Encode, sel};
    #[test]
    fn native_player_metadata_encodings_match_avfoundation() {
        let item = class!(AVPlayerItem);
        for (selector, expected) in [
            (sel!(duration), MediaTime::ENCODING),
            (sel!(presentationSize), NSSize::ENCODING),
            (sel!(status), isize::ENCODING),
        ] {
            let method = item
                .instance_method(selector)
                .expect("AVPlayerItem metadata selector");
            let actual = method.return_type();
            let actual = actual.to_str().unwrap();
            assert!(
                expected.equivalent_to_str(actual),
                "{selector}: expected {expected}, actual {actual}"
            );
        }
    }
}
