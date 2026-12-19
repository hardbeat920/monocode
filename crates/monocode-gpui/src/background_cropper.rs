//! Interactive pan-and-zoom preview and framing controls for chat backgrounds.
use crate::{
    popover::AnchorSlot,
    project_background::{ProjectBackground, can_pan, pan_framing, zoom_framing},
    theme::*,
};
use gpui::{
    AnyElement, App, Bounds, Context, Corners, CursorStyle, Entity, EventEmitter, FocusHandle,
    MouseButton, MouseDownEvent, MouseMoveEvent, Pixels, Point, Role, SharedString, Subscription,
    Window, canvas, div, point, prelude::*, px, rgb, size,
};
use monocode_core::project_appearance::{Background, Effect, Scope};

pub(crate) enum CropperEvent {
    FramingChanged { x: f32, y: f32, zoom: f32 },
    ChooseImage,
}

#[derive(Clone, Copy)]
struct PanDrag {
    start_mouse: Point<Pixels>,
    start_x: f32,
    start_y: f32,
}

pub(crate) struct BackgroundCropper {
    background: Option<Background>,
    preview: Entity<ProjectBackground>,
    preview_empty: bool,
    height: f32,
    preview_selector: &'static str,
    empty_label: SharedString,
    clickable_empty: bool,
    preview_bounds: AnchorSlot,
    zoom_bounds: AnchorSlot,
    pan_drag: Option<PanDrag>,
    zoom_drag: bool,
    zoom_focus: FocusHandle,
    _preview_events: Subscription,
}
impl EventEmitter<CropperEvent> for BackgroundCropper {}

impl BackgroundCropper {
    pub(crate) fn new(
        height: f32,
        preview_selector: &'static str,
        empty_label: impl Into<SharedString>,
        clickable_empty: bool,
        cx: &mut Context<Self>,
    ) -> Self {
        let preview = cx.new(|_| ProjectBackground::preview());
        let preview_events = cx.observe(&preview, |_, _, cx| cx.notify());
        Self {
            background: None,
            preview,
            preview_empty: true,
            height,
            preview_selector,
            empty_label: empty_label.into(),
            clickable_empty,
            preview_bounds: AnchorSlot::default(),
            zoom_bounds: AnchorSlot::default(),
            pan_drag: None,
            zoom_drag: false,
            zoom_focus: cx.focus_handle(),
            _preview_events: preview_events,
        }
    }

    pub(crate) fn configure(&mut self, background: Option<Background>, cx: &mut Context<Self>) {
        let path_changed =
            self.background.as_ref().map(|b| &b.path) != background.as_ref().map(|b| &b.path);
        if path_changed {
            self.pan_drag = None;
            self.zoom_drag = false;
        }
        if self.background == background {
            return;
        }
        self.background = background;
        cx.notify();
    }

    pub(crate) fn set_preview_empty(&mut self, empty: bool, cx: &mut Context<Self>) {
        if self.preview_empty != empty {
            self.preview_empty = empty;
            cx.notify();
        }
    }

    pub(crate) fn preview_error(&self, cx: &App) -> Option<String> {
        self.preview.read(cx).error.clone()
    }

    fn effective_visible(&self, bg: &Background) -> bool {
        self.preview_empty || bg.scope == Scope::All
    }

    fn can_pan_now(&self, bg: &Background, cx: &App) -> bool {
        if !self.effective_visible(bg) {
            return false;
        }
        let Some(bounds) = self.preview_bounds.get() else {
            return false;
        };
        let Some(image_size) = self.preview.read(cx).image_size() else {
            return false;
        };
        can_pan(bounds.size, image_size, bg.zoom)
    }

