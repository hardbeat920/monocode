//! Clone a Git repository from a URL, `owner/repo` shorthand, or GitHub CLI
//! repository list, then add and open it as a project.
use super::*;
use crate::settings::widgets::secondary_button;
use gpui::EventEmitter;
use monocode_core::git::clone::{
    CloneProgress, CloneRequest, CloneSource, DestinationState, GitProtocol, HostedRepo,
    clone_repository, default_clone_parent, destination_state, filter_repos, parse_clone_source,
};
#[cfg(not(test))]
use monocode_core::git::clone::{GitHubRepos, list_github_repos};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

pub(super) struct Open {
    picker: Entity<CloneProjectPicker>,
    restore: Option<FocusHandle>,
    _events: Subscription,
}

enum Picked {
    Open {
        path: String,
        remember_parent: Option<String>,
    },
    Cancel,
}

struct CloneProjectPicker {
    url: Entity<input::Input>,
    folder: Entity<input::Input>,
    branch: Entity<input::Input>,
    parent_dir: PathBuf,
    parent_changed: bool,
    had_configured_parent: bool,
    folder_edited: bool,
    syncing_fields: bool,
    existing_projects: Vec<String>,
    show_options: bool,
    shallow: bool,
    submodules: bool,
    protocol: GitProtocol,
    repos_loading: bool,
    repos: Vec<HostedRepo>,
    repos_hint: Option<String>,
    destination: Option<DestinationState>,
    destination_version: u64,
    cloning: bool,
    progress: Option<CloneProgress>,
    cancel: Option<Arc<AtomicBool>>,
    error: String,
    focus: FocusHandle,
    _events: Vec<Subscription>,
}

impl Drop for CloneProjectPicker {
    fn drop(&mut self) {
        if let Some(cancel) = &self.cancel {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

impl EventEmitter<Picked> for CloneProjectPicker {}

impl Focusable for CloneProjectPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.url.focus_handle(cx)
    }
}

impl CloneProjectPicker {
    fn new(
        prefill: Option<String>,
        configured_parent: Option<String>,
        existing_projects: Vec<String>,
        cx: &mut Context<Self>,
    ) -> Self {
        let had_configured_parent = configured_parent
            .as_deref()
            .is_some_and(|dir| !dir.trim().is_empty());
        let parent_dir = default_clone_parent(configured_parent.as_deref(), &existing_projects);
        let url = cx.new(|cx| {
            let mut input = input::Input::field(
                "Repository URL or owner/repo",
                "https://github.com/owner/repo, git@…, or owner/repo",
                content(0.35),
                cx,
            );
            input.set_font_size(12.);
            input
        });
        let folder = cx.new(|cx| {
            let mut input =
                input::Input::field("Folder name", "repository-name", content(0.35), cx);
            input.set_font_size(12.);
            input
        });
        let branch = cx.new(|cx| {
            let mut input =
                input::Input::field("Branch (optional)", "Default branch", content(0.35), cx);
            input.set_font_size(12.);
            input
        });

        let events = vec![
            cx.subscribe(&url, |this, _, _: &input::Changed, cx| {
                this.on_url_changed(cx);
            }),
            cx.subscribe(&url, |this, _, _: &input::Submitted, cx| {
                this.submit(cx);
            }),
            cx.subscribe(&folder, |this, _, _: &input::Changed, cx| {
                if !this.syncing_fields {
                    this.folder_edited = !this.folder.read(cx).content.trim().is_empty();
                    this.error.clear();
                    this.refresh_destination(cx);
                    cx.notify();
                }
            }),
            cx.subscribe(&folder, |this, _, _: &input::Submitted, cx| {
                this.submit(cx);
            }),
            cx.subscribe(&branch, |this, _, _: &input::Changed, cx| {
                if !this.syncing_fields {
                    this.error.clear();
                    cx.notify();
                }
            }),
            cx.subscribe(&branch, |this, _, _: &input::Submitted, cx| {
                this.submit(cx);
            }),
        ];

        let mut this = Self {
            url,
            folder,
            branch,
            parent_dir,
            parent_changed: false,
            had_configured_parent,
            folder_edited: false,
            syncing_fields: false,
            existing_projects,
            show_options: false,
            shallow: false,
            submodules: false,
            protocol: GitProtocol::Https,
            repos_loading: !cfg!(test),
            repos: Vec::new(),
            repos_hint: None,
            destination: None,
            destination_version: 0,
            cloning: false,
            progress: None,
            cancel: None,
            error: String::new(),
            focus: cx.focus_handle(),
            _events: events,
        };

        if let Some(prefill) = prefill.filter(|s| !s.trim().is_empty()) {
            this.url.update(cx, |input, cx| input.set_text(prefill, cx));
            this.on_url_changed(cx);
        }
        #[cfg(not(test))]
        this.load_github_repos(cx);
        this
    }

