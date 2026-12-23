use crate::{conversation::Conversation, settings::SettingsView, theme::*};
use gpui::{AnyElement, Context, Entity, FocusHandle, Subscription, Window, div, prelude::*};

/// The conversation owns configuration, persistence and model discovery. This
/// settings surface observes it without mounting the transcript or composer.
pub(crate) struct OrchestrationEditor {
    conversation: Entity<Conversation>,
    focus: FocusHandle,
    _subscription: Subscription,
}

impl OrchestrationEditor {
    pub(super) fn new(conversation: Entity<Conversation>, cx: &mut Context<Self>) -> Self {
        let subscription = cx.observe(&conversation, |_, _, cx| cx.notify());
        Self {
            conversation,
            focus: cx.focus_handle(),
            _subscription: subscription,
        }
    }
}

impl Render for OrchestrationEditor {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let focus = self.focus.clone();
        let controls = self.conversation.update(cx, |conversation, cx| {
            conversation.orchestration_settings(focus, cx)
        });
        div().track_focus(&self.focus).child(controls)
    }
}

impl SettingsView {
    pub(super) fn orchestration_page(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(conversation) = self.ctx.orchestration.clone() else {
            self.orchestration_editor = None;
            return vec![
                div()
                    .text_color(content(0.6))
                    .child("Open a conversation to configure its Orchestrator.")
                    .into_any_element(),
            ];
        };
        if conversation.read(cx).summary.cwd.starts_with("remote://") {
            return vec![
                div()
                    .text_color(content(0.6))
                    .child("Orchestrator is available for local conversations.")
                    .into_any_element(),
            ];
        }
        if self
            .orchestration_editor
            .as_ref()
            .is_none_or(|(current, _)| *current != conversation)
        {
            let editor = cx.new(|cx| OrchestrationEditor::new(conversation.clone(), cx));
            self.orchestration_editor = Some((conversation, editor));
        }
        vec![
            self.orchestration_editor
                .as_ref()
                .unwrap()
                .1
                .clone()
                .into_any_element(),
        ]
    }
}
