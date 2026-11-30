use serde_json::Value;
/// Reject misspelled fields and ambiguous types before any app mutation.
pub fn validate(action: &str, input: &Value) -> Result<(), String> {
    if action == "monos.create" {
        return Err(
            "Only the user can create a Mono. Use monos.propose to show a proposal card in chat."
                .into(),
        );
    }
    let fields = match action {
        "models.list" | "soul.read" | "habits.list" | "monos.list" => "",
        "sessions.list" | "folders.list" | "worktrees.list" => "project",
        "sessions.read" => "sessionId project before limit maxChars charOffset",
        "sessions.start" => {
            "prompt project harness model modelSettings effort runtimeMode title draft reveal workspaceMode worktreeBase worktreeCwd placement besideSessionId notifyOnComplete"
        }
        "sessions.send" => "sessionId prompt project notifyOnComplete",
        "sessions.draft" => "sessionId prompt project",
        "sessions.stop" | "sessions.archive" | "sessions.delete" => "sessionId project",
        "worktrees.create" => "branch base existing project",
        "folders.move" => "sessionId folderId newFolderName project",
        "notes.list" => "limit offset",
        "notes.read" => "id",
        "notes.write" => "id title body tags",
        "artifacts.list" => "kind limit offset",
        "artifacts.read" => "id",
        "artifacts.write" => "id kind title body summary",
        "soul.update" => "text expectedHash",
        "memory.read" => "topic",
        "memory.search" => "query since",
        "memory.add" => "fact topic until",
        "memory.replace" => "find fact topic until",
        "memory.remove" => "find topic",
        "habits.add" => "name instructions schedule",
        "habits.update" => "id name instructions schedule enabled",
        "habits.run" | "habits.remove" => "id",
        "monos.propose" => {
            "name purpose template soul projects mascot color harness model effort note"
        }
        "monos.ask" => "to subject body",
        "monos.handoff" => "to subject body notifyOnComplete",
        "chat.card" => {
            "type repo number note sessionId options question multi name instructions schedule"
        }
        _ => return Err("Unknown app action. Run app help".into()),
    };
    for (key, value) in input.as_object().ok_or("Input must be an object")? {
        if !fields.split_whitespace().any(|f| f == key) {
            return Err(format!("{action} does not take {key}"));
        }
        if [
            "draft",
            "reveal",
            "notifyOnComplete",
            "existing",
            "enabled",
            "multi",
        ]
        .contains(&key.as_str())
            && !value.is_boolean()
        {
            return Err(format!("{key} must be true or false"));
        }
        if ["limit", "offset", "maxChars", "charOffset", "number"].contains(&key.as_str())
            && value.as_u64().is_none()
        {
            return Err(format!("{key} must be a non-negative integer"));
        }
        if key == "before" && !value.is_string() && value.as_u64().is_none() {
            return Err("before must be a turn ID".into());
        }
        if matches!(key.as_str(), "id" | "sessionId" | "besideSessionId")
            && !value.is_string()
            && value.as_u64().is_none()
        {
            return Err(format!("{key} must be an ID"));
        }
        if key == "color" && !value.is_string() && value.as_u64().is_none() {
            return Err("color must be a hex string (#rrggbb) or 24-bit integer".into());
        }
        if ![
            "draft",
            "reveal",
            "notifyOnComplete",
            "existing",
            "enabled",
            "multi",
            "before",
            "limit",
            "offset",
            "maxChars",
            "charOffset",
            "number",
            "id",
            "sessionId",
            "besideSessionId",
            "modelSettings",
            "schedule",
            "tags",
            "options",
            "projects",
            "color",
        ]
        .contains(&key.as_str())
            && !value.is_string()
        {
            return Err(format!("{key} must be text"));
        }
    }
    if input.get("modelSettings").is_some_and(|value| {
        value
            .as_object()
            .is_none_or(|values| values.values().any(|v| !v.is_string()))
    }) {
        return Err("modelSettings must be an object of strings".into());
    }
    if input["draft"] == true && input["notifyOnComplete"] == true {
        return Err("An unsent draft cannot send a completion notification".into());
    }
    if input.get("runtimeMode").is_some_and(|v| {
        !matches!(
            v.as_str(),
            Some("read-only" | "supervised" | "auto-accept-edits" | "auto" | "full-access")
        )
    }) {
        return Err("Unknown runtimeMode".into());
    }
    if input
        .get("workspaceMode")
        .is_some_and(|v| !matches!(v.as_str(), Some("current" | "checkout" | "worktree")))
    {
        return Err("workspaceMode must be current or worktree".into());
    }
    if input
        .get("placement")
        .is_some_and(|v| !matches!(v.as_str(), Some("tab" | "right" | "down")))
    {
        return Err("placement must be tab, right or down".into());
    }
    if input.get("besideSessionId").is_some()
        && !matches!(input["placement"].as_str(), Some("right" | "down"))
    {
        return Err("besideSessionId requires placement right or down".into());
    }
    if input.get("tags").is_some_and(|v| {
        v.as_array().is_none_or(|a| {
            a.len() > crate::notes::MAX_TAGS
                || a.iter().any(|v| {
                    v.as_str()
                        .is_none_or(|s| s.len() > crate::notes::MAX_TAG_LENGTH)
                })
        })
    }) {
        return Err("tags must be an array of up to 20 short strings".into());
    }
    if input.get("projects").is_some_and(|v| {
        v.as_array()
            .is_none_or(|a| a.len() > 20 || a.iter().any(|p| p.as_str().is_none()))
    }) {
        return Err("projects must be an array of up to 20 project paths".into());
    }
    if let Some(template) = input.get("template").and_then(Value::as_str) {
        if super::templates::find(template).is_none() {
            return Err(format!(
                "Unknown template \"{template}\". Available templates: {}",
                super::templates::ids().join(", ")
            ));
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn validates_before_mutation() {
        assert!(validate("sessions.start", &json!({"prompt":"x","draft":"false"})).is_err());
        assert!(validate("sessions.delete", &json!({"sessionId":1,"force":true})).is_err());
        assert!(validate("sessions.start", &json!({"runtimeMode":"unsafe"})).is_err());
        assert!(
            validate(
                "sessions.start",
                &json!({"prompt":"x","project":"/code","draft":true})
            )
            .is_ok()
        );
    }

    #[test]
    fn validates_fleet_and_proposal_actions() {
        let err = validate("monos.create", &json!({"name":"Bot"})).unwrap_err();
        assert!(err.contains("monos.propose"));
        assert!(validate("monos.list", &json!({})).is_ok());
        assert!(validate("monos.list", &json!({"extra":true})).is_err());
        assert!(validate(
            "monos.propose",
            &json!({"name":"PR Reviewer","purpose":"Review PRs","template":"pr-review","projects":["/repo"],"color":"#459cf7"})
        )
        .is_ok());
        assert!(validate("monos.propose", &json!({"template":"unknown"})).is_err());
        assert!(validate("monos.propose", &json!({"projects":"not-array"})).is_err());
        assert!(
            validate(
                "monos.ask",
                &json!({"to":"Release","subject":"CI","body":"Red?"})
            )
            .is_ok()
        );
        assert!(
            validate(
                "monos.handoff",
                &json!({"to":"Release","subject":"Cut","body":"Ship it","notifyOnComplete":true})
            )
            .is_ok()
        );
        assert!(validate(
            "chat.card",
            &json!({"type":"choices","question":"How?","multi":true,"options":[{"label":"A","recommended":true}]})
        )
        .is_ok());
        assert!(
            validate(
                "chat.card",
                &json!({"type":"choices","multi":"yes","options":["A"]})
            )
            .is_err()
        );
    }
}
