//! Keeps the desktop from idle-sleeping while phones may connect. A sleeping
//! desktop answers nothing, which looks like a broken link from the phone.
use std::process::Child;

/// Holds the sleep assertion while alive.
#[derive(Default)]
pub(super) struct Awake(Option<Child>);

impl Awake {
    pub(super) fn supported() -> bool {
        cfg!(target_os = "macos")
    }

    /// Takes or releases the assertion; a no-op when already in that state.
    pub(super) fn set(&mut self, on: bool) {
        if !on {
            self.release();
            return;
        }
        if let Some(child) = &mut self.0 {
            if matches!(child.try_wait(), Ok(None)) {
                return;
            }
        }
        self.0 = Self::assert();
    }

    #[cfg(target_os = "macos")]
    fn assert() -> Option<Child> {
        // `-i` blocks idle sleep; `-w` ends the assertion if this app exits
        // without dropping it, so a crash never pins the Mac awake.
        std::process::Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &std::process::id().to_string()])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .ok()
    }

    #[cfg(not(target_os = "macos"))]
    fn assert() -> Option<Child> {
        None
    }

    fn release(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        self.release();
    }
}
