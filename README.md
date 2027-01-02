<h1 align="center">Monocode</h1>

<p align="center">
  <strong>A team of coding agents in every project.</strong>
</p>

<p align="center">
  <img width="1680" alt="Monocode v2: a project's group chat with a team of coding agents, its channels on the left and the team on the right" src="docs/monocode-v2.png" />
</p>

<p align="center">
  <strong><a href="https://github.com/hardbeat920/monocode/releases">Download the v2 beta</a></strong>
  · <a href="https://usemono.dev">usemono.dev</a>
  · <a href="https://usemono.dev/changelog">What's new</a>
  · <a href="#the-original-app-v1">Original app (v1)</a>
</p>

**Monocode v2 is in beta.** It's a native macOS app where Claude Code, Codex and Antigravity work as one team, in the same thread as you. Mention a teammate by name, or just write and whoever fits best replies, takes on work in the background and keeps you posted.

It runs the agent CLIs already on your computer, with the subscriptions you're signed in to. Monocode doesn't sell tokens.

> [!NOTE]
> v2 is a new app, rebuilt from the ground up in Rust and GPUI. Its source isn't public. The code in this repository is the [original app (v1)](#the-original-app-v1), which is still available for macOS, Linux and Windows.

## Install v2

You need a Mac with Apple silicon, running macOS 13 or later, and at least one of these agents installed and signed in:

| Agent | Provider | Install |
| --- | --- | --- |
| Claude Code | Anthropic | `curl -fsSL https://claude.ai/install.sh \| bash` |
| Codex | OpenAI | `npm install -g @openai/codex` |
| Antigravity (`agy` 1.5.22 or newer) | Google | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` |

1. Download the disk image from the newest 2.0.0 beta on the [releases page](https://github.com/hardbeat920/monocode/releases), or get it from [usemono.dev](https://usemono.dev).
2. Open it and drag Monocode to Applications. After that, the app offers updates itself.
3. Open Monocode, turn on the agents you want to use, choose a project folder and say what you need.

**Already have the original app?** The two keep separate data, so you can use both. Their names differ only in capitals, which macOS usually treats as the same, so rename the original in Applications, for example to `MonoCode v1`, before you drag v2 in. Otherwise Finder offers to replace it.

## What's in v2

- **One long conversation per project.** It picks up where you left off, with searchable history.
- **A team in the background.** Teammates run tasks in parallel, each on the account and model you choose.
- **Channels.** Separate threads for separate work, in the same checkout or a Git worktree of their own. With two or more teammates, each one is a group chat where they all answer you themselves.
- **Prototypes.** Have several teammates design variations, compare them side by side, then ask for changes or have one built.
- **Documents and artifacts.** Plans, reviews, charts, diagrams and interactive pages open inside the app.
- **Remote computers.** Work on projects on a Linux x86_64 server or another Apple silicon Mac over SSH.
- **Voice calls.** Talk to your coworker and hand over work out loud. Needs a Codex login.
- **Reminders.** Ask your coworker to come back to something once or on a schedule, while Monocode is open.
- **Git, files and terminal.** Review and commit changes, open pull requests with the GitHub CLI, edit files and run commands.
- **Skills.** Use the `SKILL.md` folders you already have, for one message, a teammate or a whole project.

Found a problem? [Report a v2 bug](https://github.com/hardbeat920/monocode/issues/new?template=bug_report_v2.yml) or [suggest a feature](https://github.com/hardbeat920/monocode/issues/new?template=feature_request_v2.yml).

---

## The original app (v1)

Everything from here down is about MonoCode v1, the app whose source is in this repository. It still works as it is, though feature work has moved to v2.

MonoCode v1 is a GUI for your coding agents, where tabs are sessions. It works with your subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Pi, omp, fx, Hermes Agent and Devin.

### Install v1

Install and sign in to at least one supported agent first. See [provider setup](docs/providers.md) for instructions.

| Platform | Download |
| --- | --- |
| macOS, Apple silicon | [MonoCode.dmg](https://dl.usemono.dev/MonoCode.dmg) |
| macOS, Intel | [MonoCode_x64.dmg](https://dl.usemono.dev/MonoCode_x64.dmg) |
| Linux, x86_64 | [.deb, .rpm or AppImage](https://github.com/hardbeat920/monocode/releases/tag/v0.16.0) |
| Windows, x86_64 | [Installer](https://github.com/hardbeat920/monocode/releases/download/v0.16.0/MonoCode_0.16.0_x64-setup.exe) |

On macOS, open the DMG and drag MonoCode to Applications. On Windows, run the installer. See [Linux setup](docs/install.md) for dependencies and package instructions.

### Get started with v1

Open a project folder, choose an agent and send a message. Each tab is a session. Split panes to work with sessions side by side.

- Keep conversations organized by project.
- Use separate Git worktrees for parallel tasks.
- Edit files and review changes in the app.
- Start a message with `/operator` to let an agent open sessions and manage worktrees and notes.

Monos are experimental agents that work across your projects. They keep a memory and can run scheduled tasks you set up with them.

If something breaks, [report a v1 bug](https://github.com/hardbeat920/monocode/issues/new?template=bug_report.yml).

### v1 guides

- [Provider setup](docs/providers.md)
- [Linux installation](docs/install.md)
- [Agent access with /operator](docs/agent-access.md)
- [Remote sessions, experimental](docs/remote-access.md)

### Build v1 from source

You'll need Node.js 20+ and a stable Rust toolchain. See [build setup](docs/building.md) for platform dependencies and packaging.

```bash
npm install
npm run tauri dev
```

The mobile app is a separate Expo project in [`mobile/`](mobile/README.md). Run it with `cd mobile && npm install && npm start`.

Small, focused contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Contributors

Thanks to everyone who contributes to MonoCode!

[![MonoCode contributors](https://contrib.rocks/image?repo=hardbeat920/monocode)](https://github.com/hardbeat920/monocode/graphs/contributors)

Contributor image by [contrib.rocks](https://contrib.rocks).

## License

The source in this repository, which is the original app and its native preview, is under the [MIT license](LICENSE). Monocode v2 isn't part of this repository or covered by that license.

Provider names and logos are trademarks of their owners. See [NOTICE](NOTICE).
