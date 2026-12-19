//! Standalone pull-request / issue detail view used inside `ReviewPane` tabs.
//! Reuses `inbox::avatar`, `inbox::diff`, `inbox::document`, and `inbox::ui`
//! styling so clicking `#5` or any GitHub PR/issue link opens a full tabbed PR
//! viewer beside the active chat.
use super::{Tab, avatar, diff, document, ui};
use crate::{
    diff_view::{DiffEvent, DiffView},
    input::{self, Input},
    popover::{Anchor, AnchorSlot, popover},
    theme::*,
};
use gpui::{
    Animation, AnimationExt, AnyElement, App, AppContext, ClipboardItem, Context, Div, Entity,
    EventEmitter, FocusHandle, Focusable, FontWeight, Hsla, ListAlignment, ListState, Pixels, Role,
    SharedString, Subscription, Window, canvas, div, list, prelude::*, px, rgb,
};
use monocode_core::inbox::{self as model, Checks, Details, Diff, Item, Service, Thread};
use std::{path::PathBuf, time::Duration};

pub(crate) enum WorkItemEvent {
    Loaded {
        title: String,
        kind: String,
        repo: String,
    },
    Comment(String),
    StartSession {
        item: Box<Item>,
        prompt: String,
    },
}

pub(crate) struct WorkItemView {
    service: Service,
    provider: String,
    repo: String,
    preferred_kind: Option<String>,
    number: i64,
    item: Option<Item>,
    loading_item: bool,
    load_error: Option<String>,
    focus: FocusHandle,
    comment: Entity<Input>,
    summary_scroll: ListState,
    summary_width: std::rc::Rc<std::cell::Cell<Pixels>>,
    activity: Vec<ui::Activity>,
    activity_revision: u64,
    summary_rows: std::cell::RefCell<ui::SummaryRows>,
    focus_comment: bool,
    copied_link: Option<(String, u64)>,
    details: Option<Details>,
    thread: Option<Thread>,
    document: Option<Entity<document::InboxDocument>>,
    comments: Vec<(model::Comment, Entity<document::InboxDocument>)>,
    diff: Option<Diff>,
    diff_view: Entity<DiffView>,
    checks: Option<Checks>,
    tab: Tab,
    detail_loading: bool,
    extra_loading: bool,
    posting: bool,
    acting: bool,
    detail_error: Option<String>,
    extra_error: Option<String>,
    post_error: Option<String>,
    thread_error: Option<String>,
    expanded_comments: std::collections::HashSet<String>,
    merge_action: String,
    reply: Option<(String, String)>,
    generation: u64,
    extra_request: u64,
    action_menu: bool,
    action_anchor: AnchorSlot,
    pr_action_anchors: [AnchorSlot; 4],
    action_error: Option<String>,
    action_notice: Option<String>,
    confirm_action: Option<String>,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<WorkItemEvent> for WorkItemView {}

impl Focusable for WorkItemView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl WorkItemView {
    pub(crate) fn new(
        cwd: PathBuf,
        data_dir: PathBuf,
        provider: String,
        repo: String,
        preferred_kind: Option<String>,
        number: i64,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut view =
            Self::new_unloaded(cwd, data_dir, provider, repo, preferred_kind, number, cx);
        view.load_item(true, cx);
        view
    }

    fn new_unloaded(
        cwd: PathBuf,
        data_dir: PathBuf,
        provider: String,
        repo: String,
        preferred_kind: Option<String>,
        number: i64,
        cx: &mut Context<Self>,
    ) -> Self {
        let comment = cx.new(Input::inbox_comment);
        let diff_view = cx.new(DiffView::new);
        let subscriptions = vec![
            cx.subscribe(&comment, |this, _, _: &input::Changed, cx| {
                let count = this.summary_scroll.item_count();
                this.summary_scroll
                    .remeasure_items(count.saturating_sub(1)..count);
                cx.notify();
            }),
            cx.subscribe(&comment, |this, _, _: &input::Submitted, cx| {
                this.post_comment(cx)
            }),
            cx.subscribe(&diff_view, |_, _, event: &DiffEvent, cx| {
                if let DiffEvent::Comment(text) = event {
                    cx.emit(WorkItemEvent::Comment(text.clone()));
                }
            }),
        ];
        Self {
            service: Service { data_dir, cwd },
            provider: if provider.is_empty() {
                "github".into()
            } else {
                provider
            },
            repo,
            preferred_kind,
            number,
            item: None,
            loading_item: false,
            load_error: None,
            focus: cx.focus_handle(),
            comment,
            summary_scroll: ListState::new(0, ListAlignment::Top, px(200.)),
            summary_width: std::rc::Rc::new(std::cell::Cell::new(px(640.))),
            activity: Vec::new(),
            activity_revision: 0,
            summary_rows: Default::default(),
            focus_comment: false,
            copied_link: None,
            details: None,
            thread: None,
            document: None,
            comments: Vec::new(),
            diff: None,
            diff_view,
            checks: None,
            tab: Tab::Summary,
            detail_loading: false,
            extra_loading: false,
            posting: false,
            acting: false,
            detail_error: None,
            extra_error: None,
            post_error: None,
            thread_error: None,
            expanded_comments: Default::default(),
            merge_action: "merge".into(),
            reply: None,
            generation: 0,
            extra_request: 0,
            action_menu: false,
            action_anchor: AnchorSlot::default(),
            pr_action_anchors: Default::default(),
            action_error: None,
            action_notice: None,
            confirm_action: None,
            _subscriptions: subscriptions,
        }
    }

    #[cfg(test)]
    pub(crate) fn from_fixture(
        cwd: PathBuf,
        item: Item,
        details: Details,
        thread: Thread,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut view = Self::new_unloaded(
            cwd.clone(),
            cwd.clone(),
            item.provider.clone(),
            item.repo.clone(),
            Some(item.kind.clone()),
            item.number,
            cx,
        );
        view.document =
            Some(cx.new(|cx| document::InboxDocument::new(details.body.clone(), cwd.clone(), cx)));
        view.item = Some(item);
        view.details = Some(details);
        let mut rows = Vec::new();
        for comment in &thread.comments {
            let doc =
                cx.new(|cx| document::InboxDocument::new(comment.body.clone(), cwd.clone(), cx));
            rows.push((comment.clone(), doc));
            for reply in &comment.replies {
                let doc =
                    cx.new(|cx| document::InboxDocument::new(reply.body.clone(), cwd.clone(), cx));
                rows.push((reply.clone(), doc));
            }
        }
        view.comments = rows;
        view.thread = Some(thread);
        view.rebuild_activity();
        view
    }

    pub(crate) fn refresh(&mut self, cx: &mut Context<Self>) {
        self.diff = None;
        self.checks = None;
        self.extra_error = None;
        self.load_item(false, cx);
    }

