//! OpenAI-compatible model servers on this computer, on the tailnet, or at a
//! typed address, offered to Pi and omp. MonoCode never calls these servers
//! for inference: it writes one Pi extension that registers each enabled
//! server as a provider, and passes it with `-e` so the user's own
//! `~/.pi/agent/models.json` is never touched.
use crate::provider::Kind;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::Duration,
};

/// The ports local model servers listen on by default.
pub const KNOWN_SERVERS: [(u16, &str); 6] = [
    (11434, "Ollama"),
    (1234, "LM Studio"),
    (8080, "llama.cpp"),
    (8000, "vLLM"),
    (1337, "Jan"),
    (5001, "KoboldCpp"),
];
/// Tailnets can be large; probing stays bounded.
const MAX_PEERS: usize = 32;
const MODELS_BYTES: u64 = 1024 * 1024;
const KEY_ENV: &str = "MONOCODE_LOCAL_MODEL_KEY_";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Local,
    Tailnet,
    Manual,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    /// Normalized, ending in `/v1` unless the user typed another path.
    pub base_url: String,
    pub label: String,
    pub source: Source,
    /// The catalog from the last successful probe. Pi refreshes it live at
    /// launch and falls back to this list when the server doesn't answer.
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// Probe online tailnet computers too. Off until the user asks.
    #[serde(default)]
    pub tailnet: bool,
    #[serde(default)]
    pub endpoints: Vec<Endpoint>,
}

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());

/// Call once at startup with the app's data directory. Rewrites the extension
/// so a file from an older build always matches the saved settings.
pub fn init(data_dir: &Path) {
    let _ = ROOT.set(data_dir.join("local-models"));
    let _ = write_extension(&load());
}

fn root() -> Option<&'static Path> {
    ROOT.get().map(PathBuf::as_path)
}

