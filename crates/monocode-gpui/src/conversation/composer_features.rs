use super::*;
use std::path::PathBuf;
pub(crate) struct StartOrchestration(pub monocode_core::orchestration::Plan);
pub(crate) struct StopOrchestration;

impl Conversation {
    /// Configure both roles before asking the lead to prepare a plan. Keep the
    /// controls visible after the one-shot composer mode clears on submission.
    pub(super) fn orchestration_setup(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.orchestration_controls(false, cx)
    }

    pub(crate) fn orchestration_settings(
        &mut self,
        focus: gpui::FocusHandle,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        self.orchestration_settings_focus = Some(focus);
        let menus = self.menu.as_ref().map(|open| {
            menu_popover(&open.menu, Anchor::Slot(self.anchor(open.kind).clone()), cx)
                .side(Side::Bottom)
        });
        div().relative().flex().flex_col().gap_3()
            .child(format!("Conversation: {}", self.summary.title))
            .child(div().text_size(px(12.)).text_color(content(0.6)).child("Choose the lead and sub-agents for this conversation. Changes are saved automatically. Enable Orchestrator in chat to prepare a plan."))
            .children(self.orchestration_controls(true, cx))
            .children(menus)
            .into_any_element()
    }

    fn orchestration_controls(
        &self,
        settings_page: bool,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if self.is_remote() {
            return None;
        }
        let running = self.orchestration_progress.is_some();
        let lead_locked = self.busy || running;
        let mut row = div()
            .px_2()
            .pb_2()
            .flex()
            .flex_wrap()
            .items_center()
            .gap_2()
            .text_size(px(12.))
            .child(
                tool_pill("orchestration-toggle", "Toggle Orchestrator")
                    .debug_selector(|| "orchestration-toggle".into())
                    .when(self.settings.orchestrator, |d| {
                        d.bg(tint(FUCHSIA_300, 0.15))
                    })
                    .opacity(if lead_locked { 0.5 } else { 1. })
                    .child(icon("share", 14.))
                    .child("Orchestrator")
                    .when(self.settings.orchestrator, |d| d.child(icon("check", 12.)))
                    .on_click(cx.listener(|this, _, _, cx| {
                        if !this.busy && this.orchestration_progress.is_none() {
                            this.toggle_mode("orchestrator", cx);
                        }
                    })),
            );
        if settings_page {
            let worker = self.settings.orchestration_worker.as_ref();
            let worker_label = worker.map_or_else(
                || SharedString::from("Same as lead"),
                |worker| {
                    cached_model_name(Kind::from_id(&worker.provider), worker.model.as_deref())
                },
            );
            row = row
                .child(
                    tool_pill("orchestration-lead-model", "Choose Orchestrator lead model")
                        .debug_selector(|| "orchestration-lead-model".into())
                        .child(self.orchestration_lead_anchor.probe())
                        .aria_expanded(self.menu_is(ComposerMenu::Lead))
                        .max_w(px(260.))
                        .min_w_0()
                        .opacity(if lead_locked { 0.5 } else { 1. })
                        .child("Lead")
                        .child(provider_icon(&self.summary.provider, 16.))
                        .child(pill_label(self.model_label()))
                        .child(icon("chevron-down", 12.))
                        .on_click(cx.listener(|this, _, window, cx| {
                            if !this.busy && this.orchestration_progress.is_none() {
                                this.toggle_menu(ComposerMenu::Lead, window, cx);
                            }
                        })),
                )
                .child(
                    tool_pill("orchestration-worker-model", "Choose sub-agent model")
                        .debug_selector(|| "orchestration-worker-model".into())
                        .child(self.orchestration_anchor.probe())
                        .aria_expanded(self.menu_is(ComposerMenu::Workers))
                        .max_w(px(300.))
                        .min_w_0()
                        .opacity(if running { 0.5 } else { 1. })
                        .child("Sub-agents")
                        .when_some(worker, |d, worker| {
                            d.child(provider_icon(&worker.provider, 16.))
                        })
                        .child(pill_label(worker_label))
                        .child(icon("chevron-down", 12.))
                        .on_click(cx.listener(|this, _, window, cx| {
                            if this.orchestration_progress.is_none() {
                                this.toggle_menu(ComposerMenu::Workers, window, cx);
                            }
                        })),
                );
            row = row.child(
                tool_pill("orchestration-worker-thinking", "Choose sub-agent thinking")
                    .debug_selector(|| "orchestration-worker-thinking".into())
                    .child(self.worker_thinking_anchor.probe())
                    .aria_expanded(self.menu_is(ComposerMenu::WorkerThinking))
                    .opacity(if running { 0.5 } else { 1. })
                    .child("Thinking")
                    .child(self.worker_thinking_label())
                    .child(icon("chevron-down", 12.))
                    .on_click(cx.listener(|this, _, window, cx| {
                        if this.orchestration_progress.is_none() {
                            this.toggle_menu(ComposerMenu::WorkerThinking, window, cx);
                        }
                    })),
            );
        }
        Some(row.into_any_element())
    }

