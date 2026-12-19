//! Soft Wash card primitives shared across native GPUI transcript cards and
//! composer overlays.
//!
//! Design grammar:
//! - Translucent tonal wash surface with a faint `1px` outer border that
//!   brightens subtly on hover.
//! - Borderless recessed tonal wells for option lists, changed files, task
//!   lists, and collapsible drawers (zero nested card borders).
//! - Quiet status text by default; tinted micro-pills reserved strictly for
//!   active or urgent states (`Working`, `Needs choice`, `Needs input`,
//!   `Name taken`, `Failed`, `Push rejected`).
//! - Floating `24px` leading marks and pill action buttons.
use crate::theme::*;
use gpui::{
    AnyElement, BoxShadow, Div, ElementId, FontWeight, Hsla, IntoElement, Role, SharedString,
    Stateful, div, linear_color_stop, linear_gradient, prelude::*, px, rgb,
};

pub(crate) const CARD_RADIUS: f32 = 16.;
pub(crate) const LINE_CARD_RADIUS: f32 = 13.;
pub(crate) const WELL_RADIUS: f32 = 11.;
pub(crate) const MONO_CARD_MAX_WIDTH: f32 = 536.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CardTone {
    Neutral,
    Working,
    Amber,
    Emerald,
    Danger,
    Muted,
}

fn is_glass() -> bool {
    !is_light() && pane_fill().a < 1.
}

/// Outer card fill adapted for Obsidian dark, macOS/Windows glass vibrancy,
/// and Light mode.
pub(crate) fn surface_fill() -> Hsla {
    if is_light() {
        floating_fill()
    } else if is_glass() {
        content(0.058)
    } else {
        content(0.042)
    }
}

pub(crate) fn surface_hover() -> Hsla {
    if is_light() {
        let mut fill = floating_fill();
        fill.l = 1.;
        fill
    } else if is_glass() {
        content(0.082)
    } else {
        content(0.062)
    }
}

/// Very faint outer edge so the card reads softly against the transcript
/// without heavy structural boxing.
pub(crate) fn border_color() -> Hsla {
    if is_light() {
        content(0.075)
    } else if is_glass() {
        content(0.095)
    } else {
        content(0.07)
    }
}

pub(crate) fn border_hover() -> Hsla {
    if is_light() {
        content(0.12)
    } else if is_glass() {
        content(0.145)
    } else {
        content(0.11)
    }
}

/// Recessed inner well fill (borderless by design).
pub(crate) fn well_fill() -> Hsla {
    if is_light() {
        content(0.036)
    } else if is_glass() {
        black(0.28)
    } else {
        black(0.22)
    }
}

pub(crate) fn well_row_hover() -> Hsla {
    if is_light() {
        white(0.82)
    } else {
        content(0.055)
    }
}

pub(crate) fn well_row_selected() -> Hsla {
    if is_light() {
        white(0.96)
    } else {
        content(0.085)
    }
}

pub(crate) fn emerald_ink() -> Hsla {
    if is_light() {
        rgb(0x047857).into()
    } else {
        rgb(0x34d399).into()
    }
}

/// High-contrast glyph color on top of [`emerald_ink`] fills (~5.4:1 light, ~9.8:1 dark).
pub(crate) fn emerald_on_ink() -> Hsla {
    if is_light() {
        white(1.)
    } else {
        rgb(0x062e22).into()
    }
}

pub(crate) fn amber_ink() -> Hsla {
    if is_light() {
        rgb(0xb45309).into()
    } else {
        rgb(0xfbbf24).into()
    }
}

pub(crate) fn danger_ink() -> Hsla {
    if is_light() {
        rgb(0xb91c1c).into()
    } else {
        rgb(0xf87171).into()
    }
}

pub(crate) fn working_ink() -> Hsla {
    accent_color()
}

/// Secondary card copy kept >= 4.5:1 WCAG AA in both dark and light themes.
pub(crate) fn secondary_ink() -> Hsla {
    content(0.68)
}

pub(crate) fn quiet_ink() -> Hsla {
    content(if is_light() { 0.56 } else { 0.52 })
}

pub(crate) fn soft_tint(tone: CardTone) -> (Hsla, Hsla) {
    let alpha = if is_light() { 0.11 } else { 0.14 };
    match tone {
        CardTone::Working => {
            let fg = working_ink();
            (fg.opacity(alpha), fg)
        }
        CardTone::Amber => {
            let fg = amber_ink();
            (fg.opacity(alpha), fg)
        }
        CardTone::Emerald => {
            let fg = emerald_ink();
            (fg.opacity(alpha), fg)
        }
        CardTone::Danger => {
            let fg = danger_ink();
            (fg.opacity(alpha), fg)
        }
        CardTone::Neutral | CardTone::Muted => (content(0.07), secondary_ink()),
    }
}

