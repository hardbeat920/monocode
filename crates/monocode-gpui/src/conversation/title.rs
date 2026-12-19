//! Background session names never join or rewrite the user's provider history.
use super::*;
use monocode_core::session_title::{TextModel, display_title, seed, supports};

fn build_background_text_candidates(
    session_kind: Kind,
    session_account: monocode_core::accounts::Profile,
    chosen: Option<(Kind, Option<String>)>,
    removed_providers: &[String],
    mut account_for: impl FnMut(Kind) -> monocode_core::accounts::Profile,
) -> Vec<TextModel> {
    let mut candidates = Vec::new();
    let mut seen_kinds = Vec::new();
    if let Some((chosen_kind, model)) = chosen
        && supports(chosen_kind)
    {
        let account = if chosen_kind == session_kind {
            session_account.clone()
        } else {
            account_for(chosen_kind)
        };
        candidates.push(TextModel {
            kind: chosen_kind,
            model,
            account,
        });
        seen_kinds.push(chosen_kind);
    }
    if supports(session_kind) && !seen_kinds.contains(&session_kind) {
        seen_kinds.push(session_kind);
        candidates.push(TextModel::automatic(session_kind, session_account));
    }
    for fallback in [Kind::Claude, Kind::Codex, Kind::Antigravity]
        .into_iter()
        .chain(Kind::ALL)
    {
        if !supports(fallback)
            || seen_kinds.contains(&fallback)
            || removed_providers.iter().any(|id| id == fallback.id())
        {
            continue;
        }
        seen_kinds.push(fallback);
        candidates.push(TextModel::automatic(fallback, account_for(fallback)));
    }
    candidates
}