    fn emit_framing(&mut self, x: f32, y: f32, zoom: f32, cx: &mut Context<Self>) {
        let x = if x.is_finite() { x.clamp(0., 1.) } else { 0.5 };
        let y = if y.is_finite() { y.clamp(0., 1.) } else { 0.5 };
        let zoom = if zoom.is_finite() {
            ((zoom * 100.).round() / 100.).clamp(Background::MIN_ZOOM, Background::MAX_ZOOM)
        } else {
            Background::MIN_ZOOM
        };
        if let Some(bg) = &mut self.background {
            if (bg.position_x - x).abs() < 1e-4
                && (bg.position_y - y).abs() < 1e-4
                && (bg.zoom - zoom).abs() < 1e-4
            {
                return;
            }
            bg.position_x = x;
            bg.position_y = y;
            bg.zoom = zoom;
            cx.emit(CropperEvent::FramingChanged { x, y, zoom });
            cx.notify();
        }
    }

    fn apply_zoom(
        &mut self,
        next_zoom: f32,
        anchor: Option<Point<Pixels>>,
        cx: &mut Context<Self>,
    ) {
        let Some(bg) = self.background.clone() else {
            return;
        };
        let next_zoom = next_zoom.clamp(Background::MIN_ZOOM, Background::MAX_ZOOM);
        let (x, y, z) = if let (Some(bounds), Some(image_size)) = (
            self.preview_bounds.get(),
            self.preview.read(cx).image_size(),
        ) {
            let (u, v) = anchor.map_or((0.5, 0.5), |pos| {
                (
                    ((pos.x - bounds.left()).as_f32() / bounds.size.width.as_f32().max(1.))
                        .clamp(0., 1.),
                    ((pos.y - bounds.top()).as_f32() / bounds.size.height.as_f32().max(1.))
                        .clamp(0., 1.),
                )
            });
            zoom_framing(
                bounds.size,
                image_size,
                bg.position_x,
                bg.position_y,
                bg.zoom,
                next_zoom,
                u,
                v,
            )
        } else {
            (bg.position_x, bg.position_y, next_zoom)
        };
        self.emit_framing(x, y, z, cx);
    }

    fn set_zoom_from_pointer(&mut self, pointer_x: Pixels, cx: &mut Context<Self>) {
        let Some(bounds) = self.zoom_bounds.get() else {
            return;
        };
        let usable = (bounds.size.width.as_f32() - 12.).max(1.);
        let fraction = (((pointer_x - bounds.left()).as_f32() - 6.) / usable).clamp(0., 1.);
        let zoom = Background::MIN_ZOOM + fraction * (Background::MAX_ZOOM - Background::MIN_ZOOM);
        self.apply_zoom(zoom, None, cx);
    }

    fn reset(&mut self, cx: &mut Context<Self>) {
        self.emit_framing(0.5, 0.5, Background::MIN_ZOOM, cx);
    }

