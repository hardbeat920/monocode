//! Capture a local stack dump when the main window stops answering messages.
//!
//! This deliberately uses only Windows APIs and the app's data directory: no
//! service, network request, or paid crash reporter. A healthy app pays for one
//! `WM_NULL` probe per second; a dump is written only after five seconds without
//! a reply, and only the newest three reports are kept.
//!
//! Run `~*k` in WinDbg (free) to see every thread's stack in the `.dmp`, then
//! `!analyze -v` for the automatic analysis.

use std::{
    fs, io,
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    ptr, thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use windows_sys::Win32::{
    Foundation::{HANDLE, HWND},
    System::{
        Diagnostics::Debug::{MiniDumpNormal, MiniDumpWithThreadInfo, MiniDumpWriteDump},
        Threading::GetCurrentProcess,
    },
    UI::WindowsAndMessaging::{IsWindow, SendMessageTimeoutW, SMTO_BLOCK, WM_NULL},
};

const PERIOD: Duration = Duration::from_secs(1);
const PROBE_TIMEOUT_MS: u32 = 1_000;
const STALL: Duration = Duration::from_secs(5);
const MAX_REPORTS: usize = 3;
const REPORT_PREFIX: &str = "ui-hang-";

pub fn start(hwnd: HWND, data_dir: PathBuf) {
    let hwnd = hwnd as usize;
    let directory = crate::diagnostics::hang_reports_dir(&data_dir);
    if let Err(error) = thread::Builder::new()
        .name("ui-watchdog".into())
        .spawn(move || run(hwnd as HWND, directory))
    {
        eprintln!("Could not start UI watchdog: {error}");
    }
}

fn run(hwnd: HWND, directory: PathBuf) {
    let started = std::time::Instant::now();
    let mut watch = Watch::default();
    loop {
        if unsafe { IsWindow(hwnd) } == 0 {
            return;
        }
        let before = std::time::Instant::now();
        let mut result = 0;
        let responsive = unsafe {
            SendMessageTimeoutW(
                hwnd,
                WM_NULL,
                0,
                0,
                SMTO_BLOCK,
                PROBE_TIMEOUT_MS,
                &mut result,
            ) != 0
        };
        let elapsed = before.elapsed();
        if watch.poll(started.elapsed(), responsive, elapsed) {
            capture(&directory, hwnd, watch.stalled);
        }
        // A failed probe already waited a second. Probe again promptly so the
        // five-second threshold is close to five seconds, not ten.
        thread::sleep(if responsive {
            PERIOD
        } else {
            Duration::from_millis(100)
        });
    }
}

#[derive(Default)]
struct Watch {
    last_poll: Option<Duration>,
    stalled: Duration,
    reported: bool,
}

impl Watch {
    fn poll(&mut self, now: Duration, responsive: bool, elapsed: Duration) -> bool {
        // A suspended process must not turn the sleep itself into a report.
        if self
            .last_poll
            .is_some_and(|last| now.saturating_sub(last) > PERIOD * 3)
        {
            self.stalled = Duration::ZERO;
            self.reported = false;
        }
        self.last_poll = Some(now);

        if responsive {
            self.stalled = Duration::ZERO;
            self.reported = false;
            return false;
        }

        self.stalled += elapsed.max(PERIOD);
        if self.stalled >= STALL && !self.reported {
            self.reported = true;
            return true;
        }
        false
    }
}

fn capture(directory: &Path, hwnd: HWND, stalled: Duration) {
    if let Err(error) = fs::create_dir_all(directory) {
        eprintln!("Could not create hang report directory: {error}");
        return;
    }
    if let Err(error) = prune(directory) {
        eprintln!("Could not prune old hang reports: {error}");
    }

    let (dump_path, text_path) = report_paths(directory);
    let dump = write_dump(&dump_path);
    let mut body = format!(
        "PulseCode UI hang\n\
         pid: {}\n\
         hwnd: 0x{:x}\n\
         version: {}\n\
         unix time: {}\n\
         no WM_NULL reply for at least {}s\n\
         dump: {}\n\n\
         Open the .dmp in WinDbg (free), run `~*k` for all thread stacks, \
         then `!analyze -v`. Upload nothing; this file stays local.\n",
        std::process::id(),
        hwnd as usize,
        env!("CARGO_PKG_VERSION"),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        stalled.as_secs(),
        dump_path.display(),
    );
    if let Err(error) = &dump {
        let _ = fs::remove_file(&dump_path);
        body.push_str(&format!("\ndump error: {error}\n"));
    }
    if let Err(error) = fs::write(&text_path, body) {
        eprintln!("Could not write hang report: {error}");
    }
    if let Some(data_dir) = directory.parent() {
        let _ = crate::diagnostics::append_local_log(
            data_dir,
            "error",
            &format!(
                "UI hang detected: pid={} stalled={}s report={}",
                std::process::id(),
                stalled.as_secs(),
                text_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("ui-hang")
            ),
        );
    }
}

fn write_dump(path: &Path) -> io::Result<()> {
    let file = fs::File::create(path)?;
    let written = unsafe {
        MiniDumpWriteDump(
            GetCurrentProcess(),
            std::process::id(),
            file.as_raw_handle() as HANDLE,
            MiniDumpNormal | MiniDumpWithThreadInfo,
            ptr::null(),
            ptr::null(),
            ptr::null(),
        )
    };
    if written == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn report_paths(directory: &Path) -> (PathBuf, PathBuf) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let base = format!(
        "{REPORT_PREFIX}{}-{:09}-{}",
        now.as_secs(),
        now.subsec_nanos(),
        std::process::id()
    );
    (
        directory.join(format!("{base}.dmp")),
        directory.join(format!("{base}.txt")),
    )
}

/// Leave room for the new report while keeping the newest reports available.
fn prune(directory: &Path) -> io::Result<()> {
    let mut bases = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if let Some(stem) = name
            .strip_suffix(".dmp")
            .or_else(|| name.strip_suffix(".txt"))
        {
            if stem.starts_with(REPORT_PREFIX) {
                bases.push(stem.to_string());
            }
        }
    }
    bases.sort();
    bases.dedup();

    let keep = MAX_REPORTS - 1;
    if bases.len() <= keep {
        return Ok(());
    }
    let remove = bases.len() - keep;
    for base in bases.into_iter().take(remove) {
        let _ = fs::remove_file(directory.join(format!("{base}.dmp")));
        let _ = fs::remove_file(directory.join(format!("{base}.txt")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(value: u64) -> Duration {
        Duration::from_secs(value)
    }

    #[test]
    fn a_stall_reports_once_and_rearms_after_the_ui_returns() {
        let mut watch = Watch::default();
        for second in 1..5 {
            assert!(!watch.poll(seconds(second), false, seconds(1)));
        }
        assert!(watch.poll(seconds(5), false, seconds(1)));
        assert!(!watch.poll(seconds(6), false, seconds(1)));

        assert!(!watch.poll(seconds(7), true, seconds(1)));
        for second in 8..12 {
            assert!(!watch.poll(seconds(second), false, seconds(1)));
        }
        assert!(watch.poll(seconds(12), false, seconds(1)));
    }

    #[test]
    fn a_sleep_gap_is_not_a_hang() {
        let mut watch = Watch::default();
        assert!(!watch.poll(seconds(1), false, seconds(1)));
        assert!(!watch.poll(seconds(600), false, seconds(1)));
        assert!(!watch.poll(seconds(601), false, seconds(1)));
    }

    #[test]
    fn a_self_dump_is_written() {
        let dir = std::env::temp_dir().join(format!(
            "pulsecode-dump-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ui-hang-test.dmp");
        write_dump(&path).unwrap();
        assert!(fs::metadata(&path).unwrap().len() > 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pruning_keeps_room_for_the_new_report() {
        let dir = std::env::temp_dir().join(format!(
            "pulsecode-hang-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        for index in 0..5 {
            let base = format!("{REPORT_PREFIX}000000000{index}-000000000-1");
            fs::write(dir.join(format!("{base}.dmp")), b"dump").unwrap();
            fs::write(dir.join(format!("{base}.txt")), b"text").unwrap();
        }
        prune(&dir).unwrap();
        let dumps = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "dmp"))
            .count();
        assert_eq!(dumps, MAX_REPORTS - 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
