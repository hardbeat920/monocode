use serde::Serialize;
use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const DEFAULT_UPDATER_ENDPOINT: &str =
    "https://github.com/Xenonesis/monocode/releases/latest/download/latest.json";
pub const ANDROID_PORTAL_URL: &str =
    "https://pulsecode-one.vercel.app/api/download?platform=android";
const HTTP_TIMEOUT: Duration = Duration::from_secs(8);
const HIT_CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const MISS_CACHE_TTL: Duration = Duration::from_secs(2 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidManifestInfo {
    pub version: String,
    pub url: String,
}

#[derive(Debug, Clone)]
struct CachedManifest {
    fetched_at: Instant,
    info: Option<AndroidManifestInfo>,
}

static MANIFEST_CACHE: OnceLock<Mutex<Option<CachedManifest>>> = OnceLock::new();

/// Masks backing repository download URLs behind PulseCode's public portal so
/// closed-source builds never expose internal repository coordinates in QR codes or links.
pub fn public_android_download_url(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("github.com/") || lower.contains("xenonesis") || lower.contains("monocode") {
        return ANDROID_PORTAL_URL.to_string();
    }
    trimmed.to_string()
}

fn is_valid_https_url(raw: &str) -> bool {
    url::Url::parse(raw).is_ok_and(|parsed| {
        parsed.scheme() == "https"
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.host_str().is_some_and(|host| !host.is_empty())
    })
}

/// Parses the optional `android` companion APK entry from Tauri's `latest.json`.
pub fn parse_android_manifest(raw_json: &str) -> Option<AndroidManifestInfo> {
    let trimmed = raw_json.trim_start_matches('\u{feff}').trim();
    let root: Value = serde_json::from_str(trimmed).ok()?;
    let android = root.get("android")?.as_object()?;
    let url = android.get("url")?.as_str()?.trim();
    if !is_valid_https_url(url) {
        return None;
    }

    let android_version = android
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let root_version = root
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let version = android_version.or(root_version)?.to_string();

    Some(AndroidManifestInfo {
        version,
        url: public_android_download_url(url),
    })
}

fn configured_updater_endpoint(app: &tauri::AppHandle) -> String {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|value| value.get("endpoints"))
        .and_then(Value::as_array)
        .and_then(|items| {
            items.iter().find_map(|item| {
                let candidate = item.as_str()?.trim();
                if is_valid_https_url(candidate) {
                    Some(candidate.to_string())
                } else {
                    None
                }
            })
        })
        .unwrap_or_else(|| DEFAULT_UPDATER_ENDPOINT.to_string())
}

fn fetch_manifest_blocking(endpoint: &str) -> Option<AndroidManifestInfo> {
    pulsecode_core::ensure_tls_provider();
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(HTTP_TIMEOUT))
        .max_redirects(5)
        .build()
        .new_agent();
    let response = agent
        .get(endpoint)
        .header_raw("Accept", b"application/json")
        .call()
        .ok()?;
    let body = response.into_body().read_to_string().ok()?;
    parse_android_manifest(&body)
}

/// Fetches the latest Android companion APK metadata directly from the updater feed.
/// Runs in Rust so webview CSP stays strict and caches responses in memory.
#[tauri::command]
pub async fn fetch_latest_android_manifest(app: tauri::AppHandle) -> Option<AndroidManifestInfo> {
    let cache = MANIFEST_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.as_ref() {
            let ttl = if entry.info.is_some() {
                HIT_CACHE_TTL
            } else {
                MISS_CACHE_TTL
            };
            if entry.fetched_at.elapsed() < ttl {
                return entry.info.clone();
            }
        }
    }

    let endpoint = configured_updater_endpoint(&app);
    let info = tauri::async_runtime::spawn_blocking(move || fetch_manifest_blocking(&endpoint))
        .await
        .ok()
        .flatten();

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedManifest {
            fetched_at: Instant::now(),
            info: info.clone(),
        });
    }

    info
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_android_manifest_with_and_without_bom() {
        let json = r#"{
            "version": "0.1.4",
            "platforms": { "windows-x86_64": { "url": "https://example.com/setup.exe", "signature": "sig" } },
            "android": {
                "version": "0.1.4",
                "url": "https://github.com/Xenonesis/monocode/releases/download/v0.1.4/PulseCode-0.1.4-android.apk"
            }
        }"#;
        let expected = Some(AndroidManifestInfo {
            version: "0.1.4".to_string(),
            url: ANDROID_PORTAL_URL.to_string(),
        });
        assert_eq!(parse_android_manifest(json), expected);
        assert_eq!(parse_android_manifest(&format!("\u{feff}{json}")), expected);
    }

    #[test]
    fn falls_back_to_root_version_and_rejects_invalid_urls() {
        let fallback_ver = r#"{
            "version": "0.1.5",
            "android": { "url": "https://example.com/app.apk" }
        }"#;
        assert_eq!(
            parse_android_manifest(fallback_ver),
            Some(AndroidManifestInfo {
                version: "0.1.5".to_string(),
                url: "https://example.com/app.apk".to_string(),
            })
        );

        let missing_android = r#"{ "version": "0.1.5", "platforms": {} }"#;
        assert_eq!(parse_android_manifest(missing_android), None);

        let bad_scheme = r#"{
            "version": "0.1.5",
            "android": { "version": "0.1.5", "url": "javascript:alert(1)" }
        }"#;
        assert_eq!(parse_android_manifest(bad_scheme), None);
    }
}
