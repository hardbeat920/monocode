use pulsecode_daemon::relay_server::start_relay_server;
use pulsecode_daemon::{
    default_data_dir, remove_daemon_lock, start_daemon, write_daemon_lock, write_secret_file,
    DaemonConfig, DaemonLockInfo, DaemonState,
};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;

enum CliMode {
    Daemon(DaemonConfig),
    Relay { bind: String },
    Ctl(Vec<String>),
}

fn parse_args() -> Result<CliMode, String> {
    let mut cfg = DaemonConfig::default();
    let mut args = std::env::args().skip(1).peekable();
    let mut token_file: Option<PathBuf> = None;

    if matches!(args.peek().map(String::as_str), Some("ctl")) {
        args.next();
        return Ok(CliMode::Ctl(args.collect()));
    }

    if matches!(args.peek().map(String::as_str), Some("relay")) {
        args.next();
        let mut bind = "127.0.0.1:8787".to_string();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--bind" => {
                    bind = args.next().ok_or("Missing value for --bind")?;
                }
                "--help" | "-h" => {
                    println!("pulsecode-daemon relay [--bind 127.0.0.1:8787]");
                    std::process::exit(0);
                }
                other => return Err(format!("Unknown relay argument: {other}")),
            }
        }
        return Ok(CliMode::Relay { bind });
    }

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--bind" => {
                cfg.bind = args.next().ok_or("Missing value for --bind")?;
            }
            "--port" => {
                let raw = args.next().ok_or("Missing value for --port")?;
                cfg.port = raw.parse().map_err(|_| format!("Invalid port: {raw}"))?;
            }
            "--data-dir" => {
                let raw = args.next().ok_or("Missing value for --data-dir")?;
                cfg.data_dir = PathBuf::from(raw);
            }
            "--token" => {
                cfg.auth_token = args.next().ok_or("Missing value for --token")?;
            }
            "--token-file" => {
                let raw = args.next().ok_or("Missing value for --token-file")?;
                token_file = Some(PathBuf::from(raw));
            }
            "--gui-pid" => {
                let raw = args.next().ok_or("Missing value for --gui-pid")?;
                cfg.gui_pid = Some(raw.parse().map_err(|_| format!("Invalid pid: {raw}"))?);
            }
            "--service" => {
                cfg.service_mode = true;
            }
            "--companion-dist" => {
                let raw = args.next().ok_or("Missing value for --companion-dist")?;
                cfg.companion_dist = Some(PathBuf::from(raw));
            }
            "--web-bind" => {
                cfg.web_bind = args.next().ok_or("Missing value for --web-bind")?;
            }
            "--no-web-autostart" => {
                cfg.web_auto_start = false;
            }
            "--help" | "-h" => {
                println!(
                    "pulsecode-daemon [--bind 127.0.0.1] [--port 0] [--data-dir PATH] [--token TOKEN] [--token-file PATH] [--gui-pid PID] [--service] [--companion-dist PATH] [--web-bind 127.0.0.1:0] [--no-web-autostart]"
                );
                std::process::exit(0);
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
    }

    if cfg.data_dir.as_os_str().is_empty() {
        cfg.data_dir = default_data_dir();
    }
    if let Some(path) = token_file {
        write_secret_file(&path, cfg.auth_token.as_bytes())?;
    }
    Ok(CliMode::Daemon(cfg))
}

#[tokio::main]
async fn main() {
    let config = match parse_args() {
        Ok(CliMode::Ctl(ctl_args)) => {
            let code = pulsecode_daemon::ctl::run_cli(ctl_args).await;
            std::process::exit(code);
        }
        Ok(CliMode::Relay { bind }) => {
            let relay = match start_relay_server(&bind).await {
                Ok(r) => r,
                Err(err) => {
                    eprintln!("pulsecode-daemon relay failed: {err}");
                    std::process::exit(1);
                }
            };
            println!(
                "{}",
                json!({
                    "type": "relay-ready",
                    "url": relay.ws_url(),
                    "port": relay.addr.port(),
                    "pid": std::process::id(),
                })
            );
            let _ = tokio::signal::ctrl_c().await;
            relay.shutdown().await;
            return;
        }
        Ok(CliMode::Daemon(cfg)) => cfg,
        Err(err) => {
            eprintln!("pulsecode-daemon error: {err}");
            std::process::exit(2);
        }
    };

    let data_dir = config.data_dir.clone();
    let auth_token = config.auth_token.clone();
    let service_mode = config.service_mode;

    let state = match DaemonState::open(config) {
        Ok(s) => Arc::new(s),
        Err(err) => {
            eprintln!("pulsecode-daemon failed to open state: {err}");
            std::process::exit(1);
        }
    };
    let state_ref = Arc::clone(&state);

    let daemon = match start_daemon(state).await {
        Ok(d) => d,
        Err(err) => {
            eprintln!("pulsecode-daemon failed to start: {err}");
            std::process::exit(1);
        }
    };

    let web_info = state_ref.companion.web_info();
    let web_url = if web_info.enabled && web_info.port > 0 {
        Some(format!("http://{}:{}/", web_info.bind, web_info.port))
    } else {
        None
    };
    let web_port = (web_info.enabled && web_info.port > 0).then_some(web_info.port);

    let lock_info = DaemonLockInfo {
        pid: std::process::id(),
        port: daemon.addr.port(),
        ws_url: daemon.ws_url(),
        token: auth_token,
        service_mode,
    };
    let _ = write_daemon_lock(&data_dir, &lock_info);

    println!(
        "{}",
        json!({
            "type": "ready",
            "url": daemon.ws_url(),
            "port": daemon.addr.port(),
            "pid": std::process::id(),
            "serviceMode": service_mode,
            "webUrl": web_url,
            "webPort": web_port,
        })
    );

    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = daemon.wait_shutdown() => {}
    }
    remove_daemon_lock(&data_dir);
    daemon.shutdown().await;
}
