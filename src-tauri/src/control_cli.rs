//! The desktop executable also provides a small, JSON-only control client.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::{json, Value};

const USAGE: &str = r#"PulseCode local control — supervise this orchestration run from the lead agent.

Usage: {exe} control ACTION [--json JSON | --input FILE|-] [--request-id ID]

Actions, with the JSON object each one takes:
  list      {}
            The run, every task with its status and latest result, and the
            harness/model IDs you may assign.
  delegate  {"title":"Short title","harness":"<id from list>",
             "model":"<id from list>","prompt":"Self-contained instructions",
             "files":["src/feature"],"dependsOn":["<taskId>"]}
            Queue a worker and return its taskId. "model" is optional and
            defaults to the first model list allows for that harness.
            "files" is the write scope: project-relative paths, where a
            directory covers its descendants and ["."] reserves the whole
            checkout. "dependsOn" holds taskIds that must be reviewed first.
  get       {"taskId":"..."}
            One task, including its latest result.
  wait      {"timeoutSeconds":20}
            Block until a task changes state, or until the timeout (0-25).
            Returns at once when paused, stopped, or nothing is running or queued.
  respond   {"taskId":"...","requestId":7,"decision":"allow"|"deny"}
            Answer an approval an agent is blocked on. Agents never prompt the
            user; list, get and wait report the prompt as that task's
            "needsInput", and it stays stopped until you decide.
  answer    {"taskId":"...","requestId":9,"answers":{"<questionId>":["<optionId>"]}}
            Answer a question an agent asked, or pass "skip":true instead of
            "answers". The question and its options come from needsInput.
  steer     {"taskId":"...","text":"..."}
            Redirect an agent that is still running, without discarding the
            work it has already done. Use this the moment you see it going
            the wrong way; message only lands once it has stopped.
  message   {"taskId":"...","text":"..."}
            Send a stopped worker another turn within its existing scope; it
            keeps its session, checkout and history.
  retry     {"taskId":"...","text":"...","files":["src/feature"]}
            Retry a stopped worker with corrected project-relative write
            scopes. Use this only when the additional files are required.
  cancel    {"taskId":"..."}
            Cancel a task, whether it is running or still queued.
  review    {"taskId":"..."}
            Accept a completed task's result.
  finish    {}
            End the run, once every task is accepted or cancelled.

Usual loop: list -> delegate ... -> wait or get -> steer an agent that drifts,
unblock one with respond or answer -> inspect the changes yourself -> message
for corrections -> review each task -> finish.

When paused, list, get and wait still return the reason and recovery steps.
Do not keep polling or retry mutations. Explain the pause and ask the user to
click Resume in PulseCode. Resume continues interrupted workers in their
retained checkouts. A policy-blocked worker remains stopped until message,
retry or cancel explicitly resolves it.

Output is one JSON line: {"ok":true,"result":...} or {"ok":false,"error":"..."}.
The exit code is 0 only when "ok" is true.

Input must be a JSON object; unknown fields are rejected rather than ignored.
--json takes it inline, --input FILE reads a file, --input - reads stdin.

Every call carries a request ID, and the run applies each ID at most once. A
failed response reports the ID it used whenever the outcome is unknown — a
timeout, say. Retry that exact call with --request-id ID; retrying a delegate
under a fresh ID instead would queue a second worker.

Tasks run inside the PulseCode app, not in this process. Exiting this CLI, or a
failure here, never cancels a task that was already accepted.

PulseCode sets PULSECODE_CONTROL_ENDPOINT and PULSECODE_CONTROL_TOKEN for the lead
agent's process only. They are already in your environment; never print them.
"#;

const ACTIONS: [&str; 12] = [
    "list", "delegate", "get", "steer", "message", "retry", "cancel", "wait", "review", "finish",
    "respond", "answer",
];
const APP_ACTIONS: [&str; 49] = [
    "models.list",
    "sessions.list",
    "sessions.read",
    "sessions.send",
    "sessions.draft",
    "sessions.start",
    "sessions.stop",
    "sessions.archive",
    "sessions.delete",
    "worktrees.list",
    "worktrees.create",
    "worktrees.leasePort",
    "preview.open",
    "preview.snapshot",
    "folders.list",
    "folders.move",
    "notes.list",
    "notes.read",
    "notes.write",
    "artifacts.list",
    "artifacts.read",
    "artifacts.write",
    "reminders.list",
    "reminders.set",
    "reminders.clear",
    "soul.read",
    "soul.update",
    "memory.read",
    "memory.search",
    "memory.add",
    "memory.replace",
    "memory.remove",
    "habits.list",
    "habits.add",
    "habits.update",
    "habits.run",
    "habits.remove",
    "chat.card",
    "pulses.spawn",
    "pulses.list",
    "pulses.get",
    "pulses.gate",
    "pulses.ask",
    "pulses.reply",
    "pulses.inbox",
    "pulses.steer",
    "pulses.stop",
    "pulses.respond",
    "pulses.answer",
];
const APP_USAGE: &str = r#"PulseCode app access — reminders work in any saved chat; /operator enables the rest.

