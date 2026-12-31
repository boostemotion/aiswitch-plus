//! Billion-context settings integration.
//!
//! AIswitch+ only drives the official `bili plugin install|remove|list`
//! commands and never writes agent configuration files itself.

use serde::Serialize;
use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

static BILLION_CONTEXT_LOCK: Mutex<()> = Mutex::new(());

const SUPPORTED_AGENTS: [&str; 10] = [
    "claude",
    "codex",
    "opencode",
    "pi",
    "omp",
    "dsh",
    "kimi",
    "hermes",
    "zcode",
    "workbuddy",
];

const ALL_AGENTS: [&str; 11] = [
    "claude",
    "codex",
    "opencode",
    "pi",
    "omp",
    "dsh",
    "kimi",
    "hermes",
    "zcode",
    "workbuddy",
    "agy",
];

/// Environment variables that select a host directory for `bili`.
const LANE_ENV_KEYS: [&str; 11] = [
    "PI_CODING_AGENT_DIR",
    "PI_HOME",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "OPENCODE_CONFIG",
    "DSH_HOME",
    "KIMI_CODE_HOME",
    "HERMES_HOME",
    "ZCODE_DATA_BASE_DIR",
    "WORKBUDDY_CONFIG_DIR",
    "CODEBUDDY_CONFIG_DIR",
];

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
pub struct BillionContextAgentStatus {
    id: &'static str,
    enabled: bool,
    manageable: bool,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BillionContextStatus {
    version: Option<String>,
    binary: Option<String>,
    agents: Vec<BillionContextAgentStatus>,
    /// Windows 支持自动安装；Linux/macOS 当前仅支持检测与手动安装。
    auto_install_supported: bool,
    /// 不支持自动安装时的手动指引；Windows 为 null。
    manual_install_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BiliBinary {
    /// Path shown to the user.
    binary: PathBuf,
    /// Node entry script, when resolved from the npm package or a JS shim.
    script: Option<PathBuf>,
    /// Executable/shim path when not using node directly.
    shim: Option<PathBuf>,
}

impl BiliBinary {
    fn command(&self, args: &[&str]) -> Command {
        if let Some(script) = &self.script {
            let mut command = hidden_command("node");
            command.arg(script).args(args);
            return command;
        }
        let shim = self
            .shim
            .as_ref()
            .expect("bili binary must have a script or shim");
        #[cfg(target_os = "windows")]
        {
            if shim
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
                })
            {
                let mut line = format!("\"{}\"", shim.to_string_lossy());
                for arg in args {
                    line.push(' ');
                    line.push_str(arg);
                }
                let mut command = hidden_command(
                    std::env::var_os("ComSpec").unwrap_or_else(|| OsString::from("cmd.exe")),
                );
                command.args(["/D", "/S", "/C"]).arg(line);
                return command;
            }
        }
        let mut command = hidden_command(shim);
        command.args(args);
        command
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BiliLane {
    id: &'static str,
    path: PathBuf,
    env: Vec<(String, PathBuf)>,
    manageable: bool,
}

fn is_js_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("js")
                || ext.eq_ignore_ascii_case("mjs")
                || ext.eq_ignore_ascii_case("cjs")
        })
}

fn sibling_package_script(path: &Path) -> Option<PathBuf> {
    let dir = path.parent()?;
    let candidates = [
        dir.join("node_modules")
            .join("billion-context")
            .join("dist")
            .join("index.js"),
        dir.join("..")
            .join("lib")
            .join("node_modules")
            .join("billion-context")
            .join("dist")
            .join("index.js"),
    ];
    candidates.into_iter().find(|candidate| candidate.is_file())
}

fn binary_from_path(path: PathBuf) -> Option<BiliBinary> {
    if !path.is_file() {
        return None;
    }
    let resolved = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    if is_js_file(&path) {
        return Some(BiliBinary {
            binary: path.clone(),
            script: Some(path),
            shim: None,
        });
    }
    if is_js_file(&resolved) {
        return Some(BiliBinary {
            binary: path,
            script: Some(resolved),
            shim: None,
        });
    }
    if let Some(script) = sibling_package_script(&path) {
        return Some(BiliBinary {
            binary: script.clone(),
            script: Some(script),
            shim: None,
        });
    }
    Some(BiliBinary {
        binary: path,
        script: None,
        shim: Some(resolved),
    })
}

fn push_unique_path(paths: &mut Vec<PathBuf>, path: PathBuf) {
    if !path.as_os_str().is_empty() && !paths.contains(&path) {
        paths.push(path);
    }
}

/// 按平台生成 npm 全局包脚本候选，避免把 Windows 专属 APPDATA/LOCALAPPDATA 路径带进 Linux。
fn package_script_candidates_for(
    home: &Path,
    appdata: Option<&Path>,
    local_appdata: Option<&Path>,
    is_windows: bool,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if is_windows {
        if let Some(appdata) = appdata {
            push_unique_path(&mut roots, appdata.join("npm").join("node_modules"));
        }
        if let Some(local) = local_appdata {
            push_unique_path(&mut roots, local.join("npm").join("node_modules"));
        }
    }
    if !home.as_os_str().is_empty() {
        push_unique_path(
            &mut roots,
            home.join(".npm-global").join("lib").join("node_modules"),
        );
        push_unique_path(
            &mut roots,
            home.join(".local").join("lib").join("node_modules"),
        );
    }
    push_unique_path(&mut roots, PathBuf::from("/usr/local/lib/node_modules"));
    push_unique_path(&mut roots, PathBuf::from("/usr/lib/node_modules"));
    roots
        .into_iter()
        .map(|root| root.join("billion-context").join("dist").join("index.js"))
        .collect()
}

