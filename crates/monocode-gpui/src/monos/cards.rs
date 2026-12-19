use super::*;
use crate::card_surface::{
    self, CardTone, MONO_CARD_MAX_WIDTH, amber_ink, danger_ink, emerald_ink, emerald_on_ink,
    quiet_ink, secondary_ink, working_ink,
};
use gpui::{Div, ElementId, FontWeight, Stateful};
use monocode_core::mono::{CardOutcome, MonoProposal, PeerStatus};
use monocode_core::project_appearance::ProjectAppearance;
use serde_json::{Value, json};

pub(crate) struct CardAction(pub Value);
impl EventEmitter<CardAction> for crate::transcript::TranscriptView {}

pub(crate) struct ProposalEditFields {
    pub name: Entity<Input>,
    pub purpose: Entity<Input>,
    pub soul: Entity<Input>,
}

/// Per-transcript local UI state for inline interactive cards (disclosures,
/// multi-select choice toggles, and inline proposal editing).
#[derive(Default)]
pub(crate) struct CardUiState {
    pub expanded_soul: HashSet<String>,
    pub expanded_request: HashSet<String>,
    pub expanded_habit: HashSet<String>,
    pub multi_selected: HashMap<String, HashSet<usize>>,
    pub editing_proposal: HashMap<String, ProposalEditFields>,
    pub project_appearances: HashMap<String, ProjectAppearance>,
}

fn card_plate(tone: CardTone) -> Div {
    card_surface::plate(tone).max_w(px(MONO_CARD_MAX_WIDTH))
}

fn project_appearance_for(
    appearances: &HashMap<String, ProjectAppearance>,
    path: &str,
) -> ProjectAppearance {
    if let Some(found) = appearances.get(path) {
        return found.clone();
    }
    let key = monocode_core::files::path_key(path);
    appearances
        .iter()
        .find(|(candidate, _)| monocode_core::files::path_key(candidate) == key)
        .map(|(_, appearance)| appearance.clone())
        .unwrap_or_default()
}

fn proposal_project_item(
    path: &str,
    ix: usize,
    appearances: &HashMap<String, ProjectAppearance>,
) -> Div {
    let appearance = project_appearance_for(appearances, path);
    let label = appearance.label(path);
    let seed = if path.starts_with("remote://") {
        path.to_owned()
    } else {
        crate::workspace::project_name(path)
    };
    let mark = if appearance.logo.is_some() {
        div()
            .size(px(14.))
            .flex_shrink_0()
            .overflow_hidden()
            .rounded(px(3.))
            .child(crate::project_settings::project_icon_sized(
                &appearance,
                &seed,
                14.,
                12.,
            ))
            .into_any_element()
    } else {
        crate::project_settings::project_icon(&appearance, &seed, 12.)
    };
    div()
        .debug_selector(move || format!("mono-proposal-project-{ix}"))
        .flex()
        .items_center()
        .gap_1p5()
        .min_w_0()
        .child(
            div()
                .size(px(14.))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(mark),
        )
        .child(
            div()
                .min_w_0()
                .truncate()
                .text_size(px(12.))
                .line_height(px(16.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(content(0.84))
                .child(label),
        )
}

fn line_card(id: impl Into<ElementId>) -> Stateful<Div> {
    card_surface::line_plate(id)
}

struct ChoiceOption {
    label: String,
    detail: Option<String>,
    recommended: bool,
}

fn parse_choice_options(value: &Value) -> Vec<ChoiceOption> {
    value["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            if let Some(label) = item.as_str() {
                Some(ChoiceOption {
                    label: label.to_owned(),
                    detail: None,
                    recommended: false,
                })
            } else {
                let label = item.get("label")?.as_str()?.to_owned();
                let detail = item
                    .get("detail")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_owned);
                let recommended = item
                    .get("recommended")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                Some(ChoiceOption {
                    label,
                    detail,
                    recommended,
                })
            }
        })
        .collect()
}

