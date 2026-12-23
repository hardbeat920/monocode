//! AgentMarkdown's file-link actions, with browser actions for web links.
use super::*;
use crate::popover::{Menu, MenuAction, MenuEvent, MenuItem, menu_popover};
use gpui::{AnyElement, Entity, Point, Subscription};
use monocode_core::files;
use std::path::Path;

#[derive(Default)]
pub(super) struct State {
    pub(super) open: Option<OpenMenu>,
    error: Option<String>,
    generation: u64,
}
pub(super) struct OpenMenu {
    position: Point<Pixels>,
    menu: Entity<Menu>,
    _events: Subscription,
}
enum Target {
    File {
        path: String,
        location: Option<(usize, usize)>,
        base: Option<String>,
    },
    Web(String),
}
impl Target {
    fn resolve(url: &str, base: Option<&str>) -> Option<Self> {
        let lower = url.to_ascii_lowercase();
        if lower.starts_with("https://")
            || lower.starts_with("http://")
            || lower.starts_with("mailto:")
        {
            return Some(Self::Web(url.into()));
        }
        if url.is_empty()
            || url.starts_with(['#', '?'])
            || (url.contains("://") && !url.starts_with("file://"))
        {
            return None;
        }
        let (path, location) = crate::file_editor::file_location(url, base.unwrap_or(""));
        if !Path::new(&path).is_absolute() {
            return None;
        }
        Some(Self::File {
            path,
            location,
            base: base.map(str::to_owned),
        })
    }
    fn items(&self) -> Vec<MenuItem> {
        match self {
            Self::Web(_) => vec![
                MenuAction::new("open-web", "Open Link").into(),
                MenuAction::new("copy-link", "Copy Link Address").into(),
            ],
            Self::File { base, .. } => {
                let reveal = if cfg!(target_os = "macos") {
                    "Reveal in Finder"
                } else if cfg!(target_os = "windows") {
                    "Reveal in File Explorer"
                } else {
                    "Open Containing Folder"
                };
                let mut items = vec![
                    MenuAction::new("open-monocode", "Open in MonoCode").into(),
                    MenuAction::new("open-default", "Open in Default App").into(),
                    MenuAction::new("reveal", reveal).into(),
                    MenuItem::Separator,
                    MenuAction::new("copy-path", "Copy Path").into(),
                ];
                if base.is_some() {
                    items.push(MenuAction::new("copy-relative-path", "Copy Relative Path").into());
                }
                items
            }
        }
    }
}
impl TranscriptView {
    pub(super) fn open_link_menu(
        &mut self,
        request: &markdown::LinkMenu,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(target) = Target::resolve(&request.url, self.file_link_base.as_deref()) else {
            return;
        };
        self.selection.hide_menu();
        self.links.generation += 1;
        self.links.error = None;
        self.links.open = None;
        // Replacing an open menu must restore to the transcript, rather than
        // retaining a focus handle owned by the menu that is being discarded.
        if let Some(focus) = &self.selection_focus {
            window.focus(focus, cx);
        }
        let label = if matches!(&target, Target::File { .. }) {
            "File link actions"
        } else {
            "Link actions"
        };
        let menu = cx.new(|cx| Menu::new(label, target.items(), window, cx));
        let events = cx.subscribe_in(
            &menu,
            window,
            move |this, _, event: &MenuEvent, window, cx| {
                this.links.open = None;
                if let MenuEvent::Picked(id, _) = event {
                    this.run_link_action(id, &target, window, cx);
                }
                cx.notify();
            },
        );
        self.links.open = Some(OpenMenu {
            position: request.position,
            menu,
            _events: events,
        });
        cx.stop_propagation();
        cx.notify();
    }
    fn run_link_action(
        &mut self,
        action: &str,
        target: &Target,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.links.generation += 1;
        self.links.error = None;
        match (action, target) {
            ("open-web", Target::Web(url)) => cx.open_url(url),
            ("copy-link", Target::Web(url)) => {
                cx.write_to_clipboard(ClipboardItem::new_string(url.clone()))
            }
            ("open-monocode", Target::File { path, location, .. }) => {
                let target = location.map_or_else(
                    || path.clone(),
                    |(line, column)| format!("{path}:{line}:{column}"),
                );
                window.dispatch_action(Box::new(crate::file_editor::OpenPath(target)), cx);
            }
            (
                "open-default" | "reveal" | "copy-path" | "copy-relative-path",
                Target::File { path, base, .. },
            ) => {
                let path = path.clone();
                let base = base.clone();
                let action = action.to_owned();
                let operation = action.clone();
                let root = base.clone();
                let generation = self.links.generation;
                let work = cx.background_executor().spawn(async move {
                    let path = files::document::resolve_link_path(
                        Path::new(&path),
                        Path::new(root.as_deref().unwrap_or("")),
                    )?;
                    match operation.as_str() {
                        "open-default" => files::open_path_with_default_app(&path)?,
                        "reveal" => files::reveal_path(&path)?,
                        _ => {}
                    }
                    Ok::<_, String>(path)
                });
                cx.spawn(async move |this, cx| {
                    let result = work.await;
                    let _ = this.update(cx, |this, cx| {
                        if this.links.generation != generation {
                            return;
                        }
                        match result {
                            Ok(path) if action == "copy-path" || action == "copy-relative-path" => {
                                let path = path.to_string_lossy();
                                let text = if action == "copy-relative-path" {
                                    files::display_path(&path, base.as_deref())
                                } else {
                                    path.into_owned()
                                };
                                cx.write_to_clipboard(ClipboardItem::new_string(text));
                            }
                            Err(error) => {
                                let operation = if action == "open-default" {
                                    "open the file in its default app"
                                } else {
                                    "complete the file action"
                                };
                                this.links.error = Some(format!("Could not {operation}: {error}"));
                            }
                            _ => {}
                        }
                        cx.notify();
                    });
                })
                .detach();
            }
            _ => {}
        }
    }
    pub(super) fn link_overlays(&self, cx: &mut Context<Self>) -> AnyElement {
        div()
            .absolute()
            .inset_0()
            .when_some(self.links.open.as_ref(), |d, open| {
                d.child(
                    menu_popover(&open.menu, Anchor::Point(open.position), cx)
                        .allow_outside_press(),
                )
            })
            .when_some(self.links.error.as_ref(), |d, error| {
                d.child(
                    div()
                        .absolute()
                        .left(px(16.))
                        .right(px(16.))
                        .bottom(px(16.))
                        .flex()
                        .justify_end()
                        .child(
                            div()
                                .id("transcript-link-error")
                                .debug_selector(|| "transcript-link-error".into())
                                .role(Role::Alert)
                                .aria_label(error.clone())
                                .occlude()
                                .w_full()
                                .min_w_0()
                                .max_w(px(384.))
                                .flex()
                                .items_start()
                                .gap_3()
                                .px_3()
                                .py_2()
                                .rounded(px(12.))
                                .border_1()
                                .border_color(rgb(0xf87171))
                                .bg(rgb(0x252525))
                                .text_size(px(12.))
                                .text_color(rgb(0xfca5a5))
                                .child(
                                    div()
                                        .id("transcript-link-error-text")
                                        .flex_1()
                                        .min_w_0()
                                        .max_h(px(180.))
                                        .overflow_y_scroll()
                                        .whitespace_normal()
                                        .child(error.clone()),
                                )
                                .child(
                                    div()
                                        .id("dismiss-link-error")
                                        .debug_selector(|| "dismiss-link-error".into())
                                        .role(Role::Button)
                                        .aria_label("Dismiss file action error")
                                        .flex_shrink_0()
                                        .cursor_pointer()
                                        .child("Dismiss")
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.links.generation += 1;
                                            this.links.error = None;
                                            cx.stop_propagation();
                                            cx.notify();
                                        })),
                                ),
                        ),
                )
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, VisualTestContext};
    #[gpui::test]
    fn long_file_error_keeps_dismiss_inside_the_visible_card(cx: &mut TestAppContext) {
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        let visual = &mut VisualTestContext::from_window(window.into(), cx);
        for width in [900., 320.] {
            visual.simulate_window_resize(window.into(), gpui::size(px(width), px(600.)));
            window.update(visual, |view, _, cx| {
                view.links.error = Some(format!("Could not complete the file action: /Users/person/Documents/{}file.png: No such file", "very-long-folder-name/".repeat(20)));
                cx.notify();
            }).unwrap();
            visual.refresh().unwrap();
            let card = visual.debug_bounds("transcript-link-error").unwrap();
            let dismiss = visual.debug_bounds("dismiss-link-error").unwrap();
            assert!(
                card.left() >= px(0.) && card.right() <= px(width),
                "error must fit the viewport"
            );
            assert!(
                dismiss.left() >= card.left() && dismiss.right() <= card.right(),
                "long paths must not push Dismiss outside the card"
            );
            visual.simulate_click(dismiss.center(), Default::default());
            visual.run_until_parked();
            window
                .update(visual, |view, _, _| assert!(view.links.error.is_none()))
                .unwrap();
            assert!(visual.debug_bounds("transcript-link-error").is_none());
        }
    }
}
