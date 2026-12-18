use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::fs::{expand_home, list_project_files_sync_cancellable};

const MAX_INDEX_FILE_BYTES: u64 = 256 * 1024;
const MAX_CHUNK_LINES: usize = 80;
const CHUNK_OVERLAP_LINES: usize = 10;
const FALLBACK_WINDOW_LINES: usize = 60;
const DEFAULT_SEARCH_LIMIT: usize = 12;
const MAX_SEARCH_LIMIT: usize = 40;

static INDEX_LOCKS: Mutex<Option<HashMap<PathBuf, std::sync::Arc<Mutex<()>>>>> = Mutex::new(None);

fn lock_for_db(db_path: &Path) -> std::sync::Arc<Mutex<()>> {
    let mut guard = INDEX_LOCKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    map.entry(db_path.to_path_buf())
        .or_insert_with(|| std::sync::Arc::new(Mutex::new(())))
        .clone()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CodebaseIndexStats {
    pub file_count: usize,
    pub chunk_count: usize,
    pub indexed_files: usize,
    pub removed_files: usize,
    pub duration_ms: u64,
    pub db_path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CodebaseChunkHit {
    pub path: String,
    pub relative: String,
    pub symbol: String,
    pub kind: String,
    pub start_line: u32,
    pub end_line: u32,
    pub snippet: String,
    pub score: f64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RawChunk {
    pub symbol: String,
    pub kind: String,
    pub start_line: u32,
    pub end_line: u32,
    pub content: String,
}

fn db_path_for_cwd(app: &AppHandle, cwd: &str) -> Result<PathBuf, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let index_dir = data_dir.join("codebase-index");
    fs::create_dir_all(&index_dir).map_err(|e| e.to_string())?;
    let normalized = expand_home(cwd).to_string_lossy().to_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = crate::worktree_hooks::hex_digest(&hasher.finalize());
    Ok(index_dir.join(format!("{}.db", &digest[..24])))
}

fn open_and_init_db(db_path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;

        CREATE TABLE IF NOT EXISTS files (
            relative TEXT PRIMARY KEY,
            mtime_ms INTEGER NOT NULL,
            size INTEGER NOT NULL,
            sha256 TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            relative TEXT NOT NULL,
            symbol TEXT NOT NULL,
            kind TEXT NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            content TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_chunks_relative ON chunks(relative);

        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
            relative,
            symbol,
            kind,
            content,
            content='chunks',
            content_rowid='id',
            tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
            INSERT INTO chunks_fts(rowid, relative, symbol, kind, content)
            VALUES (new.id, new.relative, new.symbol, new.kind, new.content);
        END;

        CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
            INSERT INTO chunks_fts(chunks_fts, rowid, relative, symbol, kind, content)
            VALUES ('delete', old.id, old.relative, old.symbol, old.kind, old.content);
        END;

        CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
            INSERT INTO chunks_fts(chunks_fts, rowid, relative, symbol, kind, content)
            VALUES ('delete', old.id, old.relative, old.symbol, old.kind, old.content);
            INSERT INTO chunks_fts(rowid, relative, symbol, kind, content)
            VALUES (new.id, new.relative, new.symbol, new.kind, new.content);
        END;
        ",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn is_supported_code_file(relative: &str) -> bool {
    let lower = relative.to_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    if matches!(
        file_name,
        "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml" | "cargo.lock" | "bun.lockb"
    ) {
        return false;
    }
    if lower.ends_with(".min.js") || lower.ends_with(".min.css") || lower.ends_with(".map") {
        return false;
    }
    let ext = match file_name.rsplit('.').next() {
        Some(ext) if ext != file_name => ext,
        _ => return false,
    };
    matches!(
        ext,
        "ts" | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "rs"
            | "py"
            | "go"
            | "java"
            | "kt"
            | "kts"
            | "cs"
            | "cpp"
            | "cc"
            | "cxx"
            | "c"
            | "h"
            | "hpp"
            | "rb"
            | "php"
            | "swift"
            | "css"
            | "scss"
            | "sql"
            | "md"
            | "mdx"
            | "toml"
            | "yaml"
            | "yml"
            | "json"
            | "sh"
            | "ps1"
    )
}

fn extract_ident_after(rest: &str) -> Option<String> {
    let trimmed = rest.trim_start();
    let ident: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$')
        .collect();
    if ident.is_empty() {
        None
    } else {
        Some(ident)
    }
}

fn detect_declaration(line: &str, ext: &str) -> Option<(String, String)> {
    let trimmed = line.trim_start();
    if trimmed.is_empty()
        || trimmed.starts_with("//")
        || trimmed.starts_with("/*")
        || trimmed.starts_with('*')
        || trimmed.starts_with('#') && !matches!(ext, "md" | "mdx")
    {
        return None;
    }

    if matches!(ext, "md" | "mdx") {
        if let Some(rest) = trimmed
            .strip_prefix("### ")
            .or_else(|| trimmed.strip_prefix("## "))
            .or_else(|| trimmed.strip_prefix("# "))
        {
            let title = rest.trim();
            if !title.is_empty() {
                return Some((title.to_string(), "section".to_string()));
            }
        }
        return None;
    }

    if ext == "rs" {
        let s = trimmed
            .strip_prefix("pub(crate) ")
            .or_else(|| trimmed.strip_prefix("pub(super) "))
            .or_else(|| trimmed.strip_prefix("pub "))
            .unwrap_or(trimmed);
        let s = s.strip_prefix("async ").unwrap_or(s);
        let s = s.strip_prefix("unsafe ").unwrap_or(s);
        for (kw, kind) in [
            ("fn ", "function"),
            ("struct ", "struct"),
            ("enum ", "enum"),
            ("trait ", "trait"),
            ("mod ", "module"),
            ("type ", "type"),
            ("const ", "const"),
        ] {
            if let Some(rest) = s.strip_prefix(kw) {
                if let Some(name) = extract_ident_after(rest) {
                    return Some((name, kind.to_string()));
                }
            }
        }
        if let Some(rest) = s.strip_prefix("impl") {
            let after_impl = rest.trim_start();
            if after_impl.starts_with('<') || after_impl.starts_with(' ') || rest.starts_with(' ') {
                let target = after_impl
                    .trim_start_matches(|c: char| c != ' ' && c != '{')
                    .trim_start();
                let header = trimmed
                    .trim_start_matches("impl")
                    .split('{')
                    .next()
                    .unwrap_or("")
                    .trim();
                let name = if !header.is_empty() {
                    header.to_string()
                } else {
                    extract_ident_after(target).unwrap_or_else(|| "impl".to_string())
                };
                return Some((name, "impl".to_string()));
            }
        }
        return None;
    }

    if matches!(ext, "py") {
        let s = trimmed.strip_prefix("async ").unwrap_or(trimmed);
        if let Some(rest) = s.strip_prefix("def ") {
            if let Some(name) = extract_ident_after(rest) {
                return Some((name, "function".to_string()));
            }
        }
        if let Some(rest) = s.strip_prefix("class ") {
            if let Some(name) = extract_ident_after(rest) {
                return Some((name, "class".to_string()));
            }
        }
        return None;
    }

    if ext == "go" {
        if let Some(rest) = trimmed.strip_prefix("func ") {
            let clean = if rest.starts_with('(') {
                rest.split(')').nth(1).unwrap_or(rest)
            } else {
                rest
            };
            if let Some(name) = extract_ident_after(clean) {
                return Some((name, "function".to_string()));
            }
        }
        if let Some(rest) = trimmed.strip_prefix("type ") {
            if let Some(name) = extract_ident_after(rest) {
                return Some((name, "type".to_string()));
            }
        }
        return None;
    }

    // TS / JS / Java / Kotlin / C# / Swift / PHP
    let mut s = trimmed;
    for prefix in [
        "export default ",
        "export ",
        "public ",
        "private ",
        "protected ",
        "internal ",
        "abstract ",
        "static ",
        "async ",
    ] {
        if let Some(next) = s.strip_prefix(prefix) {
            s = next.trim_start();
        }
    }

    for (kw, kind) in [
        ("function ", "function"),
        ("function* ", "function"),
        ("class ", "class"),
        ("interface ", "interface"),
        ("type ", "type"),
        ("enum ", "enum"),
        ("struct ", "struct"),
        ("protocol ", "interface"),
    ] {
        if let Some(rest) = s.strip_prefix(kw) {
            if let Some(name) = extract_ident_after(rest) {
                return Some((name, kind.to_string()));
            }
        }
    }

    if let Some(rest) = s.strip_prefix("const ").or_else(|| s.strip_prefix("let ")) {
        if line.contains("=>") || line.contains("function") || line.contains('{') {
            if let Some(name) = extract_ident_after(rest) {
                return Some((name, "const".to_string()));
            }
        }
    }

    None
}

fn split_oversized_chunk(
    symbol: &str,
    kind: &str,
    start_line: usize,
    lines: &[&str],
) -> Vec<RawChunk> {
    if lines.len() <= MAX_CHUNK_LINES {
        return vec![RawChunk {
            symbol: symbol.to_string(),
            kind: kind.to_string(),
            start_line: start_line as u32,
            end_line: (start_line + lines.len() - 1) as u32,
            content: lines.join("\n"),
        }];
    }

    let mut out = Vec::new();
    let step = MAX_CHUNK_LINES.saturating_sub(CHUNK_OVERLAP_LINES).max(1);
    let mut idx = 0;
    while idx < lines.len() {
        let end = (idx + MAX_CHUNK_LINES).min(lines.len());
        let slice = &lines[idx..end];
        out.push(RawChunk {
            symbol: symbol.to_string(),
            kind: kind.to_string(),
            start_line: (start_line + idx) as u32,
            end_line: (start_line + end - 1) as u32,
            content: slice.join("\n"),
        });
        if end == lines.len() {
            break;
        }
        idx += step;
    }
    out
}

pub(crate) fn chunk_source(relative: &str, source: &str) -> Vec<RawChunk> {
    let lines: Vec<&str> = source.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }
    let ext = relative.rsplit('.').next().unwrap_or("").to_lowercase();

    let mut boundaries: Vec<(usize, String, String)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        if let Some((symbol, kind)) = detect_declaration(line, &ext) {
            boundaries.push((idx, symbol, kind));
        }
    }

    if boundaries.is_empty() {
        let step = FALLBACK_WINDOW_LINES
            .saturating_sub(CHUNK_OVERLAP_LINES)
            .max(1);
        let mut chunks = Vec::new();
        let mut idx = 0;
        let file_symbol = relative.rsplit('/').next().unwrap_or(relative);
        while idx < lines.len() {
            let end = (idx + FALLBACK_WINDOW_LINES).min(lines.len());
            chunks.push(RawChunk {
                symbol: file_symbol.to_string(),
                kind: "file".to_string(),
                start_line: (idx + 1) as u32,
                end_line: end as u32,
                content: lines[idx..end].join("\n"),
            });
            if end == lines.len() {
                break;
            }
            idx += step;
        }
        return chunks;
    }

    let mut chunks = Vec::new();
    if boundaries[0].0 > 0 {
        let header_end = boundaries[0].0;
        let header_lines = &lines[0..header_end];
        if header_lines.iter().any(|l| !l.trim().is_empty()) {
            let file_symbol = relative.rsplit('/').next().unwrap_or(relative);
            chunks.extend(split_oversized_chunk(
                file_symbol,
                "header",
                1,
                header_lines,
            ));
        }
    }

    for i in 0..boundaries.len() {
        let (start_idx, ref symbol, ref kind) = boundaries[i];
        let end_idx = if i + 1 < boundaries.len() {
            boundaries[i + 1].0
        } else {
            lines.len()
        };
        if end_idx <= start_idx {
            continue;
        }
        chunks.extend(split_oversized_chunk(
            symbol,
            kind,
            start_idx + 1,
            &lines[start_idx..end_idx],
        ));
    }

    chunks
}

fn split_identifier_parts(token: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut prev_lower = false;

    for ch in token.chars() {
        if !ch.is_ascii_alphanumeric() {
            if !current.is_empty() {
                parts.push(current.to_lowercase());
                current.clear();
            }
            prev_lower = false;
            continue;
        }
        if ch.is_ascii_uppercase() && prev_lower && !current.is_empty() {
            parts.push(current.to_lowercase());
            current.clear();
        }
        prev_lower = ch.is_ascii_lowercase() || ch.is_ascii_digit();
        current.push(ch);
    }
    if !current.is_empty() {
        parts.push(current.to_lowercase());
    }
    parts
}

pub(crate) fn build_fts_query(raw: &str) -> Option<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for word in raw.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        let trimmed = word.trim();
        if trimmed.len() < 2 {
            continue;
        }
        let lower = trimmed.to_lowercase();
        if seen.insert(lower.clone()) {
            terms.push(format!("\"{}\"", lower.replace('"', "\"\"")));
        }
        for part in split_identifier_parts(trimmed) {
            if part.len() >= 2 && seen.insert(part.clone()) {
                terms.push(format!("\"{}\"", part.replace('"', "\"\"")));
            }
        }
    }

    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" OR "))
    }
}

