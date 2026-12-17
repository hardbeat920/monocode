//! Incremental, UTF-8-safe transcript blocks. Even a giant single answer is virtualizable.
use serde::{Deserialize, Serialize};

pub mod attachments;

pub const ROW_BYTES: usize = 2048;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Interjection {
    pub text: String,
    pub custom_type: String,
    pub severity: Option<String>,
}
impl Interjection {
    pub fn label(&self) -> &str {
        match self.custom_type.as_str() {
            "advisor" => "Advisor",
            "async-result" => "Background job",
            "custom" => "Notice",
            label => label,
        }
    }

    /// Strips harness wrapper tags and prompt-only directives for display
    /// without altering the stored raw text used for transcript alignment.
    pub fn display_text(&self) -> String {
        if self.custom_type != "async-result" {
            return self.text.clone();
        }
        format_async_result_text(&self.text)
    }
}

fn strip_ascii_prefix<'a>(text: &'a str, prefix: &str) -> &'a str {
    let Some(head) = text.get(..prefix.len()) else {
        return text;
    };
    if head.eq_ignore_ascii_case(prefix) {
        &text[prefix.len()..]
    } else {
        text
    }
}

fn strip_ascii_suffix<'a>(text: &'a str, suffix: &str) -> &'a str {
    let Some(start) = text.len().checked_sub(suffix.len()) else {
        return text;
    };
    let Some(tail) = text.get(start..) else {
        return text;
    };
    if tail.eq_ignore_ascii_case(suffix) {
        &text[..start]
    } else {
        text
    }
}

fn strip_trailing_directive(line: &str) -> Option<String> {
    const DIRECTIVE: &str = "Resume your work using the result below";
    let trimmed = line.trim();
    let trimmed_no_dot = trimmed.strip_suffix('.').unwrap_or(trimmed);
    if trimmed_no_dot.eq_ignore_ascii_case(DIRECTIVE) {
        return None;
    }
    let line_end = line.trim_end();
    let base = line_end.strip_suffix('.').unwrap_or(line_end);
    let tail_match = base
        .len()
        .checked_sub(DIRECTIVE.len())
        .and_then(|start| base.get(start..).map(|tail| (start, tail)));
    if let Some((start, tail)) = tail_match {
        if tail.eq_ignore_ascii_case(DIRECTIVE) {
            let before = &base[..start];
            if before.ends_with([' ', '\t']) {
                return Some(before.trim_end().to_string());
            }
        }
    }
    Some(line.to_string())
}

