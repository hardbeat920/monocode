//! LiveAgentsPreview.tsx: the sidebar's card of working and unseen finished
//! sessions, across every project.
use super::*;

const LIVE_AGENT_MIN: usize = 2;
const LIVE_AGENT_CAP: usize = 4;
const LIVE_AGENT_AREA_ICON_CAP: usize = 3;
// Tailwind amber-400 and emerald-400.
const AMBER: u32 = 0xfbbf24;
const EMERALD: u32 = 0x34d399;

struct LiveAgent {
    id: i64,
    cwd: String,
    provider: String,
    title: String,
    activity: String,
    started_at: Option<u64>,
    duration_ms: Option<u64>,
    needs_approval: bool,
    waiting: bool,
    done: bool,
}

/// Unique working project directories in display order, capped for the compact header strip.
fn unique_working_areas(agents: &[LiveAgent], cap: usize) -> Vec<&str> {
    let mut areas = Vec::new();
    for agent in agents {
        let cwd = agent.cwd.as_str();
        if !areas.contains(&cwd) {
            areas.push(cwd);
            if areas.len() >= cap {
                break;
            }
        }
    }
    areas
}

/// liveAgents.ts's formatLiveElapsed.
fn live_elapsed(ms: u64) -> String {
    let seconds = ((ms + 500) / 1000).max(1);
    if seconds < 60 {
        return format!("{seconds}s");
    }
    let (minutes, rest) = (seconds / 60, seconds % 60);
    if minutes < 60 {
        return if rest > 0 {
            format!("{minutes}m {rest}s")
        } else {
            format!("{minutes}m")
        };
    }
    let (hours, rest) = (minutes / 60, minutes % 60);
    if rest > 0 {
        format!("{hours}h {rest}m")
    } else {
        format!("{hours}h")
    }
}

/// Milliseconds until `live_elapsed` shows something else for a run this old:
/// labels count seconds for the first hour and minutes after that.
fn next_label_change(ms: u64) -> u64 {
    // live_elapsed rounds to the nearest second.
    let shown = ms + 500;
    let step = if shown >= 3_600_000 { 60_000 } else { 1_000 };
    step - shown % step
}

impl Shell {
    fn live_agents(&self, cx: &App) -> Vec<LiveAgent> {
        let mut agents: Vec<_> = self
            .order
            .iter()
            .filter_map(|id| {
                let view = self.sessions.get(id)?.read(cx);
                let done = !view.busy && self.unseen_finished.contains(id);
                if view.summary.archived || !(view.responding() || done) {
                    return None;
                }
                let (live_activity, started_at, duration_ms) = view
                    .transcript
                    .read(cx)
                    .live_turn_activity(&view.summary.cwd);
                let needs_approval = view.needs_approval();
                let waiting = !needs_approval
                    && !done
                    && live_activity
                        .as_ref()
                        .is_some_and(|a| a.kind == crate::transcript::ActivityKind::Waiting);
                Some(LiveAgent {
                    id: *id,
                    cwd: view.summary.cwd.clone(),
                    provider: view.summary.provider.clone(),
                    title: view.display_title(),
                    activity: if needs_approval {
                        "Need approval".into()
                    } else if done {
                        "Done".into()
                    } else {
                        live_activity
                            .map(|a| a.label)
                            .unwrap_or_else(|| "Working".into())
                    },
                    started_at,
                    duration_ms: duration_ms.filter(|_| done),
                    needs_approval,
                    waiting,
                    done,
                })
            })
            .collect();
        // compareLiveAgents: approvals first, finished last, then oldest first.
        agents.sort_by_key(|a| (!a.needs_approval, a.done, a.started_at.unwrap_or(u64::MAX)));
        agents
    }

