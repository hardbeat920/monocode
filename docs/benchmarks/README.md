# PulseCode benchmarks

Reproducible local measurements for PulseCode. Benchmarks are opt-in scripts;
the app sends no telemetry for them.

## Snapshots

- [2026-12-17 Windows x64](2026-12-windows.md) — cold start, 8-session memory,
  idle CPU, and installer size.

## Reproduce

Prerequisites:

- Windows x64 with WebView2 installed.
- Node 22.5+ (`node:sqlite` is used by `bench-memory.mjs --mode app`).
- A built or installed PulseCode release executable.
- No running `PulseCode.exe`. Both scripts fail fast rather than benchmark the
  wrong process, because the Tauri single-instance plugin would focus the
  existing window instead of starting a fresh one.

Use the latest release executable, or a local release build:

```bash
# Cold start: first visible window and first usable composer
node scripts/bench-startup.mjs \
  --app "target/bench/PulseCode.exe" \
  --runs 3 --json --out /tmp/pulsecode-startup.json

# 8 sessions, 60 s idle sampling, app process tree
node scripts/bench-memory.mjs --mode app \
  --app "target/bench/PulseCode.exe" \
  --duration-ms 60000 --sample-ms 1000 --runs 3 \
  --json --out /tmp/pulsecode-memory.json
```

`bench-memory.mjs` keeps its existing browser mode for UI heap/hibernation
checks:

```bash
node scripts/bench-memory.mjs --mode browser --json
```

### Optional flags

- `bench-startup.mjs`: `--app <path>`, `--runs <n>`, `--timeout-ms <ms>`,
  `--json`, `--out <path>`, `--help`.
- `bench-memory.mjs`: `--mode browser|app`, `--app <path>`,
  `--duration-ms <ms>`, `--sample-ms <ms>`, `--runs <n>`, `--json`,
  `--out <path>`, `--help`.

## What is measured

| Metric | Definition |
|---|---|
| `firstWindowMs` | Process launch timestamp to first visible non-empty top-level `PulseCode` window, detected with a Win32 `EnumWindows` watcher polling every 10 ms. |
| `composerUsableMs` | Process launch timestamp to the page `pulsecode:composer-ready` mark (`performance.timeOrigin + entry.startTime`). The mark fires once the boot splash is dismissed and the first `[data-composer] textarea:not([disabled])` is rendered and enabled. |
| `workingSetMb` / `rssMb` | Sum of `WorkingSet64` over the app process tree (root `PulseCode.exe` plus descendants including `msedgewebview2`). On Windows, RSS is the working set. |
| `privateMb` | Sum of `PrivateMemorySize64` over the same process tree. |
| `idleCpuPercentOneCore` | Sum of process-tree `TotalProcessorTime` delta divided by wall time, as a percentage of one logical core. |
| `idleCpuPercentAllCores` | The same CPU delta normalized by `os.cpus().length`. |
| `processCount` | Number of live processes in the measured tree at the sample. |
| Installer size | Size and SHA-256 of the NSIS setup executable, recorded in each snapshot. |

## Isolation and cleanup

- Startup runs use a fresh temp `WEBVIEW2_USER_DATA_FOLDER` and
  `PULSECODE_DATA_DIR` per run.
- App memory runs use a fresh temp `PULSECODE_DATA_DIR`, fresh WebView2
  profile, and 8 deterministic fixture sessions seeded into the temp
  `pulsecode.db`; the real session database is never modified.
- `PULSECODE_DATA_DIR` currently overrides the session store (`pulsecode.db`,
  including preferences and workspace snapshot). Other Tauri app-data sidecar
  files such as daemon locks may still use the normal OS app-data directory.
- Each script terminates the app process tree and removes its temp directories
  in `finally`.
- For clean results, close other running PulseCode windows. Host load from other
  applications can affect wall-clock startup and idle-CPU readings; record it
  in the snapshot notes.

## Publishing a new snapshot

1. Run both commands above three times on the reference machine.
2. Record hardware, OS build, WebView2 version, app version/commit/executable
   SHA-256, and installer size/SHA-256.
3. Add a dated file under `docs/benchmarks/` with methodology, tables, full raw
   JSON, and caveats. Link it from this README.
4. Publish PulseCode-only numbers unless competitors were run with the same
   script, same machine, and recorded versions. Do not estimate missing
   numbers.