/// Single-select and multi-select decision cards (Soft Wash surface).
fn choices(
    value: &Value,
    chosen: Option<&str>,
    row_ix: usize,
    ui: &mut CardUiState,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let options = parse_choice_options(value);
    let question = value["question"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let note = value["note"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let multi = value["multi"].as_bool().unwrap_or(false);
    let explicit_id = value["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let card_id = explicit_id
        .clone()
        .unwrap_or_else(|| format!("choices-{row_ix}"));
    let question_for_action = question.clone();
    let answered = chosen.is_some();

    let picked_set: HashSet<usize> = if let Some(reply) = chosen {
        if multi {
            options
                .iter()
                .enumerate()
                .filter(|(_, o)| {
                    reply
                        .lines()
                        .map(|l| l.trim().trim_start_matches(['-', '*', ' ']).trim())
                        .any(|part| part == o.label.trim())
                        || reply
                            .split(", ")
                            .map(str::trim)
                            .any(|part| part == o.label.trim())
                })
                .map(|(ix, _)| ix)
                .collect()
        } else {
            options
                .iter()
                .position(|o| o.label.trim() == reply.trim())
                .into_iter()
                .collect()
        }
    } else if multi {
        ui.multi_selected.get(&card_id).cloned().unwrap_or_default()
    } else {
        HashSet::new()
    };

    let tone = if answered {
        CardTone::Emerald
    } else {
        CardTone::Amber
    };
    let has_header = question.is_some() || note.is_some() || (multi && !answered);
    let has_question = question.is_some();
    let status_selector_id = card_id.clone();
    let status_badge: AnyElement = if answered {
        card_surface::status_quiet("Answered", emerald_ink())
            .debug_selector(move || format!("mono-choices-answered-{status_selector_id}"))
            .child(icon("check", 12.).text_color(emerald_ink()))
            .into_any_element()
    } else if multi {
        card_surface::status_quiet("Multi-select", quiet_ink())
            .debug_selector(move || format!("mono-choices-open-{status_selector_id}"))
            .into_any_element()
    } else {
        card_surface::status_loud(
            "Needs choice",
            CardTone::Amber,
            Some(card_surface::status_dot(amber_ink()).into_any_element()),
        )
        .debug_selector(move || format!("mono-choices-open-{status_selector_id}"))
        .into_any_element()
    };

    let mut card = card_plate(tone).debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-choices-card-{card_id}")
    });

    if has_header {
        let show_fallback_multi = !has_question && note.is_none() && multi && !answered;
        card = card.child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.))
                .when_some(question, |d, q| {
                    d.child(
                        div()
                            .flex()
                            .items_start()
                            .justify_between()
                            .gap_3()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(px(13.5))
                                    .line_height(px(19.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(0.96))
                                    .child(q),
                            )
                            .child(status_badge),
                    )
                })
                .when_some(note, |d, n| {
                    d.child(
                        div()
                            .text_size(px(12.5))
                            .line_height(px(18.))
                            .text_color(secondary_ink())
                            .child(n),
                    )
                })
                .when(show_fallback_multi, |d| {
                    d.child(
                        div()
                            .text_size(px(12.))
                            .line_height(px(16.))
                            .text_color(secondary_ink())
                            .child("Select one or more"),
                    )
                }),
        );
    }

    let labels_for_submit: Vec<String> = options.iter().map(|o| o.label.clone()).collect();
    let selected_count = picked_set.len();
    let option_count = options.len();

    if option_count > 0 {
        let option_rows: Vec<_> = options
            .into_iter()
            .enumerate()
            .map(|(ix, option)| {
                let checked = picked_set.contains(&ix);
                let mark = if multi {
                    if checked {
                        div()
                            .size(px(17.))
                            .mt(px(1.))
                            .flex_shrink_0()
                            .rounded(px(5.))
                            .bg(emerald_ink())
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(icon("check", 10.5).text_color(emerald_on_ink()))
                    } else {
                        div()
                            .size(px(17.))
                            .mt(px(1.))
                            .flex_shrink_0()
                            .rounded(px(5.))
                            .bg(content(0.08))
                            .border_1()
                            .border_color(content(0.18))
                    }
                } else if checked {
                    div()
                        .size(px(17.))
                        .mt(px(1.))
                        .flex_shrink_0()
                        .rounded_full()
                        .bg(emerald_ink())
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(icon("check", 10.5).text_color(emerald_on_ink()))
                } else {
                    div()
                        .size(px(17.))
                        .mt(px(1.))
                        .flex_shrink_0()
                        .rounded_full()
                        .bg(content(0.08))
                        .border_1()
                        .border_color(content(0.18))
                };

                let answer = option.label.clone();
                let toggle_card_id = card_id.clone();
                let click_explicit_id = explicit_id.clone();
                let click_question = question_for_action.clone();
                let option_selector_id = card_id.clone();
                div()
                    .id(SharedString::from(format!("mono-choice-{card_id}-{ix}")))
                    .debug_selector(move || format!("mono-choice-{ix}"))
                    .role(Role::Button)
                    .aria_label(option.label.clone())
                    .aria_toggled(if checked {
                        gpui::Toggled::True
                    } else {
                        gpui::Toggled::False
                    })
                    .min_h(px(38.))
                    .px(px(10.))
                    .py(px(8.))
                    .rounded(px(8.))
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .when(checked, |d| d.bg(card_surface::well_row_selected()))
                    .when(answered && !checked, |d| d.opacity(0.38))
                    .when(!answered, |d| {
                        d.cursor_pointer()
                            .hover(|s| s.bg(card_surface::well_row_hover()))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if multi {
                                    let set = this
                                        .mono_cards
                                        .multi_selected
                                        .entry(toggle_card_id.clone())
                                        .or_default();
                                    if !set.remove(&ix) {
                                        set.insert(ix);
                                    }
                                    cx.notify();
                                } else {
                                    let mut payload = json!({"type": "choice", "text": answer});
                                    if let Some(id) = &click_explicit_id {
                                        payload["id"] = json!(id);
                                    }
                                    if let Some(q) = &click_question {
                                        payload["question"] = json!(q);
                                    }
                                    cx.emit(CardAction(payload));
                                }
                            }))
                    })
                    .child(mark)
                    .child(
                        div()
                            .debug_selector(move || {
                                format!("mono-choice-option-{option_selector_id}-{ix}")
                            })
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(1.))
                            .child(
                                div()
                                    .flex()
                                    .flex_wrap()
                                    .items_center()
                                    .gap_2()
                                    .child(
                                        div()
                                            .min_w_0()
                                            .text_size(px(13.))
                                            .line_height(px(18.))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(content(0.96))
                                            .child(option.label),
                                    )
                                    .when(option.recommended, |d| {
                                        d.child(
                                            div()
                                                .flex_shrink_0()
                                                .text_size(px(11.5))
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(emerald_ink())
                                                .child("Recommended"),
                                        )
                                    }),
                            )
                            .when_some(option.detail, |d, detail| {
                                d.child(
                                    div()
                                        .text_size(px(12.))
                                        .line_height(px(17.))
                                        .text_color(secondary_ink())
                                        .child(detail),
                                )
                            }),
                    )
            })
            .collect();

        if option_count > 6 {
            card = card.child(
                card_surface::well()
                    .id(SharedString::from(format!("mono-choices-scroll-{card_id}")))
                    .max_h(px(340.))
                    .overflow_y_scroll()
                    .children(option_rows),
            );
        } else {
            card = card.child(card_surface::well().children(option_rows));
        }
    }

    if !answered {
        if multi {
            let submit_card_id = card_id.clone();
            let submit_explicit_id = explicit_id.clone();
            let submit_question = question_for_action.clone();
            let can_send = selected_count > 0;
            let status_text = if selected_count == 0 {
                "None selected".to_string()
            } else if selected_count == 1 {
                "1 selected".to_string()
            } else {
                format!("{selected_count} selected")
            };
            card = card.child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .flex_wrap()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .pl(px(4.))
                                    .text_size(px(11.5))
                                    .text_color(quiet_ink())
                                    .child(status_text),
                            )
                            .child(
                                card_surface::text_btn(
                                    SharedString::from(format!("mono-choice-type-{card_id}")),
                                    "Type your answer",
                                    false,
                                )
                                .on_click(cx.listener(
                                    |_, _, _, cx| {
                                        cx.emit(CardAction(json!({"type":"focus-composer"})));
                                    },
                                )),
                            ),
                    )
                    .child(
                        card_surface::primary_btn(
                            SharedString::from(format!("mono-choice-send-{card_id}")),
                            "Send selected",
                            can_send,
                        )
                        .debug_selector(|| "mono-choice-send-selected".into())
                        .when(can_send, |d| {
                            d.on_click(cx.listener(move |this, _, _, cx| {
                                let picked = this
                                    .mono_cards
                                    .multi_selected
                                    .remove(&submit_card_id)
                                    .unwrap_or_default();
                                let mut indices: Vec<usize> = picked.into_iter().collect();
                                indices.sort_unstable();
                                let reply = indices
                                    .into_iter()
                                    .filter_map(|i| labels_for_submit.get(i).cloned())
                                    .collect::<Vec<_>>()
                                    .join(", ");
                                if !reply.is_empty() {
                                    let mut payload = json!({"type": "choice", "text": reply});
                                    if let Some(id) = &submit_explicit_id {
                                        payload["id"] = json!(id);
                                    }
                                    if let Some(q) = &submit_question {
                                        payload["question"] = json!(q);
                                    }
                                    cx.emit(CardAction(payload));
                                }
                            }))
                        }),
                    ),
            );
        } else {
            card = card.child(
                div().flex().items_center().justify_between().child(
                    div()
                        .id(SharedString::from(format!("mono-choice-type-{card_id}")))
                        .debug_selector(|| "mono-choice-type-answer".into())
                        .role(Role::Button)
                        .aria_label("Type your answer")
                        .cursor_pointer()
                        .h(px(28.))
                        .px(px(10.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(px(12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(quiet_ink())
                        .hover(|s| s.bg(content(0.07)).text_color(content(1.)))
                        .child(icon("pencil-edit", 13.).text_color(quiet_ink()))
                        .child("Type your answer")
                        .on_click(cx.listener(|_, _, _, cx| {
                            cx.emit(CardAction(json!({"type":"focus-composer"})));
                        })),
                ),
            );
        }
    } else if let Some(reply) = chosen {
        if picked_set.is_empty() {
            let compact = reply.split_whitespace().collect::<Vec<_>>().join(" ");
            let snippet = if compact.chars().count() > 120 {
                format!("{}…", compact.chars().take(119).collect::<String>())
            } else {
                compact
            };
            card = card.child(
                div()
                    .debug_selector(|| "mono-choices-custom-reply".into())
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(secondary_ink())
                    .child(icon("check-circle", 14.).text_color(emerald_ink()))
                    .child(div().min_w_0().child(format!("Replied: {snippet}"))),
            );
        } else if !has_question {
            card = card.child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(12.))
                    .text_color(secondary_ink())
                    .child(icon("check-circle", 14.).text_color(emerald_ink()))
                    .child("Answered"),
            );
        }
    }

    card.into_any_element()
}

