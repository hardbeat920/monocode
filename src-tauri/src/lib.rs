use tauri::Manager;

mod account_identity;
mod artifacts;
mod audit;
mod automations;
mod azure_devops;
mod background_work;
mod chat_background;
mod checkpoint;
mod codebase_index;
mod codex_pulse_store;
mod control;
pub mod control_cli;
mod cursor_store;
mod daemon;
mod devin_config;
mod devin_usage;
mod diagnostics;
mod external_editor;
mod external_sessions;
mod fs;
mod gitlab;
#[cfg(target_os = "windows")]
mod hang_watchdog;
mod harness;
mod harness_updates;
mod inbox_media;
mod jira;
mod jsonc;
mod license;
mod linear;
mod link_preview;
mod lsp;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_background;
mod mcp;
mod menu;
mod mobile_access;
mod mobile_attachments;
mod mobile_router;
mod notes;
mod notifications;
mod pasteboard;
mod pi_usage;
pub mod preview;
mod project_logo;
mod provider_session_transfer;
mod pty;
mod pulse_agent;
#[cfg(target_os = "macos")]
mod pulse_agent_chat;
mod pulse_agent_transcript;
#[cfg(target_os = "macos")]
mod quick_composer;
mod race_merge;
mod rate_limits;
mod reminders;
mod remote;
mod remote_ssh;
mod resources;
mod sandbox;
mod search;
mod session_store;
mod skill_packs;
mod skills;
pub mod ssh_askpass;
mod tool_detail;
#[cfg(target_os = "macos")]
mod trackpad_zoom;
#[cfg(target_os = "windows")]
mod tray;
mod updater_manifest;
mod voice_dictation;
mod webhooks;
mod window;
mod window_transfer;
#[cfg(windows)]
mod windows;
#[cfg(target_os = "windows")]
mod windows_permissions;
mod worktree_hooks;
mod worktree_lifecycle;
mod worktrees;

// Phase 1 seam: spawn / kill harness children per MonoCode thread.
// Adapters own the protocol; this host only supervises processes.

/// Directories this app owns. They are never projects: the installed binary
/// starts with its install folder as cwd, which used to leak in as a project
/// and reopen there on every launch.
#[tauri::command]
fn app_install_dirs() -> Vec<String> {
    install_dir()
        .map(|dir| vec![fs::path_to_js(&dir)])
        .unwrap_or_default()
}

fn install_dir() -> Option<std::path::PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
}

/// A cwd inside the install tree is the app's own folder, not a project;
/// anything else (a checkout launched with `cargo run`) is kept.
fn usable_default_cwd(cwd: &std::path::Path, install: Option<&std::path::Path>) -> bool {
    match install {
        Some(dir) => !cwd.starts_with(dir),
        None => true,
    }
}

/// Project directory for new sessions — prefer cwd, else home.
#[tauri::command]
fn default_cwd() -> String {
    let home = || {
        dirs_home()
            .map(|home| fs::path_to_js(std::path::Path::new(&home)))
            .unwrap_or_else(|| "~".into())
    };
    let Ok(cwd) = std::env::current_dir() else {
        return home();
    };
    if usable_default_cwd(&cwd, install_dir().as_deref()) {
        fs::path_to_js(&cwd)
    } else {
        home()
    }
}

#[tauri::command]
fn home_dir() -> String {
    dirs_home()
        .map(|home| fs::path_to_js(std::path::Path::new(&home)))
        .unwrap_or_else(|| "~".into())
}

pub(crate) struct PasswdIdentity {
    pub home: String,
    pub user: String,
    pub shell: String,
}

