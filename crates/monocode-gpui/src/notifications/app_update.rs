//! Installed-update card and bundled What's new content. The app updater itself
//! is a separate backend concern; a successful installer records the marker.
use crate::{
    markdown::{self, MarkdownRow, Tone},
    markdown_model,
    theme::*,
};
use gpui::{Context, EventEmitter, FontWeight, Render, Role, Window, div, img, prelude::*, px};
use monocode_core::store::Store;
use std::time::Instant;
const MARKER: &str = "monocode.installedUpdate";

/// Show the marker once, after the expected version is actually running. The
/// settings abstraction has no delete operation, so an empty value is cleared.
pub(crate) fn consume_installed_update(store: &Store) -> Result<Option<String>, String> {
    let Some(raw) = store.setting(MARKER)? else {
        return Ok(None);
    };
    if raw.is_empty() {
        return Ok(None);
    }
    let parsed = serde_json::from_str::<serde_json::Value>(&raw).ok();
    let version = parsed
        .as_ref()
        .and_then(|v| v["version"].as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    // A cancelled/failed installer must never claim that the app was updated.
    if version.as_deref() != Some(super::updater::version()) {
        return Ok(None);
    }
    store.save_setting(MARKER, "")?;
    Ok(version)
}
pub(crate) enum AppUpdateEvent {
    Open(String),
    Dismiss,
}
pub(crate) struct InstalledUpdateNotice {
    version: Option<String>,
}
impl EventEmitter<AppUpdateEvent> for InstalledUpdateNotice {}
impl InstalledUpdateNotice {
    pub(crate) fn new(version: Option<String>) -> Self {
        Self { version }
    }
    pub(crate) fn set_version(&mut self, version: Option<String>, cx: &mut Context<Self>) {
        if self.version != version {
            self.version = version;
            cx.notify();
        }
    }
    pub(crate) fn is_visible(&self) -> bool {
        self.version.is_some()
    }
}
impl Render for InstalledUpdateNotice {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(version) = self.version.clone() else {
            return div().into_any_element();
        };
        let label = format!("Updated to {version}");
        div()
            .id("installed-update-notice")
            .role(Role::Status)
            .relative()
            .overflow_hidden()
            .rounded(px(8.))
            .bg(content(0.12))
            .child(
                div()
                    .id("open-installed-update")
                    .role(Role::Button)
                    .aria_label(label.clone())
                    .cursor_pointer()
                    .flex()
                    .w_full()
                    .items_start()
                    .gap(px(8.))
                    .rounded(px(8.))
                    .p(px(8.))
                    .pr(px(32.))
                    .hover(|s| {
                        let mut accent = accent_color();
                        accent.a = 0.1;
                        s.bg(accent)
                    })
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(AppUpdateEvent::Open(version.clone()))
                    }))
                    .child(
                        div()
                            .mt(px(2.))
                            .size(px(18.))
                            .flex_shrink_0()
                            .flex()
                            .items_center()
                            .justify_center()
                            .child(img("monocode.png").size(px(16.))),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .child(
                                div()
                                    .text_size(px(12.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .child(label),
                            )
                            .child(
                                div()
                                    .mt(px(2.))
                                    .text_size(px(11.))
                                    .text_color(content(0.5))
                                    .child("What's new"),
                            ),
                    ),
            )
            .child(
                div()
                    .id("dismiss-installed-update")
                    .role(Role::Button)
                    .aria_label("Dismiss update notification")
                    .debug_selector(|| "dismiss-installed-update".into())
                    // The X sits over the clickable card; keep its click from opening What's new.
                    .block_mouse_except_scroll()
                    .absolute()
                    .right(px(4.))
                    .top(px(4.))
                    .size(px(24.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_color(content(0.45))
                    .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(AppUpdateEvent::Dismiss)))
                    .child(icon("x", 14.)),
            )
            .into_any_element()
    }
}
const EMBEDDED_FORK_DEV_NOTES: &str = include_str!(concat!(env!("OUT_DIR"), "/fork_dev_notes.md"));
const EMBEDDED_FORK_RELEASE_NOTES: &str =
    include_str!(concat!(env!("OUT_DIR"), "/fork_release_notes.md"));

struct ReleaseNotes {
    date: Option<String>,
    markdown: String,
    curated: bool,
}

fn embedded_release_date() -> Option<String> {
    option_env!("MONOCODE_NATIVE_RELEASE_DATE")
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(format_date)
}