fn package_script_candidates() -> Vec<PathBuf> {
    let is_windows = cfg!(windows);
    let appdata = is_windows
        .then(|| std::env::var_os("APPDATA"))
        .flatten()
        .map(PathBuf::from);
    let local_appdata = is_windows
        .then(|| std::env::var_os("LOCALAPPDATA"))
        .flatten()
        .map(PathBuf::from);
    package_script_candidates_for(
        &crate::config::get_home_dir(),
        appdata.as_deref(),
        local_appdata.as_deref(),
        is_windows,
    )
}

fn shim_candidate_names(is_windows: bool) -> &'static [&'static str] {
    if is_windows {
        &["bili.cmd", "bili.exe", "bili.bat", "bili"]
    } else {
        &["bili"]
    }
}

/// Linux GUI 进程的 PATH 可能缺少 ~/.local/bin 等目录，检测时显式补充常见用户目录；
/// Windows 保持仅按 PATH 原有行为。
fn shim_candidate_dirs(path_dirs: &[PathBuf], home: &Path, is_windows: bool) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for dir in path_dirs {
        if !dir.as_os_str().is_empty() {
            push_unique_path(&mut dirs, dir.clone());
        }
    }
    if !is_windows {
        if !home.as_os_str().is_empty() {
            push_unique_path(&mut dirs, home.join(".local").join("bin"));
            push_unique_path(&mut dirs, home.join(".npm-global").join("bin"));
            push_unique_path(&mut dirs, home.join(".local").join("share").join("pnpm"));
            push_unique_path(
                &mut dirs,
                home.join(".local").join("share").join("pnpm").join("bin"),
            );
        }
        push_unique_path(&mut dirs, PathBuf::from("/usr/local/bin"));
        push_unique_path(&mut dirs, PathBuf::from("/usr/bin"));
    }
    dirs
}

fn shim_candidates_in_dirs(path_dirs: &[PathBuf], home: &Path, is_windows: bool) -> Vec<PathBuf> {
    let names = shim_candidate_names(is_windows);
    let mut found = Vec::new();
    for dir in shim_candidate_dirs(path_dirs, home, is_windows) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                push_unique_path(&mut found, candidate);
            }
        }
    }
    found
}

fn shim_candidates_in_path() -> Vec<PathBuf> {
    let path_dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    shim_candidates_in_dirs(&path_dirs, &crate::config::get_home_dir(), cfg!(windows))
}

/// 非 Windows 自动安装不支持时的清晰手动指引；Windows 返回 None（走 npm 安装）。
fn install_unsupported_error(platform_os: &str) -> Option<String> {
    match platform_os {
        "windows" => None,
        "linux" => Some(
            "Linux 暂不支持 Billion-context 自动安装，请手动运行 `npm install -g billion-context@latest`，并确保 `bili` 位于 PATH、~/.local/bin 或 ~/.npm-global/bin 后重试检测"
                .to_string(),
        ),
        other => Some(format!(
            "当前平台（{other}）暂不支持 Billion-context 自动安装，请手动运行 `npm install -g billion-context@latest` 后重试检测"
        )),
    }
}

fn resolve_bili() -> Option<BiliBinary> {
    if let Some(value) = std::env::var_os("AISWITCH_BILI_CLI") {
        let raw = value.to_string_lossy();
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            if let Some(binary) = binary_from_path(PathBuf::from(trimmed)) {
                return Some(binary);
            }
        }
    }
    for candidate in package_script_candidates() {
        if let Some(binary) = binary_from_path(candidate) {
            return Some(binary);
        }
    }
    for candidate in shim_candidates_in_path() {
        if let Some(binary) = binary_from_path(candidate) {
            return Some(binary);
        }
    }
    None
}

fn parse_bili_version(output: &str) -> Option<String> {
    for line in output.lines() {
        for token in line.split_whitespace() {
            let trimmed = token.trim_matches(|ch| matches!(ch, '(' | ')' | ',' | ';'));
            let version = trimmed.strip_prefix('v').unwrap_or(trimmed);
            if semver::Version::parse(version).is_ok() {
                return Some(version.to_string());
            }
        }
    }
    None
}

fn bili_version(binary: &BiliBinary) -> Option<String> {
    let output = binary
        .command(&["--version"])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| parse_bili_version(&String::from_utf8_lossy(&output.stdout)))
        .flatten()
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BiliPluginRow {
    agent: String,
    status: String,
    enabled: bool,
    partial: bool,
}

fn parse_dsh_profile_fraction(status: &str) -> Option<(u32, u32)> {
    for token in status.split_whitespace() {
        if let Some((left, right)) = token.split_once('/') {
            let right = right.trim_end_matches(',');
            if let (Ok(done), Ok(total)) = (left.parse::<u32>(), right.parse::<u32>()) {
                return Some((done, total));
            }
        }
    }
    None
}

