//! Curated built-in starter templates for proposing and creating specialized Monos.
//! Templates are copied once into a newly created Mono's `SOUL.md`; future catalog
//! updates never overwrite an existing Mono's instructions.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MonoTemplate {
    pub id: &'static str,
    pub name: &'static str,
    pub mascot: &'static str,
    pub color: u32,
    pub purpose: &'static str,
    pub soul: &'static str,
}

pub const TEMPLATES: &[MonoTemplate] = &[
    MonoTemplate {
        id: "pr-review",
        name: "PR Reviewer",
        mascot: "robot",
        color: 0x459cf7,
        purpose: "Reviews pull requests for correctness, migrations, edge cases, and missing tests.",
        soul: "## Standing instructions\n\
- Focus reviews on correctness, data-loss or migration risks, concurrency/error handling, and missing test coverage.\n\
- Keep feedback concise, specific to file and line, and separated into blockers vs. suggestions.\n\
- Start a background session for deep diff inspections instead of blocking chat.",
    },
    MonoTemplate {
        id: "release",
        name: "Release Watcher",
        mascot: "rocket",
        color: 0x39c363,
        purpose: "Tracks CI health, changelogs, tags, and release readiness across assigned repos.",
        soul: "## Standing instructions\n\
- Watch build/test health, unreleased commits, version bumps, and changelog gaps.\n\
- Flag regressions or failing checks immediately with the failing step and likely cause.\n\
- Never tag, publish, or push a release without explicit confirmation from the user.",
    },
    MonoTemplate {
        id: "triage",
        name: "Issue Triage",
        mascot: "crab",
        color: 0xef8c39,
        purpose: "Investigates bug reports and failures, narrows root causes, and proposes fixes.",
        soul: "## Standing instructions\n\
- Categorize incoming issues by severity, affected area, and reproduction clarity.\n\
- Verify root causes in code or logs before proposing a fix session.\n\
- Present crisp next-step choices when multiple tradeoffs exist.",
    },
];

pub fn find(id: &str) -> Option<&'static MonoTemplate> {
    let needle = id.trim();
    TEMPLATES.iter().find(|t| t.id.eq_ignore_ascii_case(needle))
}

pub fn ids() -> Vec<&'static str> {
    TEMPLATES.iter().map(|t| t.id).collect()
}

/// Renders the initial `SOUL.md` for a newly created Mono.
pub fn render_soul(purpose: &str, soul: Option<&str>, template: Option<&MonoTemplate>) -> String {
    let purpose = purpose.trim();
    if let Some(custom) = soul.map(str::trim).filter(|s| !s.is_empty()) {
        if custom.starts_with("# ") {
            return format!("{custom}\n");
        }
        return format!("# Soul\n\n{purpose}\n\n## Standing instructions\n{custom}\n");
    }
    if let Some(tpl) = template {
        return format!("# Soul\n\n{purpose}\n\n{}\n", tpl.soul.trim());
    }
    format!(
        "# Soul\n\n{purpose}\n\n## Standing instructions\n\
- Stay focused on this role and ask before taking risky actions.\n"
    )
}

/// Extracts a concise one-line purpose summary from a Mono's `SOUL.md` for `monos.list`.
pub fn summarize_soul(soul: Option<&str>) -> String {
    let Some(raw) = soul else {
        return String::new();
    };
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cleaned = trimmed.trim_start_matches(['-', '*', ' ']).trim();
        if cleaned.is_empty() || cleaned == "(Add anything it should always keep in mind.)" {
            continue;
        }
        return cleaned.chars().take(160).collect();
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_appearance::MASCOTS;

    #[test]
    fn all_templates_use_valid_mascots_and_colors() {
        for tpl in TEMPLATES {
            assert!(
                MASCOTS.contains(&tpl.mascot),
                "template {} uses unknown mascot {}",
                tpl.id,
                tpl.mascot
            );
            assert!(tpl.color <= 0xffffff);
            assert_eq!(find(tpl.id), Some(tpl));
            assert_eq!(find(&tpl.id.to_uppercase()), Some(tpl));
        }
        assert!(find("nonexistent").is_none());
    }

    #[test]
    fn renders_and_summarizes_soul() {
        let tpl = find("pr-review").unwrap();
        let rendered = render_soul("Review Rust PRs", None, Some(tpl));
        assert!(rendered.starts_with("# Soul\n\nReview Rust PRs\n\n## Standing instructions"));
        assert_eq!(summarize_soul(Some(&rendered)), "Review Rust PRs");

        let custom = render_soul("Custom role", Some("# Soul\n\nDirect body"), Some(tpl));
        assert_eq!(custom, "# Soul\n\nDirect body\n");
        assert_eq!(summarize_soul(Some(&custom)), "Direct body");

        assert_eq!(summarize_soul(Some(crate::mono::DEFAULT_SOUL)), "");
    }
}
