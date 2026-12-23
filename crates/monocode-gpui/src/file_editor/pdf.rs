//! Read-only PDF pages in the normal file pane. Only the current page is
//! rasterized; page work runs off-thread and stale requests cannot replace it.
use super::*;
use gpui::{ScrollHandle, canvas, point};

#[cfg(target_os = "macos")]
mod quartz;

struct Page {
    pixels: image::RgbaImage,
    width: f32,
    height: f32,
    count: usize,
}
fn render_page(bytes: &[u8], page: usize) -> Result<Page, String> {
    #[cfg(target_os = "macos")]
    return quartz::render(bytes, page);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (bytes, page);
        Err("In-app PDF preview is currently available on macOS. Use Open externally on this platform.".into())
    }
}

pub(super) struct PdfPreview {
    path: String,
    bytes: Arc<Vec<u8>>,
    page: usize,
    count: usize,
    image: Option<Arc<RenderImage>>,
    width: f32,
    height: f32,
    zoom: Option<f32>,
    viewport_width: f32,
    scroll: ScrollHandle,
    loading: bool,
    error: Option<String>,
    revision: u64,
    task: Option<Task<()>>,
}
impl PdfPreview {
    pub(super) fn new(path: String, bytes: Vec<u8>, cx: &mut Context<Self>) -> Self {
        cx.on_release(|this, cx| this.clear_image(cx)).detach();
        let mut this = Self {
            path,
            bytes: Arc::new(bytes),
            page: 0,
            count: 0,
            image: None,
            width: 1.,
            height: 1.,
            zoom: None,
            viewport_width: 600.,
            scroll: ScrollHandle::new(),
            loading: false,
            error: None,
            revision: 0,
            task: None,
        };
        this.load(0, cx);
        this
    }
    pub(super) fn same_bytes(&self, bytes: &[u8]) -> bool {
        self.bytes.as_slice() == bytes
    }
    fn clear_image(&mut self, cx: &mut App) {
        if let Some(image) = self.image.take() {
            cx.drop_image(image, None);
        }
    }
    fn load(&mut self, page: usize, cx: &mut Context<Self>) {
        self.revision += 1;
        let revision = self.revision;
        self.page = page;
        self.loading = true;
        self.error = None;
        self.clear_image(cx);
        self.scroll.set_offset(point(px(0.), px(0.)));
        let bytes = self.bytes.clone();
        let work = cx
            .background_executor()
            .spawn(async move { render_page(&bytes, page) });
        self.task = Some(cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                if this.revision != revision {
                    return;
                }
                this.loading = false;
                match result {
                    Ok(mut page) => {
                        this.width = page.width;
                        this.height = page.height;
                        this.count = page.count;
                        // GPUI's renderer consumes premultiplied BGRA pixels.
                        for pixel in page.pixels.pixels_mut() {
                            pixel.0.swap(0, 2);
                        }
                        this.image = Some(Arc::new(RenderImage::new(vec![image::Frame::new(
                            page.pixels,
                        )])));
                    }
                    Err(error) => this.error = Some(error),
                }
                cx.notify();
            });
        }));
        cx.notify();
    }
    fn scale(&self) -> f32 {
        self.zoom
            .unwrap_or_else(|| (self.viewport_width - 32.).max(1.) / self.width)
    }
    fn zoom_by(&mut self, multiplier: f32, cx: &mut Context<Self>) {
        self.zoom = Some((self.scale() * multiplier).clamp(0.25, 4.));
        cx.notify();
    }
}
fn control(id: &'static str, label: &'static str, enabled: bool) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .debug_selector(move || id.into())
        .role(Role::Button)
        .aria_label(label)
        .px_2()
        .py_1()
        .rounded_md()
        .text_size(px(12.))
        .flex_shrink_0()
        .opacity(if enabled { 1. } else { 0.35 })
        .when(enabled, |d| {
            d.cursor_pointer().hover(|d| d.bg(content(0.1)))
        })
        .child(label)
}
impl gpui::Render for PdfPreview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let previous = !self.loading && self.page > 0;
        let next = !self.loading && self.page + 1 < self.count;
        let toolbar = div()
            .flex()
            .items_center()
            .flex_wrap()
            .flex_shrink_0()
            .gap_1()
            .p_2()
            .border_b_1()
            .border_color(content(0.08))
            .text_color(content(0.8))
            .child(
                control("pdf-previous", "Previous page", previous).on_click(cx.listener(
                    move |this, _, _, cx| {
                        if previous {
                            this.load(this.page - 1, cx);
                        }
                    },
                )),
            )
            .child(
                div()
                    .id("pdf-page-number")
                    .role(Role::Label)
                    .text_size(px(12.))
                    .child(if self.count == 0 {
                        "PDF".into()
                    } else {
                        format!("{} / {}", self.page + 1, self.count)
                    }),
            )
            .child(control("pdf-next", "Next page", next).on_click(cx.listener(
                move |this, _, _, cx| {
                    if next {
                        this.load(this.page + 1, cx);
                    }
                },
            )))
            .child(
                control("pdf-zoom-out", "−", true)
                    .aria_label("Zoom out PDF")
                    .on_click(cx.listener(|this, _, _, cx| this.zoom_by(0.8, cx))),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .child(format!("{:.0}%", self.scale() * 100.)),
            )
            .child(
                control("pdf-zoom-in", "+", true)
                    .aria_label("Zoom in PDF")
                    .on_click(cx.listener(|this, _, _, cx| this.zoom_by(1.25, cx))),
            )
            .child(control("pdf-fit", "Fit width", true).on_click(cx.listener(
                |this, _, _, cx| {
                    this.zoom = None;
                    cx.notify();
                },
            )));
        let body = if let Some(image) = &self.image {
            let scale = self.scale();
            div()
                .w(px((self.width * scale + 32.).max(self.viewport_width)))
                .p_4()
                .flex()
                .justify_center()
                .child(
                    img(ImageSource::Render(image.clone()))
                        .w(px(self.width * scale))
                        .h(px(self.height * scale))
                        .object_fit(ObjectFit::Contain),
                )
                .into_any_element()
        } else {
            div()
                .p_4()
                .text_size(px(13.))
                .text_color(content(0.65))
                .child(
                    self.error
                        .clone()
                        .unwrap_or_else(|| "Loading PDF page…".into()),
                )
                .when(self.error.is_some(), |d| {
                    d.child(
                        control("pdf-retry", "Retry PDF preview", true)
                            .on_click(cx.listener(|this, _, _, cx| this.load(this.page, cx))),
                    )
                })
                .into_any_element()
        };
        let toolbar = toolbar.when(
            !monocode_core::files::remote::is_remote(std::path::Path::new(&self.path)),
            |toolbar| {
                toolbar.child(
                    control("pdf-open-external", "Open externally", true).on_click(cx.listener(
                        |this, _, _, cx| {
                            cx.open_url(&format!(
                                "file://{}",
                                this.path
                                    .replace('%', "%25")
                                    .replace(' ', "%20")
                                    .replace('#', "%23")
                                    .replace('?', "%3F")
                            ));
                        },
                    )),
                )
            },
        );
        let view = cx.entity().downgrade();
        div()
            .id("pdf-preview")
            .debug_selector(|| "pdf-preview".into())
            .size_full()
            .min_w_0()
            .flex()
            .flex_col()
            .overflow_hidden()
            .child(toolbar)
            .child(
                div()
                    .id("pdf-scroll")
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .overflow_scroll()
                    .track_scroll(&self.scroll)
                    .child(
                        canvas(
                            move |bounds, _, cx| {
                                let _ = view.update(cx, |this, cx| {
                                    let width = bounds.size.width.as_f32();
                                    if width > 0. && (this.viewport_width - width).abs() > 0.5 {
                                        this.viewport_width = width;
                                        cx.notify();
                                    }
                                });
                            },
                            |_, _, _, _| {},
                        )
                        .absolute()
                        .size_full(),
                    )
                    .child(body),
            )
    }
}

