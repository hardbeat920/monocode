use super::*;
use crate::accounts::{AccountEvent, Key};
use crate::notifications::account_usage::{Alert, Alternative, Level};
impl Shell {
    pub(super) fn observe_accounts(&mut self, cx: &mut Context<Self>) {
        let Some(center) = crate::accounts::get(cx) else {
            return;
        };
        self.observations.push(cx.observe(&center, |this, _, cx| {
            this.sync_account_usage_notice(cx);
            cx.notify();
        }));
        self.observations.push(cx.subscribe(
            &center,
            |this, _, event: &AccountEvent, cx| match event {
                AccountEvent::Select {
                    kind,
                    id,
                    project,
                    mono,
                    session,
                } => {
                    this.select_provider_account(*kind, id, project, mono.as_deref(), *session, cx)
                }
                AccountEvent::ScopeChanged { kind, scope, id } => {
                    this.apply_scoped_provider_account(*kind, scope, id, cx);
                }
                AccountEvent::Removing(kind, id) => {
                    for view in this.sessions.values() {
                        if view.read(cx).summary.provider == kind.id()
                            && view.read(cx).settings.account.id == *id
                        {
                            view.update(cx, |v, cx| v.account_unavailable(cx));
                        }
                    }
                    if let Some(monos) = &this.monos {
                        monos.update(cx, |m, cx| m.account_changed(*kind, id, true, cx));
                    }
                    this.sync_account_usage_notice(cx);
                }
                AccountEvent::Authenticated(kind, id) => {
                    for view in this.sessions.values() {
                        if view.read(cx).summary.provider == kind.id()
                            && view.read(cx).settings.account.id == *id
                        {
                            view.update(cx, |v, cx| v.account_authenticated(cx));
                        }
                    }
                    if let Some(monos) = &this.monos {
                        monos.update(cx, |m, cx| m.account_changed(*kind, id, false, cx));
                    }
                    this.update_usage_provider(cx);
                }
                AccountEvent::Updated => this.update_usage_provider(cx),
                AccountEvent::PickerDismiss | AccountEvent::AuthStarted => {}
                AccountEvent::Manage => {
                    cx.spawn(async move |this, cx| {
                        let _ = this.update_in(cx, |this, window, cx| {
                            this.open_settings(crate::settings::Section::Providers, window, cx)
                        });
                    })
                    .detach();
                }
            },
        ));
    }

    fn apply_scoped_provider_account(
        &mut self,
        kind: Kind,
        scope: &monocode_core::accounts::Scope,
        id: &str,
        cx: &mut Context<Self>,
    ) {
        let Some(center) = crate::accounts::get(cx) else {
            return;
        };
        if !center.read(cx).book.exists(kind, id) {
            return;
        }
        let (profile, book) = {
            let center = center.read(cx);
            (center.profile(id), center.book.clone())
        };
        match scope {
            monocode_core::accounts::Scope::Global => {
                let blank_sessions: Vec<_> = self
                    .sessions
                    .values()
                    .filter(|view| {
                        let current = view.read(cx);
                        current.summary.provider == kind.id()
                            && !current.is_remote()
                            && !current.busy
                            && !current.summary.has_messages
                            && current.settings.account.id != id
                            && current.account_recovery_limit(cx).is_none()
                            && book.project_override(kind, &current.summary.cwd).is_none()
                    })
                    .cloned()
                    .collect();
                for view in blank_sessions {
                    let profile = profile.clone();
                    view.update(cx, |v, cx| v.set_blank_account(profile, cx));
                }
                if let Some(monos) = &self.monos {
                    monos.update(cx, |m, cx| m.apply_global_account(kind, profile, &book, cx));
                }
            }
            monocode_core::accounts::Scope::Project(project) => {
                let target_key = monocode_core::accounts::project_key(project);
                let blank_sessions: Vec<_> = self
                    .sessions
                    .values()
                    .filter(|view| {
                        let current = view.read(cx);
                        current.summary.provider == kind.id()
                            && !current.is_remote()
                            && !current.busy
                            && !current.summary.has_messages
                            && current.settings.account.id != id
                            && current.account_recovery_limit(cx).is_none()
                            && monocode_core::accounts::project_key(&current.summary.cwd)
                                == target_key
                    })
                    .cloned()
                    .collect();
                for view in blank_sessions {
                    let profile = profile.clone();
                    view.update(cx, |v, cx| v.set_blank_account(profile, cx));
                }
            }
            monocode_core::accounts::Scope::Mono(mono_id) => {
                if let Some(monos) = &self.monos {
                    monos.update(cx, |m, cx| {
                        m.apply_account(mono_id, kind, profile, true, cx)
                    });
                }
            }
        }
        self.update_usage_provider(cx);
    }

