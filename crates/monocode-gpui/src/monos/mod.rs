//! Mono workspaces: one runtime per identity, shared by the rail, title tabs,
//! overview, settings and floating windows.
pub(crate) mod avatar;
pub(crate) mod cards;
mod changes;
mod color_picker;
mod dashboard;
mod files;
mod filters;
mod fleet;
mod floating;
mod host;
mod html;
mod memory_ui;
mod mobile;
mod notifications;
mod overview;
mod panel_stack;
mod panels;
pub(crate) mod rail_activity;
mod scheduler;
mod search;
#[cfg(all(target_os = "macos", not(test)))]
mod status;
#[cfg(test)]
mod tests;
mod work;
mod work_items;
use crate::{
    conversation::{Conversation, MonoSubmitted, SessionChanged},
    input::{self, Input},
    popover::{Anchor, AnchorSlot, Menu, MenuEvent, menu_popover, popover},
    runtime::{Database, locked},
    shell::Shell,
    theme::*,
};
use gpui::{
    AnyElement, App, Context, Entity, EventEmitter, Focusable, MouseButton, Role, SharedString,
    Subscription, WeakEntity, Window, div, prelude::*, px, rgb,
};
use monocode_core::{
    agent::{AccessMode, Settings},
    mono::{
        self, Message, Mono, Roster,
        files::AgentFiles,
        habits::{self, Habit},
    },
    provider::Kind,
    store::Session,
};
use panels::{OpenPicker, OverviewTab, PanelView, Route, SettingsSection};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    time::Duration,
};
pub(crate) struct Changed;
pub(crate) struct TabOpened(pub String);
pub(crate) struct ShowDetails(pub String);
pub(crate) use notifications::{NotificationChanged, NotificationFinished, NotificationPosted};
#[derive(Clone, PartialEq)]
pub(crate) struct OverviewChrome {
    active: Option<String>,
    tab: OverviewTab,
    routed: bool,
    counts: (usize, usize, usize, usize),
}
struct RunningHabit {
    mono: String,
    habit: String,
    view: Entity<Conversation>,
    started: u64,
    launched: u64,
    failure: Option<String>,
    waiting_since: Option<u64>,
    cards: Vec<serde_json::Value>,
    mailbox: Vec<String>,
}
pub(crate) struct Monos {
    #[cfg(all(target_os = "macos", not(test)))]
    status: Option<status::Status>,
    parent_window: Option<gpui::AnyWindowHandle>,
    owner: WeakEntity<Shell>,
    store: Database,
    root: PathBuf,
    /// Where imported photos are kept.
    photos: PathBuf,
    /// Monos whose photo is being chosen or saved.
    choosing_photos: HashSet<String>,
    prefs: crate::settings::Preferences,
    pub(crate) roster: Roster,
    pub(crate) active: Option<String>,
    chats: HashMap<String, Entity<Conversation>>,
    bridge: Option<mono::bridge::Server>,
    observations: Vec<Subscription>,
    _bridge_task: Option<gpui::Task<()>>,
    _clock: Option<gpui::Task<()>>,
    writes: Option<gpui::Task<()>>,
    loading_chats: HashSet<String>,
    work: work::Cache,
    pub(crate) error: Option<String>,
    notice_region: AnchorSlot,
    pub(crate) details: Entity<overview::Overview>,
    original_chrome: bool,
    overview_tab: OverviewTab,
    overview_previous: OverviewTab,
    /// When the Overview tab last appeared for a Mono, so its graph draws in.
    dashboard_shown: Option<(String, std::time::Instant)>,
    /// Each Mono's contributions as last loaded, and those loading now.
    contributions: HashMap<String, dashboard::Loaded>,
    contributions_loading: HashSet<String>,
    overview_reveal: Option<crate::project_tabs::TabReveal<OverviewTab>>,
    route: Option<Route>,
    /// Each Mono's details-panel tab and open page, restored when it is
    /// opened again.
    panel_views: HashMap<String, PanelView>,
    /// Drops a restored session page once it proves archived or deleted;
    /// explicit navigation cancels it.
    panel_check: Option<gpui::Task<()>>,
    settings: Option<SettingsSection>,
    settings_focus: gpui::FocusHandle,
    fields: HashMap<String, Entity<Input>>,
    memory_edit: Option<String>,
    memory_adding: bool,
    memory_pending: HashSet<String>,
    field_blurs: HashSet<gpui::EntityId>,
    file_versions: HashMap<String, (String, String)>,
    saving_files: HashSet<String>,
    file_load_revision: u64,
    files: Option<AgentFiles>,
    habits: Vec<Habit>,
    habit_ui: scheduler::HabitUi,
    picker: Option<OpenPicker>,
    settings_anchor: AnchorSlot,
    model_anchor: AnchorSlot,
    subsession_model_anchor: AnchorSlot,
    subsession_effort_anchor: AnchorSlot,
    projects_anchor: AnchorSlot,
    access_anchor: AnchorSlot,
    account_anchor: AnchorSlot,
    menu: Option<(String, Entity<Menu>, Vec<Subscription>)>,
    menu_anchor: Anchor,
    documents: HashMap<String, Entity<crate::transcript::TranscriptView>>,
    html_documents: HashMap<String, Entity<html::Html>>,
    /// Native visuals the Mono published in its chat, opened as documents.
    visual_documents: HashMap<String, Entity<crate::visuals::VisualView>>,
    project_changes: changes::ProjectChanges,
    review: Option<Entity<crate::review::ReviewPane>>,
    work_items: work_items::WorkItems,
    activity: Option<(String, Entity<crate::transcript::TranscriptView>)>,
    activity_turn: Option<usize>,
    rail_ids: Vec<String>,
    running: HashMap<i64, RunningHabit>,
    active_run: Option<i64>,
    completion_work: HashSet<(String, u64)>,
    /// The open background dialog, centred in the window it opened in.
    background: Option<(
        Entity<crate::project_settings::BackgroundDialog>,
        Subscription,
        gpui::Point<gpui::Pixels>,
    )>,
    backgrounds: HashMap<String, Entity<crate::project_background::ProjectBackground>>,
    drag: Option<(String, gpui::Point<gpui::Pixels>, Option<String>)>,
    rail_bounds: HashMap<String, AnchorSlot>,
    skip_click: bool,
    floating: Vec<gpui::AnyWindowHandle>,
    scheduling: bool,
    persisted_messages: HashSet<String>,
    failed_reports: HashSet<String>,
    inflight: HashMap<String, Message>,
    card_refresh: HashMap<String, u64>,
    session_filters: filters::Filters,
    session_filter_anchor: AnchorSlot,
    app_results: HashMap<(i64, String), (String, Result<serde_json::Value, String>)>,
    app_pending: HashSet<(i64, String)>,
    peer_turn_counts: HashMap<(String, u64), usize>,
    pending_chat_configs: HashMap<String, PendingChatConfig>,
    #[cfg(test)]
    pub(super) pause_dispatch: bool,
}

