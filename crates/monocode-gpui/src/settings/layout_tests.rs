use super::*;
use gpui::{
    Bounds, TestAppContext, VisualTestContext, WindowBounds, WindowHandle, WindowOptions, point,
    size,
};

fn window(section: Section, cx: &mut TestAppContext) -> WindowHandle<SettingsView> {
    let window = cx.update(|cx| {
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(Bounds::new(
                    point(px(0.), px(0.)),
                    size(px(1200.), px(800.)),
                ))),
                ..Default::default()
            },
            |_, cx| {
                cx.new(|cx| {
                    let mut view = SettingsView::new(
                        section,
                        Preferences::default(),
                        SettingsContext::default(),
                        cx,
                    );
                    view.discovery_task = None;
                    view.discovery_loading = false;
                    view
                })
            },
        )
        .unwrap()
    });
    cx.refresh().unwrap();
    cx.run_until_parked();
    window
}

#[gpui::test]
fn workspace_style_is_only_offered_under_the_new_layout(cx: &mut TestAppContext) {
    let window = window(Section::Appearance, cx);
    let visual = &mut VisualTestContext::from_window(window.into(), cx);
    for classic in [false, true, false] {
        window
            .update(visual, |view, _, cx| {
                view.ctx.classic = classic;
                view.ctx.new_layout_boxy = true;
                cx.notify();
            })
            .unwrap();
        visual.run_until_parked();
        assert_eq!(
            visual
                .debug_bounds("settings-new-layout-style-boxy")
                .is_some(),
            !classic
        );
        assert_eq!(
            visual
                .debug_bounds("settings-new-layout-style-rounded")
                .is_some(),
            !classic
        );
        assert!(
            visual
                .debug_bounds("settings-collapsed-project-rail-hidden")
                .is_none()
        );
    }
}

#[gpui::test]
fn skills_document_has_its_own_full_height_pane_and_compact_actions(cx: &mut TestAppContext) {
    let window = window(Section::Skills, cx);
    window
        .update(cx, |view, _, cx| {
            let path = std::path::PathBuf::from("/project/.agents/skills/review/SKILL.md");
            view.discovery.skills = vec![data::Skill {
                name: "review".into(),
                description: "Review changes".into(),
                path: path.clone(),
                scope: "project".into(),
                provider: "agents".into(),
            }];
            view.skill_preview = Some(path);
            view.skill_preview_text = Some(Ok(skill_document::DocumentData::new(format!(
                "---\nname: review\n---\n# Review\n\n{}",
                "Instructions.\n\n".repeat(150)
            ))));
            cx.notify();
        })
        .unwrap();
    let visual = &mut VisualTestContext::from_window(window.into(), cx);
    visual.run_until_parked();
    let left = visual.debug_bounds("skills-list-scroll").unwrap();
    let right = visual.debug_bounds("skill-preview-pane").unwrap();
    let body = visual.debug_bounds("skill-document").unwrap();
    assert_eq!(left.size.height, px(800.));
    assert_eq!(right.size.height, px(800.));
    assert!(right.left() >= left.right());
    assert!(body.bottom() <= right.bottom());
    assert!(body.size.height > px(600.));
    assert!(visual.debug_bounds("transcript").is_none());
    for id in [
        "skill-preview-action",
        "skill-copy-action",
        "skill-reveal-action",
    ] {
        assert_eq!(
            visual.debug_bounds(id).unwrap().size,
            size(px(20.), px(20.))
        );
    }
    let source = visual
        .debug_bounds("settings-skill-document-source")
        .unwrap();
    assert!(source.size.width < px(100.));
    visual.simulate_click(source.center(), Default::default());
    visual.run_until_parked();
    window
        .update(visual, |view, _, _| {
            assert_eq!(view.prefs.skill_source_paths.len(), 1)
        })
        .unwrap();
    visual.simulate_resize(size(px(700.), px(800.)));
    visual.run_until_parked();
    // Deliver the frame that applies the measured Skills container breakpoint.
    visual.update(|window, cx| {
        window.simulate_next_frame(cx);
    });
    visual.run_until_parked();
    let left = visual.debug_bounds("skills-list-scroll").unwrap();
    let right = visual.debug_bounds("skill-preview-pane").unwrap();
    assert!(
        right.top() >= left.bottom(),
        "list={left:?}, preview={right:?}"
    );
    assert_eq!(left.size.width, px(700.));
    assert_eq!(right.size.width, px(700.));
    assert!(visual.debug_bounds("skill-document").unwrap().size.height > px(200.));
}

