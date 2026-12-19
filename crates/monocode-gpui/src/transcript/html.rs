//! Interactive inline HTML visualization card inside `TranscriptView`.
//!
//! Backed by the shared recycled `inline_html` `WKWebView` pool with:
//! - Scroll-Freeze (120fps Retina Metal snapshot while scrolling)
//! - `NativeViewGate` overlay fallback (zero z-order bleed over menus/modals)
//! - Zero-reload live Light/Dark/accent theme sync via `postMessage`
//! - Freeze / Live toggle, Copy as Image (PNG), Preview / Source toggle,
//!   Reload, Expand modal, and bottom drag-resize handle.
use crate::inline_html::{
    DEFAULT_HTML_HEIGHT, ExpandHtml, HtmlBridgeEvent, HtmlThemeTokens, MAX_MANUAL_HTML_HEIGHT,
    MIN_HTML_HEIGHT, content_hash, encode_render_image_png, hide_card, release_card,
};
use crate::syntax::LineHighlighter;
use crate::theme::{accent_color, content, icon, pane_fill};
use gpui::{
    Bounds, ClipboardEntry, ClipboardItem, Context, CursorStyle, EventEmitter, HighlightStyle,
    Image, ImageFormat, ImageSource, MouseButton, Pixels, RenderImage, Role, SharedString,
    StyledText, Task, Window, canvas, div, img, prelude::*, px, rgb,
};
use monocode_core::inline_media::{FileVersion, LoadedHtml, MediaSource};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static NEXT_CARD_ID: AtomicU64 = AtomicU64::new(1);

pub(crate) struct InlineHtmlChanged;

#[derive(Clone, Copy, PartialEq, Eq)]
enum ViewMode {
    Preview,
    Source,
}

type HighlightedHtmlLine = (SharedString, Vec<(std::ops::Range<usize>, HighlightStyle)>);

enum HtmlLoadState {
    Loading,
    Ready {
        html: Arc<str>,
        body_hash: u64,
        title: Option<String>,
        has_relative_assets: bool,
        version: Option<FileVersion>,
        source_lines: Arc<Vec<HighlightedHtmlLine>>,
    },
    Error(String),
}

pub(crate) struct InlineHtmlCard {
    card_id: u64,
    source: MediaSource,
    display_name: String,
    alt: String,
    title_attr: Option<String>,
    state: HtmlLoadState,
    mode: ViewMode,
    frozen: bool,
    visible: bool,
    scroll_frozen: bool,
    transcript_bounds: Option<Bounds<Pixels>>,
    measured_height: f32,
    manual_height: Option<f32>,
    dragging_resize: Option<(f32, f32)>,
    snapshot_key: Option<u64>,
    copied_image: bool,
    _load_task: Option<Task<()>>,
    _snapshot_task: Option<Task<()>>,
}

impl EventEmitter<InlineHtmlChanged> for InlineHtmlCard {}

impl InlineHtmlCard {
    pub(crate) fn new(
        source: MediaSource,
        display_name: String,
        alt: String,
        title_attr: Option<String>,
        cx: &mut Context<Self>,
    ) -> Self {
        let card_id = NEXT_CARD_ID.fetch_add(1, Ordering::Relaxed);
        let mut card = Self {
            card_id,
            source,
            display_name,
            alt,
            title_attr,
            state: HtmlLoadState::Loading,
            mode: ViewMode::Preview,
            frozen: false,
            visible: true,
            scroll_frozen: false,
            transcript_bounds: None,
            measured_height: DEFAULT_HTML_HEIGHT,
            manual_height: None,
            dragging_resize: None,
            snapshot_key: None,
            copied_image: false,
            _load_task: None,
            _snapshot_task: None,
        };
        card.start_load(false, cx);
        card
    }

