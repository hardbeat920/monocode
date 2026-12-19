use super::*;
use gpui::{TestAppContext, WindowHandle};
use monocode_core::store::Store;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, mpsc};
struct Setup {
    window: WindowHandle<Shell>,
    manager: Entity<Monos>,
    id: String,
    project: String,
    session: i64,
    root: PathBuf,
    store: Database,
}

#[gpui::test]
fn missing_document_uses_error_cards_without_moving_content(cx: &mut TestAppContext) {
    let s = setup(cx);
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    let body = visual.debug_bounds("main-pane-frame").unwrap();
    s.manager.update(visual, |m, cx| {
        m.failed_reports.insert("failed-report".into());
        m.open_document("deleted-document", cx);
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert_eq!(
        s.manager
            .read_with(visual, |m, _| m.error.clone())
            .as_deref(),
        Some("Document unavailable. It may have been deleted.")
    );
    let error = visual.debug_bounds("mono-error").unwrap();
    let viewport = s
        .window
        .update(visual, |_, w, _| w.viewport_size())
        .unwrap();
    assert_eq!(error.top(), px(12.));
    assert_eq!(error.right(), viewport.width - px(12.));
    assert_eq!(error.size.width, px(360.));
    assert_eq!(visual.debug_bounds("main-pane-frame").unwrap(), body);

    let close = visual.debug_bounds("mono-error-close").unwrap();
    visual.simulate_click(close.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds("mono-error").is_none());
    s.manager.read_with(visual, |m, _| {
        assert!(m.error.is_none());
        assert!(m.failed_reports.is_empty());
        assert!(
            m.settings.is_some(),
            "dismissing an error keeps settings open"
        );
        assert_eq!(m.active.as_deref(), Some(s.id.as_str()));
    });
}

#[gpui::test]
fn saved_desktop_mono_opens_in_actual_manager_without_replacing_its_conversation(
    cx: &mut TestAppContext,
) {
    let db = Store::open_monocode(std::path::Path::new(":memory:")).unwrap();
    let session = db.create("codex", "/saved-project").unwrap();
    let original = db.persisted_session_id(session.id).unwrap();
    let settings = Settings {
        model: Some("gpt-6.1-sol".into()),
        access: AccessMode::Auto,
        ..Default::default()
    };
    db.configure_agent(session.id, "codex", &settings).unwrap();
    let mut roster = Roster::default();
    roster.monos.push(Mono {
        id: "desktop-original-mono".into(),
        session_id: Some(session.id),
        name: "Big Boss".into(),
        mascot: "ghost".into(),
        color: 0xe25a9e,
        projects: vec!["/saved-project".into()],
        ..Default::default()
    });
    roster.save(&db).unwrap();
    let summaries = db.sessions().unwrap();
    let store = Arc::new(Mutex::new(db));
    let database = store.clone();
    let window = cx.update(|cx| {
        cx.open_window(Default::default(), |_, cx| {
            cx.new(|cx| Shell::new(database, summaries, "/saved-project".into(), None, cx))
        })
        .unwrap()
    });
    cx.run_until_parked();
    let manager = window
        .update(cx, |shell, _, _| shell.mono_manager())
        .unwrap();
    window
        .update(cx, |_, window, cx| {
            manager.update(cx, |m, cx| m.open("desktop-original-mono", window, cx));
        })
        .unwrap();
    cx.run_until_parked();
    cx.update(|cx| {
        manager.update(cx, |m, cx| {
            m.ensure_chat("desktop-original-mono", cx);
            let mono = m.current().unwrap();
            assert_eq!(mono.id, "desktop-original-mono");
            assert_eq!(mono.session_id, Some(session.id));
            assert_eq!(mono.name, "Big Boss");
            assert_eq!(mono.mascot, "ghost");
            let chat = m.chats[&mono.id].read(cx);
            assert_eq!(chat.summary.id, session.id);
            assert_eq!(chat.summary.provider, "codex");
            assert_eq!(chat.settings.model.as_deref(), Some("gpt-6.1-sol"));
            assert_eq!(m.chats.len(), 1);
        });
    });
    let db = locked(&store).unwrap();
    assert_eq!(db.sessions().unwrap().len(), 1);
    assert_eq!(db.persisted_session_id(session.id).unwrap(), original);
}

#[gpui::test]
fn settings_reset_restores_only_mono_soul_and_name(cx: &mut TestAppContext) {
    let s = setup(cx);
    mono::files::save(&s.root, &s.id, None, "SOUL.md", "# Custom soul", None).unwrap();
    mono::files::save(&s.root, &s.id, None, "MEMORY.md", "Keep this memory", None).unwrap();
    let before = cx.update(|cx| {
        s.manager.update(cx, |m, cx| {
            m.roster.get_mut(&s.id).unwrap().name = "Custom name".into();
            m.save(cx);
            m.roster.get(&s.id).unwrap().clone()
        })
    });
    cx.run_until_parked();
    let _reset = cx.update(|cx| s.manager.update(cx, |m, cx| m.reset_defaults(&s.id, cx)));
    cx.run_until_parked();
    let roster = Roster::load(&locked(&s.store).unwrap()).unwrap();
    let after = roster.get(&s.id).unwrap();
    assert!(after.name.is_empty());
    assert_eq!(after.session_id, before.session_id);
    assert_eq!(after.projects, before.projects);
    assert_eq!(after.habit_sessions, before.habit_sessions);
    let files = mono::files::load(&s.root, &s.id, None).unwrap();
    assert_eq!(files.soul.as_deref(), Some(mono::DEFAULT_SOUL));
    assert_eq!(files.memory, "Keep this memory");
}

#[gpui::test]
fn detail_pages_slide_over_the_overview_and_back_without_recreating_content(
    cx: &mut TestAppContext,
) {
    for kind in ["markdown", "html", "session"] {
        cx.update(|cx| cx.set_reduce_motion(true));
        let s = setup(cx);
        let session = s
            .window
            .update(cx, |shell, _, _| shell.workspace.active.unwrap())
            .unwrap();
        s.window
            .update(cx, |_, _, cx| {
                s.manager.update(cx, |m, cx| {
                    m.settings = None;
                    m.overview_tab = OverviewTab::Documents;
                    m.roster
                        .get_mut(&s.id)
                        .unwrap()
                        .documents
                        .push(mono::Document {
                            id: "slide-document".into(),
                            kind: kind.into(),
                            title: "Slide document".into(),
                            summary: String::new(),
                            body: "# Document\n\nKeep this reader alive.".into(),
                            created_at: 1,
                            updated_at: 1,
                        });
                    cx.notify();
                });
            })
            .unwrap();
        let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
        visual.run_until_parked();
        visual.update(|_, cx| cx.set_reduce_motion(false));
        let action = if kind == "session" {
            json!({"type":"session", "sessionId":session})
        } else {
            json!({"type":"document", "documentId":"slide-document"})
        };
        s.window
            .update(visual, |_, _, cx| {
                s.manager
                    .update(cx, |m, cx| m.card_action(&s.id, &action, cx))
            })
            .unwrap();
        visual.run_until_parked();
        let page: &'static str = Box::leak(
            format!(
                "mono-detail-page-{}",
                if kind == "session" {
                    format!("session:{session}")
                } else {
                    "document:slide-document".into()
                }
            )
            .into_boxed_str(),
        );
        let advance = |visual: &mut gpui::VisualTestContext, ms| {
            let details = s.manager.read_with(visual, |m, _| m.details.clone());
            details.update(visual, |d, cx| d.elapsed(Duration::from_millis(ms), cx));
            visual
                .update_window(s.window.into(), |_, w, cx| {
                    w.simulate_next_frame(cx);
                    w.draw(cx).clear(cx);
                })
                .unwrap();
        };
        advance(visual, 70);
        let stack = visual.debug_bounds("mono-detail-stack").unwrap();
        let incoming = visual.debug_bounds(page).unwrap();
        assert!(incoming.left() > stack.left() && incoming.left() < stack.right());
        assert_eq!(
            incoming.size, stack.size,
            "sliding pages keep their full layout size"
        );
        assert!(visual.debug_bounds("mono-detail-base").unwrap().left() < stack.left());
        advance(visual, 1000);
        assert_eq!(visual.debug_bounds(page).unwrap().left(), stack.left());
        let reader = s.manager.read_with(visual, |m, cx| match kind {
            "html" => m.html_documents["slide-document"].entity_id(),
            "session" => m
                .owner
                .upgrade()
                .unwrap()
                .read(cx)
                .mono_session_entity(session)
                .unwrap()
                .entity_id(),
            _ => m.documents["slide-document"].entity_id(),
        });
        assert_eq!(
            s.manager
                .read_with(visual, |m, cx| m.native_detail_content(cx)),
            kind == "html"
        );
        let back = visual.debug_bounds("mono-page-back").unwrap().center();
        visual.simulate_click(back, Default::default());
        visual.run_until_parked();
        advance(visual, 70);
        let outgoing = visual
            .debug_bounds(page)
            .expect("Back keeps the outgoing page mounted");
        assert!(outgoing.left() > stack.left() && outgoing.left() < stack.right());
        advance(visual, 1000);
        assert!(visual.debug_bounds(page).is_none());
        assert_eq!(
            visual.debug_bounds("mono-detail-base").unwrap().left(),
            stack.left()
        );
        assert!(
            !s.manager
                .read_with(visual, |m, cx| m.native_detail_content(cx))
        );

        visual.update(|_, cx| cx.set_reduce_motion(true));
        s.window
            .update(visual, |_, _, cx| {
                s.manager
                    .update(cx, |m, cx| m.card_action(&s.id, &action, cx))
            })
            .unwrap();
        visual.run_until_parked();
        assert_eq!(visual.debug_bounds(page).unwrap().left(), stack.left());
        s.manager.read_with(visual, |m, cx| {
            let reopened = match kind {
                "html" => m.html_documents["slide-document"].entity_id(),
                "session" => m
                    .owner
                    .upgrade()
                    .unwrap()
                    .read(cx)
                    .mono_session_entity(session)
                    .unwrap()
                    .entity_id(),
                _ => m.documents["slide-document"].entity_id(),
            };
            assert_eq!(reader, reopened);
        });
        visual.update(|_, cx| cx.set_reduce_motion(false));
        s.window
            .update(visual, |_, w, cx| {
                s.manager.update(cx, |m, cx| {
                    m.close(cx);
                    m.open(&s.id, w, cx);
                });
            })
            .unwrap();
        visual.run_until_parked();
        let tab = if kind == "session" {
            OverviewTab::Sessions
        } else {
            OverviewTab::Documents
        };
        assert_eq!(
            visual.debug_bounds(page).unwrap().left(),
            stack.left(),
            "returning to a Mono shows its remembered page in place, without sliding"
        );
        assert_eq!(s.manager.read_with(visual, |m, _| m.overview_tab), tab);
    }
}
#[gpui::test]
fn each_mono_remembers_its_details_tab_and_open_session(cx: &mut TestAppContext) {
    let s = setup(cx);
    let session = s
        .window
        .update(cx, |shell, _, _| shell.workspace.active.unwrap())
        .unwrap();
    let action = json!({"type":"session", "sessionId":session});
    let other = s
        .window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.card_action(&s.id, &action, cx);
                m.create(vec![s.project.clone()], w, cx);
                m.active.clone().unwrap()
            })
        })
        .unwrap();
    cx.run_until_parked();
    assert_ne!(other, s.id);
    let view = |cx: &mut TestAppContext| {
        s.manager.read_with(cx, |m, _| {
            (m.active.clone().unwrap(), m.overview_tab, m.route.clone())
        })
    };
    assert_eq!(view(cx), (other.clone(), OverviewTab::Overview, None));
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.select_overview(OverviewTab::Habits, cx);
                m.open(&s.id, w, cx);
            })
        })
        .unwrap();
    cx.run_until_parked();
    assert_eq!(
        view(cx),
        (
            s.id.clone(),
            OverviewTab::Sessions,
            Some(Route::Session(session))
        )
    );
    // An archived session falls back to the list; the other Mono keeps its tab.
    s.window
        .update(cx, |shell, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&other, w, cx));
            shell.mono_remove(session, false, w, cx);
        })
        .unwrap();
    cx.run_until_parked();
    assert_eq!(view(cx), (other.clone(), OverviewTab::Habits, None));
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    assert_eq!(view(cx), (s.id.clone(), OverviewTab::Sessions, None));
    // A card from another Mono's chat switches to that Mono's own view and
    // leaves the one it came from intact.
    let pr = json!({"type":"pr", "repo":"o/r", "number":1});
    s.manager.update(cx, |m, cx| m.card_action(&other, &pr, cx));
    assert_eq!(view(cx), (other.clone(), OverviewTab::Habits, None));
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
        })
        .unwrap();
    assert_eq!(view(cx), (s.id.clone(), OverviewTab::Sessions, None));
}

#[gpui::test]
fn a_card_switching_monos_shows_the_target_monos_habits(cx: &mut TestAppContext) {
    let s = setup(cx);
    let mut h = Habit::new(
        "Daily review".into(),
        "Review changes.".into(),
        habits::Schedule::default(),
        monocode_core::time::now_ms(),
    )
    .unwrap();
    h.id = "target-habit".into();
    habits::update(&s.root, &s.id, |all| {
        all.push(h.clone());
        Ok(())
    })
    .unwrap();
    let other = s
        .window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.open(&s.id, w, cx);
                m.create(vec![s.project.clone()], w, cx);
                m.active.clone().unwrap()
            })
        })
        .unwrap();
    cx.run_until_parked();
    assert!(s.manager.read_with(cx, |m, _| m.habits.is_empty()));
    let ids = |cx: &mut TestAppContext| {
        s.manager.read_with(cx, |m, _| {
            m.habits.iter().map(|h| h.id.clone()).collect::<Vec<_>>()
        })
    };
    // Back on the first Mono, then a card from the second's chat switches over.
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    assert_eq!(ids(cx), vec!["target-habit".to_string()]);
    let pr = json!({"type":"pr", "repo":"o/r", "number":1});
    s.manager.update(cx, |m, cx| m.card_action(&other, &pr, cx));
    assert!(
        ids(cx).is_empty(),
        "the previous Mono's habits must not linger"
    );
    cx.run_until_parked();
    assert_eq!(
        s.manager.read_with(cx, |m, _| m.active.clone()),
        Some(other)
    );
    assert!(ids(cx).is_empty());
}

#[gpui::test]
fn a_document_deleted_by_the_desktop_while_its_mono_is_inactive_returns_to_documents(
    cx: &mut TestAppContext,
) {
    let s = setup_shared(cx);
    let doc = "saved-document";
    // The desktop app writes the same SQLite file through its own connection.
    let desktop =
        rusqlite::Connection::open(std::path::Path::new(&s.project).join("native.sqlite")).unwrap();
    let original = locked(&s.store)
        .unwrap()
        .persisted_session_id(s.session)
        .unwrap();
    desktop
        .execute(
            "INSERT INTO notes(id,slug,title,body,tags_json,created_at,updated_at,content_kind,artifact_kind)
             VALUES(?1,?1,'Saved document','# Saved\n\nBody.','[]',10,20,'artifact','document')",
            [doc],
        )
        .unwrap();
    let blocks = json!([{"id":"reply","role":"assistant","text":"Saved it.",
        "artifactCards":[{"id":doc,"kind":"document","title":"Saved document","summary":""}]}]);
    desktop
        .execute(
            "UPDATE sessions SET blocks_json=?2 WHERE id=?1",
            rusqlite::params![original, blocks.to_string()],
        )
        .unwrap();
    s.manager.update(cx, |m, cx| m.refresh_work(&s.id, cx));
    cx.run_until_parked();
    let listed = |cx: &mut TestAppContext| {
        s.manager.read_with(cx, |m, _| {
            m.roster
                .get(&s.id)
                .unwrap()
                .documents
                .iter()
                .any(|d| d.id == doc)
        })
    };
    assert!(listed(cx), "the chat's card lists the saved document");

    // Open it on this Mono, then switch to another.
    let action = json!({"type":"document", "documentId":doc});
    s.manager
        .update(cx, |m, cx| m.card_action(&s.id, &action, cx));
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.route, Some(Route::Document(doc.into())));
        assert!(m.work.documents.contains_key(doc));
    });
    let other = s
        .window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.create(vec![s.project.clone()], w, cx);
                m.active.clone().unwrap()
            })
        })
        .unwrap();
    cx.run_until_parked();
    assert_ne!(other, s.id);

    // The desktop deletes the artifact (src-tauri/src/artifacts.rs). Its card
    // stays in the transcript, so the Mono keeps a placeholder entry.
    desktop
        .execute(
            "DELETE FROM notes WHERE id = ?1 AND content_kind = 'artifact'",
            [doc],
        )
        .unwrap();
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    assert!(listed(cx), "the placeholder entry survives the deletion");
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.active.as_deref(), Some(s.id.as_str()));
        assert_eq!(m.overview_tab, OverviewTab::Documents);
        assert_eq!(m.route, None, "the deleted document's page is not restored");
        assert!(!m.work.documents.contains_key(doc));
        assert!(!m.documents.contains_key(doc));
        assert!(
            m.panel_views
                .values()
                .all(|v| v.route != Some(Route::Document(doc.into())))
        );
    });
}

#[gpui::test]
fn an_unavailable_document_page_keeps_its_back_control(cx: &mut TestAppContext) {
    cx.update(|cx| cx.set_reduce_motion(true));
    let s = setup(cx);
    s.manager.update(cx, |m, cx| {
        m.settings = None;
        m.overview_tab = OverviewTab::Documents;
        m.route = Some(Route::Document("never-loaded".into()));
        cx.notify();
    });
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    let back = visual
        .debug_bounds("mono-page-back")
        .expect("an unavailable document still offers Back");
    visual.simulate_click(back.center(), Default::default());
    visual.run_until_parked();
    assert_eq!(s.manager.read_with(visual, |m, _| m.route.clone()), None);
}

#[test]
fn restored_panel_views_keep_only_pages_whose_subject_exists() {
    let view = |route| PanelView {
        tab: OverviewTab::Habits,
        previous: OverviewTab::Overview,
        route: Some(route),
    };
    let missing = view(Route::Session(7)).restored(|_| false);
    assert_eq!((missing.tab, missing.route), (OverviewTab::Habits, None));
    let kept = view(Route::Document("d".into())).restored(|_| true);
    assert_eq!(kept.route, Some(Route::Document("d".into())));
    assert_eq!(
        view(Route::Habit("h".into())).restored(|_| true).route,
        None
    );
    assert_eq!(
        view(Route::WorkItems).restored(|_| true).route,
        Some(Route::WorkItems)
    );
    assert_eq!(view(Route::WorkItems).restored(|_| false).route, None);
}

/// A checkout under the test's folder whose `origin` is `repo`.
fn github_checkout(s: &Setup, name: &str, repo: &str) -> String {
    let dir = std::path::Path::new(&s.project).join(name);
    std::fs::create_dir_all(&dir).unwrap();
    let url = format!("https://github.com/{repo}.git");
    for args in [
        &["init", "-q"][..],
        &["remote", "add", "origin", url.as_str()][..],
    ] {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(&dir)
            .status()
            .unwrap();
        assert!(status.success());
    }
    dir.to_string_lossy().into_owned()
}
fn work_item(repo: Option<&str>, number: i64) -> crate::inbox::OpenWorkItem {
    crate::inbox::OpenWorkItem {
        repo: repo.map(str::to_owned),
        kind: Some("pr".into()),
        number,
        url: None,
        external: false,
    }
}
fn click_work_item(
    window: gpui::AnyWindowHandle,
    item: crate::inbox::OpenWorkItem,
    cx: &mut TestAppContext,
) {
    window
        .update(cx, |_, window, cx| {
            window.dispatch_action(Box::new(item), cx)
        })
        .unwrap();
}
/// A Mono's work item tabs as `(cwd, repo, number)`, and the selected one.
fn work_item_tabs(m: &Monos, mono: &str, cx: &App) -> (Vec<(String, String, i64)>, usize) {
    let Some(pane) = m.work_items.pane(mono) else {
        return (Vec::new(), 0);
    };
    let state = &pane.read(cx).state;
    let tabs = state
        .tabs
        .iter()
        .map(|tab| match tab {
            crate::review::ReviewTab::PullRequest {
                cwd, repo, number, ..
            } => (cwd.clone(), repo.clone(), *number),
            tab => panic!("unexpected tab {tab:?}"),
        })
        .collect();
    (tabs, state.active)
}

#[gpui::test]
fn work_item_links_open_as_tabs_beside_the_mono(cx: &mut TestAppContext) {
    cx.update(|cx| cx.set_reduce_motion(true));
    let s = setup(cx);
    let api = github_checkout(&s, "api", "acme-test/api");
    let web = github_checkout(&s, "web", "acme-test/web");
    s.manager.update(cx, |m, _| {
        m.settings = None;
        // The workspace's own project is not one of the Mono's.
        m.roster.get_mut(&s.id).unwrap().projects = vec![api.clone(), web.clone()];
    });
    let window = s.window;
    window
        .update(cx, |shell, w, cx| {
            shell.close_mono_overview(w, cx);
            assert!(!shell.workspace.right_panel_open);
        })
        .unwrap();
    cx.run_until_parked();

    // Clicked together: a bare number means the first project, and the same
    // number elsewhere is another tab. The last click ends up selected.
    for item in [
        work_item(Some("acme-test/web"), 6),
        work_item(None, 6),
        work_item(None, 7),
        work_item(Some("ACME-Test/Web"), 6),
    ] {
        click_work_item(window.into(), item, cx);
    }
    cx.run_until_parked();
    window
        .update(cx, |shell, _, cx| {
            assert!(shell.workspace.right_panel_open, "the panel opens itself");
            assert!(
                shell.workspace.reviews.is_empty(),
                "the workspace behind the Mono is untouched"
            );
            let m = s.manager.read(cx);
            assert_eq!(m.active.as_deref(), Some(s.id.as_str()));
            assert_eq!(m.route, Some(Route::WorkItems));
            assert!(m.review.is_none(), "Changes keeps its own review");
            assert_eq!(
                work_item_tabs(m, &s.id, cx),
                (
                    vec![
                        (web.clone(), "acme-test/web".into(), 6),
                        (api.clone(), "acme-test/api".into(), 6),
                        (api.clone(), "acme-test/api".into(), 7),
                    ],
                    0
                )
            );
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
    visual.refresh().unwrap();
    assert!(visual.debug_bounds("mono-composer").is_some());
    assert!(visual.debug_bounds("review-tab-strip").is_some());
    assert!(visual.debug_bounds("mono-open-work-item").is_some());
}

#[gpui::test]
fn each_mono_keeps_its_work_items_until_they_close(cx: &mut TestAppContext) {
    cx.update(|cx| cx.set_reduce_motion(true));
    let s = setup(cx);
    s.manager.update(cx, |m, _| m.settings = None);
    click_work_item(s.window.into(), work_item(Some("acme-test/api"), 6), cx);
    cx.run_until_parked();

    let other = s
        .window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.create(Vec::new(), w, cx);
                m.active.clone().unwrap()
            })
        })
        .unwrap();
    cx.run_until_parked();
    s.manager.read_with(cx, |m, cx| {
        assert_eq!(m.route, None);
        assert!(work_item_tabs(m, &other, cx).0.is_empty());
    });
    s.window
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    let pane = s.manager.read_with(cx, |m, cx| {
        assert_eq!(m.route, Some(Route::WorkItems));
        assert_eq!(work_item_tabs(m, &s.id, cx).0.len(), 1);
        m.work_items.pane(&s.id).unwrap().clone()
    });

    pane.update(cx, |pane, cx| pane.close_active(cx));
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.route, None, "closing the last tab leaves the page");
        assert!(m.work_items.pane(&s.id).is_none());
    });
}

