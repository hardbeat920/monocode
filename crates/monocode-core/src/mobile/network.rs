//! Which addresses a phone should try, and the local network facts that make
//! reaching the desktop from elsewhere work: mesh VPNs such as Tailscale, and
//! interface changes that invalidate a router mapping.
use monocode_mobile_link::{Address, PORT};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    net::IpAddr,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

/// The phone tries every address at once and rejects longer lists.
const MAX_ADDRESSES: usize = 16;
/// Temporary IPv6 addresses multiply per interface; a couple is enough.
const MAX_V6_PER_INTERFACE: usize = 2;

/// This desktop on a Tailscale tailnet.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Mesh {
    /// MagicDNS name, e.g. `desk.tailnet.ts.net`. It survives IP changes.
    pub name: Option<String>,
    pub ips: Vec<IpAddr>,
    /// A phone on the same tailnet, preferring one that is online.
    pub phone: Option<TailnetPhone>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TailnetPhone {
    pub name: String,
    pub online: bool,
}

/// How an address reaches this desktop, as Settings labels it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Tailscale,
    /// The address the user entered.
    Custom,
    /// The port the router opened.
    Router,
    HomeNetwork,
    Internet,
}
impl Route {
    pub fn label(self) -> &'static str {
        match self {
            Self::Tailscale => "Tailscale",
            Self::Custom => "Your address",
            Self::Router => "Router",
            Self::HomeNetwork => "Home network",
            Self::Internet => "Internet",
        }
    }
    /// The kind of network a connection came in on.
    pub fn of_ip(ip: IpAddr) -> Self {
        let ip = ip.to_canonical();
        if tailscale_ip(ip) {
            return Self::Tailscale;
        }
        match ip {
            IpAddr::V4(v) if v.is_private() || v.is_link_local() || v.is_loopback() => {
                Self::HomeNetwork
            }
            IpAddr::V6(v)
                if v.is_unique_local() || v.is_unicast_link_local() || v.is_loopback() =>
            {
                Self::HomeNetwork
            }
            // Global IPv6 is reachable from outside only where the firewall allows.
            IpAddr::V6(_) => Self::HomeNetwork,
            IpAddr::V4(_) => Self::Internet,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Rank {
    Mesh,
    Lan,
    Public,
    V6,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Local {
    name: String,
    ip: IpAddr,
}

/// Interfaces a phone cannot use: Apple peer-to-peer links, container and VM
/// bridges, 6to4 tunnels. VPN tunnels (`utun`, `wg`, `tailscale`, `zt`) stay.
fn virtual_interface(name: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "lo", "awdl", "llw", "anpi", "ap", "bridge", "docker", "veth", "br-", "vmnet", "vboxnet",
        "virbr", "gif", "stf", "cni", "flannel", "podman", "lxc", "lxd",
    ];
    PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

/// Tailscale's ranges: `100.64.0.0/10` and `fd7a:115c:a1e0::/48`.
pub(super) fn tailscale_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.octets()[0] == 100 && (64..=127).contains(&v.octets()[1]),
        IpAddr::V6(v) => v.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

fn usable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => !(v.is_loopback() || v.is_unspecified() || v.is_link_local()),
        IpAddr::V6(v) => !(v.is_loopback() || v.is_unspecified() || v.is_unicast_link_local()),
    }
}

fn rank(ip: IpAddr) -> Rank {
    if tailscale_ip(ip) {
        return Rank::Mesh;
    }
    match ip {
        IpAddr::V4(v) if v.is_private() => Rank::Lan,
        IpAddr::V4(_) => Rank::Public,
        IpAddr::V6(_) => Rank::V6,
    }
}

/// Up, usable interface addresses.
pub(super) fn locals() -> Vec<Local> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|interface| interface.is_oper_up() && !virtual_interface(&interface.name))
        .map(|interface| Local {
            ip: interface.ip(),
            name: interface.name,
        })
        .filter(|local| usable(local.ip))
        .collect()
}