    fn parsed_source(&self, cx: &App) -> Result<CloneSource, String> {
        parse_clone_source(&self.url.read(cx).content, self.protocol)
    }

    fn resolved_folder(&self, cx: &App) -> String {
        let manual = self.folder.read(cx).content.trim().to_owned();
        if !manual.is_empty() {
            return manual;
        }
        self.parsed_source(cx)
            .map(|source| source.repo_name)
            .unwrap_or_default()
    }

    fn on_url_changed(&mut self, cx: &mut Context<Self>) {
        self.error.clear();
        if let Ok(source) = self.parsed_source(cx) {
            self.syncing_fields = true;
            if !self.folder_edited {
                let repo_name = source.repo_name.clone();
                self.folder
                    .update(cx, |input, cx| input.set_text(repo_name, cx));
            }
            if let Some(branch_hint) = source.branch_hint {
                self.branch
                    .update(cx, |input, cx| input.set_text(branch_hint, cx));
                self.show_options = true;
            }
            self.syncing_fields = false;
        } else if !self.folder_edited {
            self.syncing_fields = true;
            self.folder
                .update(cx, |input, cx| input.set_text(String::new(), cx));
            self.syncing_fields = false;
        }
        self.refresh_destination(cx);
        cx.notify();
    }

    #[cfg(not(test))]
    fn load_github_repos(&mut self, cx: &mut Context<Self>) {
        let work = cx
            .background_executor()
            .spawn(async move { list_github_repos() });
        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.repos_loading = false;
                match result {
                    GitHubRepos::Loaded { repos, protocol } => {
                        this.repos = repos;
                        this.protocol = protocol;
                        this.repos_hint = None;
                        this.refresh_destination(cx);
                    }
                    GitHubRepos::Unavailable(hint) => {
                        this.repos_hint = Some(hint);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn select_hosted_repo(&mut self, repo: &HostedRepo, cx: &mut Context<Self>) {
        if self.cloning {
            return;
        }
        let clone_url = repo.clone_url(self.protocol).to_owned();
        let name = repo.name.clone();
        self.folder_edited = false;
        self.error.clear();
        self.syncing_fields = true;
        self.url
            .update(cx, |input, cx| input.set_text(clone_url, cx));
        self.folder.update(cx, |input, cx| input.set_text(name, cx));
        self.syncing_fields = false;
        self.refresh_destination(cx);
        cx.notify();
    }

    fn choose_parent(&mut self, cx: &mut Context<Self>) {
        if self.cloning {
            return;
        }
        let picker = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Choose destination folder".into()),
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = picker.await
                && let Some(path) = paths.first()
            {
                let path = path.clone();
                let _ = this.update(cx, |this, cx| {
                    this.parent_dir = path;
                    this.parent_changed = true;
                    this.error.clear();
                    this.refresh_destination(cx);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn refresh_destination(&mut self, cx: &mut Context<Self>) {
        self.destination_version += 1;
        let version = self.destination_version;
        let Ok(source) = self.parsed_source(cx) else {
            self.destination = None;
            return;
        };
        let folder = self.resolved_folder(cx);
        if folder.is_empty() {
            self.destination = None;
            return;
        }
        let parent = self.parent_dir.clone();
        let url = source.clone_url;
        let work = cx
            .background_executor()
            .spawn(async move { destination_state(&parent, &folder, &url) });
        cx.spawn(async move |this, cx| {
            let state = work.await;
            let _ = this.update(cx, |this, cx| {
                if this.destination_version != version {
                    return;
                }
                this.destination = Some(state);
                cx.notify();
            });
        })
        .detach();
    }

    fn remember_parent(&self) -> Option<String> {
        if self.parent_changed || !self.had_configured_parent {
            Some(self.parent_dir.to_string_lossy().into_owned())
        } else {
            None
        }
    }

    fn submit(&mut self, cx: &mut Context<Self>) {
        if self.cloning {
            return;
        }
        if let Some(DestinationState::ExistingSameRepo { path }) = &self.destination {
            let path = path.to_string_lossy().into_owned();
            let remember_parent = self.remember_parent();
            cx.emit(Picked::Open {
                path,
                remember_parent,
            });
            return;
        }
        if matches!(self.destination, Some(DestinationState::Conflict { .. })) {
            return;
        }
        let source = match self.parsed_source(cx) {
            Ok(source) => source,
            Err(err) => {
                self.error = err;
                cx.notify();
                return;
            }
        };
        let folder = self.resolved_folder(cx);
        let clean_folder = match monocode_core::git::clone::sanitize_folder_name(&folder) {
            Ok(name) => name,
            Err(err) => {
                self.error = err;
                cx.notify();
                return;
            }
        };
        let destination = self.parent_dir.join(clean_folder);
        let branch = {
            let raw = self.branch.read(cx).content.trim().to_owned();
            (!raw.is_empty()).then_some(raw)
        };
        let request = CloneRequest {
            url: source.clone_url,
            destination,
            branch,
            shallow: self.shallow,
            submodules: self.submodules,
        };
        self.start_clone(request, cx);
    }

    fn start_clone(&mut self, request: CloneRequest, cx: &mut Context<Self>) {
        let cancel = Arc::new(AtomicBool::new(false));
        let (tx, rx) = async_channel::bounded::<CloneProgress>(32);
        self.cloning = true;
        self.error.clear();
        self.progress = Some(CloneProgress {
            phase: "Starting clone…".into(),
            percent: None,
            detail: request.url.clone(),
        });
        self.cancel = Some(cancel.clone());
        cx.notify();

        cx.spawn(async move |this, cx| {
            while let Ok(progress) = rx.recv().await {
                let updated = this.update(cx, |this, cx| {
                    if this.cloning {
                        this.progress = Some(progress);
                        cx.notify();
                    }
                });
                if updated.is_err() {
                    break;
                }
            }
        })
        .detach();

        let remember_parent = self.remember_parent();
        let work = cx.background_executor().spawn(async move {
            let result = clone_repository(&request, &cancel, |progress| {
                let _ = tx.try_send(progress);
            });
            drop(tx);
            result
        });

        cx.spawn(async move |this, cx| {
            let result = work.await;
            let _ = this.update(cx, |this, cx| {
                this.cloning = false;
                this.cancel = None;
                match result {
                    Ok(path) => {
                        this.progress = None;
                        cx.emit(Picked::Open {
                            path: path.to_string_lossy().into_owned(),
                            remember_parent,
                        });
                    }
                    Err(error) => {
                        this.progress = None;
                        this.error = error;
                        this.refresh_destination(cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn cancel_or_close(&mut self, cx: &mut Context<Self>) {
        if self.cloning {
            if let Some(cancel) = &self.cancel {
                cancel.store(true, Ordering::Relaxed);
            }
            self.progress = Some(CloneProgress {
                phase: "Cancelling…".into(),
                percent: None,
                detail: "Stopping git clone and cleaning up…".into(),
            });
            cx.notify();
        } else {
            cx.emit(Picked::Cancel);
        }
    }

    fn repo_already_in_workspace(&self, repo: &HostedRepo) -> bool {
        let target = self.parent_dir.join(&repo.name);
        let target_key = monocode_core::files::path_key(&target.to_string_lossy());
        self.existing_projects.iter().any(|existing| {
            !existing.starts_with("remote://")
                && monocode_core::files::path_key(existing) == target_key
        })
    }

    fn render_repo_row(
        &self,
        ix: usize,
        repo: &HostedRepo,
        selected: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let clone = repo.clone();
        let added = self.repo_already_in_workspace(repo);
        div()
            .id(("clone-github-repo", ix))
            .role(Role::Button)
            .aria_label(format!("Select {}", repo.full_name))
            .w_full()
            .rounded_md()
            .px_2()
            .py(px(6.))
            .flex()
            .items_center()
            .gap_2()
            .text_size(px(12.))
            .text_color(content(if selected { 1. } else { 0.8 }))
            .when(selected, |d| d.bg(content(0.1)))
            .when(!self.cloning && !selected, |d| {
                d.cursor_pointer()
                    .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
            })
            .child(icon("git-branch", 14.).text_color(content(0.45)))
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap(px(1.))
                    .child(
                        div()
                            .truncate()
                            .font_weight(FontWeight::MEDIUM)
                            .child(repo.full_name.clone()),
                    )
                    .when(!repo.description.is_empty(), |d| {
                        d.child(
                            div()
                                .truncate()
                                .text_size(px(11.))
                                .text_color(content(0.45))
                                .child(repo.description.clone()),
                        )
                    }),
            )
            .when(repo.private, |d| {
                d.child(
                    div()
                        .flex_shrink_0()
                        .rounded(px(4.))
                        .border_1()
                        .border_color(content(0.12))
                        .px(px(5.))
                        .py(px(1.))
                        .text_size(px(10.))
                        .text_color(content(0.5))
                        .child("Private"),
                )
            })
            .when(added, |d| {
                d.child(
                    div()
                        .flex_shrink_0()
                        .rounded(px(4.))
                        .bg(content(0.08))
                        .px(px(5.))
                        .py(px(1.))
                        .text_size(px(10.))
                        .text_color(content(0.65))
                        .child("Added"),
                )
            })
            .on_click(cx.listener(move |this, _, _, cx| this.select_hosted_repo(&clone, cx)))
            .into_any_element()
    }
}

fn pretty_path(path: &std::path::Path) -> String {
    let text = path.to_string_lossy().into_owned();
    match std::env::var("HOME") {
        Ok(home) if !home.is_empty() && text.starts_with(&home) => {
            format!("~{}", &text[home.len()..])
        }
        _ => text,
    }
}

impl Render for CloneProjectPicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let raw_url = self.url.read(cx).content.trim().to_owned();
        let parsed = self.parsed_source(cx).ok();
        let active_clone_url = parsed.as_ref().map(|s| s.clone_url.as_str());
        let folder = self.resolved_folder(cx);
        let preview_path = if folder.is_empty() {
            self.parent_dir.clone()
        } else {
            self.parent_dir.join(&folder)
        };

        let existing_same = matches!(
            self.destination,
            Some(DestinationState::ExistingSameRepo { .. })
        );
        let conflict_reason = match &self.destination {
            Some(DestinationState::Conflict { reason, .. }) => Some(reason.clone()),
            _ => None,
        };
        let can_submit =
            !self.cloning && parsed.is_some() && !folder.is_empty() && conflict_reason.is_none();

        let repo_filter_query = if raw_url.contains("://") || raw_url.starts_with("git@") {
            ""
        } else {
            raw_url.as_str()
        };
        let matching_repos: Vec<HostedRepo> = filter_repos(&self.repos, repo_filter_query)
            .into_iter()
            .take(40)
            .cloned()
            .collect();

        let mut view = div()
            .id("clone-project-picker")
            .debug_selector(|| "clone-project-picker".into())
            .role(Role::Dialog)
            .aria_label("Clone from Git")
            .track_focus(&self.focus)
            .p_4()
            .flex()
            .flex_col()
            .gap_3()
            .min_h_0()
            .text_color(content(1.))
            .on_key_down(cx.listener(|this, event: &gpui::KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    cx.stop_propagation();
                    this.cancel_or_close(cx);
                }
            }))
            .child(
                div()
                    .text_size(px(13.))
                    .font_weight(FontWeight::MEDIUM)
                    .child("Clone from Git"),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(content(0.55))
                    .child("Paste a Git URL or owner/repo, or pick one of your GitHub repositories to clone and open."),
            )
            // Repository URL input
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .text_size(px(11.))
                            .text_color(content(0.55))
                            .child("Repository"),
                    )
                    .child(
                        div()
                            .h_8()
                            .min_w_0()
                            .rounded_md()
                            .border_1()
                            .border_color(content(0.1))
                            .bg(content(0.03))
                            .px(px(10.))
                            .flex()
                            .items_center()
                            .font_family("Menlo")
                            .child(self.url.clone()),
                    ),
            );

        // GitHub repositories browser (from `gh` CLI)
        if self.repos_loading || !self.repos.is_empty() || self.repos_hint.is_some() {
            let mut list = div()
                .id("clone-github-repos")
                .role(Role::List)
                .aria_label("GitHub repositories")
                .max_h(px(176.))
                .overflow_y_scroll()
                .rounded_md()
                .border_1()
                .border_color(content(0.1))
                .p_1()
                .flex()
                .flex_col();
            if self.repos_loading {
                list = list.child(
                    div()
                        .px_2()
                        .py(px(8.))
                        .text_size(px(12.))
                        .text_color(content(0.45))
                        .child("Loading GitHub repositories…"),
                );
            } else if let Some(hint) = &self.repos_hint {
                list = list.child(
                    div()
                        .px_2()
                        .py(px(8.))
                        .text_size(px(12.))
                        .line_height(px(16.))
                        .text_color(content(0.45))
                        .child(hint.clone()),
                );
            } else if matching_repos.is_empty() {
                list = list.child(
                    div()
                        .px_2()
                        .py(px(8.))
                        .text_size(px(12.))
                        .text_color(content(0.45))
                        .child("No matching GitHub repositories"),
                );
            } else {
                list = list.children(matching_repos.iter().enumerate().map(|(ix, repo)| {
                    let selected = active_clone_url.is_some_and(|url| {
                        monocode_core::git::clone::same_remote(url, &repo.https_url)
                    });
                    self.render_repo_row(ix, repo, selected, cx)
                }));
            }
            view = view.child(list);
        }

        // Destination parent + folder name
        view = view.child(
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child(
                    div()
                        .text_size(px(11.))
                        .text_color(content(0.55))
                        .child("Destination"),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .h_8()
                                .min_w_0()
                                .flex_1()
                                .rounded_md()
                                .border_1()
                                .border_color(content(0.08))
                                .bg(content(0.02))
                                .px(px(10.))
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .child(icon("folder", 13.).text_color(content(0.45)))
                                .child(
                                    div()
                                        .min_w_0()
                                        .flex_1()
                                        .truncate()
                                        .font_family("Menlo")
                                        .text_size(px(11.))
                                        .text_color(content(0.75))
                                        .child(pretty_path(&self.parent_dir)),
                                ),
                        )
                        .child(
                            secondary_button(
                                "clone-choose-parent",
                                "Change destination folder",
                                false,
                                self.cloning,
                            )
                            .child("Change…")
                            .on_click(cx.listener(|this, _, _, cx| this.choose_parent(cx))),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(
                            div()
                                .text_size(px(11.))
                                .text_color(content(0.5))
                                .w(px(76.))
                                .flex_shrink_0()
                                .child("Folder name"),
                        )
                        .child(
                            div()
                                .h_8()
                                .min_w_0()
                                .flex_1()
                                .rounded_md()
                                .border_1()
                                .border_color(content(0.1))
                                .bg(content(0.03))
                                .px(px(10.))
                                .flex()
                                .items_center()
                                .font_family("Menlo")
                                .child(self.folder.clone()),
                        ),
                )
                .child(
                    div()
                        .truncate()
                        .font_family("Menlo")
                        .text_size(px(11.))
                        .text_color(content(0.45))
                        .child(pretty_path(&preview_path)),
                ),
        );

        // Collapsible advanced options
        view = view.child(
            div()
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .id("clone-toggle-options")
                        .role(Role::Button)
                        .aria_label("Toggle clone options")
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .text_size(px(11.))
                        .text_color(content(0.55))
                        .hover(|s| s.text_color(content(0.9)))
                        .child(icon(
                            if self.show_options {
                                "chevron-down"
                            } else {
                                "chevron-right"
                            },
                            12.,
                        ))
                        .child("Options (branch, shallow clone, submodules)")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.show_options = !this.show_options;
                            cx.notify();
                        })),
                )
                .when(self.show_options, |d| {
                    d.child(
                        div()
                            .rounded_md()
                            .border_1()
                            .border_color(content(0.08))
                            .bg(content(0.02))
                            .p(px(10.))
                            .flex()
                            .flex_col()
                            .gap_2()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .child(
                                        div()
                                            .text_size(px(11.))
                                            .text_color(content(0.55))
                                            .w(px(64.))
                                            .flex_shrink_0()
                                            .child("Branch"),
                                    )
                                    .child(
                                        div()
                                            .h_7()
                                            .min_w_0()
                                            .flex_1()
                                            .rounded_md()
                                            .border_1()
                                            .border_color(content(0.1))
                                            .bg(content(0.03))
                                            .px_2()
                                            .flex()
                                            .items_center()
                                            .font_family("Menlo")
                                            .child(self.branch.clone()),
                                    ),
                            )
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap_2()
                                    .child(
                                        secondary_button(
                                            "clone-toggle-shallow",
                                            "Shallow clone",
                                            false,
                                            self.cloning,
                                        )
                                        .when(self.shallow, |b| b.bg(content(0.12)))
                                        .child(if self.shallow {
                                            "✓ Shallow (--depth 1)"
                                        } else {
                                            "Shallow (--depth 1)"
                                        })
                                        .on_click(
                                            cx.listener(|this, _, _, cx| {
                                                if !this.cloning {
                                                    this.shallow = !this.shallow;
                                                    cx.notify();
                                                }
                                            }),
                                        ),
                                    )
                                    .child(
                                        secondary_button(
                                            "clone-toggle-submodules",
                                            "Include submodules",
                                            false,
                                            self.cloning,
                                        )
                                        .when(self.submodules, |b| b.bg(content(0.12)))
                                        .child(if self.submodules {
                                            "✓ Submodules"
                                        } else {
                                            "Submodules"
                                        })
                                        .on_click(
                                            cx.listener(|this, _, _, cx| {
                                                if !this.cloning {
                                                    this.submodules = !this.submodules;
                                                    cx.notify();
                                                }
                                            }),
                                        ),
                                    ),
                            ),
                    )
                }),
        );

        // Destination status note or clone progress bar
        if let Some(progress) = &self.progress {
            let pct = progress.percent.unwrap_or(15).clamp(5, 100) as f32 / 100.;
            view = view.child(
                div()
                    .rounded_md()
                    .border_1()
                    .border_color(content(0.1))
                    .bg(content(0.03))
                    .p(px(10.))
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .text_size(px(12.))
                            .child(progress.phase.clone())
                            .when_some(progress.percent, |d, p| {
                                d.child(
                                    div()
                                        .font_family("Menlo")
                                        .text_size(px(11.))
                                        .text_color(content(0.6))
                                        .child(format!("{p}%")),
                                )
                            }),
                    )
                    .child(
                        div()
                            .h(px(4.))
                            .w_full()
                            .rounded_full()
                            .bg(content(0.1))
                            .overflow_hidden()
                            .child(div().h_full().w(gpui::relative(pct)).bg(content(0.85))),
                    )
                    .child(
                        div()
                            .truncate()
                            .font_family("Menlo")
                            .text_size(px(11.))
                            .text_color(content(0.45))
                            .child(progress.detail.clone()),
                    ),
            );
        } else if existing_same {
            view = view.child(
                div()
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(content(0.65))
                    .child("This repository is already cloned at that location. Open the existing folder instead."),
            );
        } else if let Some(reason) = conflict_reason {
            view = view.child(
                div()
                    .id("clone-project-conflict")
                    .role(Role::Alert)
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(rgb(0xf87171))
                    .child(reason),
            );
        }

        if !self.error.is_empty() {
            view = view.child(
                div()
                    .id("clone-project-error")
                    .role(Role::Alert)
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(rgb(0xf87171))
                    .child(self.error.clone()),
            );
        }

        let primary_label = if self.cloning {
            "Cloning…"
        } else if existing_same {
            "Open existing"
        } else {
            "Clone"
        };

        view.child(
            div()
                .flex()
                .justify_end()
                .gap_2()
                .child(
                    crate::modal::ghost_button("cancel-clone-project", "Cancel")
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| this.cancel_or_close(cx))),
                )
                .child(
                    crate::modal::disabled(
                        crate::modal::primary_button("submit-clone-project", primary_label),
                        !can_submit,
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.submit(cx))),
                ),
        )
    }
}

