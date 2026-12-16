//! ProjectMascot / SubagentMascot: the Living Core Starburst mark beside tool/subagent rows.
use crate::theme::content;
use gpui::{AnyElement, div, prelude::*, px, rgb};
use pulsecode_core::tool::ToolState;

/// A 12px starburst centered in the same 14px icon slot as the React row.
/// Activity is independent of state: a pending run can already have settled.
pub(super) fn subagent_mascot(_name: &str, state: &ToolState, active: bool) -> AnyElement {
    let color = match state {
        ToolState::Failed | ToolState::Cancelled => rgb(0xf87171).into(),
        ToolState::Running => content(0.70),
        ToolState::Completed => content(0.45),
    };
    div()
        .size(px(14.))
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_center()
        .text_color(color)
        .child(crate::pulses::avatar::starburst(None, 12., active))
        .into_any_element()
}
