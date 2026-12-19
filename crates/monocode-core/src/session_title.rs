//! Generated sidebar titles, following sessions/model/sessionTitle.ts.
use crate::{
    agent::Settings,
    provider::{self, Kind, Request},
};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{atomic::AtomicBool, Arc},
};

/// Tauri's sessionDisplayTitle; persistence retains its canonical provider prefix.
pub fn display_title<'a>(title: &'a str, provider: &str) -> &'a str {
    let prefix = format!("{provider} · ");
    if let Some(title) = title.strip_prefix(&prefix) {
        return title;
    }
    if title == provider
        || title == Kind::from_id(provider).label()
        || title == format!("New {} session", Kind::from_id(provider).label())
    {
        return "New session";
    }
    title
}

const PROMPT: &str = r#"Generate a title that will help the user recognize this coding session weeks later.
Also identify one GitHub issue or pull request only when the user explicitly refers to it by number or URL.
Return JSON with exactly two keys: title and workItem.
workItem must be null or an object with exactly two keys: kind ("issue" or "pr") and number (a positive integer copied from the user message).
Never invent a work item number. If the reference is ambiguous or has no number, return null.
Do not call tools. Reply with JSON only.

Before answering, silently reduce the request to:
- Subject: What system, feature, or problem is this really about?
- Outcome: What does the user ultimately want to understand or change?
- Incidental instructions: What only describes how the agent should do the work?

Title the subject and outcome. Discard incidental instructions.

Editorial rules:
- 3-8 words, fewer than 40 characters.
- Use a compact noun phrase or clear action phrase.
- Capture the umbrella goal when the request lists several symptoms or steps.
- Name the product change, not the mock, plan, report, branch, or PR used to produce it.
- Models, subagents, tools, and output formats do not belong in the title unless they are themselves the topic.
- Ignore attachment paths, capture headers (e.g. [scrawl ...]), and boilerplate wrappers.
- Do not claim the work is complete.
- Do not copy and truncate the user's message.
- Avoid quotes, labels, filler, and trailing punctuation."#;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkItemHint {
    pub kind: String,
    pub number: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GeneratedTitle {
    pub title: String,
    pub work_item: Option<WorkItemHint>,
}

/// The model a background chore runs on: session titles, worktree branch
/// names, commit messages and pull request text.
#[derive(Clone, Debug, PartialEq)]
pub struct TextModel {
    pub kind: Kind,
    pub model: Option<String>,
    pub account: crate::accounts::Profile,
}
impl TextModel {
    /// The harness's own quick model, on the session's account.
    pub fn automatic(kind: Kind, account: crate::accounts::Profile) -> Self {
        let model = match kind {
            Kind::Codex => Some("gpt-5.6-luna".into()),
            Kind::Claude => Some("claude-haiku-4-5".into()),
            _ => None,
        };
        Self {
            kind,
            model,
            account,
        }
    }
}

pub fn supports(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Codex
            | Kind::Claude
            | Kind::Cursor
            | Kind::Grok
            | Kind::OpenCode
            | Kind::Antigravity
            | Kind::Pi
            | Kind::Omp
    )
}
pub fn prompt(message: &str) -> String {
    format!(
        "{PROMPT}\n\nUser message:\n{}",
        crate::response::limit(message, 8_000)
    )
}

const SEED_LIMIT: usize = 42;

fn is_horizontal_rule(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.len() >= 3
        && (trimmed.chars().all(|c| c == '-')
            || trimmed.chars().all(|c| c == '*')
            || trimmed.chars().all(|c| c == '_'))
}

fn is_attachment_header(line: &str) -> bool {
    // Either `Attached file: path` or `Attached folder (why only its path): path`.
    ["file", "image", "folder"].iter().any(|kind| {
        line.strip_prefix("Attached ")
            .and_then(|line| line.strip_prefix(kind))
            .is_some_and(|rest| {
                rest.starts_with(':') || (rest.starts_with(" (") && rest.contains("):"))
            })
    })
}

fn is_scrawl_header(line: &str) -> bool {
    line.starts_with("[scrawl ") && line.ends_with(']')
}

/// Strip `- #N (M:SS) [optional action] “spoken text”` down to the spoken text.
fn strip_scrawl_step(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("- #")?;
    let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    let mut rest = rest[digits..].trim_start();
    if let Some(after_open) = rest.strip_prefix('(') {
        let close = after_open.find(')')?;
        rest = after_open[close + 1..].trim_start();
    }
    while let Some(after_bracket) = rest.strip_prefix('[') {
        let Some(close) = after_bracket.find(']') else {
            break;
        };
        rest = after_bracket[close + 1..].trim_start();
    }
    let cleaned = rest
        .trim()
        .trim_matches(['"', '\'', '“', '”', '‘', '’', '`'])
        .trim();
    Some(cleaned)
}

