#!/usr/bin/env node
/**
 * Turns a recording from `side-by-side.mjs` into the film's two data scenes:
 * `compositions/run.html` replays each harness's real output lines at their
 * real arrival times, and `compositions/result.html` shows the real elapsed
 * time and files changed. Everything timed is written into the HTML, so the
 * render is deterministic and the Studio can edit it.
 *
 *   node scripts/demo/build-film.mjs --run target/demo/run.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : (args[at + 1] ?? fallback);
};

const ansi = /\u001b\[[0-9;?]*[A-Za-z]/g;
const escape = (text) =>
  text.replace(ansi, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Seconds of the run scene the slowest harness's output is spread over. */
const RUN_WINDOW = 9.5;
const MAX_LINES = 12;

/** Evenly spaced lines, always ending on the harness's last one. */
export const pickLines = (lines, max = MAX_LINES) => {
  if (lines.length <= max) return lines;
  const step = (lines.length - 1) / (max - 1);
  const picked = Array.from({ length: max }, (_, i) => lines[Math.round(i * step)]);
  return [...new Map(picked.map((line) => [line.at + line.text, line])).values()];
};

export const runScene = (run) => {
  const longest = Math.max(...run.harnesses.map((harness) => harness.ms), 1);
  const panes = run.harnesses
    .map((harness, index) => {
      const left = 72 + index * 604;
      const lines = pickLines(
        harness.lines.length ? harness.lines : [{ at: 0, text: "(no output)", stream: "out" }],
      );
      const note =
        lines.length <= 1
          ? `      <div id="run-note-${index}" class="run-note clip" data-start="0.5" data-duration="13.3" data-track-index="${index + 9}">prints one line when it stops</div>\n`
          : "";
      const body = lines
        .map((line, n) => {
          const start = 0.45 + (line.at / longest) * RUN_WINDOW;
          const id = `run-${index}-line-${n}`;
          return `      <div id="${id}" class="run-line clip" data-start="${start.toFixed(2)}" data-duration="${(13.9 - start).toFixed(2)}" data-track-index="${index + 2}">${escape(line.text)}</div>`;
        })
        .join("\n");
      return `    <div id="run-pane-${index}" class="run-pane clip" style="left:${left}px" data-start="0.15" data-duration="13.8" data-track-index="${index + 1}">
      <div id="run-head-${index}" class="run-head"><span class="run-dot" style="background:${harness.color}"></span><span class="run-name">${escape(harness.label)}</span><span class="run-ms">${(harness.ms / 1000).toFixed(1)}s</span></div>
      <div id="run-progress-${index}" class="run-progress"><div class="run-progress-fill" style="background:${harness.color}"></div></div>
${body}${note}
    </div>`;
    })
    .join("\n");

  return `<template>
  <style>
    #root { position: absolute; inset: 0; background: #08090c; font-family: Inter, sans-serif; color: #f4f5f7; }
    #run-title { position: absolute; left: 72px; top: 62px; font-size: 38px; font-weight: 800; letter-spacing: -0.02em; }
    #run-sub { position: absolute; left: 72px; top: 116px; font-family: "JetBrains Mono", monospace; font-size: 28px; color: #8b93a7; }
    .run-pane { position: absolute; top: 190px; width: 560px; height: 810px; border-radius: 16px; border: 1px solid #262a33; background: #0d0f13; padding: 18px 20px; overflow: hidden; }
    .run-head { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid #1c2027; margin-bottom: 14px; }
    .run-dot { width: 16px; height: 16px; border-radius: 8px; display: inline-block; }
    .run-name { font-size: 30px; font-weight: 700; }
    .run-ms { margin-left: auto; font-family: "JetBrains Mono", monospace; font-size: 28px; color: #8b93a7; }
    .run-progress { height: 4px; border-radius: 2px; background: #171a21; overflow: hidden; margin-bottom: 16px; }
    .run-progress-fill { height: 100%; width: 100%; transform-origin: left center; }
    .run-note { position: absolute; left: 20px; bottom: 16px; font-family: "JetBrains Mono", monospace; font-size: 28px; color: #5b6376; }
    .run-line { font-family: "JetBrains Mono", monospace; font-size: 28px; line-height: 34px; color: #c9cfda; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
  </style>
  <div id="root" data-composition-id="run" data-width="1920" data-height="1080">
    <div id="run-title" class="clip" data-start="0.05" data-duration="13.9" data-track-index="1">One prompt. Three CLIs. Three worktrees.</div>
    <div id="run-sub" class="clip" data-start="0.1" data-duration="13.85" data-track-index="1">started together · real output, real timings</div>
${panes}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo(".run-pane", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.32, stagger: 0.08, ease: "power3.out" }, 0.15);
    tl.fromTo(".run-progress-fill", { scaleX: 0 }, { scaleX: 1, duration: 13.4, ease: "none" }, 0.2);
    window.__timelines["run"] = tl;
  </script>
</template>
`;
};