    pub(crate) fn set_transcript_state(
        &mut self,
        visible: bool,
        scroll_frozen: bool,
        transcript_bounds: Option<Bounds<Pixels>>,
    ) {
        let was_visible = self.visible;
        self.visible = visible;
        self.scroll_frozen = scroll_frozen;
        self.transcript_bounds = transcript_bounds;
        if was_visible && !visible {
            release_card(self.card_id);
        } else if scroll_frozen {
            hide_card(self.card_id);
        }
    }

    pub(crate) fn hide_native(&self) {
        hide_card(self.card_id);
    }

    pub(crate) fn release_native(&self) {
        release_card(self.card_id);
    }

    /// Re-check file `mtime`/size off-thread without disturbing live DOM state
    /// unless the file actually changed on disk.
    pub(crate) fn check_for_disk_update(&mut self, cx: &mut Context<Self>) {
        let Some(local_path) = self.source.local_path().map(ToOwned::to_owned) else {
            return;
        };
        let current_version = match &self.state {
            HtmlLoadState::Ready { version, .. } => *version,
            _ => return,
        };
        let work = cx
            .background_executor()
            .spawn(async move { monocode_core::inline_media::file_version(&local_path) });
        cx.spawn(async move |this, cx| {
            let next_version = work.await;
            if next_version != current_version {
                let _ = this.update(cx, |this, cx| this.start_load(true, cx));
            }
        })
        .detach();
    }

