//! OS background service installation (`launchd` on macOS, `systemd --user` on Linux).

use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::process::Command;
#[cfg(target_os = "macos")]
use std::process::Stdio;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const LAUNCHD_LABEL: &str = "com.tuhdoo.daemon";
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub const SYSTEMD_UNIT: &str = "tuhdoo.service";

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn render_launchd_plist(exe: &Path, bind: &str, log_path: &Path) -> String {
    let exe_s = xml_escape(&exe.display().to_string());
    let bind_s = xml_escape(bind);
    let log_s = xml_escape(&log_path.display().to_string());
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
    <string>{bind_s}</string>
  </array>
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
pub fn render_systemd_unit(exe: &Path, bind: &str) -> String {
    let exe_s = exe.display();
    format!(
        r#"[Unit]
Description=tuhdoo local task tracker and MCP daemon
After=network-online.target

[Service]
ExecStart="{exe_s}" serve --bind {bind}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
"#
    )
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn install(bind: &str) -> Result<(), String> {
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
        let plist = render_launchd_plist(&exe, bind, &log_path);
        std::fs::write(&plist_path, plist).map_err(|e| e.to_string())?;

        let domain = macos_gui_domain();
        let _ = Command::new("launchctl")
            .args(["bootout", &domain, plist_path.to_str().unwrap_or("")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let status = Command::new("launchctl")
            .args(["bootstrap", &domain, plist_path.to_str().unwrap_or("")])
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
        println!("Web UI: http://{bind}");
        println!("MCP URL: http://{bind}/mcp");
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let cfg = dirs::config_dir().ok_or("could not resolve config directory")?;
        let unit_dir = cfg.join("systemd/user");
        std::fs::create_dir_all(&unit_dir).map_err(|e| e.to_string())?;
        let unit_path = unit_dir.join(SYSTEMD_UNIT);
        std::fs::write(&unit_path, render_systemd_unit(&exe, bind)).map_err(|e| e.to_string())?;

        run_cmd("systemctl", &["--user", "daemon-reload"])?;
        run_cmd("systemctl", &["--user", "enable", "--now", SYSTEMD_UNIT])?;
        println!("Installed systemd user service: {}", unit_path.display());
        println!("Web UI: http://{bind}");
        println!("MCP URL: http://{bind}/mcp");
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (exe, bind);
        Err("service install is supported on macOS (launchd) and Linux (systemd --user)".into())
    }
}

pub fn uninstall() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let plist_path = macos_plist_path()?;
        let domain = macos_gui_domain();
        let _ = Command::new("launchctl")
            .args(["bootout", &domain, plist_path.to_str().unwrap_or("")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if plist_path.exists() {
            std::fs::remove_file(&plist_path).map_err(|e| e.to_string())?;
        }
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
            if unit_path.exists() {
                std::fs::remove_file(&unit_path).map_err(|e| e.to_string())?;
            }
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

#[cfg(target_os = "macos")]
fn macos_plist_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("could not resolve home directory")?;
    Ok(home.join(format!("Library/LaunchAgents/{LAUNCHD_LABEL}.plist")))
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
    fn renders_valid_launchd_and_systemd_files() {
        let plist = render_launchd_plist(
            Path::new("/usr/local/bin/tuhdoo"),
            "127.0.0.1:7420",
            Path::new("/tmp/tuhdoo.log"),
        );
        assert!(plist.contains(LAUNCHD_LABEL));
        assert!(plist.contains("/usr/local/bin/tuhdoo"));
        assert!(plist.contains("127.0.0.1:7420"));

        let unit = render_systemd_unit(Path::new("/usr/local/bin/tuhdoo"), "127.0.0.1:7420");
        assert!(unit.contains("ExecStart=\"/usr/local/bin/tuhdoo\" serve --bind 127.0.0.1:7420"));
        assert!(unit.contains("WantedBy=default.target"));
    }
}
