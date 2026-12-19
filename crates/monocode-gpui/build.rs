use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

mod dependency_guard;

fn main() {
    for name in [
        "MONOCODE_NATIVE_VERSION",
        "MONOCODE_NATIVE_UPDATER_ENDPOINT",
        "MONOCODE_NATIVE_UPDATER_PUBKEY",
        "MONOCODE_NATIVE_UPDATER_CHANNEL",
        "MONOCODE_NATIVE_RELEASES_URL",
        "MONOCODE_NATIVE_RELEASE_NOTES",
        "MONOCODE_NATIVE_RELEASE_DATE",
        "MONOCODE_NATIVE_GIT_SHA",
        "MONOCODE_NATIVE_GIT_SHORT_SHA",
        "MONOCODE_NATIVE_REPO_ROOT",
        "MONOCODE_NATIVE_GIT_REMOTE",
        "MONOCODE_NATIVE_GIT_BRANCH",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let checkout_candidate = manifest_dir.join("../..");
    let checkout_root =
        strip_windows_verbatim(fs::canonicalize(&checkout_candidate).unwrap_or(checkout_candidate));
    let repo_root = non_empty_env("MONOCODE_NATIVE_REPO_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| checkout_root.clone());
    let checkout_git_dir = resolve_git_dir(&checkout_root);
    let repo_git_dir = resolve_git_dir(&repo_root);
    let git_source_root = if checkout_git_dir.is_some() {
        &checkout_root
    } else {
        &repo_root
    };
    let git_source_dir = checkout_git_dir.as_deref().or(repo_git_dir.as_deref());
    let base_version = env::var("CARGO_PKG_VERSION").unwrap();
    let version = non_empty_env("MONOCODE_NATIVE_VERSION").unwrap_or_else(|| {
        git_source_dir
            .and_then(|_| derive_fork_version(git_source_root, &base_version))
            .unwrap_or(base_version)
    });
    println!("cargo:rustc-env=MONOCODE_NATIVE_VERSION={version}");
    embed_git_metadata(
        git_source_root,
        git_source_dir,
        &repo_root,
        repo_git_dir.as_deref(),
    );
    embed_fork_release_notes(git_source_root, git_source_dir, &version);
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_windows_icon(&manifest_dir);
    }
    dependency_guard::check(&manifest_dir);
}

fn non_empty_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

fn resolve_git_dir(repo_root: &Path) -> Option<PathBuf> {
    let dot_git = repo_root.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    let text = fs::read_to_string(&dot_git).ok()?;
    let rel = text.trim().strip_prefix("gitdir:")?.trim();
    let path = PathBuf::from(rel);
    Some(if path.is_absolute() {
        path
    } else {
        repo_root.join(path)
    })
}

fn resolve_common_git_dir(git_dir: &Path) -> PathBuf {
    let commondir = git_dir.join("commondir");
    if let Ok(rel) = fs::read_to_string(&commondir) {
        let rel = rel.trim();
        if !rel.is_empty() {
            let path = PathBuf::from(rel);
            return if path.is_absolute() {
                path
            } else {
                git_dir.join(path)
            };
        }
    }
    git_dir.to_path_buf()
}

fn watch_git_head(git_dir: &Path) {
    let head = git_dir.join("HEAD");
    if head.is_file() {
        println!("cargo:rerun-if-changed={}", head.display());
        if let Ok(contents) = fs::read_to_string(&head)
            && let Some(ref_name) = contents.trim().strip_prefix("ref:")
        {
            let ref_path = git_dir.join(ref_name.trim());
            if ref_path.is_file() {
                println!("cargo:rerun-if-changed={}", ref_path.display());
            }
        }
    }
    let common_dir = resolve_common_git_dir(git_dir);
    let packed = common_dir.join("packed-refs");
    if packed.is_file() {
        println!("cargo:rerun-if-changed={}", packed.display());
    }
    let tags_dir = common_dir.join("refs/tags");
    if tags_dir.is_dir() {
        println!("cargo:rerun-if-changed={}", tags_dir.display());
    }
}

fn parse_fork_describe(described: &str, base_version: &str) -> Option<String> {
    let prefix = format!("fork-v{base_version}-");
    let tail = described.trim().strip_prefix(&prefix)?;
    let mut parts = tail.split('-');
    let fork_num = parts.next()?;
    let distance = parts.next()?;
    let sha_part = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if fork_num.is_empty()
        || !fork_num.bytes().all(|b| b.is_ascii_digit())
        || distance.is_empty()
        || !distance.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let hex = sha_part.strip_prefix('g')?;
    if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    if distance == "0" {
        Some(format!("{base_version}-fork.{fork_num}"))
    } else {
        Some(format!("{base_version}-fork.{fork_num}.dev"))
    }
}

fn strip_windows_verbatim(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(raw) = path.to_str() {
            if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{unc}"));
            }
            if let Some(local) = raw.strip_prefix(r"\\?\") {
                return PathBuf::from(local);
            }
        }
    }
    path
}