impl Shell {
    pub(super) fn open_clone_project(
        &mut self,
        prefill: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let restore = self
            .clone_project_picker
            .as_ref()
            .and_then(|o| o.restore.clone())
            .or_else(|| window.focused(cx));
        self.close_menu(cx);
        self.close_preview(cx);
        let configured_parent = self.workspace.preferences.default_clone_dir.clone();
        let existing_projects = self.workspace.projects.clone();
        let picker =
            cx.new(|cx| CloneProjectPicker::new(prefill, configured_parent, existing_projects, cx));
        let events = cx.subscribe_in(&picker, window, |this, _, event: &Picked, window, cx| {
            this.close_clone_project(window, cx);
            match event {
                Picked::Open {
                    path,
                    remember_parent,
                } => {
                    if let Some(parent) = remember_parent
                        && this.workspace.preferences.default_clone_dir.as_deref()
                            != Some(parent.as_str())
                    {
                        this.workspace.preferences.default_clone_dir = Some(parent.clone());
                        this.apply_preferences(cx);
                        this.persist(cx);
                    }
                    this.workspace.add_project(path);
                    this.select_project(path.clone(), window, cx);
                }
                Picked::Cancel => {}
            }
            this.invalidate_chrome(cx);
            cx.notify();
        });
        window.focus(&picker.focus_handle(cx), cx);
        self.clone_project_picker = Some(Open {
            picker,
            restore,
            _events: events,
        });
        cx.notify();
    }