    fn load_item(&mut self, clear: bool, cx: &mut Context<Self>) {
        self.generation += 1;
        let generation = self.generation;
        self.loading_item = true;
        self.load_error = None;
        if clear {
            self.detail_error = None;
            self.thread_error = None;
        }
        let cwd = self.service.cwd.clone();
        let repo = self.repo.clone();
        let preferred_kind = self.preferred_kind.clone();
        let number = self.number;
        let task = cx.background_executor().spawn(async move {
            let resolved_repo = if repo.trim().is_empty() {
                model::github_repo_for_path(&cwd).ok_or_else(|| {
                    "Could not determine a GitHub repository for this project. Open a GitHub repo or use owner/repo#number.".to_string()
                })?
            } else {
                repo
            };
            model::resolve_github_work_item(&cwd, &resolved_repo, preferred_kind.as_deref(), number)
        });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.generation != generation {
                    return;
                }
                this.loading_item = false;
                match result {
                    Ok(item) => {
                        let title = item.title.clone();
                        let kind = item.kind.clone();
                        let repo = item.repo.clone();
                        this.repo = repo.clone();
                        this.preferred_kind = Some(kind.clone());
                        this.item = Some(item);
                        cx.emit(WorkItemEvent::Loaded { title, kind, repo });
                        this.load_detail(clear, cx);
                        if this.tab != Tab::Summary {
                            let tab = this.tab;
                            this.set_tab(tab, cx);
                        }
                    }
                    Err(error) => {
                        this.load_error = Some(error);
                    }
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn load_detail(&mut self, clear: bool, cx: &mut Context<Self>) {
        let Some(item) = self.item.clone() else {
            return;
        };
        let generation = self.generation;
        self.detail_loading = true;
        self.detail_error = None;
        self.thread_error = None;
        if clear {
            self.document = None;
            self.comments.clear();
        }
        let service = self.service.clone();
        let task = cx
            .background_executor()
            .spawn(async move { (service.details(&item), service.thread(&item)) });
        cx.spawn(async move |this, cx| {
            let (details, thread) = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.generation != generation {
                    return;
                }
                this.detail_loading = false;
                match details {
                    Ok(details) => {
                        if this
                            .details
                            .as_ref()
                            .is_none_or(|old| old.body != details.body)
                        {
                            let cwd = this.document_cwd();
                            this.document = Some(cx.new(|cx| {
                                document::InboxDocument::new(details.body.clone(), cwd, cx)
                            }));
                        }
                        this.details = Some(details);
                    }
                    Err(error) => this.detail_error = Some(error),
                }
                match thread {
                    Ok(thread) => {
                        let cwd = this.document_cwd();
                        let mut rows = Vec::new();
                        for comment in &thread.comments {
                            let doc = this
                                .comments
                                .iter()
                                .find(|(old, _)| old.id == comment.id && old.body == comment.body)
                                .map(|(_, doc)| doc.clone())
                                .unwrap_or_else(|| {
                                    cx.new(|cx| {
                                        document::InboxDocument::new(
                                            comment.body.clone(),
                                            cwd.clone(),
                                            cx,
                                        )
                                    })
                                });
                            rows.push((comment.clone(), doc));
                            for reply in &comment.replies {
                                let doc = this
                                    .comments
                                    .iter()
                                    .find(|(old, _)| old.id == reply.id && old.body == reply.body)
                                    .map(|(_, doc)| doc.clone())
                                    .unwrap_or_else(|| {
                                        cx.new(|cx| {
                                            document::InboxDocument::new(
                                                reply.body.clone(),
                                                cwd.clone(),
                                                cx,
                                            )
                                        })
                                    });
                                rows.push((reply.clone(), doc));
                            }
                        }
                        this.comments = rows;
                        this.thread = Some(thread);
                        this.rebuild_activity();
                    }
                    Err(error) => this.thread_error = Some(error),
                }
                this.summary_scroll.remeasure();
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn set_tab(&mut self, tab: Tab, cx: &mut Context<Self>) {
        self.tab = tab;
        self.extra_error = None;
        let Some(item) = self.item.clone() else {
            cx.notify();
            return;
        };
        if tab == Tab::Summary
            || (tab == Tab::Code && self.diff.is_some())
            || (tab == Tab::Checks && self.checks.is_some())
        {
            self.extra_loading = false;
            cx.notify();
            return;
        }
        self.extra_loading = true;
        self.extra_request += 1;
        let request = self.extra_request;
        let service = self.service.clone();
        let task = cx.background_executor().spawn(async move {
            if tab == Tab::Code {
                service.diff(&item).map(|diff| {
                    let files = diff::models(&diff);
                    (Some((diff, files)), None)
                })
            } else {
                service.checks(&item).map(|checks| (None, Some(checks)))
            }
        });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.tab != tab || request != this.extra_request {
                    return;
                }
                this.extra_loading = false;
                match result {
                    Ok((diff, checks)) => {
                        if let Some((diff, files)) = diff {
                            this.diff_view.update(cx, |view, cx| {
                                view.file_count = Some(diff.files.len());
                                view.totals = Some((
                                    diff.additions.max(0).min(u32::MAX as i64) as u32,
                                    diff.deletions.max(0).min(u32::MAX as i64) as u32,
                                ));
                                view.set_files(files, cx);
                            });
                            this.diff = Some(diff);
                        }
                        if let Some(checks) = checks {
                            this.checks = Some(checks);
                        }
                    }
                    Err(error) => this.extra_error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn post_comment(&mut self, cx: &mut Context<Self>) {
        if self.posting {
            return;
        }
        let Some(item) = self.item.clone() else {
            return;
        };
        let body = self.comment.read(cx).content.trim().to_string();
        if body.is_empty() {
            return;
        }
        self.posting = true;
        self.post_error = None;
        let service = self.service.clone();
        let reply = self.reply.as_ref().map(|r| r.0.clone()).unwrap_or_default();
        let task = cx
            .background_executor()
            .spawn(async move { service.comment(&item, body, reply) });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                this.posting = false;
                match result {
                    Ok(_) => {
                        this.comment
                            .update(cx, |input, cx| input.set_text(String::new(), cx));
                        this.reply = None;
                        this.load_detail(false, cx);
                    }
                    Err(error) => this.post_error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn run_action(&mut self, cx: &mut Context<Self>) {
        if self.acting {
            return;
        }
        let (Some(item), Some(action)) = (self.item.clone(), self.confirm_action.clone()) else {
            return;
        };
        self.acting = true;
        self.action_error = None;
        let service = self.service.clone();
        let merging = matches!(action.as_str(), "merge" | "squash" | "rebase");
        let task = cx
            .background_executor()
            .spawn(async move { service.action(&item, &action) });
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                this.acting = false;
                match result {
                    Ok(item) => {
                        this.action_notice = (merging
                            && !item.state.eq_ignore_ascii_case("merged"))
                        .then(|| "Merge queued or auto-merge enabled.".into());
                        let title = item.title.clone();
                        let kind = item.kind.clone();
                        let repo = item.repo.clone();
                        this.item = Some(item);
                        this.confirm_action = None;
                        cx.emit(WorkItemEvent::Loaded { title, kind, repo });
                        this.load_detail(false, cx);
                    }
                    Err(error) => this.action_error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn copy_link(&mut self, url: String, cx: &mut Context<Self>) {
        if url.is_empty() {
            return;
        }
        cx.write_to_clipboard(ClipboardItem::new_string(url.clone()));
        let press = self.copied_link.as_ref().map_or(0, |(_, press)| press + 1);
        self.copied_link = Some((url, press));
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_secs(2)).await;
            let _ = this.update(cx, |this, cx| {
                if this.copied_link.as_ref().is_some_and(|(_, p)| *p == press) {
                    this.copied_link = None;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn document_cwd(&self) -> PathBuf {
        self.item
            .as_ref()
            .filter(|item| !item.project_path.is_empty())
            .map(|item| PathBuf::from(&item.project_path))
            .unwrap_or_else(|| self.service.cwd.clone())
    }

    fn rebuild_activity(&mut self) {
        self.activity.clear();
        self.activity_revision += 1;
        let Some(thread) = &self.thread else {
            return;
        };
        let timeline = self
            .item
            .as_ref()
            .is_some_and(|item| item.kind == "pr" && item.provider == "github");
        if timeline {
            let mut entries = thread
                .comments
                .iter()
                .map(|comment| {
                    (
                        model::timestamp_ms(&comment.created_at),
                        ui::Activity::Comment(std::sync::Arc::new(comment.clone())),
                    )
                })
                .chain(thread.commits.iter().map(|commit| {
                    (
                        model::timestamp_ms(&commit.committed_date),
                        ui::Activity::Commits(vec![commit.clone()]),
                    )
                }))
                .collect::<Vec<_>>();
            entries.sort_by_key(|(at, _)| *at);
            let mut groups: Vec<ui::Activity> = Vec::new();
            for (_, entry) in entries {
                match entry {
                    ui::Activity::Commits(mut commits) => {
                        if let Some(ui::Activity::Commits(previous)) = groups.last_mut()
                            && previous
                                .last()
                                .is_some_and(|c| c.author == commits[0].author)
                        {
                            previous.append(&mut commits);
                            continue;
                        }
                        groups.push(ui::Activity::Commits(commits));
                    }
                    entry => groups.push(entry),
                }
            }
            self.activity = groups;
        } else {
            self.activity = thread
                .comments
                .iter()
                .cloned()
                .map(std::sync::Arc::new)
                .map(ui::Activity::Comment)
                .collect();
        }
        self.summary_scroll.remeasure();
    }

    fn fallback_url(&self) -> Option<String> {
        if self.repo.trim().is_empty() {
            return None;
        }
        let kind_segment = match self.preferred_kind.as_deref() {
            Some("issue") => "issues",
            _ => "pull",
        };
        Some(format!(
            "https://github.com/{}/{kind_segment}/{}",
            self.repo.trim(),
            self.number
        ))
    }

    fn summary_body_width(&self) -> Pixels {
        (self.summary_width.get().min(px(1024.)) - px(24.)).max(px(1.))
    }

    fn copy_link_button(&self, item: &Item, cx: &mut Context<Self>) -> AnyElement {
        let copied = self
            .copied_link
            .as_ref()
            .filter(|(url, _)| *url == item.url)
            .map(|(_, press)| *press);
        let url = item.url.clone();
        let on_click = cx.listener(move |this, _, _, cx| this.copy_link(url.clone(), cx));
        let button = match copied {
            Some(press) => ui::icon_action_with(
                "pr-view-copy-link",
                "Copied link",
                ui::action_icon("check", ui::COPIED).with_animation(
                    ("pr-view-copied-tick", press),
                    Animation::new(ui::COPIED_POP).with_easing(|t| 1. - (1. - t).powi(3)),
                    |svg, t| svg.size(px(14. * (0.5 + 0.5 * t))).opacity(t),
                ),
                ui::COPIED,
            )
            .text_color(content(1.)),
            None => ui::icon_action("pr-view-copy-link", "Copy link", "response-copy")
                .when(item.url.is_empty(), |d| d.opacity(0.4)),
        };
        button.on_click(on_click).into_any_element()
    }

    fn pr_actions(&self, item: &Item, cx: &mut Context<Self>) -> AnyElement {
        let open = item.state.eq_ignore_ascii_case("open");
        let selected = self.merge_action.clone();
        let merge_label = match selected.as_str() {
            "squash" => "Squash and merge",
            "rebase" => "Rebase and merge",
            _ => "Merge pull request",
        };
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(8.))
            .when(open && !item.draft, |d| {
                d.child(
                    div()
                        .relative()
                        .h(px(28.))
                        .flex()
                        .items_stretch()
                        .rounded(px(6.))
                        .bg(content(1.))
                        .text_color(shell_fill())
                        .child(self.action_anchor.probe())
                        .child(
                            ui::icon_action_ink(
                                "pr-view-merge",
                                merge_label,
                                "git-merge",
                                shell_fill(),
                            )
                            .px(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(shell_fill())
                            .when(self.acting, |d| d.opacity(0.4))
                            .on_click(cx.listener(
                                move |this, _, _, cx| {
                                    if !this.acting {
                                        this.confirm_action = Some(selected.clone());
                                        this.action_error = None;
                                        this.action_notice = None;
                                        cx.notify();
                                    }
                                },
                            )),
                        )
                        .child(
                            div()
                                .id("pr-view-merge-options")
                                .role(Role::Button)
                                .aria_label("Merge options")
                                .h_full()
                                .w(px(28.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .border_l_1()
                                .border_color(shell_fill().opacity(0.2))
                                .cursor_pointer()
                                .child(icon("chevron-down", 12.).text_color(shell_fill()))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if !this.acting {
                                        this.action_menu = !this.action_menu;
                                        cx.notify();
                                    }
                                })),
                        ),
                )
            })
            .children(
                [
                    (open && item.draft, "ready", "Ready for review"),
                    (open && !item.draft, "draft", "Convert to draft"),
                    (open, "close", "Close pull request"),
                    (
                        item.state.eq_ignore_ascii_case("closed"),
                        "reopen",
                        "Reopen pull request",
                    ),
                ]
                .into_iter()
                .filter(|(show, _, _)| *show)
                .map(|(_, action_name, label)| {
                    let anchor_ix = match action_name {
                        "ready" => 0,
                        "draft" => 1,
                        "close" => 2,
                        _ => 3,
                    };
                    ui::icon_action(
                        format!("pr-view-action-{action_name}"),
                        label,
                        match action_name {
                            "draft" => "git-pull-request-draft",
                            "close" => "git-pull-request-closed",
                            _ => "git-pull-request",
                        },
                    )
                    .relative()
                    .child(self.pr_action_anchors[anchor_ix].probe())
                    .border_1()
                    .border_color(content(0.15))
                    .px(px(12.))
                    .when(self.acting, |d| d.opacity(0.4))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.acting {
                            this.confirm_action = Some(action_name.into());
                            this.action_error = None;
                            this.action_notice = None;
                            cx.notify();
                        }
                    }))
                }),
            )
            .when_some(self.action_notice.clone(), |d, notice| {
                d.child(
                    div()
                        .text_size(px(11.))
                        .text_color(content(0.55))
                        .child(notice),
                )
            })
            .into_any_element()
    }

    fn timeline_rail(&self, node: AnyElement, first: bool, last: bool, card: bool) -> Div {
        div()
            .w(px(20.))
            .flex_shrink_0()
            .flex()
            .flex_col()
            .items_center()
            .child(
                div()
                    .w(px(1.))
                    .h(px(if card { 8. } else { 0. }))
                    .flex_shrink_0()
                    .when(!first, |d| d.bg(content(0.1))),
            )
            .child(
                div()
                    .size(px(20.))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(node),
            )
            .when(!last, |d| {
                d.child(div().w(px(1.)).flex_1().bg(content(0.1)))
            })
    }

    fn comment_card(
        &self,
        item: &Item,
        comment: &model::Comment,
        style: ui::CommentStyle,
        width: Pixels,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let nested = matches!(style, ui::CommentStyle::Reply);
        let timeline = matches!(style, ui::CommentStyle::Timeline);
        let has_body = !comment.body.trim().is_empty();
        let has_replies = !nested && !comment.replies.is_empty();
        let author = if comment.author.is_empty() {
            "ghost"
        } else {
            &comment.author
        };
        let reply_id = if item.provider == "linear" {
            comment.id.clone()
        } else if item.provider == "github" {
            comment.thread_id.clone()
        } else {
            String::new()
        };
        let state = comment.state.trim().to_uppercase();
        let review_color = if state == "APPROVED" {
            rgb(0x4ade80).into()
        } else if state == "CHANGES_REQUESTED" {
            rgb(0xf87171).into()
        } else {
            content(0.5)
        };
        let document = self
            .comments
            .iter()
            .find(|(cached, _)| cached.id == comment.id)
            .map(|(_, doc)| doc.clone());
        let clamped = timeline
            && !self.expanded_comments.contains(&comment.id)
            && (comment.body.len() > 1200 || comment.body.lines().count() > 12);
        let expandable =
            timeline && (comment.body.len() > 1200 || comment.body.lines().count() > 12);
        let header = div()
            .min_w_0()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(8.))
            .text_size(px(12.))
            .text_color(content(0.5))
            .when(!nested, |d| {
                d.px(px(12.))
                    .py(px(if timeline { 6. } else { 8. }))
                    .min_h(px(if timeline { 36. } else { 0. }))
            })
            .when(!nested && (has_body || has_replies), |d| {
                d.border_b_1().border_color(content(0.07))
            })
            .child(
                div()
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(content(1.))
                    .child(if timeline {
                        div().child(author.to_string()).into_any_element()
                    } else {
                        avatar::person(
                            &item.provider,
                            author,
                            &comment.author_avatar_url,
                            20.,
                            window,
                            cx,
                        )
                    }),
            )
            .when(!state.is_empty(), |d| {
                d.child("·").child(
                    div()
                        .text_color(review_color)
                        .child(ui::review_label(&state)),
                )
            })
            .when(!comment.path.is_empty(), |d| {
                d.child("·").child(div().min_w_0().truncate().child(format!(
                        "{}{}",
                        comment.path,
                        comment
                            .line
                            .map(|line| format!(":{line}"))
                            .unwrap_or_default()
                    )))
            })
            .when(comment.resolved, |d| {
                d.child("·")
                    .child(div().text_color(rgb(0x4ade80)).child("Resolved"))
            })
            .when(!comment.created_at.is_empty(), |d| {
                d.child("·").child(
                    ui::action(
                        format!("pr-view-comment-time-{}", comment.id),
                        ui::relative_time(&comment.created_at),
                    )
                    .h_auto()
                    .px_0()
                    .text_color(content(0.5))
                    .on_click({
                        let url = comment.url.clone();
                        move |_, _, cx| {
                            if !url.is_empty() {
                                cx.open_url(&url);
                            }
                        }
                    }),
                )
            })
            .when(!reply_id.is_empty(), |d| {
                let name = author.to_string();
                d.child("·").child(
                    ui::action(format!("pr-view-reply-{}", comment.id), "Reply")
                        .h_auto()
                        .px_0()
                        .text_color(content(0.5))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.reply = Some((reply_id.clone(), name.clone()));
                            this.summary_scroll.scroll_to_end();
                            window.focus(&this.comment.focus_handle(cx), cx);
                            cx.notify();
                        })),
                )
            });
        div()
            .w_full()
            .min_w_0()
            .flex_shrink_0()
            .when(!nested, |d| {
                d.rounded(px(6.))
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.05))
                    .overflow_hidden()
            })
            .child(header)
            .when(has_body, |d| {
                d.child(
                    div()
                        .when(nested, |d| d.mt(px(8.)))
                        .when(!nested, |d| d.px(px(12.)).py(px(10.)))
                        .child(
                            div()
                                .id(format!("pr-view-comment-body-{}", comment.id))
                                .w_full()
                                .when(clamped, |d| d.max_h(px(180.)).overflow_hidden())
                                .when_some(document, |d, document| {
                                    d.child(document::DocumentElement::new(
                                        document,
                                        if nested {
                                            width
                                        } else {
                                            (width - px(26.)).max(px(1.))
                                        },
                                        clamped.then_some(px(180.)),
                                    ))
                                }),
                        )
                        .when(expandable, |d| {
                            let id = comment.id.clone();
                            d.child(
                                ui::action(
                                    format!("pr-view-expand-comment-{}", comment.id),
                                    if clamped { "Show more" } else { "Show less" },
                                )
                                .mt(px(6.))
                                .h_auto()
                                .px_0()
                                .text_color(content(0.5))
                                .on_click(cx.listener(
                                    move |this, _, _, cx| {
                                        if !this.expanded_comments.remove(&id) {
                                            this.expanded_comments.insert(id.clone());
                                        }
                                        this.summary_scroll.remeasure();
                                        cx.notify();
                                    },
                                )),
                            )
                        }),
                )
            })
            .when(has_replies, |d| {
                d.child(
                    div()
                        .border_t_1()
                        .border_color(content(0.07))
                        .px(px(12.))
                        .children(comment.replies.iter().enumerate().map(|(ix, reply)| {
                            div()
                                .py(px(10.))
                                .when(ix > 0, |d| d.border_t_1().border_color(content(0.07)))
                                .child(self.comment_card(
                                    item,
                                    reply,
                                    ui::CommentStyle::Reply,
                                    (width - px(26.)).max(px(1.)),
                                    window,
                                    cx,
                                ))
                        })),
                )
            })
            .into_any_element()
    }

    fn discussion_row(
        &self,
        item: &Item,
        ix: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let entry = self.activity[ix].clone();
        let timeline = item.kind == "pr" && item.provider == "github";
        let width = self.summary_body_width();
        if !timeline {
            let ui::Activity::Comment(comment) = entry else {
                unreachable!()
            };
            return div()
                .pb(px(if ix + 1 == self.activity.len() {
                    0.
                } else {
                    8.
                }))
                .child(self.comment_card(
                    item,
                    &comment,
                    ui::CommentStyle::Plain,
                    width,
                    window,
                    cx,
                ))
                .into_any_element();
        }
        let first = ix == 0;
        let last = ix + 1 == self.activity.len();
        let mut activity = Vec::new();
        match entry {
            ui::Activity::Comment(comment) => {
                let event = ui::review_event(&comment);
                let state = comment.state.to_uppercase();
                let color = if state == "APPROVED" {
                    rgb(0x4ade80).into()
                } else if state == "CHANGES_REQUESTED" {
                    rgb(0xf87171).into()
                } else {
                    content(0.45)
                };
                let node = if event {
                    icon(
                        if state == "APPROVED" {
                            "check-circle"
                        } else if state == "CHANGES_REQUESTED" {
                            "circle-x"
                        } else {
                            "message-multiple"
                        },
                        16.,
                    )
                    .text_color(color)
                    .into_any_element()
                } else {
                    avatar::image(
                        &item.provider,
                        &comment.author,
                        &comment.author_avatar_url,
                        20.,
                        window,
                        cx,
                    )
                };
                let body = if event {
                    let verb = match state.as_str() {
                        "APPROVED" => "approved",
                        "CHANGES_REQUESTED" => "requested changes",
                        "DISMISSED" => "had a review dismissed",
                        _ => "reviewed",
                    };
                    ui::timeline_event(&comment.author, verb, &comment.created_at)
                        .into_any_element()
                } else {
                    self.comment_card(
                        item,
                        &comment,
                        ui::CommentStyle::Timeline,
                        (width - px(32.)).max(px(1.)),
                        window,
                        cx,
                    )
                };
                activity.push(
                    div()
                        .min_w_0()
                        .flex()
                        .gap(px(12.))
                        .child(self.timeline_rail(node, first, last, !event))
                        .child(
                            div()
                                .min_w_0()
                                .flex_1()
                                .when(!last, |d| d.pb(px(12.)))
                                .child(body),
                        )
                        .into_any_element(),
                );
            }
            ui::Activity::Commits(commits) => {
                let author = commits[0].author.clone();
                let time = commits
                    .last()
                    .map(|commit| commit.committed_date.clone())
                    .unwrap_or_default();
                let node = avatar::image(&item.provider, &author, "", 20., window, cx);
                activity.push(
                    div()
                        .min_w_0()
                        .flex()
                        .gap(px(12.))
                        .child(self.timeline_rail(node, first, false, false))
                        .child(
                            div()
                                .min_w_0()
                                .flex_1()
                                .pb(px(12.))
                                .child(ui::timeline_event(
                                    &author,
                                    &format!(
                                        "added {}",
                                        if commits.len() == 1 {
                                            "a commit".into()
                                        } else {
                                            format!("{} commits", commits.len())
                                        }
                                    ),
                                    &time,
                                )),
                        )
                        .into_any_element(),
                );
                let commit_count = commits.len();
                for (commit_ix, commit) in commits.into_iter().enumerate() {
                    let final_commit = last && commit_ix + 1 == commit_count;
                    let url = commit.url.clone();
                    activity.push(
                        div()
                            .min_w_0()
                            .flex()
                            .gap(px(12.))
                            .child(
                                div()
                                    .w(px(20.))
                                    .flex_shrink_0()
                                    .flex()
                                    .flex_col()
                                    .items_center()
                                    .child(div().h(px(6.)).w(px(1.)).bg(content(0.1)))
                                    .child(
                                        div()
                                            .size(px(8.))
                                            .rounded_full()
                                            .border_1()
                                            .border_color(content(0.35)),
                                    )
                                    .when(!final_commit, |d| {
                                        d.child(div().w(px(1.)).flex_1().bg(content(0.1)))
                                    }),
                            )
                            .child(
                                div()
                                    .min_w_0()
                                    .flex_1()
                                    .when(!final_commit, |d| d.pb(px(12.)))
                                    .child(
                                        div()
                                            .id(format!("pr-view-commit-{}", commit.oid))
                                            .role(Role::Button)
                                            .aria_label("Open commit")
                                            .h(px(20.))
                                            .flex()
                                            .items_center()
                                            .gap(px(12.))
                                            .text_size(px(12.))
                                            .cursor_pointer()
                                            .child(
                                                div()
                                                    .min_w_0()
                                                    .flex_1()
                                                    .truncate()
                                                    .text_color(content(0.7))
                                                    .child(commit.message_headline),
                                            )
                                            .child(
                                                div()
                                                    .text_size(px(11.))
                                                    .font_family("monospace")
                                                    .text_color(content(0.35))
                                                    .child(
                                                        commit
                                                            .oid
                                                            .chars()
                                                            .take(7)
                                                            .collect::<String>(),
                                                    ),
                                            )
                                            .on_click(move |_, _, cx| {
                                                if !url.is_empty() {
                                                    cx.open_url(&url);
                                                }
                                            }),
                                    ),
                            )
                            .into_any_element(),
                    );
                }
            }
        }
        div()
            .min_w_0()
            .flex()
            .flex_col()
            .children(activity)
            .into_any_element()
    }

    fn discussion_heading(&self, item: &Item) -> Option<AnyElement> {
        let thread = self.thread.as_ref()?;
        if thread.comments.is_empty() && thread.commits.is_empty() && !thread.truncated {
            return None;
        }
        let timeline = item.kind == "pr" && item.provider == "github";
        let count = thread
            .comments
            .iter()
            .filter(|comment| !(timeline && ui::review_event(comment)))
            .map(|comment| 1 + comment.replies.len())
            .sum::<usize>();
        Some(
            div()
                .w_full()
                .flex_shrink_0()
                .border_t_1()
                .border_color(content(0.07))
                .pt(px(20.))
                .flex()
                .flex_col()
                .gap(px(12.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .text_size(px(12.))
                        .text_color(content(0.5))
                        .child(div().text_color(content(0.7)).child(if timeline {
                            "Activity".into()
                        } else {
                            format!(
                                "{count} {}",
                                if count == 1 { "comment" } else { "comments" }
                            )
                        }))
                        .when(timeline, |d| {
                            d.child(format!(
                                "{count} {}{}",
                                if count == 1 { "comment" } else { "comments" },
                                if thread.commits.is_empty() {
                                    String::new()
                                } else {
                                    format!(
                                        " · {} {}",
                                        thread.commits.len(),
                                        if thread.commits.len() == 1 {
                                            "commit"
                                        } else {
                                            "commits"
                                        }
                                    )
                                }
                            ))
                        })
                        .when(thread.truncated, |d| {
                            d.child(format!(
                                "Latest comments · more on {}",
                                model::provider_label(&item.provider)
                            ))
                        }),
                )
                .when_some(self.thread_error.clone(), |d, text| {
                    d.child(ui::error(text))
                })
                .into_any_element(),
        )
    }

    fn summary_view(&self, item: &Item, _: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let discussion = self.thread.as_ref().is_some_and(|thread| {
            !thread.comments.is_empty() || !thread.commits.is_empty() || thread.truncated
        });
        let count = 2 + if discussion {
            1 + self.activity.len()
        } else {
            0
        };
        let mut rows = self.summary_rows.borrow_mut();
        if rows.keys.is_empty()
            || rows.revision != self.activity_revision
            || rows.discussion != discussion
        {
            let mut keys: Vec<SharedString> = vec!["intro".into()];
            if discussion {
                keys.push("activity".into());
                keys.extend(self.activity.iter().map(|activity| match activity {
                    ui::Activity::Comment(comment) => format!("comment:{}", comment.id).into(),
                    ui::Activity::Commits(commits) => format!("push:{}", commits[0].oid).into(),
                }));
            }
            keys.push("composer".into());
            let prefix = rows
                .keys
                .iter()
                .zip(&keys)
                .take_while(|(old, new)| old == new)
                .count();
            let suffix = rows.keys[prefix..]
                .iter()
                .rev()
                .zip(keys[prefix..].iter().rev())
                .take_while(|(old, new)| old == new)
                .count();
            self.summary_scroll.splice_focusable(
                prefix..rows.keys.len() - suffix,
                (prefix..keys.len() - suffix)
                    .map(|ix| (ix + 1 == count).then(|| self.comment.focus_handle(cx))),
            );
            *rows = ui::SummaryRows {
                revision: self.activity_revision,
                discussion,
                keys,
            };
        }
        drop(rows);
        let width = self.summary_width.clone();
        let entity = cx.entity();
        let item = item.clone();
        div()
            .id(format!("pr-view-summary-{}", item.key()))
            .relative()
            .min_h_0()
            .min_w_0()
            .flex_1()
            .child(
                canvas(
                    move |bounds, _, _| {
                        width.set(bounds.size.width);
                    },
                    |_, _, _, _| {},
                )
                .absolute()
                .size_full(),
            )
            .child(
                list(self.summary_scroll.clone(), move |ix, window, cx| {
                    entity.update(cx, |this, cx| {
                        this.summary_row(&item, ix, count, discussion, window, cx)
                    })
                })
                .size_full(),
            )
            .into_any_element()
    }

    fn summary_row(
        &self,
        item: &Item,
        ix: usize,
        count: usize,
        discussion: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let can_post = !self.posting && !self.comment.read(cx).content.trim().is_empty();
        let body =
            if ix == 0 {
                div()
                    .pt(px(16.))
                    .pb(px(16.))
                    .flex()
                    .flex_col()
                    .gap(px(16.))
                    .when(!item.labels.is_empty(), |d| {
                        d.child(
                            div().flex().flex_wrap().gap(px(4.)).children(
                                item.labels
                                    .iter()
                                    .map(|label| ui::label_badge(label, false)),
                            ),
                        )
                    })
                    .when(self.detail_loading && self.details.is_none(), |d| {
                        d.child(ui::message("Loading description…"))
                    })
                    .when(
                        self.details
                            .as_ref()
                            .is_some_and(|d| d.body.trim().is_empty()),
                        |d| {
                            d.child(
                                div()
                                    .text_size(px(13.))
                                    .text_color(content(0.45))
                                    .child("No description"),
                            )
                        },
                    )
                    .when_some(self.document.clone(), |d, document| {
                        d.child(div().w_full().flex_shrink_0().child(
                            document::DocumentElement::new(
                                document,
                                self.summary_body_width(),
                                None,
                            ),
                        ))
                    })
                    .when(self.thread.is_none(), |d| {
                        d.when_some(self.thread_error.clone(), |d, text| {
                            d.child(ui::error(text))
                        })
                    })
                    .into_any_element()
            } else if ix + 1 == count {
                div()
                    .pb(px(20.))
                    .child(
                        div()
                            .w_full()
                            .flex_shrink_0()
                            .border_t_1()
                            .border_color(content(0.07))
                            .pt(px(16.))
                            .flex()
                            .flex_col()
                            .gap(px(8.))
                            .when_some(self.reply.clone(), |d, (_, author)| {
                                d.child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(8.))
                                        .text_size(px(12.))
                                        .text_color(content(0.5))
                                        .child(
                                            div()
                                                .min_w_0()
                                                .truncate()
                                                .child(format!("Replying to {author}")),
                                        )
                                        .child(
                                            icon_button(
                                                "pr-view-cancel-reply",
                                                "Cancel reply",
                                                "close",
                                            )
                                            .size(px(20.))
                                            .on_click(
                                                cx.listener(|this, _, _, cx| {
                                                    this.reply = None;
                                                    this.post_error = None;
                                                    cx.notify();
                                                }),
                                            ),
                                        ),
                                )
                            })
                            .child(
                                div()
                                    .rounded(px(6.))
                                    .border_1()
                                    .border_color(content(0.1))
                                    .bg(content(0.05))
                                    .flex()
                                    .flex_col()
                                    .child(
                                        div()
                                            .px(px(12.))
                                            .py(px(8.))
                                            .when(self.posting, |d| d.opacity(0.4))
                                            .child(self.comment.clone()),
                                    )
                                    .child(
                                        div().px(px(8.)).pb(px(8.)).flex().justify_end().child(
                                            ui::action(
                                                "pr-view-post-comment",
                                                if self.posting {
                                                    "Posting..."
                                                } else if self.reply.is_some() {
                                                    "Reply"
                                                } else {
                                                    "Comment"
                                                },
                                            )
                                            .px(px(12.))
                                            .bg(content(1.))
                                            .text_color(shell_fill())
                                            .when(!can_post, |d| d.opacity(0.4))
                                            .on_click(
                                                cx.listener(|this, _, _, cx| this.post_comment(cx)),
                                            ),
                                        ),
                                    ),
                            )
                            .when_some(self.post_error.clone(), |d, text| d.child(ui::error(text))),
                    )
                    .into_any_element()
            } else if discussion && ix == 1 {
                div()
                    .pb(px(if self.activity.is_empty() { 16. } else { 12. }))
                    .children(self.discussion_heading(item))
                    .into_any_element()
            } else {
                div()
                    .pb(px(if ix + 2 == count { 16. } else { 0. }))
                    .child(self.discussion_row(item, ix - 2, window, cx))
                    .into_any_element()
            };
        div()
            .id(("pr-view-summary-row", ix))
            .w_full()
            .px(px(12.))
            .child(body)
            .into_any_element()
    }

    fn diff_view(&self) -> AnyElement {
        div()
            .min_h_0()
            .flex_1()
            .flex()
            .flex_col()
            .when(self.extra_loading, |d| {
                d.child(ui::message("Loading changes…"))
            })
            .when_some(self.extra_error.clone(), |d, text| d.child(ui::error(text)))
            .when(self.diff.is_some(), |d| {
                d.child(div().flex_1().min_h_0().child(self.diff_view.clone()))
            })
            .when(self.diff.as_ref().is_some_and(|diff| diff.truncated), |d| {
                d.child(ui::message(
                    "This diff is truncated. Open the pull request to see all changes.",
                ))
            })
            .into_any_element()
    }

    fn checks_view(&self, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("pr-view-checks-scroll")
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .px(px(12.))
            .py(px(16.))
            .when(self.extra_loading, |d| d.child(ui::message("Loading checks…")))
            .when_some(self.extra_error.clone(), |d, text| d.child(ui::error(text)))
            .when_some(self.checks.clone(), |d, checks| {
                let failed = checks
                    .checks
                    .iter()
                    .filter(|c| ui::failed_check(&c.state))
                    .cloned()
                    .collect::<Vec<_>>();
                d.when(checks.checks.is_empty(), |d| {
                    d.child(ui::message("No checks reported"))
                })
                .when(!failed.is_empty(), |d| {
                    d.child(
                        div()
                            .mb(px(12.))
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                div()
                                    .flex_1()
                                    .text_size(px(12.))
                                    .text_color(content(0.7))
                                    .child(ui::failing_checks_label(failed.len())),
                            )
                            .child(
                                ui::action("pr-view-fix-checks", "Fix with agent")
                                    .bg(content(0.1))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        if let Some(mut item) = this.item.clone() {
                                            if item.project_path.is_empty() {
                                                item.project_path =
                                                    this.service.cwd.to_string_lossy().into_owned();
                                            }
                                            let evidence = failed
                                                .iter()
                                                .map(|check| {
                                                    format!(
                                                        "{}: {} {}",
                                                        check.name,
                                                        check.state,
                                                        check.url.as_deref().unwrap_or("")
                                                    )
                                                })
                                                .collect::<Vec<_>>()
                                                .join("\n");
                                            let prompt = format!(
                                                "Investigate and repair the failing CI checks for {} {}: {}\n{}\n\n{}\n\nRead the check logs, reproduce the failures, implement the fix, and run relevant checks.",
                                                item.repo,
                                                item.reference(),
                                                item.title,
                                                item.url,
                                                evidence
                                            );
                                            cx.emit(WorkItemEvent::StartSession {
                                                item: Box::new(item),
                                                prompt,
                                            });
                                        }
                                    })),
                            ),
                    )
                })
                .children(checks.checks.iter().enumerate().map(|(ix, check)| {
                    let style = ui::check_style(&check.state);
                    let url = check.url.clone();
                    div()
                        .id(("pr-view-check", ix))
                        .py(px(10.))
                        .border_b_1()
                        .border_color(content(0.07))
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(icon(style.icon, 15.).text_color(style.color))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .child(
                                    div()
                                        .text_size(px(12.))
                                        .text_color(content(0.85))
                                        .child(check.name.clone()),
                                )
                                .child(
                                    div()
                                        .text_size(px(11.))
                                        .text_color(content(0.4))
                                        .child(check.workflow.clone()),
                                ),
                        )
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(style.color)
                                .child(style.label),
                        )
                        .when(url.is_some(), |d| {
                            d.child(ui::action(format!("pr-view-check-link-{ix}"), "Details ↗").on_click(
                                move |_, _, cx| {
                                    if let Some(url) = &url {
                                        cx.open_url(url);
                                    }
                                },
                            ))
                        })
                }))
            })
            .into_any_element()
    }

    fn action_menu_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let weak = cx.entity().downgrade();
        popover(
            "pr-view-action-menu",
            Anchor::Slot(self.action_anchor.clone()),
        )
        .width(272.)
        .padding(4.)
        .on_dismiss(move |_, cx| {
            let _ = weak.update(cx, |this, cx| {
                this.action_menu = false;
                cx.notify();
            });
        })
        .children(
            [
                (
                    "merge",
                    "Create a merge commit",
                    "Add every commit to the base branch.",
                ),
                (
                    "squash",
                    "Squash and merge",
                    "Combine the commits into one.",
                ),
                (
                    "rebase",
                    "Rebase and merge",
                    "Add the commits without a merge commit.",
                ),
            ]
            .into_iter()
            .map(|(name, label, description)| {
                div()
                    .id(format!("pr-view-merge-{name}"))
                    .role(Role::MenuItemRadio)
                    .aria_label(label)
                    .w_full()
                    .px(px(8.))
                    .py(px(8.))
                    .rounded(px(8.))
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(content(0.08)))
                    .child(div().mt(px(4.)).size(px(6.)).rounded_full().bg(
                        if self.merge_action == name {
                            accent_color()
                        } else {
                            content(0.2)
                        },
                    ))
                    .child(
                        div()
                            .min_w_0()
                            .child(
                                div()
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(content(0.9))
                                    .child(label),
                            )
                            .child(
                                div()
                                    .mt(px(2.))
                                    .text_size(px(11.))
                                    .line_height(px(15.))
                                    .text_color(content(0.45))
                                    .child(description),
                            ),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.merge_action = name.into();
                        this.action_menu = false;
                        cx.notify();
                    }))
            }),
        )
        .into_any_element()
    }

    fn action_confirmation(&self, cx: &mut Context<Self>) -> AnyElement {
        let action_name = self.confirm_action.clone().unwrap_or_default();
        let details = self.details.clone().unwrap_or_default();
        let source = if details.head_ref_name.is_empty() {
            "this branch".into()
        } else {
            format!("“{}”", details.head_ref_name)
        };
        let destination = if details.base_ref_name.is_empty() {
            "the base branch".into()
        } else {
            format!("“{}”", details.base_ref_name)
        };
        let (title, detail, label, progress) = match action_name.as_str() {
            "merge" => (
                "Merge this pull request?",
                format!(
                    "Every commit from {source} will be added to {destination} with a merge commit."
                ),
                "Merge pull request",
                "Merging…",
            ),
            "squash" => (
                "Squash and merge?",
                format!(
                    "The commits from {source} will be combined into one commit on {destination}."
                ),
                "Squash and merge",
                "Merging…",
            ),
            "rebase" => (
                "Rebase and merge?",
                format!(
                    "The commits from {source} will be rebased individually onto {destination}."
                ),
                "Rebase and merge",
                "Merging…",
            ),
            "close" => (
                "Close this pull request?",
                "The pull request will close without merging. You can reopen it later.".into(),
                "Close pull request",
                "Closing…",
            ),
            "reopen" => (
                "Reopen this pull request?",
                "The pull request will return to the open state.".into(),
                "Reopen pull request",
                "Reopening…",
            ),
            "ready" => (
                "Mark as ready for review?",
                "Reviewers will see that this pull request is ready for feedback.".into(),
                "Ready for review",
                "Updating…",
            ),
            _ => (
                "Convert to draft?",
                "Reviewers will see that this pull request is not ready to merge.".into(),
                "Convert to draft",
                "Converting…",
            ),
        };
        let anchor = match action_name.as_str() {
            "ready" => self.pr_action_anchors[0].clone(),
            "draft" => self.pr_action_anchors[1].clone(),
            "close" => self.pr_action_anchors[2].clone(),
            "reopen" => self.pr_action_anchors[3].clone(),
            _ => self.action_anchor.clone(),
        };
        let weak = cx.entity().downgrade();
        popover("pr-view-confirmation", Anchor::Slot(anchor))
            .width(320.)
            .gap(5.)
            .padding(12.)
            .on_dismiss(move |_, cx| {
                let _ = weak.update(cx, |this, cx| {
                    if !this.acting {
                        this.confirm_action = None;
                        this.action_error = None;
                        cx.notify();
                    }
                });
            })
            .child(
                div()
                    .id("pr-view-confirmation-dialog")
                    .role(Role::Dialog)
                    .aria_label(title)
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .child(
                        div()
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(content(1.))
                            .child(title),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .line_height(px(17.))
                            .text_color(content(0.55))
                            .child(detail),
                    ),
            )
            .when_some(self.action_error.clone(), |d, text| {
                d.child(
                    div()
                        .mt(px(8.))
                        .text_size(px(11.))
                        .text_color(rgb(0xf87171))
                        .child(text),
                )
            })
            .child(
                div()
                    .mt(px(12.))
                    .flex()
                    .justify_end()
                    .gap(px(8.))
                    .child(
                        ui::action("pr-view-action-cancel", "Cancel")
                            .when(self.acting, |d| d.opacity(0.4))
                            .on_click(cx.listener(|this, _, _, cx| {
                                if !this.acting {
                                    this.confirm_action = None;
                                    this.action_error = None;
                                    cx.notify();
                                }
                            })),
                    )
                    .child(
                        ui::action(
                            "pr-view-action-confirm",
                            if self.acting { progress } else { label },
                        )
                        .font_weight(FontWeight::MEDIUM)
                        .bg(if action_name == "close" {
                            Hsla::from(rgb(0xf43f5e)).opacity(0.2)
                        } else if matches!(action_name.as_str(), "merge" | "squash" | "rebase") {
                            Hsla::from(rgb(0x10b981)).opacity(0.2)
                        } else {
                            content(1.)
                        })
                        .text_color(if action_name == "close" {
                            rgb(0xfda4af).into()
                        } else if matches!(action_name.as_str(), "merge" | "squash" | "rebase") {
                            rgb(0x6ee7b7).into()
                        } else {
                            shell_fill()
                        })
                        .when(self.acting, |d| d.opacity(0.6))
                        .on_click(cx.listener(|this, _, _, cx| this.run_action(cx))),
                    ),
            )
            .into_any_element()
    }
}