    pub(super) fn sync_account_usage_notice(&self, cx: &mut Context<Self>) {
        let Some(center) = crate::accounts::get(cx) else {
            self.notification_state
                .account_usage
                .update(cx, |notice, cx| notice.set_alert(None, cx));
            return;
        };
        let Some(view) = self.active_usage_view(cx) else {
            self.notification_state
                .account_usage
                .update(cx, |notice, cx| notice.set_alert(None, cx));
            return;
        };
        let mono = self.active_usage_mono(cx);
        let (kind, account_id, project, session, usage_limit) = {
            let view = view.read(cx);
            if view.is_remote() {
                self.notification_state
                    .account_usage
                    .update(cx, |notice, cx| notice.set_alert(None, cx));
                return;
            }
            (
                Kind::from_id(&view.summary.provider),
                view.settings.account.id.clone(),
                view.summary.cwd.clone(),
                Some(view.summary.id),
                view.settings.usage_limit.clone(),
            )
        };
        if !monocode_core::accounts::supports_profiles(kind) {
            self.notification_state
                .account_usage
                .update(cx, |notice, cx| notice.set_alert(None, cx));
            return;
        }
        let now = monocode_core::usage::now_ms();
        let (alert, recovered, needs_sibling_load) = {
            let center = center.read(cx);
            let accounts = center.book.list(kind);
            let has_other_accounts = accounts.iter().any(|a| a.id != account_id);
            let account_label = accounts
                .iter()
                .find(|a| a.id == account_id)
                .map(|a| a.label.clone())
                .unwrap_or_else(|| "Account".into());
            let key = Key::new(kind, center.profile(&account_id), None);
            let snapshot = center.usage.get(&key).and_then(|u| u.snapshot.as_ref());
            let snapshot_headroom = snapshot.and_then(|s| s.headroom(now));
            let limit_active = usage_limit
                .as_ref()
                .is_some_and(|limit| limit.resets_at.is_none_or(|at| at > now));

            let triggered = if snapshot_headroom.is_some_and(|h| h <= 0.) || limit_active {
                let resets_at = usage_limit
                    .as_ref()
                    .and_then(|l| l.resets_at)
                    .or_else(|| snapshot.and_then(|s| s.exhausted_reset()));
                Some((Level::Exhausted, 0., resets_at))
            } else if let Some(headroom) = snapshot_headroom.filter(|h| *h <= 20.) {
                let resets_at = snapshot.and_then(|s| s.tightest_reset(now));
                Some((Level::Low, headroom, resets_at))
            } else {
                None
            };

            if let Some((level, headroom, resets_at)) = triggered {
                let default_id = center.book.default_account(kind);
                let alternative = center
                    .best_alternative_for_headroom(kind, &account_id, headroom, now)
                    .map(|(account, alt_headroom)| Alternative {
                        is_default: account.id == default_id,
                        id: account.id,
                        label: account.label,
                        headroom: alt_headroom,
                    });
                let checking_others = has_other_accounts
                    && alternative.is_none()
                    && accounts.iter().any(|a| {
                        a.id != account_id
                            && center
                                .usage
                                .get(&Key::new(kind, center.profile(&a.id), None))
                                .is_some_and(|u| u.fetching)
                    });
                let needs_sibling_load = has_other_accounts
                    && accounts.iter().any(|a| {
                        a.id != account_id
                            && !center.usage.contains_key(&Key::new(
                                kind,
                                center.profile(&a.id),
                                None,
                            ))
                    });
                (
                    Some(Alert {
                        kind,
                        account_id: account_id.clone(),
                        account_label,
                        level,
                        headroom,
                        resets_at,
                        project,
                        mono,
                        session,
                        alternative,
                        has_other_accounts,
                        checking_others,
                    }),
                    false,
                    needs_sibling_load,
                )
            } else {
                (None, snapshot_headroom.is_some_and(|h| h > 20.), false)
            }
        };

        if recovered {
            self.notification_state
                .account_usage
                .update(cx, |notice, cx| {
                    notice.account_recovered(kind, &account_id, cx);
                });
        }
        self.notification_state
            .account_usage
            .update(cx, |notice, cx| notice.set_alert(alert, cx));

        if needs_sibling_load {
            let center = center.clone();
            cx.defer(move |cx| {
                center.update(cx, |center, cx| center.load_provider(kind, false, cx));
            });
        }
    }
    fn select_provider_account(
        &mut self,
        kind: Kind,
        id: &str,
        project: &str,
        mono: Option<&str>,
        session: Option<i64>,
        cx: &mut Context<Self>,
    ) {
        let Some(center) = crate::accounts::get(cx) else {
            return;
        };
        if !center.read(cx).book.exists(kind, id) {
            return;
        }
        let profile = center.read(cx).profile(id);
        let view = mono
            .and_then(|mono_id| self.monos.as_ref()?.read(cx).open_chat(mono_id))
            .or_else(|| session.and_then(|id| self.sessions.get(&id).cloned()))
            .or_else(|| {
                self.monos
                    .as_ref()
                    .and_then(|m| m.read(cx).chat())
                    .filter(|v| Some(v.read(cx).summary.id) == session)
            });
        let Some(view) = view else {
            return;
        };
        let current = view.read(cx);
        if current.summary.provider != kind.id()
            || (mono.is_none()
                && monocode_core::accounts::project_key(&current.summary.cwd)
                    != monocode_core::accounts::project_key(project))
        {
            return;
        }
        // The footer can be used while a restored/evicted conversation is
        // loading. Resolve its actual account and terminal error before
        // deciding whether the selection needs a new conversation.
        if current.needs_history_restore() {
            let owner = cx.weak_entity();
            let id = id.to_owned();
            let project = project.to_owned();
            let mono = mono.map(str::to_owned);
            let session = Some(current.summary.id);
            view.update(cx, |view, cx| {
                view.defer_history_action(
                    move |_, cx| {
                        cx.defer(move |cx| {
                            let _ = owner.update(cx, |shell, cx| {
                                shell.select_provider_account(
                                    kind,
                                    &id,
                                    &project,
                                    mono.as_deref(),
                                    session,
                                    cx,
                                )
                            });
                        });
                    },
                    cx,
                );
            });
            return;
        }
        if current.settings.account.id == id {
            return;
        }
        // An idle conversation moves to the account in place, limited or not.
        // Only a running turn on a workspace session falls through to a fresh session.
        if !current.busy {
            if current.summary.has_messages || current.account_recovery_limit(cx).is_some() {
                view.update(cx, |v, cx| v.switch_account(profile, cx));
            } else {
                view.update(cx, |v, cx| v.set_blank_account(profile, cx));
                self.update_usage_provider(cx);
            }
            return;
        }
        if mono.is_some() || current.settings.mono.is_some() {
            return;
        }
        let mut settings = current.settings.clone();
        settings.account = profile;
        settings.mono = None;
        settings.usage_limit = None;
        settings.handoff = None;
        settings.turns.clear();
        settings.operator_enabled = false;
        settings.revision = 0;
        let cwd = current.summary.cwd.clone();
        let store = self.store.clone();
        let revision = self.navigation_revision;
        let work = cx.background_executor().spawn(async move {
            let store = locked(&store)?;
            let summary = store.create(kind.id(), &cwd)?;
            store.save_agent_settings(summary.id, &settings)?;
            Ok::<_, String>((summary, settings))
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update_in(cx, |this, window, cx| match result {
                Ok((summary, settings)) => {
                    let id = summary.id;
                    this.add(summary, cx);
                    this.sessions[&id].update(cx, |v, cx| v.install_transfer(settings, None, cx));
                    if this.navigation_revision == revision {
                        this.activate_session(id, window, cx);
                    } else {
                        this.invalidate_chrome(cx);
                        cx.notify();
                    }
                }
                Err(error) => {
                    this.error = Some(error);
                    cx.notify();
                }
            });
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account_switch(cx: &mut gpui::TestAppContext, carry: bool, cold: bool, limited: bool) {
        use monocode_core::{accounts::Profile, transcript::Row};
        let (window, _, id) = crate::shell::tests::window(cx);
        let (target, destination, original_count, active, tab_count) = window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let (source, target) = center.update(cx, |center, _| {
                    (
                        center.book.add(Kind::Claude, "Limited").unwrap(),
                        center.book.add(Kind::Claude, "Available").unwrap(),
                    )
                });
                let root = center.read(cx).root.clone();
                let source = Profile::new(&source.id, &root);
                let destination = Profile::new(&target.id, &root)
                    .home(Kind::Claude)
                    .unwrap()
                    .join("projects/-fixture/saved-thread.jsonl");
                if carry {
                    let transcript = source
                        .home(Kind::Claude)
                        .unwrap()
                        .join("projects/-fixture/saved-thread.jsonl");
                    std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
                    std::fs::write(transcript, "{\"conversation\":\"original\"}\n").unwrap();
                }
                let mut rows = vec![
                    Row {
                        role: "user".into(),
                        text: "Finish the integration".into(),
                        first: true,
                        sent_at: None,
                    },
                    Row {
                        role: "assistant".into(),
                        text: "The integration is partly implemented".into(),
                        first: true,
                        sent_at: None,
                    },
                ];
                if limited {
                    // Older native saves persisted this as a system notice and
                    // have no structured usage_limit setting.
                    rows.push(Row {
                        role: "system".into(),
                        text: "rate_limit".into(),
                        first: true,
                        sent_at: None,
                    });
                }
                {
                    let mut store = locked(&shell.store).unwrap();
                    store.save_provider_accounts(&center.read(cx).book).unwrap();
                    store.provider_id(id, "saved-thread").unwrap();
                    store.write_rows(id, 0, &rows).unwrap();
                }
                shell.sessions[&id].update(cx, |view, cx| {
                    let mut settings = view.settings.clone();
                    settings.account = source;
                    // Block provider launch at preflight: these tests exercise the
                    // account transfer and routing without making a live request.
                    settings.worktree_removed = true;
                    view.install_transfer(settings, None, cx);
                    view.summary.has_messages = true;
                    view.summary.provider_id = Some("saved-thread".into());
                    view.transcript.update(cx, |v, cx| {
                        if cold {
                            v.visible(false, cx);
                        }
                        v.patch(0, rows, cx);
                    });
                    assert!(view.settings.usage_limit.is_none());
                    if cold {
                        assert!(view.unload_history(cx));
                    }
                });
                let state = (
                    target.id.clone(),
                    destination,
                    shell.sessions.len(),
                    shell.workspace.active,
                    shell.workspace.tabs.len(),
                );
                center.update(cx, |center, cx| {
                    center.choose(
                        Kind::Claude,
                        target.id,
                        "/work/monocode".into(),
                        None,
                        Some(id),
                        cx,
                    );
                });
                state
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |shell, _, cx| {
                assert_eq!(shell.sessions.len(), original_count);
                assert_eq!(
                    locked(&shell.store).unwrap().sessions().unwrap().len(),
                    original_count
                );
                assert_eq!(shell.workspace.active, active);
                assert_eq!(shell.workspace.tabs.len(), tab_count);
                let view = shell.sessions[&id].read(cx);
                assert_eq!(view.summary.id, id);
                assert_eq!(view.settings.account.id, target);
                assert!(
                    view.transcript
                        .read(cx)
                        .source_rows()
                        .iter()
                        .any(|row| row.text == "The integration is partly implemented")
                );
                if carry {
                    assert_eq!(view.summary.provider_id.as_deref(), Some("saved-thread"));
                    assert!(view.settings.pending_provider_switch.is_none());
                    assert!(view.settings.handoff.is_none());
                    assert_eq!(
                        std::fs::read_to_string(&destination).unwrap(),
                        "{\"conversation\":\"original\"}\n"
                    );
                } else {
                    assert!(view.summary.provider_id.is_none());
                    let pending = view.settings.pending_provider_switch.as_ref().unwrap();
                    assert_eq!(pending.skip_outgoing_recap, limited);
                    assert_eq!(pending.provider_id.as_deref(), Some("saved-thread"));
                    assert_ne!(pending.account.id, target);
                }
            })
            .unwrap();
    }

    #[gpui::test]
    fn footer_account_switch_carries_a_limited_session_in_place(cx: &mut gpui::TestAppContext) {
        account_switch(cx, true, false, true);
    }

    #[gpui::test]
    fn footer_account_switch_restores_a_saved_limit_before_choosing_a_session(
        cx: &mut gpui::TestAppContext,
    ) {
        account_switch(cx, true, true, true);
    }

    #[gpui::test]
    fn footer_account_switch_keeps_the_local_session_when_native_history_is_missing(
        cx: &mut gpui::TestAppContext,
    ) {
        account_switch(cx, false, false, true);
    }

    #[gpui::test]
    fn footer_account_switch_carries_an_unlimited_session_in_place(cx: &mut gpui::TestAppContext) {
        account_switch(cx, true, false, false);
    }

    #[gpui::test]
    fn footer_account_switch_hands_off_an_unlimited_session_without_native_history(
        cx: &mut gpui::TestAppContext,
    ) {
        account_switch(cx, false, false, false);
    }

    #[gpui::test]
    fn switching_accounts_reuses_the_session_with_or_without_messages(
        cx: &mut gpui::TestAppContext,
    ) {
        let (window, _, id) = crate::shell::tests::window(cx);
        let count = window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let account = center.update(cx, |center, _| {
                    center.book.add(Kind::Claude, "Work").unwrap()
                });
                locked(&shell.store)
                    .unwrap()
                    .save_provider_accounts(&center.read(cx).book)
                    .unwrap();
                let count = shell.sessions.len();
                shell.select_provider_account(
                    Kind::Claude,
                    &account.id,
                    "/work/monocode",
                    None,
                    Some(id),
                    cx,
                );
                assert_eq!(shell.sessions.len(), count);
                assert_eq!(shell.sessions[&id].read(cx).settings.account.id, account.id);
                shell.sessions[&id].update(cx, |v, _| v.summary.has_messages = true);
                shell.select_provider_account(
                    Kind::Claude,
                    monocode_core::accounts::DEFAULT,
                    "/work/monocode",
                    None,
                    Some(id),
                    cx,
                );
                count
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |shell, _, cx| {
                let view = shell.sessions[&id].read(cx);
                assert_eq!(view.settings.account.id, monocode_core::accounts::DEFAULT);
                assert!(view.settings.usage_limit.is_none());
                assert_eq!(shell.sessions.len(), count);
            })
            .unwrap();
    }

    #[gpui::test]
    fn proactive_usage_toast_surfaces_on_low_or_exhausted_usage_and_switches_default(
        cx: &mut gpui::TestAppContext,
    ) {
        use monocode_core::usage::{Snapshot, Window as UsageWindow};
        let (window, _, id) = crate::shell::tests::window(cx);
        let work_id = window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let work = center.update(cx, |center, cx| {
                    let work = center.book.add(Kind::Claude, "Work").unwrap();
                    let default_key = Key::new(
                        Kind::Claude,
                        center.profile(monocode_core::accounts::DEFAULT),
                        None,
                    );
                    let work_key = Key::new(Kind::Claude, center.profile(&work.id), None);
                    center
                        .usage
                        .entry(default_key)
                        .or_default()
                        .complete(Ok(Snapshot {
                            windows: vec![UsageWindow {
                                used_percent: 85.,
                                minutes: 300,
                                resets_at: Some(monocode_core::usage::now_ms() + 3_600_000),
                            }],
                            updated_at: monocode_core::usage::now_ms(),
                            ..Default::default()
                        }));
                    center
                        .usage
                        .entry(work_key)
                        .or_default()
                        .complete(Ok(Snapshot {
                            windows: vec![UsageWindow {
                                used_percent: 12.,
                                minutes: 300,
                                resets_at: Some(monocode_core::usage::now_ms() + 3_600_000),
                            }],
                            updated_at: monocode_core::usage::now_ms(),
                            ..Default::default()
                        }));
                    cx.notify();
                    work
                });
                locked(&shell.store)
                    .unwrap()
                    .save_provider_accounts(&center.read(cx).book)
                    .unwrap();
                work.id
            })
            .unwrap();
        cx.run_until_parked();

        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.refresh().unwrap();
        assert!(visual.debug_bounds("account-usage-notice").is_some());
        let switch_default = visual.debug_bounds("account-usage-switch-default").unwrap();
        visual.simulate_click(switch_default.center(), Default::default());
        visual.run_until_parked();
        visual.refresh().unwrap();