fn format_async_result_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    let body = strip_ascii_suffix(
        strip_ascii_prefix(normalized.trim(), "<system-notice>").trim_start(),
        "</system-notice>",
    )
    .trim();
    let joined = body
        .lines()
        .filter_map(strip_trailing_directive)
        .collect::<Vec<_>>()
        .join("\n");
    let stripped = strip_ascii_prefix(joined.trim(), "Background job");
    let stripped =
        if stripped.len() < joined.trim().len() && stripped.starts_with(char::is_whitespace) {
            stripped.trim()
        } else {
            joined.trim()
        };
    if stripped.is_empty() {
        raw.to_string()
    } else {
        stripped.to_string()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Row {
    pub role: String,
    pub text: String,
    pub first: bool,
    /// Wall-clock send time on the first row; older histories may not have one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<u64>,
}
impl Row {
    pub fn is_prompt(&self) -> bool {
        matches!(self.role.as_str(), "user" | "mono-system")
    }
}

#[derive(Default, Debug)]
pub struct Transcript {
    pub rows: Vec<Row>,
}

impl Transcript {
    pub fn begin(&mut self, role: &str) -> usize {
        let ix = self.rows.len();
        self.rows.push(Row {
            role: role.into(),
            text: String::new(),
            first: true,
            sent_at: Some(crate::time::now_ms()),
        });
        ix
    }

    /// Returns the first changed row. Earlier rows retain their identities and content.
    pub fn append(&mut self, mut text: &str) -> usize {
        assert!(!self.rows.is_empty(), "begin a message before appending");
        let changed = self.rows.len() - 1;
        while !text.is_empty() {
            let last = self.rows.last_mut().unwrap();
            let lines = last.text.matches('\n').count();
            let room = if lines >= 12 {
                0
            } else {
                ROW_BYTES - last.text.len()
            };
            let mut end = room.min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            // Bound height as well as bytes, including pathological newline floods.
            if let Some((ix, _)) = text[..end].match_indices('\n').nth(11 - lines.min(11)) {
                end = ix + 1;
            }
            if end == 0 {
                let role = last.role.clone();
                self.rows.push(Row {
                    role,
                    text: String::new(),
                    first: false,
                    sent_at: None,
                });
                continue;
            }
            last.text.push_str(&text[..end]);
            text = &text[end..];
            if !text.is_empty() {
                let role = last.role.clone();
                self.rows.push(Row {
                    role,
                    text: String::new(),
                    first: false,
                    sent_at: None,
                });
            }
        }
        changed
    }
}

/// Port of integrations/harness/core/streamText.ts::snapshotRemainder.
/// Tokens append verbatim. Completed snapshots contribute only missing suffixes.
pub fn snapshot_remainder<'a>(already: &str, snapshot: &'a str) -> &'a str {
    if let Some(suffix) = snapshot.strip_prefix(already) {
        suffix
    } else if already.starts_with(snapshot) {
        ""
    } else {
        snapshot
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn giant_unicode_message_and_newline_flood_are_bounded() {
        let mut transcript = Transcript::default();
        transcript.begin("assistant");
        let source = "🙂e\u{301}漢字\n".repeat(40_000);
        transcript.append(&source);
        assert!(transcript.rows.iter().all(|r| r.text.len() <= ROW_BYTES));
        assert!(transcript
            .rows
            .iter()
            .all(|r| r.text.matches('\n').count() <= 12));
        assert_eq!(
            transcript
                .rows
                .iter()
                .map(|r| r.text.as_str())
                .collect::<String>(),
            source
        );
    }
    #[test]
    fn append_changes_only_tail_and_preserves_blank_lines() {
        let mut t = Transcript::default();
        t.begin("assistant");
        t.append(&"x".repeat(ROW_BYTES));
        let prefix = t.rows[0].clone();
        t.append("\n");
        t.append("\n");
        assert_eq!(t.rows[0], prefix);
        assert_eq!(t.rows[1].text, "\n\n");
        assert_eq!(snapshot_remainder("Hello", "Hello world"), " world");
        assert_eq!(snapshot_remainder("Hello world", "Hello"), "");
        assert_eq!(snapshot_remainder("Hello", "Hello"), "");
    }

    #[test]
    fn async_result_interjection_formats_label_and_strips_system_notice_wrapper() {
        let note = Interjection {
            custom_type: "async-result".into(),
            severity: None,
            text: "<system-notice>\nBackground job rtk-lint (rtk lint 2>&1) has completed.\nResume your work using the result below.\nESLint: No issues found\n\n[took 70.51s]\n</system-notice>".into(),
        };
        assert_eq!(note.label(), "Background job");
        assert_eq!(
            note.display_text(),
            "rtk-lint (rtk lint 2>&1) has completed.\nESLint: No issues found\n\n[took 70.51s]"
        );

        let inline = Interjection {
            custom_type: "async-result".into(),
            severity: None,
            text: "<system-notice>\nBackground job CpuMemSnapshot has completed. Resume your work using the result below.\n<task-result id=\"CpuMemSnapshot\" status=\"completed\" />\n</system-notice>".into(),
        };
        assert_eq!(
            inline.display_text(),
            "CpuMemSnapshot has completed.\n<task-result id=\"CpuMemSnapshot\" status=\"completed\" />"
        );
    }
}