/// Mono proposal card (`type: "mono"`), Soft Wash surface with
/// `Inspect SOUL`, inline `Edit`, `Not now`, and `Create Mono` / `Open <Name>`.
fn mono_proposal(
    value: &Value,
    row_ix: usize,
    ui: &mut CardUiState,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let card_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("mono-{row_ix}"));
    let name = value["name"].as_str().unwrap_or("New Mono").to_string();
    let purpose = value["purpose"].as_str().unwrap_or_default().to_string();
    let mascot = value["mascot"].as_str().unwrap_or("robot").to_string();
    let color = value["color"]
        .as_u64()
        .map(|c| c as u32)
        .unwrap_or(mono::COLORS_MONO[0]);
    let template = value["template"].as_str().map(str::to_owned);
    let note = value["note"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let soul_preview = value["soulPreview"]
        .as_str()
        .or_else(|| value["soul"].as_str())
        .unwrap_or_default()
        .to_string();
    let model = value["model"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let projects: Vec<String> = value["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p.as_str().map(str::to_owned))
        .collect();
    let status = value["status"].as_str().unwrap_or("pending");
    let name_taken = value["nameTaken"].as_bool().unwrap_or(false);
    let created_mono_id = value["createdMonoId"].as_str().map(str::to_owned);

    let is_pending = status == "pending";
    let editing = is_pending && ui.editing_proposal.contains_key(&card_id);
    let soul_open = is_pending && !editing && ui.expanded_soul.contains(&card_id);

    let tone = match status {
        "created" => CardTone::Emerald,
        "removed" | "dismissed" => CardTone::Muted,
        _ if name_taken => CardTone::Danger,
        _ => CardTone::Neutral,
    };

    let status_badge: AnyElement = match status {
        "created" => card_surface::status_quiet("Created", emerald_ink())
            .child(icon("check", 12.).text_color(emerald_ink()))
            .into_any_element(),
        "removed" => card_surface::status_quiet("Removed", quiet_ink()).into_any_element(),
        "dismissed" => card_surface::status_quiet("Not now", quiet_ink()).into_any_element(),
        _ if name_taken => {
            card_surface::status_loud("Name taken", CardTone::Danger, None).into_any_element()
        }
        _ => match &template {
            Some(tpl) => card_surface::status_quiet(format!("Template {tpl}"), quiet_ink())
                .into_any_element(),
            None => card_surface::status_quiet("Proposal", quiet_ink()).into_any_element(),
        },
    };

    let mut card = card_plate(tone).debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-proposal-card-{card_id}")
    });

    // Header
    card = card.child(
        div()
            .flex()
            .items_start()
            .justify_between()
            .gap_3()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(card_surface::lead_mark(avatar::portrait(
                        value["logo"].as_str(),
                        &mascot,
                        color,
                        "idle",
                        22.,
                        true,
                    )))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(13.5))
                                    .line_height(px(19.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(0.96))
                                    .child(name.clone()),
                            )
                            .when(!purpose.is_empty(), |d| {
                                d.child(
                                    div()
                                        .text_size(px(12.5))
                                        .line_height(px(18.))
                                        .text_color(secondary_ink())
                                        .child(purpose.clone()),
                                )
                            }),
                    ),
            )
            .child(status_badge),
    );

    if let Some(note_text) = note {
        card = card.child(
            div()
                .pl(px(34.))
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(secondary_ink())
                .child(note_text),
        );
    }

    if is_pending && name_taken && !editing {
        card = card.child(
            div()
                .pl(px(34.))
                .debug_selector(|| "mono-proposal-name-taken-hint".into())
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(danger_ink())
                .child("A Mono with this name already exists — click Edit to rename."),
        );
    }

    if !projects.is_empty() || model.is_some() {
        let mut meta_row = div()
            .pl(px(34.))
            .debug_selector(|| "mono-proposal-projects".into())
            .flex()
            .flex_wrap()
            .items_center()
            .gap_x(px(12.))
            .gap_y(px(6.));
        for (ix, proj) in projects.iter().enumerate() {
            meta_row = meta_row.child(proposal_project_item(proj, ix, &ui.project_appearances));
        }
        if let Some(model_name) = &model {
            let harness = value["harness"].as_str().filter(|s| !s.trim().is_empty());
            meta_row = meta_row.child(
                div()
                    .debug_selector(|| "mono-proposal-model".into())
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(11.5))
                    .line_height(px(16.))
                    .font_family(crate::fonts::mono())
                    .text_color(secondary_ink())
                    .when_some(harness, |d, h| d.child(provider_icon(h, 14.)))
                    .child(model_name.clone()),
            );
        }
        card = card.child(meta_row);
    }

    // Borderless recessed Inspect SOUL disclosure
    if soul_open {
        card = card.child(
            card_surface::well_padded()
                .id(SharedString::from(format!(
                    "mono-proposal-soul-scroll-{card_id}"
                )))
                .max_h(px(220.))
                .overflow_y_scroll()
                .child(
                    div()
                        .text_size(px(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(quiet_ink())
                        .child("Seeded SOUL.md"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(content(0.86))
                        .child(soul_preview.clone()),
                ),
        );
    }

    // Borderless recessed inline Edit form
    if editing && let Some(fields) = ui.editing_proposal.get(&card_id) {
        let name_input = fields.name.clone();
        let purpose_input = fields.purpose.clone();
        let soul_input = fields.soul.clone();
        card = card.child(
            card_surface::well_padded()
                .gap(px(10.))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(quiet_ink())
                                .child("Name"),
                        )
                        .child(card_surface::input_shell().child(name_input)),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(quiet_ink())
                                .child("Purpose"),
                        )
                        .child(card_surface::input_shell().child(purpose_input)),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(quiet_ink())
                                .child("Seeded SOUL.md"),
                        )
                        .child(
                            card_surface::input_shell()
                                .max_h(px(120.))
                                .overflow_hidden()
                                .child(soul_input),
                        ),
                ),
        );
    }

    // Footer bar
    let footer = if is_pending {
        let soul_id = card_id.clone();
        let edit_id = card_id.clone();
        let edit_name_seed = name.clone();
        let edit_purpose_seed = purpose.clone();
        let edit_soul_seed = soul_preview.clone();
        let dismiss_id = card_id.clone();
        let dismiss_name = name.clone();
        let create_id = card_id.clone();
        let create_payload = value.clone();
        let can_create = !name_taken || editing;

        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .when(!editing, |d| {
                        d.child(
                            card_surface::text_btn(
                                SharedString::from(format!("mono-proposal-soul-{card_id}")),
                                if soul_open {
                                    "Hide SOUL"
                                } else {
                                    "Inspect SOUL"
                                },
                                soul_open,
                            )
                            .aria_expanded(soul_open)
                            .debug_selector(|| "mono-proposal-inspect-soul".into())
                            .on_click(cx.listener(
                                move |this, _, _, cx| {
                                    if !this.mono_cards.expanded_soul.remove(&soul_id) {
                                        this.mono_cards.expanded_soul.insert(soul_id.clone());
                                    }
                                    this.remeasure_mono_card(row_ix, cx);
                                },
                            )),
                        )
                    })
                    .child(
                        card_surface::text_btn(
                            SharedString::from(format!("mono-proposal-edit-{card_id}")),
                            if editing { "Cancel edit" } else { "Edit" },
                            editing,
                        )
                        .aria_expanded(editing)
                        .debug_selector(|| "mono-proposal-edit".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.mono_cards.expanded_soul.remove(&edit_id);
                            if this.mono_cards.editing_proposal.remove(&edit_id).is_none() {
                                let name_in = cx.new(|cx| {
                                    let mut f = Input::field("Name", "Name", content(0.45), cx);
                                    f.set_max_chars(40);
                                    f.set_font_size(13.);
                                    f.set_text(edit_name_seed.clone(), cx);
                                    f
                                });
                                let purpose_in = cx.new(|cx| {
                                    let mut f =
                                        Input::field("Purpose", "Purpose", content(0.45), cx);
                                    f.set_max_chars(280);
                                    f.set_font_size(13.);
                                    f.set_text(edit_purpose_seed.clone(), cx);
                                    f
                                });
                                let soul_in = cx.new(|cx| {
                                    let mut f = Input::habit_instructions(cx);
                                    f.set_max_chars(16_000);
                                    f.set_font_size(12.);
                                    f.set_line_height(18.);
                                    f.set_text(edit_soul_seed.clone(), cx);
                                    f
                                });
                                this.mono_cards.editing_proposal.insert(
                                    edit_id.clone(),
                                    ProposalEditFields {
                                        name: name_in,
                                        purpose: purpose_in,
                                        soul: soul_in,
                                    },
                                );
                            }
                            this.remeasure_mono_card(row_ix, cx);
                        })),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        card_surface::tonal_btn(
                            SharedString::from(format!("mono-proposal-dismiss-{card_id}")),
                            "Not now",
                        )
                        .debug_selector(|| "mono-proposal-dismiss".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.mono_cards.editing_proposal.remove(&dismiss_id);
                            this.mono_cards.expanded_soul.remove(&dismiss_id);
                            cx.emit(CardAction(json!({
                                "type": "mono-dismiss",
                                "id": dismiss_id,
                                "name": dismiss_name,
                            })));
                        })),
                    )
                    .child(
                        card_surface::primary_btn(
                            SharedString::from(format!("mono-proposal-create-{card_id}")),
                            "Create Mono",
                            can_create,
                        )
                        .debug_selector(|| "mono-proposal-create".into())
                        .when(can_create, |d| {
                            d.on_click(cx.listener(move |this, _, _, cx| {
                                let mut payload = create_payload.clone();
                                this.mono_cards.expanded_soul.remove(&create_id);
                                if let Some(fields) =
                                    this.mono_cards.editing_proposal.remove(&create_id)
                                {
                                    let edited_name =
                                        fields.name.read(cx).content.trim().to_string();
                                    let edited_purpose =
                                        fields.purpose.read(cx).content.trim().to_string();
                                    let edited_soul =
                                        fields.soul.read(cx).content.trim().to_string();
                                    if !edited_name.is_empty() {
                                        payload["name"] = json!(edited_name);
                                    }
                                    if !edited_purpose.is_empty() {
                                        payload["purpose"] = json!(edited_purpose);
                                    }
                                    if !edited_soul.is_empty() {
                                        payload["soul"] = json!(edited_soul);
                                    }
                                }
                                payload["type"] = json!("mono-create");
                                cx.emit(CardAction(payload));
                                this.remeasure_mono_card(row_ix, cx);
                            }))
                        }),
                    ),
            )
    } else if status == "created"
        && let Some(target_id) = created_mono_id
    {
        let open_label = format!("Open {name}");
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(12.))
                    .text_color(secondary_ink())
                    .child(icon("check-circle", 14.).text_color(emerald_ink()))
                    .child("First-turn kickoff sent"),
            )
            .child(
                card_surface::tonal_btn(
                    SharedString::from(format!("mono-proposal-open-{card_id}")),
                    open_label,
                )
                .debug_selector(|| "mono-proposal-open".into())
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.emit(CardAction(json!({
                        "type": "mono-open",
                        "monoId": target_id,
                    })));
                })),
            )
    } else {
        let note = match status {
            "removed" => "Mono was removed",
            "dismissed" => "Dismissed",
            _ => "Closed",
        };
        div().text_size(px(12.)).text_color(quiet_ink()).child(note)
    };

    card.child(footer).into_any_element()
}

