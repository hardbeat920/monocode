use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::skills::{is_valid_skill_name, parse_frontmatter};

const MAX_ARCHIVE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_EXPANDED_BYTES: usize = 100 * 1024 * 1024;
const MAX_ENTRIES: usize = 2_000;
const MAX_SKILLS: usize = 200;
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_DESCRIPTION: usize = 2_000;
const SKILL_EXTENSIONS: &[&str] = &[
    "md", "txt", "json", "yaml", "yml", "toml", "csv", "png", "jpg", "jpeg", "webp", "svg",
];

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackSkill {
    pub name: String,
    pub description: String,
    pub dir: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackIssue {
    pub path: String,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackPreview {
    pub name: String,
    pub version: String,
    pub description: String,
    pub skills: Vec<PackSkill>,
    pub invalid: Vec<PackIssue>,
    pub user_collisions: Vec<String>,
    pub project_collisions: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub replaced: Vec<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub skills: usize,
    pub excluded: Vec<String>,
}

#[derive(Deserialize)]
struct RawManifest {
    schema: u32,
    name: String,
    version: String,
    #[serde(default)]
    description: String,
}

#[derive(Clone, Debug)]
struct PackManifest {
    name: String,
    version: String,
    description: String,
}

#[derive(Clone, Debug)]
struct PackSkillFiles {
    info: PackSkill,
    files: BTreeMap<String, Vec<u8>>,
}

#[derive(Clone, Debug)]
struct Pack {
    manifest: PackManifest,
    skills: Vec<PackSkillFiles>,
    invalid: Vec<PackIssue>,
}

#[tauri::command(async)]
pub fn skill_pack_preview(path: String, cwd: String) -> Result<PackPreview, String> {
    let pack = read_pack(Path::new(&path))?;
    let home = crate::dirs_home().map(PathBuf::from);
    let project = crate::fs::expand_home(&cwd);
    let user_root = home.as_deref().map(|h| h.join(".agents/skills"));
    let project_root = project.join(".agents/skills");
    Ok(preview_from(
        pack,
        user_root.as_deref(),
        Some(&project_root),
    ))
}

#[tauri::command(async)]
pub fn skill_pack_import(
    path: String,
    cwd: String,
    scope: String,
    replace: Vec<String>,
) -> Result<ImportResult, String> {
    let home = crate::dirs_home().map(PathBuf::from);
    let project = crate::fs::expand_home(&cwd);
    import_pack(
        Path::new(&path),
        &project,
        home.as_deref(),
        &scope,
        &replace,
    )
}

#[tauri::command(async)]
pub fn skill_pack_export(
    paths: Vec<String>,
    out: String,
    name: Option<String>,
    cwd: String,
) -> Result<ExportResult, String> {
    let home = crate::dirs_home().map(PathBuf::from);
    let project = crate::fs::expand_home(&cwd);
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    export_pack(
        &paths,
        Path::new(&out),
        name.as_deref(),
        &project,
        home.as_deref(),
    )
}

fn preview_from(pack: Pack, user_root: Option<&Path>, project_root: Option<&Path>) -> PackPreview {
    let user_collisions = collisions(user_root, &pack.skills);
    let project_collisions = collisions(project_root, &pack.skills);
    let mut skills: Vec<PackSkill> = pack.skills.iter().map(|s| s.info.clone()).collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    let mut invalid = pack.invalid;
    invalid.sort_by(|a, b| a.path.cmp(&b.path));
    PackPreview {
        name: pack.manifest.name,
        version: pack.manifest.version,
        description: pack.manifest.description,
        skills,
        invalid,
        user_collisions,
        project_collisions,
    }
}

fn collisions(root: Option<&Path>, skills: &[PackSkillFiles]) -> Vec<String> {
    let Some(root) = root else {
        return Vec::new();
    };
    skills
        .iter()
        .filter(|skill| root.join(&skill.info.dir).exists())
        .map(|skill| skill.info.name.clone())
        .collect()
}

fn read_pack(path: &Path) -> Result<Pack, String> {
    let files = read_zip(path)?;
    let raw_manifest = files
        .get("pack.json")
        .ok_or_else(|| "pack.json is missing".to_string())?;
    if raw_manifest.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("pack.json is too large".into());
    }
    let raw: RawManifest = serde_json::from_slice(raw_manifest)
        .map_err(|e| format!("pack.json is invalid JSON: {e}"))?;
    if raw.schema != 1 {
        return Err(format!("unsupported pack schema: {}", raw.schema));
    }
    if !is_valid_skill_name(&raw.name) {
        return Err("pack name must be lowercase letters, numbers, and hyphens".into());
    }
    if raw.version.trim().is_empty() || raw.version.len() > 64 {
        return Err("pack version must be 1–64 characters".into());
    }
    if raw.description.len() > MAX_DESCRIPTION {
        return Err("pack description is too long".into());
    }

    let mut grouped: BTreeMap<String, BTreeMap<String, Vec<u8>>> = BTreeMap::new();
    for (name, data) in &files {
        if name == "pack.json" || name == "README.md" {
            continue;
        }
        let Some(rest) = name.strip_prefix("skills/") else {
            return Err(format!("unexpected pack file: {name}"));
        };
        let Some((dir, file)) = rest.split_once('/') else {
            continue;
        };
        if dir.is_empty() || file.is_empty() {
            continue;
        }
        grouped
            .entry(dir.to_string())
            .or_default()
            .insert(file.to_string(), data.clone());
    }

    if grouped.is_empty() {
        return Err("pack has no skills".into());
    }
    if grouped.len() > MAX_SKILLS {
        return Err(format!("pack has more than {MAX_SKILLS} skills"));
    }

    let mut skills = Vec::new();
    let mut invalid = Vec::new();
    for (dir, files) in grouped {
        match validate_skill(&dir, files) {
            Ok(skill) => skills.push(skill),
            Err(reason) => invalid.push(PackIssue {
                path: format!("skills/{dir}"),
                reason,
            }),
        }
    }
    if skills.is_empty() {
        return Err("pack has no valid skills".into());
    }
    skills.sort_by(|a, b| a.info.name.cmp(&b.info.name));

    Ok(Pack {
        manifest: PackManifest {
            name: raw.name,
            version: raw.version,
            description: raw.description,
        },
        skills,
        invalid,
    })
}

fn validate_skill(dir: &str, files: BTreeMap<String, Vec<u8>>) -> Result<PackSkillFiles, String> {
    if !is_valid_skill_name(dir) {
        return Err("skill folder name is invalid".into());
    }
    let Some(skill_md) = files.get("SKILL.md") else {
        return Err("SKILL.md is missing".into());
    };
    let text = std::str::from_utf8(skill_md).map_err(|_| "SKILL.md is not UTF-8".to_string())?;
    let declared = declared_name(text).ok_or_else(|| "frontmatter name is missing".to_string())?;
    if declared != dir {
        return Err(format!(
            "frontmatter name '{declared}' does not match folder '{dir}'"
        ));
    }
    for name in files.keys() {
        let extension = Path::new(name)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default();
        if !SKILL_EXTENSIONS
            .iter()
            .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        {
            return Err(format!("unsupported skill file: {name}"));
        }
    }
    let (_, description) = parse_frontmatter(text, dir);
    Ok(PackSkillFiles {
        info: PackSkill {
            name: dir.to_string(),
            description,
            dir: dir.to_string(),
        },
        files,
    })
}

fn declared_name(text: &str) -> Option<String> {
    let trimmed = text.trim_start_matches('\u{feff}');
    let rest = trimmed.strip_prefix("---")?;
    let rest = rest.strip_prefix('\r').unwrap_or(rest);
    let rest = rest.strip_prefix('\n').unwrap_or(rest);
    let end = rest
        .find("\n---")
        .or_else(|| rest.find("\r\n---"))
        .unwrap_or(rest.len());
    for raw in rest[..end].lines() {
        let line = raw.trim_start();
        let Some(value) = line.strip_prefix("name:") else {
            continue;
        };
        let value = value.trim();
        let value = value
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .or_else(|| value.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
            .unwrap_or(value);
        return is_valid_skill_name(value).then(|| value.to_string());
    }
    None
}

fn read_zip(path: &Path) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let metadata = fs::metadata(path).map_err(|e| format!("could not open pack: {e}"))?;
    if metadata.len() > MAX_ARCHIVE_BYTES {
        return Err("pack is larger than 25 MB".into());
    }
    let file = fs::File::open(path).map_err(|e| format!("could not open pack: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("pack is not a ZIP: {e}"))?;
    if archive.len() > MAX_ENTRIES {
        return Err(format!("pack has more than {MAX_ENTRIES} entries"));
    }
    let mut files = BTreeMap::new();
    let mut normalized = HashSet::new();
    let mut total = 0usize;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("could not read pack entry: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        if entry.encrypted() {
            return Err("encrypted pack entries are not supported".into());
        }
        if entry.is_symlink() {
            return Err("pack symlinks are not supported".into());
        }
        let name = entry
            .name()
            .map_err(|e| format!("could not read pack entry: {e}"))?
            .into_owned();
        validate_zip_name(&name)?;
        if !normalized.insert(name.to_ascii_lowercase()) {
            return Err(format!("duplicate pack entry: {name}"));
        }
        if entry.size() > MAX_FILE_BYTES {
            return Err(format!("pack file is larger than 10 MB: {name}"));
        }
        let mut data = Vec::new();
        (&mut entry)
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut data)
            .map_err(|e| format!("could not read {name}: {e}"))?;
        if data.len() as u64 > MAX_FILE_BYTES {
            return Err(format!("pack file is larger than 10 MB: {name}"));
        }
        total = total
            .checked_add(data.len())
            .ok_or_else(|| "pack is too large".to_string())?;
        if total > MAX_EXPANDED_BYTES {
            return Err("pack expands past 100 MB".into());
        }
        files.insert(name, data);
    }
    Ok(files)
}

fn validate_zip_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.contains('\\')
        || name.contains('\0')
        || name.chars().any(|c| c.is_control())
    {
        return Err(format!("unsafe pack entry: {name}"));
    }
    let path = Path::new(name);
    if path.is_absolute()
        || !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(format!("unsafe pack entry: {name}"));
    }
    Ok(())
}