#[gpui::test]
fn a_monos_work_item_pops_out_into_the_workspace(cx: &mut TestAppContext) {
    cx.update(|cx| cx.set_reduce_motion(true));
    let s = setup(cx);
    s.manager.update(cx, |m, _| m.settings = None);
    s.window
        .update(cx, |shell, _, cx| {
            let session = locked(&s.store)
                .unwrap()
                .create("codex", &s.project)
                .unwrap();
            shell.mono_install_app(session, Settings::default(), true, cx);
        })
        .unwrap();
    click_work_item(s.window.into(), work_item(Some("acme-test/api"), 6), cx);
    cx.run_until_parked();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.refresh().unwrap();
    let button = visual.debug_bounds("mono-open-work-item").unwrap();
    visual.simulate_click(button.center(), Default::default());
    visual.run_until_parked();
    s.window
        .update(visual, |shell, _, cx| {
            let m = s.manager.read(cx);
            assert_eq!(m.active, None, "popping out leaves the Mono");
            assert_eq!(work_item_tabs(m, &s.id, cx).0.len(), 1);
            let opened = shell.workspace.active.unwrap();
            assert!(matches!(
                shell.workspace.reviews[&opened].tabs.as_slice(),
                [crate::review::ReviewTab::PullRequest { repo, number: 6, .. }]
                    if repo == "acme-test/api"
            ));
        })
        .unwrap();
}

#[gpui::test]
fn external_work_item_links_use_the_browser_and_the_monos_project(cx: &mut TestAppContext) {
    let s = setup(cx);
    let api = github_checkout(&s, "api", "acme-test/api");
    s.manager.update(cx, |m, _| {
        m.settings = None;
        m.roster.get_mut(&s.id).unwrap().projects = vec![api];
    });
    let item = crate::inbox::OpenWorkItem {
        external: true,
        ..work_item(None, 6)
    };
    click_work_item(s.window.into(), item, cx);
    cx.run_until_parked();
    assert_eq!(
        cx.opened_url().as_deref(),
        Some("https://github.com/acme-test/api/pull/6")
    );
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.route, None);
        assert!(m.work_items.pane(&s.id).is_none());
    });
}

#[gpui::test]
fn floating_chat_links_open_beside_their_mono_in_the_workspace(cx: &mut TestAppContext) {
    cx.update(|cx| cx.set_reduce_motion(true));
    let s = setup(cx);
    let workspace: gpui::AnyWindowHandle = s.window.into();
    let floating = workspace
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.bind_window(window, cx);
                let id = m.create_floating(vec![s.project.clone()], cx);
                m.open_floating(id.clone(), cx);
                id
            })
        })
        .unwrap();
    cx.run_until_parked();
    let panel = s.manager.read_with(cx, |m, _| m.floating[0]);
    click_work_item(panel, work_item(Some("acme-test/api"), 6), cx);
    cx.run_until_parked();
    cx.update(|cx| {
        let m = s.manager.read(cx);
        assert_eq!(m.active.as_deref(), Some(floating.as_str()));
        assert_eq!(m.route, Some(Route::WorkItems));
        assert!(!m.floating_shows(&floating, cx));
        assert_eq!(work_item_tabs(m, &floating, cx).0.len(), 1);
        assert!(work_item_tabs(m, &s.id, cx).0.is_empty());
    });
}

fn setup(cx: &mut TestAppContext) -> Setup {
    setup_with(cx, |path| Store::open(path).unwrap())
}
/// `setup` over the desktop's shared database, at `<project>/native.sqlite`.
fn setup_shared(cx: &mut TestAppContext) -> Setup {
    setup_with(cx, |path| Store::open_monocode(path).unwrap())
}
fn setup_with(cx: &mut TestAppContext, open: impl FnOnce(&std::path::Path) -> Store) -> Setup {
    let dir = std::env::temp_dir().join(format!("native-monos-{}", mono::new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let project = dir.to_string_lossy().to_string();
    let store = Arc::new(Mutex::new(open(&dir.join("native.sqlite"))));
    let db = store.clone();
    let cwd = project.clone();
    let window = cx.update(|cx| {
        cx.open_window(Default::default(), |_, cx| {
            cx.new(|cx| Shell::new(db, Vec::new(), cwd, None, cx))
        })
        .unwrap()
    });
    cx.run_until_parked();
    let manager = window
        .update(cx, |shell, _, cx| {
            shell.workspace.right_panel_open = true;
            cx.notify();
            shell.mono_manager()
        })
        .unwrap();
    let handle: gpui::AnyWindowHandle = window.into();
    handle
        .update(cx, |_, w, cx| {
            manager.update(cx, |m, cx| m.create(vec![project.clone()], w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    let (id, session, root) = cx.update(|cx| {
        let m = manager.read(cx);
        let mono = m.current().unwrap();
        (mono.id.clone(), mono.session_id.unwrap(), m.root.clone())
    });
    Setup {
        window,
        manager,
        id,
        project,
        session,
        root,
        store,
    }
}

#[gpui::test]
fn heartbeat_runs_keep_the_monos_selected_permissions(cx: &mut TestAppContext) {
    for mode in [
        AccessMode::ReadOnly,
        AccessMode::Supervised,
        AccessMode::AutoAcceptEdits,
        AccessMode::Auto,
        AccessMode::FullAccess,
    ] {
        let s = setup(cx);
        s.manager.update(cx, |m, cx| {
            m.chats[&s.id].update(cx, |chat, _| {
                // Avoid catalog probes or provider requests: exercise the actual
                // background runner, stopping before it dispatches a prompt.
                chat.settings.access = mode;
                chat.settings.usage_limit = Some(Default::default());
            });
            m.start_heartbeat(&s.id, "Check for follow-ups".into(), cx);
        });
        cx.run_until_parked();
        s.manager.read_with(cx, |m, cx| {
            assert!(m.error.is_none(), "heartbeat failed: {:?}", m.error);
            let run = &m.running[&m.active_run.expect("heartbeat session was created")];
            assert_eq!(run.view.read(cx).settings.access, mode);
            assert!(
                !run.view.read(cx).busy,
                "the fixture must not start a provider"
            );
        });
    }
}

#[gpui::test]
fn background_runs_and_child_launches_use_the_model_picked_after_a_switch(cx: &mut TestAppContext) {
    let s = setup(cx);
    s.manager.update(cx, |m, cx| {
        m.chats[&s.id].update(cx, |chat, cx| {
            // A saved Claude chat: the stored settings and live model agree.
            chat.mono_config(Kind::Claude, Some("fable".into()), Default::default(), cx)
                .unwrap();
            chat.settings.model = Some("fable".into());
            chat.mono_config(
                Kind::Codex,
                Some("gpt-6.2-astra".into()),
                Default::default(),
                cx,
            )
            .unwrap();
            // Stop the run before triage swaps in a heartbeat model. Set after
            // the switch: changing provider clears the old account's limit.
            chat.settings.usage_limit = Some(Default::default());
        });
        m.start_heartbeat(&s.id, "Check for follow-ups".into(), cx);
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, cx| {
        assert!(m.error.is_none(), "run failed: {:?}", m.error);
        let run = &m.running[&m.active_run.expect("run session was created")];
        assert_eq!(
            run.view.read(cx).mono_model().as_deref(),
            Some("gpt-6.2-astra")
        );
    });

    let started = call(
        &s,
        "after-switch",
        "sessions.start",
        json!({"project":s.project,"prompt":"Follow up","draft":true}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let child = started["sessionId"].as_i64().unwrap();
    s.window
        .update(cx, |shell, _, cx| {
            let view = shell.mono_session_entity(child).expect("child session");
            assert_eq!(view.read(cx).summary.provider, "codex");
            assert_eq!(view.read(cx).mono_model().as_deref(), Some("gpt-6.2-astra"));
        })
        .unwrap();
}

fn call(
    s: &Setup,
    request: &str,
    action: &str,
    input: Value,
    cx: &mut TestAppContext,
) -> mpsc::Receiver<Result<Value, String>> {
    let (reply, rx) = mpsc::channel();
    let call = mono::bridge::Call {
        session: s.session,
        request_id: request.into(),
        action: action.into(),
        input,
        reply,
    };
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.app_call(call, w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    rx
}
#[gpui::test]
fn settings_match_react_dialog_and_left_navigation_geometry(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let dialog = visual.debug_bounds("mono-settings-dialog").unwrap();
    let nav = visual.debug_bounds("mono-settings-navigation").unwrap();
    let viewport = s
        .window
        .update(visual, |_, w, _| w.viewport_size())
        .unwrap();
    assert_eq!(
        dialog.size.width + px(2.),
        px(880.).min(viewport.width - px(24.))
    );
    assert!((dialog.center().x - viewport.width / 2.).abs() <= px(1.));
    assert_eq!(nav.size.width, px(192.));
    for section in ["General", "Soul", "Memory"] {
        let row = visual
            .debug_bounds(Box::leak(
                format!("mono-settings-{section}").into_boxed_str(),
            ))
            .unwrap();
        let icon = visual
            .debug_bounds(Box::leak(
                format!("mono-settings-icon-{section}").into_boxed_str(),
            ))
            .unwrap();
        let label = visual
            .debug_bounds(Box::leak(
                format!("mono-settings-label-{section}").into_boxed_str(),
            ))
            .unwrap();
        assert_eq!(row.size.height, px(32.));
        assert_eq!(icon.left() - row.left(), px(10.));
        assert_eq!(label.left() - icon.right(), px(10.));
    }
    assert_eq!(
        visual.debug_bounds("mono-look").unwrap().size,
        gpui::size(px(80.), px(80.))
    );
    assert_eq!(
        visual.debug_bounds("mono-name-field").unwrap().size,
        gpui::size(px(256.), px(32.))
    );
}

#[gpui::test]
fn settings_color_popover_follows_its_mascot_when_the_window_resizes(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| {
        crate::shell::bind_keys(cx);
        crate::popover::bind(cx);
    });
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let face = visual.debug_bounds("mono-look").unwrap();
    visual.simulate_click(face.center(), Default::default());
    visual.run_until_parked();
    for size in [
        gpui::size(px(1300.), px(900.)),
        gpui::size(px(1050.), px(760.)),
    ] {
        visual.simulate_resize(size);
        visual.run_until_parked();
        let face = visual.debug_bounds("mono-look").unwrap();
        let picker = visual.debug_bounds("mono-settings-look-picker").unwrap();
        assert!((picker.center().x - face.center().x).abs() <= px(1.));
        assert!(picker.top() >= face.bottom());
    }
    visual.simulate_keystrokes("escape");
    visual.run_until_parked();
    visual.update(|_, cx| {
        let m = s.manager.read(cx);
        assert!(m.picker.is_none());
        assert!(m.settings.is_some());
    });
    visual.simulate_keystrokes("escape");
    visual.run_until_parked();
    visual.update(|_, cx| assert!(s.manager.read(cx).settings.is_none()));
}

#[gpui::test]
fn memory_editor_saves_with_enter_and_stays_open_for_the_next_fact(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(input::bind);
    s.window
        .update(cx, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = Some(SettingsSection::Memory);
                m.memory_adding = true;
                cx.notify();
            })
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    s.window
        .update(visual, |_, w, cx| {
            let field = s.manager.read(cx).fields["memory-fact"].clone();
            w.focus(&field.focus_handle(cx), cx);
        })
        .unwrap();
    visual.simulate_input("Keep UI aligned with React.");
    visual.simulate_keystrokes("enter");
    visual.run_until_parked();
    assert!(
        mono::files::read(&s.root, &s.id, None, "MEMORY.md")
            .unwrap()
            .text
            .unwrap()
            .contains("Keep UI aligned with React.")
    );
    visual.update(|_, cx| {
        let m = s.manager.read(cx);
        assert!(m.memory_adding);
        assert!(m.fields["memory-fact"].read(cx).content.is_empty());
    });
}

#[gpui::test]
fn overview_activity_returns_to_its_previous_tab_and_uses_the_shared_reveal(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    s.window
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.select_overview(OverviewTab::Documents, cx);
                assert!(m.overview_reveal.is_some());
                m.select_overview(OverviewTab::Activity, cx);
                assert!(m.overview_previous == OverviewTab::Documents);
                m.select_overview(m.overview_previous, cx);
                assert!(m.overview_tab == OverviewTab::Documents);
                cx.set_reduce_motion(true);
                assert!(
                    m.overview_reveal
                        .as_ref()
                        .unwrap()
                        .progress(OverviewTab::Documents, window, cx)
                        .is_none()
                );
            });
        })
        .unwrap();
}

#[gpui::test]
fn floating_chat_opens_after_releasing_the_manager_and_shares_the_runtime(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| {
        s.manager
            .update(cx, |m, cx| m.open_floating(s.id.clone(), cx))
    });
    cx.run_until_parked();
    cx.update(|cx| {
        s.manager
            .update(cx, |m, cx| m.open_floating(s.id.clone(), cx))
    });
    cx.run_until_parked();
    cx.update(|cx| {
        let manager = s.manager.read(cx);
        assert_eq!(manager.floating.len(), 1);
        assert_eq!(manager.chats.len(), 1);
        assert!(manager.chats.contains_key(&s.id));
        // The panel owns the chat; the workspace draws a placeholder rather
        // than the same transcript in a second window.
        assert!(manager.floating_shows(&s.id, cx));
    });
    cx.update(|cx| {
        s.manager
            .update(cx, |m, cx| m.hide_floating(&s.id.clone(), cx))
    });
    cx.run_until_parked();
    cx.update(|cx| assert!(!s.manager.read(cx).floating_shows(&s.id, cx)));
}

#[gpui::test]
fn failed_completion_focus_scrolls_after_moving_between_windows(cx: &mut TestAppContext) {
    let s = setup(cx);
    let workspace: gpui::AnyWindowHandle = s.window.into();
    workspace
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.dismiss_settings(window, cx);
                for id in ["first", "second"] {
                    m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
                        id: id.into(),
                        text: "completion".into(),
                        internal: true,
                        sent_at: None,
                        error: Some("Long failure. ".repeat(500)),
                        attachments: Vec::new(),
                        ..Default::default()
                    });
                }
                m.configure_chat(&s.id, cx);
            });
        })
        .unwrap();
    let mut main = gpui::VisualTestContext::from_window(workspace, cx);
    main.run_until_parked();
    main.refresh().unwrap();
    s.manager
        .update(&mut main, |m, cx| m.open_floating(s.id.clone(), cx));
    main.run_until_parked();
    let panel = s.manager.read_with(&main, |m, _| m.floating[0]);
    let mut floating = gpui::VisualTestContext::from_window(panel, cx);
    panel
        .update(&mut floating, |_, w, _| w.activate_window())
        .unwrap();
    floating.run_until_parked();
    floating.refresh().unwrap();
    let chat = s
        .manager
        .read_with(&floating, |m, _| m.chats[&s.id].clone());
    let second = chat.read_with(&floating, |c, _| c.queue_test_focus("second", 0));
    panel
        .update(&mut floating, |_, w, cx| w.focus(&second, cx))
        .unwrap();
    floating.refresh().unwrap();
    floating.run_until_parked();
    floating.refresh().unwrap();
    let list = floating.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = floating.debug_bounds("mono-queue-retry-second").unwrap();
    assert!(
        retry.top() >= list.top() && retry.bottom() <= list.bottom(),
        "floating action {retry:?} outside {list:?}"
    );

    s.manager
        .update(&mut floating, |m, cx| m.hide_floating(&s.id, cx));
    floating.run_until_parked();
    workspace
        .update(&mut main, |_, w, _| w.activate_window())
        .unwrap();
    main.run_until_parked();
    main.refresh().unwrap();
    let first = chat.read_with(&main, |c, _| c.queue_test_focus("first", 0));
    workspace
        .update(&mut main, |_, w, cx| w.focus(&first, cx))
        .unwrap();
    main.refresh().unwrap();
    main.run_until_parked();
    main.refresh().unwrap();
    let list = main.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = main.debug_bounds("mono-queue-retry-first").unwrap();
    assert!(
        retry.top() >= list.top() && retry.bottom() <= list.bottom(),
        "workspace action {retry:?} outside {list:?}"
    );
}

#[gpui::test]
fn floating_chat_leaves_the_workspace_selection_alone(cx: &mut TestAppContext) {
    let s = setup(cx);
    let other = cx.update(|cx| {
        s.manager.update(cx, |m, cx| {
            let before = m.active.clone();
            let id = m.create_floating(Vec::new(), cx);
            assert_eq!(
                m.active, before,
                "a panel's new Mono stays out of the workspace"
            );
            m.open_floating(id.clone(), cx);
            assert_eq!(m.active, before);
            id
        })
    });
    cx.run_until_parked();
    cx.update(|cx| {
        let manager = s.manager.read(cx);
        assert!(manager.floating_shows(&other, cx));
        assert!(!manager.floating_shows(&s.id, cx));
    });
}

