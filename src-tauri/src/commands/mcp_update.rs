//! 网络/npm 安装的 MCP 服务器版本检测与更新。
//!
//! 只识别 stdio 配置里的本地 npm 全局包路径与 `npx` / `npm exec` 包名，不执行任意
//! MCP 服务器命令来探测版本；版本优先读取已安装目录的 `package.json`，最新版本查询
//! npm registry。更新只在用户显式点击时运行 `npm install -g <包>@latest`，不修改 MCP
//! 配置，也不携带 MCP 配置中的 env/headers（避免泄露凭据）。

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::app_config::McpServer;
use crate::services::McpService;
use crate::store::AppState;

use super::misc::tool_node_requirement::node_range_satisfied;

const NPM_REGISTRY_TIMEOUT: Duration = Duration::from_secs(8);
const NPM_INSTALL_TIMEOUT: Duration = Duration::from_secs(180);
const NODE_VERSION_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const MAX_ERROR_OUTPUT_CHARS: usize = 3000;
const MAX_PACKAGE_NAME_CHARS: usize = 214;

static UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpUpdateStatus {
    pub server_id: String,
    pub supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declared_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    pub update_available: bool,
    /// unsupported | update_available | up_to_date | unknown
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NpmMcpSource {
    pub(crate) package: String,
    pub(crate) install_dir: Option<PathBuf>,
    pub(crate) declared_version: Option<String>,
    pub(crate) launch_command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedNpmMcp {
    pub(crate) package: String,
    pub(crate) install_dir: Option<PathBuf>,
    pub(crate) current_version: Option<String>,
    pub(crate) declared_version: Option<String>,
    pub(crate) launch_command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NpmLatestInfo {
    pub(crate) version: String,
    pub(crate) engines_node: Option<String>,
}

fn unsupported_status(server_id: &str) -> McpUpdateStatus {
    McpUpdateStatus {
        server_id: server_id.to_string(),
        supported: false,
        package_name: None,
        install_path: None,
        current_version: None,
        declared_version: None,
        latest_version: None,
        update_available: false,
        status: "unsupported".to_string(),
        error: None,
    }
}

fn strip_command_quotes(value: &str) -> &str {
    value.trim().trim_matches('"').trim_matches('\'')
}

fn command_basename(command: &str) -> String {
    let trimmed = strip_command_quotes(command).replace('\\', "/");
    let base = trimmed
        .rsplit('/')
        .next()
        .unwrap_or(&trimmed)
        .to_ascii_lowercase();
    for suffix in [".exe", ".cmd", ".bat", ".ps1", ".com"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            return stripped.to_string();
        }
    }
    base
}

fn valid_package_part(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('.')
        && !part.starts_with('_')
        && part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub(crate) fn is_valid_npm_package_name(name: &str) -> bool {
    let name = name.trim();
    if name.is_empty() || name.len() > MAX_PACKAGE_NAME_CHARS || name.starts_with('.') {
        return false;
    }
    if let Some(rest) = name.strip_prefix('@') {
        let Some((scope, package)) = rest.split_once('/') else {
            return false;
        };
        return !package.contains('/') && valid_package_part(scope) && valid_package_part(package);
    }
    !name.contains('/') && valid_package_part(name)
}

/// 从 `package` / `@scope/package@range` 形式的 spec 中拆分包名与声明的版本范围。
pub(crate) fn split_package_spec(spec: &str) -> Option<(String, Option<String>)> {
    let spec = strip_command_quotes(spec);
    if spec.is_empty() || spec.starts_with('-') {
        return None;
    }
    let (name, declared) = if let Some(rest) = spec.strip_prefix('@') {
        let (scope, after_scope) = rest.split_once('/')?;
        if let Some((package, version)) = after_scope.split_once('@') {
            if version.trim().is_empty() {
                return None;
            }
            (
                format!("@{scope}/{package}"),
                Some(version.trim().to_string()),
            )
        } else {
            (format!("@{scope}/{after_scope}"), None)
        }
    } else if let Some((package, version)) = spec.split_once('@') {
        if version.trim().is_empty() {
            return None;
        }
        (package.to_string(), Some(version.trim().to_string()))
    } else {
        (spec.to_string(), None)
    };
    is_valid_npm_package_name(&name).then_some((name, declared))
}

/// 解析 `npx` / `npm exec` 参数里指定的包（支持 `-p`/`--package` 与直接包 spec）。
fn parse_cli_package_spec(args: &[String]) -> Option<(String, Option<String>)> {
    let mut package_spec: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].trim();
        if arg == "--" {
            if package_spec.is_none() {
                if let Some(next) = args.get(index + 1) {
                    if !next.trim_start().starts_with('-') {
                        package_spec = Some(next.clone());
                    }
                }
            }
            break;
        }
        if arg == "-p" || arg == "--package" {
            if let Some(next) = args.get(index + 1) {
                if !next.trim_start().starts_with('-') {
                    package_spec = Some(next.clone());
                }
            }
            index += 2;
            continue;
        }
        if let Some(value) = arg.strip_prefix("--package=") {
            if !value.trim().is_empty() {
                package_spec = Some(value.to_string());
            }
            index += 1;
            continue;
        }
        if arg.starts_with('-') {
            let takes_value = matches!(
                arg,
                "--node-options" | "--registry" | "--cache" | "--userconfig" | "-c"
            );
            index += if takes_value { 2 } else { 1 };
            continue;
        }
        if package_spec.is_none() {
            package_spec = Some(arg.to_string());
        }
        break;
    }
    split_package_spec(&package_spec?)
}

fn parse_npm_exec_args(args: &[String]) -> Option<(String, Option<String>)> {
    let exec_index = args
        .iter()
        .position(|arg| arg.eq_ignore_ascii_case("exec") || arg.eq_ignore_ascii_case("x"))?;
    parse_cli_package_spec(&args[exec_index + 1..])
}

fn parse_node_modules_path(raw: &str) -> Option<(String, PathBuf)> {
    let text = strip_command_quotes(raw);
    if text.is_empty() || !text.contains("node_modules") {
        return None;
    }
    let normalized = text.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        if !part.eq_ignore_ascii_case("node_modules") {
            continue;
        }
        let (package, end_index) =
            if let Some(scope) = parts.get(index + 1).filter(|value| value.starts_with('@')) {
                let Some(name) = parts.get(index + 2) else {
                    continue;
                };
                (format!("{scope}/{name}"), index + 3)
            } else {
                let Some(name) = parts.get(index + 1) else {
                    continue;
                };
                ((*name).to_string(), index + 2)
            };
        if !is_valid_npm_package_name(&package) {
            continue;
        }
        let dir = parts[..end_index].join("/");
        return Some((package, PathBuf::from(dir)));
    }
    None
}