#[derive(Default)]
struct PendingChatConfig {
    harness: Option<String>,
    model: Option<String>,
    effort: Option<String>,
}
impl EventEmitter<Changed> for Monos {}
impl EventEmitter<TabOpened> for Monos {}
impl EventEmitter<ShowDetails> for Monos {}
impl Monos {
    pub(crate) fn resource_sessions(
        &self,
        cx: &App,
    ) -> Vec<(i64, crate::resource_pressure::SessionInfo)> {
        self.chats
            .values()
            .chain(self.running.values().map(|r| &r.view))
            .map(|v| {
                let s = &v.read(cx).summary;
                (
                    s.id,
                    crate::resource_pressure::SessionInfo {
                        title: s.title.clone().into(),
                        provider: s.provider.clone(),
                    },
                )
            })
            .collect()
    }
    pub(crate) fn stop_session(&mut self, id: i64, cx: &mut Context<Self>) {
        if let Some(view) = self
            .chats
            .values()
            .chain(self.running.values().map(|r| &r.view))
            .find(|v| v.read(cx).summary.id == id)
        {
            view.update(cx, |v, cx| v.stop_if_busy(cx));
        }
    }
    pub(crate) fn bind_window(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.parent_window = Some(window.window_handle());
        self.sync_status(cx);
    }
    fn sync_status(&mut self, _cx: &mut Context<Self>) {
        #[cfg(all(target_os = "macos", not(test)))]
        {
            if !self.prefs.mono_menu_bar_icon {
                self.status = None;
                return;
            }
            if self.status.is_none() {
                self.status = status::Status::new();
            }
            let entity = _cx.weak_entity();
            let app = std::cell::RefCell::new(_cx.to_async());
            let run = std::rc::Rc::new(move |id: &str| {
                let _ = entity.update(&mut *app.borrow_mut(), |this, cx| {
                    if id == "quit" {
                        cx.quit();
                    } else if id == "composer" {
                        // The composer is its own panel: the workspace window
                        // stays where it is, as in the Tauri menu.
                        if let Some(handle) = this.parent_window {
                            let owner = this.owner.clone();
                            let app: &mut App = cx;
                            app.defer(move |cx| {
                                let _ = handle.update(cx, |_, window, cx| {
                                    let _ =
                                        owner.update(cx, |o, cx| o.mono_quick_compose(window, cx));
                                });
                            });
                        }
                    } else if this.roster.get(id).is_some() {
                        // Only the floating chat opens; the workspace keeps
                        // whichever Mono or session it was showing.
                        this.open_floating(id.into(), cx);
                    }
                });
            });
            let monos = self
                .roster
                .monos
                .iter()
                .map(|m| (m.id.clone(), m.label()))
                .collect::<Vec<_>>();
            if let Some(status) = &mut self.status {
                status.update(&monos, run);
            }
        }
    }
    pub(crate) fn hide_html(&self, cx: &App) {
        for view in self.html_documents.values() {
            view.read(cx).hide();
        }
    }
    pub(crate) fn sidebar_preferences(
        &mut self,
        id: &str,
        show: bool,
        folders: bool,
        cx: &mut Context<Self>,
    ) {
        if let Some(m) = self.roster.get_mut(id) {
            m.show_started_sessions_in_sidebar = show;
            m.use_sidebar_folders = folders;
        }
        let sessions = self
            .roster
            .get(id)
            .map(|m| m.launches.iter().map(|l| l.session_id).collect::<Vec<_>>())
            .unwrap_or_default();
        for session in sessions {
            self.group_launch(id, session, cx);
        }
        self.configure_chat(id, cx);
        self.save(cx);
    }
    pub(crate) fn new(
        store: Database,
        owner: WeakEntity<Shell>,
        prefs: crate::settings::Preferences,
        active: Option<String>,
        notice_region: AnchorSlot,
        cx: &mut Context<Self>,
    ) -> Self {
        let (roster, root, roster_error) = match locked(&store) {
            Ok(db) => match Roster::load(&db) {
                Ok(roster) => (roster, mono::root(&db), None),
                Err(error) => (Roster::default(), mono::root(&db), Some(error)),
            },
            Err(error) => (
                Roster::default(),
                std::env::temp_dir().join(mono::new_id()),
                Some(error),
            ),
        };
        let (bridge, rx) = if cx.is_test() {
            (None, None)
        } else {
            match mono::bridge::Server::start() {
                Ok((server, rx)) => (Some(server), Some(rx)),
                Err(_) => (None, None),
            }
        };
        let persisted_messages = roster
            .monos
            .iter()
            .flat_map(|m| m.outbox.iter().map(|q| q.id.clone()))
            .collect();
        let session_filters = locked(&store)
            .ok()
            .and_then(|s| s.setting("mono-session-filters").ok().flatten())
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let manager = cx.entity();
        let details = cx.new(|cx| overview::Overview::new(manager, cx));
        let mut this = Self {
            #[cfg(all(target_os = "macos", not(test)))]
            status: None,
            parent_window: None,
            owner,
            store,
            root,
            photos: crate::data_dir().join("mono-images"),
            choosing_photos: HashSet::new(),
            prefs,
            roster,
            active: None,
            chats: HashMap::new(),
            bridge,
            observations: Vec::new(),
            _bridge_task: None,
            _clock: None,
            writes: None,
            loading_chats: HashSet::new(),
            work: work::Cache::default(),
            error: roster_error,
            notice_region,
            details,
            original_chrome: false,
            overview_tab: OverviewTab::Overview,
            overview_previous: OverviewTab::Overview,
            dashboard_shown: None,
            contributions: HashMap::new(),
            contributions_loading: HashSet::new(),
            overview_reveal: None,
            route: None,
            panel_views: HashMap::new(),
            panel_check: None,
            settings: None,
            settings_focus: cx.focus_handle(),
            fields: HashMap::new(),
            memory_edit: None,
            memory_adding: false,
            memory_pending: HashSet::new(),
            field_blurs: HashSet::new(),
            file_versions: HashMap::new(),
            saving_files: HashSet::new(),
            file_load_revision: 0,
            files: None,
            habits: Vec::new(),
            habit_ui: scheduler::HabitUi::default(),
            picker: None,
            settings_anchor: AnchorSlot::default(),
            model_anchor: AnchorSlot::default(),
            subsession_model_anchor: AnchorSlot::default(),
            subsession_effort_anchor: AnchorSlot::default(),
            projects_anchor: AnchorSlot::default(),
            access_anchor: AnchorSlot::default(),
            account_anchor: AnchorSlot::default(),
            menu: None,
            menu_anchor: Anchor::Point(gpui::Point::default()),
            documents: HashMap::new(),
            html_documents: HashMap::new(),
            visual_documents: HashMap::new(),
            project_changes: Default::default(),
            review: None,
            work_items: Default::default(),
            activity: None,
            activity_turn: None,
            rail_ids: Vec::new(),
            running: HashMap::new(),
            active_run: None,
            completion_work: HashSet::new(),
            background: None,
            backgrounds: HashMap::new(),
            drag: None,
            rail_bounds: HashMap::new(),
            skip_click: false,
            floating: Vec::new(),
            scheduling: false,
            persisted_messages,
            failed_reports: HashSet::new(),
            inflight: HashMap::new(),
            card_refresh: HashMap::new(),
            session_filters,
            session_filter_anchor: AnchorSlot::default(),
            app_results: HashMap::new(),
            app_pending: HashSet::new(),
            peer_turn_counts: HashMap::new(),
            pending_chat_configs: HashMap::new(),
            #[cfg(test)]
            pause_dispatch: false,
        };
        if let Some(rx) = rx {
            this._bridge_task = Some(cx.spawn(async move |this, cx| {
                while let Ok(call) = rx.recv().await {
                    if this
                        .update_in(cx, |this, window, cx| this.app_call(call, window, cx))
                        .is_err()
                    {
                        break;
                    }
                }
            }));
        }
        this._clock = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_secs(10))
                    .await;
                if this
                    .update_in(cx, |this, window, cx| this.tick(window, cx))
                    .is_err()
                {
                    break;
                }
            }
        }));
        if this.prefs.monos
            && let Some(id) = active.filter(|id| this.roster.get(id).is_some())
        {
            this.active = Some(id.clone());
            this.ensure_chat(&id, cx);
            this.reload_files(&id, cx);
        }
        this
    }
    pub(crate) fn is_mono_session(&self, id: i64) -> bool {
        self.roster.hidden_sessions.contains(&id)
            || self.roster.of_session(id).is_some()
            || self
                .roster
                .monos
                .iter()
                .any(|m| m.habit_sessions.contains(&id))
    }
    pub(crate) fn hidden_session(&self, id: i64) -> bool {
        self.is_mono_session(id)
            || self.roster.monos.iter().any(|m| {
                !m.show_started_sessions_in_sidebar && m.launches.iter().any(|l| l.session_id == id)
            })
    }
    pub(crate) fn set_preferences(
        &mut self,
        prefs: crate::settings::Preferences,
        cx: &mut Context<Self>,
    ) {
        let was = self.prefs.monos;
        self.prefs = prefs;
        if was && !self.prefs.monos {
            self.active = None;
        }
        cx.notify();
    }
    pub(crate) fn set_original_chrome(&mut self, original: bool, cx: &mut Context<Self>) {
        if self.original_chrome == original {
            return;
        }
        self.original_chrome = original;
        self.details
            .update(cx, |view, cx| view.set_original_chrome(original, cx));
        cx.notify();
    }
    /// The session the details panel shows as a page, if any.
    pub(crate) fn routed_session(&self) -> Option<i64> {
        match self.route {
            Some(Route::Session(id)) => Some(id),
            _ => None,
        }
    }
    pub(crate) fn overview_chrome(&self) -> OverviewChrome {
        let counts = self.current().map_or((0, 0, 0, 0), |mono| {
            (
                mono.launches.len(),
                mono.documents.len(),
                self.habits.len(),
                self.project_changes.count(&mono.id),
            )
        });
        OverviewChrome {
            active: self.active.clone(),
            tab: self.overview_tab,
            routed: self.route.is_some(),
            counts,
        }
    }
    fn show_overview(&self, cx: &mut Context<Self>) {
        if let Some(id) = self.active.clone() {
            cx.emit(ShowDetails(id));
        }
    }
    /// TitleBar.tsx's MonoTitle, used by the original full-width Mono view.
    pub(crate) fn original_title(&self, inset: f32, cx: &App) -> AnyElement {
        let Some(mono) = self.current() else {
            return div().flex_1().min_w_0().into_any_element();
        };
        let state = self
            .chats
            .get(&mono.id)
            .map(|chat| chat.read(cx).mono_status(cx))
            .unwrap_or("idle");
        let status = match state {
            "working" => "Working",
            "waiting" => "Waiting",
            "needs-you" => "Needs you",
            _ => "Idle",
        };
        let amber = crate::card_surface::amber_ink();
        div()
            .id("original-mono-title")
            .debug_selector(|| "original-mono-title".into())
            .flex_1()
            .min_w_0()
            .h_full()
            .pl(px(inset))
            .pr_4()
            .flex()
            .items_center()
            .gap_2()
            .child(avatar::mono_avatar(mono, state, 16., state == "idle"))
            .child(
                div()
                    .debug_selector(|| "original-mono-name".into())
                    .min_w_0()
                    .truncate()
                    .text_size(px(13.))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .text_color(content(1.))
                    .child(mono.label()),
            )
            .child(
                div()
                    .debug_selector(|| "original-mono-status".into())
                    .flex_shrink_0()
                    .text_size(px(12.))
                    .font_weight(if state == "waiting" {
                        gpui::FontWeight::MEDIUM
                    } else {
                        gpui::FontWeight::NORMAL
                    })
                    .when(state == "waiting", |d| {
                        d.px(px(7.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(amber.opacity(0.14))
                    })
                    .text_color(if state == "needs-you" {
                        accent_color()
                    } else if state == "waiting" {
                        amber
                    } else {
                        content(0.45)
                    })
                    .child(status),
            )
            .into_any_element()
    }
    pub(crate) fn open_current_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.active.clone() else {
            return;
        };
        self.settings = Some(SettingsSection::General);
        window.focus(&self.settings_focus, cx);
        self.reload_files(&id, cx);
        cx.notify();
    }
    pub(crate) fn current(&self) -> Option<&Mono> {
        self.active.as_deref().and_then(|id| self.roster.get(id))
    }
    pub(crate) fn chat(&self) -> Option<Entity<Conversation>> {
        self.active
            .as_ref()
            .and_then(|id| self.chats.get(id))
            .cloned()
    }
    /// A Mono's chat when it is open, without opening it.
    pub(crate) fn open_chat(&self, id: &str) -> Option<Entity<Conversation>> {
        self.chats.get(id).cloned()
    }
    /// A Mono's chat for a paired phone, opening it in the background when
    /// it is not open yet.
    pub(crate) fn mobile_chat(
        &mut self,
        id: &str,
        cx: &mut Context<Self>,
    ) -> Option<Entity<Conversation>> {
        self.pane_chat(id, cx)
    }
    /// A Mono's chat for a split pane, loading it when it is not open yet.
    pub(crate) fn pane_chat(
        &mut self,
        id: &str,
        cx: &mut Context<Self>,
    ) -> Option<Entity<Conversation>> {
        self.ensure_chat(id, cx);
        self.chats.get(id).cloned()
    }
    /// A phone's message to a Mono, queued as one typed in its chat.
    pub(crate) fn mobile_send(
        &mut self,
        id: &str,
        text: String,
        attachments: Vec<String>,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        if self.roster.get(id).is_none() {
            return Err("Mono is no longer available".into());
        }
        self.ensure_chat(id, cx);
        self.enqueue(id, text, attachments, false, cx);
        Ok(())
    }
    pub(crate) fn account_changed(
        &mut self,
        kind: Kind,
        id: &str,
        removed: bool,
        cx: &mut Context<Self>,
    ) {
        for view in self.chats.values() {
            if view.read(cx).summary.provider == kind.id()
                && view.read(cx).settings.account.id == id
            {
                view.update(cx, |view, cx| {
                    if removed {
                        view.account_unavailable(cx)
                    } else {
                        view.account_authenticated(cx)
                    }
                });
            }
        }
    }
    pub(crate) fn apply_account(
        &mut self,
        mono_id: &str,
        kind: Kind,
        profile: monocode_core::accounts::Profile,
        allow_messaged: bool,
        cx: &mut Context<Self>,
    ) {
        let Some(view) = self.chats.get(mono_id).cloned() else {
            return;
        };
        let current = view.read(cx);
        if current.summary.provider != kind.id()
            || current.is_remote()
            || current.busy
            || current.needs_history_restore()
            || current.settings.account.id == profile.id
        {
            return;
        }
        if !current.summary.has_messages && current.account_recovery_limit(cx).is_none() {
            view.update(cx, |view, cx| view.set_blank_account(profile, cx));
        } else if allow_messaged {
            view.update(cx, |view, cx| view.switch_account(profile, cx));
        }
    }
    pub(crate) fn apply_global_account(
        &mut self,
        kind: Kind,
        profile: monocode_core::accounts::Profile,
        book: &monocode_core::accounts::Book,
        cx: &mut Context<Self>,
    ) {
        let ids: Vec<String> = self
            .chats
            .keys()
            .filter(|mono_id| book.mono_override(kind, mono_id).is_none())
            .cloned()
            .collect();
        for mono_id in ids {
            self.apply_account(&mono_id, kind, profile.clone(), false, cx);
        }
    }
    fn changed(&mut self, cx: &mut Context<Self>) {
        self.sync_status(cx);
        cx.emit(Changed);
        cx.notify();
    }
    fn save(&mut self, cx: &mut Context<Self>) {
        let roster = self.roster.clone();
        let store = self.store.clone();
        let queued = roster
            .monos
            .iter()
            .map(|m| {
                (
                    m.id.clone(),
                    m.outbox.iter().map(|q| q.id.clone()).collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>();
        let previous = self.writes.take();
        self.writes = Some(cx.spawn(async move |this, cx| {
            if let Some(previous) = previous {
                previous.await;
            }
            let work = cx.background_executor().spawn(async move {
                let db = locked(&store)?;
                roster.save(&db)
            });
            let result = work.await;
            let _ = this.update(cx, |this, cx| match result {
                Err(error) => {
                    this.error = Some(error);
                    cx.notify();
                }
                Ok(()) => {
                    for (id, messages) in queued {
                        this.persisted_messages.extend(messages);
                        this.dispatch(&id, cx);
                    }
                }
            });
        }));
        self.changed(cx);
    }
    fn ensure_chat(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.chats.contains_key(id) || !self.loading_chats.insert(id.into()) {
            return;
        }
        let Some(mono) = self.roster.get(id).cloned() else {
            return;
        };
        let store = self.store.clone();
        let prefs = self.prefs.clone();
        let cfg = self.pending_chat_configs.remove(id).unwrap_or_default();
        let provider = cfg
            .harness
            .as_deref()
            .and_then(Kind::parse)
            .or_else(|| prefs.default_provider.as_deref().and_then(Kind::parse))
            .unwrap_or(Kind::Codex);
        let account = crate::accounts::get(cx)
            .map(|center| center.read(cx).selected_for_mono(provider, id))
            .unwrap_or_default();
        let id = id.to_string();
        let work = cx.background_executor().spawn(async move {
            let db = locked(&store)?;
            if let Some(missing) = &mono.unavailable_session {
                return Err(format!("This Mono's saved conversation ({missing}) is unavailable. Its identity and history have been preserved."));
            }
            if let Some(session) = mono.session_id {
                let summary = db.mono_session(session)?
                    .ok_or("This Mono's saved conversation is unavailable. Reset its conversation explicitly to start a new one.")?;
                let delivered = mono
                    .outbox
                    .iter()
                    .filter(|q| {
                        db.setting(&format!("mono-delivered:{}:{}", summary.id, q.id))
                            .ok()
                            .flatten()
                            .is_some()
                    })
                    .map(|q| q.id.clone())
                    .collect::<Vec<_>>();
                return Ok::<_, String>((summary, None, delivered));
            }
            let home = std::env::var("HOME")
                .or_else(|_| std::env::var("USERPROFILE"))
                .unwrap_or_else(|_| ".".into());
            let mut summary = db.create(provider.id(), &home)?;
            summary.title = mono.label();
            db.title(summary.id, &summary.title)?;
            // A Mono's chat is conversation: it answers quickly at low effort
            // and hands heavy work to background sessions. Only new chats get
            // this; existing Monos keep whatever effort they already have.
            let settings = Settings {
                account,
                access: AccessMode::Auto,
                model: cfg
                    .model
                    .or_else(|| prefs.default_models.get(provider.id()).cloned()),
                effort: cfg.effort.or_else(|| Some("low".into())),
                ..Default::default()
            };
            db.configure_agent(summary.id, provider.id(), &settings)?;
            Ok((summary, Some(settings), Vec::new()))
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.loading_chats.remove(&id);
                let (summary, settings, delivered) = match result {
                    Ok(value) => value,
                    Err(e) => {
                        this.error = Some(e);
                        this.changed(cx);
                        return;
                    }
                };
                if !this.roster.hidden_sessions.contains(&summary.id) {
                    this.roster.hidden_sessions.push(summary.id);
                }
                let Some(mono) = this.roster.get_mut(&id) else {
                    return;
                };
                mono.session_id = Some(summary.id);
                mono.outbox.retain(|q| !delivered.contains(&q.id));
                let mono = mono.clone();
                let view = cx.new(|cx| Conversation::new(summary, this.store.clone(), cx));
                let root = this.root.clone();
                let env = this
                    .bridge
                    .as_ref()
                    .map(|b| b.environment(view.read(cx).summary.id))
                    .unwrap_or_default();
                view.update(cx, |view, cx| {
                    view.configure_mono(mono, root, env, cx);
                    if let Some(settings) = settings {
                        let config = view.settings.mono.take();
                        let env = std::mem::take(&mut view.settings.environment);
                        view.install_transfer(settings, None, cx);
                        view.settings.mono = config;
                        view.settings.environment = env;
                    }
                    view.load(cx);
                });
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &view,
                    move |this, _, event: &MonoSubmitted, cx| {
                        this.enqueue(
                            &source,
                            event.text.clone(),
                            event
                                .attachments
                                .iter()
                                .map(|p| p.to_string_lossy().to_string())
                                .collect(),
                            false,
                            cx,
                        )
                    },
                ));
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &view,
                    move |this, _, _: &SessionChanged, cx| {
                        this.chat_changed(&source, cx);
                    },
                ));
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &view,
                    move |this, _, _: &crate::conversation::UsageResumed, cx| {
                        let empty = this.roster.get(&source).is_none_or(|m| m.outbox.is_empty());
                        if empty {
                            this.enqueue(
                                &source,
                                "Continue from where you left off.".into(),
                                Vec::new(),
                                false,
                                cx,
                            );
                        } else {
                            if let Some(mono) = this.roster.get_mut(&source) {
                                for message in &mut mono.outbox {
                                    message.error = None;
                                }
                            }
                            this.save(cx);
                            this.configure_chat(&source, cx);
                        }
                    },
                ));
                let source = id.clone();
                this.observations
                    .push(cx.observe(&view, move |this, _, cx| {
                        if this.active.as_ref() == Some(&source) {
                            cx.notify();
                        }
                        this.dispatch(&source, cx);
                    }));
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &view,
                    move |this, _, event: &crate::conversation::MonoQueueChanged, cx| {
                        this.queue_changed(&source, &event.id, event.remove, cx)
                    },
                ));
                let transcript = view.read(cx).transcript.clone();
                if let Some(appearances) = this
                    .owner
                    .upgrade()
                    .map(|owner| owner.read(cx).workspace.project_appearance.clone())
                {
                    transcript.update(cx, |t, cx| t.set_project_appearances(appearances, cx));
                }
                let target = view.clone();
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &transcript,
                    move |this, _, event: &crate::transcript::MonoResponseAction, cx| match event {
                        crate::transcript::MonoResponseAction::Queue { id, remove } => {
                            this.queue_changed(&source, id, *remove, cx)
                        }
                        crate::transcript::MonoResponseAction::Activity(turn) => {
                            this.activity_turn = Some(*turn);
                            this.show_overview(cx);
                            this.route = None;
                            this.overview_tab = OverviewTab::Activity;
                            cx.notify();
                        }
                        crate::transcript::MonoResponseAction::Quote { text, window } => {
                            let target = target.clone();
                            let text = text.clone();
                            let handle = *window;
                            let app: &mut App = cx;
                            app.defer(move |cx| {
                                let _ = handle.update(cx, |_, window, cx| {
                                    target.update(cx, |v, cx| v.mono_quote(&text, window, cx))
                                });
                            });
                        }
                    },
                ));
                let source = id.clone();
                this.observations.push(cx.subscribe(
                    &transcript,
                    move |this, _, event: &cards::CardAction, cx| {
                        this.card_action(&source, &event.0, cx)
                    },
                ));
                this.chats.insert(id.clone(), view);
                if let Some(handle) = this.parent_window {
                    let owner = cx.weak_entity();
                    let id = id.clone();
                    cx.defer(move |cx| {
                        let _ = handle.update(cx, |_, window, cx| {
                            let _ = owner.update(cx, |this, cx| {
                                if this.active.as_deref() == Some(&id)
                                    && this.settings_focus.is_focused(window)
                                {
                                    this.focus_active(window, cx);
                                }
                            });
                        });
                    });
                }
                this.save(cx);
                this.dispatch(&id, cx);
            });
        })
        .detach();
    }
    /// Retry clears a queued message's error; discard drops it.
    fn queue_changed(&mut self, source: &str, id: &str, remove: bool, cx: &mut Context<Self>) {
        if let Some(mono) = self.roster.get_mut(source) {
            if remove {
                mono.outbox.retain(|m| m.id != id);
            } else if let Some(message) = mono.outbox.iter_mut().find(|m| m.id == id) {
                message.error = None;
            }
        }
        self.save(cx);
        self.configure_chat(source, cx);
    }
    fn configure_chat(&mut self, id: &str, cx: &mut Context<Self>) {
        self.refresh_work(id, cx);
        if let Some(mono) = self.roster.get(id) {
            // The shell may be mid-update when this runs; reach it afterwards.
            let launches = mono.launches.iter().map(|l| l.session_id).collect();
            let owner = self.owner.clone();
            cx.defer(move |cx| {
                let _ = owner.update(cx, |shell, cx| shell.mono_track_sessions(launches, cx));
            });
        }
        if let (Some(mono), Some(view)) =
            (self.roster.get(id).cloned(), self.chats.get(id).cloned())
        {
            let env = self
                .bridge
                .as_ref()
                .map(|b| b.environment(view.read(cx).summary.id))
                .unwrap_or_default();
            let root = self.root.clone();
            view.update(cx, |view, cx| view.configure_mono(mono, root, env, cx));
        }
    }
    fn enqueue(
        &mut self,
        id: &str,
        text: String,
        attachments: Vec<String>,
        internal: bool,
        cx: &mut Context<Self>,
    ) {
        self.enqueue_for_card(id, text, attachments, internal, None, cx);
    }
    pub(super) fn enqueue_for_card(
        &mut self,
        id: &str,
        text: String,
        attachments: Vec<String>,
        internal: bool,
        source_card_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if let Some(mono) = self.roster.get_mut(id) {
            mono.outbox.push(Message {
                id: mono::new_id(),
                text,
                sent_at: Some(monocode_core::time::now_ms()),
                internal,
                error: None,
                attachments,
                source_card_id,
                ..Default::default()
            });
            self.save(cx);
            self.configure_chat(id, cx);
            self.dispatch(id, cx);
        }
    }
    fn dispatch(&mut self, id: &str, cx: &mut Context<Self>) {
        let delivered = self
            .chats
            .get(id)
            .map(|v| v.read(cx).mono_delivered().clone())
            .unwrap_or_default();
        let failures = self
            .chats
            .get(id)
            .cloned()
            .map(|view| view.update(cx, |view, _| view.mono_take_failures()))
            .unwrap_or_default();
        let mut changed = false;
        if let Some(mono) = self.roster.get_mut(id) {
            let before = mono.outbox.len();
            mono.outbox
                .retain(|message| !delivered.contains(&message.id));
            changed = before != mono.outbox.len();
            for (id, error) in failures {
                if let Some(message) = mono.outbox.iter_mut().find(|m| m.id == id) {
                    message.error = Some(error);
                    changed = true;
                }
            }
        }
        if changed {
            self.save(cx);
            self.configure_chat(id, cx);
        }

        if let Some(view) = self
            .chats
            .get(id)
            .cloned()
            .filter(|v| !self.failed_reports.contains(id) && v.read(cx).ready_for_external(cx))
        {
            let reports = self
                .roster
                .get_mut(id)
                .map(|m| std::mem::take(&mut m.pending_reports))
                .unwrap_or_default();
            if !reports.is_empty() {
                let mut failed = Vec::new();
                let mut posted_card = false;
                for report in reports {
                    if self.failed_reports.contains(id) {
                        failed.push(report);
                        continue;
                    }
                    let (role, text) = report
                        .strip_prefix("mono-card:")
                        .map(|s| ("mono-card", s.to_string()))
                        .unwrap_or_else(|| ("assistant", report.clone()));
                    let body = (role == "assistant").then(|| {
                        text.strip_prefix("**Habit report**")
                            .unwrap_or(&text)
                            .trim()
                            .to_owned()
                    });
                    if let Err(error) = view.update(cx, |v, cx| v.mono_post(role, text, cx)) {
                        self.error = Some(error);
                        self.failed_reports.insert(id.into());
                        failed.push(report);
                    } else if let Some(body) = body {
                        let session = view.read(cx).summary.id;
                        cx.emit(NotificationPosted { session, body });
                    } else if role == "mono-card" {
                        posted_card = true;
                    }
                }
                if let Some(mono) = self.roster.get_mut(id) {
                    mono.pending_reports.extend(failed);
                }
                self.save(cx);
                if posted_card {
                    self.refresh_cards_for(id, cx);
                }
            }
        }
        #[cfg(test)]
        if self.pause_dispatch {
            return;
        }
        let Some(view) = self.chats.get(id).cloned() else {
            return;
        };
        let busy = view.read(cx).busy;
        let Some(message) = self
            .roster
            .get(id)
            .and_then(|m| m.outbox.iter().find(|message| !busy || !message.internal))
            .cloned()
            .filter(|m| m.error.is_none() && self.persisted_messages.contains(&m.id))
        else {
            return;
        };
        if view.update(cx, |v, cx| v.mono_dispatch(&message, cx)) && !busy {
            self.inflight.insert(id.into(), message);
        }
    }
    fn chat_changed(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get(id) else {
            return;
        };
        let view = view.read(cx);
        let row_count = view.mono_rows(cx).len();
        let finished = !view.busy;
        let completion =
            (finished && self.inflight.contains_key(id)).then(|| NotificationFinished {
                summary: view.summary.clone(),
                body: view.notification_reply_body(cx),
                habit: false,
                was_cancelled: view.notification_was_cancelled(),
            });
        cx.emit(NotificationChanged);
        if let Some(completion) = completion {
            cx.emit(completion);
        }
        if self.active.as_deref() == Some(id)
            && let Some(mono) = self.roster.get_mut(id)
        {
            mono.seen_rows = row_count;
        }
        if finished {
            if let Some(mut sent) = self.inflight.remove(id) {
                let peer_request_id = sent.peer_request_id.clone();
                let (ok, status) = self.chats[id].read(cx).mono_outcome(cx);
                if !ok && !status.starts_with("Stopped") {
                    if let Some(mono) = self.roster.get_mut(id) {
                        if let Some(queued) = mono.outbox.iter_mut().find(|m| m.id == sent.id) {
                            queued.error = Some(status.clone());
                        } else {
                            sent.id = mono::new_id();
                            sent.error = Some(status.clone());
                            mono.outbox.insert(0, sent);
                        }
                    }
                    self.save(cx);
                    self.configure_chat(id, cx);
                }
                if let Some(req_id) = peer_request_id {
                    let reply = if ok {
                        monocode_core::response::turn_reply(
                            self.chats[id].read(cx).mono_sent_rows(cx),
                            fleet::MAX_PEER_REPLY,
                        )
                    } else {
                        status
                    };
                    self.settle_peer_request(id, &req_id, ok, reply, cx);
                }
            }
            self.check_completions(cx);
            self.reload_files(id, cx);
        }
        self.dispatch(id, cx);
        self.changed(cx);
    }
    pub(crate) fn open(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.prefs.monos || self.roster.get(id).is_none() {
            return;
        }
        self.make_active(id, cx);
        self.ensure_chat(id, cx);
        cx.emit(TabOpened(id.into()));
        self.focus_active(window, cx);
        if let Some(view) = self.chats.get(id) {
            let count = view.read(cx).mono_rows(cx).len();
            if let Some(mono) = self.roster.get_mut(id) {
                mono.seen_rows = count;
            }
        }
        self.save(cx);
    }
    /// Makes `id` the active Mono: on a switch, saves the previous Mono's
    /// state, restores `id`'s panel view, and drops the previous Mono's files
    /// and habits so nothing acts on them while `id`'s reload.
    pub(super) fn make_active(&mut self, id: &str, cx: &mut Context<Self>) {
        let switched = self.active.as_deref() != Some(id);
        if switched {
            self.save_open_file(cx);
            self.pause_changes(cx);
            self.remember_panel_view();
            self.restore_panel_view(id, cx);
            self.details.update(cx, |details, cx| details.reset(cx));
            self.fields.retain(|k, _| k.starts_with("file:"));
            self.files = None;
            self.habits.clear();
            self.activity_turn = None;
            self.memory_adding = false;
            self.memory_edit = None;
            self.settings = None;
        }
        self.active = Some(id.into());
        // A refresh may have evicted a restored document's body meanwhile.
        if switched
            && let Some(Route::Document(document)) = self.route.clone()
            && !self.work.documents.contains_key(&document)
        {
            self.open_document(&document, cx);
        }
        self.reload_files(id, cx);
    }
    pub(crate) fn focus_active(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self.settings.is_none()
            && let Some(chat) = self.chat()
        {
            window.focus(&chat.read(cx).input.focus_handle(cx), cx);
        } else {
            window.focus(&self.settings_focus, cx);
        }
    }
    pub(crate) fn close(&mut self, cx: &mut Context<Self>) {
        self.save_open_file(cx);
        self.pause_changes(cx);
        self.hide_html(cx);
        self.remember_panel_view();
        if self.active.take().is_some() {
            self.details.update(cx, |details, cx| details.reset(cx));
            self.settings = None;
            self.picker = None;
            self.save(cx);
        }
    }
    pub(crate) fn dismiss_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.picker.take().is_some() || self.menu.take().is_some() {
            cx.notify();
            return true;
        }
        if self.settings.take().is_none() {
            return false;
        }
        self.save_open_file(cx);
        if let Some(chat) = self.chat() {
            window.focus(&chat.read(cx).input.focus_handle(cx), cx);
        }
        cx.notify();
        true
    }
    pub(crate) fn create(
        &mut self,
        projects: Vec<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let id = self.roster.create(projects).id.clone();
        self.save(cx);
        self.open(&id, window, cx);
        self.settings = Some(SettingsSection::General);
        window.focus(&self.settings_focus, cx);
        self.changed(cx);
    }
    fn reload_files(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.active.as_deref() != Some(id) {
            return;
        }
        self.file_load_revision += 1;
        let revision = self.file_load_revision;
        let Some(mono) = self.roster.get(id).cloned() else {
            return;
        };
        let root = self.root.clone();
        let id = id.to_string();
        let work = cx.background_executor().spawn(async move {
            Ok::<_, String>((
                mono::load_files(&root, &mono)?,
                habits::load(&root, &mono.id)?,
            ))
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                if this.active.as_deref() == Some(&id) && this.file_load_revision == revision {
                    match result {
                        Ok((files, habits)) => {
                            this.files = Some(files);
                            this.habits = habits;
                        }
                        Err(error) => this.error = Some(error),
                    }
                    cx.notify();
                }
            });
        })
        .detach();
    }
    pub(crate) fn toggle_pin(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(pinned) = self.roster.get(id).map(|m| m.pinned) else {
            return;
        };
        self.set_pinned(id, !pinned, cx);
    }
    pub(crate) fn set_pinned(&mut self, id: &str, pinned: bool, cx: &mut Context<Self>) {
        if self.roster.set_pinned(id, pinned) {
            self.save(cx);
        }
    }
    pub(crate) fn toggle_others_collapsed(&mut self, cx: &mut Context<Self>) {
        let next = !self.roster.others_collapsed;
        self.set_others_collapsed(next, cx);
    }
    pub(crate) fn set_others_collapsed(&mut self, collapsed: bool, cx: &mut Context<Self>) {
        if self.roster.set_others_collapsed(collapsed) {
            self.save(cx);
        }
    }
    fn mono_rail_state(&self, id: &str, cx: &App) -> &'static str {
        self.chats
            .get(id)
            .map(|v| v.read(cx).mono_status(cx))
            .unwrap_or("idle")
    }
    fn mono_rail_unread(&self, mono: &Mono, cx: &App) -> usize {
        if self.active.as_deref() == Some(mono.id.as_str()) {
            return 0;
        }
        self.chats
            .get(&mono.id)
            .map(|v| {
                v.read(cx)
                    .mono_rows(cx)
                    .iter()
                    .skip(mono.seen_rows)
                    .filter(|r| r.role == "assistant" && r.first && !r.text.trim().is_empty())
                    .count()
            })
            .unwrap_or(0)
    }
    pub(crate) fn rail(&mut self, project: Option<String>, cx: &mut Context<Self>) -> AnyElement {
        self.rail_impl(project, false, false, cx)
    }
    /// Original navigation lists every Mono, before the projects; the inset
    /// layout continues to list only the current project's Monos.
    pub(crate) fn project_navigation_rail(
        &mut self,
        compact: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        self.rail_impl(None, true, compact, cx)
    }
    fn render_rail_row(
        &self,
        mono: Mono,
        original: bool,
        compact: bool,
        add_gap: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let active = self.active.as_deref() == Some(&mono.id);
        let state = self.mono_rail_state(&mono.id, cx);
        // Like MonoRailSection, an open Mono has already been seen.
        // Activity belongs on the mascot, rather than an idle dot at
        // the end of every row.
        let unread = self.mono_rail_unread(&mono, cx);
        let label = if unread == 0 {
            format!("{}, {state}", mono.label())
        } else {
            format!(
                "{}, {state}, {unread} new {}",
                mono.label(),
                if unread == 1 { "reply" } else { "replies" }
            )
        };
        let id = mono.id.clone();
        let pin_id = id.clone();
        let options = id.clone();
        let context = id.clone();
        let drag = id.clone();
        let pinned = mono.pinned;
        let slot = self.rail_bounds[&id].clone();
        div()
            .id(SharedString::from(format!("mono-rail-{id}")))
            .debug_selector({
                let id = id.clone();
                move || format!("mono-rail-{id}")
            })
            .group("mono-rail-row")
            .role(Role::Button)
            .aria_label(label)
            .h(px(rail_activity::ROW_HEIGHT))
            .when(original && !compact, |d| d.ml(px(6.)).mr_2())
            .when(original && !compact && add_gap, |d| {
                d.mb(px(rail_activity::ROW_GAP))
            })
            .when(compact, |d| d.w(px(32.)).justify_center())
            .when(!compact, |d| d.px_2())
            .rounded_md()
            .relative()
            .flex()
            .items_center()
            .gap_2()
            .opacity(if active { 1. } else { 0.65 })
            .when(active, |d| d.bg(content(0.1)))
            .hover(|s| s.bg(content(0.08)).opacity(1.))
            .child(
                div()
                    .size(px(16.))
                    .relative()
                    .flex_shrink_0()
                    .when(!compact, |d| {
                        d.group_hover("mono-rail-row", |s| s.invisible())
                    })
                    .child(avatar::mono_avatar(
                        &mono,
                        // The original rail has its own dot, where a photo's goes.
                        if original && mono.logo.is_some() {
                            "idle"
                        } else {
                            state
                        },
                        16.,
                        true,
                    ))
                    .when(original, |d| {
                        d.child(
                            div()
                                .absolute()
                                .right(px(-2.))
                                .top(px(-2.))
                                .size(px(6.))
                                .rounded_full()
                                .border_1()
                                .border_color(rgb(crate::right_panel::BACKGROUND_BASE))
                                .bg(avatar::status_fill(state, mono.color)),
                        )
                    }),
            )
            .when(!compact, |d| {
                d.child(
                    div()
                        .absolute()
                        .left_2()
                        .top(px(8.))
                        .invisible()
                        .group_hover("mono-rail-row", |s| s.visible())
                        .child(
                            icon_button(
                                "mono-rail-pin",
                                if pinned { "Unpin mono" } else { "Pin mono" },
                                if pinned { "pin-off" } else { "pin" },
                            )
                            .debug_selector({
                                let id = mono.id.clone();
                                move || format!("mono-rail-pin-{id}")
                            })
                            .size(px(16.))
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(
                                move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.toggle_pin(&pin_id, cx);
                                },
                            )),
                        ),
                )
            })
            .when(!compact, |d| {
                d.child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .when(unread > 0, |d| d.pr(px(24.)))
                        .group_hover("mono-rail-row", |s| s.pr(px(24.)))
                        .text_size(px(14.))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .child(mono.label()),
                )
            })
            .when(unread > 0 && compact, |d| {
                d.child(
                    div()
                        .debug_selector({
                            let id = mono.id.clone();
                            move || format!("mono-rail-unread-{id}")
                        })
                        .absolute()
                        .right(px(-2.))
                        .top(px(-2.))
                        .h(px(14.))
                        .min_w(px(14.))
                        .px(px(3.))
                        .rounded_full()
                        .bg(accent_color())
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(px(9.))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .text_color(rgb(0xffffff))
                        .child(if unread > 99 {
                            "99+".into()
                        } else {
                            unread.to_string()
                        }),
                )
            })
            .when(unread > 0 && !compact, |d| {
                d.child(
                    div()
                        .absolute()
                        .right_1()
                        .top(px(4.))
                        .size(px(24.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .group_hover("mono-rail-row", |s| s.invisible())
                        .child(
                            div()
                                .debug_selector({
                                    let id = mono.id.clone();
                                    move || format!("mono-rail-unread-{id}")
                                })
                                .when(!original, |d| d.size(px(6.)))
                                .when(original, |d| {
                                    d.h(px(16.))
                                        .min_w(px(16.))
                                        .px_1()
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .text_size(px(10.))
                                        .font_weight(gpui::FontWeight::MEDIUM)
                                        .text_color(rgb(0xffffff))
                                        .child(if unread > 99 {
                                            "99+".into()
                                        } else {
                                            unread.to_string()
                                        })
                                })
                                .rounded_full()
                                .bg(accent_color()),
                        ),
                )
            })
            .when(!compact, |d| {
                d.child(
                    div()
                        .absolute()
                        .right_1()
                        .top(px(4.))
                        .invisible()
                        .group_hover("mono-rail-row", |s| s.visible())
                        .child(
                            icon_button("mono-options", "Mono options", "more-horizontal")
                                .debug_selector({
                                    let id = mono.id.clone();
                                    move || format!("mono-rail-options-{id}")
                                })
                                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(cx.listener(move |this, _, w, cx| {
                                    cx.stop_propagation();
                                    this.open_options(&options, None, w, cx);
                                })),
                        ),
                )
            })
            .child(slot.probe())
            .on_click(cx.listener(move |this, _, w, cx| {
                if std::mem::take(&mut this.skip_click) {
                    return;
                }
                this.open(&id, w, cx);
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, event: &gpui::MouseDownEvent, w, cx| {
                    this.open_options(&context, Some(event.position), w, cx)
                }),
            )
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &gpui::MouseDownEvent, _, _| {
                    this.skip_click = false;
                    this.drag = Some((drag.clone(), event.position, None));
                }),
            )
            .into_any_element()
    }
    fn collapsed_summary(&self, others: &[Mono], cx: &Context<Self>) -> CollapsedMonosSummary {
        let collapsed = self.roster.others_collapsed;
        let mut summary = CollapsedMonosSummary::default();
        for mono in others {
            if self.active.as_deref() == Some(mono.id.as_str()) {
                summary.any_active = true;
            }
            match self.mono_rail_state(&mono.id, cx) {
                "working" => {
                    summary.working += 1;
                    summary.working_color.get_or_insert(mono.color);
                }
                "waiting" => summary.waiting += 1,
                "needs-you" => summary.needs_you += 1,
                _ => {}
            }
            summary.unread += self.mono_rail_unread(mono, cx);
        }
        summary.has_attention = collapsed
            && (summary.working > 0
                || summary.waiting > 0
                || summary.needs_you > 0
                || summary.unread > 0);
        summary
    }
    fn render_compact_others_toggle(&self, others: &[Mono], cx: &mut Context<Self>) -> AnyElement {
        let collapsed = self.roster.others_collapsed;
        let count = others.len();
        let summary = self.collapsed_summary(others, cx);
        let mut parts = vec![format!(
            "Others, {count} {}",
            if count == 1 { "mono" } else { "monos" }
        )];
        if collapsed {
            if summary.working > 0 {
                parts.push(format!("{} working", summary.working));
            }
            if summary.waiting > 0 {
                parts.push(format!("{} waiting", summary.waiting));
            }
            if summary.needs_you > 0 {
                parts.push(format!("{} needs you", summary.needs_you));
            }
            if summary.unread > 0 {
                parts.push(format!(
                    "{} new {}",
                    summary.unread,
                    if summary.unread == 1 {
                        "reply"
                    } else {
                        "replies"
                    }
                ));
            }
        }
        let aria_label = parts.join(", ");
        div()
            .id("mono-rail-others-toggle")
            .debug_selector(|| "mono-rail-others-toggle".into())
            .role(Role::Button)
            .aria_label(aria_label)
            .aria_expanded(!collapsed)
            .size(px(32.))
            .rounded_md()
            .relative()
            .flex()
            .items_center()
            .justify_center()
            .opacity(
                if (collapsed && summary.any_active) || summary.has_attention {
                    1.
                } else {
                    0.65
                },
            )
            .when(collapsed && summary.any_active, |d| d.bg(content(0.1)))
            .hover(|s| s.bg(content(0.08)).opacity(1.))
            .child(
                icon(
                    if collapsed {
                        "chevron-right"
                    } else {
                        "chevron-down"
                    },
                    14.,
                )
                .text_color(content(0.65)),
            )
            .when(collapsed && summary.unread > 0, |d| {
                d.child(
                    div()
                        .debug_selector(|| "mono-rail-others-unread".into())
                        .absolute()
                        .right(px(-2.))
                        .top(px(-2.))
                        .h(px(14.))
                        .min_w(px(14.))
                        .px(px(3.))
                        .rounded_full()
                        .bg(accent_color())
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_size(px(9.))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .text_color(rgb(0xffffff))
                        .child(if summary.unread > 99 {
                            "99+".into()
                        } else {
                            summary.unread.to_string()
                        }),
                )
            })
            .when(
                collapsed && (summary.working > 0 || summary.waiting > 0 || summary.needs_you > 0),
                |d| {
                    d.child(
                        div()
                            .absolute()
                            .bottom(px(2.))
                            .right(px(2.))
                            .flex()
                            .items_center()
                            .gap(px(2.))
                            .when(summary.working > 0, |d| {
                                d.child(
                                    div()
                                        .debug_selector(|| "mono-rail-others-working".into())
                                        .size(px(6.))
                                        .rounded_full()
                                        .border_1()
                                        .border_color(rgb(crate::right_panel::BACKGROUND_BASE))
                                        .bg(visible_indicator_color(
                                            summary
                                                .working_color
                                                .unwrap_or(monocode_core::mono::COLORS_MONO[0]),
                                            background_base(),
                                        )),
                                )
                            })
                            .when(summary.waiting > 0, |d| {
                                d.child(
                                    div()
                                        .debug_selector(|| "mono-rail-others-waiting".into())
                                        .size(px(6.))
                                        .rounded_full()
                                        .border_1()
                                        .border_color(rgb(crate::right_panel::BACKGROUND_BASE))
                                        .bg(crate::card_surface::amber_ink()),
                                )
                            })
                            .when(summary.needs_you > 0, |d| {
                                d.child(
                                    div()
                                        .debug_selector(|| "mono-rail-others-needs-you".into())
                                        .size(px(6.))
                                        .rounded_full()
                                        .border_1()
                                        .border_color(rgb(crate::right_panel::BACKGROUND_BASE))
                                        .bg(rgb(0xf59e0b)),
                                )
                            }),
                    )
                },
            )
            .on_click(cx.listener(|this, _, _, cx| this.toggle_others_collapsed(cx)))
            .into_any_element()
    }
    fn render_rail_heading(
        &self,
        pinned_count: usize,
        others: &[Mono],
        has: bool,
        original: bool,
        add_project: Option<String>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let collapsed = self.roster.others_collapsed;
        let others_count = others.len();
        let total = pinned_count + others_count;
        let container = if original {
            div()
                .h(px(rail_activity::HEADING_HEIGHT))
                .pl(px(10.))
                .pr_3()
                .pt_1()
                .pb(px(6.))
                .flex()
                .items_center()
                .gap(px(2.))
        } else {
            div()
                .h(px(28.))
                .px_2()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(2.))
        };
        let label_or_toggle: AnyElement = if others_count > 0 {
            let summary = self.collapsed_summary(others, cx);
            let aria_label =
                mono_header_toggle_aria_label(pinned_count, others_count, collapsed, &summary);
            let secondary = mono_header_secondary_label(pinned_count, others_count, collapsed);
            div()
                .id("mono-rail-others-toggle")
                .debug_selector(|| "mono-rail-others-toggle".into())
                .role(Role::Button)
                .aria_label(aria_label)
                .aria_expanded(!collapsed)
                .flex_1()
                .min_w_0()
                .h(px(if original { 20. } else { 22. }))
                .when(original, |d| d.pl_1())
                .when(!original, |d| d.ml(px(-4.)).pl_1())
                .rounded_md()
                .flex()
                .items_center()
                .gap(px(4.))
                .when(collapsed && summary.any_active, |d| d.bg(content(0.08)))
                .hover(|s| s.bg(content(0.08)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .child(
                            div()
                                .flex_shrink_0()
                                .text_size(px(12.))
                                .when(original, |d| d.line_height(px(20.)))
                                .when(!original, |d| d.font_weight(gpui::FontWeight::MEDIUM))
                                .text_color(content(if summary.has_attention { 0.8 } else { 0.5 }))
                                .child("Monos"),
                        )
                        .child(
                            div()
                                .debug_selector(|| "mono-rail-count".into())
                                .flex_shrink_0()
                                .text_size(px(11.))
                                .text_color(content(0.35))
                                .child(total.to_string()),
                        )
                        .when_some(secondary, |d, detail| {
                            d.child(
                                div()
                                    .debug_selector(|| "mono-rail-secondary".into())
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(11.))
                                    .text_color(content(0.32))
                                    .child(format!("· {detail}")),
                            )
                        }),
                )
                .when(
                    collapsed
                        && (summary.working > 0
                            || summary.waiting > 0
                            || summary.needs_you > 0
                            || summary.unread > 0),
                    |d| {
                        d.child(
                            div()
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .gap(px(4.))
                                .when(summary.working > 0, |d| {
                                    d.child(
                                        div()
                                            .debug_selector(|| "mono-rail-others-working".into())
                                            .size(px(6.))
                                            .rounded_full()
                                            .bg(visible_indicator_color(
                                                summary
                                                    .working_color
                                                    .unwrap_or(monocode_core::mono::COLORS_MONO[0]),
                                                background_base(),
                                            )),
                                    )
                                })
                                .when(summary.waiting > 0, |d| {
                                    d.child(
                                        div()
                                            .debug_selector(|| "mono-rail-others-waiting".into())
                                            .size(px(6.))
                                            .rounded_full()
                                            .bg(crate::card_surface::amber_ink()),
                                    )
                                })
                                .when(summary.needs_you > 0, |d| {
                                    d.child(
                                        div()
                                            .debug_selector(|| "mono-rail-others-needs-you".into())
                                            .size(px(6.))
                                            .rounded_full()
                                            .bg(rgb(0xf59e0b)),
                                    )
                                })
                                .when(summary.unread > 0, |d| {
                                    d.child(
                                        div()
                                            .debug_selector(|| "mono-rail-others-unread".into())
                                            .h(px(15.))
                                            .min_w(px(15.))
                                            .px_1()
                                            .rounded_full()
                                            .bg(accent_color())
                                            .flex()
                                            .items_center()
                                            .justify_center()
                                            .text_size(px(10.))
                                            .font_weight(gpui::FontWeight::MEDIUM)
                                            .text_color(rgb(0xffffff))
                                            .child(if summary.unread > 99 {
                                                "99+".into()
                                            } else {
                                                summary.unread.to_string()
                                            }),
                                    )
                                }),
                        )
                    },
                )
                .child(
                    div()
                        .size(px(20.))
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(
                            icon(
                                if collapsed {
                                    "chevron-right"
                                } else {
                                    "chevron-down"
                                },
                                13.,
                            )
                            .text_color(content(0.5)),
                        ),
                )
                .on_click(cx.listener(|this, _, _, cx| this.toggle_others_collapsed(cx)))
                .into_any_element()
        } else {
            div()
                .flex_1()
                .min_w_0()
                .when(original, |d| d.px_1())
                .flex()
                .items_center()
                .gap(px(5.))
                .child(
                    div()
                        .flex_shrink_0()
                        .text_size(px(12.))
                        .when(original, |d| d.line_height(px(20.)))
                        .when(!original, |d| d.font_weight(gpui::FontWeight::MEDIUM))
                        .text_color(content(0.5))
                        .child("Monos"),
                )
                .when(total > 0, |d| {
                    d.child(
                        div()
                            .debug_selector(|| "mono-rail-count".into())
                            .flex_shrink_0()
                            .text_size(px(11.))
                            .text_color(content(0.35))
                            .child(total.to_string()),
                    )
                })
                .into_any_element()
        };
        container
            .child(label_or_toggle)
            .when(has, |d| {
                d.child(
                    icon_button("new-mono", "New mono", "plus")
                        .debug_selector(|| "sidebar-mono-button".into())
                        .size(px(20.))
                        // Centred on the sidebar's trailing column, with the
                        // session filter and the navigation hints and counts.
                        .when(!original, |d| d.mr(px(-3.)))
                        .on_click(cx.listener(move |this, _, w, cx| {
                            this.create(add_project.clone().into_iter().collect(), w, cx)
                        })),
                )
            })
            .into_any_element()
    }
    fn rail_impl(
        &mut self,
        project: Option<String>,
        original: bool,
        compact: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if !self.prefs.monos {
            return div().into_any_element();
        }
        let (pinned, others) = self.roster.visible_for(project.as_deref());
        let pinned: Vec<Mono> = pinned.into_iter().cloned().collect();
        let others: Vec<Mono> = others.into_iter().cloned().collect();
        let others_collapsed = self.roster.others_collapsed;
        let has = !pinned.is_empty() || !others.is_empty();
        if original && !has && compact {
            return div().into_any_element();
        }
        let mut visible_ids: Vec<String> = pinned.iter().map(|m| m.id.clone()).collect();
        if !others_collapsed {
            visible_ids.extend(others.iter().map(|m| m.id.clone()));
        }
        self.rail_ids = visible_ids;
        let visible_set: HashSet<&str> = self.rail_ids.iter().map(String::as_str).collect();
        self.rail_bounds
            .retain(|id, _| visible_set.contains(id.as_str()));
        for id in &self.rail_ids {
            self.rail_bounds.entry(id.clone()).or_default();
        }
        let pinned_count = pinned.len();
        let others_count = others.len();
        let heading = (!compact).then(|| {
            self.render_rail_heading(pinned_count, &others, has, original, project.clone(), cx)
        });
        let pinned_rows: Vec<AnyElement> = pinned
            .into_iter()
            .enumerate()
            .map(|(index, mono)| {
                let add_gap = index + 1 < pinned_count || (!others_collapsed && others_count > 0);
                self.render_rail_row(mono, original, compact, add_gap, cx)
            })
            .collect();
        let compact_others_toggle =
            (compact && !others.is_empty()).then(|| self.render_compact_others_toggle(&others, cx));
        let others_rows: Vec<AnyElement> = if others_collapsed {
            Vec::new()
        } else {
            others
                .into_iter()
                .enumerate()
                .map(|(index, mono)| {
                    self.render_rail_row(mono, original, compact, index + 1 < others_count, cx)
                })
                .collect()
        };
        div()
            .when(!original, |d| d.px_2().pb_3())
            .when(original && !compact, |d| d.pb_2())
            .when(compact, |d| {
                d.w_full().flex().flex_col().items_center().gap(px(6.))
            })
            .children(heading)
            .when(!has, |d| {
                d.child(
                    div()
                        .id("new-mono-row")
                        .debug_selector(|| "new-mono".into())
                        .role(Role::Button)
                        .aria_label("New mono")
                        .h(px(32.))
                        .when(original, |d| {
                            d.ml(px(6.)).mr_2().font_weight(gpui::FontWeight::MEDIUM)
                        })
                        .px_2()
                        .rounded_md()
                        .flex()
                        .items_center()
                        .gap_2()
                        .text_size(px(14.))
                        .text_color(content(0.5))
                        .hover(|s| s.bg(content(0.1)).text_color(content(1.)))
                        .child(icon("plus", 16.))
                        .child("New mono")
                        .on_click(cx.listener(move |this, _, w, cx| {
                            this.create(project.clone().into_iter().collect(), w, cx)
                        })),
                )
            })
            .children(pinned_rows)
            .children(compact_others_toggle)
            .children(others_rows)
            // MonoRailSection owns its menu and background dialog; the Mono
            // view paints them instead while it is open.
            .when(self.current().is_none(), |d| {
                d.children(self.options_surface(cx))
                    .children(self.background_modal())
            })
            .into_any_element()
    }
    pub(crate) fn title_tab(&self, id: &str, width: f32, cx: &Context<Self>) -> Option<AnyElement> {
        self.roster.get(id).map(|mono| {
            let id = mono.id.clone();
            let close = id.clone();
            let active = self.active.as_deref() == Some(&id);
            let selector = format!("mono-title-tab-{id}");
            let group: SharedString = selector.clone().into();
            div()
                .id(SharedString::from(format!("mono-title-{id}")))
                .debug_selector(move || selector.clone())
                .role(Role::Tab)
                .aria_label(mono.label())
                .aria_selected(active)
                .h(px(TITLE_BAR_HEIGHT))
                .w(px(width))
                .flex_shrink_0()
                .relative()
                .flex()
                .items_center()
                .group(group.clone())
                .child(
                    title_tab_plate(active, false)
                        .w_full()
                        .min_w_0()
                        .pr_7()
                        .gap(px(crate::tab_tile::TAB_TILE_GAP))
                        .group_hover(group.clone(), move |s| {
                            s.opacity(1.).bg(title_tab_fill(active, true))
                        })
                        .child(crate::tab_tile::mark_tile(
                            &crate::tab_tile::TAB_TILE,
                            crate::tab_tile::Face::Neutral,
                            avatar::mono_avatar(mono, "idle", 14., true),
                        ))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .h(px(20.))
                                .text_size(px(TITLE_TAB_TEXT_SIZE))
                                .text_color(content(if active { 1. } else { 0.5 }))
                                .group_hover(group.clone(), |s| s.text_color(content(1.)))
                                .child(crate::tab_label::tab_label(mono.label())),
                        ),
                )
                .child(
                    div()
                        .id("close-mono-tab")
                        .debug_selector(|| "close-mono-tab-button".into())
                        .role(Role::Button)
                        .aria_label("Close Mono tab")
                        .absolute()
                        .right_1()
                        .top(px(10.))
                        .size(px(20.))
                        .rounded_sm()
                        .flex()
                        .items_center()
                        .justify_center()
                        .opacity(0.)
                        .group_hover(group, |s| s.opacity(1.))
                        .hover(|s| s.bg(content(0.1)))
                        .child(icon("close", 12.))
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |this, _, window, cx| {
                            cx.stop_propagation();
                            let owner = this.owner.clone();
                            let close = close.clone();
                            window.defer(cx, move |window, cx| {
                                let _ = owner.update(cx, |shell, cx| {
                                    shell.close_mono_tab(&close, window, cx)
                                });
                            });
                        })),
                )
                .on_mouse_up(
                    MouseButton::Middle,
                    cx.listener({
                        let id = id.clone();
                        move |this, _, window, cx| {
                            cx.stop_propagation();
                            let owner = this.owner.clone();
                            let id = id.clone();
                            window.defer(cx, move |window, cx| {
                                let _ = owner
                                    .update(cx, |shell, cx| shell.close_mono_tab(&id, window, cx));
                            });
                        }
                    }),
                )
                .on_click(cx.listener(move |this, _, w, cx| {
                    let owner = this.owner.clone();
                    let id = id.clone();
                    w.defer(cx, move |w, cx| {
                        let _ = owner.update(cx, |shell, cx| shell.click_mono_tab(&id, w, cx));
                    });
                }))
                .into_any_element()
        })
    }
}
impl gpui::Render for Monos {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.hide_html(cx);
        let Some(mono) = self.current().cloned() else {
            return div().into_any_element();
        };
        self.ensure_changes_summary(&mono, cx);
        let bg = self
            .backgrounds
            .entry(mono.id.clone())
            .or_insert_with(|| cx.new(|_| crate::project_background::ProjectBackground::default()))
            .clone();
        let empty = self.chat().is_none_or(|v| !v.read(cx).summary.has_messages);
        bg.update(cx, |bg, cx| {
            bg.configure(mono.background.clone(), empty, None, cx)
        });
        div()
            .size_full()
            .min_w_0()
            .flex()
            .relative()
            .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape"
                    && this.settings.is_some()
                    && this.picker.is_none()
                    && this.menu.is_none()
                {
                    this.save_open_file(cx);
                    this.settings = None;
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .capture_any_mouse_down(|_, window, _| {
                #[cfg(target_os = "macos")]
                crate::traffic_lights::focus_content(window);
                #[cfg(not(target_os = "macos"))]
                let _ = window;
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .flex_col()
                    .relative()
                    .child(bg)
                    .children(
                        self.attention_views(&mono.id, cx)
                            .into_iter()
                            .map(|view| view.update(cx, |v, cx| v.mono_attention(window, cx))),
                    )
                    .map(|d| {
                        if self.floating_shows(&mono.id, cx) {
                            d.child(self.floating_placeholder(&mono, cx))
                        } else if let Some(chat) = self.chat() {
                            d.child(div().flex_1().min_h_0().child(chat))
                        } else {
                            d
                        }
                    })
                    .when(!self.original_chrome, |d| d.child(self.topbar(&mono, cx))),
            )
            .children(self.settings_modal(&mono, window, cx))
            .children(self.picker_surface(cx))
            .children(self.options_surface(cx))
            .children(self.background_modal())
            .on_mouse_move(cx.listener(|this, event: &gpui::MouseMoveEvent, _, _| {
                if let Some((_, start, over)) = &mut this.drag
                    && (event.position - *start).magnitude() > 5.
                {
                    this.skip_click = true;
                    *over = this.rail_bounds.iter().find_map(|(id, s)| {
                        s.get()
                            .filter(|b| b.contains(&event.position))
                            .map(|_| id.clone())
                    });
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.finish_reorder(cx);
                }),
            )
            .into_any_element()
    }
}

#[derive(Default)]
pub(super) struct CollapsedMonosSummary {
    pub working: usize,
    pub working_color: Option<u32>,
    pub waiting: usize,
    pub needs_you: usize,
    pub unread: usize,
    pub any_active: bool,
    pub has_attention: bool,
}

pub(super) fn mono_header_secondary_label(
    pinned_count: usize,
    others_count: usize,
    collapsed: bool,
) -> Option<String> {
    if others_count == 0 {
        return None;
    }
    if collapsed {
        Some(format!("{others_count} hidden"))
    } else if pinned_count > 0 {
        Some(format!("{pinned_count} pinned"))
    } else {
        None
    }
}

pub(super) fn mono_header_toggle_aria_label(
    pinned_count: usize,
    others_count: usize,
    collapsed: bool,
    summary: &CollapsedMonosSummary,
) -> String {
    let total = pinned_count + others_count;
    let mut parts = vec![format!(
        "Monos, {total} {}",
        if total == 1 { "mono" } else { "monos" }
    )];
    if collapsed {
        parts.push(format!("{others_count} hidden"));
        if summary.working > 0 {
            parts.push(format!("{} working", summary.working));
        }
        if summary.waiting > 0 {
            parts.push(format!("{} waiting", summary.waiting));
        }
        if summary.needs_you > 0 {
            parts.push(format!("{} needs you", summary.needs_you));
        }
        if summary.unread > 0 {
            parts.push(format!(
                "{} new {}",
                summary.unread,
                if summary.unread == 1 {
                    "reply"
                } else {
                    "replies"
                }
            ));
        }
    } else if pinned_count > 0 {
        parts.push(format!("{pinned_count} pinned"));
    }
    parts.join(", ")
}