    fn start_load(&mut self, force_reload: bool, cx: &mut Context<Self>) {
        if force_reload {
            release_card(self.card_id);
        }
        let source = self.source.clone();
        let work = cx.background_executor().spawn(async move {
            let loaded = monocode_core::inline_media::load_html(&source)?;
            let highlighted = highlight_html_source(&loaded.html);
            Ok::<_, String>((loaded, highlighted))
        });
        self._load_task = Some(cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                match result {
                    Ok((loaded, source_lines)) => {
                        let LoadedHtml {
                            html,
                            title,
                            has_relative_assets,
                            version,
                            ..
                        } = loaded;
                        let body_hash = content_hash(&html);
                        let unchanged = matches!(
                            &this.state,
                            HtmlLoadState::Ready {
                                body_hash: prev_hash,
                                version: prev_ver,
                                ..
                            } if *prev_hash == body_hash && *prev_ver == version
                        );
                        if !unchanged || force_reload {
                            this.snapshot_key = Some(snapshot_cache_key(
                                &this.source.canonical_key(),
                                body_hash,
                                version,
                            ));
                            this.state = HtmlLoadState::Ready {
                                html: html.into(),
                                body_hash,
                                title,
                                has_relative_assets,
                                version,
                                source_lines: Arc::new(source_lines),
                            };
                            cx.emit(InlineHtmlChanged);
                        }
                    }
                    Err(err) => {
                        this.state = HtmlLoadState::Error(err);
                        cx.emit(InlineHtmlChanged);
                    }
                }
                cx.notify();
            });
        }));
    }

    fn effective_height(&self) -> f32 {
        self.manual_height
            .unwrap_or(self.measured_height)
            .clamp(MIN_HTML_HEIGHT, MAX_MANUAL_HTML_HEIGHT)
    }

    fn header_title(&self) -> String {
        if let HtmlLoadState::Ready {
            title: Some(title), ..
        } = &self.state
        {
            return title.clone();
        }
        if !self.alt.trim().is_empty() {
            return self.alt.trim().to_owned();
        }
        if let Some(title) = self.title_attr.as_deref().filter(|t| !t.trim().is_empty()) {
            return title.trim().to_owned();
        }
        self.display_name.clone()
    }

    #[cfg(target_os = "macos")]
    fn schedule_snapshot(&mut self, cx: &mut Context<Self>) {
        let Some(snapshot_key) = self.snapshot_key else {
            return;
        };
        let card_id = self.card_id;
        let app = cx.to_async();
        let this = cx.entity().downgrade();
        self._snapshot_task = Some(cx.spawn(async move |_, cx| {
            // Brief settle delay after didFinishNavigation so first paint completes.
            cx.background_executor()
                .timer(Duration::from_millis(160))
                .await;
            cx.update(|_cx| {
                let app_inner = app.clone();
                let this_inner = this.clone();
                crate::inline_html::capture_card_snapshot(
                    card_id,
                    monocode_core::inline_media::INLINE_RETINA_2X_SIDE,
                    app_inner.clone(),
                    move |render_image| {
                        app_inner.update(|cx| {
                            let cache = crate::image_memory::images(cx);
                            cache.update(cx, |cache, cx| {
                                cache.insert_ready(snapshot_key, render_image, cx);
                            });
                            let _ = this_inner.update(cx, |_, cx| cx.notify());
                        });
                    },
                );
            });
        }));
    }

    fn copy_as_image(&mut self, cx: &mut Context<Self>) {
        let cached_snapshot = self.snapshot_key.and_then(|key| {
            let cache = crate::image_memory::images(cx);
            cache.update(cx, |cache, _| cache.get(key)?.ok())
        });
        if let Some(render_image) = cached_snapshot {
            self.copy_render_image_to_clipboard(render_image, cx);
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let app = cx.to_async();
            let this = cx.entity().downgrade();
            crate::inline_html::capture_card_snapshot(
                self.card_id,
                monocode_core::inline_media::INLINE_RETINA_2X_SIDE,
                app.clone(),
                move |render_image| {
                    app.update(|cx| {
                        let _ = this.update(cx, |this, cx| {
                            this.copy_render_image_to_clipboard(render_image, cx);
                        });
                    });
                },
            );
        }
    }

    fn copy_render_image_to_clipboard(
        &mut self,
        render_image: Arc<RenderImage>,
        cx: &mut Context<Self>,
    ) {
        let work = cx
            .background_executor()
            .spawn(async move { encode_render_image_png(&render_image) });
        cx.spawn(async move |this, cx| {
            if let Some(png) = work.await {
                cx.update(|cx| {
                    cx.write_to_clipboard(ClipboardItem {
                        entries: vec![ClipboardEntry::Image(Image::from_bytes(
                            ImageFormat::Png,
                            png,
                        ))],
                    });
                });
                let _ = this.update(cx, |this, cx| {
                    this.copied_image = true;
                    cx.notify();
                });
                cx.background_executor()
                    .timer(Duration::from_millis(1600))
                    .await;
                let _ = this.update(cx, |this, cx| {
                    this.copied_image = false;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn open_in_browser(&self, cx: &mut Context<Self>) {
        if let Some(path) = self.source.local_path() {
            let path = path.to_string_lossy();
            cx.open_url(&format!(
                "file://{}",
                path.replace('%', "%25")
                    .replace(' ', "%20")
                    .replace('#', "%23")
                    .replace('?', "%3F")
            ));
        }
    }
}

impl Drop for InlineHtmlCard {
    fn drop(&mut self) {
        release_card(self.card_id);
    }
}

impl gpui::Render for InlineHtmlCard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let title = self.header_title();
        let height = self.effective_height();
        let openable_path = self.source.openable_path();
        let is_local = self.source.local_path().is_some();

        let (html_ready, has_relative_assets) = match &self.state {
            HtmlLoadState::Ready {
                html,
                body_hash,
                has_relative_assets,
                source_lines,
                ..
            } => (
                Some((html.clone(), *body_hash, source_lines.clone())),
                *has_relative_assets,
            ),
            _ => (None, false),
        };

        let snapshot: Option<Arc<RenderImage>> = self.snapshot_key.and_then(|key| {
            let cache = crate::image_memory::images(cx);
            cache.update(cx, |cache, _| cache.get(key)?.ok())
        });

        let obscured = crate::native_view_gate::is_obscured() || !window.is_window_active();
        let show_live = cfg!(target_os = "macos")
            && self.mode == ViewMode::Preview
            && self.visible
            && !self.frozen
            && !self.scroll_frozen
            && !obscured
            && html_ready.is_some();

        if !show_live {
            hide_card(self.card_id);
        }

        let header = div()
            .h(px(34.))
            .px_2p5()
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .border_b_1()
            .border_color(content(0.08))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .min_w_0()
                    .child(icon("globe", 13.).text_color(content(0.55)))
                    .child(
                        div()
                            .truncate()
                            .text_size(px(12.))
                            .text_color(content(0.85))
                            .child(title.clone()),
                    )
                    .when(self.frozen, |d| {
                        d.child(
                            div()
                                .px_1p5()
                                .py(px(1.))
                                .rounded(px(4.))
                                .bg(content(0.08))
                                .text_size(px(10.))
                                .text_color(content(0.6))
                                .child("Frozen"),
                        )
                    }),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .flex_shrink_0()
                    .child(action_pill(
                        ("html-mode", self.card_id),
                        if self.mode == ViewMode::Preview {
                            "Source"
                        } else {
                            "Preview"
                        },
                        cx.listener(|this, _, _, cx| {
                            this.mode = match this.mode {
                                ViewMode::Preview => ViewMode::Source,
                                ViewMode::Source => ViewMode::Preview,
                            };
                            if this.mode == ViewMode::Source {
                                hide_card(this.card_id);
                            }
                            cx.emit(InlineHtmlChanged);
                            cx.notify();
                        }),
                    ))
                    .when(
                        cfg!(target_os = "macos") && self.mode == ViewMode::Preview,
                        |d| {
                            d.child(action_pill(
                                ("html-freeze", self.card_id),
                                if self.frozen { "Live" } else { "Freeze" },
                                cx.listener(|this, _, _, cx| {
                                    this.frozen = !this.frozen;
                                    if this.frozen {
                                        hide_card(this.card_id);
                                    }
                                    cx.notify();
                                }),
                            ))
                            .child(action_pill(
                                ("html-copy-img", self.card_id),
                                if self.copied_image {
                                    "Copied"
                                } else {
                                    "Copy PNG"
                                },
                                cx.listener(|this, _, _, cx| this.copy_as_image(cx)),
                            ))
                        },
                    )
                    .child(action_pill(
                        ("html-reload", self.card_id),
                        "Reload",
                        cx.listener(|this, _, _, cx| this.start_load(true, cx)),
                    ))
                    .when_some(html_ready.as_ref().map(|(h, _, _)| h.clone()), |d, html| {
                        let expand_title: SharedString = title.clone().into();
                        let source_path = self
                            .source
                            .local_path()
                            .map(|p| p.to_string_lossy().into_owned());
                        d.child(action_pill(
                            ("html-expand", self.card_id),
                            "Expand",
                            move |_, window, cx| {
                                window.dispatch_action(
                                    Box::new(ExpandHtml {
                                        title: expand_title.clone(),
                                        html: html.clone(),
                                        source_path: source_path.clone(),
                                    }),
                                    cx,
                                );
                            },
                        ))
                    })
                    .when(is_local, |d| {
                        d.child(action_pill(
                            ("html-browser", self.card_id),
                            "Browser",
                            cx.listener(|this, _, _, cx| this.open_in_browser(cx)),
                        ))
                    })
                    .when_some(openable_path, |d, path| {
                        d.child(action_pill(
                            ("html-open", self.card_id),
                            "File",
                            move |_, window, cx| {
                                window.dispatch_action(
                                    Box::new(crate::file_editor::OpenPath(path.clone())),
                                    cx,
                                );
                            },
                        ))
                    }),
            );

        let relative_bar = has_relative_assets.then(|| {
            div()
                .px_2p5()
                .py_1()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .border_b_1()
                .border_color(content(0.08))
                .bg(content(0.04))
                .text_size(px(11.))
                .text_color(content(0.65))
                .child("Uses local sibling assets — sandbox preview may be partial.")
                .when(is_local, |d| {
                    d.child(
                        div()
                            .id(("html-rel-open", self.card_id))
                            .role(Role::Button)
                            .cursor_pointer()
                            .text_color(accent_color())
                            .child("Open in Browser")
                            .on_click(cx.listener(|this, _, _, cx| this.open_in_browser(cx))),
                    )
                })
        });

        let body = match &self.state {
            HtmlLoadState::Loading => div()
                .h(px(height))
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(12.))
                .text_color(content(0.45))
                .child("Loading HTML visualization…")
                .into_any_element(),
            HtmlLoadState::Error(err) => div()
                .p_3()
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .text_size(px(12.))
                .text_color(content(0.6))
                .child(format!("Couldn’t load {}: {err}", self.display_name))
                .into_any_element(),
            HtmlLoadState::Ready {
                html,
                body_hash,
                source_lines,
                ..
            } => {
                if self.mode == ViewMode::Source {
                    div()
                        .id(("html-source-scroll", self.card_id))
                        .max_h(px(460.))
                        .overflow_y_scroll()
                        .p_3()
                        .font_family(crate::fonts::mono())
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(content(0.8))
                        .children(source_lines.iter().map(|(line, highlights)| {
                            StyledText::new(line.clone())
                                .with_highlights(highlights.iter().cloned())
                        }))
                        .into_any_element()
                } else {
                    #[cfg(target_os = "macos")]
                    let live_layer = show_live.then(|| {
                        let card_id = self.card_id;
                        let html = html.clone();
                        let body_hash = *body_hash;
                        let theme = HtmlThemeTokens::current();
                        let extra_clip = self.transcript_bounds;
                        let app = cx.to_async();
                        let weak = cx.entity().downgrade();
                        let app_cb = app.clone();
                        let window_handle = window.window_handle();
                        let callback: std::rc::Rc<dyn Fn(HtmlBridgeEvent)> =
                            std::rc::Rc::new(move |event| match event {
                                HtmlBridgeEvent::Height(h) => {
                                    app_cb.update(|cx| {
                                        let _ = weak.update(cx, |this, cx| {
                                            if this.manual_height.is_none()
                                                && (this.measured_height - h).abs() >= 4.0
                                            {
                                                this.measured_height = h;
                                                cx.emit(InlineHtmlChanged);
                                                cx.notify();
                                            }
                                        });
                                    });
                                }
                                HtmlBridgeEvent::OpenImage { src, alt } => {
                                    if let Some(open) = parse_data_image_open(&src, alt) {
                                        app_cb.update(|cx| {
                                            let _ = window_handle.update(cx, |_, window, cx| {
                                                window.dispatch_action(Box::new(open), cx);
                                            });
                                        });
                                    }
                                }
                                HtmlBridgeEvent::Loaded => {
                                    app_cb.update(|cx| {
                                        let _ = weak.update(cx, |this, cx| {
                                            this.schedule_snapshot(cx);
                                        });
                                    });
                                }
                            });
                        canvas(
                            |_, _, _| {},
                            move |bounds, _, window, _| {
                                crate::inline_html::paint_pooled_card(
                                    card_id,
                                    &html,
                                    body_hash,
                                    &theme,
                                    bounds,
                                    extra_clip,
                                    true,
                                    callback.clone(),
                                    window,
                                    app.clone(),
                                );
                            },
                        )
                        .absolute()
                        .size_full()
                    });
                    #[cfg(not(target_os = "macos"))]
                    let live_layer: Option<gpui::Div> = {
                        let _ = (html, body_hash);
                        None
                    };

                    div()
                        .relative()
                        .w_full()
                        .h(px(height))
                        .bg(pane_fill())
                        .overflow_hidden()
                        .when_some(snapshot, |d, image| {
                            d.child(
                                img(ImageSource::Render(image))
                                    .size_full()
                                    .object_fit(gpui::ObjectFit::Contain),
                            )
                        })
                        .when(!cfg!(target_os = "macos"), |d| {
                            d.child(
                                div()
                                    .size_full()
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .text_size(px(12.))
                                    .text_color(content(0.55))
                                    .child("Switch to Source or Open in Browser on this platform."),
                            )
                        })
                        .children(live_layer)
                        .into_any_element()
                }
            }
        };

        let resize_handle = (self.mode == ViewMode::Preview
            && matches!(self.state, HtmlLoadState::Ready { .. }))
        .then(|| {
            div()
                .id(("html-resize", self.card_id))
                .h(px(8.))
                .w_full()
                .cursor(CursorStyle::ResizeUpDown)
                .flex()
                .items_center()
                .justify_center()
                .border_t_1()
                .border_color(content(0.06))
                .hover(|s| s.bg(content(0.05)))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|this, event: &gpui::MouseDownEvent, _, _| {
                        this.dragging_resize =
                            Some((event.position.y.as_f32(), this.effective_height()));
                    }),
                )
                .child(div().w(px(32.)).h(px(2.)).rounded_full().bg(content(0.2)))
        });

        div()
            .id(("inline-html-card", self.card_id))
            .w_full()
            .rounded(px(10.))
            .overflow_hidden()
            .border_1()
            .border_color(content(0.1))
            .bg(content(0.06))
            .flex()
            .flex_col()
            .on_mouse_move(cx.listener(|this, event: &gpui::MouseMoveEvent, _, cx| {
                if let Some((start_y, start_h)) = this.dragging_resize {
                    if event.pressed_button == Some(MouseButton::Left) {
                        let next = (start_h + (event.position.y.as_f32() - start_y))
                            .clamp(MIN_HTML_HEIGHT, MAX_MANUAL_HTML_HEIGHT);
                        this.manual_height = Some(next);
                        cx.emit(InlineHtmlChanged);
                        cx.notify();
                    } else {
                        this.dragging_resize = None;
                    }
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| {
                    this.dragging_resize = None;
                }),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|this, _, _, _| {
                    this.dragging_resize = None;
                }),
            )
            .child(header)
            .children(relative_bar)
            .child(body)
            .children(resize_handle)
    }
}