fn classify_plugin_status(status: &str) -> (bool, bool) {
    let lower = status.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.starts_with("not installed") || lower.starts_with("error") {
        return (false, false);
    }
    let mut partial = lower.starts_with("partially")
        || lower.contains("partially installed")
        || lower.contains("rerun")
        || lower.contains("legacy")
        || lower.contains("mcp only")
        || lower.contains("mcp face missing");
    if let Some((done, total)) = parse_dsh_profile_fraction(&lower) {
        if done != total {
            partial = true;
        }
    }
    (lower.starts_with("installed") && !partial, partial)
}

fn parse_plugin_list(output: &str) -> Vec<BiliPluginRow> {
    let mut rows = Vec::new();
    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("agent ") && lower.contains("status") {
            continue;
        }
        let agent = ALL_AGENTS.iter().find(|agent| {
            line.strip_prefix(**agent).is_some_and(|rest| {
                rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t')
            })
        });
        let Some(agent) = agent else {
            continue;
        };
        let rest = line[agent.len()..].trim_start();
        let status = rest.split("  ").next().unwrap_or(rest).trim().to_string();
        let (enabled, partial) = classify_plugin_status(&status);
        rows.push(BiliPluginRow {
            agent: (*agent).to_string(),
            status,
            enabled,
            partial,
        });
    }
    rows
}

fn clear_lane_environment(command: &mut Command) {
    for key in LANE_ENV_KEYS {
        command.env_remove(key);
    }
}

fn apply_lane_environment(command: &mut Command, envs: &[(String, PathBuf)]) {
    clear_lane_environment(command);
    for (key, value) in envs {
        command.env(key, value);
    }
}

fn query_plugin_list(
    binary: &BiliBinary,
    envs: &[(String, PathBuf)],
) -> Result<Vec<BiliPluginRow>, String> {
    let mut command = binary.command(&["plugin", "list"]);
    apply_lane_environment(&mut command, envs);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Failed to run bili plugin list: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "bili plugin list failed: {}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        ));
    }
    Ok(parse_plugin_list(&String::from_utf8_lossy(&output.stdout)))
}

fn validate_managed_agent(agent: &str) -> Result<&'static str, String> {
    let normalized = agent.trim().to_ascii_lowercase();
    SUPPORTED_AGENTS
        .iter()
        .find(|candidate| **candidate == normalized)
        .copied()
        .ok_or_else(|| format!("Unsupported Billion-context agent: {agent}"))
}

fn resolve_lane_for(agent: &str) -> Result<BiliLane, String> {
    let agent_id = validate_managed_agent(agent)?;
    let home = crate::config::get_home_dir();
    let lane = match agent_id {
        "claude" => {
            let dir = crate::config::get_claude_config_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("settings.json"),
                env: vec![("CLAUDE_CONFIG_DIR".to_string(), dir)],
                manageable: true,
            }
        }
        "codex" => {
            let dir = crate::codex_config::get_codex_config_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("config.toml"),
                env: vec![("CODEX_HOME".to_string(), dir)],
                manageable: true,
            }
        }
        "opencode" => {
            let file = crate::opencode_config::get_opencode_config_path().unwrap_or_else(|_| {
                crate::opencode_config::get_opencode_dir().join("opencode.json")
            });
            BiliLane {
                id: agent_id,
                path: file.clone(),
                env: vec![("OPENCODE_CONFIG".to_string(), file)],
                manageable: true,
            }
        }
        "pi" => {
            let dir = crate::pi_config::get_pi_agent_dir()
                .unwrap_or_else(|_| home.join(".pi").join("agent"));
            BiliLane {
                id: agent_id,
                path: dir.join("settings.json"),
                env: vec![("PI_CODING_AGENT_DIR".to_string(), dir)],
                manageable: true,
            }
        }
        "omp" => {
            let dir = crate::omp_config::get_omp_agent_dir()
                .unwrap_or_else(|_| home.join(".omp").join("agent"));
            BiliLane {
                id: agent_id,
                path: dir.join("config.yml"),
                env: vec![("PI_CODING_AGENT_DIR".to_string(), dir)],
                manageable: true,
            }
        }
        "dsh" => {
            let dir = crate::dsh_config::data_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("profiles"),
                env: vec![("DSH_HOME".to_string(), dir)],
                manageable: true,
            }
        }
        "kimi" => {
            let dir = crate::kimi_config::data_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("plugins"),
                env: vec![("KIMI_CODE_HOME".to_string(), dir)],
                manageable: true,
            }
        }
        "hermes" => {
            let dir = crate::hermes_config::get_hermes_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("plugins").join("billion-context"),
                env: vec![("HERMES_HOME".to_string(), dir)],
                manageable: true,
            }
        }
        "zcode" => {
            let dir = crate::zcode_config::get_zcode_dir();
            let manageable = crate::settings::get_zcode_override_dir().is_none();
            BiliLane {
                id: agent_id,
                path: dir.join("cli").join("config.json"),
                env: Vec::new(),
                manageable,
            }
        }
        "workbuddy" => {
            let dir = crate::workbuddy_config::data_dir();
            BiliLane {
                id: agent_id,
                path: dir.join("settings.json"),
                env: vec![("WORKBUDDY_CONFIG_DIR".to_string(), dir)],
                manageable: true,
            }
        }
        _ => return Err(format!("Unsupported Billion-context agent: {agent}")),
    };
    Ok(lane)
}

