//! Native inline image, SVG, and poster-first video cards for `TranscriptView`,
//! plus the bounded per-transcript store managing both raster/video and HTML
//! visualization cards.
use super::*;
use crate::inline_html::encode_render_image_png;
use crate::markdown::FittedMedia;
use crate::theme::{accent_color, black, content, icon, white};
use crate::transcript::html::{InlineHtmlCard, InlineHtmlChanged};
use gpui::{
    App, Bounds, ClipboardEntry, ClipboardItem, Context, DevicePixels, Entity, EventEmitter,
    ExternalPaths, Image, ImageFormat, ImageSource, MouseButton, ObjectFit, Pixels, RenderImage,
    Role, SharedString, Subscription, SvgSize, Task, Window, div, img, prelude::*, px, size,
};
use monocode_core::inline_media::{
    FileVersion, INLINE_RETINA_2X_SIDE, INLINE_RETINA_3X_SIDE, MediaKind, MediaSource,
    ResolvedMedia,
};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const MAX_INLINE_CARD_HEIGHT: f32 = 460.0;
const PLACEHOLDER_HEIGHT: f32 = 160.0;
const DECODE_DWELL: Duration = Duration::from_millis(65);
const MAX_CONCURRENT_DECODES: usize = 3;
const RETAINED_MEDIA_CARDS: usize = 24;
const RETAINED_HTML_CARDS: usize = 12;
const MEDIA_HISTORY_WEIGHT_EACH: usize = 256 * 1024;
const HTML_HISTORY_WEIGHT_EACH: usize = 2 * 1024 * 1024;
/// Stay in Retina snapshot mode while scrolling and for this long after scroll
/// stops so trackpad flings stay locked at 120fps.
const SCROLL_FREEZE_SETTLE: Duration = Duration::from_millis(110);

static NEXT_MEDIA_ID: AtomicU64 = AtomicU64::new(1);

/// App-wide bounded concurrency semaphore for inline media decoding so a burst
/// of screenshots never saturates CPU cores or starves live agent streaming.
struct DecodeSemaphore {
    tx: async_channel::Sender<()>,
    rx: async_channel::Receiver<()>,
}

struct DecodePermit {
    tx: async_channel::Sender<()>,
}

impl Drop for DecodePermit {
    fn drop(&mut self) {
        let _ = self.tx.try_send(());
    }
}

fn decode_semaphore() -> &'static DecodeSemaphore {
    static SEM: OnceLock<DecodeSemaphore> = OnceLock::new();
    SEM.get_or_init(|| {
        let (tx, rx) = async_channel::bounded(MAX_CONCURRENT_DECODES);
        for _ in 0..MAX_CONCURRENT_DECODES {
            let _ = tx.try_send(());
        }
        DecodeSemaphore { tx, rx }
    })
}

async fn acquire_decode_permit() -> DecodePermit {
    let sem = decode_semaphore();
    let _ = sem.rx.recv().await;
    DecodePermit { tx: sem.tx.clone() }
}

pub(crate) struct InlineMediaChanged;

enum CardState {
    Loading {
        probed_ratio: Option<f32>,
    },
    ImageReady {
        cache_key: u64,
        natural_width: u32,
        natural_height: u32,
        format_label: &'static str,
        version: Option<FileVersion>,
        truncated_animation: bool,
    },
    VideoReady {
        poster_key: Option<u64>,
        natural_width: u32,
        natural_height: u32,
        duration: f64,
        local_path: std::path::PathBuf,
        version: Option<FileVersion>,
        _temp: Option<Arc<monocode_core::files::document::TemporaryMedia>>,
        playing: bool,
        #[cfg(target_os = "macos")]
        player: Option<crate::native_video::Video>,
    },
    Error(String),
}

pub(crate) struct InlineMediaCard {
    id: u64,
    kind: MediaKind,
    source: MediaSource,
    display_name: String,
    alt: String,
    title: Option<String>,
    max_side: u32,
    state: CardState,
    visible: bool,
    scroll_frozen: bool,
    transcript_bounds: Option<Bounds<Pixels>>,
    copied: bool,
    _probe_task: Option<Task<()>>,
    _load_task: Option<Task<()>>,
}

impl EventEmitter<InlineMediaChanged> for InlineMediaCard {}

impl InlineMediaCard {
    pub(crate) fn new(
        resolved: ResolvedMedia,
        alt: String,
        title: Option<String>,
        max_side: u32,
        cx: &mut Context<Self>,
    ) -> Self {
        let id = NEXT_MEDIA_ID.fetch_add(1, Ordering::Relaxed);
        let mut card = Self {
            id,
            kind: resolved.kind,
            source: resolved.source,
            display_name: resolved.display_name,
            alt,
            title,
            max_side,
            state: CardState::Loading { probed_ratio: None },
            visible: true,
            scroll_frozen: false,
            transcript_bounds: None,
            copied: false,
            _probe_task: None,
            _load_task: None,
        };
        card.start_probe_and_decode(true, cx);
        card
    }

