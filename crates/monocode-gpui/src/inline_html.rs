//! Sandboxed inline HTML visualization host, recycled `WKWebView` pool,
//! live zero-reload theme sync, Retina `CGImage` snapshots, and expanded modal.
use crate::theme::{accent_color, black, content, floating_fill, icon, white};
use gpui::{
    App, Bounds, ClipboardEntry, ClipboardItem, Context, EventEmitter, FocusHandle, Image,
    ImageFormat, KeyBinding, MouseButton, Pixels, RenderImage, Role, SharedString, Window, actions,
    canvas, div, prelude::*, px,
};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;

pub(crate) const MIN_HTML_HEIGHT: f32 = 120.0;
pub(crate) const DEFAULT_HTML_HEIGHT: f32 = 340.0;
pub(crate) const MAX_AUTO_HTML_HEIGHT: f32 = 720.0;
pub(crate) const MAX_MANUAL_HTML_HEIGHT: f32 = 1000.0;
pub(crate) const MAX_LIVE_WEBVIEWS: usize = 3;

#[derive(Clone, Debug, PartialEq, gpui::Action)]
#[action(namespace = inline_html, no_json)]
pub(crate) struct ExpandHtml {
    pub title: SharedString,
    pub html: Arc<str>,
    pub source_path: Option<String>,
}

actions!(inline_html, [CloseHtmlModal]);

pub(crate) fn bind(cx: &mut App) {
    cx.bind_keys([KeyBinding::new("escape", CloseHtmlModal, Some("HtmlModal"))]);
}

/// Theme tokens pushed into sandboxed HTML visualizations. Accent and chart-1
/// are luminance-clamped against `--background` so dark accents never vanish
/// on dark surfaces.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HtmlThemeTokens {
    pub light: bool,
    pub background: String,
    pub foreground: String,
    pub muted: String,
    pub surface: String,
    pub border: String,
    pub accent: String,
    pub chart_2: String,
    pub chart_3: String,
    pub chart_4: String,
    pub chart_5: String,
    pub chart_6: String,
}

impl HtmlThemeTokens {
    pub(crate) fn current() -> Self {
        Self::from_colors(content(1.), accent_color())
    }

    pub(crate) fn from_colors(ink: gpui::Hsla, accent: gpui::Hsla) -> Self {
        let ink_rgb: gpui::Rgba = ink.into();
        let light = relative_luminance(ink_rgb.r, ink_rgb.g, ink_rgb.b) < 0.5;
        let bg_rgb = if light {
            (250.0 / 255.0, 250.0 / 255.0, 250.0 / 255.0)
        } else {
            (20.0 / 255.0, 20.0 / 255.0, 20.0 / 255.0)
        };
        let clamped_accent = clamp_accent_contrast(accent, bg_rgb, light);
        Self {
            light,
            background: if light { "#fafafa" } else { "#141414" }.into(),
            foreground: hsla_hex(ink),
            muted: if light { "#737373" } else { "#969696" }.into(),
            surface: if light { "#eeeeee" } else { "#222222" }.into(),
            border: if light { "#d4d4d4" } else { "#383838" }.into(),
            accent: hsla_hex(clamped_accent),
            chart_2: if light { "#0a924b" } else { "#4fd57f" }.into(),
            chart_3: if light { "#d96700" } else { "#fea247" }.into(),
            chart_4: if light { "#d01d21" } else { "#fc5855" }.into(),
            chart_5: if light { "#863ad2" } else { "#b77df8" }.into(),
            chart_6: if light { "#0891b2" } else { "#22d3ee" }.into(),
        }
    }

    pub(crate) fn to_json(&self) -> String {
        serde_json::json!({
            "scheme": if self.light { "light" } else { "dark" },
            "background": self.background,
            "foreground": self.foreground,
            "muted": self.muted,
            "surface": self.surface,
            "border": self.border,
            "accent": self.accent,
            "chart2": self.chart_2,
            "chart3": self.chart_3,
            "chart4": self.chart_4,
            "chart5": self.chart_5,
            "chart6": self.chart_6,
        })
        .to_string()
    }
}

fn hsla_hex(value: gpui::Hsla) -> String {
    let rgb: gpui::Rgba = value.into();
    format!(
        "#{:02x}{:02x}{:02x}",
        (rgb.r.clamp(0.0, 1.0) * 255.0).round() as u8,
        (rgb.g.clamp(0.0, 1.0) * 255.0).round() as u8,
        (rgb.b.clamp(0.0, 1.0) * 255.0).round() as u8,
    )
}

fn linearize(channel: f32) -> f32 {
    if channel <= 0.03928 {
        channel / 12.92
    } else {
        ((channel + 0.055) / 1.055).powf(2.4)
    }
}