/// Changes when the desktop joins another network or its addresses move,
/// which invalidates a router mapping.
pub(super) fn signature(locals: &[Local]) -> Vec<IpAddr> {
    let mut ips: Vec<IpAddr> = locals.iter().map(|local| local.ip).collect();
    ips.sort();
    ips.dedup();
    ips
}

/// Addresses to advertise, most likely to work from away first: the user's
/// remote address, the router mapping, the tailnet name, then interfaces by
/// kind. Duplicates anywhere in the list are dropped, then the list is capped.
pub(super) fn ranked(
    remote: Option<Address>,
    router: Option<Address>,
    mesh: Option<&Mesh>,
    locals: &[Local],
) -> Vec<Address> {
    let mut interfaces: Vec<&Local> = locals.iter().collect();
    // Stable sort keeps the OS order within a kind.
    interfaces.sort_by_key(|local| rank(local.ip));
    let mut v6_per_interface: HashMap<&str, usize> = HashMap::new();
    let interfaces = interfaces.into_iter().filter(|local| {
        if !local.ip.is_ipv6() || tailscale_ip(local.ip) {
            return true;
        }
        let count = v6_per_interface.entry(local.name.as_str()).or_default();
        *count += 1;
        *count <= MAX_V6_PER_INTERFACE
    });
    let direct = |ip: IpAddr| Address {
        host: ip.to_string(),
        port: PORT,
    };
    let mesh_name = mesh
        .and_then(|mesh| mesh.name.clone())
        .map(|host| Address { host, port: PORT });
    let mesh_ips = mesh
        .into_iter()
        .flat_map(|mesh| mesh.ips.iter().copied().map(direct));
    let mut seen = HashSet::new();
    remote
        .into_iter()
        .chain(router)
        .chain(mesh_name)
        .chain(mesh_ips)
        .chain(interfaces.map(|local| direct(local.ip)))
        .filter(|address| seen.insert((address.host.to_ascii_lowercase(), address.port)))
        .take(MAX_ADDRESSES)
        .collect()
}

/// Where the Tailscale CLI lives; GUI apps don't inherit a shell `PATH`.
fn tailscale_binaries() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &[
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
            "tailscale",
        ]
    } else if cfg!(windows) {
        &[r"C:\Program Files\Tailscale\tailscale.exe", "tailscale"]
    } else {
        &[
            "/usr/bin/tailscale",
            "/usr/local/bin/tailscale",
            "tailscale",
        ]
    }
}

/// Runs `program args`, giving up after `limit`. Output is read on its own
/// thread so a large status can't fill the pipe and stall the child.
fn output(program: &str, args: &[&str], limit: Duration) -> Option<Vec<u8>> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        bytes
    });
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.join().ok(),
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// Tailscale on this desktop, in the terms of what the user should do next.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Tailscale {
    /// Not checked yet, or mobile access is off.
    #[default]
    Unknown,
    NotInstalled,
    /// Installed but disconnected.
    Off,
    NeedsLogin,
    Running(Mesh),
}
impl Tailscale {
    pub fn mesh(&self) -> Option<&Mesh> {
        match self {
            Self::Running(mesh) => Some(mesh),
            _ => None,
        }
    }
}