#[gpui::test]
fn note_actions_preserve_tags_when_updating_the_body(cx: &mut TestAppContext) {
    let s = setup(cx);
    let note = call(
        &s,
        "note-create",
        "notes.write",
        json!({"title":"QA note","body":"First","tags":["work","mono"]}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let updated = call(
        &s,
        "note-update",
        "notes.write",
        json!({"id":note["id"],"title":"QA note","body":"Second"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    assert_eq!(updated["tags"], json!(["work", "mono"]));
    assert_eq!(updated["body"], "Second");
}
#[gpui::test]
fn identity_and_context_editors_survive_switches_and_save_to_their_own_files(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    cx.update(|cx| {
        s.manager.update(cx, |m, cx| {
            m.settings = Some(SettingsSection::Soul);
            let mono = m.current().unwrap().clone();
            let _ = m.soul_page(&mono, cx);
            let key = format!("file:{}:SOUL.md", s.id);
            m.fields[&key].update(cx, |f, cx| {
                f.set_text("# Soul\nKeep replies concise.\n".into(), cx)
            });
            m.save_open_file(cx);
        })
    });
    cx.run_until_parked();
    assert_eq!(
        mono::files::read(&s.root, &s.id, None, "SOUL.md")
            .unwrap()
            .text
            .as_deref(),
        Some("# Soul\nKeep replies concise.\n")
    );
    let saved = Roster::load(&locked(&s.store).unwrap()).unwrap();
    assert_eq!(saved.monos.len(), 1);
    assert_eq!(saved.monos[0].session_id, Some(s.session));
    assert!(saved.hidden_sessions.contains(&s.session));
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, w, cx| {
            s.manager
                .update(cx, |m, cx| m.create(vec![s.project.clone()], w, cx))
        })
        .unwrap();
    cx.run_until_parked();
    cx.update(|cx| {
        s.manager.update(cx, |m, cx| {
            let mono = m.current().unwrap().clone();
            assert_ne!(mono.id, s.id);
            assert_ne!(mono.mascot, m.roster.get(&s.id).unwrap().mascot);
            m.settings = Some(SettingsSection::Soul);
            let _ = m.soul_page(&mono, cx);
            let key = format!("file:{}:SOUL.md", mono.id);
            assert!(
                !m.fields[&key]
                    .read(cx)
                    .content
                    .contains("Keep replies concise")
            );
        })
    });
}
#[gpui::test]
fn app_receipt_lookup_does_not_wait_for_storage_on_the_ui_thread(cx: &mut TestAppContext) {
    let s = setup(cx);
    let store = s.store.clone();
    let (held, acquired) = mpsc::sync_channel(0);
    let (release, released) = mpsc::channel();
    let holder = std::thread::spawn(move || {
        let _guard = store.lock().unwrap();
        held.send(()).unwrap();
        // A regression must fail rather than hang the whole test suite.
        released.recv_timeout(Duration::from_secs(2)).is_ok()
    });
    acquired.recv().unwrap();
    let (reply, response) = mpsc::channel();
    let call = mono::bridge::Call {
        session: s.session,
        request_id: "contended-lookup".into(),
        action: "sessions.list".into(),
        input: json!({}),
        reply,
    };
    s.window
        .update(cx, |_, window, cx| {
            s.manager
                .update(cx, |manager, cx| manager.app_call(call, window, cx));
        })
        .unwrap();
    assert!(response.try_recv().is_err());
    let _ = release.send(());
    assert!(
        holder.join().unwrap(),
        "app request blocked the UI waiting for the store"
    );
    cx.run_until_parked();
    assert!(response.try_recv().unwrap().is_ok());
}

#[gpui::test]
fn durable_app_receipts_survive_cache_eviction_and_invalid_receipts_do_not_repeat_mutations(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    let input = json!({"name":"Digest","instructions":"Summarize changes","schedule":{"kind":"daily","time":"09:00"}});
    let first = call(&s, "durable-habit", "habits.add", input.clone(), cx)
        .try_recv()
        .unwrap()
        .unwrap();
    s.manager.update(cx, |m, _| m.app_results.clear());
    let retry = call(&s, "durable-habit", "habits.add", input, cx)
        .try_recv()
        .unwrap()
        .unwrap();
    assert_eq!(first, retry);
    assert_eq!(habits::load(&s.root, &s.id).unwrap().len(), 1);
    assert!(
        call(
            &s,
            "durable-habit",
            "habits.add",
            json!({"name":"different"}),
            cx
        )
        .try_recv()
        .unwrap()
        .is_err()
    );
    let key = format!(
        "mono-app-receipt:{}:{}",
        s.session,
        mono::files::content_hash("corrupt-habit")
    );
    locked(&s.store)
        .unwrap()
        .save_setting(&key, "invalid receipt")
        .unwrap();
    let error = call(&s, "corrupt-habit", "habits.add", json!({"name":"Another","instructions":"Summarize changes","schedule":{"kind":"daily","time":"09:00"}}), cx).try_recv().unwrap().unwrap_err();
    assert!(error.contains("Could not read app result"));
    assert_eq!(habits::load(&s.root, &s.id).unwrap().len(), 1);
}

#[gpui::test]
fn app_actions_are_project_scoped_and_mutation_retries_are_idempotent(cx: &mut TestAppContext) {
    let s = setup(cx);
    assert!(
        call(
            &s,
            "outside",
            "sessions.list",
            json!({"project":"/not-assigned"}),
            cx
        )
        .try_recv()
        .unwrap()
        .is_err()
    );
    let input = json!({"name":"Morning digest","instructions":"Summarize changes without editing","schedule":{"kind":"daily","time":"09:00"}});
    let first = call(&s, "habit", "habits.add", input.clone(), cx)
        .try_recv()
        .unwrap()
        .unwrap();
    let retry = call(&s, "habit", "habits.add", input, cx)
        .try_recv()
        .unwrap()
        .unwrap();
    assert_eq!(first, retry);
    assert_eq!(habits::load(&s.root, &s.id).unwrap().len(), 1);
    assert!(
        call(&s, "habit", "habits.add", json!({"name":"different"}), cx)
            .try_recv()
            .unwrap()
            .is_err()
    );
    let start=call(&s,"draft","sessions.start",json!({"project":s.project,"prompt":"Review the project","title":"Review draft","draft":true}),cx).try_recv().unwrap().unwrap();
    let child = start["sessionId"].as_i64().unwrap();
    cx.update(|cx| {
        let m = s.manager.read(cx);
        assert_eq!(m.roster.get(&s.id).unwrap().launches.len(), 1);
        let owner = m.owner.upgrade().unwrap();
        let view = owner.read(cx).mono_session_entity(child).unwrap();
        assert!(view.read(cx).has_saved_draft());
        assert_eq!(
            locked(&s.store)
                .unwrap()
                .follow_ups(child)
                .unwrap()
                .draft
                .unwrap()
                .text,
            "Review the project"
        );
        assert!(!view.read(cx).busy);
        assert!(m.hidden_session(child));
    });
}
#[gpui::test]
fn mono_launches_ignore_tab_reveal_and_keep_the_current_chat(cx: &mut TestAppContext) {
    let s = setup(cx);
    let before = s
        .window
        .update(cx, |shell, _, _| shell.workspace.open_sessions())
        .unwrap();
    for show in [false, true] {
        s.manager
            .update(cx, |m, cx| m.sidebar_preferences(&s.id, show, false, cx));
        let started = call(
            &s,
            if show {
                "listed-reveal"
            } else {
                "hidden-reveal"
            },
            "sessions.start",
            json!({"project":s.project,"prompt":"Test quietly","draft":true,"reveal":true}),
            cx,
        )
        .try_recv()
        .unwrap()
        .unwrap();
        let child = started["sessionId"].as_i64().unwrap();
        s.window
            .update(cx, |shell, _, cx| {
                assert_eq!(
                    shell.workspace.open_sessions(),
                    before,
                    "a Mono launch must not create or select a tab"
                );
                assert!(
                    shell.mono_session_entity(child).is_some(),
                    "the background session still exists"
                );
                let m = s.manager.read(cx);
                assert_eq!(m.active.as_deref(), Some(s.id.as_str()));
                assert_eq!(m.hidden_session(child), !show);
            })
            .unwrap();
    }
}

#[gpui::test]
fn internal_completion_queue_stays_hidden_until_delivery_fails(cx: &mut TestAppContext) {
    let s = setup(cx);
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.dismiss_settings(window, cx);
                m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
                    id: "completion".into(),
                    text: "[Delegated work completed]".into(),
                    internal: true,
                    sent_at: None,
                    error: None,
                    attachments: Vec::new(),
                    ..Default::default()
                });
                // Keep the notification queued without starting a provider.
                m.configure_chat(&s.id, cx);
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(
        visual.debug_bounds("mono-internal-queue").is_none(),
        "a routine completion must not flash a Pending card in the composer"
    );
    assert!(
        visual.debug_bounds("mono-internal-queue-list").is_none(),
        "no invisible queue tab stop"
    );
    s.manager.update(visual, |m, cx| {
        m.roster.get_mut(&s.id).unwrap().outbox[0].error = Some("Delivery failed".into());
        m.configure_chat(&s.id, cx);
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(
        visual.debug_bounds("mono-internal-queue").is_some(),
        "a failed notification keeps its retry and discard controls"
    );
}

#[gpui::test]
fn long_completion_error_keeps_composer_in_view(cx: &mut TestAppContext) {
    let s = setup(cx);
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.dismiss_settings(window, cx);
                m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
                    id: "completion".into(),
                    text: "completion".into(),
                    internal: true,
                    sent_at: None,
                    error: Some("Long failure message. ".repeat(500)),
                    attachments: Vec::new(),
                    ..Default::default()
                });
                m.configure_chat(&s.id, cx);
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    let composer = visual.debug_bounds("mono-composer").unwrap();
    let viewport = s
        .window
        .update(visual, |_, w, _| w.viewport_size())
        .unwrap();
    assert!(
        composer.bottom() <= viewport.height,
        "composer {composer:?}, viewport {viewport:?}"
    );
}

#[gpui::test]
fn failed_completion_keyboard_recovery_reveals_controls(cx: &mut TestAppContext) {
    let s = setup(cx);
    s.window
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.dismiss_settings(window, cx);
                for id in ["first", "second"] {
                    m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
                        id: id.into(),
                        text: "completion".into(),
                        internal: true,
                        sent_at: None,
                        error: Some("Long failure. ".repeat(500)),
                        attachments: Vec::new(),
                        ..Default::default()
                    });
                }
                m.configure_chat(&s.id, cx);
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    s.window
        .update(visual, |_, w, _| w.activate_window())
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    let chat = s.manager.read_with(visual, |m, _| m.chats[&s.id].clone());
    let first_retry = chat.read_with(visual, |c, _| c.queue_test_focus("first", 0));
    let first_discard = chat.read_with(visual, |c, _| c.queue_test_focus("first", 1));
    let second_retry = chat.read_with(visual, |c, _| c.queue_test_focus("second", 0));
    let second_discard = chat.read_with(visual, |c, _| c.queue_test_focus("second", 1));
    s.window
        .update(visual, |_, w, cx| w.focus(&first_retry, cx))
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    s.window
        .update(visual, |_, w, cx| w.focus_prev(cx))
        .unwrap();
    visual.refresh().unwrap();
    let before = visual.debug_bounds("mono-queue-retry-first").unwrap().top();
    visual.simulate_keystrokes("down");
    visual.refresh().unwrap();
    let after = visual.debug_bounds("mono-queue-retry-first").unwrap().top();
    assert!(after < before, "down must scroll the focused failure list");
    s.window
        .update(visual, |_, w, cx| w.focus_next(cx))
        .unwrap();
    s.window
        .update(visual, |_, w, _| assert!(first_retry.is_focused(w)))
        .unwrap();
    s.window
        .update(visual, |_, w, cx| w.focus_next(cx))
        .unwrap();
    s.window
        .update(visual, |_, w, _| assert!(first_discard.is_focused(w)))
        .unwrap();
    s.window
        .update(visual, |_, w, cx| w.focus_next(cx))
        .unwrap();
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    s.window
        .update(visual, |_, w, _| assert!(second_retry.is_focused(w)))
        .unwrap();
    let list = visual.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = visual.debug_bounds("mono-queue-retry-second").unwrap();
    assert!(
        retry.top() >= list.top() && retry.bottom() <= list.bottom(),
        "{retry:?} outside {list:?}"
    );
    s.manager.update(visual, |m, cx| {
        m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
            id: "third".into(),
            text: "completion".into(),
            internal: true,
            sent_at: None,
            error: Some("new failure".into()),
            attachments: Vec::new(),
            ..Default::default()
        });
        m.configure_chat(&s.id, cx);
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    let list_focus = chat.read_with(visual, |c, _| c.queue_test_list_focus());
    s.window
        .update(visual, |_, w, _| {
            assert!(list_focus.is_focused(w), "focus follows the reset list")
        })
        .unwrap();
    let list = visual.debug_bounds("mono-internal-queue-list").unwrap();
    let first = visual.debug_bounds("mono-queue-retry-first").unwrap();
    assert!(first.top() >= list.top() && first.bottom() <= list.bottom());
    s.manager
        .update(visual, |m, cx| m.queue_changed(&s.id, "third", true, cx));
    visual.run_until_parked();
    visual.refresh().unwrap();
    s.window
        .update(visual, |_, w, cx| w.focus(&second_discard, cx))
        .unwrap();
    s.window
        .update(visual, |_, w, _| assert!(second_discard.is_focused(w)))
        .unwrap();
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    visual.simulate_keystrokes("enter");
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(visual, |_, w, cx| {
            w.dispatch_event(
                gpui::PlatformInput::KeyUp(gpui::KeyUpEvent {
                    keystroke: gpui::Keystroke::parse("enter").unwrap(),
                }),
                cx,
            );
        })
        .unwrap();
    visual.run_until_parked();
    assert!(!s.manager.read_with(visual, |m, _| {
        m.roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .any(|m| m.id == "second")
    }));
    visual.refresh().unwrap();
    let list = visual.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = visual.debug_bounds("mono-queue-retry-first").unwrap();
    assert!(
        retry.top() >= list.top() && retry.bottom() <= list.bottom(),
        "remaining action {retry:?} outside {list:?}"
    );
    chat.update(visual, |c, _| c.busy = true);
    s.window
        .update(visual, |_, w, cx| w.focus(&first_retry, cx))
        .unwrap();
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    handle
        .update(visual, |_, w, cx| {
            w.dispatch_event(
                gpui::PlatformInput::KeyDown(gpui::KeyDownEvent {
                    keystroke: gpui::Keystroke::parse("space").unwrap(),
                    is_held: false,
                    prefer_character_input: false,
                }),
                cx,
            );
            w.dispatch_event(
                gpui::PlatformInput::KeyUp(gpui::KeyUpEvent {
                    keystroke: gpui::Keystroke::parse("space").unwrap(),
                }),
                cx,
            );
        })
        .unwrap();
    visual.run_until_parked();
    assert!(s.manager.read_with(visual, |m, _| {
        m.roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .any(|m| m.id == "first" && m.error.is_none())
    }));
    s.manager.update(visual, |m, cx| {
        m.roster.get_mut(&s.id).unwrap().outbox[0].error = Some("Long failure. ".repeat(500));
        m.configure_chat(&s.id, cx);
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    let first_retry = chat.read_with(visual, |c, _| c.queue_test_focus("first", 0));
    s.window
        .update(visual, |_, w, cx| w.focus(&first_retry, cx))
        .unwrap();
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    s.window
        .update(visual, |_, w, cx| w.focus_prev(cx))
        .unwrap();
    visual.refresh().unwrap();
    visual.simulate_keystrokes("pagedown");
    visual.refresh().unwrap();
    let list = visual.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = visual.debug_bounds("mono-queue-retry-first").unwrap();
    assert!(
        retry.top() < list.top(),
        "test must scroll before clearing the queue"
    );
    s.manager
        .update(visual, |m, cx| m.queue_changed(&s.id, "first", true, cx));
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds("mono-internal-queue-list").is_none());
    let input_focus = chat.read_with(visual, |c, cx| c.input.focus_handle(cx));
    s.window
        .update(visual, |_, w, _| assert!(input_focus.is_focused(w)))
        .unwrap();
    s.manager.update(visual, |m, cx| {
        m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
            id: "new".into(),
            text: "completion".into(),
            internal: true,
            sent_at: None,
            error: Some("Long failure. ".repeat(500)),
            attachments: Vec::new(),
            ..Default::default()
        });
        m.configure_chat(&s.id, cx);
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    let list = visual.debug_bounds("mono-internal-queue-list").unwrap();
    let retry = visual.debug_bounds("mono-queue-retry-new").unwrap();
    assert!(
        retry.top() >= list.top() && retry.bottom() <= list.bottom(),
        "new action {retry:?} outside {list:?}"
    );
}

#[gpui::test]
fn sidebar_hidden_launches_still_list_in_the_mono_panel_after_a_restart(cx: &mut TestAppContext) {
    let s = setup(cx);
    let started = call(
        &s,
        "hidden-launch",
        "sessions.start",
        json!({"project":s.project,"prompt":"Review quietly","title":"Quiet review","draft":true}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let child = started["sessionId"].as_i64().unwrap();
    let owner = cx.update(|cx| s.manager.read(cx).owner.upgrade().unwrap());
    cx.update(|cx| {
        assert!(s.manager.read(cx).hidden_session(child));
        owner.update(cx, |shell, _| shell.mono_forget_session(child));
        assert!(
            !owner
                .read(cx)
                .mono_session_views(cx)
                .iter()
                .any(|v| v.id == child)
        );
    });
    s.manager.update(cx, |m, cx| m.configure_chat(&s.id, cx));
    cx.run_until_parked();
    cx.update(|cx| {
        let views = owner.read(cx).mono_session_views(cx);
        let view = views
            .iter()
            .find(|v| v.id == child)
            .expect("the launch lists again");
        assert!(view.title.contains("Quiet review"), "{}", view.title);
        assert!(
            owner
                .update(cx, |shell, cx| shell.mono_ensure_session(child, cx))
                .is_some()
        );
        assert!(s.manager.read(cx).hidden_session(child));
    });
}
#[gpui::test]
fn mono_app_launch_visibility_can_be_toggled_and_survives_roster_reload(cx: &mut TestAppContext) {
    let s = setup(cx);
    let started = call(
        &s,
        "visibility-draft",
        "sessions.start",
        json!({"project":s.project,"prompt":"Review quietly","draft":true}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let child = started["sessionId"].as_i64().unwrap();
    cx.update(|cx| assert!(s.manager.read(cx).hidden_session(child)));
    s.manager
        .update(cx, |m, cx| m.sidebar_preferences(&s.id, true, true, cx));
    cx.run_until_parked();
    cx.update(|cx| {
        assert!(!s.manager.read(cx).hidden_session(child));
        assert!(s.manager.read(cx).is_mono_session(s.session));
    });
    assert!(
        mono::Roster::load(&locked(&s.store).unwrap())
            .unwrap()
            .get(&s.id)
            .unwrap()
            .show_started_sessions_in_sidebar
    );
    s.manager
        .update(cx, |m, cx| m.sidebar_preferences(&s.id, false, false, cx));
    cx.run_until_parked();
    cx.update(|cx| assert!(s.manager.read(cx).hidden_session(child)));
    assert!(
        !mono::Roster::load(&locked(&s.store).unwrap())
            .unwrap()
            .get(&s.id)
            .unwrap()
            .show_started_sessions_in_sidebar
    );
}
#[gpui::test]
fn queued_messages_are_saved_before_dispatch_and_do_not_run_while_blocked(cx: &mut TestAppContext) {
    let s = setup(cx);
    let message = mono::new_id();
    cx.update(|cx| {
        s.manager.update(cx, |m, cx| {
            m.roster.get_mut(&s.id).unwrap().outbox.push(Message {
                sent_at: None,
                id: message.clone(),
                text: "Keep this queued".into(),
                internal: false,
                error: Some("Retry required".into()),
                attachments: Vec::new(),
                ..Default::default()
            });
            m.save(cx);
            m.configure_chat(&s.id, cx);
        })
    });
    cx.run_until_parked();
    let saved = Roster::load(&locked(&s.store).unwrap()).unwrap();
    assert_eq!(saved.monos[0].outbox[0].id, message);
    assert_eq!(
        locked(&s.store)
            .unwrap()
            .load(s.session)
            .unwrap()
            .rows
            .len(),
        0
    );
}

#[gpui::test]
fn chat_composer_matches_the_session_box_and_opens_the_model_list(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, w, cx| {
            s.manager.update(cx, |m, cx| m.dismiss_settings(w, cx));
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let field = visual.debug_bounds("mono-composer").unwrap();
    let send = visual.debug_bounds("mono-send").unwrap();
    let attach = visual.debug_bounds("mono-attach").unwrap();
    let model = visual.debug_bounds("mono-model").unwrap();
    // A click anywhere in the box, toolbar included, focuses the field.
    let toolbar = visual.debug_bounds("mono-composer-toolbar").unwrap();
    for point in [
        gpui::point(toolbar.center().x, toolbar.top() + px(13.)),
        gpui::point(send.left() - px(4.), toolbar.top() + px(13.)),
    ] {
        handle.update(visual, |_, w, cx| w.blur(cx)).unwrap();
        visual.simulate_click(point, Default::default());
        visual.run_until_parked();
        let chat = visual.update(|_, cx| s.manager.read(cx).chat().unwrap());
        assert!(
            handle
                .update(visual, |_, w, cx| chat
                    .read(cx)
                    .input
                    .focus_handle(cx)
                    .is_focused(w))
                .unwrap(),
            "a click at {point:?} focuses the composer"
        );
    }
    // One line: the session composer's 84px box; send sits 10px above the border.
    assert_eq!(field.size.height, px(84.));
    assert_eq!(field.bottom() - send.bottom(), px(11.));
    // The session composer's box: the model picker and send inside it,
    // attach underneath on the left.
    assert!(field.contains(&send.center()));
    assert!(field.contains(&model.center()));
    assert!(model.right() < send.left());
    assert!(attach.top() >= field.bottom());
    assert_eq!(attach.size, gpui::size(px(26.), px(26.)));
    let meter = visual.debug_bounds("mono-context-meter").unwrap();
    assert!(
        (f32::from(meter.center().x) - f32::from(send.center().x)).abs() < 0.5,
        "the context meter sits under send: {meter:?} vs {send:?}"
    );
    let chat = visual.update(|_, cx| s.manager.read(cx).chat().unwrap());
    for draft in [
        "".to_owned(),
        "First line\nSecond line".to_owned(),
        "A message that wraps automatically. ".repeat(40),
        "".to_owned(),
    ] {
        chat.update(visual, |chat, cx| {
            chat.input.update(cx, |input, cx| input.set_text(draft, cx));
        });
        visual.run_until_parked();
        visual.refresh().unwrap();
        let field = visual.debug_bounds("mono-composer").unwrap();
        let send = visual.debug_bounds("mono-send").unwrap();
        let attach = visual.debug_bounds("mono-attach").unwrap();
        assert!(field.contains(&send.center()));
        assert!(attach.top() >= field.bottom());
    }
    handle
        .update(visual, |_, w, cx| {
            chat.update(cx, |c, cx| c.toggle_model_menu(w, cx))
        })
        .unwrap();
    visual.run_until_parked();
    visual.update(|_, cx| {
        let (models, menu) = chat.read(cx).mono_menus_open();
        assert!(models, "the trigger opens the model list itself");
        assert!(!menu, "not the session composer's settings menu");
    });
}

#[gpui::test]
fn details_tabs_share_the_session_titlebar_in_both_layouts(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| {
        cx.set_reduce_motion(true);
        crate::shell::bind_keys(cx);
    });
    let session = s
        .window
        .update(cx, |shell, w, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.focus_active(w, cx);
                cx.notify();
            });
            shell.workspace.active.unwrap()
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    for classic in [false, true] {
        s.window
            .update(visual, |shell, _, cx| {
                shell.workspace.new_layout_boxy = classic;
                cx.notify();
            })
            .unwrap();
        visual.run_until_parked();
        let panel = visual.debug_bounds("right-panel-frame").unwrap();
        let tabs = visual.debug_bounds("mono-overview-tabs").unwrap();
        let toggle = visual.debug_bounds("toggle-right-panel").unwrap();
        let title_tabs = visual.debug_bounds("title-tab-strip").unwrap();
        assert!((tabs.top() - title_tabs.top()).abs() <= px(0.5));
        assert_eq!(tabs.size.height, px(TITLE_BAR_HEIGHT));
        assert_eq!(
            tabs.left(),
            panel.left() + px(if classic { 6. } else { 7. })
        );
        let activity = visual.debug_bounds("mono-activity").unwrap();
        let search = visual.debug_bounds("titlebar-file-search").unwrap();
        assert_eq!(search.left() - activity.right(), px(6.));
        assert_eq!(toggle.left() - search.right(), px(4.));
        assert!(tabs.bottom() <= panel.top() + px(if classic { TITLE_BAR_HEIGHT } else { 0. }));
        assert_eq!(
            visual.debug_bounds("mono-dashboard").unwrap().top(),
            panel.top() + px(if classic { TITLE_BAR_HEIGHT } else { 0. })
        );
        assert!(
            visual.debug_bounds("mono-overview-toggle").is_none(),
            "only the shell owns the panel toggle"
        );
        assert!(title_tabs.right() <= tabs.left());
        s.window
            .update(visual, |shell, w, cx| shell.open(session, w, cx))
            .unwrap();
        visual.run_until_parked();
        if !s
            .window
            .update(visual, |shell, _, _| shell.workspace.right_panel_open)
            .unwrap()
        {
            let button = visual.debug_bounds("toggle-right-panel").unwrap();
            visual.simulate_click(button.center(), Default::default());
            visual.run_until_parked();
        }
        assert_eq!(
            visual.debug_bounds("toggle-right-panel").unwrap(),
            toggle,
            "the toggle stays put when changing tab types"
        );
        let selector = if classic {
            "right-panel-explorer"
        } else {
            "project-tabs-separator"
        };
        assert_eq!(
            visual.debug_bounds(selector).unwrap().center().y,
            tabs.center().y
        );
        s.window
            .update(visual, |_, w, cx| {
                s.manager.update(cx, |m, cx| m.open(&s.id, w, cx))
            })
            .unwrap();
        visual.run_until_parked();
    }
}

#[gpui::test]
fn titlebar_details_tabs_switch_pages_and_keep_activity_and_habit_actions(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    s.window
        .update(cx, |shell, _, cx| {
            shell.workspace.right_panel_width = 400.;
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                cx.notify();
            })
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    for (selector, tab) in [
        ("mono-overview-Documents", OverviewTab::Documents),
        ("mono-overview-Habits", OverviewTab::Habits),
    ] {
        let button = visual.debug_bounds(selector).unwrap();
        visual.simulate_click(button.center(), Default::default());
        visual.run_until_parked();
        assert!(s.manager.read_with(visual, |m, _| m.overview_tab == tab));
        assert!(visual.debug_bounds(selector).unwrap().size.width > px(26.));
    }
    let add = visual.debug_bounds("mono-new-habit").unwrap();
    visual.simulate_click(add.center(), Default::default());
    visual.run_until_parked();
    assert!(
        s.manager
            .read_with(visual, |m, _| matches!(m.route, Some(Route::NewHabit)))
    );
    assert!(visual.debug_bounds("mono-overview-tabs").is_some());
    let sessions = visual.debug_bounds("mono-overview-Sessions").unwrap();
    visual.simulate_click(sessions.center(), Default::default());
    visual.run_until_parked();
    assert!(s.manager.read_with(visual, |m, _| m.route.is_none()
        && m.overview_tab == OverviewTab::Sessions));
    for expected in [OverviewTab::Activity, OverviewTab::Sessions] {
        let activity = visual.debug_bounds("mono-activity").unwrap();
        visual.simulate_click(activity.center(), Default::default());
        visual.run_until_parked();
        assert!(
            s.manager
                .read_with(visual, |m, _| m.overview_tab == expected)
        );
    }
}

#[gpui::test]
fn titlebar_divider_resizes_mono_details_and_closed_panels_keep_the_corner(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    s.window
        .update(cx, |shell, _, cx| {
            // The titlebar divider belongs to the rounded frame.
            shell.workspace.new_layout_boxy = false;
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                cx.notify();
            })
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    for width in [220., 280., 400., 500.] {
        s.window
            .update(visual, |shell, _, cx| {
                shell.workspace.right_panel_width = width;
                cx.notify();
            })
            .unwrap();
        visual.run_until_parked();
        assert_eq!(
            visual
                .debug_bounds("project-tabs-separator")
                .unwrap()
                .left(),
            visual.debug_bounds("right-panel-frame").unwrap().left()
        );
        let activity = visual.debug_bounds("mono-activity").unwrap();
        let toggle = visual.debug_bounds("toggle-right-panel").unwrap();
        assert!(
            activity.right() < toggle.left(),
            "Mono controls fit the session sidebar's minimum width"
        );
    }
    let start = visual
        .debug_bounds("titlebar-right-panel-resize")
        .unwrap()
        .center();
    let end = start - gpui::point(px(40.), px(0.));
    visual.simulate_mouse_down(start, MouseButton::Left, Default::default());
    visual.simulate_mouse_move(end, MouseButton::Left, Default::default());
    visual.simulate_mouse_up(end, MouseButton::Left, Default::default());
    visual.run_until_parked();
    s.window
        .update(visual, |shell, _, _| {
            assert_eq!(shell.workspace.right_panel_width, 540.);
        })
        .unwrap();
    assert_eq!(
        visual
            .debug_bounds("project-tabs-separator")
            .unwrap()
            .left(),
        visual.debug_bounds("right-panel-frame").unwrap().left()
    );
    for classic in [false, true] {
        s.window
            .update(visual, |shell, _, cx| {
                shell.workspace.new_layout_boxy = classic;
                shell.git.update(cx, |g, cx| g.set_project("~".into(), cx));
                cx.notify();
            })
            .unwrap();
        visual.run_until_parked();
        let open = visual.debug_bounds("toggle-right-panel").unwrap();
        visual.simulate_click(open.center(), Default::default());
        visual.run_until_parked();
        assert!(visual.debug_bounds("mono-overview-tabs").is_none());
        assert!(visual.debug_bounds("mono-overview-panel").is_none());
        assert_eq!(visual.debug_bounds("toggle-right-panel").unwrap(), open);
        visual.simulate_click(open.center(), Default::default());
        visual.run_until_parked();
        assert!(visual.debug_bounds("mono-overview-tabs").is_some());
    }
}

#[gpui::test]
fn opening_a_session_card_uses_the_shared_sidebar_state(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let session = s
        .window
        .update(cx, |shell, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                cx.notify();
            });
            shell.workspace.active.unwrap()
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let toggle = visual.debug_bounds("toggle-right-panel").unwrap();
    visual.simulate_click(toggle.center(), Default::default());
    visual.run_until_parked();
    assert!(visual.debug_bounds("right-panel-frame").is_none());
    s.window
        .update(visual, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.card_action(&s.id, &json!({"type":"session", "sessionId":session}), cx);
            })
        })
        .unwrap();
    visual.run_until_parked();
    let details = visual.debug_bounds("right-panel-frame").unwrap();
    assert!(s.manager.read_with(
        visual,
        |m, _| matches!(m.route, Some(Route::Session(id)) if id == session)
    ));
    s.window
        .update(visual, |shell, w, cx| {
            assert!(shell.workspace.right_panel_open);
            shell.open(session, w, cx);
        })
        .unwrap();
    visual.run_until_parked();
    assert_eq!(visual.debug_bounds("right-panel-frame").unwrap(), details);
}

