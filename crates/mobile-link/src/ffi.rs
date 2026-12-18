use crate::{Address, Identity, LinkResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    ffi::{CStr, CString},
    os::raw::c_char,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Call {
    Identity,
    Fingerprint {
        identity: Identity,
    },
    Proof {
        identity: Identity,
        invitation: String,
    },
    Exchange {
        identity: Identity,
        pin: String,
        addresses: Vec<Address>,
        request: Value,
    },
    /// Opens a watch and returns its ID; `next` then pulls its updates.
    Watch {
        identity: Identity,
        pin: String,
        addresses: Vec<Address>,
        request: Value,
    },
    #[serde(rename_all = "camelCase")]
    Next {
        watch_id: u64,
        timeout_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    Wait {
        watch_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    Unwatch {
        watch_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    TranscriptCreate {
        #[serde(default)]
        turns: Vec<Value>,
        #[serde(default)]
        collapsed: bool,
    },
    #[serde(rename_all = "camelCase")]
    TranscriptUpdate {
        transcript_id: u64,
        command: Value,
    },
    #[serde(rename_all = "camelCase")]
    TranscriptNext {
        transcript_id: u64,
        watch_id: u64,
        timeout_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    TranscriptDrop {
        transcript_id: u64,
    },
    #[serde(rename_all = "camelCase")]
    RelayDeriveKey {
        pairing_secret_base64: String,
        room_id: String,
    },
    #[serde(rename_all = "camelCase")]
    RelayEncrypt {
        key_base64: String,
        room_id: String,
        sender_id: String,
        seq: u64,
        plaintext: String,
    },
    #[serde(rename_all = "camelCase")]
    RelayDecrypt {
        key_base64: String,
        envelope: crate::relay_crypto::RelayEnvelope,
    },
    RelayEcdhKeypair,
    #[serde(rename_all = "camelCase")]
    RelayEcdhAgree {
        handle_id: u64,
        peer_public_key_base64: String,
        room_id: String,
    },
}
fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| tokio::runtime::Runtime::new().expect("Native QUIC runtime"))
}
fn watches() -> &'static Mutex<HashMap<u64, Arc<crate::Watch>>> {
    static WATCHES: OnceLock<Mutex<HashMap<u64, Arc<crate::Watch>>>> = OnceLock::new();
    WATCHES.get_or_init(Default::default)
}
fn watching(id: u64) -> LinkResult<Arc<crate::Watch>> {
    watches()
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| "Desktop stopped watching".into())
}
type TranscriptHandle = Arc<Mutex<crate::transcript::Transcript>>;
fn transcripts() -> &'static Mutex<HashMap<u64, TranscriptHandle>> {
    static TRANSCRIPTS: OnceLock<Mutex<HashMap<u64, TranscriptHandle>>> = OnceLock::new();
    TRANSCRIPTS.get_or_init(Default::default)
}
fn ecdh_keys() -> &'static Mutex<HashMap<u64, crate::relay_crypto::EphemeralEcdh>> {
    static ECDH_KEYS: OnceLock<Mutex<HashMap<u64, crate::relay_crypto::EphemeralEcdh>>> =
        OnceLock::new();
    ECDH_KEYS.get_or_init(Default::default)
}
fn update_transcript(id: u64, command: Value) -> LinkResult<Value> {
    let handle = transcripts()
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or("Transcript closed")?;
    let result = handle.lock().unwrap().update(command);
    result
}
fn execute(input: &str) -> LinkResult<Value> {
    if input.len() > crate::REQUEST_LIMIT {
        return Err("Request is too large".into());
    }
    let call: Call =
        serde_json::from_str(input).map_err(|_| "Invalid native connection request")?;
    match call {
        Call::Identity => serde_json::to_value(Identity::generate()?).map_err(|e| e.to_string()),
        Call::Fingerprint { identity } => Ok(json!(identity.fingerprint()?)),
        Call::Proof {
            identity,
            invitation,
        } => Ok(json!(identity.proof(&invitation)?)),
        Call::Exchange {
            identity,
            pin,
            addresses,
            request,
        } => runtime().block_on(crate::exchange(&identity, &pin, &addresses, request)),
        Call::Watch {
            identity,
            pin,
            addresses,
            request,
        } => {
            static NEXT_ID: AtomicU64 = AtomicU64::new(1);
            let watch = runtime().block_on(crate::watch(&identity, &pin, &addresses, request))?;
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            watches().lock().unwrap().insert(id, Arc::new(watch));
            Ok(json!({ "watchId": id }))
        }
        Call::Next {
            watch_id,
            timeout_ms,
        } => {
            let watch = watching(watch_id)?;
            let wait = Duration::from_millis(timeout_ms.min(30_000));
            match runtime().block_on(watch.next(wait)) {
                Ok(updates) => Ok(json!({ "updates": updates })),
                Err(error) => {
                    // An ended watch is gone; the phone opens a new one.
                    if let Some(watch) = watches().lock().unwrap().remove(&watch_id) {
                        runtime().spawn(async move { watch.close().await });
                    }
                    Err(error)
                }
            }
        }
        Call::Wait { watch_id } => {
            let watch = watching(watch_id)?;
            runtime().block_on(watch.ready());
            Ok(json!({"ready":true}))
        }
        Call::Unwatch { watch_id } => {
            if let Some(watch) = watches().lock().unwrap().remove(&watch_id) {
                runtime().block_on(watch.close());
            }
            Ok(Value::Null)
        }
        Call::TranscriptCreate { turns, collapsed } => {
            static NEXT_TRANSCRIPT: AtomicU64 = AtomicU64::new(1);
            let id = NEXT_TRANSCRIPT.fetch_add(1, Ordering::Relaxed);
            transcripts().lock().unwrap().insert(
                id,
                Arc::new(Mutex::new(crate::transcript::Transcript::new(
                    turns, collapsed,
                ))),
            );
            Ok(json!({"transcriptId":id}))
        }
        Call::TranscriptUpdate {
            transcript_id,
            command,
        } => update_transcript(transcript_id, command),
        Call::TranscriptNext {
            transcript_id,
            watch_id,
            timeout_ms,
        } => {
            let watch = watching(watch_id)?;
            // Project on this native worker, before serializing the FFI reply.
            // A burst produces one delta; JS never receives the text.
            let updates =
                runtime().block_on(watch.next(Duration::from_millis(timeout_ms.min(30_000))))?;
            if updates.is_empty() {
                return Ok(json!({"idle":true}));
            }
            update_transcript(transcript_id, json!({"type":"frames","frames":updates}))
        }
        Call::TranscriptDrop { transcript_id } => {
            transcripts().lock().unwrap().remove(&transcript_id);
            Ok(Value::Null)
        }
        Call::RelayDeriveKey {
            pairing_secret_base64,
            room_id,
        } => Ok(json!({
            "keyBase64": crate::relay_crypto::derive_key(&pairing_secret_base64, &room_id)?
        })),
        Call::RelayEncrypt {
            key_base64,
            room_id,
            sender_id,
            seq,
            plaintext,
        } => serde_json::to_value(crate::relay_crypto::encrypt(
            &key_base64,
            &room_id,
            &sender_id,
            seq,
            &plaintext,
        )?)
        .map_err(|e| e.to_string()),
        Call::RelayDecrypt {
            key_base64,
            envelope,
        } => Ok(json!({
            "plaintext": crate::relay_crypto::decrypt(&key_base64, &envelope)?
        })),
        Call::RelayEcdhKeypair => {
            static NEXT_ECDH: AtomicU64 = AtomicU64::new(1);
            let pair = crate::relay_crypto::EphemeralEcdh::generate()?;
            let pub_b64 = pair.public_base64.clone();
            let id = NEXT_ECDH.fetch_add(1, Ordering::Relaxed);
            ecdh_keys().lock().unwrap().insert(id, pair);
            Ok(json!({ "handleId": id, "publicKeyBase64": pub_b64 }))
        }
        Call::RelayEcdhAgree {
            handle_id,
            peer_public_key_base64,
            room_id,
        } => {
            let pair = ecdh_keys()
                .lock()
                .unwrap()
                .remove(&handle_id)
                .ok_or("Unknown ECDH handle")?;
            let key_base64 = pair.agree(&peer_public_key_base64, &room_id)?;
            Ok(json!({ "keyBase64": key_base64 }))
        }
    }
}
fn call(input: &str) -> String {
    match std::panic::catch_unwind(|| execute(input)) {
        Ok(Ok(result)) => json!({"ok":true,"result":result}).to_string(),
        Ok(Err(error)) => json!({"ok":false,"error":error}).to_string(),
        Err(_) => json!({"ok":false,"error":"Native connection failed"}).to_string(),
    }
}

