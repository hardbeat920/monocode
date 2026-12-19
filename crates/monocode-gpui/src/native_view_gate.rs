//! Centralized overlay visibility gate for native platform subviews
//! (`WKWebView`, `AVPlayerView`) so native views never bleed over GPUI menus,
//! modals, lightboxes, popovers, or inactive windows.
//!
//! Also provides fast macOS CoreGraphics `CGImage` → BGRA conversion shared
//! between HTML Retina snapshots, video posters, and AVIF/TIFF decoding.
use std::cell::Cell;

thread_local! {
    static SHELL_OBSCURED: Cell<bool> = const { Cell::new(false) };
    static CONVERSATION_OBSCURED: Cell<bool> = const { Cell::new(false) };
    static TRANSCRIPT_OBSCURED: Cell<bool> = const { Cell::new(false) };
    static APP_ACTIVE: Cell<bool> = const { Cell::new(true) };
    static WAS_OBSCURED: Cell<bool> = const { Cell::new(false) };
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum GateTransition {
    Unchanged,
    Obscured,
    Revealed,
}

/// Returns `true` whenever any GPUI overlay (menu, modal, popover, lightbox,
/// picker) is open or the application is inactive.
pub(crate) fn is_obscured() -> bool {
    SHELL_OBSCURED.with(Cell::get)
        || CONVERSATION_OBSCURED.with(Cell::get)
        || TRANSCRIPT_OBSCURED.with(Cell::get)
        || !APP_ACTIVE.with(Cell::get)
}

pub(crate) fn set_shell_obscured(obscured: bool) -> GateTransition {
    SHELL_OBSCURED.with(|cell| cell.set(obscured));
    sync_transition()
}

pub(crate) fn set_conversation_obscured(obscured: bool) -> GateTransition {
    CONVERSATION_OBSCURED.with(|cell| cell.set(obscured));
    sync_transition()
}

pub(crate) fn set_transcript_obscured(obscured: bool) -> GateTransition {
    TRANSCRIPT_OBSCURED.with(|cell| cell.set(obscured));
    sync_transition()
}

pub(crate) fn set_app_active(active: bool) -> GateTransition {
    let previous = APP_ACTIVE.with(|cell| cell.replace(active));
    let transition = sync_transition();
    if previous && !active {
        crate::inline_html::suspend_all();
    }
    transition
}

fn sync_transition() -> GateTransition {
    let obscured = is_obscured();
    let previous = WAS_OBSCURED.with(|cell| cell.replace(obscured));
    if !previous && obscured {
        crate::inline_html::hide_all_for_overlay();
        GateTransition::Obscured
    } else if previous && !obscured {
        crate::inline_html::restore_overlay_hidden();
        GateTransition::Revealed
    } else {
        GateTransition::Unchanged
    }
}

/// Fast direct `CGImage` → BGRA pixel extraction on macOS, avoiding slow
/// `TIFFRepresentation()` encode + re-decode roundtrips (~1–3ms vs ~35ms).
#[cfg(target_os = "macos")]
pub(crate) mod cg {
    use std::ffi::c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGImageGetWidth(image: *const c_void) -> usize;
        fn CGImageGetHeight(image: *const c_void) -> usize;
        pub(crate) fn CGImageRetain(image: *const c_void) -> *const c_void;
        pub(crate) fn CGImageRelease(image: *const c_void);
        fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        fn CGColorSpaceRelease(space: *mut c_void);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            bitmap_info: u32,
        ) -> *mut c_void;
        fn CGContextSetInterpolationQuality(context: *mut c_void, quality: i32);
        fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *const c_void);
        fn CGContextRelease(context: *mut c_void);
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }

    /// Thread-safe owned wrapper around a retained `CGImageRef` so pixel
    /// extraction and downscaling can run on a background worker thread.
    pub(crate) struct OwnedCgImage(*const c_void);
    unsafe impl Send for OwnedCgImage {}

    impl OwnedCgImage {
        /// Takes ownership of an already-owned (Create/Copy) `CGImageRef`.
        pub(crate) unsafe fn from_owned(ptr: *const c_void) -> Option<Self> {
            (!ptr.is_null()).then_some(Self(ptr))
        }

        /// Retains a borrowed `CGImageRef`.
        pub(crate) unsafe fn retain(ptr: *const c_void) -> Option<Self> {
            if ptr.is_null() {
                return None;
            }
            unsafe { CGImageRetain(ptr) };
            Some(Self(ptr))
        }

        /// Rasterize the `CGImage` directly into a BGRA `RgbaImage` capped to
        /// `max_side` on its longer dimension. Safe to call off the main thread.
        pub(crate) fn into_bgra(self, max_side: u32) -> Option<(image::RgbaImage, u32, u32)> {
            let max_side = max_side.max(64);
            unsafe {
                let natural_w = CGImageGetWidth(self.0) as u32;
                let natural_h = CGImageGetHeight(self.0) as u32;
                if natural_w == 0 || natural_h == 0 {
                    return None;
                }
                let longest = natural_w.max(natural_h);
                let (tw, th) = if longest > max_side {
                    let scale = f64::from(max_side) / f64::from(longest);
                    (
                        ((f64::from(natural_w) * scale).round() as u32).max(1),
                        ((f64::from(natural_h) * scale).round() as u32).max(1),
                    )
                } else {
                    (natural_w, natural_h)
                };

                let bytes_per_row = (tw as usize).checked_mul(4)?;
                let total_bytes = bytes_per_row.checked_mul(th as usize)?;
                let mut buffer = vec![0u8; total_bytes];

                let space = CGColorSpaceCreateDeviceRGB();
                if space.is_null() {
                    return None;
                }
                // kCGBitmapByteOrder32Little (2 << 12) | kCGImageAlphaPremultipliedFirst (2)
                // produces [B, G, R, A] bytes in memory on little-endian macOS.
                const BITMAP_BGRA_PREMUL: u32 = (2 << 12) | 2;
                let ctx = CGBitmapContextCreate(
                    buffer.as_mut_ptr().cast::<c_void>(),
                    tw as usize,
                    th as usize,
                    8,
                    bytes_per_row,
                    space,
                    BITMAP_BGRA_PREMUL,
                );
                CGColorSpaceRelease(space);
                if ctx.is_null() {
                    return None;
                }
                // kCGInterpolationHigh = 3
                CGContextSetInterpolationQuality(ctx, 3);
                CGContextDrawImage(
                    ctx,
                    CGRect {
                        origin: CGPoint { x: 0.0, y: 0.0 },
                        size: CGSize {
                            width: f64::from(tw),
                            height: f64::from(th),
                        },
                    },
                    self.0,
                );
                CGContextRelease(ctx);

                // Unpremultiply translucent pixels so GPUI straight-alpha BGRA
                // matches `image::RgbaImage`. Opaque pixels (a == 255) skip math.
                for px in buffer.as_chunks_mut::<4>().0 {
                    let a = px[3];
                    if a > 0 && a < 255 {
                        let a32 = u32::from(a);
                        px[0] = ((u32::from(px[0]) * 255 + a32 / 2) / a32).min(255) as u8;
                        px[1] = ((u32::from(px[1]) * 255 + a32 / 2) / a32).min(255) as u8;
                        px[2] = ((u32::from(px[2]) * 255 + a32 / 2) / a32).min(255) as u8;
                    }
                }

                let image = image::RgbaImage::from_raw(tw, th, buffer)?;
                Some((image, natural_w, natural_h))
            }
        }
    }

    impl Drop for OwnedCgImage {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CGImageRelease(self.0) };
            }
        }
    }

    /// Decode platform-native image formats (AVIF, TIFF) via `NSImage` +
    /// `CGImage` directly into BGRA without TIFF re-encoding.
    pub(crate) fn decode_nsimage_bgra(
        bytes: &[u8],
        max_side: u32,
    ) -> Option<(image::RgbaImage, u32, u32)> {
        use objc2::{AnyThread, msg_send};
        use objc2_app_kit::NSImage;
        use objc2_foundation::NSData;

        let data = NSData::with_bytes(bytes);
        let ns_image = NSImage::initWithData(NSImage::alloc(), &data)?;
        let cg_ptr: *const c_void = unsafe {
            msg_send![
                &ns_image,
                CGImageForProposedRect: std::ptr::null_mut::<c_void>(),
                context: std::ptr::null_mut::<c_void>(),
                hints: std::ptr::null_mut::<c_void>()
            ]
        };
        let owned = unsafe { OwnedCgImage::retain(cg_ptr)? };
        owned.into_bgra(max_side)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gate_combines_shell_conversation_transcript_and_app_activity() {
        set_shell_obscured(false);
        set_conversation_obscured(false);
        set_transcript_obscured(false);
        set_app_active(true);
        assert!(!is_obscured());
        assert_eq!(set_shell_obscured(false), GateTransition::Unchanged);

        assert_eq!(set_shell_obscured(true), GateTransition::Obscured);
        assert!(is_obscured());
        assert_eq!(set_shell_obscured(true), GateTransition::Unchanged);
        assert_eq!(set_shell_obscured(false), GateTransition::Revealed);
        assert!(!is_obscured());

        assert_eq!(set_conversation_obscured(true), GateTransition::Obscured);
        assert!(is_obscured());
        assert_eq!(set_conversation_obscured(false), GateTransition::Revealed);
        assert!(!is_obscured());

        assert_eq!(set_transcript_obscured(true), GateTransition::Obscured);
        assert!(is_obscured());
        assert_eq!(set_transcript_obscured(false), GateTransition::Revealed);
        assert!(!is_obscured());

        assert_eq!(set_app_active(false), GateTransition::Obscured);
        assert!(is_obscured());
        assert_eq!(set_app_active(true), GateTransition::Revealed);
        assert!(!is_obscured());

        // Overlapping gates only reveal once the last obscuring gate clears.
        assert_eq!(set_shell_obscured(true), GateTransition::Obscured);
        assert_eq!(set_conversation_obscured(true), GateTransition::Unchanged);
        assert_eq!(set_shell_obscured(false), GateTransition::Unchanged);
        assert!(is_obscured());
        assert_eq!(set_conversation_obscured(false), GateTransition::Revealed);
        assert!(!is_obscured());
    }
}
