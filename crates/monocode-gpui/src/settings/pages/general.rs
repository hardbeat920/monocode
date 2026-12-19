//! GeneralPage and UpdateRow.
use crate::notifications::updater::{self, Action};
use crate::settings::{
    SettingsView,
    widgets::{primary_button, secondary_button},
};
use crate::theme::*;
use gpui::{AnyElement, Context, FontWeight, div, prelude::*, px};

impl SettingsView {
    pub(super) fn general_page(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let p = self.prefs.clone();
        let alerts = vec![
            self.row(
                Some("sounds"),
                true,
                "Sounds",
                Some("Play sounds for activity, completed turns, and updates.".into()),
                vec![
                    self.toggle("sounds", "Sounds", p.sounds, false, cx, |this, on, cx| {
                        this.update(cx, |p| p.sounds = on)
                    }),
                ],
            ),
            self.row(
                Some("notifications"),
                false,
                "Notifications",
                Some("Alert when reminders are due or agents finish or need input.".into()),
                {
                    let mut controls = self.notification_permission_controls(cx);
                    controls.push(self.toggle(
                        "notifications",
                        "Notifications",
                        p.notifications,
                        false,
                        cx,
                        |this, on, cx| {
                            this.update(cx, |p| p.notifications = on);
                            if on {
                                this.probe_notification_permission(true, cx);
                            }
                        },
                    ));
                    controls
                },
            ),
        ];
        let mut workspace = vec![
            self.row(
                Some("file-tabs"),
                true,
                "File tabs",
                Some("Choose where files open.".into()),
                vec![self.segmented(
                    "file-tabs",
                    "File tabs",
                    &p.file_tabs,
                    &[("pane", "Beside chat"), ("workspace", "Top bar")],
                    cx,
                    |this, v, cx| this.update(cx, |p| p.file_tabs = v.into()),
                )],
            ),
            self.row(
                Some("file-word-wrap"),
                false,
                "Word wrap",
                Some("Wrap long lines to fit the editor.".into()),
                vec![self.toggle(
                    "file-word-wrap",
                    "Word wrap",
                    p.file_word_wrap,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.file_word_wrap = on),
                )],
            ),
            self.row(
                Some("tab-animations"),
                false,
                "Tab animations",
                Some("Animate tabs as they open and close.".into()),
                vec![self.toggle(
                    "tab-animations",
                    "Tab animations",
                    p.tab_animations,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.tab_animations = on),
                )],
            ),
            self.row(
                Some("notes"),
                false,
                "Notes",
                Some("Show Notes in project navigation. Mention saved notes with @note.".into()),
                vec![
                    self.toggle("notes", "Notes", p.notes, false, cx, |this, on, cx| {
                        this.update(cx, |p| p.notes = on)
                    }),
                ],
            ),
        ];
        if cfg!(target_os = "macos") {
            workspace.push(self.row(
                Some("quick-composer"),
                false,
                "Quick composer",
                Some(format!(
                    "Press {} from any app. Return starts a session in the background; ⌘Return opens it. Change the shortcut in Keybindings.",
                    super::keybindings::quick_composer_label(&p)
                ).into()),
                {let mut controls=Vec::new();if let Some(error)=&self.ctx.quick_error{controls.push(super::super::widgets::note(error.clone()));}controls.push(self.toggle(
                    "quick-composer",
                    "Quick composer",
                    p.quick_composer,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.quick_composer = on),
                ));controls},
            ));
        }
        workspace.push(self.row(
            Some("search-panel"),
            false,
            "Search as command panel",
            Some(
                "Open search as a floating panel over your work instead of a page with its own tab."
                    .into(),
            ),
            vec![self.toggle(
                "search-panel",
                "Search as command panel",
                p.search_panel,
                false,
                cx,
                |this, on, cx| this.update(cx, |p| p.search_panel = on),
            )],
        ));
        workspace.push(self.row(
            Some("working-agents"),
            false,
            "Working agents",
            Some("Show active chats across projects. Finished chats stay until opened.".into()),
            vec![self.toggle(
                "working-agents",
                "Working agents",
                p.working_agents,
                false,
                cx,
                |this, on, cx| this.update(cx, |p| p.working_agents = on),
            )],
        ));
        workspace.push(self.row(
            Some("action-opens-terminal"),
            false,
            "Show terminal for actions",
            Some(
                "Open the terminal when an action runs. Off, actions run in the background.".into(),
            ),
            vec![self.toggle(
                "action-opens-terminal",
                "Show terminal for actions",
                p.action_opens_terminal,
                false,
                cx,
                |this, on, cx| this.update(cx, |p| p.action_opens_terminal = on),
            )],
        ));
        workspace.push(self.row(
            Some("terminal-placement"),
            false,
            "Terminal",
            Some("Where new terminals open: docked below the chat, as a tab in the right panel (Focused layout), or as their own tabs in the title bar.".into()),
            vec![self.segmented(
                "terminal-placement",
                "Terminal",
                p.terminal_placement(),
                &[("bottom", "Bottom"), ("panel", "Side panel"), ("title", "Title bar")],
                cx,
                |this, v, cx| this.update(cx, |p| p.set_terminal_placement(v)),
            )],
        ));
        let clone_dir_label = p
            .default_clone_dir
            .as_deref()
            .filter(|dir| !dir.trim().is_empty())
            .map(|dir| format!("Cloned repositories default to {dir}."))
            .unwrap_or_else(|| {
                "Where repositories cloned from Git are saved. Automatic uses your existing projects folder."
                    .into()
            });
        let has_clone_dir = p
            .default_clone_dir
            .as_deref()
            .is_some_and(|dir| !dir.trim().is_empty());
        workspace.push(self.row(
            Some("default-clone-dir"),
            false,
            "Default clone folder",
            Some(clone_dir_label.into()),
            vec![
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .when(has_clone_dir, |d| {
                        d.child(
                            secondary_button("reset-default-clone-dir", "Automatic", false, false)
                                .child("Automatic")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.update(cx, |p| p.default_clone_dir = None);
                                })),
                        )
                    })
                    .child(
                        secondary_button("choose-default-clone-dir", "Choose…", false, false)
                            .child("Choose…")
                            .on_click(cx.listener(|_, _, _, cx| {
                                let picker = cx.prompt_for_paths(gpui::PathPromptOptions {
                                    files: false,
                                    directories: true,
                                    multiple: false,
                                    prompt: Some("Choose default clone folder".into()),
                                });
                                cx.spawn(async move |this, cx| {
                                    if let Ok(Ok(Some(paths))) = picker.await
                                        && let Some(path) = paths.first()
                                    {
                                        let dir = path.to_string_lossy().into_owned();
                                        let _ = this.update(cx, |this, cx| {
                                            this.update(cx, |p| p.default_clone_dir = Some(dir));
                                        });
                                    }
                                })
                                .detach();
                            })),
                    )
                    .into_any_element(),
            ],
        ));
        if cfg!(target_os = "windows") {
            workspace.push(self.row(
                Some("close-to-tray"),
                false,
                "Close to tray",
                Some("Closing a window hides it to the system tray instead of quitting, so running agents keep going. Reopen from the tray icon, and quit for real from its menu. Turn this off to have close end the window.".into()),
                vec![self.toggle(
                    "close-to-tray",
                    "Close to tray",
                    p.close_to_tray,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.close_to_tray = on),
                )],
            ));
        }
        let version = crate::notifications::updater::display_version();
        let updater_entity = cx
            .try_global::<updater::Shared>()
            .map(|shared| shared.0.clone());
        let source_badge = updater_entity
            .as_ref()
            .and_then(|u| updater::source_badge(u, cx));
        let status = updater_entity.as_ref().map(|u| updater::status_info(u, cx));
        let version_description = status
            .as_ref()
            .map(|s| s.text.clone())
            .unwrap_or_else(|| "View release notes and check for app updates.".into());
        let version_is_error = status.as_ref().is_some_and(|s| s.is_error);
        let version_label = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child("Version")
            .child(
                div()
                    .font_family(crate::fonts::mono())
                    .text_size(px(12.))
                    .font_weight(FontWeight::NORMAL)
                    .text_color(content(0.45))
                    .child(version),
            )
            .when_some(source_badge, |d, badge| {
                d.child(
                    div()
                        .rounded(px(4.))
                        .bg(content(0.08))
                        .px(px(6.))
                        .py(px(1.))
                        .text_size(px(10.5))
                        .line_height(px(14.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(content(0.6))
                        .child(badge),
                )
            });
        let harness_busy = self.ctx.harness_checking;
        let harness_description = self.ctx.harness_status.clone().unwrap_or_else(|| {
            "Check installed coding agent CLIs (Claude Code, Codex, etc.) for updates.".into()
        });
        let about = vec![
            self.row(
                Some("update"),
                true,
                div().flex().flex_col().gap_1().child(version_label).child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(19.5))
                        .font_weight(FontWeight::NORMAL)
                        .text_color(if version_is_error {
                            gpui::rgb(super::super::widgets::RED).into()
                        } else {
                            content(0.45)
                        })
                        .child(version_description),
                ),
                None,
                vec![
                    secondary_button("whats-new", "What's new", false, false)
                        .child("What's new")
                        .on_click(cx.listener(|_, _, _, cx| {
                            cx.emit(crate::settings::SettingsEvent::WhatsNew)
                        }))
                        .into_any_element(),
                    self.app_update_button(cx),
                ],
            ),
            self.row(
                Some("harness-updates"),
                false,
                "Agent CLIs",
                Some(harness_description.into()),
                vec![self.harness_update_button(harness_busy, cx)],
            ),
        ];
        vec![
            self.group(None, true, "Alerts", None, None, alerts),
            self.group(None, false, "Workspace", None, None, workspace),
            self.group(None, false, "About", None, None, about),
        ]
    }
}
impl SettingsView {
    /// Check for updates, install an available update in place, or open Releases when manual.
    fn app_update_button(&self, cx: &mut Context<Self>) -> AnyElement {
        let updater = cx
            .try_global::<updater::Shared>()
            .map(|shared| shared.0.clone());
        match updater.as_ref().map(|u| updater::action(u, cx)) {
            Some(Action::Install(label)) => {
                let mut ink = shell_fill();
                ink.a = 1.;
                primary_button("check-updates", label.clone(), false)
                    .child(icon("arrow-down-circle", 14.).text_color(ink))
                    .child(label)
                    .on_click(move |_, _, cx| {
                        if let Some(updater) = &updater {
                            updater::install(updater, cx)
                        }
                    })
                    .into_any_element()
            }
            Some(Action::Busy(label)) => {
                secondary_button("check-updates", label.clone(), false, true)
                    .child(crate::pulse::looping(
                        "settings-app-update-spin",
                        std::time::Duration::from_secs(1),
                        crate::pulse::Rate::Smooth,
                        |turn| {
                            icon("loader", 14.)
                                .text_color(content(0.7))
                                .with_transformation(gpui::Transformation::rotate(
                                    gpui::percentage(turn),
                                ))
                        },
                    ))
                    .child(label)
                    .into_any_element()
            }
            Some(Action::OpenReleases) => {
                secondary_button("check-updates", "View releases", false, false)
                    .child(icon("external-link", 14.).text_color(content(0.7)))
                    .child("View releases")
                    .on_click(|_, _, cx| cx.open_url(updater::releases_url()))
                    .into_any_element()
            }
            Some(Action::Check) | None => {
                secondary_button("check-updates", "Check for updates", false, false)
                    .child(icon("refresh-cw", 14.).text_color(content(0.7)))
                    .child("Check for updates")
                    .on_click(cx.listener(|_, _, _, cx| {
                        cx.emit(crate::settings::SettingsEvent::CheckAppUpdates)
                    }))
                    .into_any_element()
            }
        }
    }

    fn harness_update_button(&self, busy: bool, cx: &mut Context<Self>) -> AnyElement {
        if busy {
            secondary_button("check-harness-updates", "Checking…", false, true)
                .child(crate::pulse::looping(
                    "settings-harness-update-spin",
                    std::time::Duration::from_secs(1),
                    crate::pulse::Rate::Smooth,
                    |turn| {
                        icon("loader", 14.)
                            .text_color(content(0.7))
                            .with_transformation(gpui::Transformation::rotate(gpui::percentage(
                                turn,
                            )))
                    },
                ))
                .child("Checking…")
                .into_any_element()
        } else {
            secondary_button(
                "check-harness-updates",
                "Check for CLI updates",
                false,
                false,
            )
            .child(icon("refresh-cw", 14.).text_color(content(0.7)))
            .child("Check for CLI updates")
            .on_click(cx.listener(|_, _, _, cx| {
                cx.emit(crate::settings::SettingsEvent::CheckHarnessUpdates)
            }))
            .into_any_element()
        }
    }
}