pub(crate) fn detect_npm_mcp(server_config: &Value) -> Option<NpmMcpSource> {
    let command = server_config
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|command| !command.is_empty())?;
    let args: Vec<String> = server_config
        .get("args")
        .and_then(Value::as_array)
        .map(|args| {
            args.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    if let Some((package, install_dir)) = parse_node_modules_path(command) {
        return Some(NpmMcpSource {
            package,
            install_dir: Some(install_dir),
            declared_version: None,
            launch_command: Some(command.to_string()),
        });
    }

    let base = command_basename(command);
    if matches!(base.as_str(), "node" | "nodejs" | "bun" | "deno") {
        for arg in &args {
            if let Some((package, install_dir)) = parse_node_modules_path(arg) {
                return Some(NpmMcpSource {
                    package,
                    install_dir: Some(install_dir),
                    declared_version: None,
                    launch_command: Some(command.to_string()),
                });
            }
        }
        return None;
    }
    if base == "npx" {
        let (package, declared_version) = parse_cli_package_spec(&args)?;
        return Some(NpmMcpSource {
            package,
            install_dir: None,
            declared_version,
            launch_command: Some(command.to_string()),
        });
    }
    if base == "npm" {
        let (package, declared_version) = parse_npm_exec_args(&args)?;
        return Some(NpmMcpSource {
            package,
            install_dir: None,
            declared_version,
            launch_command: Some(command.to_string()),
        });
    }
    None
}

fn read_package_manifest(dir: &Path) -> Option<(Option<String>, Option<String>)> {
    let raw = std::fs::read_to_string(dir.join("package.json")).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| is_valid_npm_package_name(name))
        .map(str::to_string);
    let version = value
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .map(str::to_string);
    Some((name, version))
}

