use super::*;
use gpui::{Div, ElementId, FontWeight, Hsla, Stateful};
use monocode_core::mono::{CardOutcome, MonoProposal, PeerStatus};
use serde_json::{Value, json};
use std::path::Path;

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
}

fn primary_button_colors(enabled: bool) -> (Hsla, Hsla) {
    if let Some(pair) = primary_action(enabled) {
        return pair;
    }
    if enabled {
        (content(1.), if is_light() { white(1.) } else { black(1.) })
    } else {
        (content(0.1), content(0.45))
    }
}

fn emerald_ink() -> Hsla {
    if is_light() {
        rgb(0x047857).into()
    } else {
        rgb(0x34d399).into()
    }
}

fn emerald_on_ink() -> Hsla {
    // High-contrast glyph color on top of emerald_ink() fills (~5.4:1 light, ~9.8:1 dark).
    if is_light() {
        white(1.)
    } else {
        rgb(0x062e22).into()
    }
}

fn danger_ink() -> Hsla {
    if is_light() {
        rgb(0xb91c1c).into()
    } else {
        rgb(0xf87171).into()
    }
}

fn secondary_ink() -> Hsla {
    // Keeps secondary card text >= 4.5:1 WCAG AA in dark and light themes.
    content(0.68)
}

fn card_surface() -> Div {
    div()
        .w_full()
        .max_w(px(520.))
        .rounded_xl()
        .border_1()
        .border_color(content(0.14))
        .bg(content(0.03))
        .overflow_hidden()
        .flex()
        .flex_col()
}

fn chip(label: impl Into<SharedString>, mono_font: bool) -> Div {
    div()
        .rounded_md()
        .border_1()
        .border_color(content(0.12))
        .bg(content(0.05))
        .px_2()
        .py(px(3.))
        .text_size(px(12.))
        .line_height(px(16.))
        .text_color(content(0.82))
        .when(mono_font, |d| d.font_family("Menlo"))
        .child(label.into())
}

