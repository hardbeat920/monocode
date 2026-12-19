//! Opt-in real-provider check that agents embed media they create without
//! being asked. Uses existing CLI authentication; makes paid/subscription requests.
//! Usage: cargo run --example media_smoke -- [claude|codex ...]
use monocode_core::agent::{AccessMode, Settings};
use monocode_core::inline_media::{resolve_markdown_media, MediaSource};
use monocode_core::provider::{self, Event, Kind, Request};
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, Arc};

const CASES: &[(&str, &str, bool)] = &[
    (
        "svg",
        "Create an SVG logo for a fictional coffee shop called Ember and save it as logo.svg.",
        true,
    ),
    (
        "png",
        "Generate a 256x256 PNG of a blue-to-purple gradient named gradient.png using only the Python standard library.",
        true,
    ),
    (
        "walkthrough",
        "Generate 3 tiny 128x128 PNG images (state1.png red, state2.png green, state3.png blue) using only the Python standard library, and show me a visual walkthrough of all 3 states.",
        true,
    ),
    (
        "html",
        "Make a single-file HTML page with a bouncing ball animation, saved as ball.html.",
        true,
    ),
    ("negative", "Write a haiku about autumn to notes.txt.", false),
];

fn main() {
    let mut names: Vec<String> = std::env::args().skip(1).collect();
    if names.is_empty() {
        names = vec!["claude".into(), "codex".into()];
    }
    let root = std::env::temp_dir().join(format!("monocode-media-{}", std::process::id()));
    let mut jobs = Vec::new();
    for name in &names {
        let kind = Kind::parse(name).unwrap_or_else(|| panic!("Unknown provider: {name}"));
        let binary = provider::resolve(kind).expect("CLI not installed");
        for &(label, prompt, expect) in CASES {
            let cwd = root.join(format!("{}-{label}", kind.id()));
            std::fs::create_dir_all(&cwd).unwrap();
            let binary = binary.clone();
            jobs.push(std::thread::spawn(move || {
                let text = run(kind, binary, &cwd, prompt);
                (kind, label, expect, cwd, text)
            }));
        }
    }
    let mut failures = 0;
    for job in jobs {
        let (kind, label, expect, cwd, text) = job.join().unwrap();
        let text = match text {
            Ok(text) => text,
            Err(error) => {
                failures += 1;
                println!("\n=== {} / {label}: ERROR {error}", kind.label());
                continue;
            }
        };
        let embeds = embeds(&text, &cwd);
        let rendered: Vec<_> = embeds.iter().filter(|(_, ok)| *ok).collect();
        let pass = rendered.is_empty() != expect;
        if !pass {
            failures += 1;
        }
        println!(
            "\n=== {} / {label}: {} (expected embed: {expect}, rendering embeds: {})",
            kind.label(),
            if pass { "PASS" } else { "FAIL" },
            rendered.len()
        );
        for (dest, ok) in &embeds {
            println!(
                "  embed {dest} -> {}",
                if *ok { "renders" } else { "would NOT render" }
            );
        }
        println!("--- reply ---\n{}", text.trim());
    }
    println!("\n{failures} failure(s); workspaces in {}", root.display());
}

fn run(kind: Kind, binary: PathBuf, cwd: &Path, prompt: &str) -> Result<String, String> {
    let mut text = String::new();
    let mut message = String::new();
    provider::run(
        Request {
            kind,
            binary,
            cwd: cwd.to_path_buf(),
            prompt: prompt.into(),
            provider_id: None,
            model: std::env::var(format!("MONOCODE_{}_MODEL", kind.id().to_uppercase())).ok(),
            settings: Settings {
                access: AccessMode::FullAccess,
                disable_claude_hooks: true,
                ..Default::default()
            },
        },
        Arc::new(AtomicBool::new(false)),
        |events| {
            for event in events {
                match event {
                    // Keep only the final assistant message, as shown in chat.
                    Event::BeginAssistant => {
                        if !message.trim().is_empty() {
                            text = std::mem::take(&mut message);
                        }
                    }
                    Event::Text(delta) => message.push_str(&delta),
                    _ => {}
                }
            }
            Ok(())
        },
    )?;
    Ok(if message.trim().is_empty() {
        text
    } else {
        message
    })
}

/// Every markdown link/image destination, and whether the transcript would
/// render it as media: an `![image](...)` anywhere, or a `[link](...)` that is
/// alone on its line (links inside prose stay links), to an existing file.
fn embeds(text: &str, cwd: &Path) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let mut rest = trimmed;
        let mut offset = 0;
        while let Some(start) = rest.find("](") {
            let after = &rest[start + 2..];
            let Some(end) = after.find(')') else { break };
            let dest = &after[..end];
            let open = trimmed[..offset + start].rfind('[').unwrap_or(0);
            let image = open > 0 && trimmed.as_bytes()[open - 1] == b'!';
            let alone = open == 0 && offset + start + 2 + end + 1 == trimmed.len();
            let ok = (image || alone)
                && resolve_markdown_media(dest, cwd.to_str()).is_some_and(|media| {
                    match media.source {
                        MediaSource::LocalPath(path) => cwd.join(path).exists(),
                        _ => true,
                    }
                });
            out.push((dest.to_owned(), ok));
            offset += start + 2 + end;
            rest = &after[end..];
        }
    }
    out
}
