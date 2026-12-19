//! Commit pill turns ("Stage your changes", …). While the agent works, one
//! line follows its Git steps; once it settles, a card read from the commands
//! it ran leads its Markdown reply.
use super::*;
use crate::card_surface::{self, CardTone};
use crate::conversation::git_actions::GitAction;
use crate::right_panel::{format_integer, tabular};
use gpui::{AnyElement, Div, FontWeight};
use monocode_core::git::{
    CommitFile,
    report::{self, Report, Run, Step},
};

/// The card shows this many files before a "Show N more files" toggle.
const FILES: usize = 4;

pub(super) struct GitCard {
    action: GitAction,
    /// The step the running turn is on; `None` once it settled.
    live: Option<Step>,
    report: Report,
    /// The reply the card sits above.
    pub(super) answer: Option<usize>,
}
impl GitCard {
    pub(super) fn live(&self) -> bool {
        self.live.is_some()
    }
}

/// Commit-loaded file lists, by hash; `None` while one loads.
pub(super) type CommitFiles = HashMap<String, Option<Arc<Vec<CommitFile>>>>;

/// The shell commands of `rows`' tool calls, with output and success.
fn runs(rows: &[Row]) -> Vec<(String, String, bool)> {
    rows.iter()
        .filter(|row| row.role == "tool")
        .filter_map(|row| serde_json::from_str::<ToolCall>(&row.text).ok())
        .filter_map(|tool| {
            let shown = tool.presentation();
            if shown.action != "Run" && shown.command.is_none() {
                return None;
            }
            let command = shown.command.unwrap_or(shown.target);
            Some((command, tool.output, tool.state == ToolState::Completed))
        })
        .collect()
}

fn report_of(runs: &[(String, String, bool)]) -> Report {
    let runs: Vec<_> = runs
        .iter()
        .map(|(command, output, ok)| Run {
            command,
            output,
            ok: *ok,
        })
        .collect();
    report::report(&runs)
}

/// The hash of the session's most recent commit, from any turn.
pub(crate) fn latest_commit(rows: &[Row]) -> Option<String> {
    rows.iter()
        .rev()
        .filter(|row| row.role == "tool" && row.text.contains("commit"))
        .find_map(|row| {
            report_of(&runs(std::slice::from_ref(row)))
                .commits
                .pop()
                .map(|commit| commit.hash)
        })
}