/// Fleet peer request card (`type: "mono-request"`), live-updating Pending -> Answered / Failed.
fn mono_request(
    value: &Value,
    row_ix: usize,
    ui: &mut CardUiState,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let card_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("mono-req-{row_ix}"));
    let purpose = value["purpose"].as_str().unwrap_or("question");
    let to_id = value["toMonoId"].as_str().unwrap_or_default().to_string();
    let to_name = value["toMonoName"].as_str().unwrap_or("Mono").to_string();
    let subject = value["subject"].as_str().unwrap_or_default().to_string();
    let body = value["body"].as_str().unwrap_or_default().to_string();
    let status = value["status"].as_str().unwrap_or("pending");
    let answer = value["answer"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);

    let expanded = ui.expanded_request.contains(&card_id);
    let still = cx.reduce_motion();
    let verb = if purpose == "handoff" {
        "Handed to"
    } else {
        "Asked"
    };
    let glyph = if purpose == "handoff" {
        "response-handoff"
    } else {
        "mono-send"
    };
    let tone = match status {
        "answered" => CardTone::Emerald,
        "failed" => CardTone::Danger,
        _ => CardTone::Working,
    };
    let mark_color = match tone {
        CardTone::Emerald => emerald_ink(),
        CardTone::Danger => danger_ink(),
        _ => working_ink(),
    };

    let status_badge: AnyElement = match status {
        "answered" => card_surface::status_quiet("Answered", emerald_ink())
            .child(icon("check", 12.).text_color(emerald_ink()))
            .into_any_element(),
        "failed" => card_surface::status_loud(
            "Failed",
            CardTone::Danger,
            Some(
                icon("alert-circle", 11.)
                    .text_color(danger_ink())
                    .into_any_element(),
            ),
        )
        .into_any_element(),
        _ => {
            let leading = if still {
                card_surface::status_dot(working_ink()).into_any_element()
            } else {
                crate::pulse::looping(
                    SharedString::from(format!("mono-req-loader-{card_id}")),
                    std::time::Duration::from_secs(1),
                    crate::pulse::Rate::Half,
                    move |turn| {
                        icon("loader-03", 11.)
                            .text_color(working_ink())
                            .with_transformation(gpui::Transformation::rotate(gpui::percentage(
                                turn,
                            )))
                    },
                )
                .into_any_element()
            };
            card_surface::status_loud("Working", CardTone::Working, Some(leading))
                .into_any_element()
        }
    };

    let toggle_id = card_id.clone();
    let open_id = to_id.clone();
    let open_id_footer = to_id.clone();
    let open_label = format!("Open {to_name}");

    let mut card = card_plate(tone).debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-request-card-{card_id}")
    });

    card = card.child(
        div()
            .flex()
            .items_start()
            .justify_between()
            .gap_3()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(card_surface::lead_mark(
                        icon(glyph, 17.).text_color(mark_color),
                    ))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(
                                div()
                                    .min_w_0()
                                    .flex()
                                    .items_center()
                                    .gap_1()
                                    .text_size(px(13.5))
                                    .line_height(px(19.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(0.96))
                                    .child(verb)
                                    .child(
                                        div()
                                            .id(SharedString::from(format!(
                                                "mono-req-peer-{card_id}"
                                            )))
                                            .role(Role::Button)
                                            .aria_label(open_label.clone())
                                            .cursor_pointer()
                                            .min_w_0()
                                            .truncate()
                                            .hover(|s| s.underline())
                                            .child(to_name.clone())
                                            .on_click(cx.listener(move |_, _, _, cx| {
                                                if !open_id.is_empty() {
                                                    cx.emit(CardAction(json!({
                                                        "type": "mono-open",
                                                        "monoId": open_id,
                                                    })));
                                                }
                                            })),
                                    ),
                            )
                            .when(!subject.is_empty(), |d| {
                                d.child(
                                    div()
                                        .text_size(px(12.5))
                                        .line_height(px(18.))
                                        .text_color(secondary_ink())
                                        .child(subject),
                                )
                            }),
                    ),
            )
            .child(status_badge),
    );

    if expanded {
        let mut details = card_surface::well_padded()
            .id(SharedString::from(format!("mono-req-scroll-{card_id}")))
            .max_h(px(340.))
            .overflow_y_scroll()
            .gap(px(10.));
        let has_reply = answer.is_some();
        if let Some(reply) = answer {
            details = details.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(
                        div()
                            .text_size(px(11.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if status == "failed" {
                                danger_ink()
                            } else {
                                quiet_ink()
                            })
                            .child(if status == "failed" {
                                "Error".to_string()
                            } else {
                                format!("Reply from {to_name}")
                            }),
                    )
                    .child(
                        div()
                            .text_size(px(12.5))
                            .line_height(px(18.5))
                            .text_color(if status == "failed" {
                                danger_ink()
                            } else {
                                content(0.9)
                            })
                            .child(reply),
                    ),
            );
        }
        if !body.is_empty() {
            details = details.child(
                div()
                    .when(has_reply, |d| {
                        d.pt(px(9.)).border_t_1().border_color(content(0.07))
                    })
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(
                        div()
                            .text_size(px(11.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(quiet_ink())
                            .child("Sent request"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .line_height(px(18.))
                            .text_color(secondary_ink())
                            .child(body),
                    ),
            );
        }
        card = card.child(details);
    }

    card = card.child(
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                card_surface::text_btn(
                    SharedString::from(format!("mono-req-toggle-{card_id}")),
                    if expanded {
                        "Hide exchange"
                    } else {
                        "Show exchange"
                    },
                    expanded,
                )
                .aria_expanded(expanded)
                .debug_selector(|| "mono-request-toggle".into())
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !this.mono_cards.expanded_request.remove(&toggle_id) {
                        this.mono_cards.expanded_request.insert(toggle_id.clone());
                    }
                    this.remeasure_mono_card(row_ix, cx);
                })),
            )
            .when(!open_id_footer.is_empty(), |d| {
                d.child(
                    card_surface::tonal_btn(
                        SharedString::from(format!("mono-req-open-{card_id}")),
                        open_label,
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(CardAction(json!({
                            "type": "mono-open",
                            "monoId": open_id_footer,
                        })));
                    })),
                )
            }),
    );

    card.into_any_element()
}