#[gpui::test]
fn mono_mascot_is_beside_name_and_sidebar_switch_stays_visible(cx: &mut TestAppContext) {
    let window = window(Section::Monos, cx);
    window
        .update(cx, |view, _, cx| {
            view.ctx.monos = vec![MonoSetting {
                id: "layout-mono".into(),
                name: "Big Boss".into(),
                mascot: "ghost".into(),
                color: 0xee99bb,
                logo: None,
                projects: vec!["monocode".into(), "mono-web".into()],
                show: false,
                folders: false,
            }];
            cx.notify();
        })
        .unwrap();
    let visual = &mut VisualTestContext::from_window(window.into(), cx);
    visual.run_until_parked();
    let mascot = visual.debug_bounds("settings-mono-mascot").unwrap();
    let switch = visual
        .debug_bounds("settings-toggle-mono-sidebar-show")
        .unwrap();
    let reset = visual.debug_bounds("settings-mono-reset").unwrap();
    assert_eq!(mascot.size, size(px(16.), px(16.)));
    assert_eq!(switch.size, size(px(36.), px(20.)));
    let name = visual.debug_bounds("settings-mono-name").unwrap();
    assert!(mascot.right() < name.left());
    assert!(mascot.left() < px(200.));
    assert!(switch.left() > px(800.));
    assert!(switch.right() <= reset.left());
    assert!(reset.right() <= px(1200.));
    assert!((mascot.top() - switch.top()).abs() < px(4.));
    assert!(
        visual
            .debug_bounds("settings-toggle-mono-sidebar-folders")
            .is_none()
    );
    visual.simulate_click(reset.center(), Default::default());
    visual.run_until_parked();
    assert!(visual.debug_bounds("settings-management-dialog").is_some());
    window
        .update(visual, |view, window, cx| {
            view.close_management(window, cx);
            cx.notify();
        })
        .unwrap();
    visual.simulate_resize(size(px(700.), px(800.)));
    visual.run_until_parked();
    let switch = visual
        .debug_bounds("settings-toggle-mono-sidebar-show")
        .unwrap();
    assert_eq!(switch.size, size(px(36.), px(20.)));
    assert!(switch.right() <= px(700.));
}

#[gpui::test]
fn providers_page_hides_uninstalled_and_lets_users_add_and_remove_elements(
    cx: &mut TestAppContext,
) {
    use monocode_core::provider::Kind;
    use std::{
        path::{Path, PathBuf},
        sync::{Arc, Mutex},
    };

    let store = Arc::new(Mutex::new(
        monocode_core::store::Store::open(Path::new(":memory:")).unwrap(),
    ));
    cx.update(|cx| crate::accounts::install(store, cx));
    let window = window(Section::Providers, cx);
    window
        .update(cx, |view, _, cx| {
            view.discovery.binaries = Kind::ALL
                .into_iter()
                .map(|kind| {
                    let installed = matches!(kind, Kind::Claude | Kind::Codex | Kind::Antigravity)
                        .then(|| PathBuf::from(format!("/usr/local/bin/{}", kind.binary_name())));
                    (kind, installed)
                })
                .collect();
            cx.notify();
        })
        .unwrap();
    let visual = &mut VisualTestContext::from_window(window.into(), cx);
    visual.simulate_resize(size(px(1200.), px(1600.)));
    visual.run_until_parked();

    // Installed providers appear; uninstalled ones (Devin, Grok, Cursor, etc.) are omitted.
    assert!(
        visual
            .debug_bounds("settings-account-provider-claude")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("settings-account-provider-codex")
            .is_some()
    );
    assert!(
        visual
            .debug_bounds("settings-account-provider-devin")
            .is_none()
    );
    assert!(
        visual
            .debug_bounds("settings-cli-provider-claude")
            .is_some()
    );
    assert!(visual.debug_bounds("settings-cli-provider-codex").is_some());
    assert!(
        visual
            .debug_bounds("settings-cli-provider-antigravity")
            .is_some()
    );
    assert!(visual.debug_bounds("settings-cli-provider-grok").is_none());
    assert!(visual.debug_bounds("settings-cli-provider-devin").is_none());

    // Removing Codex from Agent CLIs cleans it out of both Agent CLIs and Accounts and hides it from the picker.
    let remove_codex_cli = visual
        .debug_bounds("settings-remove-cli-provider-codex")
        .unwrap();
    visual.simulate_click(remove_codex_cli.center(), Default::default());
    visual.run_until_parked();
    assert!(visual.debug_bounds("settings-cli-provider-codex").is_none());
    assert!(
        visual
            .debug_bounds("settings-account-provider-codex")
            .is_none()
    );
    window
        .update(visual, |view, _, _| {
            assert!(view.prefs.removed_providers.iter().any(|id| id == "codex"));
            assert!(view.prefs.hidden_providers.iter().any(|id| id == "codex"));
        })
        .unwrap();

    // Adding Grok Build via Agent CLIs "+ Add provider" brings it into the list.
    let add_cli_button = visual.debug_bounds("settings-add-cli-provider").unwrap();
    visual.simulate_click(add_cli_button.center(), Default::default());
    visual.run_until_parked();
    let add_grok = visual
        .debug_bounds("settings-add-cli-provider-grok")
        .unwrap();
    visual.simulate_click(add_grok.center(), Default::default());
    visual.run_until_parked();
    assert!(visual.debug_bounds("settings-cli-provider-grok").is_some());

    // Removing Claude from Accounts hides it from Accounts without removing its Agent CLI row.
    let remove_claude_account = visual
        .debug_bounds("settings-remove-account-provider-claude")
        .unwrap();
    visual.simulate_click(remove_claude_account.center(), Default::default());
    visual.run_until_parked();
    assert!(
        visual
            .debug_bounds("settings-account-provider-claude")
            .is_none()
    );
    assert!(visual.debug_bounds("settings-accounts-empty").is_some());
    assert!(
        visual
            .debug_bounds("settings-cli-provider-claude")
            .is_some()
    );

    // Adding Devin via Accounts "+ Add provider" restores an uninstalled account provider on demand.
    let add_account_button = visual
        .debug_bounds("settings-add-account-provider")
        .unwrap();
    visual.simulate_click(add_account_button.center(), Default::default());
    visual.run_until_parked();
    let add_devin = visual
        .debug_bounds("settings-add-account-provider-devin")
        .unwrap();
    visual.simulate_click(add_devin.center(), Default::default());
    visual.run_until_parked();
    assert!(
        visual
            .debug_bounds("settings-account-provider-devin")
            .is_some()
    );
    assert!(visual.debug_bounds("settings-accounts-empty").is_none());
}
