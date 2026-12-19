//! Shared provider accounts, identities and per-account subscription snapshots.
mod masked;
pub(crate) mod resets;
mod signin;
pub(crate) mod ui;
use crate::{
    input::{self, Input},
    runtime::{Database, locked},
};
use gpui::{
    App, Context, Entity, EventEmitter, Focusable, Global, SharedString, Subscription, Task,
    Window, prelude::*,
};
use monocode_core::{
    accounts::{self, Account, AuthAction, Book, Profile},
    provider::Kind,
    usage::{self, FetchError, Snapshot},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

pub(crate) struct Shared(pub Entity<Accounts>);
impl Global for Shared {}
pub(crate) fn get(cx: &App) -> Option<Entity<Accounts>> {
    cx.try_global::<Shared>().map(|s| s.0.clone())
}
pub(crate) fn install(store: Database, cx: &mut App) {
    if get(cx).is_some() {
        return;
    }
    let (root, book) = locked(&store)
        .map(|s| {
            (
                s.data_dir().map(Path::to_path_buf),
                s.provider_accounts().unwrap_or_default(),
            )
        })
        .unwrap_or_default();
    let root = root.unwrap_or_else(|| {
        std::env::temp_dir().join(format!(
            "monocode-test-accounts-{}",
            monocode_core::mono::new_id()
        ))
    });
    let center = cx.new(|cx| Accounts::new(root, book, store, cx));
    cx.set_global(Shared(center));
}

/// Display metadata for a Mono scope in account settings, pickers, and notices.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MonoBadge {
    pub id: String,
    pub name: String,
    pub mascot: String,
    pub color: u32,
    pub logo: Option<String>,
}
impl MonoBadge {
    pub(crate) fn from_mono(mono: &monocode_core::mono::Mono) -> Self {
        Self {
            id: mono.id.clone(),
            name: mono.label(),
            mascot: mono.mascot.clone(),
            color: mono.color,
            logo: mono.logo.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Key {
    pub kind: Kind,
    pub profile: Profile,
    pub billing: String,
}
impl Key {
    pub(crate) fn new(kind: Kind, profile: Profile, model: Option<&str>) -> Self {
        let billing = if kind == Kind::Pi {
            model
                .unwrap_or("")
                .trim_start_matches("pi:")
                .split('/')
                .next()
                .unwrap_or("")
                .into()
        } else {
            String::new()
        };
        Self {
            kind,
            profile,
            billing,
        }
    }
    fn model(&self) -> Option<String> {
        (!self.billing.is_empty()).then(|| format!("{}/", self.billing))
    }
}
/// The first retry after a failed usage fetch; later ones double.
const FAILED_RETRY: Duration = Duration::from_secs(30);
const REFRESH_INTERVAL: Duration = Duration::from_secs(900);
const RESET_REFRESH_INTERVAL: Duration = Duration::from_secs(300);

#[derive(Clone, Default)]
pub(crate) struct Cached {
    pub snapshot: Option<Snapshot>,
    pub fetching: bool,
    pub error: Option<FetchError>,
    pub attempted: Option<Instant>,
    pub generation: u64,
    pub queued: bool,
    /// Failed fetches in a row, for the retry backoff.
    pub failures: u32,
}
impl Cached {
    pub(crate) fn complete(&mut self, result: Result<Snapshot, FetchError>) {
        self.fetching = false;
        match result {
            Ok(snapshot) => {
                self.snapshot = Some(snapshot);
                self.error = None;
                self.failures = 0;
            }
            Err(error) => {
                if error.unavailable {
                    self.snapshot = None;
                }
                self.error = Some(error);
                self.failures = self.failures.saturating_add(1);
            }
        }
    }
    /// A fetch that failed for a passing reason (a timeout, a busy CLI), with
    /// nothing earlier to show, is retried on a short backoff rather than
    /// after the full refresh interval: one bad start must not leave the
    /// footer saying "usage unavailable" for a quarter of an hour. Sign-in
    /// and no-subscription answers keep the normal interval.
    fn retry_after(&self) -> Option<Duration> {
        (self.snapshot.is_none() && self.error.as_ref().is_some_and(|e| !e.unavailable)).then(
            || {
                (FAILED_RETRY * 2u32.saturating_pow(self.failures.saturating_sub(1).min(5)))
                    .min(REFRESH_INTERVAL)
            },
        )
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tone {
    Ready,
    Low,
    Exhausted,
    Checking,
    Unknown,
}
pub(crate) struct Status {
    pub tone: Tone,
    pub label: String,
    pub detail: Option<String>,
}
#[derive(Clone)]
pub(crate) enum AccountEvent {
    Updated,
    AuthStarted,
    PickerDismiss,
    Manage,
    Authenticated(Kind, String),
    Removing(Kind, String),
    ScopeChanged {
        kind: Kind,
        scope: accounts::Scope,
        id: String,
    },
    Select {
        kind: Kind,
        id: String,
        project: String,
        mono: Option<String>,
        session: Option<i64>,
    },
}
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Surface {
    Settings,
    InlineSettings,
    Footer,
}
struct Editor {
    kind: Kind,
    id: Option<String>,
    input: Entity<Input>,
    surface: Surface,
    previous_focus: Option<gpui::FocusHandle>,
    _submit: Subscription,
    _changed: Subscription,
}
struct SignIn {
    kind: Kind,
    profile: Profile,
    action: AuthAction,
    surface: Surface,
    cancel: Arc<AtomicBool>,
    complete: bool,
    error: Option<String>,
    adding: Option<Account>,
    started: Instant,
}
struct Picker {
    kind: Kind,
    project: String,
    mono: Option<String>,
    session: Option<i64>,
    apply_global: bool,
    index: usize,
}
pub(crate) struct Accounts {
    pub book: Book,
    pub root: PathBuf,
    pub usage: HashMap<Key, Cached>,
    pub reset_actions: HashMap<Key, resets::ResetAction>,
    pub identities: HashMap<(Kind, String), accounts::Identity>,
    identity_loading: std::collections::HashSet<(Kind, String)>,
    identity_generation: HashMap<(Kind, String), u64>,
    store: Database,
    editor: Option<Editor>,
    signin: Option<SignIn>,
    pub error: Option<String>,
    working: bool,
    pub mask_emails: bool,
    pub show_remaining: bool,
    revealed: std::collections::HashSet<(Kind, String)>,
    dialog_focus: gpui::FocusHandle,
    dialog_presented: bool,
    previous_focus: Option<gpui::FocusHandle>,
    picker_focus: gpui::FocusHandle,
    picker: Option<Picker>,
    _clock: Task<()>,
}
impl EventEmitter<AccountEvent> for Accounts {}
impl Accounts {
    fn new(root: PathBuf, book: Book, store: Database, cx: &mut Context<Self>) -> Self {
        let clock = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_secs(30))
                    .await;
                if this
                    .update(cx, |this, cx| {
                        let keys: Vec<_> = this.usage.keys().cloned().collect();
                        for key in keys {
                            this.refresh(key, false, cx);
                        }
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        });
        Self {
            book,
            root,
            store,
            usage: HashMap::new(),
            reset_actions: HashMap::new(),
            identities: HashMap::new(),
            identity_loading: Default::default(),
            identity_generation: Default::default(),
            editor: None,
            signin: None,
            error: None,
            working: false,
            mask_emails: true,
            show_remaining: false,
            revealed: Default::default(),
            dialog_focus: cx.focus_handle(),
            dialog_presented: false,
            previous_focus: None,
            picker_focus: cx.focus_handle(),
            picker: None,
            _clock: clock,
        }
    }
    pub(crate) fn profile(&self, id: &str) -> Profile {
        Profile::new(id, &self.root)
    }
    pub(crate) fn hide_emails(&mut self) {
        self.revealed.clear();
    }
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open_picker(
        &mut self,
        kind: Kind,
        selected: &str,
        project: &str,
        mono: Option<String>,
        session: Option<i64>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.picker = Some(Picker {
            kind,
            project: project.into(),
            mono,
            session,
            apply_global: false,
            index: self
                .book
                .list(kind)
                .iter()
                .position(|a| a.id == selected)
                .unwrap_or_default(),
        });
        window.focus(&self.picker_focus, cx);
        cx.notify();
    }
    pub(crate) fn picker_apply_global(&self) -> bool {
        self.picker.as_ref().is_some_and(|p| p.apply_global)
    }
    pub(crate) fn set_picker_apply_global(&mut self, global: bool, cx: &mut Context<Self>) {
        if let Some(picker) = &mut self.picker
            && picker.apply_global != global
        {
            picker.apply_global = global;
            cx.notify();
        }
    }
    fn picker_key(&mut self, event: &gpui::KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some(picker) = &mut self.picker else {
            return;
        };
        let rows = self.book.list(picker.kind);
        if rows.is_empty() {
            return;
        }
        match event.keystroke.key.as_str() {
            "down" => picker.index = (picker.index + 1) % rows.len(),
            "up" => picker.index = (picker.index + rows.len() - 1) % rows.len(),
            "home" => picker.index = 0,
            "end" => picker.index = rows.len() - 1,
            "enter" | "space" => {
                let (kind, project, mono, session, apply_global) = (
                    picker.kind,
                    picker.project.clone(),
                    picker.mono.clone(),
                    picker.session,
                    picker.apply_global,
                );
                let id = rows[picker.index.min(rows.len() - 1)].id.clone();
                if apply_global {
                    self.choose_and_set_default(kind, id, project, mono, session, cx);
                } else {
                    self.choose(kind, id, project, mono, session, cx);
                }
            }
            "escape" | "tab" => cx.emit(AccountEvent::PickerDismiss),
            _ => return,
        }
        cx.stop_propagation();
        cx.notify();
    }
    pub(crate) fn headroom(&self, kind: Kind, id: &str, now: i64) -> Option<f64> {
        self.usage
            .get(&Key::new(kind, self.profile(id), None))?
            .snapshot
            .as_ref()?
            .headroom(now)
    }
    pub(crate) fn best_alternative_for_headroom(
        &self,
        kind: Kind,
        selected: &str,
        current: f64,
        now: i64,
    ) -> Option<(Account, f64)> {
        if current > 20. {
            return None;
        }
        let min_room = if current <= 0. { 0. } else { 20. };
        self.book
            .list(kind)
            .into_iter()
            .filter(|a| a.id != selected)
            .filter_map(|a| {
                let n = self.headroom(kind, &a.id, now)?;
                (n > min_room).then_some((a, n))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1))
    }
    pub(crate) fn best_alternative(&self, kind: Kind, selected: &str) -> Option<(Account, f64)> {
        let now = usage::now_ms();
        let current = self.headroom(kind, selected, now)?;
        self.best_alternative_for_headroom(kind, selected, current, now)
    }
    pub(crate) fn suggestion(&self, kind: Kind, selected: &str) -> Option<Account> {
        self.best_alternative(kind, selected)
            .map(|(account, _)| account)
    }
    pub(crate) fn selected(&self, kind: Kind, project: &str) -> Profile {
        self.profile(&self.book.selected(kind, project))
    }
    pub(crate) fn selected_for_mono(&self, kind: Kind, mono_id: &str) -> Profile {
        self.profile(&self.book.selected_for_mono(kind, mono_id))
    }
    /// React's `accountStatus`: a tone, a word, and an optional detail.
    pub(crate) fn status(&self, kind: Kind, id: &str) -> Status {
        let key = Key::new(kind, self.profile(id), None);
        let checking = Status {
            tone: Tone::Checking,
            label: "Checking…".into(),
            detail: None,
        };
        let Some(state) = self.usage.get(&key) else {
            return checking;
        };
        let now = usage::now_ms();
        if let Some(snapshot) = &state.snapshot
            && let Some(headroom) = snapshot.headroom(now)
        {
            if headroom <= 0. {
                return Status {
                    tone: Tone::Exhausted,
                    label: "Exhausted".into(),
                    detail: snapshot
                        .exhausted_reset()
                        .filter(|at| *at > now)
                        .map(|at| format!("back in {}", usage::duration(at - now))),
                };
            }
            if headroom <= 20. {
                return Status {
                    tone: Tone::Low,
                    label: "Running low".into(),
                    detail: Some(format!("{headroom:.0}% left")),
                };
            }
            return Status {
                tone: Tone::Ready,
                label: "Ready".into(),
                detail: None,
            };
        }
        if state.fetching || (state.snapshot.is_none() && state.error.is_none()) {
            return checking;
        }
        Status {
            tone: Tone::Unknown,
            label: state
                .error
                .as_ref()
                .map(|e| e.message.clone())
                .unwrap_or_else(|| "Usage unavailable".into()),
            detail: None,
        }
    }
    /// Compact single-line status for lightweight account menus, omitted when no
    /// usage probe has run yet.
    pub(crate) fn compact_status(&self, kind: Kind, id: &str) -> Option<(Tone, SharedString)> {
        let key = Key::new(kind, self.profile(id), None);
        let state = self.usage.get(&key)?;
        let status = self.status(kind, id);
        match status.tone {
            Tone::Ready => Some((Tone::Ready, "Ready".into())),
            Tone::Low => Some((Tone::Low, status.detail.unwrap_or(status.label).into())),
            Tone::Exhausted => Some((Tone::Exhausted, "Exhausted".into())),
            Tone::Checking if state.fetching => Some((Tone::Checking, "Checking…".into())),
            Tone::Checking | Tone::Unknown => None,
        }
    }
    pub(crate) fn refresh(&mut self, key: Key, force: bool, cx: &mut Context<Self>) {
        if cfg!(test) {
            return;
        }
        let state = self.usage.entry(key.clone()).or_default();
        if state.fetching {
            state.queued |= force;
            return;
        }
        let reset = state.snapshot.as_ref().is_some_and(|s| {
            s.all_windows().into_iter().any(|w| {
                w.resets_at
                    .is_some_and(|at| at > s.updated_at && at <= usage::now_ms())
            })
        });
        let interval = state.retry_after().unwrap_or(if reset {
            RESET_REFRESH_INTERVAL
        } else {
            REFRESH_INTERVAL
        });
        if !force && state.attempted.is_some_and(|at| at.elapsed() < interval) {
            return;
        }
        state.fetching = true;
        state.attempted = Some(Instant::now());
        let generation = state.generation;
        let request = key.clone();
        let work = cx.background_executor().spawn(async move {
            usage::fetch_for(request.kind, &request.profile, request.model().as_deref())
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                if key.profile.id != accounts::DEFAULT
                    && !this.book.exists(key.kind, &key.profile.id)
                {
                    return;
                }
                let state = this.usage.entry(key.clone()).or_default();
                if state.generation != generation {
                    return;
                }
                let queued = std::mem::take(&mut state.queued);
                let refreshed = result.is_ok();
                state.complete(result);
                if refreshed
                    && let Some(action) = this.reset_actions.get_mut(&key)
                    && !action.applying()
                {
                    action.row = None;
                }
                if let Some(identity) = state.snapshot.as_ref().and_then(|s| s.identity.clone()) {
                    this.identities
                        .insert((key.kind, key.profile.id.clone()), identity);
                }
                let low_or_exhausted = state
                    .snapshot
                    .as_ref()
                    .and_then(|s| s.headroom(usage::now_ms()))
                    .is_some_and(|headroom| headroom <= 20.);
                if queued {
                    this.refresh(key.clone(), true, cx);
                }
                if low_or_exhausted
                    && accounts::supports_profiles(key.kind)
                    && this.book.list(key.kind).len() > 1
                {
                    this.load_provider(key.kind, false, cx);
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }
    pub(crate) fn load_provider(&mut self, kind: Kind, force: bool, cx: &mut Context<Self>) {
        for account in self.book.list(kind) {
            self.refresh(Key::new(kind, self.profile(&account.id), None), force, cx);
            if force {
                self.identities.remove(&(kind, account.id.clone()));
                self.identity_loading.remove(&(kind, account.id.clone()));
                *self
                    .identity_generation
                    .entry((kind, account.id.clone()))
                    .or_default() += 1;
            }
            self.identity(kind, &account.id, cx);
        }
    }
    fn identity(&mut self, kind: Kind, id: &str, cx: &mut Context<Self>) {
        let key = (kind, id.to_owned());
        if cfg!(test)
            || self.identities.contains_key(&key)
            || !self.identity_loading.insert(key.clone())
        {
            return;
        }
        let profile = self.profile(id);
        let generation = *self.identity_generation.entry(key.clone()).or_default();
        let work = cx
            .background_executor()
            .spawn(async move { profile.identity(kind) });
        cx.spawn(async move |this, cx| {
            let identity = work.await;
            let _ = this.update(cx, |this, cx| {
                if this
                    .identity_generation
                    .get(&key)
                    .copied()
                    .unwrap_or_default()
                    != generation
                    || !this.book.exists(key.0, &key.1)
                {
                    this.identity_loading.remove(&key);
                    return;
                }
                if let Some(identity) = identity {
                    this.identities.insert(key, identity);
                }
                cx.notify();
            });
        })
        .detach();
    }
    fn persist(&mut self, book: Book, cx: &mut Context<Self>) {
        self.working = true;
        if let Some(editor) = &self.editor {
            editor
                .input
                .update(cx, |input, _| input.set_read_only(true));
        }
        self.error = None;
        let store = self.store.clone();
        let saved = book.clone();
        let work = cx
            .background_executor()
            .spawn(async move { locked(&store)?.save_provider_accounts(&saved) });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.working = false;
                if let Some(editor) = &this.editor {
                    editor
                        .input
                        .update(cx, |input, _| input.set_read_only(false));
                }
                match result {
                    Ok(()) => {
                        let added: Vec<_> = book
                            .accounts
                            .iter()
                            .filter(|a| !this.book.exists(Kind::from_id(&a.provider), &a.id))
                            .cloned()
                            .collect();
                        this.book = book;
                        this.editor = None;
                        for account in added {
                            this.invalidate(Kind::from_id(&account.provider), &account.id, cx);
                        }
                        cx.emit(AccountEvent::Updated);
                    }
                    Err(error) => this.error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }
    pub(crate) fn choose(
        &mut self,
        kind: Kind,
        id: String,
        project: String,
        mono: Option<String>,
        session: Option<i64>,
        cx: &mut Context<Self>,
    ) {
        if self.working || !self.book.exists(kind, &id) {
            return;
        }
        let scope = match &mono {
            Some(mono_id) => accounts::Scope::Mono(mono_id.clone()),
            None => accounts::Scope::Project(project.clone()),
        };
        let mut book = self.book.clone();
        if let Err(error) = book.set_for_scope(kind, &scope, &id) {
            self.error = Some(error);
            return;
        }
        self.persist(book, cx);
        cx.emit(AccountEvent::ScopeChanged {
            kind,
            scope,
            id: id.clone(),
        });
        cx.emit(AccountEvent::Select {
            kind,
            id,
            project,
            mono,
            session,
        });
    }
    pub(crate) fn set_for_scope(
        &mut self,
        kind: Kind,
        scope: accounts::Scope,
        id: String,
        cx: &mut Context<Self>,
    ) {
        if self.working || !self.book.exists(kind, &id) {
            return;
        }
        let mut book = self.book.clone();
        if let Err(error) = book.set_for_scope(kind, &scope, &id) {
            self.error = Some(error);
            return;
        }
        self.persist(book, cx);
        cx.emit(AccountEvent::ScopeChanged { kind, scope, id });
    }
    pub(crate) fn clear_scope(
        &mut self,
        kind: Kind,
        scope: accounts::Scope,
        cx: &mut Context<Self>,
    ) {
        if self.working || scope == accounts::Scope::Global {
            return;
        }
        let mut book = self.book.clone();
        book.clear_scope(kind, &scope);
        let id = book.selected_for(kind, &scope);
        self.persist(book, cx);
        cx.emit(AccountEvent::ScopeChanged { kind, scope, id });
    }
    pub(crate) fn use_global_default(
        &mut self,
        kind: Kind,
        project: String,
        mono: Option<String>,
        session: Option<i64>,
        cx: &mut Context<Self>,
    ) {
        if self.working {
            return;
        }
        let scope = match &mono {
            Some(mono_id) => accounts::Scope::Mono(mono_id.clone()),
            None => accounts::Scope::Project(project.clone()),
        };
        let mut book = self.book.clone();
        book.clear_scope(kind, &scope);
        let id = book.default_account(kind);
        self.persist(book, cx);
        cx.emit(AccountEvent::ScopeChanged {
            kind,
            scope,
            id: id.clone(),
        });
        cx.emit(AccountEvent::Select {
            kind,
            id,
            project,
            mono,
            session,
        });
    }
    #[cfg(test)]
    pub(crate) fn set_default(&mut self, kind: Kind, id: String, cx: &mut Context<Self>) {
        self.set_for_scope(kind, accounts::Scope::Global, id, cx);
    }
    pub(crate) fn choose_and_set_default(
        &mut self,
        kind: Kind,
        id: String,
        project: String,
        mono: Option<String>,
        session: Option<i64>,
        cx: &mut Context<Self>,
    ) {
        if self.working || !self.book.exists(kind, &id) {
            return;
        }
        let active_scope = match &mono {
            Some(mono_id) => accounts::Scope::Mono(mono_id.clone()),
            None => accounts::Scope::Project(project.clone()),
        };
        let mut book = self.book.clone();
        if let Err(error) = book.set_default(kind, &id) {
            self.error = Some(error);
            return;
        }
        // Clear any conflicting override on the active project/Mono so it
        // inherits the new global default while leaving other explicit overrides intact.
        let cleared_active = book.override_for(kind, &active_scope).is_some();
        if cleared_active {
            book.clear_scope(kind, &active_scope);
        }
        self.persist(book, cx);
        cx.emit(AccountEvent::ScopeChanged {
            kind,
            scope: accounts::Scope::Global,
            id: id.clone(),
        });
        if cleared_active {
            cx.emit(AccountEvent::ScopeChanged {
                kind,
                scope: active_scope,
                id: id.clone(),
            });
        }
        cx.emit(AccountEvent::Select {
            kind,
            id,
            project,
            mono,
            session,
        });
    }
    pub(crate) fn start_edit(
        &mut self,
        kind: Kind,
        id: Option<String>,
        surface: Surface,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.working {
            return;
        }
        let value = id
            .as_ref()
            .and_then(|id| self.book.list(kind).into_iter().find(|a| a.id == *id))
            .map(|a| a.label)
            .unwrap_or_default();
        let input = cx.new(|cx| {
            let mut input = Input::field(
                format!(
                    "{} {} account",
                    if id.is_some() { "Rename" } else { "New" },
                    kind.label()
                ),
                "Work or Personal",
                crate::theme::content(0.25),
                cx,
            );
            input.set_font_size(12.);
            input.set_max_chars(48);
            input
        });
        input.update(cx, |input, cx| input.set_text(value, cx));
        let submit = cx.subscribe_in(&input, window, |this, _, _: &input::Submitted, _, cx| {
            this.submit_editor(cx)
        });
        let changed = cx.subscribe(&input, |_, _, _: &input::Changed, cx| cx.notify());
        let previous_focus = window.focused(cx);
        window.focus(&input.read(cx).focus_handle(cx), cx);
        self.editor = Some(Editor {
            kind,
            id,
            input,
            surface,
            previous_focus,
            _submit: submit,
            _changed: changed,
        });
        self.error = None;
        cx.notify();
    }
    fn submit_editor(&mut self, cx: &mut Context<Self>) {
        let Some(editor) = &self.editor else {
            return;
        };
        if self.working {
            return;
        }
        let label = editor.input.read(cx).content.to_string();
        if label.trim().is_empty() {
            return;
        }
        let kind = editor.kind;
        let id = editor.id.clone();
        let mut book = self.book.clone();
        if let Some(id) = id {
            match book.rename(kind, &id, &label) {
                Ok(()) => self.persist(book, cx),
                Err(error) => {
                    self.error = Some(error);
                    cx.notify();
                }
            }
        } else {
            match book.add(kind, &label) {
                Ok(account) => self.begin_auth(
                    kind,
                    &account.id.clone(),
                    AuthAction::SignIn,
                    Some(account),
                    cx,
                ),
                Err(error) => {
                    self.error = Some(error);
                    cx.notify();
                }
            }
        }
    }
    pub(crate) fn begin_auth(
        &mut self,
        kind: Kind,
        id: &str,
        action: AuthAction,
        adding: Option<Account>,
        cx: &mut Context<Self>,
    ) {
        let surface = self
            .editor
            .as_ref()
            .filter(|_| adding.is_some())
            .map_or(Surface::Settings, |editor| editor.surface);
        self.start_auth(kind, id, action, adding, surface, cx);
    }
    pub(crate) fn begin_footer_auth(&mut self, kind: Kind, id: &str, cx: &mut Context<Self>) {
        self.start_auth(kind, id, AuthAction::SignIn, None, Surface::Footer, cx);
    }
    fn start_auth(
        &mut self,
        kind: Kind,
        id: &str,
        action: AuthAction,
        adding: Option<Account>,
        surface: Surface,
        cx: &mut Context<Self>,
    ) {
        if self.working
            || self
                .signin
                .as_ref()
                .is_some_and(|s| !s.complete && s.error.is_none())
        {
            return;
        }
        let surface = if surface == Surface::Settings && adding.is_some() {
            Surface::InlineSettings
        } else {
            surface
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let request = cancel.clone();
        if surface != Surface::Footer || adding.is_some() {
            self.working = true;
        }
        self.error = None;
        let profile = self.profile(id);
        if self.signin.is_none() {
            self.dialog_presented = false;
        }
        if action == AuthAction::SignOut {
            cx.emit(AccountEvent::Removing(kind, id.into()));
        }
        self.signin = Some(SignIn {
            kind,
            profile: profile.clone(),
            action,
            surface,
            cancel: cancel.clone(),
            complete: false,
            error: None,
            adding,
            started: Instant::now(),
        });
        if self.has_modal_auth() {
            cx.emit(AccountEvent::AuthStarted);
        }
        if let Some(editor) = &self.editor {
            editor
                .input
                .update(cx, |input, _| input.set_read_only(true));
        }
        let work = cx.background_executor().spawn(async move {
            if action == AuthAction::SignOut {
                accounts::stop_processes(kind, &profile);
            }
            let result = accounts::authenticate(kind, &profile, action, cancel);
            monocode_core::catalog::invalidate(kind, &profile);
            result
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                let Some(signin) = &mut this.signin else {
                    return;
                };
                let kind = signin.kind;
                let id = signin.profile.id.clone();
                if !Arc::ptr_eq(&signin.cancel, &request) || signin.cancel.load(Ordering::Relaxed) {
                    return;
                }
                if signin.surface != Surface::Footer || signin.adding.is_some() {
                    this.working = false;
                }
                if let Some(editor) = &this.editor {
                    editor
                        .input
                        .update(cx, |input, _| input.set_read_only(false));
                }
                match result {
                    Err(error) => {
                        signin.error = Some(error.clone());
                        if signin.adding.is_some() {
                            this.error = Some(error);
                        }
                    }
                    Ok(()) => {
                        signin.complete = true;
                        let adding = signin.adding.take();
                        if let Some(account) = adding {
                            let mut book = this.book.clone();
                            book.accounts.push(account);
                            this.persist(book, cx);
                        }
                        this.invalidate(kind, &id, cx);
                        cx.emit(AccountEvent::Authenticated(kind, id));
                    }
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }
    fn invalidate(&mut self, kind: Kind, id: &str, cx: &mut Context<Self>) {
        self.reset_actions
            .retain(|key, _| key.kind != kind || key.profile.id != id);
        self.identities.remove(&(kind, id.to_owned()));
        self.identity_loading.remove(&(kind, id.to_owned()));
        *self
            .identity_generation
            .entry((kind, id.to_owned()))
            .or_default() += 1;
        for (key, state) in &mut self.usage {
            if key.kind == kind && key.profile.id == id {
                state.generation += 1;
                state.fetching = false;
                state.snapshot = None;
                state.attempted = None;
            }
        }
        self.refresh(Key::new(kind, self.profile(id), None), true, cx);
        self.identity(kind, id, cx);
    }
    fn remove(&mut self, account: Account, window: &mut Window, cx: &mut Context<Self>) {
        if self.working || account.is_default() {
            return;
        }
        let answer=window.prompt(gpui::PromptLevel::Warning,&format!("Remove “{}”?",account.label),Some("Its stored credentials will be deleted and any running turns for this account will stop. Existing conversations stay in history, but cannot continue until you switch accounts."),&["Remove account","Cancel"],cx);
        cx.spawn_in(window, async move |this, cx| {
            if !matches!(answer.await, Ok(0)) {
                return;
            }
            let _ = this.update(cx, |this, cx| {
                let kind = Kind::from_id(&account.provider);
                let profile = this.profile(&account.id);
                let mut book = this.book.clone();
                if book.remove(kind, &account.id).is_err() {
                    return;
                }
                this.working = true;
                cx.emit(AccountEvent::Removing(kind, account.id.clone()));
                let store = this.store.clone();
                let saved = book.clone();
                let work = cx.background_executor().spawn(async move {
                    accounts::stop_processes(kind, &profile);
                    profile.remove_credentials(kind)?;
                    locked(&store)?.save_provider_accounts(&saved)
                });
                cx.spawn(async move |this, cx| {
                    let result = work.await;
                    let _ = this.update(cx, |this, cx| {
                        this.working = false;
                        match result {
                            Ok(()) => {
                                this.book = book;
                                this.usage.retain(|key, _| {
                                    key.kind != kind || key.profile.id != account.id
                                });
                                this.reset_actions.retain(|key, _| {
                                    key.kind != kind || key.profile.id != account.id
                                });
                                this.identities.remove(&(kind, account.id));
                                cx.emit(AccountEvent::Updated);
                            }
                            Err(error) => this.error = Some(error),
                        }
                        cx.notify();
                    });
                })
                .detach();
                cx.notify();
            });
        })
        .detach();
    }
}
impl Accounts {
    /// Monocode came back to the front while a browser sign-in is still
    /// waiting. A finished login reaches the CLI within a second or two, so if
    /// it is still waiting after a short grace the browser was closed or
    /// abandoned: reset to Sign in instead of waiting out the CLI's 10 minutes.
    pub(crate) fn app_reactivated(&mut self, cx: &mut Context<Self>) {
        let Some(signin) = &self.signin else {
            return;
        };
        if signin.complete
            || signin.error.is_some()
            || signin.action != AuthAction::SignIn
            || signin.started.elapsed() < Duration::from_secs(2)
        {
            return;
        }
        let attempt = signin.cancel.clone();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_secs(5)).await;
            let _ = this.update(cx, |this, cx| {
                let waiting = this.signin.as_ref().is_some_and(|s| {
                    Arc::ptr_eq(&s.cancel, &attempt) && !s.complete && s.error.is_none()
                });
                if waiting {
                    this.cancel_auth(cx);
                }
            });
        })
        .detach();
    }
}
impl Drop for Accounts {
    fn drop(&mut self) {
        if let Some(signin) = &self.signin {
            signin.cancel.store(true, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_cache_preserves_stale_data_on_errors_and_separates_accounts_and_pi_billing() {
        let snapshot = Snapshot {
            windows: vec![usage::Window {
                used_percent: 40.,
                minutes: 300,
                resets_at: None,
            }],
            ..Default::default()
        };
        let mut state = Cached::default();
        state.complete(Ok(snapshot));
        state.complete(Err(FetchError {
            message: "Offline".into(),
            unavailable: false,
        }));
        assert_eq!(
            state.snapshot.as_ref().unwrap().windows[0].used_percent,
            40.
        );
        state.complete(Err(FetchError {
            message: "Not signed in".into(),
            unavailable: true,
        }));
        assert!(state.snapshot.is_none());
        assert_ne!(
            Key::new(Kind::Codex, Profile::new("a", Path::new("/fixture")), None),
            Key::new(Kind::Codex, Profile::new("b", Path::new("/fixture")), None)
        );
        assert_eq!(
            Key::new(Kind::Pi, Profile::default(), Some("anthropic/model-a")),
            Key::new(Kind::Pi, Profile::default(), Some("pi:anthropic/model-b"))
        );
        assert_ne!(
            Key::new(Kind::Pi, Profile::default(), Some("anthropic/model")),
            Key::new(Kind::Pi, Profile::default(), Some("openai-codex/model"))
        );
    }

    #[gpui::test]
    fn compact_status_maps_usage_tones_and_omits_unprobed_or_unknown_states(
        cx: &mut gpui::TestAppContext,
    ) {
        let store = std::sync::Arc::new(std::sync::Mutex::new(
            monocode_core::store::Store::open(Path::new(":memory:")).unwrap(),
        ));
        let center =
            cx.new(|cx| Accounts::new(PathBuf::from("/fixture"), Book::default(), store, cx));
        center.update(cx, |accounts, _| {
            let id = monocode_core::accounts::DEFAULT;
            let key = Key::new(Kind::Claude, accounts.profile(id), None);

            // Unprobed account has no entry -> None.
            assert_eq!(accounts.compact_status(Kind::Claude, id), None);

            // Entry exists but not fetching and no snapshot/error -> None.
            accounts.usage.insert(key.clone(), Cached::default());
            assert_eq!(accounts.compact_status(Kind::Claude, id), None);

            // Actively fetching -> Checking….
            accounts.usage.insert(
                key.clone(),
                Cached {
                    fetching: true,
                    ..Default::default()
                },
            );
            assert_eq!(
                accounts.compact_status(Kind::Claude, id),
                Some((Tone::Checking, "Checking…".into()))
            );

            // Error with no snapshot -> Unknown -> None.
            accounts.usage.insert(
                key.clone(),
                Cached {
                    error: Some(FetchError {
                        message: "Offline".into(),
                        unavailable: false,
                    }),
                    ..Default::default()
                },
            );
            assert_eq!(accounts.compact_status(Kind::Claude, id), None);

            // >20% headroom -> Ready.
            accounts.usage.insert(
                key.clone(),
                Cached {
                    snapshot: Some(Snapshot {
                        windows: vec![usage::Window {
                            used_percent: 40.,
                            minutes: 300,
                            resets_at: None,
                        }],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            );
            assert_eq!(
                accounts.compact_status(Kind::Claude, id),
                Some((Tone::Ready, "Ready".into()))
            );

            // <=20% headroom -> Low with percent left.
            accounts.usage.insert(
                key.clone(),
                Cached {
                    snapshot: Some(Snapshot {
                        windows: vec![usage::Window {
                            used_percent: 85.,
                            minutes: 300,
                            resets_at: None,
                        }],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            );
            assert_eq!(
                accounts.compact_status(Kind::Claude, id),
                Some((Tone::Low, "15% left".into()))
            );

            // 0% headroom -> Exhausted.
            accounts.usage.insert(
                key,
                Cached {
                    snapshot: Some(Snapshot {
                        windows: vec![usage::Window {
                            used_percent: 100.,
                            minutes: 300,
                            resets_at: None,
                        }],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            );
            assert_eq!(
                accounts.compact_status(Kind::Claude, id),
                Some((Tone::Exhausted, "Exhausted".into()))
            );
        });
    }

    #[test]
    fn failed_fetch_without_snapshot_retries_with_exponential_backoff() {
        let mut cached = Cached::default();
        assert_eq!(cached.retry_after(), None);

        // No subscription / sign-in required is an answer, not a passing failure.
        cached.complete(Err(FetchError {
            message: "No usage.".into(),
            unavailable: true,
        }));
        assert_eq!(cached.retry_after(), None);

        // Passing failure without prior snapshot backs off 30s -> 60s -> 120s ... capped at 900s.
        let mut cached = Cached::default();
        cached.complete(Err(FetchError {
            message: "Antigravity usage request timed out.".into(),
            unavailable: false,
        }));
        assert_eq!(cached.retry_after(), Some(FAILED_RETRY));
        cached.complete(Err(FetchError {
            message: "busy".into(),
            unavailable: false,
        }));
        assert_eq!(cached.retry_after(), Some(FAILED_RETRY * 2));
        for _ in 0..10 {
            cached.complete(Err(FetchError {
                message: "busy".into(),
                unavailable: false,
            }));
        }
        assert_eq!(cached.retry_after(), Some(REFRESH_INTERVAL));

        // A succeeding fetch clears failure count and reverts to normal refresh interval.
        cached.complete(Ok(Snapshot::default()));
        assert_eq!(cached.failures, 0);
        assert_eq!(cached.retry_after(), None);

        // A passing failure while showing a stale snapshot keeps normal interval.
        cached.complete(Err(FetchError {
            message: "offline".into(),
            unavailable: false,
        }));
        assert_eq!(cached.retry_after(), None);
    }
}
