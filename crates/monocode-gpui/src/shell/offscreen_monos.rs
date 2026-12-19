//! MonoEdgeIndicator.tsx: the pill at the project rail's top edge for busy
//! Monos that have scrolled above it.
use super::*;
use gpui::{
    AvailableSpace, BoxShadow, Corners, Hsla, canvas, linear_color_stop, linear_gradient, point,
};
use std::time::Instant;

const VEIL_HEIGHT: f32 = 48.;
/// Vertical slide distance while entering from or exiting into the rail's top edge.
const PILL_DRIFT: f32 = 10.;
/// Room above the label for its haze to fade out before the rail's top edge.
const PILL_TOP: f32 = 10.;
/// The haze's Gaussian sigma, and how far it stays dense around the label.
const HAZE_BLUR: f32 = 5.;
const HAZE_SPREAD: f32 = 2.;
const ENTER_MS: f32 = 220.;
const EXIT_MS: f32 = 180.;
// Tailwind amber-500, as on a collapsed Others.
const AMBER: u32 = 0xf59e0b;

/// Enter/exit transition for the project rail's offscreen-Mono pill.
/// Retains the last snapshot while exiting so the pill slides and fades away
/// smoothly instead of clipping out when its Mono returns or goes idle.
#[derive(Default)]
pub(super) struct OffscreenMonosEdge {
    last: Option<crate::monos::rail_activity::OffscreenMonos>,
    shown: bool,
    from: f32,
    start: Option<Instant>,
}

impl OffscreenMonosEdge {
    fn at(&self, now: Instant) -> (f32, bool) {
        let to = if self.shown { 1. } else { 0. };
        let Some(start) = self.start else {
            return (to, true);
        };
        let (duration, curve) = if self.shown {
            (ENTER_MS, (0.16, 1., 0.3, 1.))
        } else {
            (EXIT_MS, (0.4, 0., 0.2, 1.))
        };
        // Shorter the less of the way there is left to go.
        let duration = duration * (to - self.from).abs();
        if duration <= 0. {
            return (to, true);
        }
        let t = now.saturating_duration_since(start).as_secs_f32() * 1000. / duration;
        if t >= 1. {
            return (to, true);
        }
        let eased = crate::reveal::bezier(t, curve.0, curve.1, curve.2, curve.3);
        (self.from + (to - self.from) * eased, false)
    }

    /// Advances the transition toward `found` and returns `(snapshot, progress,
    /// interactive, animating)` while anything should be painted.
    fn sync(
        &mut self,
        found: Option<crate::monos::rail_activity::OffscreenMonos>,
        now: Instant,
        reduce_motion: bool,
    ) -> Option<(
        &crate::monos::rail_activity::OffscreenMonos,
        f32,
        bool,
        bool,
    )> {
        let want_shown = found.is_some();
        if let Some(found) = found {
            self.last = Some(found);
        }
        if want_shown != self.shown {
            let (current, _) = self.at(now);
            self.shown = want_shown;
            if reduce_motion {
                self.from = if want_shown { 1. } else { 0. };
                self.start = None;
            } else {
                self.from = current;
                self.start = Some(now);
            }
        }
        if reduce_motion {
            self.start = None;
            self.from = if self.shown { 1. } else { 0. };
        }
        let (progress, done) = self.at(now);
        if done {
            self.start = None;
            self.from = progress;
            if !self.shown {
                self.last = None;
                return None;
            }
        }
        let found = self.last.as_ref()?;
        Some((found, progress, self.shown, !done))
    }
}

fn haze_fill() -> Hsla {
    if is_light() {
        floating_fill()
    } else {
        // The rail's opaque base surface, lifted slightly so the haze reads
        // as a soft glow rather than a pitch-black cutout.
        background_base().blend(content(0.05))
    }
}

/// A feathered patch behind the label, dense in the middle and with no edge.
fn haze(color: Hsla) -> impl IntoElement {
    canvas(
        |_, _, _| {},
        move |bounds, _, window, _| {
            // A drop shadow is cut out where its own element is, so cast this
            // one from well outside the window to keep its middle.
            let away = point(px(20_000.), px(0.));
            window.paint_drop_shadows(
                bounds - away,
                Corners::all(bounds.size.height * 0.5),
                &[BoxShadow {
                    color,
                    offset: away,
                    blur_radius: px(HAZE_BLUR),
                    spread_radius: px(HAZE_SPREAD),
                    inset: false,
                }],
            );
        },
    )
    .absolute()
    .top_0()
    .left_0()
    .size_full()
}