fn is_packaging_footer_heading(line: &str) -> bool {
    let trimmed = line.trim_start();
    let Some(rest) = trimmed
        .strip_prefix("### ")
        .or_else(|| trimmed.strip_prefix("## "))
    else {
        return false;
    };
    let lower = rest.trim().to_ascii_lowercase();
    lower.starts_with("install") || lower.starts_with("checksum")
}

/// Strips GitHub Release download/checksum boilerplate and the redundant top
/// banner so the in-app What's new dialog focuses on actual changes.
pub(crate) fn clean_fork_release_notes(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut kept = Vec::new();
    let mut skipping_footer = false;
    let mut in_fence = false;
    for line in trimmed.lines() {
        let line_trimmed = line.trim_start();
        if line_trimmed.starts_with("```") || line_trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        } else if !in_fence && (line_trimmed.starts_with("## ") || line_trimmed.starts_with("### "))
        {
            skipping_footer = is_packaging_footer_heading(line_trimmed);
        }
        if !skipping_footer {
            kept.push(line);
        }
    }
    let body = kept.join("\n");
    let body = body.trim();
    if body.is_empty() {
        return trimmed.to_owned();
    }
    // Drop the redundant single-line "Fork release of **Monocode Native..."
    // intro when followed by actual sections or bullets; the dialog chrome
    // already displays the version and date.
    if let Some((first_line, rest)) = body.split_once('\n') {
        let first = first_line.trim();
        let rest = rest.trim();
        if first.starts_with("Fork release of ") && !rest.is_empty() {
            return rest.to_owned();
        }
    }
    body.to_owned()
}

fn compose_fork_notes(dev_notes: &str, release_notes: &str) -> String {
    let dev = dev_notes.trim();
    let release = release_notes.trim();
    match (dev.is_empty(), release.is_empty()) {
        (true, true) => String::new(),
        (false, true) => dev.to_owned(),
        (true, false) => release.to_owned(),
        (false, false) => format!("{dev}\n\n{release}"),
    }
}

fn changelog_section(version: &str) -> Option<ReleaseNotes> {
    let version = version.trim();
    if version.is_empty() || version == "Unreleased" {
        return None;
    }
    let source = include_str!("../../../../CHANGELOG.md");
    let heading = format!("## [{version}]");
    let mut found = false;
    let mut date = None;
    let mut body = Vec::new();
    for line in source.lines() {
        if !found {
            let Some(suffix) = line.strip_prefix(&heading) else {
                continue;
            };
            if suffix.is_empty() {
                found = true;
            } else if let Some(iso) = suffix.strip_prefix(" - ")
                && iso.len() == 10
                && iso.bytes().enumerate().all(|(i, b)| {
                    if i == 4 || i == 7 {
                        b == b'-'
                    } else {
                        b.is_ascii_digit()
                    }
                })
            {
                date = Some(format_date(iso));
                found = true;
            }
        } else if line.starts_with("## ") {
            break;
        } else {
            body.push(line);
        }
    }
    found.then(|| ReleaseNotes {
        date,
        markdown: body.join("\n").trim().to_owned(),
        curated: true,
    })
}

fn release_notes(version: &str) -> Option<ReleaseNotes> {
    let version = version.trim();
    let fork = monocode_core::app_update::parse_fork_version(version);
    if version == super::updater::version() {
        if let Some(embedded) = option_env!("MONOCODE_NATIVE_RELEASE_NOTES")
            .map(str::trim)
            .filter(|body| !body.is_empty())
        {
            let cleaned = if fork.is_some() {
                clean_fork_release_notes(embedded)
            } else {
                embedded.to_owned()
            };
            let markdown = if fork.as_ref().is_some_and(|f| f.dev) {
                compose_fork_notes(EMBEDDED_FORK_DEV_NOTES, &cleaned)
            } else {
                cleaned
            };
            return Some(ReleaseNotes {
                date: embedded_release_date(),
                markdown,
                curated: true,
            });
        }
        if let Some(fork) = &fork {
            let dev = if fork.dev {
                EMBEDDED_FORK_DEV_NOTES
            } else {
                ""
            };
            let markdown = compose_fork_notes(dev, EMBEDDED_FORK_RELEASE_NOTES);
            if !markdown.is_empty() {
                return Some(ReleaseNotes {
                    date: embedded_release_date(),
                    markdown,
                    curated: false,
                });
            }
        }
    }
    if let Some(exact) = changelog_section(version) {
        return Some(exact);
    }
    // Never fall back to upstream's base CHANGELOG.md section for fork builds:
    // fork releases track their own changes on the fork's GitHub Releases and
    // local git history, not the upstream base release.
    if fork.is_some() {
        return None;
    }
    let base = version.split('-').next().unwrap_or(version);
    if base != version {
        return changelog_section(base);
    }
    None
}
fn format_date(iso: &str) -> String {
    let months = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let month = iso[5..7]
        .parse::<usize>()
        .ok()
        .and_then(|n| n.checked_sub(1))
        .and_then(|n| months.get(n));
    match month {
        Some(month) => format!(
            "{} {month} {}",
            iso[8..10].parse::<u32>().unwrap_or(0),
            &iso[..4]
        ),
        None => iso.into(),
    }
}
pub(crate) enum WhatsNewEvent {
    Close,
}
pub(crate) struct WhatsNew {
    version: String,
    date: Option<String>,
    rows: Vec<MarkdownRow>,
    curated: bool,
    loading: bool,
}
impl EventEmitter<WhatsNewEvent> for WhatsNew {}
impl WhatsNew {
    pub(crate) fn needs_remote_notes(&self) -> bool {
        !self.curated && monocode_core::app_update::parse_fork_version(&self.version).is_some()
    }