pub(crate) fn primary_button_colors(enabled: bool) -> (Hsla, Hsla) {
    if let Some(pair) = primary_action(enabled) {
        return pair;
    }
    if enabled {
        (content(1.), if is_light() { white(1.) } else { black(1.) })
    } else {
        (content(0.09), content(0.4))
    }
}

pub(crate) fn plate_shadow() -> Vec<BoxShadow> {
    if is_light() {
        vec![
            BoxShadow::new(px(0.), px(1.), black(0.045)).blur_radius(px(3.)),
            BoxShadow::new(px(0.), px(8.), black(0.075))
                .blur_radius(px(22.))
                .spread_radius(px(-10.)),
        ]
    } else {
        vec![
            BoxShadow::new(px(0.), px(12.), black(0.32))
                .blur_radius(px(28.))
                .spread_radius(px(-14.)),
        ]
    }
}

fn top_luminance_color(tone: CardTone) -> Option<Hsla> {
    match tone {
        CardTone::Working => Some(working_ink().opacity(if is_light() { 0.45 } else { 0.6 })),
        CardTone::Amber => Some(amber_ink().opacity(if is_light() { 0.45 } else { 0.55 })),
        CardTone::Emerald => Some(emerald_ink().opacity(if is_light() { 0.38 } else { 0.48 })),
        CardTone::Danger => Some(danger_ink().opacity(if is_light() { 0.45 } else { 0.58 })),
        CardTone::Neutral => (!is_light()).then(|| white(if is_glass() { 0.13 } else { 0.08 })),
        CardTone::Muted => None,
    }
}

/// Centered `1px` top luminance hairline painted along the top inner edge of a
/// Soft Wash plate. Uses two mirrored 2-stop gradients for a smooth center peak.
pub(crate) fn top_hairline(tone: CardTone) -> Option<Div> {
    let peak = top_luminance_color(tone)?;
    let fade = peak.opacity(0.);
    Some(
        div()
            .absolute()
            .top_0()
            .left(px(22.))
            .right(px(22.))
            .h(px(1.))
            .flex()
            .child(div().flex_1().h_full().bg(linear_gradient(
                90.,
                linear_color_stop(fade, 0.),
                linear_color_stop(peak, 1.),
            )))
            .child(div().flex_1().h_full().bg(linear_gradient(
                90.,
                linear_color_stop(peak, 0.),
                linear_color_stop(fade, 1.),
            ))),
    )
}

/// Outer Soft Wash plate with faint `1px` edge, tonal fill, optional top
/// luminance hairline, and gentle hover brightening.
pub(crate) fn plate(tone: CardTone) -> Div {
    div()
        .relative()
        .w_full()
        .min_w_0()
        .rounded(px(CARD_RADIUS))
        .border_1()
        .border_color(border_color())
        .bg(surface_fill())
        .shadow(plate_shadow())
        .overflow_hidden()
        .px(px(16.))
        .py(px(14.))
        .flex()
        .flex_col()
        .gap(px(11.))
        .when(tone == CardTone::Muted, |d| d.opacity(0.62))
        .hover(|s| s.border_color(border_hover()))
        .children(top_hairline(tone))
}

/// Compact one-line Soft Wash plate for `ArtifactCard` and `LaunchedSessionCard`.
pub(crate) fn line_plate(id: impl Into<ElementId>) -> Stateful<Div> {
    div()
        .id(id)
        .role(Role::Button)
        .cursor_pointer()
        .flex()
        .max_w(px(384.))
        .min_w_0()
        .items_center()
        .gap_2p5()
        .rounded(px(LINE_CARD_RADIUS))
        .border_1()
        .border_color(border_color())
        .bg(surface_fill())
        .line_height(px(20.))
        .hover(|s| s.border_color(border_hover()).bg(surface_hover()))
}

/// Recessed borderless well for option lists, task items, and changed files.
pub(crate) fn well() -> Div {
    div()
        .w_full()
        .min_w_0()
        .rounded(px(WELL_RADIUS))
        .bg(well_fill())
        .p(px(5.))
        .flex()
        .flex_col()
        .gap(px(2.))
}

/// Recessed borderless well for readable drawers (`SOUL.md`, peer exchange,
/// habit instructions, and inline proposal edit forms).
pub(crate) fn well_padded() -> Div {
    div()
        .w_full()
        .min_w_0()
        .rounded(px(WELL_RADIUS))
        .bg(well_fill())
        .px(px(12.))
        .py(px(11.))
        .flex()
        .flex_col()
        .gap(px(8.))
}

/// Unboxed floating `24px` container for mascots, photos, and card glyphs.
pub(crate) fn lead_mark(child: impl IntoElement) -> Div {
    div()
        .size(px(24.))
        .mt(px(1.))
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_center()
        .child(child)
}

