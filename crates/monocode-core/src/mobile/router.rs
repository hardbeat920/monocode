//! Automatic NAT-PMP/UPnP UDP mapping so a phone can reach the desktop away
//! from its network, plus the tailnet lookup that works where mapping can't.
use super::{host::MobileHost, network};
use monocode_mobile_link::{Address, PORT};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket},
    time::{Duration, Instant},
};

enum Mapping {
    NatPmp {
        port: u16,
        host: Ipv4Addr,
    },
    Upnp {
        gateway: Box<igd_next::Gateway>,
        port: u16,
        local: SocketAddr,
        host: IpAddr,
    },
}
impl Mapping {
    fn address(&self) -> Address {
        match self {
            Self::NatPmp { port, host } => Address {
                host: host.to_string(),
                port: *port,
            },
            Self::Upnp { port, host, .. } => Address {
                host: host.to_string(),
                port: *port,
            },
        }
    }
    fn renew(&self) -> Result<(), String> {
        match self {
            Self::NatPmp { port, .. } => nat_mapping(*port, 3600).map(|_| ()),
            Self::Upnp {
                gateway,
                port,
                local,
                ..
            } => gateway
                .add_port(
                    igd_next::PortMappingProtocol::UDP,
                    *port,
                    *local,
                    3600,
                    "MonoCode mobile",
                )
                .map_err(|e| e.to_string()),
        }
    }
}
impl Drop for Mapping {
    fn drop(&mut self) {
        match self {
            Self::NatPmp { port, .. } => {
                let _ = nat_mapping(*port, 0);
            }
            Self::Upnp { gateway, port, .. } => {
                let _ = gateway.remove_port(igd_next::PortMappingProtocol::UDP, *port);
            }
        }
    }
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let octets = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_multicast()
                || (octets[0] == 100 && (64..=127).contains(&octets[1])))
        }
        IpAddr::V6(v) => {
            !v.is_loopback()
                && !v.is_unspecified()
                && !v.is_unicast_link_local()
                && !v.is_unique_local()
        }
    }
}
fn response(client: &mut natpmp::Natpmp) -> Result<natpmp::Response, String> {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(response) = client.read_response_or_retry() {
            return Ok(response);
        }
        if Instant::now() >= deadline {
            return Err("Router did not answer NAT-PMP".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
const BEHIND_NAT: &str = "Router is behind another NAT (common on 5G, Starlink and some fiber), so it can't open a port. Use Tailscale on this desktop and your phone, or add a reachable remote address.";

fn nat_mapping(port: u16, lifetime: u32) -> Result<(Ipv4Addr, u16), String> {
    let mut client = natpmp::Natpmp::new().map_err(|e| e.to_string())?;
    client
        .send_public_address_request()
        .map_err(|e| e.to_string())?;
    let natpmp::Response::Gateway(gateway) = response(&mut client)? else {
        return Err("Invalid NAT-PMP response".into());
    };
    let host = *gateway.public_address();
    if lifetime != 0 && !public(IpAddr::V4(host)) {
        return Err(BEHIND_NAT.into());
    }
    client
        .send_port_mapping_request(natpmp::Protocol::UDP, PORT, port, lifetime)
        .map_err(|e| e.to_string())?;
    let natpmp::Response::UDP(mapping) = response(&mut client)? else {
        return Err("Invalid NAT-PMP mapping".into());
    };
    Ok((host, mapping.public_port()))
}
fn map() -> Result<Mapping, String> {
    if let Ok((host, port)) = nat_mapping(PORT, 3600) {
        return Ok(Mapping::NatPmp { port, host });
    }
    let mut search = igd_next::SearchOptions::default();
    search.timeout = Some(Duration::from_secs(3));
    let gateway = igd_next::search_gateway(search).map_err(|_| "Router could not open a port. Add a reachable remote address or forward the UDP port manually.".to_string())?;
    let host = gateway.get_external_ip().map_err(|e| e.to_string())?;
    if !public(host) {
        return Err(BEHIND_NAT.into());
    }
    let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    socket.connect(gateway.addr).map_err(|e| e.to_string())?;
    let local = SocketAddr::new(socket.local_addr().map_err(|e| e.to_string())?.ip(), PORT);
    let port = gateway
        .add_any_port(
            igd_next::PortMappingProtocol::UDP,
            local,
            3600,
            "MonoCode mobile",
        )
        .map_err(|e| e.to_string())?;
    Ok(Mapping::Upnp {
        gateway: Box::new(gateway),
        port,
        local,
        host,
    })
}
/// Seconds to wait before retry `attempt` (1-based): 5s doubling to 5 min.
fn backoff(attempt: u32) -> Duration {
    Duration::from_secs((5u64 << attempt.saturating_sub(1).min(6)).min(300))
}

// A single manager owns the lease. It finishes removing an old mapping before
// making another, including when configuration changes during discovery.
// Router discovery and renewal block, so the manager runs on its own thread.
//
// Mapping is retried with backoff instead of once: right after wake Wi-Fi is
// often still joining, and a lost renewal is usually transient. Joining
// another network or waking from sleep invalidates the lease, so either one
// maps again at once. The same loop keeps the tailnet identity current.
pub(super) fn restart(host: &MobileHost) {
    if !host.router_claim() {
        return;
    }
    let service = host.clone();
    let spawned = std::thread::Builder::new()
        .name("monocode-mobile-router".into())
        .spawn(move || {
            const TICK: Duration = Duration::from_secs(1);
            const RENEW: Duration = Duration::from_secs(1200);
            const NETWORK_CHECK: Duration = Duration::from_secs(5);
            const MESH_CHECK: Duration = Duration::from_secs(60);
            let mut mapping: Option<Mapping> = None;
            let mut failures = 0u32;
            // `None` maps on the next tick.
            let mut next_attempt: Option<Instant> = Some(Instant::now());
            let mut renewed = Instant::now();
            let mut last_tick = Instant::now();
            let mut network_checked = Instant::now();
            let mut signature = network::signature(&network::locals());
            let mut mesh_checked: Option<Instant> = None;
            loop {
                // A tick far longer than the sleep means the machine slept.
                let woke = last_tick.elapsed() > Duration::from_secs(30);
                last_tick = Instant::now();
                let mut changed = woke;
                if woke || network_checked.elapsed() >= NETWORK_CHECK {
                    network_checked = Instant::now();
                    let now = network::signature(&network::locals());
                    if now != signature {
                        signature = now;
                        changed = true;
                    }
                }

                // Phones get the tailnet name in their address list, so keep it
                // current while they may connect, not only while Settings is open.
                if service.mesh_wanted()
                    && (changed || mesh_checked.is_none_or(|at| at.elapsed() >= MESH_CHECK))
                {
                    mesh_checked = Some(Instant::now());
                    service.set_tailscale(network::tailscale(&network::locals()));
                }

                if !service.router_config() {
                    drop(mapping.take());
                    service.router_result(None, "Off".into());
                    service.set_behind_nat(false);
                    failures = 0;
                    next_attempt = Some(Instant::now());
                } else {
                    if changed && mapping.is_some() {
                        // The lease belongs to the old network; ask again.
                        drop(mapping.take());
                        service.router_result(None, "Network changed. Asking the router…".into());
                        failures = 0;
                        next_attempt = Some(Instant::now());
                    } else if changed && next_attempt.is_some() {
                        failures = 0;
                        next_attempt = Some(Instant::now());
                    }
                    if mapping.is_none() && next_attempt.is_some_and(|at| Instant::now() >= at) {
                        if failures == 0 {
                            service.router_result(None, "Asking the router…".into());
                        }
                        match map() {
                            // Recheck after blocking router discovery; disabling never
                            // leaves a newly discovered address advertised.
                            Ok(value) if service.router_config() => {
                                service.router_result(Some(value.address()), "Open".into());
                                service.set_behind_nat(false);
                                mapping = Some(value);
                                renewed = Instant::now();
                                failures = 0;
                                next_attempt = None;
                            }
                            Ok(value) => drop(value),
                            Err(error) => {
                                failures += 1;
                                let wait = backoff(failures);
                                service.set_behind_nat(error == BEHIND_NAT);
                                service.router_result(
                                    None,
                                    format!(
                                        "{}. Retrying in {}.",
                                        error.trim_end_matches('.'),
                                        human(wait)
                                    ),
                                );
                                next_attempt = Some(Instant::now() + wait);
                            }
                        }
                    } else if renewed.elapsed() >= RENEW {
                        if let Some(value) = mapping.take() {
                            match value.renew() {
                                Ok(()) => {
                                    mapping = Some(value);
                                    renewed = Instant::now();
                                }
                                Err(_) => {
                                    drop(value);
                                    service.router_result(
                                        None,
                                        "Router mapping expired. Asking the router again…".into(),
                                    );
                                    failures = 0;
                                    next_attempt = Some(Instant::now());
                                }
                            }
                        }
                    }
                }
                if service.is_shut_down() {
                    drop(mapping.take());
                    break;
                }
                std::thread::sleep(TICK);
            }
        });
    if spawned.is_err() {
        host.router_result(None, "Router setup failed".into());
    }
}

fn human(wait: Duration) -> String {
    let secs = wait.as_secs();
    if secs < 60 {
        format!("{secs}s")
    } else {
        format!("{} min", secs / 60)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_back_off_from_seconds_to_a_five_minute_ceiling() {
        let waits: Vec<u64> = (1..=9).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(waits, [5, 10, 20, 40, 80, 160, 300, 300, 300]);
    }

    #[test]
    fn carrier_nat_ranges_are_not_public() {
        assert!(!public("100.70.1.1".parse().unwrap()));
        assert!(!public("192.168.0.1".parse().unwrap()));
        assert!(public("203.0.113.5".parse().unwrap()));
    }
}