export const resultScene = (run) => {
  const slowest = Math.max(...run.harnesses.map((harness) => harness.ms), 1);
  const identical = run.harnesses.every((harness) => harness.wrote && harness.wrote === run.harnesses[0].wrote);
  const rows = run.harnesses
    .map((harness, index) => {
      const top = 300 + index * 160;
      const width = Math.max(6, Math.round((harness.ms / slowest) * 1000));
      const changed = harness.files.length;
      const exit = harness.exitCode ?? "timeout";
      return `    <div id="res-label-${index}" class="res-label clip" style="top:${top}px" data-start="0.35" data-duration="5.5" data-track-index="2">${escape(harness.label)}</div>
    <div id="res-track-${index}" class="res-track clip" style="top:${top + 10}px" data-start="0.4" data-duration="5.45" data-track-index="2"><div id="res-fill-${index}" class="res-fill" style="width:${width / 10}%;background:${harness.color}"></div></div>
    <div id="res-ms-${index}" class="res-ms clip" style="top:${top + 6}px" data-start="0.6" data-duration="5.25" data-track-index="2">${(harness.ms / 1000).toFixed(1)}s</div>
    <div id="res-files-${index}" class="res-files clip" style="top:${top + 62}px" data-start="0.8" data-duration="5.05" data-track-index="2">${changed} file${changed === 1 ? "" : "s"} changed · exit ${exit}</div>`;
    })
    .join("\n");

  return `<template>
  <style>
    #root { position: absolute; inset: 0; background: #08090c; font-family: Inter, sans-serif; color: #f4f5f7; }
    #res-title { position: absolute; left: 120px; top: 150px; font-size: 56px; font-weight: 900; letter-spacing: -0.03em; }
    #res-note { position: absolute; left: 120px; top: 222px; font-family: "JetBrains Mono", monospace; font-size: 28px; color: #8b93a7; }
    #res-summary { position: absolute; left: 120px; top: 900px; font-size: 34px; font-weight: 700; color: #3ddc84; }
    .res-label { position: absolute; left: 120px; width: 230px; font-size: 32px; font-weight: 700; }
    .res-track { position: absolute; left: 380px; width: 980px; height: 28px; border-radius: 14px; background: #171a21; overflow: hidden; }
    .res-fill { height: 100%; border-radius: 14px; transform-origin: left center; }
    .res-ms { position: absolute; left: 1400px; width: 140px; font-family: "JetBrains Mono", monospace; font-size: 30px; font-weight: 700; }
    .res-files { position: absolute; left: 380px; font-family: "JetBrains Mono", monospace; font-size: 28px; color: #8b93a7; }
  </style>
  <div id="root" data-composition-id="result" data-width="1920" data-height="1080">
    <div id="res-title" class="clip" data-start="0.1" data-duration="5.7" data-track-index="1">Same result. Different tools.</div>
    <div id="res-note" class="clip" data-start="0.15" data-duration="5.65" data-track-index="1">wall time and files changed, from the run above</div>
${rows}
    <div id="res-summary" class="clip" data-start="3.0" data-duration="2.8" data-track-index="3">${identical ? `all three wrote the same line — “${escape(run.harnesses[0].wrote)}”` : "each wrote its own result — see the recording"}</div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo("#res-title", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.3, ease: "power3.out" }, 0.1);
    tl.fromTo(".res-fill", { scaleX: 0 }, { scaleX: 1, duration: 1.6, stagger: 0.16, ease: "power3.out" }, 0.45);
    tl.fromTo(".res-ms", { opacity: 0 }, { opacity: 1, duration: 0.3, stagger: 0.16 }, 0.8);
    tl.fromTo(".res-files", { opacity: 0 }, { opacity: 1, duration: 0.3, stagger: 0.16 }, 1);
    tl.fromTo("#res-summary", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.32, ease: "power3.out" }, 3.0);
    window.__timelines["result"] = tl;
  </script>
</template>
`;
};

const main = () => {
  const runPath = resolve(flag("run", "target/demo/run.json"));
  const out = resolve(flag("out", "demo/compositions"));
  const run = JSON.parse(readFileSync(runPath, "utf8"));
  if (!Array.isArray(run.harnesses) || run.harnesses.length < 2)
    throw new Error("a recording needs at least two harnesses");
  writeFileSync(resolve(out, "run.html"), runScene(run));
  writeFileSync(resolve(out, "result.html"), resultScene(run));
  console.log(`wrote ${out}/run.html and ${out}/result.html from ${runPath}`);
  for (const harness of run.harnesses)
    console.log(`  ${harness.label}: ${harness.lines.length} lines, ${(harness.ms / 1000).toFixed(1)}s, ${harness.files.length} changed, exit ${harness.exitCode}`);
};

if (Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