    pub(crate) fn set_transcript_state(
        &mut self,
        visible: bool,
        scroll_frozen: bool,
        transcript_bounds: Option<Bounds<Pixels>>,
    ) {
        self.visible = visible;
        self.scroll_frozen = scroll_frozen;
        self.transcript_bounds = transcript_bounds;
        #[cfg(target_os = "macos")]
        if let CardState::VideoReady {
            playing,
            player: Some(video),
            ..
        } = &mut self.state
            && (!visible || scroll_frozen)
        {
            video.hide();
            if !visible {
                *playing = false;
            }
        }
    }

    pub(crate) fn hide_native(&mut self) {
        #[cfg(target_os = "macos")]
        if let CardState::VideoReady {
            playing,
            player: Some(video),
            ..
        } = &mut self.state
        {
            video.hide();
            *playing = false;
        }
    }

    /// Re-check file `mtime`/size off-thread when the transcript becomes
    /// visible again so overwritten charts or videos refresh automatically.
    pub(crate) fn check_for_disk_update(&mut self, cx: &mut Context<Self>) {
        let Some(local_path) = self.source.local_path().map(ToOwned::to_owned) else {
            return;
        };
        let current_version = match &self.state {
            CardState::ImageReady { version, .. } | CardState::VideoReady { version, .. } => {
                *version
            }
            _ => return,
        };
        let work = cx
            .background_executor()
            .spawn(async move { monocode_core::inline_media::file_version(&local_path) });
        cx.spawn(async move |this, cx| {
            let next_version = work.await;
            if next_version != current_version {
                let _ = this.update(cx, |this, cx| this.start_probe_and_decode(false, cx));
            }
        })
        .detach();
    }

    fn start_probe_and_decode(&mut self, dwell: bool, cx: &mut Context<Self>) {
        // Phase A: fast header-only probe (<0.05ms) to lock exact aspect ratio immediately.
        if let MediaSource::LocalPath(path) = &self.source
            && self.kind == MediaKind::Image
        {
            let path = path.clone();
            let kind = self.kind;
            let probe_work = cx
                .background_executor()
                .spawn(async move { monocode_core::inline_media::probe_local_media(&path, kind) });
            self._probe_task = Some(cx.spawn(async move |this, cx| {
                if let Some(probe) = probe_work.await
                    && let Some((w, h)) = probe.dimensions
                    && w > 0
                    && h > 0
                {
                    let ratio = (w as f32 / h as f32).clamp(0.25, 6.0);
                    let _ = this.update(cx, |this, cx| {
                        if let CardState::Loading { probed_ratio } = &mut this.state {
                            *probed_ratio = Some(ratio);
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                    });
                }
            }));
        }

        // Phase B: dwell-debounced, concurrency-bounded full decode into shared BoundedImages.
        let kind = self.kind;
        let source = self.source.clone();
        let max_side = self.max_side;
        let svg_renderer = cx.svg_renderer();
        self._load_task = Some(cx.spawn(async move |this, cx| {
            if dwell {
                cx.background_executor().timer(DECODE_DWELL).await;
            }
            let _permit = acquire_decode_permit().await;
            match kind {
                MediaKind::Image => {
                    let decode_source = source.clone();
                    let decoded = cx
                        .background_executor()
                        .spawn(async move { decode_raster_image(&decode_source, max_side) })
                        .await;
                    let _ = this.update(cx, |this, cx| match decoded {
                        Ok(result) => {
                            let cache_key = media_cache_key(
                                &this.source.canonical_key(),
                                result.version,
                                max_side,
                            );
                            let cache = crate::image_memory::images(cx);
                            cache.update(cx, |cache, cx| {
                                cache.insert_ready(cache_key, result.render_image, cx);
                            });
                            this.state = CardState::ImageReady {
                                cache_key,
                                natural_width: result.natural_width,
                                natural_height: result.natural_height,
                                format_label: result.format_label,
                                version: result.version,
                                truncated_animation: result.truncated_animation,
                            };
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                        Err(err) => {
                            this.state = CardState::Error(err);
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                    });
                }
                MediaKind::Svg => {
                    let decode_source = source.clone();
                    let decoded =
                        cx.background_executor()
                            .spawn(async move {
                                decode_svg_image(&decode_source, max_side, &svg_renderer)
                            })
                            .await;
                    let _ = this.update(cx, |this, cx| match decoded {
                        Ok((render_image, nw, nh, version)) => {
                            let cache_key =
                                media_cache_key(&this.source.canonical_key(), version, max_side);
                            let cache = crate::image_memory::images(cx);
                            cache.update(cx, |cache, cx| {
                                cache.insert_ready(cache_key, render_image, cx);
                            });
                            this.state = CardState::ImageReady {
                                cache_key,
                                natural_width: nw,
                                natural_height: nh,
                                format_label: "SVG",
                                version,
                                truncated_animation: false,
                            };
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                        Err(err) => {
                            this.state = CardState::Error(err);
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                    });
                }
                MediaKind::Video => {
                    let decode_source = source.clone();
                    let loaded = cx
                        .background_executor()
                        .spawn(async move { load_video_with_poster(&decode_source, max_side) })
                        .await;
                    let _ = this.update(cx, |this, cx| match loaded {
                        Ok(result) => {
                            let poster_key = result.poster.map(|poster| {
                                let key = media_cache_key(
                                    &this.source.canonical_key(),
                                    result.version,
                                    max_side,
                                );
                                let cache = crate::image_memory::images(cx);
                                cache.update(cx, |cache, cx| {
                                    cache.insert_ready(key, poster, cx);
                                });
                                key
                            });
                            this.state = CardState::VideoReady {
                                poster_key,
                                natural_width: result.natural_width,
                                natural_height: result.natural_height,
                                duration: result.duration,
                                local_path: result.local_path,
                                version: result.version,
                                _temp: result.temp,
                                playing: false,
                                #[cfg(target_os = "macos")]
                                player: None,
                            };
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                        Err(err) => {
                            this.state = CardState::Error(err);
                            cx.emit(InlineMediaChanged);
                            cx.notify();
                        }
                    });
                }
                MediaKind::Html => {}
            }
        }));
    }

    fn open_lightbox(&self, window: &mut Window, cx: &mut Context<Self>) {
        let alt: SharedString = if !self.alt.trim().is_empty() {
            self.alt.clone().into()
        } else {
            self.display_name.clone().into()
        };
        let source = match &self.source {
            MediaSource::LocalPath(path) => crate::image_lightbox::Source::Path(path.clone()),
            MediaSource::DataImage { mime, data } => crate::image_lightbox::Source::Embedded {
                data: Arc::from(data.as_str()),
                mime: mime.clone().into(),
            },
            MediaSource::RemotePath(path) => {
                window.dispatch_action(Box::new(crate::file_editor::OpenPath(path.clone())), cx);
                return;
            }
        };
        window.dispatch_action(Box::new(crate::image_lightbox::Open { source, alt }), cx);
    }

    fn copy_image(&mut self, cache_key: u64, cx: &mut Context<Self>) {
        if let Some(path) = self.source.local_path() {
            cx.write_to_clipboard(ClipboardItem {
                entries: vec![ClipboardEntry::ExternalPaths(ExternalPaths(
                    vec![path.to_path_buf()].into(),
                ))],
            });
            self.flash_copied(cx);
            return;
        }
        let image = {
            let cache = crate::image_memory::images(cx);
            cache.update(cx, |cache, _| cache.get(cache_key)?.ok())
        };
        if let Some(render_image) = image {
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
                    let _ = this.update(cx, |this, cx| this.flash_copied(cx));
                }
            })
            .detach();
        }
    }

    fn flash_copied(&mut self, cx: &mut Context<Self>) {
        self.copied = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(1500))
                .await;
            let _ = this.update(cx, |this, cx| {
                this.copied = false;
                cx.notify();
            });
        })
        .detach();
    }

