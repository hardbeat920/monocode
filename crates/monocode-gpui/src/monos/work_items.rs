//! Pull requests and issues a Mono's chat links to, as tabs in its details
//! panel. Each Mono keeps its own, apart from the Changes review.
use super::panels::empty;
use super::*;
use crate::{
    inbox::OpenWorkItem,
    review::{ReviewEvent, ReviewPane, ReviewState, ReviewTab},
};

#[derive(Default)]
pub(super) struct WorkItems {
    panes: HashMap<String, (Entity<ReviewPane>, Subscription)>,
    /// The last link's lookup. Each waits for the one before it, so tabs open
    /// in the order their links were clicked.
    opening: Option<gpui::Task<()>>,
}
impl WorkItems {
    pub(super) fn pane(&self, mono: &str) -> Option<&Entity<ReviewPane>> {
        self.panes.get(mono).map(|(pane, _)| pane)
    }
    pub(super) fn remove(&mut self, mono: &str) {
        self.panes.remove(mono);
    }
}

impl Monos {
    /// Where a link in `mono`'s chat may point: its attached projects, or the
    /// open workspace's when it has none.
    pub(crate) fn work_item_projects(&self, mono: &str, workspace: String) -> Vec<String> {
        self.roster
            .get(mono)
            .map(|mono| mono.projects.clone())
            .filter(|projects| !projects.is_empty())
            .unwrap_or_else(|| vec![workspace])
    }
    /// Opens a linked pull request or issue beside the active Mono's chat. The
    /// page shows at once; its tab follows when the repository is known, so
    /// the same number in two repositories never shares a tab.
    pub(crate) fn open_work_item(
        &mut self,
        event: &OpenWorkItem,
        workspace: String,
        cx: &mut Context<Self>,
    ) {
        let Some(id) = self.current().map(|mono| mono.id.clone()) else {
            return;
        };
        self.panel_check = None;
        self.route = Some(Route::WorkItems);
        self.show_overview(cx);
        let projects = self.work_item_projects(&id, workspace);
        let OpenWorkItem {
            repo, kind, number, ..
        } = event.clone();
        let project = cx.background_executor().spawn(async move {
            monocode_core::inbox::work_item_project(&projects, repo.as_deref())
        });
        let previous = self.work_items.opening.take();
        self.work_items.opening = Some(cx.spawn(async move |this, cx| {
            let (cwd, repo) = project.await;
            if let Some(previous) = previous {
                previous.await;
            }
            let _ = this.update(cx, |this, cx| {
                let tab = ReviewTab::PullRequest {
                    cwd,
                    provider: "github".into(),
                    repo,
                    kind,
                    number,
                    title: None,
                };
                this.add_work_item(&id, tab, cx);
            });
        }));
        cx.notify();
    }
    /// Adds or focuses `tab` in `mono`'s own tabs. The page itself was shown
    /// by the click, so one the user has since left stays closed.
    fn add_work_item(&mut self, mono: &str, tab: ReviewTab, cx: &mut Context<Self>) {
        let ReviewTab::PullRequest { cwd, .. } = &tab else {
            return;
        };
        if self.roster.get(mono).is_none() {
            return;
        }
        let pane = match self.work_items.pane(mono) {
            Some(pane) => pane.clone(),
            None => {
                let git = cx.new(|cx| crate::git_status::ProjectGit::new(cwd.clone(), cx));
                let pane = cx.new(|cx| ReviewPane::new(git, ReviewState::default(), cx));
                let id = mono.to_owned();
                let events = cx.subscribe(&pane, move |this, _, event: &ReviewEvent, cx| {
                    this.work_item_event(&id, event, cx)
                });
                self.work_items
                    .panes
                    .insert(mono.to_owned(), (pane.clone(), events));
                pane
            }
        };
        pane.update(cx, |pane, cx| pane.open(tab, cx));
        cx.notify();
    }
    fn work_item_event(&mut self, mono: &str, event: &ReviewEvent, cx: &mut Context<Self>) {
        match event {
            ReviewEvent::Empty => {
                self.work_items.remove(mono);
                if self.active.as_deref() == Some(mono) && self.route == Some(Route::WorkItems) {
                    self.route = None;
                }
            }
            ReviewEvent::Comment(text) => {
                self.enqueue(mono, text.clone(), Vec::new(), false, cx);
            }
            ReviewEvent::StartSession { item, prompt } => {
                let owner = self.owner.clone();
                let (item, prompt) = (item.as_ref().clone(), prompt.clone());
                cx.defer(move |cx| {
                    let _ =
                        owner.update(cx, |owner, cx| owner.mono_start_session(item, prompt, cx));
                });
            }
            _ => {}
        }
        cx.notify();
    }
    /// Shows the selected tab in its project's workspace, leaving the Mono.
    /// Its tab stays here for when the Mono is opened again.
    fn open_work_item_in_workspace(&self, window: &Window, cx: &mut Context<Self>) {
        let Some(tab) = self
            .active
            .as_deref()
            .and_then(|id| self.work_items.pane(id))
            .and_then(|pane| {
                let state = &pane.read(cx).state;
                state.tabs.get(state.active).cloned()
            })
        else {
            return;
        };
        let owner = self.owner.clone();
        let handle = window.window_handle();
        let app: &mut App = cx;
        app.defer(move |cx| {
            let _ = handle.update(cx, |_, window, cx| {
                let _ = owner.update(cx, |owner, cx| owner.mono_open_work_item(tab, window, cx));
            });
        });
    }
    pub(super) fn work_items_page(&mut self, mono: &Mono, cx: &mut Context<Self>) -> AnyElement {
        let pane = self.work_items.pane(&mono.id).cloned();
        // A page sliding away after its last tab closed is empty, not loading.
        let loading = pane.is_none() && self.route == Some(Route::WorkItems);
        let header = self.page_header("Pull requests and issues", cx);
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(header.when(pane.is_some(), |header| {
                header.child(
                    icon_button("mono-open-work-item", "Open in workspace", "external-link")
                        .debug_selector(|| "mono-open-work-item".into())
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.open_work_item_in_workspace(window, cx)
                        })),
                )
            }))
            .when_some(pane, |d, pane| {
                d.child(div().flex_1().min_h_0().child(pane))
            })
            .when(loading, |d| d.child(empty("Loading…")))
            .into_any_element()
    }
}