/// Plain text status label for passive or settled states.
pub(crate) fn status_quiet(label: impl Into<SharedString>, color: Hsla) -> Div {
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(5.))
        .text_size(px(12.))
        .line_height(px(18.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(color)
        .child(label.into())
}

/// Tinted micro-pill strictly for active or urgent states.
pub(crate) fn status_loud(
    label: impl Into<SharedString>,
    tone: CardTone,
    leading: Option<AnyElement>,
) -> Div {
    let (bg, fg) = soft_tint(tone);
    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(5.))
        .px(px(9.))
        .py(px(3.))
        .rounded_full()
        .bg(bg)
        .text_size(px(11.))
        .line_height(px(14.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(fg)
        .children(leading)
        .child(label.into())
}

pub(crate) fn status_dot(color: Hsla) -> Div {
    div().size(px(6.)).rounded_full().bg(color).flex_shrink_0()
}

/// Whisper-quiet pill action button (disclosures, edit toggles, "show more files").
pub(crate) fn text_btn(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    active: bool,
) -> Stateful<Div> {
    let label = label.into();
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .cursor_pointer()
        .h(px(28.))
        .px(px(10.))
        .rounded_full()
        .flex()
        .items_center()
        .gap(px(5.))
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(if active { content(1.) } else { quiet_ink() })
        .when(active, |d| d.bg(content(0.07)))
        .hover(|s| s.bg(content(0.07)).text_color(content(1.)))
        .child(label)
}

/// Soft tonal secondary pill button ("Not now", "Open <Name>", "Open pull request").
pub(crate) fn tonal_btn(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Stateful<Div> {
    let label = label.into();
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .cursor_pointer()
        .h(px(29.))
        .px(px(13.))
        .rounded_full()
        .bg(content(if is_light() { 0.065 } else { 0.075 }))
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(content(0.88))
        .hover(|s| {
            s.bg(content(if is_light() { 0.11 } else { 0.13 }))
                .text_color(content(1.))
        })
        .child(label)
}

/// Solid primary pill button ("Create Mono", "Start habit", "Send selected").
pub(crate) fn primary_btn(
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
        .h(px(29.))
        .px(px(14.))
        .rounded_full()
        .bg(bg)
        .flex()
        .items_center()
        .gap(px(6.))
        .text_size(px(12.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(fg)
        .when(enabled, |d| d.hover(|s| s.opacity(0.88)))
        .child(label)
}

/// Subtle tonal pill chip for metadata like PR numbers or hashes.
pub(crate) fn meta_chip(label: impl Into<SharedString>, mono_font: bool) -> Div {
    div()
        .rounded(px(6.))
        .bg(content(if is_light() { 0.06 } else { 0.07 }))
        .px(px(7.))
        .py(px(2.))
        .text_size(px(11.5))
        .line_height(px(16.))
        .text_color(content(0.82))
        .when(mono_font, |d| d.font_family(crate::fonts::mono()))
        .child(label.into())
}

/// Inline text input frame inside a Soft Wash recessed well.
pub(crate) fn input_shell() -> Div {
    div()
        .rounded(px(8.))
        .border_1()
        .border_color(border_color())
        .bg(surface_fill())
        .px(px(10.))
        .py(px(6.))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Preferences;

    #[test]
    fn tokens_adapt_across_obsidian_glass_and_light_themes() {
        // Obsidian Dark (solid)
        let dark = Preferences {
            theme: "dark".into(),
            body_glass: false,
            ..Default::default()
        };
        configure(&dark, false);
        assert!(!is_light());
        assert!(!is_glass());
        let dark_border = border_color();
        let dark_hover = border_hover();
        assert!(dark_hover.a > dark_border.a);
        assert!(top_hairline(CardTone::Neutral).is_some());
        assert!(top_hairline(CardTone::Working).is_some());
        assert!(top_hairline(CardTone::Muted).is_none());
        let dark_emerald = emerald_ink();
        let dark_amber = amber_ink();
        let dark_danger = danger_ink();

        // Glass Vibrancy (dark translucent on macOS/Windows)
        if GLASS_PLATFORM {
            let glass = Preferences {
                theme: "dark".into(),
                body_glass: true,
                ..Default::default()
            };
            configure(&glass, false);
            assert!(!is_light());
            assert!(is_glass());
            assert!(border_color().a > dark_border.a);
            assert!(border_hover().a > border_color().a);
            assert!(well_fill().a > 0.25);
        }

        // Light Mode
        let light = Preferences {
            theme: "light".into(),
            body_glass: false,
            ..Default::default()
        };
        configure(&light, true);
        assert!(is_light());
        assert!(border_hover().a > border_color().a);
        assert!(top_hairline(CardTone::Neutral).is_none());
        assert!(top_hairline(CardTone::Amber).is_some());
        // Light-mode semantic inks use deeper hues for WCAG AA contrast.
        assert!(emerald_ink().l < dark_emerald.l);
        assert!(amber_ink().l < dark_amber.l);
        assert!(danger_ink().l < dark_danger.l);
        assert!(emerald_on_ink().l > 0.9);

        // Restore dark defaults for any subsequent tests on this thread.
        configure(&dark, false);
    }
}
