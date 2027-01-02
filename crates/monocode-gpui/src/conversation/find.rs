use super::*;
use monocode_core::search::Target;

#[derive(Clone)]
struct ArchiveCache {
    generation: u64,
    cursor: Option<i64>,
    older_len: usize,
    matches: Vec<usize>,
}

struct ScanOutput {
    matches: Vec<usize>,
    archive: ArchiveCache,
}

pub(super) struct State {
    pub(super) input: Entity<input::Input>,
    pub(super) open: bool,
    query: String,
    generation: u64,
    observed_revision: Option<u64>,
    archive: Option<ArchiveCache>,
    matches: Vec<usize>,
    active: usize,
    selected: Option<(usize, String)>,
    searching: bool,
    failed: bool,
    load_attempted: bool,
    debounce: Option<gpui::Task<()>>,
    scan: Option<gpui::Task<()>>,
    return_focus: Option<gpui::FocusHandle>,
    _events: Vec<Subscription>,
}

impl State {
    pub(super) fn new(cx: &mut Context<Conversation>) -> Self {
        let input = cx.new(|cx| {
            input::Input::field(
                "Find in conversation",
                "Find in conversation",
                content(0.4),
                cx,
            )
        });
        let changed = cx.subscribe(&input, |this, _, _: &input::Changed, cx| {
            this.find_query_changed(cx)
        });
        let submitted = cx.subscribe(&input, |this, _, _: &input::Submitted, cx| {
            this.step_find(false, cx)
        });
        Self {
            input,
            open: false,
            query: String::new(),
            generation: 0,
            observed_revision: None,
            archive: None,
            matches: Vec::new(),
            active: 0,
            selected: None,
            searching: false,
            failed: false,
            load_attempted: false,
            debounce: None,
            scan: None,
            return_focus: None,
            _events: vec![changed, submitted],
        }
    }
}