fn exact_declared_version(spec: &str) -> Option<String> {
    let trimmed = spec.trim().trim_start_matches('=').trim();
    let without_v = trimmed.trim_start_matches(['v', 'V']);
    semver::Version::parse(without_v)
        .ok()
        .map(|_| trimmed.to_string())
}

fn resolve_npm_mcp(source: &NpmMcpSource) -> ResolvedNpmMcp {
    let mut package = source.package.clone();
    let mut current_version = None;
    if let Some(dir) = &source.install_dir {
        if let Some((name, version)) = read_package_manifest(dir) {
            if let Some(name) = name {
                package = name;
            }
            current_version = version;
        }
    }
    let current_version = current_version.or_else(|| {
        source
            .declared_version
            .as_deref()
            .and_then(exact_declared_version)
    });
    ResolvedNpmMcp {
        package,
        install_dir: source.install_dir.clone(),
        current_version,
        declared_version: source.declared_version.clone(),
        launch_command: source.launch_command.clone(),
    }
}

fn normalize_compare_version(value: &str) -> String {
    value
        .trim()
        .trim_start_matches('=')
        .trim_start_matches(['v', 'V'])
        .to_string()
}

pub(crate) fn latest_is_newer(latest: &str, current: &str) -> Option<bool> {
    let latest_version = semver::Version::parse(&normalize_compare_version(latest)).ok()?;
    let current_version = semver::Version::parse(&normalize_compare_version(current)).ok()?;
    Some(latest_version > current_version)
}

pub(crate) fn npm_latest_url(package: &str) -> String {
    format!(
        "https://registry.npmjs.org/{}/latest",
        package.replace('/', "%2f")
    )
}

pub(crate) fn parse_npm_latest_payload(body: &str) -> Result<NpmLatestInfo, String> {
    let value: Value = serde_json::from_str(body)
        .map_err(|error| format!("npm registry 响应解析失败: {error}"))?;
    let Some(object) = value.as_object() else {
        return Err("npm registry 响应格式无效".to_string());
    };
    let version = object
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .ok_or_else(|| "npm registry 响应缺少 version".to_string())?
        .to_string();
    let engines_node = object
        .get("engines")
        .and_then(Value::as_object)
        .and_then(|engines| engines.get("node"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(NpmLatestInfo {
        version,
        engines_node,
    })
}

pub(crate) async fn fetch_npm_latest_info(package: &str) -> Result<NpmLatestInfo, String> {
    let url = npm_latest_url(package);
    let client = crate::proxy::http_client::get_for_url(&url);
    let response = client
        .get(&url)
        .timeout(NPM_REGISTRY_TIMEOUT)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "查询 npm registry 超时".to_string()
            } else {
                format!("查询 npm registry 失败: {error}")
            }
        })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("npm registry 返回 HTTP {}", status.as_u16()));
    }
    let body = response
        .text()
        .await
        .map_err(|error| format!("读取 npm registry 响应失败: {error}"))?;
    parse_npm_latest_payload(&body)
}

pub(crate) fn build_update_status(
    server_id: &str,
    resolved: Option<ResolvedNpmMcp>,
    latest: Result<NpmLatestInfo, String>,
) -> McpUpdateStatus {
    let Some(resolved) = resolved else {
        return unsupported_status(server_id);
    };
    let install_path = resolved
        .install_dir
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    let (latest_version, mut error) = match latest {
        Ok(info) => (Some(info.version), None),
        Err(error) => (None, Some(error)),
    };
    let current_version = resolved.current_version.clone().or_else(|| {
        resolved
            .declared_version
            .as_deref()
            .and_then(exact_declared_version)
    });
    let mut update_available = false;
    let status = match (&latest_version, &current_version) {
        (Some(latest), Some(current)) => match latest_is_newer(latest, current) {
            Some(true) => {
                update_available = true;
                "update_available"
            }
            Some(false) => "up_to_date",
            None => {
                error.get_or_insert_with(|| format!("无法比较版本：当前 {current}，最新 {latest}"));
                "unknown"
            }
        },
        (Some(_), None) => {
            if resolved.declared_version.is_some() {
                error.get_or_insert_with(|| {
                    "无法确定当前安装版本（配置指定了版本范围）".to_string()
                });
            } else {
                error.get_or_insert_with(|| "无法确定当前安装版本".to_string());
            }
            "unknown"
        }
        _ => {
            if error.is_none() {
                error = Some("无法获取最新版本".to_string());
            }
            "unknown"
        }
    };
    McpUpdateStatus {
        server_id: server_id.to_string(),
        supported: true,
        package_name: Some(resolved.package),
        install_path,
        current_version,
        declared_version: resolved.declared_version,
        latest_version,
        update_available,
        status: status.to_string(),
        error,
    }
}

