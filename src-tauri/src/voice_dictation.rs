use base64::Engine as _;
#[cfg(target_os = "windows")]
use serde::Serialize;
use std::io::Read;
#[cfg(target_os = "windows")]
use std::io::{BufRead, BufReader, Write};
#[cfg(target_os = "windows")]
use std::process::{Child, Command, Stdio};
#[cfg(target_os = "windows")]
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, WebviewWindow};
#[cfg(target_os = "windows")]
use tauri::{Emitter, Manager};

#[derive(Default)]
pub struct VoiceDictationState {
    #[cfg(target_os = "windows")]
    child: Mutex<Option<Child>>,
}

#[cfg(target_os = "windows")]
impl Drop for VoiceDictationState {
    fn drop(&mut self) {
        stop_active_child(self);
    }
}

pub(crate) fn shutdown(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    if let Some(state) = app.try_state::<VoiceDictationState>() {
        stop_active_child(&state);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
}

#[cfg(target_os = "windows")]
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum VoiceDictationEvent {
    Ready,
    Interim { text: String },
    Final { text: String },
    Error { message: String },
    Stopped,
}

#[cfg(target_os = "windows")]
const POWERSHELL_DICTATION_SCRIPT: &str = r#"
$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @"
using System;
using System.Speech.Recognition;
using System.Text;

public static class PulseSpeechBridge {
  private static readonly object LockObj = new object();

  private static string EscapeJson(string s) {
    if (s == null) return "";
    var sb = new StringBuilder(s.Length + 8);
    foreach (char c in s) {
      switch (c) {
        case '\\': sb.Append("\\\\"); break;
        case '"': sb.Append("\\\""); break;
        case '\n': sb.Append("\\n"); break;
        case '\r': sb.Append("\\r"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < ' ') sb.AppendFormat("\\u{0:x4}", (int)c);
          else sb.Append(c);
          break;
      }
    }
    return sb.ToString();
  }

  public static void Emit(string kind, string text) {
    lock (LockObj) {
      if (text == null) {
        Console.Out.WriteLine("{\"type\":\"" + kind + "\"}");
      } else {
        Console.Out.WriteLine("{\"type\":\"" + kind + "\",\"text\":\"" + EscapeJson(text) + "\"}");
      }
      Console.Out.Flush();
    }
  }

  public static void Attach(SpeechRecognitionEngine rec) {
    rec.SpeechHypothesized += (sender, e) => {
      if (e.Result != null && !string.IsNullOrEmpty(e.Result.Text)) {
        Emit("interim", e.Result.Text);
      }
    };
    rec.SpeechRecognized += (sender, e) => {
      if (e.Result != null && !string.IsNullOrEmpty(e.Result.Text)) {
        Emit("final", e.Result.Text);
      }
    };
  }
}
"@
try {
  $culture = if ($env:PULSECODE_SPEECH_LANG) {
    try { [System.Globalization.CultureInfo]::GetCultureInfo($env:PULSECODE_SPEECH_LANG) } catch { $null }
  } else { $null }
  $rec = $null
  if ($culture) {
    try { $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture) } catch { $rec = $null }
  }
  if (-not $rec) {
    $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  }
  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $rec.SetInputToDefaultAudioDevice()
  $rec.BabbleTimeout = [TimeSpan]::FromSeconds(0)
  $rec.InitialSilenceTimeout = [TimeSpan]::FromSeconds(0)
  $rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(450)
  $rec.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(600)

  [PulseSpeechBridge]::Attach($rec)

  $rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
  [PulseSpeechBridge]::Emit("ready", $null)

  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line -or $line -eq "STOP") { break }
  }
  $rec.RecognizeAsyncCancel()
  $rec.Dispose()
} catch {
  [PulseSpeechBridge]::Emit("error", $_.Exception.Message)
}
"#;