fn import_pack(
    path: &Path,
    project: &Path,
    home: Option<&Path>,
    scope: &str,
    replace: &[String],
) -> Result<ImportResult, String> {
    let pack = read_pack(path)?;
    let root = match scope {
        "user" => home
            .ok_or_else(|| "personal skills folder is unavailable".to_string())?
            .join(".agents/skills"),
        "project" => project.join(".agents/skills"),
        _ => return Err("scope must be user or project".into()),
    };
    let valid: HashSet<&str> = pack.skills.iter().map(|s| s.info.name.as_str()).collect();
    for name in replace {
        if !valid.contains(name.as_str()) {
            return Err(format!("replace list contains an unknown skill: {name}"));
        }
    }
    let replace: HashSet<&str> = replace.iter().map(String::as_str).collect();

    fs::create_dir_all(&root).map_err(|e| format!("could not create skills folder: {e}"))?;
    let stamp = unique_stamp();
    let stage = root.join(format!(".pulsecode-stage-{stamp}"));
    fs::create_dir_all(&stage).map_err(|e| format!("could not stage pack: {e}"))?;

    if let Err(error) = stage_pack(&stage, &pack) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }

    let mut committed: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    let mut replaced = Vec::new();

    for (index, skill) in pack.skills.iter().enumerate() {
        let name = &skill.info.name;
        let destination = root.join(name);
        if destination.exists() && !replace.contains(name.as_str()) {
            skipped.push(name.clone());
            continue;
        }
        let backup = destination
            .exists()
            .then(|| root.join(format!(".pulsecode-backup-{stamp}-{index}")));
        if let Some(backup) = &backup {
            if let Err(error) = fs::rename(&destination, backup) {
                rollback(&committed);
                let _ = fs::remove_dir_all(&stage);
                return Err(format!("could not replace {name}: {error}"));
            }
        }
        if let Err(error) = fs::rename(stage.join(name), &destination) {
            if let Some(backup) = &backup {
                let _ = fs::rename(backup, &destination);
            }
            rollback(&committed);
            let _ = fs::remove_dir_all(&stage);
            return Err(format!("could not import {name}: {error}"));
        }
        if backup.is_some() {
            replaced.push(name.clone());
        }
        imported.push(name.clone());
        committed.push((destination, backup));
    }

    for (_, backup) in &committed {
        if let Some(backup) = backup {
            let _ = fs::remove_dir_all(backup);
        }
    }
    let _ = fs::remove_dir_all(&stage);
    Ok(ImportResult {
        imported,
        skipped,
        replaced,
    })
}