fn clean_seed_line(line: &str) -> &str {
    let mut s = line.trim();
    if let Some(rest) = s.strip_prefix('#') {
        let stripped = rest.trim_start_matches('#');
        if stripped.starts_with(char::is_whitespace) {
            s = stripped.trim_start();
        }
    }
    for prefix in ["- ", "* ", "> "] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim_start();
            break;
        }
    }
    s.trim_matches(['"', '\'', '“', '”', '`']).trim()
}

fn truncate_seed(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let taken: String = collapsed.chars().take(max_chars).collect();
    if let Some((head, _)) = taken.rsplit_once(' ') {
        if head.chars().count() >= 12 {
            return head.trim_end().to_owned();
        }
    }
    taken.trim_end().to_owned()
}

/// Immediate placeholder title shown before background AI generation finishes.
/// Strips attachment headers and Scrawl capture metadata so the sidebar does
/// not show `[scrawl ...]` or filesystem paths while waiting on a real title.
pub fn seed(message: &str) -> String {
    let mut parts = Vec::new();
    let mut in_scrawl = false;
    for raw_line in message.lines() {
        let line = raw_line.trim();
        if line.is_empty() || is_horizontal_rule(line) || is_attachment_header(line) {
            continue;
        }
        if is_scrawl_header(line) {
            in_scrawl = true;
            continue;
        }
        if in_scrawl {
            if line.starts_with("Open contact-sheet.png") || line.starts_with("Cropped to:") {
                continue;
            }
            if let Some(spoken) = strip_scrawl_step(line) {
                if !spoken.is_empty() {
                    parts.push(spoken);
                }
                continue;
            }
        }
        let cleaned = clean_seed_line(line);
        if !cleaned.is_empty() {
            parts.push(cleaned);
        }
    }
    let combined = parts.join(" ");
    if !combined.is_empty() {
        return truncate_seed(&combined, SEED_LIMIT);
    }
    truncate_seed(message, SEED_LIMIT)
}

pub fn sanitize(raw: &str) -> String {
    let normalized = raw
        .trim()
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches(['\'', '"', '`'])
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if normalized.chars().count() <= 50 {
        normalized
    } else {
        format!(
            "{}...",
            normalized.chars().take(47).collect::<String>().trim_end()
        )
    }
}
pub fn parse(raw: &str, message: &str) -> Option<GeneratedTitle> {
    if let Some(start) = raw.find('{') {
        if let Some(Ok(value)) = serde_json::Deserializer::from_str(&raw[start..])
            .into_iter::<serde_json::Value>()
            .next()
        {
            if let Some(title) = value["title"]
                .as_str()
                .map(sanitize)
                .filter(|t| !t.is_empty())
            {
                let work_item = serde_json::from_value::<WorkItemHint>(value["workItem"].clone())
                    .ok()
                    .filter(|hint| {
                        matches!(hint.kind.as_str(), "issue" | "pr")
                            && hint.number > 0
                            && hint.number <= 9_007_199_254_740_991
                            && message
                                .split(|c: char| !c.is_ascii_digit())
                                .any(|n| n == hint.number.to_string())
                    });
                return Some(GeneratedTitle { title, work_item });
            }
        }
    }
    let title = sanitize(raw);
    if title.contains(['{', '}']) || !(2..=10).contains(&title.split_whitespace().count()) {
        return None;
    }
    Some(GeneratedTitle {
        title,
        work_item: None,
    })
}

/// Pick the first supported candidate whose CLI binary is installed.
pub fn pick_available(
    candidates: &[TextModel],
    mut resolve: impl FnMut(Kind) -> Option<std::path::PathBuf>,
) -> Option<(TextModel, std::path::PathBuf)> {
    candidates.iter().find_map(|candidate| {
        if !supports(candidate.kind) {
            return None;
        }
        let binary = resolve(candidate.kind)?;
        Some((candidate.clone(), binary))
    })
}