fn git_command(repo_root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(repo_root);
    cmd
}

fn derive_fork_version(repo_root: &Path, base_version: &str) -> Option<String> {
    if base_version.contains('-') {
        return None;
    }
    let pattern = format!("fork-v{base_version}-*");
    let output = git_command(repo_root)
        .args(["describe", "--tags", "--long", "--match", &pattern, "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let described = String::from_utf8_lossy(&output.stdout);
    parse_fork_describe(&described, base_version)
}

fn git_head_sha(repo_root: &Path) -> Option<String> {
    let output = git_command(repo_root)
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let sha = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if sha.len() >= 8 && sha.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(sha)
    } else {
        None
    }
}

fn git_head_date(repo_root: &Path) -> Option<String> {
    let output = git_command(repo_root)
        .args(["log", "-1", "--format=%cs", "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let date = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if date.len() == 10
        && date.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
    {
        Some(date)
    } else {
        None
    }
}

fn parse_fork_version_parts(version: &str) -> Option<(&str, &str, bool)> {
    let (base, tail) = version.trim().split_once("-fork.")?;
    if base.is_empty()
        || !base
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let (seq, dev) = match tail.strip_suffix(".dev") {
        Some(prefix) => (prefix, true),
        None => (tail, false),
    };
    if seq.is_empty() || !seq.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((base, seq, dev))
}

fn git_ref_exists(repo_root: &Path, git_ref: &str) -> bool {
    git_command(repo_root)
        .args([
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{git_ref}^{{commit}}"),
        ])
        .output()
        .is_ok_and(|out| out.status.success())
}

fn git_previous_fork_tag(repo_root: &Path, reference: &str, base: &str) -> Option<String> {
    let parent = format!("{reference}^");
    let output = git_command(repo_root)
        .args([
            "describe",
            "--tags",
            "--abbrev=0",
            "--match",
            "fork-v*",
            &parent,
        ])
        .output()
        .ok();
    if let Some(out) = output
        && out.status.success()
    {
        let tag = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        if !tag.is_empty() {
            return Some(tag);
        }
    }
    let base_tag = format!("v{base}");
    git_ref_exists(repo_root, &base_tag).then_some(base_tag)
}

fn git_commit_bullets(repo_root: &Path, range: &str, limit: usize) -> Vec<String> {
    let limit_arg = format!("-n{limit}");
    let output = match git_command(repo_root)
        .args(["log", "--no-merges", &limit_arg, "--format=%h\t%s", range])
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return Vec::new(),
    };
    let mut bullets = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((sha, subject)) = line.split_once('\t') else {
            continue;
        };
        let sha = sha.trim();
        let subject = subject.trim();
        if sha.is_empty()
            || subject.is_empty()
            || subject.starts_with("packaging: update Homebrew cask to ")
        {
            continue;
        }
        bullets.push(format!("- {subject} (`{sha}`)"));
    }
    bullets
}

fn embed_fork_release_notes(git_source_root: &Path, git_source_dir: Option<&Path>, version: &str) {
    let release_date = non_empty_env("MONOCODE_NATIVE_RELEASE_DATE")
        .or_else(|| git_source_dir.and_then(|_| git_head_date(git_source_root)))
        .unwrap_or_default();
    println!("cargo:rustc-env=MONOCODE_NATIVE_RELEASE_DATE={release_date}");

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut dev_notes = String::new();
    let mut release_notes = String::new();

    if let (Some(_), Some((base, seq, dev))) = (git_source_dir, parse_fork_version_parts(version)) {
        let current_tag = format!("fork-v{base}-{seq}");
        let has_current_tag = git_ref_exists(git_source_root, &current_tag);

        if dev && has_current_tag {
            let dev_bullets =
                git_commit_bullets(git_source_root, &format!("{current_tag}..HEAD"), 30);
            if !dev_bullets.is_empty() {
                dev_notes = format!(
                    "### Unreleased changes since `{current_tag}`\n\n{}",
                    dev_bullets.join("\n")
                );
            }
        }

        if non_empty_env("MONOCODE_NATIVE_RELEASE_NOTES").is_none() {
            let release_ref = if dev && has_current_tag {
                current_tag.as_str()
            } else {
                "HEAD"
            };
            let prev_tag = git_previous_fork_tag(git_source_root, release_ref, base);
            let range = match prev_tag.as_deref() {
                Some(prev) => format!("{prev}..{release_ref}"),
                None => release_ref.to_owned(),
            };
            let bullets = git_commit_bullets(git_source_root, &range, 40);
            if !bullets.is_empty() {
                let heading = match prev_tag.as_deref() {
                    Some(prev) => format!("### What's new since `{prev}`"),
                    None => format!("### What's new in `{base}-fork.{seq}`"),
                };
                release_notes = format!("{heading}\n\n{}", bullets.join("\n"));
            }
        }
    }

    fs::write(out_dir.join("fork_dev_notes.md"), dev_notes).unwrap();
    fs::write(out_dir.join("fork_release_notes.md"), release_notes).unwrap();
}

fn embed_git_metadata(
    git_source_root: &Path,
    git_source_dir: Option<&Path>,
    repo_root: &Path,
    repo_git_dir: Option<&Path>,
) {
    if let Some(dir) = git_source_dir {
        watch_git_head(dir);
    }
    if let Some(dir) = repo_git_dir
        && Some(dir) != git_source_dir
    {
        watch_git_head(dir);
    }
    let git_sha = non_empty_env("MONOCODE_NATIVE_GIT_SHA")
        .or_else(|| git_source_dir.and_then(|_| git_head_sha(git_source_root)))
        .unwrap_or_default();
    let git_short_sha = non_empty_env("MONOCODE_NATIVE_GIT_SHORT_SHA")
        .unwrap_or_else(|| git_sha.chars().take(8).collect());
    println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_SHA={git_sha}");
    println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_SHORT_SHA={git_short_sha}");

    // Official release builds configure a signed update feed; only local/fork
    // builds without an updater endpoint embed the checkout path for git checks.
    let has_feed = non_empty_env("MONOCODE_NATIVE_UPDATER_ENDPOINT").is_some();
    if !has_feed && repo_git_dir.is_some() {
        let remote = non_empty_env("MONOCODE_NATIVE_GIT_REMOTE").unwrap_or_else(|| "origin".into());
        let branch = non_empty_env("MONOCODE_NATIVE_GIT_BRANCH").unwrap_or_else(|| "main".into());
        println!(
            "cargo:rustc-env=MONOCODE_NATIVE_REPO_ROOT={}",
            repo_root.display()
        );
        println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_REMOTE={remote}");
        println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_BRANCH={branch}");
    } else {
        println!("cargo:rustc-env=MONOCODE_NATIVE_REPO_ROOT=");
        println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_REMOTE=");
        println!("cargo:rustc-env=MONOCODE_NATIVE_GIT_BRANCH=");
    }
}

/// GPUI loads the window and taskbar icon from resource ID 1 of the executable,
/// which Explorer and the installer shortcuts also show.
fn embed_windows_icon(manifest_dir: &std::path::Path) {
    let icon = manifest_dir.join("../../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-changed={}", icon.display());
    assert!(
        icon.is_file(),
        "The Windows build requires src-tauri/icons/icon.ico"
    );
    // Not canonicalize: its \\?\ verbatim prefix is rejected by rc.exe.
    let icon = icon.to_string_lossy().replace('\\', "/");
    let rc = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("monocode.rc");
    fs::write(&rc, format!("1 ICON \"{icon}\"\n")).unwrap();
    embed_resource::compile(&rc, embed_resource::NONE)
        .manifest_optional()
        .unwrap();
}