fn stage_pack(stage: &Path, pack: &Pack) -> Result<(), String> {
    for skill in &pack.skills {
        let dir = stage.join(&skill.info.dir);
        fs::create_dir_all(&dir)
            .map_err(|e| format!("could not stage {}: {e}", skill.info.name))?;
        for (name, data) in &skill.files {
            let target = dir.join(name);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("could not stage {}: {e}", skill.info.name))?;
            }
            fs::write(&target, data)
                .map_err(|e| format!("could not stage {}: {e}", skill.info.name))?;
        }
    }
    Ok(())
}

fn rollback(committed: &[(PathBuf, Option<PathBuf>)]) {
    for (destination, backup) in committed.iter().rev() {
        let _ = fs::remove_dir_all(destination);
        if let Some(backup) = backup {
            let _ = fs::rename(backup, destination);
        }
    }
}

fn export_pack(
    paths: &[PathBuf],
    out: &Path,
    name: Option<&str>,
    project: &Path,
    home: Option<&Path>,
) -> Result<ExportResult, String> {
    if paths.is_empty() {
        return Err("select at least one skill to export".into());
    }
    let roots = export_roots(project, home);
    let mut folders: BTreeMap<String, PathBuf> = BTreeMap::new();
    for path in paths {
        let canonical = fs::canonicalize(path)
            .map_err(|e| format!("could not read {}: {e}", path.display()))?;
        let root = roots
            .iter()
            .find(|root| canonical.starts_with(root))
            .ok_or_else(|| format!("{} is outside .agents/skills", path.display()))?;
        let folder = canonical
            .parent()
            .ok_or_else(|| "skill path has no folder".to_string())?;
        let folder_name = folder
            .file_name()
            .and_then(|part| part.to_str())
            .ok_or_else(|| "skill folder name is invalid".to_string())?;
        if !is_valid_skill_name(folder_name) || folder.parent() != Some(root) {
            return Err(format!("{} is not a skill folder", path.display()));
        }
        if !folder.join("SKILL.md").is_file() {
            return Err(format!("{} has no SKILL.md", path.display()));
        }
        folders.insert(folder_name.to_string(), folder.to_path_buf());
    }

    let pack_name = name
        .map(str::to_string)
        .or_else(|| out.file_stem().and_then(|s| s.to_str()).map(str::to_string))
        .unwrap_or_else(|| "pulse-skills".into());
    if !is_valid_skill_name(&pack_name) {
        return Err("pack name must be lowercase letters, numbers, and hyphens".into());
    }

    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut excluded = Vec::new();
    let mut total = 0usize;
    for (folder_name, folder) in &folders {
        collect_export_files(
            folder,
            folder,
            folder_name,
            &mut entries,
            &mut excluded,
            &mut total,
        )?;
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let manifest = serde_json::json!({
        "schema": 1,
        "name": pack_name,
        "version": "1.0.0",
        "description": "Exported from PulseCode."
    });
    let manifest = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;

    let parent = out.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| format!("could not create export folder: {e}"))?;
    let temp = parent.join(format!(".pulsecode-export-{}.zip", unique_stamp()));
    let file = fs::File::create(&temp).map_err(|e| format!("could not write pack: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .unix_permissions(0o644);
    zip.start_file("pack.json", options)
        .map_err(|e| format!("could not write pack: {e}"))?;
    zip.write_all(&manifest)
        .map_err(|e| format!("could not write pack: {e}"))?;
    for (name, data) in &entries {
        zip.start_file(name, options)
            .map_err(|e| format!("could not write pack: {e}"))?;
        zip.write_all(data)
            .map_err(|e| format!("could not write pack: {e}"))?;
    }
    zip.finish()
        .map_err(|e| format!("could not finish pack: {e}"))?;
    if out.exists() {
        fs::remove_file(out).map_err(|e| format!("could not replace {}: {e}", out.display()))?;
    }
    fs::rename(&temp, out).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("could not save pack: {e}")
    })?;

    Ok(ExportResult {
        path: crate::fs::path_to_js(out),
        skills: folders.len(),
        excluded,
    })
}