/// Habit proposal card (`type: "habit"`), unified with Soft Wash grammar.
fn habit_card(
    value: &Value,
    row_ix: usize,
    ui: &mut CardUiState,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let card_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("habit-{row_ix}"));
    let title = value["name"]
        .as_str()
        .unwrap_or("Suggested habit")
        .to_string();
    let schedule_label = serde_json::from_value::<habits::Schedule>(value["schedule"].clone())
        .map(|s| s.label())
        .unwrap_or_default();
    let instructions = value["instructions"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let note = value["note"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned);
    let started = value["started"].as_bool().unwrap_or(false);
    let dismissed = value["status"].as_str() == Some("dismissed");
    let is_pending = !started && !dismissed;
    let has_distinct_instructions = note.is_some()
        && !instructions.trim().is_empty()
        && note.as_deref().map(str::trim) != Some(instructions.trim());
    let instructions_open =
        is_pending && has_distinct_instructions && ui.expanded_habit.contains(&card_id);

    let tone = if started {
        CardTone::Emerald
    } else if dismissed {
        CardTone::Muted
    } else {
        CardTone::Neutral
    };

    let status_badge: AnyElement = if started {
        card_surface::status_quiet("Active", emerald_ink())
            .child(icon("check", 12.).text_color(emerald_ink()))
            .into_any_element()
    } else if dismissed {
        card_surface::status_quiet("Not now", quiet_ink()).into_any_element()
    } else {
        card_surface::status_quiet("Habit", quiet_ink()).into_any_element()
    };

    let card = value.clone();
    let edit_card = value.clone();
    let toggle_id = card_id.clone();
    let dismiss_id = card_id.clone();
    let dismiss_name = title.clone();
    let start_id = card_id.clone();
    let summary = note.unwrap_or_else(|| instructions.clone());

    let mut root = card_plate(tone)
        .debug_selector({
            let card_id = card_id.clone();
            move || format!("mono-habit-card-{card_id}")
        })
        .child(
            div()
                .flex()
                .items_start()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_start()
                        .gap(px(10.))
                        .child(card_surface::lead_mark(icon("clock", 17.).text_color(
                            if started {
                                emerald_ink()
                            } else {
                                content(0.68)
                            },
                        )))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(
                                    div()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(px(13.5))
                                        .line_height(px(19.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(content(0.96))
                                        .child(title),
                                )
                                .when(!summary.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .text_size(px(12.5))
                                            .line_height(px(18.))
                                            .text_color(secondary_ink())
                                            .child(summary),
                                    )
                                }),
                        ),
                )
                .child(status_badge),
        );

    if !schedule_label.is_empty() {
        root = root.child(
            div()
                .pl(px(34.))
                .flex()
                .flex_wrap()
                .items_center()
                .gap_x(px(10.))
                .gap_y(px(4.))
                .child(
                    div()
                        .font_family(crate::fonts::mono())
                        .text_size(px(11.5))
                        .line_height(px(16.))
                        .text_color(secondary_ink())
                        .child(schedule_label),
                ),
        );
    }

    if instructions_open {
        root = root.child(
            card_surface::well_padded()
                .id(SharedString::from(format!(
                    "mono-habit-instr-scroll-{card_id}"
                )))
                .debug_selector(|| "mono-habit-instructions-drawer".into())
                .max_h(px(220.))
                .overflow_y_scroll()
                .child(
                    div()
                        .text_size(px(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(quiet_ink())
                        .child("Habit instructions"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(content(0.86))
                        .child(instructions),
                ),
        );
    }

    let footer = if started {
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(12.))
                    .text_color(secondary_ink())
                    .child(icon("check-circle", 14.).text_color(emerald_ink()))
                    .child("Scheduled"),
            )
            .child(
                card_surface::tonal_btn(
                    SharedString::from(format!("mono-habit-open-{card_id}")),
                    "Open habit",
                )
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(CardAction(card.clone())))),
            )
    } else if dismissed {
        div()
            .text_size(px(12.))
            .text_color(quiet_ink())
            .child("Dismissed")
    } else {
        let mut left = div().flex().items_center().gap_1();
        if has_distinct_instructions {
            left = left.child(
                card_surface::text_btn(
                    SharedString::from(format!("mono-habit-instr-{card_id}")),
                    if instructions_open {
                        "Hide"
                    } else {
                        "Instructions"
                    },
                    instructions_open,
                )
                .aria_expanded(instructions_open)
                .debug_selector(|| "mono-habit-instructions-toggle".into())
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !this.mono_cards.expanded_habit.remove(&toggle_id) {
                        this.mono_cards.expanded_habit.insert(toggle_id.clone());
                    }
                    this.remeasure_mono_card(row_ix, cx);
                })),
            );
        }
        left = left.child(
            card_surface::text_btn(
                SharedString::from(format!("mono-habit-edit-{card_id}")),
                "Edit",
                false,
            )
            .debug_selector(|| "mono-habit-card-edit".into())
            .on_click(cx.listener(move |_, _, _, cx| {
                let mut payload = edit_card.clone();
                payload["type"] = json!("habit-edit");
                cx.emit(CardAction(payload));
            })),
        );
        div()
            .flex()
            .flex_wrap()
            .items_center()
            .justify_between()
            .gap_2()
            .child(left)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        card_surface::tonal_btn(
                            SharedString::from(format!("mono-habit-dismiss-{card_id}")),
                            "Not now",
                        )
                        .debug_selector(|| "mono-habit-card-dismiss".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.mono_cards.expanded_habit.remove(&dismiss_id);
                            cx.emit(CardAction(json!({
                                "type": "habit-dismiss",
                                "id": dismiss_id,
                                "name": dismiss_name,
                            })));
                        })),
                    )
                    .child(
                        card_surface::primary_btn(
                            SharedString::from(format!("mono-habit-start-{card_id}")),
                            "Start habit",
                            true,
                        )
                        .debug_selector(|| "mono-card-open".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.mono_cards.expanded_habit.remove(&start_id);
                            cx.emit(CardAction(card.clone()));
                        })),
                    ),
            )
    };

    root.child(footer).into_any_element()
}

/// ArtifactCard: the document's icon and title, opening it in the reader.
fn artifact(value: &Value, cx: &mut Context<crate::transcript::TranscriptView>) -> AnyElement {
    let html = value["kind"] == "html";
    let label = if html { "visual" } else { "document" };
    let title = value["title"].as_str().unwrap_or("Document").to_string();
    let card = value.clone();
    div()
        .flex()
        .child(
            line_card(SharedString::from(format!(
                "mono-artifact-{}",
                value["id"].as_str().unwrap_or_default()
            )))
            .aria_label(format!("Open {label} {title}"))
            .debug_selector(|| "mono-artifact-card".into())
            .min_h(px(38.))
            .py_2()
            .pl_3()
            .pr(px(14.))
            .child(
                icon(if html { "chart-square" } else { "file" }, 16.)
                    .text_color(card_surface::quiet_ink()),
            )
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_size(px(13.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(content(0.96))
                    .child(title),
            )
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(CardAction(card.clone())))),
        )
        .into_any_element()
}