/// # Safety
/// `input` must point to a live, NUL-terminated UTF-8 string for the call's duration.
#[no_mangle]
pub unsafe extern "C" fn monocode_link_call(input: *const c_char) -> *mut c_char {
    let output = if input.is_null() {
        call("")
    } else {
        call(CStr::from_ptr(input).to_str().unwrap_or(""))
    };
    CString::new(output).unwrap().into_raw()
}
/// # Safety
/// `output` must be a pointer returned by `monocode_link_call`, freed exactly once.
#[no_mangle]
pub unsafe extern "C" fn monocode_link_free(output: *mut c_char) {
    if !output.is_null() {
        drop(CString::from_raw(output));
    }
}
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_expo_modules_monocodelink_MonocodeLinkModule_nativeCall<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: jni::objects::JObject<'local>,
    input: jni::objects::JString<'local>,
) -> jni::objects::JString<'local> {
    env.with_env(|env| -> jni::errors::Result<jni::objects::JString<'_>> {
        let output = match input.try_to_string(env) {
            Ok(value) => call(&value),
            Err(_) => call(""),
        };
        jni::objects::JString::from_str(env, output)
    })
    .resolve::<jni::errors::ThrowRuntimeExAndDefault>()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_transcript_wire_contract_and_cleanup() {
        let invoke =
            |input: Value| -> Value { serde_json::from_str(&call(&input.to_string())).unwrap() };
        let opened = invoke(
            json!({"operation":"transcriptCreate","turns":[{"id":"1","items":[{"type":"text","id":"r","text":"Hello **native** 👋"}]}],"collapsed":true}),
        );
        assert_eq!(opened["ok"], true);
        let id = &opened["result"]["transcriptId"];
        let frame = invoke(
            json!({"operation":"transcriptUpdate","transcriptId":id,"command":{"type":"render"}}),
        );
        assert_eq!(frame["ok"], true);
        assert_eq!(frame["result"]["order"], json!(["1/r:0"]));
        assert!(frame["result"]["rows"][0]["runs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|run| run["bold"] == true && run["text"] == "native"));
        assert_eq!(
            invoke(json!({"operation":"transcriptDrop","transcriptId":id}))["ok"],
            true
        );
        assert_eq!(
            invoke(
                json!({"operation":"transcriptUpdate","transcriptId":id,"command":{"type":"render"}})
            )["ok"],
            false
        );
    }

    #[test]
    fn relay_e2ee_ffi_derive_encrypt_decrypt_and_ecdh_vector() {
        let invoke =
            |input: Value| -> Value { serde_json::from_str(&call(&input.to_string())).unwrap() };
        // Fixed 32-byte pairing secret vector verified across daemon & mobile-link.
        let secret_b64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
        let derived = invoke(json!({
            "operation": "relayDeriveKey",
            "pairingSecretBase64": secret_b64,
            "roomId": "room-vector-1"
        }));
        assert_eq!(derived["ok"], true);
        let key_b64 = derived["result"]["keyBase64"].as_str().unwrap().to_string();

        let enc = invoke(json!({
            "operation": "relayEncrypt",
            "keyBase64": key_b64,
            "roomId": "room-vector-1",
            "senderId": "android-1",
            "seq": 1,
            "plaintext": "{\"method\":\"workspace.list\"}"
        }));
        assert_eq!(enc["ok"], true);
        let dec = invoke(json!({
            "operation": "relayDecrypt",
            "keyBase64": derived["result"]["keyBase64"],
            "envelope": enc["result"]
        }));
        assert_eq!(dec["ok"], true);
        assert_eq!(
            dec["result"]["plaintext"],
            "{\"method\":\"workspace.list\"}"
        );

        let a = invoke(json!({ "operation": "relayEcdhKeypair" }));
        let b = invoke(json!({ "operation": "relayEcdhKeypair" }));
        let ka = invoke(json!({
            "operation": "relayEcdhAgree",
            "handleId": a["result"]["handleId"],
            "peerPublicKeyBase64": b["result"]["publicKeyBase64"],
            "roomId": "room-ecdh"
        }));
        let kb = invoke(json!({
            "operation": "relayEcdhAgree",
            "handleId": b["result"]["handleId"],
            "peerPublicKeyBase64": a["result"]["publicKeyBase64"],
            "roomId": "room-ecdh"
        }));
        assert_eq!(ka["ok"], true);
        assert_eq!(ka["result"]["keyBase64"], kb["result"]["keyBase64"]);
    }
}
