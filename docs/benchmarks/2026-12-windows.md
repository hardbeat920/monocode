# Windows x64 performance snapshot — 2026-12-17

PulseCode-only measurements. No Orca, Paseo, or Emdash comparison was run with
the same methodology on this machine, so this snapshot makes no comparative
claims.

## Environment and build

| Field | Value |
|---|---|
| Captured (local) | 2026-12-17 (UTC timestamps in raw JSON) |
| OS | Microsoft Windows 11 Home Single Language, version 10.0.26300, build 26300, 64-bit |
| CPU | 12th Gen Intel(R) Core(TM) i9-12900H, 14 physical cores / 20 logical processors |
| RAM | 16,869,548,032 bytes (15.7 GiB reported by OS) |
| GPU | Intel(R) Iris(R) Xe Graphics |
| WebView2 | 159.0.4402.55 |
| Node | v22.23.4 |
| PulseCode version | 0.2.5 |
| Benchmark executable | `target/bench/PulseCode.exe` (release build copied beside no external daemon binary, so the app used its in-process daemon) |
| Executable SHA-256 | `9bc6c097c546f46e65271ea9a29b9406e3d72590a651804ecdea578292906a2f` |
| Executable size | 52310016 bytes (52310016.0 MiB) |
| NSIS installer | `PulseCode_0.2.5_x64-setup.exe` |
| Installer size | 17,791,019 bytes (17.0 MiB) |
| Installer SHA-256 | `9157deb78640845f3c90587c1478dcb8fefd0318436f8964a1b061040123900b` |

Build provenance: local release build of commit `7a1afb89` with the Task 4.2
benchmark instrumentation (the `pulsecode:composer-ready` mark and
`PULSECODE_DATA_DIR` session-store profile override) applied. The installer
measured above is the existing v0.2.5 NSIS artifact; the benchmark executable is
the same version plus that instrumentation.

## Methodology

- **Cold start:** three runs, each with fresh temp WebView2 user data and
  session DB. A persistent PowerShell Win32 `EnumWindows` watcher (10 ms poll)
  records the first visible non-empty top-level `PulseCode` window. Playwright
  attaches to WebView2 over CDP and reads the in-page
  `pulsecode:composer-ready` performance mark. `composerUsableMs` =
  `performance.timeOrigin + mark.startTime - processStartEpoch`.
- **Memory / idle CPU:** three runs, each with fresh temp WebView2 profile and
  temp session DB seeded with 8 deterministic sessions (100 user/assistant
  turns each). After composer-ready, the script waits 8 seeded session cards and
  a 5 s settle, verifies no busy cards, then samples the app process tree
  (`PulseCode.exe` and descendants, including `msedgewebview2`) once per
  second for 60 s. Working set and private bytes are summed per process.
  Windows RSS is the working set. Idle CPU is process-tree
  `TotalProcessorTime` delta divided by wall time; one-core and all-core
  percentages use 20 logical cores.
- **p95:** nearest-rank within each 60 s sample series for memory; median and
  p95 across the 3 runs for startup (with n = 3, nearest-rank p95 is the
  maximum run).
- **Isolation:** temp `PULSECODE_DATA_DIR` isolates the session DB/workspace
  snapshot and temp `WEBVIEW2_USER_DATA_FOLDER` isolates the WebView2 profile.
  Other Tauri app-data sidecar files may use the normal OS app-data directory.
  No real user session rows were touched.

## Cold start (3 runs)

| Run | First window (ms) | Composer usable (ms) | Page workspace-ready (ms) | Page composer-ready mark (ms) |
|---:|---:|---:|---:|---:|
| 1 | 58 | 758.1 | 253.1 | 376.2 |
| 2 | 90 | 596.9 | 249.7 | 352.0 |
| 3 | 124 | 610.5 | 249.3 | 358.7 |

| Metric | Median (ms) | p95 (ms) |
|---|---:|---:|
| First visible window | 90 | 124 |
| First usable composer | 610.5 | 758.1 |

## Memory and idle CPU with 8 sessions (3 × 60 s)

| Run | WS min MiB | WS median MiB | WS mean MiB | WS max MiB | WS p95 MiB | Private median MiB | Processes | Idle CPU s | CPU % (1 core) | CPU % (all 20 cores) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 760.6 | 787.6 | 832.2 | 985.0 | 982.1 | 534.6 | 7 | 40.0625 | 67.46% | 3.37% |
| 2 | 699.4 | 786.2 | 785.7 | 995.0 | 986.0 | 519.3 | 7 | 11.9844 | 20.15% | 1.01% |
| 3 | 782.5 | 789.8 | 803.5 | 941.0 | 926.6 | 518.1 | 7 | 77.4063 | 130.37% | 6.52% |

Overall across 3 runs (183 samples that span 178.2 s of measured intervals):

| Metric | Min | Median | Mean | Max | p95 |
|---|---:|---:|---:|---:|---:|
| Working set (MiB) | 699.4 | 787.6 | 807.1 | 995.0 | 969.9 |
| Private bytes (MiB) | 428.8 | 525.8 | 549.2 | 752.5 | 715.3 |

Overall idle CPU: 129.4532 CPU-seconds over
178.2 s = 72.63% of one
core / 3.63% of all 20 logical cores.

### Observations and caveats

- Working set stayed in the **699.4–995.0 MiB** range
  overall (median 787.6 MiB); private memory median was
  525.8 MiB.
- Idle CPU varied significantly between runs (**20.15% to
  130.37% of one core**), and the raw per-second samples are
  included below. The app process tree was not uniformly close to zero CPU
  during the automated run; possible contributors include WebView2 rendering
  work for the 8-session fixture and focus/occlusion throttling. Treat these as
  observed numbers for this run, not a low-idle-CPU guarantee.
- Startup `pulsecode:ui-ready` marks are `null` in the raw JSON because the
  script reads page marks immediately after composer-ready, before the
  180 ms boot-splash fade removes the splash and emits `ui-ready`. The
  headline `firstWindowMs` and `composerUsableMs` are unaffected.
- Host machine was running normal development processes during measurement;
  other local CPU activity can affect startup wall-clock times.
- The memory fixture uses 100 user/assistant turns per session to keep the
  transcript workload deterministic and non-trivial; it is not a guarantee
  that every real 8-session workspace has the same memory profile.

## Raw JSON

### Startup benchmark

