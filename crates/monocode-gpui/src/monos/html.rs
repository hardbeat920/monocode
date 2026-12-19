//! Generated HTML lives in an opaque sandbox with no app bridge or network,
//! backed by the shared hardened `inline_html::StandaloneWebView`.
#[cfg(target_os = "macos")]
use crate::inline_html::StandaloneWebView;
use crate::inline_html::{HtmlThemeTokens, content_hash};
#[cfg(not(target_os = "macos"))]
use gpui::div;
use gpui::{Context, Window, canvas, prelude::*};
#[cfg(target_os = "macos")]
use std::rc::Rc;

pub(super) struct Html {
    body: String,
    body_hash: u64,
    interactive: bool,
    #[cfg(target_os = "macos")]
    view: Rc<StandaloneWebView>,
}

impl Html {
    pub(super) fn new(body: String) -> Self {
        let body_hash = content_hash(&body);
        Self {
            body,
            body_hash,
            interactive: true,
            #[cfg(target_os = "macos")]
            view: Rc::new(StandaloneWebView::new()),
        }
    }

    pub(super) fn set_interactive(&mut self, interactive: bool) {
        if self.interactive != interactive {
            self.interactive = interactive;
        }
    }

    pub(super) fn hide(&self) {
        #[cfg(target_os = "macos")]
        self.view.hide();
    }
}

impl gpui::Render for Html {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        #[cfg(target_os = "macos")]
        {
            let view = self.view.clone();
            let body = self.body.clone();
            let body_hash = self.body_hash;
            let theme = HtmlThemeTokens::current();
            let app = cx.to_async();
            let interactive = self.interactive;
            canvas(
                |_, _, _| {},
                move |bounds, _, window, _| {
                    view.paint(
                        &body,
                        body_hash,
                        &theme,
                        bounds,
                        interactive,
                        window,
                        app.clone(),
                    );
                },
            )
            .size_full()
            .into_any_element()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (cx, self.body_hash, HtmlThemeTokens::current());
            div().p_4().child(self.body.clone()).into_any_element()
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::inline_html::{HtmlThemeTokens, sandbox_html};

    #[test]
    fn generated_markup_cannot_escape_the_opaque_iframe() {
        let theme = HtmlThemeTokens::from_colors(
            gpui::hsla(0., 0., 0.95, 1.),
            gpui::hsla(0.6, 0.7, 0.5, 1.),
        );
        let html = sandbox_html(
            "\"><script>window.top.postMessage('x','*')</script>",
            &theme,
            false,
        );
        assert!(html.contains("sandbox=\"allow-scripts\""));
        assert!(!html.contains("allow-same-origin"));
        assert!(html.contains("connect-src 'none'"));
        assert!(html.contains("&lt;script&gt;"));
    }
}