fn export_roots(project: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = home {
        if let Ok(root) = fs::canonicalize(home.join(".agents/skills")) {
            roots.push(root);
        }
    }
    if let Ok(root) = fs::canonicalize(project.join(".agents/skills")) {
        roots.push(root);
    }
    roots
}

fn collect_export_files(
    base: &Path,
    dir: &Path,
    folder_name: &str,
    entries: &mut Vec<(String, Vec<u8>)>,
    excluded: &mut Vec<String>,
    total: &mut usize,
) -> Result<(), String> {
    let mut children: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("could not read {}: {e}", dir.display()))?
        .flatten()
        .map(|entry| entry.path())
        .collect();
    children.sort();
    for child in children {
        let rel = child
            .strip_prefix(base)
            .map_err(|_| "skill path escaped its folder".to_string())?;
        let rel_name = rel.to_string_lossy().replace('\\', "/");
        if child.is_symlink() {
            excluded.push(format!("{folder_name}/{rel_name}"));
            continue;
        }
        if child.is_dir() {
            collect_export_files(base, &child, folder_name, entries, excluded, total)?;
            continue;
        }
        let file_name = child
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if is_secret_file(file_name) {
            excluded.push(format!("{folder_name}/{rel_name}"));
            continue;
        }
        let extension = child
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default();
        if !SKILL_EXTENSIONS
            .iter()
            .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        {
            excluded.push(format!("{folder_name}/{rel_name}"));
            continue;
        }
        let metadata = child
            .metadata()
            .map_err(|e| format!("could not read {}: {e}", child.display()))?;
        if metadata.len() > MAX_FILE_BYTES {
            return Err(format!("{} is larger than 10 MB", rel.display()));
        }
        *total = total
            .checked_add(metadata.len() as usize)
            .ok_or_else(|| "export is too large".to_string())?;
        if *total > MAX_EXPANDED_BYTES {
            return Err("export is larger than 100 MB".into());
        }
        let data =
            fs::read(&child).map_err(|e| format!("could not read {}: {e}", child.display()))?;
        entries.push((format!("skills/{folder_name}/{rel_name}"), data));
    }
    Ok(())
}