impl Shell {
    /// Only the expanded rail updates the pill. While it is away, as in
    /// Settings, the icon rail or the Focused layout, its Monos can finish, so
    /// forget the pill rather than fade an outdated one out on return.
    pub(super) fn reset_hidden_offscreen_monos(&mut self) {
        if !self.workspace.classic_layout
            || !self.workspace.project_rail_open
            || self.settings.is_some()
        {
            self.offscreen_monos_edge = Default::default();
        }
    }
    /// Goes after the rail's list. The list can move its own scroll position
    /// while it lays out, as when the window grows or projects go away, so the
    /// pill is built from where the list ended up, in the same frame.
    pub(super) fn offscreen_monos_edge(&self, cx: &mut Context<Self>) -> AnyElement {
        let owner = cx.weak_entity();
        canvas(
            move |bounds, window, cx| {
                let mut edge = owner
                    .update(cx, |this, cx| this.offscreen_monos_pill(window, cx))
                    .ok()
                    .flatten()?;
                edge.prepaint_as_root(
                    bounds.origin,
                    bounds.size.map(AvailableSpace::Definite),
                    window,
                    cx,
                );
                Some(edge)
            },
            |_, edge: Option<AnyElement>, window, cx| {
                if let Some(mut edge) = edge {
                    edge.paint(window, cx);
                }
            },
        )
        .absolute()
        .top_0()
        .left_0()
        .size_full()
        .into_any_element()
    }
    fn offscreen_monos_pill(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let found = self
            .project_rail_list
            .monos_scrolled()
            .and_then(|scrolled| self.monos.as_ref()?.read(cx).offscreen_monos(scrolled, cx));
        let now = cx.background_executor().now();
        let (found, progress, interactive, animating) =
            self.offscreen_monos_edge
                .sync(found, now, cx.reduce_motion())?;
        let label = found.label();
        let bottom = found.bottom;
        let working_color = found.working_color;
        let needs_you = found.needs_you;
        if animating {
            let frame = self.projects_frame.downgrade();
            window.on_next_frame(move |_, cx| {
                let _ = frame.update(cx, |_, cx| cx.notify());
            });
        }

        // A dark Mono keeps its color: the haze behind it lightens instead.
        let base = haze_fill();
        let lifted = working_color.and_then(|color| lifted_surface_for(color, base, content(1.)));
        let haze_color = lifted.unwrap_or(base);
        let working_dot = working_color.map(|color| match lifted {
            Some(_) => rgb(color).into(),
            None => visible_indicator_color(color, base),
        });
        let needs_you_dot = visible_indicator_color(AMBER, haze_color);
        let (text, chevron) = if lifted.is_some() {
            (1., 0.85)
        } else {
            (0.8, 0.55)
        };
        let mut surface = shell_fill();
        // Glass is too clear to hide the rows passing under the label.
        surface.a = surface.a.max(0.85);
        let tint = lifted.or(working_dot).unwrap_or(needs_you_dot);
        let surface = surface.blend(tint.opacity(0.12));
        let dot = |color: Hsla| div().size(px(6.)).flex_shrink_0().rounded_full().bg(color);
        let pill = div()
            .id("rail-offscreen-monos")
            .debug_selector(|| "rail-offscreen-monos".into())
            .relative()
            .top(px(-PILL_DRIFT * (1. - progress)))
            .opacity(progress)
            .h(px(24.))
            .max_w_full()
            .px_2()
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(px(11.))
            .font_weight(FontWeight::MEDIUM)
            .text_color(content(text))
            .when(interactive, |d| {
                d.role(Role::Button)
                    .aria_label(format!("{label}, scroll up to show"))
                    // Rows under the pill must not take its clicks; the wheel still
                    // scrolls them.
                    .block_mouse_except_scroll()
                    .cursor_pointer()
                    .hover(|s| s.text_color(content(1.)))
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.project_rail_list.reveal_monos(bottom);
                        this.projects_frame.update(cx, |_, cx| cx.notify());
                    }))
            })
            .child(haze(haze_color))
            .child(icon("chevron-up", 12.).text_color(content(chevron)))
            .children(working_dot.map(|color| {
                if interactive {
                    crate::pulse::looping(
                        "rail-offscreen-monos-pulse",
                        std::time::Duration::from_secs(2),
                        crate::pulse::Rate::Half,
                        move |phase| {
                            // The Working card's pulse; reduced motion holds it at 1.
                            dot(color)
                                .debug_selector(|| "rail-offscreen-monos-working".into())
                                .opacity(0.725 + 0.275 * (phase * std::f32::consts::TAU).cos())
                        },
                    )
                    .into_any_element()
                } else {
                    dot(color)
                        .debug_selector(|| "rail-offscreen-monos-working".into())
                        .into_any_element()
                }
            }))
            .when(needs_you > 0, |d| {
                d.child(
                    dot(needs_you_dot).debug_selector(|| "rail-offscreen-monos-needs-you".into()),
                )
            })
            .child(div().min_w_0().truncate().child(label));
        Some(
            div()
                .w_full()
                .h(px(VEIL_HEIGHT))
                .px_3()
                .pt(px(PILL_TOP))
                .flex()
                .items_start()
                .justify_center()
                .bg(linear_gradient(
                    180.,
                    linear_color_stop(surface.opacity(progress), 0.),
                    linear_color_stop(surface.opacity(0.), 1.),
                ))
                .child(pill)
                .into_any_element(),
        )
    }
}