/// LaunchedSessionCard: its status, title and the provider and project it
/// runs in. Without a known state it shows the plain chat mark.
pub(crate) fn launch(
    id: i64,
    view: Option<&crate::transcript::LaunchView>,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let title = view.map_or("Agent session".to_string(), |v| v.title.clone());
    let (label, glyph, color) = match view.map(|v| v.state) {
        Some("working") => ("Working", "loader-03", working_ink()),
        Some("input") => ("Needs input", "clock", amber_ink()),
        Some("draft") => ("Draft", "circle-dashed-hi", quiet_ink()),
        Some("failed") => ("Failed", "alert-circle", danger_ink()),
        Some("stopped") => ("Stopped", "circle-x", quiet_ink()),
        Some("unavailable") => ("Unavailable", "chatting", quiet_ink()),
        Some(_) => ("Done", "check-circle", emerald_ink()),
        None => ("", "chatting", quiet_ink()),
    };
    let still = cx.reduce_motion();
    let mark = if glyph == "loader-03" && !still {
        crate::pulse::looping(
            gpui::SharedString::from(format!("launch-loader-{id}")),
            std::time::Duration::from_secs(1),
            crate::pulse::Rate::Half,
            move |turn| {
                icon(glyph, 16.)
                    .text_color(color)
                    .with_transformation(gpui::Transformation::rotate(gpui::percentage(turn)))
            },
        )
        .into_any_element()
    } else {
        icon(glyph, 16.).text_color(color).into_any_element()
    };
    let project = view
        .map(|v| {
            std::path::Path::new(&v.cwd)
                .file_name()
                .map_or(v.cwd.clone(), |n| n.to_string_lossy().to_string())
        })
        .unwrap_or_default();
    let harness = view.map(|v| v.harness.clone()).unwrap_or_default();
    div()
        .flex()
        .child(
            line_card(("mono-launched-session", id as usize))
                .aria_label(if label.is_empty() {
                    format!("Open session {title}")
                } else {
                    format!("Open session {title}, {}", label.to_lowercase())
                })
                .debug_selector(move || format!("mono-launch-card-{id}"))
                .h(px(40.))
                .pl_3()
                .pr(px(7.))
                .child(mark)
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(px(13.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(content(0.96))
                        .child(title),
                )
                .when(view.is_some(), |d| {
                    d.child(
                        div()
                            .flex()
                            .flex_shrink_0()
                            .max_w(px(160.))
                            .min_w_0()
                            .items_center()
                            .gap_1()
                            .rounded_full()
                            .bg(content(if is_light() { 0.06 } else { 0.07 }))
                            .px(px(8.))
                            .py(px(3.))
                            .text_size(px(11.5))
                            .line_height(px(16.))
                            .text_color(secondary_ink())
                            .child(provider_icon(&harness, 13.))
                            .child(div().min_w_0().truncate().child(project)),
                    )
                })
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.emit(CardAction(json!({"type":"session","sessionId":id})))
                })),
        )
        .into_any_element()
}

/// `chosen` is the reply sent after the card, if any, which answers it.
pub(crate) fn render(
    value: &Value,
    chosen: Option<&str>,
    row_ix: usize,
    ui: &mut CardUiState,
    cx: &mut Context<crate::transcript::TranscriptView>,
) -> AnyElement {
    let kind = value["type"].as_str().unwrap_or_default();
    match kind {
        "document" => return artifact(value, cx),
        "choices" => return choices(value, chosen, row_ix, ui, cx),
        "mono" => return mono_proposal(value, row_ix, ui, cx),
        "mono-request" => return mono_request(value, row_ix, ui, cx),
        "habit" => return habit_card(value, row_ix, ui, cx),
        "session" => {
            let id = value["sessionId"].as_i64().unwrap_or_default();
            let view = value["state"]
                .as_str()
                .map(|state| crate::transcript::LaunchView {
                    title: value["title"].as_str().unwrap_or("Agent session").into(),
                    state: match state {
                        "working" => "working",
                        "input" => "input",
                        "draft" => "draft",
                        "failed" => "failed",
                        "stopped" => "stopped",
                        _ => "done",
                    },
                    harness: value["harness"].as_str().unwrap_or_default().into(),
                    cwd: value["cwd"].as_str().unwrap_or_default().into(),
                });
            return launch(id, view.as_ref(), cx);
        }
        _ => {}
    }
    let fallback_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("card-{row_ix}"));
    let title = value["title"]
        .as_str()
        .or_else(|| value["name"].as_str())
        .unwrap_or(match kind {
            "pr" => "Pull request",
            _ => "",
        })
        .to_string();
    let card = value.clone();
    let glyph = match kind {
        "pr" => "git-pull-request",
        _ => "file",
    };
    let pr_state = value["state"].as_str().unwrap_or("GitHub");
    let pr_draft = value["isDraft"].as_bool().unwrap_or(false);
    let tone = if kind == "pr" {
        match pr_state.to_ascii_uppercase().as_str() {
            "MERGED" | "OPEN" if !pr_draft => CardTone::Emerald,
            "CLOSED" => CardTone::Danger,
            _ => CardTone::Neutral,
        }
    } else {
        CardTone::Neutral
    };
    let mark_color = match tone {
        CardTone::Emerald => emerald_ink(),
        CardTone::Danger => danger_ink(),
        _ => content(0.68),
    };
    let pr_status_label = if pr_draft { "Draft" } else { pr_state };
    let pr_status_color = match tone {
        CardTone::Emerald => emerald_ink(),
        CardTone::Danger => danger_ink(),
        _ => quiet_ink(),
    };
    let additions = value["additions"].as_u64();
    let deletions = value["deletions"].as_u64();

    card_plate(tone)
        .child(
            div()
                .flex()
                .items_start()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_start()
                        .gap(px(10.))
                        .child(card_surface::lead_mark(
                            icon(glyph, 17.).text_color(mark_color),
                        ))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(2.))
                                .child(
                                    div()
                                        .min_w_0()
                                        .text_size(px(13.5))
                                        .line_height(px(19.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(content(0.96))
                                        .child(title),
                                )
                                .when_some(
                                    value["note"].as_str().or_else(|| value["summary"].as_str()),
                                    |d, n| {
                                        d.child(
                                            div()
                                                .text_size(px(12.5))
                                                .line_height(px(18.))
                                                .text_color(secondary_ink())
                                                .child(n.to_string()),
                                        )
                                    },
                                ),
                        ),
                )
                .when(kind == "pr", |d| {
                    d.child(card_surface::status_quiet(
                        pr_status_label.to_string(),
                        pr_status_color,
                    ))
                }),
        )
        .when(kind == "pr", |d| {
            let repo = value["repo"].as_str().unwrap_or_default();
            let num = &value["number"];
            d.child(
                div()
                    .pl(px(34.))
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_2()
                    .child(card_surface::meta_chip(format!("{repo} #{num}"), true))
                    .when_some(additions.zip(deletions), |d, (add, del)| {
                        d.child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .font_family(crate::fonts::mono())
                                .text_size(px(11.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(div().text_color(emerald_ink()).child(format!("+{add}")))
                                .child(div().text_color(danger_ink()).child(format!("-{del}"))),
                        )
                    }),
            )
        })
        .child(
            div().flex().justify_end().child(
                card_surface::tonal_btn(
                    SharedString::from(format!("mono-card-open-{fallback_id}")),
                    "Open",
                )
                .debug_selector(|| "mono-card-open".into())
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(CardAction(card.clone())))),
            ),
        )
        .into_any_element()
}

/// launchedSessionState: where a session the Mono started stands.
fn launched_state(session: &Conversation, cx: &App) -> &'static str {
    if session.needs_approval() {
        "input"
    } else if session.busy {
        "working"
    } else if !session.summary.has_messages {
        "draft"
    } else {
        match session.external_outcome(cx) {
            (false, status) if status.starts_with("Stopped") => "stopped",
            (false, _) => "failed",
            _ => "done",
        }
    }
}