#[cfg(target_os = "windows")]
fn stop_active_child(state: &VoiceDictationState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = writeln!(stdin, "STOP");
                let _ = stdin.flush();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
pub fn voice_dictation_start(
    app: AppHandle,
    window: WebviewWindow,
    lang: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let state = app.state::<VoiceDictationState>();
        stop_active_child(&state);

        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            POWERSHELL_DICTATION_SCRIPT,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

        if let Some(lang) = lang.filter(|s| !s.trim().is_empty()) {
            cmd.env("PULSECODE_SPEECH_LANG", lang);
        }

        // The speech engine is enrolled in the app's job object, so a crashed
        // or quit desktop cannot leave powershell.exe behind.
        let mut child = crate::windows::spawn_managed(&mut cmd)
            .map_err(|err| format!("Failed to start Windows speech engine: {err}"))?;

        let stdout = child.stdout.take();
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }

        let label = window.label().to_string();
        if let Some(stdout) = stdout {
            std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                        let kind = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let text = val
                            .get("text")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        // The speech bridge reports engine failures as `text`;
                        // accept either key so the message reaches the window.
                        let message = val
                            .get("message")
                            .and_then(|v| v.as_str())
                            .filter(|v| !v.is_empty())
                            .or_else(|| val.get("text").and_then(|v| v.as_str()))
                            .unwrap_or("")
                            .to_string();
                        let payload = match kind {
                            "ready" => Some(VoiceDictationEvent::Ready),
                            "interim" => Some(VoiceDictationEvent::Interim { text }),
                            "final" => Some(VoiceDictationEvent::Final { text }),
                            "error" => Some(VoiceDictationEvent::Error { message }),
                            _ => None,
                        };
                        if let Some(payload) = payload {
                            let _ = app.emit_to(&label, "voice-dictation:event", payload);
                        }
                    }
                }
                let _ = app.emit_to(
                    &label,
                    "voice-dictation:event",
                    VoiceDictationEvent::Stopped,
                );
            });
        }
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, window, lang);
        Err("Native desktop speech dictation is handled by Web Speech API on this platform.".into())
    }
}

#[tauri::command]
pub fn voice_dictation_stop(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let state = app.state::<VoiceDictationState>();
        stop_active_child(&state);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = app;
    Ok(())
}

fn filename_for_mime(mime_type: Option<&str>) -> (&'static str, &'static str) {
    let base = mime_type
        .and_then(|s| s.split(';').next())
        .map(str::trim)
        .unwrap_or("audio/webm");
    if base.contains("wav") {
        ("dictation.wav", "audio/wav")
    } else if base.contains("ogg") {
        ("dictation.ogg", "audio/ogg")
    } else if base.contains("mp4") || base.contains("m4a") {
        ("dictation.m4a", "audio/mp4")
    } else {
        ("dictation.webm", "audio/webm")
    }
}

fn normalize_whisper_language(lang: Option<&str>) -> Option<String> {
    let trimmed = lang.map(str::trim).unwrap_or("");
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        return None;
    }
    let primary = trimmed.split(['-', '_']).next().unwrap_or(trimmed).trim();
    if primary.is_empty() {
        None
    } else {
        Some(primary.to_ascii_lowercase())
    }
}

