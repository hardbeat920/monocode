//! Fleet coordination (`monos.list`, `monos.propose`, `monos.ask`, `monos.handoff`),
//! owner-only Mono creation with Orca-style first-turn kickoff, and quiet card dismissal.
use super::*;
use monocode_core::mono::{
    CardOutcome, MonoProposal, PeerPurpose, PeerRequest, PeerStatus, cards, files, templates,
};
use monocode_core::time::now_ms;
use serde_json::{Value, json};
use std::path::Path;

pub(super) const MAX_PEER_DEPTH: u8 = 3;
pub(super) const MAX_PEER_REQUESTS_PER_TURN: usize = 5;
/// Characters of a peer's reply kept and relayed to the Mono that asked.
pub(super) const MAX_PEER_REPLY: usize = 6_000;

fn req_text(v: &Value, key: &str, max: usize) -> Result<String, String> {
    v.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= max)
        .map(str::to_owned)
        .ok_or_else(|| format!("Provide {key} (1–{max} characters)"))
}

impl Monos {
    pub(super) fn known_projects(&self, cx: &App) -> Vec<String> {
        let mut out = self
            .owner
            .upgrade()
            .map(|o| o.read(cx).workspace.projects.clone())
            .unwrap_or_default();
        for mono in &self.roster.monos {
            for project in &mono.projects {
                if !out.iter().any(|p| {
                    monocode_core::files::path_key(p) == monocode_core::files::path_key(project)
                }) {
                    out.push(project.clone());
                }
            }
        }
        out
    }

