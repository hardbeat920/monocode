//! Bounded, expiring provider processes. Each parked process belongs to one
//! conversation, account, directory and launch configuration.
use super::*;
use std::mem::ManuallyDrop;
use std::sync::{atomic::AtomicUsize, Condvar, MutexGuard, OnceLock};
type WriteRequest = (Vec<u8>, mpsc::Sender<std::io::Result<()>>);
pub(super) struct Input {
    sender: Option<mpsc::Sender<WriteRequest>>,
    /// Stop gives up waiting on a blocked write. The writer thread keeps the
    /// frame, so a later one can never land in the middle of it.
    pub cancel: Option<Arc<AtomicBool>>,
    /// Shared by every write after Stop, replacing a fresh wait for each.
    deadline: Option<Instant>,
}
impl Write for Input {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let timed_out = || {
            std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "Provider stdin write failed or timed out",
            )
        };
        let now = Instant::now();
        if self.deadline.is_some_and(|deadline| now >= deadline) {
            return Err(timed_out());
        }
        let limit = now + Duration::from_secs(15);
        let limit = self.deadline.map_or(limit, |deadline| deadline.min(limit));
        let (reply, result) = mpsc::channel();
        self.sender
            .as_ref()
            .ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Provider input closed")
            })?
            .send((bytes.to_vec(), reply))
            .map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::BrokenPipe, "Provider input closed")
            })?;
        loop {
            let left = limit.saturating_duration_since(Instant::now());
            let wait = match &self.cancel {
                Some(_) => left.min(TICK),
                None => left,
            };
            match result.recv_timeout(wait) {
                Ok(written) => {
                    written?;
                    break;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "Provider stdin write failed or timed out",
                    ));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let stopped = |cancel: &Arc<AtomicBool>| cancel.load(Ordering::Relaxed);
                    if self.cancel.as_ref().is_some_and(stopped) {
                        // Not `Interrupted`: `write_all` would send it again.
                        return Err(std::io::Error::other("Stopped"));
                    }
                    if Instant::now() >= limit {
                        return Err(timed_out());
                    }
                }
            }
        }
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
pub(super) struct Wire {
    /// Taken or dropped once, by `Drop`.
    pub child: ManuallyDrop<std::process::Child>,
    pub stdin: Input,
    pub rx: mpsc::Receiver<Result<Vec<u8>, String>>,
    pub tail: Arc<Mutex<Vec<u8>>>,
    reader: Option<thread::JoinHandle<()>>,
    stderr_reader: Option<thread::JoinHandle<()>>,
    writer: Option<thread::JoinHandle<()>>,
    // Held until the child is gone, which may be after `Wire` is dropped.
    _registration: Option<process::Registration>,
    _account: Option<crate::accounts::Tracked>,
    /// Antigravity only: the conversations this process may be using.
    pub lease: Option<Lease>,
}
#[cfg(unix)]
fn spawn_process(command: &mut Command) -> std::io::Result<std::process::Child> {
    const ATTEMPTS: u32 = 5;
    for attempt in 1..ATTEMPTS {
        match command.spawn() {
            Err(e) if e.raw_os_error() == Some(libc::ETXTBSY) => {
                thread::sleep(Duration::from_millis(25 * attempt as u64));
            }
            settled => return settled,
        }
    }
    command.spawn()
}

#[cfg(not(unix))]
fn spawn_process(command: &mut Command) -> std::io::Result<std::process::Child> {
    command.spawn()
}

impl Wire {
    pub fn spawn(command: &mut Command, request: &Request) -> Result<Self, String> {
        Self::spawn_owned(command, request, None)
    }
    /// A failed launch drops the lease, which frees the conversation.
    pub fn spawn_owned(
        command: &mut Command,
        request: &Request,
        lease: Option<Lease>,
    ) -> Result<Self, String> {
        let child = spawn_process(command).map_err(|e| {
            format!(
                "Cannot start {} at {}: {e}",
                request.kind.label(),
                request.binary.display()
            )
        })?;
        let (writes, requests) = mpsc::channel::<WriteRequest>();
        let (tx, rx) = mpsc::sync_channel(16);
        // Built first, so a panic below still retires the child.
        let mut wire = Self {
            child: ManuallyDrop::new(child),
            stdin: Input {
                sender: Some(writes),
                cancel: None,
                deadline: None,
            },
            rx,
            tail: Arc::new(Mutex::new(Vec::new())),
            reader: None,
            stderr_reader: None,
            writer: None,
            _registration: None,
            _account: None,
            lease,
        };
        let pid = wire.child.id();
        wire._registration = Some(process::register(pid));
        wire._account = Some(crate::accounts::track(
            pid,
            request.kind,
            &request.settings.account,
        ));
        let stdout = wire.child.stdout.take().unwrap();
        let stderr = wire.child.stderr.take().unwrap();
        let mut stdin = wire.child.stdin.take().unwrap();
        // Tauri's JSON-RPC transport has a 15s write deadline. A wedged child
        // must not leave a worker stuck forever in a full stdin pipe.
        wire.writer = Some(thread::spawn(move || {
            while let Ok((bytes, reply)) = requests.recv() {
                let result = stdin.write_all(&bytes).and_then(|_| stdin.flush());
                let failed = result.is_err();
                let _ = reply.send(result);
                if failed {
                    break;
                }
            }
        }));
        wire.reader = Some(thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut bytes = Vec::new();
                // Match the Tauri transport: history and tool snapshots can be
                // large, so read each complete JSON line without a size cap.
                match reader.read_until(b'\n', &mut bytes) {
                    Ok(0) => break,
                    Ok(_) => {
                        if tx.send(Ok(bytes)).is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e.to_string()));
                        break;
                    }
                }
            }
        }));
        let stderr_tail = wire.tail.clone();
        wire.stderr_reader = Some(thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut chunk = [0; 4096];
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let mut tail = stderr_tail.lock().unwrap();
                tail.extend_from_slice(&chunk[..n]);
                let excess = tail.len().saturating_sub(8192);
                tail.drain(..excess);
            }
        }));
        Ok(wire)
    }

    /// Whether the process has exited. An owned process is left unreaped, so
    /// its PID stays reserved until `Retiring` has finished signalling it.
    fn exited(&mut self) -> bool {
        #[cfg(unix)]
        if self.lease.is_some() {
            return matches!(
                leader(self.child.id() as libc::pid_t),
                Leader::Exited | Leader::Collected
            );
        }
        self.child.try_wait().ok().flatten().is_some()
    }

    /// Hand an owned process to `Retiring`, which frees its conversation once
    /// it is gone. Never blocks.
    fn retire_owned(&mut self) -> bool {
        let Some(lease) = self.lease.take() else {
            return false;
        };
        self.stdin.sender.take();
        // Disconnect so a reader waiting to send cannot hold the pipe open.
        let (_, empty) = mpsc::channel();
        drop(std::mem::replace(&mut self.rx, empty));
        // Not joined: a blocked write only ends when the process does.
        drop(self.writer.take());
        let readers = [self.reader.take(), self.stderr_reader.take()];
        lease.retire(Retiring {
            // SAFETY: only `Drop` calls this, and returns without using `child`.
            child: unsafe { ManuallyDrop::take(&mut self.child) },
            readers: readers.into_iter().flatten().collect(),
            held: Some((self._registration.take(), self._account.take())),
            closed: Instant::now(),
            reaped: false,
            #[cfg(unix)]
            terminated: false,
            #[cfg(unix)]
            swept: false,
            #[cfg(not(unix))]
            killer: None,
        });
        true
    }
}
impl Drop for Wire {
    /// Close stdin and let the provider exit on its own before any signal, on
    /// a background thread: `process::retire_pid` explains why a hard kill can
    /// sign Claude out. Pool locks and turn completion never wait on this.
    #[cfg(unix)]
    fn drop(&mut self) {
        if self.retire_owned() {
            return;
        }
        self.stdin.sender.take();
        // Disconnect before joining so a bounded stdout sender cannot deadlock.
        let (_, empty) = mpsc::channel();
        drop(std::mem::replace(&mut self.rx, empty));
        let pid = self.child.id();
        let threads = [
            self.writer.take(),
            self.reader.take(),
            self.stderr_reader.take(),
        ];
        let held = (self._registration.take(), self._account.take());
        thread::spawn(move || {
            process::retire_pid(pid, || {
                for t in threads.into_iter().flatten() {
                    let _ = t.join();
                }
            });
            drop(held);
        });
        // SAFETY: the value is never used again.
        unsafe { ManuallyDrop::drop(&mut self.child) };
    }
    #[cfg(not(unix))]
    fn drop(&mut self) {
        if self.retire_owned() {
            return;
        }
        process::terminate(&mut self.child);
        self.stdin.sender.take();
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
        // Disconnect before joining so a bounded stdout sender cannot deadlock.
        let (_, empty) = mpsc::channel();
        drop(std::mem::replace(&mut self.rx, empty));
        if let Some(t) = self.reader.take() {
            let _ = t.join();
        }
        if let Some(t) = self.stderr_reader.take() {
            let _ = t.join();
        }
        // SAFETY: the value is never used again.
        unsafe { ManuallyDrop::drop(&mut self.child) };
    }
}