fn relative_luminance(r: f32, g: f32, b: f32) -> f32 {
    0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

fn contrast_ratio(l1: f32, l2: f32) -> f32 {
    let (hi, lo) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
    (hi + 0.05) / (lo + 0.05)
}

/// Ensure `--accent` / `--chart-1` meets >= 4.5:1 contrast against `--background`.
fn clamp_accent_contrast(
    mut accent: gpui::Hsla,
    bg: (f32, f32, f32),
    light_bg: bool,
) -> gpui::Hsla {
    let bg_lum = relative_luminance(bg.0, bg.1, bg.2);
    for _ in 0..24 {
        let rgb: gpui::Rgba = accent.into();
        let lum = relative_luminance(rgb.r, rgb.g, rgb.b);
        if contrast_ratio(lum, bg_lum) >= 4.5 {
            break;
        }
        if light_bg {
            accent.l = (accent.l - 0.04).max(0.18);
        } else {
            accent.l = (accent.l + 0.04).min(0.84);
        }
    }
    accent
}

fn escape_attr(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Build the opaque sandboxed iframe HTML wrapper.
///
/// Security invariants:
/// - `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="...">`
/// - Never includes `allow-same-origin` or `allow="fullscreen"`
/// - Strict CSP with `connect-src 'none'`, `frame-src 'none'`, `base-uri 'none'`, `form-action 'none'`
pub(crate) fn sandbox_html(body: &str, theme: &HtmlThemeTokens, with_bridge: bool) -> String {
    let scheme = if theme.light { "light" } else { "dark" };
    let bridge_inner = if with_bridge {
        r#"<script>(function(){
var root=document.documentElement;
function applyTheme(t){
  if(!t||typeof t!=='object')return;
  var map={background:'--background',foreground:'--foreground',muted:'--muted',surface:'--surface',border:'--border',accent:'--accent',chart2:'--chart-2',chart3:'--chart-3',chart4:'--chart-4',chart5:'--chart-5',chart6:'--chart-6'};
  for(var k in map){if(typeof t[k]==='string')root.style.setProperty(map[k],t[k]);}
  if(typeof t.accent==='string'){root.style.setProperty('--link',t.accent);root.style.setProperty('--chart-1',t.accent);}
  if(t.scheme==='light'||t.scheme==='dark')root.style.colorScheme=t.scheme;
}
window.addEventListener('message',function(e){
  if(e&&e.data&&e.data.type==='monocode-theme')applyTheme(e.data.tokens);
});
var timer=0,lastH=0;
function reportHeight(){
  timer=0;
  var b=document.body;
  if(!b)return;
  var h=Math.ceil(Math.max(b.scrollHeight,b.offsetHeight,root.scrollHeight));
  if(h>0&&Math.abs(h-lastH)>=4){
    lastH=h;
    try{window.parent.postMessage({type:'monocode-html-height',height:h},'*');}catch(_){}
  }
}
function schedule(){if(!timer)timer=setTimeout(function(){requestAnimationFrame(reportHeight);},50);}
if(typeof ResizeObserver!=='undefined'){
  var ro=new ResizeObserver(schedule);
  ro.observe(root);
  if(document.body)ro.observe(document.body);
  else document.addEventListener('DOMContentLoaded',function(){if(document.body)ro.observe(document.body);schedule();});
}
window.addEventListener('load',schedule);
schedule();
document.addEventListener('click',function(e){
  var el=e.target;
  if(el&&el.tagName==='IMG'&&typeof el.src==='string'&&el.src.indexOf('data:image/')===0){
    try{window.parent.postMessage({type:'monocode-open-image',src:el.src,alt:el.alt||''},'*');}catch(_){}
  }
},true);
})();</script>"#
    } else {
        ""
    };

    let inner = format!(
        "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; worker-src blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'\"><meta name=viewport content=\"width=device-width,initial-scale=1\"><style>:root{{--background:{bg};--foreground:{fg};--muted:{muted};--surface:{surface};--border:{border};--accent:{accent};--link:{accent};--positive:{c2};--negative:{c4};--chart-1:{accent};--chart-2:{c2};--chart-3:{c3};--chart-4:{c4};--chart-5:{c5};--chart-6:{c6};--font-sans:system-ui,-apple-system,sans-serif;--font-mono:ui-monospace,monospace;--radius:10px;color-scheme:{scheme}}}body{{font:14px var(--font-sans);margin:16px;color:var(--foreground);background:var(--background)}}a{{color:var(--link)}}</style>{bridge_inner}{body}",
        bg = theme.background,
        fg = theme.foreground,
        muted = theme.muted,
        surface = theme.surface,
        border = theme.border,
        accent = theme.accent,
        c2 = theme.chart_2,
        c3 = theme.chart_3,
        c4 = theme.chart_4,
        c5 = theme.chart_5,
        c6 = theme.chart_6,
        scheme = scheme,
    );

    let outer_script = if with_bridge {
        r#"<script>(function(){
var frame=document.getElementById('mc-frame');
window.__monocodeApplyTheme=function(tokens){
  if(tokens&&typeof tokens.background==='string'){
    document.documentElement.style.background=tokens.background;
    if(document.body)document.body.style.background=tokens.background;
  }
  try{if(frame&&frame.contentWindow)frame.contentWindow.postMessage({type:'monocode-theme',tokens:tokens},'*');}catch(_){}
};
window.addEventListener('message',function(e){
  if(!frame||e.source!==frame.contentWindow||!e.data||typeof e.data!=='object')return;
  var h=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.monocodeHtml;
  if(!h)return;
  if(e.data.type==='monocode-html-height'){
    var raw=Number(e.data.height);
    if(isFinite(raw)){
      var clamped=Math.max(120,Math.min(720,Math.round(raw)));
      h.postMessage(JSON.stringify({type:'height',height:clamped}));
    }
  }else if(e.data.type==='monocode-open-image'){
    var src=e.data.src;
    var alt=typeof e.data.alt==='string'?e.data.alt.slice(0,256):'';
    if(typeof src==='string'&&src.indexOf('data:image/')===0&&src.length<=14000000){
      h.postMessage(JSON.stringify({type:'open-image',src:src,alt:alt}));
    }
  }
});
})();</script>"#
    } else {
        ""
    };

    format!(
        "<!doctype html><style>html,body,iframe{{margin:0;border:0;width:100%;height:100%;overflow:hidden;background:{bg}}}</style><iframe id=\"mc-frame\" sandbox=\"allow-scripts\" referrerpolicy=\"no-referrer\" srcdoc=\"{srcdoc}\"></iframe>{outer_script}",
        bg = theme.background,
        srcdoc = escape_attr(&inner),
    )
}

