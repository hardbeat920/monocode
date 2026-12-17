use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::fs::{
    expand_home, git_blob, git_checked, git_cmd_for_args, git_is_work_tree, resolve_repo_path,
    GitFileDiff, MAX_TEXT_FILE_BYTES,
};
use crate::worktrees::path_contains_symlink;

const MAX_CONFLICT_PREVIEW_BYTES: usize = 16 * 1024;
const MAX_CHECK_OUTPUT_BYTES: usize = 32 * 1024;
const CHECK_TIMEOUT: Duration = Duration::from_secs(90);

static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempFileGuard {
    path: PathBuf,
}

impl TempFileGuard {
    fn new(prefix: &str) -> Self {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("{prefix}-{pid}-{seq}"));
        let _ = std::fs::remove_file(&path);
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceCandidateFile {
    pub relative: String,
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    pub binary: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceCandidateSummary {
    pub base_sha: String,
    pub files: Vec<RaceCandidateFile>,
    pub total_additions: i64,
    pub total_deletions: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceMergeOverride {
    pub relative: String,
    pub worktree_cwd: String,
    pub label: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RaceApplyMode {
    WorkingTree,
    Stage,
    Commit,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceMergeInput {
    pub race_id: String,
    pub base_cwd: String,
    pub base_sha: String,
    pub winner_worktree_cwd: String,
    pub winner_label: String,
    #[serde(default)]
    pub overrides: Vec<RaceMergeOverride>,
    pub mode: RaceApplyMode,
    pub commit_message: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceMergeConflict {
    pub relative: String,
    pub kind: String,
    pub source_label: String,
    pub conflict_count: usize,
    pub ours_preview: String,
    pub base_preview: String,
    pub theirs_preview: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceMergePreview {
    pub clean_files: Vec<String>,
    pub conflicted_files: Vec<RaceMergeConflict>,
    pub unchanged_count: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceMergeApplyResult {
    pub applied_files: Vec<String>,
    pub conflicted_files: Vec<RaceMergeConflict>,
    pub unchanged_count: usize,
    pub rollback_ref: String,
    pub staged_or_committed: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RaceCheckResult {
    pub exit_code: i32,
    pub passed: bool,
    pub duration_ms: u64,
    pub output: String,
    pub timed_out: bool,
}

enum PlannedFileOp {
    Write { relative: String, bytes: Vec<u8> },
    Delete { relative: String },
    WriteConflict { relative: String, bytes: Vec<u8> },
}

struct ComputedMergePlan {
    base_root: PathBuf,
    ours_tree: String,
    clean_files: Vec<String>,
    conflicted_files: Vec<RaceMergeConflict>,
    unchanged_count: usize,
    ops: Vec<PlannedFileOp>,
}

fn git_bytes_with_env(
    root: &Path,
    args: &[&str],
    extra_env: &[(&str, &OsStr)],
) -> Result<Vec<u8>, String> {
    let mut cmd = git_cmd_for_args(args);
    cmd.arg("--no-pager")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let output = cmd.output().map_err(|e| e.to_string())?;
    if output.status.success() {
        return Ok(output.stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        return Err(stderr);
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !stdout.is_empty() {
        return Err(stdout);
    }
    Err(format!("git {} failed", args.join(" ")))
}

fn git_text_with_env(
    root: &Path,
    args: &[&str],
    extra_env: &[(&str, &OsStr)],
) -> Result<String, String> {
    let bytes = git_bytes_with_env(root, args, extra_env)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn git_text(root: &Path, args: &[&str]) -> Result<String, String> {
    git_text_with_env(root, args, &[])
}

fn snapshot_working_tree(root: &Path) -> Result<String, String> {
    let idx = TempFileGuard::new("pulsecode-race-idx");
    let env = [("GIT_INDEX_FILE", idx.path().as_os_str())];
    git_bytes_with_env(root, &["--literal-pathspecs", "add", "-A"], &env)?;
    let tree = git_text_with_env(root, &["write-tree"], &env)?;
    Ok(tree.trim().to_string())
}

fn resolve_base_sha(root: &Path, requested: &str) -> Result<String, String> {
    let candidate = requested.trim();
    if !candidate.is_empty() {
        let spec = format!("{candidate}^{{commit}}");
        if let Ok(sha) = git_text(root, &["rev-parse", "--verify", "-q", &spec]) {
            let trimmed = sha.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_string());
            }
        }
    }
    let head = git_text(root, &["rev-parse", "--verify", "HEAD"])?;
    Ok(head.trim().to_string())
}

fn tree_entry_oid(root: &Path, tree_or_commit: &str, relative: &str) -> Option<String> {
    let spec = format!("{tree_or_commit}:{relative}");
    git_text(root, &["rev-parse", "--verify", "-q", &spec])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn read_disk_file_safe(root: &Path, relative: &str) -> Result<Option<Vec<u8>>, String> {
    let safe_rel = resolve_repo_path(root, relative)?;
    if path_contains_symlink(root, &safe_rel) {
        return Err(format!(
            "Cannot access {safe_rel}: path contains a symbolic link"
        ));
    }
    let abs = root.join(&safe_rel);
    if !abs.exists() {
        return Ok(None);
    }
    if !abs.is_file() {
        return Err(format!(
            "Cannot merge {safe_rel}: path is not a regular file"
        ));
    }
    std::fs::read(&abs).map(Some).map_err(|e| e.to_string())
}

fn write_disk_file_safe(root: &Path, relative: &str, bytes: &[u8]) -> Result<(), String> {
    let safe_rel = resolve_repo_path(root, relative)?;
    if path_contains_symlink(root, &safe_rel) {
        return Err(format!(
            "Cannot write {safe_rel}: path contains a symbolic link"
        ));
    }
    let abs = root.join(&safe_rel);
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&abs, bytes).map_err(|e| e.to_string())
}

fn delete_disk_file_safe(root: &Path, relative: &str) -> Result<(), String> {
    let safe_rel = resolve_repo_path(root, relative)?;
    if path_contains_symlink(root, &safe_rel) {
        return Err(format!(
            "Cannot remove {safe_rel}: path contains a symbolic link"
        ));
    }
    let abs = root.join(&safe_rel);
    if abs.is_file() {
        std::fs::remove_file(&abs).map_err(|e| e.to_string())?;
    } else if abs.exists() {
        return Err(format!(
            "Cannot remove {safe_rel}: target exists and is not a regular file"
        ));
    }
    Ok(())
}

fn sanitize_race_ref(race_id: &str) -> Result<String, String> {
    let safe: String = race_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if safe.is_empty() {
        return Err("Invalid race identifier".into());
    }
    Ok(format!("refs/pulsecode/race-rollback/{safe}"))
}

fn preview_text(bytes: Option<&[u8]>) -> String {
    let Some(raw) = bytes else {
        return String::new();
    };
    if raw.contains(&0) {
        return "[binary file]".into();
    }
    let slice = if raw.len() > MAX_CONFLICT_PREVIEW_BYTES {
        &raw[..MAX_CONFLICT_PREVIEW_BYTES]
    } else {
        raw
    };
    let mut text = String::from_utf8_lossy(slice).into_owned();
    if raw.len() > MAX_CONFLICT_PREVIEW_BYTES {
        text.push_str("\n…[truncated]");
    }
    text
}

fn uses_crlf(bytes: &[u8]) -> bool {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'\n' {
            if i > 0 && bytes[i - 1] == b'\r' {
                crlf += 1;
            } else {
                lf += 1;
            }
        }
    }
    crlf > lf
}

fn match_line_endings<'a>(sample: &[u8], input: &'a [u8]) -> Cow<'a, [u8]> {
    let want_crlf = uses_crlf(sample);
    let has_crlf = uses_crlf(input);
    if want_crlf == has_crlf {
        return Cow::Borrowed(input);
    }
    let mut out = Vec::with_capacity(input.len() + 64);
    if want_crlf {
        for (i, &b) in input.iter().enumerate() {
            if b == b'\n' && (i == 0 || input[i - 1] != b'\r') {
                out.push(b'\r');
            }
            out.push(b);
        }
    } else {
        for (i, &b) in input.iter().enumerate() {
            if b == b'\r' && input.get(i + 1) == Some(&b'\n') {
                continue;
            }
            out.push(b);
        }
    }
    Cow::Owned(out)
}

fn run_merge_file_diff3(
    root: &Path,
    ours: &[u8],
    base: &[u8],
    theirs: &[u8],
    theirs_label: &str,
) -> Result<(Vec<u8>, usize), String> {
    let f_ours = TempFileGuard::new("pulsecode-merge-ours");
    let f_base = TempFileGuard::new("pulsecode-merge-base");
    let f_theirs = TempFileGuard::new("pulsecode-merge-theirs");

    let base_norm = match_line_endings(ours, base);
    let theirs_norm = match_line_endings(ours, theirs);

    std::fs::write(f_ours.path(), ours).map_err(|e| e.to_string())?;
    std::fs::write(f_base.path(), base_norm.as_ref()).map_err(|e| e.to_string())?;
    std::fs::write(f_theirs.path(), theirs_norm.as_ref()).map_err(|e| e.to_string())?;

    let mut cmd = git_cmd_for_args(&["merge-file"]);
    let output = cmd
        .arg("--no-pager")
        .arg("-C")
        .arg(root)
        .args([
            "merge-file",
            "-p",
            "--diff3",
            "-L",
            "Current Workspace",
            "-L",
            "Race Base",
            "-L",
            theirs_label,
        ])
        .arg(f_ours.path())
        .arg(f_base.path())
        .arg(f_theirs.path())
        .output()
        .map_err(|e| e.to_string())?;

    let code = output.status.code().unwrap_or(-1);
    if !(0..=127).contains(&code) {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git merge-file failed with exit code {code}")
        } else {
            stderr
        });
    }
    Ok((output.stdout, code as usize))
}

fn parse_diff_summary(
    root: &Path,
    base_sha: &str,
    target_tree: &str,
) -> Result<Vec<RaceCandidateFile>, String> {
    let status_bytes = git_bytes_with_env(
        root,
        &[
            "--literal-pathspecs",
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            base_sha,
            target_tree,
        ],
        &[],
    )?;
    let numstat_bytes = git_bytes_with_env(
        root,
        &[
            "--literal-pathspecs",
            "diff",
            "--numstat",
            "--no-renames",
            "-z",
            base_sha,
            target_tree,
        ],
        &[],
    )?;

    let mut status_map: BTreeMap<String, String> = BTreeMap::new();
    let status_parts: Vec<&[u8]> = status_bytes
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .collect();
    let mut i = 0;
    while i + 1 < status_parts.len() {
        let code = String::from_utf8_lossy(status_parts[i]).trim().to_string();
        let path = String::from_utf8_lossy(status_parts[i + 1]).into_owned();
        let normalized_status = match code.chars().next().unwrap_or('M') {
            'A' => "added",
            'D' => "deleted",
            _ => "modified",
        }
        .to_string();
        status_map.insert(path, normalized_status);
        i += 2;
    }

    let mut files = Vec::new();
    for entry in numstat_bytes.split(|b| *b == 0).filter(|p| !p.is_empty()) {
        let line = String::from_utf8_lossy(entry);
        let mut cols = line.splitn(3, '\t');
        let Some(adds_raw) = cols.next() else {
            continue;
        };
        let Some(dels_raw) = cols.next() else {
            continue;
        };
        let Some(path) = cols.next() else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        let binary = adds_raw == "-" || dels_raw == "-";
        let additions = if binary {
            0
        } else {
            adds_raw.parse::<i64>().unwrap_or(0)
        };
        let deletions = if binary {
            0
        } else {
            dels_raw.parse::<i64>().unwrap_or(0)
        };
        let status = status_map
            .get(path)
            .cloned()
            .unwrap_or_else(|| "modified".to_string());
        files.push(RaceCandidateFile {
            relative: path.to_string(),
            status,
            additions,
            deletions,
            binary,
        });
    }
    Ok(files)
}

fn race_candidate_summary_for(
    base_cwd: &Path,
    worktree_cwd: &Path,
    base_sha: &str,
) -> Result<RaceCandidateSummary, String> {
    if !git_is_work_tree(worktree_cwd) {
        return Err("Candidate worktree is not a git repository".into());
    }
    let resolved_base = resolve_base_sha(base_cwd, base_sha)?;
    let target_tree = snapshot_working_tree(worktree_cwd)?;
    let files = parse_diff_summary(worktree_cwd, &resolved_base, &target_tree)?;
    let total_additions = files.iter().map(|f| f.additions).sum();
    let total_deletions = files.iter().map(|f| f.deletions).sum();
    Ok(RaceCandidateSummary {
        base_sha: resolved_base,
        files,
        total_additions,
        total_deletions,
    })
}

fn race_candidate_file_diff_for(
    worktree_cwd: &Path,
    base_sha: &str,
    relative: &str,
) -> Result<GitFileDiff, String> {
    if !git_is_work_tree(worktree_cwd) {
        return Err("Candidate worktree is not a git repository".into());
    }
    let safe_rel = resolve_repo_path(worktree_cwd, relative)?;
    let resolved_base = resolve_base_sha(worktree_cwd, base_sha)?;
    let orig = git_blob(worktree_cwd, &format!("{resolved_base}:{safe_rel}"));
    let current = read_disk_file_safe(worktree_cwd, &safe_rel)?;

    let had_original = orig.is_some();
    let had_current = current.is_some();
    let orig_bytes = orig.unwrap_or_default();
    let curr_bytes = current.unwrap_or_default();
    let binary = orig_bytes.contains(&0) || curr_bytes.contains(&0);
    let too_large = orig_bytes.len() as u64 > MAX_TEXT_FILE_BYTES
        || curr_bytes.len() as u64 > MAX_TEXT_FILE_BYTES;
    let status = if !had_original && had_current {
        "added"
    } else if had_original && !had_current {
        "deleted"
    } else {
        "modified"
    }
    .to_string();

    let (original_text, current_text) = if binary || too_large {
        (String::new(), String::new())
    } else {
        (
            String::from_utf8_lossy(&orig_bytes).into_owned(),
            String::from_utf8_lossy(&curr_bytes).into_owned(),
        )
    };

    Ok(GitFileDiff {
        path: worktree_cwd.join(&safe_rel).to_string_lossy().into_owned(),
        relative: safe_rel,
        status,
        original: original_text,
        current: current_text,
        binary,
        too_large,
    })
}

fn compute_merge_plan(input: &RaceMergeInput) -> Result<ComputedMergePlan, String> {
    let base_root = expand_home(&input.base_cwd);
    let winner_root = expand_home(&input.winner_worktree_cwd);
    if !git_is_work_tree(&base_root) {
        return Err("Base workspace is not a git repository".into());
    }
    if !git_is_work_tree(&winner_root) {
        return Err("Winning worktree is not a git repository".into());
    }
    let base_unmerged = git_text(&base_root, &["ls-files", "--unmerged"])?;
    if !base_unmerged.trim().is_empty() {
        return Err(
            "Base workspace already has unresolved merge conflicts. Resolve them first.".into(),
        );
    }

    let resolved_base = resolve_base_sha(&base_root, &input.base_sha)?;
    let ours_tree = snapshot_working_tree(&base_root)?;
    let winner_tree = snapshot_working_tree(&winner_root)?;

    let mut source_trees: HashMap<PathBuf, String> = HashMap::new();
    let winner_canon = winner_root
        .canonicalize()
        .unwrap_or_else(|_| winner_root.clone());
    source_trees.insert(winner_canon.clone(), winner_tree.clone());

    // Build path -> (source_root, source_tree, source_label)
    let mut target_paths: BTreeMap<String, (PathBuf, String, String)> = BTreeMap::new();
    let winner_diff_bytes = git_bytes_with_env(
        &winner_root,
        &[
            "--literal-pathspecs",
            "diff",
            "--name-only",
            "--no-renames",
            "-z",
            &resolved_base,
            &winner_tree,
        ],
        &[],
    )?;
    for path_bytes in winner_diff_bytes
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
    {
        let rel = resolve_repo_path(&base_root, &String::from_utf8_lossy(path_bytes))?;
        target_paths.insert(
            rel,
            (
                winner_root.clone(),
                winner_tree.clone(),
                input.winner_label.clone(),
            ),
        );
    }

    for ovr in &input.overrides {
        let rel = resolve_repo_path(&base_root, &ovr.relative)?;
        let ovr_root = expand_home(&ovr.worktree_cwd);
        if !git_is_work_tree(&ovr_root) {
            return Err(format!("Override worktree for {rel} is not valid"));
        }
        let ovr_canon = ovr_root.canonicalize().unwrap_or_else(|_| ovr_root.clone());
        let ovr_tree = if let Some(existing) = source_trees.get(&ovr_canon) {
            existing.clone()
        } else {
            let tree = snapshot_working_tree(&ovr_root)?;
            source_trees.insert(ovr_canon, tree.clone());
            tree
        };
        target_paths.insert(rel, (ovr_root, ovr_tree, ovr.label.clone()));
    }

    let mut clean_files = Vec::new();
    let mut conflicted_files = Vec::new();
    let mut unchanged_count = 0usize;
    let mut ops = Vec::new();

    for (relative, (source_root, source_tree, source_label)) in target_paths {
        if path_contains_symlink(&base_root, &relative)
            || path_contains_symlink(&source_root, &relative)
        {
            return Err(format!(
                "Cannot merge {relative}: path contains a symbolic link"
            ));
        }

        let base_oid = tree_entry_oid(&base_root, &resolved_base, &relative);
        let ours_oid = tree_entry_oid(&base_root, &ours_tree, &relative);
        let theirs_oid = tree_entry_oid(&source_root, &source_tree, &relative);

        if ours_oid == theirs_oid {
            unchanged_count += 1;
            continue;
        }
        if theirs_oid == base_oid {
            unchanged_count += 1;
            continue;
        }

        if ours_oid == base_oid {
            // Untouched in base workspace since race started -> fast clean write or delete.
            if theirs_oid.is_some() {
                let bytes = match read_disk_file_safe(&source_root, &relative)? {
                    Some(disk_bytes) => disk_bytes,
                    None => git_blob(&source_root, &format!("{source_tree}:{relative}"))
                        .ok_or_else(|| format!("Missing candidate content for {relative}"))?,
                };
                clean_files.push(relative.clone());
                ops.push(PlannedFileOp::Write { relative, bytes });
            } else {
                clean_files.push(relative.clone());
                ops.push(PlannedFileOp::Delete { relative });
            }
            continue;
        }

        // Both base workspace and candidate modified/added/deleted this file since base_sha.
        let base_bytes = base_oid
            .as_ref()
            .and_then(|_| git_blob(&base_root, &format!("{resolved_base}:{relative}")));
        let ours_bytes = read_disk_file_safe(&base_root, &relative)?;
        let theirs_bytes = if theirs_oid.is_some() {
            match read_disk_file_safe(&source_root, &relative)? {
                Some(b) => Some(b),
                None => git_blob(&source_root, &format!("{source_tree}:{relative}")),
            }
        } else {
            None
        };

        match (ours_bytes, theirs_bytes) {
            (Some(ours), Some(theirs)) => {
                let base = base_bytes.unwrap_or_default();
                let is_binary = base.contains(&0)
                    || ours.contains(&0)
                    || theirs.contains(&0)
                    || base.len() as u64 > MAX_TEXT_FILE_BYTES
                    || ours.len() as u64 > MAX_TEXT_FILE_BYTES
                    || theirs.len() as u64 > MAX_TEXT_FILE_BYTES;
                if is_binary {
                    conflicted_files.push(RaceMergeConflict {
                        relative: relative.clone(),
                        kind: "binary".into(),
                        source_label,
                        conflict_count: 1,
                        ours_preview: preview_text(Some(&ours)),
                        base_preview: preview_text(Some(&base)),
                        theirs_preview: preview_text(Some(&theirs)),
                    });
                    continue;
                }

                let (merged, conflict_count) =
                    run_merge_file_diff3(&base_root, &ours, &base, &theirs, &source_label)?;
                if conflict_count == 0 {
                    clean_files.push(relative.clone());
                    ops.push(PlannedFileOp::Write {
                        relative,
                        bytes: merged,
                    });
                } else {
                    conflicted_files.push(RaceMergeConflict {
                        relative: relative.clone(),
                        kind: "content".into(),
                        source_label,
                        conflict_count,
                        ours_preview: preview_text(Some(&ours)),
                        base_preview: preview_text(Some(&base)),
                        theirs_preview: preview_text(Some(&theirs)),
                    });
                    ops.push(PlannedFileOp::WriteConflict {
                        relative,
                        bytes: merged,
                    });
                }
            }
            (ours_opt, theirs_opt) => {
                // Delete vs modify conflict: keep disk as-is and let AI Resolver / user decide cleanly.
                conflicted_files.push(RaceMergeConflict {
                    relative: relative.clone(),
                    kind: "delete_modify".into(),
                    source_label,
                    conflict_count: 1,
                    ours_preview: preview_text(ours_opt.as_deref()),
                    base_preview: preview_text(base_bytes.as_deref()),
                    theirs_preview: preview_text(theirs_opt.as_deref()),
                });
            }
        }
    }

    Ok(ComputedMergePlan {
        base_root,
        ours_tree,
        clean_files,
        conflicted_files,
        unchanged_count,
        ops,
    })
}

fn create_rollback_ref(root: &Path, race_id: &str, worktree_tree: &str) -> Result<String, String> {
    let ref_name = sanitize_race_ref(race_id)?;
    let head_sha = git_text(root, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_string();
    let index_tree = git_text(root, &["write-tree"])?.trim().to_string();
    let message = format!(
        "pulsecode-race-rollback-v1\nhead:{head_sha}\nindex:{index_tree}\nworktree:{worktree_tree}"
    );
    let commit_sha = git_text(
        root,
        &[
            "commit-tree",
            worktree_tree,
            "-p",
            &head_sha,
            "-m",
            &message,
        ],
    )?
    .trim()
    .to_string();
    git_checked(root, &["update-ref", &ref_name, &commit_sha])?;
    Ok(ref_name)
}

fn apply_merge_for(input: &RaceMergeInput) -> Result<RaceMergeApplyResult, String> {
    let plan = compute_merge_plan(input)?;
    let rollback_ref = create_rollback_ref(&plan.base_root, &input.race_id, &plan.ours_tree)?;

    let mut applied_files = Vec::new();
    let mut touched_for_git = Vec::new();

    for op in plan.ops {
        match op {
            PlannedFileOp::Write { relative, bytes } => {
                write_disk_file_safe(&plan.base_root, &relative, &bytes)?;
                applied_files.push(relative.clone());
                touched_for_git.push(relative);
            }
            PlannedFileOp::Delete { relative } => {
                delete_disk_file_safe(&plan.base_root, &relative)?;
                applied_files.push(relative.clone());
                touched_for_git.push(relative);
            }
            PlannedFileOp::WriteConflict { relative, bytes } => {
                write_disk_file_safe(&plan.base_root, &relative, &bytes)?;
                touched_for_git.push(relative);
            }
        }
    }

    let mut staged_or_committed = false;
    if plan.conflicted_files.is_empty() && !applied_files.is_empty() {
        match input.mode {
            RaceApplyMode::WorkingTree => {}
            RaceApplyMode::Stage => {
                let mut args: Vec<&str> = vec!["--literal-pathspecs", "add", "-A", "--"];
                for path in &touched_for_git {
                    args.push(path);
                }
                git_checked(&plan.base_root, &args)?;
                staged_or_committed = true;
            }
            RaceApplyMode::Commit => {
                let mut add_args: Vec<&str> = vec!["--literal-pathspecs", "add", "-A", "--"];
                for path in &touched_for_git {
                    add_args.push(path);
                }
                git_checked(&plan.base_root, &add_args)?;
                let message = input
                    .commit_message
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Apply winning race implementation");
                let mut commit_args: Vec<&str> = vec!["commit", "-m", message, "--"];
                for path in &touched_for_git {
                    commit_args.push(path);
                }
                git_checked(&plan.base_root, &commit_args)?;
                staged_or_committed = true;
            }
        }
    }

    Ok(RaceMergeApplyResult {
        applied_files,
        conflicted_files: plan.conflicted_files,
        unchanged_count: plan.unchanged_count,
        rollback_ref,
        staged_or_committed,
    })
}

fn rollback_for(base_cwd: &Path, race_id: &str) -> Result<(), String> {
    if !git_is_work_tree(base_cwd) {
        return Err("Base workspace is not a git repository".into());
    }
    let ref_name = sanitize_race_ref(race_id)?;
    let msg = git_text(base_cwd, &["log", "-1", "--format=%B", &ref_name])
        .map_err(|_| "No rollback snapshot found for this race".to_string())?;

    let mut saved_head = None;
    let mut saved_index = None;
    let mut saved_worktree = None;
    for line in msg.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix("head:") {
            saved_head = Some(val.to_string());
        } else if let Some(val) = trimmed.strip_prefix("index:") {
            saved_index = Some(val.to_string());
        } else if let Some(val) = trimmed.strip_prefix("worktree:") {
            saved_worktree = Some(val.to_string());
        }
    }

    let head_sha = saved_head.ok_or("Rollback snapshot is missing head metadata")?;
    let index_tree = saved_index.ok_or("Rollback snapshot is missing index metadata")?;
    let worktree_tree = saved_worktree.ok_or("Rollback snapshot is missing worktree metadata")?;

    let current_tree = snapshot_working_tree(base_cwd)?;
    let diff_bytes = git_bytes_with_env(
        base_cwd,
        &[
            "--literal-pathspecs",
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            &current_tree,
            &worktree_tree,
        ],
        &[],
    )?;
    let parts: Vec<&[u8]> = diff_bytes
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .collect();
    let mut i = 0;
    while i + 1 < parts.len() {
        let code = String::from_utf8_lossy(parts[i]).trim().to_string();
        let raw_path = String::from_utf8_lossy(parts[i + 1]).into_owned();
        let rel = resolve_repo_path(base_cwd, &raw_path)?;
        if code.starts_with('D') {
            delete_disk_file_safe(base_cwd, &rel)?;
        } else {
            let bytes = git_blob(base_cwd, &format!("{worktree_tree}:{rel}"))
                .ok_or_else(|| format!("Missing rollback object for {rel}"))?;
            write_disk_file_safe(base_cwd, &rel, &bytes)?;
        }
        i += 2;
    }

    git_checked(base_cwd, &["reset", "--mixed", &head_sha])?;
    git_checked(base_cwd, &["read-tree", &index_tree])?;
    git_checked(base_cwd, &["update-ref", "-d", &ref_name])?;
    Ok(())
}

fn forget_rollback_for(base_cwd: &Path, race_id: &str) -> Result<(), String> {
    if !git_is_work_tree(base_cwd) {
        return Ok(());
    }
    let ref_name = sanitize_race_ref(race_id)?;
    if git_text(base_cwd, &["rev-parse", "--verify", "-q", &ref_name]).is_ok() {
        let _ = git_checked(base_cwd, &["update-ref", "-d", &ref_name]);
    }
    Ok(())
}

fn run_check_for(cwd: &Path, command: &str) -> Result<RaceCheckResult, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Verification command cannot be empty".into());
    }
    if !cwd.is_dir() {
        return Err("Target worktree directory does not exist".into());
    }

    #[cfg(windows)]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", trimmed]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = std::process::Command::new("sh");
        c.args(["-c", trimmed]);
        c
    };

    crate::hide_window_console(&mut cmd);
    crate::harness::apply_gui_env(&mut cmd);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let started = Instant::now();
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();

    let out_handle = std::thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stdout {
            let mut tmp = [0u8; 4096];
            while buf.len() < MAX_CHECK_OUTPUT_BYTES {
                match r.read(&mut tmp) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                }
            }
        }
        buf
    });
    let err_handle = std::thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr {
            let mut tmp = [0u8; 4096];
            while buf.len() < MAX_CHECK_OUTPUT_BYTES {
                match r.read(&mut tmp) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => buf.extend_from_slice(&tmp[..n]),
                }
            }
        }
        buf
    });

    let mut timed_out = false;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None => {
                if started.elapsed() >= CHECK_TIMEOUT {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().map_err(|e| e.to_string())?;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    };

    let mut combined = out_handle.join().unwrap_or_default();
    let err_bytes = err_handle.join().unwrap_or_default();
    if !err_bytes.is_empty() {
        if !combined.is_empty() && !combined.ends_with(b"\n") {
            combined.push(b'\n');
        }
        combined.extend_from_slice(&err_bytes);
    }
    if combined.len() > MAX_CHECK_OUTPUT_BYTES {
        combined.truncate(MAX_CHECK_OUTPUT_BYTES);
    }
    let output = String::from_utf8_lossy(&combined).into_owned();
    let exit_code = if timed_out {
        124
    } else {
        status.code().unwrap_or(1)
    };
    Ok(RaceCheckResult {
        exit_code,
        passed: !timed_out && exit_code == 0,
        duration_ms: started.elapsed().as_millis() as u64,
        output,
        timed_out,
    })
}