fn live_label(action: GitAction, step: Step) -> &'static str {
    match step {
        Step::Push => "Pushing…",
        Step::Commit => "Committing…",
        Step::Stage => "Staging…",
        Step::Review => match action {
            GitAction::Push => "Getting ready to push…",
            _ => "Checking your changes…",
        },
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

fn counts(additions: u64, deletions: u64) -> Div {
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(px(11.))
        .font_weight(FontWeight::SEMIBOLD)
        .font_features(tabular())
        .child(
            div()
                .text_color(card_surface::emerald_ink())
                .child(format!("+{}", format_integer(additions as i64))),
        )
        .child(
            div()
                .text_color(card_surface::danger_ink())
                .child(format!("-{}", format_integer(deletions as i64))),
        )
}

fn split_file_path(path: &str) -> (String, Option<String>) {
    let p = std::path::Path::new(path);
    let name = p
        .file_name()
        .map_or_else(|| path.to_owned(), |n| n.to_string_lossy().into_owned());
    let dir = p
        .parent()
        .map(|d| d.to_string_lossy().into_owned())
        .filter(|d| !d.is_empty() && d != ".");
    (name, dir)
}

/// One file of the card: what changed and how much.
struct FileLine {
    path: String,
    counts: Option<(u64, u64)>,
    lines: Option<u64>,
}

impl TranscriptView {
    /// The card for the pill turn at `turn`, or `None` for other turns and
    /// for settled ones whose commands show nothing to present.
    pub(super) fn git_card(
        &self,
        turn: usize,
        turn_end: usize,
        final_answer: Option<usize>,
    ) -> Option<Arc<GitCard>> {
        if self.mono || turn == 0 {
            return None;
        }
        let prompt: String = self.source[prompt_start(&self.source, turn)..turn]
            .iter()
            .filter(|row| row.role == "user")
            .map(|row| row.text.as_str())
            .collect();
        let action = GitAction::from_message(&prompt)?;
        let runs = runs(&self.source[turn..turn_end]);
        if self.streaming && turn_end == self.source.len() {
            let step = runs
                .last()
                .map_or(Step::Review, |(command, _, _)| report::step(command));
            return Some(Arc::new(GitCard {
                action,
                live: Some(step),
                report: Report::default(),
                answer: None,
            }));
        }
        let answer = final_answer?;
        let report = report_of(&runs);
        let shown = match action {
            GitAction::Stage => !report.staged.is_empty() || !report.commits.is_empty(),
            GitAction::Commit => !report.commits.is_empty(),
            GitAction::CommitPush => !report.commits.is_empty() || report.push.is_some(),
            GitAction::Push => report.push.is_some(),
        };
        if !shown {
            return None;
        }
        Some(Arc::new(GitCard {
            action,
            live: None,
            report,
            answer: Some(answer),
        }))
    }

    pub(super) fn toggle_git_card_files(&mut self, message_start: usize, cx: &mut Context<Self>) {
        if !self.expanded_git_cards.remove(&message_start) {
            self.expanded_git_cards.insert(message_start);
        }
        self.list.pause_following_tail();
        for (ix, row) in self.rows.iter().enumerate() {
            if matches!(row.body, Body::GitAction(_))
                && self
                    .messages
                    .get(row.message)
                    .is_some_and(|message| message.start == message_start)
            {
                self.list.remeasure_items(ix..ix + 1);
            }
        }
        cx.notify();
    }

    pub(super) fn git_card_row(
        &mut self,
        card: &GitCard,
        message_start: usize,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if let Some(step) = card.live {
            return self.git_live_line(card.action, step, message_start, cx);
        }
        let report = &card.report;
        let commit = report.commits.last();
        let push = report.push.as_ref();
        let push_failed = push.is_some_and(|push| !push.ok);
        let files = self.git_card_files(card, message_start, cx);
        let (additions, deletions) = if commit.is_some() {
            report.commits.iter().fold((0, 0), |(a, d), commit| {
                (a + commit.additions, d + commit.deletions)
            })
        } else {
            report
                .staged_totals
                .map_or((0, 0), |(_, additions, deletions)| (additions, deletions))
        };
        let has_counts = additions + deletions > 0;
        let title: SharedString = match (commit, push) {
            (Some(commit), _) => commit.subject.clone().into(),
            (None, Some(push)) if push.up_to_date => "Already up to date".into(),
            (None, Some(push)) if !push.ok => "Push didn’t go through".into(),
            (None, Some(push)) => push
                .branch
                .as_ref()
                .map_or_else(|| "Pushed".into(), |branch| format!("Pushed {branch}"))
                .into(),
            (None, None) => format!(
                "Staged {}",
                plural(
                    report
                        .staged_totals
                        .map_or(report.staged.len(), |(files, _, _)| files as usize),
                    "file",
                    "files"
                )
            )
            .into(),
        };

        let tone = if push_failed {
            CardTone::Danger
        } else if commit.is_some() || push.is_some_and(|p| p.ok && !p.up_to_date) {
            CardTone::Emerald
        } else {
            CardTone::Neutral
        };

        let mark_color = match tone {
            CardTone::Danger => card_surface::danger_ink(),
            CardTone::Emerald => card_surface::emerald_ink(),
            _ => content(0.65),
        };

        let status_badge = if push_failed {
            card_surface::status_loud(
                "Push rejected",
                CardTone::Danger,
                Some(
                    icon("close", 10.)
                        .text_color(card_surface::danger_ink())
                        .into_any_element(),
                ),
            )
            .into_any_element()
        } else if let Some(push) = push {
            if push.up_to_date {
                card_surface::status_quiet("Up to date", card_surface::quiet_ink())
                    .into_any_element()
            } else {
                card_surface::status_quiet("Pushed", card_surface::emerald_ink()).into_any_element()
            }
        } else if commit.is_some() {
            card_surface::status_quiet("Committed", card_surface::emerald_ink()).into_any_element()
        } else {
            card_surface::status_quiet("Staged", card_surface::quiet_ink()).into_any_element()
        };

        let dot = || div().text_color(content(0.28)).child("·");
        let mut subtitle = div()
            .min_w_0()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_x(px(6.))
            .gap_y(px(3.))
            .text_size(px(11.5))
            .line_height(px(16.))
            .text_color(card_surface::secondary_ink());
        let mut parts = 0;
        if let Some(commit) = commit {
            let copied = self
                .copied_commit
                .as_ref()
                .is_some_and(|(hash, _)| *hash == commit.hash);
            let hash = commit.hash.clone();
            subtitle = subtitle.child(
                div()
                    .id(("git-card-hash", message_start))
                    .role(Role::Button)
                    .aria_label(if copied {
                        "Copied the commit hash".to_string()
                    } else {
                        format!("Copy commit {}", commit.hash)
                    })
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .h(px(18.))
                    .px(px(6.))
                    .rounded(px(5.))
                    .bg(content(if is_light() { 0.06 } else { 0.07 }))
                    .font_family(crate::fonts::mono())
                    .text_size(px(10.5))
                    .text_color(content(0.76))
                    .cursor_pointer()
                    .hover(|s| s.bg(content(0.12)).text_color(content(1.)))
                    .child(if copied {
                        icon("check", 11.)
                            .text_color(card_surface::emerald_ink())
                            .into_any_element()
                    } else {
                        div().child(commit.hash.clone()).into_any_element()
                    })
                    .when(copied, |d| d.child("Copied"))
                    .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.write_to_clipboard(ClipboardItem::new_string(hash.clone()));
                        let born = Instant::now();
                        this.copied_commit = Some((hash.clone(), born));
                        cx.notify();
                        cx.spawn(async move |this, cx| {
                            cx.background_executor()
                                .timer(std::time::Duration::from_secs(2))
                                .await;
                            let _ = this.update(cx, |this, cx| {
                                if this.copied_commit.as_ref().is_some_and(|c| c.1 == born) {
                                    this.copied_commit = None;
                                    cx.notify();
                                }
                            });
                        })
                        .detach();
                    })),
            );
            parts += 1;
            if !commit.branch.is_empty() {
                subtitle = subtitle.child(dot()).child(
                    div()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .child(icon("git-branch", 12.).text_color(content(0.45)))
                        .child(div().truncate().child(commit.branch.clone())),
                );
            }
            if report.commits.len() > 1 {
                subtitle = subtitle
                    .child(dot())
                    .child(div().flex_shrink_0().child(plural(
                        report.commits.len(),
                        "commit",
                        "commits",
                    )));
            }
        }
        if let Some(push) = push {
            if let Some(repo) = push.repo.as_ref() {
                if parts > 0 {
                    subtitle = subtitle.child(dot());
                }
                parts += 1;
                subtitle = subtitle.child(
                    div()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .child(icon("cloud-upload", 12.).text_color(content(0.45)))
                        .child(div().truncate().child(repo.clone())),
                );
            } else if commit.is_none() && !push_failed && !push.up_to_date {
                if parts > 0 {
                    subtitle = subtitle.child(dot());
                }
                parts += 1;
                subtitle = subtitle.child(div().child("Remote updated"));
            }
        }
        if commit.is_none() && push.is_none() {
            parts += 1;
            subtitle = subtitle.child(div().child("Ready to commit"));
        }
        if has_counts {
            if parts > 0 {
                subtitle = subtitle.child(dot());
            }
            subtitle = subtitle.child(counts(additions, deletions));
        }

        // A new branch's pull request beats a link to the commit.
        let link = push.filter(|push| push.ok).and_then(|push| {
            push.pull_request
                .clone()
                .map(|url| ("Open pull request", "git-pull-request", url))
                .or_else(|| {
                    let web = push.web.as_ref()?;
                    let commit = commit?;
                    web.starts_with("https://github.com/").then(|| {
                        (
                            "View commit",
                            "external-link",
                            format!("{web}/commit/{}", commit.hash),
                        )
                    })
                })
        });

        let header = div()
            .min_w_0()
            .flex()
            .items_start()
            .justify_between()
            .gap_3()
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(card_surface::lead_mark(
                        icon(card.action.icon(), 17.).text_color(mark_color),
                    ))
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .flex()
                            .flex_col()
                            .gap(px(3.))
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(13.5))
                                    .line_height(px(19.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(0.96))
                                    .child(title),
                            )
                            .child(subtitle),
                    ),
            )
            .child(status_badge);

        let total_files = files.len();
        let hidden = total_files.saturating_sub(FILES);
        let expanded = hidden > 0 && self.expanded_git_cards.contains(&message_start);
        let visible_files = if expanded {
            total_files
        } else {
            FILES.min(total_files)
        };
        let base = self.file_link_base.clone();
        let rows: Vec<_> = files
            .into_iter()
            .take(visible_files)
            .enumerate()
            .map(|(ix, file)| {
                let (name, dir) = split_file_path(&file.path);
                let path = base.as_deref().map_or_else(
                    || file.path.clone(),
                    |base| {
                        std::path::Path::new(base)
                            .join(&file.path)
                            .to_string_lossy()
                            .into_owned()
                    },
                );
                let row_id = SharedString::from(format!("git-card-file-{message_start}-{ix}"));
                let debug_id = row_id.clone();
                div()
                    .id(row_id)
                    .debug_selector(move || debug_id.to_string())
                    .role(Role::Link)
                    .aria_label(SharedString::from(format!("Open {}", file.path)))
                    .h(px(30.))
                    .w_full()
                    .min_w_0()
                    .rounded(px(7.))
                    .flex()
                    .items_center()
                    .gap_2()
                    .px(px(9.))
                    .cursor_pointer()
                    .text_color(content(0.84))
                    .hover(|s| s.bg(card_surface::well_row_hover()).text_color(content(1.)))
                    .child(crate::file_icons::file_type_icon(&name, false, false, 15.))
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .flex()
                            .items_baseline()
                            .gap(px(6.))
                            .overflow_hidden()
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .font_family(crate::fonts::mono())
                                    .text_size(px(12.))
                                    .child(name),
                            )
                            .when_some(dir, |d, dir| {
                                d.child(
                                    div()
                                        .min_w_0()
                                        .flex_1()
                                        .truncate()
                                        .text_size(px(11.))
                                        .text_color(card_surface::quiet_ink())
                                        .child(dir),
                                )
                            }),
                    )
                    .map(|d| match (file.counts, file.lines) {
                        (Some((additions, deletions)), _) => d.child(counts(additions, deletions)),
                        (None, Some(lines)) => d.child(
                            div()
                                .flex_shrink_0()
                                .text_size(px(11.))
                                .font_features(tabular())
                                .text_color(card_surface::quiet_ink())
                                .child(plural(lines as usize, "line", "lines")),
                        ),
                        (None, None) => d,
                    })
                    .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(move |_, window, cx| {
                        window.dispatch_action(
                            Box::new(crate::file_editor::OpenPath(path.clone())),
                            cx,
                        );
                    })
            })
            .collect();

        let has_footer = hidden > 0 || link.is_some();
        let toggle_label = if expanded {
            "Show fewer files".to_string()
        } else {
            format!("Show {} more", plural(hidden, "file", "files"))
        };
        let toggle_glyph = if expanded {
            "chevron-up"
        } else {
            "chevron-down"
        };

        div()
            .w_full()
            .py_1()
            .child(
                card_surface::plate(tone)
                    .id(("git-card", message_start))
                    .debug_selector(move || format!("git-card-{message_start}"))
                    .role(Role::Group)
                    .aria_label(SharedString::from(format!(
                        "{}: {}",
                        card.action.label(),
                        title_text(card)
                    )))
                    .child(header)
                    .when(!rows.is_empty(), |d| {
                        if expanded {
                            d.child(
                                card_surface::well()
                                    .id(("git-card-files-scroll", message_start))
                                    .max_h(px(260.))
                                    .overflow_y_scroll()
                                    .children(rows),
                            )
                        } else {
                            d.child(card_surface::well().children(rows))
                        }
                    })
                    .when(has_footer, |d| {
                        d.child(
                            div()
                                .flex()
                                .flex_wrap()
                                .items_center()
                                .justify_between()
                                .gap_2()
                                .child(if hidden > 0 {
                                    div()
                                        .id(("git-card-files-toggle", message_start))
                                        .debug_selector(move || {
                                            format!("git-card-files-toggle-{message_start}")
                                        })
                                        .role(Role::Button)
                                        .aria_label(toggle_label.clone())
                                        .aria_expanded(expanded)
                                        .cursor_pointer()
                                        .h(px(28.))
                                        .px(px(10.))
                                        .rounded_full()
                                        .flex()
                                        .items_center()
                                        .gap(px(5.))
                                        .text_size(px(12.))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(if expanded {
                                            content(1.)
                                        } else {
                                            card_surface::quiet_ink()
                                        })
                                        .when(expanded, |d| d.bg(content(0.07)))
                                        .hover(|s| s.bg(content(0.07)).text_color(content(1.)))
                                        .child(icon(toggle_glyph, 13.).text_color(if expanded {
                                            content(0.85)
                                        } else {
                                            card_surface::quiet_ink()
                                        }))
                                        .child(toggle_label)
                                        .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| {
                                            cx.stop_propagation()
                                        })
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            this.toggle_git_card_files(message_start, cx);
                                        }))
                                        .into_any_element()
                                } else {
                                    div().into_any_element()
                                })
                                .when_some(link, |d, (label, glyph, url)| {
                                    d.child(
                                        div()
                                            .id(("git-card-link", message_start))
                                            .role(Role::Link)
                                            .aria_label(label)
                                            .cursor_pointer()
                                            .flex_shrink_0()
                                            .h(px(29.))
                                            .px(px(12.))
                                            .rounded_full()
                                            .bg(content(if is_light() { 0.065 } else { 0.075 }))
                                            .flex()
                                            .items_center()
                                            .gap(px(6.))
                                            .text_size(px(12.))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(content(0.86))
                                            .hover(|s| {
                                                s.bg(content(if is_light() { 0.11 } else { 0.13 }))
                                                    .text_color(content(1.))
                                            })
                                            .child(icon(glyph, 13.).text_color(content(0.65)))
                                            .child(label)
                                            .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| {
                                                cx.stop_propagation()
                                            })
                                            .on_click(move |_, _, cx| cx.open_url(&url)),
                                    )
                                }),
                        )
                    }),
            )
            .into_any_element()
    }

    /// The running turn's single line: a spinner and the step it is on.
    fn git_live_line(
        &self,
        action: GitAction,
        step: Step,
        message_start: usize,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let label = live_label(action, step).to_owned();
        let still = cx.reduce_motion();
        div()
            .id(("git-live", message_start))
            .debug_selector(move || format!("git-live-{message_start}"))
            .role(Role::Status)
            .aria_label(label.clone())
            .flex()
            .w_full()
            .min_w_0()
            .items_center()
            .gap_2()
            .py_1()
            .text_size(px(14.))
            .line_height(px(20.))
            .text_color(content(0.55))
            .child(
                div()
                    .size(px(14.))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(if still {
                        icon(action.icon(), 14.).into_any_element()
                    } else {
                        crate::session_mark::spinner(
                            ("git-live-loader", message_start),
                            crate::pulse::Rate::Half,
                        )
                        .into_any_element()
                    }),
            )
            .child(div().min_w_0().truncate().child(if still {
                div().child(label).into_any_element()
            } else {
                crate::activity::shimmer(label, self.started_at.elapsed().as_secs_f32())
            }))
            .into_any_element()
    }

    /// The files to list: a commit's own numbers once Git has read them, or
    /// the staged `--stat` lines.
    fn git_card_files(
        &mut self,
        card: &GitCard,
        message_start: usize,
        cx: &mut Context<Self>,
    ) -> Vec<FileLine> {
        if card.report.commits.is_empty() {
            return card
                .report
                .staged
                .iter()
                .map(|file| FileLine {
                    path: file.path.clone(),
                    counts: None,
                    lines: file.changes,
                })
                .collect();
        }
        let mut files: Vec<FileLine> = Vec::new();
        for commit in &card.report.commits {
            match self.commit_files.get(&commit.hash) {
                Some(Some(loaded)) => {
                    for file in loaded.iter() {
                        let counts = file.additions.zip(file.deletions);
                        match files.iter_mut().find(|f| f.path == file.path) {
                            Some(line) => {
                                line.counts =
                                    line.counts.zip(counts).map(|(a, b)| (a.0 + b.0, a.1 + b.1));
                            }
                            None => files.push(FileLine {
                                path: file.path.clone(),
                                counts,
                                lines: None,
                            }),
                        }
                    }
                }
                Some(None) => {}
                None => self.load_commit_files(commit.hash.clone(), message_start, cx),
            }
        }
        files
    }

    fn load_commit_files(&mut self, hash: String, message_start: usize, cx: &mut Context<Self>) {
        let Some(cwd) = self.file_link_base.clone() else {
            return;
        };
        self.commit_files.insert(hash.clone(), None);
        let work_hash = hash.clone();
        let work = cx.background_executor().spawn(async move {
            monocode_core::git::commit_files(std::path::Path::new(&cwd), &work_hash)
        });
        cx.spawn(async move |this, cx| {
            let files = work.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.commit_files.insert(hash, Some(Arc::new(files)));
                this.rebuild(message_start, cx);
            });
        })
        .detach();
    }
}

