use super::*;
use gpui::{TestAppContext, WindowHandle};
use monocode_core::{store::Store, transcript::attachments};
use std::sync::Mutex;

fn conversation(cx: &mut TestAppContext) -> WindowHandle<Conversation> {
    let store = Store::open(Path::new(":memory:")).unwrap();
    // Fail after saving the turn, without ever launching a real provider.
    let mut summary = store
        .create("codex", "/missing/optimistic-send-project")
        .unwrap();
    summary.provider = "fixture".into();
    cx.update(|cx| {
        input::bind(cx);
        cx.open_window(Default::default(), |_, cx| {
            cx.new(|cx| {
                let mut view = Conversation::new(summary, Arc::new(Mutex::new(store)), cx);
                view.loaded = true;
                view
            })
        })
        .unwrap()
    })
}

#[gpui::test]
fn mono_messages_steer_the_ready_provider_once_and_keep_their_send_time(cx: &mut TestAppContext) {
    let window = conversation(cx);
    let (send, receive) = std::sync::mpsc::channel();
    window
        .update(cx, |view, _, cx| {
            view.summary.provider = "codex".into();
            view.configure_mono(
                monocode_core::mono::Mono::default(),
                "/tmp".into(),
                Default::default(),
                cx,
            );
            view.busy = true;
            view.controls = Some(send);
            let message = monocode_core::mono::Message {
                id: "follow-up".into(),
                text: "is".into(),
                sent_at: Some(1234),
                internal: false,
                error: None,
                attachments: vec!["/tmp/image.png".into()],
                ..Default::default()
            };
            assert!(
                !view.mono_dispatch(&message, cx),
                "wait for provider readiness"
            );
            view.follow_ups.ready = true;
            assert!(view.mono_dispatch(&message, cx));
            let control = receive.try_recv().unwrap();
            let Decision::Steer(steer) = control.decision else {
                panic!("expected a real steer");
            };
            assert_eq!(steer.id, message.id);
            assert_eq!(steer.text, "is");
            assert_eq!(steer.sent_at, Some(1234));
            assert_eq!(
                steer.attachments,
                vec![std::path::PathBuf::from("/tmp/image.png")]
            );
            assert!(view.busy);
            assert!(
                !view.mono_dispatch(&message, cx),
                "do not send twice while acknowledgement is pending"
            );
            assert!(receive.try_recv().is_err());
            view.mono_message_delivered(message.id.clone(), cx);
            assert!(
                !view.mono_dispatch(&message, cx),
                "an acknowledged message cannot be resent"
            );
            let second = monocode_core::mono::Message {
                id: "next".into(),
                ..message
            };
            assert!(view.mono_dispatch(&second, cx));
            view.mono_message_failed(second.id.clone(), "Could not steer".into());
            assert_eq!(
                view.mono_take_failures(),
                vec![(second.id, "Could not steer".into())]
            );
            assert!(view.mono_ui.sending.is_none());
        })
        .unwrap();
}

