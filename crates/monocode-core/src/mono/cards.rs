use crate::project_appearance::MASCOTS;
use serde_json::{Value, json};

fn text(v: &Value, key: &str, max: usize) -> Result<String, String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= max)
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .ok_or_else(|| format!("Provide {key} under {max} characters"))
}

fn multiline_text(v: &Value, key: &str, max: usize) -> Result<String, String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= max)
        .map(str::to_owned)
        .ok_or_else(|| format!("Provide {key} under {max} characters"))
}

fn parse_color(v: &Value) -> Result<u32, String> {
    if let Some(n) = v.as_u64() {
        if n <= 0xffffff {
            return Ok(n as u32);
        }
        return Err("color must be a 24-bit RGB value".into());
    }
    let raw = v
        .as_str()
        .map(str::trim)
        .ok_or("color must be a hex string (#rrggbb) or 24-bit integer")?;
    let hex = raw
        .strip_prefix('#')
        .filter(|s| s.len() == 6)
        .ok_or("color must be a six-digit hex color like #459cf7")?;
    u32::from_str_radix(hex, 16)
        .map_err(|_| "color must be a six-digit hex color like #459cf7".into())
}

fn parse_choice_option(v: &Value) -> Result<Value, String> {
    if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 160 {
            return Err("Replies must contain 1–160 characters".into());
        }
        return Ok(Value::String(s.to_owned()));
    }
    let Some(obj) = v.as_object() else {
        return Err("Each option must be text or an object {label, detail?, recommended?}".into());
    };
    if obj
        .keys()
        .any(|k| !matches!(k.as_str(), "label" | "detail" | "recommended"))
    {
        return Err("Option objects only allow label, detail, and recommended".into());
    }
    let label = text(v, "label", 160).map_err(|_| "Option label must be 1–160 characters")?;
    let mut out = json!({ "label": label });
    if v.get("detail").is_some() {
        out["detail"] = json!(text(v, "detail", 200)?);
    }
    if let Some(rec) = v.get("recommended") {
        let rec = rec
            .as_bool()
            .ok_or("Option recommended must be true or false")?;
        if rec {
            out["recommended"] = json!(true);
        }
    }
    Ok(out)
}

pub fn parse(v: &Value) -> Result<Value, String> {
    let kind = v
        .get("type")
        .and_then(Value::as_str)
        .ok_or("Card type must be pr, session, choices or habit")?;
    let allowed = match kind {
        "pr" => vec!["repo", "number", "note"],
        "session" => vec!["sessionId", "note"],
        "choices" => vec!["options", "question", "note", "multi"],
        "habit" => vec!["name", "instructions", "schedule", "note"],
        _ => return Err("Card type must be pr, session, choices or habit".into()),
    };
    if v.as_object()
        .ok_or("Provide a card object")?
        .keys()
        .any(|k| k != "type" && !allowed.contains(&k.as_str()))
    {
        return Err(format!("Unexpected {kind} card field"));
    }
    let mut result = match kind {
        "pr" => {
            let number = v
                .get("number")
                .and_then(Value::as_u64)
                .filter(|n| *n > 0)
                .ok_or("Provide a positive PR number")?;
            let repo = v.get("repo").map(|_| text(v, "repo", 140)).transpose()?;
            if repo.as_ref().is_some_and(|r| {
                r.split('/').count() != 2
                    || !r
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "._-/".contains(c))
                    || r.starts_with('/')
                    || r.ends_with('/')
            }) {
                return Err("repo must be owner/name".into());
            }
            json!({"type":"pr","number":number,"repo":repo})
        }
        "session" => {
            let session = v
                .get("sessionId")
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
                .filter(|n| *n > 0)
                .ok_or("Provide sessionId")?;
            json!({"type":"session","sessionId":session})
        }
        "choices" => {
            let options = v
                .get("options")
                .and_then(Value::as_array)
                .filter(|o| !o.is_empty() && o.len() <= 4)
                .ok_or("Choose 1–4 replies")?;
            let options = options
                .iter()
                .map(parse_choice_option)
                .collect::<Result<Vec<_>, _>>()?;
            let mut card = json!({"type":"choices","options":options});
            if v.get("question").is_some() {
                card["question"] = json!(text(v, "question", 240)?);
            }
            if let Some(multi) = v.get("multi") {
                let multi = multi.as_bool().ok_or("multi must be true or false")?;
                if multi {
                    card["multi"] = json!(true);
                }
            }
            card
        }
        "habit" => {
            let schedule: super::habits::Schedule =
                serde_json::from_value(v.get("schedule").cloned().ok_or("Provide schedule")?)
                    .map_err(|e| e.to_string())?;
            schedule.validate()?;
            json!({"type":"habit","name":text(v,"name",80)?,"instructions":text(v,"instructions",4000)?,"schedule":schedule})
        }
        _ => unreachable!(),
    };
    if v.get("note").is_some() {
        result["note"] = json!(text(v, "note", 280)?);
    }
    Ok(result)
}

