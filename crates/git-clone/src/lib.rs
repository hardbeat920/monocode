//! Shared Git repository URL parsing, destination resolution, streaming clone
//! execution, and GitHub CLI repository list parsing.
//!
//! Kept free of GPUI and Tauri dependencies so Monocode Native, Tauri, and
//! future remote host integrations can share the exact same rules.
pub mod destination;
pub mod github;
pub mod runner;
pub mod source;

pub use destination::{infer_default_parent, inspect_destination, DestinationState};
pub use github::{filter_repos, parse_gh_repo_list, HostedRepo};
pub use runner::{
    clone_repository, friendly_git_error, parse_progress_line, CloneProgress, CloneRequest,
    CommandConfig,
};
pub use source::{
    looks_like_clone_input, parse_clone_source, same_remote, sanitize_folder_name, CloneSource,
    GitProtocol,
};