/// After Stop, how long one deadline allows for sending the cancel, answering
/// late requests and receiving the prompt's response.
const CANCEL_GRACE: Duration = Duration::from_secs(3);
/// Shutdown then follows, timed from closing stdin: exit alone, exit after
/// SIGTERM, and confirm after SIGKILL. Stop to a confirmed or failed exit
/// takes at most `CANCEL_GRACE` plus these three, 8.5 seconds.
const EXIT_GRACE: Duration = Duration::from_millis(1500);
const TERM_GRACE: Duration = Duration::from_secs(2);
const KILL_GRACE: Duration = Duration::from_secs(2);
/// How long a start waits for its conversation. Longer than a whole Stop.
const START_WAIT: Duration = Duration::from_secs(12);

pub(super) const QUITTING: &str = "MonoCode is quitting, so Antigravity was not started.";
const IN_USE: &str = "This Antigravity conversation is still in use by another turn, so nothing was sent. Stop that turn or let it finish, then try again.";
const UNCONFIRMED: &str = "MonoCode couldn't confirm that the previous Antigravity process, and the programs it started, have closed. To protect this conversation it didn't start another, and nothing was sent. Close anything Antigravity left running, then try again: MonoCode checks each time. You can also start a new conversation.";

/// Which live process owns each Antigravity conversation. It is keyed by the
/// provider's conversation id alone: account, directory, model and settings
/// can all change while the conversation stays the same.
///
/// The idle pool may be locked before this, never after. Nothing blocks while
/// holding it, except `Condvar`, which releases it.
#[derive(Default)]
struct Owners {
    next: u64,
    live: HashMap<u64, Owner>,
}
#[derive(Default)]
struct Owner {
    sessions: Vec<String>,
    /// Set once the process has been told to exit.
    retiring: Option<Retiring>,
}
impl Owners {
    /// Move every exit forward. Waiting starts call this too, so a retirement
    /// thread that failed to start, or died, cannot block a conversation.
    fn settle(&mut self) {
        let now = Instant::now();
        self.live.retain(|_, owner| {
            !owner
                .retiring
                .as_mut()
                .is_some_and(|retiring| retiring.gone(now))
        });
    }
    fn owner(&self, session: &str) -> Option<&Owner> {
        self.live.values().find(|owner| owner.has(session))
    }
}
impl Owner {
    fn has(&self, session: &str) -> bool {
        self.sessions.iter().any(|id| id == session)
    }
}
static CHANGED: Condvar = Condvar::new();
fn owners() -> MutexGuard<'static, Owners> {
    static OWNERS: OnceLock<Mutex<Owners>> = OnceLock::new();
    OWNERS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// Ownership of a process's conversations. Dropping it frees them, so it is
/// only dropped when no process was started.
pub(super) struct Lease(u64);
impl Lease {
    fn new(owners: &mut Owners, session: Option<&str>) -> Self {
        owners.next += 1;
        let owner = Owner {
            sessions: session.map(str::to_owned).into_iter().collect(),
            retiring: None,
        };
        owners.live.insert(owners.next, owner);
        Self(owners.next)
    }
    /// Also own the conversation the server opened. One it just created cannot
    /// be in use, but a resume must not switch to one that is.
    pub fn claim(&self, session: &str, resumed: bool) -> Result<(), String> {
        let mut owners = owners();
        let taken = owners
            .live
            .iter()
            .any(|(id, owner)| *id != self.0 && owner.has(session));
        if resumed && taken {
            return Err(IN_USE.into());
        }
        let owner = owners.live.entry(self.0).or_default();
        if !owner.has(session) {
            owner.sessions.push(session.to_owned());
        }
        Ok(())
    }
    fn owns(&self, session: &str) -> bool {
        let owners = owners();
        owners.live.get(&self.0).is_some_and(|o| o.has(session))
    }
    fn retire(self, retiring: Retiring) {
        let id = self.0;
        // From here only a confirmed exit frees the conversations.
        std::mem::forget(self);
        owners().live.entry(id).or_default().retiring = Some(retiring);
        let watch = move || loop {
            let mut owners = owners();
            owners.settle();
            CHANGED.notify_all();
            let pause = match owners.live.get(&id).and_then(|o| o.retiring.as_ref()) {
                None => return,
                // Keep checking, so the conversation recovers by itself.
                Some(retiring) if retiring.overdue() => Duration::from_millis(250),
                Some(_) => TICK,
            };
            drop(owners);
            thread::sleep(pause);
        };
        if thread::Builder::new().spawn(watch).is_err() {
            eprintln!("antigravity: no thread to watch an exit; the next start will check it");
        }
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        owners().live.remove(&self.0);
        CHANGED.notify_all();
    }
}

/// A process told to exit. It is gone only when all of these are true:
/// - the process MonoCode started has exited and been reaped;
/// - on Unix, its process group is empty;
/// - nothing still holds its stdout or stderr.
///
/// A program that left the group and also closed both pipes is not covered.
/// Windows has no group here: `taskkill /T` is asked to end the tree, and only
/// the direct process and the pipes are confirmed.
struct Retiring {
    child: std::process::Child,
    readers: Vec<thread::JoinHandle<()>>,
    /// Released before the PID is, so nothing signals it after it is reused.
    held: Option<(
        Option<process::Registration>,
        Option<crate::accounts::Tracked>,
    )>,
    closed: Instant,
    reaped: bool,
    #[cfg(unix)]
    terminated: bool,
    #[cfg(unix)]
    swept: bool,
    #[cfg(not(unix))]
    killer: Option<std::io::Result<std::process::Child>>,
}
impl Retiring {
    fn overdue(&self) -> bool {
        self.closed.elapsed() >= EXIT_GRACE + TERM_GRACE + KILL_GRACE
    }
    /// Take the next step without blocking. A check that fails is not an exit.
    #[cfg(unix)]
    fn gone(&mut self, now: Instant) -> bool {
        let pid = self.child.id() as libc::pid_t;
        if !self.reaped {
            match leader(pid) {
                Leader::Running => {
                    let waited = now.saturating_duration_since(self.closed);
                    if waited >= EXIT_GRACE + TERM_GRACE {
                        unsafe { libc::kill(-pid, libc::SIGKILL) };
                    } else if waited >= EXIT_GRACE && !self.terminated {
                        self.terminated = true;
                        unsafe { libc::kill(pid, libc::SIGTERM) };
                    }
                    return false;
                }
                // Not reaped yet, so neither the PID nor its group can have
                // been reused. Sweep twice, in case a helper was forking.
                Leader::Exited => {
                    unsafe { libc::kill(-pid, libc::SIGKILL) };
                    if !self.swept {
                        self.swept = true;
                        return false;
                    }
                    self.held = None;
                    if !matches!(self.child.try_wait(), Ok(Some(_))) {
                        return false;
                    }
                }
                // It exited, but its PID may be in use again: never signal it.
                Leader::Collected => self.held = None,
                Leader::Unknown => return false,
            }
            self.reaped = true;
        }
        // Signal 0 only looks. A reused id can delay this, never fake an exit.
        let empty = unsafe { libc::kill(-pid, 0) } == -1
            && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
        empty && self.readers.iter().all(|reader| reader.is_finished())
    }
    #[cfg(not(unix))]
    fn gone(&mut self, now: Instant) -> bool {
        if !self.reaped {
            // `child` keeps its handle open, so the PID cannot be reused.
            let pid = self.child.id().to_string();
            let killer = self.killer.get_or_insert_with(|| {
                let mut command = Command::new("taskkill");
                command.args(["/PID", &pid, "/T", "/F"]);
                process::configure_child(&mut command);
                command.spawn()
            });
            // Let taskkill walk the tree before its root disappears.
            let walking = killer
                .as_mut()
                .is_ok_and(|killer| matches!(killer.try_wait(), Ok(None)));
            if !walking || now.saturating_duration_since(self.closed) >= EXIT_GRACE {
                let _ = self.child.kill();
            }
            if !matches!(self.child.try_wait(), Ok(Some(_))) {
                return false;
            }
            self.held = None;
            self.reaped = true;
        }
        self.readers.iter().all(|reader| reader.is_finished())
    }
}