/// Validates and normalizes `monos.propose` input into a `MonoProposal`,
/// resolving starter template defaults when `template` is supplied.
pub fn parse_mono_proposal(v: &Value) -> Result<super::MonoProposal, String> {
    let tpl = match v.get("template").and_then(Value::as_str) {
        Some(raw) => Some(super::templates::find(raw).ok_or_else(|| {
            format!(
                "Unknown template \"{raw}\". Available templates: {}",
                super::templates::ids().join(", ")
            )
        })?),
        None => None,
    };
    let name = if v.get("name").is_some() {
        text(v, "name", 40)?
    } else if let Some(t) = tpl {
        t.name.to_owned()
    } else {
        return Err("Provide name (1–40 characters) or a starter template".into());
    };
    let purpose = if v.get("purpose").is_some() {
        text(v, "purpose", 280)?
    } else if let Some(t) = tpl {
        t.purpose.to_owned()
    } else {
        return Err("Provide purpose (1–280 characters) or a starter template".into());
    };
    let soul = v
        .get("soul")
        .map(|_| multiline_text(v, "soul", 16_000))
        .transpose()?;
    let mascot = match v.get("mascot").and_then(Value::as_str) {
        Some(m) => {
            let m = m.trim().to_ascii_lowercase();
            if !MASCOTS.contains(&m.as_str()) {
                return Err(format!(
                    "Unknown mascot \"{m}\". Choose one of: {}",
                    MASCOTS.join(", ")
                ));
            }
            Some(m)
        }
        None => None,
    };
    let color = v.get("color").map(parse_color).transpose()?;
    let projects = match v.get("projects") {
        Some(raw) => raw
            .as_array()
            .ok_or("projects must be an array of project paths")?
            .iter()
            .map(|p| {
                p.as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .ok_or("Each project must be a non-empty path string".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?,
        None => Vec::new(),
    };
    let harness = v
        .get("harness")
        .map(|_| text(v, "harness", 40))
        .transpose()?;
    let model = v.get("model").map(|_| text(v, "model", 120)).transpose()?;
    let effort = v.get("effort").map(|_| text(v, "effort", 40)).transpose()?;
    let note = v.get("note").map(|_| text(v, "note", 280)).transpose()?;
    Ok(super::MonoProposal {
        name,
        purpose,
        template: tpl.map(|t| t.id.to_owned()),
        soul,
        projects,
        mascot,
        color,
        harness,
        model,
        effort,
        note,
    })
}

/// Builds the persisted `"mono-card"` JSON payload for a `monos.propose` offer.
pub fn mono_proposal_card(
    card_id: &str,
    proposal: &super::MonoProposal,
    mascot: &str,
    color: u32,
) -> Value {
    let mut card = json!({
        "id": card_id,
        "type": "mono",
        "name": proposal.name,
        "purpose": proposal.purpose,
        "mascot": mascot,
        "color": color,
        "projects": proposal.projects,
        "soulPreview": proposal.rendered_soul(),
        "status": "pending",
    });
    if let Some(template) = &proposal.template {
        card["template"] = json!(template);
    }
    if let Some(soul) = &proposal.soul {
        card["soul"] = json!(soul);
    }
    if let Some(harness) = &proposal.harness {
        card["harness"] = json!(harness);
    }
    if let Some(model) = &proposal.model {
        card["model"] = json!(model);
    }
    if let Some(effort) = &proposal.effort {
        card["effort"] = json!(effort);
    }
    if let Some(note) = &proposal.note {
        card["note"] = json!(note);
    }
    card
}

/// Builds the persisted `"mono-card"` JSON payload for an inter-Mono `monos.ask` or `monos.handoff`.
pub fn peer_request_card(req: &super::PeerRequest) -> Value {
    let purpose = match req.purpose {
        super::PeerPurpose::Question => "question",
        super::PeerPurpose::Handoff => "handoff",
    };
    let status = match req.status {
        super::PeerStatus::Pending => "pending",
        super::PeerStatus::Answered => "answered",
        super::PeerStatus::Failed => "failed",
    };
    let mut card = json!({
        "id": req.card_id,
        "type": "mono-request",
        "requestId": req.id,
        "purpose": purpose,
        "toMonoId": req.to_mono_id,
        "toMonoName": req.to_mono_name,
        "subject": req.subject,
        "body": req.body,
        "status": status,
    });
    if let Some(answer) = &req.answer {
        card["answer"] = json!(answer);
    }
    card
}

pub fn pull_request(cwd: &str, repo: Option<&str>, number: u64) -> Result<Value, String> {
    let binary = crate::scm::shell::resolve_gui_binary("gh").ok_or("GitHub CLI not found")?;
    let mut cmd = std::process::Command::new(binary);
    cmd.current_dir(cwd).args([
        "pr",
        "view",
        &number.to_string(),
        "--json",
        "title,state,url,isDraft,additions,deletions",
    ]);
    if let Some(repo) = repo {
        cmd.args(["--repo", repo]);
    }
    cmd.env("GH_PROMPT_DISABLED", "1");
    crate::scm::shell::apply_gui_env(&mut cmd);
    crate::process::configure_child(&mut cmd);
    let output = cmd.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(1000)
            .collect());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cards_validate_fields_and_do_not_accept_arbitrary_links_or_commands() {
        assert!(parse(&json!({"type":"pr","repo":"owner/repo;echo x","number":1})).is_err());
        assert!(parse(&json!({"type":"choices","options":["a"],"command":"rm"})).is_err());
        assert!(parse(&json!({"type":"choices","options":["a","b","c","d","e"]})).is_err());
        assert_eq!(
            parse(&json!({"type":"session","sessionId":"12"})).unwrap()["sessionId"],
            12
        );
        assert!(parse(&json!({"type":"habit","name":"Report","instructions":"Report builds","schedule":{"kind":"daily","time":"09:00"}})).is_ok());
    }

    #[test]
    fn choices_supports_rich_options_question_note_and_multi() {
        let card = parse(&json!({
            "type": "choices",
            "question": "How should we proceed?",
            "note": "PR #42 needs a decision",
            "multi": true,
            "options": [
                {"label": "Run tests", "detail": "cargo test -p monocode-core", "recommended": true},
                "Merge now"
            ]
        }))
        .unwrap();
        assert_eq!(card["question"], "How should we proceed?");
        assert_eq!(card["note"], "PR #42 needs a decision");
        assert_eq!(card["multi"], true);
        assert_eq!(card["options"][0]["label"], "Run tests");
        assert_eq!(card["options"][0]["recommended"], true);
        assert_eq!(card["options"][1], "Merge now");
        assert!(
            parse(&json!({
                "type": "choices",
                "options": [{"label": "Bad", "exec": "rm -rf /"}]
            }))
            .is_err()
        );
    }

    #[test]
    fn mono_proposal_parses_template_defaults_and_rejects_invalid_fields() {
        let tpl = parse_mono_proposal(&json!({"template": "pr-review"})).unwrap();
        assert_eq!(tpl.name, "PR Reviewer");
        assert_eq!(tpl.template.as_deref(), Some("pr-review"));
        assert!(tpl.rendered_soul().contains("Standing instructions"));

        let custom = parse_mono_proposal(&json!({
            "name": "Docs Guard",
            "purpose": "Keeps docs accurate",
            "mascot": "cat",
            "color": "#39c363",
            "projects": ["/repo/a"]
        }))
        .unwrap();
        assert_eq!(custom.color, Some(0x39c363));
        assert_eq!(custom.mascot.as_deref(), Some("cat"));
        assert!(
            parse_mono_proposal(&json!({"name": "Bad", "purpose": "x", "mascot": "unicorn"}))
                .is_err()
        );
        assert!(
            parse_mono_proposal(&json!({"name": "Bad", "purpose": "x", "color": "red"})).is_err()
        );
        assert!(parse_mono_proposal(&json!({})).is_err());
    }
}