#[gpui::test]
fn external_outcome_reports_only_the_latest_turn_whoever_sent_its_prompt(cx: &mut TestAppContext) {
    type Row<'a> = (&'a str, &'a str);
    type Case<'a> = (&'a [Row<'a>], &'a [Row<'a>], &'a str);
    let earlier = [
        ("user", "Earlier question"),
        ("assistant", "Earlier answer."),
    ];
    let cases: [Case<'_>; 5] = [
        // A peer request, or a coordinator's report, after the user's turn.
        (
            &earlier,
            &[
                ("mono-system", "Request"),
                ("assistant", "Checking."),
                ("assistant", "Partial."),
            ],
            "Checking.\n\nPartial.",
        ),
        // It failed before writing anything.
        (
            &earlier,
            &[("mono-system", "Request"), ("error", "boom")],
            "",
        ),
        // An automation in a chat that has run before.
        (&earlier, &[("user", "Run"), ("assistant", "Ran.")], "Ran."),
        // An orchestration worker's only turn, with a follow-up sent during it.
        (
            &[("user", "Task"), ("assistant", "Started.")],
            &[("user", "Also this"), ("assistant", "Done.")],
            "Done.",
        ),
        // A habit's session has no user prompt at all.
        (
            &[],
            &[
                ("mono-system", "Habit"),
                ("assistant", "Looking."),
                ("assistant", "Found it."),
            ],
            "Looking.\n\nFound it.",
        ),
    ];
    for (before, turn, prose) in cases {
        let window = conversation(cx);
        window
            .update(cx, |view, _, cx| {
                let mut transcript = monocode_core::transcript::Transcript::default();
                for (role, text) in before.iter().chain(turn) {
                    transcript.begin(role);
                    transcript.append(text);
                }
                view.transcript
                    .update(cx, |t, cx| t.patch(0, transcript.rows, cx));
                // The status leads, which is how callers tell a stop from a failure.
                for (status, ok) in [("Ready", true), ("Stopped", false), ("boom", false)] {
                    view.status = status.into();
                    assert_eq!(
                        view.external_outcome(cx),
                        (ok, format!("{status}\n{prose}")),
                        "{turn:?}"
                    );
                }
            })
            .unwrap();
    }
}

#[gpui::test]
fn send_paints_before_storage_and_keeps_one_message_after_startup_failure(cx: &mut TestAppContext) {
    for text in [
        "First message".to_owned(),
        "🙂 café\n".repeat(400),
        String::new(),
    ] {
        let window = conversation(cx);
        let attachment = std::path::PathBuf::from("/missing/optimistic-attachment.png");
        let sent_at = window
            .update(cx, |view, _, cx| {
                view.attachments.push(attachment.clone());
                view.input
                    .update(cx, |input, cx| input.set_text(text.clone(), cx));
                view.send(cx);
                assert!(view.busy);
                assert!(view.summary.has_messages);
                assert!(view.input.read(cx).content.is_empty());
                assert!(view.attachments.is_empty());
                let rows = view.transcript.read(cx).source_rows();
                assert_eq!(
                    rows.iter()
                        .filter(|row| row.first && row.is_prompt())
                        .count(),
                    1
                );
                assert_eq!(
                    rows.iter()
                        .filter(|row| row.is_prompt())
                        .map(|row| row.text.as_str())
                        .collect::<String>(),
                    text
                );
                assert_eq!(rows.last().unwrap().role, "assistant");
                let manifest = rows
                    .iter()
                    .find(|row| row.role == attachments::ROLE)
                    .unwrap();
                assert_eq!(
                    attachments::paths(manifest).unwrap(),
                    std::slice::from_ref(&attachment)
                );
                assert!(
                    locked(&view.store)
                        .unwrap()
                        .load(view.summary.id)
                        .unwrap()
                        .rows
                        .is_empty(),
                    "the bubble must exist before the background save runs"
                );
                rows[0].sent_at
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |view, _, cx| {
                assert!(!view.busy);
                let rows = view.transcript.read(cx).source_rows();
                assert_eq!(
                    rows.iter()
                        .filter(|row| row.first && row.is_prompt())
                        .count(),
                    1
                );
                assert_eq!(
                    rows[0].sent_at, sent_at,
                    "acceptance keeps the original send time"
                );
                assert_eq!(rows.last().unwrap().role, "error");
                assert_eq!(
                    rows,
                    locked(&view.store)
                        .unwrap()
                        .load(view.summary.id)
                        .unwrap()
                        .rows
                );
                // A later send must append after the failed message, not replace it.
                view.input
                    .update(cx, |input, cx| input.set_text("Try again".into(), cx));
                view.send(cx);
                assert_eq!(
                    view.transcript
                        .read(cx)
                        .source_rows()
                        .iter()
                        .filter(|row| row.first && row.is_prompt())
                        .count(),
                    2
                );
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |view, _, cx| {
                let rows = view.transcript.read(cx).source_rows();
                assert_eq!(
                    rows.iter()
                        .filter(|row| row.first && row.is_prompt())
                        .count(),
                    2
                );
                assert_eq!(
                    rows,
                    locked(&view.store)
                        .unwrap()
                        .load(view.summary.id)
                        .unwrap()
                        .rows
                );
            })
            .unwrap();
    }
}

#[gpui::test]
fn worktree_setup_shows_the_prompt_immediately_and_preserves_it_on_failure(
    cx: &mut TestAppContext,
) {
    let window = conversation(cx);
    window
        .update(cx, |view, _, cx| {
            view.settings.new_worktree = true;
            view.settings.plan = true;
            view.input.update(cx, |input, cx| {
                input.set_text("Start in a worktree".into(), cx)
            });
            view.send(cx);
            assert!(view.busy && view.preparing_worktree);
            assert_eq!(view.status, "Creating worktree…");
            assert!(view.input.read(cx).content.is_empty());
            assert!(!view.settings.plan);
            assert_eq!(
                view.transcript.read(cx).source_rows()[0].text,
                "Start in a worktree"
            );
            view.input
                .update(cx, |input, cx| input.set_text("Follow up".into(), cx));
            view.send(cx);
            assert_eq!(view.follow_ups.state.messages[0].text, "Follow up");
            assert_eq!(view.follow_ups.state.messages[0].mode, None);
            view.input
                .update(cx, |input, cx| input.set_text("Unsent draft".into(), cx));
        })
        .unwrap();
    cx.run_until_parked();
    window
        .update(cx, |view, _, cx| {
            assert!(!view.busy && !view.preparing_worktree);
            assert_eq!(view.input.read(cx).content, "Unsent draft");
            assert!(view.follow_ups.state.paused);
            assert_eq!(view.follow_ups.state.messages[0].text, "Follow up");
            let rows = view.transcript.read(cx).source_rows();
            assert_eq!(rows[0].text, "Start in a worktree");
            assert_eq!(rows.last().unwrap().role, "error");
            assert_eq!(
                rows,
                locked(&view.store)
                    .unwrap()
                    .load(view.summary.id)
                    .unwrap()
                    .rows
            );
        })
        .unwrap();
}

#[gpui::test]
fn stopping_before_the_worker_runs_keeps_the_optimistic_message(cx: &mut TestAppContext) {
    for new_worktree in [false, true] {
        let window = conversation(cx);
        window
            .update(cx, |view, _, cx| {
                view.settings.new_worktree = new_worktree;
                view.input.update(cx, |input, cx| {
                    input.set_text("Keep this message".into(), cx)
                });
                view.send(cx);
                view.stop(cx);
                assert!(!view.busy);
                assert_eq!(
                    view.transcript.read(cx).source_rows()[0].text,
                    "Keep this message"
                );
            })
            .unwrap();
        cx.run_until_parked();
        window
            .update(cx, |view, _, cx| {
                assert!(!view.stopping);
                assert!(!view.preparing_worktree);
                let rows = view.transcript.read(cx).source_rows();
                assert_eq!(
                    rows.iter()
                        .filter(|row| row.first && row.is_prompt())
                        .count(),
                    1
                );
                assert_eq!(rows[0].text, "Keep this message");
                assert_eq!(
                    rows,
                    locked(&view.store)
                        .unwrap()
                        .load(view.summary.id)
                        .unwrap()
                        .rows
                );
                let turns = locked(&view.store)
                    .unwrap()
                    .agent_settings(view.summary.id)
                    .unwrap()
                    .unwrap_or_default()
                    .turns;
                // Native stops leave no row; the closed receipt keeps the stop
                // for completion reports after a reload.
                assert_eq!(
                    monocode_core::response::turn_end(rows, &turns),
                    monocode_core::response::TurnEnd::Stopped
                );
            })
            .unwrap();
    }
}

fn sized(root: &Path, name: &str, size: u64) -> std::path::PathBuf {
    let path = root.join(name);
    std::fs::File::create(&path).unwrap().set_len(size).unwrap();
    path
}

#[gpui::test]
fn overflowing_attachments_are_kept_with_a_notice_that_follows_the_list(cx: &mut TestAppContext) {
    let root = std::env::temp_dir().join(format!("attach-{}", monocode_core::mono::new_id()));
    std::fs::create_dir_all(root.join("folder")).unwrap();
    let over = monocode_core::composer::MAX_EMBED_BYTES + 1;
    let files = vec![
        sized(&root, "small.png", 4),
        sized(&root, "huge.png", over),
        root.join("folder"),
    ];
    let window = conversation(cx);
    window
        .update(cx, |view, _, cx| {
            let mut dropped = files.clone();
            dropped.insert(1, root.join("missing.txt"));
            view.add_attachments(dropped, cx);
        })
        .unwrap();
    cx.run_until_parked();
    let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    window
        .update(visual, |view, _, _| {
            assert_eq!(view.attachments, files);
            assert!(
                view.attachment_error
                    .as_ref()
                    .unwrap()
                    .contains("missing.txt")
            );
            assert_eq!(
                view.attachment_previews.notice().unwrap(),
                "1 embedded, 2 sent as paths (1 over the 20 MB limit, 1 folder)"
            );
            assert!(view.attachment_previews.photo(&files[0]).is_some());
            assert!(view.attachment_previews.photo(&files[1]).is_none());
            assert!(view.attachment_previews.is_folder(&files[2]));
        })
        .unwrap();
    assert!(visual.debug_bounds("attachment-notice").is_some());
    // Only an embedded image opens full screen.
    assert!(visual.debug_bounds("composer-image-0").is_some());
    assert!(visual.debug_bounds("composer-image-1").is_none());

    window
        .update(visual, |view, _, cx| {
            view.attachments.truncate(1);
            cx.notify();
        })
        .unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    assert!(visual.debug_bounds("attachment-notice").is_none());
    std::fs::remove_dir_all(root).unwrap();
}

#[gpui::test]
fn a_large_batch_keeps_every_file_but_bounds_thumbnails_and_chips(cx: &mut TestAppContext) {
    let root = std::env::temp_dir().join(format!("attach-{}", monocode_core::mono::new_id()));
    std::fs::create_dir_all(&root).unwrap();
    let files: Vec<_> = (0..60)
        .map(|i| sized(&root, &format!("{i}.png"), 4))
        .collect();
    let window = conversation(cx);
    window
        .update(cx, |view, _, cx| view.add_attachments(files.clone(), cx))
        .unwrap();
    cx.run_until_parked();
    let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
    visual.refresh().unwrap();
    visual.run_until_parked();
    visual.refresh().unwrap();
    window
        .update(visual, |view, _, _| {
            assert_eq!(view.attachments, files);
            assert_eq!(
                view.attachment_previews.notice().unwrap(),
                "20 embedded, 40 sent as paths (40 past the 20-image limit)"
            );
            let photos = files
                .iter()
                .filter(|path| view.attachment_previews.photo(path).is_some());
            assert_eq!(photos.count(), 20);
        })
        .unwrap();
    assert!(visual.debug_bounds("composer-image-19").is_some());
    assert!(visual.debug_bounds("composer-image-20").is_none());
    std::fs::remove_dir_all(root).unwrap();
}