/// LaunchedSessionCard: how each session `mono` started stands, for its cards
/// in the chat and on the phone.
pub(crate) fn launch_views(
    mono: &monocode_core::mono::Mono,
    owner: &crate::shell::Shell,
    cx: &App,
) -> HashMap<i64, crate::transcript::LaunchView> {
    let summaries = owner.mono_session_views(cx);
    mono.launches
        .iter()
        .map(|launch| {
            let session = owner.mono_session_entity(launch.session_id);
            let view = match session {
                Some(session) => {
                    let session = session.read(cx);
                    crate::transcript::LaunchView {
                        title: session.summary.title.clone(),
                        state: launched_state(session, cx),
                        harness: session.summary.provider.clone(),
                        cwd: session.summary.cwd.clone(),
                    }
                }
                None => {
                    let summary = summaries.iter().find(|s| s.id == launch.session_id);
                    crate::transcript::LaunchView {
                        title: summary
                            .map(|s| s.title.clone())
                            .unwrap_or_else(|| launch.title.clone()),
                        state: summary.map_or("unavailable", |s| {
                            if s.needs_input {
                                "input"
                            } else if s.busy {
                                "working"
                            } else if !s.has_messages {
                                "draft"
                            } else {
                                "done"
                            }
                        }),
                        harness: launch.harness.clone(),
                        cwd: summary
                            .map(|s| s.cwd.clone())
                            .unwrap_or_else(|| launch.cwd.clone()),
                    }
                }
            };
            (launch.session_id, view)
        })
        .collect()
}

impl Monos {
    pub(crate) fn set_project_appearances(
        &mut self,
        appearances: HashMap<String, ProjectAppearance>,
        cx: &mut Context<Self>,
    ) {
        for chat in self.chats.values() {
            let transcript = chat.read(cx).transcript.clone();
            let appearances = appearances.clone();
            transcript.update(cx, |t, cx| t.set_project_appearances(appearances, cx));
        }
    }

    pub(super) fn refresh_cards(&mut self, cx: &mut Context<Self>) {
        if let Some(id) = self.active.clone() {
            self.refresh_cards_for(&id, cx);
        }
    }

    pub(super) fn refresh_cards_for(&mut self, mono_id: &str, cx: &mut Context<Self>) {
        let Some(mono) = self.roster.get(mono_id).cloned() else {
            return;
        };
        let Some(chat) = self.chats.get(mono_id).cloned() else {
            return;
        };
        let now = monocode_core::time::now_ms();
        let (launches, appearances) = self
            .owner
            .upgrade()
            .map(|owner| {
                let shell = owner.read(cx);
                (
                    launch_views(&mono, shell, cx),
                    shell.workspace.project_appearance.clone(),
                )
            })
            .unwrap_or_default();
        let transcript = chat.read(cx).transcript.clone();
        transcript.update(cx, |t, cx| {
            t.set_launches(launches, cx);
            t.set_project_appearances(appearances, cx);
        });

        let cards = chat
            .read(cx)
            .mono_rows(cx)
            .iter()
            .enumerate()
            .filter(|(_, r)| r.role == "mono-card")
            .map(|(index, row)| (index, row.text.clone()))
            .collect::<Vec<_>>();
        for (index, text) in cards {
            let Ok(mut value) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            let original = value.clone();
            let Some(id) = value["id"].as_str().map(str::to_owned) else {
                continue;
            };
            if value["type"] == "session" {
                if let Some(session) = value["sessionId"].as_i64().and_then(|id| {
                    self.owner
                        .upgrade()
                        .and_then(|o| o.read(cx).mono_session_entity(id))
                }) {
                    let session = session.read(cx);
                    value["title"] = json!(session.summary.title);
                    value["state"] = json!(launched_state(session, cx));
                    value["harness"] = json!(session.summary.provider);
                    value["cwd"] = json!(session.summary.cwd);
                }
            } else if value["type"] == "habit" {
                let started = (self.active.as_deref() == Some(mono_id)
                    && self.habits.iter().any(|h| h.id == format!("card-{id}")))
                    || matches!(
                        mono.card_outcomes.get(&id),
                        Some(CardOutcome::StartedHabit { .. })
                    );
                value["started"] = json!(started);
                if !started && matches!(mono.card_outcomes.get(&id), Some(CardOutcome::Dismissed)) {
                    value["status"] = json!("dismissed");
                }
            } else if value["type"] == "mono" {
                // Only a Mono on the roster has a photo.
                if let Some(obj) = value.as_object_mut() {
                    obj.remove("logo");
                }
                match mono.card_outcomes.get(&id) {
                    Some(CardOutcome::Created {
                        mono_id: created_id,
                    }) => {
                        if let Some(created) = self.roster.get(created_id) {
                            value["status"] = json!("created");
                            value["createdMonoId"] = json!(created.id);
                            value["name"] = json!(created.label());
                            value["mascot"] = json!(created.mascot);
                            value["color"] = json!(created.color);
                            if let Some(logo) = &created.logo {
                                value["logo"] = json!(logo);
                            }
                        } else {
                            value["status"] = json!("removed");
                        }
                        if let Some(obj) = value.as_object_mut() {
                            obj.remove("nameTaken");
                        }
                    }
                    Some(CardOutcome::Dismissed) => {
                        value["status"] = json!("dismissed");
                        if let Some(obj) = value.as_object_mut() {
                            obj.remove("nameTaken");
                        }
                    }
                    _ => {
                        let taken = value["name"]
                            .as_str()
                            .is_some_and(|n| self.roster.has_name(n));
                        value["status"] = json!("pending");
                        if taken {
                            value["nameTaken"] = json!(true);
                        } else if let Some(obj) = value.as_object_mut() {
                            obj.remove("nameTaken");
                        }
                    }
                }
            } else if value["type"] == "mono-request" {
                if let Some(req_id) = value["requestId"].as_str()
                    && let Some(req) = self.roster.peer_requests.iter().find(|r| r.id == req_id)
                {
                    value["status"] = json!(match req.status {
                        PeerStatus::Pending => "pending",
                        PeerStatus::Answered => "answered",
                        PeerStatus::Failed => "failed",
                    });
                    if let Some(peer) = self.roster.get(&req.to_mono_id) {
                        value["toMonoName"] = json!(peer.label());
                    }
                    if let Some(answer) = &req.answer {
                        value["answer"] = json!(mono::cards::peer_answer_preview(answer));
                    }
                }
            } else if value["type"] == "choices" {
                if let Some(CardOutcome::Answered { answer, message }) = mono.card_outcomes.get(&id)
                {
                    value["chosen"] = json!(answer);
                    if let Some(msg) = message.as_deref().filter(|m| m != answer) {
                        value["chosenMessage"] = json!(msg);
                    } else if let Some(obj) = value.as_object_mut() {
                        obj.remove("chosenMessage");
                    }
                }
            } else if value["type"] == "document" {
                if let Some(document) = mono
                    .documents
                    .iter()
                    .find(|d| Some(d.id.as_str()) == value["documentId"].as_str())
                {
                    value["title"] = json!(document.title);
                    value["kind"] = json!(document.kind);
                    value["summary"] = json!(document.summary);
                }
            } else if value["type"] == "pr" {
                if self
                    .card_refresh
                    .get(&id)
                    .is_some_and(|at| now.saturating_sub(*at) < 60000)
                {
                    continue;
                }
                self.card_refresh.insert(id.clone(), now);
                let cwd = mono.projects.first().cloned().unwrap_or_else(|| ".".into());
                let repo = value["repo"].as_str().map(str::to_owned);
                let number = value["number"].as_u64().unwrap_or(0);
                let view = chat.clone();
                let work = cx
                    .background_executor()
                    .spawn(async move { mono::cards::pull_request(&cwd, repo.as_deref(), number) });
                cx.spawn(async move |_, cx| {
                    if let Ok(metadata) = work.await {
                        for key in ["title", "state", "url", "isDraft", "additions", "deletions"] {
                            value[key] = metadata[key].clone();
                        }
                        let _ = view.update(cx, |v, cx| v.mono_patch_card(index, &id, value, cx));
                    }
                })
                .detach();
                continue;
            }
            if value != original {
                let _ = chat.update(cx, |v, cx| v.mono_patch_card(index, &id, value, cx));
            }
        }
    }

