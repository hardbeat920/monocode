//! The desktop idle policy spares every conversation currently on screen.
use super::*;

impl Shell {
    pub(crate) fn keep_visible_idle_agents(&self, cx: &App) {
        let mut ids = Vec::new();
        if !self.app_view_open()
            && !self.pulse_active(cx)
            && let Some(tab) = self.workspace.active_tab()
        {
            ids.extend(
                self.workspace
                    .layout(tab)
                    .leaf_ids()
                    .into_iter()
                    .map(|pane| self.workspace.session_for_pane(pane)),
            );
        }
        if let Some(preview) = &self.session_preview {
            ids.push(preview.id);
        }
        if let Some(pulses) = &self.pulses {
            ids.extend(pulses.read(cx).visible_idle_sessions(cx));
        }
        pulsecode_core::provider::keep_idle_agents(ids);
    }
}
