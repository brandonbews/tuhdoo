//! OS background service installation (`launchd` on macOS, `systemd --user` on Linux).

use std::net::SocketAddr;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;
#[cfg(target_os = "macos")]
use std::time::Duration;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const LAUNCHD_LABEL: &str = "com.tuhdoo.daemon";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const SYSTEMD_UNIT: &str = "tuhdoo.service";

const STANDARD_LAUNCHD_PATHS: &[&str] = &[
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

pub fn parse_bind_addr(bind: &str) -> Result<SocketAddr, String> {
    bind.trim().parse::<SocketAddr>().map_err(|_| {
        format!(
            "invalid bind address `{bind}`; expected HOST:PORT (e.g. 127.0.0.1:7420 or [::1]:7420)"
        )
    })
}

pub fn check_bind_auth_guard(
    addr: SocketAddr,
    has_auth_token: bool,
    allow_unauthenticated: bool,
) -> Result<(), String> {
    if !addr.ip().is_loopback() && !has_auth_token && !allow_unauthenticated {
        return Err(format!(
            "refusing to bind non-loopback address {addr} without authentication; \
             set `auth_token` in config.toml or export `TUHDOO_AUTH_TOKEN` \
             (preferred over `--token`, which is visible in `ps`), \
             or pass `--allow-unauthenticated` to opt out"
        ));
    }
    Ok(())
}

pub fn check_service_install_auth_guard(
    addr: SocketAddr,
    has_config_token: bool,
    has_env_token: bool,
    allow_unauthenticated: bool,
    config_path: &Path,
) -> Result<(), String> {
    if !addr.ip().is_loopback() && !has_config_token && !allow_unauthenticated {
        if has_env_token {
            return Err(format!(
                "refusing to install background service on non-loopback address {addr}: \
                 `TUHDOO_AUTH_TOKEN` in this shell is not inherited by background services; \
                 set `auth_token` in {} or pass `--allow-unauthenticated` to opt out",
                config_path.display()
            ));
        }
        return check_bind_auth_guard(addr, false, false);
    }
    Ok(())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn build_launchd_path(current_path: Option<&str>) -> String {
    let mut entries: Vec<String> = STANDARD_LAUNCHD_PATHS
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    if let Some(current) = current_path {
        for part in current.split(':').filter(|p| !p.is_empty()) {
            if !entries.iter().any(|e| e == part) {
                entries.push(part.to_string());
            }
        }
    }
    entries.join(":")
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn render_launchd_plist(
    exe: &Path,
    bind: &str,
    log_path: &Path,
    allow_unauthenticated: bool,
) -> String {
    let path_env = build_launchd_path(std::env::var("PATH").ok().as_deref());
    render_launchd_plist_with_path(exe, bind, log_path, allow_unauthenticated, &path_env)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn render_launchd_plist_with_path(
    exe: &Path,
    bind: &str,
    log_path: &Path,
    allow_unauthenticated: bool,
    path_env: &str,
) -> String {
    let exe_s = xml_escape(&exe.display().to_string());
    let bind_s = xml_escape(bind);
    let log_s = xml_escape(&log_path.display().to_string());
    let path_s = xml_escape(path_env);
    let extra_arg = if allow_unauthenticated {
        "\n    <string>--allow-unauthenticated</string>"
    } else {
        ""
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe_s}</string>
    <string>serve</string>
    <string>--bind</string>
    <string>{bind_s}</string>{extra_arg}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>{path_s}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>{log_s}</string>
  <key>StandardErrorPath</key>
  <string>{log_s}</string>
</dict>
</plist>
"#
    )
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn render_systemd_unit(exe: &Path, bind: &str, allow_unauthenticated: bool) -> String {
    let exe_s = escape_systemd_arg(&exe.display().to_string());
    let bind_s = escape_systemd_arg(bind);
    let extra_arg = if allow_unauthenticated {
        " --allow-unauthenticated"
    } else {
        ""
    };
    format!(
        r#"[Unit]
Description=tuhdoo local task tracker and MCP daemon
After=network-online.target

[Service]
ExecStart="{exe_s}" serve --bind {bind_s}{extra_arg}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
"#
    )
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn escape_systemd_arg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '%' => out.push_str("%%"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn install(bind: &str, allow_unauthenticated: bool) -> Result<(), String> {
    let parsed_addr = parse_bind_addr(bind)?;
    let canonical_bind = parsed_addr.to_string();
    let client_url = crate::client_base_url_from_bind(&canonical_bind);
    let exe = std::env::current_exe().map_err(|e| format!("failed to locate binary: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        let home = dirs::home_dir().ok_or("could not resolve home directory")?;
        let agents_dir = home.join("Library/LaunchAgents");
        let logs_dir = home.join("Library/Logs");
        std::fs::create_dir_all(&agents_dir).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&logs_dir).map_err(|e| e.to_string())?;

        let plist_path = agents_dir.join(format!("{LAUNCHD_LABEL}.plist"));
        let log_path = logs_dir.join("tuhdoo.log");
        let domain = macos_gui_domain();
        let service_target = format!("{domain}/{LAUNCHD_LABEL}");

        // Unload any previously running service before overwriting the plist.
        let bootout = Command::new("launchctl")
            .args(["bootout", &service_target])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if bootout.map(|s| s.success()).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(250));
        }

        let plist = render_launchd_plist(&exe, &canonical_bind, &log_path, allow_unauthenticated);
        std::fs::write(&plist_path, plist).map_err(|e| e.to_string())?;

        let status = Command::new("launchctl")
            .arg("bootstrap")
            .arg(&domain)
            .arg(&plist_path)
            .status()
            .map_err(|e| format!("failed to run launchctl: {e}"))?;
        if !status.success() {
            return Err(format!(
                "launchctl bootstrap failed (plist written to {})",
                plist_path.display()
            ));
        }
        println!("Installed launchd service: {}", plist_path.display());
        println!("Logs: {}", log_path.display());
        println!("Web UI: {client_url}");
        println!("MCP URL: {client_url}/mcp");
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let cfg = dirs::config_dir().ok_or("could not resolve config directory")?;
        let unit_dir = cfg.join("systemd/user");
        std::fs::create_dir_all(&unit_dir).map_err(|e| e.to_string())?;
        let unit_path = unit_dir.join(SYSTEMD_UNIT);
        std::fs::write(
            &unit_path,
            render_systemd_unit(&exe, &canonical_bind, allow_unauthenticated),
        )
        .map_err(|e| e.to_string())?;

        run_cmd("systemctl", &["--user", "daemon-reload"])?;
        run_cmd("systemctl", &["--user", "enable", SYSTEMD_UNIT])?;
        run_cmd("systemctl", &["--user", "restart", SYSTEMD_UNIT])?;
        println!("Installed systemd user service: {}", unit_path.display());
        println!("Web UI: {client_url}");
        println!("MCP URL: {client_url}/mcp");
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (exe, canonical_bind, client_url, allow_unauthenticated);
        Err("service install is supported on macOS (launchd) and Linux (systemd --user)".into())
    }
}

pub fn uninstall() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let plist_path = macos_plist_path()?;
        let log_path = macos_log_path()?;
        let domain = macos_gui_domain();
        let service_target = format!("{domain}/{LAUNCHD_LABEL}");
        let _ = Command::new("launchctl")
            .args(["bootout", &service_target])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        remove_if_exists(&plist_path)?;
        remove_if_exists(&log_path)?;
        println!("Uninstalled launchd service ({LAUNCHD_LABEL})");
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("systemctl")
            .args(["--user", "disable", "--now", SYSTEMD_UNIT])
            .status();
        if let Some(cfg) = dirs::config_dir() {
            let unit_path = cfg.join("systemd/user").join(SYSTEMD_UNIT);
            remove_if_exists(&unit_path)?;
        }
        let _ = Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .status();
        println!("Uninstalled systemd user service ({SYSTEMD_UNIT})");
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Err("service uninstall is supported on macOS and Linux".into())
    }
}

pub fn status() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let plist_path = macos_plist_path()?;
        let domain = macos_gui_domain();
        let target = format!("{domain}/{LAUNCHD_LABEL}");
        let out = Command::new("launchctl")
            .args(["print", &target])
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            println!(
                "Service {LAUNCHD_LABEL} is loaded ({})",
                plist_path.display()
            );
        } else if plist_path.exists() {
            println!(
                "Service plist exists at {}, but is not currently loaded.",
                plist_path.display()
            );
        } else {
            println!("Service {LAUNCHD_LABEL} is not installed.");
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let out = Command::new("systemctl")
            .args(["--user", "is-active", SYSTEMD_UNIT])
            .output()
            .map_err(|e| e.to_string())?;
        let state = String::from_utf8_lossy(&out.stdout).trim().to_string();
        println!(
            "Service {SYSTEMD_UNIT}: {}",
            if state.is_empty() { "inactive" } else { &state }
        );
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        Err("service status is supported on macOS and Linux".into())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn remove_if_exists(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("failed to remove {}: {e}", path.display())),
    }
}

