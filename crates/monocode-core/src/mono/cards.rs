use crate::project_appearance::MASCOTS;
use serde_json::{json, Value};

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

/// The start of a peer's answer for its card, followed by `…` when cut. Lines
/// are bounded too, since a short answer can still be very tall. The whole
/// answer stays in `PeerRequest::answer` and the message relayed to the asker.
pub fn peer_answer_preview(answer: &str) -> String {
    const MAX_CHARS: usize = 1_200;
    const MAX_LINES: usize = 20;
    let chars = answer.char_indices().nth(MAX_CHARS).map(|(at, _)| at);
    let lines = answer
        .match_indices('\n')
        .nth(MAX_LINES - 1)
        .map(|(at, _)| at);
    match chars.into_iter().chain(lines).min() {
        Some(end) => format!("{}…", answer[..end].trim_end()),
        None => answer.into(),
    }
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
        card["answer"] = json!(peer_answer_preview(answer));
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

/// Resolves the answer for a `choices` card at row index `target_at`.
///
/// Prefers the card's own recorded `"chosen"` field. For unanswered cards (or
/// legacy transcripts without `"chosen"`), falls back to the first unclaimed
/// user reply after the card, skipping replies that were produced by clicking
/// another `choices` card so answering one card never settles its siblings.
pub fn resolve_choices_answer(
    rows: &[crate::transcript::Row],
    target_at: usize,
    target_value: &Value,
    pending: &[(Option<&str>, &str)],
) -> Option<String> {
    if let Some(chosen) = target_value["chosen"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
    {
        return Some(chosen.to_owned());
    }
    let target_id = target_value["id"].as_str().filter(|s| !s.trim().is_empty());
    if let Some(id) = target_id {
        if let Some((_, text)) = pending.iter().find(|(cid, _)| *cid == Some(id)) {
            return Some((*text).to_owned());
        }
    }

    let mut user_replies: Vec<(usize, String)> = Vec::new();
    let mut answered_cards: Vec<(usize, Option<String>, String)> = Vec::new();
    let mut at = 0;
    while at < rows.len() {
        let mut end = at + 1;
        while end < rows.len() && !rows[end].first {
            end += 1;
        }
        let role = rows[at].role.as_str();
        if role == "user" {
            let text: String = rows[at..end].iter().map(|r| r.text.as_str()).collect();
            user_replies.push((at, text));
        } else if role == "mono-card" {
            let raw: String = rows[at..end].iter().map(|r| r.text.as_str()).collect();
            if raw.contains("\"choices\"") && raw.contains("\"chosen\"") {
                if let Ok(card) = serde_json::from_str::<Value>(&raw) {
                    if card["type"] == "choices" {
                        if let Some(chosen) =
                            card["chosen"].as_str().filter(|s| !s.trim().is_empty())
                        {
                            let expected = card["chosenMessage"]
                                .as_str()
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or(chosen)
                                .to_owned();
                            let id = card["id"]
                                .as_str()
                                .filter(|s| !s.trim().is_empty())
                                .map(str::to_owned);
                            answered_cards.push((at, id, expected));
                        }
                    }
                }
            }
        }
        at = end;
    }

    let mut claimed_users = vec![false; user_replies.len()];
    let mut claimed_pending = vec![false; pending.len()];
    for (card_at, card_id, expected) in &answered_cards {
        let expected_trimmed = expected.trim();
        if let Some(u_ix) = user_replies
            .iter()
            .enumerate()
            .position(|(ix, (row_at, text))| {
                !claimed_users[ix] && *row_at > *card_at && text.trim() == expected_trimmed
            })
        {
            claimed_users[u_ix] = true;
            continue;
        }
        if let Some(p_ix) = pending.iter().enumerate().position(|(ix, (cid, text))| {
            !claimed_pending[ix]
                && ((card_id.is_some() && *cid == card_id.as_deref())
                    || (cid.is_none() && text.trim() == expected_trimmed))
        }) {
            claimed_pending[p_ix] = true;
        }
    }

    if let Some((_, text)) = user_replies
        .iter()
        .enumerate()
        .find(|(ix, (row_at, _))| !claimed_users[*ix] && *row_at > target_at)
        .map(|(_, reply)| reply)
    {
        return Some(text.clone());
    }

    pending
        .iter()
        .enumerate()
        .find(|(ix, (cid, _))| !claimed_pending[*ix] && cid.is_none())
        .map(|(_, (_, text))| (*text).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transcript::Row;

    fn msg_row(role: &str, text: &str) -> Row {
        Row {
            role: role.into(),
            text: text.into(),
            first: true,
            sent_at: None,
        }
    }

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
    fn peer_answer_preview_bounds_length_and_height() {
        let short = "First paragraph.\n\nSecond paragraph.";
        assert_eq!(peer_answer_preview(short), short);
        // Exactly at each limit nothing is cut.
        let wide = "é".repeat(1_200);
        assert_eq!(peer_answer_preview(&wide), wide);
        let tall = vec!["x"; 20].join("\n");
        assert_eq!(peer_answer_preview(&tall), tall);

        assert_eq!(peer_answer_preview(&format!("{wide}é")), format!("{wide}…"));
        assert_eq!(
            peer_answer_preview(&format!("{tall}\nx")),
            format!("{tall}…")
        );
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
        assert!(parse(&json!({
            "type": "choices",
            "options": [{"label": "Bad", "exec": "rm -rf /"}]
        }))
        .is_err());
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

    #[test]
    fn resolve_choices_answer_keeps_sibling_cards_independent() {
        let card1 = json!({
            "id": "c1",
            "type": "choices",
            "question": "Kenning?",
            "options": ["Commit locally", "Discard"],
            "chosen": "Commit locally",
            "chosenMessage": "Kenning?\nCommit locally"
        });
        let card2 = json!({
            "id": "c2",
            "type": "choices",
            "question": "MonoCode?",
            "options": ["Hand off", "Leave local"]
        });

        // While card 1's reply is still queued in pending, card 2 stays unanswered.
        let rows_pending = [
            msg_row("assistant", "Two decisions:"),
            msg_row("mono-card", &card1.to_string()),
            msg_row("mono-card", &card2.to_string()),
        ];
        let pending = [(Some("c1"), "Kenning?\nCommit locally")];
        assert_eq!(
            resolve_choices_answer(&rows_pending, 1, &card1, &pending).as_deref(),
            Some("Commit locally")
        );
        assert_eq!(
            resolve_choices_answer(&rows_pending, 2, &card2, &pending),
            None
        );

        // Once card 1's reply lands as a user row, card 1 claims it and card 2 stays unanswered.
        let rows_dispatched = [
            msg_row("assistant", "Two decisions:"),
            msg_row("mono-card", &card1.to_string()),
            msg_row("mono-card", &card2.to_string()),
            msg_row("user", "Kenning?\nCommit locally"),
            msg_row("assistant", "Committed."),
        ];
        assert_eq!(
            resolve_choices_answer(&rows_dispatched, 1, &card1, &[]).as_deref(),
            Some("Commit locally")
        );
        assert_eq!(
            resolve_choices_answer(&rows_dispatched, 2, &card2, &[]),
            None
        );

        // A later custom typed reply from the user settles the remaining unanswered card 2.
        let mut rows_custom = rows_dispatched.to_vec();
        rows_custom.push(msg_row("user", "Leave MonoCode alone for now"));
        assert_eq!(
            resolve_choices_answer(&rows_custom, 1, &card1, &[]).as_deref(),
            Some("Commit locally")
        );
        assert_eq!(
            resolve_choices_answer(&rows_custom, 2, &card2, &[]).as_deref(),
            Some("Leave MonoCode alone for now")
        );
    }

    #[test]
    fn resolve_choices_answer_handles_reverse_order_and_duplicate_labels() {
        // Card 2 answered first while Card 1 stays open.
        let card1 = json!({
            "id": "c1",
            "type": "choices",
            "options": ["Yes", "No"]
        });
        let card2 = json!({
            "id": "c2",
            "type": "choices",
            "options": ["Yes", "No"],
            "chosen": "Yes"
        });
        let rows = [
            msg_row("mono-card", &card1.to_string()),
            msg_row("mono-card", &card2.to_string()),
            msg_row("user", "Yes"),
        ];
        assert_eq!(resolve_choices_answer(&rows, 0, &card1, &[]), None);
        assert_eq!(
            resolve_choices_answer(&rows, 1, &card2, &[]).as_deref(),
            Some("Yes")
        );

        // Answering a later card 3 does not settle an earlier unanswered card 1.
        let card3 = json!({
            "id": "c3",
            "type": "choices",
            "options": ["Ship", "Hold"],
            "chosen": "Ship"
        });
        let rows_with_third = [
            msg_row("mono-card", &card1.to_string()),
            msg_row("mono-card", &card2.to_string()),
            msg_row("user", "Yes"),
            msg_row("mono-card", &card3.to_string()),
            msg_row("user", "Ship"),
        ];
        assert_eq!(
            resolve_choices_answer(&rows_with_third, 0, &card1, &[]),
            None
        );
        assert_eq!(
            resolve_choices_answer(&rows_with_third, 1, &card2, &[]).as_deref(),
            Some("Yes")
        );
        assert_eq!(
            resolve_choices_answer(&rows_with_third, 3, &card3, &[]).as_deref(),
            Some("Ship")
        );
    }

    #[test]
    fn resolve_choices_answer_preserves_legacy_positional_fallback() {
        let legacy = json!({
            "id": "legacy",
            "type": "choices",
            "options": ["Review it", "Wait"]
        });
        let rows = [
            msg_row("mono-card", &legacy.to_string()),
            msg_row("user", "Run only integration tests"),
        ];
        assert_eq!(
            resolve_choices_answer(&rows, 0, &legacy, &[]).as_deref(),
            Some("Run only integration tests")
        );
    }
}