/// Only `BackendState` says whether the tailnet is up: a stopped Tailscale
/// still reports the name and addresses from its last network map.
fn parse_status(json: &[u8]) -> Option<Tailscale> {
    let status: serde_json::Value = serde_json::from_slice(json).ok()?;
    match status["BackendState"].as_str()? {
        "Running" => {}
        "NeedsLogin" | "NeedsMachineAuth" => return Some(Tailscale::NeedsLogin),
        _ => return Some(Tailscale::Off),
    }
    let me = &status["Self"];
    let name = me["DNSName"]
        .as_str()
        .map(|name| name.trim_end_matches('.').to_owned())
        .filter(|name| !name.is_empty());
    let ips = me["TailscaleIPs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|ip| ip.as_str()?.parse().ok())
        .collect();
    let mut phones: Vec<TailnetPhone> = status["Peer"]
        .as_object()
        .into_iter()
        .flat_map(|peers| peers.values())
        .filter(|peer| matches!(peer["OS"].as_str(), Some("iOS" | "android")))
        .map(|peer| TailnetPhone {
            name: peer["HostName"]
                .as_str()
                .filter(|name| !name.is_empty())
                .unwrap_or("Phone")
                .to_owned(),
            online: peer["Online"].as_bool().unwrap_or(false),
        })
        .collect();
    phones.sort_by_key(|phone| !phone.online);
    Some(Tailscale::Running(Mesh {
        name,
        ips,
        phone: phones.into_iter().next(),
    }))
}

/// Without a readable CLI, an interface holding Tailscale's IPv6 prefix shows
/// the tailnet is up. A `100.64.0.0/10` address alone does not: carriers and
/// other VPNs use that range too.
fn from_interfaces(locals: &[Local]) -> Option<Mesh> {
    let tunnels: HashSet<&str> = locals
        .iter()
        .filter(|local| local.ip.is_ipv6() && tailscale_ip(local.ip))
        .map(|local| local.name.as_str())
        .collect();
    let ips: Vec<IpAddr> = locals
        .iter()
        .filter(|local| tunnels.contains(local.name.as_str()) && tailscale_ip(local.ip))
        .map(|local| local.ip)
        .collect();
    (!ips.is_empty()).then_some(Mesh {
        name: None,
        ips,
        phone: None,
    })
}

/// Asks the Tailscale CLI, falling back to the interfaces when it can't answer.
pub(super) fn tailscale(locals: &[Local]) -> Tailscale {
    let limit = Duration::from_secs(3);
    let answer = tailscale_binaries().iter().find_map(|binary| {
        // Peers included: they show whether a phone has joined the tailnet.
        output(binary, &["status", "--json"], limit).and_then(|json| parse_status(&json))
    });
    if let Some(answer) = answer {
        return answer;
    }
    if let Some(mesh) = from_interfaces(locals) {
        return Tailscale::Running(mesh);
    }
    let installed = tailscale_binaries().iter().any(|binary| {
        std::path::Path::new(binary).is_absolute() && std::path::Path::new(binary).exists()
    });
    if installed {
        Tailscale::Off
    } else {
        Tailscale::NotInstalled
    }
}

/// Another computer on this tailnet that could be serving models.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TailnetPeer {
    /// The MagicDNS name without its trailing dot, else an IPv4 address.
    pub host: String,
    pub name: String,
}

/// Online, non-phone peers of a running tailnet. Empty when Tailscale is off.
pub fn tailnet_peers() -> Vec<TailnetPeer> {
    let limit = Duration::from_secs(3);
    tailscale_binaries()
        .iter()
        .find_map(|binary| output(binary, &["status", "--json"], limit))
        .map(|json| parse_peers(&json))
        .unwrap_or_default()
}

