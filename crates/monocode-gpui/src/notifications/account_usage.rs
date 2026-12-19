//! Proactive top-right toast when an active provider account is running low or
//! out of usage, with one-click account switching and default updates.
use crate::theme::*;
use gpui::{Context, EventEmitter, FontWeight, Render, Role, Window, div, prelude::*, px};
use monocode_core::{provider::Kind, usage};
use std::collections::HashSet;

const AMBER_400: u32 = 0xfbbf24;
const RED_400: u32 = 0xf87171;
const GREEN_400: u32 = 0x34d399;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Level {
    Low,
    Exhausted,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Alternative {
    pub id: String,
    pub label: String,
    pub headroom: f64,
    pub is_default: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Alert {
    pub kind: Kind,
    pub account_id: String,
    pub account_label: String,
    pub level: Level,
    pub headroom: f64,
    pub resets_at: Option<i64>,
    pub project: String,
    pub mono: Option<crate::accounts::MonoBadge>,
    pub session: Option<i64>,
    pub alternative: Option<Alternative>,
    pub has_other_accounts: bool,
    pub checking_others: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AccountUsageEvent {
    Switch {
        kind: Kind,
        account_id: String,
        project: String,
        mono: Option<String>,
        session: Option<i64>,
        set_default: bool,
    },
    ManageAccounts,
    Dismiss,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct DismissKey {
    kind: Kind,
    account_id: String,
    level: Level,
    reset_bucket: Option<i64>,
}

impl DismissKey {
    fn from_alert(alert: &Alert) -> Self {
        Self {
            kind: alert.kind,
            account_id: alert.account_id.clone(),
            level: alert.level,
            // Bucket reset timestamps to 5 minutes so minor API clock jitter
            // never re-opens a dismissed toast for the same reset cycle.
            reset_bucket: alert.resets_at.map(|ms| ms.div_euclid(300_000)),
        }
    }
}

#[derive(Default)]
pub(crate) struct AccountUsageNotice {
    alert: Option<Alert>,
    dismissed: HashSet<DismissKey>,
}

impl EventEmitter<AccountUsageEvent> for AccountUsageNotice {}

impl AccountUsageNotice {
    pub(crate) fn set_alert(&mut self, alert: Option<Alert>, cx: &mut Context<Self>) {
        if self.alert != alert {
            self.alert = alert;
            cx.notify();
        }
    }

    pub(crate) fn account_recovered(
        &mut self,
        kind: Kind,
        account_id: &str,
        cx: &mut Context<Self>,
    ) {
        let before = self.dismissed.len();
        self.dismissed
            .retain(|key| key.kind != kind || key.account_id != account_id);
        let cleared_alert = self
            .alert
            .as_ref()
            .is_some_and(|a| a.kind == kind && a.account_id == account_id);
        if cleared_alert {
            self.alert = None;
        }
        if self.dismissed.len() != before || cleared_alert {
            cx.notify();
        }
    }

    pub(crate) fn is_visible(&self) -> bool {
        self.alert
            .as_ref()
            .is_some_and(|alert| !self.is_dismissed(alert))
    }

    fn is_dismissed(&self, alert: &Alert) -> bool {
        self.dismissed.contains(&DismissKey::from_alert(alert))
    }

    pub(crate) fn dismiss(&mut self, cx: &mut Context<Self>) {
        let Some(alert) = &self.alert else {
            return;
        };
        self.dismissed.insert(DismissKey::from_alert(alert));
        cx.emit(AccountUsageEvent::Dismiss);
        cx.notify();
    }
}

fn tinted(hex: u32, alpha: f32) -> gpui::Hsla {
    let mut color: gpui::Hsla = gpui::rgb(hex).into();
    color.a = alpha;
    color
}

impl Render for AccountUsageNotice {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(alert) = self.alert.as_ref().filter(|a| !self.is_dismissed(a)) else {
            return div().into_any_element();
        };
        let exhausted = alert.level == Level::Exhausted;
        let tone_hex = if exhausted { RED_400 } else { AMBER_400 };
        let title = if exhausted {
            format!("{} out of usage", alert.kind.label())
        } else {
            format!("{} usage running low", alert.kind.label())
        };
        let now = usage::now_ms();
        let reset_text = alert
            .resets_at
            .filter(|at| *at > now)
            .map(|at| format!("resets in {}", usage::duration(at - now)));
        let summary = match (exhausted, reset_text) {
            (true, Some(reset)) => format!("{} · no usage left · {reset}", alert.account_label),
            (true, None) => format!("{} · no usage left", alert.account_label),
            (false, Some(reset)) => {
                format!(
                    "{} · {:.0}% left · {reset}",
                    alert.account_label, alert.headroom
                )
            }
            (false, None) => format!("{} · {:.0}% left", alert.account_label, alert.headroom),
        };

        let header = div()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(
                div()
                    .size(px(24.))
                    .flex_shrink_0()
                    .rounded(px(6.))
                    .bg(tinted(tone_hex, 0.14))
                    .border_1()
                    .border_color(tinted(tone_hex, 0.25))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(provider_icon(alert.kind.id(), 14.)),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .child(
                                div()
                                    .size(px(6.))
                                    .flex_shrink_0()
                                    .rounded_full()
                                    .bg(gpui::rgb(tone_hex)),
                            )
                            .child(
                                div()
                                    .truncate()
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(title.clone()),
                            ),
                    )
                    .child(
                        div()
                            .mt(px(1.))
                            .truncate()
                            .text_size(px(11.))
                            .text_color(content(0.55))
                            .child(summary),
                    ),
            )
            .child(
                div()
                    .id("dismiss-account-usage-notice")
                    .debug_selector(|| "dismiss-account-usage-notice".into())
                    .role(Role::Button)
                    .aria_label("Dismiss usage notice")
                    .size(px(24.))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(6.))
                    .text_color(content(0.45))
                    .cursor_pointer()
                    .hover(|s| s.bg(content(0.1)).text_color(content(1.)))
                    .on_click(cx.listener(|this, _, _, cx| this.dismiss(cx)))
                    .child(icon("close", 12.)),
            );

        let mut content_box = div().relative().p(px(12.)).child(header);

        if let Some(alt) = &alert.alternative {
            let dot_hex = if alt.headroom > 20. {
                GREEN_400
            } else {
                AMBER_400
            };
            let kind = alert.kind;
            let project = alert.project.clone();
            let mono_id = alert.mono.as_ref().map(|m| m.id.clone());
            let switch_default_mono = mono_id.clone();
            let local_switch_label = match &alert.mono {
                Some(m) if !m.name.trim().is_empty() => format!("Switch for {}", m.name),
                Some(_) => "Switch for mono".into(),
                None => "Switch for project".into(),
            };
            let local_aria_label = match &alert.mono {
                Some(m) if !m.name.trim().is_empty() => {
                    format!("Switch {} to {}", m.name, alt.label)
                }
                Some(_) => format!("Switch Mono to {}", alt.label),
                None => format!("Switch project to {}", alt.label),
            };
            let session = alert.session;
            let switch_id = alt.id.clone();
            let switch_default_id = alt.id.clone();
            let switch_default_project = project.clone();
            let alt_label = alt.label.clone();
            let alt_is_default = alt.is_default;
            let mut accent_bg = accent_color();
            accent_bg.a = 0.16;
            let mut accent_text = accent_color();
            accent_text.a = 0.95;

            content_box = content_box
                .child(
                    div()
                        .mt(px(10.))
                        .px(px(10.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .bg(content(0.05))
                        .border_1()
                        .border_color(content(0.08))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(
                            div()
                                .size(px(6.))
                                .flex_shrink_0()
                                .rounded_full()
                                .bg(gpui::rgb(dot_hex)),
                        )
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .child(
                                    div()
                                        .truncate()
                                        .text_size(px(12.))
                                        .font_weight(FontWeight::MEDIUM)
                                        .child(alt_label.clone()),
                                )
                                .when(alt_is_default, |d| {
                                    d.child(
                                        div()
                                            .flex_shrink_0()
                                            .px_1()
                                            .rounded_sm()
                                            .bg(accent_bg)
                                            .text_size(px(9.))
                                            .line_height(px(16.))
                                            .text_color(accent_text)
                                            .child("Global"),
                                    )
                                }),
                        )
                        .child(
                            div()
                                .flex_shrink_0()
                                .text_size(px(11.))
                                .text_color(content(0.55))
                                .child(format!("{:.0}% left", alt.headroom)),
                        ),
                )
                .child(
                    div()
                        .mt(px(10.))
                        .flex()
                        .items_center()
                        .justify_end()
                        .gap(px(6.))
                        .when(!alt_is_default, |d| {
                            d.child(
                                div()
                                    .id("account-usage-switch-default")
                                    .debug_selector(|| "account-usage-switch-default".into())
                                    .role(Role::Button)
                                    .aria_label(format!("Switch to {alt_label} globally"))
                                    .cursor_pointer()
                                    .rounded(px(6.))
                                    .px(px(10.))
                                    .py(px(6.))
                                    .text_size(px(11.))
                                    .text_color(content(0.75))
                                    .bg(content(0.06))
                                    .hover(|s| s.bg(content(0.12)).text_color(content(1.)))
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        cx.emit(AccountUsageEvent::Switch {
                                            kind,
                                            account_id: switch_default_id.clone(),
                                            project: switch_default_project.clone(),
                                            mono: switch_default_mono.clone(),
                                            session,
                                            set_default: true,
                                        });
                                    }))
                                    .child("Switch globally"),
                            )
                        })
                        .child(
                            div()
                                .id("account-usage-switch")
                                .debug_selector(|| "account-usage-switch".into())
                                .role(Role::Button)
                                .aria_label(local_aria_label)
                                .cursor_pointer()
                                .rounded(px(6.))
                                .px(px(10.))
                                .py(px(6.))
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .text_size(px(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .bg(content(0.14))
                                .hover(|s| s.bg(content(0.2)))
                                .on_click(cx.listener(move |_, _, _, cx| {
                                    cx.emit(AccountUsageEvent::Switch {
                                        kind,
                                        account_id: switch_id.clone(),
                                        project: project.clone(),
                                        mono: mono_id.clone(),
                                        session,
                                        set_default: false,
                                    });
                                }))
                                .children(alert.mono.as_ref().map(|m| {
                                    crate::monos::avatar::portrait(
                                        m.logo.as_deref(),
                                        &m.mascot,
                                        m.color,
                                        "idle",
                                        12.,
                                        true,
                                    )
                                }))
                                .child(div().max_w(px(140.)).truncate().child(local_switch_label)),
                        ),
                );
        } else {
            let status_note = if alert.checking_others {
                "Checking other accounts…"
            } else if alert.has_other_accounts {
                "Other accounts don't have usage available right now."
            } else {
                "Add another account in Settings to switch when usage runs low."
            };
            let action_label = if alert.has_other_accounts {
                "Manage accounts"
            } else {
                "Add account"
            };
            content_box = content_box
                .child(
                    div()
                        .mt(px(8.))
                        .text_size(px(11.))
                        .line_height(px(16.))
                        .text_color(content(0.55))
                        .child(status_note),
                )
                .child(
                    div().mt(px(10.)).flex().justify_end().child(
                        div()
                            .id("account-usage-manage")
                            .debug_selector(|| "account-usage-manage".into())
                            .role(Role::Button)
                            .aria_label(action_label)
                            .cursor_pointer()
                            .rounded(px(6.))
                            .px(px(10.))
                            .py(px(6.))
                            .text_size(px(11.))
                            .font_weight(FontWeight::MEDIUM)
                            .bg(content(0.1))
                            .hover(|s| s.bg(content(0.16)))
                            .on_click(cx.listener(|_, _, _, cx| {
                                cx.emit(AccountUsageEvent::ManageAccounts);
                            }))
                            .child(action_label),
                    ),
                );
        }

        super::surface::glass_frame()
            .id("account-usage-notice")
            .debug_selector(|| "account-usage-notice".into())
            .role(Role::Status)
            .aria_label(title)
            .border_color(tinted(tone_hex, 0.28))
            .child(content_box)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    fn sample_alert(level: Level, resets_at: Option<i64>, alt_default: bool) -> Alert {
        Alert {
            kind: Kind::Claude,
            account_id: "default".into(),
            account_label: "Default account".into(),
            level,
            headroom: if level == Level::Exhausted { 0. } else { 15. },
            resets_at,
            project: "/work/monocode".into(),
            mono: None,
            session: Some(7),
            alternative: Some(Alternative {
                id: "account-work".into(),
                label: "Work".into(),
                headroom: 88.,
                is_default: alt_default,
            }),
            has_other_accounts: true,
            checking_others: false,
        }
    }

    #[gpui::test]
    fn dismissal_sticks_across_jitter_escalates_on_exhaustion_and_clears_on_recovery(
        cx: &mut gpui::TestAppContext,
    ) {
        let notice = cx.new(|_| AccountUsageNotice::default());
        let reset = usage::now_ms() + 3_600_000;
        notice.update(cx, |n, cx| {
            n.set_alert(Some(sample_alert(Level::Low, Some(reset), false)), cx);
            assert!(n.is_visible());
            n.dismiss(cx);
            assert!(!n.is_visible());
            // Minor timestamp jitter in the same reset bucket stays dismissed.
            n.set_alert(
                Some(sample_alert(Level::Low, Some(reset + 2_000), false)),
                cx,
            );
            assert!(!n.is_visible());
            // Escalating from Low to Exhausted surfaces the notice again.
            n.set_alert(Some(sample_alert(Level::Exhausted, Some(reset), false)), cx);
            assert!(n.is_visible());
            n.dismiss(cx);
            assert!(!n.is_visible());
            // Recovering clears dismissals for the account.
            n.account_recovered(Kind::Claude, "default", cx);
            n.set_alert(Some(sample_alert(Level::Low, Some(reset), false)), cx);
            assert!(n.is_visible());
        });
    }

    #[gpui::test]
    fn switch_and_switch_default_buttons_emit_expected_events(cx: &mut gpui::TestAppContext) {
        let events: Rc<RefCell<Vec<AccountUsageEvent>>> = Default::default();
        let captured = events.clone();
        let notice = cx.new(|_| AccountUsageNotice::default());
        let _sub = cx.update(|cx| {
            cx.subscribe(&notice, move |_, event: &AccountUsageEvent, _| {
                captured.borrow_mut().push(event.clone());
            })
        });
        let window = cx.update(|cx| {
            notice.update(cx, |n, cx| {
                n.set_alert(Some(sample_alert(Level::Exhausted, None, false)), cx);
            });
            cx.open_window(Default::default(), |_, _| notice.clone())
                .unwrap()
        });
        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.refresh().unwrap();

        let switch_btn = visual.debug_bounds("account-usage-switch").unwrap();
        let default_btn = visual.debug_bounds("account-usage-switch-default").unwrap();
        visual.simulate_click(switch_btn.center(), Default::default());
        visual.simulate_click(default_btn.center(), Default::default());

        assert_eq!(
            *events.borrow(),
            vec![
                AccountUsageEvent::Switch {
                    kind: Kind::Claude,
                    account_id: "account-work".into(),
                    project: "/work/monocode".into(),
                    mono: None,
                    session: Some(7),
                    set_default: false,
                },
                AccountUsageEvent::Switch {
                    kind: Kind::Claude,
                    account_id: "account-work".into(),
                    project: "/work/monocode".into(),
                    mono: None,
                    session: Some(7),
                    set_default: true,
                },
            ]
        );

        // Mono alert forwards the Mono id on switch events.
        events.borrow_mut().clear();
        let mut mono_alert = sample_alert(Level::Low, None, false);
        mono_alert.mono = Some(crate::accounts::MonoBadge {
            id: "mono-42".into(),
            name: "Research".into(),
            mascot: "cat".into(),
            color: 0xe86b5f,
            logo: None,
        });
        notice.update(visual, |n, cx| n.set_alert(Some(mono_alert), cx));
        visual.refresh().unwrap();
        let switch_btn = visual.debug_bounds("account-usage-switch").unwrap();
        visual.simulate_click(switch_btn.center(), Default::default());
        assert_eq!(
            *events.borrow(),
            vec![AccountUsageEvent::Switch {
                kind: Kind::Claude,
                account_id: "account-work".into(),
                project: "/work/monocode".into(),
                mono: Some("mono-42".into()),
                session: Some(7),
                set_default: false,
            }]
        );

        // When the alternative is already the default, omit the redundant button.
        notice.update(visual, |n, cx| {
            n.set_alert(Some(sample_alert(Level::Exhausted, None, true)), cx);
        });
        visual.refresh().unwrap();
        assert!(visual.debug_bounds("account-usage-switch").is_some());
        assert!(
            visual
                .debug_bounds("account-usage-switch-default")
                .is_none()
        );
    }
}