#[tauri::command]
pub async fn git_race_candidate_summary(
    base_cwd: String,
    worktree_cwd: String,
    base_sha: String,
) -> Result<RaceCandidateSummary, String> {
    crate::background_work::read(move || {
        race_candidate_summary_for(
            &expand_home(&base_cwd),
            &expand_home(&worktree_cwd),
            &base_sha,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_candidate_file_diff(
    worktree_cwd: String,
    base_sha: String,
    relative: String,
) -> Result<GitFileDiff, String> {
    crate::background_work::read(move || {
        race_candidate_file_diff_for(&expand_home(&worktree_cwd), &base_sha, &relative)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_preview_merge(input: RaceMergeInput) -> Result<RaceMergePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plan = compute_merge_plan(&input)?;
        Ok(RaceMergePreview {
            clean_files: plan.clean_files,
            conflicted_files: plan.conflicted_files,
            unchanged_count: plan.unchanged_count,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_apply_merge(input: RaceMergeInput) -> Result<RaceMergeApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || apply_merge_for(&input))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_rollback(base_cwd: String, race_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || rollback_for(&expand_home(&base_cwd), &race_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_forget_rollback(base_cwd: String, race_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        forget_rollback_for(&expand_home(&base_cwd), &race_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_race_run_check(cwd: String, command: String) -> Result<RaceCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_check_for(&expand_home(&cwd), &command))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    struct TempRepo {
        dir: PathBuf,
    }

    impl TempRepo {
        fn new(name: &str) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "pulsecode-race-test-{name}-{}-{seq}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            git_test(&dir, &["init"]);
            git_test(&dir, &["config", "user.name", "Test User"]);
            git_test(&dir, &["config", "user.email", "test@example.com"]);
            Self { dir }
        }
    }

    impl Drop for TempRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn git_test(root: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .output()
            .expect("git command");
        assert!(
            out.status.success(),
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    #[test]
    fn race_summary_includes_committed_and_uncommitted_changes() {
        let repo = TempRepo::new("summary");
        let base_file = repo.dir.join("app.ts");
        std::fs::write(&base_file, "export const v = 1;\n").unwrap();
        git_test(&repo.dir, &["add", "app.ts"]);
        git_test(&repo.dir, &["commit", "-m", "init"]);
        let base_sha = git_test(&repo.dir, &["rev-parse", "HEAD"]);

        let wt = TempRepo::new("summary-wt");
        let _ = std::fs::remove_dir_all(&wt.dir);
        git_test(
            &repo.dir,
            &[
                "worktree",
                "add",
                "-b",
                "race/1",
                wt.dir.to_str().unwrap(),
                "HEAD",
            ],
        );

        // Agent makes a commit AND leaves an untracked file in candidate worktree.
        std::fs::write(
            wt.dir.join("app.ts"),
            "export const v = 2;\nexport const u = 3;\n",
        )
        .unwrap();
        git_test(&wt.dir, &["add", "app.ts"]);
        git_test(&wt.dir, &["commit", "-m", "candidate commit"]);
        std::fs::write(wt.dir.join("notes.ts"), "export const n = 1;\n").unwrap();

        let summary = race_candidate_summary_for(&repo.dir, &wt.dir, &base_sha).unwrap();
        assert_eq!(summary.base_sha, base_sha);
        assert_eq!(summary.files.len(), 2);
        assert!(summary
            .files
            .iter()
            .any(|f| f.relative == "app.ts" && f.status == "modified"));
        assert!(summary
            .files
            .iter()
            .any(|f| f.relative == "notes.ts" && f.status == "added"));

        git_test(
            &repo.dir,
            &["worktree", "remove", "--force", wt.dir.to_str().unwrap()],
        );
    }

    #[test]
    fn race_apply_clean_preserves_unrelated_dirty_and_supports_modes() {
        let repo = TempRepo::new("clean-apply");
        std::fs::write(repo.dir.join("a.ts"), "export const a = 1;\n").unwrap();
        std::fs::write(repo.dir.join("b.ts"), "export const b = 1;\n").unwrap();
        git_test(&repo.dir, &["add", "."]);
        git_test(&repo.dir, &["commit", "-m", "init"]);
        let base_sha = git_test(&repo.dir, &["rev-parse", "HEAD"]);

        let wt_dir = repo
            .dir
            .parent()
            .unwrap()
            .join(format!("wt-clean-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&wt_dir);
        git_test(
            &repo.dir,
            &[
                "worktree",
                "add",
                "-b",
                "race/clean",
                wt_dir.to_str().unwrap(),
                "HEAD",
            ],
        );

        std::fs::write(wt_dir.join("a.ts"), "export const a = 42;\n").unwrap();
        // Local unrelated dirty edit in base repo must stay intact.
        std::fs::write(repo.dir.join("b.ts"), "export const b = 99;\n").unwrap();

        let res = apply_merge_for(&RaceMergeInput {
            race_id: "r-clean".into(),
            base_cwd: repo.dir.to_string_lossy().into_owned(),
            base_sha: base_sha.clone(),
            winner_worktree_cwd: wt_dir.to_string_lossy().into_owned(),
            winner_label: "Claude".into(),
            overrides: Vec::new(),
            mode: RaceApplyMode::Stage,
            commit_message: None,
        })
        .unwrap();

        assert_eq!(res.applied_files, vec!["a.ts"]);
        assert!(res.conflicted_files.is_empty());
        assert!(res.staged_or_committed);
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("a.ts")).unwrap(),
            "export const a = 42;\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("b.ts")).unwrap(),
            "export const b = 99;\n"
        );
        let staged = git_test(&repo.dir, &["diff", "--cached", "--name-only"]);
        assert_eq!(staged.trim(), "a.ts");

        // Rollback restores a.ts while keeping b.ts dirty edit intact.
        rollback_for(&repo.dir, "r-clean").unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("a.ts")).unwrap(),
            "export const a = 1;\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("b.ts")).unwrap(),
            "export const b = 99;\n"
        );
        let staged_after = git_test(&repo.dir, &["diff", "--cached", "--name-only"]);
        assert!(staged_after.trim().is_empty());

        git_test(
            &repo.dir,
            &["worktree", "remove", "--force", wt_dir.to_str().unwrap()],
        );
    }

    #[test]
    fn race_apply_conflict_and_rollback_restores_commit_mode() {
        let repo = TempRepo::new("conflict");
        std::fs::write(repo.dir.join("shared.txt"), "line1\nvalue = base\nline3\n").unwrap();
        git_test(&repo.dir, &["add", "."]);
        git_test(&repo.dir, &["commit", "-m", "init"]);
        let base_sha = git_test(&repo.dir, &["rev-parse", "HEAD"]);

        let wt_dir = repo
            .dir
            .parent()
            .unwrap()
            .join(format!("wt-conflict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&wt_dir);
        git_test(
            &repo.dir,
            &[
                "worktree",
                "add",
                "-b",
                "race/conflict",
                wt_dir.to_str().unwrap(),
                "HEAD",
            ],
        );

        std::fs::write(repo.dir.join("shared.txt"), "line1\nvalue = ours\nline3\n").unwrap();
        std::fs::write(wt_dir.join("shared.txt"), "line1\nvalue = theirs\nline3\n").unwrap();

        let res = apply_merge_for(&RaceMergeInput {
            race_id: "r-conflict".into(),
            base_cwd: repo.dir.to_string_lossy().into_owned(),
            base_sha,
            winner_worktree_cwd: wt_dir.to_string_lossy().into_owned(),
            winner_label: "Codex".into(),
            overrides: Vec::new(),
            mode: RaceApplyMode::Commit,
            commit_message: Some("Should not commit on conflict".into()),
        })
        .unwrap();

        assert_eq!(res.conflicted_files.len(), 1);
        assert_eq!(res.conflicted_files[0].kind, "content");
        assert!(!res.staged_or_committed);
        let content = std::fs::read_to_string(repo.dir.join("shared.txt")).unwrap();
        assert!(content.contains("<<<<<<<"));
        assert!(content.contains("value = ours"));
        assert!(content.contains("value = theirs"));

        rollback_for(&repo.dir, "r-conflict").unwrap();
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("shared.txt")).unwrap(),
            "line1\nvalue = ours\nline3\n"
        );

        git_test(
            &repo.dir,
            &["worktree", "remove", "--force", wt_dir.to_str().unwrap()],
        );
    }

    #[test]
    fn race_apply_supports_multi_candidate_file_overrides() {
        let repo = TempRepo::new("override");
        std::fs::write(repo.dir.join("ui.ts"), "export const ui = 'old';\n").unwrap();
        std::fs::write(repo.dir.join("test.ts"), "export const t = 'old';\n").unwrap();
        git_test(&repo.dir, &["add", "."]);
        git_test(&repo.dir, &["commit", "-m", "init"]);
        let base_sha = git_test(&repo.dir, &["rev-parse", "HEAD"]);

        let wt_a = repo
            .dir
            .parent()
            .unwrap()
            .join(format!("wt-a-{}", std::process::id()));
        let wt_b = repo
            .dir
            .parent()
            .unwrap()
            .join(format!("wt-b-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&wt_a);
        let _ = std::fs::remove_dir_all(&wt_b);
        git_test(
            &repo.dir,
            &[
                "worktree",
                "add",
                "-b",
                "race/a",
                wt_a.to_str().unwrap(),
                "HEAD",
            ],
        );
        git_test(
            &repo.dir,
            &[
                "worktree",
                "add",
                "-b",
                "race/b",
                wt_b.to_str().unwrap(),
                "HEAD",
            ],
        );

        std::fs::write(wt_a.join("ui.ts"), "export const ui = 'winnerA';\n").unwrap();
        std::fs::write(wt_a.join("test.ts"), "export const t = 'fromA';\n").unwrap();
        std::fs::write(wt_b.join("test.ts"), "export const t = 'betterFromB';\n").unwrap();

        let res = apply_merge_for(&RaceMergeInput {
            race_id: "r-ovr".into(),
            base_cwd: repo.dir.to_string_lossy().into_owned(),
            base_sha,
            winner_worktree_cwd: wt_a.to_string_lossy().into_owned(),
            winner_label: "Claude".into(),
            overrides: vec![RaceMergeOverride {
                relative: "test.ts".into(),
                worktree_cwd: wt_b.to_string_lossy().into_owned(),
                label: "Codex".into(),
            }],
            mode: RaceApplyMode::WorkingTree,
            commit_message: None,
        })
        .unwrap();

        assert!(res.conflicted_files.is_empty());
        assert_eq!(res.applied_files, vec!["test.ts", "ui.ts"]);
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("ui.ts")).unwrap(),
            "export const ui = 'winnerA';\n"
        );
        assert_eq!(
            std::fs::read_to_string(repo.dir.join("test.ts")).unwrap(),
            "export const t = 'betterFromB';\n"
        );

        git_test(
            &repo.dir,
            &["worktree", "remove", "--force", wt_a.to_str().unwrap()],
        );
        git_test(
            &repo.dir,
            &["worktree", "remove", "--force", wt_b.to_str().unwrap()],
        );
    }
}
