//! Whether the active GitHub CLI account has starred PulseCode, and starring it.

pub const REPOSITORY_URL: &str = "https://pulsecode-one.vercel.app";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StarStatus {
    Starred,
    NotStarred,
    /// `gh` is missing, signed out or offline; the prompt stays out of the way.
    Unavailable,
}

/// Blocks on `gh`; call from a background task.
pub fn status() -> StarStatus {
    StarStatus::Unavailable
}

/// Blocks on `gh`; call from a background task.
pub fn star() -> Result<(), String> {
    Err("Star prompt is disabled.".to_string())
}

#[cfg(test)]
fn status_from_result(result: Result<String, String>) -> StarStatus {
    match result {
        Ok(_) => StarStatus::Starred,
        Err(error) if error.contains("HTTP 404") => StarStatus::NotStarred,
        Err(_) => StarStatus::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_a_missing_star_from_an_unavailable_check() {
        assert_eq!(status_from_result(Ok(String::new())), StarStatus::Starred);
        assert_eq!(
            status_from_result(Err("gh: Not Found (HTTP 404)".into())),
            StarStatus::NotStarred
        );
        assert_eq!(
            status_from_result(Err("GitHub CLI is not installed".into())),
            StarStatus::Unavailable
        );
    }
}