#[cfg(unix)]
#[derive(Debug, PartialEq)]
enum Leader {
    Running,
    /// Exited but not reaped.
    Exited,
    /// Something else reaped it.
    Collected,
    /// The check failed.
    Unknown,
}
/// Look at a child without reaping it.
#[cfg(unix)]
fn leader(pid: libc::pid_t) -> Leader {
    unsafe {
        let mut info: libc::siginfo_t = std::mem::zeroed();
        let flags = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
        if libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, flags) == 0 {
            if info.si_pid() == pid {
                Leader::Exited
            } else {
                Leader::Running
            }
        } else if std::io::Error::last_os_error().raw_os_error() == Some(libc::ECHILD) {
            Leader::Collected
        } else {
            Leader::Unknown
        }
    }
}

/// Own an Antigravity conversation before starting its process: reuse its warm
/// process, or retire whatever has it and wait, off the UI thread, until that
/// is gone. A new conversation has no id yet; `Lease::claim` adds it.
pub(super) fn acquire(
    request: &Request,
    reuse: bool,
    cancel: &AtomicBool,
) -> Result<(Option<Parked>, Option<Lease>), String> {
    let key = key(request);
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Stopped".into());
        }
        if process::shutting_down() {
            return Err(QUITTING.into());
        }
        let Some(session) = request.provider_id.as_deref() else {
            return Ok((None, Some(Lease::new(&mut owners(), None))));
        };
        // Checked every time: the turn ahead may park its process.
        if let Some(parked) = reuse.then(|| take(&key)).flatten() {
            return Ok((Some(parked), None));
        }
        idle_pool().lock().unwrap().retain(|parked| {
            !parked
                .wire
                .lease
                .as_ref()
                .is_some_and(|lease| lease.owns(session))
        });
        let mut owners = owners();
        owners.settle();
        let Some(owner) = owners.owner(session) else {
            return Ok((None, Some(Lease::new(&mut owners, Some(session)))));
        };
        if owner.retiring.as_ref().is_some_and(Retiring::overdue) {
            return Err(UNCONFIRMED.into());
        }
        if started.elapsed() >= START_WAIT {
            return Err(IN_USE.into());
        }
        drop(CHANGED.wait_timeout(owners, Duration::from_millis(50)));
    }
}

/// Stop an Antigravity turn in the background: cancel it, give its prompt until
/// one deadline to respond, then retire the process. It is never reused.
pub(super) fn retire_cancelled(mut wire: Wire, mut protocol: Protocol) {
    let deadline = Instant::now() + CANCEL_GRACE;
    wire.stdin.cancel = None;
    wire.stdin.deadline = Some(deadline);
    process::mark_idle(wire.child.id(), true);
    let settle = move || {
        // Never log the error itself: it can quote the conversation.
        if protocol.acp_cancel(&mut wire.stdin).is_err() {
            eprintln!("antigravity: could not send the cancel; closing the process");
            return;
        }
        while protocol.acp_prompt_pending() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            match wire.rx.recv_timeout(left.min(Duration::from_millis(50))) {
                Ok(Ok(bytes)) => {
                    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                        continue;
                    };
                    // Only responses and requests matter now, not updates.
                    if value.get("id").is_none() {
                        continue;
                    }
                    let answered = protocol.frame(value, &mut wire.stdin).and_then(|events| {
                        events.into_iter().try_for_each(|event| match event {
                            Event::Question(question) => protocol.respond(
                                Control {
                                    id: question.id,
                                    decision: Decision::Deny,
                                },
                                &mut wire.stdin,
                            ),
                            _ => Ok(()),
                        })
                    });
                    if answered.is_err() {
                        eprintln!("antigravity: a late request failed; closing the process");
                        return;
                    }
                }
                Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) if wire.exited() => return,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    };
    // If this fails, dropping the closure retires the process immediately.
    if thread::Builder::new().spawn(settle).is_err() {
        eprintln!("antigravity: no thread to wait for the cancel; closing the process");
    }
}
pub(super) struct Parked {
    pub wire: Wire,
    pub protocol: Protocol,
    pub key: String,
    at: Instant,
    owner: Option<i64>,
}
static LIMIT: AtomicUsize = AtomicUsize::new(0);
fn selected_sessions() -> &'static Mutex<std::collections::HashSet<i64>> {
    static SELECTED: OnceLock<Mutex<std::collections::HashSet<i64>>> = OnceLock::new();
    SELECTED.get_or_init(Default::default)
}
/// Snapshot the conversations currently shown, including split panes.
pub fn keep(ids: Vec<i64>) {
    let next = ids.into_iter().collect();
    let mut selected = selected_sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if *selected == next {
        return;
    }
    *selected = next;
    drop(selected);
    // Selection runs on the UI thread; child reaping belongs to a worker.
    thread::spawn(enforce_idle_limit);
}
fn idle_pool() -> &'static Mutex<Vec<Parked>> {
    static POOL: OnceLock<Mutex<Vec<Parked>>> = OnceLock::new();
    POOL.get_or_init(Default::default)
}
#[derive(Clone, PartialEq, Eq, Hash)]
struct Binding {
    kind: Kind,
    session: Option<String>,
    account: String,
    cwd: PathBuf,
}
impl Binding {
    fn request(request: &Request) -> Self {
        Self {
            kind: request.kind,
            session: request.provider_id.clone(),
            account: request.settings.account.id.clone(),
            cwd: request.cwd.clone(),
        }
    }
}
fn epochs() -> &'static Mutex<HashMap<Binding, u64>> {
    static EPOCHS: OnceLock<Mutex<HashMap<Binding, u64>>> = OnceLock::new();
    EPOCHS.get_or_init(Default::default)
}
pub fn configure(limit: usize) {
    LIMIT.store(limit.min(5), Ordering::Relaxed);
    thread::spawn(enforce_idle_limit);
}