fn npm_install_args(package: &str) -> Vec<String> {
    vec![
        "install".to_string(),
        "-g".to_string(),
        format!("{package}@latest"),
    ]
}

fn resolve_npm_executable(source: &NpmMcpSource) -> OsString {
    if let Some(command) = source.launch_command.as_deref() {
        let path = Path::new(strip_command_quotes(command));
        let base = command_basename(command);
        // 只信任 Node/npm/npx 同目录的 npm；不要把包目录里伪造的 npm 当作全局 npm 执行。
        if matches!(base.as_str(), "node" | "nodejs" | "npx" | "npm") {
            if let Some(parent) = path.parent() {
                #[cfg(windows)]
                for name in ["npm.cmd", "npm.exe"] {
                    let candidate = parent.join(name);
                    if candidate.is_file() {
                        return candidate.into_os_string();
                    }
                }
                #[cfg(not(windows))]
                {
                    let candidate = parent.join("npm");
                    if candidate.is_file() {
                        return candidate.into_os_string();
                    }
                }
            }
        }
    }
    #[cfg(windows)]
    {
        OsString::from("npm.cmd")
    }
    #[cfg(not(windows))]
    {
        OsString::from("npm")
    }
}

pub(crate) fn append_limited_output(buffer: &mut String, raw: &[u8]) {
    let text = String::from_utf8_lossy(raw);
    let remaining = MAX_ERROR_OUTPUT_CHARS.saturating_sub(buffer.chars().count());
    if remaining == 0 {
        return;
    }
    if !buffer.is_empty() {
        buffer.push('\n');
    }
    let appended: String = text.trim().chars().take(remaining).collect();
    buffer.push_str(&appended);
    if appended.chars().count() == remaining && !text.trim().is_empty() {
        buffer.push('…');
    }
}

