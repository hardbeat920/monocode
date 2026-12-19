<h1 align="center">Monocode</h1>

<p align="center">
  <strong>A GUI for your coding agents.</strong>
</p>

<p align="center">
  <img width="1680" height="1050" alt="MonoCode with agent sessions open side by side" src="https://github.com/user-attachments/assets/89e04066-69de-473d-9aab-88b9ca3e3b7b" />
</p>

> [!NOTE]
> **Download [Monocode Native (this fork)](https://github.com/bubb4rd/monocode/releases/latest)** — our Rust + GPUI build from `bubb4rd/monocode`. Read the [preview details](#monocode-native-preview) before installing.

Works with your subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Pi, omp, fx, Hermes Agent, and Devin. If they’re installed and logged in, MonoCode can run them. Tabs are sessions. The composer is the input. MonoCode does not sell tokens.

## Install

Install and sign in to at least one supported agent first. See [provider setup](docs/providers.md) for instructions.

| Platform | Monocode Native (this fork) | Build from source |
| --- | --- | --- |
| macOS, Apple Silicon | `brew install --cask bubb4rd/tap/monocode-native` or [Latest DMG](https://github.com/bubb4rd/monocode/releases/latest) | `npm run native:install` |
| macOS, Intel | [Build from source](#monocode-native-preview) | `npm run native:install` |
| Linux, x86_64 | [Build from source](#monocode-native-preview) | See [Linux setup](docs/install.md) |
| Windows, x86_64 | [Latest NSIS installer](https://github.com/bubb4rd/monocode/releases/latest) *(unsigned; Minisign auto-updates)* | `npm run native:install` |

**macOS (recommended — Homebrew):**

```sh
brew install --cask bubb4rd/tap/monocode-native
```

Or download the latest DMG from [GitHub Releases](https://github.com/bubb4rd/monocode/releases/latest) and drag **Monocode Native** to Applications (Developer ID signed and Apple-notarized).

**Windows (x64 — unsigned NSIS installer for trusted users):**

Download `MonocodeNative_*_x64-setup.exe` from [GitHub Releases](https://github.com/bubb4rd/monocode/releases/latest) (Windows SmartScreen will prompt once on initial download: **More info → Run anyway**). Installs per-user under `%LOCALAPPDATA%\Programs\Monocode Native`, adds `monocode` to User `PATH`, and verifies subsequent in-app updates with Minisign.

Packaged macOS and Windows releases check for signed updates automatically in **Settings → General → About** (or via the `monocode` CLI):

```sh
monocode .                  # open current directory in Monocode Native
monocode version            # print version, install path, and update channel
monocode check-update       # check for a newer release
monocode update --relaunch  # download, verify, install, and relaunch
```

> Looking for the upstream project instead of this fork? Upstream releases live at [hardbeat920/monocode](https://github.com/hardbeat920/monocode/releases).

## Get started

Open a project folder, choose an agent, and send a message. Each tab is a session. Split panes to work with sessions side by side.

- Keep conversations organized by project.
- Use separate Git worktrees for parallel tasks.
- Edit files and review changes in the app.
- Start a message with `/operator` to let an agent open sessions and manage worktrees and notes.

Monos are experimental agents that work across your projects. They keep a memory and can run scheduled tasks you set up with them.

MonoCode is still early. If something breaks, [report a bug](https://github.com/hardbeat920/monocode/issues).

## Guides

- [Provider setup](docs/providers.md)
- [Linux installation](docs/install.md)
- [Agent access with /operator](docs/agent-access.md)
- [Remote sessions, experimental](docs/remote-access.md)

## Build from source

You’ll need Node.js 20+ and a stable Rust toolchain. See [build setup](docs/building.md) for platform dependencies and packaging.

The mobile app is a separate Expo project in [`mobile/`](mobile/README.md). Run it with `cd mobile && npm install && npm start`.

```bash
npm install
npm run tauri dev
```

Small, focused contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Monocode Native preview

The Rust + GPUI app is an experimental preview. React/Tauri remains the
production app.

Download a packaged build from this fork's
[releases page](https://github.com/bubb4rd/monocode/releases). See
[known limitations](docs/native/parity.md) before testing.

You can install it alongside MonoCode, but **the preview uses your existing
MonoCode database and saves changes there**. Back up your data with the app
closed before testing, and avoid editing the same conversations in both apps
at once.

To build or update GPUI from this checkout with Node.js 22+ and Rust (plus Xcode on macOS):

```sh
npm run native:install # pull main, build, install (macOS /Applications or Windows %LOCALAPPDATA%\Programs), and relaunch
npm run native:dev     # launch with a separate development database
npm run native:build   # create an optimized app using installed MonoCode data
```

Type `r` then Enter in the development terminal to rebuild and restart; there is
no hot reload. The release app saves changes to your installed MonoCode data.
See the [native guide](docs/native/README.md) for prerequisites, build output,
checks and preview limitations.

## Contributors

Thanks to everyone who contributes to MonoCode!

[![MonoCode contributors](https://contrib.rocks/image?repo=hardbeat920/monocode)](https://github.com/hardbeat920/monocode/graphs/contributors)

Contributor image by [contrib.rocks](https://contrib.rocks).

## License

[MIT](LICENSE). Provider names and logos are trademarks of their owners. See [NOTICE](NOTICE).