fn quiet_btn(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Stateful<Div> {
    let label = label.into();
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .cursor_pointer()
        .h(px(32.))
        .px_2p5()
        .rounded_md()
        .flex()
        .items_center()
        .gap_1p5()
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(content(0.76))
        .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
        .child(label)
}

fn secondary_btn(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Stateful<Div> {
    let label = label.into();
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .cursor_pointer()
        .h(px(32.))
        .px_3()
        .rounded_md()
        .border_1()
        .border_color(content(0.14))
        .bg(content(0.04))
        .flex()
        .items_center()
        .gap_1p5()
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(content(0.88))
        .hover(|s| {
            s.bg(content(0.1))
                .border_color(content(0.22))
                .text_color(content(1.))
        })
        .child(label)
}

fn primary_btn(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    enabled: bool,
) -> Stateful<Div> {
    let label = label.into();
    let (bg, fg) = primary_button_colors(enabled);
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .when(enabled, |d| d.cursor_pointer())
        .h(px(32.))
        .px_3()
        .rounded_md()
        .bg(bg)
        .flex()
        .items_center()
        .gap_1p5()
        .text_size(px(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(fg)
        .when(enabled, |d| d.hover(|s| s.opacity(0.9)))
        .child(label)
}

/// The chat's one-line cards: a 12px-round outline that brightens on hover.
fn line_card(id: impl Into<ElementId>) -> Stateful<Div> {
    div()
        .id(id)
        .role(Role::Button)
        .flex()
        .max_w(px(384.))
        .min_w_0()
        .items_center()
        .gap_2p5()
        .rounded_xl()
        .border_1()
        .border_color(content(0.1))
        .line_height(px(20.))
        .hover(|s| s.border_color(content(0.2)).bg(content(0.05)))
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

/// Single-select and multi-select decision cards (Variation B v2 single-surface).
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
    let card_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("choices-{row_ix}"));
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

    let has_header = question.is_some() || note.is_some() || (multi && !answered);
    let has_question = question.is_some();
    let header_status: Option<(&'static str, Hsla)> = if answered {
        Some(("Answered", emerald_ink()))
    } else if multi {
        Some(("Multi-select", secondary_ink()))
    } else {
        None
    };
    let mut card = card_surface().debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-choices-card-{card_id}")
    });

    if has_header {
        let show_fallback_multi = !has_question && note.is_none() && multi && !answered;
        card = card.child(
            div()
                .px_4()
                .py_3()
                .flex()
                .flex_col()
                .gap_1()
                .when_some(question, |d, q| {
                    d.child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(1.))
                                    .child(q),
                            )
                            .when_some(header_status, |d, (label, color)| {
                                d.child(
                                    div()
                                        .flex_shrink_0()
                                        .text_size(px(12.))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(color)
                                        .child(label),
                                )
                            }),
                    )
                })
                .when_some(note, |d, n| {
                    d.child(
                        div()
                            .text_size(px(12.))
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

    for (ix, option) in options.into_iter().enumerate() {
        let checked = picked_set.contains(&ix);
        let mark = if multi {
            if checked {
                div()
                    .size(px(16.))
                    .flex_shrink_0()
                    .rounded_sm()
                    .bg(emerald_ink())
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon("check", 11.).text_color(emerald_on_ink()))
            } else {
                div()
                    .size(px(16.))
                    .flex_shrink_0()
                    .rounded_sm()
                    .border(px(1.5))
                    .border_color(content(0.4))
            }
        } else if checked {
            div()
                .size(px(16.))
                .flex_shrink_0()
                .rounded_full()
                .bg(emerald_ink())
                .flex()
                .items_center()
                .justify_center()
                .child(icon("check", 11.).text_color(emerald_on_ink()))
        } else {
            div()
                .size(px(16.))
                .flex_shrink_0()
                .rounded_full()
                .border(px(1.5))
                .border_color(content(0.4))
        };

        let answer = option.label.clone();
        let toggle_card_id = card_id.clone();
        let row_border = has_header || ix > 0;
        card = card.child(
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
                .min_h(px(44.))
                .px_4()
                .py_2p5()
                .flex()
                .items_center()
                .gap_3()
                .when(row_border, |d| d.border_t_1().border_color(content(0.12)))
                .when(checked && !answered, |d| d.bg(content(0.05)))
                .when(answered && !checked, |d| d.opacity(0.45))
                .when(!answered, |d| {
                    d.cursor_pointer()
                        .hover(|s| s.bg(content(0.06)))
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
                                cx.emit(CardAction(json!({"type":"choice","text":answer})));
                            }
                        }))
                })
                .child(mark)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap_0p5()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(
                                    div()
                                        .min_w_0()
                                        .text_size(px(13.))
                                        .line_height(px(19.))
                                        .font_weight(FontWeight::MEDIUM)
                                        .text_color(content(1.))
                                        .child(option.label),
                                )
                                .when(option.recommended, |d| {
                                    d.child(
                                        div()
                                            .flex_shrink_0()
                                            .text_size(px(12.))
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
                ),
        );
    }

    if !answered {
        if multi {
            let submit_card_id = card_id.clone();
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
                    .border_t_1()
                    .border_color(content(0.12))
                    .px_4()
                    .py_2p5()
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
                                    .text_size(px(12.))
                                    .text_color(secondary_ink())
                                    .child(status_text),
                            )
                            .child(
                                quiet_btn(
                                    SharedString::from(format!("mono-choice-type-{card_id}")),
                                    "Type your answer",
                                )
                                .on_click(cx.listener(
                                    |_, _, _, cx| {
                                        cx.emit(CardAction(json!({"type":"focus-composer"})));
                                    },
                                )),
                            ),
                    )
                    .child(
                        primary_btn(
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
                                    cx.emit(CardAction(json!({"type":"choice","text":reply})));
                                }
                            }))
                        }),
                    ),
            );
        } else {
            card = card.child(
                div()
                    .id(SharedString::from(format!("mono-choice-type-{card_id}")))
                    .debug_selector(|| "mono-choice-type-answer".into())
                    .role(Role::Button)
                    .aria_label("Type your answer")
                    .cursor_pointer()
                    .border_t_1()
                    .border_color(content(0.12))
                    .min_h(px(40.))
                    .px_4()
                    .py_2()
                    .flex()
                    .items_center()
                    .gap_2p5()
                    .text_size(px(12.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(secondary_ink())
                    .hover(|s| s.bg(content(0.05)).text_color(content(1.)))
                    .child(icon("pencil-edit", 14.).text_color(secondary_ink()))
                    .child("Type your answer")
                    .on_click(cx.listener(|_, _, _, cx| {
                        cx.emit(CardAction(json!({"type":"focus-composer"})));
                    })),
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
                    .border_t_1()
                    .border_color(content(0.12))
                    .px_4()
                    .py_2p5()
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
                    .border_t_1()
                    .border_color(content(0.12))
                    .px_4()
                    .py_2p5()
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

/// Mono proposal card (`type: "mono"`), Variation B v2 single-surface with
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

    let (status_label, status_color) = match status {
        "created" => ("Created".to_string(), emerald_ink()),
        "removed" => ("Removed".to_string(), secondary_ink()),
        "dismissed" => ("Not now".to_string(), secondary_ink()),
        _ if name_taken => ("Name taken".to_string(), danger_ink()),
        _ => match &template {
            Some(tpl) => (format!("Template {tpl}"), secondary_ink()),
            None => ("Proposal".to_string(), secondary_ink()),
        },
    };

    let mut card = card_surface().debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-proposal-card-{card_id}")
    });

    // Header + metadata section
    let mut top = div().px_4().py_3p5().flex().flex_col().gap_2p5().child(
        div()
            .flex()
            .items_start()
            .gap_3()
            .child(
                div()
                    .size(px(36.))
                    .flex_shrink_0()
                    .rounded_md()
                    .border_1()
                    .border_color(content(0.12))
                    .bg(content(0.05))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(avatar::avatar(&mascot, color, "idle", 22., true)),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(1.))
                                    .child(name.clone()),
                            )
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(status_color)
                                    .child(status_label),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .line_height(px(19.))
                            .text_color(secondary_ink())
                            .child(purpose.clone()),
                    ),
            ),
    );

    if let Some(note_text) = note {
        top = top.child(
            div()
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(secondary_ink())
                .child(note_text),
        );
    }

    if is_pending && name_taken && !editing {
        top = top.child(
            div()
                .debug_selector(|| "mono-proposal-name-taken-hint".into())
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(danger_ink())
                .child("A Mono with this name already exists — click Edit to rename."),
        );
    }

    if !projects.is_empty() || model.is_some() {
        let mut chips_row = div().flex().flex_wrap().items_center().gap_1p5();
        for proj in &projects {
            let short = Path::new(proj)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| proj.clone());
            chips_row = chips_row.child(chip(short, false));
        }
        if let Some(model_name) = &model {
            chips_row = chips_row.child(chip(model_name.clone(), true));
        }
        top = top.child(chips_row);
    }

    card = card.child(top);

    // Hairline-separated Inspect SOUL disclosure (zero nested card boxes)
    if soul_open {
        card = card.child(
            div()
                .border_t_1()
                .border_color(content(0.12))
                .px_4()
                .py_3()
                .bg(content(0.02))
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .text_size(px(12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(secondary_ink())
                        .child("Seeded SOUL.md"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(content(0.84))
                        .child(soul_preview.clone()),
                ),
        );
    }

    // Hairline-separated inline Edit form
    if editing && let Some(fields) = ui.editing_proposal.get(&card_id) {
        let name_input = fields.name.clone();
        let purpose_input = fields.purpose.clone();
        let soul_input = fields.soul.clone();
        card = card.child(
            div()
                .border_t_1()
                .border_color(content(0.12))
                .px_4()
                .py_3()
                .bg(content(0.02))
                .flex()
                .flex_col()
                .gap_2p5()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(secondary_ink())
                                .child("Name"),
                        )
                        .child(
                            div()
                                .rounded_md()
                                .border_1()
                                .border_color(content(0.16))
                                .bg(content(0.04))
                                .px_2p5()
                                .py_1p5()
                                .child(name_input),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(secondary_ink())
                                .child("Purpose"),
                        )
                        .child(
                            div()
                                .rounded_md()
                                .border_1()
                                .border_color(content(0.16))
                                .bg(content(0.04))
                                .px_2p5()
                                .py_1p5()
                                .child(purpose_input),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .text_size(px(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(secondary_ink())
                                .child("Seeded SOUL.md"),
                        )
                        .child(
                            div()
                                .rounded_md()
                                .border_1()
                                .border_color(content(0.16))
                                .bg(content(0.04))
                                .px_2p5()
                                .py_1p5()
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
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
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
                    .child(
                        quiet_btn(
                            SharedString::from(format!("mono-proposal-soul-{card_id}")),
                            if soul_open {
                                "Hide SOUL"
                            } else {
                                "Inspect SOUL"
                            },
                        )
                        .debug_selector(|| "mono-proposal-inspect-soul".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.mono_cards.expanded_soul.remove(&soul_id) {
                                this.mono_cards.expanded_soul.insert(soul_id.clone());
                            }
                            this.remeasure_mono_card(row_ix, cx);
                        })),
                    )
                    .child(
                        quiet_btn(
                            SharedString::from(format!("mono-proposal-edit-{card_id}")),
                            if editing { "Cancel edit" } else { "Edit" },
                        )
                        .debug_selector(|| "mono-proposal-edit".into())
                        .on_click(cx.listener(move |this, _, _, cx| {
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
                        secondary_btn(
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
                        primary_btn(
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
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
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
                secondary_btn(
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
        div()
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
            .text_size(px(12.))
            .text_color(secondary_ink())
            .child(note)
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
    let (status_label, status_color) = match status {
        "answered" => ("Answered", emerald_ink()),
        "failed" => ("Failed", danger_ink()),
        _ => ("Pending", secondary_ink()),
    };

    let status_mark = if status == "pending" {
        crate::pulse::looping(
            SharedString::from(format!("mono-req-loader-{card_id}")),
            std::time::Duration::from_secs(1),
            crate::pulse::Rate::Half,
            move |turn| {
                icon("loader-03", 13.)
                    .text_color(status_color)
                    .with_transformation(gpui::Transformation::rotate(gpui::percentage(turn)))
            },
        )
        .into_any_element()
    } else if status == "answered" {
        icon("check-circle", 13.)
            .text_color(status_color)
            .into_any_element()
    } else {
        icon("alert-circle", 13.)
            .text_color(status_color)
            .into_any_element()
    };

    let toggle_id = card_id.clone();
    let open_id = to_id.clone();
    let open_id_footer = to_id.clone();
    let open_label = format!("Open {to_name}");

    let mut card = card_surface().debug_selector({
        let card_id = card_id.clone();
        move || format!("mono-request-card-{card_id}")
    });

    card = card.child(
        div()
            .px_4()
            .py_3()
            .flex()
            .items_start()
            .gap_3()
            .child(
                div()
                    .size(px(32.))
                    .flex_shrink_0()
                    .rounded_md()
                    .border_1()
                    .border_color(content(0.12))
                    .bg(content(0.05))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon(glyph, 16.).text_color(content(0.8))),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .min_w_0()
                                    .flex()
                                    .items_center()
                                    .gap_1()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(1.))
                                    .child(verb)
                                    .child(
                                        div()
                                            .id(SharedString::from(format!(
                                                "mono-req-peer-{card_id}"
                                            )))
                                            .role(Role::Button)
                                            .aria_label(open_label.clone())
                                            .cursor_pointer()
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
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .child(
                                        div()
                                            .flex()
                                            .items_center()
                                            .gap_1()
                                            .text_size(px(12.))
                                            .font_weight(FontWeight::MEDIUM)
                                            .text_color(status_color)
                                            .child(status_mark)
                                            .child(status_label),
                                    )
                                    .child(
                                        quiet_btn(
                                            SharedString::from(format!(
                                                "mono-req-toggle-{card_id}"
                                            )),
                                            if expanded { "Hide" } else { "Show" },
                                        )
                                        .debug_selector(|| "mono-request-toggle".into())
                                        .on_click(
                                            cx.listener(move |this, _, _, cx| {
                                                if !this
                                                    .mono_cards
                                                    .expanded_request
                                                    .remove(&toggle_id)
                                                {
                                                    this.mono_cards
                                                        .expanded_request
                                                        .insert(toggle_id.clone());
                                                }
                                                this.remeasure_mono_card(row_ix, cx);
                                            }),
                                        ),
                                    ),
                            ),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .line_height(px(19.))
                            .text_color(secondary_ink())
                            .child(subject),
                    ),
            ),
    );

    if expanded {
        let mut details = div()
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_3()
            .bg(content(0.02))
            .flex()
            .flex_col()
            .gap_2p5();
        let has_reply = answer.is_some();
        if let Some(reply) = answer {
            details = details.child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .text_size(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if status == "failed" {
                                danger_ink()
                            } else {
                                secondary_ink()
                            })
                            .child(if status == "failed" {
                                "Error".to_string()
                            } else {
                                format!("Reply from {to_name}")
                            }),
                    )
                    .child(
                        div()
                            .text_size(px(13.))
                            .line_height(px(19.))
                            .text_color(content(0.9))
                            .child(reply),
                    ),
            );
        }
        if !body.is_empty() {
            details = details.child(
                div()
                    .when(has_reply, |d| {
                        d.pt_2().border_t_1().border_color(content(0.1))
                    })
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .text_size(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(secondary_ink())
                            .child("Sent request"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .line_height(px(18.))
                            .text_color(content(0.84))
                            .child(body),
                    ),
            );
        }
        if !open_id_footer.is_empty() {
            details = details.child(
                div().flex().justify_end().child(
                    secondary_btn(
                        SharedString::from(format!("mono-req-open-{card_id}")),
                        open_label,
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(CardAction(json!({
                            "type": "mono-open",
                            "monoId": open_id_footer,
                        })));
                    })),
                ),
            );
        }
        card = card.child(details);
    }

    card.into_any_element()
}

/// Habit proposal card (`type: "habit"`), unified with Variation B v2 grammar.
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

    let (status_label, status_color) = if started {
        ("Active", emerald_ink())
    } else if dismissed {
        ("Not now", secondary_ink())
    } else {
        ("Habit", secondary_ink())
    };

    let card = value.clone();
    let edit_card = value.clone();
    let toggle_id = card_id.clone();
    let dismiss_id = card_id.clone();
    let dismiss_name = title.clone();
    let start_id = card_id.clone();

    let mut body = div().px_4().py_3p5().flex().flex_col().gap_2().child(
        div()
            .flex()
            .items_start()
            .gap_3()
            .child(
                div()
                    .size(px(32.))
                    .flex_shrink_0()
                    .rounded_md()
                    .border_1()
                    .border_color(content(0.12))
                    .bg(content(0.05))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon("clock", 16.).text_color(content(0.8))),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_0p5()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(content(1.))
                                    .child(title),
                            )
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(status_color)
                                    .child(status_label),
                            ),
                    )
                    .when(!schedule_label.is_empty(), |d| {
                        d.child(
                            div()
                                .text_size(px(12.))
                                .line_height(px(18.))
                                .text_color(secondary_ink())
                                .child(schedule_label),
                        )
                    }),
            ),
    );

    let summary = note.unwrap_or_else(|| instructions.clone());
    if !summary.is_empty() {
        body = body.child(
            div()
                .text_size(px(13.))
                .line_height(px(19.))
                .text_color(secondary_ink())
                .child(summary),
        );
    }

    let mut root = card_surface()
        .debug_selector({
            let card_id = card_id.clone();
            move || format!("mono-habit-card-{card_id}")
        })
        .child(body);

    if instructions_open {
        root = root.child(
            div()
                .debug_selector(|| "mono-habit-instructions-drawer".into())
                .border_t_1()
                .border_color(content(0.12))
                .px_4()
                .py_3()
                .bg(content(0.02))
                .flex()
                .flex_col()
                .gap_1p5()
                .child(
                    div()
                        .text_size(px(12.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(secondary_ink())
                        .child("Habit instructions"),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .text_color(content(0.84))
                        .child(instructions),
                ),
        );
    }

    let footer = if started {
        div()
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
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
                secondary_btn(
                    SharedString::from(format!("mono-habit-open-{card_id}")),
                    "Open habit",
                )
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(CardAction(card.clone())))),
            )
    } else if dismissed {
        div()
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
            .text_size(px(12.))
            .text_color(secondary_ink())
            .child("Dismissed")
    } else {
        let mut left = div().flex().items_center().gap_1();
        if has_distinct_instructions {
            left = left.child(
                quiet_btn(
                    SharedString::from(format!("mono-habit-instr-{card_id}")),
                    if instructions_open {
                        "Hide"
                    } else {
                        "Instructions"
                    },
                )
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
            quiet_btn(
                SharedString::from(format!("mono-habit-edit-{card_id}")),
                "Edit",
            )
            .debug_selector(|| "mono-habit-card-edit".into())
            .on_click(cx.listener(move |_, _, _, cx| {
                let mut payload = edit_card.clone();
                payload["type"] = json!("habit-edit");
                cx.emit(CardAction(payload));
            })),
        );
        div()
            .border_t_1()
            .border_color(content(0.12))
            .px_4()
            .py_2p5()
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
                        secondary_btn(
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
                        primary_btn(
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
            .child(icon(if html { "chart-square" } else { "file" }, 16.).text_color(content(0.55)))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_size(px(13.))
                    .text_color(content(1.))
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
        Some("working") => ("Working", "loader-03", content(0.55)),
        Some("input") => ("Needs input", "clock", rgb(0xfbbf24).into()),
        Some("draft") => ("Draft", "circle-dashed-hi", content(0.45)),
        Some("failed") => ("Failed", "alert-circle", danger_ink()),
        Some("stopped") => ("Stopped", "circle-x", content(0.45)),
        Some("unavailable") => ("Unavailable", "chatting", content(0.45)),
        Some(_) => ("Done", "check-circle", {
            let mut c = emerald_ink();
            c.a = 0.9;
            c
        }),
        None => ("", "chatting", content(0.45)),
    };
    let mark = if glyph == "loader-03" {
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
                .py(px(6.))
                .pl_3()
                .pr(px(6.))
                .child(mark)
                .child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(px(13.))
                        .text_color(content(1.))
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
                            .rounded_md()
                            .border_1()
                            .border_color(content(0.1))
                            .bg(content(0.05))
                            .px_2()
                            .py(px(2.))
                            .text_size(px(12.))
                            .text_color(content(0.68))
                            .child(provider_icon(&harness, 14.))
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
    card_surface()
        .child(
            div()
                .px_4()
                .py_3p5()
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .text_size(px(14.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(content(1.))
                        .child(icon(glyph, 16.).text_color(content(0.75)))
                        .child(title),
                )
                .when_some(
                    value["note"].as_str().or_else(|| value["summary"].as_str()),
                    |d, n| {
                        d.child(
                            div()
                                .text_size(px(12.))
                                .text_color(secondary_ink())
                                .child(n.to_string()),
                        )
                    },
                )
                .when(kind == "pr", |d| {
                    let repo = value["repo"].as_str().unwrap_or_default();
                    let num = &value["number"];
                    let state = value["state"].as_str().unwrap_or("GitHub");
                    d.child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(chip(format!("{repo} #{num}"), true))
                            .child(
                                div()
                                    .text_size(px(12.))
                                    .text_color(secondary_ink())
                                    .child(state.to_string()),
                            ),
                    )
                }),
        )
        .child(
            div()
                .border_t_1()
                .border_color(content(0.12))
                .px_4()
                .py_2p5()
                .flex()
                .justify_end()
                .child(
                    secondary_btn("mono-card-open", "Open").on_click(
                        cx.listener(move |_, _, _, cx| cx.emit(CardAction(card.clone()))),
                    ),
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
        let launches = self
            .owner
            .upgrade()
            .map(|owner| launch_views(&mono, owner.read(cx), cx))
            .unwrap_or_default();
        let transcript = chat.read(cx).transcript.clone();
        transcript.update(cx, |t, cx| t.set_launches(launches, cx));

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
                        value["answer"] = json!(answer);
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
                if let Some(text) = value["text"].as_str() {
                    self.enqueue(mono, text.into(), Vec::new(), false, cx);
                }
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