#[gpui::test]
fn a_session_open_in_mono_details_keeps_its_history(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let session = s
        .window
        .update(cx, |shell, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                cx.notify();
            });
            shell.workspace.active.unwrap()
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    s.window
        .update(visual, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.card_action(&s.id, &json!({"type":"session", "sessionId":session}), cx);
            })
        })
        .unwrap();
    visual.run_until_parked();
    // The details panel shows this session, so memory trimming must not
    // release its transcript while the Mono view is active.
    s.window
        .update(visual, |shell, _, cx| {
            assert!(shell.workspace.right_panel_open);
            let chat = shell.mono_ensure_session(session, cx).unwrap();
            assert!(chat.read(cx).history_loaded());
            assert!(!chat.update(cx, |chat, cx| chat.unload_history(cx)));
        })
        .unwrap();
}

#[gpui::test]
fn long_habit_draft_keeps_fields_and_schedule_inside_the_scrolling_page(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| {
        cx.set_reduce_motion(true);
        input::bind(cx);
        crate::popover::bind(cx);
    });
    s.window
        .update(cx, |shell, _, cx| {
            shell.workspace.right_panel_width = 220.;
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.overview_tab = OverviewTab::Habits;
                m.route = Some(Route::NewHabit);
                cx.notify();
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    s.manager.update(visual, |m, cx| {
        m.fields["habit-name"].update(cx, |f, cx| {
            f.set_text(
                "A long but valid habit name that fills the narrow panel".into(),
                cx,
            )
        });
        m.fields["habit-instructions"].update(cx, |f, cx| {
            f.set_text(
                "Report useful updates on the current project.\n".repeat(65),
                cx,
            )
        });
        m.fields["habit-kind"].update(cx, |f, cx| f.set_text("weekly".into(), cx));
        cx.notify();
    });
    visual.run_until_parked();
    let body = visual.debug_bounds("mono-habit-editor").unwrap();
    let name = visual.debug_bounds("mono-habit-name-field").unwrap();
    let schedule = visual.debug_bounds("mono-habit-schedule").unwrap();
    let prompt = visual.debug_bounds("mono-habit-prompt-field").unwrap();
    let create = visual.debug_bounds("mono-habit-save").unwrap();
    assert!(name.size.height >= px(36.));
    assert!(schedule.top() >= name.bottom());
    assert!(prompt.top() > schedule.bottom());
    assert!(prompt.size.height >= px(300.));
    assert!(prompt.size.height <= px(328.));
    for bounds in [name, schedule, prompt] {
        assert!(bounds.left() >= body.left());
        assert!(bounds.right() <= body.right() + px(1.));
    }
    assert!(create.bottom() <= body.top());
    let day = visual.debug_bounds("mono-habit-weekday-picker").unwrap();
    assert!(day.left() >= schedule.left());
    assert!(day.right() <= schedule.right() + px(1.));
    visual.simulate_click(day.center(), Default::default());
    visual.run_until_parked();
    // Escape returns focus to the trigger; arrow keys reopen the list with
    // the current weekday highlighted, and Enter retains that selection.
    visual.simulate_keystrokes("escape");
    visual.run_until_parked();
    assert!(s.manager.read_with(visual, |m, _| m.picker.is_none()));
    visual.simulate_keystrokes("down");
    visual.run_until_parked();
    assert!(s.manager.read_with(visual, |m, _| m.picker.is_some()));
    visual.simulate_keystrokes("enter");
    visual.run_until_parked();
    assert_eq!(
        s.manager
            .read_with(visual, |m, cx| m.value("habit-weekday", cx)),
        "1"
    );
    assert!(s.manager.read_with(visual, |m, _| m.picker.is_none()));
    visual.simulate_click(day.center(), Default::default());
    visual.run_until_parked();
    let saturday = visual.debug_bounds("menu-action-6").unwrap();
    visual.simulate_click(saturday.center(), Default::default());
    visual.run_until_parked();
    assert_eq!(
        s.manager
            .read_with(visual, |m, cx| m.value("habit-weekday", cx)),
        "6"
    );
    // Invalid schedules keep the full draft in place instead of navigating away.
    s.manager.update(visual, |m, cx| {
        m.fields["habit-time"].update(cx, |f, cx| f.set_text("25:00".into(), cx));
    });
    visual.run_until_parked();
    visual.simulate_click(create.center(), Default::default());
    visual.run_until_parked();
    assert!(
        s.manager
            .read_with(visual, |m, _| m.route == Some(Route::NewHabit))
    );
    assert!(s.manager.read_with(visual, |m, cx| {
        m.fields["habit-instructions"].read(cx).content.len() > 2000
    }));
    assert!(habits::load(&s.root, &s.id).unwrap().is_empty());
    s.manager.update(visual, |m, cx| {
        m.fields["habit-time"].update(cx, |f, cx| f.set_text("09:00".into(), cx));
    });
    visual.run_until_parked();
    visual.simulate_click(create.center(), Default::default());
    visual.run_until_parked();
    let saved = habits::load(&s.root, &s.id).unwrap();
    assert_eq!(saved.len(), 1);
    assert!(saved[0].instructions.len() > 2000);
    assert_eq!(saved[0].schedule.schedule_kind, "weekly");
    assert_eq!(saved[0].schedule.day_of_week, 6);
    assert!(s.manager.read_with(visual, |m, _| m.route.is_none()));
}

#[gpui::test]
fn habit_detail_preserves_long_content_history_and_actions_without_edit_fields(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let mut h = Habit::new(
        "A long habit title that should truncate before the action buttons".into(),
        "Review changes and report anything that needs attention.".into(),
        habits::Schedule::default(),
        monocode_core::time::now_ms(),
    )
    .unwrap();
    h.id = "layout-history".into();
    h.runs.push(habits::Run {
        at: monocode_core::time::now_ms() - 60_000,
        duration_ms: 72_000,
        outcome: "posted".into(),
        report: Some("**Result**\n\nThe project is ready to review.".into()),
        error: None,
    });
    habits::update(&s.root, &s.id, |all| {
        all.push(h.clone());
        Ok(())
    })
    .unwrap();
    s.window
        .update(cx, |shell, _, cx| {
            shell.workspace.right_panel_width = 280.;
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.overview_tab = OverviewTab::Habits;
                m.habits = vec![h.clone()];
                m.route = Some(Route::Habit(h.id.clone()));
                cx.notify();
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    assert!(
        s.manager
            .read_with(visual, |m, _| !m.fields.contains_key("habit-name"))
    );
    let body = visual.debug_bounds("mono-habit-editor").unwrap();
    let description = visual.debug_bounds("mono-habit-instructions").unwrap();
    let row_id = format!("mono-habit-history-{}-{}", h.id, h.runs[0].at);
    let row = visual
        .debug_bounds(Box::leak(row_id.into_boxed_str()))
        .unwrap();
    assert!(row.top() > description.bottom());
    assert!(description.right() <= body.right());
    for selector in ["mono-habit-run", "mono-habit-toggle", "mono-habit-delete"] {
        let action = visual.debug_bounds(selector).unwrap();
        assert!(action.bottom() <= body.top());
        assert!(action.right() <= body.right());
    }
    visual.simulate_click(row.center(), Default::default());
    visual.run_until_parked();
    assert!(
        visual
            .debug_bounds(Box::leak(
                format!("mono-habit-report-{}-{}", h.id, h.runs[0].at).into_boxed_str()
            ))
            .is_some()
    );
    let toggle = visual.debug_bounds("mono-habit-toggle").unwrap();
    visual.simulate_click(toggle.center(), Default::default());
    visual.run_until_parked();
    assert!(!habits::load(&s.root, &s.id).unwrap()[0].enabled);
    assert!(
        s.manager
            .read_with(visual, |m, _| m.route == Some(Route::Habit(h.id.clone())))
    );
    let remove = visual.debug_bounds("mono-habit-delete").unwrap();
    visual.simulate_click(remove.center(), Default::default());
    visual.run_until_parked();
    assert!(habits::load(&s.root, &s.id).unwrap().is_empty());
    assert!(s.manager.read_with(visual, |m, _| m.route.is_none()));
}

#[gpui::test]
fn new_habit_click_transfers_composer_focus_after_the_animated_page_mounts(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(false));
    s.window
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.overview_tab = OverviewTab::Habits;
                m.route = None;
                m.focus_active(window, cx);
                cx.notify();
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    s.window
        .update(visual, |_, window, cx| {
            s.manager.read_with(cx, |m, cx| {
                assert!(
                    m.chat()
                        .unwrap()
                        .read(cx)
                        .input
                        .focus_handle(cx)
                        .is_focused(window)
                );
            });
        })
        .unwrap();
    let advance_focus_frame = |visual: &mut gpui::VisualTestContext| {
        visual
            .update_window(s.window.into(), |_, window, cx| {
                // Use the untyped window context: callbacks and drawing may
                // update the root Shell, so it must not already be borrowed.
                // Parking executor tasks does not deliver platform frame callbacks.
                // Flush the requested next frame before drawing its focused field.
                assert!(window.simulate_next_frame(cx) > 0);
                window.draw(cx).clear(cx);
            })
            .unwrap();
        visual.run_until_parked();
    };
    // Follow the actual header action, with the old composer still focused.
    let add = visual.debug_bounds("mono-new-habit").unwrap();
    visual.simulate_click(add.center(), Default::default());
    visual.run_until_parked();
    advance_focus_frame(visual);
    s.window
        .update(visual, |_, window, cx| {
            s.manager.read_with(cx, |m, cx| {
                assert_eq!(m.route, Some(Route::NewHabit));
                assert!(m.fields["habit-name"].focus_handle(cx).is_focused(window));
                assert!(
                    !m.chat()
                        .unwrap()
                        .read(cx)
                        .input
                        .focus_handle(cx)
                        .is_focused(window)
                );
            });
        })
        .unwrap();
    let page = "mono-detail-page-new-habit";
    assert!(visual.debug_bounds(page).is_some());
    // Complete the real page transition, then leave/reopen through its controls.
    for reopen in [false, true] {
        visual
            .update_window(s.window.into(), |_, window, cx| {
                let details = s.manager.read(cx).details.clone();
                details.update(cx, |v, cx| v.elapsed(std::time::Duration::from_secs(1), cx));
                window.draw(cx).clear(cx);
            })
            .unwrap();
        let back = visual.debug_bounds("mono-page-back").unwrap();
        visual.simulate_click(back.center(), Default::default());
        visual.run_until_parked();
        assert!(s.manager.read_with(visual, |m, _| m.route.is_none()));
        if !reopen {
            let add = visual.debug_bounds("mono-new-habit").unwrap();
            visual.simulate_click(add.center(), Default::default());
            visual.run_until_parked();
            advance_focus_frame(visual);
            s.window
                .update(visual, |_, window, cx| {
                    s.manager.read_with(cx, |m, cx| {
                        assert!(m.fields["habit-name"].focus_handle(cx).is_focused(window))
                    });
                })
                .unwrap();
        }
    }
}

#[gpui::test]
fn sidebar_mono_only_marks_unread_replies_and_swaps_the_mark_for_options_on_hover(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    s.window
        .update(cx, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.close(cx);
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    let unread_selector: &'static str =
        Box::leak(format!("mono-rail-unread-{}", s.id).into_boxed_str());
    let options_selector: &'static str =
        Box::leak(format!("mono-rail-options-{}", s.id).into_boxed_str());
    let row_selector: &'static str = Box::leak(format!("mono-rail-{}", s.id).into_boxed_str());
    let away = gpui::point(px(5.), px(5.));
    visual.simulate_mouse_move(away, None, Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let row = visual.debug_bounds(row_selector).unwrap();
    assert!(visual.debug_bounds(unread_selector).is_none());
    assert!(visual.debug_bounds(options_selector).is_none());
    // Check the painted output too: an idle Mono used to paint a gray
    // status dot here, even with no unread reply and no pointer over it.
    s.window
        .update(visual, |_, window, _| {
            let scale = window.scale_factor();
            assert!(!window.painted_quads().iter().any(|quad| {
                let bounds = quad.bounds;
                bounds.left().0 >= f32::from(row.right() - px(28.)) * scale
                    && bounds.right().0 <= f32::from(row.right() - px(4.)) * scale
                    && bounds.top().0 >= f32::from(row.top()) * scale
                    && bounds.bottom().0 <= f32::from(row.bottom()) * scale
                    && (3. * scale..=8. * scale).contains(&bounds.size.width.0)
                    && (3. * scale..=8. * scale).contains(&bounds.size.height.0)
            }));
        })
        .unwrap();

    let post = |role, text: &str, visual: &mut gpui::VisualTestContext| {
        s.window
            .update(visual, |_, _, cx| {
                let chat = s.manager.read(cx).chats[&s.id].clone();
                chat.update(cx, |v, cx| v.mono_post(role, text.into(), cx))
                    .unwrap();
            })
            .unwrap();
        visual.run_until_parked();
        visual.refresh().unwrap();
    };
    post("user", "My question", visual);
    assert!(visual.debug_bounds(unread_selector).is_none());
    post("assistant", "A new reply", visual);
    let unread = visual
        .debug_bounds(unread_selector)
        .expect("an unseen assistant reply has an accent circle");
    assert_eq!(unread.size, gpui::size(px(6.), px(6.)));
    assert!(visual.debug_bounds(options_selector).is_none());
    let before_hover = visual.debug_bounds(row_selector).unwrap();
    visual.simulate_mouse_move(before_hover.center(), None, Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(
        visual.debug_bounds(unread_selector).is_none(),
        "options replace the unread circle on hover"
    );
    let options = visual.debug_bounds(options_selector).unwrap();
    assert_eq!(options.size, gpui::size(px(24.), px(24.)));
    assert_eq!(options.center(), unread.center());
    assert_eq!(visual.debug_bounds(row_selector).unwrap(), before_hover);
    visual.simulate_click(options.center(), Default::default());
    visual.run_until_parked();
    s.manager.read_with(visual, |m, _| {
        assert!(m.menu.is_some(), "the hover action opens Mono options");
        assert!(m.active.is_none(), "options must not open the Mono");
    });

    s.window
        .update(visual, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.menu = None;
                m.open(&s.id, window, cx);
            });
        })
        .unwrap();
    visual.simulate_mouse_move(away, None, Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds(unread_selector).is_none());
    s.window
        .update(visual, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                assert_eq!(
                    m.roster.get(&s.id).unwrap().seen_rows,
                    m.chats[&s.id].read(cx).mono_rows(cx).len()
                );
                m.close(cx);
            });
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(
        visual.debug_bounds(unread_selector).is_none(),
        "a reply stays read when the Mono closes"
    );
}

#[gpui::test]
fn sidebar_right_click_opens_mono_menu_outside_the_mono_and_edits_its_look(
    cx: &mut TestAppContext,
) {
    cx.update(input::bind);
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    // Leave the Mono, as when a session is open: only the rail remains.
    s.window
        .update(cx, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.active = None;
                cx.notify();
            })
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let row = s
        .manager
        .read_with(visual, |m, _| m.rail_bounds[&s.id].get())
        .expect("the sidebar lists the Mono");
    let at = row.center();
    visual.simulate_event(gpui::MouseDownEvent {
        position: at,
        button: MouseButton::Right,
        modifiers: Default::default(),
        click_count: 1,
        first_mouse: false,
    });
    visual.simulate_event(gpui::MouseUpEvent {
        position: at,
        button: MouseButton::Right,
        modifiers: Default::default(),
        click_count: 1,
    });
    visual.run_until_parked();
    // MonoMenu opens beside the pointer with ten mascots and nine presets
    // plus the custom swatch, all in single rows.
    let first = visual
        .debug_bounds("mono-mascot-0")
        .expect("right-click opens the Mono's menu");
    let last = visual.debug_bounds("mono-mascot-9").unwrap();
    assert_eq!(first.top(), last.top());
    assert_eq!(first.size.height, px(32.));
    assert!(first.left() >= at.x);
    let custom = visual.debug_bounds("mono-custom-color").unwrap();
    assert_eq!(
        visual.debug_bounds("mono-color-0").unwrap().top(),
        custom.top()
    );
    let pink = visual.debug_bounds("mono-color-4").unwrap().center();
    visual.simulate_click(pink, Default::default());
    visual.run_until_parked();
    let color = s
        .manager
        .read_with(visual, |m, _| m.roster.get(&s.id).unwrap().color);
    assert_eq!(color, mono::COLORS_MONO[4]);
    // Enter in the name field commits and closes the menu.
    let name = visual.debug_bounds("mono-options-name").unwrap();
    visual.simulate_click(name.center(), Default::default());
    visual.simulate_keystrokes("enter");
    visual.run_until_parked();
    s.manager
        .read_with(visual, |m, _| assert!(m.menu.is_none()));
    visual.refresh().unwrap();
    visual
        .update_window(s.window.into(), |_, window, cx| {
            window.simulate_next_frame(cx);
            window.draw(cx).clear(cx);
        })
        .unwrap();
    assert!(visual.debug_bounds("mono-mascot-0").is_none());
}