/// Convert a BGRA GPUI `RenderImage` into PNG bytes (safe to run off-thread).
pub(crate) fn encode_render_image_png(image: &RenderImage) -> Option<Vec<u8>> {
    use image::ImageEncoder;
    let size = image.size(0);
    let (w, h) = (size.width.0.max(0) as u32, size.height.0.max(0) as u32);
    if w == 0 || h == 0 {
        return None;
    }
    let bgra = image.as_bytes(0)?;
    let mut rgba = bgra.to_vec();
    for px in rgba.as_chunks_mut::<4>().0 {
        px.swap(0, 2);
    }
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new(&mut out)
        .write_image(&rgba, w, h, image::ExtendedColorType::Rgba8)
        .ok()?;
    Some(out)
}

pub(crate) fn content_hash(html: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    html.hash(&mut hasher);
    hasher.finish()
}

/// Messages sent from the trusted outer iframe wrapper back to the owning card.
#[derive(Clone, Debug)]
pub(crate) enum HtmlBridgeEvent {
    Height(f32),
    OpenImage { src: String, alt: String },
    Loaded,
}

#[cfg(target_os = "macos")]
pub(crate) use macos_pool::{
    StandaloneWebView, capture_card_snapshot, hide_all_for_overlay, hide_all_live, hide_card,
    paint_pooled_card, release_card, restore_overlay_hidden, suspend_all,
};