async fn run_npm_install(program: &OsStr, package: &str) -> Result<(), String> {
    let args = npm_install_args(package);
    let mut command = tokio::process::Command::new(program);
    command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(super::misc::CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(NPM_INSTALL_TIMEOUT, command.output())
        .await
        .map_err(|_| {
            format!(
                "更新 {package} 超时（{} 秒），请检查网络或手动执行 npm install -g {package}@latest",
                NPM_INSTALL_TIMEOUT.as_secs()
            )
        })?
        .map_err(|error| format!("无法运行 npm 更新 {package}: {error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let mut detail = String::new();
    append_limited_output(&mut detail, &output.stderr);
    append_limited_output(&mut detail, &output.stdout);
    if detail.is_empty() {
        detail = "npm 未返回错误输出".to_string();
    }
    Err(format!(
        "更新 {package} 失败（退出码 {}）：{detail}",
        output
            .status
            .code()
            .map_or_else(|| "未知".to_string(), |code| code.to_string())
    ))
}

pub(crate) fn node_requirement_error(
    package: &str,
    version: &str,
    required: &str,
    current: &str,
) -> Option<String> {
    (node_range_satisfied(required, current) == Some(false)).then(|| {
        format!(
            "{package}@{version} 要求 Node {required}，当前 Node 为 {current}，请先升级 Node 再更新。"
        )
    })
}

pub(crate) async fn read_node_version(launch_command: Option<&str>) -> Option<String> {
    let node_program = launch_command
        .map(strip_command_quotes)
        .and_then(|command| {
            let base = command_basename(command);
            if matches!(base.as_str(), "node" | "nodejs") {
                return Some(OsString::from(command));
            }
            if !matches!(base.as_str(), "npx" | "npm") {
                return None;
            }
            let path = Path::new(command);
            let parent = path.parent()?;
            #[cfg(windows)]
            {
                let candidate = parent.join("node.exe");
                candidate.is_file().then(|| candidate.into_os_string())
            }
            #[cfg(not(windows))]
            {
                let candidate = parent.join("node");
                candidate.is_file().then(|| candidate.into_os_string())
            }
        })
        .unwrap_or_else(|| {
            if cfg!(windows) {
                OsString::from("node.exe")
            } else {
                OsString::from("node")
            }
        });
    let mut command = tokio::process::Command::new(node_program);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(super::misc::CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(NODE_VERSION_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout)
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    (!version.is_empty()).then_some(version)
}

async fn load_mcp_server(
    state: &State<'_, AppState>,
    server_id: &str,
) -> Result<McpServer, String> {
    let target = server_id.to_string();
    let servers =
        super::run_db_task(state, move |state| McpService::get_all_servers(state)).await?;
    servers
        .get(server_id)
        .cloned()
        .ok_or_else(|| format!("未找到 MCP 服务器：{target}"))
}

pub(crate) fn classify_mcp_update_targets(
    servers: impl IntoIterator<Item = (String, McpServer)>,
) -> (Vec<McpUpdateStatus>, Vec<(String, ResolvedNpmMcp)>) {
    let mut statuses = Vec::new();
    let mut targets = Vec::new();
    for (server_id, server) in servers {
        match detect_npm_mcp(&server.server) {
            Some(source) => targets.push((server_id, resolve_npm_mcp(&source))),
            None => statuses.push(unsupported_status(&server_id)),
        }
    }
    (statuses, targets)
}

/// 一次性返回全部 MCP 服务器的 npm 更新状态；只读取一次数据库，npm 包并发查询
/// registry（最多 4 个并发），非 npm 服务器直接返回 unsupported。
#[tauri::command]
pub async fn get_all_mcp_update_statuses(
    state: State<'_, AppState>,
) -> Result<Vec<McpUpdateStatus>, String> {
    let servers =
        super::run_db_task(&state, move |state| McpService::get_all_servers(state)).await?;
    let (mut statuses, targets) = classify_mcp_update_targets(servers);
    use futures::stream::{self, StreamExt};
    let fetched: Vec<McpUpdateStatus> =
        stream::iter(targets.into_iter().map(|(server_id, resolved)| async move {
            let latest = fetch_npm_latest_info(&resolved.package).await;
            build_update_status(&server_id, Some(resolved), latest)
        }))
        .buffer_unordered(4)
        .collect()
        .await;
    statuses.extend(fetched);
    statuses.sort_by(|left, right| left.server_id.cmp(&right.server_id));
    Ok(statuses)
}

#[tauri::command]
pub async fn get_mcp_update_status(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<McpUpdateStatus, String> {
    let server = load_mcp_server(&state, &server_id).await?;
    let Some(source) = detect_npm_mcp(&server.server) else {
        return Ok(unsupported_status(&server_id));
    };
    let resolved = resolve_npm_mcp(&source);
    let latest = fetch_npm_latest_info(&resolved.package).await;
    Ok(build_update_status(&server_id, Some(resolved), latest))
}

#[tauri::command]
pub async fn update_mcp_package(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<McpUpdateStatus, String> {
    let server = load_mcp_server(&state, &server_id).await?;
    let source = detect_npm_mcp(&server.server)
        .ok_or_else(|| "该 MCP 服务器不是可识别的 npm 安装，无法自动更新".to_string())?;
    let _guard = UPDATE_LOCK.lock().await;
    let before = resolve_npm_mcp(&source);
    let package = before.package.clone();
    let latest_before = fetch_npm_latest_info(&package).await;
    if let Ok(info) = &latest_before {
        if let Some(required) = &info.engines_node {
            if let Some(current) = read_node_version(before.launch_command.as_deref()).await {
                if let Some(error) =
                    node_requirement_error(&package, &info.version, required, &current)
                {
                    return Err(error);
                }
            }
        }
    }
    let npm_program = resolve_npm_executable(&source);
    run_npm_install(&npm_program, &package).await?;
    let after = resolve_npm_mcp(&source);
    if let (Some(before_version), Some(after_version)) =
        (&before.current_version, &after.current_version)
    {
        if before_version == after_version {
            if let Ok(info) = &latest_before {
                if latest_is_newer(&info.version, before_version) == Some(true) {
                    return Err(format!(
                        "npm 更新已完成，但 {package} 的版本仍为 {after_version}（可能 npm 全局安装路径与 MCP 配置的路径不同）；请检查 npm 全局路径或稍后重试。"
                    ));
                }
            }
        }
    }
    let latest_after = match fetch_npm_latest_info(&package).await {
        Ok(info) => Ok(info),
        Err(error) => match &latest_before {
            Ok(info) => Ok(info.clone()),
            Err(_) => Err(error),
        },
    };
    Ok(build_update_status(&server_id, Some(after), latest_after))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn detects_global_node_modules_package_from_node_command() {
        let config = json!({
            "type": "stdio",
            "command": "D:\\nodejs\\node.exe",
            "args": [
                "C:\\Users\\b1497\\AppData\\Roaming\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs",
                "mcp"
            ],
            "env": {"JAVA_HOME": "D:\\DevTools\\jdk-17"}
        });
        let source = detect_npm_mcp(&config).expect("detect npm source");
        assert_eq!(source.package, "rea-agents");
        assert_eq!(source.declared_version, None);
        assert_eq!(
            source.launch_command.as_deref(),
            Some("D:\\nodejs\\node.exe")
        );
        let dir = source.install_dir.expect("install dir");
        assert!(dir
            .to_string_lossy()
            .replace('\\', "/")
            .ends_with("node_modules/rea-agents"));
    }

    #[test]
    fn detects_scoped_package_and_reads_package_manifest() {
        let temp = tempfile::tempdir().expect("tempdir");
        let package_dir = temp.path().join("node_modules/@scope/tool");
        std::fs::create_dir_all(package_dir.join("bin")).unwrap();
        std::fs::write(
            package_dir.join("package.json"),
            r#"{"name":"@scope/tool","version":"1.2.3"}"#,
        )
        .unwrap();
        let script = package_dir.join("bin/index.js");
        let config = json!({
            "command": "node",
            "args": [script.to_string_lossy(), "serve"]
        });
        let source = detect_npm_mcp(&config).expect("detect scoped package");
        assert_eq!(source.package, "@scope/tool");
        let resolved = resolve_npm_mcp(&source);
        assert_eq!(resolved.package, "@scope/tool");
        assert_eq!(resolved.current_version.as_deref(), Some("1.2.3"));
        assert_eq!(
            resolved
                .install_dir
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/"),
            package_dir.to_string_lossy().replace('\\', "/")
        );
    }

    #[test]
    fn detects_npx_and_npm_exec_package_specs() {
        let cases = [
            (
                json!({"command": "npx", "args": ["-y", "rea-agents@6.10.1", "mcp"]}),
                "rea-agents",
                Some("6.10.1"),
            ),
            (
                json!({"command": "npx.cmd", "args": ["rea-agents", "mcp"]}),
                "rea-agents",
                None,
            ),
            (
                json!({"command": "npx", "args": ["-p", "@scope/pkg@^1.2.0", "cmd"]}),
                "@scope/pkg",
                Some("^1.2.0"),
            ),
            (
                json!({"command": "npx", "args": ["--package=@scope/pkg@2.0.0", "cmd"]}),
                "@scope/pkg",
                Some("2.0.0"),
            ),
            (
                json!({"command": "npm", "args": ["exec", "--package=rea-agents@latest", "--", "rea", "mcp"]}),
                "rea-agents",
                Some("latest"),
            ),
            (
                json!({"command": "C:\\Program Files\\nodejs\\npm.cmd", "args": ["x", "--yes", "rea-agents@6.10.0", "mcp"]}),
                "rea-agents",
                Some("6.10.0"),
            ),
        ];
        for (config, expected_package, expected_version) in cases {
            let source = detect_npm_mcp(&config).unwrap_or_else(|| panic!("detect {config}"));
            assert_eq!(source.package, expected_package);
            assert_eq!(source.declared_version.as_deref(), expected_version);
            assert!(source.install_dir.is_none());
        }
    }

    #[test]
    fn rejects_non_npm_and_invalid_package_specs() {
        let cases = [
            json!({"type": "http", "url": "https://example.com/mcp"}),
            json!({"command": "python", "args": ["server.py"]}),
            json!({"command": "node", "args": ["C:\\tools\\server.js"]}),
            json!({"command": "npx", "args": ["-y", "../evil", "mcp"]}),
            json!({"command": "npx", "args": ["-y", "github:user/repo", "mcp"]}),
            json!({"command": "npx", "args": ["rea-agents@", "mcp"]}),
            json!({"command": "npx", "args": ["@scope/../evil", "mcp"]}),
            json!({"command": "npm", "args": ["exec", "--package=rea-agents", "--", "rea"]}),
        ];
        for config in &cases[..7] {
            assert!(detect_npm_mcp(config).is_none(), "{config}");
        }
        // `npm exec --package=rea-agents -- rea` 是合法的 package 形式。
        let source = detect_npm_mcp(&cases[7]).expect("valid npm exec package");
        assert_eq!(source.package, "rea-agents");
        assert!(is_valid_npm_package_name("rea-agents"));
        assert!(is_valid_npm_package_name("@scope/pkg"));
        assert!(!is_valid_npm_package_name(""));
        assert!(!is_valid_npm_package_name("../rea-agents"));
        assert!(!is_valid_npm_package_name("@scope"));
        assert!(!is_valid_npm_package_name("rea agents"));
    }

    #[test]
    fn parses_registry_latest_payload_and_compares_versions() {
        let info = parse_npm_latest_payload(
            r#"{"name":"rea-agents","version":"6.11.0","engines":{"node":"^22.23.4 || ^24.22.1 || >=26.12.1"}}"#,
        )
        .expect("parse latest");
        assert_eq!(info.version, "6.11.0");
        assert_eq!(
            info.engines_node.as_deref(),
            Some("^22.23.4 || ^24.22.1 || >=26.12.1")
        );
        assert!(parse_npm_latest_payload(r#"{"name":"rea-agents"}"#).is_err());
        assert!(parse_npm_latest_payload("not-json").is_err());
        assert!(parse_npm_latest_payload("[]").is_err());

        assert_eq!(latest_is_newer("6.11.0", "6.10.1"), Some(true));
        assert_eq!(latest_is_newer("v6.10.1", "6.10.1"), Some(false));
        assert_eq!(latest_is_newer("6.10.0", "6.10.1"), Some(false));
        assert_eq!(latest_is_newer("invalid", "6.10.1"), None);
        assert_eq!(
            npm_latest_url("@scope/pkg"),
            "https://registry.npmjs.org/@scope%2fpkg/latest"
        );
        assert_eq!(
            npm_install_args("rea-agents"),
            vec!["install", "-g", "rea-agents@latest"]
        );
        assert_eq!(
            npm_install_args("@scope/pkg"),
            vec!["install", "-g", "@scope/pkg@latest"]
        );
    }

    #[test]
    fn builds_status_for_update_available_up_to_date_unknown_and_unsupported() {
        let resolved = |current: Option<&str>, declared: Option<&str>| ResolvedNpmMcp {
            package: "rea-agents".to_string(),
            install_dir: Some(PathBuf::from("/npm/node_modules/rea-agents")),
            current_version: current.map(str::to_string),
            declared_version: declared.map(str::to_string),
            launch_command: Some("node".to_string()),
        };
        let latest_ok = || {
            Ok(NpmLatestInfo {
                version: "6.11.0".to_string(),
                engines_node: None,
            })
        };

        let available =
            build_update_status("rea", Some(resolved(Some("6.10.1"), None)), latest_ok());
        assert!(available.supported);
        assert_eq!(available.package_name.as_deref(), Some("rea-agents"));
        assert_eq!(available.current_version.as_deref(), Some("6.10.1"));
        assert_eq!(available.latest_version.as_deref(), Some("6.11.0"));
        assert!(available.update_available);
        assert_eq!(available.status, "update_available");
        assert!(available.error.is_none());

        let up_to_date =
            build_update_status("rea", Some(resolved(Some("6.11.0"), None)), latest_ok());
        assert!(!up_to_date.update_available);
        assert_eq!(up_to_date.status, "up_to_date");

        let exact_declared =
            build_update_status("rea", Some(resolved(None, Some("6.10.1"))), latest_ok());
        // 声明精确版本时按它作为当前版本比较。
        assert_eq!(exact_declared.current_version.as_deref(), Some("6.10.1"));
        assert!(exact_declared.update_available);

        let range_declared =
            build_update_status("rea", Some(resolved(None, Some("^6.10.1"))), latest_ok());
        assert!(!range_declared.update_available);
        assert_eq!(range_declared.status, "unknown");
        assert!(range_declared.latest_version.is_some());
        assert!(range_declared.error.is_some());

        let registry_failed = build_update_status(
            "rea",
            Some(resolved(Some("6.10.1"), None)),
            Err("npm registry 返回 HTTP 404".to_string()),
        );
        assert_eq!(registry_failed.status, "unknown");
        assert_eq!(
            registry_failed.error.as_deref(),
            Some("npm registry 返回 HTTP 404")
        );

        let unsupported = build_update_status("filesystem", None, Err("ignored".to_string()));
        assert!(!unsupported.supported);
        assert_eq!(unsupported.status, "unsupported");
        assert!(unsupported.package_name.is_none());
    }

    #[test]
    fn checks_node_requirement_and_truncates_errors() {
        let requirement = "^22.23.4 || ^24.22.1 || >=26.12.1";
        assert!(node_requirement_error("rea-agents", "6.11.0", requirement, "20.19.0").is_some());
        assert!(node_requirement_error("rea-agents", "6.11.0", requirement, "24.22.1").is_none());
        assert!(node_requirement_error("rea-agents", "6.11.0", requirement, "26.12.1").is_none());

        let mut buffer = String::new();
        append_limited_output(&mut buffer, &vec![b'x'; MAX_ERROR_OUTPUT_CHARS + 100]);
        assert!(buffer.chars().count() <= MAX_ERROR_OUTPUT_CHARS + 1);
    }

    #[tokio::test]
    async fn missing_npm_program_returns_clear_error() {
        let program = if cfg!(windows) {
            "__missing_npm_for_mcp_update_test__.cmd"
        } else {
            "__missing_npm_for_mcp_update_test__"
        };
        let error = run_npm_install(OsStr::new(program), "rea-agents")
            .await
            .expect_err("missing npm program should fail");
        assert!(error.contains("无法运行 npm 更新 rea-agents"));
    }

    #[test]
    fn mcp_server_config_round_trip_keeps_detection_and_private_env() {
        let config = json!({
            "type": "stdio",
            "command": "D:\\nodejs\\node.exe",
            "args": [
                "C:\\Users\\b1497\\AppData\\Roaming\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs",
                "mcp"
            ],
            "env": {"JAVA_HOME": "D:\\DevTools\\jdk-17"}
        });
        let serialized = serde_json::to_string(&config).unwrap();
        let parsed: Value = serde_json::from_str(&serialized).unwrap();
        let source = detect_npm_mcp(&parsed).expect("detect after round trip");
        let resolved = resolve_npm_mcp(&source);
        let status = build_update_status("rea", Some(resolved), Err("offline".to_string()));
        assert_eq!(status.package_name.as_deref(), Some("rea-agents"));
        assert_eq!(parsed["env"]["JAVA_HOME"], "D:\\DevTools\\jdk-17");
        let serialized_status = serde_json::to_string(&status).unwrap();
        assert!(!serialized_status.contains("JAVA_HOME"));
    }
    #[test]
    fn bulk_classification_splits_npm_and_unsupported_servers() {
        let make_server = |id: &str, server: Value| McpServer {
            id: id.to_string(),
            name: id.to_string(),
            server,
            apps: crate::app_config::McpApps::default(),
            description: None,
            homepage: None,
            docs: None,
            tags: Vec::new(),
        };
        let servers = vec![
            (
                "rea".to_string(),
                make_server(
                    "rea",
                    json!({
                        "type": "stdio",
                        "command": "D:\\nodejs\\node.exe",
                        "args": ["C:\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs", "mcp"],
                        "env": {"JAVA_HOME": "D:\\DevTools\\jdk-17"}
                    }),
                ),
            ),
            (
                "remote".to_string(),
                make_server(
                    "remote",
                    json!({"type": "http", "url": "https://example.com/mcp"}),
                ),
            ),
        ];
        let (statuses, targets) = classify_mcp_update_targets(servers);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].0, "rea");
        assert_eq!(targets[0].1.package, "rea-agents");
        let unsupported = statuses
            .iter()
            .find(|status| status.server_id == "remote")
            .expect("unsupported remote status");
        assert!(!unsupported.supported);
        assert_eq!(unsupported.status, "unsupported");
        assert!(unsupported.package_name.is_none());
    }
}
