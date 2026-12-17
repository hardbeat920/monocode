//! Read-only discovery and transcript loading for sessions created in external CLI harnesses.

mod acp_disk;
mod claude;
mod codex;
mod cursor;
mod opencode;
mod pi_omp;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::dirs_home;
use crate::session_store::validate_provider_session_id;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSessionSummary {
    pub provider_session_id: String,
    pub harness: String,
    pub cwd: String,
    pub title: String,
    pub preview: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub message_count: usize,
    pub created_at: i64,
    pub updated_at: i64,
    pub cwd_exists: bool,
    pub source_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSessionToolCall {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_preview: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSessionMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ExternalSessionToolCall>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSessionTranscript {
    pub summary: ExternalSessionSummary,
    pub messages: Vec<ExternalSessionMessage>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ScanRoots {
    pub claude_home: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub opencode_data_dirs: Vec<PathBuf>,
    pub cursor_dir: Option<PathBuf>,
    pub pi_sessions_dir: Option<PathBuf>,
    pub omp_sessions_dir: Option<PathBuf>,
    pub gemini_tmp_dir: Option<PathBuf>,
    pub goose_sessions_dirs: Vec<PathBuf>,
    pub qwen_projects_dir: Option<PathBuf>,
    pub kimi_sessions_dir: Option<PathBuf>,
    pub hermes_sessions_dir: Option<PathBuf>,
    pub grok_sessions_dir: Option<PathBuf>,
    pub copilot_dir: Option<PathBuf>,
    pub crush_projects_files: Vec<PathBuf>,
    pub crush_default_db: Option<PathBuf>,
}

impl ScanRoots {
    pub fn detect() -> Self {
        let home = dirs_home().map(PathBuf::from);
        let xdg_data = std::env::var_os("XDG_DATA_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let app_data = std::env::var_os("APPDATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);

        let claude_home = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| home.as_ref().map(|h| h.join(".claude")));

        let codex_home = std::env::var_os("CODEX_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| home.as_ref().map(|h| h.join(".codex")));

        let mut opencode_data_dirs = Vec::new();
        if let Some(xdg) = &xdg_data {
            opencode_data_dirs.push(xdg.join("opencode"));
        }
        if let Some(home_dir) = &home {
            opencode_data_dirs.push(home_dir.join(".local/share/opencode"));
        }
        if let Some(local) = &local_app_data {
            opencode_data_dirs.push(local.join("opencode"));
        }

        let mut goose_sessions_dirs = Vec::new();
        if let Some(xdg) = &xdg_data {
            goose_sessions_dirs.push(xdg.join("goose/sessions"));
        }
        if let Some(home_dir) = &home {
            goose_sessions_dirs.push(home_dir.join(".local/share/goose/sessions"));
        }
        if let Some(app) = &app_data {
            goose_sessions_dirs.push(app.join("Block/goose/data/sessions"));
        }
        if let Some(local) = &local_app_data {
            goose_sessions_dirs.push(local.join("Block/goose/data/sessions"));
        }

        let mut crush_projects_files = Vec::new();
        if let Some(local) = &local_app_data {
            crush_projects_files.push(local.join("crush/projects.json"));
        }
        if let Some(xdg) = &xdg_data {
            crush_projects_files.push(xdg.join("crush/projects.json"));
        }
        if let Some(home_dir) = &home {
            crush_projects_files.push(home_dir.join(".local/share/crush/projects.json"));
        }

        Self {
            claude_home,
            codex_home,
            opencode_data_dirs: dedupe_paths(opencode_data_dirs),
            cursor_dir: home.as_ref().map(|h| h.join(".cursor")),
            pi_sessions_dir: home.as_ref().map(|h| h.join(".pi/agent/sessions")),
            omp_sessions_dir: home.as_ref().map(|h| h.join(".omp/agent/sessions")),
            gemini_tmp_dir: home.as_ref().map(|h| h.join(".gemini/tmp")),
            goose_sessions_dirs: dedupe_paths(goose_sessions_dirs),
            qwen_projects_dir: home.as_ref().map(|h| h.join(".qwen/projects")),
            kimi_sessions_dir: home.as_ref().map(|h| h.join(".kimi/sessions")),
            hermes_sessions_dir: home.as_ref().map(|h| h.join(".hermes/sessions")),
            grok_sessions_dir: home.as_ref().map(|h| h.join(".grok/sessions")),
            copilot_dir: home.as_ref().map(|h| h.join(".copilot")),
            crush_projects_files: dedupe_paths(crush_projects_files),
            crush_default_db: home.as_ref().map(|h| h.join(".crush/crush.db")),
        }
    }
}

fn dedupe_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| seen.insert(path.clone()))
        .collect()
}

#[tauri::command(async)]
pub async fn external_sessions_list(
    project_cwd: Option<String>,
    harnesses: Option<Vec<String>>,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ExternalSessionSummary>, String> {
    let max_results = limit.unwrap_or(200).clamp(1, 500);
    tauri::async_runtime::spawn_blocking(move || {
        let roots = ScanRoots::detect();
        Ok(list_with_roots(
            &roots,
            project_cwd.as_deref(),
            harnesses.as_deref(),
            query.as_deref(),
            max_results,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub async fn external_session_read(
    harness: String,
    provider_session_id: String,
    cwd: Option<String>,
) -> Result<ExternalSessionTranscript, String> {
    validate_provider_session_id(&provider_session_id, "provider session")?;
    tauri::async_runtime::spawn_blocking(move || {
        let roots = ScanRoots::detect();
        read_with_roots(&roots, &harness, &provider_session_id, cwd.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn list_with_roots(
    roots: &ScanRoots,
    project_cwd: Option<&str>,
    harnesses: Option<&[String]>,
    query: Option<&str>,
    limit: usize,
) -> Vec<ExternalSessionSummary> {
    let wanted: Option<HashSet<String>> = harnesses.map(|list| {
        list.iter()
            .map(|h| h.trim().to_ascii_lowercase())
            .filter(|h| !h.is_empty())
            .collect()
    });
    let allows = |id: &str| wanted.as_ref().is_none_or(|set| set.contains(id));

    let mut all = Vec::new();
    if allows("claude") {
        all.extend(claude::list_sessions(roots));
    }
    if allows("codex") {
        all.extend(codex::list_sessions(roots));
    }
    if allows("opencode") {
        all.extend(opencode::list_sessions(roots));
    }
    if allows("cursor") {
        all.extend(cursor::list_sessions(roots));
    }
    if allows("pi") {
        all.extend(pi_omp::list_sessions(
            "pi",
            roots.pi_sessions_dir.as_deref(),
        ));
    }
    if allows("omp") {
        all.extend(pi_omp::list_sessions(
            "omp",
            roots.omp_sessions_dir.as_deref(),
        ));
    }
    all.extend(acp_disk::list_sessions(roots, &allows));

    let normalized_project = project_cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_cwd);
    let needle = query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    let mut seen = HashSet::new();
    let mut filtered: Vec<ExternalSessionSummary> = all
        .into_iter()
        .filter(|item| {
            if !seen.insert((item.harness.clone(), item.provider_session_id.clone())) {
                return false;
            }
            if let Some(proj) = &normalized_project {
                if !cwd_matches_project(&item.cwd, proj) {
                    return false;
                }
            }
            if let Some(q) = &needle {
                let matches = item.title.to_ascii_lowercase().contains(q)
                    || item.preview.to_ascii_lowercase().contains(q)
                    || item.cwd.to_ascii_lowercase().contains(q)
                    || item.provider_session_id.to_ascii_lowercase().contains(q)
                    || item.harness.to_ascii_lowercase().contains(q);
                if !matches {
                    return false;
                }
            }
            true
        })
        .collect();

    filtered.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.provider_session_id.cmp(&b.provider_session_id))
    });
    filtered.truncate(limit);
    filtered
}

pub(crate) fn read_with_roots(
    roots: &ScanRoots,
    harness: &str,
    provider_session_id: &str,
    cwd: Option<&str>,
) -> Result<ExternalSessionTranscript, String> {
    match harness.trim().to_ascii_lowercase().as_str() {
        "claude" => claude::read_session(roots, provider_session_id),
        "codex" => codex::read_session(roots, provider_session_id),
        "opencode" => opencode::read_session(roots, provider_session_id),
        "cursor" => cursor::read_session(roots, provider_session_id),
        "pi" => pi_omp::read_session("pi", roots.pi_sessions_dir.as_deref(), provider_session_id),
        "omp" => pi_omp::read_session(
            "omp",
            roots.omp_sessions_dir.as_deref(),
            provider_session_id,
        ),
        other => acp_disk::read_session(roots, other, provider_session_id, cwd),
    }
}

pub(crate) fn normalize_cwd(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let replaced = trimmed.replace('\\', "/");
    if replaced == "/" {
        return replaced;
    }
    // Preserve Windows drive root `C:/`.
    if replaced.len() == 3 && replaced.as_bytes()[1] == b':' && replaced.ends_with('/') {
        return replaced;
    }
    replaced.trim_end_matches('/').to_owned()
}

pub(crate) fn cwd_matches_project(session_cwd: &str, project_cwd: &str) -> bool {
    let s = normalize_cwd(session_cwd);
    let p = normalize_cwd(project_cwd);
    if s.is_empty() || p.is_empty() {
        return false;
    }
    #[cfg(windows)]
    let (s_cmp, p_cmp) = (s.to_ascii_lowercase(), p.to_ascii_lowercase());
    #[cfg(not(windows))]
    let (s_cmp, p_cmp) = (s, p);

    if s_cmp == p_cmp {
        return true;
    }
    let prefix = if p_cmp.ends_with('/') {
        p_cmp
    } else {
        format!("{p_cmp}/")
    };
    s_cmp.starts_with(&prefix)
}

pub(crate) fn cwd_exists_on_disk(cwd: &str) -> bool {
    let trimmed = cwd.trim();
    !trimmed.is_empty() && Path::new(trimmed).is_dir()
}

pub(crate) fn file_mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn parse_timestamp_ms(value: Option<&Value>, fallback: i64) -> i64 {
    let Some(val) = value else {
        return fallback;
    };
    if let Some(num) = val.as_i64() {
        return if num > 0 && num < 10_000_000_000 {
            num * 1000
        } else {
            num
        };
    }
    if let Some(num) = val.as_f64() {
        if num.is_finite() && num > 0.0 {
            return if num < 10_000_000_000.0 {
                (num * 1000.0) as i64
            } else {
                num as i64
            };
        }
    }
    if let Some(text) = val.as_str() {
        let trimmed = text.trim();
        if let Ok(parsed) =
            time::OffsetDateTime::parse(trimmed, &time::format_description::well_known::Rfc3339)
        {
            return (parsed.unix_timestamp_nanos() / 1_000_000) as i64;
        }
        if let Ok(num) = trimmed.parse::<i64>() {
            return if num > 0 && num < 10_000_000_000 {
                num * 1000
            } else {
                num
            };
        }
    }
    fallback
}

pub(crate) fn cap_text(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

pub(crate) fn clean_prompt_text(raw: &str) -> String {
    let mut text = raw.trim().to_owned();
    // Cursor / Claude wrappers put XML context blocks before `<user_query>` or plain text.
    if let Some((_, query)) = text.split_once("<user_query>") {
        text = query
            .split("</user_query>")
            .next()
            .unwrap_or(query)
            .trim()
            .to_owned();
    }
    // Strip leading IDE/agent XML wrapper blocks if standalone prompt remains.
    for tag in [
        "ide_opened_file",
        "ide_selection",
        "system-reminder",
        "system",
        "local-command-caveat",
        "environment_context",
        "permissions instructions",
        "user_instructions",
        "collaboration_mode",
        "instructions",
    ] {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        while let (Some(start), Some(end)) = (text.find(&open), text.find(&close)) {
            if end >= start {
                let after = end + close.len();
                let mut combined = String::with_capacity(text.len());
                combined.push_str(&text[..start]);
                combined.push(' ');
                combined.push_str(&text[after..]);
                text = combined.trim().to_owned();
            } else {
                break;
            }
        }
    }
    text
}

pub(crate) fn summarize_title(raw: &str, fallback: &str) -> String {
    let cleaned = clean_prompt_text(raw);
    let compact: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() {
        fallback.to_owned()
    } else {
        cap_text(&compact, 88)
    }
}

pub(crate) fn summarize_json_preview(val: &Value, max_chars: usize) -> Option<String> {
    let text = match val {
        Value::Null => return None,
        Value::String(s) => s.trim().to_owned(),
        _ => serde_json::to_string(val).unwrap_or_default(),
    };
    if text.is_empty() {
        None
    } else {
        Some(cap_text(&text, max_chars))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    struct TestHome(PathBuf);
    impl TestHome {
        fn new() -> Self {
            let dir = std::env::temp_dir()
                .join(format!("pulsecode-ext-sessions-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn roots(&self) -> ScanRoots {
            ScanRoots {
                claude_home: Some(self.0.join(".claude")),
                codex_home: Some(self.0.join(".codex")),
                opencode_data_dirs: vec![self.0.join("opencode")],
                cursor_dir: Some(self.0.join(".cursor")),
                pi_sessions_dir: Some(self.0.join(".pi/agent/sessions")),
                omp_sessions_dir: Some(self.0.join(".omp/agent/sessions")),
                gemini_tmp_dir: Some(self.0.join(".gemini/tmp")),
                goose_sessions_dirs: vec![self.0.join("goose/sessions")],
                qwen_projects_dir: Some(self.0.join(".qwen/projects")),
                kimi_sessions_dir: Some(self.0.join(".kimi/sessions")),
                hermes_sessions_dir: Some(self.0.join(".hermes/sessions")),
                grok_sessions_dir: Some(self.0.join(".grok/sessions")),
                copilot_dir: Some(self.0.join(".copilot")),
                crush_projects_files: vec![self.0.join("crush/projects.json")],
                crush_default_db: Some(self.0.join(".crush/crush.db")),
            }
        }
    }
    impl Drop for TestHome {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn scans_and_reads_claude_codex_opencode_cursor_pi_omp_and_acp_disk() {
        let fixture = TestHome::new();
        let project_dir = fixture.0.join("repo");
        std::fs::create_dir_all(&project_dir).unwrap();
        let project_str = project_dir.to_string_lossy().to_string();

        // 1. Claude session + sidechain agent file
        let claude_proj = fixture.0.join(".claude/projects/repo-slug");
        std::fs::create_dir_all(&claude_proj).unwrap();
        std::fs::write(
            claude_proj.join("agent-sidecar.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({"type":"user","sessionId":"agent-sidecar","cwd":project_str,"message":{"content":"subagent prompt"}})
            ),
        )
        .unwrap();
        std::fs::write(
            claude_proj.join("11111111-1111-4111-8111-111111111111.jsonl"),
            format!(
                "{}\n{}\n",
                serde_json::json!({
                    "type":"user","sessionId":"11111111-1111-4111-8111-111111111111",
                    "cwd":project_str,"timestamp":"2026-12-01T10:00:00Z",
                    "message":{"role":"user","content":"Fix login bug"}
                }),
                serde_json::json!({
                    "type":"assistant","sessionId":"11111111-1111-4111-8111-111111111111",
                    "cwd":"/tmp/drifted-cd","timestamp":"2026-12-01T10:01:00Z",
                    "message":{"role":"assistant","model":"claude-sonnet-4-6","content":[{"type":"text","text":"Checked auth middleware."}]}
                }),
            ),
        )
        .unwrap();

        // 2. Codex compressed rollout + child thread exclusion
        let codex_day = fixture.0.join(".codex/sessions/2026/12/01");
        std::fs::create_dir_all(&codex_day).unwrap();
        let codex_state = Connection::open(fixture.0.join(".codex/state_1.sqlite")).unwrap();
        codex_state
            .execute_batch(
                "CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT);
                 INSERT INTO thread_spawn_edges VALUES ('22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', 'closed');",
            )
            .unwrap();
        drop(codex_state);
        let root_rollout = format!(
            "{}\n{}\n{}\n",
            serde_json::json!({"type":"session_meta","timestamp":"2026-12-02T09:00:00Z","payload":{"id":"22222222-2222-4222-8222-222222222222","cwd":project_str}}),
            serde_json::json!({"type":"event_msg","timestamp":"2026-12-02T09:00:01Z","payload":{"type":"user_message","message":"Add dark theme"}}),
            serde_json::json!({"type":"event_msg","timestamp":"2026-12-02T09:00:05Z","payload":{"type":"agent_message","message":"Theme tokens updated."}}),
        );
        std::fs::write(
            codex_day.join("rollout-22222222-2222-4222-8222-222222222222.jsonl.zst"),
            zstd::stream::encode_all(root_rollout.as_bytes(), 0).unwrap(),
        )
        .unwrap();
        std::fs::write(
            codex_day.join("rollout-33333333-3333-4333-8333-333333333333.jsonl"),
            format!(
                "{}\n",
                serde_json::json!({"type":"session_meta","payload":{"id":"33333333-3333-4333-8333-333333333333","cwd":project_str}})
            ),
        )
        .unwrap();

        // 3. OpenCode SQLite
        let oc_dir = fixture.0.join("opencode");
        std::fs::create_dir_all(&oc_dir).unwrap();
        let oc_db = Connection::open(oc_dir.join("opencode.db")).unwrap();
        oc_db
            .execute_batch(
                "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
                 CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
                 CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);",
            )
            .unwrap();
        oc_db
            .execute(
                "INSERT INTO session VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    "ses_oc1",
                    &project_str,
                    "Refactor router",
                    1_764_000_000_000_i64,
                    1_764_000_060_000_i64
                ],
            )
            .unwrap();
        oc_db
            .execute(
                "INSERT INTO message VALUES ('m1', 'ses_oc1', 1764000001000, ?1)",
                [serde_json::json!({"role":"user"}).to_string()],
            )
            .unwrap();
        oc_db
            .execute(
                "INSERT INTO part VALUES ('p1', 'm1', 'ses_oc1', 1764000001000, ?1)",
                [serde_json::json!({"type":"text","text":"Split API routes"}).to_string()],
            )
            .unwrap();
        drop(oc_db);

        // 4. Cursor store.db (main session vs subagent store)
        let cursor_main = fixture.0.join(".cursor/chats/proj/cur_1/store.db");
        std::fs::create_dir_all(cursor_main.parent().unwrap()).unwrap();
        let cur_db = Connection::open(&cursor_main).unwrap();
        cur_db
            .execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB);")
            .unwrap();
        let meta = serde_json::json!({"agentId":"cur_1","name":"Cursor session","createdAt":1764100000000_i64,"workspacePath":project_str}).to_string();
        cur_db
            .execute("INSERT INTO meta VALUES ('0', ?1)", [meta])
            .unwrap();
        cur_db
            .execute(
                "INSERT INTO blobs VALUES ('b1', ?1)",
                [serde_json::to_vec(&serde_json::json!({"role":"user","content":[{"type":"text","text":"<user_query>Audit CSS</user_query>"}]})).unwrap()],
            )
            .unwrap();
        drop(cur_db);

        // 5. Pi & OMP
        for (sub, id) in [
            (".pi/agent/sessions/p", "pi_1"),
            (".omp/agent/sessions/p", "omp_1"),
        ] {
            let dir = fixture.0.join(sub);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join(format!("2026-12-03_{id}.jsonl")),
                format!(
                    "{}\n{}\n",
                    serde_json::json!({"type":"session","id":id,"cwd":project_str,"timestamp":"2026-12-03T12:00:00Z"}),
                    serde_json::json!({"type":"message","timestamp":"2026-12-03T12:00:02Z","message":{"role":"user","content":[{"type":"text","text":"Write unit tests"}]}}),
                ),
            )
            .unwrap();
        }

        // 6. Gemini JSON
        let gem_dir = fixture.0.join(".gemini/tmp/hash1");
        std::fs::create_dir_all(gem_dir.join("chats")).unwrap();
        std::fs::write(gem_dir.join(".project_root"), &project_str).unwrap();
        std::fs::write(
            gem_dir.join("chats/session-gem_1.json"),
            serde_json::json!({
                "sessionId": "gem_1",
                "startTime": "2026-12-04T08:00:00Z",
                "lastUpdated": "2026-12-04T08:02:00Z",
                "messages": [
                    {"id":"g1","type":"user","content":"Check index.ts","timestamp":"2026-12-04T08:00:00Z"},
                    {"id":"g2","type":"gemini","content":"Everything looks clean.","model":"gemini-2.5-pro","timestamp":"2026-12-04T08:01:00Z"}
                ]
            })
            .to_string(),
        )
        .unwrap();

        // 7. omp companion subagent folder must NOT leak into session list
        let omp_sub = fixture
            .0
            .join(".omp/agent/sessions/proj-slug/2026-12-03_omp_1");
        std::fs::create_dir_all(&omp_sub).unwrap();
        std::fs::write(
            omp_sub.join("Task1Impl.jsonl"),
            format!(
                "{}\n{}\n",
                serde_json::json!({"type":"session","id":"omp-subagent-1","cwd":project_str,"timestamp":"2026-12-03T12:00:00Z"}),
                serde_json::json!({"type":"message","timestamp":"2026-12-03T12:00:02Z","message":{"role":"user","content":[{"type":"text","text":"Subagent task"}]}}),
            ),
        )
        .unwrap();

        // 8. Grok session
        let grok_sess = fixture.0.join(".grok/sessions/proj-enc/grok_1");
        std::fs::create_dir_all(&grok_sess).unwrap();
        std::fs::write(
            grok_sess.join("chat_history.jsonl"),
            format!(
                "{}\n{}\n{}\n",
                serde_json::json!({"type":"user","content":[{"type":"text","text":"<system-reminder>x</system-reminder>"}],"synthetic_reason":"system_reminder"}),
                serde_json::json!({"type":"user","content":[{"type":"text","text":"<user_query>\nExplain router\n</user_query>"}]}),
                serde_json::json!({"type":"assistant","content":"Router dispatches handlers.","model_id":"grok-4.7"}),
            ),
        )
        .unwrap();
        let grok_db =
            Connection::open(fixture.0.join(".grok/sessions/session_search.sqlite")).unwrap();
        grok_db
            .execute_batch(&format!(
                "CREATE TABLE session_docs (session_id TEXT PRIMARY KEY, cwd TEXT NOT NULL, updated_at INTEGER NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL);
                 INSERT INTO session_docs VALUES ('grok_1', '{}', 1796500000, 'Explain router', 'Router', 'hash');",
                project_str.replace('\'', "''")
            ))
            .unwrap();
        drop(grok_db);

        // 9. Copilot CLI SQLite
        let cp_dir = fixture.0.join(".copilot");
        std::fs::create_dir_all(&cp_dir).unwrap();
        let cp_db = Connection::open(cp_dir.join("session-store.db")).unwrap();
        cp_db
            .execute_batch(&format!(
                "CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT, created_at TEXT, updated_at TEXT);
                 CREATE TABLE turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, user_message TEXT, assistant_response TEXT, timestamp TEXT);
                 CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL);
                 INSERT INTO sessions VALUES ('cp_1', '{}', '', 'github', 'main', 'Debug hook', '2026-12-05T10:00:00Z', '2026-12-05T10:02:00Z');
                 INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES ('cp_1', 0, 'Why does hook fail?', 'Check PATH.', '2026-12-05T10:01:00Z');
                 INSERT INTO assistant_usage_events (session_id, model) VALUES ('cp_1', 'gpt-5.2');",
                project_str.replace('\'', "''")
            ))
            .unwrap();
        drop(cp_db);

        // 10. Crush SQLite + projects.json
        let crush_meta_dir = fixture.0.join("crush");
        let crush_data_dir = fixture.0.join("crush-data");
        std::fs::create_dir_all(&crush_meta_dir).unwrap();
        std::fs::create_dir_all(&crush_data_dir).unwrap();
        std::fs::write(
            crush_meta_dir.join("projects.json"),
            serde_json::json!({
                "projects": [{
                    "path": project_str,
                    "data_dir": crush_data_dir.to_string_lossy()
                }]
            })
            .to_string(),
        )
        .unwrap();
        let crush_db = Connection::open(crush_data_dir.join("crush.db")).unwrap();
        crush_db
            .execute_batch(
                "CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, title TEXT NOT NULL, message_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, parts TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL);
                 INSERT INTO sessions VALUES ('crush_1', NULL, 'Fix tsconfig', 2, 1788542127, 1788542200);
                 INSERT INTO messages VALUES ('cm1', 'crush_1', 'user', '[{\"type\":\"text\",\"data\":{\"text\":\"Fix tsconfig\"}}]', '', 1788542127);
                 INSERT INTO messages VALUES ('cm2', 'crush_1', 'assistant', '[{\"type\":\"text\",\"data\":{\"text\":\"Updated compilerOptions.\"}}]', 'claude-sonnet-4', 1788542180);",
            )
            .unwrap();
        drop(crush_db);

        let roots = fixture.roots();
        let listed = list_with_roots(&roots, Some(&project_str), None, None, 50);
        let harnesses: Vec<&str> = listed.iter().map(|s| s.harness.as_str()).collect();
        for expected in [
            "claude", "codex", "opencode", "cursor", "pi", "omp", "gemini", "grok", "copilot",
            "crush",
        ] {
            assert!(
                harnesses.contains(&expected),
                "missing {expected} in {harnesses:?}"
            );
        }
        // Child codex thread and omp companion subagent files should be filtered out.
        assert!(!listed
            .iter()
            .any(|s| s.provider_session_id == "33333333-3333-4333-8333-333333333333"));
        assert!(!listed
            .iter()
            .any(|s| s.provider_session_id == "omp-subagent-1"));

        // Claude keeps initial cwd despite drifted cwd later in transcript.
        let claude_summary = listed.iter().find(|s| s.harness == "claude").unwrap();
        assert_eq!(
            normalize_cwd(&claude_summary.cwd),
            normalize_cwd(&project_str)
        );

        // Full transcript reads succeed for each discovered session.
        let claude_tx = read_with_roots(
            &roots,
            "claude",
            "11111111-1111-4111-8111-111111111111",
            None,
        )
        .unwrap();
        assert_eq!(claude_tx.messages.len(), 2);
        assert_eq!(claude_tx.messages[0].text, "Fix login bug");

        let codex_tx = read_with_roots(
            &roots,
            "codex",
            "22222222-2222-4222-8222-222222222222",
            None,
        )
        .unwrap();
        assert_eq!(codex_tx.messages.len(), 2);

        let gem_tx = read_with_roots(&roots, "gemini", "gem_1", None).unwrap();
        assert_eq!(gem_tx.messages.len(), 2);
        assert_eq!(gem_tx.messages[1].model.as_deref(), Some("gemini-2.5-pro"));

        let grok_tx = read_with_roots(&roots, "grok", "grok_1", None).unwrap();
        assert_eq!(grok_tx.messages.len(), 2);
        assert_eq!(grok_tx.messages[0].text, "Explain router");
        assert_eq!(grok_tx.messages[1].model.as_deref(), Some("grok-4.7"));

        let cp_tx = read_with_roots(&roots, "copilot", "cp_1", None).unwrap();
        assert_eq!(cp_tx.messages.len(), 2);
        assert_eq!(cp_tx.messages[1].model.as_deref(), Some("gpt-5.2"));

        let crush_tx = read_with_roots(&roots, "crush", "crush_1", None).unwrap();
        assert_eq!(crush_tx.messages.len(), 2);
        assert_eq!(
            crush_tx.messages[1].model.as_deref(),
            Some("claude-sonnet-4")
        );
    }

    #[test]
    #[ignore = "live home directory smoke check"]
    fn live_home_smoke() {
        let roots = ScanRoots::detect();
        let start = std::time::Instant::now();
        let all = list_with_roots(&roots, None, None, None, 500);
        let elapsed = start.elapsed();
        let mut by_harness: std::collections::BTreeMap<String, usize> =
            std::collections::BTreeMap::new();
        for item in &all {
            *by_harness.entry(item.harness.clone()).or_insert(0) += 1;
        }
        println!(
            "LIVE SCAN: {} total (capped 500) in {:?} -> {:?}",
            all.len(),
            elapsed,
            by_harness
        );
        for h in [
            "claude", "codex", "opencode", "pi", "omp", "grok", "copilot", "crush",
        ] {
            let t0 = std::time::Instant::now();
            let list = list_with_roots(&roots, None, Some(&[h.to_string()]), None, 200);
            let dt = t0.elapsed();
            if let Some(first) = list.first() {
                let tx = read_with_roots(
                    &roots,
                    &first.harness,
                    &first.provider_session_id,
                    Some(&first.cwd),
                );
                match tx {
                    Ok(t) => println!(
                        "  [{}] list={} ({:?}) sample={} title={:?} msgs={}",
                        h,
                        list.len(),
                        dt,
                        first.provider_session_id,
                        t.summary.title,
                        t.messages.len()
                    ),
                    Err(e) => println!(
                        "  [{}] list={} ({:?}) READ ERR for {}: {}",
                        h,
                        list.len(),
                        dt,
                        first.provider_session_id,
                        e
                    ),
                }
            } else {
                println!("  [{}] list=0 ({:?})", h, dt);
            }
        }
    }
}