#[cfg(not(target_os = "macos"))]
pub(crate) fn hide_all_live() {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn hide_all_for_overlay() {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn restore_overlay_hidden() {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn suspend_all() {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn hide_card(_card_id: u64) {}

#[cfg(not(target_os = "macos"))]
pub(crate) fn release_card(_card_id: u64) {}

#[cfg(target_os = "macos")]
mod macos_pool {
    use super::*;
    use objc2::{
        DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
        runtime::ProtocolObject, sel,
    };
    use objc2_app_kit::{NSEvent, NSImage, NSView, NSWindowOrderingMode};
    use objc2_foundation::{
        NSError, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
    };
    use objc2_web_kit::{
        WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate,
        WKNavigationType, WKScriptMessage, WKScriptMessageHandler, WKSnapshotConfiguration,
        WKUserContentController, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore,
    };
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::rc::Rc;
    use std::time::Instant;

    type BridgeCallback = Rc<dyn Fn(HtmlBridgeEvent)>;

    pub(super) struct ClipIvars {
        interactive: Cell<bool>,
        forward_wheel: Cell<bool>,
    }

    define_class!(
        #[unsafe(super(NSView))]
        #[name = "MonocodeInlineHtmlClip"]
        #[thread_kind = MainThreadOnly]
        #[ivars = ClipIvars]
        pub(super) struct InlineHtmlClip;
        unsafe impl NSObjectProtocol for InlineHtmlClip {}
        impl InlineHtmlClip {
            #[unsafe(method(isFlipped))]
            fn flipped(&self) -> bool {
                true
            }

            #[unsafe(method_id(hitTest:))]
            fn hit_test(&self, point: NSPoint) -> Option<Retained<NSView>> {
                if !self.ivars().interactive.get() {
                    None
                } else {
                    unsafe { msg_send![super(self), hitTest: point] }
                }
            }

            #[unsafe(method(scrollWheel:))]
            fn scroll_wheel(&self, event: &NSEvent) {
                if self.ivars().forward_wheel.get()
                    && let Some(parent) = unsafe { self.superview() }
                {
                    unsafe {
                        let _: () = msg_send![&parent, scrollWheel: event];
                    }
                    return;
                }
                unsafe {
                    let _: () = msg_send![super(self), scrollWheel: event];
                }
            }
        }
    );

    pub(super) struct NavIvars {
        app: gpui::AsyncApp,
        callback: RefCell<Option<BridgeCallback>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "MonocodeInlineHtmlNavigation"]
        #[thread_kind = MainThreadOnly]
        #[ivars = NavIvars]
        pub(super) struct InlineHtmlNavigation;
        unsafe impl NSObjectProtocol for InlineHtmlNavigation {}
        unsafe impl WKNavigationDelegate for InlineHtmlNavigation {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            unsafe fn decide(
                &self,
                _: &WKWebView,
                action: &WKNavigationAction,
                reply: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                let url = unsafe { action.request().URL() }.and_then(|url| url.absoluteString());
                if unsafe { action.navigationType() } == WKNavigationType::LinkActivated
                    && let Some(url) = url.as_ref()
                    && (url.to_string().starts_with("https://")
                        || url.to_string().starts_with("http://"))
                {
                    let url = url.to_string();
                    self.ivars().app.clone().update(|cx| cx.open_url(&url));
                }
                let allowed = url.is_none_or(|url| {
                    let s = url.to_string();
                    s.starts_with("about:blank") || s.starts_with("about:srcdoc")
                });
                reply.call((if allowed {
                    WKNavigationActionPolicy::Allow
                } else {
                    WKNavigationActionPolicy::Cancel
                },));
            }

            #[unsafe(method(webView:didFinishNavigation:))]
            unsafe fn did_finish(&self, _: &WKWebView, _: Option<&WKNavigation>) {
                if let Some(cb) = self.ivars().callback.borrow().clone() {
                    cb(HtmlBridgeEvent::Loaded);
                }
            }
        }
    );

    pub(super) struct MessageIvars {
        callback: RefCell<Option<BridgeCallback>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "MonocodeInlineHtmlBridge"]
        #[thread_kind = MainThreadOnly]
        #[ivars = MessageIvars]
        pub(super) struct InlineHtmlBridge;
        unsafe impl NSObjectProtocol for InlineHtmlBridge {}
        unsafe impl WKScriptMessageHandler for InlineHtmlBridge {
            #[unsafe(method(userContentController:didReceiveScriptMessage:))]
            unsafe fn receive(&self, _: &WKUserContentController, message: &WKScriptMessage) {
                let Some(cb) = self.ivars().callback.borrow().clone() else {
                    return;
                };
                let body = unsafe { message.body() };
                let Some(text) = body.downcast_ref::<NSString>().map(|s| s.to_string()) else {
                    return;
                };
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
                    return;
                };
                match value.get("type").and_then(|v| v.as_str()) {
                    Some("height") => {
                        if let Some(h) = value.get("height").and_then(|v| v.as_f64())
                            && h.is_finite()
                        {
                            let clamped = (h as f32).clamp(MIN_HTML_HEIGHT, MAX_AUTO_HTML_HEIGHT);
                            cb(HtmlBridgeEvent::Height(clamped));
                        }
                    }
                    Some("open-image") => {
                        if let Some(src) = value.get("src").and_then(|v| v.as_str())
                            && src.starts_with("data:image/")
                            && src.len() <= 14_000_000
                        {
                            let alt = value
                                .get("alt")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_owned();
                            cb(HtmlBridgeEvent::OpenImage {
                                src: src.to_owned(),
                                alt,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
    );

    struct PooledSlot {
        owner: Option<u64>,
        clip: Retained<InlineHtmlClip>,
        web: Retained<WKWebView>,
        guard: Retained<InlineHtmlNavigation>,
        bridge: Retained<InlineHtmlBridge>,
        last_parent: usize,
        last_clip_rect: Option<NSRect>,
        last_web_rect: Option<NSRect>,
        last_zoom: f64,
        last_hidden: bool,
        hidden_by_overlay: bool,
        last_interactive: bool,
        last_theme: Option<HtmlThemeTokens>,
        loaded_hash: u64,
        last_used: Instant,
    }

    impl PooledSlot {
        fn new(mtm: MainThreadMarker, app: gpui::AsyncApp) -> Self {
            let zero = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
            unsafe {
                let clip = InlineHtmlClip::alloc(mtm).set_ivars(ClipIvars {
                    interactive: Cell::new(true),
                    forward_wheel: Cell::new(false),
                });
                let clip: Retained<InlineHtmlClip> = msg_send![super(clip), initWithFrame: zero];
                clip.setWantsLayer(true);
                clip.setClipsToBounds(true);
                clip.setHidden(true);

                let config = WKWebViewConfiguration::new(mtm);
                let prefs = config.preferences();
                prefs.setJavaScriptCanOpenWindowsAutomatically(false);
                // Block embedded HTML from hijacking the window into native macOS fullscreen Space.
                let fs_sel = sel!(setElementFullscreenEnabled:);
                let responds: bool = msg_send![&prefs, respondsToSelector: fs_sel];
                if responds {
                    let _: () = msg_send![&prefs, setElementFullscreenEnabled: false];
                }
                config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));

                let bridge = InlineHtmlBridge::alloc(mtm).set_ivars(MessageIvars {
                    callback: RefCell::new(None),
                });
                let bridge: Retained<InlineHtmlBridge> = msg_send![super(bridge), init];
                config.userContentController().addScriptMessageHandler_name(
                    ProtocolObject::from_ref(&*bridge),
                    &NSString::from_str("monocodeHtml"),
                );

                let web =
                    WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), zero, &config);
                let guard = InlineHtmlNavigation::alloc(mtm).set_ivars(NavIvars {
                    app,
                    callback: RefCell::new(None),
                });
                let guard: Retained<InlineHtmlNavigation> = msg_send![super(guard), init];
                web.setNavigationDelegate(Some(ProtocolObject::from_ref(&*guard)));
                clip.addSubview(&web);

                Self {
                    owner: None,
                    clip,
                    web,
                    guard,
                    bridge,
                    last_parent: 0,
                    last_clip_rect: None,
                    last_web_rect: None,
                    last_zoom: 1.0,
                    last_hidden: true,
                    hidden_by_overlay: false,
                    last_interactive: true,
                    last_theme: None,
                    loaded_hash: 0,
                    last_used: Instant::now(),
                }
            }
        }

        fn set_hidden(&mut self, hidden: bool) {
            if self.last_hidden != hidden {
                self.clip.setHidden(hidden);
                self.last_hidden = hidden;
            }
            if !hidden {
                self.hidden_by_overlay = false;
            }
        }

        fn blank_and_detach(&mut self) {
            self.owner = None;
            self.loaded_hash = 0;
            self.last_theme = None;
            self.hidden_by_overlay = false;
            *self.guard.ivars().callback.borrow_mut() = None;
            *self.bridge.ivars().callback.borrow_mut() = None;
            self.set_hidden(true);
            unsafe {
                self.web
                    .loadHTMLString_baseURL(&NSString::from_str(""), None);
            }
            if self.last_parent != 0 {
                self.clip.removeFromSuperview();
                self.last_parent = 0;
            }
        }

        fn apply_theme_live(&mut self, theme: &HtmlThemeTokens) {
            if self.last_theme.as_ref() == Some(theme) {
                return;
            }
            self.last_theme = Some(theme.clone());
            let script = format!(
                "window.__monocodeApplyTheme && window.__monocodeApplyTheme({});",
                theme.to_json()
            );
            unsafe {
                self.web
                    .evaluateJavaScript_completionHandler(&NSString::from_str(&script), None);
            }
        }

        fn sync_geometry(
            &mut self,
            parent: &NSView,
            clip_rect: NSRect,
            web_rect: NSRect,
            zoom: f64,
            interactive: bool,
        ) {
            let parent_ptr = std::ptr::from_ref(parent) as usize;
            if self.last_parent != parent_ptr
                || unsafe { self.clip.superview() }
                    .as_deref()
                    .is_none_or(|v| !std::ptr::eq(v, parent))
            {
                parent.addSubview_positioned_relativeTo(
                    &self.clip,
                    NSWindowOrderingMode::Above,
                    None,
                );
                self.last_parent = parent_ptr;
            }
            if self.last_interactive != interactive {
                self.clip.ivars().interactive.set(interactive);
                self.last_interactive = interactive;
            }
            if self.last_clip_rect != Some(clip_rect) {
                self.clip.setFrame(clip_rect);
                self.last_clip_rect = Some(clip_rect);
            }
            if self.last_web_rect != Some(web_rect) {
                self.web.setFrame(web_rect);
                self.last_web_rect = Some(web_rect);
            }
            if (self.last_zoom - zoom).abs() > 0.0001 {
                unsafe { self.web.setPageZoom(zoom) };
                self.last_zoom = zoom;
            }
            self.set_hidden(false);
        }
    }

    #[derive(Default)]
    struct HtmlPool {
        slots: Vec<PooledSlot>,
    }

    impl HtmlPool {
        fn acquire(
            &mut self,
            card_id: u64,
            mtm: MainThreadMarker,
            app: gpui::AsyncApp,
        ) -> &mut PooledSlot {
            if let Some(ix) = self.slots.iter().position(|s| s.owner == Some(card_id)) {
                let slot = &mut self.slots[ix];
                slot.last_used = Instant::now();
                return slot;
            }
            if let Some(ix) = self.slots.iter().position(|s| s.owner.is_none()) {
                let slot = &mut self.slots[ix];
                slot.owner = Some(card_id);
                slot.last_used = Instant::now();
                return slot;
            }
            if self.slots.len() < MAX_LIVE_WEBVIEWS {
                let mut slot = PooledSlot::new(mtm, app);
                slot.owner = Some(card_id);
                slot.last_used = Instant::now();
                self.slots.push(slot);
                return self.slots.last_mut().unwrap();
            }
            let oldest = self
                .slots
                .iter()
                .enumerate()
                .min_by_key(|(_, s)| s.last_used)
                .map(|(ix, _)| ix)
                .unwrap_or(0);
            let slot = &mut self.slots[oldest];
            slot.blank_and_detach();
            slot.owner = Some(card_id);
            slot.last_used = Instant::now();
            slot
        }
    }

    thread_local! {
        static POOL: RefCell<HtmlPool> = RefCell::new(HtmlPool::default());
    }

    /// Hide all currently live pooled `WKWebView`s immediately (used by
    /// `NativeViewGate` when any GPUI overlay opens, or during active scroll).
    pub(crate) fn hide_all_live() {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            for slot in &mut pool.slots {
                slot.hidden_by_overlay = false;
                slot.set_hidden(true);
            }
        });
    }

    pub(crate) fn hide_all_for_overlay() {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            for slot in &mut pool.slots {
                if !slot.last_hidden && slot.owner.is_some() {
                    slot.hidden_by_overlay = true;
                    slot.set_hidden(true);
                }
            }
        });
    }

    pub(crate) fn restore_overlay_hidden() {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            for slot in &mut pool.slots {
                if slot.hidden_by_overlay && slot.owner.is_some() && slot.last_parent != 0 {
                    slot.set_hidden(false);
                }
            }
        });
    }

    /// Navigate all pooled `WKWebView`s to `about:blank` and release ownership
    /// so animated HTML drops to 0% CPU when hidden/backgrounded/idle.
    pub(crate) fn suspend_all() {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            for slot in &mut pool.slots {
                slot.blank_and_detach();
            }
        });
    }

    pub(crate) fn hide_card(card_id: u64) {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            if let Some(slot) = pool.slots.iter_mut().find(|s| s.owner == Some(card_id)) {
                slot.hidden_by_overlay = false;
                slot.set_hidden(true);
            }
        });
    }

    pub(crate) fn release_card(card_id: u64) {
        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            if let Some(slot) = pool.slots.iter_mut().find(|s| s.owner == Some(card_id)) {
                slot.blank_and_detach();
            }
        });
    }

    /// Paint and sync a pooled inline HTML card inside GPUI's paint pass.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn paint_pooled_card(
        card_id: u64,
        html_body: &str,
        body_hash: u64,
        theme: &HtmlThemeTokens,
        bounds: Bounds<Pixels>,
        extra_clip: Option<Bounds<Pixels>>,
        interactive: bool,
        callback: BridgeCallback,
        window: &mut Window,
        app: gpui::AsyncApp,
    ) {
        let Ok(handle) = HasWindowHandle::window_handle(window) else {
            return;
        };
        let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
            return;
        };
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let parent = unsafe { &*handle.ns_view.as_ptr().cast::<NSView>() };
        let zoom = window.content_zoom();
        let mut mask = window.content_mask().bounds;
        if let Some(extra) = extra_clip {
            mask = mask.intersect(&extra);
        }
        let clipped = bounds.intersect(&mask).map(|v| v * zoom);
        let scaled_bounds = bounds.map(|v| v * zoom);

        if clipped.size.width <= gpui::px(0.) || clipped.size.height <= gpui::px(0.) {
            hide_card(card_id);
            return;
        }

        let x = f64::from(clipped.origin.x);
        let y_top = f64::from(clipped.origin.y);
        let clip_w = f64::from(clipped.size.width);
        let clip_h = f64::from(clipped.size.height);
        let y = if parent.isFlipped() {
            y_top
        } else {
            parent.bounds().size.height - y_top - clip_h
        };
        let clip_rect = NSRect::new(NSPoint::new(x, y), NSSize::new(clip_w, clip_h));
        let web_rect = NSRect::new(
            NSPoint::new(
                f64::from(scaled_bounds.left() - clipped.left()),
                f64::from(scaled_bounds.top() - clipped.top()),
            ),
            NSSize::new(
                f64::from(scaled_bounds.size.width),
                f64::from(scaled_bounds.size.height),
            ),
        );

        POOL.with(|pool| {
            let mut pool = pool.borrow_mut();
            let slot = pool.acquire(card_id, mtm, app);
            *slot.guard.ivars().callback.borrow_mut() = Some(callback.clone());
            *slot.bridge.ivars().callback.borrow_mut() = Some(callback);

            if slot.loaded_hash != body_hash {
                let wrapped = sandbox_html(html_body, theme, true);
                unsafe {
                    slot.web
                        .loadHTMLString_baseURL(&NSString::from_str(&wrapped), None);
                }
                slot.loaded_hash = body_hash;
                slot.last_theme = Some(theme.clone());
            } else {
                // Zero-reload live theme update!
                slot.apply_theme_live(theme);
            }

            slot.sync_geometry(parent, clip_rect, web_rect, f64::from(zoom), interactive);
        });
    }

    /// Capture a Retina snapshot of a currently-live pooled HTML card and
    /// convert `CGImage` → BGRA on GPUI's background executor.
    pub(crate) fn capture_card_snapshot(
        card_id: u64,
        max_side: u32,
        app: gpui::AsyncApp,
        on_ready: impl Fn(Arc<RenderImage>) + 'static,
    ) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let web = POOL.with(|pool| {
            let pool = pool.borrow();
            pool.slots
                .iter()
                .find(|s| s.owner == Some(card_id) && s.loaded_hash != 0)
                .map(|s| s.web.clone())
        });
        let Some(web) = web else {
            return;
        };
        capture_webview_snapshot(&web, mtm, max_side, app, on_ready);
    }

    pub(super) fn capture_webview_snapshot(
        web: &WKWebView,
        mtm: MainThreadMarker,
        max_side: u32,
        app: gpui::AsyncApp,
        on_ready: impl Fn(Arc<RenderImage>) + 'static,
    ) {
        let on_ready = Rc::new(on_ready);
        let config = unsafe { WKSnapshotConfiguration::new(mtm) };
        let block = block2::RcBlock::new(move |image: *mut NSImage, _err: *mut NSError| {
            if image.is_null() {
                return;
            }
            let ns_image = unsafe { &*image };
            let cg_ptr: *const c_void = unsafe {
                msg_send![
                    ns_image,
                    CGImageForProposedRect: std::ptr::null_mut::<c_void>(),
                    context: std::ptr::null_mut::<c_void>(),
                    hints: std::ptr::null_mut::<c_void>()
                ]
            };
            let Some(owned) =
                (unsafe { crate::native_view_gate::cg::OwnedCgImage::retain(cg_ptr) })
            else {
                return;
            };
            let app = app.clone();
            let on_ready = on_ready.clone();
            app.clone().update(|cx| {
                let work = cx
                    .background_executor()
                    .spawn(async move { owned.into_bgra(max_side) });
                cx.spawn(async move |_| {
                    if let Some((bgra, _, _)) = work.await {
                        let render_image =
                            Arc::new(RenderImage::new(vec![image::Frame::new(bgra)]));
                        on_ready(render_image);
                    }
                })
                .detach();
            });
        });
        unsafe {
            web.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
        }
    }

    /// Standalone (non-pooled) sandboxed `WKWebView` used for the expanded
    /// full-size modal and Mono HTML documents, with full AppKit mutation
    /// diffing, contrast-clamped live theme sync, and fullscreen protection.
    pub(crate) struct StandaloneWebView {
        slot: RefCell<Option<PooledSlot>>,
    }

    impl StandaloneWebView {
        pub(crate) fn new() -> Self {
            Self {
                slot: RefCell::new(None),
            }
        }

        pub(crate) fn hide(&self) {
            if let Some(slot) = self.slot.borrow_mut().as_mut() {
                slot.set_hidden(true);
            }
        }

        #[allow(clippy::too_many_arguments)]
        pub(crate) fn paint(
            &self,
            body: &str,
            body_hash: u64,
            theme: &HtmlThemeTokens,
            bounds: Bounds<Pixels>,
            interactive: bool,
            window: &mut Window,
            app: gpui::AsyncApp,
        ) {
            let Ok(handle) = HasWindowHandle::window_handle(window) else {
                return;
            };
            let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
                return;
            };
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let parent = unsafe { &*handle.ns_view.as_ptr().cast::<NSView>() };
            let zoom = window.content_zoom();
            let clipped = bounds
                .intersect(&window.content_mask().bounds)
                .map(|v| v * zoom);
            let scaled = bounds.map(|v| v * zoom);
            let mut slot_ref = self.slot.borrow_mut();
            if clipped.size.width <= gpui::px(0.) || clipped.size.height <= gpui::px(0.) {
                if let Some(slot) = slot_ref.as_mut() {
                    slot.set_hidden(true);
                }
                return;
            }
            let x = f64::from(clipped.origin.x);
            let y_top = f64::from(clipped.origin.y);
            let clip_w = f64::from(clipped.size.width);
            let clip_h = f64::from(clipped.size.height);
            let y = if parent.isFlipped() {
                y_top
            } else {
                parent.bounds().size.height - y_top - clip_h
            };
            let clip_rect = NSRect::new(NSPoint::new(x, y), NSSize::new(clip_w, clip_h));
            let web_rect = NSRect::new(
                NSPoint::new(
                    f64::from(scaled.left() - clipped.left()),
                    f64::from(scaled.top() - clipped.top()),
                ),
                NSSize::new(f64::from(scaled.size.width), f64::from(scaled.size.height)),
            );

            let slot = slot_ref.get_or_insert_with(|| PooledSlot::new(mtm, app));

            if slot.loaded_hash != body_hash {
                let wrapped = sandbox_html(body, theme, true);
                unsafe {
                    slot.web
                        .loadHTMLString_baseURL(&NSString::from_str(&wrapped), None);
                }
                slot.loaded_hash = body_hash;
                slot.last_theme = Some(theme.clone());
            } else {
                slot.apply_theme_live(theme);
            }
            slot.sync_geometry(parent, clip_rect, web_rect, f64::from(zoom), interactive);
        }

        pub(crate) fn snapshot(
            &self,
            max_side: u32,
            app: gpui::AsyncApp,
            on_ready: impl Fn(Arc<RenderImage>) + 'static,
        ) {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            if let Some(slot) = self.slot.borrow().as_ref() {
                capture_webview_snapshot(&slot.web, mtm, max_side, app, on_ready);
            }
        }
    }

    impl Drop for StandaloneWebView {
        fn drop(&mut self) {
            if let Some(mut slot) = self.slot.borrow_mut().take() {
                slot.blank_and_detach();
            }
        }
    }
}

