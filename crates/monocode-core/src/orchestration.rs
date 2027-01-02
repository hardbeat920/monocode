//! Reviewable orchestration plans. Workers share a checkout; overlapping scopes
//! are serialized even when they have no explicit dependency.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Component, Path},
};

/// orchestrationSummary.ts: what the sidebar shows of a lead's run, kept after
/// it ends so the lead still lists its agents.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Summary {
    pub tasks: Vec<SummaryTask>,
    /// The run is still dispatching or waiting on its workers.
    pub live: bool,
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SummaryTask {
    pub session: Option<i64>,
    pub title: String,
    pub provider: String,
    pub model: Option<String>,
    /// queued, running, completed, failed or blocked.
    pub status: String,
}
impl SummaryTask {
    /// orchestrationTaskLabel, given whether the worker needs input.
    pub fn label(&self, summary: &Summary, needs_input: bool) -> &'static str {
        if needs_input {
            return "Needs input";
        }
        if !summary.live && matches!(self.status.as_str(), "running" | "queued") {
            return "Saved";
        }
        match self.status.as_str() {
            "queued" => "Queued",
            "running" => "Working",
            "completed" => "Done",
            "failed" => "Failed",
            "blocked" => "Needs review",
            _ => "Queued",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub files: Vec<String>,
    #[serde(default, alias = "dependsOn")]
    pub depends_on: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    pub title: String,
    pub summary: String,
    pub tasks: Vec<Task>,
}
/// Chosen by the user independently of the planner's harness and model.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Worker {
    pub provider: String,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub thinking: Option<bool>,
    #[serde(default)]
    pub model_settings: std::collections::HashMap<String, String>,
}