/// The desktop registry applies one idle-child budget across every provider.
/// Serialize eviction decisions, but never hold either pool while reaping.
pub(super) fn enforce_idle_limit() {
    static EVICT: OnceLock<Mutex<()>> = OnceLock::new();
    let _evict = EVICT.get_or_init(Default::default).lock().unwrap();
    let mut entries: Vec<_> = idle_pool()
        .lock()
        .unwrap()
        .iter()
        .map(|entry| (entry.wire.child.id(), entry.at, entry.owner))
        .collect();
    entries.extend(opencode::idle_entries());
    entries.sort_by_key(|(_, at, _)| *at);
    let limit = LIMIT.load(Ordering::Relaxed);
    let excess = entries.len().saturating_sub(limit);
    let selected = selected_sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let retire: std::collections::HashSet<_> = entries
        .into_iter()
        .filter(|(_, _, owner)| limit == 0 || owner.is_none_or(|owner| !selected.contains(&owner)))
        .take(excess)
        .map(|(pid, _, _)| pid)
        .collect();
    if retire.is_empty() {
        return;
    }
    let retired = {
        let mut pool = idle_pool().lock().unwrap();
        let mut retired = Vec::new();
        let mut index = 0;
        while index < pool.len() {
            if retire.contains(&pool[index].wire.child.id()) {
                retired.push(pool.remove(index));
            } else {
                index += 1;
            }
        }
        retired
    };
    drop(retired);
    opencode::retire_idle(&retire);
}
pub(super) fn key(request: &Request) -> String {
    let mut settings = request.settings.clone();
    settings.turns.clear();
    settings.attachments.clear();
    settings.revision = 0;
    settings.handoff = None;
    settings.pending_provider_switch = None;
    json!([
        process::owner(),
        request.kind.id(),
        request.binary,
        request.cwd,
        request.provider_id,
        request.model,
        settings,
        request.settings.environment,
        request
            .settings
            .mono
            .as_ref()
            .map(|mono| (&mono.root, &mono.mono.id)),
        request.settings.disable_claude_hooks,
        crate::accounts::claude_entrypoint()
    ])
    .to_string()
}
pub(super) fn take(key: &str) -> Option<Parked> {
    if LIMIT.load(Ordering::Relaxed) == 0 {
        return None;
    }
    let mut pool = idle_pool().lock().unwrap();
    let ix = pool.iter().position(|p| p.key == key)?;
    let mut parked = pool.remove(ix);
    if parked.at.elapsed() >= Duration::from_secs(180) || parked.wire.exited() {
        return None;
    }
    process::mark_idle(parked.wire.child.id(), false);
    Some(parked)
}
pub(super) fn put(wire: Wire, mut protocol: Protocol) {
    if LIMIT.load(Ordering::Relaxed) == 0 || protocol.request.provider_id.is_none() {
        return;
    }
    let key = key(&protocol.request);
    protocol.emitted.clear();
    protocol.tools.clear();
    protocol.active_compaction = None;
    protocol.claude_tools.clear();
    protocol.request.prompt.clear();
    protocol.request.settings.attachments.clear();
    protocol.request.settings.turns.clear();
    process::mark_idle(wire.child.id(), true);
    let mut pool = idle_pool().lock().unwrap();
    pool.push(Parked {
        wire,
        protocol,
        key,
        at: Instant::now(),
        owner: process::owner(),
    });
    drop(pool);
    enforce_idle_limit();
    static WATCH: OnceLock<()> = OnceLock::new();
    WATCH.get_or_init(|| {
        thread::spawn(|| loop {
            thread::sleep(Duration::from_secs(1));
            let mut pool = idle_pool().lock().unwrap();
            let limit = LIMIT.load(Ordering::Relaxed);
            let mut ix = 0;
            while ix < pool.len() {
                if limit == 0
                    || pool[ix].at.elapsed() >= Duration::from_secs(180)
                    || pool[ix].wire.exited()
                {
                    pool.remove(ix);
                } else {
                    ix += 1;
                }
            }
            drop(pool);
            enforce_idle_limit();
        });
    });
}

/// Stop settles after the provider interrupt is written/acknowledged. Keep the
/// old pipe muted until its terminal frame before making it reusable; otherwise
/// that frame could complete a new user prompt on the same process.
pub(super) fn settle_cancelled(mut wire: Wire, mut protocol: Protocol) {
    if LIMIT.load(Ordering::Relaxed) == 0
        || (protocol.request.kind == Kind::Codex && protocol.active_turn.is_none())
        || (protocol.request.kind == Kind::Claude && !protocol.claude_prompt_sent)
    {
        return;
    }
    let owner = process::owner();
    let binding = Binding::request(&protocol.request);
    let epoch = *epochs().lock().unwrap().entry(binding.clone()).or_default();
    process::mark_idle(wire.child.id(), true);
    thread::spawn(move || {
        let settle = move || {
            let started = Instant::now();
            // This is the existing idle-child retention period after Stop,
            // not a deadline on an active provider conversation.
            while started.elapsed() < Duration::from_secs(180)
                && LIMIT.load(Ordering::Relaxed) > 0
                && epochs()
                    .lock()
                    .unwrap()
                    .get(&binding)
                    .copied()
                    .unwrap_or_default()
                    == epoch
            {
                match wire.rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(Ok(bytes)) => {
                        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                            continue;
                        };
                        let kind = protocol.request.kind;
                        let turn = value["params"]["turnId"]
                            .as_str()
                            .or_else(|| value["params"]["turn"]["id"].as_str());
                        let thread = value["params"]["threadId"].as_str();
                        let codex_terminal = kind == Kind::Codex
                            && matches!(
                                value["method"].as_str(),
                                Some("turn/completed" | "turn/aborted")
                            )
                            && turn.is_none_or(|id| Some(id) == protocol.active_turn.as_deref())
                            && thread.is_none_or(|id| {
                                Some(id) == protocol.request.provider_id.as_deref()
                            });
                        let claude_terminal =
                            kind == Kind::Claude && super::claude_turn_result(&value);
                        if codex_terminal || claude_terminal {
                            // Discard already-buffered trailing frames too.
                            while wire.rx.try_recv().is_ok() {}
                            protocol.done = true;
                            park_cancelled(wire, protocol, &binding, epoch);
                            return;
                        }
                        if kind == Kind::Codex
                            && matches!(
                                value["method"].as_str(),
                                Some("turn/completed" | "turn/aborted")
                            )
                        {
                            continue;
                        }
                        // A stopped tool may still ask for input while it
                        // unwinds. Resolve it without resurfacing a UI card.
                        if let Ok(events) = protocol.frame(value, &mut wire.stdin) {
                            for event in events {
                                let id = match event {
                                    Event::Approval(approval) => Some(approval.id),
                                    Event::Question(question) => Some(question.id),
                                    _ => None,
                                };
                                if let Some(id) = id {
                                    let _ = protocol.respond(
                                        Control {
                                            id,
                                            decision: Decision::Deny,
                                        },
                                        &mut wire.stdin,
                                    );
                                }
                            }
                        }
                        if protocol.request.kind.is_pi() {
                            let _ = protocol.pi_tick(&mut wire.stdin);
                        }
                        if protocol.done {
                            while wire.rx.try_recv().is_ok() {}
                            park_cancelled(wire, protocol, &binding, epoch);
                            return;
                        }
                    }
                    Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        if !matches!(wire.child.try_wait(), Ok(None)) {
                            return;
                        }
                        if protocol.request.kind.is_pi() {
                            let _ = protocol.pi_tick(&mut wire.stdin);
                            if protocol.done {
                                park_cancelled(wire, protocol, &binding, epoch);
                                return;
                            }
                        }
                    }
                }
            }
        };
        if let Some(owner) = owner {
            process::owned_by(owner, settle)
        } else {
            settle()
        }
    });
}

fn park_cancelled(wire: Wire, protocol: Protocol, binding: &Binding, epoch: u64) {
    // Hold the invalidation lock through insertion: a cold replacement or a
    // forgotten binding must not race an old retirement back into the pool.
    let epochs = epochs().lock().unwrap();
    if epochs.get(binding).copied().unwrap_or_default() == epoch {
        put(wire, protocol);
    }
}