    pub(super) fn dismiss_clone_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(open) = self.clone_project_picker.as_ref()
            && open.picker.read(cx).cloning
        {
            let picker = open.picker.clone();
            picker.update(cx, |picker, cx| picker.cancel_or_close(cx));
            return;
        }
        self.close_clone_project(window, cx);
    }

    pub(super) fn close_clone_project(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(open) = self.clone_project_picker.take() {
            if let Some(restore) = open.restore {
                window.focus(&restore, cx);
            } else {
                self.focus_active(window, cx);
            }
        }
        cx.notify();
    }

    pub(super) fn clone_project_modal(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let open = self.clone_project_picker.as_ref()?;
        let cloning = open.picker.read(cx).cloning;
        let viewport = window.viewport_size();
        let width = 500f32.min(viewport.width.as_f32() - 24.);
        let anchor = Anchor::Point(gpui::point(
            px((viewport.width.as_f32() - width) / 2.),
            px((viewport.height.as_f32() * 0.14).max(16.)),
        ));
        let weak = cx.weak_entity();
        Some(
            div()
                .absolute()
                .size_full()
                .child(crate::modal::scrim("clone-project-scrim"))
                .child(
                    popover("clone-project-modal", anchor)
                        .modal_surface(self.workspace.boxy_layout())
                        .width(width)
                        .max_height(viewport.height.as_f32() * 0.76)
                        .gap(0.)
                        .padding(0.)
                        .priority(80)
                        .on_dismiss(move |window, cx| {
                            if !cloning {
                                let _ = weak
                                    .update(cx, |this, cx| this.close_clone_project(window, cx));
                            }
                        })
                        .child(open.picker.clone()),
                )
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[gpui::test]
    fn escape_closes_clone_modal_without_switching_projects(cx: &mut gpui::TestAppContext) {
        let (window, _, _) = crate::shell::tests::window(cx);
        let previous = window
            .update(cx, |shell, window, cx| {
                let previous = shell.workspace.project.clone();
                shell.open_clone_project(None, window, cx);
                assert!(shell.clone_project_picker.is_some());
                previous
            })
            .unwrap();
        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        assert!(visual.debug_bounds("clone-project-picker").is_some());
        visual.simulate_keystrokes("escape");
        visual.run_until_parked();
        window
            .update(visual, |shell, _, _| {
                assert!(shell.clone_project_picker.is_none());
                assert_eq!(shell.workspace.project, previous);
            })
            .unwrap();
    }

    #[gpui::test]
    fn pasting_git_url_into_project_picker_opens_prefilled_clone_modal(
        cx: &mut gpui::TestAppContext,
    ) {
        cx.update(crate::input::bind);
        let (window, _, _) = crate::shell::tests::window(cx);
        window
            .update(cx, |shell, window, cx| {
                shell.open_menu(
                    MenuTarget::CompactProjectPicker,
                    Anchor::Point(Point::default()),
                    window,
                    cx,
                );
            })
            .unwrap();
        let visual = &mut gpui::VisualTestContext::from_window(window.into(), cx);
        visual.run_until_parked();
        visual.simulate_keystrokes("hardbeat920/monocode");
        visual.run_until_parked();
        assert!(
            visual
                .debug_bounds("project-picker-clone-suggestion")
                .is_some()
        );
        visual.simulate_keystrokes("enter");
        visual.run_until_parked();
        window
            .update(visual, |shell, _, cx| {
                let open = shell
                    .clone_project_picker
                    .as_ref()
                    .expect("clone modal opened");
                let picker = open.picker.read(cx);
                assert_eq!(picker.url.read(cx).content, "hardbeat920/monocode");
                assert_eq!(picker.folder.read(cx).content, "monocode");
            })
            .unwrap();
    }
}
