use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

static RTK_LOCK: Mutex<()> = Mutex::new(());

/// RTK is a console program. Every invocation from the settings UI must use a
/// hidden console on Windows; otherwise refresh, gain, version and init flash a
/// terminal window over the app.
fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(super::misc::CREATE_NO_WINDOW);
    }
    command
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RtkAgentStatus {
    id: &'static str,
    enabled: bool,
    manageable: bool,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RtkStatus {
    version: Option<String>,
    binary: Option<String>,
    summary: Option<serde_json::Value>,
    agents: Vec<RtkAgentStatus>,
    /// Windows 支持自动安装；Linux/macOS 当前仅支持检测与手动安装。
    auto_install_supported: bool,
    /// 不支持自动安装时的手动指引；Windows 为 null。
    manual_install_hint: Option<String>,
}

fn push_unique_path(candidates: &mut Vec<PathBuf>, path: PathBuf) {
    if !path.as_os_str().is_empty() && !candidates.contains(&path) {
        candidates.push(path);
    }
}

/// 按平台生成候选二进制路径（纯函数，便于测试 Windows/Linux 分支）：
/// - Windows：PATH 中的 `rtk.exe` + 原有 `LOCALAPPDATA/Microsoft/WinGet/Links/rtk.exe`；
/// - Linux/其它非 Windows：PATH 中的 `rtk` + 常见用户/system 目录（不含 Windows 路径）。
fn rtk_candidate_paths(
    path_dirs: &[PathBuf],
    home: Option<&Path>,
    local_appdata: Option<&Path>,
    is_windows: bool,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let binary_name = if is_windows { "rtk.exe" } else { "rtk" };
    for dir in path_dirs {
        if !dir.as_os_str().is_empty() {
            push_unique_path(&mut candidates, dir.join(binary_name));
        }
    }
    if is_windows {
        if let Some(local) = local_appdata {
            push_unique_path(
                &mut candidates,
                local
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join("rtk.exe"),
            );
        }
    } else {
        if let Some(home) = home.filter(|home| !home.as_os_str().is_empty()) {
            push_unique_path(&mut candidates, home.join(".local").join("bin").join("rtk"));
            push_unique_path(&mut candidates, home.join(".cargo").join("bin").join("rtk"));
            push_unique_path(&mut candidates, home.join(".bun").join("bin").join("rtk"));
            push_unique_path(
                &mut candidates,
                home.join(".local").join("share").join("pnpm").join("rtk"),
            );
        }
        push_unique_path(&mut candidates, PathBuf::from("/usr/local/bin/rtk"));
        push_unique_path(&mut candidates, PathBuf::from("/usr/bin/rtk"));
    }
    candidates
}

/// 非 Windows 自动安装不支持时的清晰手动指引；Windows 返回 None（走 winget）。
fn install_unsupported_error(platform_os: &str) -> Option<String> {
    match platform_os {
        "windows" => None,
        "linux" => Some(
            "Linux 暂不支持 RTK 自动安装，请按 RTK 官方文档手动安装（例如放入 ~/.local/bin、~/.cargo/bin 或 PATH）后重试检测"
                .to_string(),
        ),
        other => Some(format!(
            "当前平台（{other}）暂不支持 RTK 自动安装，请按 RTK 官方文档手动安装并确保 rtk 位于 PATH 后重试检测"
        )),
    }
}

fn rtk_binary() -> Option<PathBuf> {
    let path_dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let home = crate::config::get_home_dir();
    let local_appdata = cfg!(windows)
        .then(|| std::env::var_os("LOCALAPPDATA"))
        .flatten()
        .map(PathBuf::from);
    let candidates = rtk_candidate_paths(
        &path_dirs,
        Some(&home),
        local_appdata.as_deref(),
        cfg!(windows),
    );
    candidates.into_iter().find(|p| {
        p.is_file()
            && hidden_command(p)
                .arg("gain")
                .args(["--format", "json"])
                .stdin(Stdio::null())
                .output()
                .map(|o| {
                    o.status.success()
                        && serde_json::from_slice::<serde_json::Value>(&o.stdout).is_ok()
                })
                .unwrap_or(false)
    })
}

fn supported_version(output: &str) -> bool {
    output
        .split_whitespace()
        .find_map(|part| semver::Version::parse(part.trim_start_matches('v')).ok())
        .is_some_and(|version| version >= semver::Version::new(1, 1, 0))
}

fn run_rtk(cmd: &mut Command) -> Result<(), String> {
    let output = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        ));
    }
    Ok(())
}