#[cfg(test)]
pub(super) fn test_pdf() -> Vec<u8> {
    test_pdf_dimensions(200, 300)
}
#[cfg(test)]
fn test_pdf_dimensions(width: u32, height: u32) -> Vec<u8> {
    // Two pages with different sizes; asymmetric colors expose orientation
    // and channel-order mistakes. Page two has a quarter-turn rotation.
    let stream = "1 0 0 rg 0 250 50 50 re f\n0 0 1 rg 0 0 50 50 re f\n0 g BT /F1 18 Tf 55 150 Td (PDF preview) Tj ET\n";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>"),
        format!("<< /Length {} >>\nstream\n{}endstream", stream.len(), stream),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Rotate 90 /Resources << >> /Contents 6 0 R >>".into(),
        format!("<< /Length {} >>\nstream\n{}endstream", "0 1 0 rg 0 0 300 200 re f\n".len(), "0 1 0 rg 0 0 300 200 re f\n"),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", index + 1, object));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use gpui::{TestAppContext, VisualTestContext};
    #[test]
    fn native_pdf_raster_preserves_orientation_colors_rotation_and_bounds() {
        let bytes = test_pdf();
        let first = render_page(&bytes, 0).unwrap();
        if let Ok(path) = std::env::var("MONOCODE_PDF_TEST_OUTPUT") {
            first.pixels.save(path).unwrap();
        }
        assert_eq!(first.count, 2);
        assert_eq!((first.width, first.height), (200., 300.));
        assert_eq!(first.pixels.get_pixel(10, 10).0, [255, 0, 0, 255]);
        assert_eq!(first.pixels.get_pixel(10, 590).0, [0, 0, 255, 255]);
        assert_eq!(first.pixels.get_pixel(350, 350).0, [255, 255, 255, 255]);
        let second = render_page(&bytes, 1).unwrap();
        assert_eq!((second.width, second.height), (200., 300.));
        assert_eq!(second.pixels.get_pixel(100, 100).0, [0, 255, 0, 255]);
        assert!(render_page(&bytes, 2).is_err());
        assert!(render_page(b"%PDF-broken", 0).is_err());
        // An enormous page stays bounded before raster allocation.
        let page = render_page(&test_pdf_dimensions(200_000, 300_000), 0).unwrap();
        assert!(page.pixels.width() <= 2400 && page.pixels.height() <= 2400);
    }
    #[gpui::test]
    fn pdf_controls_navigate_zoom_fit_and_preserve_page_on_unchanged_reload(
        cx: &mut TestAppContext,
    ) {
        let bytes = test_pdf();
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|cx| PdfPreview::new("fixture.pdf".into(), bytes.clone(), cx))
            })
            .unwrap()
        });
        let visual = &mut VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();
        window
            .update(visual, |pdf, _, _| {
                assert_eq!(pdf.count, 2);
                assert!(pdf.image.is_some());
                assert!(pdf.same_bytes(&bytes));
            })
            .unwrap();
        let position = visual.debug_bounds("pdf-next").unwrap().center();
        visual.simulate_click(position, Default::default());
        visual.run_until_parked();
        window
            .update(visual, |pdf, _, _| {
                assert_eq!(pdf.page, 1);
                assert!(pdf.image.is_some());
            })
            .unwrap();
        let position = visual.debug_bounds("pdf-zoom-in").unwrap().center();
        visual.simulate_click(position, Default::default());
        window
            .update(visual, |pdf, _, _| assert!(pdf.zoom.is_some()))
            .unwrap();
        let position = visual.debug_bounds("pdf-fit").unwrap().center();
        visual.simulate_click(position, Default::default());
        window
            .update(visual, |pdf, _, _| assert!(pdf.zoom.is_none()))
            .unwrap();
        let position = visual.debug_bounds("pdf-previous").unwrap().center();
        visual.simulate_click(position, Default::default());
        visual.run_until_parked();
        window
            .update(visual, |pdf, _, _| assert_eq!(pdf.page, 0))
            .unwrap();
    }
}