fn is_secret_file(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name == ".env" || name.starts_with(".env.") || name.ends_with(".key") || name.ends_with(".pem")
}

fn unique_stamp() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{}-{nanos}", std::process::id())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::tempdir;

    fn skill_md(name: &str) -> Vec<u8> {
        format!("---\nname: {name}\ndescription: Test skill for {name}.\n---\n\n# {name}\n")
            .into_bytes()
    }

    fn write_zip(path: &Path, entries: &[(&str, Vec<u8>)]) {
        let file = fs::File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }

    fn valid_pack(path: &Path) {
        write_zip(
            path,
            &[
                (
                    "pack.json",
                    br#"{"schema":1,"name":"team-review","version":"1.0.0","description":"Review commands."}"#.to_vec(),
                ),
                ("skills/review/SKILL.md", skill_md("review")),
                ("skills/review/checklist.md", b"# Checklist\n".to_vec()),
                ("skills/changelog/SKILL.md", skill_md("changelog")),
                ("README.md", b"# Team review\n".to_vec()),
            ],
        );
    }

    #[test]
    fn reads_valid_pack_in_name_order() {
        let dir = tempdir().unwrap();
        let pack = dir.path().join("pack.zip");
        valid_pack(&pack);
        let parsed = read_pack(&pack).unwrap();
        assert_eq!(parsed.manifest.name, "team-review");
        assert_eq!(parsed.manifest.version, "1.0.0");
        assert_eq!(parsed.skills.len(), 2);
        assert_eq!(parsed.skills[0].info.name, "changelog");
        assert_eq!(parsed.skills[1].info.name, "review");
        assert!(parsed.invalid.is_empty());
    }

    #[test]
    fn rejects_missing_and_bad_manifests() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("missing.zip");
        write_zip(&missing, &[("skills/review/SKILL.md", skill_md("review"))]);
        assert!(read_pack(&missing).unwrap_err().contains("pack.json"));

        let bad_schema = dir.path().join("schema.zip");
        write_zip(
            &bad_schema,
            &[
                (
                    "pack.json",
                    br#"{"schema":2,"name":"team-review","version":"1.0.0"}"#.to_vec(),
                ),
                ("skills/review/SKILL.md", skill_md("review")),
            ],
        );
        assert!(read_pack(&bad_schema).unwrap_err().contains("schema"));

        let bad_name = dir.path().join("name.zip");
        write_zip(
            &bad_name,
            &[
                (
                    "pack.json",
                    br#"{"schema":1,"name":"Team Review","version":"1.0.0"}"#.to_vec(),
                ),
                ("skills/review/SKILL.md", skill_md("review")),
            ],
        );
        assert!(read_pack(&bad_name).unwrap_err().contains("pack name"));
    }

    #[test]
    fn lists_invalid_skills_but_keeps_valid_ones() {
        let dir = tempdir().unwrap();
        let pack = dir.path().join("mixed.zip");
        write_zip(
            &pack,
            &[
                (
                    "pack.json",
                    br#"{"schema":1,"name":"team-review","version":"1.0.0"}"#.to_vec(),
                ),
                ("skills/review/SKILL.md", skill_md("review")),
                ("skills/broken/SKILL.md", skill_md("different")),
                ("skills/empty/SKILL.md", b"---\nname: wrong\n---\n".to_vec()),
                ("skills/no-skill/notes.md", b"# Notes\n".to_vec()),
            ],
        );
        let parsed = read_pack(&pack).unwrap();
        assert_eq!(parsed.skills.len(), 1);
        assert_eq!(parsed.skills[0].info.name, "review");
        assert_eq!(parsed.invalid.len(), 3);
    }

    #[test]
    fn rejects_traversal_and_duplicate_entries() {
        let dir = tempdir().unwrap();
        let traversal = dir.path().join("traversal.zip");
        write_zip(
            &traversal,
            &[
                (
                    "pack.json",
                    br#"{"schema":1,"name":"team-review","version":"1.0.0"}"#.to_vec(),
                ),
                ("../evil.md", b"no".to_vec()),
            ],
        );
        assert!(read_pack(&traversal).unwrap_err().contains("unsafe"));

        let duplicate = dir.path().join("duplicate.zip");
        write_zip(
            &duplicate,
            &[
                (
                    "pack.json",
                    br#"{"schema":1,"name":"team-review","version":"1.0.0"}"#.to_vec(),
                ),
                ("skills/review/SKILL.md", skill_md("review")),
                ("skills/review/skill.md", b"# lower\n".to_vec()),
            ],
        );
        assert!(read_pack(&duplicate).unwrap_err().contains("duplicate"));
    }

    #[test]
    fn preview_reports_both_scope_collisions() {
        let dir = tempdir().unwrap();
        let pack_path = dir.path().join("pack.zip");
        valid_pack(&pack_path);
        let home = dir.path().join("home");
        let project = dir.path().join("project");
        fs::create_dir_all(home.join(".agents/skills/review")).unwrap();
        fs::create_dir_all(project.join(".agents/skills/changelog")).unwrap();
        let pack = read_pack(&pack_path).unwrap();
        let preview = preview_from(
            pack,
            Some(&home.join(".agents/skills")),
            Some(&project.join(".agents/skills")),
        );
        assert_eq!(preview.user_collisions, vec!["review"]);
        assert_eq!(preview.project_collisions, vec!["changelog"]);
    }

    #[test]
    fn import_skips_then_replaces() {
        let dir = tempdir().unwrap();
        let pack_path = dir.path().join("pack.zip");
        valid_pack(&pack_path);
        let project = dir.path().join("project");
        fs::create_dir_all(&project).unwrap();

        let first = import_pack(&pack_path, &project, None, "project", &[]).unwrap();
        assert_eq!(first.imported, vec!["changelog", "review"]);
        assert!(project.join(".agents/skills/review/SKILL.md").is_file());

        let second = import_pack(&pack_path, &project, None, "project", &[]).unwrap();
        assert_eq!(second.imported.len(), 0);
        assert_eq!(second.skipped, vec!["changelog", "review"]);

        fs::write(
            project.join(".agents/skills/review/SKILL.md"),
            "# old content\n",
        )
        .unwrap();
        let third = import_pack(&pack_path, &project, None, "project", &["review".into()]).unwrap();
        assert_eq!(third.replaced, vec!["review"]);
        let content = fs::read_to_string(project.join(".agents/skills/review/SKILL.md")).unwrap();
        assert!(content.contains("Test skill for review"));
        assert!(!project
            .join(".agents/skills")
            .read_dir()
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().contains(".pulsecode-")));
    }

    #[test]
    fn export_rejects_paths_outside_agents_skills() {
        let dir = tempdir().unwrap();
        let project = dir.path().join("project");
        let outside = project.join("src/SKILL.md");
        fs::create_dir_all(outside.parent().unwrap()).unwrap();
        fs::write(&outside, skill_md("review")).unwrap();
        let out = dir.path().join("pack.zip");
        assert!(export_pack(&[outside], &out, None, &project, None)
            .unwrap_err()
            .contains("outside .agents/skills"));
    }

    #[test]
    fn export_round_trips_and_excludes_secrets() {
        let dir = tempdir().unwrap();
        let project = dir.path().join("project");
        let skill = project.join(".agents/skills/review");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join("SKILL.md"), skill_md("review")).unwrap();
        fs::write(skill.join("checklist.md"), "# Checklist\n").unwrap();
        fs::write(skill.join(".env"), "TOKEN=secret\n").unwrap();
        fs::write(skill.join("private.key"), "secret\n").unwrap();

        let out = dir.path().join("pulse-skills.zip");
        let result = export_pack(
            &[skill.join("SKILL.md")],
            &out,
            Some("team-review"),
            &project,
            None,
        )
        .unwrap();
        assert_eq!(result.skills, 1);
        assert_eq!(result.excluded.len(), 2);

        let parsed = read_pack(&out).unwrap();
        assert_eq!(parsed.manifest.name, "team-review");
        assert_eq!(parsed.skills.len(), 1);
        assert!(parsed.skills[0].files.contains_key("checklist.md"));
        assert!(!parsed.skills[0].files.contains_key(".env"));
        assert!(!parsed.skills[0].files.contains_key("private.key"));
    }
}