fn resolve_lanes() -> Vec<BiliLane> {
    let mut lanes = Vec::new();
    for agent in SUPPORTED_AGENTS {
        match resolve_lane_for(agent) {
            Ok(lane) => lanes.push(lane),
            Err(_) => lanes.push(BiliLane {
                id: agent,
                path: PathBuf::new(),
                env: Vec::new(),
                manageable: false,
            }),
        }
    }
    lanes.push(BiliLane {
        id: "agy",
        path: PathBuf::new(),
        env: Vec::new(),
        manageable: false,
    });
    lanes
}

fn read_text(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

fn fallback_agent_enabled(lane: &BiliLane) -> bool {
    match lane.id {
        "claude" => {
            let settings = read_text(&lane.path);
            let mcp_text = read_text(&lane.path.with_file_name(".claude.json"));
            let mcp_ok = serde_json::from_str::<serde_json::Value>(&mcp_text)
                .ok()
                .and_then(|value| value.get("mcpServers").cloned())
                .and_then(|servers| servers.as_object().cloned())
                .is_some_and(|servers| servers.contains_key("bili"));
            settings.contains("/bili/") && mcp_ok
        }
        "codex" => read_text(&lane.path).contains("[mcp_servers.bili]"),
        "opencode" => {
            let text = read_text(&lane.path);
            text.contains("billion-context")
                || (text.contains("\"mcp\"") && text.contains("\"bili\""))
        }
        "pi" => serde_json::from_str::<serde_json::Value>(&read_text(&lane.path))
            .ok()
            .is_some_and(|value| {
                value
                    .get("packages")
                    .and_then(|packages| packages.as_array())
                    .is_some_and(|packages| {
                        packages.iter().any(|entry| {
                            entry
                                .as_str()
                                .is_some_and(|item| item.contains("billion-context"))
                        })
                    })
            }),
        "omp" => read_text(&lane.path).contains("billion-context"),
        "dsh" => {
            if let Some(profiles) = lane.path.parent() {
                let profiles = profiles.join("profiles");
                let Ok(entries) = std::fs::read_dir(profiles) else {
                    return false;
                };
                for entry in entries.flatten() {
                    let dir = entry.path();
                    if !dir.is_dir() {
                        continue;
                    }
                    let manifest = read_text(&dir.join("package.json"));
                    if manifest.contains("billion-context") {
                        return true;
                    }
                    if read_text(&dir.join("cordis.patch.yml")).contains("bili begin") {
                        return true;
                    }
                }
            }
            false
        }
        "kimi" => {
            lane.path
                .join("managed")
                .join("billion-context")
                .join("kimi.plugin.json")
                .is_file()
                && read_text(&lane.path.join("installed.json")).contains("billion-context")
        }
        "hermes" => {
            lane.path.join("__init__.py").is_file() && lane.path.join("bili.json").is_file()
        }
        "zcode" => read_text(&lane.path).contains("billion-context"),
        "workbuddy" => read_text(&lane.path).contains("/bili/"),
        _ => false,
    }
}

fn query_all_plugin_rows(
    binary: &BiliBinary,
    lanes: &[BiliLane],
) -> HashMap<String, BiliPluginRow> {
    let mut rows = HashMap::new();
    let pi_env = lanes
        .iter()
        .find(|lane| lane.id == "pi")
        .map(|lane| lane.env.clone())
        .unwrap_or_default();
    let omp_lane = lanes
        .iter()
        .find(|lane| lane.id == "omp")
        .filter(|lane| lane.manageable);
    let same_omp_env = omp_lane.map(|lane| lane.env == pi_env).unwrap_or(false);

    let mut base_env = Vec::new();
    for lane in lanes {
        if lane.manageable && lane.id != "omp" {
            base_env.extend(lane.env.clone());
        }
    }
    let base_result = query_plugin_list(binary, &base_env);
    let base_ok = base_result.is_ok();
    if let Ok(parsed) = base_result {
        for row in parsed {
            if row.agent == "omp" && !same_omp_env {
                continue;
            }
            rows.insert(row.agent.clone(), row);
        }
    }

    if let Some(omp) = omp_lane {
        if !same_omp_env {
            if let Ok(parsed) = query_plugin_list(binary, &omp.env) {
                if let Some(row) = parsed.into_iter().find(|row| row.agent == "omp") {
                    rows.insert(row.agent.clone(), row);
                }
            }
        } else if !base_ok {
            if let Ok(parsed) = query_plugin_list(binary, &omp.env) {
                if let Some(row) = parsed.into_iter().find(|row| row.agent == "omp") {
                    rows.insert(row.agent.clone(), row);
                }
            }
        }
    }

    if !base_ok {
        // A single broken lane environment must not hide the remaining lanes.
        for lane in lanes {
            if !lane.manageable || lane.id == "omp" {
                continue;
            }
            if let Ok(parsed) = query_plugin_list(binary, &lane.env) {
                if let Some(row) = parsed.into_iter().find(|row| row.agent == lane.id) {
                    rows.insert(row.agent.clone(), row);
                }
            }
        }
    }
    rows
}

fn agent_status_from_row(
    lane: &BiliLane,
    row: Option<&BiliPluginRow>,
) -> BillionContextAgentStatus {
    let enabled = if let Some(row) = row {
        if lane.manageable {
            row.enabled
        } else {
            fallback_agent_enabled(lane)
        }
    } else {
        fallback_agent_enabled(lane)
    };
    BillionContextAgentStatus {
        id: lane.id,
        enabled,
        manageable: lane.manageable,
        path: lane.path.to_string_lossy().into_owned(),
    }
}

fn query_lane_status(binary: &BiliBinary, lane: &BiliLane) -> Option<BiliPluginRow> {
    query_plugin_list(binary, &lane.env)
        .ok()?
        .into_iter()
        .find(|row| row.agent == lane.id)
}

fn status_inner() -> BillionContextStatus {
    let lanes = resolve_lanes();
    let resolved = resolve_bili();
    let version = resolved.as_ref().and_then(bili_version);
    let binary = resolved.filter(|_| version.is_some());
    let rows = binary
        .as_ref()
        .map(|binary| query_all_plugin_rows(binary, &lanes))
        .unwrap_or_default();
    let agents = lanes
        .iter()
        .map(|lane| agent_status_from_row(lane, rows.get(lane.id)))
        .collect();
    let install_error = install_unsupported_error(std::env::consts::OS);
    BillionContextStatus {
        version,
        binary: binary.map(|binary| binary.binary.to_string_lossy().into_owned()),
        agents,
        auto_install_supported: install_error.is_none(),
        manual_install_hint: install_error,
    }
}

fn install_inner() -> Result<(), String> {
    let _guard = BILLION_CONTEXT_LOCK
        .lock()
        .map_err(|_| "Billion-context operation lock is poisoned".to_string())?;
    if let Some(binary) = resolve_bili() {
        if bili_version(&binary).is_some() {
            return Ok(());
        }
    }
    if let Some(error) = install_unsupported_error(std::env::consts::OS) {
        return Err(error);
    }
    let output = hidden_command("cmd")
        .args([
            "/D",
            "/S",
            "/C",
            "npm install -g billion-context@latest --no-fund --no-audit",
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Failed to run npm: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        ));
    }
    let Some(binary) = resolve_bili() else {
        return Err(
            "Billion-context installed but bili CLI was not found; restart AIswitch+ and check PATH"
                .into(),
        );
    };
    if bili_version(&binary).is_none() {
        return Err("Billion-context installed but bili CLI could not run".into());
    }
    Ok(())
}