fn build_whisper_multipart(
    boundary: &str,
    audio_bytes: &[u8],
    filename: &str,
    content_type: &str,
    model: Option<&str>,
    language: Option<&str>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(audio_bytes.len() + 512);
    let push_field = |buf: &mut Vec<u8>, name: &str, value: &str| {
        buf.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        buf.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        buf.extend_from_slice(value.as_bytes());
        buf.extend_from_slice(b"\r\n");
    };

    if let Some(model_name) = model.map(str::trim).filter(|s| !s.is_empty()) {
        push_field(&mut body, "model", model_name);
    }
    if let Some(lang_code) = normalize_whisper_language(language) {
        push_field(&mut body, "language", &lang_code);
    }
    push_field(&mut body, "response_format", "json");

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[tauri::command]
pub async fn voice_dictation_transcribe_whisper(
    endpoint: String,
    api_key: Option<String>,
    model: Option<String>,
    language: Option<String>,
    audio_base64: String,
    mime_type: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<String, String> {
    let audio_bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.trim())
        .map_err(|err| format!("Invalid dictation audio payload: {err}"))?;
    if audio_bytes.is_empty() {
        return Ok(String::new());
    }
    let trimmed_endpoint = endpoint.trim().to_string();
    if !trimmed_endpoint.starts_with("http://") && !trimmed_endpoint.starts_with("https://") {
        return Err("Whisper endpoint must start with http:// or https://".into());
    }
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).clamp(3_000, 60_000));

    tauri::async_runtime::spawn_blocking(move || {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let boundary = format!("----PulseCodeWhisperBoundary{nanos}");
        let (filename, content_type) = filename_for_mime(mime_type.as_deref());
        let body = build_whisper_multipart(
            &boundary,
            &audio_bytes,
            filename,
            content_type,
            model.as_deref(),
            language.as_deref(),
        );

        pulsecode_core::ensure_tls_provider();
        let mut req = ureq::post(&trimmed_endpoint)
            .config()
            .timeout_global(Some(timeout))
            .max_redirects(5)
            .http_status_as_error(false)
            .build()
            .header_raw(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}").as_bytes(),
            );
        if let Some(key) = api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header_raw("Authorization", format!("Bearer {key}").as_bytes());
        }

        let response = req
            .send(body.as_slice())
            .map_err(|err| format!("Whisper request failed: {err}"))?;
        let status = response.status().as_u16();
        if status >= 400 {
            let err_body = response.into_body().read_to_string().unwrap_or_default();
            let detail = err_body.trim();
            return Err(if detail.is_empty() {
                format!("Whisper API returned HTTP {status}")
            } else {
                format!("Whisper API error ({status}): {detail}")
            });
        }

        let mut text = String::new();
        response
            .into_body()
            .into_reader()
            .take(1024 * 1024)
            .read_to_string(&mut text)
            .map_err(|err| format!("Failed reading Whisper response: {err}"))?;
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(transcript) = json.get("text").and_then(|v| v.as_str()) {
                return Ok(transcript.trim().to_string());
            }
        }
        Ok(text.trim().to_string())
    })
    .await
    .map_err(|err| format!("Whisper transcription task failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_whisper_language_codes() {
        assert_eq!(
            normalize_whisper_language(Some("en-US")).as_deref(),
            Some("en")
        );
        assert_eq!(
            normalize_whisper_language(Some("hi-IN")).as_deref(),
            Some("hi")
        );
        assert_eq!(normalize_whisper_language(Some("auto")), None);
        assert_eq!(normalize_whisper_language(Some("  ")), None);
    }

    #[test]
    fn maps_audio_mime_types_to_whisper_filenames() {
        assert_eq!(
            filename_for_mime(Some("audio/webm;codecs=opus")),
            ("dictation.webm", "audio/webm")
        );
        assert_eq!(
            filename_for_mime(Some("audio/wav")),
            ("dictation.wav", "audio/wav")
        );
        assert_eq!(
            filename_for_mime(Some("audio/ogg")),
            ("dictation.ogg", "audio/ogg")
        );
        assert_eq!(
            filename_for_mime(Some("audio/mp4")),
            ("dictation.m4a", "audio/mp4")
        );
    }

    #[test]
    fn builds_valid_multipart_payload() {
        let payload = build_whisper_multipart(
            "testboundary",
            b"RAW_AUDIO",
            "dictation.webm",
            "audio/webm",
            Some("whisper-large-v3-turbo"),
            Some("hi-IN"),
        );
        let text = String::from_utf8_lossy(&payload);
        assert!(text.contains("--testboundary\r\n"));
        assert!(text.contains("name=\"model\"\r\n\r\nwhisper-large-v3-turbo"));
        assert!(text.contains("name=\"language\"\r\n\r\nhi"));
        assert!(text.contains("filename=\"dictation.webm\""));
        assert!(text.contains("RAW_AUDIO"));
        assert!(text.ends_with("--testboundary--\r\n"));
    }
}