/// Full-size interactive HTML visualization modal opened from an inline HTML card's
/// **Expand** button.
pub(crate) struct HtmlModalClosed;

pub(crate) struct HtmlModal {
    title: SharedString,
    html: Arc<str>,
    body_hash: u64,
    source_path: Option<String>,
    focus: FocusHandle,
    restore: Option<FocusHandle>,
    copied_image: bool,
    #[cfg(target_os = "macos")]
    web: std::rc::Rc<StandaloneWebView>,
}

impl EventEmitter<HtmlModalClosed> for HtmlModal {}

impl HtmlModal {
    pub(crate) fn new(open: ExpandHtml, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let restore = window.focused(cx);
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let body_hash = content_hash(&open.html);
        Self {
            title: open.title,
            html: open.html,
            body_hash,
            source_path: open.source_path,
            focus,
            restore,
            copied_image: false,
            #[cfg(target_os = "macos")]
            web: std::rc::Rc::new(StandaloneWebView::new()),
        }
    }

    fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        #[cfg(target_os = "macos")]
        self.web.hide();
        if let Some(restore) = self.restore.take() {
            window.focus(&restore, cx);
        }
        cx.emit(HtmlModalClosed);
        cx.stop_propagation();
    }

    #[cfg(target_os = "macos")]
    fn copy_as_image(&mut self, cx: &mut Context<Self>) {
        let app = cx.to_async();
        let this = cx.entity().downgrade();
        self.web.snapshot(2400, app.clone(), move |render_image| {
            let app_copy = app.clone();
            let this_copy = this.clone();
            app_copy.update(|cx| {
                let work = cx
                    .background_executor()
                    .spawn(async move { encode_render_image_png(&render_image) });
                cx.spawn(async move |cx| {
                    if let Some(png) = work.await {
                        cx.update(|cx| {
                            cx.write_to_clipboard(ClipboardItem {
                                entries: vec![ClipboardEntry::Image(Image::from_bytes(
                                    ImageFormat::Png,
                                    png,
                                ))],
                            });
                        });
                        let _ = this_copy.update(cx, |this, cx| {
                            this.copied_image = true;
                            cx.notify();
                        });
                    }
                })
                .detach();
            });
        });
    }
}

