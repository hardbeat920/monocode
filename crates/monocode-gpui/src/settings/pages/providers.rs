use crate::{
    popover::{Align, Anchor, Side, popover},
    settings::{
        ModelChoice, SettingsView,
        widgets::{icon_action, note, secondary_button},
    },
    theme::*,
};
use gpui::{AnyElement, Context, Role, SharedString, div, prelude::*, px};
use monocode_core::provider::Kind;

impl SettingsView {
    fn add_provider_button(
        &self,
        id: &'static str,
        aria_label: &'static str,
        available: Vec<(Kind, bool)>,
        cx: &mut Context<Self>,
        on_add: impl Fn(&mut Self, Kind, &mut Context<Self>) + Clone + 'static,
    ) -> AnyElement {
        let disabled = available.is_empty();
        let open = self.provider_picker_open == Some(id) && !disabled;
        let slot = self
            .provider_picker_anchors
            .borrow_mut()
            .entry(id)
            .or_default()
            .clone();
        let weak = cx.weak_entity();
        div()
            .relative()
            .child(
                secondary_button(id, aria_label, false, disabled)
                    .debug_selector(move || format!("settings-{id}"))
                    .relative()
                    .child(slot.probe())
                    .child(icon("plus", 14.))
                    .child("Add provider")
                    .when(!disabled, |d| {
                        d.on_click(cx.listener(move |this, _, _, cx| {
                            this.select_open = None;
                            this.provider_picker_open = if this.provider_picker_open == Some(id) {
                                None
                            } else {
                                Some(id)
                            };
                            cx.notify();
                        }))
                    }),
            )
            .when(open, |d| {
                let rows = available
                    .into_iter()
                    .map(|(kind, installed)| {
                        let on_add = on_add.clone();
                        div()
                            .id(SharedString::from(format!("{id}-{}", kind.id())))
                            .debug_selector(move || format!("settings-{id}-{}", kind.id()))
                            .role(Role::MenuItem)
                            .aria_label(format!("Add {}", kind.label()))
                            .w_full()
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .gap_2()
                            .rounded_lg()
                            .px_2()
                            .py(px(6.))
                            .text_size(px(12.))
                            .line_height(px(16.))
                            .text_color(content(1.))
                            .cursor_pointer()
                            .hover(|s| s.bg(content(0.06)))
                            .child(provider_icon(kind.id(), 16.))
                            .child(div().min_w_0().flex_1().truncate().child(kind.label()))
                            .child(
                                div()
                                    .flex_shrink_0()
                                    .rounded_full()
                                    .px(px(6.))
                                    .py(px(1.))
                                    .text_size(px(10.))
                                    .map(|badge| {
                                        if installed {
                                            badge
                                                .bg(content(0.09))
                                                .text_color(content(0.7))
                                                .child("Installed")
                                        } else {
                                            badge.text_color(content(0.35)).child("Not installed")
                                        }
                                    }),
                            )
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.provider_picker_open = None;
                                on_add(this, kind, cx);
                            }))
                    })
                    .collect::<Vec<_>>();
                d.child(
                    popover(
                        SharedString::from(format!("{id}-popover")),
                        Anchor::Slot(slot),
                    )
                    .side(Side::Bottom)
                    .align(Align::End)
                    .width(248.)
                    .max_height(320.)
                    .padding(4.)
                    .on_dismiss(move |_, cx| {
                        let _ = weak.update(cx, |this, cx| {
                            if this.provider_picker_open == Some(id) {
                                this.provider_picker_open = None;
                                cx.notify();
                            }
                        });
                    })
                    .child(
                        div()
                            .id(SharedString::from(format!("{id}-menu")))
                            .role(Role::Menu)
                            .aria_label(aria_label)
                            .flex_1()
                            .min_h_0()
                            .overflow_y_scroll()
                            .flex()
                            .flex_col()
                            .children(rows),
                    ),
                )
            })
            .into_any_element()
    }

    pub(super) fn providers_page(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let p = self.prefs.clone();
        let binaries = self.discovery.binaries.clone();
        let waiting_for_binaries = self.discovery_loading && binaries.is_empty();
        let installed_binary = |kind: Kind| {
            binaries
                .iter()
                .find(|(k, _)| *k == kind)
                .and_then(|(_, path)| path.as_ref())
        };
        let mut account_scope_options = vec![(
            "global".into(),
            SharedString::from("Global"),
            Some(icon("globe", 14.).into_any_element()),
        )];
        account_scope_options.extend(self.ctx.projects.iter().map(|(path, label)| {
            (
                format!("project:{path}"),
                SharedString::from(label.clone()),
                Some(icon("folder", 14.).into_any_element()),
            )
        }));
        account_scope_options.extend(self.ctx.monos.iter().map(|mono| {
            (
                format!("mono:{}", mono.id),
                SharedString::from(mono.name.clone()),
                Some(crate::monos::avatar::portrait(
                    mono.logo.as_deref(),
                    &mono.mascot,
                    mono.color,
                    "idle",
                    14.,
                    true,
                )),
            )
        }));
        let account_scope_value = if account_scope_options
            .iter()
            .any(|(value, _, _)| *value == self.account_scope)
        {
            self.account_scope.clone()
        } else {
            "global".into()
        };
        let account_scope = if let Some(path) = account_scope_value.strip_prefix("project:") {
            monocode_core::accounts::Scope::Project(path.to_owned())
        } else if let Some(id) = account_scope_value.strip_prefix("mono:") {
            monocode_core::accounts::Scope::Mono(id.to_owned())
        } else {
            monocode_core::accounts::Scope::Global
        };
        let account_scope_mono = account_scope_value
            .strip_prefix("mono:")
            .and_then(|id| self.ctx.monos.iter().find(|mono| mono.id == id))
            .map(|mono| crate::accounts::MonoBadge {
                id: mono.id.clone(),
                name: mono.name.clone(),
                mascot: mono.mascot.clone(),
                color: mono.color,
                logo: mono.logo.clone(),
            });
        let account_scope_select = self.select(
            "account-scope",
            "Account defaults scope",
            &account_scope_value,
            account_scope_options,
            None,
            cx,
            |this, value, cx| {
                this.account_scope = value;
                cx.notify();
            },
        );
        let accounts_center = crate::accounts::get(cx);
        let mut available_account_providers = Vec::new();
        let accounts = if waiting_for_binaries {
            vec![note("Checking installed CLIs…")]
        } else if let Some(center) = accounts_center.clone() {
            let mut visible_account_providers = Vec::new();
            {
                let read = center.read(cx);
                for kind in monocode_core::accounts::PROVIDERS {
                    let installed = installed_binary(kind).is_some();
                    let has_extra = read.book.list(kind).len() > 1;
                    if p.show_account_provider(kind, installed, has_extra) {
                        visible_account_providers.push(kind);
                    } else {
                        available_account_providers.push((kind, installed));
                    }
                }
            }
            available_account_providers.sort_by_key(|(_, installed)| !*installed);
            let settings_weak = cx.weak_entity();
            center.update(cx, |center, cx| {
                center.mask_emails = p.mask_emails;
                center.show_remaining = p.show_remaining_usage;
                for &kind in &visible_account_providers {
                    center.load_provider(kind, false, cx);
                }
                center.settings_rows(
                    &account_scope,
                    account_scope_mono.as_ref(),
                    &visible_account_providers,
                    move |kind, _, cx| {
                        let _ = settings_weak.update(cx, |this, cx| {
                            this.update(cx, |p| p.remove_account_provider(kind));
                        });
                    },
                    cx,
                )
            })
        } else {
            vec![note("Provider accounts load with the workspace.")]
        };
        let add_account_provider = accounts_center.is_some().then(|| {
            self.add_provider_button(
                "add-account-provider",
                "Add account provider",
                available_account_providers,
                cx,
                |this, kind, cx| {
                    this.update(cx, |p| p.add_account_provider(kind));
                    if let Some(center) = crate::accounts::get(cx) {
                        center.update(cx, |center, cx| {
                            center.load_provider(kind, true, cx);
                        });
                    }
                },
            )
        });
        let usage = vec![
            self.row(
                Some("show-remaining-usage"),
                true,
                "Show remaining usage",
                Some("Show remaining capacity in usage meters.".into()),
                vec![self.toggle(
                    "show-remaining-usage",
                    "Show remaining usage",
                    p.show_remaining_usage,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.show_remaining_usage = on),
                )],
            ),
            self.row(
                Some("mask-emails"),
                false,
                "Mask account emails",
                Some("Hide email addresses until clicked.".into()),
                vec![self.toggle(
                    "mask-emails",
                    "Mask account emails",
                    p.mask_emails,
                    false,
                    cx,
                    |this, on, cx| this.update(cx, |p| p.mask_emails = on),
                )],
            ),
        ];
        let mut options = vec![(
            "global".into(),
            SharedString::from("Global"),
            Some(icon("globe", 14.).into_any_element()),
        )];
        options.extend(self.ctx.projects.iter().map(|(path, label)| {
            (
                path.clone(),
                SharedString::from(label.clone()),
                Some(icon("folder", 14.).into_any_element()),
            )
        }));
        let scope = self.provider_scope.clone();
        let scope_select = self.select(
            "provider-scope",
            "Provider defaults scope",
            &scope,
            options,
            None,
            cx,
            |this, value, cx| {
                this.provider_scope = value;
                cx.notify();
            },
        );
        let mut visible_cli_providers = Vec::new();
        let mut available_cli_providers = Vec::new();
        if !waiting_for_binaries {
            for kind in Kind::ALL {
                let installed = installed_binary(kind).is_some();
                if p.show_cli_provider(kind, installed, &scope) {
                    visible_cli_providers.push(kind);
                } else {
                    available_cli_providers.push((kind, installed));
                }
            }
            available_cli_providers.sort_by_key(|(_, installed)| !*installed);
        }
        let add_cli_provider = self.add_provider_button(
            "add-cli-provider",
            "Add agent CLI provider",
            available_cli_providers,
            cx,
            |this, kind, cx| {
                this.update(cx, |p| p.add_cli_provider(kind));
                if let Some(center) = crate::accounts::get(cx) {
                    let installed = this
                        .discovery
                        .binaries
                        .iter()
                        .find(|(k, _)| *k == kind)
                        .is_some_and(|(_, path)| path.is_some());
                    let prefs = &this.prefs;
                    center.update(cx, |center, cx| {
                        let has_extra = center.book.list(kind).len() > 1;
                        if prefs.show_account_provider(kind, installed, has_extra) {
                            center.load_provider(kind, true, cx);
                        }
                    });
                }
            },
        );
        let cli_action = div()
            .flex()
            .items_center()
            .gap_2()
            .child(scope_select)
            .child(add_cli_provider)
            .into_any_element();
        let mut clis = Vec::new();
        for (index, kind) in visible_cli_providers.into_iter().enumerate() {
            let installed = installed_binary(kind);
            let project = if scope == "global" {
                None
            } else {
                p.project_providers.get(&scope)
            };
            let selected = project
                .and_then(|p| p.provider.as_deref())
                .or(p.default_provider.as_deref())
                == Some(kind.id());
            let globally_hidden = p.hidden_providers.iter().any(|id| id == kind.id());
            let locked = scope != "global" && globally_hidden;
            let visible = !globally_hidden
                && !project.is_some_and(|p| p.hidden.iter().any(|id| id == kind.id()));
            let models = self
                .ctx
                .catalogs
                .get(kind.id())
                .cloned()
                .unwrap_or_default();
            let selected_model = project
                .and_then(|p| p.models.get(kind.id()))
                .or(p.default_models.get(kind.id()))
                .cloned()
                .or_else(|| models.first().map(|m| m.0.clone()));
            let label = div()
                .debug_selector(move || format!("settings-cli-provider-{}", kind.id()))
                .flex()
                .items_center()
                .gap_2()
                .child(provider_icon(kind.id(), 16.))
                .child(kind.label())
                .child({
                    let slot = self
                        .binary_anchors
                        .borrow_mut()
                        .entry(kind)
                        .or_default()
                        .clone();
                    secondary_button(
                        SharedString::from(format!("binary-{}", kind.id())),
                        format!("Show {} CLI details", kind.label()),
                        false,
                        false,
                    )
                    .relative()
                    .size_6()
                    .p_0()
                    .justify_center()
                    .child(slot.probe())
                    .child(icon("folder-open", 14.))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.open_management(
                            super::super::management::Target::Cli(kind),
                            window,
                            cx,
                        )
                    }))
                })
                .child(
                    div()
                        .rounded_full()
                        .bg(content(0.1))
                        .px(px(6.))
                        .py(px(2.))
                        .text_size(px(10.))
                        .text_color(content(0.6))
                        .child(if installed.is_some() {
                            "INSTALLED"
                        } else {
                            "NOT INSTALLED"
                        }),
                );
            let mut controls = vec![
                secondary_button(
                    SharedString::from(format!("default-provider-{}", kind.id())),
                    if selected {
                        "Default"
                    } else {
                        "Use by default"
                    },
                    false,
                    selected || selected_model.is_none() || installed.is_none(),
                )
                .child(if selected {
                    "Default"
                } else {
                    "Use by default"
                })
                .when(
                    !selected && selected_model.is_some() && installed.is_some(),
                    |d| {
                        d.on_click(cx.listener(move |this, _, _, cx| {
                            let scope = this.provider_scope.clone();
                            this.update(cx, |p| {
                                if scope == "global" {
                                    p.default_provider = Some(kind.id().into());
                                } else {
                                    p.project_providers.entry(scope).or_default().provider =
                                        Some(kind.id().into());
                                }
                            })
                        }))
                    },
                )
                .into_any_element(),
            ];
            if let Some(model) = &selected_model {
                controls.insert(
                    0,
                    self.select(
                        kind.id(),
                        kind.label(),
                        model,
                        models
                            .iter()
                            .map(|(id, name)| (id.clone(), SharedString::from(name.clone()), None))
                            .collect(),
                        None,
                        cx,
                        move |this, model, cx| {
                            let scope = this.provider_scope.clone();
                            this.update(cx, |p| {
                                if scope == "global" {
                                    p.default_models.insert(kind.id().into(), model);
                                } else {
                                    p.project_providers
                                        .entry(scope)
                                        .or_default()
                                        .models
                                        .insert(kind.id().into(), model);
                                }
                            });
                        },
                    ),
                );
            }
            if installed.is_some() {
                controls.push(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .text_size(px(12.))
                                .text_color(content(0.5))
                                .child(if locked {
                                    "Hidden globally"
                                } else {
                                    "Show in picker"
                                }),
                        )
                        .child(self.toggle(
                            kind.id(),
                            "Show provider in the model picker",
                            visible,
                            locked,
                            cx,
                            move |this, on, cx| {
                                let scope = this.provider_scope.clone();
                                this.update(cx, |p| {
                                    let hidden = if scope == "global" {
                                        &mut p.hidden_providers
                                    } else {
                                        &mut p.project_providers.entry(scope).or_default().hidden
                                    };
                                    hidden.retain(|id| id != kind.id());
                                    if !on {
                                        hidden.push(kind.id().into());
                                    }
                                })
                            },
                        ))
                        .into_any_element(),
                );
            }
            controls.push(
                icon_action(
                    SharedString::from(format!("remove-cli-provider-{}", kind.id())),
                    format!("Remove {} from providers", kind.label()),
                    "x",
                    24.,
                    14.,
                    0.45,
                    false,
                )
                .debug_selector(move || format!("settings-remove-cli-provider-{}", kind.id()))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.update(cx, |p| p.remove_cli_provider(kind));
                }))
                .into_any_element(),
            );
            let description = installed
                .map(|_| {
                    format!(
                        "{} {} available.",
                        models.len(),
                        if models.len() == 1 { "model" } else { "models" }
                    )
                })
                .unwrap_or_else(|| kind.unavailable_hint());
            clis.push(self.row(None, index == 0, label, Some(description.into()), controls));
        }
        if waiting_for_binaries {
            clis.push(note("Checking installed CLIs…"));
        } else {
            if clis.is_empty() {
                clis.push(
                    div()
                        .debug_selector(|| "settings-clis-empty".into())
                        .px_4()
                        .py(px(14.))
                        .text_size(px(12.))
                        .line_height(px(16.))
                        .text_color(content(0.45))
                        .child("No agent CLIs added. Click Add provider to add or install one.")
                        .into_any_element(),
                );
            }
            if self.discovery_loading {
                clis.insert(0, note("Checking installed CLIs…"));
            }
        }
        // Any installed harness that can write one-off text, with the models
        // its sessions have listed; the harness default when none are loaded.
        let mut background = vec![(
            "auto".to_owned(),
            SharedString::from("Automatic"),
            None::<AnyElement>,
        )];
        for kind in Kind::ALL {
            let installed = installed_binary(kind).is_some();
            if !installed
                || !monocode_core::session_title::supports(kind)
                || p.removed_providers.iter().any(|id| id == kind.id())
            {
                continue;
            }
            match self.ctx.catalogs.get(kind.id()).filter(|m| !m.is_empty()) {
                Some(models) => background.extend(models.iter().map(|(id, name)| {
                    (
                        format!("{}:{id}", kind.id()),
                        SharedString::from(format!("{} · {name}", kind.label())),
                        Some(provider_icon(kind.id(), 14.).into_any_element()),
                    )
                })),
                None => background.push((
                    format!("{}:", kind.id()),
                    SharedString::from(format!("{} · Default model", kind.label())),
                    Some(provider_icon(kind.id(), 14.).into_any_element()),
                )),
            }
        }
        let background_value = p
            .background_model
            .as_ref()
            .map(|c| format!("{}:{}", c.provider, c.model.as_deref().unwrap_or_default()))
            .unwrap_or_else(|| "auto".into());
        if !background.iter().any(|(v, _, _)| *v == background_value) {
            // A saved pick whose catalog is not loaded keeps its own label.
            let choice = p.background_model.clone().unwrap_or(ModelChoice {
                provider: String::new(),
                model: None,
            });
            background.push((
                background_value.clone(),
                SharedString::from(format!(
                    "{} · {}",
                    Kind::from_id(&choice.provider).label(),
                    choice.model.as_deref().unwrap_or("Default model")
                )),
                Some(provider_icon(&choice.provider, 14.).into_any_element()),
            ));
        }
        let background = vec![self.row(
            Some("background-model"),
            true,
            "Background model",
            Some("Writes session titles, worktree branch names, commit messages and pull requests. Automatic uses each session's provider and its quick model, falling back to another installed provider when needed.".into()),
            vec![self.select(
                "background-model",
                "Background model",
                &background_value,
                background,
                Some(240.),
                cx,
                |this, value, cx| {
                    this.update(cx, |p| {
                        p.background_model = value.split_once(':').map(|(provider, model)| {
                            ModelChoice {
                                provider: provider.into(),
                                model: (!model.is_empty()).then(|| model.into()),
                            }
                        });
                    })
                },
            )],
        )];
        let advanced=vec![
            self.row(Some("idle-agents"),true,"Keep idle agents ready",Some("Keep up to this many idle agents running for faster follow-ups. Uses additional memory.".into()),vec![self.segmented("idle-agents","Keep idle agents ready",&p.idle_agents.to_string(),&[("0","None"),("1","1"),("2","2"),("3","3"),("5","5")],cx,|this,value,cx|if let Ok(value)=value.parse(){this.update(cx,|p|p.idle_agents=value)})]),
            self.row(Some("claude-hooks"),false,"Claude Code hooks",Some("Run your configured Claude Code hooks. Changes apply on the next turn.".into()),vec![self.toggle("claude-hooks","Claude Code hooks",p.claude_hooks,false,cx,|this,on,cx|this.update(cx,|p|p.claude_hooks=on))]),
            self.row(Some("claude-entrypoint"),false,"Identify as Monocode to Claude (experimental)",Some("Report Monocode as the client instead of the default sdk-cli, which community tests show uses the 5-hour limit up to ~2x faster. Anthropic hasn't confirmed this or whether relabeling is allowed. Applies to new sessions.".into()),vec![self.toggle("claude-entrypoint","Identify as Monocode to Claude",p.claude_entrypoint,false,cx,|this,on,cx|this.update(cx,|p|p.claude_entrypoint=on))])];
        let accounts_action = div()
            .flex()
            .items_center()
            .gap_2()
            .child(account_scope_select)
            .children(add_account_provider)
            .child(self.refresh_button("refresh-provider-accounts", "Refresh", cx))
            .into_any_element();
        vec![
            self.group(
                Some("provider-accounts"),
                true,
                "Accounts",
                Some(
                    "Manage sign-ins and set default accounts globally or per project and Mono."
                        .into(),
                ),
                Some(accounts_action),
                accounts,
            ),
            self.group(None, false, "Usage and privacy", None, None, usage),
            self.group(
                Some("agent-clis"),
                false,
                "Agent CLIs",
                Some("Choose available agents and default models for new conversations.".into()),
                Some(cli_action),
                clis,
            ),
            self.local_models_group(cx),
            self.group(
                None,
                false,
                "Background tasks",
                Some("Small jobs Monocode runs with a model on your behalf.".into()),
                None,
                background,
            ),
            self.group(None, false, "Advanced", None, None, advanced),
        ]
    }
}
