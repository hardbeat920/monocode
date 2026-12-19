//! End-to-end encryption primitives for the zero-knowledge companion relay.
//! Uses HKDF-SHA256 + AES-256-GCM (and optional ECDH P-256 key exchange) via `ring`,
//! matching the browser Web Crypto API (`crypto.subtle`) companion client.
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::agreement::{agree_ephemeral, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256};
use ring::hkdf::{KeyType, Salt, HKDF_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const RELAY_HKDF_INFO: &[u8] = b"monocode-relay-e2ee-v1";
pub const RELAY_ENVELOPE_VERSION: u8 = 1;

struct Aes256KeyLen;

impl KeyType for Aes256KeyLen {
    fn len(&self) -> usize {
        32
    }
}

pub struct ReplayGuard {
    last_seq: HashMap<String, u64>,
}

impl Default for ReplayGuard {
    fn default() -> Self {
        Self::new()
    }
}

const MAX_REPLAY_SENDERS: usize = 256;

impl ReplayGuard {
    pub fn new() -> Self {
        Self {
            last_seq: HashMap::new(),
        }
    }

    pub fn check(&self, sender_id: &str, seq: u64) -> Result<(), String> {
        if seq == 0 {
            return Err("Envelope sequence number must be >= 1".to_string());
        }
        if let Some(&prev) = self.last_seq.get(sender_id) {
            if seq <= prev {
                return Err(format!(
                    "Replayed or out-of-order envelope seq {seq} <= {prev} for sender {sender_id}"
                ));
            }
        }
        Ok(())
    }

    pub fn record(&mut self, sender_id: &str, seq: u64) {
        if !self.last_seq.contains_key(sender_id) && self.last_seq.len() >= MAX_REPLAY_SENDERS {
            // Evict an entry with the smallest last_seq when a bounded sender table fills.
            if let Some(evict_key) = self
                .last_seq
                .iter()
                .min_by_key(|(_, v)| *v)
                .map(|(k, _)| k.clone())
            {
                self.last_seq.remove(&evict_key);
            }
        }
        self.last_seq.insert(sender_id.to_string(), seq);
    }

    pub fn check_and_record(&mut self, sender_id: &str, seq: u64) -> Result<(), String> {
        self.check(sender_id, seq)?;
        self.record(sender_id, seq);
        Ok(())
    }

    pub fn reset_sender(&mut self, sender_id: &str) {
        self.last_seq.remove(sender_id);
    }

    pub fn reset(&mut self) {
        self.last_seq.clear();
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcdhHelloPayload {
    pub public_key_base64: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedEnvelope {
    pub v: u8,
    pub room_id: String,
    pub sender_id: String,
    pub seq: u64,
    pub nonce_base64: String,
    pub ciphertext_base64: String,
}

pub fn generate_pairing_secret() -> Result<[u8; 32], String> {
    let rng = SystemRandom::new();
    let mut secret = [0u8; 32];
    rng.fill(&mut secret)
        .map_err(|_| "Failed generating random pairing secret".to_string())?;
    Ok(secret)
}

pub fn derive_session_key_from_secret(secret: &[u8], room_id: &str) -> Result<[u8; 32], String> {
    if secret.len() < 16 {
        return Err("Pairing secret must be at least 16 bytes".to_string());
    }
    let salt = Salt::new(HKDF_SHA256, room_id.as_bytes());
    let prk = salt.extract(secret);
    let info = [RELAY_HKDF_INFO];
    let okm = prk
        .expand(&info, Aes256KeyLen)
        .map_err(|_| "HKDF expansion failed".to_string())?;
    let mut key = [0u8; 32];
    okm.fill(&mut key)
        .map_err(|_| "HKDF output fill failed".to_string())?;
    Ok(key)
}

pub struct EphemeralP256Pair {
    private: EphemeralPrivateKey,
    pub public_raw: Vec<u8>,
}

impl EphemeralP256Pair {
    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let private = EphemeralPrivateKey::generate(&ECDH_P256, &rng)
            .map_err(|_| "Failed generating P-256 keypair".to_string())?;
        let public = private
            .compute_public_key()
            .map_err(|_| "Failed computing P-256 public key".to_string())?;
        Ok(Self {
            private,
            public_raw: public.as_ref().to_vec(),
        })
    }

    pub fn derive_key(self, peer_public_raw: &[u8], room_id: &str) -> Result<[u8; 32], String> {
        let peer = UnparsedPublicKey::new(&ECDH_P256, peer_public_raw);
        agree_ephemeral(self.private, &peer, |shared_secret| {
            derive_session_key_from_secret(shared_secret, room_id)
        })
        .map_err(|_| "ECDH P-256 key agreement failed".to_string())?
    }
}

fn envelope_aad(v: u8, room_id: &str, sender_id: &str, seq: u64) -> Vec<u8> {
    format!("{v}:{room_id}:{sender_id}:{seq}").into_bytes()
}

pub fn encrypt_envelope(
    key_bytes: &[u8; 32],
    room_id: &str,
    sender_id: &str,
    seq: u64,
    plaintext: &[u8],
) -> Result<EncryptedEnvelope, String> {
    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; 12];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| "Failed generating AES-GCM nonce".to_string())?;

    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes)
        .map_err(|_| "Invalid AES-256-GCM key".to_string())?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad_bytes = envelope_aad(RELAY_ENVELOPE_VERSION, room_id, sender_id, seq);

    let mut in_out = plaintext.to_vec();
    key.seal_in_place_append_tag(nonce, Aad::from(&aad_bytes), &mut in_out)
        .map_err(|_| "AES-256-GCM encryption failed".to_string())?;

    Ok(EncryptedEnvelope {
        v: RELAY_ENVELOPE_VERSION,
        room_id: room_id.to_string(),
        sender_id: sender_id.to_string(),
        seq,
        nonce_base64: BASE64.encode(nonce_bytes),
        ciphertext_base64: BASE64.encode(&in_out),
    })
}