/// Opens the Mono's menu, with photos kept in the test's own folder.
fn open_look(s: &Setup, visual: &mut gpui::VisualTestContext) {
    s.window
        .update(visual, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.photos = PathBuf::from(&s.project).join("mono-images");
                let at = gpui::point(px(40.), px(80.));
                m.open_options(&s.id, Some(at), window, cx);
            })
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
}
fn click(selector: &'static str, visual: &mut gpui::VisualTestContext) {
    let bounds = visual
        .debug_bounds(selector)
        .unwrap_or_else(|| panic!("{selector} is not shown"));
    visual.simulate_click(bounds.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
}

#[gpui::test]
fn a_chosen_photo_outlives_its_menu_and_later_look_changes(cx: &mut TestAppContext) {
    cx.update(input::bind);
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let source = PathBuf::from(&s.project).join("me.png");
    image::RgbaImage::from_pixel(8, 4, image::Rgba([90, 120, 200, 255]))
        .save(&source)
        .unwrap();
    let photo = |visual: &mut gpui::VisualTestContext| {
        s.manager
            .read_with(visual, |m, _| m.roster.get(&s.id).unwrap().logo.clone())
    };
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    open_look(&s, visual);
    assert!(visual.debug_bounds("remove-mono-photo").is_none());
    click("choose-mono-photo", visual);
    assert!(visual.did_prompt_for_paths());
    // The picker leaves the window usable, so its menu can close, and another
    // open with the look from before the photo.
    s.manager.update(visual, |m, cx| {
        m.menu = None;
        cx.notify();
    });
    visual.run_until_parked();
    open_look(&s, visual);
    visual.simulate_path_prompt_response(|options| {
        assert!(options.files && !options.directories && !options.multiple);
        Some(vec![source.clone()])
    });
    visual.run_until_parked();
    visual.refresh().unwrap();
    let logo = photo(visual).expect("the photo is kept without its first menu");
    assert!(std::path::Path::new(&logo).starts_with(&s.project));
    std::fs::remove_file(&source).unwrap();
    assert!(
        std::path::Path::new(&logo).is_file(),
        "it is the app's copy"
    );
    assert!(visual.debug_bounds("remove-mono-photo").is_some());

    click("mono-color-4", visual);
    click("mono-mascot-3", visual);
    assert_eq!(photo(visual).as_ref(), Some(&logo));
    let saved = Roster::load(&locked(&s.store).unwrap()).unwrap();
    let saved = saved.get(&s.id).unwrap();
    assert_eq!(saved.logo.as_ref(), Some(&logo));
    assert_eq!(saved.mascot, "cat");

    click("remove-mono-photo", visual);
    assert_eq!(photo(visual), None);
    assert!(visual.debug_bounds("remove-mono-photo").is_none());
    let saved = Roster::load(&locked(&s.store).unwrap()).unwrap();
    assert_eq!(saved.get(&s.id).unwrap().logo, None);
}

#[gpui::test]
fn cancelled_and_unreadable_photos_keep_the_current_one(cx: &mut TestAppContext) {
    cx.update(input::bind);
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    s.manager.update(cx, |m, _| {
        m.roster.get_mut(&s.id).unwrap().logo = Some("/photos/current.png".into());
    });
    let bad = PathBuf::from(&s.project).join("notes.png");
    std::fs::write(&bad, "not an image").unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    open_look(&s, visual);
    for (answer, fails) in [(None, false), (Some(vec![bad]), true)] {
        click("choose-mono-photo", visual);
        // A second click waits for the first picker.
        click("choose-mono-photo", visual);
        visual.simulate_path_prompt_response(|_| answer);
        visual.run_until_parked();
        assert!(!visual.did_prompt_for_paths());
        visual.refresh().unwrap();
        s.manager.read_with(visual, |m, _| {
            assert_eq!(
                m.roster.get(&s.id).unwrap().logo.as_deref(),
                Some("/photos/current.png")
            );
            assert!(m.choosing_photos.is_empty(), "another can be chosen");
            assert_eq!(m.error.is_some(), fails);
        });
    }
}

struct Portrait {
    mono: Mono,
    status: &'static str,
}
impl gpui::Render for Portrait {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .p_4()
            .child(avatar::mono_avatar(&self.mono, self.status, 16., true))
    }
}

#[gpui::test]
fn photos_show_status_and_fall_back_to_the_mascot(cx: &mut TestAppContext) {
    cx.update(|cx| {
        cx.set_reduce_motion(true);
        crate::image_memory::init(cx);
    });
    let dir = std::env::temp_dir().join(format!("native-photos-{}", mono::new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let photo = dir.join("photo.png");
    image::RgbaImage::from_pixel(8, 4, image::Rgba([90, 120, 200, 255]))
        .save(&photo)
        .unwrap();
    let window = cx.update(|cx| {
        cx.open_window(Default::default(), |_, cx| {
            cx.new(|_| Portrait {
                mono: Mono::default(),
                status: "needs-you",
            })
        })
        .unwrap()
    });
    let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
    let mut show = |logo: Option<PathBuf>, status| {
        window
            .update(visual, |view, _, cx| {
                view.mono.logo = logo.map(|path| path.to_string_lossy().into_owned());
                view.status = status;
                cx.notify();
            })
            .unwrap();
        visual.run_until_parked();
        visual.refresh().unwrap();
        [
            "mono-photo",
            "mono-photo-fallback",
            "mono-photo-working",
            "mono-photo-waiting",
            "mono-photo-needs-you",
        ]
        .map(|selector| visual.debug_bounds(selector))
    };
    // The mascot shows its own status.
    assert_eq!(show(None, "needs-you"), [None; 5]);

    let [shown, fallback, working, waiting, needs_you] = show(Some(photo.clone()), "idle");
    let shown = shown.unwrap();
    // A wide photo is cropped to the mascot's square.
    assert_eq!(shown.size, gpui::size(px(16.), px(16.)));
    assert_eq!([fallback, working, waiting, needs_you], [None; 4]);

    let [_, fallback, working, waiting, needs_you] = show(Some(photo.clone()), "working");
    let dot = working.unwrap();
    assert_eq!([fallback, waiting, needs_you], [None; 3]);
    assert_eq!(dot.size, gpui::size(px(6.), px(6.)));
    assert_eq!(dot.right(), shown.right() + px(2.));
    assert_eq!(dot.top(), shown.top() - px(2.));

    let [_, fallback, working, waiting, needs_you] = show(Some(photo.clone()), "waiting");
    let wait_dot = waiting.unwrap();
    assert_eq!([fallback, working, needs_you], [None; 3]);
    assert_eq!(wait_dot.size, gpui::size(px(6.), px(6.)));

    let [_, _, working, waiting, needs_you] = show(Some(photo), "needs-you");
    assert!(working.is_none() && waiting.is_none() && needs_you.is_some());

    let [missing, fallback, _, _, needs_you] = show(Some(dir.join("gone.png")), "needs-you");
    assert_eq!(missing, Some(shown));
    assert_eq!(fallback.unwrap().size, shown.size);
    assert!(
        needs_you.is_some(),
        "a missing photo still shows the status"
    );
}

#[gpui::test]
fn habits_and_documents_search_like_sessions(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let habit = |id: &str, name: &str| {
        let mut h = Habit::new(
            name.into(),
            "Do the work.".into(),
            habits::Schedule::default(),
            monocode_core::time::now_ms(),
        )
        .unwrap();
        h.id = id.into();
        h
    };
    let document = |id: &str, title: &str| mono::Document {
        id: id.into(),
        kind: "markdown".into(),
        title: title.into(),
        summary: String::new(),
        body: String::new(),
        created_at: 1,
        updated_at: 1,
    };
    s.window
        .update(cx, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.settings = None;
                m.overview_tab = OverviewTab::Habits;
                m.habits = vec![
                    habit("digest", "Morning digest"),
                    habit("report", "Weekly report"),
                ];
                let documents = &mut m.roster.get_mut(&s.id).unwrap().documents;
                documents.push(document("plan", "Launch plan"));
                documents.push(document("summary", "Release summary"));
                cx.notify();
            });
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    let search = |visual: &mut gpui::VisualTestContext, key: &str, text: &str| {
        s.manager.update(visual, |m, cx| {
            m.fields[key].update(cx, |f, cx| f.set_text(text.into(), cx));
        });
        visual.run_until_parked();
    };
    assert!(visual.debug_bounds("mono-habit-report").is_some());
    search(visual, "mono-habit-search", "DIGEST");
    assert!(visual.debug_bounds("mono-habit-digest").is_some());
    assert!(visual.debug_bounds("mono-habit-report").is_none());

    s.manager.update(visual, |m, cx| {
        m.select_overview(OverviewTab::Documents, cx)
    });
    visual.run_until_parked();
    assert!(visual.debug_bounds("mono-document-plan").is_some());
    search(visual, "mono-document-search", "release");
    assert!(visual.debug_bounds("mono-document-plan").is_none());
    assert!(visual.debug_bounds("mono-document-summary").is_some());
}

/// A delegated session interrupted by an app restart reports its turn as
/// unfinished, and the read call it offers names the project a multi-project
/// Mono needs.
#[gpui::test]
fn completion_report_flags_an_interrupted_child_and_names_its_project(cx: &mut TestAppContext) {
    let s = setup(cx);
    let tool = serde_json::to_string(&monocode_core::tool::ToolCall::new("t", "Read")).unwrap();
    let progress = format!("Now reading main.rs...{}", " more".repeat(3000));
    let child = {
        let mut store = s.store.lock().unwrap();
        let child = store.create("codex", &s.project).unwrap().id;
        let mut transcript = monocode_core::transcript::Transcript::default();
        for (role, text) in [
            ("user", "Investigate"),
            ("assistant", progress.as_str()),
            ("tool", tool.as_str()),
        ] {
            transcript.begin(role);
            transcript.append(text);
        }
        store.write_rows(child, 0, &transcript.rows).unwrap();
        // The receipt opened when the turn started; the app quit before closing it.
        let mut settings = store.agent_settings(child).unwrap().unwrap_or_default();
        let turn = transcript.rows.iter().rposition(|r| r.is_prompt()).unwrap() + 1;
        settings.turns.insert(
            turn,
            monocode_core::agent::TurnInfo {
                started_at: Some(1),
                ..Default::default()
            },
        );
        store.save_agent_settings(child, &settings).unwrap();
        child
    };
    s.manager.update(cx, |m, cx| {
        m.chats[&s.id].update(cx, |chat, _| {
            chat.settings.usage_limit = Some(Default::default())
        });
        let mono = m.roster.get_mut(&s.id).unwrap();
        mono.projects.push("/elsewhere/other".into());
        mono.launches.push(monocode_core::mono::Launch {
            session_id: child,
            cwd: s.project.clone(),
            title: "Child".into(),
            harness: "codex".into(),
            model: None,
            origin_turn: ((s.session as u64) << 32) | 1,
            notify_on_complete: true,
            completed: false,
            dismissed: false,
        });
        m.check_completions(cx);
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        let mono = m.roster.get(&s.id).unwrap();
        assert!(mono.launches.iter().all(|l| l.completed));
        let report = mono
            .outbox
            .iter()
            .find(|message| message.text.starts_with("[Delegated work completed]"))
            .map(|message| message.text.clone())
            .expect("the completion report is queued for the Mono");
        assert!(
            report.contains(&format!(
                "Session {child}: Child\n(its latest turn did not finish: the app quit or restarted while it was running. This is the last message it wrote, not a final answer:)"
            )),
            "{report}"
        );
        let json = &report[report.find("sessions.read {").unwrap() + "sessions.read ".len()..];
        let json = &json[..=json.find('}').unwrap()];
        let input: Value = serde_json::from_str(json).unwrap();
        monocode_core::mono::api::validate("sessions.read", &input).unwrap();
        assert_eq!(mono.project(input["project"].as_str()).unwrap(), s.project);
        assert_eq!(input["sessionId"], child);
    });
}

/// A report is read in the background after the readiness check. If the child
/// changes in between, `disturb` (applied right after the check) must hold the
/// report back, and `settle` lets the next check deliver a fresh one.
fn completion_is_held_until_the_child_settles(
    cx: &mut TestAppContext,
    disturb: impl Fn(&mut crate::conversation::Conversation),
    settle: impl Fn(&mut crate::conversation::Conversation),
) {
    let s = setup(cx);
    let child = {
        let mut store = s.store.lock().unwrap();
        let child = store.create("codex", &s.project).unwrap().id;
        let mut transcript = monocode_core::transcript::Transcript::default();
        for (role, text) in [("user", "Investigate"), ("assistant", "THE ANSWER")] {
            transcript.begin(role);
            transcript.append(text);
        }
        store.write_rows(child, 0, &transcript.rows).unwrap();
        child
    };
    s.window
        .update(cx, |shell, _, cx| {
            shell.mono_track_sessions(vec![child], cx)
        })
        .unwrap();
    cx.run_until_parked();
    let view = s
        .window
        .update(cx, |shell, _, cx| shell.mono_ensure_session(child, cx))
        .unwrap()
        .unwrap();
    cx.run_until_parked();
    let delivered = |m: &Monos| {
        m.roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .any(|message| message.text.starts_with("[Delegated work completed]"))
    };
    let completed = |m: &Monos| {
        m.roster
            .get(&s.id)
            .unwrap()
            .launches
            .iter()
            .all(|l| l.completed)
    };
    s.manager.update(cx, |m, cx| {
        m.chats[&s.id].update(cx, |chat, _| {
            chat.settings.usage_limit = Some(Default::default())
        });
        m.roster
            .get_mut(&s.id)
            .unwrap()
            .launches
            .push(monocode_core::mono::Launch {
                session_id: child,
                cwd: s.project.clone(),
                title: "Child".into(),
                harness: "codex".into(),
                model: None,
                origin_turn: ((s.session as u64) << 32) | 1,
                notify_on_complete: true,
                completed: false,
                dismissed: false,
            });
        m.check_completions(cx);
        view.update(cx, |chat, _| disturb(chat));
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert!(
            !delivered(m),
            "the report must describe the child's latest turn"
        );
        assert!(!completed(m));
    });
    view.update(cx, |chat, _| settle(chat));
    s.manager.update(cx, |m, cx| m.check_completions(cx));
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert!(delivered(m), "once the turn settles, the group reports");
        assert!(completed(m));
    });
}

/// A turn that starts after the readiness check, while the report is being
/// read, holds the report back until that turn settles.
#[gpui::test]
fn completion_waits_for_a_turn_started_while_its_report_was_read(cx: &mut TestAppContext) {
    completion_is_held_until_the_child_settles(
        cx,
        |chat| chat.busy = true,
        |chat| chat.busy = false,
    );
}

/// A whole turn can start and finish between the readiness check and delivery,
/// so busy is never seen. Its updated_at moved, so the held report is dropped
/// and the next check reports the newer turn.
#[gpui::test]
fn completion_drops_a_report_when_a_newer_turn_ran_while_it_was_read(cx: &mut TestAppContext) {
    completion_is_held_until_the_child_settles(cx, |chat| chat.summary.updated_at += 1, |_| {});
}

/// A stop clears busy at once, but the runtime settles the rows and the
/// receipt later; until then the child isn't ready to report.
#[gpui::test]
fn completion_waits_for_a_stop_to_settle(cx: &mut TestAppContext) {
    completion_is_held_until_the_child_settles(
        cx,
        |chat| chat.mono_set_stopping(true),
        |chat| chat.mono_set_stopping(false),
    );
}

/// A native stop leaves no row. Its closed receipt records the stop, so a
/// child stopped before an app restart still reports its turn as unfinished.
#[gpui::test]
fn completion_report_flags_a_child_stopped_before_a_restart(cx: &mut TestAppContext) {
    let s = setup(cx);
    let progress = "I will investigate this now";
    let child = {
        let mut store = s.store.lock().unwrap();
        let child = store.create("codex", &s.project).unwrap().id;
        let mut transcript = monocode_core::transcript::Transcript::default();
        for (role, text) in [("user", "Investigate"), ("assistant", progress)] {
            transcript.begin(role);
            transcript.append(text);
        }
        store.write_rows(child, 0, &transcript.rows).unwrap();
        let mut settings = store.agent_settings(child).unwrap().unwrap_or_default();
        settings.turns.insert(
            1,
            monocode_core::agent::TurnInfo {
                started_at: Some(1),
                duration_known: true,
                stopped: true,
                ..Default::default()
            },
        );
        store.save_agent_settings(child, &settings).unwrap();
        child
    };
    s.manager.update(cx, |m, cx| {
        m.chats[&s.id].update(cx, |chat, _| {
            chat.settings.usage_limit = Some(Default::default())
        });
        m.roster
            .get_mut(&s.id)
            .unwrap()
            .launches
            .push(monocode_core::mono::Launch {
                session_id: child,
                cwd: s.project.clone(),
                title: "Child".into(),
                harness: "codex".into(),
                model: None,
                origin_turn: ((s.session as u64) << 32) | 1,
                notify_on_complete: true,
                completed: false,
                dismissed: false,
            });
        m.check_completions(cx);
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        let report = m
            .roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .find(|message| message.text.starts_with("[Delegated work completed]"))
            .map(|message| message.text.clone())
            .expect("the completion report is queued for the Mono");
        assert!(
            report.ends_with(&format!(
                "Session {child}: Child\n(its latest turn did not finish: it was stopped. This is the last message it wrote, not a final answer:)\n\n{progress}"
            )),
            "{report}"
        );
    });
}

#[gpui::test]
fn monos_list_returns_fleet_summary_without_memory_and_refuses_direct_create(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    mono::files::save(
        &s.root,
        &s.id,
        None,
        "SOUL.md",
        "# Purpose\nReview pull requests calmly.\n",
        None,
    )
    .unwrap();
    mono::files::save(
        &s.root,
        &s.id,
        None,
        "MEMORY.md",
        "SECRET_API_TOKEN=do-not-leak\n",
        None,
    )
    .unwrap();

    let listed = call(&s, "list-fleet", "monos.list", json!({}), cx)
        .try_recv()
        .unwrap()
        .unwrap();
    let serialized = listed.to_string();
    assert!(
        !serialized.contains("SECRET_API_TOKEN") && !serialized.contains("do-not-leak"),
        "monos.list must never leak MEMORY.md: {serialized}"
    );
    let monos = listed["monos"].as_array().unwrap();
    assert_eq!(monos.len(), 1);
    assert_eq!(monos[0]["id"], s.id);
    assert_eq!(monos[0]["isSelf"], true);
    assert!(
        monos[0]["purpose"]
            .as_str()
            .unwrap()
            .contains("Review pull requests calmly"),
        "{listed}"
    );
    let templates = listed["templates"].as_array().unwrap();
    assert!(templates.iter().any(|t| t["id"] == "pr-review"));
    assert!(templates.iter().any(|t| t["id"] == "release"));
    assert!(templates.iter().any(|t| t["id"] == "triage"));

    let create_err = call(
        &s,
        "forbid-create",
        "monos.create",
        json!({"name": "Rogue", "purpose": "Should fail"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap_err();
    assert!(
        create_err.contains("monos.propose") && create_err.contains("Only the user"),
        "{create_err}"
    );
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.roster.monos.len(), 1);
    });
}