pub(crate) fn sync_index_at(
    cwd: &str,
    db_path: &Path,
    force: bool,
) -> Result<CodebaseIndexStats, String> {
    let start = Instant::now();
    let _guard = lock_for_db(db_path);
    let mut conn = open_and_init_db(db_path)?;

    if force {
        conn.execute_batch("DELETE FROM chunks; DELETE FROM files;")
            .map_err(|e| e.to_string())?;
    }

    let project_files = list_project_files_sync_cancellable(cwd, None)?;
    let mut existing: HashMap<String, (i64, i64, String)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT relative, mtime_ms, size, sha256 FROM files")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (rel, mtime, size, hash) = row.map_err(|e| e.to_string())?;
            existing.insert(rel, (mtime, size, hash));
        }
    }

    let mut current_relatives: HashSet<String> = HashSet::new();
    let mut indexed_files = 0usize;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for pf in project_files {
        if !is_supported_code_file(&pf.relative) {
            continue;
        }
        let path = Path::new(&pf.path);
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        let size = meta.len();
        if size == 0 || size > MAX_INDEX_FILE_BYTES {
            continue;
        }
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        current_relatives.insert(pf.relative.clone());

        if let Some((prev_mtime, prev_size, _)) = existing.get(&pf.relative) {
            if *prev_mtime == mtime_ms && *prev_size == size as i64 {
                continue;
            }
        }

        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };

        let mut hasher = Sha256::new();
        hasher.update(text.as_bytes());
        let sha256 = crate::worktree_hooks::hex_digest(&hasher.finalize());

        if let Some((_, _, prev_hash)) = existing.get(&pf.relative) {
            if *prev_hash == sha256 {
                tx.execute(
                    "UPDATE files SET mtime_ms = ?1, size = ?2 WHERE relative = ?3",
                    params![mtime_ms, size as i64, &pf.relative],
                )
                .map_err(|e| e.to_string())?;
                continue;
            }
        }

        tx.execute(
            "DELETE FROM chunks WHERE relative = ?1",
            params![&pf.relative],
        )
        .map_err(|e| e.to_string())?;

        let chunks = chunk_source(&pf.relative, &text);
        {
            let mut insert_chunk = tx
                .prepare(
                    "INSERT INTO chunks(relative, symbol, kind, start_line, end_line, content) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(|e| e.to_string())?;
            for chunk in chunks {
                insert_chunk
                    .execute(params![
                        &pf.relative,
                        &chunk.symbol,
                        &chunk.kind,
                        chunk.start_line as i64,
                        chunk.end_line as i64,
                        &chunk.content
                    ])
                    .map_err(|e| e.to_string())?;
            }
        }

        tx.execute(
            "INSERT INTO files(relative, mtime_ms, size, sha256) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(relative) DO UPDATE SET mtime_ms = excluded.mtime_ms, size = excluded.size, sha256 = excluded.sha256",
            params![&pf.relative, mtime_ms, size as i64, &sha256],
        )
        .map_err(|e| e.to_string())?;
        indexed_files += 1;
    }

    let mut removed_files = 0usize;
    for prev_rel in existing.keys() {
        if !current_relatives.contains(prev_rel) {
            tx.execute("DELETE FROM chunks WHERE relative = ?1", params![prev_rel])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM files WHERE relative = ?1", params![prev_rel])
                .map_err(|e| e.to_string())?;
            removed_files += 1;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;

    let file_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let chunk_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM chunks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;

    Ok(CodebaseIndexStats {
        file_count: file_count.max(0) as usize,
        chunk_count: chunk_count.max(0) as usize,
        indexed_files,
        removed_files,
        duration_ms: start.elapsed().as_millis() as u64,
        db_path: db_path.to_string_lossy().to_string(),
    })
}

pub(crate) fn search_index_at(
    cwd: &str,
    db_path: &Path,
    query: &str,
    limit: usize,
) -> Result<Vec<CodebaseChunkHit>, String> {
    let Some(fts_query) = build_fts_query(query) else {
        return Ok(Vec::new());
    };
    let root = expand_home(cwd);
    let _ = sync_index_at(cwd, db_path, false)?;
    let _guard = lock_for_db(db_path);
    let conn = open_and_init_db(db_path)?;

    let bounded_limit = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
    let mut stmt = conn
        .prepare(
            "
            SELECT
                c.relative,
                c.symbol,
                c.kind,
                c.start_line,
                c.end_line,
                c.content,
                -bm25(chunks_fts, 2.0, 4.0, 0.5, 1.0) AS rank_score
            FROM chunks_fts
            JOIN chunks c ON c.id = chunks_fts.rowid
            WHERE chunks_fts MATCH ?1
            ORDER BY rank_score DESC
            LIMIT ?2
            ",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![fts_query, bounded_limit], |row| {
            let relative: String = row.get(0)?;
            let symbol: String = row.get(1)?;
            let kind: String = row.get(2)?;
            let start_line: i64 = row.get(3)?;
            let end_line: i64 = row.get(4)?;
            let content: String = row.get(5)?;
            let score: f64 = row.get(6)?;
            let path = root.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
            Ok(CodebaseChunkHit {
                path: path.to_string_lossy().to_string(),
                relative,
                symbol,
                kind,
                start_line: start_line.max(1) as u32,
                end_line: end_line.max(1) as u32,
                snippet: content,
                score,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut hits = Vec::new();
    for row in rows {
        hits.push(row.map_err(|e| e.to_string())?);
    }
    Ok(hits)
}

#[tauri::command]
pub async fn index_codebase(
    app: AppHandle,
    cwd: String,
    force: Option<bool>,
) -> Result<CodebaseIndexStats, String> {
    let db_path = db_path_for_cwd(&app, &cwd)?;
    let force_flag = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || sync_index_at(&cwd, &db_path, force_flag))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn search_codebase(
    app: AppHandle,
    cwd: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<CodebaseChunkHit>, String> {
    let db_path = db_path_for_cwd(&app, &cwd)?;
    let max_hits = limit.unwrap_or(DEFAULT_SEARCH_LIMIT);
    tauri::async_runtime::spawn_blocking(move || search_index_at(&cwd, &db_path, &query, max_hits))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn codebase_index_status(
    app: AppHandle,
    cwd: String,
) -> Result<CodebaseIndexStats, String> {
    let db_path = db_path_for_cwd(&app, &cwd)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_for_db(&db_path);
        if !db_path.exists() {
            return Ok(CodebaseIndexStats {
                file_count: 0,
                chunk_count: 0,
                indexed_files: 0,
                removed_files: 0,
                duration_ms: 0,
                db_path: db_path.to_string_lossy().to_string(),
            });
        }
        let conn = open_and_init_db(&db_path)?;
        let file_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let chunk_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM chunks", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(CodebaseIndexStats {
            file_count: file_count.max(0) as usize,
            chunk_count: chunk_count.max(0) as usize,
            indexed_files: 0,
            removed_files: 0,
            duration_ms: 0,
            db_path: db_path.to_string_lossy().to_string(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn clear_codebase_index(app: AppHandle, cwd: String) -> Result<(), String> {
    let db_path = db_path_for_cwd(&app, &cwd)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = lock_for_db(&db_path);
        if db_path.exists() {
            let _ = fs::remove_file(&db_path);
            let _ = fs::remove_file(db_path.with_extension("db-wal"));
            let _ = fs::remove_file(db_path.with_extension("db-shm"));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "pulsecode_codebase_index_test_{name}_{}",
                uuid::Uuid::new_v4()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn chunks_ts_and_rust_symbols() {
        let ts = "import { x } from './x';\n\nexport async function buildAuthToken(userId: string) {\n  return userId + ':ok';\n}\n\nexport class SessionManager {\n  clear() {}\n}\n";
        let chunks = chunk_source("src/auth.ts", ts);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[0].kind, "header");
        assert_eq!(chunks[1].symbol, "buildAuthToken");
        assert_eq!(chunks[1].kind, "function");
        assert_eq!(chunks[2].symbol, "SessionManager");
        assert_eq!(chunks[2].kind, "class");

        let rs = "pub struct Indexer {}\n\nimpl Indexer {\n    pub fn run(&self) {}\n}\n";
        let rs_chunks = chunk_source("src/lib.rs", rs);
        assert!(rs_chunks
            .iter()
            .any(|c| c.symbol == "Indexer" && c.kind == "struct"));
        assert!(rs_chunks
            .iter()
            .any(|c| c.symbol == "Indexer" && c.kind == "impl"));
        assert!(rs_chunks
            .iter()
            .any(|c| c.symbol == "run" && c.kind == "function"));
    }

    #[test]
    fn incremental_sync_and_bm25_search() {
        let dir = TestDir::new("incremental_sync");
        let root = dir.path();
        let src_dir = root.join("src");
        fs::create_dir_all(&src_dir).unwrap();
        fs::write(
            src_dir.join("auth.ts"),
            "export function verifyJwtToken(token: string) {\n  return token.startsWith('jwt_');\n}\n",
        )
        .unwrap();
        fs::write(
            src_dir.join("math.ts"),
            "export function addNumbers(a: number, b: number) {\n  return a + b;\n}\n",
        )
        .unwrap();

        let db_path = root.join("index.db");
        let cwd = root.to_string_lossy().to_string();

        let first = sync_index_at(&cwd, &db_path, false).unwrap();
        assert_eq!(first.file_count, 2);
        assert_eq!(first.indexed_files, 2);

        // Second sync without changes should index 0 files.
        let second = sync_index_at(&cwd, &db_path, false).unwrap();
        assert_eq!(second.file_count, 2);
        assert_eq!(second.indexed_files, 0);

        // Search with camelCase / natural language query
        let hits = search_index_at(&cwd, &db_path, "verify jwt token", 5).unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].symbol, "verifyJwtToken");
        assert_eq!(hits[0].relative, "src/auth.ts");

        // Remove file and re-sync
        fs::remove_file(src_dir.join("math.ts")).unwrap();
        let third = sync_index_at(&cwd, &db_path, false).unwrap();
        assert_eq!(third.file_count, 1);
        assert_eq!(third.removed_files, 1);
    }
}