fn parse_peers(json: &[u8]) -> Vec<TailnetPeer> {
    let Ok(status) = serde_json::from_slice::<serde_json::Value>(json) else {
        return Vec::new();
    };
    if status["BackendState"] != "Running" {
        return Vec::new();
    }
    let mut peers: Vec<TailnetPeer> = status["Peer"]
        .as_object()
        .into_iter()
        .flat_map(|peers| peers.values())
        .filter(|peer| peer["Online"] == true)
        .filter(|peer| !matches!(peer["OS"].as_str(), Some("iOS" | "android")))
        .filter_map(|peer| {
            let dns = peer["DNSName"]
                .as_str()
                .map(|name| name.trim_end_matches('.'))
                .filter(|name| !name.is_empty());
            let ip = peer["TailscaleIPs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|ip| ip.as_str()?.parse::<IpAddr>().ok())
                .find(IpAddr::is_ipv4);
            let host = dns.map(str::to_owned).or(ip.map(|ip| ip.to_string()))?;
            let name = peer["HostName"]
                .as_str()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .or_else(|| Some(dns?.split('.').next()?.to_owned()))
                .unwrap_or_else(|| host.clone());
            Some(TailnetPeer { host, name })
        })
        .collect();
    peers.sort_by(|a, b| a.name.cmp(&b.name));
    peers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tailnet_peers_are_online_computers_only() {
        let json = br#"{"BackendState":"Running","Peer":{
            "a":{"OS":"linux","HostName":"gpu-box","DNSName":"gpu-box.tail.ts.net.","TailscaleIPs":["100.90.1.3"],"Online":true},
            "b":{"OS":"iOS","HostName":"iphone","DNSName":"iphone.tail.ts.net.","Online":true},
            "c":{"OS":"windows","HostName":"old","DNSName":"old.tail.ts.net.","Online":false},
            "d":{"OS":"macOS","HostName":"","DNSName":"","TailscaleIPs":["fd7a:115c:a1e0::4","100.90.1.4"],"Online":true}}}"#;
        assert_eq!(
            parse_peers(json),
            vec![
                TailnetPeer {
                    host: "100.90.1.4".into(),
                    name: "100.90.1.4".into()
                },
                TailnetPeer {
                    host: "gpu-box.tail.ts.net".into(),
                    name: "gpu-box".into()
                },
            ]
        );
        let stopped = br#"{"BackendState":"Stopped","Peer":{"a":{"Online":true,"DNSName":"x."}}}"#;
        assert!(parse_peers(stopped).is_empty());
    }

    fn local(name: &str, ip: &str) -> Local {
        Local {
            name: name.into(),
            ip: ip.parse().unwrap(),
        }
    }
    fn hosts(addresses: &[Address]) -> Vec<&str> {
        addresses.iter().map(|a| a.host.as_str()).collect()
    }

    #[test]
    fn virtual_interfaces_are_skipped_but_vpn_tunnels_are_kept() {
        for name in [
            "awdl0",
            "llw0",
            "bridge100",
            "docker0",
            "veth12",
            "br-abc",
            "anpi0",
            "ap1",
        ] {
            assert!(virtual_interface(name), "{name}");
        }
        for name in [
            "en0",
            "en1",
            "utun4",
            "tailscale0",
            "wg0",
            "zt1234",
            "eth0",
            "wlan0",
        ] {
            assert!(!virtual_interface(name), "{name}");
        }
    }

    #[test]
    fn tailscale_ranges_are_recognized() {
        assert!(tailscale_ip("100.101.1.2".parse().unwrap()));
        assert!(tailscale_ip("fd7a:115c:a1e0::1".parse().unwrap()));
        assert!(!tailscale_ip("100.128.0.1".parse().unwrap()));
        assert!(!tailscale_ip("192.168.1.2".parse().unwrap()));
    }

    #[test]
    fn link_local_addresses_are_unusable() {
        assert!(!usable("169.254.3.4".parse().unwrap()));
        assert!(!usable("fe80::1".parse().unwrap()));
        assert!(usable("192.168.1.2".parse().unwrap()));
    }

    #[test]
    fn reachable_from_away_comes_first_and_duplicates_anywhere_are_dropped() {
        let locals = [
            local("en0", "2001:db8::1"),
            local("en0", "192.168.1.20"),
            local("utun4", "100.90.1.2"),
            local("en1", "192.168.1.20"),
            local("en5", "203.0.113.9"),
        ];
        let mesh = Mesh {
            name: Some("desk.tail.ts.net".into()),
            ips: vec!["100.90.1.2".parse().unwrap()],
            phone: None,
        };
        let remote = Address::parse("home.example.com").unwrap();
        let router = Address {
            host: "198.51.100.7".into(),
            port: 41000,
        };
        let result = ranked(Some(remote), Some(router), Some(&mesh), &locals);
        assert_eq!(
            hosts(&result),
            [
                "home.example.com",
                "198.51.100.7",
                "desk.tail.ts.net",
                "100.90.1.2",
                "192.168.1.20",
                "203.0.113.9",
                "2001:db8::1",
            ]
        );
    }

    #[test]
    fn temporary_ipv6_addresses_cannot_crowd_out_the_rest() {
        let mut locals: Vec<Local> = (1..=30)
            .map(|n| local("en0", &format!("2001:db8::{n:x}")))
            .collect();
        locals.push(local("en0", "10.0.0.5"));
        let result = ranked(None, None, None, &locals);
        assert_eq!(hosts(&result), ["10.0.0.5", "2001:db8::1", "2001:db8::2"]);
    }

    #[test]
    fn the_list_never_exceeds_what_the_phone_accepts() {
        let locals: Vec<Local> = (1..=40)
            .map(|n| local(&format!("en{n}"), &format!("10.0.0.{n}")))
            .collect();
        assert_eq!(ranked(None, None, None, &locals).len(), MAX_ADDRESSES);
    }

    #[test]
    fn tailscale_status_gives_the_magicdns_name_only_while_running() {
        let running = br#"{"BackendState":"Running","Self":{"DNSName":"desk.tail.ts.net.","TailscaleIPs":["100.90.1.2","fd7a:115c:a1e0::2"]},"Peer":{"a":{"OS":"windows","HostName":"pc","Online":true},"b":{"OS":"iOS","HostName":"old-ipad","Online":false},"c":{"OS":"iOS","HostName":"iphone","Online":true}}}"#;
        assert_eq!(
            parse_status(running),
            Some(Tailscale::Running(Mesh {
                name: Some("desk.tail.ts.net".into()),
                ips: vec![
                    "100.90.1.2".parse().unwrap(),
                    "fd7a:115c:a1e0::2".parse().unwrap()
                ],
                phone: Some(TailnetPhone {
                    name: "iphone".into(),
                    online: true,
                }),
            }))
        );
        // A stopped Tailscale keeps its last name and addresses; they prove nothing.
        let stopped = br#"{"BackendState":"Stopped","Self":{"DNSName":"desk.tail.ts.net.","TailscaleIPs":["100.90.1.2"]}}"#;
        assert_eq!(parse_status(stopped), Some(Tailscale::Off));
        let login = br#"{"BackendState":"NeedsLogin","Self":{}}"#;
        assert_eq!(parse_status(login), Some(Tailscale::NeedsLogin));
        assert_eq!(parse_status(b"not json"), None);
    }

    #[test]
    fn a_carrier_nat_address_alone_is_not_taken_for_tailscale() {
        assert_eq!(from_interfaces(&[local("en0", "100.70.1.2")]), None);
        let tailnet = [
            local("utun4", "100.90.1.2"),
            local("utun4", "fd7a:115c:a1e0::2"),
            local("en0", "100.70.1.2"),
        ];
        assert_eq!(
            from_interfaces(&tailnet).map(|mesh| mesh.ips),
            Some(vec![
                "100.90.1.2".parse().unwrap(),
                "fd7a:115c:a1e0::2".parse().unwrap()
            ])
        );
    }

    #[test]
    fn connections_are_labelled_by_the_network_they_came_in_on() {
        let route = |ip: &str| Route::of_ip(ip.parse().unwrap());
        assert_eq!(route("100.90.1.2"), Route::Tailscale);
        assert_eq!(route("::ffff:100.90.1.2"), Route::Tailscale);
        assert_eq!(route("fd7a:115c:a1e0::9"), Route::Tailscale);
        assert_eq!(route("192.168.1.9"), Route::HomeNetwork);
        assert_eq!(route("::ffff:10.0.0.4"), Route::HomeNetwork);
        assert_eq!(route("203.0.113.9"), Route::Internet);
    }
}