Usage: {exe} app ACTION [--json JSON | --input FILE|-] [--request-id ID]

A Pulse works on several projects: add "project":"<path or name>" to the
sessions.*, worktrees.* and folders.* actions to choose which one. It may be
left out when the Pulse has a single project.

Actions:
  models.list    {}  Available providers, models, settings and permission modes.
  sessions.list  {}  Project sessions with IDs, busy status, hasDraft and archived.
  sessions.read  {"sessionId":"...","before":"<turnId>","limit":3,"maxChars":1200}
                  Read up to 3 recent user/assistant exchanges. Tools and
                  reasoning are omitted. Omit before for the newest page;
                  pass nextBefore from a result for older exchanges. maxChars
                  caps each message (200-6000, default 1200).
  sessions.send  {"sessionId":"...","prompt":"...","notifyOnComplete":true}
                  Submit a follow-up to an idle session in this project.
                  A busy session is rejected. Reuse --request-id on retries.
                  Optional notifyOnComplete:true asks for a completion report
                  in the calling Pulse's chat. It waits until that Pulse is idle.
  sessions.draft {"sessionId":"...","prompt":"..."}
                  Save an unsent draft in an idle project session. Existing
                  drafts are preserved; send or remove one in PulseCode first.
                  Reuse --request-id on retries.
  sessions.start {"prompt":"...","harness":"codex","model":"codex:...",
                  "effort":"high","reveal":false,
                  "workspaceMode":"current","worktreeCwd":"<path>","draft":false,
                  "placement":"right",
                  "besideSessionId":"<visible session ID>"}
                  Start a session with the prompt. It waits in the sidebar,
                  under the calling session, until the user opens it. Set
                  reveal:true or placement right or down only when the user
                  asks to see it open; a split puts it beside a visible
                  session pane. A split defaults to the
                  calling session; besideSessionId chooses another visible
                  session in this project, including one just created. Set
                  draft:true to save the prompt unsent; no agent turn runs.
                  Otherwise the turn is submitted.
                  Submitted sessions notify the calling Pulse by default when
                  this turn completes, fails or is cancelled. The Pulse reviews
                  it and reports back once idle. Set notifyOnComplete:false
                  when the user asks not to receive a report. Drafts do not
                  notify; notifyOnComplete:true cannot be combined with draft:true.
                  Sessions monitored during the same Pulse turn form one group:
                  their results arrive together after every session stops.
                  The Pulse reviews the whole group and gives one combined report.
                  Rejected launches or follow-ups return a CLI error without
                  a later completion report. When a Pulse successfully stops,
                  archives or deletes a monitored session, its pending report
                  for that session is dismissed; acknowledge the action in
                  the current reply. Other sessions' reports are kept.
                  Returns after creation/acceptance, not agent completion;
                  use its ID with folders.move immediately. Optional model,
                  effort, modelSettings, permission mode and workspace choice
                  use composer values. Set worktreeCwd to a path from
                  worktrees.list to choose a specific existing checkout, or
                  workspaceMode:"worktree" and optional worktreeBase to make
                  a new worktree with an automatic branch name. Omit
                  runtimeMode to inherit this
                  session's permission mode; set it to override. Run
                  models.list for allowed IDs. cwd is your project; no attachments.
  sessions.stop {"sessionId":"..."}
                  Stop a session's current turn and pause its queued messages.
                  The conversation and checkout are kept. Idle sessions are
                  unchanged. Reuse --request-id on retries.
  sessions.archive {"sessionId":"..."}
                  Stop the session if running, save its conversation, and
                  archive it. It can be restored from PulseCode's archive.
                  Open files, terminals and worktrees are kept.
                  Reuse --request-id on retries.
  sessions.delete {"sessionId":"..."}
                  Stop the session if running and permanently delete its
                  saved conversation. Open files, terminals and worktrees
                  are kept. Reuse --request-id on retries.
                  stop, archive and delete cannot target the calling session,
                  Pulse chats, habit runs or orchestration workers. Sessions
                  must belong to the chosen project.
  worktrees.list {}  Working copies in this project, with paths and branches.
  worktrees.create {"branch":"feature/name","base":"HEAD","existing":false}
                  Create a worktree on a named new branch from base (a branch
                  or ref). Set existing:true and omit base to use an existing
                  local branch. Pass the returned path as sessions.start's
                  worktreeCwd to start there.
  folders.list   {}  Folders in your current project.
  folders.move   {"sessionId":"...","folderId":"..."}
                  Or use "newFolderName":"Research" to create a folder.
  notes.list     {"limit":30,"offset":0}  Titles and short previews only.
  notes.read     {"id":"..."}  Full body of one note.
  notes.write    {"title":"Plan","body":"Markdown","tags":["work"]}
                  Create a note linked to this session and project. Omit title
                  to derive it from the body. Use {"id":"...","body":"..."}
                  to edit an existing note; title and tags are also optional.
                  Omitted fields stay unchanged. Reuse --request-id on retries.
  artifacts.list {"limit":30,"offset":0}  Pulse or habit only. Saved artifact titles.
  artifacts.read {"id":"..."}  Full content of one artifact.
  artifacts.write {"kind":"document","title":"PR review",
                   "summary":"Merge queue and blockers",
                   "body":"<complete Markdown>"}
                  Save a document and attach its card below your chat reply.
                  Artifacts are separate from Notes. Currently only kind "document"
                  (Markdown) is supported. Reply briefly; do not
                  repeat the document body in chat. Returns metadata only.
                  To revise, pass {"id":"...","body":"<updated Markdown>"};
                  omitted title stays unchanged. Reuse --request-id on retries.
  reminders.list   {}
                  Every reminder the user has, with the session it belongs to:
                  {sessionId,title,cwd,harness,dueAt,firedAt}.
  reminders.set    {"dueAt":"2026-12-14T18:00:00+05:30","sessionId":"<optional>"}
                  One-time reminder on the calling session. dueAt is ISO-8601
                  with an offset and must be in the future. Replaces an
                  existing reminder there. For recurring schedules, tell the
                  user to create an Automation instead.
  reminders.clear  {"sessionId":"...","expectedDueAt":1234567890000}
                  Remove one reminder. expectedDueAt is optional and avoids
                  clearing one the user rescheduled after you listed it.
                  Another session's reminder shows the user a confirmation
                  dialog; a decline is an error and nothing is removed.
  soul.read      {}  Pulse's own conversation only. Current SOUL.md text and hash.
  soul.update    {"text":"<complete Markdown>","expectedHash":"<hash from soul.read>"}
                  Update your standing instructions only when the user asks.
                  Preserve the other instructions. If the file changed since
                  soul.read, read it again and reapply the requested changes.
                  Habit runs and other sessions cannot change a Pulse's soul.
  memory.read    {"topic":"releases"}  Pulse only. Without topic:
                  MEMORY.md, how much of it loads, and the topic names.
  memory.search  {"query":"release tags","since":"7d"}
                  Entries across MEMORY.md, topic notes and the archive that
                  share words with query, best first. since is a date or a
                  span (24h, 7d, 2w) and keeps dated entries from then on.
  memory.add     {"fact":"...","topic":"releases","until":"2026-11-01"}
                  Add one dated entry to MEMORY.md, or to a topic file when
                  topic is set. until is optional, for facts that expire.
                  Oldest entries move to the archive when MEMORY.md is full.
  memory.replace {"find":"text of the old entry","fact":"...","topic":"..."}
                  Strike the one entry containing find through and add fact.
  memory.remove  {"find":"text of the entry","topic":"..."}
                  Delete the one entry containing find, for a wrong entry.
  habits.list    {}  Pulse only. Your habits: what each does, when it runs
                  next, and how its last run went.
  habits.add     {"name":"Morning CI check","instructions":"...",
                  "schedule":{"kind":"weekdays","time":"09:00"}}
                  Add only after the user agreed to it in this chat. kind is
                  hourly (with "minute"), daily, weekdays or weekly (with
                  "dayOfWeek", 0 = Sunday); time is local 24-hour HH:MM.
                  Each run is a hidden session that posts to this chat only
                  when it has something worth saying.
  habits.update  {"id":"...","name":"...","instructions":"...",
                  "schedule":{...},"enabled":false}  Change or pause one.
  habits.run     {"id":"..."}  Run one within a minute, to try it out.
  habits.remove  {"id":"..."}
  chat.card      Pulse or habit only. Post a card to the Pulse's chat:
                  {"type":"pr","repo":"owner/repo","number":123,"note":"..."}
                  {"type":"session","sessionId":"...","note":"..."}
                  {"type":"choices","options":["First choice","Second choice"]}
                  {"type":"habit","name":"...","instructions":"...",
                   "schedule":{"kind":"daily","time":"09:00"}}
                  choices accepts 1–4 options. A habit card is a suggestion;
                  the user must start it before it is scheduled.
  worktrees.leasePort {"worktreeCwd":"...","repoRoot":"...","count":10}
                  Reserve a collision-free localhost port range for a worktree
                  (injected as PULSECODE_PORT and PORT).
  preview.open   {"url":"http://localhost:4100","worktreeCwd":"...","reveal":true}
                  Open or focus the embedded desktop App Preview pane (defaults
                  to the active worktree's leased dev port when url is omitted).
  preview.snapshot {"previewId":"...","url":"...","selector":"...","returnBase64":false}
                  Capture a HiDPI PNG screenshot of an open preview (or crop
                  to CSS selector) for visual verification. Returns {path,width,height}.
  pulses.spawn   {"role":"frontend","title":"UI","cwd":".","prompt":"...",
                  "harness":"claude","workspaceMode":"worktree",
                  "budget":{"maxTurns":24,"timeoutSecs":900,"maxTokens":500000}}
                  Spawn an autonomous child Pulse in PulseCode's daemon (survives
                  GUI closes; supports isolated git worktree + port lease).
  pulses.list    {"parentId":"...","status":"working|idle|blocked","includeCompleted":false}
  pulses.get     {"pulseId":"..."}
  pulses.gate    {"pulseIds":["..."],"mode":"all"|"any","timeoutSeconds":20,"wakeOnBlocked":true}
                  Wait until child Pulses settle or hit a blocked approval/loop.
  pulses.ask     {"toPulseId":"...","question":"...","awaitReply":false,"timeoutSeconds":20}
  pulses.reply   {"messageId":"...","answer":"..."}
  pulses.inbox   {"pulseId":"...","unreadOnly":true,"markRead":false}
  pulses.steer   {"pulseId":"...","text":"..."}
  pulses.stop    {"pulseId":"..."}
  pulses.respond {"pulseId":"...","requestId":"...","decision":"allow"|"session"|"deny"}
  pulses.answer  {"pulseId":"...","requestId":"...","answers":[["option"]]}