    fn working_area_icon(&self, path: &str, ix: usize) -> AnyElement {
        let appearance = self.appearance(path);
        let (seed, side) = if path.starts_with("remote://") {
            (path.to_owned(), 12.)
        } else {
            (crate::workspace::project_name(path), 10.)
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
                    side,
                ))
                .into_any_element()
        } else {
            crate::project_settings::project_icon(&appearance, &seed, side)
        };
        div()
            .debug_selector(move || format!("live-agents-area-{ix}"))
            .size(px(14.))
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_center()
            .child(mark)
            .into_any_element()
    }

    pub(super) fn live_agents_preview(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let agents = if self.workspace.preferences.working_agents
            && self.workspace.sidebar_activity_visible
        {
            self.live_agents(cx)
        } else {
            Vec::new()
        };
        let shown = agents.len() >= LIVE_AGENT_MIN;
        let collapsed = self.workspace.sidebar_activity_collapsed;
        self.live_marks.retain(|id, _| {
            shown
                && !collapsed
                && agents
                    .iter()
                    .any(|a| a.id == *id && !a.done && !a.waiting && !a.needs_approval)
        });
        let ticking =
            shown && !collapsed && agents.iter().any(|a| !a.done && a.started_at.is_some());
        let now = monocode_core::time::now_ms();
        self.live_next_change = agents
            .iter()
            .filter(|a| !a.done)
            .filter_map(|a| a.started_at)
            .map(|at| next_label_change(now.saturating_sub(at)))
            .min()
            .unwrap_or(1000);
        if !ticking {
            self.live_tick = None;
        } else if self.live_tick.is_none() {
            self.live_tick = Some(cx.spawn(async move |this, cx| {
                loop {
                    let Ok(wait) = this.update(cx, |this, _| this.live_next_change) else {
                        break;
                    };
                    cx.background_executor()
                        .timer(std::time::Duration::from_millis(wait.max(50)))
                        .await;
                    // The card only matters while someone is looking at the app.
                    let result = this.update(cx, |this, cx| {
                        if crate::pulse::app_active(cx) {
                            this.notify_sidebar(cx);
                        }
                    });
                    if result.is_err() {
                        break;
                    }
                }
            }));
        }
        if !shown {
            self.live_agents_expanded = false;
            return None;
        }
        let count = agents.len();
        let extra = count.saturating_sub(LIVE_AGENT_CAP);
        let expanded = self.live_agents_expanded;
        let all_waiting = agents.iter().any(|a| a.waiting)
            && !agents
                .iter()
                .any(|a| !a.done && !a.waiting && !a.needs_approval);
        let area_icons: Vec<_> = if collapsed {
            unique_working_areas(&agents, LIVE_AGENT_AREA_ICON_CAP)
                .into_iter()
                .enumerate()
                .map(|(ix, cwd)| self.working_area_icon(cwd, ix))
                .collect()
        } else {
            Vec::new()
        };
        let cards: Vec<_> = if collapsed {
            Vec::new()
        } else {
            let now = monocode_core::time::now_ms();
            agents
                .into_iter()
                .take(if expanded { count } else { LIVE_AGENT_CAP })
                .map(|agent| self.live_agent_card(agent, now, cx))
                .collect()
        };
        let dot: AnyElement = if all_waiting {
            div()
                .size(px(6.))
                .flex_shrink_0()
                .rounded_full()
                .bg(crate::card_surface::amber_ink())
                .into_any_element()
        } else {
            crate::pulse::looping(
                "live-agents-pulse",
                std::time::Duration::from_secs(2),
                crate::pulse::Rate::Half,
                |phase| {
                    // Smooth cosine pulse between 0.45 and 1.0; phase 0 (reduced motion) is 1.0.
                    let alpha = 0.725 + 0.275 * (phase * std::f32::consts::TAU).cos();
                    let accent = accent_color();
                    div()
                        .size(px(6.))
                        .flex_shrink_0()
                        .rounded_full()
                        .bg(accent)
                        .shadow(vec![
                            BoxShadow::new(px(0.), px(0.), accent).blur_radius(px(8.)),
                        ])
                        .opacity(alpha)
                },
            )
            .into_any_element()
        };
        let toggle_label = if collapsed {
            format!("Expand working agents ({count})")
        } else {
            format!("Collapse working agents ({count})")
        };
        Some(
            div()
                .id("live-agents")
                .debug_selector(|| "sidebar-activity-card".into())
                .role(Role::Group)
                .aria_label(format!("{count} working agents"))
                .flex_shrink_0()
                .px_2()
                .when(self.workspace.boxy_layout(), |d| d.pb_2())
                .child(
                    div()
                        .overflow_hidden()
                        .rounded_lg()
                        .bg(content(0.05))
                        .child(
                            div()
                                .id("live-agents-toggle")
                                .debug_selector(|| "live-agents-toggle".into())
                                .group("live-agents-toggle")
                                .role(Role::Button)
                                .aria_label(toggle_label)
                                .aria_expanded(!collapsed)
                                .cursor_pointer()
                                .w_full()
                                .h(px(32.))
                                .flex()
                                .items_center()
                                .gap_2()
                                .px_3()
                                .hover(|s| s.bg(content(0.08)))
                                .child(dot)
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .text_size(px(12.))
                                        .text_color(content(0.5))
                                        .group_hover("live-agents-toggle", |s| {
                                            s.text_color(content(0.85))
                                        })
                                        .child("Working"),
                                )
                                .when(!area_icons.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .debug_selector(|| "live-agents-areas".into())
                                            .flex()
                                            .flex_shrink_0()
                                            .items_center()
                                            .gap_1()
                                            .children(area_icons),
                                    )
                                })
                                .child(
                                    div()
                                        .flex_shrink_0()
                                        .text_size(px(11.))
                                        .text_color(content(0.45))
                                        .child(count.to_string()),
                                )
                                .child(
                                    icon(
                                        if collapsed {
                                            "chevron-up"
                                        } else {
                                            "chevron-down"
                                        },
                                        12.,
                                    )
                                    .text_color(content(0.45))
                                    .group_hover("live-agents-toggle", |s| {
                                        s.text_color(content(0.85))
                                    }),
                                )
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.workspace.sidebar_activity_collapsed =
                                        !this.workspace.sidebar_activity_collapsed;
                                    this.persist(cx);
                                    this.notify_sidebar(cx);
                                })),
                        )
                        .when(!collapsed, |d| {
                            d.child(
                                div()
                                    .id("live-agents-list")
                                    .debug_selector(|| "live-agents-list".into())
                                    .flex()
                                    .flex_col()
                                    .gap_px()
                                    .px_1()
                                    .when(extra == 0, |d| d.pb_1())
                                    .when(expanded, |d| d.max_h(px(360.)).overflow_y_scroll())
                                    .children(cards),
                            )
                            .when(extra > 0, |d| {
                                d.child(
                                    div()
                                        .id("live-agents-more")
                                        .debug_selector(|| "live-agents-more".into())
                                        .group("live-agents-more")
                                        .role(Role::Button)
                                        .aria_expanded(expanded)
                                        .cursor_pointer()
                                        .w_full()
                                        .flex()
                                        .items_center()
                                        .justify_center()
                                        .gap_1()
                                        .px_2()
                                        .py_1p5()
                                        .text_size(px(11.))
                                        .text_color(content(0.5))
                                        .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
                                        .child(
                                            icon(
                                                if expanded {
                                                    "chevron-up"
                                                } else {
                                                    "chevron-down"
                                                },
                                                12.,
                                            )
                                            .text_color(content(0.5))
                                            .group_hover("live-agents-more", |s| {
                                                s.text_color(content(1.))
                                            }),
                                        )
                                        .child(if expanded {
                                            "Show less".to_owned()
                                        } else {
                                            format!("{extra} more")
                                        })
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.live_agents_expanded = !this.live_agents_expanded;
                                            this.notify_sidebar(cx);
                                        })),
                                )
                            })
                        }),
                )
                .into_any(),
        )
    }

    fn live_agent_card(
        &mut self,
        agent: LiveAgent,
        now: u64,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let id = agent.id;
        let project = self.project_label(&agent.cwd);
        let elapsed = if agent.done {
            agent.duration_ms.map(live_elapsed)
        } else {
            agent
                .started_at
                .map(|at| live_elapsed(now.saturating_sub(at)))
        };
        let selected = self.selected_sessions.contains(&id)
            || (self.workspace.active == Some(id) && !self.mono_active(cx));
        let status: AnyElement = if agent.needs_approval {
            icon("alert-circle", 12.)
                .text_color(rgb(AMBER))
                .into_any_element()
        } else if agent.done {
            icon("check", 12.)
                .text_color(rgb(EMERALD))
                .into_any_element()
        } else if agent.waiting {
            icon("clock", 12.)
                .text_color(crate::card_surface::amber_ink())
                .into_any_element()
        } else {
            let provider = agent.provider.clone();
            let mark = self
                .live_marks
                .entry(id)
                .or_insert_with(|| {
                    cx.new(|cx| {
                        let mut mark = SessionMark::tab(provider.clone());
                        mark.set(&provider, MarkState::Working, cx);
                        mark
                    })
                })
                .clone();
            div()
                .size(px(12.))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(mark)
                .into_any_element()
        };
        let label = [
            Some(agent.title.clone()),
            Some(project.clone()),
            Some(agent.activity.clone()),
            elapsed.clone(),
        ]
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
        div()
            .id(("live-agent", id as usize))
            .debug_selector(move || format!("live-agent-{id}"))
            .role(Role::Button)
            .aria_label(label)
            .cursor_pointer()
            .w_full()
            .flex()
            .flex_col()
            .rounded_md()
            .px_2()
            .py_1p5()
            .when(selected, |d| d.bg(content(0.1)))
            .when(!selected, |d| d.hover(|s| s.bg(content(0.08))))
            .child(
                div()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(self.project_mark(&agent.cwd, 8.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(13.))
                            .line_height(px(18.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(content(1.))
                            .child(agent.title),
                    ),
            )
            .child(
                div()
                    .mt_1()
                    .pl_4()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(11.))
                    .line_height(px(14.))
                    .text_color(if agent.needs_approval {
                        rgb(AMBER).into()
                    } else if agent.done {
                        rgb(EMERALD).into()
                    } else if agent.waiting {
                        crate::card_surface::amber_ink()
                    } else {
                        content(0.5)
                    })
                    .child(status)
                    .child(div().min_w_0().truncate().child(agent.activity)),
            )
            .child(
                div()
                    .mt_1()
                    .pl_4()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .text_size(px(11.))
                    .line_height(px(14.))
                    .text_color(content(0.45))
                    .child(provider_icon(&agent.provider, 12.))
                    .child(div().flex_1().min_w_0().truncate().child(project))
                    .children(elapsed.map(|elapsed| div().flex_shrink_0().child(elapsed))),
            )
            .on_click(cx.listener(move |this, _, window, cx| {
                this.selected_sessions.clear();
                this.selection_anchor = Some(id);
                this.open(id, window, cx);
                this.invalidate_chrome(cx);
                cx.notify();
            }))
            .into_any()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{TestAppContext, VisualTestContext};

    fn sample_agent(id: i64, cwd: &str) -> LiveAgent {
        LiveAgent {
            id,
            cwd: cwd.into(),
            provider: "claude".into(),
            title: format!("Agent {id}"),
            activity: "Working".into(),
            started_at: Some(1_000),
            duration_ms: None,
            needs_approval: false,
            waiting: false,
            done: false,
        }
    }

    #[test]
    fn unique_working_areas_preserves_order_deduplicates_and_caps() {
        let agents = vec![
            sample_agent(1, "/work/alpha"),
            sample_agent(2, "/work/beta"),
            sample_agent(3, "/work/alpha"),
            sample_agent(4, "/work/gamma"),
            sample_agent(5, "/work/delta"),
        ];
        assert_eq!(
            unique_working_areas(&agents, LIVE_AGENT_AREA_ICON_CAP),
            vec!["/work/alpha", "/work/beta", "/work/gamma"]
        );
    }

    #[gpui::test]
    fn working_bar_collapses_to_slim_row_with_area_icons_and_persists(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let (window, a, b) = super::super::tests::window(cx);
        window
            .update(cx, |shell, _, cx| {
                shell.sessions[&a].update(cx, |session, _| {
                    session.summary.cwd = "/work/alpha".into();
                    session.busy = true;
                });
                shell.sessions[&b].update(cx, |session, _| {
                    session.summary.cwd = "/work/beta".into();
                    session.busy = true;
                });
                shell.workspace.new_layout_boxy = false;
                shell.invalidate_chrome(cx);
            })
            .unwrap();
        let visual = &mut VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();

        assert!(visual.debug_bounds("sidebar-activity-card").is_some());
        assert!(visual.debug_bounds("live-agents-list").is_some());
        assert!(visual.debug_bounds("live-agents-areas").is_none());

        let toggle = visual.debug_bounds("live-agents-toggle").unwrap();
        assert_eq!(toggle.size.height, px(32.));

        visual.simulate_click(toggle.center(), Default::default());
        visual.run_until_parked();

        let collapsed_card = visual.debug_bounds("sidebar-activity-card").unwrap();
        assert_eq!(collapsed_card.size.height, px(32.));
        assert!(visual.debug_bounds("live-agents-list").is_none());
        assert!(visual.debug_bounds("live-agents-areas").is_some());
        assert!(visual.debug_bounds("live-agents-area-0").is_some());
        assert!(visual.debug_bounds("live-agents-area-1").is_some());
        assert!(visual.debug_bounds("live-agents-area-2").is_none());

        window
            .update(visual, |shell, _, _| {
                assert!(shell.workspace.sidebar_activity_collapsed);
                let saved = shell.latest_state.lock().unwrap().clone();
                let restored = Workspace::restore(Some(&saved), &[], "/work/monocode");
                assert!(restored.sidebar_activity_collapsed);
            })
            .unwrap();

        let toggle = visual.debug_bounds("live-agents-toggle").unwrap();
        visual.simulate_click(toggle.center(), Default::default());
        visual.run_until_parked();

        assert!(visual.debug_bounds("live-agents-list").is_some());
        assert!(visual.debug_bounds("live-agents-areas").is_none());
        window
            .update(visual, |shell, _, _| {
                assert!(!shell.workspace.sidebar_activity_collapsed);
            })
            .unwrap();
    }

    #[gpui::test]
    fn live_agents_reports_waiting_ci_watch_session(cx: &mut TestAppContext) {
        cx.update(|cx| cx.set_reduce_motion(true));
        let (window, a, b) = super::super::tests::window(cx);
        let mut watch = monocode_core::tool::ToolCall::new("watch-1", "run_command");
        watch.input = serde_json::json!({"CommandLine": "gh pr checks 42 --watch"}).to_string();
        watch.state = monocode_core::tool::ToolState::Running;
        let watch_json = serde_json::to_string(&watch).unwrap();
        window
            .update(cx, |shell, _, cx| {
                shell.sessions[&a].update(cx, |session, cx| {
                    session.busy = true;
                    session.transcript.update(cx, |transcript, cx| {
                        transcript.streaming(true, cx);
                        transcript.patch(
                            0,
                            vec![
                                monocode_core::transcript::Row {
                                    role: "user".into(),
                                    text: "Wait for PR checks".into(),
                                    first: true,
                                    sent_at: Some(1_000),
                                },
                                monocode_core::transcript::Row {
                                    role: "tool".into(),
                                    text: watch_json.clone(),
                                    first: true,
                                    sent_at: None,
                                },
                            ],
                            cx,
                        );
                    });
                });
                shell.sessions[&b].update(cx, |session, _| {
                    session.busy = true;
                });
                let agents = shell.live_agents(cx);
                let watched = agents.iter().find(|agent| agent.id == a).unwrap();
                assert!(watched.waiting);
                assert_eq!(watched.activity, "Waiting on CI");
                let other = agents.iter().find(|agent| agent.id == b).unwrap();
                assert!(!other.waiting);
            })
            .unwrap();
    }
}