pub(crate) fn dirs_home() -> Option<String> {
    #[cfg(windows)]
    let keys = ["USERPROFILE", "HOME"];
    #[cfg(not(windows))]
    let keys = ["HOME", "USERPROFILE"];
    for key in keys {
        if let Some(home) = std::env::var_os(key) {
            let home = home.to_string_lossy().into_owned();
            if !home.is_empty() {
                return Some(home);
            }
        }
    }
    match (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
        (Ok(drive), Ok(path)) if !drive.is_empty() && !path.is_empty() => {
            Some(format!("{drive}{path}"))
        }
        _ => passwd_identity().map(|id| id.home),
    }
}

/// Hide the console window that Windows allocates for GUI-spawned children.
pub(crate) fn hide_window_console(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(WINDOWS_BACKGROUND_CREATION_FLAGS);
    }
    let _ = cmd;
}

#[cfg(windows)]
const WINDOWS_BACKGROUND_CREATION_FLAGS: u32 = 0x0800_0000; // CREATE_NO_WINDOW

#[cfg(all(test, windows))]
mod background_command_tests {
    use super::*;

    #[test]
    fn background_commands_keep_piped_output_and_exit_status() {
        assert_eq!(WINDOWS_BACKGROUND_CREATION_FLAGS, 0x0800_0000);

        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/D", "/C", "(echo stdout)&(echo stderr 1>&2)&exit /b 7"]);
        hide_window_console(&mut cmd);

        let output = cmd.output().expect("background command should run");
        assert_eq!(output.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&output.stdout).contains("stdout"));
        assert!(String::from_utf8_lossy(&output.stderr).contains("stderr"));
    }
}

/// Finder-launched .app bundles often omit HOME/USER/SHELL. Fall back to the
/// passwd database so harness CLIs still find `~/.fx` and the login keychain.
pub(crate) fn passwd_identity() -> Option<PasswdIdentity> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        let mut buf = vec![0u8; 4096];
        let mut pwd = unsafe { std::mem::zeroed::<libc::passwd>() };
        let mut result = std::ptr::null_mut::<libc::passwd>();
        let rc = unsafe {
            libc::getpwuid_r(
                uid,
                &mut pwd,
                buf.as_mut_ptr() as *mut libc::c_char,
                buf.len(),
                &mut result,
            )
        };
        if rc != 0 || result.is_null() {
            return None;
        }
        unsafe {
            let user = std::ffi::CStr::from_ptr(pwd.pw_name)
                .to_string_lossy()
                .into_owned();
            let home = std::ffi::CStr::from_ptr(pwd.pw_dir)
                .to_string_lossy()
                .into_owned();
            let shell = std::ffi::CStr::from_ptr(pwd.pw_shell)
                .to_string_lossy()
                .into_owned();
            if user.is_empty() || home.is_empty() {
                return None;
            }
            Some(PasswdIdentity { home, user, shell })
        }
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[tauri::command]
fn set_traffic_lights_visible(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] visible: bool,
) {
    #[cfg(target_os = "macos")]
    macos::set_visible(&window, visible);
}

#[tauri::command]
fn set_window_background_blur(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] radius: u8,
) {
    #[cfg(target_os = "macos")]
    macos::set_background_blur_radius(&window, radius);
}

#[tauri::command]
fn set_dock_badge(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] count: u32,
) {
    #[cfg(target_os = "macos")]
    macos::set_window_badge(&window, count);
}

#[tauri::command]
fn set_trackpad_zoom_enabled(
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] enabled: bool,
) {
    #[cfg(target_os = "macos")]
    trackpad_zoom::set_enabled(&window, enabled);
}

// Async so the window is built off the main thread. Building it from a sync
// command deadlocks WebView2 on Windows and leaves the new window blank.
#[tauri::command]
async fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    window::open_new_window(&app)
}