    fn preview_mode_toggle(&self, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("background-preview-mode")
            .debug_selector(|| "background-preview-mode".into())
            .role(Role::RadioGroup)
            .aria_label("Preview mode")
            .absolute()
            .top_2()
            .right_2()
            .flex()
            .items_center()
            .gap(px(2.))
            .p(px(2.))
            .rounded_md()
            .bg(black(0.55))
            .border_1()
            .border_color(white(0.12))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .children(
                [(true, "Empty"), (false, "Session")]
                    .into_iter()
                    .enumerate()
                    .map(|(ix, (empty, label))| {
                        let selected = self.preview_empty == empty;
                        div()
                            .id(("background-preview-mode", ix))
                            .debug_selector(move || {
                                if empty {
                                    "background-preview-empty".into()
                                } else {
                                    "background-preview-session".into()
                                }
                            })
                            .role(Role::RadioButton)
                            .aria_label(label)
                            .aria_selected(selected)
                            .cursor_pointer()
                            .px(px(7.))
                            .py(px(2.))
                            .rounded(px(4.))
                            .text_size(px(10.5))
                            .line_height(px(14.))
                            .text_color(white(if selected { 0.95 } else { 0.55 }))
                            .when(selected, |d| d.bg(white(0.18)))
                            .hover(|s| s.text_color(white(0.95)))
                            .child(label)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.set_preview_empty(empty, cx);
                            }))
                    }),
            )
            .into_any_element()
    }

    fn framing_grid(&self) -> AnyElement {
        div()
            .absolute()
            .size_full()
            .child(
                canvas(
                    |_, _, _| {},
                    |bounds, _, window, _| {
                        let line = white(0.2);
                        for step in [1. / 3., 2. / 3.] {
                            let x = bounds.left() + bounds.size.width * step;
                            window.paint_quad(gpui::fill(
                                Bounds::new(
                                    point(x, bounds.top()),
                                    size(px(1.), bounds.size.height),
                                ),
                                line,
                            ));
                            let y = bounds.top() + bounds.size.height * step;
                            window.paint_quad(gpui::fill(
                                Bounds::new(
                                    point(bounds.left(), y),
                                    size(bounds.size.width, px(1.)),
                                ),
                                line,
                            ));
                        }
                    },
                )
                .size_full(),
            )
            .into_any_element()
    }

    fn chat_wireframe(&self, bg: &Background) -> AnyElement {
        if !self.effective_visible(bg) {
            return div()
                .absolute()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .child(
                    div()
                        .px(px(10.))
                        .py(px(4.))
                        .rounded_md()
                        .bg(black(0.45))
                        .border_1()
                        .border_color(white(0.1))
                        .text_size(px(11.))
                        .text_color(white(0.65))
                        .child("Hidden during active sessions"),
                )
                .into_any_element();
        }
        if self.preview_empty {
            // Subtle empty-chat silhouette: centered mark + bottom composer pill.
            div()
                .absolute()
                .size_full()
                .flex()
                .flex_col()
                .items_center()
                .justify_end()
                .pb(px(14.))
                .gap(px(12.))
                .child(div().w(px(72.)).h(px(6.)).rounded_full().bg(content(0.12)))
                .child(
                    div()
                        .w(px(200.))
                        .max_w(px(220.))
                        .h(px(30.))
                        .rounded_lg()
                        .bg(black(0.24))
                        .border_1()
                        .border_color(content(0.1))
                        .px_2p5()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().w(px(64.)).h(px(5.)).rounded_full().bg(content(0.14)))
                        .child(div().size(px(14.)).rounded_full().bg(content(0.18))),
                )
                .into_any_element()
        } else {
            // Subtle active-session silhouette: messages + bottom composer pill.
            div()
                .absolute()
                .size_full()
                .flex()
                .flex_col()
                .justify_end()
                .px(px(28.))
                .pb(px(12.))
                .gap(px(8.))
                .child(
                    div()
                        .flex()
                        .justify_end()
                        .child(div().w(px(86.)).h(px(16.)).rounded_md().bg(content(0.12))),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(4.))
                        .child(div().w(px(150.)).h(px(5.)).rounded_full().bg(content(0.14)))
                        .child(div().w(px(112.)).h(px(5.)).rounded_full().bg(content(0.1))),
                )
                .child(
                    div()
                        .mt(px(4.))
                        .h(px(26.))
                        .w_full()
                        .rounded_lg()
                        .bg(black(0.24))
                        .border_1()
                        .border_color(content(0.1))
                        .px_2p5()
                        .flex()
                        .items_center()
                        .justify_between()
                        .child(div().w(px(54.)).h(px(5.)).rounded_full().bg(content(0.14)))
                        .child(div().size(px(12.)).rounded_full().bg(content(0.18))),
                )
                .into_any_element()
        }
    }

    fn framing_bar(&self, bg: &Background, cx: &mut Context<Self>) -> AnyElement {
        let zoom = bg.zoom.clamp(Background::MIN_ZOOM, Background::MAX_ZOOM);
        let fraction =
            (zoom - Background::MIN_ZOOM) / (Background::MAX_ZOOM - Background::MIN_ZOOM);
        let is_default = bg.is_default_framing();
        let zoom_probe = self.zoom_bounds.clone();
        let can_zoom_out = zoom > Background::MIN_ZOOM + 0.005;
        let can_zoom_in = zoom < Background::MAX_ZOOM - 0.005;

        div()
            .debug_selector(|| "background-framing-bar".into())
            .mt_2()
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap_2()
            .child(
                div()
                    .text_size(px(11.))
                    .line_height(px(16.))
                    .text_color(content(0.5))
                    .child("Zoom"),
            )
            .child(
                div()
                    .id("background-zoom-out")
                    .debug_selector(|| "background-zoom-out".into())
                    .role(Role::Button)
                    .aria_label("Zoom out background")
                    .size(px(22.))
                    .flex_shrink_0()
                    .rounded(px(5.))
                    .border_1()
                    .border_color(content(0.1))
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(can_zoom_out, |d| {
                        d.cursor_pointer().hover(|s| s.bg(content(0.08)))
                    })
                    .when(!can_zoom_out, |d| d.opacity(0.35))
                    .child(icon("minus", 11.).text_color(content(0.75)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if can_zoom_out {
                            this.apply_zoom(zoom - 0.1, None, cx);
                        }
                    })),
            )
            .child(
                div()
                    .id("background-zoom-slider")
                    .debug_selector(|| "background-zoom-slider".into())
                    .role(Role::Slider)
                    .aria_label("Background zoom")
                    .aria_value(format!("{}%", (zoom * 100.).round()))
                    .track_focus(&self.zoom_focus)
                    .tab_index(0)
                    .relative()
                    .flex_1()
                    .min_w(px(64.))
                    .h(px(20.))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .child(zoom_probe.probe())
                    .child(
                        canvas(
                            |_, _, _| {},
                            move |bounds, _, window, _| {
                                let track_h = px(4.);
                                let track_y = bounds.top() + (bounds.size.height - track_h) / 2.;
                                let knob = px(12.);
                                let knob_x = bounds.left()
                                    + (bounds.size.width - knob).max(px(0.)) * fraction;
                                let knob_y = bounds.top() + (bounds.size.height - knob) / 2.;
                                window.paint_quad(
                                    gpui::fill(
                                        Bounds::new(
                                            point(bounds.left(), track_y),
                                            size(bounds.size.width, track_h),
                                        ),
                                        content(0.15),
                                    )
                                    .corner_radii(Corners::all(px(2.))),
                                );
                                let fill_w = (knob_x - bounds.left() + knob / 2.)
                                    .clamp(px(0.), bounds.size.width);
                                window.paint_quad(
                                    gpui::fill(
                                        Bounds::new(
                                            point(bounds.left(), track_y),
                                            size(fill_w, track_h),
                                        ),
                                        content(0.45),
                                    )
                                    .corner_radii(Corners::all(px(2.))),
                                );
                                window.paint_quad(
                                    gpui::fill(
                                        Bounds::new(point(knob_x, knob_y), size(knob, knob)),
                                        content(1.),
                                    )
                                    .corner_radii(Corners::all(px(6.))),
                                );
                            },
                        )
                        .size_full(),
                    )
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(|this, event: &MouseDownEvent, window, cx| {
                            window.focus(&this.zoom_focus, cx);
                            this.zoom_drag = true;
                            this.set_zoom_from_pointer(event.position.x, cx);
                            cx.stop_propagation();
                        }),
                    )
                    .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                        let Some(bg) = &this.background else {
                            return;
                        };
                        let next = match event.keystroke.key.as_str() {
                            "left" | "down" => bg.zoom - 0.05,
                            "right" | "up" => bg.zoom + 0.05,
                            "home" => Background::MIN_ZOOM,
                            "end" => Background::MAX_ZOOM,
                            _ => return,
                        };
                        this.apply_zoom(next, None, cx);
                        cx.stop_propagation();
                    })),
            )
            .child(
                div()
                    .id("background-zoom-in")
                    .debug_selector(|| "background-zoom-in".into())
                    .role(Role::Button)
                    .aria_label("Zoom in background")
                    .size(px(22.))
                    .flex_shrink_0()
                    .rounded(px(5.))
                    .border_1()
                    .border_color(content(0.1))
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(can_zoom_in, |d| {
                        d.cursor_pointer().hover(|s| s.bg(content(0.08)))
                    })
                    .when(!can_zoom_in, |d| d.opacity(0.35))
                    .child(icon("plus", 11.).text_color(content(0.75)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if can_zoom_in {
                            this.apply_zoom(zoom + 0.1, None, cx);
                        }
                    })),
            )
            .child(
                div()
                    .w(px(36.))
                    .flex_shrink_0()
                    .text_right()
                    .text_size(px(11.))
                    .line_height(px(16.))
                    .text_color(content(0.7))
                    .font_features(crate::right_panel::tabular())
                    .child(format!("{}%", (zoom * 100.).round())),
            )
            .child(
                div()
                    .id("background-framing-reset")
                    .debug_selector(|| "background-framing-reset".into())
                    .role(Role::Button)
                    .aria_label("Reset background crop")
                    .h(px(22.))
                    .px(px(7.))
                    .flex_shrink_0()
                    .rounded(px(5.))
                    .border_1()
                    .border_color(content(0.1))
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .text_size(px(11.))
                    .line_height(px(16.))
                    .text_color(content(0.7))
                    .when(!is_default, |d| {
                        d.cursor_pointer()
                            .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
                    })
                    .when(is_default, |d| d.opacity(0.35))
                    .child(icon("rotate-ccw", 10.).text_color(content(0.65)))
                    .child("Reset")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !is_default {
                            this.reset(cx);
                        }
                    })),
            )
            .into_any_element()
    }
}