    fn resolve_proposal_projects(
        &self,
        caller: &Mono,
        requested: &[String],
        cx: &App,
    ) -> Result<Vec<String>, String> {
        if requested.is_empty() {
            return Ok(caller.projects.clone());
        }
        let known = self.known_projects(cx);
        let mut resolved = Vec::new();
        for item in requested {
            if let Some(exact) = known
                .iter()
                .find(|p| monocode_core::files::path_key(p) == monocode_core::files::path_key(item))
            {
                resolved.push(exact.clone());
                continue;
            }
            let by_name: Vec<&String> = known
                .iter()
                .filter(|p| {
                    Path::new(p)
                        .file_name()
                        .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(item))
                })
                .collect();
            if by_name.len() == 1 {
                resolved.push(by_name[0].clone());
            } else {
                return Err(format!(
                    "Project \"{item}\" is not an open MonoCode workspace project. Omit projects to inherit your own, or pass an exact workspace path."
                ));
            }
        }
        Ok(resolved)
    }

    pub(super) fn list_monos(&self, caller_id: &str, cx: &App) -> Value {
        let monos: Vec<Value> = self
            .roster
            .monos
            .iter()
            .map(|m| {
                let soul = files::read(&self.root, &m.id, None, "SOUL.md")
                    .ok()
                    .and_then(|f| f.text);
                let purpose = templates::summarize_soul(soul.as_deref());
                let status = self
                    .chats
                    .get(&m.id)
                    .map(|v| v.read(cx).mono_status(cx))
                    .unwrap_or("idle");
                json!({
                    "id": m.id,
                    "name": m.label(),
                    "mascot": m.mascot,
                    "color": format!("#{:06x}", m.color),
                    "projects": m.projects,
                    "purpose": purpose,
                    "status": status,
                    "isSelf": m.id == caller_id,
                })
            })
            .collect();
        json!({
            "monos": monos,
            "templates": templates::TEMPLATES.iter().map(|t| json!({
                "id": t.id,
                "name": t.name,
                "mascot": t.mascot,
                "purpose": t.purpose,
            })).collect::<Vec<_>>(),
        })
    }

    pub(super) fn propose_mono(
        &mut self,
        call_session: i64,
        caller: &Mono,
        input: &Value,
        cx: &mut Context<Self>,
    ) -> Result<Value, String> {
        let mut proposal = cards::parse_mono_proposal(input)?;
        if self.roster.has_name(&proposal.name) {
            return Err(format!(
                "A Mono named \"{}\" already exists. Check monos.list or choose a different name.",
                proposal.name
            ));
        }
        proposal.projects = self.resolve_proposal_projects(caller, &proposal.projects, cx)?;
        let (mascot, color) = self.roster.preview_appearance(&proposal);
        let card_id = mono::new_id();
        let card = cards::mono_proposal_card(&card_id, &proposal, &mascot, color);
        self.hold_card(call_session, &caller.id, card);
        self.save(cx);
        Ok(json!({
            "offered": true,
            "cardId": card_id,
            "name": proposal.name,
            "mascot": mascot,
            "projects": proposal.projects,
            "message": format!(
                "Proposal card shown for Mono \"{}\". Only the user can create it; wait for them to accept or dismiss the card.",
                proposal.name
            ),
        }))
    }

    pub(super) fn peer_request(
        &mut self,
        call_session: i64,
        caller: &Mono,
        purpose: PeerPurpose,
        input: &Value,
        cx: &mut Context<Self>,
    ) -> Result<Value, String> {
        let to = req_text(input, "to", 120)?;
        let subject = req_text(input, "subject", 160)?;
        let body = req_text(input, "body", 8_000)?;
        let notify_on_complete = input
            .get("notifyOnComplete")
            .and_then(Value::as_bool)
            .unwrap_or(purpose == PeerPurpose::Question);
        let target = self.roster.resolve_peer(&to, &caller.id)?.clone();

        let caller_depth = self
            .inflight
            .get(&caller.id)
            .map(|m| m.peer_depth)
            .unwrap_or_else(|| {
                if self.running.contains_key(&call_session) {
                    1
                } else {
                    0
                }
            });
        if caller_depth >= MAX_PEER_DEPTH {
            return Err(format!(
                "Maximum Mono delegation depth ({MAX_PEER_DEPTH}) reached; report back to the user instead."
            ));
        }
        let turn_key = (
            caller.id.clone(),
            self.chats
                .get(&caller.id)
                .map(|v| v.read(cx).mono_turn)
                .unwrap_or(call_session as u64),
        );
        let count = self.peer_turn_counts.entry(turn_key).or_insert(0);
        if *count >= MAX_PEER_REQUESTS_PER_TURN {
            return Err(format!(
                "Maximum peer requests ({MAX_PEER_REQUESTS_PER_TURN}) reached in this turn; wait for answers or report to the user."
            ));
        }
        *count += 1;
        if self.peer_turn_counts.len() > 256 {
            self.peer_turn_counts.clear();
        }

        let req_id = mono::new_id();
        let card_id = mono::new_id();
        let next_depth = caller_depth.saturating_add(1);
        let req = PeerRequest {
            id: req_id.clone(),
            card_id: card_id.clone(),
            from_mono_id: caller.id.clone(),
            to_mono_id: target.id.clone(),
            to_mono_name: target.label(),
            purpose,
            subject: subject.clone(),
            body: body.clone(),
            depth: next_depth,
            notify_on_complete,
            status: PeerStatus::Pending,
            answer: None,
            created_at: now_ms(),
            settled_at: None,
        };
        let card = cards::peer_request_card(&req);
        self.roster.peer_requests.push(req);
        self.roster.prune_peer_requests();
        self.hold_card(call_session, &caller.id, card);

        let from_name = caller.label();
        let prompt = match purpose {
            PeerPurpose::Question => format!(
                "[Mono request from {from_name} · Question]\nSubject: {subject}\n\n{body}\n\nAnswer concisely for {from_name}; your final reply will be returned automatically."
            ),
            PeerPurpose::Handoff => format!(
                "[Mono handoff from {from_name}]\nSubject: {subject}\n\n{body}\n\nYou now own this work. Handle it here and report progress to the user."
            ),
        };
        self.ensure_chat(&target.id, cx);
        self.enqueue_peer(&target.id, prompt, Some(req_id.clone()), next_depth, cx);

        Ok(json!({
            "requestId": req_id,
            "cardId": card_id,
            "to": target.label(),
            "toId": target.id,
            "purpose": match purpose {
                PeerPurpose::Question => "question",
                PeerPurpose::Handoff => "handoff",
            },
            "status": "pending",
        }))
    }

    pub(super) fn enqueue_peer(
        &mut self,
        id: &str,
        text: String,
        peer_request_id: Option<String>,
        peer_depth: u8,
        cx: &mut Context<Self>,
    ) {
        if let Some(mono) = self.roster.get_mut(id) {
            mono.outbox.push(Message {
                id: mono::new_id(),
                text,
                sent_at: Some(now_ms()),
                internal: true,
                error: None,
                attachments: Vec::new(),
                peer_request_id,
                peer_depth,
                source_card_id: None,
            });
            self.save(cx);
            self.configure_chat(id, cx);
            self.dispatch(id, cx);
        }
    }

    pub(super) fn settle_peer_request(
        &mut self,
        responder_id: &str,
        request_id: &str,
        ok: bool,
        reply: String,
        cx: &mut Context<Self>,
    ) {
        let Some(req) = self.roster.peer_requests.iter_mut().find(|r| {
            r.id == request_id && r.to_mono_id == responder_id && r.status == PeerStatus::Pending
        }) else {
            return;
        };
        let answer_text = if reply.trim().is_empty() {
            if ok {
                "Done.".to_string()
            } else {
                "The peer Mono could not complete this request.".to_string()
            }
        } else {
            reply.trim().chars().take(MAX_PEER_REPLY).collect()
        };
        req.status = if ok {
            PeerStatus::Answered
        } else {
            PeerStatus::Failed
        };
        req.answer = Some(answer_text.clone());
        req.settled_at = Some(now_ms());
        let settled = req.clone();
        self.roster.prune_peer_requests();
        self.save(cx);
        self.refresh_cards_for(&settled.from_mono_id, cx);

        if settled.purpose == PeerPurpose::Question || settled.notify_on_complete {
            let followup = if ok {
                format!(
                    "[Mono answer from {}]\nSubject: {}\n\n{}\n\nUse this answer to continue or finish your response to the user.",
                    settled.to_mono_name, settled.subject, answer_text
                )
            } else {
                format!(
                    "[Mono request failed from {}]\nSubject: {}\n\n{}\n\nReport this limitation to the user or handle it directly.",
                    settled.to_mono_name, settled.subject, answer_text
                )
            };
            self.ensure_chat(&settled.from_mono_id, cx);
            self.enqueue_peer(
                &settled.from_mono_id,
                followup,
                None,
                settled.depth.saturating_sub(1),
                cx,
            );
        }
    }

    /// Owner-only Mono creation triggered by clicking **Create Mono** on a proposal card.
    /// Immediately seeds `SOUL.md`, ensures the chat session, and dispatches an Orca-style
    /// hidden first-turn kickoff so the new Mono greets the user in one short sentence.
    pub(super) fn create_from_card(
        &mut self,
        proposer_id: &str,
        card_id: &str,
        mut proposal: MonoProposal,
        cx: &mut Context<Self>,
    ) -> Result<String, String> {
        if let Some(CardOutcome::Created { mono_id }) = self
            .roster
            .get(proposer_id)
            .and_then(|m| m.card_outcomes.get(card_id))
        {
            return Ok(mono_id.clone());
        }
        if proposal.projects.is_empty()
            && let Some(proposer) = self.roster.get(proposer_id)
        {
            proposal.projects = proposer.projects.clone();
        }
        let soul_text = proposal.rendered_soul();
        let purpose = proposal.purpose.clone();
        let new_id = self
            .roster
            .create_from_proposal(card_id, &proposal)?
            .id
            .clone();

        if let Err(err) = files::save(&self.root, &new_id, None, "SOUL.md", &soul_text, None) {
            self.roster.monos.retain(|m| m.id != new_id);
            return Err(err);
        }

        // Inherit proposer's provider/model unless explicitly requested on the proposal.
        let inherited = self.chats.get(proposer_id).map(|chat| {
            let view = chat.read(cx);
            (
                Some(view.summary.provider.clone()),
                view.mono_model(),
                view.settings.effort.clone(),
            )
        });
        let harness = proposal
            .harness
            .clone()
            .or_else(|| inherited.as_ref().and_then(|v| v.0.clone()));
        let model = proposal
            .model
            .clone()
            .or_else(|| inherited.as_ref().and_then(|v| v.1.clone()));
        let effort = proposal
            .effort
            .clone()
            .or_else(|| inherited.as_ref().and_then(|v| v.2.clone()));
        if harness.is_some() || model.is_some() || effort.is_some() {
            self.pending_chat_configs.insert(
                new_id.clone(),
                PendingChatConfig {
                    harness,
                    model,
                    effort,
                },
            );
        }

        if let Some(proposer) = self.roster.get_mut(proposer_id) {
            proposer.card_outcomes.insert(
                card_id.to_string(),
                CardOutcome::Created {
                    mono_id: new_id.clone(),
                },
            );
        }

        self.save(cx);
        self.refresh_cards_for(proposer_id, cx);
        self.ensure_chat(&new_id, cx);

        // Orca-style hidden first-turn kickoff: one short friendly sentence, no tool calls.
        let kickoff = format!(
            "You were just created to help with: {purpose}. Run no tools and read no files on this turn. Reply with one short, friendly sentence greeting the user and asking what they want you to start on first. Do not restate your name, give a feature tour, or list capabilities."
        );
        self.enqueue(&new_id, kickoff, Vec::new(), true, cx);
        self.changed(cx);
        Ok(new_id)
    }

    pub(super) fn dismiss_card(
        &mut self,
        mono_id: &str,
        card_id: &str,
        kind: &str,
        label: &str,
        cx: &mut Context<Self>,
    ) {
        if let Some(mono) = self.roster.get_mut(mono_id) {
            if matches!(
                mono.card_outcomes.get(card_id),
                Some(
                    CardOutcome::Created { .. }
                        | CardOutcome::StartedHabit { .. }
                        | CardOutcome::Dismissed
                )
            ) {
                return;
            }
            mono.card_outcomes
                .insert(card_id.to_string(), CardOutcome::Dismissed);
        }
        self.save(cx);
        self.refresh_cards_for(mono_id, cx);
        let note = format!(
            "[Card answer] User dismissed the {kind} proposal \"{label}\" (Not now). Do not create it or re-offer it unless asked."
        );
        self.enqueue(mono_id, note, Vec::new(), true, cx);
    }

    pub(super) fn prefill_habit_from_card(&mut self, value: &Value, cx: &mut Context<Self>) {
        self.clear_habit_fields();
        let name = value["name"].as_str().unwrap_or_default().to_string();
        let instructions = value["instructions"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let schedule = serde_json::from_value::<habits::Schedule>(value["schedule"].clone())
            .unwrap_or_default();
        self.field("habit-name", "Name", name, false, cx);
        let instr_field = cx.new(|cx| {
            let mut f = Input::habit_instructions(cx);
            f.set_max_chars(4000);
            f.set_font_size(12.);
            f.set_line_height(20.);
            f.set_text(instructions, cx);
            f
        });
        self.observations
            .push(cx.subscribe(&instr_field, |_, _, _: &input::Changed, cx| cx.notify()));
        self.observations.push(
            cx.subscribe(&instr_field, |this, _, _: &input::Submitted, cx| {
                this.save_habit(cx)
            }),
        );
        self.fields.insert("habit-instructions".into(), instr_field);
        self.field(
            "habit-kind",
            "habit-kind",
            schedule.schedule_kind,
            false,
            cx,
        );
        let time = if schedule.time.is_empty() {
            "09:00".into()
        } else {
            schedule.time
        };
        self.field("habit-time", "habit-time", time, false, cx);
        self.field(
            "habit-minute",
            "habit-minute",
            schedule.minute.to_string(),
            false,
            cx,
        );
        self.field(
            "habit-weekday",
            "habit-weekday",
            schedule.day_of_week.to_string(),
            false,
            cx,
        );
        self.show_overview(cx);
        self.overview_tab = OverviewTab::Habits;
        self.route = Some(Route::NewHabit);
        cx.notify();
    }
}