fn title_text(card: &GitCard) -> String {
    card.report
        .commits
        .last()
        .map(|commit| commit.subject.clone())
        .or_else(|| card.report.push.as_ref().and_then(|p| p.branch.clone()))
        .unwrap_or_else(|| plural(card.report.staged.len(), "file", "files"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TestAppContext;

    fn row(role: &str, text: String) -> Row {
        Row {
            role: role.into(),
            text,
            first: true,
            sent_at: None,
        }
    }

    fn bash(command: &str, output: &str, state: ToolState) -> String {
        let mut call = ToolCall::new(command, "Bash");
        call.input = serde_json::json!({ "command": command }).to_string();
        call.output = output.into();
        call.state = state;
        serde_json::to_string(&call).unwrap()
    }

    fn cards(view: &TranscriptView) -> Vec<Arc<GitCard>> {
        view.rows
            .iter()
            .filter_map(|row| match &row.body {
                Body::GitAction(card) => Some(card.clone()),
                _ => None,
            })
            .collect()
    }

    #[gpui::test]
    fn pill_turns_show_one_live_step_then_a_card_for_the_reply(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        let commit = "git add -- a.rs && git commit -m \"Center the jump button\" -- a.rs";
        window
            .update(cx, |view, _, cx| {
                view.streaming(true, cx);
                view.patch(
                    0,
                    vec![
                        row("user", "Commit and push your changes".into()),
                        row(
                            "tool",
                            bash("git status --short", " M a.rs\n", ToolState::Completed),
                        ),
                        row("tool", bash(commit, "", ToolState::Running)),
                    ],
                    cx,
                );
            })
            .unwrap();
        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        window
            .update(visual, |view, _, _| {
                let cards = cards(view);
                assert_eq!(cards.len(), 1, "one line for the whole running turn");
                assert_eq!(cards[0].live, Some(Step::Commit));
                assert!(
                    !view
                        .rows
                        .iter()
                        .any(|row| matches!(row.body, Body::Tool { .. } | Body::Phase { .. })),
                    "its steps stay behind the line"
                );
            })
            .unwrap();
        assert!(visual.debug_bounds("git-live-1").is_some());

        window
            .update(visual, |view, _, cx| {
                view.patch(
                    2,
                    vec![
                        row(
                            "tool",
                            bash(
                                commit,
                                "[main 3bb0c42] Center the jump button\n 1 file changed, 2 insertions(+), 1 deletion(-)\n",
                                ToolState::Completed,
                            ),
                        ),
                        row(
                            "tool",
                            bash(
                                "git push",
                                "To github.com:o/r.git\n   43b1107..3bb0c42  main -> main\n",
                                ToolState::Completed,
                            ),
                        ),
                        row(
                            "assistant",
                            "Committed `3bb0c42` and pushed it.\n\n- a.rs".into(),
                        ),
                    ],
                    cx,
                );
                view.streaming(false, cx);
            })
            .unwrap();
        visual.run_until_parked();
        window
            .update(visual, |view, _, _| {
                let cards = cards(view);
                assert_eq!(cards.len(), 1);
                assert!(!cards[0].live());
                assert_eq!(cards[0].report.commits[0].hash, "3bb0c42");
                assert!(cards[0].report.push.as_ref().unwrap().ok);
                let card = view
                    .rows
                    .iter()
                    .position(|row| matches!(row.body, Body::GitAction(_)))
                    .unwrap();
                assert!(
                    view.rows[card + 1..]
                        .iter()
                        .any(|row| matches!(row.body, Body::Markdown(_))),
                    "the reply follows the card"
                );
            })
            .unwrap();
        assert!(visual.debug_bounds("git-card-4").is_some());
    }

    #[gpui::test]
    fn ordinary_turns_and_empty_results_keep_their_reply(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        window
            .update(cx, |view, _, cx| {
                view.patch(
                    0,
                    vec![
                        row("user", "Please commit".into()),
                        row(
                            "tool",
                            bash(
                                "git commit -m x",
                                "[main abc1234] x\n",
                                ToolState::Completed,
                            ),
                        ),
                        row("assistant", "Done".into()),
                        row("user", "Commit your changes".into()),
                        row("assistant", "I changed nothing in this session.".into()),
                    ],
                    cx,
                );
                assert!(cards(view).is_empty());
                assert_eq!(
                    latest_commit(view.source_rows()).as_deref(),
                    Some("abc1234"),
                    "any turn's commit can still be pushed"
                );
            })
            .unwrap();
    }

    fn make_commit_files(count: usize) -> Arc<Vec<monocode_core::git::CommitFile>> {
        Arc::new(
            (0..count)
                .map(|ix| monocode_core::git::CommitFile {
                    path: if ix == 0 {
                        "Cargo.toml".into()
                    } else {
                        format!("crates/monocode-gpui/src/file_{ix}.rs")
                    },
                    additions: Some((ix as u64) + 3),
                    deletions: Some(ix as u64),
                })
                .collect(),
        )
    }

    #[gpui::test]
    fn git_card_expands_and_collapses_more_than_four_files(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        window
            .update(cx, |view, _, cx| {
                view.commit_files
                    .insert("3bb0c42".into(), Some(make_commit_files(6)));
                view.patch(
                    0,
                    vec![
                        row("user", "Commit your changes".into()),
                        row(
                            "tool",
                            bash(
                                "git commit -m \"Ship Soft Wash cards\"",
                                "[main 3bb0c42] Ship Soft Wash cards\n 6 files changed, 42 insertions(+), 10 deletions(-)\n",
                                ToolState::Completed,
                            ),
                        ),
                        row("assistant", "Committed `3bb0c42`.".into()),
                    ],
                    cx,
                );
            })
            .unwrap();

        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();

        let collapsed_card = visual.debug_bounds("git-card-2").unwrap();
        assert!(visual.debug_bounds("git-card-file-2-0").is_some());
        assert!(visual.debug_bounds("git-card-file-2-3").is_some());
        assert!(visual.debug_bounds("git-card-file-2-4").is_none());
        let toggle = visual
            .debug_bounds("git-card-files-toggle-2")
            .expect("commit with 6 files should show caret toggle");

        // Expand
        visual.simulate_click(toggle.center(), Default::default());
        visual.run_until_parked();
        visual.refresh().unwrap();

        let expanded_card = visual.debug_bounds("git-card-2").unwrap();
        assert!(
            expanded_card.size.height > collapsed_card.size.height,
            "expanding files should grow the git card"
        );
        assert!(visual.debug_bounds("git-card-file-2-4").is_some());
        assert!(visual.debug_bounds("git-card-file-2-5").is_some());

        // Collapse back
        let toggle_open = visual.debug_bounds("git-card-files-toggle-2").unwrap();
        visual.simulate_click(toggle_open.center(), Default::default());
        visual.run_until_parked();
        visual.refresh().unwrap();

        let recollapsed_card = visual.debug_bounds("git-card-2").unwrap();
        assert!(visual.debug_bounds("git-card-file-2-4").is_none());
        assert!(
            (recollapsed_card.size.height - collapsed_card.size.height).abs() < px(1.),
            "collapsing should restore original card height"
        );
    }

    #[gpui::test]
    fn git_card_omits_toggle_for_small_or_empty_file_lists(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        window
            .update(cx, |view, _, cx| {
                view.commit_files
                    .insert("aaa1111".into(), Some(make_commit_files(3)));
                view.patch(
                    0,
                    vec![
                        row("user", "Commit your changes".into()),
                        row(
                            "tool",
                            bash(
                                "git commit -m \"Small tweak\"",
                                "[main aaa1111] Small tweak\n 3 files changed, 9 insertions(+)\n",
                                ToolState::Completed,
                            ),
                        ),
                        row("assistant", "Committed `aaa1111`.".into()),
                        row("user", "Push your commits".into()),
                        row(
                            "tool",
                            bash("git push", "Everything up-to-date\n", ToolState::Completed),
                        ),
                        row("assistant", "Already up to date.".into()),
                    ],
                    cx,
                );
            })
            .unwrap();

        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();

        // 3-file commit: files rendered, no caret toggle.
        assert!(visual.debug_bounds("git-card-2").is_some());
        assert!(visual.debug_bounds("git-card-file-2-2").is_some());
        assert!(visual.debug_bounds("git-card-files-toggle-2").is_none());

        // 0-file push: card rendered, no file rows and no caret toggle.
        assert!(visual.debug_bounds("git-card-5").is_some());
        assert!(visual.debug_bounds("git-card-file-5-0").is_none());
        assert!(visual.debug_bounds("git-card-files-toggle-5").is_none());
    }

    #[gpui::test]
    fn git_card_caps_height_and_avoids_id_collisions_with_many_files(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let window = cx.update(|cx| {
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|_| TranscriptView::new())
            })
            .unwrap()
        });
        window
            .update(cx, |view, _, cx| {
                view.commit_files
                    .insert("beef999".into(), Some(make_commit_files(70)));
                view.patch(
                    0,
                    vec![
                        row("user", "Commit your changes".into()),
                        row(
                            "tool",
                            bash(
                                "git commit -m \"Large refactor\"",
                                "[main beef999] Large refactor\n 70 files changed, 500 insertions(+), 120 deletions(-)\n",
                                ToolState::Completed,
                            ),
                        ),
                        row("assistant", "Committed `beef999`.".into()),
                    ],
                    cx,
                );
            })
            .unwrap();

        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();

        let toggle = visual.debug_bounds("git-card-files-toggle-2").unwrap();
        visual.simulate_click(toggle.center(), Default::default());
        visual.run_until_parked();
        visual.refresh().unwrap();

        let expanded = visual.debug_bounds("git-card-2").unwrap();
        assert!(
            expanded.size.height < px(460.),
            "expanded 70-file well should stay scroll-capped (height={:?})",
            expanded.size.height
        );
        assert!(visual.debug_bounds("git-card-file-2-0").is_some());
    }
}