fn should_request_quit(code: Option<i32>) -> bool {
    code.is_some() || cfg!(any(target_os = "linux", target_os = "windows"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(all(debug_assertions, target_os = "macos"))]
    {
        let version = context.package_info().version.to_string();
        let bundle_version = context
            .config()
            .bundle
            .macos
            .bundle_version
            .as_deref()
            .unwrap_or(&version);
        macos::ensure_dev_bundle(&version, bundle_version);
    }
    #[cfg(target_os = "macos")]
    macos::register_spellcheck_default();
    #[cfg(windows)]
    windows::initialize().expect("Failed to initialize Windows process safety");
    let builder = tauri::Builder::default();
    // Closing to the tray leaves the process running without a taskbar entry,
    // so a second launch must reopen it instead of starting another instance.
    // Registered first so the duplicate exits before any setup runs.
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        let _ = window::show_hidden_or_open_new(app);
    }));
    let app = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(window::is_workspace_window)
                .build(),
        )
        .register_uri_scheme_protocol(artifacts::HTML_SCHEME, |ctx, request| {
            artifacts::serve_html(ctx.app_handle(), &request)
        })
        .manage(harness::HarnessHost::new())
        .manage(pty::PtyHost::new())
        .manage(worktree_hooks::WorktreeHookHost::new())
        .manage(daemon::DaemonHost::new())
        .manage(remote::RemoteConnections::default())
        .manage(window_transfer::WindowTransferState::new())
        .manage(voice_dictation::VoiceDictationState::default())
        .manage(preview::PreviewHost::default())
        .manage(lsp::LspHost::default())
        .manage(webhooks::WebhookState::default())
        .setup(|app| {
            harness::reap_orphaned_harness_processes();
            session_store::init(app.handle())?;
            daemon::init(app.handle())?;
            webhooks::init(app.handle())?;
            control::init(app.handle())?;
            mobile_access::init(app.handle())?;
            reminders::init(app.handle());
            checkpoint::init(app.handle())?;
            menu::install(app.handle())?;
            #[cfg(target_os = "windows")]
            tray::install(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                quick_composer::init(app.handle())?;
                pulse_agent_chat::init(app.handle())?;
                macos::install_dock_menu(app.handle());
                if let Some(window) = app.get_webview_window("main") {
                    macos::install(&window);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_decorations(false);
                    let _ = window.set_shadow(true);
                    #[cfg(target_os = "windows")]
                    windows_permissions::install_mic_permission(&window);
                    #[cfg(target_os = "windows")]
                    if let (Ok(hwnd), Ok(data_dir)) = (window.hwnd(), app.path().app_data_dir()) {
                        hang_watchdog::start(hwnd.0, data_dir);
                    }
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            menu::dispatch(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            mobile_access::mobile_status,
            mobile_access::mobile_configure,
            mobile_access::mobile_invite,
            mobile_access::mobile_cancel_invite,
            mobile_access::mobile_revoke,
            mobile_access::mobile_publish,
            mobile_access::mobile_reply,
            mobile_access::mobile_push,
            mobile_access::mobile_notify,
            remote::remote_machines,
            remote::remote_connect,
            remote::remote_disconnect,
            remote::remote_request,
            remote::remote_ssh_begin,
            remote::remote_ssh_reconnect,
            remote::remote_ssh_poll,
            remote::remote_ssh_answer,
            remote::remote_ssh_cancel,
            control::control_enable,
            control::control_disable,
            control::control_reply,
            control::control_save,
            control::control_load,
            control::control_scopes,
            control::control_write_path,
            control::control_attach_worker,
            control::control_authorize_turn,
            control::control_turn_finished,
            control::app_cli_path,
            app_install_dirs,
            default_cwd,
            home_dir,
            notifications::notification_permission,
            notifications::request_notification_permission,
            notifications::show_notification,
            notifications::open_notification_settings,
            webhooks::webhooks_get,
            webhooks::webhooks_save,
            webhooks::webhooks_generate_secret,
            webhooks::webhooks_log,
            webhooks::webhooks_test,
            webhooks::webhooks_dispatch,
            reminders::reminder_list,
            reminders::reminder_set,
            reminders::reminder_clear,
            reminders::reminder_configure,
            reminders::reminder_take_open,
            reminders::reminder_register_window,
            reminders::reminder_open,
            automations::automations_list,
            automations::automations_upsert,
            automations::automations_delete,
            automations::automation_runs_list,
            automations::automation_runs_recover,
            automations::automation_run_now,
            automations::automations_claim_due,
            automations::automations_claim_event,
            automations::automation_run_update,
            external_editor::list_external_editors,
            external_editor::open_in_external_editor,
            fs::resolve_project_location,
            fs::open_path_with_default_app,
            fs::list_dir,
            fs::list_project_files,
            fs::git_diff_stats,
            fs::git_diff_index,
            fs::git_diff_files,
            fs::git_file_diff,
            fs::git_history,
            fs::git_commit_files,
            fs::git_commit_file_diff,
            fs::git_stage_file,
            fs::git_stage_contents,
            fs::git_unstage_file,
            fs::git_discard_file,
            fs::git_discard_all,
            fs::git_stage_all,
            fs::git_unstage_all,
            fs::git_commit,
            fs::git_locate_files,
            fs::git_head_message,
            fs::git_staged_context,
            fs::git_push,
            fs::git_pull,
            fs::git_sync,
            fs::git_range_context,
            fs::git_pr_status,
            fs::git_pr_create,
            fs::git_github_status,
            fs::git_github_repo,
            fs::git_github_repositories,
            fs::git_github_work_item,
            fs::git_github_work_items,
            fs::git_github_work_item_details,
            fs::git_github_work_item_thread,
            fs::git_github_work_item_comment,
            fs::git_github_pr_action,
            fs::git_github_pr_diff,
            fs::git_github_pr_checks,
            fs::git_github_check_details,
            inbox_media::fetch_inbox_media,
            gitlab::gitlab_status,
            gitlab::gitlab_set_config,
            gitlab::gitlab_repo,
            gitlab::gitlab_list_work_items,
            gitlab::gitlab_list_todos,
            gitlab::gitlab_work_item_details,
            gitlab::gitlab_work_item_thread,
            gitlab::gitlab_work_item_comment,
            gitlab::gitlab_mr_diff,
            azure_devops::azure_devops_status,
            azure_devops::azure_devops_set_config,
            azure_devops::azure_devops_repo,
            azure_devops::azure_devops_list_work_items,
            azure_devops::azure_devops_list_todos,
            azure_devops::azure_devops_work_item_details,
            azure_devops::azure_devops_work_item_thread,
            azure_devops::azure_devops_work_item_comment,
            azure_devops::azure_devops_mr_diff,
            linear::linear_status,
            linear::linear_set_token,
            linear::linear_list_teams,
            linear::linear_list_issues,
            linear::linear_issue_details,
            linear::linear_issue_thread,
            linear::linear_issue_comment,
            jira::jira_status,
            jira::jira_set_config,
            jira::jira_list_projects,
            jira::jira_list_issues,
            jira::jira_issue_details,
            jira::jira_issue_thread,
            jira::jira_issue_comment,
            link_preview::fetch_link_preview,
            updater_manifest::fetch_latest_android_manifest,
            voice_dictation::voice_dictation_start,
            voice_dictation::voice_dictation_stop,
            voice_dictation::voice_dictation_transcribe_whisper,
            fs::git_write_worktree_file,
            fs::git_branches,
            fs::git_checkout,
            fs::git_create_branch,
            fs::git_stash,
            worktrees::git_worktrees,
            worktrees::git_worktree_create,
            worktrees::git_orchestration_worktree_create,
            worktrees::git_worktree_rename_branch,
            worktrees::git_worktree_check_remove,
            worktrees::git_worktree_remove,
            worktrees::git_orchestration_worktree_remove,
            worktrees::git_orchestration_branch_remove,
            race_merge::git_race_candidate_summary,
            race_merge::git_race_candidate_file_diff,
            race_merge::git_race_preview_merge,
            race_merge::git_race_apply_merge,
            race_merge::git_race_rollback,
            race_merge::git_race_forget_rollback,
            race_merge::git_race_run_check,
            worktree_hooks::worktree_hooks_inspect,
            worktree_hooks::worktree_hooks_trust,
            worktree_hooks::worktree_hooks_revoke,
            worktree_hooks::worktree_hooks_run_setup,
            worktree_hooks::worktree_hooks_cancel,
            daemon::daemon_status,
            daemon::daemon_set_service_mode,
            daemon::daemon_stop,
            daemon::daemon_remote_attach,
            daemon::daemon_remote_list,
            daemon::daemon_remote_detach,
            daemon::daemon_remote_map_path,
            fs::create_path,
            fs::rename_path,
            fs::delete_path,
            fs::copy_path,
            fs::move_path,
            fs::reveal_path,
            pasteboard::clipboard_file_paths,
            pasteboard::clipboard_image,
            pasteboard::copy_file_to_clipboard,
            fs::clone_repo,
            fs::read_file_preview,
            fs::stat_files,
            fs::inspect_paths,
            fs::read_file_base64,
            fs::read_binary_file,
            fs::read_project_image,
            fs::allow_video_stream,
            fs::write_attachment,
            fs::save_generated_image,
            fs::delete_generated_images,
            fs::read_text_file,
            fs::mobile_list_dir,
            fs::mobile_read_text_file,
            fs::omp_session_interjections,
            fs::omp_active_assistant_texts,
            fs::claude_shell_commands,
            fs::write_text_file,
            skills::list_skills,
            skill_packs::skill_pack_preview,
            skill_packs::skill_pack_import,
            skill_packs::skill_pack_export,
            audit::audit_append,
            audit::audit_list,
            audit::audit_verify,
            audit::audit_export,
            diagnostics::diagnostics_log,
            diagnostics::diagnostics_summary,
            diagnostics::diagnostics_export,
            license::license_status,
            license::license_activate,
            license::license_deactivate,
            license::license_founder_claim,
            search::search_project,
            search::cancel_project_search,
            codebase_index::index_codebase,
            codebase_index::search_codebase,
            codebase_index::codebase_index_status,
            codebase_index::clear_codebase_index,
            lsp::lsp_sync_document,
            lsp::lsp_get_diagnostics,
            lsp::lsp_server_statuses,
            lsp::lsp_run_workspace_check,
            lsp::lsp_stop_workspace,
            cursor_store::cursor_tool_calls,
            cursor_store::cursor_subagent_runs,
            harness::harness_resolve_cursor,
            harness::harness_resolve_codex,
            harness::harness_resolve_opencode,
            harness::harness_resolve_configured,
            harness::harness_resolve_provider,
            harness::harness_runtime_binary_paths,
            harness::harness_resolve_claude,
            harness::claude_mcp_list,
            mcp::mcp_discover,
            mcp::mcp_add,
            harness::claude_mcp_add,
            harness::claude_mcp_remove,
            harness::mcp_provider_login,
            harness::harness_resolve_omp,
            harness::harness_resolve_pi,
            harness::harness_resolve_fx,
            harness::harness_resolve_grok,
            harness::harness_resolve_hermes,
            harness::harness_resolve_devin,
            harness::harness_resolve_antigravity,
            harness::harness_free_port,
            harness::harness_spawn,
            codex_pulse_store::codex_mono_store_prepare,
            codex_pulse_store::codex_mono_store_copy,
            codex_pulse_store::codex_mono_store_restore_agent_state,
            provider_session_transfer::provider_session_transfer,
            harness::harness_write,
            harness::harness_kill,
            harness::harness_kill_all,
            harness::harness_http,
            harness::harness_sse_open,
            harness::harness_sse_close,
            harness::harness_exec,
            harness_updates::harness_latest_version,
            harness_updates::harness_update_check_claim,
            harness_updates::harness_update,
            harness::provider_account_remove,
            account_identity::provider_account_identity,
            pi_usage::fetch_pi_usage,
            rate_limits::fetch_claude_usage,
            rate_limits::fetch_opencode_go_usage,
            devin_usage::fetch_devin_usage,
            pty::pty_spawn,
            pty::pty_attach_or_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_status,
            pty::pty_kill,
            pty::pty_kill_all,
            session_store::session_upsert,
            session_store::session_list_by_project,
            external_sessions::external_sessions_list,
            external_sessions::external_session_read,
            session_store::session_rebase_project,
            session_store::session_list_linked,
            session_store::session_search,
            session_store::cancel_session_search,
            session_store::session_get,
            session_store::session_tool_detail,
            session_store::session_token_analytics,
            sandbox::sandbox_status,
            sandbox::sandbox_test_image,
            sandbox::sandbox_kill_container,
            pulse_agent_transcript::pulse_agent_session_get,
            pulse_agent_transcript::pulse_agent_session_page,
            pulse_agent_transcript::pulse_agent_session_upsert,
            pulse_agent_transcript::pulse_agent_session_find,
            session_store::session_delete,
            session_store::session_set_archived,
            session_store::session_set_pinned,
            session_store::session_set_linked_work_item,
            session_store::session_set_in_flight,
            session_store::session_list_in_flight,
            session_store::session_take_in_flight,
            session_store::workspace_set_snapshot,
            session_store::workspace_get_snapshot,
            session_store::preferences_get_all,
            session_store::preferences_set_batch,
            session_store::preferences_delete,
            session_store::board_state_list,
            session_store::board_state_set_column,
            session_store::board_state_link_session,
            session_store::board_state_delete,
            notes::notes_list,
            notes::notes_get,
            notes::notes_upsert,
            artifacts::artifacts_list,
            artifacts::artifacts_get,
            artifacts::artifacts_upsert,
            artifacts::artifacts_delete,
            notes::notes_delete,
            notes::notes_save_image,
            notes::notes_image_path,
            pulse_agent::pulse_agent_load,
            pulse_agent::pulse_agent_read,
            pulse_agent::pulse_agent_save,
            checkpoint::session_checkpoint_ensure,
            checkpoint::session_checkpoint_begin_turn,
            checkpoint::session_checkpoint_finish_turn,
            checkpoint::session_checkpoint_prepare,
            checkpoint::session_checkpoint_capture,
            checkpoint::session_checkpoint_status,
            checkpoint::session_checkpoint_apply,
            checkpoint::session_checkpoint_cleanup_safe,
            checkpoint::session_checkpoint_forget,
            checkpoint::session_checkpoint_file_diff,
            checkpoint::session_checkpoint_undo,
            checkpoint::session_checkpoint_keep,
            set_traffic_lights_visible,
            set_window_background_blur,
            set_dock_badge,
            set_trackpad_zoom_enabled,
            #[cfg(target_os = "macos")]
            menu::keybindings_set_overrides,
            #[cfg(target_os = "macos")]
            menu::autosave_set_enabled,
            open_new_window,
            window::hide_window,
            window::destroy_window,
            window::quit_poll_reply,
            window::quit_decision,
            window::quit_ready,
            window::set_window_glass_enabled,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_set_enabled,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_prepare,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_fit,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_submit,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_take,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_ack,
            #[cfg(target_os = "macos")]
            quick_composer::screenshots::quick_composer_release_capture,
            #[cfg(target_os = "macos")]
            quick_composer::quick_composer_capture,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_open,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_state,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_fit,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_git_complete,
            #[cfg(target_os = "macos")]
            quick_composer::git_popup::quick_composer_dismiss,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_sync,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_publish,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_state,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_ready,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_action,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_take,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_accept,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_reply,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_keep_alive,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_chat_switch,
            #[cfg(target_os = "macos")]
            pulse_agent_chat::pulse_agent_menu_bar_set_visible,
            window_transfer::stage_window_transfer,
            window_transfer::take_window_transfer,
            chat_background::save_chat_background,
            resources::resource_usage,
            resources::resource_processes,
            resources::resource_stop_tool,
            chat_background::remove_chat_background,
            chat_background::save_project_chat_background,
            chat_background::remove_project_chat_background,
            project_logo::save_project_logo,
            project_logo::remove_project_logo,
            project_logo::forget_logo_file,
            preview::preview_open,
            preview::preview_sync_bounds,
            preview::preview_navigate,
            preview::preview_set_inspect,
            preview::preview_capture,
            preview::preview_close,
        ])
        .build(context)
        .expect("error while building PulseCode");

    app.run(|handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            let _ = daemon::ensure_running(handle);
            // A visible floating panel must not make a hidden workspace
            // unreachable from the Dock.
            if !window::workspace_windows(handle)
                .iter()
                .any(|window| window.is_visible().unwrap_or(false))
            {
                let _ = window::show_hidden_or_open_new(handle);
            }
        }
        tauri::RunEvent::Ready => {
            #[cfg(target_os = "macos")]
            {
                macos::request_badge_authorization();
                notifications::install_delegate(handle);
                #[cfg(debug_assertions)]
                macos::prefer_bundle_dock_icon();
            }
            window::ensure_launch_window_visible(handle);
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => {
            window::forget_quit_window(handle, &label);
            let other_window = window::workspace_windows(handle)
                .iter()
                .any(|window| window.label() != label);
            control::window_closed(handle, &label);
            preview::window_closed(handle, &label);
            #[cfg(target_os = "macos")]
            pulse_agent_chat::window_closed(handle, &label);
            if !other_window {
                reap_harness_children(handle);
            }
        }
        tauri::RunEvent::ExitRequested { api, code, .. } => {
            if window::allow_exit() {
                return;
            }
            api.prevent_exit();
            // Last window destroyed (red button). Stay in the dock on macOS;
            // ⌘Q is a separate menu handler and arrives with an exit code.
            // Linux and Windows have no dock, so the last close is a quit.
            if !should_request_quit(code) {
                return;
            }
            window::request_quit(handle);
        }
        tauri::RunEvent::Exit => {
            handle.state::<remote::RemoteConnections>().shutdown();
            reap_harness_children(handle);
        }
        _ => {}
    });
}

fn reap_harness_children(handle: &tauri::AppHandle) {
    preview::close_all(handle);
    voice_dictation::shutdown(handle);
    if let Some(host) = handle.try_state::<harness::HarnessHost>() {
        host.kill_all();
    }
    if let Some(host) = handle.try_state::<pty::PtyHost>() {
        host.kill_all();
    }
    if let Some(host) = handle.try_state::<worktree_hooks::WorktreeHookHost>() {
        host.kill_all();
    }
    if let Some(host) = handle.try_state::<lsp::LspHost>() {
        host.stop_all();
    }
    daemon::shutdown(handle);
}

#[cfg(test)]
mod tests {
    use super::{should_request_quit, usable_default_cwd};

    #[test]
    fn default_cwd_never_points_into_the_install_tree() {
        let install = std::path::Path::new("/opt/PulseCode");
        assert!(!usable_default_cwd(install, Some(install)));
        assert!(!usable_default_cwd(
            &install.join("resources"),
            Some(install)
        ));
        assert!(usable_default_cwd(
            std::path::Path::new("/work/repo"),
            Some(install)
        ));
        assert!(usable_default_cwd(std::path::Path::new("/work/repo"), None));
    }

    #[test]
    fn explicit_exit_requests_quit() {
        assert!(should_request_quit(Some(0)));
    }

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    #[test]
    fn last_window_close_requests_quit_without_dock() {
        assert!(should_request_quit(None));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn last_window_close_stays_alive_with_dock() {
        assert!(!should_request_quit(None));
    }
}