```json
{
  "schemaVersion": 1,
  "kind": "pulsecode-startup-benchmark",
  "capturedAt": "2026-12-16T20:25:48.088Z",
  "app": {
    "path": "C:\\Users\\Acer\\Desktop\\monocode\\target\\bench\\PulseCode.exe",
    "sha256": "9bc6c097c546f46e65271ea9a29b9406e3d72590a651804ecdea578292906a2f",
    "sizeBytes": 52310016
  },
  "platform": {
    "platform": "win32",
    "arch": "x64",
    "release": "10.0.26300",
    "cpus": "12th Gen Intel(R) Core(TM) i9-12900H",
    "logicalCpus": 20,
    "totalMemoryBytes": 16869548032,
    "nodeVersion": "v22.23.4",
    "webview2Version": "159.0.4402.55"
  },
  "runs": [
    {
      "run": 1,
      "firstWindowMs": 58,
      "composerUsableMs": 758.1,
      "pageMarks": {
        "pulsecode:ui-ready": null,
        "pulsecode:workspace-ready": 253.09999999403954,
        "pulsecode:composer-ready": 376.20000000298023
      }
    },
    {
      "run": 2,
      "firstWindowMs": 90,
      "composerUsableMs": 596.9,
      "pageMarks": {
        "pulsecode:ui-ready": null,
        "pulsecode:workspace-ready": 249.70000000298023,
        "pulsecode:composer-ready": 352
      }
    },
    {
      "run": 3,
      "firstWindowMs": 124,
      "composerUsableMs": 610.5,
      "pageMarks": {
        "pulsecode:ui-ready": null,
        "pulsecode:workspace-ready": 249.29999999701977,
        "pulsecode:composer-ready": 358.70000000298023
      }
    }
  ],
  "summary": {
    "firstWindowMs": {
      "count": 3,
      "median": 90,
      "p95": 124
    },
    "composerUsableMs": {
      "count": 3,
      "median": 610.5,
      "p95": 758.1
    }
  }
}
```

### Memory benchmark