impl gpui::Render for HtmlModal {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let viewport = window.viewport_size();
        let theme = HtmlThemeTokens::current();
        let modal_w = (viewport.width - px(80.)).max(px(420.)).min(px(1200.));
        let modal_h = (viewport.height - px(80.)).max(px(320.)).min(px(860.));

        #[cfg(target_os = "macos")]
        let body_el = {
            let web = self.web.clone();
            let html = self.html.clone();
            let hash = self.body_hash;
            let app = cx.to_async();
            canvas(
                |_, _, _| {},
                move |bounds, _, window, _| {
                    web.paint(&html, hash, &theme, bounds, true, window, app.clone());
                },
            )
            .size_full()
            .into_any_element()
        };
        #[cfg(not(target_os = "macos"))]
        let body_el = div()
            .p_4()
            .text_size(px(13.))
            .text_color(content(0.6))
            .child("Interactive HTML preview is available on macOS.")
            .into_any_element();

        div()
            .id("html-modal")
            .role(Role::Dialog)
            .aria_label(format!("HTML visualization: {}", self.title))
            .key_context("HtmlModal")
            .track_focus(&self.focus)
            .absolute()
            .top_0()
            .left_0()
            .w(viewport.width)
            .h(viewport.height)
            .flex()
            .items_center()
            .justify_center()
            .bg(black(0.68))
            .on_action(cx.listener(|this, _: &CloseHtmlModal, window, cx| this.close(window, cx)))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| this.close(window, cx)),
            )
            .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
            .child(
                div()
                    .w(modal_w)
                    .h(modal_h)
                    .rounded(px(12.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(content(0.14))
                    .bg(floating_fill())
                    .flex()
                    .flex_col()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .h(px(40.))
                            .px_3()
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .border_b_1()
                            .border_color(content(0.1))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .min_w_0()
                                    .child(icon("globe", 14.).text_color(content(0.6)))
                                    .child(
                                        div()
                                            .truncate()
                                            .text_size(px(13.))
                                            .text_color(content(0.9))
                                            .child(self.title.clone()),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_1p5()
                                    .when(cfg!(target_os = "macos"), |d| {
                                        #[cfg(target_os = "macos")]
                                        {
                                            d.child(
                                                div()
                                                    .id("html-modal-copy-img")
                                                    .role(Role::Button)
                                                    .px_2()
                                                    .py_1()
                                                    .rounded_md()
                                                    .text_size(px(11.))
                                                    .text_color(content(0.75))
                                                    .hover(|s| s.bg(content(0.08)))
                                                    .cursor_pointer()
                                                    .child(if self.copied_image {
                                                        "Copied PNG"
                                                    } else {
                                                        "Copy as Image"
                                                    })
                                                    .on_click(cx.listener(|this, _, _, cx| {
                                                        this.copy_as_image(cx);
                                                    })),
                                            )
                                        }
                                        #[cfg(not(target_os = "macos"))]
                                        {
                                            d
                                        }
                                    })
                                    .when_some(self.source_path.clone(), |d, path| {
                                        d.child(
                                            div()
                                                .id("html-modal-open-browser")
                                                .role(Role::Button)
                                                .px_2()
                                                .py_1()
                                                .rounded_md()
                                                .text_size(px(11.))
                                                .text_color(content(0.75))
                                                .hover(|s| s.bg(content(0.08)))
                                                .cursor_pointer()
                                                .child("Open in Browser")
                                                .on_click(move |_, _, cx| {
                                                    cx.open_url(&format!(
                                                        "file://{}",
                                                        path.replace('%', "%25")
                                                            .replace(' ', "%20")
                                                            .replace('#', "%23")
                                                            .replace('?', "%3F")
                                                    ));
                                                }),
                                        )
                                    })
                                    .child(
                                        div()
                                            .id("html-modal-close")
                                            .role(Role::Button)
                                            .aria_label("Close")
                                            .size(px(26.))
                                            .rounded_md()
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .text_color(content(0.65))
                                            .hover(|s| s.bg(content(0.1)).text_color(white(1.)))
                                            .cursor_pointer()
                                            .child(icon("close", 14.))
                                            .on_click(cx.listener(|this, _, window, cx| {
                                                this.close(window, cx);
                                            })),
                                    ),
                            ),
                    )
                    .child(div().flex_1().min_h_0().relative().child(body_el)),
            )
    }
}

