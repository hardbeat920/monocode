//! The original PlanPreview actions, backed by host-owned plan identities.
use super::*;
use crate::conversation::remote_plans::Plan;
use gpui::AnyElement;

impl TranscriptView {
    pub(super) fn remote_plan_card(&self, plan: &Plan, cx: &mut Context<Self>) -> AnyElement {
        let open = plan.clone();
        let build = plan.clone();
        let enabled = plan.can_build(self.streaming);
        let summary = plan.summary();
        let tone = if plan.streaming {
            crate::card_surface::CardTone::Working
        } else {
            crate::card_surface::CardTone::Neutral
        };
        let status = if plan.streaming {
            crate::card_surface::status_loud(
                "Drafting",
                crate::card_surface::CardTone::Working,
                Some(
                    crate::card_surface::status_dot(crate::card_surface::working_ink())
                        .into_any_element(),
                ),
            )
        } else {
            crate::card_surface::status_quiet("Plan", crate::card_surface::quiet_ink())
        };
        crate::card_surface::plate(tone)
            .id(SharedString::from(format!("remote-plan-{}", plan.id)))
            .my_2()
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(crate::card_surface::lead_mark(
                        icon(
                            if plan.streaming {
                                "loader"
                            } else {
                                "file-text"
                            },
                            16.,
                        )
                        .text_color(if plan.streaming {
                            crate::card_surface::working_ink()
                        } else {
                            content(0.6)
                        }),
                    ))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .gap(px(3.))
                            .child(
                                div()
                                    .text_size(px(14.))
                                    .line_height(px(20.))
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .text_color(content(0.95))
                                    .truncate()
                                    .child(plan.title()),
                            )
                            .when(!summary.is_empty(), |d| {
                                d.child(
                                    div()
                                        .text_size(px(12.5))
                                        .line_height(px(18.))
                                        .text_color(crate::card_surface::secondary_ink())
                                        .child(summary),
                                )
                            }),
                    )
                    .child(status),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_end()
                    .gap(px(8.))
                    .child(
                        crate::card_surface::tonal_btn(
                            SharedString::from(format!("open-plan-{}", plan.id)),
                            "Open",
                        )
                        .aria_label("Open plan")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.emit(ResponseRequest::RemotePlan {
                                id: open.id.clone(),
                                text: open.text.clone(),
                                build: false,
                            })
                        })),
                    )
                    .child(
                        crate::card_surface::primary_btn(
                            SharedString::from(format!("build-plan-{}", plan.id)),
                            plan.build_label(),
                            enabled,
                        )
                        .aria_label("Build approved plan")
                        .on_click(cx.listener(move |_, _, _, cx| {
                            if enabled {
                                cx.emit(ResponseRequest::RemotePlan {
                                    id: build.id.clone(),
                                    text: build.text.clone(),
                                    build: true,
                                });
                            }
                        })),
                    ),
            )
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[gpui::test]
    fn remote_plans_render_as_cards_in_their_source_position(cx: &mut gpui::TestAppContext) {
        cx.update(|cx| {
            let view=cx.new(|cx| {
                let mut view=TranscriptView::new();
                view.patch(0,vec![
                    Row{role:"user".into(),text:"Make a plan".into(),first:true,sent_at:None},
                    Row{role:"remote-plan".into(),text:serde_json::json!({"id":"host-plan","text":"# Plan\n\n- Step","status":"ready","streaming":false}).to_string(),first:true,sent_at:None},
                    Row{role:"assistant".into(),text:"Ready for review".into(),first:true,sent_at:None}
                ],cx);
                view
            });
            let cards:Vec<_>=view.read(cx).rows.iter().filter(|row|matches!(row.body,Body::RemotePlan(_))).collect();
            assert_eq!(cards.len(),1);
            assert_eq!(cards[0].key.0,1);
            assert_eq!(view.read(cx).source_rows()[2].text,"Ready for review");
        });
    }
}