```json
{
  "schemaVersion": 1,
  "kind": "pulsecode-memory-benchmark",
  "capturedAt": "2026-12-16T20:20:19.194Z",
  "platform": {
    "os": "win32",
    "release": "10.0.26300",
    "version": "Windows 11 Home Single Language",
    "arch": "x64",
    "cpus": 20,
    "cpuModel": "12th Gen Intel(R) Core(TM) i9-12900H",
    "totalMemoryMb": 16088,
    "nodeVersion": "v22.23.4"
  },
  "app": {
    "path": "C:\\Users\\Acer\\Desktop\\monocode\\target\\bench\\PulseCode.exe",
    "sha256": "9bc6c097c546f46e65271ea9a29b9406e3d72590a651804ecdea578292906a2f",
    "sizeBytes": 52310016,
    "sizeMb": 49.9
  },
  "config": {
    "mode": "app",
    "runs": 3,
    "durationMs": 60000,
    "sampleMs": 1000,
    "settleMs": 5000,
    "sessionCount": 8
  },
  "fixture": {
    "sessionCount": 8,
    "projectDir": "fixture-project"
  },
  "runs": [
    {
      "run": 1,
      "samples": [
        {
          "index": 0,
          "tMs": 810,
          "capturedAt": "2026-12-16T20:20:28.176Z",
          "workingSetMb": 898.1,
          "rssMb": 898.1,
          "privateMb": 661.7,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 1,
          "tMs": 1289,
          "capturedAt": "2026-12-16T20:20:28.655Z",
          "workingSetMb": 903.2,
          "rssMb": 903.2,
          "privateMb": 666.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.4219
        },
        {
          "index": 2,
          "tMs": 2283,
          "capturedAt": "2026-12-16T20:20:29.649Z",
          "workingSetMb": 911.7,
          "rssMb": 911.7,
          "privateMb": 675.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7188
        },
        {
          "index": 3,
          "tMs": 3267,
          "capturedAt": "2026-12-16T20:20:30.632Z",
          "workingSetMb": 892.9,
          "rssMb": 892.9,
          "privateMb": 655.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.625
        },
        {
          "index": 4,
          "tMs": 4242,
          "capturedAt": "2026-12-16T20:20:31.608Z",
          "workingSetMb": 901.4,
          "rssMb": 901.4,
          "privateMb": 663.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.7188
        },
        {
          "index": 5,
          "tMs": 5274,
          "capturedAt": "2026-12-16T20:20:32.640Z",
          "workingSetMb": 891.7,
          "rssMb": 891.7,
          "privateMb": 653.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 6,
          "tMs": 6273,
          "capturedAt": "2026-12-16T20:20:33.639Z",
          "workingSetMb": 775.6,
          "rssMb": 775.6,
          "privateMb": 536.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.8438
        },
        {
          "index": 7,
          "tMs": 7225,
          "capturedAt": "2026-12-16T20:20:34.590Z",
          "workingSetMb": 783.5,
          "rssMb": 783.5,
          "privateMb": 544.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 8,
          "tMs": 8281,
          "capturedAt": "2026-12-16T20:20:35.647Z",
          "workingSetMb": 788.7,
          "rssMb": 788.7,
          "privateMb": 549.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.8438
        },
        {
          "index": 9,
          "tMs": 9263,
          "capturedAt": "2026-12-16T20:20:36.629Z",
          "workingSetMb": 773,
          "rssMb": 773,
          "privateMb": 533.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.8594
        },
        {
          "index": 10,
          "tMs": 10264,
          "capturedAt": "2026-12-16T20:20:37.630Z",
          "workingSetMb": 773.1,
          "rssMb": 773.1,
          "privateMb": 533.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 11,
          "tMs": 11247,
          "capturedAt": "2026-12-16T20:20:38.613Z",
          "workingSetMb": 772.7,
          "rssMb": 772.7,
          "privateMb": 532.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.7188
        },
        {
          "index": 12,
          "tMs": 12296,
          "capturedAt": "2026-12-16T20:20:39.662Z",
          "workingSetMb": 772.9,
          "rssMb": 772.9,
          "privateMb": 532.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.8281
        },
        {
          "index": 13,
          "tMs": 13277,
          "capturedAt": "2026-12-16T20:20:40.643Z",
          "workingSetMb": 773.2,
          "rssMb": 773.2,
          "privateMb": 532.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.8125
        },
        {
          "index": 14,
          "tMs": 14262,
          "capturedAt": "2026-12-16T20:20:41.628Z",
          "workingSetMb": 773.4,
          "rssMb": 773.4,
          "privateMb": 533,
          "processCount": 7,
          "cpuSecondsDelta": 0.7031
        },
        {
          "index": 15,
          "tMs": 15245,
          "capturedAt": "2026-12-16T20:20:42.611Z",
          "workingSetMb": 773.4,
          "rssMb": 773.4,
          "privateMb": 533,
          "processCount": 7,
          "cpuSecondsDelta": 0.6563
        },
        {
          "index": 16,
          "tMs": 16267,
          "capturedAt": "2026-12-16T20:20:43.633Z",
          "workingSetMb": 772.1,
          "rssMb": 772.1,
          "privateMb": 531.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.8906
        },
        {
          "index": 17,
          "tMs": 17288,
          "capturedAt": "2026-12-16T20:20:44.653Z",
          "workingSetMb": 760.6,
          "rssMb": 760.6,
          "privateMb": 519.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 18,
          "tMs": 18289,
          "capturedAt": "2026-12-16T20:20:45.655Z",
          "workingSetMb": 761.1,
          "rssMb": 761.1,
          "privateMb": 519.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 19,
          "tMs": 19271,
          "capturedAt": "2026-12-16T20:20:46.637Z",
          "workingSetMb": 761,
          "rssMb": 761,
          "privateMb": 519.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.7656
        },
        {
          "index": 20,
          "tMs": 20268,
          "capturedAt": "2026-12-16T20:20:47.633Z",
          "workingSetMb": 760.9,
          "rssMb": 760.9,
          "privateMb": 519.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.6563
        },
        {
          "index": 21,
          "tMs": 21299,
          "capturedAt": "2026-12-16T20:20:48.665Z",
          "workingSetMb": 760.9,
          "rssMb": 760.9,
          "privateMb": 519.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.8906
        },
        {
          "index": 22,
          "tMs": 22275,
          "capturedAt": "2026-12-16T20:20:49.641Z",
          "workingSetMb": 760.8,
          "rssMb": 760.8,
          "privateMb": 519.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7969
        },
        {
          "index": 23,
          "tMs": 23300,
          "capturedAt": "2026-12-16T20:20:50.665Z",
          "workingSetMb": 760.8,
          "rssMb": 760.8,
          "privateMb": 519.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 24,
          "tMs": 24274,
          "capturedAt": "2026-12-16T20:20:51.639Z",
          "workingSetMb": 770.7,
          "rssMb": 770.7,
          "privateMb": 520.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7969
        },
        {
          "index": 25,
          "tMs": 25284,
          "capturedAt": "2026-12-16T20:20:52.650Z",
          "workingSetMb": 766.1,
          "rssMb": 766.1,
          "privateMb": 514.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.8125
        },
        {
          "index": 26,
          "tMs": 26274,
          "capturedAt": "2026-12-16T20:20:53.640Z",
          "workingSetMb": 766.1,
          "rssMb": 766.1,
          "privateMb": 514.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.8594
        },
        {
          "index": 27,
          "tMs": 27279,
          "capturedAt": "2026-12-16T20:20:54.645Z",
          "workingSetMb": 766.4,
          "rssMb": 766.4,
          "privateMb": 515.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.7031
        },
        {
          "index": 28,
          "tMs": 28264,
          "capturedAt": "2026-12-16T20:20:55.629Z",
          "workingSetMb": 766.4,
          "rssMb": 766.4,
          "privateMb": 515.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.6406
        },
        {
          "index": 29,
          "tMs": 29279,
          "capturedAt": "2026-12-16T20:20:56.645Z",
          "workingSetMb": 766.7,
          "rssMb": 766.7,
          "privateMb": 515.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.875
        },
        {
          "index": 30,
          "tMs": 30266,
          "capturedAt": "2026-12-16T20:20:57.632Z",
          "workingSetMb": 778.5,
          "rssMb": 778.5,
          "privateMb": 526.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.6563
        },
        {
          "index": 31,
          "tMs": 31283,
          "capturedAt": "2026-12-16T20:20:58.649Z",
          "workingSetMb": 778.5,
          "rssMb": 778.5,
          "privateMb": 526.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.9063
        },
        {
          "index": 32,
          "tMs": 32267,
          "capturedAt": "2026-12-16T20:20:59.633Z",
          "workingSetMb": 786,
          "rssMb": 786,
          "privateMb": 533.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.8125
        },
        {
          "index": 33,
          "tMs": 33257,
          "capturedAt": "2026-12-16T20:21:00.623Z",
          "workingSetMb": 783.3,
          "rssMb": 783.3,
          "privateMb": 530.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.8438
        },
        {
          "index": 34,
          "tMs": 34278,
          "capturedAt": "2026-12-16T20:21:01.644Z",
          "workingSetMb": 783.4,
          "rssMb": 783.4,
          "privateMb": 530.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.9531
        },
        {
          "index": 35,
          "tMs": 35279,
          "capturedAt": "2026-12-16T20:21:02.645Z",
          "workingSetMb": 783.7,
          "rssMb": 783.7,
          "privateMb": 530.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 36,
          "tMs": 36280,
          "capturedAt": "2026-12-16T20:21:03.645Z",
          "workingSetMb": 783.9,
          "rssMb": 783.9,
          "privateMb": 530.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.75
        },
        {
          "index": 37,
          "tMs": 37303,
          "capturedAt": "2026-12-16T20:21:04.668Z",
          "workingSetMb": 787.6,
          "rssMb": 787.6,
          "privateMb": 534,
          "processCount": 7,
          "cpuSecondsDelta": 0.7188
        },
        {
          "index": 38,
          "tMs": 38264,
          "capturedAt": "2026-12-16T20:21:05.629Z",
          "workingSetMb": 792.8,
          "rssMb": 792.8,
          "privateMb": 538,
          "processCount": 7,
          "cpuSecondsDelta": 1
        },
        {
          "index": 39,
          "tMs": 39296,
          "capturedAt": "2026-12-16T20:21:06.662Z",
          "workingSetMb": 790.4,
          "rssMb": 790.4,
          "privateMb": 535,
          "processCount": 7,
          "cpuSecondsDelta": 0.9688
        },
        {
          "index": 40,
          "tMs": 40305,
          "capturedAt": "2026-12-16T20:21:07.671Z",
          "workingSetMb": 791.7,
          "rssMb": 791.7,
          "privateMb": 534.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.9063
        },
        {
          "index": 41,
          "tMs": 41274,
          "capturedAt": "2026-12-16T20:21:08.640Z",
          "workingSetMb": 792.3,
          "rssMb": 792.3,
          "privateMb": 534.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 42,
          "tMs": 42265,
          "capturedAt": "2026-12-16T20:21:09.631Z",
          "workingSetMb": 792.3,
          "rssMb": 792.3,
          "privateMb": 534.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.8438
        },
        {
          "index": 43,
          "tMs": 43270,
          "capturedAt": "2026-12-16T20:21:10.635Z",
          "workingSetMb": 794.5,
          "rssMb": 794.5,
          "privateMb": 537,
          "processCount": 7,
          "cpuSecondsDelta": 0.9531
        },
        {
          "index": 44,
          "tMs": 44283,
          "capturedAt": "2026-12-16T20:21:11.648Z",
          "workingSetMb": 794,
          "rssMb": 794,
          "privateMb": 536.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.9531
        },
        {
          "index": 45,
          "tMs": 45291,
          "capturedAt": "2026-12-16T20:21:12.657Z",
          "workingSetMb": 900,
          "rssMb": 900,
          "privateMb": 642.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.4688
        },
        {
          "index": 46,
          "tMs": 46276,
          "capturedAt": "2026-12-16T20:21:13.641Z",
          "workingSetMb": 895.1,
          "rssMb": 895.1,
          "privateMb": 640.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 47,
          "tMs": 47290,
          "capturedAt": "2026-12-16T20:21:14.656Z",
          "workingSetMb": 896,
          "rssMb": 896,
          "privateMb": 641.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.0781
        },
        {
          "index": 48,
          "tMs": 48285,
          "capturedAt": "2026-12-16T20:21:15.651Z",
          "workingSetMb": 915.6,
          "rssMb": 915.6,
          "privateMb": 660.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.3281
        },
        {
          "index": 49,
          "tMs": 49296,
          "capturedAt": "2026-12-16T20:21:16.661Z",
          "workingSetMb": 939.1,
          "rssMb": 939.1,
          "privateMb": 683.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.6094
        },
        {
          "index": 50,
          "tMs": 50296,
          "capturedAt": "2026-12-16T20:21:17.661Z",
          "workingSetMb": 984.5,
          "rssMb": 984.5,
          "privateMb": 730.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.6719
        },
        {
          "index": 51,
          "tMs": 51295,
          "capturedAt": "2026-12-16T20:21:18.661Z",
          "workingSetMb": 985,
          "rssMb": 985,
          "privateMb": 730.6,
          "processCount": 7,
          "cpuSecondsDelta": 1.1875
        },
        {
          "index": 52,
          "tMs": 52313,
          "capturedAt": "2026-12-16T20:21:19.678Z",
          "workingSetMb": 983.2,
          "rssMb": 983.2,
          "privateMb": 728.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 53,
          "tMs": 53266,
          "capturedAt": "2026-12-16T20:21:20.632Z",
          "workingSetMb": 982.1,
          "rssMb": 982.1,
          "privateMb": 727.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 54,
          "tMs": 54314,
          "capturedAt": "2026-12-16T20:21:21.680Z",
          "workingSetMb": 970,
          "rssMb": 970,
          "privateMb": 715.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.1563
        },
        {
          "index": 55,
          "tMs": 55299,
          "capturedAt": "2026-12-16T20:21:22.665Z",
          "workingSetMb": 968.5,
          "rssMb": 968.5,
          "privateMb": 714.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.2031
        },
        {
          "index": 56,
          "tMs": 56287,
          "capturedAt": "2026-12-16T20:21:23.653Z",
          "workingSetMb": 937.9,
          "rssMb": 937.9,
          "privateMb": 678.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.1094
        },
        {
          "index": 57,
          "tMs": 57209,
          "capturedAt": "2026-12-16T20:21:24.574Z",
          "workingSetMb": 943.4,
          "rssMb": 943.4,
          "privateMb": 679,
          "processCount": 7,
          "cpuSecondsDelta": 0.1094
        },
        {
          "index": 58,
          "tMs": 58214,
          "capturedAt": "2026-12-16T20:21:25.580Z",
          "workingSetMb": 943.2,
          "rssMb": 943.2,
          "privateMb": 677.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.1875
        },
        {
          "index": 59,
          "tMs": 59202,
          "capturedAt": "2026-12-16T20:21:26.568Z",
          "workingSetMb": 926.1,
          "rssMb": 926.1,
          "privateMb": 659.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 60,
          "tMs": 60195,
          "capturedAt": "2026-12-16T20:21:27.561Z",
          "workingSetMb": 922.7,
          "rssMb": 922.7,
          "privateMb": 656.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        }
      ],
      "summary": {
        "durationMs": 59385,
        "sampleCount": 61,
        "workingSetMb": {
          "min": 760.6,
          "median": 787.6,
          "mean": 832.2,
          "max": 985,
          "p95": 982.1
        },
        "privateMb": {
          "min": 514.9,
          "median": 534.6,
          "mean": 582.9,
          "max": 730.7,
          "p95": 727.7
        },
        "finalProcessCount": 7,
        "idleCpuSeconds": 40.0625,
        "idleCpuPercentOneCore": 67.46,
        "idleCpuPercentAllCores": 3.37
      }
    },
    {
      "run": 2,
      "samples": [
        {
          "index": 0,
          "tMs": 714,
          "capturedAt": "2026-12-16T20:21:36.614Z",
          "workingSetMb": 986,
          "rssMb": 986,
          "privateMb": 744.4,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 1,
          "tMs": 1266,
          "capturedAt": "2026-12-16T20:21:37.166Z",
          "workingSetMb": 991.5,
          "rssMb": 991.5,
          "privateMb": 749.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.4375
        },
        {
          "index": 2,
          "tMs": 2295,
          "capturedAt": "2026-12-16T20:21:38.195Z",
          "workingSetMb": 995,
          "rssMb": 995,
          "privateMb": 752.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 3,
          "tMs": 3219,
          "capturedAt": "2026-12-16T20:21:39.119Z",
          "workingSetMb": 989.8,
          "rssMb": 989.8,
          "privateMb": 746.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.4844
        },
        {
          "index": 4,
          "tMs": 4278,
          "capturedAt": "2026-12-16T20:21:40.178Z",
          "workingSetMb": 972.1,
          "rssMb": 972.1,
          "privateMb": 728.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.5938
        },
        {
          "index": 5,
          "tMs": 5275,
          "capturedAt": "2026-12-16T20:21:41.175Z",
          "workingSetMb": 945.4,
          "rssMb": 945.4,
          "privateMb": 701.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.7188
        },
        {
          "index": 6,
          "tMs": 6233,
          "capturedAt": "2026-12-16T20:21:42.133Z",
          "workingSetMb": 868,
          "rssMb": 868,
          "privateMb": 623.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.5469
        },
        {
          "index": 7,
          "tMs": 7270,
          "capturedAt": "2026-12-16T20:21:43.170Z",
          "workingSetMb": 825,
          "rssMb": 825,
          "privateMb": 579.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.6875
        },
        {
          "index": 8,
          "tMs": 8270,
          "capturedAt": "2026-12-16T20:21:44.170Z",
          "workingSetMb": 818.3,
          "rssMb": 818.3,
          "privateMb": 573.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 9,
          "tMs": 9280,
          "capturedAt": "2026-12-16T20:21:45.180Z",
          "workingSetMb": 816.9,
          "rssMb": 816.9,
          "privateMb": 571.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.7344
        },
        {
          "index": 10,
          "tMs": 10229,
          "capturedAt": "2026-12-16T20:21:46.129Z",
          "workingSetMb": 816.5,
          "rssMb": 816.5,
          "privateMb": 570.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.6563
        },
        {
          "index": 11,
          "tMs": 11272,
          "capturedAt": "2026-12-16T20:21:47.172Z",
          "workingSetMb": 815.7,
          "rssMb": 815.7,
          "privateMb": 570,
          "processCount": 7,
          "cpuSecondsDelta": 0.8906
        },
        {
          "index": 12,
          "tMs": 12285,
          "capturedAt": "2026-12-16T20:21:48.185Z",
          "workingSetMb": 815.6,
          "rssMb": 815.6,
          "privateMb": 569.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.6875
        },
        {
          "index": 13,
          "tMs": 13277,
          "capturedAt": "2026-12-16T20:21:49.177Z",
          "workingSetMb": 808.1,
          "rssMb": 808.1,
          "privateMb": 561.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 14,
          "tMs": 14322,
          "capturedAt": "2026-12-16T20:21:50.222Z",
          "workingSetMb": 906.2,
          "rssMb": 906.2,
          "privateMb": 659.5,
          "processCount": 7,
          "cpuSecondsDelta": 1.3281
        },
        {
          "index": 15,
          "tMs": 15289,
          "capturedAt": "2026-12-16T20:21:51.189Z",
          "workingSetMb": 905,
          "rssMb": 905,
          "privateMb": 658.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.1406
        },
        {
          "index": 16,
          "tMs": 16310,
          "capturedAt": "2026-12-16T20:21:52.210Z",
          "workingSetMb": 902.6,
          "rssMb": 902.6,
          "privateMb": 656.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 17,
          "tMs": 17293,
          "capturedAt": "2026-12-16T20:21:53.193Z",
          "workingSetMb": 879.2,
          "rssMb": 879.2,
          "privateMb": 632.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 18,
          "tMs": 18196,
          "capturedAt": "2026-12-16T20:21:54.096Z",
          "workingSetMb": 879.2,
          "rssMb": 879.2,
          "privateMb": 632.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 19,
          "tMs": 19218,
          "capturedAt": "2026-12-16T20:21:55.118Z",
          "workingSetMb": 892.4,
          "rssMb": 892.4,
          "privateMb": 636.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.2813
        },
        {
          "index": 20,
          "tMs": 20199,
          "capturedAt": "2026-12-16T20:21:56.098Z",
          "workingSetMb": 892.3,
          "rssMb": 892.3,
          "privateMb": 636.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 21,
          "tMs": 21222,
          "capturedAt": "2026-12-16T20:21:57.122Z",
          "workingSetMb": 888.3,
          "rssMb": 888.3,
          "privateMb": 631.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 22,
          "tMs": 22243,
          "capturedAt": "2026-12-16T20:21:58.143Z",
          "workingSetMb": 854.7,
          "rssMb": 854.7,
          "privateMb": 597.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 23,
          "tMs": 23224,
          "capturedAt": "2026-12-16T20:21:59.124Z",
          "workingSetMb": 854.7,
          "rssMb": 854.7,
          "privateMb": 597.9,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 24,
          "tMs": 24212,
          "capturedAt": "2026-12-16T20:22:00.112Z",
          "workingSetMb": 793.4,
          "rssMb": 793.4,
          "privateMb": 528.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.2188
        },
        {
          "index": 25,
          "tMs": 25194,
          "capturedAt": "2026-12-16T20:22:01.094Z",
          "workingSetMb": 788.8,
          "rssMb": 788.8,
          "privateMb": 522.4,
          "processCount": 7,
          "cpuSecondsDelta": 0.2031
        },
        {
          "index": 26,
          "tMs": 26236,
          "capturedAt": "2026-12-16T20:22:02.136Z",
          "workingSetMb": 786.5,
          "rssMb": 786.5,
          "privateMb": 519.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 27,
          "tMs": 27207,
          "capturedAt": "2026-12-16T20:22:03.107Z",
          "workingSetMb": 786.5,
          "rssMb": 786.5,
          "privateMb": 519.7,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 28,
          "tMs": 28223,
          "capturedAt": "2026-12-16T20:22:04.123Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 519.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.0469
        },
        {
          "index": 29,
          "tMs": 29198,
          "capturedAt": "2026-12-16T20:22:05.098Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 519.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 30,
          "tMs": 30186,
          "capturedAt": "2026-12-16T20:22:06.086Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 519.3,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 31,
          "tMs": 31227,
          "capturedAt": "2026-12-16T20:22:07.127Z",
          "workingSetMb": 703.9,
          "rssMb": 703.9,
          "privateMb": 435.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 32,
          "tMs": 32218,
          "capturedAt": "2026-12-16T20:22:08.118Z",
          "workingSetMb": 703.9,
          "rssMb": 703.9,
          "privateMb": 435.5,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 33,
          "tMs": 33302,
          "capturedAt": "2026-12-16T20:22:09.202Z",
          "workingSetMb": 703.9,
          "rssMb": 703.9,
          "privateMb": 435.5,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 34,
          "tMs": 34175,
          "capturedAt": "2026-12-16T20:22:10.075Z",
          "workingSetMb": 704,
          "rssMb": 704,
          "privateMb": 435.5,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 35,
          "tMs": 35357,
          "capturedAt": "2026-12-16T20:22:11.257Z",
          "workingSetMb": 704.2,
          "rssMb": 704.2,
          "privateMb": 435.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 36,
          "tMs": 36234,
          "capturedAt": "2026-12-16T20:22:12.134Z",
          "workingSetMb": 704.2,
          "rssMb": 704.2,
          "privateMb": 435.6,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 37,
          "tMs": 37240,
          "capturedAt": "2026-12-16T20:22:13.140Z",
          "workingSetMb": 704.2,
          "rssMb": 704.2,
          "privateMb": 435.6,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 38,
          "tMs": 38189,
          "capturedAt": "2026-12-16T20:22:14.089Z",
          "workingSetMb": 704,
          "rssMb": 704,
          "privateMb": 435.3,
          "processCount": 7,
          "cpuSecondsDelta": 0.0469
        },
        {
          "index": 39,
          "tMs": 39239,
          "capturedAt": "2026-12-16T20:22:15.139Z",
          "workingSetMb": 704,
          "rssMb": 704,
          "privateMb": 435.3,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 40,
          "tMs": 40217,
          "capturedAt": "2026-12-16T20:22:16.117Z",
          "workingSetMb": 704,
          "rssMb": 704,
          "privateMb": 435.3,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 41,
          "tMs": 41236,
          "capturedAt": "2026-12-16T20:22:17.136Z",
          "workingSetMb": 704,
          "rssMb": 704,
          "privateMb": 435.3,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 42,
          "tMs": 42243,
          "capturedAt": "2026-12-16T20:22:18.143Z",
          "workingSetMb": 704.2,
          "rssMb": 704.2,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0469
        },
        {
          "index": 43,
          "tMs": 43249,
          "capturedAt": "2026-12-16T20:22:19.149Z",
          "workingSetMb": 704.2,
          "rssMb": 704.2,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 44,
          "tMs": 44225,
          "capturedAt": "2026-12-16T20:22:20.126Z",
          "workingSetMb": 704.4,
          "rssMb": 704.4,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 45,
          "tMs": 45190,
          "capturedAt": "2026-12-16T20:22:21.090Z",
          "workingSetMb": 704.5,
          "rssMb": 704.5,
          "privateMb": 436,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 46,
          "tMs": 46231,
          "capturedAt": "2026-12-16T20:22:22.131Z",
          "workingSetMb": 704.6,
          "rssMb": 704.6,
          "privateMb": 436,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 47,
          "tMs": 47204,
          "capturedAt": "2026-12-16T20:22:23.104Z",
          "workingSetMb": 704.6,
          "rssMb": 704.6,
          "privateMb": 436,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 48,
          "tMs": 48257,
          "capturedAt": "2026-12-16T20:22:24.157Z",
          "workingSetMb": 704.7,
          "rssMb": 704.7,
          "privateMb": 436,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 49,
          "tMs": 49218,
          "capturedAt": "2026-12-16T20:22:25.118Z",
          "workingSetMb": 704.7,
          "rssMb": 704.7,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 50,
          "tMs": 50226,
          "capturedAt": "2026-12-16T20:22:26.126Z",
          "workingSetMb": 704.6,
          "rssMb": 704.6,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 51,
          "tMs": 51236,
          "capturedAt": "2026-12-16T20:22:27.136Z",
          "workingSetMb": 704.6,
          "rssMb": 704.6,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 52,
          "tMs": 52206,
          "capturedAt": "2026-12-16T20:22:28.106Z",
          "workingSetMb": 704.7,
          "rssMb": 704.7,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0313
        },
        {
          "index": 53,
          "tMs": 53171,
          "capturedAt": "2026-12-16T20:22:29.071Z",
          "workingSetMb": 704.7,
          "rssMb": 704.7,
          "privateMb": 435.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 54,
          "tMs": 54222,
          "capturedAt": "2026-12-16T20:22:30.122Z",
          "workingSetMb": 699.9,
          "rssMb": 699.9,
          "privateMb": 430.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.2344
        },
        {
          "index": 55,
          "tMs": 55220,
          "capturedAt": "2026-12-16T20:22:31.121Z",
          "workingSetMb": 699.9,
          "rssMb": 699.9,
          "privateMb": 430.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 56,
          "tMs": 56250,
          "capturedAt": "2026-12-16T20:22:32.150Z",
          "workingSetMb": 700.1,
          "rssMb": 700.1,
          "privateMb": 430.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.0625
        },
        {
          "index": 57,
          "tMs": 57218,
          "capturedAt": "2026-12-16T20:22:33.119Z",
          "workingSetMb": 700.1,
          "rssMb": 700.1,
          "privateMb": 430.2,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 58,
          "tMs": 58219,
          "capturedAt": "2026-12-16T20:22:34.120Z",
          "workingSetMb": 699.4,
          "rssMb": 699.4,
          "privateMb": 429.1,
          "processCount": 7,
          "cpuSecondsDelta": 0.0156
        },
        {
          "index": 59,
          "tMs": 59223,
          "capturedAt": "2026-12-16T20:22:35.123Z",
          "workingSetMb": 699.7,
          "rssMb": 699.7,
          "privateMb": 428.8,
          "processCount": 7,
          "cpuSecondsDelta": 0.0781
        },
        {
          "index": 60,
          "tMs": 60202,
          "capturedAt": "2026-12-16T20:22:36.102Z",
          "workingSetMb": 699.7,
          "rssMb": 699.7,
          "privateMb": 428.8,
          "processCount": 7,
          "cpuSecondsDelta": 0
        }
      ],
      "summary": {
        "durationMs": 59488,
        "sampleCount": 61,
        "workingSetMb": {
          "min": 699.4,
          "median": 786.2,
          "mean": 785.7,
          "max": 995,
          "p95": 986
        },
        "privateMb": {
          "min": 428.8,
          "median": 519.3,
          "mean": 525.6,
          "max": 752.5,
          "p95": 744.4
        },
        "finalProcessCount": 7,
        "idleCpuSeconds": 11.9844,
        "idleCpuPercentOneCore": 20.15,
        "idleCpuPercentAllCores": 1.01
      }
    },
    {
      "run": 3,
      "samples": [
        {
          "index": 0,
          "tMs": 835,
          "capturedAt": "2026-12-16T20:22:45.322Z",
          "workingSetMb": 915.2,
          "rssMb": 915.2,
          "privateMb": 663.1,
          "processCount": 7,
          "cpuSecondsDelta": 0
        },
        {
          "index": 1,
          "tMs": 1286,
          "capturedAt": "2026-12-16T20:22:45.773Z",
          "workingSetMb": 919.3,
          "rssMb": 919.3,
          "privateMb": 666.9,
          "processCount": 7,
          "cpuSecondsDelta": 0.4688
        },
        {
          "index": 2,
          "tMs": 2306,
          "capturedAt": "2026-12-16T20:22:46.793Z",
          "workingSetMb": 926.6,
          "rssMb": 926.6,
          "privateMb": 674.2,
          "processCount": 7,
          "cpuSecondsDelta": 0.6719
        },
        {
          "index": 3,
          "tMs": 3285,
          "capturedAt": "2026-12-16T20:22:47.773Z",
          "workingSetMb": 932.4,
          "rssMb": 932.4,
          "privateMb": 680,
          "processCount": 7,
          "cpuSecondsDelta": 0.7813
        },
        {
          "index": 4,
          "tMs": 4326,
          "capturedAt": "2026-12-16T20:22:48.813Z",
          "workingSetMb": 934.1,
          "rssMb": 934.1,
          "privateMb": 680.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.0625
        },
        {
          "index": 5,
          "tMs": 5310,
          "capturedAt": "2026-12-16T20:22:49.797Z",
          "workingSetMb": 941,
          "rssMb": 941,
          "privateMb": 687.4,
          "processCount": 7,
          "cpuSecondsDelta": 1.4219
        },
        {
          "index": 6,
          "tMs": 6270,
          "capturedAt": "2026-12-16T20:22:50.758Z",
          "workingSetMb": 814.5,
          "rssMb": 814.5,
          "privateMb": 560.4,
          "processCount": 7,
          "cpuSecondsDelta": 1.4375
        },
        {
          "index": 7,
          "tMs": 7253,
          "capturedAt": "2026-12-16T20:22:51.740Z",
          "workingSetMb": 817.2,
          "rssMb": 817.2,
          "privateMb": 562.7,
          "processCount": 7,
          "cpuSecondsDelta": 0.875
        },
        {
          "index": 8,
          "tMs": 8211,
          "capturedAt": "2026-12-16T20:22:52.699Z",
          "workingSetMb": 806.7,
          "rssMb": 806.7,
          "privateMb": 551.4,
          "processCount": 7,
          "cpuSecondsDelta": 1.3594
        },
        {
          "index": 9,
          "tMs": 9237,
          "capturedAt": "2026-12-16T20:22:53.725Z",
          "workingSetMb": 796.2,
          "rssMb": 796.2,
          "privateMb": 540.2,
          "processCount": 7,
          "cpuSecondsDelta": 1.3906
        },
        {
          "index": 10,
          "tMs": 10252,
          "capturedAt": "2026-12-16T20:22:54.739Z",
          "workingSetMb": 795.9,
          "rssMb": 795.9,
          "privateMb": 539.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2031
        },
        {
          "index": 11,
          "tMs": 11251,
          "capturedAt": "2026-12-16T20:22:55.739Z",
          "workingSetMb": 795.9,
          "rssMb": 795.9,
          "privateMb": 539.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2188
        },
        {
          "index": 12,
          "tMs": 12261,
          "capturedAt": "2026-12-16T20:22:56.749Z",
          "workingSetMb": 795.9,
          "rssMb": 795.9,
          "privateMb": 539.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2969
        },
        {
          "index": 13,
          "tMs": 13241,
          "capturedAt": "2026-12-16T20:22:57.729Z",
          "workingSetMb": 796.1,
          "rssMb": 796.1,
          "privateMb": 539.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2188
        },
        {
          "index": 14,
          "tMs": 14260,
          "capturedAt": "2026-12-16T20:22:58.748Z",
          "workingSetMb": 796.1,
          "rssMb": 796.1,
          "privateMb": 539.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.3125
        },
        {
          "index": 15,
          "tMs": 15227,
          "capturedAt": "2026-12-16T20:22:59.715Z",
          "workingSetMb": 796.4,
          "rssMb": 796.4,
          "privateMb": 540.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.4531
        },
        {
          "index": 16,
          "tMs": 16216,
          "capturedAt": "2026-12-16T20:23:00.703Z",
          "workingSetMb": 782.5,
          "rssMb": 782.5,
          "privateMb": 525.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.3594
        },
        {
          "index": 17,
          "tMs": 17237,
          "capturedAt": "2026-12-16T20:23:01.725Z",
          "workingSetMb": 782.6,
          "rssMb": 782.6,
          "privateMb": 525.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.2188
        },
        {
          "index": 18,
          "tMs": 18241,
          "capturedAt": "2026-12-16T20:23:02.728Z",
          "workingSetMb": 782.9,
          "rssMb": 782.9,
          "privateMb": 525.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.4063
        },
        {
          "index": 19,
          "tMs": 19263,
          "capturedAt": "2026-12-16T20:23:03.751Z",
          "workingSetMb": 783,
          "rssMb": 783,
          "privateMb": 525.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.5625
        },
        {
          "index": 20,
          "tMs": 20274,
          "capturedAt": "2026-12-16T20:23:04.762Z",
          "workingSetMb": 783,
          "rssMb": 783,
          "privateMb": 525.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.3438
        },
        {
          "index": 21,
          "tMs": 21275,
          "capturedAt": "2026-12-16T20:23:05.763Z",
          "workingSetMb": 783.5,
          "rssMb": 783.5,
          "privateMb": 525.5,
          "processCount": 7,
          "cpuSecondsDelta": 1.625
        },
        {
          "index": 22,
          "tMs": 22210,
          "capturedAt": "2026-12-16T20:23:06.697Z",
          "workingSetMb": 782.8,
          "rssMb": 782.8,
          "privateMb": 524.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.3594
        },
        {
          "index": 23,
          "tMs": 23258,
          "capturedAt": "2026-12-16T20:23:07.746Z",
          "workingSetMb": 782.8,
          "rssMb": 782.8,
          "privateMb": 524.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.5313
        },
        {
          "index": 24,
          "tMs": 24240,
          "capturedAt": "2026-12-16T20:23:08.728Z",
          "workingSetMb": 792.4,
          "rssMb": 792.4,
          "privateMb": 525.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.4531
        },
        {
          "index": 25,
          "tMs": 25237,
          "capturedAt": "2026-12-16T20:23:09.724Z",
          "workingSetMb": 786,
          "rssMb": 786,
          "privateMb": 518.6,
          "processCount": 7,
          "cpuSecondsDelta": 1.6094
        },
        {
          "index": 26,
          "tMs": 26260,
          "capturedAt": "2026-12-16T20:23:10.747Z",
          "workingSetMb": 785.7,
          "rssMb": 785.7,
          "privateMb": 517.6,
          "processCount": 7,
          "cpuSecondsDelta": 1.2188
        },
        {
          "index": 27,
          "tMs": 27250,
          "capturedAt": "2026-12-16T20:23:11.737Z",
          "workingSetMb": 785.8,
          "rssMb": 785.8,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.4375
        },
        {
          "index": 28,
          "tMs": 28256,
          "capturedAt": "2026-12-16T20:23:12.743Z",
          "workingSetMb": 785.8,
          "rssMb": 785.8,
          "privateMb": 517.6,
          "processCount": 7,
          "cpuSecondsDelta": 1.375
        },
        {
          "index": 29,
          "tMs": 29195,
          "capturedAt": "2026-12-16T20:23:13.682Z",
          "workingSetMb": 786.1,
          "rssMb": 786.1,
          "privateMb": 517.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.1875
        },
        {
          "index": 30,
          "tMs": 30253,
          "capturedAt": "2026-12-16T20:23:14.740Z",
          "workingSetMb": 786,
          "rssMb": 786,
          "privateMb": 517.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.3594
        },
        {
          "index": 31,
          "tMs": 31247,
          "capturedAt": "2026-12-16T20:23:15.735Z",
          "workingSetMb": 786.1,
          "rssMb": 786.1,
          "privateMb": 517.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2969
        },
        {
          "index": 32,
          "tMs": 32246,
          "capturedAt": "2026-12-16T20:23:16.733Z",
          "workingSetMb": 786,
          "rssMb": 786,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.2813
        },
        {
          "index": 33,
          "tMs": 33264,
          "capturedAt": "2026-12-16T20:23:17.752Z",
          "workingSetMb": 786.1,
          "rssMb": 786.1,
          "privateMb": 517.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.3906
        },
        {
          "index": 34,
          "tMs": 34270,
          "capturedAt": "2026-12-16T20:23:18.757Z",
          "workingSetMb": 786.1,
          "rssMb": 786.1,
          "privateMb": 517.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.1875
        },
        {
          "index": 35,
          "tMs": 35316,
          "capturedAt": "2026-12-16T20:23:19.803Z",
          "workingSetMb": 786.1,
          "rssMb": 786.1,
          "privateMb": 517.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.375
        },
        {
          "index": 36,
          "tMs": 36240,
          "capturedAt": "2026-12-16T20:23:20.728Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 518.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.125
        },
        {
          "index": 37,
          "tMs": 37235,
          "capturedAt": "2026-12-16T20:23:21.723Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 518.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.2031
        },
        {
          "index": 38,
          "tMs": 38236,
          "capturedAt": "2026-12-16T20:23:22.724Z",
          "workingSetMb": 786.2,
          "rssMb": 786.2,
          "privateMb": 518.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.2656
        },
        {
          "index": 39,
          "tMs": 39228,
          "capturedAt": "2026-12-16T20:23:23.716Z",
          "workingSetMb": 785.2,
          "rssMb": 785.2,
          "privateMb": 517.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.5156
        },
        {
          "index": 40,
          "tMs": 40257,
          "capturedAt": "2026-12-16T20:23:24.745Z",
          "workingSetMb": 785.3,
          "rssMb": 785.3,
          "privateMb": 517.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.1875
        },
        {
          "index": 41,
          "tMs": 41221,
          "capturedAt": "2026-12-16T20:23:25.709Z",
          "workingSetMb": 785.4,
          "rssMb": 785.4,
          "privateMb": 517.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.2031
        },
        {
          "index": 42,
          "tMs": 42250,
          "capturedAt": "2026-12-16T20:23:26.738Z",
          "workingSetMb": 786.4,
          "rssMb": 786.4,
          "privateMb": 517.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.4844
        },
        {
          "index": 43,
          "tMs": 43254,
          "capturedAt": "2026-12-16T20:23:27.742Z",
          "workingSetMb": 788.1,
          "rssMb": 788.1,
          "privateMb": 517.1,
          "processCount": 7,
          "cpuSecondsDelta": 1.3281
        },
        {
          "index": 44,
          "tMs": 44246,
          "capturedAt": "2026-12-16T20:23:28.734Z",
          "workingSetMb": 789.8,
          "rssMb": 789.8,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.1875
        },
        {
          "index": 45,
          "tMs": 45273,
          "capturedAt": "2026-12-16T20:23:29.762Z",
          "workingSetMb": 789.8,
          "rssMb": 789.8,
          "privateMb": 517.6,
          "processCount": 7,
          "cpuSecondsDelta": 1.3281
        },
        {
          "index": 46,
          "tMs": 46206,
          "capturedAt": "2026-12-16T20:23:30.694Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.0469
        },
        {
          "index": 47,
          "tMs": 47242,
          "capturedAt": "2026-12-16T20:23:31.731Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.2188
        },
        {
          "index": 48,
          "tMs": 48280,
          "capturedAt": "2026-12-16T20:23:32.769Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.3281
        },
        {
          "index": 49,
          "tMs": 49296,
          "capturedAt": "2026-12-16T20:23:33.784Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.4375
        },
        {
          "index": 50,
          "tMs": 50279,
          "capturedAt": "2026-12-16T20:23:34.767Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.7,
          "processCount": 7,
          "cpuSecondsDelta": 1.2344
        },
        {
          "index": 51,
          "tMs": 51266,
          "capturedAt": "2026-12-16T20:23:35.754Z",
          "workingSetMb": 789.9,
          "rssMb": 789.9,
          "privateMb": 517.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.4844
        },
        {
          "index": 52,
          "tMs": 52256,
          "capturedAt": "2026-12-16T20:23:36.744Z",
          "workingSetMb": 790,
          "rssMb": 790,
          "privateMb": 517.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.3125
        },
        {
          "index": 53,
          "tMs": 53231,
          "capturedAt": "2026-12-16T20:23:37.719Z",
          "workingSetMb": 790,
          "rssMb": 790,
          "privateMb": 517.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.3438
        },
        {
          "index": 54,
          "tMs": 54276,
          "capturedAt": "2026-12-16T20:23:38.764Z",
          "workingSetMb": 794,
          "rssMb": 794,
          "privateMb": 521.3,
          "processCount": 7,
          "cpuSecondsDelta": 1.4688
        },
        {
          "index": 55,
          "tMs": 55279,
          "capturedAt": "2026-12-16T20:23:39.767Z",
          "workingSetMb": 794.3,
          "rssMb": 794.3,
          "privateMb": 521.5,
          "processCount": 7,
          "cpuSecondsDelta": 1.2656
        },
        {
          "index": 56,
          "tMs": 56275,
          "capturedAt": "2026-12-16T20:23:40.763Z",
          "workingSetMb": 794.7,
          "rssMb": 794.7,
          "privateMb": 521.8,
          "processCount": 7,
          "cpuSecondsDelta": 1.2813
        },
        {
          "index": 57,
          "tMs": 57252,
          "capturedAt": "2026-12-16T20:23:41.740Z",
          "workingSetMb": 793.5,
          "rssMb": 793.5,
          "privateMb": 520.5,
          "processCount": 7,
          "cpuSecondsDelta": 1.5156
        },
        {
          "index": 58,
          "tMs": 58256,
          "capturedAt": "2026-12-16T20:23:42.744Z",
          "workingSetMb": 788.8,
          "rssMb": 788.8,
          "privateMb": 514.9,
          "processCount": 7,
          "cpuSecondsDelta": 1.2969
        },
        {
          "index": 59,
          "tMs": 59217,
          "capturedAt": "2026-12-16T20:23:43.705Z",
          "workingSetMb": 788.8,
          "rssMb": 788.8,
          "privateMb": 515,
          "processCount": 7,
          "cpuSecondsDelta": 1.3281
        },
        {
          "index": 60,
          "tMs": 60208,
          "capturedAt": "2026-12-16T20:23:44.696Z",
          "workingSetMb": 788.8,
          "rssMb": 788.8,
          "privateMb": 515,
          "processCount": 7,
          "cpuSecondsDelta": 1.2656
        }
      ],
      "summary": {
        "durationMs": 59373,
        "sampleCount": 61,
        "workingSetMb": {
          "min": 782.5,
          "median": 789.8,
          "mean": 803.5,
          "max": 941,
          "p95": 926.6
        },
        "privateMb": {
          "min": 514.9,
          "median": 518.1,
          "mean": 539,
          "max": 687.4,
          "p95": 674.2
        },
        "finalProcessCount": 7,
        "idleCpuSeconds": 77.4063,
        "idleCpuPercentOneCore": 130.37,
        "idleCpuPercentAllCores": 6.52
      }
    }
  ],
  "summary": {
    "durationMs": 178246,
    "sampleCount": 183,
    "workingSetMb": {
      "min": 699.4,
      "median": 787.6,
      "mean": 807.1,
      "max": 995,
      "p95": 969.9
    },
    "privateMb": {
      "min": 428.8,
      "median": 525.8,
      "mean": 549.2,
      "max": 752.5,
      "p95": 715.3
    },
    "finalProcessCount": 7,
    "idleCpuSeconds": 129.4532,
    "idleCpuPercentOneCore": 72.63,
    "idleCpuPercentAllCores": 3.63,
    "runCount": 3
  }
}
```
