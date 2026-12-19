# PulseCode MCP server

`pulsecode-cli mcp` exposes a running PulseCode daemon over the Model Context
Protocol on stdio. It is a local client: the daemon lock and bearer token stay
on disk, and the server never opens a network port.

## Prerequisites

- PulseCode desktop is running.
- `pulsecode-cli` is on `PATH`, or use the absolute path to `pulsecode-cli.exe`.
  The portable ZIP also ships `bin\pulsecode.cmd`, which forwards to the binary.
  The Windows NSIS installer adds its `bin` directory to your user `PATH`;
  open a new terminal after installing or updating before using
  `pulsecode-cli`.
- The agent client can launch a stdio command.

## Tools

| Tool | Daemon method | Purpose |
| --- | --- | --- |
| `pulsecode_status` | `system.health` | Daemon health and version |
| `pulsecode_sessions_list` | `sessions.list` | Sessions with IDs and busy state |
| `pulsecode_sessions_send` | `conversation.send` | Send a follow-up to an idle session |
| `pulsecode_worktrees_list` | `worktrees.list` | List Git working copies |
| `pulsecode_worktrees_create` | `worktrees.create` | Create a named worktree |
| `pulsecode_approvals_list` | `pulses.list` | Pulse tasks, including blocked approvals |
| `pulsecode_approvals_respond` | `pulses.respond` | Answer one approval with allow/deny |
| `pulsecode_preview_open` | `preview.open` | Open the embedded App Preview |

The server announces protocol version `2024-11-05` and writes one JSON-RPC
object per line to stdout. Send diagnostics to stderr only.

## Claude Code

```bash
claude mcp add pulsecode -- pulsecode-cli mcp
```

Or in a project `.mcp.json`:

```json
{
  "mcpServers": {
    "pulsecode": {
      "command": "pulsecode-cli",
      "args": ["mcp"]
    }
  }
}
```

## Codex

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.pulsecode]
command = "pulsecode-cli"
args = ["mcp"]
```

## Generic MCP client

```json
{
  "mcpServers": {
    "pulsecode": {
      "command": "C:\\path\\to\\pulsecode-cli.exe",
      "args": ["mcp"]
    }
  }
}
```

The first tool call fails cleanly with `No live PulseCode daemon found` when the
desktop app is closed. Start PulseCode and retry; do not start a second daemon
on a different data directory unless you pass `--data-dir` to the CLI.

## Examples

```text
pulsecode_sessions_list {}
pulsecode_sessions_send {"sessionId":"abc","text":"Run the focused tests"}
pulsecode_worktrees_list {"cwd":"C:\\repo"}
pulsecode_approvals_list {}
pulsecode_approvals_respond {"taskId":"pulse_1","requestId":"7","decision":"allow"}
```

`pulsecode-cli` is a thin client. It does not launch a model, edit files, or read
credentials; those stay in the running desktop app and the agent CLI processes.