    fn has_sibling_choices_card(&self, mono_id: &str, card_id: &str, cx: &App) -> bool {
        let Some(chat) = self.chats.get(mono_id) else {
            return false;
        };
        let rows = chat.read(cx).mono_rows(cx);
        let Some(card_ix) = rows.iter().position(|r| {
            r.role == "mono-card"
                && serde_json::from_str::<Value>(&r.text)
                    .ok()
                    .and_then(|v| v["id"].as_str().map(str::to_owned))
                    .as_deref()
                    == Some(card_id)
        }) else {
            return false;
        };
        let start = rows[..card_ix]
            .iter()
            .rposition(|r| r.first && r.role == "user")
            .map_or(0, |ix| ix + 1);
        let end = rows[card_ix + 1..]
            .iter()
            .position(|r| r.first && r.role == "user")
            .map_or(rows.len(), |off| card_ix + 1 + off);
        rows[start..end]
            .iter()
            .filter(|r| {
                r.role == "mono-card"
                    && serde_json::from_str::<Value>(&r.text)
                        .ok()
                        .is_some_and(|v| v["type"] == "choices")
            })
            .count()
            > 1
    }

    pub(super) fn hold_card(&mut self, session: i64, mono: &str, value: Value) {
        if let Some(run) = self.running.get_mut(&session) {
            run.cards.push(value);
        } else if let Some(mono) = self.roster.get_mut(mono) {
            mono.pending_reports.push(format!("mono-card:{value}"));
        }
    }

    pub(super) fn card_action(&mut self, mono: &str, value: &Value, cx: &mut Context<Self>) {
        let kind = value["type"].as_str().unwrap_or_default();
        if !matches!(
            kind,
            "choice"
                | "focus-composer"
                | "mono-create"
                | "mono-dismiss"
                | "mono-open"
                | "habit-dismiss"
        ) {
            self.make_active(mono, cx);
            if let Some(handle) = self.parent_window {
                let app: &mut App = cx;
                app.defer(move |cx| {
                    let _ = handle.update(cx, |_, window, _| window.activate_window());
                });
            }
        }
        match kind {
            "choice" => {
                let Some(answer) = value["text"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return;
                };
                let card_id = value["id"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let question = value["question"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty());

                if let Some(card_id) = card_id
                    && self.roster.get(mono).is_some_and(|m| {
                        matches!(
                            m.card_outcomes.get(card_id),
                            Some(CardOutcome::Answered { .. })
                        )
                    })
                {
                    return;
                }

                let multiple_in_group =
                    card_id.is_some_and(|id| self.has_sibling_choices_card(mono, id, cx));
                let sent_text = match question {
                    Some(q) if multiple_in_group => format!("{q}\n{answer}"),
                    _ => answer.to_owned(),
                };

                if let Some(card_id) = card_id {
                    let message = (sent_text != answer).then(|| sent_text.clone());
                    if let Some(m) = self.roster.get_mut(mono) {
                        m.card_outcomes.insert(
                            card_id.to_owned(),
                            CardOutcome::Answered {
                                answer: answer.to_owned(),
                                message,
                            },
                        );
                    }
                    self.save(cx);
                    self.refresh_cards_for(mono, cx);
                }

                self.enqueue_for_card(
                    mono,
                    sent_text,
                    Vec::new(),
                    false,
                    card_id.map(str::to_owned),
                    cx,
                );
            }
            "focus-composer" => {
                if let Some(handle) = self.parent_window
                    && let Some(chat) = self.chats.get(mono).cloned()
                {
                    let app: &mut App = cx;
                    app.defer(move |cx| {
                        let _ = handle.update(cx, |_, window, cx| {
                            window.focus(&chat.read(cx).input.focus_handle(cx), cx);
                        });
                    });
                }
            }
            "mono-create" => {
                let Some(card_id) = value["id"].as_str() else {
                    return;
                };
                let proposal = MonoProposal {
                    name: value["name"].as_str().unwrap_or_default().to_string(),
                    purpose: value["purpose"].as_str().unwrap_or_default().to_string(),
                    template: value["template"].as_str().map(str::to_owned),
                    soul: value["soul"].as_str().map(str::to_owned),
                    projects: value["projects"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|p| p.as_str().map(str::to_owned))
                        .collect(),
                    mascot: value["mascot"].as_str().map(str::to_owned),
                    color: value["color"].as_u64().map(|c| c as u32),
                    harness: value["harness"].as_str().map(str::to_owned),
                    model: value["model"].as_str().map(str::to_owned),
                    effort: value["effort"].as_str().map(str::to_owned),
                    note: value["note"].as_str().map(str::to_owned),
                };
                if let Err(err) = self.create_from_card(mono, card_id, proposal, cx) {
                    self.error = Some(err);
                }
            }
            "mono-dismiss" => {
                if let Some(card_id) = value["id"].as_str() {
                    let label = value["name"].as_str().unwrap_or("Mono");
                    self.dismiss_card(mono, card_id, "Mono", label, cx);
                }
            }
            "mono-open" => {
                if let Some(target_id) = value["monoId"].as_str().map(str::to_owned) {
                    if let Some(handle) = self.parent_window {
                        let manager = cx.weak_entity();
                        let app: &mut App = cx;
                        app.defer(move |cx| {
                            let _ = handle.update(cx, |_, window, cx| {
                                let _ = manager.update(cx, |this, cx| {
                                    this.open(&target_id, window, cx);
                                });
                            });
                        });
                    } else if self.roster.get(&target_id).is_some() {
                        self.make_active(&target_id, cx);
                        self.ensure_chat(&target_id, cx);
                    }
                }
            }
            "session" => {
                if let Some(id) = value["sessionId"].as_i64() {
                    self.panel_check = None;
                    self.route = Some(Route::Session(id));
                    self.show_overview(cx);
                    self.overview_tab = OverviewTab::Sessions;
                    cx.notify();
                }
            }
            "document" => {
                if let Some(id) = value["documentId"].as_str() {
                    self.open_document(id, cx);
                    self.panel_check = None;
                    self.route = Some(Route::Document(id.into()));
                    self.show_overview(cx);
                    self.overview_tab = OverviewTab::Documents;
                    cx.notify();
                }
            }
            "habit-edit" => {
                self.make_active(mono, cx);
                self.prefill_habit_from_card(value, cx);
            }
            "habit-dismiss" => {
                if let Some(card_id) = value["id"].as_str() {
                    let label = value["name"].as_str().unwrap_or("habit");
                    self.dismiss_card(mono, card_id, "habit", label, cx);
                }
            }
            "habit" => {
                let card_id = value["id"].as_str().unwrap_or_default().to_string();
                let habit_id = format!("card-{card_id}");
                if value["started"] == true {
                    self.show_overview(cx);
                    self.overview_tab = OverviewTab::Habits;
                    self.route = Some(Route::Habit(habit_id));
                    cx.notify();
                    return;
                }
                let result = serde_json::from_value::<habits::Schedule>(value["schedule"].clone())
                    .map_err(|e| e.to_string())
                    .and_then(|schedule| {
                        Habit::new(
                            value["name"].as_str().unwrap_or_default().into(),
                            value["instructions"].as_str().unwrap_or_default().into(),
                            schedule,
                            monocode_core::time::now_ms(),
                        )
                    });
                match result {
                    Ok(mut habit) => {
                        habit.id = habit_id.clone();
                        if let Some(m) = self.roster.get_mut(mono) {
                            m.card_outcomes
                                .insert(card_id, CardOutcome::StartedHabit { habit_id });
                        }
                        self.save(cx);
                        let root = self.root.clone();
                        let id = mono.to_string();
                        self.file_work(
                            id.clone(),
                            move || {
                                habits::update(&root, &id, |all| {
                                    if !all.iter().any(|h| h.id == habit.id) {
                                        all.push(habit.clone());
                                    }
                                    Ok(())
                                })
                            },
                            cx,
                        );
                        self.refresh_cards_for(mono, cx);
                        self.show_overview(cx);
                        self.overview_tab = OverviewTab::Habits;
                        self.route = None;
                    }
                    Err(e) => self.error = Some(e),
                }
            }
            "pr" => {
                if let Some(url) = value["url"]
                    .as_str()
                    .filter(|s| s.starts_with("https://github.com/"))
                {
                    cx.open_url(url);
                } else if let (Some(repo), Some(number)) =
                    (value["repo"].as_str(), value["number"].as_u64())
                {
                    cx.open_url(&format!("https://github.com/{repo}/pull/{number}"));
                }
            }
            _ => (),
        }
        cx.notify();
    }
}