    pub(crate) fn set_loading(&mut self, loading: bool, cx: &mut Context<Self>) {
        if self.loading != loading {
            self.loading = loading;
            cx.notify();
        }
    }

    pub(crate) fn set_release_notes(
        &mut self,
        body: &str,
        date: Option<&str>,
        cx: &mut Context<Self>,
    ) {
        let fork = monocode_core::app_update::parse_fork_version(&self.version);
        let cleaned = if fork.is_some() {
            clean_fork_release_notes(body)
        } else {
            body.trim().to_owned()
        };
        if cleaned.is_empty() {
            self.set_loading(false, cx);
            return;
        }
        let is_current_dev =
            self.version == super::updater::version() && fork.as_ref().is_some_and(|f| f.dev);
        let markdown = if is_current_dev {
            compose_fork_notes(EMBEDDED_FORK_DEV_NOTES, &cleaned)
        } else {
            cleaned
        };
        if let Some(iso) = date.map(str::trim).filter(|d| !d.is_empty())
            && (!is_current_dev || self.date.is_none())
        {
            self.date = Some(format_date(iso));
        }
        self.rows = markdown_model::parse_full(&markdown)
            .blocks
            .iter()
            .flat_map(|b| markdown::rows(&b.block))
            .collect();
        self.curated = true;
        self.loading = false;
        cx.notify();
    }

    pub(crate) fn new(version: String) -> Self {
        let notes = release_notes(&version);
        let date = notes.as_ref().and_then(|n| n.date.clone());
        let curated = notes.as_ref().is_some_and(|n| n.curated);
        let rows = notes
            .map(|notes| {
                markdown_model::parse_full(&notes.markdown)
                    .blocks
                    .iter()
                    .flat_map(|b| markdown::rows(&b.block))
                    .collect()
            })
            .unwrap_or_default();
        Self {
            version,
            date,
            rows,
            curated,
            loading: false,
        }
    }
}