fn remove_claude_hook(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let content = fs::read(path).map_err(|e| e.to_string())?;
    let mut root: serde_json::Value = serde_json::from_slice(&content)
        .map_err(|e| format!("Cannot read Claude settings: {e}"))?;
    let mut changed = false;
    if let Some(hooks) = root.get_mut("hooks").and_then(|v| v.as_object_mut()) {
        for event in ["PreToolUse", "PostToolUse", "SessionStart"] {
            if let Some(groups) = hooks.get_mut(event).and_then(|v| v.as_array_mut()) {
                groups.retain_mut(|group| {
                    let Some(entries) = group.get_mut("hooks").and_then(|v| v.as_array_mut())
                    else {
                        return true;
                    };
                    let before = entries.len();
                    entries.retain(|entry| {
                        !entry
                            .get("command")
                            .and_then(|v| v.as_str())
                            .is_some_and(|command| command.contains("rtk hook claude"))
                    });
                    if before != entries.len() {
                        changed = true;
                    }
                    before == entries.len() || !entries.is_empty()
                });
            }
        }
    }
    if changed {
        let mut bytes = serde_json::to_vec_pretty(&root).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        crate::config::atomic_write_private(path, &bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn plugin_switch(path: &Path, marker: &str, enabled: bool) -> Result<bool, String> {
    let disabled = path.with_file_name(format!(
        "{}.aiswitch-disabled",
        path.file_name()
            .ok_or("Invalid plugin path")?
            .to_string_lossy()
    ));
    if path.exists() && disabled.exists() {
        return Err(format!(
            "Both active and disabled plugin files exist: {}",
            path.display()
        ));
    }
    let source = if enabled { &disabled } else { path };
    if !source.exists() {
        return Ok(false);
    }
    let metadata = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || !fs::read_to_string(source)
            .map_err(|e| e.to_string())?
            .contains(marker)
    {
        return Err(format!(
            "Unrecognized or modified RTK plugin: {}",
            source.display()
        ));
    }
    let dest = if enabled { path } else { &disabled };
    fs::rename(source, dest).map_err(|e| e.to_string())?;
    Ok(true)
}

fn plugin_enabled(path: &Path, marker: &str) -> bool {
    fs::read_to_string(path)
        .map(|v| v.contains(marker))
        .unwrap_or(false)
}

fn plugin_ready(agent: &str, path: &Path, marker: &str) -> bool {
    plugin_enabled(path, marker)
        && (agent != "agy"
            || plugin_enabled(&path.with_file_name("hooks.json"), "rtk hook antigravity"))
}

fn set_native_plugin(
    bin: Option<&Path>,
    agent: &str,
    target: &Path,
    enabled: bool,
) -> Result<(), String> {
    let marker = if agent == "agy" {
        "\"name\": \"rtk\""
    } else {
        "rtk"
    };
    if plugin_switch(target, marker, enabled)? {
        if enabled && !plugin_ready(agent, target, marker) {
            plugin_switch(target, marker, false)?;
            return Err(
                "RTK plugin is incomplete; the disabled configuration was preserved".into(),
            );
        }
        return Ok(());
    }
    if !enabled || plugin_ready(agent, target, marker) {
        return Ok(());
    }
    if target.exists() {
        return Err(format!(
            "Existing plugin is not recognized: {}",
            target.display()
        ));
    }
    let home = crate::config::get_home_dir();
    if agent == "opencode" {
        let expected = home.join(".config/opencode/plugins/rtk.ts");
        if target != expected {
            return Err(format!(
                "RTK installs OpenCode to {}; configured path is {}",
                expected.display(),
                target.display()
            ));
        }
    } else {
        let bundle = target.parent().ok_or("Invalid Antigravity plugin path")?;
        if bundle.exists()
            && fs::read_dir(bundle)
                .map_err(|e| e.to_string())?
                .next()
                .is_some()
        {
            return Err(format!(
                "Existing Antigravity plugin directory is not empty: {}",
                bundle.display()
            ));
        }
    }
    let bin = bin.ok_or("RTK is not installed")?;
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut cmd = hidden_command(bin);
    cmd.args(["init", "-g", "--no-trust-filters"]);
    if agent == "opencode" {
        let parent = target
            .parent()
            .and_then(Path::parent)
            .ok_or("Invalid OpenCode path")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        cmd.args(["--opencode", "--auto-patch"])
            .env("CLAUDE_CONFIG_DIR", temp.path());
    } else {
        cmd.args(["--agent", "antigravity"]);
    }
    run_rtk(&mut cmd)?;
    if !plugin_ready(agent, target, marker) {
        return Err(format!(
            "RTK did not install the plugin at {}",
            target.display()
        ));
    }
    Ok(())
}

fn agent_paths() -> Result<Vec<(&'static str, PathBuf, bool, &'static str)>, String> {
    let home = crate::config::get_home_dir();
    Ok(vec![
        (
            "claude",
            crate::config::get_claude_config_dir().join("settings.json"),
            true,
            "rtk hook claude",
        ),
        (
            "codex",
            crate::codex_config::get_codex_config_dir().join("hooks.json"),
            true,
            "rtk hook codex",
        ),
        (
            "agy",
            home.join(".gemini/config/plugins/rtk/plugin.json"),
            true,
            "\"name\": \"rtk\"",
        ),
        (
            "opencode",
            crate::opencode_config::get_opencode_dir().join("plugins/rtk.ts"),
            true,
            "rtk",
        ),
        (
            "pi",
            crate::pi_config::get_pi_agent_dir()
                .map_err(|e| e.to_string())?
                .join("extensions/rtk.ts"),
            true,
            "rtk",
        ),
        (
            "omp",
            crate::omp_config::get_omp_agent_dir()
                .map_err(|e| e.to_string())?
                .join("extensions/rtk.ts"),
            true,
            "rtk",
        ),
        ("deepseek", PathBuf::new(), false, ""),
        ("kimi", PathBuf::new(), false, ""),
        ("grok", PathBuf::new(), false, ""),
    ])
}

#[tauri::command]
pub async fn get_rtk_status() -> Result<RtkStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let binary = rtk_binary();
        let version = binary
            .as_ref()
            .and_then(|p| {
                hidden_command(p)
                    .arg("--version")
                    .stdin(Stdio::null())
                    .output()
                    .ok()
            })
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned());
        let summary = binary
            .as_ref()
            .and_then(|p| {
                hidden_command(p)
                    .args(["gain", "--format", "json"])
                    .stdin(Stdio::null())
                    .output()
                    .ok()
            })
            .and_then(|o| serde_json::from_slice::<serde_json::Value>(&o.stdout).ok())
            .and_then(|v| v.get("summary").cloned());
        let agents = agent_paths()?
            .into_iter()
            .map(|(id, path, manageable, marker)| {
                let enabled = !marker.is_empty() && plugin_ready(id, &path, marker);
                RtkAgentStatus {
                    id,
                    enabled,
                    manageable,
                    path: path.to_string_lossy().into_owned(),
                }
            })
            .collect();
        let install_error = install_unsupported_error(std::env::consts::OS);
        Ok(RtkStatus {
            version,
            binary: binary.map(|p| p.to_string_lossy().into_owned()),
            summary,
            agents,
            auto_install_supported: install_error.is_none(),
            manual_install_hint: install_error,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_rtk() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        if rtk_binary().is_some() {
            return Ok(());
        }
        if let Some(error) = install_unsupported_error(std::env::consts::OS) {
            return Err(error);
        }
        let output = hidden_command("winget")
            .args([
                "install",
                "--id",
                "rtk-ai.rtk",
                "--exact",
                "--accept-package-agreements",
                "--accept-source-agreements",
                "--disable-interactivity",
            ])
            .stdin(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).to_string()
                + &String::from_utf8_lossy(&output.stdout));
        }
        if rtk_binary().is_none() {
            return Err("RTK installed but not found; restart AIswitch+ and check PATH".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_rtk_agent(agent: String, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = RTK_LOCK.lock().map_err(|e| e.to_string())?;
        if matches!(agent.as_str(), "opencode" | "agy") {
            let path = agent_paths()?.into_iter().find(|(id, _, _, _)| *id == agent).ok_or("Unknown agent")?.1;
            let bin = rtk_binary();
            if enabled {
                let installed = bin.as_deref().ok_or("RTK is not installed")?;
                let version = hidden_command(installed).arg("--version").stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
                if !version.status.success() || !supported_version(&String::from_utf8_lossy(&version.stdout)) { return Err("RTK 1.1.0 or newer is required".into()); }
            }
            return set_native_plugin(bin.as_deref(), &agent, &path, enabled);
        }
        let bin = rtk_binary().ok_or("RTK is not installed")?;
        let version = hidden_command(&bin).arg("--version").stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
        if !version.status.success() || !supported_version(&String::from_utf8_lossy(&version.stdout)) {
            return Err("RTK 1.1.0 or newer is required".into());
        }
        if matches!(agent.as_str(), "pi" | "omp") {
            let pi = crate::pi_config::get_pi_agent_dir().map_err(|e| e.to_string())?;
            let omp = crate::omp_config::get_omp_agent_dir().map_err(|e| e.to_string())?;
            let same = pi == omp || matches!((pi.canonicalize(), omp.canonicalize()), (Ok(a), Ok(b)) if a == b);
            if same { return Err("Pi and Oh My Pi share the same agent directory; individual changes are disabled".into()); }
        }
        if agent == "claude" && !enabled {
            return remove_claude_hook(&crate::config::get_claude_config_dir().join("settings.json"));
        }
        let mut cmd = hidden_command(bin);
        cmd.args(["init", "-g"]);
        match agent.as_str() {
            "claude" => { cmd.args(["--auto-patch", "--hook-only"]); cmd.env("CLAUDE_CONFIG_DIR", crate::config::get_claude_config_dir()); }
            "codex" => { cmd.arg("--codex"); cmd.env("CODEX_HOME", crate::codex_config::get_codex_config_dir()); }
            "pi" => { cmd.args(["--agent", "pi"]); cmd.env("PI_CODING_AGENT_DIR", crate::pi_config::get_pi_agent_dir().map_err(|e| e.to_string())?); }
            "omp" => { cmd.args(["--agent", "omp"]); cmd.env("PI_CODING_AGENT_DIR", crate::omp_config::get_omp_agent_dir().map_err(|e| e.to_string())?); }
            _ => return Err("This agent cannot yet be managed safely".into()),
        }
        if !enabled { cmd.arg("--uninstall"); }
        cmd.arg("--no-trust-filters").stdin(Stdio::null());
        let output = cmd.output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err(format!("{}{}", String::from_utf8_lossy(&output.stderr), String::from_utf8_lossy(&output.stdout))); }
        let status = agent_paths()?.into_iter().find(|(id, _, _, _)| *id == agent).ok_or("Unknown agent")?;
        let active = std::fs::read_to_string(status.1).map(|v| v.contains(status.3)).unwrap_or(false);
        if active != enabled { return Err("RTK did not change the agent configuration; check the RTK version and configuration".into()); }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{
        hidden_command, install_unsupported_error, plugin_switch, remove_claude_hook, rtk_binary,
        rtk_candidate_paths, supported_version,
    };
    use std::path::{Path, PathBuf};
    use std::process::Stdio;

    #[test]
    fn version_gate_rejects_unknown_and_old_versions() {
        assert!(supported_version("rtk 1.1.0"));
        assert!(supported_version("rtk v1.2.3"));
        assert!(!supported_version("rtk 1.0.9"));
        assert!(!supported_version("unknown"));
    }

    #[test]
    fn claude_removal_preserves_unrelated_hooks_and_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("settings.json");
        std::fs::write(&path, r#"{"theme":"dark","hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook claude"},{"type":"command","command":"other"}]}]}}"#).unwrap();
        remove_claude_hook(&path).unwrap();
        let result: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(result["theme"], "dark");
        assert_eq!(
            result["hooks"]["PreToolUse"][0]["hooks"][0]["command"],
            "other"
        );
        assert_eq!(
            result["hooks"]["PreToolUse"][0]["hooks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn plugin_switch_preserves_contents_and_rejects_conflicts() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("rtk.ts");
        let disabled = tmp.path().join("rtk.ts.aiswitch-disabled");
        std::fs::write(&path, "rtk custom content").unwrap();
        assert!(plugin_switch(&path, "rtk", false).unwrap());
        assert!(!path.exists());
        assert_eq!(
            std::fs::read_to_string(&disabled).unwrap(),
            "rtk custom content"
        );
        assert!(plugin_switch(&path, "rtk", true).unwrap());
        std::fs::write(&disabled, "other").unwrap();
        assert!(plugin_switch(&path, "rtk", false).is_err());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "rtk custom content"
        );
    }

    #[test]
    fn codex_install_uninstall_respects_codex_home() {
        let Some(bin) = rtk_binary() else { return };
        let tmp = tempfile::tempdir().unwrap();
        let codex = tmp.path().join("codex");
        std::fs::create_dir_all(&codex).unwrap();
        std::fs::write(codex.join("sentinel"), "keep").unwrap();
        for uninstall in [false, true] {
            let mut cmd = hidden_command(&bin);
            cmd.args(["init", "-g", "--codex", "--no-trust-filters"])
                .env("CODEX_HOME", &codex)
                .current_dir(tmp.path())
                .stdin(Stdio::null());
            if uninstall {
                cmd.arg("--uninstall");
            }
            let output = cmd.output().unwrap();
            assert!(
                output.status.success(),
                "{} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let hooks = std::fs::read_to_string(codex.join("hooks.json")).unwrap_or_default();
            assert_eq!(hooks.contains("rtk hook codex"), !uninstall);
            assert_eq!(
                std::fs::read_to_string(codex.join("sentinel")).unwrap(),
                "keep"
            );
        }
    }

    #[test]
    fn pi_and_omp_install_and_uninstall_are_scoped_to_the_selected_directory() {
        let Some(bin) = rtk_binary() else { return };
        for kind in ["pi", "omp"] {
            let tmp = tempfile::tempdir().unwrap();
            let agent = tmp.path().join("pi-agent");
            let other = tmp.path().join("other-agent");
            std::fs::create_dir_all(&other).unwrap();
            std::fs::write(other.join("sentinel"), "keep").unwrap();
            for uninstall in [false, true] {
                let mut cmd = hidden_command(&bin);
                cmd.args(["init", "-g", "--agent", kind, "--no-trust-filters"])
                    .env("PI_CODING_AGENT_DIR", &agent)
                    .env("HOME", tmp.path())
                    .env("USERPROFILE", tmp.path())
                    .env("LOCALAPPDATA", tmp.path())
                    .env("APPDATA", tmp.path())
                    .env("XDG_CONFIG_HOME", tmp.path())
                    .stdin(Stdio::null());
                if uninstall {
                    cmd.arg("--uninstall");
                }
                let output = cmd.output().unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
                assert_eq!(agent.join("extensions/rtk.ts").exists(), !uninstall);
                assert_eq!(
                    std::fs::read_to_string(other.join("sentinel")).unwrap(),
                    "keep"
                );
            }
        }
    }

    #[test]
    fn rtk_candidates_keep_windows_winget_and_add_linux_user_dirs() {
        let path_dirs = vec![PathBuf::from("/custom/bin")];
        let home = Path::new("/home/me");
        let local_appdata = Path::new("/home/me/AppData/Local");

        let windows = rtk_candidate_paths(&path_dirs, Some(home), Some(local_appdata), true);
        assert!(windows.contains(&PathBuf::from("/custom/bin/rtk.exe")));
        assert!(windows.contains(&PathBuf::from(
            "/home/me/AppData/Local/Microsoft/WinGet/Links/rtk.exe"
        )));
        assert!(!windows.contains(&PathBuf::from("/home/me/.local/bin/rtk")));
        assert!(!windows.contains(&PathBuf::from("/usr/local/bin/rtk")));

        let linux = rtk_candidate_paths(&path_dirs, Some(home), Some(local_appdata), false);
        assert!(linux.contains(&PathBuf::from("/custom/bin/rtk")));
        assert!(linux.contains(&PathBuf::from("/home/me/.local/bin/rtk")));
        assert!(linux.contains(&PathBuf::from("/home/me/.cargo/bin/rtk")));
        assert!(linux.contains(&PathBuf::from("/usr/local/bin/rtk")));
        assert!(linux.contains(&PathBuf::from("/usr/bin/rtk")));
        assert!(linux
            .iter()
            .all(|path| path.file_name() != Some("rtk.exe".as_ref())));
        assert!(linux
            .iter()
            .all(|path| !path.to_string_lossy().contains("WinGet")));
    }

    #[test]
    fn install_platform_guidance_is_specific_and_windows_stays_supported() {
        assert_eq!(install_unsupported_error("windows"), None);
        let linux = install_unsupported_error("linux").expect("linux manual guidance");
        assert!(linux.contains("Linux"), "{linux}");
        assert!(linux.contains("暂不支持"), "{linux}");
        assert!(linux.contains("手动安装"), "{linux}");
        assert!(linux.contains("~/.local/bin"), "{linux}");
        assert!(linux.contains("重试检测"), "{linux}");

        let macos = install_unsupported_error("macos").expect("macos manual guidance");
        assert!(macos.contains("macos"), "{macos}");
        assert!(macos.contains("手动安装"), "{macos}");
        assert!(macos.contains("重试检测"), "{macos}");
    }
}