/// Runs on a worker, outside the user's provider thread and native transcript.
pub fn generate(
    kind: Kind,
    cwd: &Path,
    message: &str,
    cancel: Arc<AtomicBool>,
) -> Option<GeneratedTitle> {
    generate_for(
        TextModel::automatic(kind, Default::default()),
        cwd,
        message,
        cancel,
    )
}
pub fn generate_for(
    text: TextModel,
    cwd: &Path,
    message: &str,
    cancel: Arc<AtomicBool>,
) -> Option<GeneratedTitle> {
    generate_first_available(&[text], cwd, message, cancel)
}
pub fn generate_first_available(
    candidates: &[TextModel],
    cwd: &Path,
    message: &str,
    cancel: Arc<AtomicBool>,
) -> Option<GeneratedTitle> {
    let (text, binary) = pick_available(candidates, provider::resolve)?;
    let output = provider::run_text(
        Request {
            kind: text.kind,
            binary,
            cwd: cwd.into(),
            prompt: prompt(message),
            provider_id: None,
            model: text.model,
            settings: Settings {
                account: text.account,
                ..Default::default()
            },
        },
        cancel,
    )
    .ok()?;
    parse(&output, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn title_metadata_rejects_invented_numbers_and_accepts_wrapped_json() {
        let raw = "```json\n{\"title\":\"Fix session links\",\"workItem\":{\"kind\":\"pr\",\"number\":42}}\n```";
        let title = parse(raw, "Fix PR #42").unwrap();
        assert_eq!(title.title, "Fix session links");
        assert_eq!(title.work_item.unwrap().number, 42);
        assert!(parse(raw, "Fix PR #142").unwrap().work_item.is_none());
        assert!(parse(raw, "Fix session links").unwrap().work_item.is_none());
        assert_eq!(
            parse("Fix session links", "").unwrap().title,
            "Fix session links"
        );
        assert!(parse("{broken title}", "").is_none());
        assert!(parse("single", "").is_none());
    }
    #[test]
    fn title_and_prompt_limits_preserve_unicode() {
        assert_eq!(
            sanitize("  `Fix   session links`\nignored"),
            "Fix session links"
        );
        assert_eq!(sanitize(&"🙂".repeat(70)).chars().count(), 50);
        assert!(prompt(&"🙂".repeat(9_000)).chars().count() < PROMPT.len() + 8_050);
    }
    #[test]
    fn seed_strips_scrawl_and_attachment_boilerplate_and_truncates_on_word_boundary() {
        let scrawl = "Attached file: /Users/me/pasted-123.png\n\n---\n\n[scrawl 0:14 · Monocode Native · /Users/me/scrawl.scrawl]\nOpen contact-sheet.png and frames/ in that folder before changing anything.\nCropped to: the activity in Monocode Native (full frames in frames-full/)\n- #1 (0:01) “I want to propose a renaming feature of your threads.”\n- #2 (0:05) [clicked] “I don't think the current”\n- #3 (0:13) “one is good.”";
        assert_eq!(seed(scrawl), "I want to propose a renaming feature of");

        assert_eq!(
            seed("Attached file: /tmp/screenshot.png\n\nFix sidebar overflow on narrow windows"),
            "Fix sidebar overflow on narrow windows"
        );
        assert_eq!(
            seed("Attached image (not embedded: larger than 20 MB; inspect it from disk): a.png\n\nAttached folder (list or read its files from disk): src\n\n---\n\nAttached files break titles"),
            "Attached files break titles"
        );
        assert_eq!(
            seed("# Improve thread titles\nMore details"),
            "Improve thread titles More details"
        );
        assert_eq!(
            seed("Is there anything left in the codebase that needs migration?"),
            "Is there anything left in the codebase"
        );
        assert_eq!(seed(&"🙂".repeat(60)).chars().count(), SEED_LIMIT);
        assert_eq!(seed("   \n\t  "), "");
        assert_eq!(
            seed("[scrawl 0:05 · Monocode Native · /tmp/a.scrawl]\n- #1 (0:01) [clicked]"),
            "[scrawl 0:05 · Monocode Native ·"
        );
    }
    #[test]
    fn supports_antigravity_and_picks_first_installed_supported_candidate() {
        assert!(supports(Kind::Antigravity));
        let account = crate::accounts::Profile::new("work", Path::new("/accounts"));
        let candidates = vec![
            TextModel::automatic(Kind::Hermes, account.clone()),
            TextModel::automatic(Kind::Claude, Default::default()),
            TextModel::automatic(Kind::Antigravity, account.clone()),
        ];
        let (picked, binary) = pick_available(&candidates, |kind| match kind {
            Kind::Antigravity => Some("/usr/local/bin/agy".into()),
            _ => None,
        })
        .unwrap();
        assert_eq!(picked.kind, Kind::Antigravity);
        assert_eq!(picked.account, account);
        assert_eq!(binary, Path::new("/usr/local/bin/agy"));
    }
    #[test]
    fn saved_manual_names_and_deleted_sessions_reject_late_results() {
        let db = crate::store::Store::open(Path::new(":memory:")).unwrap();
        let session = db.create("codex", "/tmp").unwrap();
        assert!(db
            .replace_title(session.id, &session.title, "Initial prompt")
            .unwrap());
        db.title(session.id, "Manual name").unwrap();
        assert!(!db
            .replace_title(session.id, "Initial prompt", "Generated name")
            .unwrap());
        assert!(!db
            .replace_title(99_999, "Initial prompt", "Generated name")
            .unwrap());
        assert_eq!(db.sessions().unwrap()[0].title, "Manual name");
    }
}