    fn caption_text(&self) -> Option<String> {
        if !self.alt.trim().is_empty() && self.alt.trim() != self.display_name {
            return Some(self.alt.trim().to_owned());
        }
        self.title
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(ToOwned::to_owned)
    }
}

impl gpui::Render for InlineMediaCard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let openable = self.source.openable_path();
        let local_path = self.source.local_path().map(ToOwned::to_owned);

        match &mut self.state {
            CardState::Loading { probed_ratio } => {
                let placeholder = div()
                    .size_full()
                    .bg(content(0.05))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(px(12.))
                    .text_color(content(0.45))
                    .child(format!("Loading {}…", self.display_name))
                    .into_any_element();
                let body = if let Some(ratio) = *probed_ratio {
                    FittedMedia::new(placeholder, ratio, MAX_INLINE_CARD_HEIGHT).into_any_element()
                } else {
                    div()
                        .w_full()
                        .h(px(PLACEHOLDER_HEIGHT))
                        .child(placeholder)
                        .into_any_element()
                };
                div()
                    .w_full()
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.06))
                    .child(body)
                    .into_any_element()
            }
            CardState::Error(err) => {
                let err_msg = err.clone();
                let display = self.display_name.clone();
                div()
                    .id(("inline-media-fallback", self.id))
                    .px_3()
                    .py_2()
                    .rounded(px(8.))
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.04))
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .text_size(px(12.))
                    .text_color(content(0.65))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1p5()
                            .min_w_0()
                            .child(icon("image", 14.).text_color(content(0.45)))
                            .child(div().truncate().child(display))
                            .child(
                                div()
                                    .text_size(px(11.))
                                    .text_color(content(0.45))
                                    .child(format!("({err_msg})")),
                            ),
                    )
                    .when_some(openable, |d, path| {
                        d.child(
                            div()
                                .id(("inline-media-open-err", self.id))
                                .role(Role::Button)
                                .cursor_pointer()
                                .text_size(px(11.))
                                .text_color(accent_color())
                                .child("Open")
                                .on_click(move |_, window, cx| {
                                    window.dispatch_action(
                                        Box::new(crate::file_editor::OpenPath(path.clone())),
                                        cx,
                                    );
                                }),
                        )
                    })
                    .into_any_element()
            }
            CardState::ImageReady {
                cache_key,
                natural_width,
                natural_height,
                format_label,
                truncated_animation,
                ..
            } => {
                let cache_key = *cache_key;
                let nw = *natural_width;
                let nh = *natural_height;
                let format_label = *format_label;
                let truncated = *truncated_animation;
                let ratio = (nw.max(1) as f32 / nh.max(1) as f32).clamp(0.25, 6.0);
                let cached = {
                    let cache = crate::image_memory::images(cx);
                    cache.update(cx, |cache, _| cache.get(cache_key).and_then(Result::ok))
                };
                // If evicted from the global 96 MiB budget while off-screen, reload transparently.
                if cached.is_none() {
                    self.start_probe_and_decode(false, cx);
                }

                let image_el = match cached {
                    Some(render_image) => img(ImageSource::Render(render_image))
                        .size_full()
                        .object_fit(ObjectFit::Contain)
                        .into_any_element(),
                    None => div()
                        .size_full()
                        .bg(content(0.05))
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(px(12.))
                        .text_color(content(0.45))
                        .child("Reloading image…")
                        .into_any_element(),
                };

                let media_box = div()
                    .id(("inline-image-hit", self.id))
                    .group("inline-media-card")
                    .relative()
                    .w_full()
                    .cursor_pointer()
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.open_lightbox(window, cx);
                    }))
                    .child(FittedMedia::new(image_el, ratio, MAX_INLINE_CARD_HEIGHT))
                    .when(truncated, |d| {
                        d.child(
                            div()
                                .absolute()
                                .bottom_2()
                                .left_2()
                                .px_2()
                                .py(px(3.))
                                .rounded(px(6.))
                                .bg(black(0.65))
                                .text_size(px(11.))
                                .text_color(white(0.9))
                                .child("First frame · Click for Lightbox"),
                        )
                    })
                    .child(
                        div()
                            .absolute()
                            .top_2()
                            .right_2()
                            .opacity(0.)
                            .group_hover("inline-media-card", |s| s.opacity(1.))
                            .flex()
                            .items_center()
                            .gap_1()
                            .px_1p5()
                            .py_1()
                            .rounded(px(7.))
                            .bg(black(0.72))
                            .border_1()
                            .border_color(white(0.14))
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .child(hover_btn(
                                ("media-zoom", self.id),
                                "Zoom",
                                cx.listener(|this, _, window, cx| {
                                    this.open_lightbox(window, cx);
                                }),
                            ))
                            .child(hover_btn(
                                ("media-copy", self.id),
                                if self.copied { "Copied" } else { "Copy" },
                                cx.listener(move |this, _, _, cx| {
                                    this.copy_image(cache_key, cx);
                                }),
                            ))
                            .when_some(openable.clone(), |d, path| {
                                d.child(hover_btn(
                                    ("media-open", self.id),
                                    "Open",
                                    move |_, window, cx| {
                                        window.dispatch_action(
                                            Box::new(crate::file_editor::OpenPath(path.clone())),
                                            cx,
                                        );
                                    },
                                ))
                            })
                            .when_some(local_path.clone(), |d, path| {
                                d.child(hover_btn(
                                    ("media-reveal", self.id),
                                    "Reveal",
                                    move |_, _, cx| {
                                        let path = path.clone();
                                        cx.background_executor()
                                            .spawn(async move {
                                                let _ = monocode_core::files::reveal_path(&path);
                                            })
                                            .detach();
                                    },
                                ))
                            })
                            .child(hover_btn(
                                ("media-refresh", self.id),
                                "Refresh",
                                cx.listener(|this, _, _, cx| {
                                    this.start_probe_and_decode(false, cx);
                                }),
                            )),
                    );

                let caption = self.caption_text();
                let meta = format!("{nw}×{nh} · {format_label}");

                div()
                    .id(("inline-image-card", self.id))
                    .w_full()
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.06))
                    .flex()
                    .flex_col()
                    .child(media_box)
                    .child(
                        div()
                            .px_3()
                            .py_1p5()
                            .border_t_1()
                            .border_color(content(0.08))
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .text_size(px(11.))
                            .text_color(content(0.55))
                            .child(
                                div()
                                    .truncate()
                                    .child(caption.unwrap_or_else(|| self.display_name.clone())),
                            )
                            .child(div().flex_shrink_0().child(meta)),
                    )
                    .into_any_element()
            }
            CardState::VideoReady {
                poster_key,
                natural_width,
                natural_height,
                duration,
                local_path,
                playing,
                #[cfg(target_os = "macos")]
                player,
                ..
            } => {
                let nw = (*natural_width).max(16);
                let nh = (*natural_height).max(9);
                let ratio = (nw as f32 / nh as f32).clamp(0.4, 3.0);
                let duration_val = *duration;
                let poster_key = *poster_key;
                let video_path = local_path.clone();
                let is_playing = *playing;
                let obscured = crate::native_view_gate::is_obscured() || !window.is_window_active();

                #[cfg(target_os = "macos")]
                let active_player = if is_playing && self.visible && !self.scroll_frozen {
                    let v = player.get_or_insert_with(|| {
                        let v =
                            crate::native_video::Video::new(video_path.to_string_lossy().into());
                        v.play();
                        v
                    });
                    Some(v.element_clipped(self.transcript_bounds, obscured))
                } else {
                    if let Some(v) = player.as_ref() {
                        v.hide();
                    }
                    None
                };
                #[cfg(not(target_os = "macos"))]
                let active_player: Option<gpui::AnyElement> = {
                    let _ = (is_playing, obscured);
                    None
                };

                let poster_img = poster_key.and_then(|key| {
                    let cache = crate::image_memory::images(cx);
                    cache.update(cx, |cache, _| cache.get(key).and_then(Result::ok))
                });

                let inner = if let Some(player_el) = active_player {
                    player_el
                } else {
                    div()
                        .id(("inline-video-poster", self.id))
                        .relative()
                        .size_full()
                        .bg(black(0.85))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_center()
                        .when_some(poster_img, |d, poster| {
                            d.child(
                                img(ImageSource::Render(poster))
                                    .absolute()
                                    .size_full()
                                    .object_fit(ObjectFit::Contain),
                            )
                        })
                        .child(
                            div()
                                .size(px(52.))
                                .rounded_full()
                                .bg(black(0.65))
                                .border_1()
                                .border_color(white(0.25))
                                .flex()
                                .items_center()
                                .justify_center()
                                .text_color(white(0.95))
                                .child(icon("play", 20.)),
                        )
                        .when(duration_val.is_finite() && duration_val > 0.0, |d| {
                            let secs = duration_val.round() as u64;
                            d.child(
                                div()
                                    .absolute()
                                    .bottom_2()
                                    .right_2()
                                    .px_1p5()
                                    .py(px(2.))
                                    .rounded(px(5.))
                                    .bg(black(0.7))
                                    .text_size(px(11.))
                                    .text_color(white(0.9))
                                    .child(format!("{}:{:02}", secs / 60, secs % 60)),
                            )
                        })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            #[cfg(target_os = "macos")]
                            {
                                if let CardState::VideoReady { playing, .. } = &mut this.state {
                                    *playing = true;
                                    cx.notify();
                                }
                            }
                            #[cfg(not(target_os = "macos"))]
                            {
                                let path = video_path.to_string_lossy();
                                cx.open_url(&format!(
                                    "file://{}",
                                    path.replace('%', "%25")
                                        .replace(' ', "%20")
                                        .replace('#', "%23")
                                        .replace('?', "%3F")
                                ));
                            }
                        }))
                        .into_any_element()
                };

                div()
                    .id(("inline-video-card", self.id))
                    .w_full()
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.06))
                    .flex()
                    .flex_col()
                    .child(FittedMedia::new(inner, ratio, MAX_INLINE_CARD_HEIGHT))
                    .child(
                        div()
                            .px_3()
                            .py_1p5()
                            .border_t_1()
                            .border_color(content(0.08))
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .text_size(px(11.))
                            .text_color(content(0.55))
                            .child(div().truncate().child(self.display_name.clone()))
                            .child(div().flex().items_center().gap_2().when_some(
                                openable,
                                |d, path| {
                                    d.child(
                                        div()
                                            .id(("video-open-editor", self.id))
                                            .role(Role::Button)
                                            .cursor_pointer()
                                            .text_color(accent_color())
                                            .child("Open")
                                            .on_click(move |_, window, cx| {
                                                window.dispatch_action(
                                                    Box::new(crate::file_editor::OpenPath(
                                                        path.clone(),
                                                    )),
                                                    cx,
                                                );
                                            }),
                                    )
                                },
                            )),
                    )
                    .into_any_element()
            }
        }
    }
}