#[cfg(target_os = "macos")]
fn macos_plist_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("could not resolve home directory")?;
    Ok(home.join(format!("Library/LaunchAgents/{LAUNCHD_LABEL}.plist")))
}

#[cfg(target_os = "macos")]
fn macos_log_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("could not resolve home directory")?;
    Ok(home.join("Library/Logs/tuhdoo.log"))
}

#[cfg(target_os = "macos")]
fn macos_gui_domain() -> String {
    let uid = Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_else(|| "501".to_string());
    format!("gui/{uid}")
}

#[cfg(target_os = "linux")]
fn run_cmd(bin: &str, args: &[&str]) -> Result<(), String> {
    let status = Command::new(bin)
        .args(args)
        .status()
        .map_err(|e| format!("failed to run {bin}: {e}"))?;
    if !status.success() {
        return Err(format!("{bin} {:?} exited with {status}", args));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_bind_addr_and_auth_guard() {
        let lo4 = parse_bind_addr("127.0.0.1:7420").unwrap();
        assert!(check_bind_auth_guard(lo4, false, false).is_ok());

        let lo6 = parse_bind_addr("[::1]:7420").unwrap();
        assert!(check_bind_auth_guard(lo6, false, false).is_ok());

        let all4 = parse_bind_addr("0.0.0.0:7420").unwrap();
        let err = check_bind_auth_guard(all4, false, false).unwrap_err();
        assert!(err.contains("TUHDOO_AUTH_TOKEN"));
        assert!(err.contains("config.toml"));
        assert!(err.contains("--allow-unauthenticated"));

        assert!(check_bind_auth_guard(all4, true, false).is_ok());
        assert!(check_bind_auth_guard(all4, false, true).is_ok());

        let all6 = parse_bind_addr("[::]:7420").unwrap();
        assert!(check_bind_auth_guard(all6, false, false).is_err());

        let lan = parse_bind_addr("192.168.1.10:7420").unwrap();
        assert!(check_bind_auth_guard(lan, false, false).is_err());

        assert!(parse_bind_addr("not-a-socket-addr").is_err());
        assert!(parse_bind_addr("127.0.0.1:7420 --evil").is_err());

        // Background service install must require config.toml auth_token (shell env is not inherited).
        let cfg_path = Path::new("/tmp/config.toml");
        assert!(check_service_install_auth_guard(lo4, false, false, false, cfg_path).is_ok());
        assert!(check_service_install_auth_guard(all4, true, false, false, cfg_path).is_ok());
        assert!(check_service_install_auth_guard(all4, false, true, true, cfg_path).is_ok());
        let env_only_err =
            check_service_install_auth_guard(all4, false, true, false, cfg_path).unwrap_err();
        assert!(env_only_err.contains("not inherited"));
        assert!(env_only_err.contains("/tmp/config.toml"));
        assert!(check_service_install_auth_guard(all4, false, false, false, cfg_path).is_err());
    }

    #[test]
    fn renders_valid_launchd_and_systemd_files() {
        let plist = render_launchd_plist_with_path(
            Path::new("/usr/local/bin/tuhdoo"),
            "127.0.0.1:7420",
            Path::new("/tmp/tuhdoo.log"),
            false,
            &build_launchd_path(Some("/usr/bin:/Users/me/.cargo/bin:/opt/homebrew/bin")),
        );
        assert!(plist.contains(LAUNCHD_LABEL));
        assert!(plist.contains("/usr/local/bin/tuhdoo"));
        assert!(plist.contains("127.0.0.1:7420"));
        assert!(!plist.contains("--allow-unauthenticated"));
        assert!(plist.contains("<key>EnvironmentVariables</key>"));
        assert!(plist.contains(
            "<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/Users/me/.cargo/bin</string>"
        ));

        let plist_unauth = render_launchd_plist_with_path(
            Path::new("/usr/local/bin/tuhdoo"),
            "0.0.0.0:7420",
            Path::new("/tmp/tuhdoo.log"),
            true,
            &build_launchd_path(Some("/custom/a&b<c>")),
        );
        assert!(plist_unauth.contains("<string>--allow-unauthenticated</string>"));
        assert!(plist_unauth.contains("/custom/a&amp;b&lt;c&gt;"));

        let unit = render_systemd_unit(Path::new("/usr/local/bin/tuhdoo"), "127.0.0.1:7420", false);
        assert!(unit.contains("ExecStart=\"/usr/local/bin/tuhdoo\" serve --bind 127.0.0.1:7420"));
        assert!(!unit.contains("--allow-unauthenticated"));
        assert!(unit.contains("WantedBy=default.target"));
    }

    #[test]
    fn escapes_systemd_execstart_special_chars() {
        let unit = render_systemd_unit(
            Path::new(r#"/opt/my "app"\bin/100%tuhdoo"#),
            "0.0.0.0:7420",
            true,
        );
        assert!(unit.contains(
            r#"ExecStart="/opt/my \"app\"\\bin/100%%tuhdoo" serve --bind 0.0.0.0:7420 --allow-unauthenticated"#
        ));
    }
}