impl Conversation {
    /// The background model picked in Settings, else this session's harness.
    /// Only the session's own provider reuses the session's account.
    pub(super) fn background_text_model(&self, cx: &gpui::App) -> TextModel {
        let kind = Kind::from_id(&self.summary.provider);
        let account = self.settings.account.clone();
        let chosen = cx
            .try_global::<crate::settings::Preferences>()
            .and_then(|p| p.background_text_model());
        match chosen {
            Some((chosen, model)) => TextModel {
                account: if chosen == kind {
                    account
                } else {
                    crate::accounts::get(cx)
                        .map(|center| center.read(cx).selected(chosen, &self.summary.cwd))
                        .unwrap_or_default()
                },
                kind: chosen,
                model,
            },
            None => TextModel::automatic(kind, account),
        }
    }
    /// Ordered background title candidates: explicit Settings pick first, then
    /// this session's own harness, then other installed supported harnesses as
    /// automatic fallback (skipping removed providers).
    pub(super) fn background_text_candidates(&self, cx: &gpui::App) -> Vec<TextModel> {
        let kind = Kind::from_id(&self.summary.provider);
        let account = self.settings.account.clone();
        let prefs = cx.try_global::<crate::settings::Preferences>();
        let chosen = prefs.and_then(|p| p.background_text_model());
        let removed = prefs
            .map(|p| p.removed_providers.as_slice())
            .unwrap_or_default();
        let cwd = &self.summary.cwd;
        let center = crate::accounts::get(cx);
        build_background_text_candidates(kind, account, chosen, removed, |candidate| {
            center
                .as_ref()
                .map(|c| c.read(cx).selected(candidate, cwd))
                .unwrap_or_default()
        })
    }
    /// Tauri's sessionDisplayTitle: the harness prefix belongs to persistence,
    /// while every conversation headline shows only the user's title.
    pub(crate) fn display_title(&self) -> String {
        display_title(&self.summary.title, &self.summary.provider).replace('\n', " ")
    }
    pub(crate) fn rename(&mut self, title: String, cx: &mut Context<Self>) {
        self.cancel_title_generation();
        self.summary.title = title;
        cx.emit(SessionChanged);
        cx.notify();
    }
    pub(super) fn cancel_title_generation(&mut self) {
        if let Some(cancel) = self.title_cancel.take() {
            cancel.store(true, Ordering::Relaxed);
        }
    }
    pub(super) fn generate_title(&mut self, message: &str, cx: &mut Context<Self>) {
        if self.summary.has_messages
            || self.settings.mono.is_some()
            || self.summary.title
                != format!(
                    "New {} session",
                    Kind::from_id(&self.summary.provider).label()
                )
        {
            return;
        }
        self.cancel_title_generation();
        let placeholder = self.summary.title.clone();
        let seed = seed(message);
        if seed.is_empty() {
            return;
        }
        self.summary.title = seed.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        self.title_cancel = Some(cancel.clone());
        let candidates = self.background_text_candidates(cx);
        let cwd = self
            .settings
            .worktree_cwd
            .clone()
            .unwrap_or_else(|| self.summary.cwd.clone());
        let message = message.to_owned();
        let id = self.summary.id;
        let store = self.store.clone();
        let expected = seed.clone();
        let flag = cancel.clone();
        let work = cx.background_executor().spawn(async move {
            // Persist the fallback before generation so a fast response cannot
            // race its initial write, and never overwrite a saved manual name.
            let titled = locked(&store)
                .and_then(|s| s.replace_title(id, &placeholder, &expected))
                .unwrap_or(false);
            // GPUI unit tests use synthetic conversations. Live-provider checks
            // are opt-in; the core runner is tested with isolated CLI fixtures.
            let generated = if !titled || cfg!(test) {
                None
            } else {
                monocode_core::session_title::generate_first_available(
                    &candidates,
                    Path::new(&cwd),
                    &message,
                    flag,
                )
            };
            // Tauri's resolveLinkedWorkItem: a pasted issue or PR links the
            // session even when a manual name kept the title. Tests never shell
            // out to `gh`, so they only see pasted URLs.
            let linked = if cfg!(test) {
                monocode_core::session_groups::parse_github_work_item(&message)
            } else {
                monocode_core::session_groups::resolve_work_item(
                    &message,
                    Path::new(&cwd),
                    generated.as_ref().and_then(|g| g.work_item.as_ref()),
                )
            };
            (generated, linked)
        });
        cx.spawn(async move |this, cx| {
            let (generated, linked) = work.await;
            let _ = this.update(cx, |this, cx| {
                if !cancel.load(Ordering::Relaxed)
                    && let Some(generated) = generated
                {
                    this.apply_generated_title(&seed, generated.title, cx);
                }
                if let Some(item) = linked {
                    this.link_first_work_item(item, cx);
                }
            });
        })
        .detach();
    }
    /// Links only an unlinked session: a manual or inbox link always wins.
    fn link_first_work_item(
        &mut self,
        item: monocode_core::session_groups::WorkItem,
        cx: &mut Context<Self>,
    ) {
        if self.summary.work_item.is_some() {
            return;
        }
        self.summary.work_item = Some(item.clone());
        let store = self.store.clone();
        let id = self.summary.id;
        cx.background_executor()
            .spawn(async move {
                let _ = locked(&store).and_then(|s| s.set_work_item(id, Some(&item)));
            })
            .detach();
        cx.emit(SessionChanged);
        cx.notify();
    }
    pub(super) fn apply_generated_title(
        &mut self,
        seed: &str,
        title: String,
        cx: &mut Context<Self>,
    ) {
        if self.summary.title != seed {
            return;
        }
        self.summary.title = title.clone();
        let store = self.store.clone();
        let id = self.summary.id;
        let seed = seed.to_owned();
        cx.background_executor()
            .spawn(async move {
                let _ = locked(&store).and_then(|s| s.replace_title(id, &seed, &title));
            })
            .detach();
        cx.emit(SessionChanged);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn presentation_removes_only_the_sessions_own_canonical_provider_prefix() {
        assert_eq!(display_title("codex · Fix sidebar", "codex"), "Fix sidebar");
        assert_eq!(
            display_title("claude · Fix sidebar", "claude"),
            "Fix sidebar"
        );
        assert_eq!(
            display_title("claude · Notes about Claude", "codex"),
            "claude · Notes about Claude"
        );
        assert_eq!(
            display_title("My codex · notes", "codex"),
            "My codex · notes"
        );
        assert_eq!(
            display_title("New feature proposal", "codex"),
            "New feature proposal"
        );
        for title in ["codex", "Codex", "New Codex session"] {
            assert_eq!(display_title(title, "codex"), "New session");
        }
    }
    #[gpui::test]
    fn late_generated_titles_preserve_manual_names_and_conversation_history(
        cx: &mut gpui::TestAppContext,
    ) {
        let store = Arc::new(std::sync::Mutex::new(
            monocode_core::store::Store::open(Path::new(":memory:")).unwrap(),
        ));
        let summary = locked(&store).unwrap().create("codex", "/tmp").unwrap();
        let id = summary.id;
        let view = cx.new(|cx| Conversation::new(summary, store.clone(), cx));
        view.update(cx, |v, cx| {
            v.summary.title = "The first prompt".into();
            v.apply_generated_title("The first prompt", "Improve session filtering".into(), cx);
        });
        cx.run_until_parked();
        view.update(cx, |v, cx| {
            assert_eq!(v.summary.title, "Improve session filtering");
            let cancelled = Arc::new(AtomicBool::new(false));
            v.title_cancel = Some(cancelled.clone());
            v.rename("My session name".into(), cx);
            assert!(cancelled.load(Ordering::Relaxed));
            v.apply_generated_title(
                "Improve session filtering",
                "Late generated title".into(),
                cx,
            );
            assert_eq!(v.summary.title, "My session name");
        });
        assert!(locked(&store).unwrap().load(id).unwrap().rows.is_empty());
    }
    #[gpui::test]
    fn first_prompts_link_a_pasted_pull_request_without_replacing_a_link(
        cx: &mut gpui::TestAppContext,
    ) {
        let store = Arc::new(std::sync::Mutex::new(
            monocode_core::store::Store::open(Path::new(":memory:")).unwrap(),
        ));
        let prompt = "hey lets review this pr\n\nhttps://github.com/acme/app/pull/1142 its for the native one";
        let fresh = |cx: &mut gpui::TestAppContext| {
            let mut summary = locked(&store).unwrap().create("codex", "/tmp").unwrap();
            summary.title = "New Codex session".into();
            locked(&store)
                .unwrap()
                .title(summary.id, &summary.title)
                .unwrap();
            cx.new(|cx| Conversation::new(summary, store.clone(), cx))
        };

        let view = fresh(cx);
        view.update(cx, |v, cx| v.generate_title(prompt, cx));
        cx.run_until_parked();
        let id = view.read_with(cx, |v, _| v.summary.id);
        let linked = view
            .read_with(cx, |v, _| v.summary.work_item.clone())
            .unwrap();
        assert_eq!((linked.kind.as_str(), linked.number), ("pr", 1142));
        assert_eq!(linked.url, "https://github.com/acme/app/pull/1142");
        let saved = locked(&store).unwrap().sessions().unwrap();
        let saved = saved.into_iter().find(|s| s.id == id).unwrap();
        assert_eq!(saved.work_item, Some(linked));

        let view = fresh(cx);
        let manual = monocode_core::session_groups::parse_github_work_item(
            "https://github.com/a/b/issues/7",
        );
        view.update(cx, |v, cx| {
            v.summary.work_item = manual.clone();
            v.generate_title(prompt, cx);
        });
        cx.run_until_parked();
        assert_eq!(
            view.read_with(cx, |v, _| v.summary.work_item.clone()),
            manual
        );
    }

    #[test]
    fn background_text_candidates_prefer_choice_then_session_then_fallbacks() {
        let session_account =
            monocode_core::accounts::Profile::new("session-acct", Path::new("/accounts"));
        let fallback_account = |kind: Kind| {
            monocode_core::accounts::Profile::new(
                &format!("{}-acct", kind.id()),
                Path::new("/accounts"),
            )
        };

        // Automatic on Antigravity starts with Antigravity (using the session's
        // account) and then lists fallback harnesses with their own accounts.
        let candidates = build_background_text_candidates(
            Kind::Antigravity,
            session_account.clone(),
            None,
            &["codex".into()],
            fallback_account,
        );
        assert_eq!(candidates[0].kind, Kind::Antigravity);
        assert_eq!(candidates[0].account, session_account);
        assert_eq!(candidates[1].kind, Kind::Claude);
        assert_eq!(candidates[1].account.id, "claude-acct");
        assert!(candidates.iter().all(|c| c.kind != Kind::Codex));

        // Automatic on an unsupported provider (Hermes) skips Hermes and falls
        // back directly to supported providers.
        let hermes = build_background_text_candidates(
            Kind::Hermes,
            session_account.clone(),
            None,
            &[],
            fallback_account,
        );
        assert_eq!(hermes[0].kind, Kind::Claude);
        assert_eq!(hermes[1].kind, Kind::Codex);
        assert_eq!(hermes[2].kind, Kind::Antigravity);
        assert!(hermes.iter().all(|c| c.kind != Kind::Hermes));

        // Explicit Settings pick wins first without duplicating its kind later.
        let explicit = build_background_text_candidates(
            Kind::Antigravity,
            session_account.clone(),
            Some((Kind::Codex, Some("gpt-5.6-luna".into()))),
            &[],
            fallback_account,
        );
        assert_eq!(explicit[0].kind, Kind::Codex);
        assert_eq!(explicit[0].model.as_deref(), Some("gpt-5.6-luna"));
        assert_eq!(explicit[0].account.id, "codex-acct");
        assert_eq!(explicit[1].kind, Kind::Antigravity);
        assert_eq!(explicit[1].account, session_account);
        assert_eq!(explicit.iter().filter(|c| c.kind == Kind::Codex).count(), 1);
    }

    #[gpui::test]
    fn scrawl_first_prompt_seeds_spoken_text_instead_of_capture_header(
        cx: &mut gpui::TestAppContext,
    ) {
        let store = Arc::new(std::sync::Mutex::new(
            monocode_core::store::Store::open(Path::new(":memory:")).unwrap(),
        ));
        let mut summary = locked(&store)
            .unwrap()
            .create("antigravity", "/tmp")
            .unwrap();
        summary.title = "New Antigravity session".into();
        locked(&store)
            .unwrap()
            .title(summary.id, &summary.title)
            .unwrap();
        let view = cx.new(|cx| Conversation::new(summary, store.clone(), cx));
        let prompt = "[scrawl 0:14 · Monocode Native · /tmp/capture.scrawl]\nOpen contact-sheet.png and frames/ in that folder before changing anything.\nCropped to: the activity in Monocode Native\n- #1 (0:01) “Propose a thread renaming feature like T3 Code.”";
        view.update(cx, |v, cx| v.generate_title(prompt, cx));
        cx.run_until_parked();
        assert_eq!(
            view.read_with(cx, |v, _| v.summary.title.clone()),
            "Propose a thread renaming feature like T3"
        );
    }
}