/// Display projection only: retain the original response for plan validation
/// and storage. A pending marker prefix is held across arbitrary UTF-8 chunks.
#[derive(Default)]
pub struct PlanProse {
    hidden: bool,
    pending: String,
}
impl PlanProse {
    pub fn push(&mut self, text: &str) -> String {
        if self.pending.is_empty() && !text.contains('<') {
            return if self.hidden {
                String::new()
            } else {
                text.to_owned()
            };
        }
        let mut prose = String::new();
        for ch in text.chars() {
            self.pending.push(ch);
            let marker = if self.hidden {
                "</monocode_orchestration>"
            } else {
                "<monocode_orchestration>"
            };
            if self.pending == marker {
                self.hidden = !self.hidden;
                self.pending.clear();
            } else {
                while !marker.starts_with(&self.pending) {
                    let ch = self.pending.remove(0);
                    if !self.hidden {
                        prose.push(ch);
                    }
                }
            }
        }
        prose
    }
    pub fn finish(&mut self) -> String {
        if self.hidden {
            self.pending.clear();
            String::new()
        } else {
            std::mem::take(&mut self.pending)
        }
    }
}
pub const INSTRUCTIONS: &str = r#"Prepare an orchestration plan for the user's request. Inspect the project with read-only tools. Do not edit or launch workers yet. The user will review and start the plan in MonoCode.
Return a short explanation followed by exactly one JSON block between <monocode_orchestration> and </monocode_orchestration>.
Schema: {"title":"short title","summary":"approach","tasks":[{"id":"task-1","title":"assignment title","prompt":"complete self-contained instructions, validation and expected report","files":["src/path"],"depends_on":[]}]}
Use 1 to 12 assignments, unique ASCII IDs, exact project-relative file or directory scopes ('.' for the whole project), and dependency IDs. Independent assignments may run concurrently (up to four); overlapping scopes run serially. Workers use the user's selected worker harness and model, independently of the planner, and retain the lead's access policy. Include verification in the assignments. Never claim that workers have already started."#;
pub fn parse(text: &str) -> Result<Plan, String> {
    let body = text
        .split_once("<monocode_orchestration>")
        .and_then(|(_, s)| s.split_once("</monocode_orchestration>").map(|(s, _)| s))
        .ok_or("The response did not include a task plan. Retry Orchestrator to prepare one.")?;
    if body.len() > 256 * 1024 {
        return Err("Task plan is too large.".into());
    }
    let plan: Plan =
        serde_json::from_str(body.trim()).map_err(|e| format!("Invalid task plan: {e}"))?;
    validate(&plan)?;
    Ok(plan)
}
pub fn validate(plan: &Plan) -> Result<(), String> {
    if plan.title.trim().is_empty()
        || plan.title.len() > 160
        || plan.summary.len() > 4_000
        || plan.tasks.is_empty()
        || plan.tasks.len() > 12
    {
        return Err("Provide a title and 1–12 assignments.".into());
    }
    let mut ids = HashSet::new();
    for task in &plan.tasks {
        if task.id.is_empty()
            || task.id.len() > 64
            || !task
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !ids.insert(task.id.as_str())
        {
            return Err(
                "Task IDs must be unique and contain only letters, numbers, '-' and '_'.".into(),
            );
        }
        if task.title.trim().is_empty()
            || task.title.len() > 160
            || task.prompt.trim().is_empty()
            || task.prompt.len() > 30_000
            || task.files.is_empty()
            || task.files.len() > 64
            || task.depends_on.len() > 12
        {
            return Err(format!(
                "Assignment {} needs a title, instructions and file scopes.",
                task.id
            ));
        }
        for file in &task.files {
            if file.trim().is_empty()
                || file.len() > 512
                || file.contains('\\')
                || file.contains(':')
                || Path::new(file).is_absolute()
                || Path::new(file).components().any(|c| {
                    matches!(
                        c,
                        Component::ParentDir | Component::RootDir | Component::Prefix(_)
                    )
                })
            {
                return Err(format!("Invalid file scope: {file}"));
            }
        }
    }
    let mut completed = HashSet::new();
    loop {
        let before = completed.len();
        for task in &plan.tasks {
            if task
                .depends_on
                .iter()
                .all(|id| completed.contains(id.as_str()))
            {
                completed.insert(task.id.as_str());
            }
        }
        if completed.len() == plan.tasks.len() {
            return Ok(());
        }
        if completed.len() == before {
            return Err("Task dependencies contain a cycle or unknown task ID.".into());
        }
    }
}
pub fn overlaps(a: &[String], b: &[String]) -> bool {
    a.iter().any(|a| {
        b.iter().any(|b| {
            let a: Vec<_> = Path::new(a)
                .components()
                .filter(|c| *c != Component::CurDir)
                .collect();
            let b: Vec<_> = Path::new(b)
                .components()
                .filter(|c| *c != Component::CurDir)
                .collect();
            a.is_empty() || b.is_empty() || a.starts_with(&b) || b.starts_with(&a)
        })
    })
}
pub fn worker_prompt(task: &Task, previous: &str) -> String {
    format!(
        "You are completing assignment {} in a MonoCode orchestration.\n{}\n\n{}\n\nWrite only within these project-relative scopes: {}. Other agents may work in this checkout; preserve their changes and do not reset the repository. If you need a change outside your scopes, report the blocker. Run focused checks and report your changes, validation and any remaining issues.\n\nDependency reports:\n{}",
        task.id,
        task.title,
        task.prompt,
        task.files.join(", "),
        previous
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    fn task(id: &str, deps: &[&str], file: &str) -> Task {
        Task {
            id: id.into(),
            title: id.into(),
            prompt: "Work".into(),
            files: vec![file.into()],
            depends_on: deps.iter().map(|s| (*s).into()).collect(),
        }
    }
    #[test]
    fn plan_prose_preserves_text_and_hides_protocol_at_every_utf8_boundary() {
        let raw = "Préparing 🧭\n<monocode_orchestration>{\"secret\":\"PAYLOAD\"}</monocode_orchestration>Review the plan.";
        for split in (0..=raw.len()).filter(|i| raw.is_char_boundary(*i)) {
            let mut filter = PlanProse::default();
            let mut visible = filter.push(&raw[..split]);
            assert!(!visible.contains("PAYLOAD") && !visible.contains("<monocode"));
            visible.push_str(&filter.push(&raw[split..]));
            visible.push_str(&filter.finish());
            assert_eq!(visible, "Préparing 🧭\nReview the plan.", "split {split}");
        }
        let mut filter = PlanProse::default();
        let visible: String = raw.chars().map(|ch| filter.push(&ch.to_string())).collect();
        assert_eq!(visible, "Préparing 🧭\nReview the plan.");
        assert!(filter.finish().is_empty());
    }
    #[test]
    fn plan_prose_keeps_ordinary_markup_and_hides_truncated_payloads() {
        for raw in ["Use <div> and a < b.", "Ends in <", "Nothing special 🧭"] {
            let mut filter = PlanProse::default();
            let mut visible = filter.push(raw);
            visible.push_str(&filter.finish());
            assert_eq!(visible, raw);
        }
        let mut filter = PlanProse::default();
        assert_eq!(
            filter.push("Explain.<monocode_orchestration>{broken JSON"),
            "Explain."
        );
        assert!(filter.finish().is_empty());
    }
    #[test]
    fn saved_worker_without_thinking_fields_remains_compatible() {
        let worker: Worker = serde_json::from_value(
            serde_json::json!({"provider":"opencode","model":"vendor/model"}),
        )
        .unwrap();
        assert!(
            worker.effort.is_none()
                && worker.thinking.is_none()
                && worker.model_settings.is_empty()
        );
    }
    #[test]
    fn rejects_cycles_unknown_dependencies_and_scope_escapes() {
        let mut plan = Plan {
            title: "Work".into(),
            summary: String::new(),
            tasks: vec![task("a", &["b"], "src"), task("b", &["a"], "tests")],
        };
        assert!(validate(&plan).is_err());
        plan.tasks[1].depends_on.clear();
        assert!(validate(&plan).is_ok());
        plan.tasks[1].files = vec!["../elsewhere".into()];
        assert!(validate(&plan).is_err());
        assert!(overlaps(&["src".into()], &["src/main.rs".into()]));
        assert!(!overlaps(&["src".into()], &["src2/main.rs".into()]));
        assert!(overlaps(&["./src".into()], &["src/main.rs".into()]));
        assert!(overlaps(&["./".into()], &["tests".into()]));
    }
}
