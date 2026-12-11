//! Core Graphics handles never cross threads. A bounded RGBA raster is the
//! only result returned to the UI; documents and contexts are released here.
use super::Page;
use std::ffi::c_void;
type Ptr = *mut c_void;
#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}
#[repr(C)]
#[derive(Clone, Copy)]
struct Size {
    width: f64,
    height: f64,
}
#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    origin: Point,
    size: Size,
}
#[repr(C)]
struct Transform {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    tx: f64,
    ty: f64,
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFDataCreate(allocator: Ptr, bytes: *const u8, length: isize) -> Ptr;
    fn CFRelease(value: Ptr);
}
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGDataProviderCreateWithCFData(data: Ptr) -> Ptr;
    fn CGDataProviderRelease(provider: Ptr);
    fn CGPDFDocumentCreateWithProvider(provider: Ptr) -> Ptr;
    fn CGPDFDocumentRelease(document: Ptr);
    fn CGPDFDocumentIsUnlocked(document: Ptr) -> bool;
    fn CGPDFDocumentGetNumberOfPages(document: Ptr) -> usize;
    fn CGPDFDocumentGetPage(document: Ptr, page: usize) -> Ptr;
    fn CGPDFPageGetBoxRect(page: Ptr, box_type: i32) -> Rect;
    fn CGPDFPageGetRotationAngle(page: Ptr) -> i32;
    fn CGPDFPageGetDrawingTransform(
        page: Ptr,
        box_type: i32,
        rect: Rect,
        rotate: i32,
        preserve: bool,
    ) -> Transform;
    fn CGColorSpaceCreateDeviceRGB() -> Ptr;
    fn CGColorSpaceRelease(space: Ptr);
    fn CGBitmapContextCreate(
        data: Ptr,
        width: usize,
        height: usize,
        bits: usize,
        stride: usize,
        space: Ptr,
        info: u32,
    ) -> Ptr;
    fn CGContextRelease(context: Ptr);
    fn CGContextScaleCTM(context: Ptr, x: f64, y: f64);
    fn CGContextConcatCTM(context: Ptr, transform: Transform);
    fn CGContextDrawPDFPage(context: Ptr, page: Ptr);
}
struct Owned(Ptr, unsafe extern "C" fn(Ptr));
impl Owned {
    fn new(ptr: Ptr, release: unsafe extern "C" fn(Ptr)) -> Result<Self, String> {
        if ptr.is_null() {
            Err("Could not decode this PDF.".into())
        } else {
            Ok(Self(ptr, release))
        }
    }
}
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { (self.1)(self.0) }
    }
}

pub(super) fn render(bytes: &[u8], index: usize) -> Result<Page, String> {
    // All native references are scoped to this call and the bitmap buffer
    // outlives its context. Limits apply before allocating raster memory.
    unsafe {
        let data = Owned::new(
            CFDataCreate(std::ptr::null_mut(), bytes.as_ptr(), bytes.len() as isize),
            CFRelease,
        )?;
        let provider = Owned::new(
            CGDataProviderCreateWithCFData(data.0),
            CGDataProviderRelease,
        )?;
        let document = Owned::new(
            CGPDFDocumentCreateWithProvider(provider.0),
            CGPDFDocumentRelease,
        )?;
        if !CGPDFDocumentIsUnlocked(document.0) {
            return Err("This PDF requires a password. Use Open externally to unlock it.".into());
        }
        let count = CGPDFDocumentGetNumberOfPages(document.0);
        if count == 0 || count > 10_000 || index >= count {
            return Err("PDF page is unavailable or the document exceeds 10,000 pages.".into());
        }
        let page = CGPDFDocumentGetPage(document.0, index + 1);
        if page.is_null() {
            return Err("Could not load this PDF page.".into());
        }
        let bounds = CGPDFPageGetBoxRect(page, 1);
        let (mut width, mut height) = (bounds.size.width, bounds.size.height);
        if CGPDFPageGetRotationAngle(page).rem_euclid(180) == 90 {
            std::mem::swap(&mut width, &mut height);
        }
        if !bounds.origin.x.is_finite()
            || !bounds.origin.y.is_finite()
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.
            || height <= 0.
            || width > 1_000_000.
            || height > 1_000_000.
        {
            return Err("PDF page has invalid dimensions.".into());
        }
        let scale = (2400. / width.max(height)).min(2.);
        let (w, h) = (
            (width * scale).ceil().max(1.) as u32,
            (height * scale).ceil().max(1.) as u32,
        );
        let mut pixels = image::RgbaImage::from_pixel(w, h, image::Rgba([255, 255, 255, 255]));
        let space = Owned::new(CGColorSpaceCreateDeviceRGB(), CGColorSpaceRelease)?;
        // Premultiplied-last, 32-bit big-endian gives RGBA byte order.
        let context = Owned::new(
            CGBitmapContextCreate(
                pixels.as_mut_ptr().cast(),
                w as usize,
                h as usize,
                8,
                w as usize * 4,
                space.0,
                1 | (4 << 12),
            ),
            CGContextRelease,
        )?;
        CGContextScaleCTM(context.0, w as f64 / width, h as f64 / height);
        CGContextConcatCTM(
            context.0,
            CGPDFPageGetDrawingTransform(
                page,
                1,
                Rect {
                    origin: Point { x: 0., y: 0. },
                    size: Size { width, height },
                },
                0,
                true,
            ),
        );
        CGContextDrawPDFPage(context.0, page);
        drop(context);
        Ok(Page {
            pixels,
            width: width as f32,
            height: height as f32,
            count,
        })
    }
}
