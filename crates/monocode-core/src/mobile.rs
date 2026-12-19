//! Mobile access: a paired phone browses and drives the desktop workspace over
//! the QUIC link in `monocode-mobile-link`. The host here is app-agnostic; the
//! app answers [`host::Event`]s from its own state.
mod awake;
pub mod catalog;
pub mod host;
pub mod network;
pub mod notify;
mod router;
pub mod watch;

pub use host::{
    Away, Device, Event, Invite, LastConnection, MobileHost, Push, PushRegistration, Request,
    Status, WatchStart,
};
pub use monocode_mobile_link::Address;
pub use network::{tailnet_peers, Mesh, Route, TailnetPeer, TailnetPhone, Tailscale};