#[gpui::test]
fn monos_propose_offers_card_and_owner_create_seeds_soul_and_enqueues_kickoff(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    // Pause live provider dispatch so queued kickoff turns remain inspectable in outbox.
    s.manager.update(cx, |m, _| {
        m.pause_dispatch = true;
        m.roster.get_mut(&s.id).unwrap().name = "Lead".into();
    });

    // Duplicate name of an existing Mono is rejected before emitting a card.
    let dup_err = call(
        &s,
        "dup-propose",
        "monos.propose",
        json!({"name": "Lead", "purpose": "Duplicate"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap_err();
    assert!(dup_err.contains("already exists"), "{dup_err}");

    let offered = call(
        &s,
        "propose-reviewer",
        "monos.propose",
        json!({
            "name": "Reviewer",
            "purpose": "Review PRs for regressions",
            "template": "pr-review",
            "note": "Focused on Rust diffs."
        }),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    assert_eq!(offered["offered"], true);
    assert_eq!(offered["mascot"], "robot");
    assert_eq!(offered["projects"], json!([s.project]));
    let card_id = offered["cardId"].as_str().unwrap().to_string();

    // Still owner-only: proposing emits a card into the transcript but never creates a Mono.
    let card_payload: Value = s.manager.read_with(cx, |m, cx| {
        assert_eq!(m.roster.monos.len(), 1);
        m.chats[&s.id]
            .read(cx)
            .mono_rows(cx)
            .iter()
            .filter(|row| row.role == "mono-card")
            .find_map(|row| serde_json::from_str::<Value>(&row.text).ok())
            .filter(|v| v["id"] == card_id)
            .expect("proposal card should be posted to transcript")
    });
    assert_eq!(card_payload["type"], "mono");
    assert_eq!(card_payload["id"], card_id);

    // Owner clicks Create Mono.
    let mut create_action = card_payload.clone();
    create_action["type"] = json!("mono-create");
    s.manager.update(cx, |m, cx| {
        m.card_action(&s.id, &create_action, cx);
    });
    cx.run_until_parked();

    let new_mono_id = s.manager.read_with(cx, |m, cx| {
        assert_eq!(m.roster.monos.len(), 2);
        let created = m
            .roster
            .monos
            .iter()
            .find(|mono| mono.name == "Reviewer")
            .expect("created Mono should exist");
        assert_eq!(created.mascot, "robot");
        assert_eq!(created.created_from_card.as_deref(), Some(card_id.as_str()));
        assert_eq!(created.projects, vec![s.project.clone()]);
        assert!(matches!(
            m.roster.get(&s.id).unwrap().card_outcomes.get(&card_id),
            Some(monocode_core::mono::CardOutcome::Created { mono_id }) if mono_id == &created.id
        ));
        let patched = m.chats[&s.id]
            .read(cx)
            .mono_rows(cx)
            .iter()
            .filter(|row| row.role == "mono-card")
            .find_map(|row| serde_json::from_str::<Value>(&row.text).ok())
            .filter(|v| v["id"] == card_id)
            .expect("proposal card should remain in transcript");
        assert_eq!(patched["status"], "created");
        assert_eq!(patched["createdMonoId"], created.id);
        created.id.clone()
    });

    // Seeded SOUL.md contains template guidance and purpose.
    let soul = mono::files::read(&s.root, &new_mono_id, None, "SOUL.md")
        .unwrap()
        .text
        .unwrap();
    assert!(soul.contains("Review PRs for regressions"), "{soul}");
    assert!(soul.contains("Focus reviews on correctness"), "{soul}");

    // Orca-style hidden first-turn kickoff was enqueued for the new Mono.
    let kickoff_seen = s.manager.read_with(cx, |m, _| {
        m.roster
            .get(&new_mono_id)
            .unwrap()
            .outbox
            .iter()
            .any(|msg| {
                msg.internal
                    && msg
                        .text
                        .contains("You were just created to help with: Review PRs for regressions")
                    && msg.text.contains("Run no tools")
            })
    });
    assert!(
        kickoff_seen,
        "creating a Mono from a card must trigger the hidden first-turn kickoff"
    );

    // Repeating mono-create for the same card is idempotent.
    s.manager.update(cx, |m, cx| {
        m.card_action(&s.id, &create_action, cx);
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert_eq!(m.roster.monos.len(), 2);
    });
}

#[gpui::test]
fn mono_proposal_dismiss_records_outcome_and_enqueues_quiet_note(cx: &mut TestAppContext) {
    let s = setup(cx);
    s.manager.update(cx, |m, _| {
        m.pause_dispatch = true;
    });

    let offered = call(
        &s,
        "propose-release",
        "monos.propose",
        json!({
            "name": "Release Bot",
            "purpose": "Prepare changelogs and release checks",
            "template": "release"
        }),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let card_id = offered["cardId"].as_str().unwrap().to_string();

    s.manager.update(cx, |m, cx| {
        m.card_action(
            &s.id,
            &json!({
                "type": "mono-dismiss",
                "id": card_id,
                "name": "Release Bot"
            }),
            cx,
        );
    });
    cx.run_until_parked();

    s.manager.read_with(cx, |m, cx| {
        assert_eq!(m.roster.monos.len(), 1);
        assert_eq!(
            m.roster.get(&s.id).unwrap().card_outcomes.get(&card_id),
            Some(&monocode_core::mono::CardOutcome::Dismissed)
        );
        let note = m
            .roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .find(|msg| msg.internal && msg.text.contains("User dismissed the Mono proposal"))
            .expect("dismissing must enqueue a quiet internal note");
        assert!(note.text.contains("Release Bot"), "{}", note.text);

        let chat = m.chats[&s.id].read(cx);
        let patched = chat
            .mono_rows(cx)
            .iter()
            .filter(|row| row.role == "mono-card")
            .find_map(|row| serde_json::from_str::<Value>(&row.text).ok())
            .filter(|v| v["id"] == card_id)
            .expect("patched proposal card in transcript");
        assert_eq!(patched["status"], "dismissed");
    });
}

#[gpui::test]
fn monos_ask_and_handoff_coordinate_peers_enforce_guards_and_settle_cards(cx: &mut TestAppContext) {
    let s = setup(cx);
    let peer_id = s.manager.update(cx, |m, cx| {
        m.pause_dispatch = true;
        m.roster.get_mut(&s.id).unwrap().name = "Lead".into();
        let proposal = monocode_core::mono::MonoProposal {
            name: "Reviewer".into(),
            purpose: "Audit security and regressions".into(),
            template: Some("pr-review".into()),
            projects: vec![s.project.clone()],
            ..Default::default()
        };
        let peer_id = m
            .roster
            .create_from_proposal("seed-card", &proposal)
            .unwrap()
            .id
            .clone();
        m.ensure_chat(&peer_id, cx);
        peer_id
    });
    cx.run_until_parked();

    // Self-targeting is refused.
    let self_err = call(
        &s,
        "ask-self",
        "monos.ask",
        json!({"to": "Lead", "subject": "Ping", "body": "Hello myself"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap_err();
    assert!(self_err.contains("itself"), "{self_err}");

    // Ask peer Mono a question.
    let asked = call(
        &s,
        "ask-reviewer",
        "monos.ask",
        json!({
            "to": "Reviewer",
            "subject": "Check auth diff",
            "body": "Any regression in token refresh?"
        }),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    assert_eq!(asked["status"], "pending");
    assert_eq!(asked["purpose"], "question");
    assert_eq!(asked["to"], "Reviewer");
    let req_id = asked["requestId"].as_str().unwrap().to_string();

    // Verify Reviewer's outbox received the request, then settle as answered.
    s.manager.update(cx, |m, cx| {
        let peer_msg = m
            .roster
            .get(&peer_id)
            .unwrap()
            .outbox
            .iter()
            .find(|msg| msg.peer_request_id.as_deref() == Some(req_id.as_str()))
            .expect("peer should receive the queued request");
        assert!(peer_msg.internal);
        assert_eq!(peer_msg.peer_depth, 1);
        assert!(peer_msg.text.contains("Check auth diff"));

        m.settle_peer_request(
            &peer_id,
            &req_id,
            true,
            "Token refresh looks clean.".into(),
            cx,
        );
    });
    cx.run_until_parked();

    s.manager.read_with(cx, |m, cx| {
        let req = m
            .roster
            .peer_requests
            .iter()
            .find(|r| r.id == req_id)
            .unwrap();
        assert_eq!(req.status, monocode_core::mono::PeerStatus::Answered);
        assert_eq!(req.answer.as_deref(), Some("Token refresh looks clean."));

        let wakeup = m
            .roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .find(|msg| msg.internal && msg.text.contains("[Mono answer from Reviewer]"))
            .expect("answered question must wake the asking Mono");
        assert!(wakeup.text.contains("Token refresh looks clean."));

        let chat = m.chats[&s.id].read(cx);
        let patched = chat
            .mono_rows(cx)
            .iter()
            .filter(|row| row.role == "mono-card")
            .find_map(|row| serde_json::from_str::<Value>(&row.text).ok())
            .filter(|v| v["requestId"] == req_id)
            .expect("mono-request card in transcript");
        assert_eq!(patched["status"], "answered");
        assert_eq!(patched["answer"], "Token refresh looks clean.");
    });

    // Handoff defaults to notifyOnComplete: false — settling does not wake Lead.
    let outbox_before = s
        .manager
        .read_with(cx, |m, _| m.roster.get(&s.id).unwrap().outbox.len());
    let handed = call(
        &s,
        "handoff-reviewer",
        "monos.handoff",
        json!({
            "to": "Reviewer",
            "subject": "Own PR #42",
            "body": "Take over review follow-ups."
        }),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let handoff_id = handed["requestId"].as_str().unwrap().to_string();
    s.manager.update(cx, |m, cx| {
        m.settle_peer_request(&peer_id, &handoff_id, true, "Reviewed PR #42.".into(), cx);
    });
    cx.run_until_parked();
    s.manager.read_with(cx, |m, _| {
        assert_eq!(
            m.roster.get(&s.id).unwrap().outbox.len(),
            outbox_before,
            "handoff with notifyOnComplete=false must not wake the sender"
        );
    });

    // Depth guard: peer_depth >= MAX_PEER_DEPTH (3) is refused.
    s.manager.update(cx, |m, _| {
        m.inflight.insert(
            s.id.clone(),
            Message {
                id: "depth-msg".into(),
                text: "deep".into(),
                internal: true,
                peer_depth: 3,
                ..Default::default()
            },
        );
    });
    let depth_err = call(
        &s,
        "ask-too-deep",
        "monos.ask",
        json!({"to": "Reviewer", "subject": "Loop", "body": "Stop here"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap_err();
    assert!(
        depth_err.contains("Maximum Mono delegation depth"),
        "{depth_err}"
    );
    s.manager.update(cx, |m, _| {
        m.inflight.remove(&s.id);
    });

    // Burst guard: more than 5 peer requests in the same turn is refused (2 already used above).
    for i in 0..3 {
        call(
            &s,
            &format!("burst-ok-{i}"),
            "monos.ask",
            json!({"to": "Reviewer", "subject": format!("Q{i}"), "body": "Checking"}),
            cx,
        )
        .try_recv()
        .unwrap()
        .unwrap();
    }
    let burst_err = call(
        &s,
        "burst-over",
        "monos.ask",
        json!({"to": "Reviewer", "subject": "Q6", "body": "Too many"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap_err();
    assert!(burst_err.contains("Maximum peer requests"), "{burst_err}");
}

/// A second Mono named Reviewer with a question from `s.id` pending. Returns
/// the Reviewer's ID, the request's ID and its card's ID.
fn pending_question(s: &Setup, cx: &mut TestAppContext) -> (String, String, String) {
    let peer_id = s.manager.update(cx, |m, cx| {
        m.pause_dispatch = true;
        m.roster.get_mut(&s.id).unwrap().name = "Lead".into();
        let proposal = monocode_core::mono::MonoProposal {
            name: "Reviewer".into(),
            purpose: "Audit security and regressions".into(),
            projects: vec![s.project.clone()],
            ..Default::default()
        };
        let peer_id = m
            .roster
            .create_from_proposal("seed-card", &proposal)
            .unwrap()
            .id
            .clone();
        m.ensure_chat(&peer_id, cx);
        peer_id
    });
    cx.run_until_parked();
    let asked = call(
        s,
        "ask-reviewer",
        "monos.ask",
        json!({"to": "Reviewer", "subject": "Check auth diff", "body": "Any regression?"}),
        cx,
    )
    .try_recv()
    .unwrap()
    .unwrap();
    let text = |key: &str| asked[key].as_str().unwrap().to_string();
    (peer_id, text("requestId"), text("cardId"))
}

/// The stored answer, the message relayed to the asker, and the asker's card.
fn settled_question(
    s: &Setup,
    request_id: &str,
    cx: &mut TestAppContext,
) -> (String, String, Value) {
    s.manager.read_with(cx, |m, cx| {
        let request = m
            .roster
            .peer_requests
            .iter()
            .find(|r| r.id == request_id)
            .unwrap();
        assert_eq!(request.status, monocode_core::mono::PeerStatus::Answered);
        let relay = m
            .roster
            .get(&s.id)
            .unwrap()
            .outbox
            .iter()
            .find(|msg| msg.internal && msg.text.starts_with("[Mono answer from Reviewer]"))
            .expect("an answered question must wake the asking Mono");
        let card = m.chats[&s.id]
            .read(cx)
            .mono_rows(cx)
            .iter()
            .filter(|row| row.role == "mono-card")
            .find_map(|row| {
                serde_json::from_str::<Value>(&row.text)
                    .ok()
                    .filter(|card| card["requestId"] == request_id)
            })
            .expect("mono-request card in transcript");
        (request.answer.clone().unwrap(), relay.text.clone(), card)
    })
}

/// The request queued for the Reviewer.
fn queued_request(m: &Monos, peer_id: &str, request_id: &str) -> Message {
    let queued = &m.roster.get(peer_id).unwrap().outbox;
    queued
        .iter()
        .find(|msg| msg.peer_request_id.as_deref() == Some(request_id))
        .unwrap()
        .clone()
}

/// Saves a private exchange between the user and the Reviewer, as an earlier turn.
fn private_exchange(chat: &Entity<Conversation>, store: &Database, cx: &mut TestAppContext) {
    let mut earlier = monocode_core::transcript::Transcript::default();
    for (role, text) in [
        ("user", "Private question"),
        ("assistant", "Private answer."),
    ] {
        earlier.begin(role);
        earlier.append(text);
    }
    chat.update(cx, |chat, cx| {
        assert!(chat.mono_rows(cx).is_empty());
        locked(store)
            .unwrap()
            .write_rows(chat.summary.id, 0, &earlier.rows)
            .unwrap();
        chat.transcript
            .update(cx, |t, cx| t.patch(0, earlier.rows, cx));
    });
}

/// Finishes the Reviewer's turn for a request with `reply`'s rows, after an
/// earlier private exchange, through the same event a real turn ends with.
fn finish_peer_turn(
    s: &Setup,
    peer_id: &str,
    request_id: &str,
    reply: &[(&str, &str)],
    cx: &mut TestAppContext,
) {
    let chat = s.manager.read_with(cx, |m, _| m.chats[peer_id].clone());
    private_exchange(&chat, &s.store, cx);
    s.manager.update(cx, |m, cx| {
        let message = queued_request(m, peer_id, request_id);
        let transcript = chat.read(cx).transcript.clone();
        transcript.update(cx, |t, cx| {
            let settings = Settings {
                internal_message: message.internal,
                ..Default::default()
            };
            t.submit_prompt(&message.text, &settings, cx);
            let prompt = t.source_rows().iter().rfind(|row| row.is_prompt()).unwrap();
            assert_eq!(prompt.role, "mono-system");
            let mut rows = monocode_core::transcript::Transcript::default();
            for (role, text) in reply {
                rows.begin(role);
                rows.append(text);
            }
            // Replaces the empty assistant row the send opened.
            t.patch(t.source_rows().len() - 1, rows.rows, cx);
        });
        m.inflight.insert(peer_id.into(), message);
    });
    chat.update(cx, |chat, cx| {
        assert!(!chat.busy);
        assert!(chat.external_outcome(cx).0, "the turn must have succeeded");
        cx.emit(SessionChanged);
    });
    cx.run_until_parked();
}

#[gpui::test]
fn finished_peer_turn_relays_its_whole_reply_and_clips_only_the_notification(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    let (peer_id, request_id, _) = pending_question(&s, cx);
    let first = "The token refresh path is sound. ".repeat(12);
    let first = first.trim();
    let answer = format!("{first}\n\nSecond paragraph.\n\n- One caveat\n- Another caveat");
    assert!(first.chars().count() > 240);

    let notified = Arc::new(Mutex::new(Vec::new()));
    let seen = notified.clone();
    let _subscription = cx.update(|cx| {
        cx.subscribe(&s.manager, move |_, event: &NotificationFinished, _| {
            seen.lock().unwrap().push(event.body.clone());
        })
    });
    finish_peer_turn(
        &s,
        &peer_id,
        &request_id,
        &[
            ("assistant", "Let me check."),
            ("tool", "{}"),
            ("assistant", &answer),
        ],
        cx,
    );

    let whole = format!("Let me check.\n\n{answer}");
    let (stored, relay, card) = settled_question(&s, &request_id, cx);
    assert_eq!(stored, whole);
    assert_eq!(
        relay,
        format!(
            "[Mono answer from Reviewer]\nSubject: Check auth diff\n\n{whole}\n\nUse this answer to continue or finish your response to the user."
        )
    );
    assert_eq!(card["answer"], whole.as_str());

    let notified = notified.lock().unwrap();
    assert_eq!(notified.len(), 1);
    assert_eq!(notified[0].encode_utf16().count(), 240);
    assert_eq!(
        notified[0],
        crate::notifications::delivery::clip_body(&answer)
    );
    assert!(notified[0].ends_with('…'));
}

#[gpui::test]
fn peer_answer_survives_its_opening_note_and_a_closing_line_after_saving_memory(
    cx: &mut TestAppContext,
) {
    let s = setup(cx);
    let (peer_id, request_id, _) = pending_question(&s, cx);
    let note = "Looking into the token refresh path first. ".repeat(4);
    // Fits with the closing line, but not with the opening note as well.
    let answer = "é".repeat(5_950);
    finish_peer_turn(
        &s,
        &peer_id,
        &request_id,
        &[
            ("assistant", &note),
            ("tool", "{}"),
            ("assistant", &answer),
            ("tool", "{}"),
            ("assistant", "Saved."),
        ],
        cx,
    );
    let (stored, relay, _) = settled_question(&s, &request_id, cx);
    assert_eq!(stored, format!("{answer}\n\nSaved."));
    assert!(relay.contains(&stored));
}

#[gpui::test]
fn failed_peer_request_never_relays_an_earlier_private_turn(cx: &mut TestAppContext) {
    // A turn can fail before its prompt is saved, when the latest prompt in
    // the chat is still the private one, or after.
    for prompt_saved in [false, true] {
        let s = setup(cx);
        let (peer_id, request_id, _) = pending_question(&s, cx);
        let chat = s.manager.read_with(cx, |m, _| m.chats[&peer_id].clone());
        private_exchange(&chat, &s.store, cx);
        let session = chat.read_with(cx, |chat, _| chat.summary.id);
        if !prompt_saved {
            locked(&s.store)
                .unwrap()
                .mark_edit_recovery_required(session)
                .unwrap();
        }
        // `dispatch` without its pause, so only this turn runs. It really runs,
        // and neither failure gets as far as starting a provider.
        s.manager.update(cx, |m, cx| {
            let message = queued_request(m, &peer_id, &request_id);
            chat.update(cx, |chat, cx| {
                chat.summary.provider = "fixture".into();
                chat.summary.cwd = "/missing/peer-project".into();
                assert!(chat.mono_dispatch(&message, cx));
            });
            m.inflight.insert(peer_id.clone(), message);
        });
        cx.run_until_parked();

        chat.read_with(cx, |chat, cx| {
            let rows = chat.mono_rows(cx);
            assert!(rows.iter().any(|row| row.text == "Private answer."));
            let prompt = rows.iter().rfind(|row| row.is_prompt()).unwrap();
            let expected = if prompt_saved { "mono-system" } else { "user" };
            assert_eq!(prompt.role, expected, "prompt_saved: {prompt_saved}");
        });
        s.manager.read_with(cx, |m, _| {
            let request = m
                .roster
                .peer_requests
                .iter()
                .find(|r| r.id == request_id)
                .unwrap();
            assert_eq!(request.status, monocode_core::mono::PeerStatus::Failed);
            let answer = request.answer.as_deref().unwrap();
            assert!(!answer.trim().is_empty(), "the error itself is relayed");
            let relay = m
                .roster
                .get(&s.id)
                .unwrap()
                .outbox
                .iter()
                .find(|msg| msg.text.starts_with("[Mono request failed from Reviewer]"))
                .expect("a failed question must wake the asking Mono");
            assert!(relay.text.contains(answer));
            for text in [answer, relay.text.as_str()] {
                assert!(!text.contains("Private"), "{prompt_saved}: {text}");
            }
        });
    }
}

#[gpui::test]
fn long_peer_answer_is_capped_for_the_relay_and_previewed_on_its_card(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let (peer_id, request_id, card_id) = pending_question(&s, cx);
    // Multibyte, so a byte-based cap would cut a different amount.
    let reply = "é finding\n\n".repeat(700);
    let capped: String = reply.chars().take(6_000).collect();
    assert!(reply.trim().chars().count() > 6_000);
    s.manager.update(cx, |m, cx| {
        m.settle_peer_request(&peer_id, &request_id, true, reply, cx)
    });
    cx.run_until_parked();

    let (stored, relay, card) = settled_question(&s, &request_id, cx);
    assert_eq!(stored.chars().count(), 6_000);
    assert_eq!(stored, capped);
    assert_eq!(
        relay,
        format!(
            "[Mono answer from Reviewer]\nSubject: Check auth diff\n\n{capped}\n\nUse this answer to continue or finish your response to the user."
        )
    );
    let preview = monocode_core::mono::cards::peer_answer_preview(&capped);
    assert!(preview.ends_with('…'));
    assert_eq!(card["answer"], preview.as_str());

    // Expanded, the card stays a bounded height: about 20 lines of answer.
    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| m.open(&s.id, window, cx));
            s.manager.update(cx, |m, cx| m.dismiss_settings(window, cx));
        })
        .unwrap();
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();
    let selector: &'static str = format!("mono-request-card-{card_id}").leak();
    let collapsed = visual.debug_bounds(selector).unwrap().size.height;
    let toggle = visual.debug_bounds("mono-request-toggle").unwrap();
    visual.simulate_click(toggle.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let expanded = visual.debug_bounds(selector).unwrap().size.height;
    assert!(expanded > collapsed, "{expanded:?} vs {collapsed:?}");
    assert!(expanded < px(700.), "{expanded:?}");
}

#[gpui::test]
fn variation_b_v2_cards_render_and_handle_proposal_edit_and_multi_choice(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let proposal = monocode_core::mono::MonoProposal {
        name: "Reviewer".into(),
        purpose: "Review pull requests".into(),
        template: Some("pr-review".into()),
        projects: vec![s.project.clone()],
        note: Some("Watches Rust crates".into()),
        ..Default::default()
    };
    let proposal_card =
        monocode_core::mono::cards::mono_proposal_card("card-prop-1", &proposal, "robot", 0x459cf7);
    let choices_card = json!({
        "type": "choices",
        "id": "card-choice-1",
        "question": "Which checks should run?",
        "note": "Select one or more",
        "multi": true,
        "options": [
            {"label": "Clippy", "detail": "Deny warnings across crates", "recommended": true},
            {"label": "Unit tests", "detail": "Run monocode-core and gpui tests"}
        ]
    });

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", proposal_card.to_string(), cx)
                        .unwrap();
                    chat.mono_post("mono-card", choices_card.to_string(), cx)
                        .unwrap();
                });
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Proposal card Variation B v2 controls are rendered.
    let inspect = visual.debug_bounds("mono-proposal-inspect-soul").unwrap();
    assert!(visual.debug_bounds("mono-proposal-edit").is_some());
    assert!(visual.debug_bounds("mono-proposal-dismiss").is_some());
    assert!(visual.debug_bounds("mono-proposal-create").is_some());

    // Toggle Inspect SOUL disclosure.
    visual.simulate_click(inspect.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let transcript = s
        .manager
        .read_with(visual, |m, cx| m.chats[&s.id].read(cx).transcript.clone());
    assert!(transcript.read_with(visual, |t, _| {
        t.mono_cards.expanded_soul.contains("card-prop-1")
    }));

    // Open inline Edit (re-query bounds after Inspect SOUL expanded the card), rename, and click Create Mono.
    let edit = visual.debug_bounds("mono-proposal-edit").unwrap();
    visual.simulate_click(edit.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    transcript.update(visual, |t, cx| {
        let fields = t
            .mono_cards
            .editing_proposal
            .get("card-prop-1")
            .expect("inline edit fields should be open");
        fields
            .name
            .update(cx, |f, cx| f.set_text("Custom Reviewer".into(), cx));
    });
    visual.run_until_parked();
    visual.refresh().unwrap();

    let create_btn = visual.debug_bounds("mono-proposal-create").unwrap();
    visual.simulate_click(create_btn.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    s.manager.read_with(visual, |m, _| {
        assert!(
            m.roster
                .monos
                .iter()
                .any(|mono| mono.name == "Custom Reviewer"),
            "inline edited proposal name should be used when creating the Mono"
        );
    });

    // Multi-select choices card: select both options and click Send selected.
    let opt0 = visual.debug_bounds("mono-choice-0").unwrap();
    visual.simulate_click(opt0.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let opt1 = visual.debug_bounds("mono-choice-1").unwrap();
    visual.simulate_click(opt1.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let send = visual.debug_bounds("mono-choice-send-selected").unwrap();
    visual.simulate_click(send.center(), Default::default());
    visual.run_until_parked();

    s.manager.read_with(visual, |m, _| {
        assert!(
            m.roster
                .get(&s.id)
                .unwrap()
                .outbox
                .iter()
                .any(|msg| !msg.internal && msg.text == "Clippy, Unit tests"),
            "multi-select Send selected should enqueue comma-joined choices"
        );
    });
}

#[gpui::test]
fn habit_card_instructions_disclosure_edit_prefill_and_quiet_dismiss(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let habit_card = json!({
        "type": "habit",
        "id": "card-habit-1",
        "name": "Morning CI sweep",
        "note": "Check main branch workflows every morning",
        "instructions": "Inspect GitHub Actions failures on main and summarize blockers. Return NOTHING_TO_REPORT if green.",
        "schedule": {
            "scheduleKind": "daily",
            "time": "09:00",
            "minute": 0,
            "dayOfWeek": 1
        }
    });

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", habit_card.to_string(), cx)
                        .unwrap();
                });
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Instructions disclosure toggle appears because note and instructions differ.
    assert!(
        visual
            .debug_bounds("mono-habit-instructions-drawer")
            .is_none()
    );
    let toggle = visual
        .debug_bounds("mono-habit-instructions-toggle")
        .expect("habit card should show Instructions toggle when note and instructions differ");
    visual.simulate_click(toggle.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual
            .debug_bounds("mono-habit-instructions-drawer")
            .is_some()
    );
    let transcript = s
        .manager
        .read_with(visual, |m, cx| m.chats[&s.id].read(cx).transcript.clone());
    assert!(transcript.read_with(visual, |t, _| {
        t.mono_cards.expanded_habit.contains("card-habit-1")
    }));

    // Edit pre-fills the habit editor and routes to Route::NewHabit.
    let edit_btn = visual.debug_bounds("mono-habit-card-edit").unwrap();
    visual.simulate_click(edit_btn.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    s.manager.read_with(visual, |m, cx| {
        assert!(matches!(m.route, Some(Route::NewHabit)));
        assert_eq!(m.fields["habit-name"].read(cx).content, "Morning CI sweep");
        assert!(
            m.fields["habit-instructions"]
                .read(cx)
                .content
                .contains("NOTHING_TO_REPORT")
        );
    });

    // Quiet dismiss clears disclosure state, persists Dismissed outcome, and queues internal note.
    let dismiss_btn = visual.debug_bounds("mono-habit-card-dismiss").unwrap();
    visual.simulate_click(dismiss_btn.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(transcript.read_with(visual, |t, _| {
        !t.mono_cards.expanded_habit.contains("card-habit-1")
    }));
    s.manager.read_with(visual, |m, _| {
        assert_eq!(
            m.roster
                .get(&s.id)
                .unwrap()
                .card_outcomes
                .get("card-habit-1"),
            Some(&monocode_core::mono::CardOutcome::Dismissed)
        );
        assert!(
            m.roster
                .get(&s.id)
                .unwrap()
                .outbox
                .iter()
                .any(|msg| msg.internal && msg.text.contains("Morning CI sweep"))
        );
    });
}

#[gpui::test]
fn soul_settings_starter_template_chip_populates_and_saves_soul(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    s.manager.update(cx, |m, cx| {
        m.settings = Some(SettingsSection::Soul);
        m.reload_files(&s.id, cx);
        cx.notify();
    });

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(visual.debug_bounds("mono-soul-templates").is_some());
    let tpl_btn = visual
        .debug_bounds("mono-soul-template-pr-review")
        .expect("PR Reviewer template chip should render in Soul settings");
    visual.simulate_click(tpl_btn.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    let tpl = monocode_core::mono::templates::find("pr-review").unwrap();
    let expected = monocode_core::mono::templates::render_soul(tpl.purpose, None, Some(tpl));
    s.manager.read_with(visual, |m, cx| {
        let key = format!("file:{}:SOUL.md", s.id);
        let editor = m.fields.get(&key).expect("SOUL.md editor should exist");
        assert_eq!(editor.read(cx).content, expected);
    });
    let on_disk = monocode_core::mono::files::read(&s.root, &s.id, None, "SOUL.md")
        .unwrap()
        .text
        .unwrap_or_default();
    assert_eq!(on_disk, expected);
}

#[gpui::test]
fn choices_custom_reply_and_mono_proposal_name_taken_hint_render(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let choices_card = json!({
        "type": "choices",
        "id": "card-choice-custom",
        "question": "Which test suite should run?",
        "options": ["Unit tests", "Lint"]
    });
    let colliding = monocode_core::mono::MonoProposal {
        name: "Lead".into(),
        purpose: "Duplicate Lead proposal".into(),
        projects: vec![s.project.clone()],
        ..Default::default()
    };
    let proposal_card = monocode_core::mono::cards::mono_proposal_card(
        "card-prop-collision",
        &colliding,
        "robot",
        0x459cf7,
    );

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.roster.get_mut(&s.id).unwrap().name = "Lead".into();
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", choices_card.to_string(), cx)
                        .unwrap();
                    chat.mono_post("user", "Run only integration tests".into(), cx)
                        .unwrap();
                    chat.mono_post("mono-card", proposal_card.to_string(), cx)
                        .unwrap();
                });
                m.refresh_cards(cx);
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual.debug_bounds("mono-choices-custom-reply").is_some(),
        "custom typed reply after choices card should render settled Replied footer"
    );
    assert!(
        visual
            .debug_bounds("mono-proposal-name-taken-hint")
            .is_some(),
        "colliding proposal name should render actionable Edit-to-rename hint"
    );
}

#[gpui::test]
fn multiple_choices_cards_answer_independently(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let card_one = json!({
        "type": "choices",
        "id": "card-kenning",
        "question": "Kenning: what should we do with the uncommitted worktree?",
        "options": [
            {"label": "Commit prototype changes locally", "recommended": true},
            {"label": "Review scorecard & diff first"},
            {"label": "Discard ui-a11y-prototype worktree"}
        ]
    });
    let card_two = json!({
        "type": "choices",
        "id": "card-monocode",
        "question": "MonoCode: how do you want to handle the two local branches?",
        "options": [
            {"label": "Hand off port/upstream-fixes to MonoShip", "recommended": true},
            {"label": "Hand off both branches to MonoShip"},
            {"label": "Leave local for review"}
        ]
    });

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", card_one.to_string(), cx)
                        .unwrap();
                    chat.mono_post("mono-card", card_two.to_string(), cx)
                        .unwrap();
                });
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual
            .debug_bounds("mono-choices-open-card-kenning")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("mono-choices-open-card-monocode")
            .is_some()
    );

    // Clicking an option on the first card must answer only the first card.
    let first_opt = visual
        .debug_bounds("mono-choice-option-card-kenning-0")
        .unwrap();
    visual.simulate_click(first_opt.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual
            .debug_bounds("mono-choices-answered-card-kenning")
            .is_some(),
        "first card should settle as Answered after clicking its option"
    );
    assert!(
        visual
            .debug_bounds("mono-choices-open-card-monocode")
            .is_some(),
        "second card must remain open while first card's reply is queued"
    );
    assert!(
        visual
            .debug_bounds("mono-choices-answered-card-monocode")
            .is_none(),
        "second card must not be marked Answered by clicking the first card"
    );
    assert!(
        visual.debug_bounds("mono-choices-custom-reply").is_none(),
        "second card must not render a Replied footer from the first card's choice"
    );

    let first_msg = s.manager.read_with(visual, |m, _| {
        let mono = m.roster.get(&s.id).unwrap();
        assert_eq!(
            mono.card_outcomes.get("card-kenning"),
            Some(&monocode_core::mono::CardOutcome::Answered {
                answer: "Commit prototype changes locally".into(),
                message: Some(
                    "Kenning: what should we do with the uncommitted worktree?\nCommit prototype changes locally"
                        .into()
                ),
            })
        );
        assert!(!mono.card_outcomes.contains_key("card-monocode"));
        let msg = mono.outbox.last().unwrap();
        assert_eq!(msg.source_card_id.as_deref(), Some("card-kenning"));
        assert_eq!(
            msg.text,
            "Kenning: what should we do with the uncommitted worktree?\nCommit prototype changes locally"
        );
        msg.text.clone()
    });

    // Once the first reply lands as a persisted user row, the second card must still stay open.
    s.manager.update(visual, |m, cx| {
        m.roster.get_mut(&s.id).unwrap().outbox.clear();
        m.configure_chat(&s.id, cx);
        m.chats[&s.id].update(cx, |chat, cx| {
            chat.mono_post("user", first_msg, cx).unwrap();
        });
    });
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual
            .debug_bounds("mono-choices-answered-card-kenning")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("mono-choices-open-card-monocode")
            .is_some(),
        "second card must stay open even after the first card's user reply is in the transcript"
    );
    assert!(
        visual.debug_bounds("mono-choices-custom-reply").is_none(),
        "second card must not treat the first card's dispatched reply as its own custom reply"
    );

    // Now answer the second card independently.
    let second_opt = visual
        .debug_bounds("mono-choice-option-card-monocode-0")
        .unwrap();
    visual.simulate_click(second_opt.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual
            .debug_bounds("mono-choices-answered-card-kenning")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("mono-choices-answered-card-monocode")
            .is_some(),
        "second card should settle as Answered once its own option is clicked"
    );
    assert!(
        visual.debug_bounds("mono-choices-custom-reply").is_none(),
        "both cards matched their own chosen options rather than falling back to Replied"
    );
    s.manager.read_with(visual, |m, cx| {
        let mono = m.roster.get(&s.id).unwrap();
        assert_eq!(
            mono.card_outcomes.get("card-monocode"),
            Some(&monocode_core::mono::CardOutcome::Answered {
                answer: "Hand off port/upstream-fixes to MonoShip".into(),
                message: Some(
                    "MonoCode: how do you want to handle the two local branches?\nHand off port/upstream-fixes to MonoShip"
                        .into()
                ),
            })
        );
        let msg = mono.outbox.last().unwrap();
        assert_eq!(msg.source_card_id.as_deref(), Some("card-monocode"));
        assert_eq!(
            msg.text,
            "MonoCode: how do you want to handle the two local branches?\nHand off port/upstream-fixes to MonoShip"
        );
        let cards: Vec<Value> = m.chats[&s.id]
            .read(cx)
            .mono_rows(cx)
            .iter()
            .filter(|r| r.role == "mono-card")
            .map(|r| serde_json::from_str(&r.text).unwrap())
            .collect();
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0]["chosen"], "Commit prototype changes locally");
        assert_eq!(cards[1]["chosen"], "Hand off port/upstream-fixes to MonoShip");
    });
}

#[gpui::test]
fn mono_proposal_renders_projects_with_logo_and_synced_appearance(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let other_project = format!("{}-other", s.project);
    let proposal = monocode_core::mono::MonoProposal {
        name: "Compass".into(),
        purpose: "Everyday project lead".into(),
        projects: vec![s.project.clone(), other_project.clone()],
        ..Default::default()
    };
    let proposal_card = monocode_core::mono::cards::mono_proposal_card(
        "card-prop-proj",
        &proposal,
        "robot",
        0x459cf7,
    );

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", proposal_card.to_string(), cx)
                        .unwrap();
                });
                m.refresh_cards(cx);
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    // What the first project's icon paints, relative to its item.
    let icon_shapes = |visual: &mut gpui::VisualTestContext| {
        let item = visual.debug_bounds("mono-proposal-project-0").unwrap();
        visual.update(|window, _| {
            let scale = window.scale_factor();
            let (left, top) = (
                f32::from(item.left()) * scale,
                f32::from(item.top()) * scale,
            );
            let (right, bottom) = (left + 14. * scale, f32::from(item.bottom()) * scale);
            window
                .painted_quads()
                .into_iter()
                .filter_map(|quad| {
                    let (x, y) = (quad.bounds.origin.x.0, quad.bounds.origin.y.0);
                    let inside = x >= left && x < right && y >= top && y < bottom;
                    inside.then(|| {
                        let (x, y) = ((x - left).round(), (y - top).round());
                        format!("{x} {y} {:?} {:?}", quad.bounds.size, quad.background)
                    })
                })
                .collect::<Vec<_>>()
        })
    };
    let default_icon = icon_shapes(visual);
    assert!(!default_icon.is_empty());
    let first_before = visual.debug_bounds("mono-proposal-project-0").unwrap();
    let second_before = visual.debug_bounds("mono-proposal-project-1").unwrap();
    assert!(first_before.size.width > px(14.));
    assert!(second_before.size.width > px(14.));

    // Saving a custom project appearance (custom label + logo) on Shell syncs
    // live to the Mono transcript and updates the rendered project item.
    s.window
        .update(visual, |shell, _, cx| {
            shell.save_project_appearance(
                s.project.clone(),
                monocode_core::project_appearance::ProjectAppearance {
                    name: "App".into(),
                    logo: Some("/tmp/monocode-test-logo.png".into()),
                    ..Default::default()
                },
                cx,
            );
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    let transcript = s
        .manager
        .read_with(visual, |m, cx| m.chats[&s.id].read(cx).transcript.clone());
    transcript.read_with(visual, |t, _| {
        let appearance = t
            .mono_cards
            .project_appearances
            .get(&s.project)
            .expect("saved project appearance should sync to open Mono transcript");
        assert_eq!(appearance.name, "App");
        assert_eq!(
            appearance.logo.as_deref(),
            Some("/tmp/monocode-test-logo.png")
        );
    });
    // That logo doesn't exist, so the card still paints the same default icon.
    assert_eq!(icon_shapes(visual), default_icon);
    let short_bounds = visual.debug_bounds("mono-proposal-project-0").unwrap();

    s.window
        .update(visual, |shell, _, cx| {
            shell.save_project_appearance(
                s.project.clone(),
                monocode_core::project_appearance::ProjectAppearance {
                    name: "Custom Monocode Workspace Label".into(),
                    logo: Some("/tmp/monocode-test-logo.png".into()),
                    ..Default::default()
                },
                cx,
            );
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    let long_bounds = visual.debug_bounds("mono-proposal-project-0").unwrap();
    assert!(
        long_bounds.size.width > short_bounds.size.width,
        "custom project label should update rendered proposal project item ({:?} -> {:?})",
        short_bounds.size.width,
        long_bounds.size.width
    );
}

#[gpui::test]
fn rail_pin_and_collapsible_others_work_in_focused_classic_and_icon_rail(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let other_project = format!("{}-other", s.project);
    let m1 = s.id.clone();

    let (m2, m3, m4) = s
        .window
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.create(vec![s.project.clone()], window, cx);
                let m2 = m.active.clone().unwrap();
                m.create(vec![other_project.clone()], window, cx);
                let m3 = m.active.clone().unwrap();
                m.create(vec![s.project.clone()], window, cx);
                let m4 = m.active.clone().unwrap();
                m.settings = None;
                m.close(cx);
                (m2, m3, m4)
            })
        })
        .unwrap();

    let row = |id: &str| -> &'static str { Box::leak(format!("mono-rail-{id}").into_boxed_str()) };
    let r1 = row(&m1);
    let r2 = row(&m2);
    let r3 = row(&m3);
    let r4 = row(&m4);

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(900.)));
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Focused mode, 0 pinned: Others toggle is still shown (expanded by default),
    // and only Monos assigned to the active project appear.
    assert!(visual.debug_bounds("mono-rail-others-toggle").is_some());
    assert!(visual.debug_bounds(r1).is_some());
    assert!(visual.debug_bounds(r2).is_some());
    assert!(visual.debug_bounds(r4).is_some());
    assert!(
        visual.debug_bounds(r3).is_none(),
        "unassigned Mono must not appear in Focused mode"
    );

    // Pin an unassigned Mono (m3) and an assigned Mono (m2).
    // m3 stays excluded from Focused for s.project; m2 moves above m1 and m4.
    s.window
        .update(visual, |_, _, cx| {
            s.manager.update(cx, |m, cx| {
                m.set_pinned(&m3, true, cx);
                m.set_pinned(&m2, true, cx);
                m.chats[&m1].update(cx, |chat, cx| {
                    chat.mono_post("assistant", "Unread update from m1".into(), cx)
                        .unwrap();
                    chat.busy = true;
                });
                m.chats[&m4].update(cx, |chat, cx| {
                    chat.settings.usage_limit = Some(Default::default());
                    cx.notify();
                });
            });
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(
        visual.debug_bounds(r3).is_none(),
        "pinning a Mono must not show it in Focused projects it is not assigned to"
    );
    let b2 = visual.debug_bounds(r2).expect("pinned m2 visible");
    let b1 = visual.debug_bounds(r1).expect("unpinned m1 visible");
    assert!(
        b2.top() < b1.top(),
        "pinned Mono must stay above unpinned Monos in Focused mode"
    );

    // Toggle sits in the Monos heading above pinned rows, with total count and secondary label.
    let toggle = visual
        .debug_bounds("mono-rail-others-toggle")
        .expect("Monos header toggle visible in Focused mode");
    assert!(
        toggle.bottom() <= b2.top(),
        "collapsible caret must live in the Monos heading above pinned rows"
    );
    assert!(visual.debug_bounds("mono-rail-count").is_some());
    assert!(visual.debug_bounds("mono-rail-secondary").is_some());

    // Collapse via click: unpinned rows hide, pinned stays visible, and
    // working / needs-you / unread indicators surface on the header toggle.
    visual.simulate_click(toggle.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(visual.debug_bounds(r2).is_some());
    assert!(visual.debug_bounds(r1).is_none());
    assert!(visual.debug_bounds(r4).is_none());
    assert!(visual.debug_bounds("mono-rail-count").is_some());
    assert!(visual.debug_bounds("mono-rail-secondary").is_some());
    assert!(visual.debug_bounds("mono-rail-others-working").is_some());
    assert!(visual.debug_bounds("mono-rail-others-needs-you").is_some());
    assert!(visual.debug_bounds("mono-rail-others-unread").is_some());

    // Persistence check: pins, order, and others_collapsed survive restart.
    {
        let db = locked(&s.store).unwrap();
        let reloaded = Roster::load(&db).unwrap();
        assert!(reloaded.others_collapsed);
        assert!(reloaded.get(&m2).unwrap().pinned);
        assert!(reloaded.get(&m3).unwrap().pinned);
        assert!(!reloaded.get(&m1).unwrap().pinned);
        assert!(!reloaded.get(&m4).unwrap().pinned);
    }

    // Classic mode (expanded project rail): global pinned list (m3 & m2) visible,
    // header toggle above pinned rows with all three status indicators.
    s.window
        .update(visual, |shell, _, cx| {
            shell.workspace.classic_layout = true;
            shell.workspace.project_rail_open = true;
            cx.notify();
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    let classic_toggle = visual.debug_bounds("mono-rail-others-toggle").unwrap();
    let classic_r3 = visual.debug_bounds(r3).expect("pinned m3 visible");
    assert!(
        classic_toggle.bottom() <= classic_r3.top(),
        "collapsible caret must sit in the Monos heading above pinned rows in Classic mode"
    );
    assert!(visual.debug_bounds(r2).is_some());
    assert!(visual.debug_bounds(r1).is_none());
    assert!(visual.debug_bounds(r4).is_none());
    assert!(visual.debug_bounds("mono-rail-count").is_some());
    assert!(visual.debug_bounds("mono-rail-secondary").is_some());
    assert!(visual.debug_bounds("mono-rail-others-working").is_some());
    assert!(visual.debug_bounds("mono-rail-others-needs-you").is_some());
    assert!(visual.debug_bounds("mono-rail-others-unread").is_some());

    // Expand in Classic mode -> unpinned rows appear below pinned rows.
    visual.simulate_click(classic_toggle.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds(r1).is_some());
    assert!(visual.debug_bounds(r4).is_some());
    assert!(
        visual.debug_bounds(r2).unwrap().top() < visual.debug_bounds(r1).unwrap().top(),
        "pinned Monos stay above unpinned Monos in Classic mode"
    );

    // Re-collapse and switch to the compact icon rail with Monos pinned to the icon rail.
    let classic_toggle = visual.debug_bounds("mono-rail-others-toggle").unwrap();
    visual.simulate_click(classic_toggle.center(), Default::default());
    s.window
        .update(visual, |shell, _, cx| {
            shell.workspace.classic_layout = true;
            shell.workspace.project_rail_open = false;
            shell.workspace.preferences.rail_monos_pinned = true;
            cx.notify();
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(visual.debug_bounds(r3).is_some());
    assert!(visual.debug_bounds(r2).is_some());
    assert!(visual.debug_bounds(r1).is_none());
    assert!(visual.debug_bounds(r4).is_none());
    assert!(visual.debug_bounds("mono-rail-others-toggle").is_some());
    assert!(visual.debug_bounds("mono-rail-others-working").is_some());
    assert!(visual.debug_bounds("mono-rail-others-needs-you").is_some());
    assert!(visual.debug_bounds("mono-rail-others-unread").is_some());

    // Expand from the icon rail -> unpinned Monos appear in the icon rail.
    let compact_toggle = visual.debug_bounds("mono-rail-others-toggle").unwrap();
    visual.simulate_click(compact_toggle.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds(r1).is_some());
    assert!(visual.debug_bounds(r4).is_some());

    // Project access was never modified by pinning, unpinning, or collapsing.
    s.manager.read_with(visual, |m, _| {
        assert_eq!(m.roster.get(&m1).unwrap().projects, vec![s.project.clone()]);
        assert_eq!(m.roster.get(&m2).unwrap().projects, vec![s.project.clone()]);
        assert_eq!(
            m.roster.get(&m3).unwrap().projects,
            vec![other_project.clone()]
        );
        assert_eq!(m.roster.get(&m4).unwrap().projects, vec![s.project.clone()]);
    });
}

#[test]
fn mono_header_labels_show_total_and_pinned_or_hidden_counts() {
    assert_eq!(mono_header_secondary_label(3, 0, true), None);
    assert_eq!(mono_header_secondary_label(0, 8, false), None);
    assert_eq!(
        mono_header_secondary_label(0, 8, true).as_deref(),
        Some("8 hidden")
    );
    assert_eq!(
        mono_header_secondary_label(3, 8, false).as_deref(),
        Some("3 pinned")
    );
    assert_eq!(
        mono_header_secondary_label(3, 8, true).as_deref(),
        Some("8 hidden")
    );

    let summary = CollapsedMonosSummary {
        working: 1,
        needs_you: 1,
        unread: 2,
        ..Default::default()
    };
    assert_eq!(
        mono_header_toggle_aria_label(3, 2, true, &summary),
        "Monos, 5 monos, 2 hidden, 1 working, 1 needs you, 2 new replies"
    );
    assert_eq!(
        mono_header_toggle_aria_label(3, 2, false, &summary),
        "Monos, 5 monos, 3 pinned"
    );
    assert_eq!(
        mono_header_toggle_aria_label(0, 2, false, &summary),
        "Monos, 2 monos"
    );
}

#[gpui::test]
fn rail_reorder_keeps_pinned_on_top_and_preserves_project_access(cx: &mut TestAppContext) {
    let s = setup(cx);
    let project_b = format!("{}-b", s.project);
    let p1 = s.id.clone();

    let (p2, u1, u2) = s
        .window
        .update(cx, |shell, window, cx| {
            shell.workspace.classic_layout = true;
            shell.workspace.project_rail_open = true;
            cx.notify();
            s.manager.update(cx, |m, cx| {
                m.create(vec![s.project.clone(), project_b.clone()], window, cx);
                let p2 = m.active.clone().unwrap();
                m.create(vec![project_b.clone()], window, cx);
                let u1 = m.active.clone().unwrap();
                m.create(vec![s.project.clone()], window, cx);
                let u2 = m.active.clone().unwrap();
                m.set_pinned(&p1, true, cx);
                m.set_pinned(&p2, true, cx);
                m.settings = None;
                m.close(cx);
                (p2, u1, u2)
            })
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(900.)));
    visual.run_until_parked();
    visual.refresh().unwrap();

    let ids = |m: &Monos| -> Vec<String> { m.roster.monos.iter().map(|m| m.id.clone()).collect() };
    let drag_onto = |from: &str, onto: &str, visual: &mut gpui::VisualTestContext| {
        s.window
            .update(visual, |_, _, cx| {
                s.manager.update(cx, |m, cx| {
                    m.drag = Some((
                        from.to_owned(),
                        gpui::Point::default(),
                        Some(onto.to_owned()),
                    ));
                    m.skip_click = true;
                    m.finish_reorder(cx);
                });
            })
            .unwrap();
        visual.run_until_parked();
        visual.refresh().unwrap();
    };

    s.manager.read_with(visual, |m, _| {
        assert_eq!(ids(m), vec![p1.clone(), p2.clone(), u1.clone(), u2.clone()]);
    });

    // Reorder within pinned.
    drag_onto(&p1, &p2, visual);
    s.manager.read_with(visual, |m, _| {
        assert_eq!(ids(m), vec![p2.clone(), p1.clone(), u1.clone(), u2.clone()]);
    });

    // Reorder within Others.
    drag_onto(&u1, &u2, visual);
    s.manager.read_with(visual, |m, _| {
        assert_eq!(ids(m), vec![p2.clone(), p1.clone(), u2.clone(), u1.clone()]);
    });

    // Cross-section drag is ignored so pinned always stays on top.
    drag_onto(&p2, &u1, visual);
    drag_onto(&u2, &p1, visual);
    s.manager.read_with(visual, |m, _| {
        assert_eq!(ids(m), vec![p2.clone(), p1.clone(), u2.clone(), u1.clone()]);
    });

    let db = locked(&s.store).unwrap();
    let reloaded = Roster::load(&db).unwrap();
    let reloaded_ids: Vec<String> = reloaded.monos.iter().map(|m| m.id.clone()).collect();
    assert_eq!(
        reloaded_ids,
        vec![p2.clone(), p1.clone(), u2.clone(), u1.clone()]
    );
    assert_eq!(reloaded.get(&p1).unwrap().projects, vec![s.project.clone()]);
    assert_eq!(
        reloaded.get(&p2).unwrap().projects,
        vec![s.project.clone(), project_b.clone()]
    );
    assert_eq!(reloaded.get(&u1).unwrap().projects, vec![project_b]);
    assert_eq!(reloaded.get(&u2).unwrap().projects, vec![s.project.clone()]);
}

const EDGE_PILL: &str = "rail-offscreen-monos";

/// The original layout's open project rail, with this many Monos and projects.
/// The Monos are returned in the order the rail lists them.
fn setup_rail(cx: &mut TestAppContext, monos: usize, projects: usize) -> (Setup, Vec<String>) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));
    let ids = s
        .window
        .update(cx, |shell, window, cx| {
            shell.workspace.classic_layout = true;
            shell.workspace.project_rail_open = true;
            for ix in 0..projects {
                shell.workspace.add_project(&format!("/rail/project-{ix}"));
            }
            cx.notify();
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                for _ in 1..monos {
                    m.create(vec![s.project.clone()], window, cx);
                }
                m.settings = None;
                m.close(cx);
                m.roster.monos.iter().map(|mono| mono.id.clone()).collect()
            })
        })
        .unwrap();
    cx.run_until_parked();
    (s, ids)
}
fn rail_row(id: &str) -> &'static str {
    Box::leak(format!("mono-rail-{id}").into_boxed_str())
}
/// Changes a Mono's status as a turn starting or ending does.
fn set_busy(s: &Setup, id: &str, busy: bool, visual: &mut gpui::VisualTestContext) {
    s.manager.update(visual, |m, cx| {
        m.chats[id].update(cx, |chat, cx| {
            chat.busy = busy;
            cx.emit(SessionChanged);
        });
    });
    visual.run_until_parked();
}
/// Scrolls the rail down, as a trackpad does, with the pointer at its middle.
fn scroll_rail(distance: f32, visual: &mut gpui::VisualTestContext) {
    let rail = visual.debug_bounds("project-rail-scroll").unwrap();
    visual.simulate_event(gpui::ScrollWheelEvent {
        position: rail.center(),
        delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(-distance))),
        ..Default::default()
    });
    visual.run_until_parked();
}

#[gpui::test]
fn rail_row_bottoms_match_the_painted_rows(cx: &mut TestAppContext) {
    let (s, ids) = setup_rail(cx, 4, 0);
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(900.)));
    for pinned in [0, 2, 4] {
        for collapsed in [false, true] {
            s.manager.update(visual, |m, cx| {
                for (ix, id) in ids.iter().enumerate() {
                    m.set_pinned(id, ix < pinned, cx);
                }
                m.set_others_collapsed(collapsed, cx);
            });
            visual.run_until_parked();
            visual.refresh().unwrap();
            let top = visual.debug_bounds("project-rail-scroll").unwrap().top();
            let rows: Vec<(String, f32)> = s.manager.read_with(visual, |m, _| {
                m.rail_row_bottoms()
                    .into_iter()
                    .map(|(mono, bottom)| (mono.id.clone(), bottom))
                    .collect()
            });
            assert_eq!(rows.len(), ids.len());
            for (ix, (id, bottom)) in rows.iter().enumerate() {
                let selector = if collapsed && ix >= pinned {
                    "mono-rail-others-toggle"
                } else {
                    rail_row(id)
                };
                let painted = visual.debug_bounds(selector).unwrap();
                assert_eq!(
                    painted.bottom() - top,
                    px(*bottom),
                    "row {ix} with {pinned} pinned, Others collapsed: {collapsed}"
                );
            }
        }
    }
}

#[gpui::test]
fn rail_edge_pill_follows_busy_monos_above_the_rail(cx: &mut TestAppContext) {
    let (s, ids) = setup_rail(cx, 3, 60);
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(700.)));
    visual.run_until_parked();
    let first = visual.debug_bounds(rail_row(&ids[0])).unwrap();
    let rail = visual.debug_bounds("project-rail-scroll").unwrap();
    let hidden_at = f32::from(first.bottom() - rail.top());

    set_busy(&s, &ids[0], true, visual);
    assert!(
        visual.debug_bounds(EDGE_PILL).is_none(),
        "a working Mono in view needs no pill"
    );

    // Any part of its row still showing keeps the pill away.
    scroll_rail(hidden_at - 1., visual);
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
    scroll_rail(1., visual);
    let pill = visual.debug_bounds(EDGE_PILL).unwrap();
    assert!(pill.top() >= rail.top() && pill.left() >= rail.left());
    assert!(pill.right() <= rail.right());
    assert!(
        visual
            .debug_bounds("rail-offscreen-monos-working")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("rail-offscreen-monos-needs-you")
            .is_none()
    );

    // The wheel still scrolls the rail with the pointer on the pill.
    visual.simulate_event(gpui::ScrollWheelEvent {
        position: pill.center(),
        delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(hidden_at))),
        ..Default::default()
    });
    visual.run_until_parked();
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
    assert_eq!(
        visual.debug_bounds(rail_row(&ids[0])).unwrap().top(),
        first.top()
    );

    // Far enough that the list no longer paints the Monos at all, statuses
    // and a collapsed Others still count.
    for _ in 0..4 {
        scroll_rail(200., visual);
    }
    assert!(visual.debug_bounds(EDGE_PILL).is_some());
    set_busy(&s, &ids[0], false, visual);
    assert!(
        visual.debug_bounds(EDGE_PILL).is_none(),
        "the pill goes once the Mono is idle"
    );
    s.manager.update(visual, |m, cx| {
        m.set_others_collapsed(true, cx);
        m.chats[&ids[1]].update(cx, |chat, cx| {
            chat.settings.usage_limit = Some(Default::default());
            cx.emit(SessionChanged);
        });
    });
    visual.run_until_parked();
    assert!(
        visual
            .debug_bounds("rail-offscreen-monos-needs-you")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("rail-offscreen-monos-working")
            .is_none()
    );

    // Clicking it scrolls to the Monos, without opening what is under it.
    let project = s
        .window
        .update(visual, |shell, _, _| shell.workspace.project.clone())
        .unwrap();
    let pill = visual.debug_bounds(EDGE_PILL).unwrap();
    visual.simulate_click(pill.center(), Default::default());
    visual.run_until_parked();
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
    let toggle = visual.debug_bounds("mono-rail-others-toggle").unwrap();
    assert!(toggle.top() >= rail.top());
    s.window
        .update(visual, |shell, _, _| {
            assert_eq!(shell.workspace.project, project)
        })
        .unwrap();
    s.manager
        .read_with(visual, |m, _| assert!(m.active.is_none()));
}

