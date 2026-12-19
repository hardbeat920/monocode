use super::*;
use monocode_core::agent::Settings;
pub(crate) struct MonoSession {
    pub id: i64,
    pub title: String,
    pub cwd: String,
    /// Running, waiting on Mono input, or still settling a stop.
    pub busy: bool,
    pub has_messages: bool,
    pub archived: bool,
    pub updated_at: u64,
    pub needs_input: bool,
    pub branch: Option<String>,
    pub model: SharedString,
}
impl Shell {
    pub(crate) fn mono_install_app(
        &mut self,
        summary: Session,
        settings: Settings,
        draft: bool,
        cx: &mut Context<Self>,
    ) {
        let id = summary.id;
        self.draft_sessions.insert(id);
        self.session_worktrees
            .insert(id, settings.worktree_cwd.clone());
        self.add_loaded(summary, cx);
        self.sessions[&id].update(cx, |view, cx| view.install_app_launch(settings, !draft, cx));
        self.invalidate_chrome(cx);
    }
    pub(crate) fn close_mono_overview(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.set_right_panel_open(false, window, cx);
    }
    /// As a restart would: the store's session list omits hidden launches.
    #[cfg(test)]
    pub(crate) fn mono_forget_session(&mut self, id: i64) {
        self.order.retain(|s| *s != id);
        self.session_summaries.remove(&id);
        self.sessions.remove(&id);
    }
    #[cfg(test)]
    pub(crate) fn mono_manager(&self) -> Entity<crate::monos::Monos> {
        self.monos.as_ref().unwrap().clone()
    }
    #[cfg(all(target_os = "macos", not(test)))]
    pub(crate) fn mono_quick_compose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_quick_composer(window, cx);
    }
    pub(super) fn mono_active(&self, cx: &App) -> bool {
        self.monos
            .as_ref()
            .is_some_and(|m| m.read(cx).active.is_some())
    }
    pub(crate) fn mono_session_views(&self, cx: &App) -> Vec<MonoSession> {
        // A Mono's launches are usually hidden from the sidebar, so they are
        // known by summary only, outside the sidebar's order.
        let listed: HashSet<_> = self.order.iter().collect();
        let hidden = self
            .session_summaries
            .keys()
            .filter(|id| !listed.contains(id));
        self.order
            .iter()
            .chain(hidden)
            .map(|&id| {
                let metadata = self.session_metadata(id, cx);
                let live = self.sessions.get(&id).map(|v| v.read(cx));
                MonoSession {
                    id,
                    title: metadata.summary.title.clone(),
                    cwd: metadata.summary.cwd.clone(),
                    busy: metadata.busy
                        || live.is_some_and(|v| v.mono_external_pending() || v.mono_stopping()),
                    has_messages: metadata.summary.has_messages,
                    archived: metadata.summary.archived,
                    updated_at: metadata.summary.updated_at,
                    needs_input: metadata.needs_approval(),
                    branch: live.and_then(|v| v.branch_name()).map(str::to_owned),
                    model: live.map(|v| v.mono_model_label()).unwrap_or_default(),
                }
            })
            .collect()
    }
    /// Load the sessions a Mono launched that the sidebar hides, so its panel
    /// can list and open them. They stay out of the sidebar.
    pub(crate) fn mono_track_sessions(&mut self, ids: Vec<i64>, cx: &mut Context<Self>) {
        let missing: Vec<_> = ids
            .into_iter()
            .filter(|id| !self.session_summaries.contains_key(id) && !self.deleting.contains(id))
            .collect();
        if missing.is_empty() {
            return;
        }
        let store = self.store.clone();
        let work = cx.background_executor().spawn(async move {
            let store = locked(&store)?;
            Ok::<_, String>(
                missing
                    .into_iter()
                    .filter_map(|id| store.mono_session(id).ok().flatten())
                    .collect::<Vec<_>>(),
            )
        });
        cx.spawn(async move |this, cx| {
            let Ok(found) = work.await else {
                return;
            };
            let _ = this.update(cx, |this, cx| {
                for summary in found {
                    if this.session_summaries.contains_key(&summary.id) {
                        continue;
                    }
                    this.sidebar_hidden_sessions.insert(summary.id);
                    this.session_summaries.insert(summary.id, summary);
                }
                if let Some(monos) = &this.monos {
                    monos.update(cx, |_, cx| cx.notify());
                }
            });
        })
        .detach();
    }
    pub(crate) fn mono_session_entity(&self, id: i64) -> Option<Entity<Conversation>> {
        self.sessions.get(&id).cloned()
    }
    pub(crate) fn mono_ensure_session(
        &mut self,
        id: i64,
        cx: &mut Context<Self>,
    ) -> Option<Entity<Conversation>> {
        self.ensure_session(id, cx)
    }
    pub(crate) fn mono_groups(&self, project: &str) -> monocode_core::session_groups::Groups {
        self.groups.get(project).cloned().unwrap_or_default()
    }
    pub(crate) fn mono_apply_groups(
        &mut self,
        project: String,
        groups: monocode_core::session_groups::Groups,
        cx: &mut Context<Self>,
    ) {
        self.groups.insert(project, groups);
        self.invalidate_chrome(cx);
    }
    /// A pull request or issue link. From a Mono it opens beside that chat;
    /// elsewhere, beside the active session.
    pub(super) fn open_work_item(
        &mut self,
        event: &crate::inbox::OpenWorkItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let project = self.mono_workspace_project(cx);
        if event.external {
            let projects = self
                .monos
                .as_ref()
                .and_then(|monos| {
                    let monos = monos.read(cx);
                    let mono = monos.active.as_deref()?;
                    Some(monos.work_item_projects(mono, project.clone()))
                })
                .unwrap_or_else(|| vec![project]);
            event.open_external(projects, cx);
            return;
        }
        if self.app_view_open() {
            self.close_app_view(window, cx);
        }
        // Leaving an app view can also leave the Mono beneath it.
        if let Some(monos) = self.monos.clone().filter(|_| self.mono_active(cx)) {
            monos.update(cx, |monos, cx| monos.open_work_item(event, project, cx));
            return;
        }
        self.open_review(
            crate::review::ReviewTab::PullRequest {
                cwd: project,
                provider: "github".into(),
                repo: event.repo.clone().unwrap_or_default(),
                kind: event.kind.clone(),
                number: event.number,
                title: None,
            },
            window,
            cx,
        );
    }
    /// The project the workspace shows, for a Mono with none of its own.
    pub(crate) fn mono_workspace_project(&self, cx: &App) -> String {
        self.git.read(cx).project().to_owned()
    }
    /// A link in a floating chat, which has no details panel: show its Mono
    /// here, in its pane if it has one, and open the item from there.
    pub(crate) fn mono_reveal_work_item(
        &mut self,
        mono: &str,
        event: &crate::inbox::OpenWorkItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.settings.is_some() {
            self.close_settings(window, cx);
        }
        self.leave_app_views(cx);
        self.leave_app_search(cx);
        if let Some(pane) = self.workspace.mono_pane(mono) {
            self.open_mono_pane(pane, window, cx);
        } else if let Some(monos) = self.monos.clone() {
            monos.update(cx, |monos, cx| {
                monos.dismiss_settings(window, cx);
                monos.open(mono, window, cx);
            });
        }
        self.open_work_item(event, window, cx);
    }
    /// Moves a Mono's work item beside a conversation in the item's project,
    /// or beside the last one open when that project has none.
    pub(crate) fn mono_open_work_item(
        &mut self,
        tab: crate::review::ReviewTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let crate::review::ReviewTab::PullRequest { cwd, .. } = &tab else {
            return;
        };
        let hosts_review = |id: &i64| {
            self.session_summaries.contains_key(id) || self.workspace.review_owners.contains_key(id)
        };
        let target = self
            .workspace
            .project_focus
            .get(cwd)
            .copied()
            .filter(|id| self.workspace.tab_of(*id).is_some() && hosts_review(id))
            .or_else(|| {
                self.order.iter().copied().find(|id| {
                    let summary = &self.session_metadata(*id, cx).summary;
                    summary.cwd == *cwd && !summary.archived
                })
            })
            .or(self.workspace.active.filter(hosts_review));
        let Some(target) = target else {
            self.error = Some("Start a session in this project to open it there.".into());
            cx.notify();
            return;
        };
        self.activate_session(target, window, cx);
        self.open_review(tab, window, cx);
    }
    pub(crate) fn mono_start_session(
        &mut self,
        item: monocode_core::inbox::Item,
        prompt: String,
        cx: &mut Context<Self>,
    ) {
        self.start_inbox_session(item, prompt, cx);
    }
    pub(crate) fn mono_remove(
        &mut self,
        id: i64,
        delete: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if delete {
            self.delete_session(id, window, cx);
        } else if self.session_summaries.contains_key(&id)
            && !self.session_metadata(id, cx).summary.archived
        {
            self.toggle_archive(id, cx);
        }
    }
}