The output is one JSON line: {"ok":true,"result":...} or {"ok":false,"error":"..."}.
Use --input - to pass JSON on stdin. Never print PulseCode credentials.
Keep the same --request-id when retrying a call after an uncertain result.
"#;

/// Quote for the shell the lead agent actually runs commands in, and only when
/// the path needs it. The path is absolute, so a leading slash means a POSIX
/// shell — where a backslash escapes rather than separates, and so is never
/// safe bare.
fn quoted(value: &str) -> String {
    if !value.starts_with('/') {
        return if value.contains([' ', '\t', '"']) {
            format!("\"{}\"", value.replace('"', ""))
        } else {
            value.into()
        };
    }
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._/-:".contains(c))
    {
        value.into()
    } else {
        format!("'{}'", value.replace('\'', r"'\''"))
    }
}

pub fn help() -> String {
    let exe = std::env::current_exe()
        .map(|path| quoted(&path.to_string_lossy()))
        .unwrap_or_else(|_| "PulseCode".into());
    USAGE.replace("{exe}", &exe)
}

pub fn app_help() -> String {
    let exe = std::env::current_exe()
        .map(|path| quoted(&path.to_string_lossy()))
        .unwrap_or_else(|_| "PulseCode".into());
    APP_USAGE.replace("{exe}", &exe)
}