impl Render for BackgroundCropper {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let active_bg = self
            .background
            .clone()
            .filter(|b| !b.path.trim().is_empty());
        let preview_empty = self.preview_empty;
        self.preview.update(cx, |preview, cx| {
            preview.configure(active_bg.clone(), preview_empty, None, cx);
        });
        let selector = self.preview_selector;
        let is_haze = active_bg
            .as_ref()
            .is_some_and(|b| b.effect == Effect::GradientBlur);
        let pannable = active_bg.as_ref().is_some_and(|b| self.can_pan_now(b, cx));
        let dragging = self.pan_drag.is_some() || self.zoom_drag;
        let height = self.height;

        div()
            .flex_shrink_0()
            .flex()
            .flex_col()
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, _, cx| {
                if event.pressed_button != Some(MouseButton::Left) {
                    if this.pan_drag.is_some() || this.zoom_drag {
                        this.pan_drag = None;
                        this.zoom_drag = false;
                        cx.notify();
                    }
                    return;
                }
                if this.zoom_drag {
                    this.set_zoom_from_pointer(event.position.x, cx);
                } else if let Some(drag) = this.pan_drag
                    && let Some(bg) = this.background.clone()
                    && let Some(bounds) = this.preview_bounds.get()
                    && let Some(image_size) = this.preview.read(cx).image_size()
                {
                    let dx = (event.position.x - drag.start_mouse.x).as_f32();
                    let dy = (event.position.y - drag.start_mouse.y).as_f32();
                    let (x, y) = pan_framing(
                        bounds.size,
                        image_size,
                        drag.start_x,
                        drag.start_y,
                        bg.zoom,
                        dx,
                        dy,
                    );
                    this.emit_framing(x, y, bg.zoom, cx);
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    if this.pan_drag.is_some() || this.zoom_drag {
                        this.pan_drag = None;
                        this.zoom_drag = false;
                        cx.notify();
                    }
                }),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    if this.pan_drag.is_some() || this.zoom_drag {
                        this.pan_drag = None;
                        this.zoom_drag = false;
                        cx.notify();
                    }
                }),
            )
            .child(
                div()
                    .debug_selector(move || selector.into())
                    .h(px(height + 2.))
                    .flex_shrink_0()
                    .overflow_hidden()
                    .rounded(px(12.))
                    .border_1()
                    .border_color(content(0.1))
                    .bg(if is_haze {
                        rgb(0x171717).into()
                    } else {
                        content(0.05)
                    })
                    .map(|d| match &active_bg {
                        Some(bg) => {
                            let bg = bg.clone();
                            let visible = self.effective_visible(&bg);
                            let hint = if dragging {
                                Some(format!("{}%", (bg.zoom * 100.).round()))
                            } else if !visible {
                                None
                            } else if pannable {
                                Some("Drag to reposition".into())
                            } else {
                                Some("Zoom in to reposition".into())
                            };
                            d.child(
                                div()
                                    .id("background-cropper-canvas")
                                    .debug_selector(|| "background-cropper-canvas".into())
                                    .relative()
                                    .h(px(height))
                                    .w_full()
                                    .when(self.pan_drag.is_some(), |d| {
                                        d.cursor(CursorStyle::ClosedHand)
                                    })
                                    .when(self.pan_drag.is_none() && pannable, |d| {
                                        d.cursor(CursorStyle::OpenHand)
                                    })
                                    .child(self.preview_bounds.probe())
                                    .child(self.preview.clone())
                                    .child(if dragging {
                                        self.framing_grid()
                                    } else {
                                        self.chat_wireframe(&bg)
                                    })
                                    .child(self.preview_mode_toggle(cx))
                                    .when_some(hint, |d, text| {
                                        d.child(
                                            div()
                                                .absolute()
                                                .top_2()
                                                .left_2()
                                                .px(px(7.))
                                                .py(px(2.))
                                                .rounded(px(5.))
                                                .bg(black(0.48))
                                                .border_1()
                                                .border_color(white(0.1))
                                                .text_size(px(10.5))
                                                .line_height(px(14.))
                                                .text_color(white(0.78))
                                                .child(text),
                                        )
                                    })
                                    .on_mouse_down(
                                        MouseButton::Left,
                                        cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                                            if event.click_count >= 2 {
                                                this.reset(cx);
                                                cx.stop_propagation();
                                                return;
                                            }
                                            if let Some(bg) = this.background.clone()
                                                && this.can_pan_now(&bg, cx)
                                            {
                                                this.pan_drag = Some(PanDrag {
                                                    start_mouse: event.position,
                                                    start_x: bg.position_x,
                                                    start_y: bg.position_y,
                                                });
                                                cx.notify();
                                                cx.stop_propagation();
                                            }
                                        }),
                                    )
                                    .on_scroll_wheel(cx.listener(
                                        |this, event: &gpui::ScrollWheelEvent, _, cx| {
                                            if !(event.modifiers.control
                                                || event.modifiers.platform)
                                            {
                                                return;
                                            }
                                            if let Some(bg) = this.background.clone() {
                                                let delta = event.delta.pixel_delta(px(16.));
                                                let next =
                                                    bg.zoom * (delta.y.as_f32() * 0.01).exp();
                                                this.apply_zoom(next, Some(event.position), cx);
                                                cx.stop_propagation();
                                            }
                                        },
                                    ))
                                    .on_pinch(cx.listener(
                                        |this, event: &gpui::PinchEvent, _, cx| {
                                            if let Some(bg) = this.background.clone() {
                                                let next = bg.zoom * (1. + event.delta);
                                                this.apply_zoom(next, Some(event.position), cx);
                                                cx.stop_propagation();
                                            }
                                        },
                                    )),
                            )
                        }
                        None => d.child(
                            div()
                                .id("choose-chat-background")
                                .relative()
                                .h(px(height))
                                .w_full()
                                .flex()
                                .flex_col()
                                .items_center()
                                .justify_center()
                                .gap_2()
                                .text_color(content(0.4))
                                .when(self.clickable_empty, |d| {
                                    d.role(Role::Button)
                                        .aria_label(self.empty_label.clone())
                                        .cursor_pointer()
                                        .hover(|s| s.bg(content(0.05)).text_color(content(0.7)))
                                        .child(icon("image-add", 20.).text_color(content(0.4)))
                                        .on_click(cx.listener(|_, _, _, cx| {
                                            cx.emit(CropperEvent::ChooseImage);
                                        }))
                                })
                                .child(div().text_size(px(12.)).child(self.empty_label.clone())),
                        ),
                    }),
            )
            .when_some(active_bg, |d, bg| d.child(self.framing_bar(&bg, cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, VisualTestContext};

    #[gpui::test]
    fn cropper_zooms_pans_toggles_preview_and_resets(cx: &mut TestAppContext) {
        struct Host {
            cropper: Entity<BackgroundCropper>,
            last: Option<(f32, f32, f32)>,
            _sub: Subscription,
        }
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                div().w(px(386.)).child(self.cropper.clone())
            }
        }
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/assets/monocode.png");
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|cx| {
                    let cropper = cx.new(|cx| {
                        let mut c = BackgroundCropper::new(
                            216.,
                            "background-dialog-preview",
                            "No background selected",
                            false,
                            cx,
                        );
                        c.configure(
                            Some(Background {
                                path: path.into(),
                                ..Default::default()
                            }),
                            cx,
                        );
                        c
                    });
                    let sub =
                        cx.subscribe(&cropper, |this: &mut Host, _, event: &CropperEvent, _| {
                            if let CropperEvent::FramingChanged { x, y, zoom } = *event {
                                this.last = Some((x, y, zoom));
                            }
                        });
                    Host {
                        cropper,
                        last: None,
                        _sub: sub,
                    }
                })
            })
            .unwrap()
        });
        let visual = &mut VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();
        visual.run_until_parked();

        // Zoom in with + button.
        let zoom_in = visual.debug_bounds("background-zoom-in").unwrap();
        visual.simulate_click(zoom_in.center(), Default::default());
        visual.run_until_parked();
        window
            .update(visual, |host, _, _| {
                let (_, _, zoom) = host.last.expect("zoom change emitted");
                assert!((zoom - 1.1).abs() < 0.01, "expected zoom ~1.1, got {zoom}");
            })
            .unwrap();

        // Zoom to ~200% via slider center click so both X and Y can pan freely.
        let slider = visual.debug_bounds("background-zoom-slider").unwrap();
        visual.simulate_click(slider.center(), Default::default());
        visual.run_until_parked();
        let before_pan = window
            .update(visual, |host, _, _| host.last.unwrap())
            .unwrap();
        assert!((before_pan.2 - 2.0).abs() < 0.05);

        // Drag preview canvas down-right: focal point (x, y) should decrease.
        let canvas = visual.debug_bounds("background-cropper-canvas").unwrap();
        let start = canvas.center();
        let end = point(start.x + px(40.), start.y + px(30.));
        visual.simulate_mouse_down(start, MouseButton::Left, Default::default());
        visual.simulate_mouse_move(end, Some(MouseButton::Left), Default::default());
        visual.simulate_mouse_up(end, MouseButton::Left, Default::default());
        visual.run_until_parked();
        let after_pan = window
            .update(visual, |host, _, _| host.last.unwrap())
            .unwrap();
        assert!(
            after_pan.0 < before_pan.0,
            "expected x to decrease on right drag"
        );
        assert!(
            after_pan.1 < before_pan.1,
            "expected y to decrease on down drag"
        );

        // Toggle Session preview mode.
        let session_btn = visual.debug_bounds("background-preview-session").unwrap();
        visual.simulate_click(session_btn.center(), Default::default());
        visual.run_until_parked();
        window
            .update(visual, |host, _, cx| {
                assert!(!host.cropper.read(cx).preview_empty);
            })
            .unwrap();

        // Reset returns to centered 1.0x framing.
        let reset = visual.debug_bounds("background-framing-reset").unwrap();
        visual.simulate_click(reset.center(), Default::default());
        visual.run_until_parked();
        let after_reset = window
            .update(visual, |host, _, _| host.last.unwrap())
            .unwrap();
        assert_eq!(after_reset, (0.5, 0.5, 1.));
    }
}