pub fn discard_worktree(path: &Path) {
    let root = path.to_string_lossy();
    idle_pool().lock().unwrap().retain(|p| {
        !crate::files::is_equal_or_inside(&p.protocol.request.cwd.to_string_lossy(), &root)
    });
    for (binding, epoch) in epochs().lock().unwrap().iter_mut() {
        if crate::files::is_equal_or_inside(&binding.cwd.to_string_lossy(), &root) {
            *epoch += 1;
        }
    }
}

pub(super) fn forget_session(kind: Kind, session: &str, account: &str, cwd: &Path) {
    let binding = Binding {
        kind,
        session: Some(session.into()),
        account: account.into(),
        cwd: cwd.into(),
    };
    *epochs().lock().unwrap().entry(binding.clone()).or_default() += 1;
    let retired = {
        let mut pool = idle_pool().lock().unwrap();
        let mut retired = Vec::new();
        let mut ix = 0;
        while ix < pool.len() {
            if Binding::request(&pool[ix].protocol.request) == binding {
                retired.push(pool.remove(ix));
            } else {
                ix += 1;
            }
        }
        retired
    };
    if !retired.is_empty() {
        thread::spawn(move || drop(retired));
    }
}

/// A rewind changes provider context independently of the next launch options.
/// Evict every warm configuration for that binding, including an older model
/// or permission mode which the exact launch-key lookup would miss.
pub(super) fn discard_session(request: &Request) {
    *epochs()
        .lock()
        .unwrap()
        .entry(Binding::request(request))
        .or_default() += 1;
    idle_pool().lock().unwrap().retain(|parked| {
        let old = &parked.protocol.request;
        !(old.kind == request.kind
            && old.provider_id == request.provider_id
            && old.cwd == request.cwd
            && old.settings.account.id == request.settings.account.id)
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn parked_keys_separate_mono_identity_and_private_storage_from_regular_sessions() {
        let mut request = Request {
            kind: Kind::Codex,
            binary: PathBuf::from("codex"),
            cwd: PathBuf::from("/project"),
            prompt: "hello".into(),
            provider_id: Some("saved-thread".into()),
            model: None,
            settings: Settings::default(),
        };
        let regular = key(&request);
        request.settings.mono = Some(crate::agent::MonoContext {
            mono: crate::mono::Mono {
                id: "first-mono".into(),
                ..Default::default()
            },
            root: PathBuf::from("/desktop/monos"),
            executable: PathBuf::from("monocode"),
        });
        let first = key(&request);
        assert_ne!(regular, first);
        request.settings.mono.as_mut().unwrap().mono.id = "other-mono".into();
        assert_ne!(first, key(&request));
        request.settings.mono.as_mut().unwrap().mono.id = "first-mono".into();
        request.settings.mono.as_mut().unwrap().root = PathBuf::from("/isolated/monos");
        assert_ne!(first, key(&request));
    }

    #[test]
    fn reuses_only_the_same_conversation_and_launch_configuration() {
        const CHILD: &str = "MONOCODE_PARKED_REUSE_TEST_CHILD";
        if std::env::var_os(CHILD).is_none() {
            // The idle limit and pool are process-wide. Other provider tests
            // must not park competing children while this test checks reuse.
            let output = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "provider::parked::tests::reuses_only_the_same_conversation_and_launch_configuration",
                    "--nocapture",
                ])
                .env(CHILD, "1")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr),
            );
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let binary = dir.path().join("provider");
        let trace = dir.path().join("starts");
        std::fs::write(
            &binary,
            format!(
                r#"#!/usr/bin/env python3
import json,os,sys
with open({:?},'a') as f: f.write(str(os.getpid())+'\n')
def send(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 v=json.loads(line)
 if v.get('id')==1: send({{'id':1,'result':{{}}}})
 elif v.get('id')==2: send({{'id':2,'result':{{'thread':{{'id':'settings-thread'}}}}}})
 elif v.get('id')==3:
  send({{'method':'item/agentMessage/delta','params':{{'itemId':'answer','delta':'ok'}}}})
  send({{'method':'turn/completed','params':{{'turn':{{'status':'completed'}}}}}})
"#,
                trace.to_str().unwrap()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        configure(1);
        let mut request = Request {
            kind: Kind::Codex,
            binary,
            cwd: dir.path().into(),
            prompt: "hello".into(),
            provider_id: None,
            model: None,
            settings: Settings::default(),
        };
        run(
            request.clone(),
            Arc::new(AtomicBool::new(false)),
            |_| Ok(()),
        )
        .unwrap();
        request.provider_id = Some("settings-thread".into());
        run(
            request.clone(),
            Arc::new(AtomicBool::new(false)),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&trace).unwrap().lines().count(), 1);
        request.model = Some("different-model".into());
        run(
            request.clone(),
            Arc::new(AtomicBool::new(false)),
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&trace).unwrap().lines().count(), 2);
        let original = key(&request);
        request.settings.account.id = "isolated-account".into();
        assert_ne!(original, key(&request));
        request.settings.account = Default::default();
        request.cwd = dir.path().join("other");
        assert_ne!(original, key(&request));
        configure(0);
        idle_pool().lock().unwrap().clear();
    }

    /// A fake Antigravity server. `events` records what happened in order, and
    /// a lock the kernel frees on death catches two servers at once.
    const SERVER: &str = r#"#!/usr/bin/env python3
import fcntl, json, os, signal, struct, subprocess, sys, termios, threading, time
signal.alarm(45)  # Never outlive a failed test.
here = os.path.dirname(os.path.abspath(__file__))
path = lambda name: os.path.join(here, name)
def note(text):
    fd = os.open(path('events'), os.O_WRONLY | os.O_APPEND | os.O_CREAT)
    os.write(fd, f'{time.monotonic():.3f} {text}\n'.encode())
    os.close(fd)
def lock(name):
    held = open(path(name), 'a')
    try:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        note('overlap ' + name)
    return held
def wait_for(name):
    while not os.path.exists(path(name)):
        time.sleep(0.01)
held = lock('server.lock')
probe = lock('helper.lock')
probe.close()
note('start')
def send(value):
    print(json.dumps(dict(value, jsonrpc='2.0')), flush=True)
def update(text):
    send({'method': 'session/update', 'params': {'sessionId': session, 'update': {
        'sessionUpdate': 'agent_message_chunk', 'content': {'type': 'text', 'text': text}}}})
HELPER = '''
import fcntl, os, signal, sys, time
signal.alarm(45)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
held = open(os.path.join(sys.argv[1], 'helper.lock'), 'a')
fcntl.flock(held, fcntl.LOCK_EX)
open(os.path.join(sys.argv[1], 'helper-ready'), 'w').close()
while not os.path.exists(os.path.join(sys.argv[1], 'release')):
    time.sleep(0.01)
'''
def helper(**options):
    subprocess.Popen([sys.executable, '-I', '-c', HELPER, here], stdin=subprocess.DEVNULL, **options)
    wait_for('helper-ready')
def stubborn():
    signal.signal(signal.SIGTERM, lambda *_: note('term'))
    while True:
        time.sleep(0.05)
def stop_reading():
    # A full pipe stays the same size, with the client still blocked writing.
    size, same = 0, 0
    while size < 4096 or same < 20:
        time.sleep(0.01)
        now = struct.unpack('i', fcntl.ioctl(0, termios.FIONREAD, b'\0' * 4))[0]
        size, same = now, same + 1 if now == size else 0
    note('blocked')
    stubborn()
session, prompt, mode = 's', None, ''
for line in sys.stdin:
    v = json.loads(line)
    method = v.get('method')
    if method == 'initialize':
        send({'id': v['id'], 'result': {'protocolVersion': 1}})
    elif method in ('session/new', 'session/resume'):
        session = v['params'].get('sessionId', 's')
        send({'id': v['id'], 'result': {'sessionId': session}})
    elif method == 'session/prompt':
        # A new session's first prompt leads with Monocode's context.
        text = v['params']['prompt'][0]['text'].split('[User message]\n')[-1]
        prompt, mode = v['id'], text.split()[0]
        note('prompt ' + mode)
        if mode == 'helper':
            helper(stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif mode == 'escaped':
            helper(start_new_session=True)
        elif mode == 'stubborn':
            signal.signal(signal.SIGTERM, lambda *_: note('term'))
        update('working')
        if mode in ('finish', 'linger'):
            send({'id': prompt, 'result': {'stopReason': 'end_turn'}})
    elif method == 'session/cancel':
        note('cancel')
        if mode == 'settle':
            # The same id as the client's prompt: a request, not its response.
            send({'id': prompt, 'method': 'session/request_permission',
                  'params': {'sessionId': session, 'toolCall': {'toolCallId': 't', 'title': 'Run'}}})
        elif mode in ('slow', 'late'):
            def reply(pause=1.2 if mode == 'slow' else 3.4):
                time.sleep(pause)
                note('replied')
                send({'id': prompt, 'result': {'stopReason': 'cancelled'}})
            threading.Thread(target=reply).start()
        elif mode == 'crash':
            os._exit(1)
        elif mode == 'close':
            note('closing')
            sys.stdout.flush()
            os.close(1)
        elif mode == 'flood':
            def flood():
                while True:
                    update('x' * 4096)
            threading.Thread(target=flood, daemon=True).start()
    elif method is None and v.get('id') == prompt and mode == 'settle':
        note('permission ' + v['result']['outcome']['outcome'])
        send({'id': prompt, 'result': {'stopReason': 'cancelled'}})
        note('replied')
    elif 'id' in v:
        send({'id': v['id'], 'result': {}})
        # The last request before the prompt.
        if method == 'session/set_mode' and os.path.exists(path('stop-reading')):
            os.remove(path('stop-reading'))
            stop_reading()
note('eof')
if mode == 'stubborn':
    stubborn()
if mode == 'linger':
    time.sleep(0.6)
note('exit')
"#;

    /// Runs a test in its own process, where nothing can reach real provider
    /// data and the process-wide pool and owners are its own.
    fn isolated(name: &str, test: impl FnOnce()) {
        const CHILD: &str = "MONOCODE_PARKED_ISOLATED_TEST";
        if std::env::var(CHILD).is_ok_and(|running| running == name) {
            thread::spawn(|| {
                thread::sleep(Duration::from_secs(40));
                eprintln!("the test did not finish");
                std::process::exit(101);
            });
            return test();
        }
        let home = tempfile::tempdir().unwrap();
        let test = format!("provider::parked::tests::{name}");
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", &test, "--nocapture"])
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap())
            .env("TMPDIR", home.path())
            .env(CHILD, name);
        for key in [
            "HOME",
            "USERPROFILE",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_STATE_HOME",
            "XDG_CACHE_HOME",
            "GEMINI_CLI_HOME",
        ] {
            command.env(key, home.path());
        }
        let output = command.output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr),
        );
    }

    struct Server(tempfile::TempDir);
    impl Server {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("agy"), SERVER).unwrap();
            let mode = std::fs::Permissions::from_mode(0o700);
            std::fs::set_permissions(dir.path().join("agy"), mode).unwrap();
            // This process's `HOME` is already temporary; say so again for
            // every provider it starts.
            assert!(std::env::temp_dir().starts_with(std::env::var("HOME").unwrap()));
            Self(dir)
        }
        fn request(&self, session: &str, prompt: &str) -> Request {
            let home = self.0.path().to_str().unwrap().to_owned();
            Request {
                kind: Kind::Antigravity,
                binary: self.0.path().join("agy"),
                cwd: self.0.path().into(),
                prompt: prompt.into(),
                provider_id: Some(session.into()),
                model: None,
                settings: Settings {
                    environment: ["HOME", "USERPROFILE", "GEMINI_CLI_HOME"]
                        .map(|key| (key.to_owned(), home.clone()))
                        .into(),
                    ..Default::default()
                },
            }
        }
        /// Each event, with the server's clock in seconds.
        fn timed(&self) -> Vec<(f64, String)> {
            std::fs::read_to_string(self.0.path().join("events"))
                .unwrap_or_default()
                .lines()
                .map(|line| {
                    let (at, event) = line.split_once(' ').unwrap();
                    (at.parse().unwrap(), event.to_owned())
                })
                .collect()
        }
        fn events(&self) -> Vec<String> {
            self.timed().into_iter().map(|(_, event)| event).collect()
        }
        fn at(&self, event: &str) -> f64 {
            let timed = self.timed();
            let found = timed.iter().find(|(_, e)| e == event);
            found.unwrap_or_else(|| panic!("no {event} in {timed:?}")).0
        }
        fn wait_for(&self, event: &str) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !self.events().iter().any(|e| e == event) {
                assert!(Instant::now() < deadline, "{event}: {:?}", self.events());
                thread::sleep(Duration::from_millis(5));
            }
        }
        fn starts(&self) -> usize {
            self.events().iter().filter(|e| *e == "start").count()
        }
        fn cancel_to_next_start(&self) -> f64 {
            let timed = self.timed();
            let starts: Vec<_> = timed.iter().filter(|(_, event)| event == "start").collect();
            assert!(starts.len() >= 2, "expected at least 2 starts in {timed:?}");
            starts[1].0 - self.at("cancel")
        }
        /// Two servers, or a server and an old helper, never ran together.
        fn assert_no_overlap(&self) {
            let events = self.events();
            assert!(
                !events.iter().any(|e| e.starts_with("overlap")),
                "{events:?}"
            );
        }
        fn touch(&self, name: &str) {
            std::fs::write(self.0.path().join(name), "").unwrap();
        }
    }
    fn start(request: Request) -> Result<(), String> {
        run(request, Arc::new(AtomicBool::new(false)), |_| Ok(()))
    }
    /// Stops the turn at its first text, and checks that Stop was immediate.
    fn stop(request: Request) {
        let cancel = Arc::new(AtomicBool::new(false));
        let on_text = cancel.clone();
        let mut stopped = None;
        let result = run(request, cancel, |events| {
            if events.iter().any(|event| matches!(event, Event::Text(_))) {
                stopped = Some(Instant::now());
                on_text.store(true, Ordering::Relaxed);
            }
            Ok(())
        });
        assert_eq!(result.unwrap_err(), "Stopped");
        assert!(stopped.unwrap().elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn stop_answers_a_late_request_with_the_prompts_id_and_never_parks() {
        isolated(
            "stop_answers_a_late_request_with_the_prompts_id_and_never_parks",
            || {
                let server = Server::new();
                configure(1);
                stop(server.request("s", "settle"));
                start(server.request("s", "finish")).unwrap();
                server.assert_no_overlap();
                assert_eq!(
                    server.events()[..9],
                    [
                        "start",
                        "prompt settle",
                        "cancel",
                        "permission cancelled",
                        "replied",
                        "eof",
                        "exit",
                        "start",
                        "prompt finish",
                    ]
                );
            },
        );
    }

    #[test]
    fn a_prompt_during_the_grace_waits_without_cutting_it_short() {
        isolated(
            "a_prompt_during_the_grace_waits_without_cutting_it_short",
            || {
                let server = Server::new();
                configure(1);
                stop(server.request("s", "slow"));
                // None of these make it a different conversation, or free it.
                discard_worktree(server.0.path());
                let account = crate::accounts::DEFAULT;
                forget_session(Kind::Antigravity, "s", account, server.0.path());
                let mut next = server.request("s", "finish");
                next.model = Some("other-model".into());
                next.settings.effort = Some("high".into());
                next.cwd = std::env::temp_dir();
                discard_session(&next);
                start(next).unwrap();
                server.assert_no_overlap();
                assert_eq!(
                    server.events()[..7],
                    [
                        "start",
                        "prompt slow",
                        "cancel",
                        "replied",
                        "eof",
                        "exit",
                        "start"
                    ]
                );
            },
        );
    }

    #[test]
    fn a_reply_after_the_grace_cannot_reach_the_next_turn() {
        isolated("a_reply_after_the_grace_cannot_reach_the_next_turn", || {
            let server = Server::new();
            configure(1);
            stop(server.request("s", "late"));
            start(server.request("s", "finish")).unwrap();
            server.assert_no_overlap();
            let grace = server.at("eof") - server.at("cancel");
            assert!((2.5..4.0).contains(&grace), "{grace}");
            assert_eq!(server.starts(), 2);
        });
    }

    #[test]
    fn a_reply_received_before_stop_is_not_waited_for() {
        isolated("a_reply_received_before_stop_is_not_waited_for", || {
            let server = Server::new();
            configure(1);
            let cancel = Arc::new(AtomicBool::new(false));
            let on_done = cancel.clone();
            let _ = run(server.request("s", "finish"), cancel, |events| {
                if events.contains(&Event::Done) {
                    on_done.store(true, Ordering::Relaxed);
                }
                Ok(())
            });
            assert!(idle_pool().lock().unwrap().is_empty());
            start(server.request("s", "finish")).unwrap();
            server.assert_no_overlap();
            assert_eq!(server.starts(), 2);
            let wait = server.at("eof") - server.at("cancel");
            assert!(wait < 1.0, "{wait}");
        });
    }

    #[test]
    fn a_server_that_ignores_everything_is_killed_before_the_next_starts() {
        isolated(
            "a_server_that_ignores_everything_is_killed_before_the_next_starts",
            || {
                let server = Server::new();
                configure(1);
                stop(server.request("s", "stubborn"));
                start(server.request("s", "finish")).unwrap();
                let total = server.cancel_to_next_start();
                assert!(total < 10.0, "{total}");
                server.assert_no_overlap();
                assert_eq!(
                    server.events()[..6],
                    ["start", "prompt stubborn", "cancel", "eof", "term", "start"]
                );
            },
        );
    }

    #[test]
    fn constant_output_cannot_extend_the_grace() {
        isolated("constant_output_cannot_extend_the_grace", || {
            let server = Server::new();
            configure(1);
            stop(server.request("s", "flood"));
            start(server.request("s", "finish")).unwrap();
            server.assert_no_overlap();
            let starts: Vec<_> = server
                .timed()
                .into_iter()
                .filter(|(_, event)| event == "start")
                .collect();
            let total = starts[1].0 - server.at("cancel");
            assert!((2.5..9.0).contains(&total), "{total}");
        });
    }

    #[test]
    fn blocked_stdin_delays_neither_stop_nor_the_kill() {
        isolated("blocked_stdin_delays_neither_stop_nor_the_kill", || {
            let server = Server::new();
            // Answers the handshake, then never reads the oversized prompt. It
            // reports `blocked` only once the pipe is full.
            server.touch("stop-reading");
            configure(1);
            let cancel = Arc::new(AtomicBool::new(false));
            let request = server.request("s", &"x".repeat(1 << 20));
            let turn_cancel = cancel.clone();
            let turn = thread::spawn(move || run(request, turn_cancel, |_| Ok(())));
            server.wait_for("blocked");
            assert!(!turn.is_finished());
            let stopped = Instant::now();
            cancel.store(true, Ordering::Relaxed);
            assert_eq!(turn.join().unwrap().unwrap_err(), "Stopped");
            assert!(stopped.elapsed() < Duration::from_secs(1));
            start(server.request("s", "finish")).unwrap();
            let total = stopped.elapsed();
            assert!(total < Duration::from_secs(10), "{total:?}");
            server.assert_no_overlap();
            assert_eq!(server.events()[..4], ["start", "blocked", "term", "start"]);
        });
    }

    #[test]
    fn a_crash_or_closed_output_ends_the_grace() {
        isolated("a_crash_or_closed_output_ends_the_grace", || {
            for mode in ["crash", "close"] {
                let server = Server::new();
                configure(1);
                stop(server.request(mode, mode));
                start(server.request(mode, "finish")).unwrap();
                let total = server.cancel_to_next_start();
                assert!(total < 2.8, "{mode}: {total}");
                server.assert_no_overlap();
                assert_eq!(server.starts(), 2);
            }
        });
    }

    #[test]
    fn waiting_turns_start_one_at_a_time_and_can_be_cancelled() {
        isolated(
            "waiting_turns_start_one_at_a_time_and_can_be_cancelled",
            || {
                let server = Server::new();
                configure(0);
                stop(server.request("s", "slow"));
                let cancel = Arc::new(AtomicBool::new(false));
                let cancelled = {
                    let (request, cancel) = (server.request("s", "finish"), cancel.clone());
                    thread::spawn(move || run(request, cancel, |_| Ok(())))
                };
                let waiting: Vec<_> = ["finish", "linger"]
                    .map(|prompt| server.request("s", prompt))
                    .into_iter()
                    .map(|request| thread::spawn(move || start(request)))
                    .collect();
                server.wait_for("cancel");
                thread::sleep(Duration::from_millis(100));
                let at = Instant::now();
                cancel.store(true, Ordering::Relaxed);
                assert_eq!(cancelled.join().unwrap().unwrap_err(), "Stopped");
                assert!(at.elapsed() < Duration::from_secs(1));
                for turn in waiting {
                    turn.join().unwrap().unwrap();
                }
                server.assert_no_overlap();
                assert_eq!(server.starts(), 3);
            },
        );
    }

    #[test]
    fn a_turn_still_running_is_neither_joined_nor_interrupted() {
        isolated(
            "a_turn_still_running_is_neither_joined_nor_interrupted",
            || {
                let server = Server::new();
                configure(1);
                let cancel = Arc::new(AtomicBool::new(false));
                let running = {
                    let (request, cancel) = (server.request("s", "stays"), cancel.clone());
                    thread::spawn(move || run(request, cancel, |_| Ok(())))
                };
                server.wait_for("prompt stays");
                assert_eq!(start(server.request("s", "finish")).unwrap_err(), IN_USE);
                assert_eq!(server.events(), ["start", "prompt stays"]);
                cancel.store(true, Ordering::Relaxed);
                assert_eq!(running.join().unwrap().unwrap_err(), "Stopped");
            },
        );
    }

    #[test]
    fn replacing_a_parked_server_waits_for_it_to_exit() {
        isolated("replacing_a_parked_server_waits_for_it_to_exit", || {
            let server = Server::new();
            configure(1);
            start(server.request("s", "linger")).unwrap();
            start(server.request("s", "linger")).unwrap();
            assert_eq!(server.starts(), 1, "the same settings reuse the server");
            let mut next = server.request("s", "finish");
            next.model = Some("other-model".into());
            next.cwd = std::env::temp_dir();
            start(next).unwrap();
            server.assert_no_overlap();
            assert_eq!(
                server.events()[..6],
                [
                    "start",
                    "prompt linger",
                    "prompt linger",
                    "eof",
                    "exit",
                    "start"
                ]
            );
        });
    }

    #[test]
    fn a_new_conversation_is_owned_before_its_id_is_published() {
        isolated(
            "a_new_conversation_is_owned_before_its_id_is_published",
            || {
                let server = Server::new();
                configure(1);
                let cancel = Arc::new(AtomicBool::new(false));
                let on_text = cancel.clone();
                let mut first = server.request("unused", "slow");
                first.provider_id = None;
                let mut owned = false;
                let result = run(first, cancel, |events| {
                    if events.contains(&Event::SessionId("s".into())) {
                        owned = owners().owner("s").is_some();
                    }
                    if events.iter().any(|event| matches!(event, Event::Text(_))) {
                        on_text.store(true, Ordering::Relaxed);
                    }
                    Ok(())
                });
                assert_eq!(result.unwrap_err(), "Stopped");
                assert!(owned);
                start(server.request("s", "finish")).unwrap();
                server.assert_no_overlap();
                assert_eq!(
                    server.events()[2..7],
                    ["cancel", "replied", "eof", "exit", "start"]
                );
            },
        );
    }

    #[test]
    fn a_resumed_turn_cannot_switch_to_a_conversation_in_use() {
        let first = Lease::new(&mut owners(), Some("claim-first"));
        let second = Lease::new(&mut owners(), Some("claim-second"));
        assert_eq!(second.claim("claim-first", true).unwrap_err(), IN_USE);
        second.claim("claim-second", true).unwrap();
        drop(first);
        second.claim("claim-first", true).unwrap();
        assert!(second.owns("claim-first") && second.owns("claim-second"));
        drop(second);
        assert!(owners().owner("claim-first").is_none());
    }

    #[test]
    fn helpers_in_the_group_are_gone_before_the_next_start() {
        isolated(
            "helpers_in_the_group_are_gone_before_the_next_start",
            || {
                let server = Server::new();
                configure(1);
                stop(server.request("s", "helper"));
                // Takes the helper's lock too, or records an overlap.
                start(server.request("s", "finish")).unwrap();
                server.assert_no_overlap();
                assert_eq!(server.starts(), 2);
            },
        );
    }

    #[test]
    fn an_unconfirmed_exit_is_an_error_until_the_helper_closes() {
        isolated(
            "an_unconfirmed_exit_is_an_error_until_the_helper_closes",
            || {
                let server = Server::new();
                configure(1);
                // This helper left the group but still holds the output pipes.
                stop(server.request("s", "escaped"));
                let at = Instant::now();
                assert_eq!(
                    start(server.request("s", "finish")).unwrap_err(),
                    UNCONFIRMED
                );
                assert!(at.elapsed() < Duration::from_secs(10));
                // The next try fails at once, and still starts nothing.
                let at = Instant::now();
                assert_eq!(
                    start(server.request("s", "finish")).unwrap_err(),
                    UNCONFIRMED
                );
                assert!(at.elapsed() < Duration::from_secs(1));
                assert_eq!(server.starts(), 1);
                // Another conversation is not affected.
                let other = Server::new();
                start(other.request("other", "finish")).unwrap();

                server.touch("release");
                let deadline = Instant::now() + Duration::from_secs(5);
                while owners().owner("s").is_some() {
                    assert!(
                        Instant::now() < deadline,
                        "the conversation never recovered"
                    );
                    thread::sleep(Duration::from_millis(10));
                }
                start(server.request("s", "finish")).unwrap();
                server.assert_no_overlap();
                assert_eq!(server.starts(), 2);
            },
        );
    }

    #[test]
    fn other_conversations_and_providers_are_not_delayed() {
        isolated("other_conversations_and_providers_are_not_delayed", || {
            let (server, other) = (Server::new(), Server::new());
            configure(1);
            stop(server.request("s", "stubborn"));
            start(other.request("other", "finish")).unwrap();
            // Another provider may use the same id, and takes no lease.
            let binary = server.0.path().join("codex");
            std::fs::write(
                &binary,
                r#"#!/usr/bin/env python3
import json, sys
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
    id = json.loads(line).get('id')
    if id == 1: send({'id': 1, 'result': {}})
    elif id == 2: send({'id': 2, 'result': {'thread': {'id': 's'}}})
    elif id == 3: send({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
"#,
            )
            .unwrap();
            let mode = std::fs::Permissions::from_mode(0o700);
            std::fs::set_permissions(&binary, mode).unwrap();
            let mut codex = server.request("s", "hello");
            codex.kind = Kind::Codex;
            codex.binary = binary;
            start(codex).unwrap();
            {
                let pool = idle_pool().lock().unwrap();
                let parked = pool.iter().find(|p| p.protocol.request.kind == Kind::Codex);
                let wire = &parked.expect("Codex still parks").wire;
                assert!(wire.lease.is_none() && wire.stdin.cancel.is_none());
            }
            // Both finished while the stopped server was still shutting down.
            assert!(owners().owner("s").is_some());
            start(server.request("s", "finish")).unwrap();
            server.assert_no_overlap();
            idle_pool().lock().unwrap().clear();
        });
    }

    #[test]
    fn a_failed_start_or_a_panic_frees_the_conversation() {
        isolated("a_failed_start_or_a_panic_frees_the_conversation", || {
            let server = Server::new();
            configure(1);
            let mut missing = server.request("s", "finish");
            missing.binary = server.0.path().join("missing");
            assert!(start(missing).unwrap_err().contains("Cannot start"));
            assert!(owners().owner("s").is_none());

            let request = server.request("s", "linger");
            let turn = thread::spawn(move || {
                run(request, Arc::new(AtomicBool::new(false)), |events| {
                    assert!(!events.iter().any(|event| matches!(event, Event::Text(_))));
                    Ok(())
                })
            });
            assert!(turn.join().is_err());
            start(server.request("s", "finish")).unwrap();
            server.assert_no_overlap();
            assert_eq!(server.starts(), 2);
        });
    }

    #[test]
    fn a_waiting_start_finishes_an_exit_nothing_else_is_watching() {
        isolated(
            "a_waiting_start_finishes_an_exit_nothing_else_is_watching",
            || {
                let server = Server::new();
                let mut command = Command::new("/bin/sh");
                command
                    .args(["-c", "trap '' TERM; while :; do sleep 0.05; done"])
                    .stdin(Stdio::null());
                process::isolate(&mut command);
                let child = command.spawn().unwrap();
                let pid = child.id() as libc::pid_t;
                // As if the retirement thread had failed to start.
                let lease = Lease::new(&mut owners(), Some("s"));
                owners().live.get_mut(&lease.0).unwrap().retiring = Some(Retiring {
                    child,
                    readers: Vec::new(),
                    held: None,
                    closed: Instant::now(),
                    reaped: false,
                    terminated: false,
                    swept: false,
                });
                std::mem::forget(lease);
                start(server.request("s", "finish")).unwrap();
                assert_eq!(unsafe { libc::kill(-pid, 0) }, -1);
                assert_eq!(leader(pid), Leader::Collected);
            },
        );
    }

    #[test]
    fn quitting_stops_the_old_server_and_the_turn_waiting_for_it() {
        isolated(
            "quitting_stops_the_old_server_and_the_turn_waiting_for_it",
            || {
                let server = Server::new();
                configure(1);
                stop(server.request("s", "stubborn"));
                let request = server.request("s", "finish");
                let waiting = thread::spawn(move || start(request));
                server.wait_for("cancel");
                let at = Instant::now();
                process::shutdown_all();
                assert!(at.elapsed() < Duration::from_secs(5));
                assert_eq!(waiting.join().unwrap().unwrap_err(), QUITTING);
                let deadline = Instant::now() + Duration::from_secs(5);
                while owners().owner("s").is_some() {
                    assert!(Instant::now() < deadline);
                    thread::sleep(Duration::from_millis(10));
                }
                assert_eq!(server.starts(), 1);
            },
        );
    }

    #[test]
    fn looking_at_a_child_never_reaps_it_or_mistakes_a_stranger() {
        let mut child = Command::new("/bin/cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id() as libc::pid_t;
        assert_eq!(leader(pid), Leader::Running);
        drop(child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while leader(pid) == Leader::Running {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(leader(pid), Leader::Exited);
        assert_eq!(leader(pid), Leader::Exited);
        assert!(child.wait().unwrap().success());
        assert_eq!(leader(pid), Leader::Collected);
        // A process that isn't our child is never reported as exited.
        assert_eq!(leader(unsafe { libc::getppid() }), Leader::Collected);
    }
}