fn hover_btn(
    id: (&'static str, u64),
    label: &'static str,
    on_click: impl Fn(&gpui::ClickEvent, &mut Window, &mut gpui::App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .role(Role::Button)
        .px_1p5()
        .py(px(2.))
        .rounded(px(4.))
        .text_size(px(11.))
        .text_color(white(0.85))
        .hover(|s| s.bg(white(0.14)).text_color(white(1.)))
        .cursor_pointer()
        .child(label)
        .on_click(on_click)
}

fn media_cache_key(canonical: &str, version: Option<FileVersion>, max_side: u32) -> u64 {
    let mut hasher = DefaultHasher::new();
    "inline-media".hash(&mut hasher);
    canonical.hash(&mut hasher);
    version.hash(&mut hasher);
    max_side.hash(&mut hasher);
    hasher.finish()
}

struct DecodedRaster {
    render_image: Arc<RenderImage>,
    natural_width: u32,
    natural_height: u32,
    format_label: &'static str,
    version: Option<FileVersion>,
    truncated_animation: bool,
}

fn decode_raster_image(source: &MediaSource, max_side: u32) -> Result<DecodedRaster, String> {
    let (bytes, format, version) = monocode_core::inline_media::read_raw_image_bytes(source)?;

    #[cfg(target_os = "macos")]
    if matches!(format, "avif" | "tiff") {
        let (bgra, nw, nh) = crate::native_view_gate::cg::decode_nsimage_bgra(&bytes, max_side)
            .ok_or_else(|| format!("Couldn’t decode {format} image."))?;
        let render_image = Arc::new(RenderImage::new(vec![image::Frame::new(bgra)]));
        return Ok(DecodedRaster {
            render_image,
            natural_width: nw,
            natural_height: nh,
            format_label: if format == "avif" { "AVIF" } else { "TIFF" },
            version,
            truncated_animation: false,
        });
    }

    let decoded =
        monocode_core::inline_media::decode_image_bytes(&bytes, format, max_side, version)?;
    let frames: Vec<image::Frame> = decoded
        .frames
        .into_iter()
        .map(|frame| {
            if frame.delay_ms > 0 {
                image::Frame::from_parts(
                    frame.bgra,
                    0,
                    0,
                    image::Delay::from_numer_denom_ms(frame.delay_ms, 1),
                )
            } else {
                image::Frame::new(frame.bgra)
            }
        })
        .collect();
    let render_image = Arc::new(RenderImage::new(frames));
    let format_label = match decoded.format {
        "png" => "PNG",
        "jpeg" => "JPEG",
        "gif" => "GIF",
        "webp" => "WEBP",
        "bmp" => "BMP",
        "ico" => "ICO",
        "tiff" => "TIFF",
        "avif" => "AVIF",
        _ => "IMG",
    };
    Ok(DecodedRaster {
        render_image,
        natural_width: decoded.natural_width,
        natural_height: decoded.natural_height,
        format_label,
        version: decoded.version,
        truncated_animation: decoded.truncated_animation,
    })
}

fn decode_svg_image(
    source: &MediaSource,
    max_side: u32,
    renderer: &gpui::SvgRenderer,
) -> Result<(Arc<RenderImage>, u32, u32, Option<FileVersion>), String> {
    let loaded = monocode_core::inline_media::load_svg(source)?;
    let parsed = renderer
        .parse_svg_without_images(&loaded.bytes)
        .map_err(|e| format!("Invalid SVG: {e}"))?;
    let target = max_side.min(INLINE_RETINA_2X_SIDE) as i32;
    let render_image = renderer
        .render_parsed(
            &parsed,
            SvgSize::Size(size(DevicePixels(target), DevicePixels(target))),
        )
        .map_err(|e| format!("Couldn’t rasterize SVG: {e}"))?;
    let dim = render_image.size(0);
    Ok((
        render_image,
        dim.width.0.max(1) as u32,
        dim.height.0.max(1) as u32,
        loaded.version,
    ))
}

struct LoadedVideoResult {
    poster: Option<Arc<RenderImage>>,
    natural_width: u32,
    natural_height: u32,
    duration: f64,
    local_path: std::path::PathBuf,
    version: Option<FileVersion>,
    temp: Option<Arc<monocode_core::files::document::TemporaryMedia>>,
}

fn load_video_with_poster(
    source: &MediaSource,
    max_side: u32,
) -> Result<LoadedVideoResult, String> {
    let loaded = monocode_core::inline_media::load_video(source)?;
    #[cfg(target_os = "macos")]
    let (poster, natural_width, natural_height, duration) =
        match crate::native_video::extract_poster_bgra(&loaded.local_path, max_side.min(1280)) {
            Some((bgra, nw, nh, duration)) => (
                Some(Arc::new(RenderImage::new(vec![image::Frame::new(bgra)]))),
                nw,
                nh,
                duration,
            ),
            None => (None, 16, 9, 0.0),
        };
    #[cfg(not(target_os = "macos"))]
    let (poster, natural_width, natural_height, duration) = {
        let _ = max_side;
        (None, 16, 9, 0.0)
    };
    Ok(LoadedVideoResult {
        poster,
        natural_width,
        natural_height,
        duration,
        local_path: loaded.local_path,
        version: loaded.version,
        temp: loaded.temp,
    })
}

/// Per-transcript bounded store for inline image/SVG/video and HTML cards.
/// Keyed by stable `(row_key, canonical_source)` so new unrelated assistant
/// messages never remount or lose interactive HTML state.
pub(super) struct CachedMedia {
    canonical: String,
    view: Entity<InlineMediaCard>,
    touched: Instant,
    _changes: Subscription,
}

pub(super) struct CachedHtml {
    canonical: String,
    view: Entity<InlineHtmlCard>,
    touched: Instant,
    _changes: Subscription,
}

#[derive(Default)]
pub(super) struct InlineMediaStore {
    media: HashMap<(usize, usize), CachedMedia>,
    html: HashMap<(usize, usize), CachedHtml>,
    last_scroll_at: Option<Instant>,
    scroll_settle_task: Option<Task<()>>,
}

impl InlineMediaStore {
    pub(super) fn clear(&mut self, cx: &mut App) {
        for cached in self.media.values() {
            cached.view.update(cx, |card, _| card.hide_native());
        }
        for cached in self.html.values() {
            cached.view.read(cx).release_native();
        }
        self.media.clear();
        self.html.clear();
        self.scroll_settle_task = None;
    }

    pub(super) fn history_weight(&self) -> usize {
        self.media
            .len()
            .saturating_mul(MEDIA_HISTORY_WEIGHT_EACH)
            .saturating_add(self.html.len().saturating_mul(HTML_HISTORY_WEIGHT_EACH))
    }

    pub(super) fn is_scroll_frozen(&self) -> bool {
        self.last_scroll_at
            .is_some_and(|at| at.elapsed() < SCROLL_FREEZE_SETTLE)
    }

    pub(super) fn note_scroll(&mut self, cx: &mut Context<TranscriptView>) {
        self.last_scroll_at = Some(Instant::now());
        if !self.html.is_empty() {
            crate::inline_html::hide_all_live();
        }
        if self.html.is_empty() && self.media.is_empty() {
            return;
        }
        self.scroll_settle_task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(SCROLL_FREEZE_SETTLE).await;
            let _ = this.update(cx, |_, cx| cx.notify());
        }));
    }

    pub(super) fn sync_visibility(&mut self, visible: bool, cx: &mut App) {
        if !visible {
            for cached in self.media.values() {
                cached.view.update(cx, |card, _| card.hide_native());
            }
            for cached in self.html.values() {
                cached.view.update(cx, |card, _| {
                    card.set_transcript_state(false, false, None);
                });
            }
        } else {
            for cached in self.media.values() {
                cached.view.update(cx, |card, cx| {
                    card.check_for_disk_update(cx);
                });
            }
            for cached in self.html.values() {
                cached.view.update(cx, |card, cx| {
                    card.check_for_disk_update(cx);
                });
            }
        }
    }

    pub(super) fn hide_native_for_overlay(&self, cx: &mut App) {
        for cached in self.media.values() {
            cached.view.update(cx, |card, _| card.hide_native());
        }
        for cached in self.html.values() {
            cached.view.read(cx).hide_native();
        }
    }
}