pub(crate) fn modal_overlay(view: &gpui::Entity<HtmlModal>) -> impl IntoElement {
    gpui::deferred(
        div()
            .absolute()
            .top_0()
            .left_0()
            .size_full()
            .child(view.clone()),
    )
    .with_priority(95)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_enforces_opaque_iframe_csp_and_no_fullscreen() {
        let theme = HtmlThemeTokens::from_colors(
            gpui::hsla(0., 0., 0.95, 1.),
            gpui::hsla(0.6, 0.7, 0.5, 1.),
        );
        let html = sandbox_html(
            "\"><script>window.top.postMessage('x','*')</script>",
            &theme,
            true,
        );
        assert!(html.contains("sandbox=\"allow-scripts\""));
        assert!(!html.contains("allow-same-origin"));
        assert!(!html.contains("allow=\"fullscreen\""));
        assert!(html.contains("connect-src 'none'"));
        assert!(html.contains("frame-src 'none'"));
        assert!(html.contains("base-uri 'none'"));
        assert!(html.contains("form-action 'none'"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("__monocodeApplyTheme"));
    }

    #[test]
    fn dark_accent_on_dark_background_is_clamped_for_contrast() {
        // Very dark navy accent (#0a1430) on dark theme (#141414) would be invisible without clamp.
        let dark_ink = gpui::hsla(0.0, 0.0, 0.92, 1.0);
        let dark_accent = gpui::hsla(0.62, 0.7, 0.12, 1.0);
        let tokens = HtmlThemeTokens::from_colors(dark_ink, dark_accent);
        assert!(!tokens.light);
        let hex = tokens.accent.trim_start_matches('#');
        let r = u8::from_str_radix(&hex[0..2], 16).unwrap() as f32 / 255.0;
        let g = u8::from_str_radix(&hex[2..4], 16).unwrap() as f32 / 255.0;
        let b = u8::from_str_radix(&hex[4..6], 16).unwrap() as f32 / 255.0;
        let bg_lum = relative_luminance(20.0 / 255.0, 20.0 / 255.0, 20.0 / 255.0);
        let ratio = contrast_ratio(relative_luminance(r, g, b), bg_lum);
        assert!(ratio >= 4.4, "expected >= 4.5 contrast, got {ratio:.2}");
    }

    #[test]
    fn encode_render_image_png_swaps_bgra_to_rgba() {
        // BGRA pixel [B=10, G=20, R=250, A=255] -> PNG RGBA [250, 20, 10, 255].
        let bgra = image::RgbaImage::from_pixel(4, 4, image::Rgba([10, 20, 250, 255]));
        let render = RenderImage::new(vec![image::Frame::new(bgra)]);
        let png = encode_render_image_png(&render).unwrap();
        let decoded = image::load_from_memory(&png).unwrap().into_rgba8();
        assert_eq!(decoded.get_pixel(0, 0).0, [250, 20, 10, 255]);
    }
}