pub fn decrypt_envelope(
    key_bytes: &[u8; 32],
    envelope: &EncryptedEnvelope,
) -> Result<Vec<u8>, String> {
    if envelope.v != RELAY_ENVELOPE_VERSION {
        return Err(format!("Unsupported envelope version: {}", envelope.v));
    }
    let nonce_vec = BASE64
        .decode(envelope.nonce_base64.as_bytes())
        .map_err(|e| format!("Invalid nonce base64: {e}"))?;
    let nonce_bytes: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| "AES-GCM nonce must be 12 bytes".to_string())?;
    let mut ciphertext = BASE64
        .decode(envelope.ciphertext_base64.as_bytes())
        .map_err(|e| format!("Invalid ciphertext base64: {e}"))?;

    let unbound = UnboundKey::new(&AES_256_GCM, key_bytes)
        .map_err(|_| "Invalid AES-256-GCM key".to_string())?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad_bytes = envelope_aad(
        envelope.v,
        &envelope.room_id,
        &envelope.sender_id,
        envelope.seq,
    );

    let plaintext = key
        .open_in_place(nonce, Aad::from(&aad_bytes), &mut ciphertext)
        .map_err(|_| "AES-256-GCM authentication failed".to_string())?;
    Ok(plaintext.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_secret_and_ecdh_encrypt_decrypt_roundtrip() {
        let secret = generate_pairing_secret().unwrap();
        let key = derive_session_key_from_secret(&secret, "room-alpha").unwrap();
        let env = encrypt_envelope(&key, "room-alpha", "host-1", 1, b"hello companion").unwrap();
        let plain = decrypt_envelope(&key, &env).unwrap();
        assert_eq!(plain, b"hello companion");

        let mut tampered = env.clone();
        tampered.seq = 2;
        assert!(decrypt_envelope(&key, &tampered).is_err());

        let alice = EphemeralP256Pair::generate().unwrap();
        let bob = EphemeralP256Pair::generate().unwrap();
        let alice_pub = alice.public_raw.clone();
        let bob_pub = bob.public_raw.clone();
        let k1 = alice.derive_key(&bob_pub, "room-ecdh").unwrap();
        let k2 = bob.derive_key(&alice_pub, "room-ecdh").unwrap();
        assert_eq!(k1, k2);
    }

    #[test]
    fn replay_guard_rejects_zero_replays_and_stale_sequences() {
        let mut guard = ReplayGuard::new();
        assert!(guard.check_and_record("peer-1", 0).is_err());
        assert!(guard.check("peer-1", 1).is_ok());
        // Read-only check must not poison sequence state before auth succeeds.
        assert!(guard.check("peer-1", u64::MAX).is_ok());
        assert!(guard.check_and_record("peer-1", 1).is_ok());
        assert!(guard.check_and_record("peer-1", 1).is_err());
        assert!(guard.check_and_record("peer-1", 5).is_ok());
        assert!(guard.check_and_record("peer-1", 4).is_err());
        assert!(guard.check_and_record("peer-2", 1).is_ok());
    }
}