impl TranscriptView {
    /// Render a `Part::Media` row cleanly using either `InlineHtmlCard` or
    /// `InlineMediaCard`, sharing the transcript's bounded cache and viewport clip.
    pub(super) fn inline_media(
        &mut self,
        row_key: (usize, usize),
        src: &str,
        alt: &str,
        title: Option<&str>,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let Some(resolved) = monocode_core::inline_media::resolve_markdown_media(
            src,
            self.file_link_base.as_deref(),
        ) else {
            return div()
                .text_size(px(13.))
                .text_color(content(0.5))
                .child(if alt.is_empty() { src } else { alt }.to_owned())
                .into_any_element();
        };

        let canonical = resolved.source.canonical_key();
        let scroll_frozen = self.inline_media.is_scroll_frozen();
        let visible = self.visible;
        let transcript_bounds = (self.viewport.size.width > px(0.)
            && self.viewport.size.height > px(0.))
        .then_some(self.viewport);

        if resolved.kind == MediaKind::Html {
            let unchanged = self
                .inline_media
                .html
                .get(&row_key)
                .is_some_and(|cached| cached.canonical == canonical);
            if !unchanged {
                if let Some(old) = self.inline_media.html.remove(&row_key) {
                    old.view.read(cx).release_native();
                }
                if self.inline_media.html.len() >= RETAINED_HTML_CARDS
                    && let Some(oldest) = self
                        .inline_media
                        .html
                        .iter()
                        .min_by_key(|(_, c)| c.touched)
                        .map(|(&k, _)| k)
                    && let Some(removed) = self.inline_media.html.remove(&oldest)
                {
                    removed.view.read(cx).release_native();
                }
                let view = cx.new(|cx| {
                    InlineHtmlCard::new(
                        resolved.source,
                        resolved.display_name,
                        alt.to_owned(),
                        title.map(ToOwned::to_owned),
                        cx,
                    )
                });
                let changes = cx.subscribe(&view, |this, _, _: &InlineHtmlChanged, cx| {
                    this.remeasure_media_rows();
                    this.list
                        .remeasure_items(this.footer_ix()..this.footer_ix() + 1);
                    cx.notify();
                });
                self.inline_media.html.insert(
                    row_key,
                    CachedHtml {
                        canonical,
                        view,
                        touched: Instant::now(),
                        _changes: changes,
                    },
                );
            }
            let cached = self.inline_media.html.get_mut(&row_key).unwrap();
            cached.touched = Instant::now();
            let view = cached.view.clone();
            view.update(cx, |card, _| {
                card.set_transcript_state(visible, scroll_frozen, transcript_bounds);
            });
            return div()
                .w_full()
                .min_w_0()
                .py_1()
                .child(view)
                .into_any_element();
        }

        let max_side = if window.scale_factor() >= 2.5 {
            INLINE_RETINA_3X_SIDE
        } else {
            INLINE_RETINA_2X_SIDE
        };
        let unchanged = self
            .inline_media
            .media
            .get(&row_key)
            .is_some_and(|cached| cached.canonical == canonical);
        if !unchanged {
            self.inline_media.media.remove(&row_key);
            if self.inline_media.media.len() >= RETAINED_MEDIA_CARDS
                && let Some(oldest) = self
                    .inline_media
                    .media
                    .iter()
                    .min_by_key(|(_, c)| c.touched)
                    .map(|(&k, _)| k)
            {
                self.inline_media.media.remove(&oldest);
            }
            let view = cx.new(|cx| {
                InlineMediaCard::new(
                    resolved,
                    alt.to_owned(),
                    title.map(ToOwned::to_owned),
                    max_side,
                    cx,
                )
            });
            let changes = cx.subscribe(&view, |this, _, _: &InlineMediaChanged, cx| {
                this.remeasure_media_rows();
                this.list
                    .remeasure_items(this.footer_ix()..this.footer_ix() + 1);
                cx.notify();
            });
            self.inline_media.media.insert(
                row_key,
                CachedMedia {
                    canonical,
                    view,
                    touched: Instant::now(),
                    _changes: changes,
                },
            );
        }
        let cached = self.inline_media.media.get_mut(&row_key).unwrap();
        cached.touched = Instant::now();
        let view = cached.view.clone();
        view.update(cx, |card, _| {
            card.set_transcript_state(visible, scroll_frozen, transcript_bounds);
        });
        div()
            .w_full()
            .min_w_0()
            .py_1()
            .child(view)
            .into_any_element()
    }