enum Parsed {
    Help,
    Call(String, Value, String),
}

pub fn run(args: Vec<String>) -> i32 {
    run_mode(args, false)
}

pub fn run_app(args: Vec<String>) -> i32 {
    run_mode(args, true)
}

fn run_mode(args: Vec<String>, app_mode: bool) -> i32 {
    let parsed = match parse_args_for(&args, app_mode) {
        Ok(parsed) => parsed,
        Err(error) => {
            println!("{}", json!({"ok": false, "error": error}));
            return 1;
        }
    };
    let (action, input, request_id) = match parsed {
        Parsed::Help => {
            println!("{}", if app_mode { app_help() } else { help() });
            return 0;
        }
        Parsed::Call(action, input, request_id) => (action, input, request_id),
    };
    match send(&action, &input, &request_id, app_mode) {
        Ok(mut value) => {
            if value.get("ok").and_then(Value::as_bool) == Some(true) {
                println!("{value}");
                return 0;
            }
            value = with_retry_hint(value, &request_id);
            println!("{value}");
            1
        }
        Err(Failure { error, sent }) => {
            // The call may have reached the run even though its answer was
            // lost. Hand back the request ID so a retry cannot duplicate it.
            let mut response = json!({"ok": false, "error": error});
            if sent {
                response["requestId"] = json!(request_id);
                response["retryWith"] = json!(format!("--request-id {request_id}"));
            }
            println!("{response}");
            1
        }
    }
}

fn with_retry_hint(mut value: Value, request_id: &str) -> Value {
    // A denied app call never reached the executor. Repeating the same ID
    // cannot grant access, and suggesting it sends agents in loops.
    if value.get("retryable").and_then(Value::as_bool) == Some(false) {
        return value;
    }
    if let Some(object) = value.as_object_mut() {
        object
            .entry("requestId")
            .or_insert_with(|| json!(request_id));
        object
            .entry("retryWith")
            .or_insert_with(|| json!(format!("--request-id {request_id}")));
    }
    value
}