pub fn load() -> Config {
    root()
        .and_then(|root| std::fs::read(root.join("config.json")).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Persist settings, regenerate the extension, and drop cached Pi catalogs so
/// the model picker shows the change on its next read.
pub fn save(config: &Config) -> Result<(), String> {
    let root = root().ok_or("Local model storage is unavailable")?;
    {
        let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
        std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
        let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())? + "\n";
        write_atomic(&root.join("config.json"), text.as_bytes())?;
    }
    write_extension(config)?;
    crate::catalog::invalidate_all(Kind::Pi);
    crate::catalog::invalidate_all(Kind::Omp);
    Ok(())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // API keys may be saved here.
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn extension_path() -> Option<PathBuf> {
    root().map(|root| root.join("pi-extension.mjs"))
}

fn write_extension(config: &Config) -> Result<(), String> {
    let Some(path) = extension_path() else {
        return Ok(());
    };
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    if !config.endpoints.iter().any(|e| e.enabled) {
        return match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    write_atomic(&path, extension_source(config).as_bytes())
}

/// Add the extension and any API keys to a Pi or omp launch.
pub fn apply(kind: Kind, command: &mut Command) {
    if !kind.is_pi() {
        return;
    }
    let Some(path) = extension_path().filter(|path| path.exists()) else {
        return;
    };
    command.arg("-e").arg(path);
    for (ix, endpoint) in load().endpoints.iter().filter(|e| e.enabled).enumerate() {
        if let Some(key) = endpoint.api_key.as_deref().filter(|key| !key.is_empty()) {
            command.env(format!("{KEY_ENV}{ix}"), key);
        }
    }
}

/// Pi's provider id: lowercase letters, digits and hyphens, unique per server.
fn provider_id(endpoint: &Endpoint, taken: &mut Vec<String>) -> String {
    let mut slug = String::new();
    for c in endpoint.label.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let base = format!("local-{}", slug.trim_end_matches('-'));
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    taken.push(id.clone());
    id
}

fn extension_source(config: &Config) -> String {
    let mut taken = Vec::new();
    let providers: Vec<Value> = config
        .endpoints
        .iter()
        .filter(|e| e.enabled)
        .enumerate()
        .map(|(ix, endpoint)| {
            let has_key = endpoint.api_key.as_deref().is_some_and(|k| !k.is_empty());
            json!({
                "id": provider_id(endpoint, &mut taken),
                "name": endpoint.label,
                "baseUrl": endpoint.base_url,
                "keyEnv": has_key.then(|| format!("{KEY_ENV}{ix}")),
                "models": endpoint.models,
            })
        })
        .collect();
    let providers = serde_json::to_string_pretty(&providers).unwrap_or_else(|_| "[]".into());
    format!(
        r#"// Generated by MonoCode from Settings > Providers > Local models.
// Edits here are overwritten; change the settings instead.
const providers = {providers};

async function models(p) {{
  try {{
    const key = p.keyEnv && process.env[p.keyEnv];
    const res = await fetch(`${{p.baseUrl}}/models`, {{
      headers: key ? {{ Authorization: `Bearer ${{key}}` }} : {{}},
      signal: AbortSignal.timeout(1500),
    }});
    if (!res.ok) return p.models;
    const body = await res.json();
    const ids = (body.data ?? [])
      .map((m) => m?.id)
      .filter((id) => typeof id === "string" && id);
    return ids.length ? ids : p.models;
  }} catch {{
    return p.models;
  }}
}}

export default async function (pi) {{
  const lists = await Promise.all(providers.map(models));
  providers.forEach((p, i) => {{
    if (!lists[i].length) return;
    pi.registerProvider(p.id, {{
      name: p.name,
      baseUrl: p.baseUrl,
      api: "openai-completions",
      apiKey: p.keyEnv ?? "monocode-local",
      models: lists[i].map((id) => ({{
        id,
        name: `${{id}} (${{p.name}})`,
        reasoning: false,
        input: ["text"],
        contextWindow: 128000,
        maxTokens: 16384,
        cost: {{ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }},
        compat: {{
          supportsDeveloperRole: false,
          supportsReasoningEffort: false,
          maxTokensField: "max_tokens",
        }},
      }})),
    }});
  }});
}}
"#
    )
}

/// Accept `host:port`, `http://host:port`, or a full base URL. A bare origin
/// gets `/v1`, the path OpenAI-compatible servers share.
pub fn normalize_url(input: &str) -> Result<String, String> {
    let input = input.trim();
    if input.is_empty() {
        return Err("Enter a server address".into());
    }
    let with_scheme = if input.contains("://") {
        input.to_owned()
    } else {
        format!("http://{input}")
    };
    let (scheme, rest) = with_scheme.split_once("://").unwrap();
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("Use an http:// or https:// address".into());
    }
    let rest = rest.trim_end_matches('/');
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    if host.is_empty() || host.contains(['@', ' ', '?', '#']) {
        return Err("That address has no valid host".into());
    }
    let path = if path.is_empty() { "v1" } else { path };
    Ok(format!("{scheme}://{host}/{path}"))
}

/// The model ids a server lists at `{base_url}/models`.
pub fn probe(
    base_url: &str,
    api_key: Option<&str>,
    timeout: Duration,
) -> Result<Vec<String>, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(timeout)
        .timeout(timeout * 4)
        .redirects(0)
        .build();
    let mut request = agent.get(&format!("{base_url}/models"));
    if let Some(key) = api_key.filter(|key| !key.is_empty()) {
        request = request.set("Authorization", &format!("Bearer {key}"));
    }
    let response = request.call().map_err(|e| match e {
        ureq::Error::Status(401 | 403, _) => "The server needs an API key".to_string(),
        ureq::Error::Status(status, _) => format!("The server answered {status}"),
        ureq::Error::Transport(_) => "No model server answered".to_string(),
    })?;
    let mut text = String::new();
    response
        .into_reader()
        .take(MODELS_BYTES)
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    let value: Value =
        serde_json::from_str(&text).map_err(|_| "Not an OpenAI-compatible server".to_string())?;
    model_ids(&value).ok_or_else(|| "Not an OpenAI-compatible server".into())
}

/// `{"data":[{"id":…}]}`, the OpenAI shape. A body without it is some other
/// service that happens to use the port.
fn model_ids(value: &Value) -> Option<Vec<String>> {
    let rows = value["data"].as_array()?;
    let mut ids: Vec<String> = rows
        .iter()
        .filter_map(|row| row["id"].as_str())
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect();
    ids.dedup();
    Some(ids)
}

/// Probe this computer, and the tailnet when asked, for model servers.
pub fn discover(tailnet: bool) -> Vec<Endpoint> {
    let mut targets: Vec<(String, String, Source, Duration)> = KNOWN_SERVERS
        .iter()
        .map(|(port, name)| {
            (
                format!("http://127.0.0.1:{port}/v1"),
                (*name).to_owned(),
                Source::Local,
                Duration::from_millis(400),
            )
        })
        .collect();
    if tailnet {
        for peer in crate::mobile::tailnet_peers().into_iter().take(MAX_PEERS) {
            for (port, name) in KNOWN_SERVERS {
                targets.push((
                    format!("http://{}:{port}/v1", peer.host),
                    format!("{name} on {}", peer.name),
                    Source::Tailnet,
                    Duration::from_millis(1200),
                ));
            }
        }
    }
    std::thread::scope(|scope| {
        let probes: Vec<_> = targets
            .into_iter()
            .map(|(base_url, label, source, timeout)| {
                scope.spawn(move || {
                    let models = probe(&base_url, None, timeout).ok()?;
                    Some(Endpoint {
                        base_url,
                        label,
                        source,
                        models,
                        api_key: None,
                        enabled: false,
                    })
                })
            })
            .collect();
        probes
            .into_iter()
            .filter_map(|probe| probe.join().ok().flatten())
            .collect()
    })
}

/// Fold a scan into the saved list: known servers get fresh catalogs and keep
/// their switches, new ones arrive switched off. Servers that didn't answer
/// stay, so a sleeping tailnet computer isn't forgotten.
pub fn merge(config: &mut Config, found: Vec<Endpoint>) {
    for endpoint in found {
        match config
            .endpoints
            .iter_mut()
            .find(|e| e.base_url == endpoint.base_url)
        {
            Some(known) => known.models = endpoint.models,
            None => config.endpoints.push(endpoint),
        }
    }
}

/// A server the user typed. Its catalog must answer before it is saved.
pub fn add_manual(config: &mut Config, input: &str, api_key: Option<String>) -> Result<(), String> {
    let base_url = normalize_url(input)?;
    if config.endpoints.iter().any(|e| e.base_url == base_url) {
        return Err("That server is already in the list".into());
    }
    let api_key = api_key.filter(|key| !key.trim().is_empty());
    let models = probe(&base_url, api_key.as_deref(), Duration::from_secs(3))?;
    if models.is_empty() {
        return Err("The server lists no models".into());
    }
    let host = base_url
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(rest))
        .unwrap_or(&base_url);
    config.endpoints.push(Endpoint {
        label: host.to_owned(),
        base_url,
        source: Source::Manual,
        models,
        api_key,
        enabled: true,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint(label: &str, base_url: &str, enabled: bool) -> Endpoint {
        Endpoint {
            base_url: base_url.into(),
            label: label.into(),
            source: Source::Local,
            models: vec!["m".into()],
            api_key: None,
            enabled,
        }
    }

    #[test]
    fn addresses_are_normalized_to_a_base_url() {
        assert_eq!(
            normalize_url("gpu-box:11434").unwrap(),
            "http://gpu-box:11434/v1"
        );
        assert_eq!(normalize_url(" HTTPS://h/ ").unwrap(), "https://h/v1");
        assert_eq!(
            normalize_url("http://h:8000/api/v1/").unwrap(),
            "http://h:8000/api/v1"
        );
        assert!(normalize_url("file:///etc").is_err());
        assert!(normalize_url("http://user@h").is_err());
        assert!(normalize_url("").is_err());
    }

    #[test]
    fn only_openai_model_lists_are_accepted() {
        let ids = model_ids(&json!({"object":"list","data":[{"id":"qwen3:8b"},{"id":"llama3"}]}));
        assert_eq!(ids.unwrap(), ["qwen3:8b", "llama3"]);
        assert!(model_ids(&json!({"status":"ok"})).is_none());
    }

    #[test]
    fn scans_refresh_known_servers_and_keep_their_switches() {
        let mut config = Config {
            tailnet: false,
            endpoints: vec![endpoint("Ollama", "http://127.0.0.1:11434/v1", true)],
        };
        let mut fresh = endpoint("Ollama", "http://127.0.0.1:11434/v1", false);
        fresh.models = vec!["new".into()];
        merge(
            &mut config,
            vec![
                fresh,
                endpoint("LM Studio", "http://127.0.0.1:1234/v1", false),
            ],
        );
        assert_eq!(config.endpoints.len(), 2);
        assert!(config.endpoints[0].enabled);
        assert_eq!(config.endpoints[0].models, ["new"]);
        assert!(!config.endpoints[1].enabled);
    }

    #[test]
    fn extension_registers_only_enabled_servers_without_their_keys() {
        let mut keyed = endpoint("Ollama on gpu-box", "http://gpu-box:11434/v1", true);
        keyed.api_key = Some("secret".into());
        let config = Config {
            tailnet: true,
            endpoints: vec![
                endpoint("Ollama", "http://127.0.0.1:11434/v1", true),
                endpoint("LM Studio", "http://127.0.0.1:1234/v1", false),
                keyed,
            ],
        };
        let source = extension_source(&config);
        assert!(source.contains(r#""id": "local-ollama""#));
        assert!(source.contains(r#""id": "local-ollama-on-gpu-box""#));
        assert!(source.contains(r#""keyEnv": "MONOCODE_LOCAL_MODEL_KEY_1""#));
        assert!(!source.contains("LM Studio"));
        assert!(!source.contains("secret"));
    }

    #[test]
    fn provider_ids_stay_unique() {
        let mut taken = Vec::new();
        let a = endpoint("Ollama", "a", true);
        assert_eq!(provider_id(&a, &mut taken), "local-ollama");
        assert_eq!(provider_id(&a, &mut taken), "local-ollama-2");
    }

    #[test]
    fn a_running_server_is_found_and_listed() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            use std::io::Write;
            let (mut stream, _) = server.accept().unwrap();
            let mut buf = [0; 1024];
            let n = stream.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).starts_with("GET /v1/models "));
            let body = r#"{"data":[{"id":"qwen3:8b"}]}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        let ids = probe(
            &format!("http://127.0.0.1:{port}/v1"),
            None,
            Duration::from_secs(2),
        )
        .unwrap();
        handle.join().unwrap();
        assert_eq!(ids, ["qwen3:8b"]);
    }
}