fn set_agent_inner(agent: String, enabled: bool) -> Result<(), String> {
    let agent_id = validate_managed_agent(&agent)?;
    let _guard = BILLION_CONTEXT_LOCK
        .lock()
        .map_err(|_| "Billion-context operation lock is poisoned".to_string())?;
    let lane = resolve_lane_for(agent_id)?;
    if !lane.manageable {
        return Err(format!(
            "The configured {agent_id} directory cannot be managed by bili; use the default location"
        ));
    }
    let binary = resolve_bili().ok_or("Billion-context is not installed")?;
    let action = if enabled { "install" } else { "remove" };
    let mut command = binary.command(&["plugin", action, agent_id]);
    apply_lane_environment(&mut command, &lane.env);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Failed to run bili plugin {action}: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "bili plugin {action} {agent_id} failed: {}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        ));
    }
    let row = query_lane_status(&binary, &lane);
    let actual = row
        .as_ref()
        .map(|row| row.enabled)
        .unwrap_or_else(|| fallback_agent_enabled(&lane));
    if actual != enabled {
        let state = row
            .as_ref()
            .map(|row| row.status.clone())
            .unwrap_or_else(|| "state could not be verified".to_string());
        return Err(format!(
            "Billion-context did not change the {agent_id} integration (status: {state})"
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn get_billion_context_status() -> Result<BillionContextStatus, String> {
    tauri::async_runtime::spawn_blocking(status_inner)
        .await
        .map_err(|error| format!("Billion-context status check failed: {error}"))
}

#[tauri::command]
pub async fn install_billion_context() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(install_inner)
        .await
        .map_err(|error| format!("Billion-context installation failed: {error}"))?
}

#[tauri::command]
pub async fn set_billion_context_agent(agent: String, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_agent_inner(agent, enabled))
        .await
        .map_err(|error| format!("Billion-context setting update failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{EnvVars, TestHome};
    use serial_test::serial;
    use std::fs;

    #[test]
    fn parses_bili_version_output() {
        assert_eq!(
            parse_bili_version("0.1.219 (abcdef)\nbuilt 2026-01-01\nchannel stable\n"),
            Some("0.1.219".to_string())
        );
        assert_eq!(parse_bili_version("bili v1.2.3"), Some("1.2.3".to_string()));
        assert_eq!(parse_bili_version("no version here"), None);
    }

    #[test]
    fn parses_plugin_list_and_classifies_full_partial_and_missing() {
        let table = r#"
agent     status                                                version  updates via
claude    installed (managed settings block + MCP)             0.1.219  hook/MCP point at it
codex     installed                                            0.1.219  launcher
opencode  installed                                            0.1.219  cache copy
pi        not installed                                        —        
omp       installed                                            0.1.219  entry
dsh       installed as a dsh bundle in 2/5 profiles            0.1.219  global
kimi      partially installed — rerun 'bili plugin install kimi' to fix  —  global
hermes    installed                                            0.1.219  sidecar
zcode     installed (routing new store: bili)                  0.1.219  hook/MCP
workbuddy installed (routing http://127.0.0.1:8787)             0.1.219  resident proxy
"#;
        let rows = parse_plugin_list(table);
        let by_agent: HashMap<_, _> = rows.iter().map(|row| (row.agent.as_str(), row)).collect();
        assert_eq!(rows.len(), 10);
        assert!(by_agent["claude"].enabled);
        assert!(!by_agent["claude"].partial);
        assert!(by_agent["codex"].enabled);
        assert!(!by_agent["pi"].enabled);
        assert!(!by_agent["pi"].partial);
        assert!(!by_agent["dsh"].enabled);
        assert!(by_agent["dsh"].partial);
        assert!(!by_agent["kimi"].enabled);
        assert!(by_agent["kimi"].partial);
        assert!(by_agent["hermes"].enabled);
        assert!(by_agent["zcode"].enabled);
        assert!(by_agent["workbuddy"].enabled);
        assert_eq!(
            by_agent["claude"].status,
            "installed (managed settings block + MCP)"
        );
    }

    #[test]
    fn rejects_unknown_and_unsupported_agents() {
        assert_eq!(validate_managed_agent("claude").unwrap(), "claude");
        assert_eq!(validate_managed_agent(" Pi ").unwrap(), "pi");
        assert!(validate_managed_agent("agy").is_err());
        assert!(validate_managed_agent("../codex").is_err());
        assert!(validate_managed_agent("unknown").is_err());
    }

    #[test]
    fn agent_status_distinguishes_full_partial_and_not_installed() {
        let lane = BiliLane {
            id: "kimi",
            path: PathBuf::new(),
            env: Vec::new(),
            manageable: true,
        };
        let full = BiliPluginRow {
            agent: "kimi".to_string(),
            status: "installed".to_string(),
            enabled: true,
            partial: false,
        };
        let partial = BiliPluginRow {
            agent: "kimi".to_string(),
            status: "partially installed".to_string(),
            enabled: false,
            partial: true,
        };
        let missing = BiliPluginRow {
            agent: "kimi".to_string(),
            status: "not installed".to_string(),
            enabled: false,
            partial: false,
        };
        assert!(agent_status_from_row(&lane, Some(&full)).enabled);
        assert!(!agent_status_from_row(&lane, Some(&partial)).enabled);
        assert!(!agent_status_from_row(&lane, Some(&missing)).enabled);
        assert!(!agent_status_from_row(&lane, None).enabled);
    }

    #[test]
    #[serial]
    fn resolves_configured_directories_and_lane_environment() {
        let _home = TestHome::new();
        let home = crate::config::get_home_dir();
        let _env = EnvVars::new()
            .remove("PI_CODING_AGENT_DIR")
            .remove("PI_HOME")
            .remove("OMP_PROFILE")
            .remove("PI_PROFILE")
            .remove("DSH_HOME")
            .remove("KIMI_CODE_HOME")
            .remove("HERMES_HOME");
        let claude = resolve_lane_for("claude").unwrap();
        assert_eq!(
            claude.env,
            vec![(
                "CLAUDE_CONFIG_DIR".to_string(),
                crate::config::get_claude_config_dir()
            )]
        );
        assert_eq!(
            claude.path,
            crate::config::get_claude_config_dir().join("settings.json")
        );

        let codex = resolve_lane_for("codex").unwrap();
        assert_eq!(
            codex.env,
            vec![(
                "CODEX_HOME".to_string(),
                crate::codex_config::get_codex_config_dir()
            )]
        );
        assert_eq!(
            codex.path,
            crate::codex_config::get_codex_config_dir().join("config.toml")
        );

        let pi = resolve_lane_for("pi").unwrap();
        assert_eq!(
            pi.env,
            vec![(
                "PI_CODING_AGENT_DIR".to_string(),
                home.join(".pi").join("agent")
            )]
        );
        assert_eq!(
            pi.path,
            home.join(".pi").join("agent").join("settings.json")
        );

        let omp = resolve_lane_for("omp").unwrap();
        assert_eq!(
            omp.env,
            vec![(
                "PI_CODING_AGENT_DIR".to_string(),
                home.join(".omp").join("agent")
            )]
        );
        assert_eq!(omp.path, home.join(".omp").join("agent").join("config.yml"));

        let dsh = resolve_lane_for("dsh").unwrap();
        assert_eq!(dsh.env, vec![("DSH_HOME".to_string(), home.join(".dsh"))]);
        assert_eq!(dsh.path, home.join(".dsh").join("profiles"));

        let kimi = resolve_lane_for("kimi").unwrap();
        assert_eq!(
            kimi.env,
            vec![("KIMI_CODE_HOME".to_string(), home.join(".kimi-code"))]
        );

        let hermes = resolve_lane_for("hermes").unwrap();
        assert_eq!(
            hermes.env,
            vec![(
                "HERMES_HOME".to_string(),
                crate::hermes_config::get_hermes_dir()
            )]
        );

        let opencode = resolve_lane_for("opencode").unwrap();
        assert_eq!(
            opencode.env,
            vec![("OPENCODE_CONFIG".to_string(), opencode.path.clone())]
        );

        let workbuddy = resolve_lane_for("workbuddy").unwrap();
        assert_eq!(
            workbuddy.env,
            vec![(
                "WORKBUDDY_CONFIG_DIR".to_string(),
                crate::workbuddy_config::data_dir()
            )]
        );
    }

    #[test]
    #[serial]
    fn respects_directory_environment_overrides_for_lanes() {
        let _home = TestHome::new();
        let root = crate::config::get_home_dir();
        let custom_dsh = root.join("custom-dsh");
        let custom_kimi = root.join("custom-kimi");
        let custom_pi = root.join("custom-pi");
        let _env = EnvVars::new()
            .set("DSH_HOME", &custom_dsh)
            .set("KIMI_CODE_HOME", &custom_kimi)
            .set("PI_CODING_AGENT_DIR", &custom_pi)
            .remove("OMP_PROFILE")
            .remove("PI_PROFILE");
        assert_eq!(
            resolve_lane_for("dsh").unwrap().env,
            vec![("DSH_HOME".to_string(), custom_dsh.clone())]
        );
        assert_eq!(
            resolve_lane_for("kimi").unwrap().env,
            vec![("KIMI_CODE_HOME".to_string(), custom_kimi.clone())]
        );
        assert_eq!(
            resolve_lane_for("hermes").unwrap().env,
            vec![(
                "HERMES_HOME".to_string(),
                crate::hermes_config::get_hermes_dir()
            )]
        );
        assert_eq!(
            resolve_lane_for("pi").unwrap().env,
            vec![("PI_CODING_AGENT_DIR".to_string(), custom_pi.clone())]
        );
        assert_eq!(
            resolve_lane_for("omp").unwrap().env,
            vec![("PI_CODING_AGENT_DIR".to_string(), custom_pi)]
        );
    }

    fn write_mock_bili(root: &Path, state_file: &Path) -> PathBuf {
        let script = root.join("mock-bili.mjs");
        let source = r#"
import fs from 'node:fs';
const args = process.argv.slice(2);
const stateFile = process.env.MOCK_BILI_STATE_FILE;
const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
};
const writeState = (state) => fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
if (args[0] === '--version') {
  console.log('0.1.219 (mock)');
  process.exit(0);
}
if (args[0] === 'plugin' && args[1] === 'list') {
  const state = readState();
  const rows = ['claude','codex','opencode','pi','omp','dsh','kimi','hermes','zcode','workbuddy'];
  const pad = (text, width) => String(text).padEnd(width);
  console.log('agent  status                                             version  updates via');
  for (const agent of rows) {
    const status = state[agent] || 'not installed';
    console.log(`${pad(agent, 6)}  ${pad(status, 50)}  ${status === 'not installed' ? '—' : '0.1.219'}  mock`);
  }
  process.exit(0);
}
if (args[0] === 'plugin' && (args[1] === 'install' || args[1] === 'remove')) {
  const agent = args[2];
  if (process.env.MOCK_BILI_IGNORE_TOGGLE === '1') {
    console.log('no-op');
    process.exit(0);
  }
  const state = readState();
  if (args[1] === 'install') state[agent] = 'installed';
  else delete state[agent];
  writeState(state);
  console.log(`${agent}: ${args[1]}ed`);
  process.exit(0);
}
console.error('unsupported mock bili invocation: ' + args.join(' '));
process.exit(2);
"#;
        fs::write(&script, source).expect("write mock bili");
        script
    }

    #[test]
    #[serial]
    fn status_reports_version_binary_and_full_partial_missing_agents() {
        let home = TestHome::new();
        let root = home.path().to_path_buf();
        let state_file = root.join("bili-state.json");
        let script = write_mock_bili(&root, &state_file);
        fs::write(
            &state_file,
            serde_json::json!({
                "claude": "installed (managed settings block + MCP)",
                "codex": "not installed",
                "kimi": "partially installed — rerun 'bili plugin install kimi' to fix",
                "pi": "installed",
                "workbuddy": "installed (routing http://127.0.0.1:8787)"
            })
            .to_string(),
        )
        .expect("write mock state");
        let _env = EnvVars::new()
            .set("AISWITCH_BILI_CLI", &script)
            .set("MOCK_BILI_STATE_FILE", &state_file);
        let status = status_inner();
        assert_eq!(status.version.as_deref(), Some("0.1.219"));
        assert_eq!(
            status.binary.as_deref(),
            Some(script.to_string_lossy().as_ref())
        );
        assert_eq!(status.agents.len(), 11);
        let agent = |id: &str| {
            status
                .agents
                .iter()
                .find(|agent| agent.id == id)
                .expect("agent present")
        };
        assert!(agent("claude").enabled);
        assert!(!agent("codex").enabled);
        assert!(!agent("kimi").enabled);
        assert!(agent("pi").enabled);
        assert!(agent("workbuddy").enabled);
        assert!(!agent("agy").manageable);
        assert!(!agent("agy").enabled);
        assert!(agent("claude").path.contains("settings.json"));
        assert!(status
            .agents
            .iter()
            .filter(|agent| agent.id != "agy")
            .all(|agent| agent.manageable));
    }

    #[test]
    #[serial]
    fn toggles_agent_and_verifies_actual_state_changed() {
        let home = TestHome::new();
        let root = home.path().to_path_buf();
        let state_file = root.join("bili-toggle-state.json");
        let script = write_mock_bili(&root, &state_file);
        let _env = EnvVars::new()
            .set("AISWITCH_BILI_CLI", &script)
            .set("MOCK_BILI_STATE_FILE", &state_file);
        set_agent_inner("pi".to_string(), true).expect("install pi");
        let state: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&state_file).unwrap()).unwrap();
        assert_eq!(state["pi"], "installed");
        set_agent_inner("pi".to_string(), false).expect("remove pi");
        let state: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&state_file).unwrap()).unwrap();
        assert_eq!(state.get("pi"), None);
        assert!(set_agent_inner("agy".to_string(), true).is_err());
        assert!(set_agent_inner("../pi".to_string(), true).is_err());
    }

    #[test]
    #[serial]
    fn toggle_errors_when_actual_state_does_not_change() {
        let home = TestHome::new();
        let root = home.path().to_path_buf();
        let state_file = root.join("bili-verify-state.json");
        let script = write_mock_bili(&root, &state_file);
        fs::write(&state_file, "{}").expect("write state");
        let _env = EnvVars::new()
            .set("AISWITCH_BILI_CLI", &script)
            .set("MOCK_BILI_STATE_FILE", &state_file)
            .set("MOCK_BILI_IGNORE_TOGGLE", "1");
        let error = set_agent_inner("codex".to_string(), true).expect_err("must fail verification");
        assert!(error.contains("did not change"));
        assert!(error.contains("codex"));
    }

    #[test]
    fn package_candidates_keep_linux_roots_and_exclude_windows_paths_on_linux() {
        let home = Path::new("/home/me");
        let appdata = Path::new("/home/me/AppData/Roaming");
        let local = Path::new("/home/me/AppData/Local");
        let expected = |root: &str| {
            PathBuf::from(root)
                .join("billion-context")
                .join("dist")
                .join("index.js")
        };
        let linux = package_script_candidates_for(home, Some(appdata), Some(local), false);
        for root in [
            "/home/me/.npm-global/lib/node_modules",
            "/home/me/.local/lib/node_modules",
            "/usr/local/lib/node_modules",
            "/usr/lib/node_modules",
        ] {
            assert!(
                linux.contains(&expected(root)),
                "missing {root} in {linux:?}"
            );
        }
        assert!(linux.iter().all(|path| {
            let text = path
                .to_string_lossy()
                .replace('\\', "/")
                .to_ascii_lowercase();
            !text.contains("appdata")
        }));

        let windows = package_script_candidates_for(home, Some(appdata), Some(local), true);
        assert!(windows.contains(&expected("/home/me/AppData/Roaming/npm/node_modules")));
        assert!(windows.contains(&expected("/home/me/AppData/Local/npm/node_modules")));
    }

    #[test]
    fn shim_candidates_add_linux_user_dirs_and_avoid_windows_names() {
        let home = Path::new("/home/me");
        let dirs = shim_candidate_dirs(&[PathBuf::from("/custom/bin")], home, false);
        assert!(dirs.contains(&PathBuf::from("/custom/bin")));
        assert!(dirs.contains(&PathBuf::from("/home/me/.local/bin")));
        assert!(dirs.contains(&PathBuf::from("/home/me/.npm-global/bin")));
        assert!(dirs.contains(&PathBuf::from("/usr/local/bin")));
        assert!(dirs.contains(&PathBuf::from("/usr/bin")));
        assert_eq!(shim_candidate_names(false), &["bili"]);

        let windows_dirs = shim_candidate_dirs(&[PathBuf::from("/custom/bin")], home, true);
        assert_eq!(windows_dirs, vec![PathBuf::from("/custom/bin")]);
        assert_eq!(
            shim_candidate_names(true),
            &["bili.cmd", "bili.exe", "bili.bat", "bili"]
        );

        let temp = tempfile::tempdir().unwrap();
        let local_bin = temp.path().join(".local/bin");
        fs::create_dir_all(&local_bin).unwrap();
        fs::write(local_bin.join("bili"), "#!/bin/sh\n").unwrap();
        let found = shim_candidates_in_dirs(&[], temp.path(), false);
        assert_eq!(found, vec![local_bin.join("bili")]);
    }

    #[test]
    fn install_platform_guidance_is_specific_and_windows_stays_supported() {
        assert_eq!(install_unsupported_error("windows"), None);
        let linux = install_unsupported_error("linux").expect("linux manual guidance");
        assert!(linux.contains("Linux"), "{linux}");
        assert!(linux.contains("暂不支持"), "{linux}");
        assert!(
            linux.contains("npm install -g billion-context@latest"),
            "{linux}"
        );
        assert!(linux.contains("~/.local/bin"), "{linux}");
        assert!(linux.contains("重试检测"), "{linux}");

        let macos = install_unsupported_error("macos").expect("macos manual guidance");
        assert!(macos.contains("macos"), "{macos}");
        assert!(
            macos.contains("npm install -g billion-context@latest"),
            "{macos}"
        );
        assert!(macos.contains("重试检测"), "{macos}");
    }
}