struct Failure {
    error: String,
    /// The request was already on the wire, so the run may have applied it.
    sent: bool,
}
fn unsent(error: impl Into<String>) -> Failure {
    Failure {
        error: error.into(),
        sent: false,
    }
}
fn sent(error: impl Into<String>) -> Failure {
    Failure {
        error: error.into(),
        sent: true,
    }
}

fn is_daemon_routed(action: &str) -> bool {
    action.starts_with("pulses.") || action == "worktrees.leasePort"
}

fn enrich_daemon_input(action: &str, input: &Value) -> Value {
    let mut next = input.clone();
    if let Some(obj) = next.as_object_mut() {
        if let Ok(self_pulse) = std::env::var("PULSECODE_PULSE_ID") {
            let trimmed = self_pulse.trim();
            if !trimmed.is_empty() {
                if action == "pulses.spawn" && !obj.contains_key("parentPulseId") {
                    obj.insert("parentPulseId".into(), json!(trimmed));
                }
                if matches!(action, "pulses.ask" | "pulses.reply")
                    && !obj.contains_key("fromPulseId")
                {
                    obj.insert("fromPulseId".into(), json!(trimmed));
                }
            }
        }
    }
    next
}

fn daemon_fallback_method(action: &str, app_mode: bool) -> Option<&'static str> {
    if is_daemon_routed(action) {
        return match action {
            "pulses.spawn" => Some("pulses.spawn"),
            "pulses.list" => Some("pulses.list"),
            "pulses.get" => Some("pulses.get"),
            "pulses.gate" => Some("pulses.gate"),
            "pulses.ask" => Some("pulses.ask"),
            "pulses.reply" => Some("pulses.reply"),
            "pulses.inbox" => Some("pulses.inbox"),
            "pulses.steer" => Some("pulses.steer"),
            "pulses.stop" => Some("pulses.stop"),
            "pulses.respond" => Some("pulses.respond"),
            "pulses.answer" => Some("pulses.answer"),
            "worktrees.leasePort" => Some("worktrees.leasePort"),
            _ => None,
        };
    }
    if app_mode {
        match action {
            "sessions.list" => Some("sessions.list"),
            "notes.list" => Some("notes.list"),
            "notes.read" => Some("notes.get"),
            "notes.write" => Some("notes.upsert"),
            _ => None,
        }
    } else {
        match action {
            "list" => Some("orchestrator.list"),
            "get" => Some("orchestrator.get"),
            "cancel" => Some("orchestrator.cancel"),
            _ => None,
        }
    }
}

fn send_via_daemon(
    action: &str,
    input: &Value,
    request_id: &str,
    app_mode: bool,
) -> Result<Value, Failure> {
    let Some(method) = daemon_fallback_method(action, app_mode) else {
        return Err(unsent(format!(
            "Action '{action}' requires a live PulseCode window when not using daemon endpoints."
        )));
    };
    let payload = enrich_daemon_input(action, input);
    pulsecode_daemon::ctl::call_blocking(method, &payload, request_id, Duration::from_secs(40))
        .map_err(unsent)
}

fn send(action: &str, input: &Value, request_id: &str, app_mode: bool) -> Result<Value, Failure> {
    if app_mode && is_daemon_routed(action) {
        // Inside an interactive Tauri session, reject unprivileged shells that were stripped of app tokens.
        if std::env::var_os("PULSECODE_APP_ENDPOINT").is_some()
            && std::env::var_os("PULSECODE_APP_TOKEN").is_none()
        {
            return Err(unsent(
                "No PulseCode app permission for this session. Enable /operator first.",
            ));
        }
        return send_via_daemon(action, input, request_id, true);
    }

    let endpoint_key = if app_mode {
        "PULSECODE_APP_ENDPOINT"
    } else {
        "PULSECODE_CONTROL_ENDPOINT"
    };
    let token_key = if app_mode {
        "PULSECODE_APP_TOKEN"
    } else {
        "PULSECODE_CONTROL_TOKEN"
    };
    let Ok(endpoint) = std::env::var(endpoint_key) else {
        if daemon_fallback_method(action, app_mode).is_some() {
            return send_via_daemon(action, input, request_id, app_mode);
        }
        return Err(unsent(if app_mode {
            "No PulseCode app connection. Start this agent turn in PulseCode."
        } else {
            "No PulseCode connection. Confirm the Orchestrator proposal in PulseCode first."
        }));
    };
    let token = std::env::var(token_key)
        .map_err(|_| unsent("No PulseCode session credential. Start the agent from PulseCode."))?;
    let address: SocketAddr = endpoint
        .parse()
        .map_err(|_| unsent("Invalid PulseCode endpoint"))?;
    if !address.ip().is_loopback() {
        return Err(unsent("PulseCode control only connects to localhost"));
    }
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_secs(3)) {
        Ok(stream) => stream,
        Err(error) => {
            if daemon_fallback_method(action, app_mode).is_some() {
                return send_via_daemon(action, input, request_id, app_mode);
            }
            return Err(unsent(format!(
                "Cannot connect to PulseCode at {address}: {error}. The app may have restarted, or this agent's sandbox may be blocking localhost."
            )));
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(40)))
        .map_err(|e| unsent(e.to_string()))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| unsent(e.to_string()))?;
    writeln!(
        stream,
        "{}",
        json!({"token":token,"action":action,"input":input,"requestId":request_id,"namespace":if app_mode { "app" } else { "control" }})
    )
    .map_err(|e| sent(e.to_string()))?;
    let mut line = String::new();
    let max_response: u64 = if app_mode { 4_000_000 } else { 2_000_000 };
    BufReader::new(stream)
        .take(max_response + 1)
        .read_line(&mut line)
        .map_err(|e| sent(format!("No reply from PulseCode: {e}")))?;
    if line.len() > max_response as usize {
        return Err(sent("PulseCode response is too large"));
    }
    serde_json::from_str(&line).map_err(|_| sent("PulseCode returned an invalid response"))
}

