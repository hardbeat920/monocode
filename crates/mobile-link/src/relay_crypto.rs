//! E2EE Relay HKDF-SHA256 + AES-256-GCM + ECDH P-256 primitives exposed via mobile-link FFI.
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::agreement::{agree_ephemeral, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256};
use ring::hkdf::{KeyType, Salt, HKDF_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

pub const RELAY_HKDF_INFO: &[u8] = b"monocode-relay-e2ee-v1";
pub const RELAY_ENVELOPE_VERSION: u8 = 1;

struct Aes256KeyLen;

impl KeyType for Aes256KeyLen {
    fn len(&self) -> usize {
        32
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayEnvelope {
    pub v: u8,
    pub room_id: String,
    pub sender_id: String,
    pub seq: u64,
    pub nonce_base64: String,
    pub ciphertext_base64: String,
}

pub fn derive_key(pairing_secret_base64: &str, room_id: &str) -> Result<String, String> {
    let secret = BASE64
        .decode(pairing_secret_base64.trim().as_bytes())
        .map_err(|e| format!("Invalid pairingSecretBase64: {e}"))?;
    let key = derive_key_bytes(&secret, room_id)?;
    Ok(BASE64.encode(key))
}

pub fn derive_key_bytes(secret: &[u8], room_id: &str) -> Result<[u8; 32], String> {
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

fn decode_key_32(key_base64: &str) -> Result<[u8; 32], String> {
    let bytes = BASE64
        .decode(key_base64.trim().as_bytes())
        .map_err(|e| format!("Invalid keyBase64: {e}"))?;
    bytes
        .try_into()
        .map_err(|_| "Session key must be 32 bytes".to_string())
}

fn envelope_aad(v: u8, room_id: &str, sender_id: &str, seq: u64) -> Vec<u8> {
    format!("{v}:{room_id}:{sender_id}:{seq}").into_bytes()
}

pub fn encrypt(
    key_base64: &str,
    room_id: &str,
    sender_id: &str,
    seq: u64,
    plaintext: &str,
) -> Result<RelayEnvelope, String> {
    let key_bytes = decode_key_32(key_base64)?;
    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; 12];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| "Failed generating AES-GCM nonce".to_string())?;
    let unbound =
        UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| "Invalid AES key".to_string())?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad = envelope_aad(RELAY_ENVELOPE_VERSION, room_id, sender_id, seq);

    let mut in_out = plaintext.as_bytes().to_vec();
    key.seal_in_place_append_tag(nonce, Aad::from(&aad), &mut in_out)
        .map_err(|_| "AES-256-GCM encryption failed".to_string())?;
    Ok(RelayEnvelope {
        v: RELAY_ENVELOPE_VERSION,
        room_id: room_id.to_string(),
        sender_id: sender_id.to_string(),
        seq,
        nonce_base64: BASE64.encode(nonce_bytes),
        ciphertext_base64: BASE64.encode(&in_out),
    })
}

pub fn decrypt(key_base64: &str, envelope: &RelayEnvelope) -> Result<String, String> {
    if envelope.v != RELAY_ENVELOPE_VERSION {
        return Err(format!("Unsupported envelope version: {}", envelope.v));
    }
    let key_bytes = decode_key_32(key_base64)?;
    let nonce_vec = BASE64
        .decode(envelope.nonce_base64.as_bytes())
        .map_err(|e| format!("Invalid nonce base64: {e}"))?;
    let nonce_bytes: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| "AES-GCM nonce must be 12 bytes".to_string())?;
    let mut ciphertext = BASE64
        .decode(envelope.ciphertext_base64.as_bytes())
        .map_err(|e| format!("Invalid ciphertext base64: {e}"))?;

    let unbound =
        UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| "Invalid AES key".to_string())?;
    let key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad = envelope_aad(
        envelope.v,
        &envelope.room_id,
        &envelope.sender_id,
        envelope.seq,
    );
    let plain = key
        .open_in_place(nonce, Aad::from(&aad), &mut ciphertext)
        .map_err(|_| "AES-256-GCM authentication failed".to_string())?;
    String::from_utf8(plain.to_vec()).map_err(|_| "Decrypted payload is not valid UTF-8".into())
}

pub struct EphemeralEcdh {
    private: EphemeralPrivateKey,
    pub public_base64: String,
}

impl EphemeralEcdh {
    pub fn generate() -> Result<Self, String> {
        let rng = SystemRandom::new();
        let private = EphemeralPrivateKey::generate(&ECDH_P256, &rng)
            .map_err(|_| "Failed generating P-256 keypair".to_string())?;
        let public = private
            .compute_public_key()
            .map_err(|_| "Failed computing P-256 public key".to_string())?;
        Ok(Self {
            private,
            public_base64: BASE64.encode(public.as_ref()),
        })
    }

    pub fn agree(self, peer_public_key_base64: &str, room_id: &str) -> Result<String, String> {
        let peer_raw = BASE64
            .decode(peer_public_key_base64.trim().as_bytes())
            .map_err(|e| format!("Invalid peerPublicKeyBase64: {e}"))?;
        let peer = UnparsedPublicKey::new(&ECDH_P256, &peer_raw);
        let key = agree_ephemeral(self.private, &peer, |shared_secret| {
            derive_key_bytes(shared_secret, room_id)
        })
        .map_err(|_| "ECDH P-256 key agreement failed".to_string())??;
        Ok(BASE64.encode(key))
    }
}