#[gpui::test]
fn rail_edge_pill_goes_when_a_taller_window_brings_its_mono_back(cx: &mut TestAppContext) {
    let (s, ids) = setup_rail(cx, 1, 8);
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(420.)));
    visual.run_until_parked();
    set_busy(&s, &ids[0], true, visual);
    for _ in 0..4 {
        scroll_rail(60., visual);
    }
    assert!(visual.debug_bounds(EDGE_PILL).is_some());

    // The list scrolls itself back while it lays out, with no scroll event.
    visual.simulate_resize(gpui::size(px(1500.), px(1400.)));
    visual.run_until_parked();
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
}

#[gpui::test]
fn rail_edge_pill_never_scrolls_past_the_mono_it_reveals(cx: &mut TestAppContext) {
    let (s, ids) = setup_rail(cx, 16, 60);
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(500.)));
    visual.run_until_parked();
    let (first, last) = (&ids[0], &ids[15]);
    set_busy(&s, first, true, visual);
    set_busy(&s, last, true, visual);
    for _ in 0..8 {
        scroll_rail(150., visual);
    }
    let rail = visual.debug_bounds("project-rail-scroll").unwrap();

    // The Monos are taller than the rail, so jumping to the top would put the
    // last one below it, where nothing points to it.
    let pill = visual.debug_bounds(EDGE_PILL).unwrap();
    visual.simulate_click(pill.center(), Default::default());
    visual.run_until_parked();
    let revealed = visual.debug_bounds(rail_row(last)).unwrap();
    assert!(revealed.top() >= rail.top() && revealed.bottom() <= rail.bottom());

    // The first is still above, and the pill leads on to it.
    let pill = visual.debug_bounds(EDGE_PILL).unwrap();
    visual.simulate_click(pill.center(), Default::default());
    visual.run_until_parked();
    let revealed = visual.debug_bounds(rail_row(first)).unwrap();
    assert!(revealed.top() >= rail.top() && revealed.bottom() <= rail.bottom());
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
}

