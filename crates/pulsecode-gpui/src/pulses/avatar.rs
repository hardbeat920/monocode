//! PulseCode Living Core Starburst avatar rendered natively as GPUI vector quads & paths.
use gpui::{AnyElement, Hsla, PathBuilder, canvas, point, prelude::*, px, rgb};

const CX: f32 = 132.5;
const CY: f32 = 108.51;
const VIEW_SPAN: f32 = 73.;

/// The 8 asymmetrical rays extracted directly from PulseCodeLogo (256x256 space centered at CX, CY).
const BLADES: [[(f32, f32); 4]; 8] = [
    [
        (131.56, 99.56),
        (134.21, 80.56),
        (139.51, 81.40),
        (133.44, 99.56),
    ],
    [
        (138.16, 101.52),
        (148.23, 94.59),
        (150.59, 97.85),
        (139.49, 102.85),
    ],
    [
        (141.45, 107.57),
        (160.45, 110.22),
        (159.61, 115.52),
        (141.45, 109.45),
    ],
    [
        (139.49, 114.17),
        (146.42, 124.24),
        (143.16, 126.60),
        (138.16, 115.50),
    ],
    [
        (133.44, 117.46),
        (130.79, 136.46),
        (125.49, 135.62),
        (131.56, 117.46),
    ],
    [
        (126.84, 115.50),
        (116.77, 122.43),
        (114.41, 119.17),
        (125.51, 114.17),
    ],
    [
        (123.55, 109.45),
        (104.55, 106.80),
        (105.39, 101.50),
        (123.55, 107.57),
    ],
    [
        (125.51, 102.85),
        (118.58, 92.78),
        (121.84, 90.42),
        (126.84, 101.52),
    ],
];

pub(crate) fn paint_starburst(
    center: gpui::Point<gpui::Pixels>,
    side: f32,
    base: Hsla,
    angle: f32,
    core_pulse: f32,
    window: &mut gpui::Window,
) {
    let (sin, cos) = angle.sin_cos();
    let scale = px(side / VIEW_SPAN);

    let mut core_color = base;
    core_color.a *= core_pulse;

    // Soft central aura disc
    let aura_r = px(15. * (side / VIEW_SPAN));
    window.paint_quad(gpui::fill(
        gpui::Bounds::centered_at(center, gpui::size(aura_r * 2., aura_r * 2.)),
        core_color,
    ));

    for (ix, quad) in BLADES.iter().enumerate() {
        let mut builder = PathBuilder::fill();
        for (pt_ix, &(x, y)) in quad.iter().enumerate() {
            let dx = (x - CX) * scale;
            let dy = (y - CY) * scale;
            let pt = center + point(dx * cos - dy * sin, dx * sin + dy * cos);
            if pt_ix == 0 {
                builder.move_to(pt);
            } else {
                builder.line_to(pt);
            }
        }
        builder.close();
        if let Ok(path) = builder.build() {
            let mut blade_color = base;
            blade_color.a *= if ix % 2 == 0 { 1. } else { 0.78 };
            window.paint_path(path, blade_color);
        }
    }
}

pub(crate) fn starburst(color: Option<Hsla>, side: f32, active: bool) -> AnyElement {
    canvas(
        move |_, window, _| color.unwrap_or_else(|| window.text_style().color),
        move |bounds, base, window, cx| {
            let animate = active && crate::pulse::request(crate::pulse::Rate::Smooth, window, cx);
            let t = crate::pulse::elapsed(cx).as_secs_f32();
            let angle = if animate {
                t * (std::f32::consts::TAU / 1.8)
            } else {
                0.
            };
            let core_pulse = if animate {
                0.24 + 0.14 * (t * 2.6).sin().abs()
            } else {
                0.22
            };
            let span = bounds.size.width.as_f32().max(side);
            let center = bounds.origin + point(bounds.size.width * 0.5, bounds.size.height * 0.5);
            paint_starburst(center, span, base, angle, core_pulse, window);
        },
    )
    .size(px(side))
    .flex_shrink_0()
    .into_any_element()
}

pub(crate) fn avatar(_name: &str, color: u32, status: &str, side: f32, still: bool) -> AnyElement {
    let status = status.to_string();
    canvas(
        |_, _, _| {},
        move |bounds, _, window, cx| {
            let working = status == "working";
            let moves = working || !still;
            let rate = if moves {
                crate::pulse::Rate::Smooth
            } else {
                crate::pulse::Rate::Low
            };
            let animate = moves && crate::pulse::request(rate, window, cx);
            let t = crate::pulse::elapsed(cx).as_secs_f32();
            let angle = if animate {
                let period = if working { 1.8 } else { 16.0 };
                t * (std::f32::consts::TAU / period)
            } else {
                0.
            };
            let core_pulse = if animate {
                0.24 + 0.14 * (t * 2.6).sin().abs()
            } else {
                0.22
            };
            let base: Hsla = rgb(color).into();
            let center = bounds.origin + point(bounds.size.width * 0.5, bounds.size.height * 0.5);
            paint_starburst(
                center,
                bounds.size.width.as_f32(),
                base,
                angle,
                core_pulse,
                window,
            );

            if status == "needs-you" {
                let badge_pos =
                    bounds.origin + point(bounds.size.width * 0.84, bounds.size.height * 0.16);
                let badge_side = (bounds.size.width * 0.22).max(px(4.));
                window.paint_quad(gpui::fill(
                    gpui::Bounds::centered_at(badge_pos, gpui::size(badge_side, badge_side)),
                    base,
                ));
            }
        },
    )
    .size(px(side))
    .flex_shrink_0()
    .into_any_element()
}