impl Conversation {
    pub(super) fn open_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.summary.has_messages {
            return;
        }
        if !self.find.open {
            self.find.return_focus = window.focused(cx);
        }
        self.find.open = true;
        self.find.failed = false;
        let length = self.find.input.read(cx).content.len();
        self.find
            .input
            .update(cx, |input, cx| input.select_range(0..length, cx));
        window.focus(&self.find.input.focus_handle(cx), cx);
        self.pump_find(cx);
        cx.notify();
    }

    pub(super) fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if !self.find.open {
            return false;
        }
        self.find.open = false;
        self.find.generation = self.find.generation.wrapping_add(1);
        self.find.observed_revision = None;
        self.find.archive = None;
        self.find.matches.clear();
        self.find.selected = None;
        self.find.searching = false;
        self.find.failed = false;
        self.find.load_attempted = false;
        self.find.debounce = None;
        self.find.scan = None;
        self.transcript.update(cx, |view, cx| view.clear_search(cx));
        if let Some(focus) = self.find.return_focus.take() {
            window.focus(&focus, cx);
        } else {
            window.focus(&self.input.focus_handle(cx), cx);
        }
        cx.notify();
        true
    }

    fn find_query_changed(&mut self, cx: &mut Context<Self>) {
        let query = self.find.input.read(cx).content.trim().to_owned();
        if query == self.find.query {
            return;
        }
        self.find.query = query;
        self.find.generation = self.find.generation.wrapping_add(1);
        self.find.observed_revision = None;
        self.find.archive = None;
        self.find.matches.clear();
        self.find.active = 0;
        self.find.selected = None;
        self.find.failed = false;
        self.find.load_attempted = false;
        self.find.searching = !self.find.query.is_empty();
        self.find.debounce = None;
        self.find.scan = None;
        self.transcript.update(cx, |view, cx| view.clear_search(cx));
        if self.find.query.is_empty() {
            cx.notify();
            return;
        }
        self.schedule_find_refresh(150, cx);
        cx.notify();
    }

    fn schedule_find_refresh(&mut self, milliseconds: u64, cx: &mut Context<Self>) {
        if self.find.debounce.is_some() {
            return;
        }
        self.find.debounce = Some(cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(milliseconds))
                .await;
            let _ = this.update(cx, |this, cx| {
                this.find.debounce = None;
                // The elapsed timer makes the latest snapshot ready to scan;
                // without this, pump_find would schedule another trailing delay.
                this.find.observed_revision = None;
                this.pump_find(cx);
            });
        }));
    }

    pub(super) fn step_find(&mut self, backwards: bool, cx: &mut Context<Self>) {
        if !self.find.open || self.find.matches.is_empty() {
            return;
        }
        let direction = if backwards { -1 } else { 1 };
        self.find.active = (self.find.active as isize + direction)
            .rem_euclid(self.find.matches.len() as isize) as usize;
        let row = self.find.matches[self.find.active];
        let query = self.find.query.clone();
        self.find.selected = Some((row, query.clone()));
        self.reveal_search(row, query, cx);
        cx.notify();
    }

    pub(super) fn pump_find(&mut self, cx: &mut Context<Self>) {
        if !self.find.open || self.find.query.is_empty() || self.find.failed {
            return;
        }
        if self.needs_history_restore() {
            self.find.searching = true;
            if !self.find.load_attempted {
                self.find.load_attempted = true;
                self.load(cx);
            } else if !self.loading
                && self.status != "Loading conversation…"
                && self.status != "Ready"
            {
                // A failed initial/remote load must not be retried by every repaint.
                self.find.searching = false;
                self.find.failed = true;
                cx.notify();
            }
            return;
        }
        self.find.load_attempted = false;
        if self.find.scan.is_some() || self.find.debounce.is_some() {
            return;
        }
        let (revision, rows, archive) = self.transcript.read(cx).find_snapshot();
        if self.find.observed_revision == Some(revision) {
            return;
        }
        // Coalesce streaming revisions. A completed scan schedules at most one
        // trailing refresh instead of restarting a full scan for every token.
        if self.find.observed_revision.is_some() {
            self.schedule_find_refresh(300, cx);
            return;
        }
        self.start_find_scan(revision, rows, archive, cx);
    }

    fn start_find_scan(
        &mut self,
        revision: u64,
        rows: Vec<monocode_core::transcript::Row>,
        archive: Option<(i64, crate::transcript::HistoryPager)>,
        cx: &mut Context<Self>,
    ) {
        self.find.failed = false;
        self.find.searching = self.find.observed_revision.is_none() && self.find.matches.is_empty();
        let generation = self.find.generation;
        let query = self.find.query.clone();
        let cursor = archive.as_ref().map(|(before, _)| *before);
        let cached = self
            .find
            .archive
            .as_ref()
            .filter(|cache| cache.generation == generation && cache.cursor == cursor)
            .cloned();
        let summary = self.summary.clone();
        let work = cx.background_executor().spawn(async move {
            let cancel = AtomicBool::new(false);
            if let Some(cache) = cached {
                // The archived half cannot change while this cursor is stable.
                // Only the newest window needs rescanning during streaming.
                let skip = if cache.older_len > 0 && rows.first().is_some_and(|row| !row.first) {
                    rows.iter()
                        .skip(1)
                        .position(|row| row.first)
                        .map(|index| index + 1)
                        .unwrap_or(rows.len())
                } else {
                    0
                };
                let mut matches = cache.matches.clone();
                matches.extend(
                    monocode_core::search::messages(&summary, &rows[skip..], &query, &cancel)
                        .into_iter()
                        .filter_map(|hit| match hit.target {
                            Target::Message { row, .. } => Some(row + skip + cache.older_len),
                            _ => None,
                        }),
                );
                matches.sort_unstable();
                matches.dedup();
                return Ok(ScanOutput {
                    matches,
                    archive: cache,
                });
            }
            let (mut source, cursor) = match archive {
                Some((before, pager)) => (pager(before, true)?.rows, Some(before)),
                None => (Vec::new(), None),
            };
            let older_len = source.len();
            source.extend(rows);
            let matches = monocode_core::search::messages(&summary, &source, &query, &cancel)
                .into_iter()
                .filter_map(|hit| match hit.target {
                    Target::Message { row, .. } => Some(row),
                    _ => None,
                })
                .collect::<Vec<_>>();
            let archived = matches
                .iter()
                .copied()
                .filter(|row| *row < older_len)
                .collect();
            Ok::<_, String>(ScanOutput {
                matches,
                archive: ArchiveCache {
                    generation,
                    cursor,
                    older_len,
                    matches: archived,
                },
            })
        });
        self.find.scan = Some(cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.find.scan = None;
                if !this.find.open
                    || this.find.generation != generation
                    || this.find.query.is_empty()
                {
                    return;
                }
                if this.transcript.read(cx).source_revision() != revision {
                    this.schedule_find_refresh(300, cx);
                    return;
                }
                let output = match result {
                    Ok(output) => output,
                    Err(_) => {
                        this.find.searching = false;
                        this.find.failed = true;
                        cx.notify();
                        return;
                    }
                };
                this.find.observed_revision = Some(revision);
                this.find.archive = Some(output.archive);
                this.find.matches = output.matches;
                this.find.active = this
                    .find
                    .active
                    .min(this.find.matches.len().saturating_sub(1));
                this.find.searching = false;
                this.find.failed = false;
                let selected = this
                    .find
                    .matches
                    .get(this.find.active)
                    .map(|row| (*row, this.find.query.clone()));
                let highlighted = this.transcript.read(cx).search_target();
                if selected != this.find.selected || highlighted != selected {
                    this.find.selected = selected.clone();
                    if let Some((row, query)) = selected {
                        this.reveal_search(row, query, cx);
                    } else {
                        this.transcript.update(cx, |view, cx| view.clear_search(cx));
                    }
                }
                cx.notify();
            });
        }));
        cx.notify();
    }

    pub(super) fn find_panel(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.find.open {
            return None;
        }
        let status = if self.find.searching {
            "Searching…".into()
        } else if self.find.failed {
            "Search failed".into()
        } else if self.find.query.is_empty() {
            String::new()
        } else if self.find.matches.is_empty() {
            "No results".into()
        } else {
            format!("{} of {}", self.find.active + 1, self.find.matches.len())
        };
        let has_matches = !self.find.matches.is_empty();
        let invalid = self.find.failed
            || (!self.find.query.is_empty() && !self.find.searching && !has_matches);
        Some(
            div()
                .absolute()
                .top_2()
                .left_3()
                .right_3()
                .flex()
                .justify_end()
                .child(
                    div()
                        .id("conversation-find")
                        .debug_selector(|| "conversation-find".into())
                        .role(Role::Group)
                        .aria_label("Find in conversation")
                        .w_full()
                        .max_w(px(360.))
                        .h(px(34.))
                        .flex()
                        .items_center()
                        .gap_1()
                        .p_1()
                        .rounded_lg()
                        .border_1()
                        .border_color(if invalid {
                            gpui::rgb(0xf87171).opacity(0.55).into()
                        } else {
                            content(0.1)
                        })
                        .bg(composer_fill())
                        .shadow_lg()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .child(icon("search", 14.).ml_1().text_color(content(0.5)))
                        .child(div().flex_1().min_w_0().child(self.find.input.clone()))
                        .child(
                            div()
                                .id("conversation-find-status")
                                .debug_selector(|| "conversation-find-status".into())
                                .role(Role::Status)
                                .min_w(px(78.))
                                .text_right()
                                .text_size(px(11.))
                                .text_color(if invalid {
                                    gpui::rgb(0xf87171).into()
                                } else {
                                    content(0.45)
                                })
                                .child(status),
                        )
                        .child(
                            crate::right_panel::icon_action(
                                "conversation-find-previous",
                                "Previous match",
                                "chevron-up",
                                has_matches,
                            )
                            .on_click(cx.listener(|this, _, _, cx| this.step_find(true, cx))),
                        )
                        .child(
                            crate::right_panel::icon_action(
                                "conversation-find-next",
                                "Next match",
                                "chevron-down",
                                has_matches,
                            )
                            .on_click(cx.listener(|this, _, _, cx| this.step_find(false, cx))),
                        )
                        .child(
                            crate::right_panel::icon_action(
                                "conversation-find-close",
                                "Close find",
                                "x",
                                true,
                            )
                            .on_click(cx.listener(
                                |this, _, window, cx| {
                                    this.close_find(window, cx);
                                },
                            )),
                        ),
                )
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, WindowHandle};
    use monocode_core::{store::HistoryPage, store::Store, transcript::Row};
    use std::{
        sync::{Mutex, atomic::AtomicUsize},
        time::Duration,
    };

    fn row(role: &str, text: &str) -> Row {
        Row {
            role: role.into(),
            text: text.into(),
            first: true,
            sent_at: None,
        }
    }

    fn window(cx: &mut TestAppContext, rows: Vec<Row>) -> WindowHandle<Conversation> {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut summary = store.create("codex", "/work/monocode").unwrap();
        summary.has_messages = true;
        let store = Arc::new(Mutex::new(store));
        let window = cx.update(|cx| {
            input::bind(cx);
            Conversation::bind(cx);
            cx.open_window(Default::default(), |window, cx| {
                let view = cx.new(|cx| Conversation::new(summary, store, cx));
                let input = view.read(cx).input.clone();
                window.focus(&input.focus_handle(cx), cx);
                view
            })
            .unwrap()
        });
        window
            .update(cx, |chat, _, cx| {
                chat.loaded = true;
                chat.status = "Ready".into();
                chat.transcript
                    .update(cx, |view, cx| view.patch(0, rows, cx));
            })
            .unwrap();
        cx.refresh().unwrap();
        cx.run_until_parked();
        window
    }

    fn search(window: &WindowHandle<Conversation>, cx: &mut TestAppContext, query: &str) {
        let modifier = if cfg!(target_os = "macos") {
            "cmd"
        } else {
            "ctrl"
        };
        cx.simulate_keystrokes((*window).into(), &format!("{modifier}-f"));
        cx.run_until_parked();
        cx.simulate_input((*window).into(), query);
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_millis(200));
        cx.run_until_parked();
    }

    #[gpui::test]
    fn conversation_find_matches_steps_and_restores_focus(cx: &mut TestAppContext) {
        let window = window(
            cx,
            vec![
                row("user", "First NEEDLE"),
                row("assistant", "needle plus needle"),
                row("reasoning", "needle is hidden here"),
                row("tool", "needle tool output"),
            ],
        );
        search(&window, cx, "nEeDlE");
        window
            .update(cx, |chat, window, cx| {
                assert!(chat.find.open);
                assert!(chat.find.input.focus_handle(cx).is_focused(window));
                assert_eq!(chat.find.matches, [0, 1, 3]);
                assert_eq!(chat.find.active, 0);
                assert_eq!(chat.find.selected, Some((0, "nEeDlE".into())));
                assert!(!chat.find.searching);
            })
            .unwrap();

        for (keys, expected) in [("enter", 1), ("shift-enter", 0), ("f3", 1), ("shift-f3", 0)] {
            cx.simulate_keystrokes(window.into(), keys);
            window
                .update(cx, |chat, _, _| assert_eq!(chat.find.active, expected))
                .unwrap();
        }
        let modifier = if cfg!(target_os = "macos") {
            "cmd"
        } else {
            "ctrl"
        };
        for (keys, expected) in [
            (format!("{modifier}-g"), 1),
            (format!("{modifier}-shift-g"), 0),
        ] {
            cx.simulate_keystrokes(window.into(), &keys);
            window
                .update(cx, |chat, _, _| assert_eq!(chat.find.active, expected))
                .unwrap();
        }
        // Previous from the first result wraps to the final matching message.
        cx.simulate_keystrokes(window.into(), "shift-f3");
        window
            .update(cx, |chat, _, _| {
                assert_eq!(chat.find.active, 2);
                assert_eq!(chat.find.selected, Some((3, "nEeDlE".into())));
            })
            .unwrap();
        cx.simulate_keystrokes(window.into(), "escape");
        window
            .update(cx, |chat, window, cx| {
                assert!(!chat.find.open);
                assert!(chat.find.selected.is_none());
                assert!(chat.input.focus_handle(cx).is_focused(window));
            })
            .unwrap();
    }

    #[gpui::test]
    fn conversation_find_refreshes_streaming_matches_without_scrolling_again(
        cx: &mut TestAppContext,
    ) {
        let window = window(
            cx,
            vec![
                row("user", "needle prompt"),
                row("assistant", "plain answer"),
            ],
        );
        search(&window, cx, "needle");
        window
            .update(cx, |chat, _, cx| {
                assert_eq!(chat.find.matches, [0]);
                assert_eq!(chat.find.selected, Some((0, "needle".into())));
                chat.transcript.update(cx, |view, cx| {
                    view.patch(2, vec![row("assistant", "streamed needle")], cx)
                });
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |chat, _, cx| {
                // Drive the trailing refresh directly; the query debounce itself
                // is covered by search(). This test is about streaming updates.
                chat.find.debounce = None;
                chat.find.observed_revision = None;
                chat.pump_find(cx);
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |chat, _, cx| {
                assert_eq!(chat.find.matches, [0, 2]);
                assert_eq!(chat.find.active, 0);
                assert_eq!(chat.find.selected, Some((0, "needle".into())));
                chat.find
                    .input
                    .update(cx, |input, cx| input.set_text("absent".into(), cx));
            })
            .unwrap();
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_millis(200));
        cx.run_until_parked();
        window
            .update(cx, |chat, _, _| {
                assert!(chat.find.matches.is_empty());
                assert!(chat.find.selected.is_none());
            })
            .unwrap();
    }

    #[gpui::test]
    fn conversation_find_scans_archive_in_background_and_reveals_by_page(cx: &mut TestAppContext) {
        let window = window(cx, vec![row("user", "newest needle")]);
        let calls = Arc::new(Mutex::new(Vec::new()));
        window
            .update(cx, |chat, _, cx| {
                let calls = calls.clone();
                chat.transcript.update(cx, |view, _cx| {
                    view.mono_mode("bot", 0x123456, "Bot");
                    view.set_history_pager(
                        Some(7),
                        Some(Arc::new(move |_, all| {
                            calls.lock().unwrap().push(all);
                            Ok(HistoryPage {
                                rows: vec![row("user", "archived needle")],
                                before: None,
                                turns: Default::default(),
                            })
                        })),
                    );
                });
            })
            .unwrap();
        search(&window, cx, "needle");
        window
            .update(cx, |chat, _, _| {
                assert_eq!(chat.find.matches, [0, 1]);
                assert_eq!(chat.find.selected, Some((0, "needle".into())));
                assert!(!chat.find.searching);
                let calls = calls.lock().unwrap();
                assert!(
                    calls.contains(&true),
                    "archive scan stays off the UI transcript"
                );
                assert!(
                    calls.contains(&false),
                    "reveal installs only the required page"
                );
            })
            .unwrap();
    }

    #[gpui::test]
    fn conversation_find_stops_after_archive_failure_and_retries_on_query_edit(
        cx: &mut TestAppContext,
    ) {
        let window = window(cx, vec![row("user", "newest")]);
        let calls = Arc::new(AtomicUsize::new(0));
        window
            .update(cx, |chat, _, cx| {
                let calls = calls.clone();
                chat.transcript.update(cx, |view, _cx| {
                    view.set_history_pager(
                        Some(7),
                        Some(Arc::new(move |_, _| {
                            calls.fetch_add(1, Ordering::Relaxed);
                            Err("offline".into())
                        })),
                    );
                });
            })
            .unwrap();
        search(&window, cx, "needle");
        window
            .update(cx, |chat, _, _| {
                assert!(chat.find.failed);
                assert!(!chat.find.searching);
            })
            .unwrap();
        let after_failure = calls.load(Ordering::Relaxed);
        cx.run_until_parked();
        assert_eq!(calls.load(Ordering::Relaxed), after_failure);
        window
            .update(cx, |chat, _, cx| {
                chat.find
                    .input
                    .update(cx, |input, cx| input.set_text("retry".into(), cx));
            })
            .unwrap();
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_millis(200));
        cx.run_until_parked();
        assert!(calls.load(Ordering::Relaxed) > after_failure);
    }

    #[gpui::test]
    fn conversation_find_restores_highlight_after_history_replacement(cx: &mut TestAppContext) {
        let window = window(cx, vec![row("user", "needle prompt")]);
        search(&window, cx, "needle");
        window
            .update(cx, |chat, _, cx| {
                assert_eq!(
                    chat.transcript.read(cx).search_target(),
                    Some((0, "needle".into()))
                );
                chat.transcript.update(cx, |view, cx| {
                    view.replace_history(vec![row("user", "needle prompt")], cx)
                });
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |chat, _, cx| {
                chat.find.debounce = None;
                chat.find.observed_revision = None;
                chat.pump_find(cx);
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |chat, _, cx| {
                assert_eq!(
                    chat.transcript.read(cx).search_target(),
                    Some((0, "needle".into()))
                );
            })
            .unwrap();
    }

    #[gpui::test]
    fn conversation_find_scans_revision_zero_and_does_not_retry_failed_initial_loads(
        cx: &mut TestAppContext,
    ) {
        let window = window(cx, Vec::new());
        search(&window, cx, "needle");
        window
            .update(cx, |chat, _, cx| {
                let revision = chat.transcript.read(cx).source_revision();
                assert_eq!(chat.find.observed_revision, Some(revision));
                assert!(chat.find.matches.is_empty());
                assert!(!chat.find.searching);
                chat.loaded = false;
                chat.loading = false;
                chat.status = "store offline".into();
                chat.find.failed = false;
                chat.find.load_attempted = true;
                chat.pump_find(cx);
                assert!(chat.find.failed);
                assert!(!chat.find.searching);
            })
            .unwrap();
    }
}