#[gpui::test]
fn rail_edge_pill_slides_and_fades_in_and_out(cx: &mut TestAppContext) {
    let (s, ids) = setup_rail(cx, 3, 60);
    cx.update(|cx| cx.set_reduce_motion(false));
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(700.)));
    visual.run_until_parked();
    let first = visual.debug_bounds(rail_row(&ids[0])).unwrap();
    let rail = visual.debug_bounds("project-rail-scroll").unwrap();
    let hidden_at = f32::from(first.bottom() - rail.top());

    set_busy(&s, &ids[0], true, visual);
    scroll_rail(hidden_at, visual);
    let enter_start = visual.debug_bounds(EDGE_PILL).unwrap();

    // Advances smoothly down into its resting position.
    visual
        .executor()
        .advance_clock(std::time::Duration::from_millis(250));
    visual.update(|w, cx| {
        w.simulate_next_frame(cx);
    });
    visual.run_until_parked();
    let settled = visual.debug_bounds(EDGE_PILL).unwrap();
    assert!(
        settled.top() > enter_start.top(),
        "pill should glide down into place on enter: start={:?}, settled={:?}",
        enter_start.top(),
        settled.top()
    );

    // Scrolling the Mono back into view fades/slides the pill out instead of clipping it away.
    scroll_rail(-hidden_at, visual);
    assert!(
        visual.debug_bounds(EDGE_PILL).is_some(),
        "pill should stay mounted to transition out instead of clipping away"
    );
    visual
        .executor()
        .advance_clock(std::time::Duration::from_millis(90));
    visual.update(|w, cx| {
        w.simulate_next_frame(cx);
    });
    visual.run_until_parked();
    let exiting = visual.debug_bounds(EDGE_PILL).unwrap();
    assert!(
        exiting.top() < settled.top(),
        "pill should slide upward as it exits: exiting={:?}, settled={:?}",
        exiting.top(),
        settled.top()
    );

    // Reversing mid-exit glides back smoothly to settled.
    scroll_rail(hidden_at, visual);
    visual
        .executor()
        .advance_clock(std::time::Duration::from_millis(250));
    visual.update(|w, cx| {
        w.simulate_next_frame(cx);
    });
    visual.run_until_parked();
    assert_eq!(visual.debug_bounds(EDGE_PILL).unwrap().top(), settled.top());

    // Once the exit completes, the pill unmounts cleanly.
    set_busy(&s, &ids[0], false, visual);
    visual
        .executor()
        .advance_clock(std::time::Duration::from_millis(250));
    visual.update(|w, cx| {
        w.simulate_next_frame(cx);
    });
    visual.run_until_parked();
    assert!(visual.debug_bounds(EDGE_PILL).is_none());
}

#[gpui::test]
fn rail_edge_pill_is_forgotten_while_the_expanded_rail_is_away(cx: &mut TestAppContext) {
    use crate::shell::{OpenSettings, ToggleLayout, ToggleSidebar, VisitBack};
    let (s, ids) = setup_rail(cx, 3, 60);
    cx.update(|cx| cx.set_reduce_motion(false));
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(700.)));
    visual.run_until_parked();
    let first = visual.debug_bounds(rail_row(&ids[0])).unwrap();
    let rail = visual.debug_bounds("project-rail-scroll").unwrap();
    scroll_rail(f32::from(first.bottom() - rail.top()), visual);

    fn go(action: impl gpui::Action, visual: &mut gpui::VisualTestContext) {
        visual.dispatch_action(action);
        visual.run_until_parked();
        visual.refresh().unwrap();
    }
    fn leave(way: &str, visual: &mut gpui::VisualTestContext) {
        match way {
            "settings" => go(OpenSettings, visual),
            "icon rail" => go(ToggleSidebar, visual),
            _ => go(ToggleLayout, visual),
        }
    }
    fn come_back(way: &str, visual: &mut gpui::VisualTestContext) {
        match way {
            "settings" => go(VisitBack, visual),
            "icon rail" => go(ToggleSidebar, visual),
            _ => go(ToggleLayout, visual),
        }
    }
    for way in ["settings", "icon rail", "focused"] {
        // The clock only moves here, so a stale pill could not have faded out.
        set_busy(&s, &ids[0], true, visual);
        visual
            .executor()
            .advance_clock(std::time::Duration::from_millis(250));
        visual.update(|w, cx| {
            w.simulate_next_frame(cx);
        });
        visual.run_until_parked();
        assert!(visual.debug_bounds(EDGE_PILL).is_some(), "{way}");

        leave(way, visual);
        assert!(
            visual.debug_bounds("project-rail-scroll").is_none(),
            "{way} should replace the expanded rail"
        );
        set_busy(&s, &ids[0], false, visual);
        come_back(way, visual);
        assert!(
            visual.debug_bounds("project-rail-scroll").is_some(),
            "{way} should give the expanded rail back"
        );
        assert!(
            visual.debug_bounds(EDGE_PILL).is_none(),
            "a finished Mono's pill flashed after {way}"
        );

        // One that is still working shows its pill again.
        set_busy(&s, &ids[0], true, visual);
        leave(way, visual);
        come_back(way, visual);
        assert!(visual.debug_bounds(EDGE_PILL).is_some(), "{way}");
        set_busy(&s, &ids[0], false, visual);
        visual
            .executor()
            .advance_clock(std::time::Duration::from_millis(250));
        visual.update(|w, cx| {
            w.simulate_next_frame(cx);
        });
        visual.run_until_parked();
        assert!(visual.debug_bounds(EDGE_PILL).is_none(), "{way}");
    }
}

#[gpui::test]
fn soft_wash_cards_handle_multiple_prs_and_bounded_soul_drawer(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| cx.set_reduce_motion(true));

    let long_soul = (0..60)
        .map(|i| format!("Line {i}: Inspect pull requests, keep tone calm, and verify tests."))
        .collect::<Vec<_>>()
        .join("\n");
    let proposal = monocode_core::mono::MonoProposal {
        name: "Deep Reviewer".into(),
        purpose: "Reviews long diffs".into(),
        soul: Some(long_soul),
        projects: vec![s.project.clone()],
        ..Default::default()
    };
    let proposal_card = monocode_core::mono::cards::mono_proposal_card(
        "card-long-soul",
        &proposal,
        "robot",
        0x459cf7,
    );
    let pr_one = json!({
        "type": "pr",
        "id": "pr-card-1",
        "title": "Add Soft Wash card surface",
        "number": 101,
        "state": "open",
        "additions": 420,
        "deletions": 85,
        "url": "https://github.com/example/repo/pull/101"
    });
    let pr_two = json!({
        "type": "pr",
        "id": "pr-card-2",
        "title": "Follow-up polish for composer overlays",
        "number": 102,
        "state": "merged",
        "draft": false,
        "additions": 64,
        "deletions": 18,
        "url": "https://github.com/example/repo/pull/102"
    });

    let handle: gpui::AnyWindowHandle = s.window.into();
    handle
        .update(cx, |_, window, cx| {
            s.manager.update(cx, |m, cx| {
                m.pause_dispatch = true;
                m.dismiss_settings(window, cx);
                m.chats[&s.id].update(cx, |chat, cx| {
                    chat.mono_post("mono-card", proposal_card.to_string(), cx)
                        .unwrap();
                    chat.mono_post("mono-card", pr_one.to_string(), cx).unwrap();
                    chat.mono_post("mono-card", pr_two.to_string(), cx).unwrap();
                });
            });
        })
        .unwrap();

    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Both PR cards render simultaneously without element ID collision on Open buttons.
    assert!(visual.debug_bounds("mono-card-open").is_some());

    // Expanding a 60-line SOUL.md stays bounded by the 220px scroll-capped well.
    let inspect = visual.debug_bounds("mono-proposal-inspect-soul").unwrap();
    visual.simulate_click(inspect.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    let edit = visual.debug_bounds("mono-proposal-edit").unwrap();
    let create = visual.debug_bounds("mono-proposal-create").unwrap();
    assert!(
        create.bottom() - inspect.top() < px(420.),
        "long SOUL.md drawer should stay scroll-capped and keep footer reachable"
    );
    // Opening Edit closes Inspect SOUL so the card doesn't stack both drawers.
    visual.simulate_click(edit.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();
    let transcript = s
        .manager
        .read_with(visual, |m, cx| m.chats[&s.id].read(cx).transcript.clone());
    assert!(transcript.read_with(visual, |t, _| {
        t.mono_cards.editing_proposal.contains_key("card-long-soul")
            && !t.mono_cards.expanded_soul.contains("card-long-soul")
    }));
}

#[gpui::test]
fn settings_add_project_picker_can_add_all_projects(cx: &mut TestAppContext) {
    let s = setup(cx);
    cx.update(|cx| {
        crate::shell::bind_keys(cx);
        crate::popover::bind(cx);
    });
    let visual = &mut gpui::VisualTestContext::from_window(s.window.into(), cx);
    visual.simulate_resize(gpui::size(px(1500.), px(1200.)));
    let api = "/work/api".to_string();
    let web = "/work/web".to_string();
    let docs = "/work/docs".to_string();
    let api_appearance = monocode_core::project_appearance::ProjectAppearance {
        name: "API Service".into(),
        logo: Some("/tmp/api-logo.png".into()),
        ..Default::default()
    };
    s.window
        .update(visual, |shell, _, cx| {
            shell.workspace.add_project(&api);
            shell.workspace.add_project(&web);
            shell.workspace.add_project(&docs);
            shell
                .workspace
                .project_appearance
                .insert(api.clone(), api_appearance.clone());
            cx.notify();
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Open the Add project menu from the Mono's General settings.
    let add_button = visual.debug_bounds("mono-add-project").unwrap();
    visual.simulate_click(add_button.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Project rows render their project logo/mascot, title, and quieter path description.
    assert!(
        visual.debug_bounds("menu-action-project-icon").is_some(),
        "project rows should render a leading project icon"
    );

    // Menu lists "Add all projects" with the remaining count (excluding the already assigned project)
    // and only shows unassigned workspace projects.
    let action_rows: Vec<_> = s.manager.read_with(visual, |m, cx| {
        let menu = m
            .picker
            .as_ref()
            .expect("project picker open")
            .menu
            .read(cx);
        menu.items()
            .iter()
            .filter_map(|item| match item {
                crate::popover::MenuItem::Action(action) => Some((
                    action.id.to_string(),
                    action.label.to_string(),
                    action.description.as_ref().map(|d| d.to_string()),
                    action.value.as_ref().map(|v| v.to_string()),
                    action.project_icon.is_some(),
                )),
                _ => None,
            })
            .collect()
    });
    assert_eq!(
        action_rows,
        vec![
            (
                "all".into(),
                "Add all projects".into(),
                None,
                Some("3".into()),
                false
            ),
            (
                "project:0".into(),
                "API Service".into(),
                Some("/work/api".into()),
                None,
                true
            ),
            (
                "project:1".into(),
                "web".into(),
                Some("/work/web".into()),
                None,
                true
            ),
            (
                "project:2".into(),
                "docs".into(),
                Some("/work/docs".into()),
                None,
                true
            ),
            ("browse".into(), "Open project…".into(), None, None, false),
        ]
    );
    let api_icon = s.manager.read_with(visual, |m, cx| {
        let menu = m.picker.as_ref().unwrap().menu.read(cx);
        menu.items().iter().find_map(|item| match item {
            crate::popover::MenuItem::Action(action) if action.id == "project:0" => {
                action.project_icon.clone()
            }
            _ => None,
        })
    });
    assert_eq!(api_icon, Some((api.clone(), api_appearance)));

    // Selecting "Add all projects" assigns every remaining workspace project in one click.
    let add_all = visual.debug_bounds("menu-action-all").unwrap();
    visual.simulate_click(add_all.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    assert!(s.manager.read_with(visual, |m, _| m.picker.is_none()));
    assert_eq!(
        s.manager
            .read_with(visual, |m, _| m.roster.get(&s.id).unwrap().projects.clone()),
        vec![s.project.clone(), api, web, docs]
    );

    // Scroll the settings panel down so the Add project row (pushed down by the
    // newly added project rows) is back inside the modal viewport, then reopen it.
    let settings_body = visual.debug_bounds("mono-general-settings").unwrap();
    visual.simulate_event(gpui::ScrollWheelEvent {
        position: settings_body.center(),
        delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(-240.))),
        ..Default::default()
    });
    visual.run_until_parked();
    visual.refresh().unwrap();

    // Reopening the picker when every workspace project is already added omits "Add all projects"
    // and leaves "Open project…" available.
    let add_button = visual.debug_bounds("mono-add-project").unwrap();
    visual.simulate_click(add_button.center(), Default::default());
    visual.run_until_parked();
    visual.refresh().unwrap();

    let (actions_after, notes_after): (Vec<String>, Vec<String>) =
        s.manager.read_with(visual, |m, cx| {
            let menu = m
                .picker
                .as_ref()
                .expect("project picker open")
                .menu
                .read(cx);
            let mut actions = Vec::new();
            let mut notes = Vec::new();
            for item in menu.items() {
                match item {
                    crate::popover::MenuItem::Action(action) => actions.push(action.id.to_string()),
                    crate::popover::MenuItem::Note(note) => notes.push(note.to_string()),
                    _ => {}
                }
            }
            (actions, notes)
        });
    assert_eq!(actions_after, vec!["browse".to_string()]);
    assert_eq!(
        notes_after,
        vec!["All workspace projects are already added.".to_string()]
    );
}