        window
            .update(visual, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                assert_eq!(center.read(cx).book.default_account(Kind::Claude), work_id);
                assert_eq!(
                    center.read(cx).book.selected(Kind::Claude, "/another/repo"),
                    work_id
                );
                assert_eq!(shell.sessions[&id].read(cx).settings.account.id, work_id);
                assert!(!shell.notification_state.account_usage.read(cx).is_visible());
                assert_eq!(
                    locked(&shell.store)
                        .unwrap()
                        .provider_accounts()
                        .unwrap()
                        .default_account(Kind::Claude),
                    work_id
                );
            })
            .unwrap();
    }

    #[gpui::test]
    fn setting_provider_default_updates_blank_sessions_without_touching_active_threads(
        cx: &mut gpui::TestAppContext,
    ) {
        let (window, _, id) = crate::shell::tests::window(cx);
        let work_id = window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let work = center.update(cx, |center, _| {
                    center.book.add(Kind::Claude, "Work").unwrap()
                });
                locked(&shell.store)
                    .unwrap()
                    .save_provider_accounts(&center.read(cx).book)
                    .unwrap();
                center.update(cx, |center, cx| {
                    center.set_default(Kind::Claude, work.id.clone(), cx);
                });
                work.id
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                assert_eq!(center.read(cx).book.default_account(Kind::Claude), work_id);
                // Blank session follows the new default automatically.
                assert_eq!(shell.sessions[&id].read(cx).settings.account.id, work_id);
            })
            .unwrap();
    }

    #[gpui::test]
    fn project_and_mono_scopes_override_global_default_and_revert_when_cleared(
        cx: &mut gpui::TestAppContext,
    ) {
        use monocode_core::accounts::Scope;
        let (window, _, id) = crate::shell::tests::window(cx);
        let (work_id, personal_id, other_session) = window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let (work, personal) = center.update(cx, |center, _| {
                    (
                        center.book.add(Kind::Claude, "Work").unwrap(),
                        center.book.add(Kind::Claude, "Personal").unwrap(),
                    )
                });
                let other_summary = locked(&shell.store)
                    .unwrap()
                    .create("claude", "/work/other")
                    .unwrap();
                let other_id = other_summary.id;
                shell.add(other_summary, cx);
                locked(&shell.store)
                    .unwrap()
                    .save_provider_accounts(&center.read(cx).book)
                    .unwrap();
                // Pin /work/monocode to Personal while keeping /work/other inheriting Global.
                center.update(cx, |center, cx| {
                    center.set_for_scope(
                        Kind::Claude,
                        Scope::Project("/work/monocode".into()),
                        personal.id.clone(),
                        cx,
                    );
                });
                (work.id, personal.id, other_id)
            })
            .unwrap();
        cx.run_until_parked();

        // Changing Global to Work updates /work/other (inheriting) without clobbering /work/monocode.
        window
            .update(cx, |shell, _, cx| {
                assert_eq!(
                    shell.sessions[&id].read(cx).settings.account.id,
                    personal_id
                );
                assert_eq!(
                    shell.sessions[&other_session].read(cx).settings.account.id,
                    monocode_core::accounts::DEFAULT
                );
                let center = crate::accounts::get(cx).unwrap();
                center.update(cx, |center, cx| {
                    center.set_for_scope(Kind::Claude, Scope::Global, work_id.clone(), cx);
                });
            })
            .unwrap();
        cx.run_until_parked();

        window
            .update(cx, |shell, _, cx| {
                assert_eq!(
                    shell.sessions[&id].read(cx).settings.account.id,
                    personal_id
                );
                assert_eq!(
                    shell.sessions[&other_session].read(cx).settings.account.id,
                    work_id
                );
                // Clearing the /work/monocode override reverts it to Global (Work),
                // and pinning a Mono stores an independent Mono override.
                let center = crate::accounts::get(cx).unwrap();
                center.update(cx, |center, cx| {
                    center.clear_scope(Kind::Claude, Scope::Project("/work/monocode".into()), cx);
                });
            })
            .unwrap();
        cx.run_until_parked();

        window
            .update(cx, |shell, _, cx| {
                assert_eq!(shell.sessions[&id].read(cx).settings.account.id, work_id);
                let center = crate::accounts::get(cx).unwrap();
                center.update(cx, |center, cx| {
                    center.set_for_scope(
                        Kind::Claude,
                        Scope::Mono("mono-alpha".into()),
                        personal_id.clone(),
                        cx,
                    );
                });
            })
            .unwrap();
        cx.run_until_parked();

        window
            .update(cx, |shell, _, cx| {
                let center = crate::accounts::get(cx).unwrap();
                let book = &center.read(cx).book;
                assert_eq!(book.default_account(Kind::Claude), work_id);
                assert_eq!(book.project_override(Kind::Claude, "/work/monocode"), None);
                assert_eq!(
                    book.selected_for_mono(Kind::Claude, "mono-alpha"),
                    personal_id
                );
                assert_eq!(book.selected_for_mono(Kind::Claude, "mono-beta"), work_id);
                assert_eq!(
                    locked(&shell.store)
                        .unwrap()
                        .provider_accounts()
                        .unwrap()
                        .selected_for_mono(Kind::Claude, "mono-alpha"),
                    personal_id
                );
            })
            .unwrap();
    }
}