fn action_pill(
    id: (&'static str, u64),
    label: &'static str,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .role(Role::Button)
        .px_1p5()
        .py(px(2.))
        .rounded(px(5.))
        .text_size(px(11.))
        .text_color(content(0.65))
        .hover(|s| s.bg(content(0.08)).text_color(content(0.95)))
        .cursor_pointer()
        .child(label)
        .on_click(on_click)
}

fn snapshot_cache_key(canonical: &str, body_hash: u64, version: Option<FileVersion>) -> u64 {
    let mut hasher = DefaultHasher::new();
    "inline-html-snapshot".hash(&mut hasher);
    canonical.hash(&mut hasher);
    body_hash.hash(&mut hasher);
    version.hash(&mut hasher);
    hasher.finish()
}

fn parse_data_image_open(src: &str, alt: String) -> Option<crate::image_lightbox::Open> {
    let rest = src.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next()?.trim().to_ascii_lowercase();
    if !mime.starts_with("image/") || !parts.any(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return None;
    }
    Some(crate::image_lightbox::Open {
        source: crate::image_lightbox::Source::Embedded {
            data: Arc::from(payload),
            mime: mime.into(),
        },
        alt: if alt.is_empty() {
            "Embedded image".into()
        } else {
            alt.into()
        },
    })
}

fn highlight_html_source(html: &str) -> Vec<HighlightedHtmlLine> {
    const MAX_LINES: usize = 400;
    let mut highlighter = LineHighlighter::new(Some("index.html"), Some("html"));
    html.lines()
        .take(MAX_LINES)
        .map(|line| {
            let text: SharedString = line.to_owned().into();
            let styles = highlighter
                .line(line)
                .unwrap_or_default()
                .into_iter()
                .map(|span| {
                    (
                        span.range,
                        HighlightStyle {
                            color: Some(rgb(span.color).into()),
                            ..Default::default()
                        },
                    )
                })
                .collect();
            (text, styles)
        })
        .collect()
}