    pub(super) fn remeasure_media_rows(&mut self) {
        self.measurements.forget_media_rows();
        for ix in 0..self.rows.len() {
            if matches!(&self.rows[ix].body, Body::Markdown(md) if matches!(md.part, markdown::Part::Media { .. }))
            {
                self.list.remeasure_items(ix..ix + 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestAppContext;

    #[gpui::test]
    fn svg_security_policy_blocks_external_local_image_href(cx: &mut TestAppContext) {
        let dir =
            std::env::temp_dir().join(format!("monocode-inline-svg-sec-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let secret_png = dir.join("secret.png");
        image::RgbaImage::from_pixel(4, 4, image::Rgba([255, 0, 0, 255]))
            .save(&secret_png)
            .unwrap();
        let svg_path = dir.join("embed.svg");
        let svg_body = format!(
            r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="8" height="8"><rect width="8" height="8" fill="#00ff00"/><image xlink:href="file://{}" width="8" height="8"/></svg>"##,
            secret_png.display()
        );
        std::fs::write(&svg_path, svg_body).unwrap();

        let renderer = cx.update(|cx| cx.svg_renderer());
        let (img, w, h, _) =
            decode_svg_image(&MediaSource::LocalPath(svg_path), 1600, &renderer).unwrap();
        assert!(w > 0 && h > 0);
        // If the external red PNG had loaded, pixels would be red (BGRA [0, 0, 255, 255]).
        // Instead, only the green rect (BGRA [0, 255, 0, 255]) must be present.
        let bytes = img.as_bytes(0).unwrap();
        assert_eq!(bytes[0], 0);
        assert_eq!(bytes[1], 255);
        assert_eq!(bytes[2], 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[gpui::test]
    fn mtime_change_produces_distinct_cache_key(cx: &mut TestAppContext) {
        let _ = cx;
        let v1 = Some(FileVersion {
            size: 100,
            modified_ns: Some(1_000),
        });
        let v2 = Some(FileVersion {
            size: 100,
            modified_ns: Some(2_000),
        });
        let k1 = media_cache_key("local:/tmp/chart.png", v1, 1600);
        let k2 = media_cache_key("local:/tmp/chart.png", v2, 1600);
        assert_ne!(k1, k2);
    }

    #[gpui::test]
    fn transcript_renders_inline_png_and_html_and_accounts_history_weight(cx: &mut TestAppContext) {
        cx.update(crate::image_memory::init);
        let dir =
            std::env::temp_dir().join(format!("monocode-inline-transcript-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let png_path = dir.join("plot.png");
        image::RgbaImage::from_pixel(32, 16, image::Rgba([40, 120, 220, 255]))
            .save(&png_path)
            .unwrap();
        let html_path = dir.join("dashboard.html");
        std::fs::write(&html_path, "<!doctype html><title>Bench</title><h1>Hi</h1>").unwrap();

        let transcript = cx.new(|_| TranscriptView::new());
        let markdown = format!(
            "Here are the artifacts:\n\n![Latency Plot]({})\n\n[Bench Dashboard]({})\n",
            png_path.display(),
            html_path.display()
        );
        transcript.update(cx, |t, cx| {
            t.file_link_base = Some(dir.to_string_lossy().into_owned());
            t.replace_history(
                vec![Row {
                    role: "assistant".into(),
                    text: markdown,
                    first: true,
                    sent_at: None,
                }],
                cx,
            );
        });

        let window = cx.add_empty_window();
        window.draw(
            gpui::point(px(0.), px(0.)),
            gpui::size(px(800.), px(600.)),
            |_, _| transcript.clone().into_any_element(),
        );
        cx.run_until_parked();

        transcript.read_with(cx, |t, _| {
            assert_eq!(t.inline_media.media.len(), 1);
            assert_eq!(t.inline_media.html.len(), 1);
            assert!(
                t.inline_media.history_weight()
                    >= MEDIA_HISTORY_WEIGHT_EACH + HTML_HISTORY_WEIGHT_EACH
            );
            assert!(t.history_weight() >= t.inline_media.history_weight());
        });

        transcript.update(cx, |t, cx| t.replace_history(Vec::new(), cx));
        transcript.read_with(cx, |t, _| {
            assert!(t.inline_media.media.is_empty());
            assert!(t.inline_media.html.is_empty());
            assert_eq!(t.inline_media.history_weight(), 0);
        });

        let _ = std::fs::remove_dir_all(&dir);
    }
}