impl gpui::Render for WorkItemView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.focus_comment {
            self.focus_comment = false;
            window.focus(&self.comment.focus_handle(cx), cx);
        }
        let Some(item) = self.item.clone() else {
            let title = if self.repo.is_empty() {
                format!("#{}", self.number)
            } else {
                format!("{}#{}", self.repo, self.number)
            };
            let fallback_url = self.fallback_url();
            return div()
                .id("pr-view-empty")
                .track_focus(&self.focus)
                .size_full()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(12.))
                .px(px(24.))
                .child(ui::provider_mark(&self.provider))
                .child(
                    div()
                        .text_size(px(14.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(content(0.9))
                        .child(if self.loading_item {
                            format!("Loading {title}…")
                        } else {
                            format!("Could not load {title}")
                        }),
                )
                .when_some(self.load_error.clone(), |d, err| {
                    d.child(
                        div()
                            .max_w(px(420.))
                            .text_center()
                            .text_size(px(12.))
                            .line_height(px(18.))
                            .text_color(rgb(0xf87171))
                            .child(err),
                    )
                })
                .when(!self.loading_item, |d| {
                    d.child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                ui::icon_action("pr-view-retry", "Retry", "refresh")
                                    .border_1()
                                    .border_color(content(0.15))
                                    .on_click(
                                        cx.listener(|this, _, _, cx| this.load_item(true, cx)),
                                    ),
                            )
                            .when_some(fallback_url, |d, url| {
                                d.child(
                                    ui::icon_action(
                                        "pr-view-open-fallback",
                                        "Open on GitHub",
                                        "external-link",
                                    )
                                    .on_click(move |_, _, cx| cx.open_url(&url)),
                                )
                            }),
                    )
                })
                .into_any_element();
        };

        let is_pr = item.kind == "pr";
        let details = self.details.clone().unwrap_or_default();
        let assignees = item
            .assignees
            .iter()
            .filter(|person| {
                !person
                    .login
                    .trim()
                    .eq_ignore_ascii_case(details.author.trim())
            })
            .collect::<Vec<_>>();
        let base_ref = if details.base_ref_name.is_empty() {
            self.thread
                .as_ref()
                .map(|t| t.base_ref_name.as_str())
                .unwrap_or("")
        } else {
            &details.base_ref_name
        };
        let head_ref = if details.head_ref_name.is_empty() {
            self.thread
                .as_ref()
                .map(|t| t.head_ref_name.as_str())
                .unwrap_or("")
        } else {
            &details.head_ref_name
        };

        let header = div()
            .w_full()
            .flex_shrink_0()
            .border_b_1()
            .border_color(content(0.07))
            .child(
                div()
                    .w_full()
                    .px(px(12.))
                    .pt(px(16.))
                    .pb(px(if is_pr { 0. } else { 14. }))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .min_w_0()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .text_color(content(0.5))
                            .child(ui::provider_mark(&item.provider))
                            .child(if is_pr { "Pull request" } else { "Issue" })
                            .child(item.reference())
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(4.))
                                    .text_color(ui::status_color(&item))
                                    .child(
                                        icon(ui::status_icon(&item), 14.)
                                            .text_color(ui::status_color(&item)),
                                    )
                                    .child(item.status()),
                            )
                            .child(div().flex_1().min_w_0().truncate().child(item.repo.clone()))
                            .child(
                                icon_button("pr-view-refresh", "Refresh", "refresh")
                                    .size(px(24.))
                                    .when(self.loading_item || self.detail_loading, |d| {
                                        d.opacity(0.4)
                                    })
                                    .on_click(cx.listener(|this, _, _, cx| this.refresh(cx))),
                            ),
                    )
                    .child(
                        div()
                            .line_clamp(2)
                            .text_size(px(18.))
                            .line_height(px(23.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(content(1.))
                            .child(item.title.clone()),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .flex()
                            .flex_wrap()
                            .items_center()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .text_color(content(0.5))
                            .when(!details.author.is_empty(), |d| {
                                d.child(avatar::person(
                                    &item.provider,
                                    &details.author,
                                    &details.author_avatar_url,
                                    16.,
                                    window,
                                    cx,
                                ))
                            })
                            .when(!assignees.is_empty(), |d| {
                                d.child("·").children(assignees.iter().map(|person| {
                                    avatar::person(
                                        &item.provider,
                                        &person.login,
                                        &person.avatar_url,
                                        16.,
                                        window,
                                        cx,
                                    )
                                }))
                            })
                            .when(!item.created_at.is_empty(), |d| {
                                d.child("·").child(format!(
                                    "Created {}",
                                    ui::relative_time(&item.created_at)
                                ))
                            })
                            .when(!item.updated_at.is_empty(), |d| {
                                d.child("·").child(format!(
                                    "Updated {}",
                                    ui::relative_time(&item.updated_at)
                                ))
                            })
                            .when(!base_ref.is_empty() && !head_ref.is_empty(), |d| {
                                let branch = head_ref.to_owned();
                                d.child("·").child(
                                    div()
                                        .min_w_0()
                                        .flex()
                                        .items_center()
                                        .gap(px(4.))
                                        .child(icon("git-compare", 12.).text_color(content(0.5)))
                                        .child(
                                            div()
                                                .min_w_0()
                                                .truncate()
                                                .child(format!("{base_ref} ← {head_ref}")),
                                        )
                                        .child(
                                            icon_button(
                                                "pr-view-copy-branch",
                                                "Copy branch name",
                                                "response-copy",
                                            )
                                            .size(px(18.))
                                            .on_click(
                                                move |_, _, cx| {
                                                    cx.write_to_clipboard(
                                                        ClipboardItem::new_string(branch.clone()),
                                                    )
                                                },
                                            ),
                                        ),
                                )
                            })
                            .when(!details.review_decision.is_empty(), |d| {
                                d.child("·")
                                    .child(ui::review_label(&details.review_decision))
                            }),
                    )
                    .child(
                        div()
                            .pt(px(2.))
                            .flex()
                            .flex_wrap()
                            .items_center()
                            .gap(px(8.))
                            .when(is_pr && item.provider == "github", |d| {
                                d.child(self.pr_actions(&item, cx))
                            })
                            .child(self.copy_link_button(&item, cx))
                            .child(
                                ui::icon_action(
                                    "pr-view-open-external",
                                    &format!(
                                        "{} {}",
                                        if is_pr { "Review on" } else { "Open in" },
                                        model::provider_label(&item.provider)
                                    ),
                                    "external-link",
                                )
                                .when(item.url.is_empty(), |d| d.opacity(0.4))
                                .on_click({
                                    let url = item.url.clone();
                                    move |_, _, cx| {
                                        if !url.is_empty() {
                                            cx.open_url(&url);
                                        }
                                    }
                                }),
                            ),
                    )
                    .when(is_pr, |d| {
                        d.child(
                            div()
                                .id("pr-view-tabs")
                                .role(Role::TabList)
                                .aria_label("Pull request details")
                                .h(px(36.))
                                .flex()
                                .items_stretch()
                                .gap(px(16.))
                                .children(
                                    [
                                        (Tab::Summary, "Summary"),
                                        (Tab::Code, "Code"),
                                        (Tab::Checks, "Checks"),
                                    ]
                                    .into_iter()
                                    .filter(|(tab, _)| {
                                        *tab != Tab::Checks || item.provider == "github"
                                    })
                                    .map(|(tab, label)| {
                                        ui::plain_action(format!("pr-view-tab-{label}"), label)
                                            .role(Role::Tab)
                                            .h_full()
                                            .px_0()
                                            .rounded_none()
                                            .hover(|s| s.text_color(content(1.)))
                                            .when(self.tab == tab, |d| {
                                                d.border_b_2()
                                                    .border_color(content(1.))
                                                    .text_color(content(1.))
                                            })
                                            .when(tab == Tab::Checks, |d| {
                                                let failed = self
                                                    .checks
                                                    .as_ref()
                                                    .map(|checks| {
                                                        checks
                                                            .checks
                                                            .iter()
                                                            .filter(|check| {
                                                                ui::failed_check(&check.state)
                                                            })
                                                            .count()
                                                    })
                                                    .unwrap_or(0);
                                                d.when(failed > 0, |d| {
                                                    d.child(
                                                        icon("circle-x", 13.)
                                                            .text_color(rgb(0xf87171)),
                                                    )
                                                    .child(
                                                        div()
                                                            .text_color(rgb(0xf87171))
                                                            .child(failed.to_string()),
                                                    )
                                                })
                                            })
                                            .on_click(cx.listener(move |this, _, _, cx| {
                                                this.set_tab(tab, cx)
                                            }))
                                    }),
                                ),
                        )
                    }),
            );

        let body = match self.tab {
            Tab::Summary => self.summary_view(&item, window, cx),
            Tab::Code => self.diff_view(),
            Tab::Checks => self.checks_view(cx),
        };

        div()
            .id("pr-view")
            .track_focus(&self.focus)
            .relative()
            .size_full()
            .min_w_0()
            .min_h_0()
            .flex()
            .flex_col()
            .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    if this.confirm_action.is_some() && !this.acting {
                        this.confirm_action = None;
                        this.action_error = None;
                        cx.stop_propagation();
                        cx.notify();
                    } else if this.action_menu {
                        this.action_menu = false;
                        cx.stop_propagation();
                        cx.notify();
                    }
                }
            }))
            .child(header)
            .when_some(self.detail_error.clone(), |d, text| {
                d.child(ui::error(text))
            })
            .child(body)
            .when(self.action_menu, |d| d.child(self.action_menu_view(cx)))
            .when(self.confirm_action.is_some(), |d| {
                d.child(self.action_confirmation(cx))
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[gpui::test]
    fn work_item_view_renders_pr_fixture_tabs(cx: &mut gpui::TestAppContext) {
        let item = Item {
            provider: "github".into(),
            kind: "pr".into(),
            number: 42,
            title: "Add inline PR tabs".into(),
            url: "https://github.com/acme/mono/pull/42".into(),
            state: "OPEN".into(),
            repo: "acme/mono".into(),
            project_path: "/tmp/mono".into(),
            ..Default::default()
        };
        let details = Details {
            body: "Implements clicking #42 to open a PR tab.".into(),
            author: "bode".into(),
            base_ref_name: "main".into(),
            head_ref_name: "feat/pr-tabs".into(),
            review_decision: "APPROVED".into(),
            ..Default::default()
        };
        let thread = Thread {
            base_ref_name: "main".into(),
            head_ref_name: "feat/pr-tabs".into(),
            review_decision: "APPROVED".into(),
            ..Default::default()
        };
        let window = cx.update(|cx| {
            crate::input::bind(cx);
            cx.open_window(Default::default(), |_, cx| {
                cx.new(|cx| {
                    WorkItemView::from_fixture(
                        PathBuf::from("/tmp/mono"),
                        item,
                        details,
                        thread,
                        cx,
                    )
                })
            })
            .unwrap()
        });
        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.refresh().unwrap();
        window
            .update(visual, |view, _, _| {
                assert!(view.tab == Tab::Summary);
                assert_eq!(view.item.as_ref().unwrap().number, 42);
            })
            .unwrap();
    }
}
