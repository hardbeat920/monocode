# Windows install matrix

Status: 2026-12-17. Only what is built and verified here is marked supported.

| Package | Architecture | Silent install | Auto-update | Enterprise deployment | Status |
| --- | --- | --- | --- | --- | --- |
| NSIS installer | x64 | `/S` | Yes, Tauri updater + signed `latest.json` | Intune Win32 app, per-user | Supported |
| Portable ZIP | x64 | None needed (unzip and run) | In-app update installs the NSIS build; the portable folder is not updated in place | Intune Win32 app or file copy | Supported, unsigned |
| winget | x64 | `winget install --id PulseCode.PulseCode -e --silent` | NSIS updater after install | winget/Intune | Manifest ready; submission pending |
| Public CLI (`pulsecode-cli.exe`) | x64 | None (standalone file) | Uses the running desktop daemon | Portable ZIP `bin/`, release asset | Supported; NSIS installer adds `<install dir>\bin` to the per-user PATH |
| MSIX / Microsoft Store | x64 | N/A | Store-managed | Intune Store app | Not planned in this phase |
| ARM64 | arm64 | N/A | N/A | N/A | No-go in the current toolchain |

## Signing

The release path has two independent signatures:

- The Tauri updater signature (`.exe.sig` + `latest.json`) is present and
  verified by the app.
- Authenticode on the NSIS `.exe` is **not** present. Windows SmartScreen may
  show "Unknown publisher" on first run.

Free OSS signing programs (SignPath Foundation, Certum Open Source) require an
OSI-licensed public project, so they do not apply to this closed-source product.
A self-signed certificate is not trusted by SmartScreen and is not shipped.
Azure Trusted Signing or a commercial cloud certificate is the supported route
when the project funds one; until then every package stays unsigned and the
release notes/docs must say so.

## MSIX decision

Not planned. Wrapping the current NSIS install in MSIX would create a second
update channel and a second install identity. A Microsoft Store listing could
let the Store sign the package, but it is a separate distribution path, not a
free signing shortcut for the website installer.

## ARM64 spike

Command:

```powershell
rustup target add aarch64-pc-windows-msvc
cargo check --workspace --target aarch64-pc-windows-msvc
```

Result on 2026-12-15: **failed**. The Rust target installed, but native build
scripts could not find an ARM64 `cl.exe` or `clang`:

```text
error occurred in cc-rs: failed to find tool "clang": program not found
cargo:warning=Compiler family detection failed due to error: ToolNotFound:
failed to find tool "cl.exe": program not found
```

This is a toolchain gap, not an application-code verdict. To retry, install the
Visual Studio C++ ARM64 build tools (MSVC v143 ARM64) and LLVM/clang, then run
the same command. Do not claim ARM64 support until the build and a smoke test
on Windows ARM succeed.

## Verified here

- `winget validate --manifest packaging/winget` -> success. Submission steps:
  `docs/product/winget-submission.md`.
- Portable ZIP built from the 0.2.0 release inputs: 65 files, 35,625,339 bytes.
- The portable archive contains `PulseCode.exe`, `companion-dist/`, the daemon
  executable when present, `bin/pulsecode-cli.exe`, `bin/pulsecode.cmd`,
  `LICENSE`, `NOTICE`, and `README-portable.txt`.
- `pulsecode-cli status` and `pulsecode-cli sessions list` returned live daemon
  JSON; `worktrees list` returned the repository worktree from an isolated
  daemon. MCP initialize/tools-list returned all eight tools.
- The portable ZIP extracts with PowerShell `Expand-Archive`; launching it on
  this machine exits 0 because the installed 0.2.0 app owns the single-instance
  lock. A clean-VM launch and session smoke test is still required before
  advertising the portable build broadly.
- NSIS installer live smoke passed on 2026-12-17 with a 2185-character PATH:
  silent install placed `bin\pulsecode-cli.exe`, added the bin directory once
  without truncating existing PATH entries, a fresh shell resolved
  `pulsecode-cli`, reinstall added no duplicate, and uninstall removed only
  that entry and restored the rest of PATH.
