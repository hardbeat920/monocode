# PulseCode Direct P2P Transport — Design Note (Parked)

Status: **Parked** (pending real-device verification of chunked relay attachments).

## Goal

Eliminate relay bandwidth bottlenecks for remote mobile-to-desktop connections while keeping the existing E2EE relay for signaling and fallback.

## Shared Security & Routing Architecture

- **Signaling:** Exchange `p2p.offer`, `p2p.answer`, and `p2p.ice` over the existing E2EE relay session. The relay only sees ciphertext.
- **Anti-MITM Fingerprint Binding:** Include the peer's DTLS/TLS certificate SHA-256 fingerprint inside the authenticated signaling messages. Verify the remote peer's actual certificate fingerprint after handshake and drop immediately on mismatch.
- **Auto-Select Priority:** `LAN QUIC` → `Direct P2P` → `E2EE Relay (chunked)`.
- **Non-Blocking Fallback:** Default direct-connect timeout of **8 seconds** (configurable). The UI stays usable on the relay while direct negotiation runs in the background. Re-evaluate on network changes (ICE restart where possible).
- **STUN / TURN:** Public STUN by default. TURN is optional and user-configured with short-lived credentials from config (never hardcoded).
- **Power-User Alternative (No Code):** Document Tailscale / WireGuard as a zero-code option for direct private-network QUIC connections. Do not embed VPN tooling into the app.

## Option Comparison

| Criteria | Option A: WebRTC DataChannel | Option B: Extend Existing QUIC (`MonocodeLink`) |
|---|---|---|
| Mobile dependencies | `react-native-webrtc` (requires Expo dev build; does not run in Expo Go) | Zero new mobile JS deps; reuse `crates/mobile-link` (`quinn` + Rust FFI) |
| Desktop dependencies | Rust WebRTC crate (`webrtc` or `str0m`) in `src-tauri` | Reuse `quinn` + STUN/hole-punching logic |
| NAT traversal | Built-in ICE, STUN, TURN, trickle ICE, ICE restart | Custom hole-punching; fails under strict symmetric NAT / carrier CGNAT without a separate TURN-like relay |
| 4G/5G reliability | High (with optional TURN) | Medium (works on cone/home NAT; falls back to relay on strict CGNAT) |
| Framing & backpressure | ~16 KiB messages with transport-layer fragmentation/reassembly and `bufferedAmount` backpressure | Existing `REQUEST_LIMIT = 32 MiB`, native QUIC streams, existing mTLS pinning |
| Web Companion compatibility | Native browser WebRTC support | Not usable from browser Web Companion |
| Estimated effort | 2–3 weeks | 1–1.5 weeks (excluding TURN parity) |
| Key risks | +15–25 MB binary size, heavier native builds, ICE keepalive battery drain in background (must suspend on iOS background) | Higher maintenance burden for custom NAT traversal edge cases |

## Next Decision Needed

Choose **Option A (WebRTC DataChannel)** for reliable 4G/5G + Web Companion P2P, or **Option B (extended QUIC)** for minimal binary/dependency footprint.