    pub(super) fn refresh_worker_catalog(&mut self, cx: &mut Context<Self>) {
        self.worker_catalog_epoch += 1;
        self.worker_catalog = None;
        self.worker_catalog_error = None;
        let Some(worker) = self.settings.orchestration_worker.clone() else {
            return;
        };
        let kind = Kind::from_id(&worker.provider);
        let account = crate::accounts::get(cx)
            .map(|center| center.read(cx).selected(kind, &self.summary.cwd))
            .unwrap_or_default();
        let select = |models: Vec<Model>| match worker.model.as_deref() {
            Some(id) => models.into_iter().find(|model| model.id == id),
            None => models
                .iter()
                .find(|model| model.default)
                .cloned()
                .or_else(|| models.into_iter().next()),
        };
        if let Some(models) = catalog::cached_models_for(kind, &account) {
            self.worker_catalog = select(models);
        }
        if cfg!(test) || self.is_remote() {
            return;
        }
        let epoch = self.worker_catalog_epoch;
        let work = cx
            .background_executor()
            .spawn(async move { catalog::models_for(kind, &account) });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                if this.worker_catalog_epoch != epoch {
                    return;
                }
                match result {
                    Ok(models) => {
                        this.worker_catalog = match worker.model.as_deref() {
                            Some(id) => models.into_iter().find(|model| model.id == id),
                            None => models
                                .iter()
                                .find(|model| model.default)
                                .cloned()
                                .or_else(|| models.into_iter().next()),
                        };
                        if this.worker_catalog.is_none() {
                            this.worker_catalog_error = Some(
                                "Choose an available sub-agent model to load its thinking options."
                                    .into(),
                            );
                        }
                    }
                    Err(error) => this.worker_catalog_error = Some(error),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn worker_model_info(&self) -> Option<&Model> {
        if self.settings.orchestration_worker.is_none() {
            self.model_info()
        } else {
            self.worker_catalog.as_ref()
        }
    }

    fn worker_thinking_label(&self) -> SharedString {
        let Some(worker) = &self.settings.orchestration_worker else {
            return "Same as lead".into();
        };
        if let Some(value) = &worker.effort {
            return effort_name(value).into();
        }
        if let Some(model) = self.worker_model_info() {
            for control in model
                .controls
                .iter()
                .filter(|control| worker_thinking_key(&control.id))
            {
                if let Some(value) = worker.model_settings.get(&control.id) {
                    return control
                        .choices
                        .iter()
                        .find(|(id, _)| id == value)
                        .map(|(_, name)| name.clone())
                        .unwrap_or_else(|| value.clone())
                        .into();
                }
            }
        }
        if let Some(thinking) = worker.thinking {
            return if thinking { "On" } else { "Off" }.into();
        }
        if self.worker_catalog_error.is_some() {
            return "Unavailable".into();
        }
        if self.worker_model_info().is_none() {
            return "Loading…".into();
        }
        "Model default".into()
    }

    pub(super) fn worker_thinking_items(&self) -> Vec<MenuItem> {
        let action = |key: &str, value: &str, label: String, checked: bool| {
            MenuAction::new(
                format!(
                    "worker-thinking:{}",
                    serde_json::to_string(&(key, value)).unwrap()
                ),
                label,
            )
            .checked(checked)
            .into()
        };
        let worker = self.settings.orchestration_worker.as_ref();
        let mut items = vec![action(
            "default",
            "",
            "Use model default".into(),
            worker.is_some_and(|w| {
                w.effort.is_none() && w.thinking.is_none() && w.model_settings.is_empty()
            }),
        )];
        let Some(model) = self.worker_model_info() else {
            items.push(MenuItem::Header(
                self.worker_catalog_error
                    .clone()
                    .unwrap_or_else(|| "Load the sub-agent model to see thinking options".into())
                    .into(),
            ));
            items.push(MenuAction::new("worker-thinking:reload", "Reload thinking options").into());
            return items;
        };
        let controls: Vec<_> = model
            .controls
            .iter()
            .filter(|control| worker_thinking_key(&control.id))
            .collect();
        if controls.is_empty() {
            for effort in &model.efforts {
                items.push(action(
                    "effort",
                    effort,
                    effort_name(effort),
                    worker.and_then(|w| w.effort.as_deref()) == Some(effort.as_str()),
                ));
            }
        } else {
            for control in &controls {
                items.push(MenuItem::Header(control.name.clone().into()));
                for (value, name) in &control.choices {
                    items.push(action(
                        &control.id,
                        value,
                        name.clone(),
                        worker.and_then(|w| w.model_settings.get(&control.id)) == Some(value),
                    ));
                }
            }
        }
        if model.thinking {
            items.push(MenuItem::Header("Thinking".into()));
            for (value, label) in [("true", "On"), ("false", "Off")] {
                items.push(action(
                    "thinking-toggle",
                    value,
                    label.into(),
                    worker.and_then(|w| w.thinking) == Some(value == "true"),
                ));
            }
        }
        if controls.is_empty() && model.efforts.is_empty() && !model.thinking {
            items.push(MenuItem::Header(
                "This model exposes no thinking settings".into(),
            ));
        }
        items
    }

    pub(super) fn apply_worker_thinking(&mut self, choice: &str, cx: &mut Context<Self>) {
        if self.orchestration_progress.is_some() {
            return;
        }
        if choice == "reload" {
            self.refresh_worker_catalog(cx);
            cx.notify();
            return;
        }
        let Ok((key, value)) = serde_json::from_str::<(String, String)>(choice) else {
            return;
        };
        let valid = key == "default"
            || self
                .worker_model_info()
                .is_some_and(|model| match key.as_str() {
                    "effort" if !model.controls.iter().any(|control| control.id == key) => {
                        model.efforts.contains(&value)
                    }
                    "thinking-toggle" => {
                        model.thinking && matches!(value.as_str(), "true" | "false")
                    }
                    _ => {
                        worker_thinking_key(&key)
                            && model.controls.iter().any(|control| {
                                control.id == key
                                    && control.choices.iter().any(|(id, _)| id == &value)
                            })
                    }
                });
        if !valid {
            return;
        }
        let info = self.worker_model_info().cloned();
        let effort_only = key == "effort"
            && info.as_ref().is_some_and(|model| {
                !model.efforts.is_empty() && !model.controls.iter().any(|c| c.id == key)
            });
        if self.settings.orchestration_worker.is_none() {
            self.worker_catalog = info;
        }
        let worker = self.settings.orchestration_worker.get_or_insert_with(|| {
            monocode_core::orchestration::Worker {
                provider: self.summary.provider.clone(),
                model: self.model.clone(),
                ..Default::default()
            }
        });
        match key.as_str() {
            "default" => {
                worker.effort = None;
                worker.thinking = None;
                worker.model_settings.clear();
            }
            "thinking-toggle" => worker.thinking = Some(value == "true"),
            _ => {
                worker.effort = None;
                worker
                    .model_settings
                    .retain(|key, _| !worker_thinking_key(key));
                // OpenCode consumes its variant through model_settings, while
                // providers with an effort-only catalog use Settings::effort.
                if effort_only {
                    worker.effort = Some(value);
                } else {
                    worker.model_settings.insert(key, value);
                }
            }
        }
        self.save_settings(cx);
        cx.notify();
    }

    pub(super) fn apply_orchestration_worker(
        &mut self,
        picked: &ModelPicked,
        cx: &mut Context<Self>,
    ) {
        if self.orchestration_progress.is_some() {
            return;
        }
        if !self
            .settings
            .orchestration_worker
            .as_ref()
            .is_some_and(|worker| worker.provider == picked.0.id() && worker.model == picked.1)
        {
            self.settings.orchestration_worker = Some(monocode_core::orchestration::Worker {
                provider: picked.0.id().into(),
                model: picked.1.clone(),
                ..Default::default()
            });
        }
        self.refresh_worker_catalog(cx);
        self.save_settings(cx);
        cx.notify();
    }

    pub(crate) fn request_folder(&mut self, cx: &mut Context<Self>) {
        if self.settings.mono.is_none() {
            self.completion
                .update(cx, |completion, cx| completion.dismiss(cx));
            cx.emit(ChooseFolder(self.composer_anchor.clone()));
            cx.notify();
        }
    }
    pub(crate) fn folder_chosen(&mut self, cx: &mut Context<Self>) {
        self.folder_selected = true;
        let text = self.input.read(cx).content.clone();
        if text.trim().eq_ignore_ascii_case("/add-to-folder") {
            self.input
                .update(cx, |input, cx| input.set_text(format!("{text} "), cx));
        }
    }
    pub(crate) fn set_app_environment(
        &mut self,
        environment: std::collections::HashMap<String, String>,
    ) {
        self.app_environment = environment;
    }
    pub(crate) fn enable_mode(&mut self, id: &str, cx: &mut Context<Self>) {
        let enabled = match id {
            "draft" => self.follow_ups.draft_selected,
            "plan" => self.settings.plan,
            "operator" => self.settings.operator,
            "orchestrator" => self.settings.orchestrator,
            _ => true,
        };
        if !enabled {
            self.toggle_mode(id, cx);
        }
    }
    pub(crate) fn clear_mode(&mut self, id: &str, cx: &mut Context<Self>) {
        let enabled = match id {
            "draft" => &mut self.follow_ups.draft_selected,
            "plan" => &mut self.settings.plan,
            "operator" => &mut self.settings.operator,
            "orchestrator" => &mut self.settings.orchestrator,
            _ => return,
        };
        if *enabled {
            // The input has already been edited. Clearing its old mode must
            // preserve the replacement text and the user's caret position.
            *enabled = false;
            self.save_settings(cx);
            cx.notify();
        }
    }
    pub(super) fn clear_submitted_mode(&mut self, cx: &mut Context<Self>) {
        // The accepted turn or queue item already owns its mode. The empty
        // composer starts a fresh draft, matching Composer.tsx's submit reset.
        self.settings.plan = false;
        self.settings.operator = false;
        self.settings.orchestrator = false;
        self.input
            .update(cx, |input, cx| input.selected_command(None, cx));
        self.save_settings(cx);
        cx.notify();
    }
    pub(crate) fn toggle_mode(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.is_remote() && matches!(id, "operator" | "orchestrator") {
            self.status = "This mode is not available on remote projects.".into();
            cx.notify();
            return;
        }
        if id != "draft" {
            self.follow_ups.draft_selected = false;
        }
        match id {
            "draft" => {
                self.follow_ups.draft_selected = !self.follow_ups.draft_selected;
                self.settings.plan = false;
                self.settings.operator = false;
                self.settings.orchestrator = false;
            }
            "plan" => {
                self.settings.plan = !self.settings.plan;
                self.settings.orchestrator = false;
                self.settings.operator = false;
            }
            "operator" => {
                self.settings.operator = !self.settings.operator;
                self.settings.plan = false;
                self.settings.orchestrator = false;
            }
            "orchestrator" => {
                self.settings.orchestrator = !self.settings.orchestrator;
                self.settings.plan = false;
                self.settings.operator = false;
            }
            _ => return,
        }
        let selected = if self.follow_ups.draft_selected {
            Some("draft")
        } else if self.settings.orchestrator {
            Some("orchestrator")
        } else if self.settings.plan {
            Some("plan")
        } else if self.settings.operator {
            Some("operator")
        } else {
            None
        };
        self.input.update(cx, |input, cx| {
            let leading = input::Command::leading(&input.content);
            if leading.map(input::Command::name) != selected {
                let body = leading.map_or(input.content.as_ref(), |mode| {
                    input.content[mode.name().len() + 1..].trim_start()
                });
                let next =
                    selected.map_or_else(|| body.to_owned(), |name| format!("/{name} {body}"));
                input.set_text(next, cx);
            }
        });
        self.save_settings(cx);
        cx.notify();
    }
    pub(super) fn consume_mode_command(
        &mut self,
        mut text: String,
        cx: &mut Context<Self>,
    ) -> String {
        for mode in ["plan", "operator", "orchestrator"] {
            if let Some(rest) = monocode_core::composer::consume_command(&text, mode) {
                let rest = rest.to_owned();
                match mode {
                    "plan" => {
                        self.settings.plan = true;
                        self.settings.orchestrator = false;
                        self.settings.operator = false;
                    }
                    "operator" => {
                        self.settings.operator = true;
                        self.settings.plan = false;
                        self.settings.orchestrator = false;
                    }
                    _ => {
                        self.settings.orchestrator = true;
                        self.settings.plan = false;
                        self.settings.operator = false;
                    }
                }
                self.save_settings(cx);
                text = if rest.is_empty() && mode == "operator" {
                    "Explain what you can do in MonoCode with the app CLI.".into()
                } else {
                    rest
                };
                break;
            }
        }
        text
    }
    pub(super) fn choose_attachments(&mut self, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(gpui::PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("Attach files".into()),
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = paths.await {
                let _ = this.update(cx, |this, cx| this.add_attachments(paths, cx));
            }
        })
        .detach();
    }
    pub(super) fn paste_attachments(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(clipboard) = cx.read_from_clipboard() else {
            return false;
        };
        let paths: Vec<_> = clipboard
            .entries()
            .iter()
            .filter_map(|entry| match entry {
                gpui::ClipboardEntry::ExternalPaths(paths) => Some(paths.paths().to_vec()),
                _ => None,
            })
            .flatten()
            .collect();
        if !paths.is_empty() {
            self.add_attachments(paths, cx);
            return true;
        }
        let images: Vec<_> = clipboard
            .entries()
            .iter()
            .filter_map(|entry| match entry {
                gpui::ClipboardEntry::Image(image) => Some(image.clone()),
                _ => None,
            })
            .collect();
        if images.is_empty() {
            return false;
        }
        if self.attaching {
            return true;
        }
        self.attaching = true;
        let store = self.store.clone();
        let id = self.summary.id;
        let mut all = self.attachments.clone();
        let existing = all.len();
        let work = cx.background_executor().spawn(async move {
            if all.len() + images.len() > monocode_core::composer::MAX_ATTACHMENTS
                || images.iter().map(|i| i.bytes().len() as u64).sum::<u64>()
                    > monocode_core::composer::MAX_EMBED_BYTES
            {
                return Err("Attach up to 20 files totalling 20 MB.".to_owned());
            }
            // Kept with the conversation so deleting it removes them.
            let root = locked(&store)?
                .thread_attachments_dir(id)?
                .unwrap_or_else(|| std::env::temp_dir().join("monocode-attachments"));
            std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            for image in images {
                let path = root.join(format!(
                    "pasted-{}.{}",
                    monocode_core::mono::new_id(),
                    image.format().extension()
                ));
                std::fs::write(&path, image.bytes()).map_err(|e| e.to_string())?;
                all.push(path);
            }
            monocode_core::composer::validate_attachments(&all)?;
            Ok(all.split_off(existing))
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.finish_attachment_read(result, cx);
            });
        })
        .detach();
        cx.notify();
        true
    }
    pub(super) fn add_attachments(&mut self, paths: Vec<PathBuf>, cx: &mut Context<Self>) {
        for path in paths {
            if !self.attachments.contains(&path) && !self.pending_attachments.contains(&path) {
                self.pending_attachments.push(path);
            }
        }
        // Rapid successive drops must wait for the active read, rather than
        // silently losing the later files (including during an image paste).
        if self.attaching || self.pending_attachments.is_empty() {
            return;
        }
        let incoming = std::mem::take(&mut self.pending_attachments);
        let mut all = self.attachments.clone();
        all.extend(incoming.iter().cloned());
        self.attaching = true;
        let work = cx.background_executor().spawn(async move {
            monocode_core::composer::validate_attachments(&all).map(|_| incoming)
        });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.finish_attachment_read(result, cx);
            });
        })
        .detach();
        cx.notify();
    }
    fn finish_attachment_read(
        &mut self,
        result: Result<Vec<PathBuf>, String>,
        cx: &mut Context<Self>,
    ) {
        self.attaching = false;
        match result {
            Ok(paths) => {
                // Keep removals made while the background validation ran.
                for path in paths {
                    if !self.attachments.contains(&path) {
                        self.attachments.push(path);
                    }
                }
                self.attachment_error = None;
            }
            Err(error) => self.attachment_error = Some(error),
        }
        let pending = std::mem::take(&mut self.pending_attachments);
        self.add_attachments(pending, cx);
        cx.notify();
    }
    pub(super) fn attachment_chips(&mut self, cx: &mut Context<Self>) -> Option<AnyElement> {
        // Removed chips release their thumbnail sprites with the entity.
        let attachments = &self.attachments;
        self.attachment_photos
            .retain(|path, _| attachments.contains(path));
        if self.attachments.is_empty() && self.attachment_error.is_none() && !self.attaching {
            return None;
        }
        for path in &self.attachments {
            if let Some(mime) = monocode_core::composer::image_mime(path)
                && !self.attachment_photos.contains_key(path)
            {
                let origin = crate::transcript::attachments::Origin::Path(path.clone());
                let photo = cx
                    .new(|cx| crate::transcript::attachments::Photo::new(origin, mime.into(), cx));
                self.attachment_photos.insert(path.clone(), photo);
            }
        }
        Some(
            div()
                .debug_selector(|| "composer-attachments".into())
                .px_3()
                .pt_3()
                .flex()
                .flex_wrap()
                .gap_1p5()
                .children(self.attachments.iter().enumerate().map(|(ix, path)| {
                    let label = path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .to_string();
                    let photo = self.attachment_photos.get(path).cloned();
                    let image = monocode_core::composer::image_mime(path).is_some();
                    let remove = div()
                        .id(("remove-attachment", ix))
                        .role(Role::Button)
                        .aria_label(format!("Remove {label}"))
                        .cursor_pointer()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(image, |d| {
                            d.absolute()
                                .top(px(-4.))
                                .right(px(-4.))
                                .size(px(20.))
                                .rounded_full()
                                .bg(content(0.2))
                                .text_color(content(0.7))
                                .hover(|s| s.bg(content(0.3)).text_color(content(1.)))
                        })
                        .when(!image, |d| {
                            d.h(px(26.))
                                .px(px(6.))
                                .rounded_md()
                                .bg(content(0.1))
                                .text_color(content(1.))
                                .hover(|s| s.bg(content(0.15)))
                        })
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .child(icon("close", if image { 12. } else { 10. }))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            if ix < this.attachments.len() {
                                this.attachments.remove(ix);
                                cx.notify();
                            }
                        }));
                    if image {
                        let preview = crate::image_lightbox::Open {
                            source: crate::image_lightbox::Source::Path(path.clone()),
                            alt: label.clone().into(),
                        };
                        return div()
                            .id(("attachment", ix))
                            .relative()
                            .size(px(36.))
                            .flex_shrink_0()
                            .role(Role::Button)
                            .focusable()
                            .debug_selector(move || format!("composer-image-{ix}"))
                            .aria_label(format!("Open {label} full screen"))
                            .cursor(CursorStyle::PointingHand)
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(move |_, window, cx| {
                                cx.stop_propagation();
                                window.dispatch_action(Box::new(preview.clone()), cx);
                            })
                            .children(photo)
                            .child(remove)
                            .into_any_element();
                    }
                    div()
                        .id(("attachment", ix))
                        .flex()
                        .items_center()
                        .gap_1p5()
                        .px_2()
                        .py_1()
                        .rounded_md()
                        .bg(content(0.06))
                        .text_size(px(11.))
                        .child(crate::file_icons::file_type_icon(&label, false, false, 14.))
                        .child(div().max_w(px(190.)).truncate().child(label))
                        .child(remove)
                        .into_any_element()
                }))
                .when(self.attaching, |d| {
                    d.child(
                        div()
                            .text_size(px(11.))
                            .text_color(content(0.5))
                            .child("Attaching…"),
                    )
                })
                .when_some(self.attachment_error.clone(), |d, error| {
                    d.child(
                        div()
                            .text_size(px(11.))
                            .text_color(tint(AMBER_400, 0.9))
                            .child(error),
                    )
                })
                .into_any_element(),
        )
    }
    pub(super) fn finish_orchestration_plan(&mut self, cx: &mut Context<Self>) {
        if !self.planning_orchestration {
            return;
        }
        self.planning_orchestration = false;
        let rows = self.transcript.read(cx).source_rows();
        let start = rows.iter().rposition(|row| row.role == "user").unwrap_or(0);
        let text: String = rows[start..]
            .iter()
            .filter(|row| row.role == "assistant")
            .map(|row| row.text.as_str())
            .collect();
        match monocode_core::orchestration::parse(&text) {
            Ok(plan) => self.orchestration_plan = Some(plan),
            Err(error) => self.orchestration_error = Some(error),
        }
    }
    pub(crate) fn set_orchestration_progress(
        &mut self,
        progress: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.orchestration_progress = progress;
        if self.needs_history_restore() {
            self.load(cx);
        }
        cx.notify();
    }
    pub(crate) fn external_outcome(&self, cx: &gpui::App) -> (bool, String) {
        let rows = self.transcript.read(cx).source_rows();
        let start = rows.iter().rposition(|row| row.role == "user").unwrap_or(0);
        let text = monocode_core::response::prose(&rows[start..]);
        (
            self.status == "Ready",
            monocode_core::response::limit(&format!("{}\n{}", self.status, text), 12_000),
        )
    }
    pub(crate) fn ready_for_external(&self, cx: &gpui::App) -> bool {
        self.history_ready()
            && !self.editing_last_turn.pending()
            && !self.busy
            && !self.stopping
            && !self.preparing_worktree
            && !self.attaching
            && self.input.read(cx).content.is_empty()
            && self.attachments.is_empty()
    }
    /// Managed runs must wait for history restoration and worktree setup as
    /// well as the provider, including submissions deferred by the editor.
    pub(crate) fn external_submission_pending(&self) -> bool {
        self.busy
            || self.stopping
            || self.preparing_worktree
            || self.attaching
            || self.account_switching
            || self.loading
            || (!self.history_actions.is_empty() && self.history_ready())
            || self.editing_last_turn.pending()
            || self.mono_external_pending()
    }
    /// An evicted history can be restored for a managed run; a user's draft
    /// or an already accepted message must keep ownership of this composer.
    pub(crate) fn available_for_managed_run(&self, cx: &gpui::App) -> bool {
        !self.busy
            && !self.stopping
            && !self.preparing_worktree
            && !self.attaching
            && !self.account_switching
            && !self.editing_last_turn.pending()
            && !self.mono_external_pending()
            && self.input.read(cx).content.is_empty()
            && self.attachments.is_empty()
            && self.follow_ups.state.messages.is_empty()
            && self.follow_ups.state.draft.is_none()
            && !self.settings.worktree_removed
    }
    pub(crate) fn send_coordinator_report(&mut self, prompt: String, cx: &mut Context<Self>) {
        if !self.history_ready() || self.stopping {
            self.defer_history_action(move |this, cx| this.send_coordinator_report(prompt, cx), cx);
            return;
        }
        let internal = self.settings.internal_message;
        self.settings.internal_message = true;
        self.launch_prompt(prompt, cx);
        self.settings.internal_message = internal;
    }
    pub(super) fn orchestration_card(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.orchestration_plan.is_none()
            && self.orchestration_error.is_none()
            && self.orchestration_progress.is_none()
        {
            return None;
        }
        let mut card = div()
            .id("orchestration-card")
            .mb_2()
            .p_3()
            .rounded_lg()
            .border_1()
            .border_color(tint(FUCHSIA_300, 0.2))
            .bg(tint(FUCHSIA_300, 0.04))
            .flex()
            .flex_col()
            .gap_2()
            .text_size(px(12.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(icon("share", 16.).text_color(tint(FUCHSIA_300, 0.8)))
                    .child(
                        self.orchestration_plan
                            .as_ref()
                            .map(|p| p.title.clone())
                            .unwrap_or_else(|| "Orchestrator".into()),
                    ),
            );
        if let Some(plan) = &self.orchestration_plan {
            card = card
                .child(
                    div()
                        .text_color(content(0.6))
                        .child(monocode_core::response::limit(&plan.summary, 600)),
                )
                .child(
                    div()
                        .id("orchestration-tasks")
                        .max_h(px(200.))
                        .overflow_y_scroll()
                        .children(plan.tasks.iter().map(|task| {
                            div()
                                .py_1()
                                .child(format!("{} · {}", task.id, task.title))
                                .child(div().text_size(px(10.)).text_color(content(0.4)).child(
                                    format!(
                                        "{}{}",
                                        task.files.join(", "),
                                        if task.depends_on.is_empty() {
                                            String::new()
                                        } else {
                                            format!(" · after {}", task.depends_on.join(", "))
                                        }
                                    ),
                                ))
                        })),
                );
            if self.orchestration_progress.is_none() {
                card = card.child(
                    div()
                        .flex()
                        .gap_2()
                        .child(
                            tool_pill("start-orchestration", "Start agents")
                                .bg(content(0.1))
                                .child("Start agents")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if let Some(plan) = this.orchestration_plan.clone() {
                                        cx.emit(StartOrchestration(plan));
                                    }
                                })),
                        )
                        .child(
                            tool_pill("dismiss-orchestration", "Dismiss plan")
                                .child("Dismiss")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.orchestration_plan = None;
                                    cx.notify();
                                })),
                        ),
                );
            }
        }
        if let Some(error) = &self.orchestration_error {
            card = card
                .child(div().text_color(tint(AMBER_400, 0.9)).child(error.clone()))
                .child(
                    tool_pill("dismiss-plan-error", "Dismiss")
                        .child("Dismiss")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.orchestration_error = None;
                            cx.notify();
                        })),
                );
        }
        if let Some(progress) = &self.orchestration_progress {
            card = card
                .child(div().text_color(content(0.6)).child(progress.clone()))
                .child(
                    tool_pill("stop-orchestration", "Stop agents")
                        .child("Stop agents")
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(StopOrchestration))),
                );
        }
        Some(card.into_any_element())
    }
}

fn worker_thinking_key(key: &str) -> bool {
    is_effort_key(key)
        || matches!(
            key,
            "thought_level" | "thinking_level" | "thinking" | "variant"
        )
}