impl Render for WhatsNew {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let description = format!(
            "MonoCode {}{}",
            self.version,
            self.date
                .as_ref()
                .map(|d| format!(" · {d}"))
                .unwrap_or_default()
        );
        let mut body = div()
            .id("whats-new-scroll")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px(px(20.))
            .py(px(16.));
        if self.rows.is_empty() {
            body = body.child(div().text_size(px(13.)).text_color(content(0.6)).child(
                if self.loading {
                    "Loading release notes…"
                } else {
                    "Release notes for this version are not available in this build."
                },
            ));
        }
        for (ix, row) in self.rows.iter().enumerate() {
            body = body.child(div().pt(px(if ix == 0 { 0. } else { row.gap })).child(
                markdown::body(
                    row,
                    format!("whats-new-row-{ix}").into(),
                    Tone::Normal,
                    None,
                    Instant::now(),
                ),
            ));
        }
        div()
            .id("whats-new-dialog")
            .role(Role::Dialog)
            .aria_label("What's new")
            .relative()
            .w(px(512.))
            .max_w_full()
            .h((window.viewport_size().height * 0.72).min(px(640.)))
            .flex()
            .flex_col()
            .overflow_hidden()
            .rounded(px(12.))
            .border_1()
            .border_color(content(0.1))
            .text_color(content(1.))
            .shadow_lg()
            .child(super::surface::backdrop(12.))
            .child(
                div()
                    .relative()
                    .px(px(20.))
                    .py(px(16.))
                    .border_b_1()
                    .border_color(content(0.1))
                    .flex()
                    .items_start()
                    .gap(px(12.))
                    .child(
                        div()
                            .flex_1()
                            .child(
                                div()
                                    .text_size(px(16.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child("What's new"),
                            )
                            .child(
                                div()
                                    .mt(px(4.))
                                    .text_size(px(12.))
                                    .text_color(content(0.6))
                                    .child(description),
                            ),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(
                                div()
                                    .id("open-whats-new-releases")
                                    .role(Role::Button)
                                    .aria_label("View releases on GitHub")
                                    .cursor_pointer()
                                    .flex()
                                    .items_center()
                                    .gap(px(5.))
                                    .rounded(px(6.))
                                    .px(px(8.))
                                    .py(px(4.))
                                    .text_size(px(12.))
                                    .text_color(content(0.65))
                                    .hover(|s| s.bg(content(0.08)).text_color(content(1.)))
                                    .on_click(|_, _, cx| {
                                        cx.open_url(super::updater::releases_url())
                                    })
                                    .child(icon("external-link", 12.))
                                    .child("Releases"),
                            )
                            .child(
                                div()
                                    .id("close-whats-new")
                                    .role(Role::Button)
                                    .aria_label("Close")
                                    .cursor_pointer()
                                    .size(px(24.))
                                    .rounded(px(6.))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .hover(|s| s.bg(content(0.08)))
                                    .on_click(
                                        cx.listener(|_, _, _, cx| cx.emit(WhatsNewEvent::Close)),
                                    )
                                    .child(icon("x", 14.)),
                            ),
                    ),
            )
            .child(body.relative())
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn installed_notice_requires_the_running_version_and_is_consumed_once() {
        let store = Store::open(std::path::Path::new(":memory:")).unwrap();
        store
            .save_setting(MARKER, r#"{"version":"99.0.0-preview.1"}"#)
            .unwrap();
        assert!(consume_installed_update(&store).unwrap().is_none());
        store
            .save_setting(
                MARKER,
                &serde_json::json!({"version": super::super::updater::version()}).to_string(),
            )
            .unwrap();
        assert_eq!(
            consume_installed_update(&store).unwrap().as_deref(),
            Some(super::super::updater::version())
        );
        assert!(consume_installed_update(&store).unwrap().is_none());
    }

    #[test]
    fn fork_version_does_not_fall_back_to_upstream_base_changelog() {
        // Use a fork version distinct from the running binary so we test the
        // fallback path rather than embedded build-time notes.
        let notes = release_notes("0.16.0-fork.9999");
        assert!(
            notes.is_none(),
            "fork versions must never display upstream 0.16.0 CHANGELOG.md notes"
        );
        assert!(release_notes("0.16.0-fork.9999.dev").is_none());
    }

    #[test]
    fn preview_prerelease_still_falls_back_to_base_changelog() {
        let notes =
            release_notes("0.16.0-preview.1").expect("non-fork preview should fall back to 0.16.0");
        assert!(!notes.markdown.is_empty());
    }

    #[test]
    fn clean_fork_release_notes_strips_install_and_checksums_sections() {
        let raw = "\
Fork release of **Monocode Native (GPUI)** (`0.16.0-fork.10`) built from `bubb4rd/monocode@5078197a`.

### What's new since `fork-v0.16.0-9`

- **Windows installer (#38):** adds per-user Windows x64 NSIS installers.
- **ACP inline media rules (#39):** prepends inline media instructions.

### Install

- **macOS (Apple Silicon):** download DMG.

### Checksums (SHA-256)

```
abc123  MonocodeNative_0.16.0-fork.10_aarch64.dmg
```
";
        let cleaned = clean_fork_release_notes(raw);
        assert!(cleaned.starts_with("### What's new since `fork-v0.16.0-9`"));
        assert!(cleaned.contains("Windows installer (#38)"));
        assert!(cleaned.contains("ACP inline media rules (#39)"));
        assert!(!cleaned.contains("### Install"));
        assert!(!cleaned.contains("Checksums"));
        assert!(!cleaned.contains("abc123"));
        assert!(!cleaned.contains("Fork release of"));
    }

    #[test]
    fn compose_fork_notes_combines_dev_and_release_sections() {
        assert_eq!(
            compose_fork_notes(
                "### Unreleased\n\n- commit a",
                "### What's new\n\n- feature b"
            ),
            "### Unreleased\n\n- commit a\n\n### What's new\n\n- feature b"
        );
        assert_eq!(compose_fork_notes("", "### What's new"), "### What's new");
        assert_eq!(compose_fork_notes("### Unreleased", ""), "### Unreleased");
    }
}