fn read_capped(mut source: impl Read) -> Result<String, String> {
    let mut raw = String::new();
    source
        .by_ref()
        .take(262_145)
        .read_to_string(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.len() > 262_144 {
        return Err("Input exceeds 256 KiB".into());
    }
    Ok(raw)
}

#[cfg(test)]
fn parse_args(args: &[String]) -> Result<Parsed, String> {
    parse_args_for(args, false)
}

fn parse_args_for(args: &[String], app_mode: bool) -> Result<Parsed, String> {
    let is_help = |value: &str| matches!(value, "help" | "--help" | "-h");
    let Some(action) = args.first() else {
        return Ok(Parsed::Help);
    };
    if is_help(action) {
        return Ok(Parsed::Help);
    }
    let action = action.clone();
    let allowed = if app_mode {
        APP_ACTIONS.contains(&action.as_str())
    } else {
        ACTIONS.contains(&action.as_str())
    };
    if !allowed {
        let names = if app_mode {
            APP_ACTIONS.join(", ")
        } else {
            ACTIONS.join(", ")
        };
        return Err(format!(
            "Unknown action: {action}. Use one of: {names}. Run {} --help.",
            if app_mode { "app" } else { "control" }
        ));
    }
    let mut input = None;
    let mut request_id = uuid::Uuid::new_v4().to_string();
    let mut index = 1;
    while index < args.len() {
        let flag = &args[index];
        // `control delegate --help` should explain the command, not fail.
        if is_help(flag) {
            return Ok(Parsed::Help);
        }
        if !flag.starts_with("--") {
            return Err(format!(
                "Unexpected argument: {flag}. Pass the JSON object as --json '<JSON>'."
            ));
        }
        let value = args.get(index + 1).ok_or_else(|| {
            format!("Missing value for {flag}. Run control --help for the argument list.")
        })?;
        match flag.as_str() {
            "--request-id" => request_id = value.clone(),
            "--json" | "--input" => {
                if input.is_some() {
                    return Err("Supply only one input".into());
                }
                let raw = if flag == "--json" {
                    if value.len() > 262_144 {
                        return Err("Input exceeds 256 KiB".into());
                    }
                    value.clone()
                } else if value == "-" {
                    read_capped(std::io::stdin())?
                } else {
                    read_capped(std::fs::File::open(value).map_err(|e| e.to_string())?)?
                };
                let parsed: Value = serde_json::from_str(&raw)
                    .map_err(|e| format!("Invalid JSON: {e}. Pass one JSON object, e.g. --json '{{\"taskId\":\"...\"}}'."))?;
                if !parsed.is_object() {
                    return Err("Input must be a JSON object".into());
                }
                input = Some(parsed);
            }
            _ => {
                return Err(format!(
                    "Unknown option: {flag}. Supported: --json, --input, --request-id."
                ))
            }
        }
        index += 2;
    }
    if request_id.is_empty() || request_id.len() > 128 {
        return Err("Invalid request ID".into());
    }
    if app_mode
        && !request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("App request IDs may contain only letters, digits, - and _".into());
    }
    Ok(Parsed::Call(
        action,
        input.unwrap_or_else(|| json!({})),
        request_id,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }
    fn call(values: &[&str]) -> Result<(String, Value, String), String> {
        match parse_args(&args(values))? {
            Parsed::Call(action, input, id) => Ok((action, input, id)),
            Parsed::Help => Err("help".into()),
        }
    }
    #[test]
    fn validates_inputs_without_invoking_a_shell() {
        let (_, input, id) = call(&[
            "delegate",
            "--json",
            r#"{"prompt":"$(touch nope) `hello`\nnext"}"#,
            "--request-id",
            "retry-1",
        ])
        .unwrap();
        assert_eq!(id, "retry-1");
        assert_eq!(input["prompt"], "$(touch nope) `hello`\nnext");
        assert!(call(&["delegate", "--json", "[]"]).is_err());
        assert!(call(&["delegate", "--json", "{}", "--json", "{}"]).is_err());
        assert!(call(&["unknown"]).is_err());
    }
    #[test]
    fn explains_help_and_malformed_invocations() {
        assert!(matches!(parse_args(&args(&[])), Ok(Parsed::Help)));
        assert!(matches!(parse_args(&args(&["--help"])), Ok(Parsed::Help)));
        // Agents commonly probe a subcommand for its own usage text.
        assert!(matches!(
            parse_args(&args(&["delegate", "--help"])),
            Ok(Parsed::Help)
        ));
        assert!(call(&["get", r#"{"taskId":"x"}"#])
            .unwrap_err()
            .contains("--json"));
        assert!(call(&["get", "--json"]).unwrap_err().contains("--help"));
        assert!(call(&["get", "--taskId", "x"])
            .unwrap_err()
            .contains("Unknown option"));
        assert!(call(&["get", "--json", "{taskId}"])
            .unwrap_err()
            .contains("Invalid JSON"));
    }
    #[test]
    fn help_has_no_legacy_product_words() {
        // The rendered text also leads with this build's own executable path,
        // which names the environment rather than the product; check the copy.
        for text in [USAGE, APP_USAGE] {
            assert!(!text.contains("Mono"), "{text}");
            assert!(!text.contains("monocode"), "{text}");
            assert!(text.contains("PulseCode"));
            assert!(text.contains("Pulse"));
        }
    }
    #[test]
    fn help_names_every_action_and_the_real_executable() {
        let text = help();
        for action in ACTIONS {
            assert!(text.contains(action), "help omits {action}");
        }
        assert!(!text.contains("{exe}"));
        assert!(text.contains("--request-id"));
    }
    #[test]
    fn app_help_names_reminder_actions_and_scope() {
        let text = app_help();
        assert!(text.contains("reminders.list"));
        assert!(text.contains("reminders.set"));
        assert!(text.contains("reminders.clear"));
        assert!(text.contains("any saved chat"));
        assert!(text.contains("/operator enables the rest"));
    }
    #[test]
    fn app_mode_accepts_reminder_actions_and_rejects_unknown_ones() {
        for action in ["reminders.list", "reminders.set", "reminders.clear"] {
            assert!(matches!(
                parse_args_for(&args(&[action]), true),
                Ok(Parsed::Call(_, _, _))
            ));
            assert!(app_help().contains(action));
            assert!(parse_args_for(&args(&[action]), false).is_err());
        }
        assert!(parse_args_for(&args(&["reminders.toggle"]), true).is_err());
    }
    #[test]
    fn quotes_the_control_path_only_when_the_shell_needs_it() {
        assert_eq!(
            quoted("/Applications/MonoCode.app/Contents/MacOS/monocode"),
            "/Applications/MonoCode.app/Contents/MacOS/monocode"
        );
        assert_eq!(quoted("/Users/a b/MonoCode"), "'/Users/a b/MonoCode'");
        assert_eq!(quoted("C:\\Tools\\monocode.exe"), "C:\\Tools\\monocode.exe");
        assert_eq!(
            quoted("C:\\Program Files\\MonoCode\\monocode.exe"),
            "\"C:\\Program Files\\MonoCode\\monocode.exe\""
        );
        // A backslash escapes in a POSIX shell, so bare would rewrite the path.
        assert_eq!(quoted("/Users/a\\b/MonoCode"), "'/Users/a\\b/MonoCode'");
        assert_eq!(quoted("/Users/it's/MonoCode"), r"'/Users/it'\''s/MonoCode'");
    }
    #[test]
    fn app_mode_exposes_only_app_actions_and_safe_request_ids() {
        assert!(matches!(
            parse_args_for(&args(&["notes.list"]), true),
            Ok(Parsed::Call(_, _, _))
        ));
        for action in [
            "sessions.read",
            "sessions.send",
            "sessions.draft",
            "sessions.stop",
            "sessions.archive",
            "sessions.delete",
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", r#"{"sessionId":"other"}"#]), true),
                Ok(Parsed::Call(_, _, _))
            ));
            assert!(app_help().contains(action));
            assert!(parse_args_for(&args(&[action]), false).is_err());
        }
        assert!(app_help().contains("draft:true"));
        assert!(app_help().contains("inherit this"));
        assert!(parse_args_for(&args(&["delegate"]), true).is_err());
        assert!(
            parse_args_for(&args(&["sessions.start", "--request-id", "bad/id"]), true).is_err()
        );
        assert!(app_help().contains("notes.read"));
        assert!(app_help().contains("notes.write"));
        for action in [
            "worktrees.list",
            "worktrees.create",
            "artifacts.list",
            "artifacts.read",
            "artifacts.write",
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action]), true),
                Ok(Parsed::Call(_, _, _))
            ));
            assert!(app_help().contains(action));
        }
        assert!(app_help().contains(r#""kind":"document""#));
        assert!(app_help().contains("Artifacts are separate from Notes"));
    }

    #[test]
    fn inactive_app_turn_does_not_suggest_retries() {
        let denied = with_retry_hint(json!({"ok":false,"retryable":false}), "id-1");
        assert!(denied.get("retryWith").is_none());
        assert!(denied.get("requestId").is_none());
        let uncertain = with_retry_hint(json!({"ok":false,"error":"timeout"}), "id-1");
        assert_eq!(uncertain["retryWith"], "--request-id id-1");
    }

    #[test]
    fn app_mode_accepts_chat_cards_and_documents_every_type() {
        for input in [
            r#"{"type":"pr","repo":"owner/repo","number":123}"#,
            r#"{"type":"session","sessionId":"other"}"#,
            r#"{"type":"choices","options":["Review","Ship"]}"#,
            r#"{"type":"habit","name":"Check CI","instructions":"Check CI","schedule":{"kind":"daily","time":"09:00"}}"#,
        ] {
            assert!(matches!(
                parse_args_for(&args(&["chat.card", "--json", input]), true),
                Ok(Parsed::Call(action, parsed_input, _))
                    if action == "chat.card"
                        && parsed_input == serde_json::from_str::<Value>(input).unwrap()
            ));
        }
        assert!(parse_args_for(&args(&["chat.card"]), false).is_err());
        let help = app_help();
        assert!(help.contains("chat.card"));
        for kind in ["pr", "session", "choices", "habit"] {
            assert!(help.contains(&format!(r#""type":"{kind}""#)));
        }
    }

    #[test]
    fn app_mode_exposes_soul_actions_and_documents_requested_updates() {
        for (action, input) in [
            ("soul.read", r#"{}"#),
            (
                "soul.update",
                r##"{"text":"# Soul\n","expectedHash":"old-hash"}"##,
            ),
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", input]), true),
                Ok(Parsed::Call(parsed_action, parsed_input, _))
                    if parsed_action == action
                        && parsed_input == serde_json::from_str::<Value>(input).unwrap()
            ));
            assert!(parse_args_for(&args(&[action]), false).is_err());
            assert!(app_help().contains(action));
        }
        assert!(app_help().contains("only when the user asks"));
        assert!(app_help().contains("expectedHash"));
        assert!(app_help().contains("Habit runs and other sessions cannot change"));
    }

    #[test]
    fn app_mode_exposes_pulse_orchestration_and_port_lease_actions() {
        for (action, input) in [
            (
                "pulses.spawn",
                r#"{"role":"api","cwd":".","prompt":"Run tests"}"#,
            ),
            ("pulses.list", r#"{"includeCompleted":true}"#),
            ("pulses.get", r#"{"pulseId":"p1"}"#),
            ("pulses.gate", r#"{"pulseIds":["p1"],"mode":"all"}"#),
            ("pulses.ask", r#"{"toPulseId":"p1","question":"Status?"}"#),
            ("pulses.reply", r#"{"messageId":"m1","answer":"Done"}"#),
            ("pulses.inbox", r#"{"unreadOnly":true}"#),
            ("pulses.steer", r#"{"pulseId":"p1","text":"Focus on API"}"#),
            ("pulses.stop", r#"{"pulseId":"p1"}"#),
            ("pulses.respond", r#"{"pulseId":"p1","decision":"allow"}"#),
            ("pulses.answer", r#"{"pulseId":"p1","answers":[["yes"]]}"#),
            ("worktrees.leasePort", r#"{"worktreeCwd":"."}"#),
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", input]), true),
                Ok(Parsed::Call(parsed_action, _, _)) if parsed_action == action
            ));
            assert!(app_help().contains(action), "help missing {action}");
            assert!(is_daemon_routed(action));
            assert!(daemon_fallback_method(action, true).is_some());
        }
    }

    #[test]
    fn app_mode_exposes_preview_open_and_snapshot_actions() {
        for (action, input) in [
            (
                "preview.open",
                r#"{"url":"http://localhost:4100","reveal":true}"#,
            ),
            (
                "preview.snapshot",
                r#"{"selector":".hero","returnBase64":false}"#,
            ),
        ] {
            assert!(matches!(
                parse_args_for(&args(&[action, "--json", input]), true),
                Ok(Parsed::Call(parsed_action, _, _)) if parsed_action == action
            ));
            assert!(app_help().contains(action), "help missing {action}");
        }
    }
}
