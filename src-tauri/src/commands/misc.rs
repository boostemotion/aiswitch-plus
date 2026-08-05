#![allow(non_snake_case)]

use crate::app_config::AppType;
use crate::init_status::{InitErrorPayload, SkillsMigrationPayload};
use crate::services::ProviderService;
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use tauri::AppHandle;
use tauri::State;
use tauri_plugin_opener::OpenerExt;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(target_os = "windows")]
const CREATE_NEW_CONSOLE: u32 = 0x00000010;

/// 打开外部链接
#[tauri::command]
pub async fn open_external(app: AppHandle, url: String) -> Result<bool, String> {
    let url = if url.starts_with("http://") || url.starts_with("https://") {
        url
    } else {
        format!("https://{url}")
    };

    app.opener()
        .open_url(&url, None::<String>)
        .map_err(|e| format!("打开链接失败: {e}"))?;

    Ok(true)
}

#[tauri::command]
pub async fn copy_text_to_clipboard(text: String) -> Result<bool, String> {
    // Use spawn_blocking to avoid blocking the async runtime
    // Clipboard access can block on some platforms and may have thread/loop constraints
    tokio::task::spawn_blocking(move || {
        let mut clipboard =
            arboard::Clipboard::new().map_err(|e| format!("访问系统剪贴板失败: {e}"))?;
        clipboard
            .set_text(text)
            .map_err(|e| format!("写入系统剪贴板失败: {e}"))?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("剪贴板任务执行失败: {e}"))?
}

const CC_SWITCH_UPSTREAM_RELEASE_API: &str =
    "https://api.github.com/repos/farion1231/cc-switch/releases/latest";
const CC_SWITCH_UPSTREAM_RELEASE_WEB_LATEST: &str =
    "https://github.com/farion1231/cc-switch/releases/latest";
const CC_SWITCH_UPSTREAM_RELEASE_URL_PREFIX: &str =
    "https://github.com/farion1231/cc-switch/releases/tag/";
const CC_SWITCH_UPSTREAM_RELEASE_TAG_PATH_PREFIX: &str = "/farion1231/cc-switch/releases/tag/";
const CC_SWITCH_TRACKED_VERSION: &str = "3.18.0";

/// The release metadata that AIswitch+ follows from its upstream project.
/// This is intentionally read-only: it cannot download or install an update.
#[derive(Clone, Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamRelease {
    tracked_version: String,
    latest_version: String,
    release_url: String,
    published_at: Option<String>,
}

fn parse_cc_switch_upstream_release(json: &serde_json::Value) -> Option<UpstreamRelease> {
    if json.get("draft")?.as_bool()? || json.get("prerelease")?.as_bool()? {
        return None;
    }

    let tag = json.get("tag_name")?.as_str()?.trim();
    let latest_version = tag.strip_prefix('v').unwrap_or(tag);
    if !strict_semver_version(latest_version) {
        return None;
    }

    let expected_release_url = format!("{CC_SWITCH_UPSTREAM_RELEASE_URL_PREFIX}{tag}");
    if json.get("html_url")?.as_str()? != expected_release_url {
        return None;
    }

    Some(UpstreamRelease {
        tracked_version: CC_SWITCH_TRACKED_VERSION.to_string(),
        latest_version: latest_version.to_string(),
        release_url: expected_release_url,
        published_at: json
            .get("published_at")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string),
    })
}

fn upstream_release_from_tag(tag: &str, published_at: Option<String>) -> Option<UpstreamRelease> {
    let latest_version = tag.strip_prefix('v').unwrap_or(tag);
    strict_semver_version(latest_version).then(|| UpstreamRelease {
        tracked_version: CC_SWITCH_TRACKED_VERSION.to_string(),
        latest_version: latest_version.to_string(),
        release_url: format!("{CC_SWITCH_UPSTREAM_RELEASE_URL_PREFIX}{tag}"),
        published_at,
    })
}

fn parse_cc_switch_upstream_release_redirect(location: &str) -> Option<UpstreamRelease> {
    let base = reqwest::Url::parse(CC_SWITCH_UPSTREAM_RELEASE_WEB_LATEST).ok()?;
    let url = match reqwest::Url::parse(location) {
        Ok(url) => url,
        Err(_) => base.join(location).ok()?,
    };
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let tag = url
        .path()
        .strip_prefix(CC_SWITCH_UPSTREAM_RELEASE_TAG_PATH_PREFIX)?;
    if tag.is_empty() || tag.contains('/') || tag.contains('%') {
        return None;
    }
    upstream_release_from_tag(tag, None)
}

/// Read the fixed upstream release feed. No updater is configured for AIswitch+.
#[tauri::command]
pub async fn check_upstream_release() -> Result<UpstreamRelease, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|error| format!("创建上游发布检查客户端失败: {error}"))?;

    let api_response = client
        .get(CC_SWITCH_UPSTREAM_RELEASE_API)
        .header("User-Agent", "AIswitch+ upstream-release-check")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await;

    if let Ok(response) = api_response {
        if response.status().is_success()
            && response.url().as_str() == CC_SWITCH_UPSTREAM_RELEASE_API
        {
            if let Ok(release) = response.json::<serde_json::Value>().await {
                if let Some(release) = parse_cc_switch_upstream_release(&release) {
                    return Ok(release);
                }
            }
        }
    }

    // Anonymous GitHub API traffic can be rate-limited. The publisher-owned
    // latest-release redirect provides the same stable tag without an API token.
    let response = client
        .get(CC_SWITCH_UPSTREAM_RELEASE_WEB_LATEST)
        .header("User-Agent", "AIswitch+ upstream-release-check")
        .send()
        .await
        .map_err(|error| format!("检查上游发布失败: {error}"))?;
    if !response.status().is_redirection()
        || response.url().as_str() != CC_SWITCH_UPSTREAM_RELEASE_WEB_LATEST
    {
        return Err("上游发布服务返回了无效响应。".to_string());
    }
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "上游发布服务未返回发布链接。".to_string())?;
    parse_cc_switch_upstream_release_redirect(location)
        .ok_or_else(|| "上游发布信息不符合预期。".to_string())
}

/// Kept for older renderers. This is not an application updater.
#[tauri::command]
pub async fn check_for_updates() -> Result<bool, String> {
    Ok(false)
}

/// 判断是否为便携版（绿色版）运行
#[tauri::command]
pub async fn is_portable_mode() -> Result<bool, String> {
    let exe_path = std::env::current_exe().map_err(|e| format!("获取可执行路径失败: {e}"))?;
    if let Some(dir) = exe_path.parent() {
        Ok(dir.join("portable.ini").is_file())
    } else {
        Ok(false)
    }
}

/// 获取应用启动阶段的初始化错误（若有）。
/// 用于前端在早期主动拉取，避免事件订阅竞态导致的提示缺失。
#[tauri::command]
pub async fn get_init_error() -> Result<Option<InitErrorPayload>, String> {
    Ok(crate::init_status::get_init_error())
}

/// 获取 JSON→SQLite 迁移结果（若有）。
/// 只返回一次 true，之后返回 false，用于前端显示一次性 Toast 通知。
#[tauri::command]
pub async fn get_migration_result() -> Result<bool, String> {
    Ok(crate::init_status::take_migration_success())
}

/// 获取 Skills 自动导入（SSOT）迁移结果（若有）。
/// 只返回一次 Some({count})，之后返回 None，用于前端显示一次性 Toast 通知。
#[tauri::command]
pub async fn get_skills_migration_result() -> Result<Option<SkillsMigrationPayload>, String> {
    Ok(crate::init_status::take_skills_migration_result())
}

#[derive(serde::Serialize)]
pub struct ToolVersion {
    name: String,
    version: Option<String>,
    latest_version: Option<String>, // 新增字段：最新版本
    error: Option<String>,
    /// 已定位到可执行文件、但 `--version` 报错退出（装了却跑不起来，如 Node 版本不达标）。
    /// 供前端区分"未安装"与"已安装·无法运行"，无需匹配 error 文案反推语义。
    installed_but_broken: bool,
    /// 工具运行环境: "windows", "wsl", "macos", "linux", "unknown"
    env_type: String,
    /// 当 env_type 为 "wsl" 时，返回该工具绑定的 WSL distro（用于按 distro 探测 shells）
    wsl_distro: Option<String>,
}

const VALID_TOOLS: [&str; 7] = [
    "claude",
    "codex",
    "antigravity",
    "grok",
    "opencode",
    "openclaw",
    "hermes",
];

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WslShellPreferenceInput {
    #[serde(default)]
    pub wsl_shell: Option<String>,
    #[serde(default)]
    pub wsl_shell_flag: Option<String>,
}

// Keep platform-specific env detection in one place to avoid repeating cfg blocks.
#[cfg(target_os = "windows")]
fn tool_env_type_and_wsl_distro(tool: &str) -> (String, Option<String>) {
    if let Some(distro) = wsl_distro_for_tool(tool) {
        ("wsl".to_string(), Some(distro))
    } else {
        ("windows".to_string(), None)
    }
}

#[cfg(target_os = "macos")]
fn tool_env_type_and_wsl_distro(_tool: &str) -> (String, Option<String>) {
    ("macos".to_string(), None)
}

#[cfg(target_os = "linux")]
fn tool_env_type_and_wsl_distro(_tool: &str) -> (String, Option<String>) {
    ("linux".to_string(), None)
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn tool_env_type_and_wsl_distro(_tool: &str) -> (String, Option<String>) {
    ("unknown".to_string(), None)
}

#[tauri::command]
pub async fn get_tool_versions(
    tools: Option<Vec<String>>,
    wsl_shell_by_tool: Option<HashMap<String, WslShellPreferenceInput>>,
) -> Result<Vec<ToolVersion>, String> {
    let requested: Vec<&str> = if let Some(tools) = tools.as_ref() {
        let set: std::collections::HashSet<&str> = tools.iter().map(|s| s.as_str()).collect();
        VALID_TOOLS
            .iter()
            .copied()
            .filter(|t| set.contains(t))
            .collect()
    } else {
        VALID_TOOLS.to_vec()
    };
    let mut results = Vec::new();

    for tool in requested {
        let pref = wsl_shell_by_tool.as_ref().and_then(|m| m.get(tool));
        let tool_wsl_shell = pref.and_then(|p| p.wsl_shell.as_deref());
        let tool_wsl_shell_flag = pref.and_then(|p| p.wsl_shell_flag.as_deref());

        results.push(get_single_tool_version_impl(tool, tool_wsl_shell, tool_wsl_shell_flag).await);
    }

    Ok(results)
}

fn preflight_requested_tools(
    requested: &[&str],
    action: ToolLifecycleAction,
) -> Result<Vec<ToolLifecycleSafetyPlan>, String> {
    let plans: Vec<_> = requested
        .iter()
        .map(|tool| preflight_tool_lifecycle(tool, action))
        .collect();
    if let Some(blocked) = plans.iter().find(|plan| !plan.report.allows_execution) {
        return Err(lifecycle_safety_error(&blocked.report));
    }
    Ok(plans)
}

/// Read-only lifecycle safety check. The runtime command repeats this check immediately
/// before process launch, so a renderer result can never authorize a stale path state.
#[tauri::command]
pub async fn preflight_tool_lifecycle_action(
    tools: Vec<String>,
    action: String,
    _wsl_shell_by_tool: Option<HashMap<String, WslShellPreferenceInput>>,
) -> Result<Vec<ToolLifecycleSafetyReport>, String> {
    let action = ToolLifecycleAction::from_str(&action)?;
    let requested = normalize_requested_tools(&tools);
    if requested.is_empty() {
        return Err("No supported tools selected".to_string());
    }

    tokio::task::spawn_blocking(move || {
        Ok(requested
            .into_iter()
            .map(|tool| preflight_tool_lifecycle(tool, action).report)
            .collect())
    })
    .await
    .map_err(|e| format!("tool lifecycle preflight task join error: {e}"))?
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrokHomeStatus {
    pub managed: bool,
    pub needs_migration: bool,
    pub target_dir: String,
}

#[tauri::command]
pub fn get_grok_home_status() -> Result<GrokHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::grok_config::managed_grok_home_dir();
        let needs_migration = crate::grok_config::managed_grok_home_requires_migration()?;
        let managed = !needs_migration
            && crate::grok_config::is_managed_grok_junction(
                &crate::config::get_home_dir().join(".grok"),
            )?;
        return Ok(GrokHomeStatus {
            managed,
            needs_migration,
            target_dir: target.display().to_string(),
        });
    }

    #[cfg(not(target_os = "windows"))]
    Ok(GrokHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
    })
}

#[tauri::command]
pub fn prepare_grok_home(target_dir: String, confirm_migration: bool) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("grok_home_invalid_target".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        return crate::grok_config::prepare_managed_grok_home(Some(&target), confirm_migration)
            .map(|path| path.display().to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("grok_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub fn get_codex_home_status() -> Result<GrokHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::codex_home::managed_codex_home_dir();
        let needs_migration = crate::codex_home::managed_codex_home_requires_migration()?;
        let managed = !needs_migration
            && crate::codex_home::is_managed_codex_junction(
                &crate::config::get_home_dir().join(".codex"),
            )?;
        return Ok(GrokHomeStatus {
            managed,
            needs_migration,
            target_dir: target.display().to_string(),
        });
    }

    #[cfg(not(target_os = "windows"))]
    Ok(GrokHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
    })
}

#[tauri::command]
pub fn prepare_codex_home(target_dir: String, confirm_migration: bool) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("codex_home_invalid_target".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        return crate::codex_home::prepare_managed_codex_home(Some(&target), confirm_migration)
            .map(|path| path.display().to_string());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("codex_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub fn get_opencode_home_status() -> Result<GrokHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::opencode_config::managed_opencode_home_dir();
        return Ok(GrokHomeStatus {
            managed: !crate::opencode_config::managed_opencode_home_requires_migration()?,
            needs_migration: crate::opencode_config::managed_opencode_home_requires_migration()?,
            target_dir: target.display().to_string(),
        });
    }
    #[cfg(not(target_os = "windows"))]
    Ok(GrokHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
    })
}

#[tauri::command]
pub fn prepare_opencode_home(
    target_dir: String,
    confirm_migration: bool,
) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("opencode_home_invalid_target".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        return crate::opencode_config::prepare_managed_opencode_home(&target, confirm_migration)
            .map(|path| path.display().to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("opencode_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub fn get_agy_home_status() -> Result<GrokHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::agy_home::managed_agy_home_dir();
        let needs_migration = crate::agy_home::managed_agy_home_requires_migration()?;
        let managed = !needs_migration
            && crate::agy_home::is_managed_agy_junction(
                &crate::config::get_home_dir()
                    .join("AppData")
                    .join("Local")
                    .join("agy"),
            )?;
        return Ok(GrokHomeStatus {
            managed,
            needs_migration,
            target_dir: target.display().to_string(),
        });
    }
    #[cfg(not(target_os = "windows"))]
    Ok(GrokHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
    })
}

#[tauri::command]
pub fn prepare_agy_home(target_dir: String, confirm_migration: bool) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("agy_home_invalid_target".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        return crate::agy_home::prepare_managed_agy_home(Some(&target), confirm_migration)
            .map(|path| path.display().to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("agy_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub async fn run_tool_lifecycle_action(
    tools: Vec<String>,
    action: String,
    wsl_shell_by_tool: Option<HashMap<String, WslShellPreferenceInput>>,
    confirm_grok_migration: Option<bool>,
) -> Result<ToolLifecycleExecutionResult, String> {
    let action = ToolLifecycleAction::from_str(&action)?;
    let requested = normalize_requested_tools(&tools);
    if requested.is_empty() {
        return Err("No supported tools selected".to_string());
    }

    let label = match action {
        ToolLifecycleAction::Install => "tool_install",
        ToolLifecycleAction::Update => "tool_update",
    };

    // Build, safety inspection, process launch, and any retained package-Junction
    // restoration share one blocking task. A protected configuration link only
    // permits an anchored package-manager update, never a tool-owned self-updater.
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        let managed_grok_home = if requested.contains(&"grok") {
            Some(crate::grok_config::prepare_managed_grok_home(
                None,
                confirm_grok_migration.unwrap_or(false),
            )?)
        } else {
            None
        };
        #[cfg(not(target_os = "windows"))]
        let managed_grok_home: Option<PathBuf> = None;

        let plans = preflight_requested_tools(&requested, action)?;
        let overrides = plans
            .iter()
            .filter_map(|plan| {
                plan.command_override
                    .as_ref()
                    .map(|command| (plan.report.tool.as_str(), command.clone()))
            })
            .collect::<HashMap<_, _>>();
        let command_line = build_tool_lifecycle_command(
            &requested,
            action,
            wsl_shell_by_tool.as_ref(),
            Some(&overrides),
        )?;

        // The first safety decision may be seconds old after installation discovery
        // and command planning. Refuse to launch if a protected entry changed in
        // that interval, then recheck after the process regardless of its outcome.
        verify_protected_link_snapshots(&plans, false)?;
        #[cfg(target_os = "windows")]
        verify_package_junction_restore_guards(&plans)?;
        let run_result =
            run_tool_lifecycle_silently(&command_line, label, managed_grok_home.as_deref());
        verify_protected_link_snapshots(&plans, true)?;

        // npm can replace the retained package Junction before a later lifecycle
        // step exits unsuccessfully. Restore the verified filesystem invariant first,
        // then preserve the original process failure for the caller.
        #[cfg(target_os = "windows")]
        let restored_package_junctions = plans
            .iter()
            .filter_map(|plan| plan.package_junction_restore.as_ref())
            .map(|restore| {
                restore_package_junction(restore).map_err(|error| {
                    log::error!(
                        "Codex package Junction restoration failed for {}: {error}",
                        restore.package_entry.display()
                    );
                    format!(
                        "tool_lifecycle_safety:package_junction_restore_failed:{}:{}",
                        restore.tool,
                        restore.package_entry.display()
                    )
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        #[cfg(not(target_os = "windows"))]
        let restored_package_junctions = Vec::new();

        // The package transaction must not affect the independent configuration
        // Junction. Recheck all post-execution invariants once more before reporting.
        verify_protected_link_snapshots(&plans, true)?;
        #[cfg(target_os = "windows")]
        verify_restored_package_junctions(&plans)?;
        run_result?;
        #[cfg(target_os = "windows")]
        if let Some(home) = managed_grok_home.as_deref() {
            verify_managed_grok_installation(home)?;
        }

        Ok(ToolLifecycleExecutionResult {
            protected_links_verified: plans
                .iter()
                .filter(|plan| plan.report.config_is_link)
                .map(|plan| plan.report.clone())
                .collect(),
            restored_package_junctions,
        })
    })
    .await
    .map_err(|e| format!("tool lifecycle task join error: {e}"))?
}

/// 静默执行工具安装/更新脚本：直接捕获子进程输出并阻塞到命令真正结束，
/// 不再弹出可见终端窗口（与 `launch_terminal_running` 的"开窗即返回"形成对比，
/// 后者仍保留给 provider 切换等需要交互式终端的场景）。
/// 失败时只返回稳定的退出状态，避免将安装器输出中的路径、环境或凭据片段显示到前端。
#[cfg(not(target_os = "windows"))]
fn run_tool_lifecycle_silently(
    command_line: &str,
    _label: &str,
    _managed_grok_home: Option<&Path>,
) -> Result<(), String> {
    use std::process::Command;
    // command_line 是 bash 风格脚本（含 `set -e` 与多行命令）；强制用 bash 执行，
    // 避免用户默认 shell 为 fish/zsh 时 `set -e` 等语义不一致。
    let output = Command::new("bash")
        .arg("-c")
        .arg(command_line)
        .output()
        .map_err(|_| "tool_lifecycle_failed:launch".to_string())?;
    finish_lifecycle_output(&output)
}

#[cfg(target_os = "windows")]
fn windows_system_directory() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }

    let mut buffer = vec![0_u16; 260];
    loop {
        // SAFETY: `buffer` is writable for exactly `buffer.len()` UTF-16 units and
        // remains alive for the duration of the Windows API call.
        let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) };
        if length == 0 {
            return None;
        }
        let length = length as usize;
        if length < buffer.len() {
            buffer.truncate(length);
            return Some(PathBuf::from(std::ffi::OsString::from_wide(&buffer)));
        }
        buffer.resize(length.saturating_add(1), 0);
    }
}

#[cfg(target_os = "windows")]
fn windows_system_executable(relative_path: &[&str]) -> Option<PathBuf> {
    let mut executable = windows_system_directory()?;
    for component in relative_path {
        executable.push(component);
    }
    executable.is_file().then_some(executable)
}

#[cfg(target_os = "windows")]
fn windows_cmd_path() -> Result<PathBuf, String> {
    windows_system_executable(&["cmd.exe"])
        .ok_or_else(|| "tool_lifecycle_failed:launch".to_string())
}

#[cfg(target_os = "windows")]
fn windows_powershell_path() -> Option<PathBuf> {
    windows_system_executable(&["WindowsPowerShell", "v1.0", "powershell.exe"])
}

#[cfg(target_os = "windows")]
fn verify_managed_grok_installation(home: &Path) -> Result<(), String> {
    use std::process::Command;

    let executable = home.join("bin").join("grok.exe");
    let output = Command::new(executable)
        .arg("--version")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|_| "tool_lifecycle_failed:verification".to_string())?;
    output
        .status
        .success()
        .then_some(())
        .ok_or_else(|| "tool_lifecycle_failed:verification".to_string())
}

/// Windows 静默执行：命令直接作为 `cmd.exe /D /C` 参数传入，避免在共享临时目录
/// 创建、再按路径执行可被替换的批处理文件。`/D` 禁用 AutoRun，避免环境脚本注入。
#[cfg(target_os = "windows")]
fn run_tool_lifecycle_silently(
    command_line: &str,
    _label: &str,
    managed_grok_home: Option<&Path>,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    // cmd.exe /C accepts one command string rather than a batch file. Join the
    // generated command lines explicitly so only the first line is not discarded.
    let command_line = command_line.replace("\r\n", " & ").replace('\n', " & ");

    // The existing Windows command builders use `%%%%` for literal percent signs
    // in paths because `call` performs a second expansion. Direct cmd execution
    // cannot safely preserve those paths without a batch file, so fail closed.
    if command_line.contains("%%%%") {
        return Err("tool_lifecycle_failed:prepare".to_string());
    }

    // cmd.exe limits its command string to 8,191 characters. Refuse a command that
    // could be truncated instead of silently running only a prefix of the batch.
    if command_line.encode_utf16().count() > 7_500 {
        return Err("tool_lifecycle_failed:prepare".to_string());
    }

    let mut command = Command::new(windows_cmd_path()?);
    command
        .arg("/D")
        .arg("/S")
        .arg("/C")
        // Command::arg applies C-runtime quoting which cmd.exe does not interpret
        // as a normal argv consumer. Wrap the complete script ourselves and keep
        // its already-quoted paths verbatim inside that one cmd command string.
        .raw_arg(format!("\"{command_line}\""))
        .creation_flags(CREATE_NO_WINDOW);
    if let Some(home) = managed_grok_home {
        command.env("GROK_HOME", home);
    }
    let output = command
        .output()
        .map_err(|_| "tool_lifecycle_failed:launch".to_string())?;

    finish_lifecycle_output(&output)
}

/// Convert a child-process exit status into a stable public error. Installer output
/// can include profile paths, registries, environment values, or credentials, so it
/// is deliberately not returned through the IPC/toast boundary.
fn finish_lifecycle_output(output: &std::process::Output) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }

    let exit_code = output
        .status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "terminated".to_string());
    Err(format!("tool_lifecycle_failed:{exit_code}"))
}

/// A user-displayable version-probe error that does not echo tool-controlled output.
fn version_check_failure(exit_code: Option<i32>) -> String {
    let status = exit_code
        .map(|code| code.to_string())
        .unwrap_or_else(|| "terminated".to_string());
    format!("Version check failed (exit code: {status})")
}

fn decode_command_output(bytes: &[u8]) -> String {
    #[cfg(target_os = "windows")]
    {
        decode_windows_command_output(bytes)
    }

    #[cfg(not(target_os = "windows"))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(target_os = "windows")]
fn decode_windows_command_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }

    use windows_sys::Win32::Globalization::{GetACP, GetOEMCP, MultiByteToWideChar};

    fn decode_codepage(bytes: &[u8], codepage: u32) -> Option<String> {
        if codepage == 0 {
            return None;
        }

        let input_len = i32::try_from(bytes.len()).ok()?;
        unsafe {
            let wide_len = MultiByteToWideChar(
                codepage,
                0,
                bytes.as_ptr(),
                input_len,
                std::ptr::null_mut(),
                0,
            );
            if wide_len <= 0 {
                return None;
            }

            let mut wide = vec![0u16; wide_len as usize];
            let written = MultiByteToWideChar(
                codepage,
                0,
                bytes.as_ptr(),
                input_len,
                wide.as_mut_ptr(),
                wide_len,
            );
            if written <= 0 {
                return None;
            }

            Some(String::from_utf16_lossy(&wide[..written as usize]))
        }
    }

    let oem_cp = unsafe { GetOEMCP() };
    if let Some(decoded) = decode_codepage(bytes, oem_cp) {
        return decoded;
    }

    let ansi_cp = unsafe { GetACP() };
    if ansi_cp != oem_cp {
        if let Some(decoded) = decode_codepage(bytes, ansi_cp) {
            return decoded;
        }
    }

    String::from_utf8_lossy(bytes).into_owned()
}

fn normalize_requested_tools(tools: &[String]) -> Vec<&'static str> {
    let set: std::collections::HashSet<&str> = tools.iter().map(|s| s.as_str()).collect();
    VALID_TOOLS
        .iter()
        .copied()
        .filter(|tool| set.contains(tool))
        .collect()
}

#[derive(Debug, Clone, Copy)]
enum ToolLifecycleAction {
    Install,
    Update,
}

impl FromStr for ToolLifecycleAction {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "install" => Ok(Self::Install),
            "update" => Ok(Self::Update),
            _ => Err(format!("Unsupported tool action: {value}")),
        }
    }
}

/// Read-only decision returned before a tool lifecycle process is allowed to run.
/// `reason` is a stable UI translation key suffix, not installer output.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolLifecycleSafetyReport {
    tool: String,
    allows_execution: bool,
    reason: String,
    config_path: String,
    config_is_link: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ConfigLinkEntryIdentity {
    #[cfg(target_os = "windows")]
    Windows {
        volume_serial_number: u32,
        file_index: u64,
    },
    #[cfg(unix)]
    Unix { dev: u64, ino: u64 },
    #[cfg(not(any(target_os = "windows", unix)))]
    Unsupported,
}

fn config_link_entry_identity(
    path: &Path,
    _metadata: &fs::Metadata,
) -> Result<ConfigLinkEntryIdentity, String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::io::{AsRawHandle, FromRawHandle, RawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
            FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };

        const FILE_READ_ATTRIBUTES: u32 = 0x0080;
        let invalid_handle = -1isize as RawHandle;

        let wide_path: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        // SAFETY: `wide_path` is NUL-terminated and remains alive for the call;
        // all optional security/template pointers are null as permitted by CreateFileW.
        let handle = unsafe {
            CreateFileW(
                wide_path.as_ptr(),
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == invalid_handle {
            return Err("inspect_failed:unable to open directory link identity".to_string());
        }

        // SAFETY: `handle` is a valid, uniquely owned CreateFileW handle after
        // the INVALID_HANDLE_VALUE check; transferring it to File closes it once.
        let file = unsafe { fs::File::from_raw_handle(handle) };
        // SAFETY: BY_HANDLE_FILE_INFORMATION is a plain Win32 output structure
        // whose all-zero state is valid before GetFileInformationByHandle fills it.
        let mut information: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        // SAFETY: `file` owns a live handle and `information` is a valid writable
        // output buffer for the duration of this synchronous Win32 call.
        let success = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) };
        if success == 0 {
            return Err("inspect_failed:unable to read directory link identity".to_string());
        }

        return Ok(ConfigLinkEntryIdentity::Windows {
            volume_serial_number: information.dwVolumeSerialNumber,
            file_index: ((information.nFileIndexHigh as u64) << 32)
                | information.nFileIndexLow as u64,
        });
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(ConfigLinkEntryIdentity::Unix {
            dev: _metadata.dev(),
            ino: _metadata.ino(),
        })
    }

    #[cfg(not(any(target_os = "windows", unix)))]
    {
        let _ = (path, metadata);
        Ok(ConfigLinkEntryIdentity::Unsupported)
    }
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone)]
enum PackageOwnershipProbe {
    Volta {
        tool: String,
        bin_path: String,
        expected_package: String,
        manager: PathBuf,
        package_root: PathBuf,
        protected_target: Option<PathBuf>,
    },
    Pnpm {
        bin_path: String,
        expected_package: String,
        manager: PathBuf,
        package_root: PathBuf,
        protected_target: Option<PathBuf>,
    },
    Npm {
        bin_path: String,
        expected_package: String,
        manager: PathBuf,
        global_root: PathBuf,
        package_root: PathBuf,
        protected_target: Option<PathBuf>,
    },
}

#[derive(Debug, Clone)]
struct ConfigLinkSnapshot {
    entry_path: PathBuf,
    entry_identity: ConfigLinkEntryIdentity,
    entry_is_link: bool,
    resolved_target: PathBuf,
    resolved_target_identity: ConfigLinkEntryIdentity,
    resolved_file_sha256: Option<[u8; 32]>,
    verify_after_execution: bool,
    #[cfg(target_os = "windows")]
    ownership_probe: Option<PackageOwnershipProbe>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct PackageJunctionRestoreReport {
    tool: String,
    package_entry: String,
    target: String,
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone)]
struct PackageJunctionRestorePlan {
    tool: String,
    package_entry: PathBuf,
    target: PathBuf,
    expected_package: String,
    package_entry_parent_snapshot: ConfigLinkSnapshot,
    target_parent_snapshot: ConfigLinkSnapshot,
    target_snapshot: ConfigLinkSnapshot,
}

/// Returned only after a lifecycle command exits successfully and each protected
/// link still has the same directory entry and resolved target. Package Junction
/// restoration is reported separately from protected configuration-link checks.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ToolLifecycleExecutionResult {
    protected_links_verified: Vec<ToolLifecycleSafetyReport>,
    restored_package_junctions: Vec<PackageJunctionRestoreReport>,
}

#[derive(Debug, Clone)]
struct ToolLifecycleSafetyPlan {
    report: ToolLifecycleSafetyReport,
    /// A package-manager-only command used instead of an opaque self-updater.
    command_override: Option<String>,
    /// Every retained lifecycle entry must preserve its identity and type at the
    /// configured execution boundaries. This includes initially normal config roots,
    /// linked roots, and pre-launch-only package-manager ownership evidence.
    link_snapshots: Vec<ConfigLinkSnapshot>,
    /// Configuration roots that were absent during planning must still be absent
    /// immediately before launch. After execution they may exist only as normal
    /// directories, because installers legitimately create a missing config root.
    absent_config_paths: Vec<PathBuf>,
    /// A normal `agy` root is checked again at the process boundary so it cannot
    /// be swapped for a link after preflight but before the installer runs.
    agy_install_root: Option<PathBuf>,
    #[cfg(target_os = "windows")]
    package_junction_restore: Option<PackageJunctionRestorePlan>,
}

fn tool_config_dir(tool: &str) -> Result<PathBuf, String> {
    match tool {
        "claude" => Ok(crate::config::get_claude_config_dir()),
        "codex" => Ok(crate::codex_config::get_codex_config_dir()),
        "grok" => Ok(crate::grok_config::get_grok_config_dir()),
        "opencode" => Ok(crate::opencode_config::get_opencode_dir()),
        "openclaw" => Ok(crate::openclaw_config::get_openclaw_dir()),
        "hermes" => Ok(crate::hermes_config::get_hermes_dir()),
        _ => Err(format!("Unsupported tool action target: {tool}")),
    }
}

fn supports_managed_lifecycle(_tool: &str) -> bool {
    true
}

/// `agy` is installed only by its publisher-hosted installer, not by a verified
/// package manager. The CLI documents background self-updates, but no stable
/// foreground update command that this application can safely invoke.
fn supports_foreground_update(tool: &str) -> bool {
    tool != "antigravity"
}

fn agy_binary_install_root() -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        dirs::data_local_dir()
            .map(|path| path.join("agy").join("bin"))
            .ok_or_else(|| "agy_install_root_unverifiable".to_string())
    }

    #[cfg(not(target_os = "windows"))]
    {
        dirs::home_dir()
            .map(|path| path.join(".local").join("bin"))
            .ok_or_else(|| "agy_install_root_unverifiable".to_string())
    }
}

fn lifecycle_file_sha256(path: &Path) -> Result<[u8; 32], String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    let mut file = fs::File::open(path).map_err(|error| format!("inspect_failed:{error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("inspect_failed:{error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().into())
}

fn lifecycle_metadata_is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;

        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        return metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    }

    #[cfg(not(target_os = "windows"))]
    {
        metadata.file_type().is_symlink()
    }
}

/// Snapshot any existing lifecycle path without creating or repairing it. Both the
/// entry identity and its resolved target are retained so a directory, file, symlink,
/// or Junction replacement is visible at the process launch boundary. Files also
/// retain a content digest because an in-place script overwrite preserves file identity.
fn snapshot_lifecycle_path(path: &Path) -> Result<Option<ConfigLinkSnapshot>, String> {
    let entry = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("inspect_failed:{error}")),
    };
    let resolved = fs::metadata(path).map_err(|error| format!("invalid_link:{error}"))?;
    let resolved_target =
        fs::canonicalize(path).map_err(|error| format!("invalid_link:{error}"))?;
    let resolved_target_identity = config_link_entry_identity(&resolved_target, &resolved)?;
    let resolved_file_sha256 = resolved
        .is_file()
        .then(|| lifecycle_file_sha256(&resolved_target))
        .transpose()?;
    Ok(Some(ConfigLinkSnapshot {
        entry_path: path.to_path_buf(),
        entry_identity: config_link_entry_identity(path, &entry)?,
        entry_is_link: lifecycle_metadata_is_link(&entry),
        resolved_target,
        resolved_target_identity,
        resolved_file_sha256,
        verify_after_execution: true,
        #[cfg(target_os = "windows")]
        ownership_probe: None,
    }))
}

/// Inspect an existing configuration root without creating or repairing it.
/// Normal directories are retained too so a Junction swap after preflight is visible.
fn snapshot_config_path(path: &Path) -> Result<Option<ConfigLinkSnapshot>, String> {
    let Some(snapshot) = snapshot_lifecycle_path(path)? else {
        return Ok(None);
    };
    if !fs::metadata(path)
        .map_err(|error| format!("invalid_link:{error}"))?
        .is_dir()
    {
        return Err("invalid_entry".to_string());
    }
    Ok(Some(snapshot))
}

/// Return only existing linked roots for callers that intentionally ignore normal paths.
fn snapshot_config_link(path: &Path) -> Result<Option<ConfigLinkSnapshot>, String> {
    Ok(snapshot_config_path(path)?.filter(|snapshot| snapshot.entry_is_link))
}

/// Retain every component of a missing config path. Initially absent components
/// must remain absent until launch, while existing ancestors must preserve their
/// identity and must not already redirect through a symlink or Junction.
fn snapshot_missing_config_path_guards(
    path: &Path,
) -> Result<(Vec<ConfigLinkSnapshot>, Vec<PathBuf>), String> {
    let mut existing_ancestors = Vec::new();
    let mut absent_components = Vec::new();
    for ancestor in path.ancestors() {
        match snapshot_config_path(ancestor)? {
            Some(snapshot) => existing_ancestors.push(snapshot),
            None => absent_components.push(ancestor.to_path_buf()),
        }
    }
    Ok((existing_ancestors, absent_components))
}

fn package_manager_update_command_for_installation(
    tool: &str,
    installs: &[ToolInstallation],
) -> Option<String> {
    let inst = default_install(installs)?;

    #[cfg(target_os = "windows")]
    {
        protected_link_package_manager_command(tool, &inst.path, None)
    }
    #[cfg(not(target_os = "windows"))]
    {
        protected_posix_package_manager_command(tool, &inst.path)
    }
}

struct ProtectedLinkUpdatePlan {
    command: String,
    reason: &'static str,
    snapshots: Vec<ConfigLinkSnapshot>,
    #[cfg(target_os = "windows")]
    package_junction_restore: Option<PackageJunctionRestorePlan>,
}

/// Build a source-aware update plan for an already-discovered installation.
/// The plan retains the exact executable and package-manager ownership evidence
/// used to authorize the command so launch-boundary verification cannot observe
/// an unrelated second probe.
fn protected_link_update_plan(
    tool: &str,
    installs: &[ToolInstallation],
    resolved_target: &Path,
) -> Option<ProtectedLinkUpdatePlan> {
    #[cfg(target_os = "windows")]
    {
        if tool == "grok" {
            let inst = default_install(installs)?;
            if is_grok_native_install(&inst.path, inst.real.to_string_lossy().as_ref()) {
                let command = anchored_official_update_command(tool, &inst.path)?;
                let mut executable_snapshot = snapshot_lifecycle_path(&inst.real).ok()??;
                executable_snapshot.verify_after_execution = false;
                return Some(ProtectedLinkUpdatePlan {
                    command,
                    reason: "linked_config_verified_cli_update",
                    snapshots: vec![executable_snapshot],
                    package_junction_restore: None,
                });
            }
        }

        if tool == "codex" {
            let standalone_installs = installs
                .iter()
                .filter(|installation| {
                    codex_standalone_home_from_real(&installation.real).is_some()
                })
                .collect::<Vec<_>>();
            if let Some(plan) = standalone_installs.into_iter().find_map(|installation| {
                let command = codex_standalone_update_command_for_installation(
                    installation,
                    Some(resolved_target),
                )?;
                let mut executable_snapshot =
                    snapshot_lifecycle_path(&installation.real).ok()??;
                verify_config_link_snapshot(&executable_snapshot).ok()?;
                executable_snapshot.verify_after_execution = false;
                Some(ProtectedLinkUpdatePlan {
                    command,
                    reason: "linked_config_verified_cli_update",
                    snapshots: vec![executable_snapshot],
                    package_junction_restore: None,
                })
            }) {
                return Some(plan);
            }
        }

        let inst = default_install(installs)?;
        let package_plan =
            protected_link_package_manager_plan(tool, &inst.path, Some(resolved_target))?;
        Some(ProtectedLinkUpdatePlan {
            command: package_plan.command,
            reason: "linked_config_package_manager_only",
            snapshots: package_plan.snapshots,
            package_junction_restore: package_plan.package_junction_restore,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = resolved_target;
        let inst = default_install(installs)?;
        protected_posix_package_manager_command(tool, &inst.path).map(|command| {
            ProtectedLinkUpdatePlan {
                command,
                reason: "linked_config_package_manager_only",
                snapshots: Vec::new(),
            }
        })
    }
}

fn protected_link_update_command(
    tool: &str,
    installs: &[ToolInstallation],
    resolved_target: &Path,
) -> Option<(String, &'static str)> {
    protected_link_update_plan(tool, installs, resolved_target)
        .map(|plan| (plan.command, plan.reason))
}

fn preflight_tool_lifecycle(tool: &str, action: ToolLifecycleAction) -> ToolLifecycleSafetyPlan {
    if tool == "antigravity" {
        return preflight_agy_lifecycle(action);
    }

    let config_path = match tool_config_dir(tool) {
        Ok(path) => path,
        Err(_) => {
            return ToolLifecycleSafetyPlan {
                report: ToolLifecycleSafetyReport {
                    tool: tool.to_string(),
                    allows_execution: false,
                    reason: "unsupported_tool".to_string(),
                    config_path: String::new(),
                    config_is_link: false,
                },
                command_override: None,
                link_snapshots: Vec::new(),
                absent_config_paths: Vec::new(),
                agy_install_root: None,
                #[cfg(target_os = "windows")]
                package_junction_restore: None,
            }
        }
    };

    #[cfg(target_os = "windows")]
    if tool == "grok" {
        match crate::grok_config::managed_grok_home_requires_migration() {
            Ok(true) => {
                return ToolLifecycleSafetyPlan {
                    report: ToolLifecycleSafetyReport {
                        tool: tool.to_string(),
                        allows_execution: false,
                        reason: "grok_migration_required".to_string(),
                        config_path: config_path.display().to_string(),
                        config_is_link: false,
                    },
                    command_override: None,
                    link_snapshots: Vec::new(),
                    absent_config_paths: Vec::new(),
                    agy_install_root: None,
                    package_junction_restore: None,
                };
            }
            Ok(false) => {}
            Err(error) => {
                log::warn!("Managed Grok home preflight failed: {error}");
                return ToolLifecycleSafetyPlan {
                    report: ToolLifecycleSafetyReport {
                        tool: tool.to_string(),
                        allows_execution: false,
                        reason: "grok_managed_home_conflict".to_string(),
                        config_path: config_path.display().to_string(),
                        config_is_link: true,
                    },
                    command_override: None,
                    link_snapshots: Vec::new(),
                    absent_config_paths: Vec::new(),
                    agy_install_root: None,
                    package_junction_restore: None,
                };
            }
        }
    }

    #[cfg(target_os = "windows")]
    if tool == "codex" {
        match crate::codex_home::managed_codex_home_requires_migration() {
            Ok(true) => {
                return ToolLifecycleSafetyPlan {
                    report: ToolLifecycleSafetyReport {
                        tool: tool.to_string(),
                        allows_execution: false,
                        reason: "codex_migration_required".to_string(),
                        config_path: config_path.display().to_string(),
                        config_is_link: false,
                    },
                    command_override: None,
                    link_snapshots: Vec::new(),
                    absent_config_paths: Vec::new(),
                    agy_install_root: None,
                    package_junction_restore: None,
                };
            }
            Ok(false) => {}
            Err(error) => {
                log::warn!("Managed Codex home preflight failed: {error}");
                return ToolLifecycleSafetyPlan {
                    report: ToolLifecycleSafetyReport {
                        tool: tool.to_string(),
                        allows_execution: false,
                        reason: "codex_managed_home_conflict".to_string(),
                        config_path: config_path.display().to_string(),
                        config_is_link: true,
                    },
                    command_override: None,
                    link_snapshots: Vec::new(),
                    absent_config_paths: Vec::new(),
                    agy_install_root: None,
                    package_junction_restore: None,
                };
            }
        }
    }

    let snapshot = match snapshot_config_path(&config_path) {
        Ok(snapshot) => snapshot,
        Err(reason) => {
            let reason = reason
                .split(':')
                .next()
                .unwrap_or("inspect_failed")
                .to_string();
            return ToolLifecycleSafetyPlan {
                report: ToolLifecycleSafetyReport {
                    tool: tool.to_string(),
                    allows_execution: false,
                    reason,
                    config_path: config_path.display().to_string(),
                    config_is_link: true,
                },
                command_override: None,
                link_snapshots: Vec::new(),
                absent_config_paths: Vec::new(),
                agy_install_root: None,
                #[cfg(target_os = "windows")]
                package_junction_restore: None,
            };
        }
    };

    let Some(config_snapshot) = snapshot else {
        let (link_snapshots, absent_config_paths) =
            match snapshot_missing_config_path_guards(&config_path) {
                Ok(guards) => guards,
                Err(reason) => {
                    return ToolLifecycleSafetyPlan {
                        report: ToolLifecycleSafetyReport {
                            tool: tool.to_string(),
                            allows_execution: false,
                            reason: reason
                                .split(':')
                                .next()
                                .unwrap_or("inspect_failed")
                                .to_string(),
                            config_path: config_path.display().to_string(),
                            config_is_link: true,
                        },
                        command_override: None,
                        link_snapshots: Vec::new(),
                        absent_config_paths: Vec::new(),
                        agy_install_root: None,
                        #[cfg(target_os = "windows")]
                        package_junction_restore: None,
                    };
                }
            };
        let linked_ancestor = link_snapshots.iter().any(|snapshot| snapshot.entry_is_link);
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: !linked_ancestor,
                reason: if linked_ancestor {
                    if matches!(action, ToolLifecycleAction::Update) {
                        "linked_config_no_safe_update_path"
                    } else {
                        "linked_config_install_blocked"
                    }
                } else {
                    "normal_directory"
                }
                .to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: linked_ancestor,
            },
            command_override: None,
            link_snapshots,
            absent_config_paths,
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
    };

    if !config_snapshot.entry_is_link {
        #[cfg(target_os = "windows")]
        let package_plan = if tool == "codex" && matches!(action, ToolLifecycleAction::Update) {
            let installs = enumerate_tool_installations(tool);
            default_install(&installs)
                .and_then(|install| protected_link_package_manager_plan(tool, &install.path, None))
                .filter(|plan| plan.package_junction_restore.is_some())
        } else {
            None
        };
        #[cfg(target_os = "windows")]
        let (command_override, package_snapshots, package_junction_restore) = match package_plan {
            Some(plan) => (
                Some(plan.command),
                plan.snapshots,
                plan.package_junction_restore,
            ),
            None => (None, Vec::new(), None),
        };
        #[cfg(target_os = "windows")]
        let mut link_snapshots = vec![config_snapshot];
        #[cfg(target_os = "windows")]
        link_snapshots.extend(package_snapshots);

        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: true,
                reason: "normal_directory".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: false,
            },
            #[cfg(target_os = "windows")]
            command_override,
            #[cfg(not(target_os = "windows"))]
            command_override: None,
            #[cfg(target_os = "windows")]
            link_snapshots,
            #[cfg(not(target_os = "windows"))]
            link_snapshots: vec![config_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore,
        };
    }

    let link_snapshot = config_snapshot;
    #[cfg(target_os = "windows")]
    if tool == "claude"
        && is_managed_claude_junction(&crate::config::get_home_dir().join(".claude"))
    {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: true,
                reason: "managed_claude_home".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: vec![link_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            package_junction_restore: None,
        };
    }
    #[cfg(target_os = "windows")]
    if tool == "codex"
        && crate::codex_home::is_managed_codex_junction(
            &crate::config::get_home_dir().join(".codex"),
        )
        .unwrap_or(false)
    {
        let installs = enumerate_tool_installations(tool);
        let package_plan =
            protected_link_update_plan(tool, &installs, &link_snapshot.resolved_target);
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: true,
                reason: "managed_codex_home".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: package_plan.as_ref().map(|plan| plan.command.clone()),
            link_snapshots: package_plan
                .as_ref()
                .map(|plan| {
                    let mut snapshots = vec![link_snapshot.clone()];
                    snapshots.extend(plan.snapshots.clone());
                    snapshots
                })
                .unwrap_or_else(|| vec![link_snapshot]),
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            package_junction_restore: package_plan.and_then(|plan| plan.package_junction_restore),
        };
    }
    #[cfg(target_os = "windows")]
    if tool == "grok"
        && crate::grok_config::is_managed_grok_junction(
            &crate::config::get_home_dir().join(".grok"),
        )
        .unwrap_or(false)
    {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: true,
                reason: "managed_grok_home".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: vec![link_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            package_junction_restore: None,
        };
    }
    if !matches!(action, ToolLifecycleAction::Update) {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: false,
                reason: "linked_config_install_blocked".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: vec![link_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
    }

    #[cfg(target_os = "windows")]
    if wsl_distro_for_tool(tool).is_some() {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: false,
                reason: "wsl_link_unverifiable".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: vec![link_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
    }

    let installs = enumerate_tool_installations(tool);
    let update = protected_link_update_plan(tool, &installs, &link_snapshot.resolved_target);

    match update {
        Some(update) => {
            let mut link_snapshots = vec![link_snapshot];
            link_snapshots.extend(update.snapshots);
            ToolLifecycleSafetyPlan {
                report: ToolLifecycleSafetyReport {
                    tool: tool.to_string(),
                    allows_execution: true,
                    reason: update.reason.to_string(),
                    config_path: config_path.display().to_string(),
                    config_is_link: true,
                },
                command_override: Some(update.command),
                link_snapshots,
                absent_config_paths: Vec::new(),
                agy_install_root: None,
                #[cfg(target_os = "windows")]
                package_junction_restore: update.package_junction_restore,
            }
        }
        None => ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: tool.to_string(),
                allows_execution: false,
                reason: "linked_config_no_safe_update_path".to_string(),
                config_path: config_path.display().to_string(),
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: vec![link_snapshot],
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        },
    }
}

#[cfg(target_os = "windows")]
fn is_managed_claude_junction(source: &Path) -> bool {
    let target = Path::new(r"D:\AI\claude");
    if !junction::exists(source).unwrap_or(false) || !target.is_dir() {
        return false;
    }
    match (std::fs::canonicalize(source), std::fs::canonicalize(target)) {
        (Ok(actual), Ok(expected)) => actual == expected,
        _ => false,
    }
}

/// The `agy` publisher installer writes its binary below this root, rather than
/// into an npm package or a documented configuration directory. Inspect every
/// existing ancestor: a missing leaf beneath a link is still unsafe to create.
fn snapshot_existing_path_ancestors(path: &Path) -> Result<Vec<ConfigLinkSnapshot>, String> {
    let mut snapshots = Vec::new();
    for ancestor in path.ancestors() {
        match snapshot_config_link(ancestor)? {
            Some(snapshot) => snapshots.push(snapshot),
            None => {}
        }
    }
    Ok(snapshots)
}

fn preflight_agy_lifecycle(action: ToolLifecycleAction) -> ToolLifecycleSafetyPlan {
    let install_root = match agy_binary_install_root() {
        Ok(path) => path,
        Err(reason) => {
            return ToolLifecycleSafetyPlan {
                report: ToolLifecycleSafetyReport {
                    tool: "antigravity".to_string(),
                    allows_execution: false,
                    reason,
                    config_path: String::new(),
                    config_is_link: false,
                },
                command_override: None,
                link_snapshots: Vec::new(),
                absent_config_paths: Vec::new(),
                agy_install_root: None,
                #[cfg(target_os = "windows")]
                package_junction_restore: None,
            };
        }
    };
    preflight_agy_lifecycle_at_root(action, &install_root)
}

fn preflight_agy_lifecycle_at_root(
    action: ToolLifecycleAction,
    install_root: &Path,
) -> ToolLifecycleSafetyPlan {
    let root_display = install_root.display().to_string();

    if !supports_foreground_update("antigravity") && matches!(action, ToolLifecycleAction::Update) {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: false,
                reason: "agy_no_foreground_update".to_string(),
                config_path: root_display,
                config_is_link: false,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
    }

    #[cfg(target_os = "windows")]
    if wsl_distro_for_tool("antigravity").is_some() {
        return ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: false,
                reason: "agy_install_root_unverifiable".to_string(),
                config_path: root_display,
                config_is_link: false,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
    }

    match snapshot_existing_path_ancestors(&install_root) {
        Ok(snapshots) if snapshots.is_empty() => ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: true,
                reason: "agy_install_root_normal".to_string(),
                config_path: root_display,
                config_is_link: false,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: Vec::new(),
            agy_install_root: Some(install_root.to_path_buf()),
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        },
        Ok(snapshots) if is_managed_agy_install_root(&install_root) => ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: true,
                reason: "managed_agy_install_root".to_string(),
                config_path: root_display,
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: snapshots,
            absent_config_paths: Vec::new(),
            agy_install_root: Some(install_root.to_path_buf()),
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        },
        Ok(_) => ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: false,
                reason: "agy_install_root_linked".to_string(),
                config_path: root_display,
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        },
        Err(reason) => ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "antigravity".to_string(),
                allows_execution: false,
                reason: reason
                    .split(':')
                    .next()
                    .unwrap_or("agy_install_root_unverifiable")
                    .to_string(),
                config_path: root_display,
                config_is_link: true,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        },
    }
}

#[cfg(target_os = "windows")]
fn is_managed_agy_install_root(install_root: &Path) -> bool {
    let Some(source) = install_root.parent() else {
        return false;
    };
    let target = Path::new(r"D:\AI\agy");
    if !junction::exists(source).unwrap_or(false) || !target.is_dir() {
        return false;
    }
    match (std::fs::canonicalize(source), std::fs::canonicalize(target)) {
        (Ok(actual), Ok(expected)) => actual == expected,
        _ => false,
    }
}

#[cfg(not(target_os = "windows"))]
fn is_managed_agy_install_root(_install_root: &Path) -> bool {
    false
}

fn lifecycle_safety_error(report: &ToolLifecycleSafetyReport) -> String {
    format!(
        "tool_lifecycle_safety:{}:{}:{}",
        report.reason, report.tool, report.config_path
    )
}

#[cfg(target_os = "windows")]
fn verify_package_ownership_probe(probe: &PackageOwnershipProbe) -> bool {
    match probe {
        PackageOwnershipProbe::Volta {
            tool,
            bin_path,
            expected_package,
            manager,
            package_root,
            protected_target,
        } => {
            prove_volta_package_ownership(tool, bin_path, expected_package, manager).as_deref()
                == Some(package_root.as_path())
                && package_root_is_separate_from_protected_target(
                    package_root,
                    protected_target.as_deref(),
                )
                .is_some()
        }
        PackageOwnershipProbe::Pnpm {
            bin_path,
            expected_package,
            manager,
            package_root,
            protected_target,
        } => {
            prove_pnpm_package_ownership(bin_path, expected_package, manager).as_deref()
                == Some(package_root.as_path())
                && package_root_is_separate_from_protected_target(
                    package_root,
                    protected_target.as_deref(),
                )
                .is_some()
        }
        PackageOwnershipProbe::Npm {
            bin_path,
            expected_package,
            manager,
            global_root,
            package_root,
            protected_target,
        } => {
            npm_global_package_ownership_for_cli(bin_path, expected_package).as_ref()
                == Some(&(global_root.clone(), package_root.clone()))
                && npm_global_root_for_command(manager).as_deref() == Some(global_root.as_path())
                && package_root_is_separate_from_protected_target(
                    package_root,
                    protected_target.as_deref(),
                )
                .is_some()
        }
    }
}

fn verify_lifecycle_path_snapshot(snapshot: &ConfigLinkSnapshot) -> Result<(), String> {
    let Some(after) = snapshot_lifecycle_path(&snapshot.entry_path)? else {
        return Err("link_changed".to_string());
    };
    if after.entry_identity != snapshot.entry_identity
        || after.entry_is_link != snapshot.entry_is_link
        || after.resolved_target != snapshot.resolved_target
        || after.resolved_target_identity != snapshot.resolved_target_identity
        || after.resolved_file_sha256 != snapshot.resolved_file_sha256
    {
        return Err("link_changed".to_string());
    }
    Ok(())
}

fn verify_absent_config_path(path: &Path, post_execution: bool) -> Result<(), String> {
    match snapshot_config_path(path)? {
        None => Ok(()),
        Some(snapshot) if post_execution && !snapshot.entry_is_link => Ok(()),
        Some(_) => Err("link_changed".to_string()),
    }
}

fn verify_config_link_snapshot(snapshot: &ConfigLinkSnapshot) -> Result<(), String> {
    verify_lifecycle_path_snapshot(snapshot)?;
    #[cfg(target_os = "windows")]
    if snapshot
        .ownership_probe
        .as_ref()
        .is_some_and(|probe| !verify_package_ownership_probe(probe))
    {
        return Err("link_changed".to_string());
    }
    Ok(())
}

/// Recheck all protected links at an execution boundary. The caller uses this
/// immediately before process launch and again after it exits. It cannot make a
/// third-party process incapable of touching its target, but it ensures an
/// already-changed link prevents launch and that a change during execution is
/// reported without any automatic repair.
#[cfg(target_os = "windows")]
fn verify_package_junction_restore_guards(plans: &[ToolLifecycleSafetyPlan]) -> Result<(), String> {
    for plan in plans {
        let Some(restore) = &plan.package_junction_restore else {
            continue;
        };
        for snapshot in [
            &restore.package_entry_parent_snapshot,
            &restore.target_parent_snapshot,
            &restore.target_snapshot,
        ] {
            verify_lifecycle_path_snapshot(snapshot).map_err(|_| {
                format!(
                    "tool_lifecycle_safety:link_changed:{}:{}",
                    plan.report.tool, plan.report.config_path
                )
            })?;
        }
    }
    Ok(())
}

fn verify_protected_link_snapshots(
    plans: &[ToolLifecycleSafetyPlan],
    post_execution: bool,
) -> Result<(), String> {
    // An initially absent config root must remain absent until launch. After the
    // installer exits, it may exist only as a normal directory.
    for plan in plans {
        for path in &plan.absent_config_paths {
            verify_absent_config_path(path, post_execution).map_err(|reason| {
                format!(
                    "tool_lifecycle_safety:{reason}:{}:{}",
                    plan.report.tool, plan.report.config_path
                )
            })?;
        }
    }

    // Validate every retained path identity before invoking any manager ownership
    // probe. This prevents verification itself from executing a manager whose
    // entry was already replaced after planning.
    for plan in plans {
        for snapshot in &plan.link_snapshots {
            if post_execution && !snapshot.verify_after_execution {
                continue;
            }
            verify_lifecycle_path_snapshot(snapshot).map_err(|reason| {
                format!(
                    "tool_lifecycle_safety:{reason}:{}:{}",
                    plan.report.tool, plan.report.config_path
                )
            })?;
        }
    }

    #[cfg(target_os = "windows")]
    for plan in plans {
        for snapshot in &plan.link_snapshots {
            if post_execution && !snapshot.verify_after_execution {
                continue;
            }
            if snapshot
                .ownership_probe
                .as_ref()
                .is_some_and(|probe| !verify_package_ownership_probe(probe))
            {
                return Err(format!(
                    "tool_lifecycle_safety:link_changed:{}:{}",
                    plan.report.tool, plan.report.config_path
                ));
            }
        }
    }

    for plan in plans {
        if let Some(install_root) = &plan.agy_install_root {
            let linked = snapshot_existing_path_ancestors(install_root).map_err(|reason| {
                format!(
                    "tool_lifecycle_safety:{}:{}:{}",
                    reason
                        .split(':')
                        .next()
                        .unwrap_or("agy_install_root_unverifiable"),
                    plan.report.tool,
                    plan.report.config_path
                )
            })?;
            if !linked.is_empty() {
                return Err(format!(
                    "tool_lifecycle_safety:link_changed:{}:{}",
                    plan.report.tool, plan.report.config_path
                ));
            }
        }
    }
    Ok(())
}

fn build_tool_lifecycle_command(
    tools: &[&str],
    action: ToolLifecycleAction,
    wsl_shell_by_tool: Option<&HashMap<String, WslShellPreferenceInput>>,
    command_overrides: Option<&HashMap<&str, String>>,
) -> Result<String, String> {
    let mut lines = Vec::new();

    #[cfg(not(target_os = "windows"))]
    {
        // set -e 让任一步失败即中止;set -o pipefail 保留为管道命令的兜底防线。
        // 当前官方 installer 路径已避免 `curl | bash`,但未来若新增管道命令,
        // 仍应让管道前段失败参与整条脚本判定。
        lines.push("set -e".to_string());
        lines.push("set -o pipefail".to_string());
    }

    #[cfg(target_os = "windows")]
    lines.push("@echo off".to_string());

    for tool in tools {
        let label = tool_display_name(tool);
        lines.push(format!("echo ========== {label} =========="));

        let pref = wsl_shell_by_tool.and_then(|m| m.get(*tool));
        let line =
            if let Some(command) = command_overrides.and_then(|overrides| overrides.get(*tool)) {
                #[cfg(target_os = "windows")]
                {
                    format!("call {command}")
                }
                #[cfg(not(target_os = "windows"))]
                {
                    command.clone()
                }
            } else {
                build_tool_action_line(
                    tool,
                    action,
                    pref.and_then(|p| p.wsl_shell.as_deref()),
                    pref.and_then(|p| p.wsl_shell_flag.as_deref()),
                )?
            };
        lines.push(line);

        // The lifecycle runner executes one direct `cmd.exe /C` command rather
        // than a batch file. `exit /b` and `%errorlevel%` are batch-oriented;
        // terminate the direct command processor with a stable nonzero code so
        // later tool actions cannot run after this one fails.
        #[cfg(target_os = "windows")]
        lines.push("if errorlevel 1 exit 1".to_string());

        #[cfg(not(target_os = "windows"))]
        lines.push(String::new());
    }

    Ok(lines.join(if cfg!(target_os = "windows") {
        "\r\n"
    } else {
        "\n"
    }))
}

fn tool_display_name(tool: &str) -> &'static str {
    match tool {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "antigravity" => "Antigravity CLI (agy)",
        "grok" => "Grok Build",
        "opencode" => "OpenCode",
        "openclaw" => "OpenClaw",
        "hermes" => "Hermes",
        _ => "Unknown",
    }
}

/// 官方 shell installer 都不用 `curl | bash` 这种 pipe 形式（仍然用 curl 下载，
/// 只是先落到临时文件再交给 bash 执行）:WSL 分支会在
/// `wsl.exe ... -- sh -c "<cmd>"` 子 shell 里执行命令,外层脚本的 `set -o pipefail`
/// 不会继承进去;而 WSL 默认 shell 可能是 dash/ash,也不能假设支持 `set -o pipefail`。
/// 先下载到 mktemp 文件再交给 bash,能让 curl 失败稳定变成整条命令失败。
const CLAUDE_INSTALL_UNIX: &str =
    "bash -c 'tmp=$(mktemp) && curl -fsSL https://claude.ai/install.sh -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";
const OPENCODE_INSTALL_UNIX: &str =
    "bash -c 'tmp=$(mktemp) && curl -fsSL https://opencode.ai/install -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";
const AGY_INSTALL_UNIX: &str =
    "bash -c 'tmp=$(mktemp) && curl -fsSL https://antigravity.google/cli/install.sh -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";
const GROK_INSTALL_UNIX: &str =
    "bash -c 'tmp=$(mktemp) && curl -fsSL https://x.ai/cli/install.sh -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";

/// Hermes 官方安装器会自带/选择合适的 Python 运行时。不要再用
/// `python3 -m pip ... || python -m pip ...`:Hermes PyPI 包要求 Python >=3.11,
/// 但 macOS 系统 `python3` 常是 3.9,而 pyenv 下 `python` shim 还可能不存在,会把
/// 真正的 Python 版本问题盖成 "python command exists in these Python versions"。
const HERMES_INSTALL_UNIX: &str =
    "bash -c 'tmp=$(mktemp) && curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";
const HERMES_UPDATE_UNIX: &str =
    "hermes update || bash -c 'tmp=$(mktemp) && curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh -o $tmp && bash $tmp; status=$?; rm -f $tmp; exit $status'";

#[cfg(target_os = "windows")]
const HERMES_INSTALL_WINDOWS_SCRIPT: &str =
    "irm https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.ps1 | iex";
#[cfg(target_os = "windows")]
const GROK_INSTALL_WINDOWS_SCRIPT: &str = "irm https://x.ai/cli/install.ps1 | iex";

#[cfg(target_os = "windows")]
const AGY_INSTALL_WINDOWS_SCRIPT: &str = r#"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-install-" + [guid]::NewGuid().ToString() + ".ps1")
$exitCode = 1
try {
  Invoke-WebRequest -UseBasicParsing -Uri "https://antigravity.google/cli/install.ps1" -OutFile $tmp -ErrorAction Stop
  & $tmp
  if ($null -eq $LASTEXITCODE) { $exitCode = 0 } else { $exitCode = $LASTEXITCODE }
} catch {
  $exitCode = 1
} finally {
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
exit $exitCode
"#;

#[cfg(target_os = "windows")]
fn powershell_encoded_command(script: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine as _};

    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    STANDARD.encode(bytes)
}

#[cfg(target_os = "windows")]
fn powershell_single_quoted_literal(value: &str) -> Option<String> {
    (!value.contains(['\r', '\n', '\0'])).then(|| format!("'{}'", value.replace('\'', "''")))
}

#[cfg(target_os = "windows")]
fn codex_standalone_home_from_real(real: &Path) -> Option<PathBuf> {
    if !real
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("codex.exe"))
    {
        return None;
    }

    for standalone in real.ancestors() {
        if !standalone
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("standalone"))
        {
            continue;
        }
        let packages = standalone.parent()?;
        if !packages
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("packages"))
        {
            continue;
        }

        let components = real
            .strip_prefix(standalone)
            .ok()?
            .components()
            .filter_map(|component| component.as_os_str().to_str())
            .collect::<Vec<_>>();
        let modern = components.len() == 4
            && components[0].eq_ignore_ascii_case("releases")
            && !components[1].is_empty()
            && components[2].eq_ignore_ascii_case("bin")
            && components[3].eq_ignore_ascii_case("codex.exe");
        let legacy = components.len() == 3
            && components[0].eq_ignore_ascii_case("releases")
            && !components[1].is_empty()
            && components[2].eq_ignore_ascii_case("codex.exe");
        if modern || legacy {
            return packages.parent().map(Path::to_path_buf);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn codex_standalone_installer_script(home: &Path) -> Option<String> {
    let home = powershell_single_quoted_literal(&home.to_string_lossy())?;
    Some(format!(
        "$ErrorActionPreference = 'Stop'\n\
$env:CODEX_HOME = {home}\n\
$installer = Join-Path ([System.IO.Path]::GetTempPath()) ('codex-install-' + [Guid]::NewGuid().ToString('N') + '.ps1')\n\
try {{\n\
    Invoke-WebRequest -UseBasicParsing -Uri 'https://chatgpt.com/codex/install.ps1' -OutFile $installer\n\
    & $installer\n\
    if (-not $?) {{ exit 1 }}\n\
}} catch {{\n\
    exit 1\n\
}} finally {{\n\
    Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue\n\
}}"
    ))
}

#[cfg(target_os = "windows")]
fn codex_standalone_update_command_for_installation(
    installation: &ToolInstallation,
    expected_home: Option<&Path>,
) -> Option<String> {
    let home = codex_standalone_home_from_real(&installation.real)?;
    let canonical_home = std::fs::canonicalize(&home).ok()?;
    if let Some(expected_home) = expected_home {
        let expected_home = std::fs::canonicalize(expected_home).ok()?;
        if canonical_home != expected_home {
            return None;
        }
    }
    let script = codex_standalone_installer_script(&canonical_home)?;
    let powershell = windows_powershell_path()?;
    Some(format!(
        "{} -NoProfile -ExecutionPolicy Bypass -EncodedCommand {}",
        win_quote_path_for_batch(&powershell.to_string_lossy()),
        powershell_encoded_command(&script)
    ))
}

#[cfg(target_os = "windows")]
fn hermes_install_windows_command() -> String {
    format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand {}",
        powershell_encoded_command(HERMES_INSTALL_WINDOWS_SCRIPT)
    )
}

#[cfg(target_os = "windows")]
fn agy_install_windows_command() -> String {
    format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand {}",
        powershell_encoded_command(AGY_INSTALL_WINDOWS_SCRIPT)
    )
}

#[cfg(target_os = "windows")]
fn grok_install_windows_command() -> String {
    format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand {}",
        powershell_encoded_command(GROK_INSTALL_WINDOWS_SCRIPT)
    )
}

#[cfg(target_os = "windows")]
fn hermes_update_windows_command() -> String {
    // fallback 是 powershell.exe，不是 .cmd/.bat；这里不需要 `call`。PowerShell 的
    // `irm | iex` 已被 EncodedCommand 收进单一参数,避免 `cmd.exe` 解析管道符。
    format!("hermes update || {}", hermes_install_windows_command())
}

#[derive(Debug, Clone, Copy)]
enum LifecycleCommandShell {
    Posix,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    WindowsBatch,
}

fn npm_install_command_for(tool: &str) -> Option<&'static str> {
    match tool {
        "claude" => Some("npm i -g @anthropic-ai/claude-code@latest"),
        "codex" => Some("npm i -g @openai/codex@latest"),
        "grok" => Some("npm i -g @xai-official/grok@latest"),
        "opencode" => Some("npm i -g opencode-ai@latest"),
        "openclaw" => Some("npm i -g openclaw@latest"),
        _ => None,
    }
}

fn official_update_args(tool: &str) -> Option<&'static str> {
    match tool {
        "claude" | "codex" | "grok" | "hermes" => Some("update"),
        "openclaw" => Some("update --yes"),
        "opencode" => Some("upgrade"),
        _ => None,
    }
}

fn bare_official_update_command(tool: &str) -> Option<String> {
    official_update_args(tool).map(|args| format!("{tool} {args}"))
}

fn chain_update_commands(
    primary: String,
    fallback: String,
    shell: LifecycleCommandShell,
) -> String {
    if fallback.trim().is_empty() {
        return primary;
    }
    match shell {
        LifecycleCommandShell::Posix => format!("{primary} || {fallback}"),
        // 这段最终会被外层再包成 `call <command>`。fallback 若是 npm.cmd/pnpm.cmd,
        // `||` 右侧也必须显式 `call`,否则批处理会转移控制权并跳过后续工具。
        LifecycleCommandShell::WindowsBatch => format!("{primary} || call {fallback}"),
    }
}

fn tool_action_shell_command_for_shell(
    tool: &str,
    action: ToolLifecycleAction,
    shell: LifecycleCommandShell,
) -> Option<String> {
    if tool == "antigravity" {
        return match (action, shell) {
            (ToolLifecycleAction::Install, LifecycleCommandShell::Posix) => {
                Some(AGY_INSTALL_UNIX.to_string())
            }
            #[cfg(target_os = "windows")]
            (ToolLifecycleAction::Install, LifecycleCommandShell::WindowsBatch) => {
                Some(agy_install_windows_command())
            }
            #[cfg(not(target_os = "windows"))]
            (_, LifecycleCommandShell::WindowsBatch) => None,
            (ToolLifecycleAction::Update, _) => None,
        };
    }

    // The managed Windows Grok home is prepared before this command runs. Do not
    // fall back to npm here: npm's global prefix is independent from GROK_HOME and
    // would silently create a second installation outside the managed D: location.
    #[cfg(target_os = "windows")]
    if tool == "grok"
        && matches!(action, ToolLifecycleAction::Install)
        && matches!(shell, LifecycleCommandShell::WindowsBatch)
    {
        return Some(grok_install_windows_command());
    }

    if tool == "hermes" {
        return Some(
            match (action, shell) {
                (ToolLifecycleAction::Install, LifecycleCommandShell::Posix) => HERMES_INSTALL_UNIX,
                (ToolLifecycleAction::Update, LifecycleCommandShell::Posix) => HERMES_UPDATE_UNIX,
                #[cfg(target_os = "windows")]
                (ToolLifecycleAction::Install, LifecycleCommandShell::WindowsBatch) => {
                    return Some(hermes_install_windows_command());
                }
                #[cfg(target_os = "windows")]
                (ToolLifecycleAction::Update, LifecycleCommandShell::WindowsBatch) => {
                    return Some(hermes_update_windows_command());
                }
                #[cfg(not(target_os = "windows"))]
                (_, LifecycleCommandShell::WindowsBatch) => return None,
            }
            .to_string(),
        );
    }

    let install = npm_install_command_for(tool)?;
    match action {
        ToolLifecycleAction::Install => Some(install.to_string()),
        ToolLifecycleAction::Update => match prefers_official_update(tool, shell)
            .then(|| bare_official_update_command(tool))
            .flatten()
        {
            Some(update) => Some(chain_update_commands(update, install.to_string(), shell)),
            None => Some(install.to_string()),
        },
    }
}

fn tool_action_shell_command(tool: &str, action: ToolLifecycleAction) -> Option<String> {
    #[cfg(target_os = "windows")]
    let shell = LifecycleCommandShell::WindowsBatch;
    #[cfg(not(target_os = "windows"))]
    let shell = LifecycleCommandShell::Posix;

    tool_action_shell_command_for_shell(tool, action, shell)
}

/// Windows host 上的 WSL 分支专用:`tool_action_shell_command` 在 Windows target 编译
/// 出的版本会包含 Windows batch 语义(例如 `|| call npm ...`)且 hermes 会返回
/// Windows PowerShell installer,但跨 `wsl.exe` 边界后跑的是 Linux。这个 wrapper
/// 强制生成 POSIX 版命令。
#[cfg(target_os = "windows")]
fn wsl_tool_action_shell_command(tool: &str, action: ToolLifecycleAction) -> Option<String> {
    match action {
        ToolLifecycleAction::Install => {
            let command = posix_install_command_for(tool);
            if command.is_empty() {
                None
            } else {
                Some(command)
            }
        }
        ToolLifecycleAction::Update => {
            tool_action_shell_command_for_shell(tool, action, LifecycleCommandShell::Posix)
        }
    }
}

fn build_tool_action_line(
    tool: &str,
    action: ToolLifecycleAction,
    wsl_shell: Option<&str>,
    wsl_shell_flag: Option<&str>,
) -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        // ① WSL 工具(override 是 UNC `\\wsl$\<distro>\...`):锚定的绝对路径是 Windows
        //    主机路径,跨 wsl.exe 进入 distro 文件系统后无效;且 enumerate 不参与 WSL。
        //    install 走 POSIX 安装优先级,update 走 POSIX 静态/官方 update 命令,
        //    再通过 wsl.exe -d distro -- sh 包一层。
        //    **必须用 wsl_tool_action_shell_command 而非 tool_action_shell_command**:
        //    后者在 Windows target 给 hermes 返回 PowerShell installer,且 Windows batch
        //    语义也不适合跨 wsl.exe;这里统一替换为 POSIX 版安装/更新命令。
        if let Some(distro) = wsl_distro_for_tool(tool) {
            let command = wsl_tool_action_shell_command(tool, action)
                .ok_or_else(|| format!("Unsupported tool action target: {tool}"))?;
            return build_wsl_tool_action_line(&distro, &command, wsl_shell, wsl_shell_flag);
        }
        // ② Windows 原生 update 锚定;install 走静态(install.sh 是 bash 脚本,Windows
        //    无意义)。**`enumerate_tool_installations` 在这里 per-tool 重做、与前端
        //    probe 阶段算过的结果不共享是 by design**:run_tool_lifecycle_action 是
        //    独立 IPC 调用,不信任前端回传的命令字符串(避免命令注入面扩大);前端是
        //    逐工具触发 lifecycle,batch 化会破坏"逐工具独立成败"的 UX。
        let command = match action {
            ToolLifecycleAction::Update => {
                let installs = enumerate_tool_installations(tool);
                installs_anchored_command(tool, &installs)
                    .unwrap_or_else(|| static_fallback_command(tool))
            }
            ToolLifecycleAction::Install => {
                static_fallback_command_for(tool, ToolLifecycleAction::Install)
            }
        };
        if command.is_empty() {
            return Err(format!("Unsupported tool action target: {tool}"));
        }
        // .bat 调用 .cmd/.bat 必须用 `call` 否则当前脚本被替换、后续 `if errorlevel`
        // 行被跳过;对 .exe 加 call 无害(等同直接调用)。锚定命令头部可能是 .cmd
        // (npm/pnpm)或 .exe(volta),静态命令头部是 `npm`(也是 .cmd)、`py` 等——
        // 全部加 `call ` 前缀,风格统一且语义正确。含空格的头部已被 `win_quote_path_for_batch`
        // 加上双引号,call 对带引号的路径解析正常。
        Ok(format!("call {command}"))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (wsl_shell, wsl_shell_flag);
        // update 锚定到命令行实际命中的那处（写回同一个 node / brew / 原生安装器），
        // 而非裸 `npm` 落到 PATH 第一个 npm；install 走「上游推荐 || npm 兜底」短路链
        // （有 native installer 的工具如 claude/opencode/hermes），其余仍裸 npm。
        let command = match action {
            ToolLifecycleAction::Update => {
                let installs = enumerate_tool_installations(tool);
                installs_anchored_command(tool, &installs)
                    .unwrap_or_else(|| static_fallback_command(tool))
            }
            ToolLifecycleAction::Install => install_command_for(tool),
        };
        if command.is_empty() {
            return Err(format!("Unsupported tool action target: {tool}"));
        }
        Ok(command)
    }
}

#[cfg(target_os = "windows")]
fn build_wsl_tool_action_line(
    distro: &str,
    command: &str,
    force_shell: Option<&str>,
    force_shell_flag: Option<&str>,
) -> Result<String, String> {
    if !is_valid_wsl_distro_name(distro) {
        return Err(format!("Invalid WSL distro name: {distro}"));
    }

    let shell = force_shell
        .map(|s| s.rsplit('/').next().unwrap_or(s))
        .unwrap_or("sh");
    if !is_valid_shell(shell) {
        return Err(format!("Invalid WSL shell: {shell}"));
    }

    let flag = if let Some(flag) = force_shell_flag {
        if !is_valid_shell_flag(flag) {
            return Err(format!("Invalid WSL shell flag: {flag}"));
        }
        flag
    } else {
        default_flag_for_shell(shell)
    };

    Ok(format!(
        "wsl.exe -d {distro} -- {shell} {flag} {}",
        windows_cmd_double_quote_arg(command)
    ))
}

/// Windows 双引号包裹基础原语:无条件加引号 + 内部 `"` 转义为 `\"`。
/// `windows_cmd_double_quote_arg`(给 wsl.exe 传 bash 命令字符串用)与
/// `win_quote_path_for_batch`(给锚定路径用)都基于它,避免两份 quoter 各自演化、
/// 未来对同一路径产生不一致引用形态。镜像 POSIX 侧 `shell_single_quote` 与
/// `quote_path_for_shell` 的"重量基础 + 轻量条件包装"两层结构。
#[cfg(target_os = "windows")]
fn win_double_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\\\""))
}

#[cfg(target_os = "windows")]
fn windows_cmd_double_quote_arg(value: &str) -> String {
    win_double_quote(value)
}

/// 获取单个工具的版本信息（内部实现）
async fn get_single_tool_version_impl(
    tool: &str,
    wsl_shell: Option<&str>,
    wsl_shell_flag: Option<&str>,
) -> ToolVersion {
    debug_assert!(
        VALID_TOOLS.contains(&tool),
        "unexpected tool name in get_single_tool_version_impl: {tool}"
    );

    // 判断该工具的运行环境 & WSL distro（如有）
    let (env_type, wsl_distro) = tool_env_type_and_wsl_distro(tool);

    // 使用全局 HTTP 客户端（已包含代理配置）
    let client = crate::proxy::http_client::get();

    // 1. 获取本地版本
    let probe = if let Some(distro) = wsl_distro.as_deref() {
        try_get_version_wsl(
            tool_cli_executable_name(tool),
            distro,
            wsl_shell,
            wsl_shell_flag,
        )
    } else {
        #[cfg(target_os = "windows")]
        {
            // The Antigravity card tracks the `agy` CLI. Windows only executes
            // already-discovered CLI candidates; it never invokes Antigravity.exe.
            scan_cli_version(tool)
        }

        #[cfg(not(target_os = "windows"))]
        {
            // PATH 第一个命令优先；只有它确实没装(NotFound)才去常见目录兜底扫描。
            match try_get_version(tool_cli_executable_name(tool)) {
                ShellProbe::NotFound(_) => scan_cli_version(tool),
                found => found,
            }
        }
    };
    let (local_version, local_error, installed_but_broken) = match probe {
        ShellProbe::Found(v) => (Some(v), None, false),
        ShellProbe::FoundButFailed(e) => (None, Some(e), true),
        ShellProbe::NotFound(e) => (None, Some(e), false),
    };

    // 2. 获取远程最新版本（npm 工具在本地领先 latest 时会按预发布通道补查，见
    //    fetch_npm_latest_for_tool / npm_prerelease_tags）
    let local = local_version.as_deref();
    let latest_version = match tool {
        "claude" => {
            fetch_npm_latest_for_tool(&client, "@anthropic-ai/claude-code", tool, local).await
        }
        "codex" => fetch_npm_latest_for_tool(&client, "@openai/codex", tool, local).await,
        // The public release feed is read-only metadata for `agy`; desktop-app
        // presence is deliberately irrelevant to the CLI card.
        "antigravity" => fetch_antigravity_latest_version().await,
        "grok" => fetch_npm_latest_for_tool(&client, "@xai-official/grok", tool, local).await,
        "opencode" => {
            if let Some(version) =
                fetch_npm_latest_for_tool(&client, "opencode-ai", tool, local).await
            {
                Some(version)
            } else {
                fetch_github_latest_version(&client, "anomalyco/opencode").await
            }
        }
        "openclaw" => fetch_npm_latest_for_tool(&client, "openclaw", tool, local).await,
        "hermes" => fetch_pypi_latest_version(&client, "hermes-agent").await,
        _ => None,
    };

    ToolVersion {
        name: tool.to_string(),
        version: local_version,
        latest_version,
        error: local_error,
        installed_but_broken,
        env_type,
        wsl_distro,
    }
}

/// 该工具在 npm 上的预发布通道 tag(靠前者优先)。仅当本地版本已**严格领先**
/// `latest` 时才会被补查 —— 让主动在抢先通道的用户(如走 Claude Code 的 `next`)
/// 看到与所在通道对齐的"最新版本",同时绝不把稳定通道用户暴露给预发布版。
/// 返回空切片表示该工具只看 `latest`、不补查。
///
/// 为何不通用覆盖所有工具:各家预发布 tag 命名互不统一(codex=alpha/beta/native、
/// gemini=nightly/preview、openclaw=alpha/beta),且 codex 的 beta/native 是
/// `0.1.x` 时间戳式版本、gemini 有误发的 `false` tag —— 这些脏值虽会被
/// `pick_latest_version` 的版本比较挡掉,但维护成本与误报风险不值当,故暂只为
/// Claude Code 启用。
fn npm_prerelease_tags(tool: &str) -> &'static [&'static str] {
    match tool {
        "claude" => &["next"],
        _ => &[],
    }
}

/// 解析 "2.1.156" / "2.1.156-beta.1" → (主版本三段, 预发布段)。无法解析返回 None。
/// 与前端 `src/lib/version.ts` 的 parseVersion 语义对称(跨语言各实现一份)。
/// patch 用 u64 以容纳 codex 的 `0.1.2505172116` 时间戳式版本而不溢出。
fn parse_semver(v: &str) -> Option<([u64; 3], Vec<String>)> {
    // 忽略 `+build` 元数据,再以首个 `-` 切出预发布段。
    let core_and_pre = v.trim().split('+').next().unwrap_or("");
    let (core, pre) = match core_and_pre.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (core_and_pre, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None; // 多于三段,非法
    }
    let pre_segments = pre
        .map(|p| p.split('.').map(|s| s.to_string()).collect())
        .unwrap_or_default();
    Some(([major, minor, patch], pre_segments))
}

/// 比较两个版本号(遵循 semver:主版本三段优先;core 相等时有预发布 < 无预发布;
/// 预发布段逐段比 —— 数字段按数值、数字段 < 非数字段、非数字段按 ASCII、前缀相同
/// 则段更多者更大)。任一无法解析返回 None,调用方据此保守处理。
fn compare_semver(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering;
    let (ac, ap) = parse_semver(a)?;
    let (bc, bp) = parse_semver(b)?;
    for i in 0..3 {
        match ac[i].cmp(&bc[i]) {
            Ordering::Equal => continue,
            other => return Some(other),
        }
    }
    match (ap.is_empty(), bp.is_empty()) {
        (true, true) => return Some(Ordering::Equal),
        (true, false) => return Some(Ordering::Greater),
        (false, true) => return Some(Ordering::Less),
        (false, false) => {}
    }
    for (x, y) in ap.iter().zip(bp.iter()) {
        let ord = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(xv), Ok(yv)) => xv.cmp(&yv),
            (Ok(_), Err(_)) => Ordering::Less, // 数字段 < 非数字段
            (Err(_), Ok(_)) => Ordering::Greater,
            (Err(_), Err(_)) => x.as_str().cmp(y.as_str()),
        };
        if ord != Ordering::Equal {
            return Some(ord);
        }
    }
    Some(ap.len().cmp(&bp.len()))
}

/// 从一次 registry 请求得到的完整 dist-tags 出发,挑选要展示的"最新版本"。
///
/// 规则:默认就是 `latest`;仅当本地版本已**严格领先** `latest`(说明用户主动在
/// 抢先通道)时,才把 `prerelease_tags` 指向的版本纳入比较,取其中能被解析、且
/// 高于 `latest` 的最高者。无法解析或不高于 latest 的脏 tag 一律落选。
fn pick_latest_version(
    dist_tags: &serde_json::Map<String, serde_json::Value>,
    prerelease_tags: &[&str],
    local_version: Option<&str>,
) -> Option<String> {
    use std::cmp::Ordering;
    let latest = dist_tags.get("latest").and_then(|v| v.as_str())?;

    // 本地是否严格领先 latest;任一无法解析则按"未领先"保守处理(只看 latest)。
    let local_ahead = local_version
        .and_then(|local| compare_semver(local, latest))
        .map(|ord| ord == Ordering::Greater)
        .unwrap_or(false);
    if prerelease_tags.is_empty() || !local_ahead {
        return Some(latest.to_string());
    }

    let mut best = latest.to_string();
    for tag in prerelease_tags {
        if let Some(candidate) = dist_tags.get(*tag).and_then(|v| v.as_str()) {
            if compare_semver(candidate, &best) == Some(Ordering::Greater) {
                best = candidate.to_string();
            }
        }
    }
    Some(best)
}

/// 拉取 npm 包的完整 dist-tags(单次请求即含 latest/next/beta/...)。
async fn fetch_npm_dist_tags(
    client: &reqwest::Client,
    package: &str,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    let url = format!("https://registry.npmjs.org/{package}");
    let resp = client.get(&url).send().await.ok()?;
    let json = resp.json::<serde_json::Value>().await.ok()?;
    json.get("dist-tags")?.as_object().cloned()
}

/// 查询某 npm 工具要展示的"最新版本":取 `latest`,并在本地版本领先时按工具的
/// 预发布通道(见 `npm_prerelease_tags`)补查 —— 复用同一次 registry 响应,无额外请求。
async fn fetch_npm_latest_for_tool(
    client: &reqwest::Client,
    package: &str,
    tool: &str,
    local_version: Option<&str>,
) -> Option<String> {
    let dist_tags = fetch_npm_dist_tags(client, package).await?;
    pick_latest_version(&dist_tags, npm_prerelease_tags(tool), local_version)
}

// This fixed publisher-owned GitHub endpoint is the release feed for the `agy`
// CLI. It is intentionally distinct from Antigravity IDE desktop release feeds.
const AGY_CLI_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/google-antigravity/antigravity-cli/releases/latest";
const AGY_CLI_LATEST_RELEASE_WEB_URL: &str =
    "https://github.com/google-antigravity/antigravity-cli/releases/latest";
const AGY_CLI_RELEASE_TAG_PATH_PREFIX: &str = "/google-antigravity/antigravity-cli/releases/tag/";

/// Parse the publisher-hosted `agy` CLI release metadata without accepting an
/// arbitrary display label or malformed version. The endpoint is compile-time
/// allowlisted below; this parser is pure so malformed/offline responses fail closed.
fn parse_antigravity_latest_release(json: &serde_json::Value) -> Option<String> {
    let tag = json.get("tag_name")?.as_str()?.trim();
    let version = tag.strip_prefix('v').unwrap_or(tag);
    strict_semver_version(version).then(|| version.to_string())
}

fn parse_antigravity_latest_redirect(location: &str) -> Option<String> {
    let base = reqwest::Url::parse(AGY_CLI_LATEST_RELEASE_WEB_URL).ok()?;
    let url = match reqwest::Url::parse(location) {
        Ok(url) => url,
        Err(_) => base.join(location).ok()?,
    };
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }

    let tag = url.path().strip_prefix(AGY_CLI_RELEASE_TAG_PATH_PREFIX)?;
    if tag.is_empty() || tag.contains('/') || tag.contains('%') {
        return None;
    }
    let version = tag.strip_prefix('v').unwrap_or(tag);
    strict_semver_version(version).then(|| version.to_string())
}

fn strict_semver_version(version: &str) -> bool {
    let (core_and_prerelease, build) = match version.split_once('+') {
        Some((left, right)) if !right.is_empty() && !right.contains('+') => (left, Some(right)),
        Some(_) => return false,
        None => (version, None),
    };
    let (core, prerelease) = match core_and_prerelease.split_once('-') {
        Some((left, right)) if !right.is_empty() => (left, Some(right)),
        Some(_) => return false,
        None => (core_and_prerelease, None),
    };
    let mut core_parts = core.split('.');
    let core_is_valid = (0..3).all(|_| {
        core_parts
            .next()
            .is_some_and(valid_semver_numeric_identifier)
    }) && core_parts.next().is_none();

    core_is_valid
        && prerelease.is_none_or(|value| {
            value
                .split('.')
                .all(|part| valid_semver_identifier(part, false))
        })
        && build.is_none_or(|value| {
            value
                .split('.')
                .all(|part| valid_semver_identifier(part, true))
        })
}

fn valid_semver_numeric_identifier(identifier: &str) -> bool {
    !identifier.is_empty()
        && identifier
            .chars()
            .all(|character| character.is_ascii_digit())
        && (identifier == "0" || !identifier.starts_with('0'))
}

fn valid_semver_identifier(identifier: &str, allow_numeric_leading_zero: bool) -> bool {
    !identifier.is_empty()
        && identifier
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
        && (allow_numeric_leading_zero
            || !identifier
                .chars()
                .all(|character| character.is_ascii_digit())
            || identifier == "0"
            || !identifier.starts_with('0'))
}

/// Latest-version detection is deliberately separate from lifecycle handling:
/// it reads a fixed public release record and never downloads or runs anything.
async fn fetch_antigravity_latest_version() -> Option<String> {
    // This is intentionally separate from the shared client: both official
    // endpoints are inspected without following redirects to another host.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .ok()?;

    if let Ok(response) = client
        .get(AGY_CLI_LATEST_RELEASE_URL)
        .header("User-Agent", "AIswitch+")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        if response.status().is_success() && response.url().as_str() == AGY_CLI_LATEST_RELEASE_URL {
            if let Ok(json) = response.json::<serde_json::Value>().await {
                if let Some(version) = parse_antigravity_latest_release(&json) {
                    return Some(version);
                }
            }
        }
    }

    let response = client
        .get(AGY_CLI_LATEST_RELEASE_WEB_URL)
        .header("User-Agent", "AIswitch+")
        .send()
        .await
        .ok()?;
    if !response.status().is_redirection()
        || response.url().as_str() != AGY_CLI_LATEST_RELEASE_WEB_URL
    {
        return None;
    }
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)?
        .to_str()
        .ok()?;
    parse_antigravity_latest_redirect(location)
}

/// Helper function to fetch latest version from GitHub releases
async fn fetch_github_latest_version(client: &reqwest::Client, repo: &str) -> Option<String> {
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    match client
        .get(&url)
        .header("User-Agent", "cc-switch")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) => {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                json.get("tag_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.strip_prefix('v').unwrap_or(s).to_string())
            } else {
                None
            }
        }
        Err(_) => None,
    }
}

/// Helper function to fetch latest version from PyPI
async fn fetch_pypi_latest_version(client: &reqwest::Client, package: &str) -> Option<String> {
    let url = format!("https://pypi.org/pypi/{package}/json");
    match client.get(&url).send().await {
        Ok(resp) => {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                json.get("info")
                    .and_then(|info| info.get("version"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            } else {
                None
            }
        }
        Err(_) => None,
    }
}

/// 预编译的版本号正则表达式
static VERSION_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\d+\.\d+\.\d+(-[\w.]+)?").expect("Invalid version regex"));

/// Extract a semantic version without returning arbitrary tool-controlled output.
/// A successful CLI can print warnings, paths, or environment details before/after
/// its version, so an unrecognized response is represented by a stable placeholder.
fn extract_version(raw: &str) -> String {
    VERSION_RE
        .find(raw)
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "unrecognized version".to_string())
}

/// 工具未安装时的统一错误文案；WSL 路径会再拼上 `[WSL:{distro}] ` 前缀。
const NOT_INSTALLED: &str = "not installed or not executable";

/// CLI 版本探测的三态结果，跨平台统一各 probe（`try_get_version` /
/// `try_get_version_wsl` / `scan_cli_version`）的返回，进而在 `ToolVersion` 上给出
/// 结构化的 `installed_but_broken` 信号——避免前端靠匹配错误文案反推语义。
///
/// 关键区分"没装"与"装了但 `--version` 自身报错退出"（如工具要求更高的 Node 版本）：
/// 后者必须如实上报、不去别处捞旧版掩盖，否则"升级到新版却跑不起来"会被旧版盖住，
/// 表现为"升级成功但版本号不变"。
enum ShellProbe {
    /// 成功拿到版本号
    Found(String),
    /// 可执行存在、但 `--version` 非零退出（携带可安全显示的状态摘要）
    FoundButFailed(String),
    /// 没找到该命令（携带描述性消息，供 UI 展示）
    NotFound(String),
}

/// 在非 Windows 平台用用户 shell 执行 `{tool} --version` 探测版本。
///
/// Windows 不走此路径：`cmd /C {tool}` 可能误触发 App Execution Alias /
/// 协议处理器（曾导致 Windows 版整体被禁用），那里改由 `scan_cli_version`
/// 只执行已定位到的真实可执行文件。
#[cfg(not(target_os = "windows"))]
fn try_get_version(tool: &str) -> ShellProbe {
    use std::process::Command;

    let output = {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| is_valid_shell(s))
            .unwrap_or_else(|| "sh".to_string());
        let flag = default_flag_for_shell(&shell);
        Command::new(shell)
            .arg(flag)
            .arg(format!("{tool} --version"))
            .output()
    };

    match output {
        Ok(out) => {
            let stdout = decode_command_output(&out.stdout).trim().to_string();
            let stderr = decode_command_output(&out.stderr).trim().to_string();
            if out.status.success() {
                let raw = if stdout.is_empty() { &stderr } else { &stdout };
                if raw.is_empty() {
                    ShellProbe::NotFound(NOT_INSTALLED.to_string())
                } else {
                    ShellProbe::Found(extract_version(raw))
                }
            } else {
                // exit 127 = shell 找不到命令（可放心 fallback 到搜索路径）；其它非零码
                // = 命令存在但 --version 自身报错退出，须如实上报、不 fallback 掩盖。
                let has_diagnostic = !(if stderr.is_empty() { stdout } else { stderr }).is_empty();
                if out.status.code() == Some(127) || !has_diagnostic {
                    ShellProbe::NotFound(NOT_INSTALLED.to_string())
                } else {
                    ShellProbe::FoundButFailed(version_check_failure(out.status.code()))
                }
            }
        }
        Err(_) => ShellProbe::NotFound(NOT_INSTALLED.to_string()),
    }
}

/// 校验 WSL 发行版名称是否合法
/// WSL 发行版名称只允许字母、数字、连字符和下划线
#[cfg(target_os = "windows")]
fn is_valid_wsl_distro_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

/// Validate that the given shell name is one of the allowed shells.
fn is_valid_shell(shell: &str) -> bool {
    matches!(
        shell.rsplit('/').next().unwrap_or(shell),
        "sh" | "bash" | "zsh" | "fish" | "dash"
    )
}

/// Validate that the given shell flag is one of the allowed flags.
#[cfg(target_os = "windows")]
fn is_valid_shell_flag(flag: &str) -> bool {
    matches!(flag, "-c" | "-lc" | "-lic")
}

/// Return the default invocation flag for the given shell.
fn default_flag_for_shell(shell: &str) -> &'static str {
    match shell.rsplit('/').next().unwrap_or(shell) {
        "dash" | "sh" => "-c",
        "fish" => "-lc",
        _ => "-lic",
    }
}

// 以下 shell 解析辅助函数仅被 macOS/Linux 的终端启动逻辑使用；Windows 非 test 编译下为死代码。
#[cfg_attr(windows, allow(dead_code))]
fn fallback_user_shell() -> &'static str {
    if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/bash"
    }
}

#[cfg_attr(windows, allow(dead_code))]
fn valid_user_shell_path(shell: &str) -> bool {
    if shell.is_empty()
        || !shell.starts_with('/')
        || !is_valid_shell(shell)
        || shell.chars().any(char::is_control)
    {
        return false;
    }

    let path = std::path::Path::new(shell);
    path.is_file() && is_executable_file(path)
}

#[cfg(unix)]
fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;

    path.metadata()
        .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
#[cfg_attr(windows, allow(dead_code))]
fn is_executable_file(path: &std::path::Path) -> bool {
    path.is_file()
}

/// 获取用户默认 shell 的完整路径；异常或被污染的 SHELL 回退到平台默认值。
#[cfg_attr(windows, allow(dead_code))]
fn get_user_shell() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|shell| valid_user_shell_path(shell))
        .unwrap_or_else(|| fallback_user_shell().to_string())
}

/// 构建 exec 行：引号保护 shell 路径，交还用户 shell 让其按默认规则加载 rc 配置。
#[cfg_attr(windows, allow(dead_code))]
fn build_exec_line(shell: &str, cwd: Option<&Path>) -> String {
    let quoted_shell = shell_single_quote(shell);

    match shell.rsplit('/').next().unwrap_or(shell) {
        "zsh" => cwd
            .map(|dir| {
                let command = format!(
                    "cd {} || exit 1; exec {} -i",
                    shell_single_quote(&dir.to_string_lossy()),
                    quoted_shell
                );
                format!("exec {} -lc {}", quoted_shell, shell_single_quote(&command))
            })
            .unwrap_or_else(|| format!("exec {quoted_shell} -l")),
        _ => format!("exec {quoted_shell}"),
    }
}

/// 构建 provider 命令行：通过用户 shell 的交互模式执行，确保 GUI 启动的终端也加载用户 PATH。
#[cfg_attr(windows, allow(dead_code))]
fn build_provider_command_line(shell: &str, config_path: &str, cwd: Option<&Path>) -> String {
    build_terminal_command_line(
        shell,
        &format!("claude --settings {}", shell_single_quote(config_path)),
        cwd,
    )
}

fn build_codex_command_line(shell: &str, cwd: Option<&Path>) -> String {
    build_terminal_command_line(shell, "codex", cwd)
}

fn build_terminal_command_line(shell: &str, provider_command: &str, cwd: Option<&Path>) -> String {
    let command = cwd
        .map(|dir| {
            format!(
                "cd {} && {provider_command}",
                shell_single_quote(&dir.to_string_lossy())
            )
        })
        .unwrap_or_else(|| provider_command.to_string());

    format!(
        "{} {} {}",
        shell_single_quote(shell),
        provider_command_flag_for_shell(shell),
        shell_single_quote(&command)
    )
}

#[cfg_attr(windows, allow(dead_code))]
fn provider_command_flag_for_shell(shell: &str) -> &'static str {
    match shell.rsplit('/').next().unwrap_or(shell) {
        "dash" | "sh" => "-c",
        "zsh" => "-lic",
        _ => "-ic",
    }
}

#[cfg_attr(windows, allow(dead_code))]
fn build_final_shell_cd_command(shell: &str, cwd: Option<&Path>) -> String {
    if matches!(shell.rsplit('/').next().unwrap_or(shell), "zsh") {
        return String::new();
    }

    cwd.map(|dir| {
        format!(
            "cd {} || exit 1\n",
            shell_single_quote(&dir.to_string_lossy())
        )
    })
    .unwrap_or_default()
}

#[cfg(target_os = "windows")]
fn try_get_version_wsl(
    tool: &str,
    distro: &str,
    force_shell: Option<&str>,
    force_shell_flag: Option<&str>,
) -> ShellProbe {
    use std::process::Command;

    // 防御性断言：tool 只能是预定义的值
    debug_assert!(VALID_TOOLS.contains(&tool), "unexpected tool name: {tool}");

    // 校验 distro 名称，防止命令注入
    if !is_valid_wsl_distro_name(distro) {
        return ShellProbe::NotFound(format!("[WSL:{distro}] invalid distro name"));
    }

    // 构建 Shell 脚本检测逻辑
    let (shell, flag, cmd) = if let Some(shell) = force_shell {
        // Defensive validation: never allow an arbitrary executable name here.
        if !is_valid_shell(shell) {
            return ShellProbe::NotFound(format!("[WSL:{distro}] invalid shell: {shell}"));
        }
        let shell = shell.rsplit('/').next().unwrap_or(shell);
        let flag = if let Some(flag) = force_shell_flag {
            if !is_valid_shell_flag(flag) {
                return ShellProbe::NotFound(format!("[WSL:{distro}] invalid shell flag: {flag}"));
            }
            flag
        } else {
            default_flag_for_shell(shell)
        };

        (shell.to_string(), flag, format!("{tool} --version"))
    } else {
        let cmd = if let Some(flag) = force_shell_flag {
            if !is_valid_shell_flag(flag) {
                return ShellProbe::NotFound(format!("[WSL:{distro}] invalid shell flag: {flag}"));
            }
            format!("\"${{SHELL:-sh}}\" {flag} '{tool} --version'")
        } else {
            // 兜底：自动尝试 -lic, -lc, -c
            format!(
                "\"${{SHELL:-sh}}\" -lic '{tool} --version' 2>/dev/null || \"${{SHELL:-sh}}\" -lc '{tool} --version' 2>/dev/null || \"${{SHELL:-sh}}\" -c '{tool} --version'"
            )
        };

        ("sh".to_string(), "-c", cmd)
    };

    let output = Command::new("wsl.exe")
        .args(["-d", distro, "--", &shell, flag, &cmd])
        .creation_flags(CREATE_NO_WINDOW)
        .output();

    match output {
        Ok(out) => {
            let stdout = decode_command_output(&out.stdout).trim().to_string();
            let stderr = decode_command_output(&out.stderr).trim().to_string();
            if out.status.success() {
                let raw = if stdout.is_empty() { &stderr } else { &stdout };
                if raw.is_empty() {
                    ShellProbe::NotFound(format!("[WSL:{distro}] {NOT_INSTALLED}"))
                } else {
                    ShellProbe::Found(extract_version(raw))
                }
            } else {
                let err = if stderr.is_empty() { stdout } else { stderr };
                // wsl.exe 透传的退出码不总可靠，故同时用 exit 127 与 "command not found"
                // 文本兜底判别"没装"；其余非零退出视作"装了但 --version 报错"。
                let not_found = err.is_empty()
                    || out.status.code() == Some(127)
                    || err.contains("command not found")
                    || err.contains("not found");
                if not_found {
                    ShellProbe::NotFound(format!("[WSL:{distro}] {NOT_INSTALLED}"))
                } else {
                    ShellProbe::FoundButFailed(format!(
                        "[WSL:{distro}] {}",
                        version_check_failure(out.status.code())
                    ))
                }
            }
        }
        Err(_) => {
            ShellProbe::NotFound(format!("[WSL:{distro}] version check could not be started"))
        }
    }
}

/// 非 Windows 平台的 WSL 版本检测存根
/// 注意：此函数实际上不会被调用，因为 `wsl_distro_from_path` 在非 Windows 平台总是返回 None。
/// 保留此函数是为了保持 API 一致性，防止未来重构时遗漏。
#[cfg(not(target_os = "windows"))]
fn try_get_version_wsl(
    _tool: &str,
    _distro: &str,
    _force_shell: Option<&str>,
    _force_shell_flag: Option<&str>,
) -> ShellProbe {
    ShellProbe::NotFound("WSL check not supported on this platform".to_string())
}

fn push_unique_path(paths: &mut Vec<std::path::PathBuf>, path: std::path::PathBuf) {
    if path.as_os_str().is_empty() {
        return;
    }

    if !paths.iter().any(|existing| existing == &path) {
        paths.push(path);
    }
}

fn push_env_single_dir(paths: &mut Vec<std::path::PathBuf>, value: Option<std::ffi::OsString>) {
    if let Some(raw) = value {
        push_unique_path(paths, std::path::PathBuf::from(raw));
    }
}

fn extend_from_path_list(
    paths: &mut Vec<std::path::PathBuf>,
    value: Option<std::ffi::OsString>,
    suffix: Option<&str>,
) {
    if let Some(raw) = value {
        for p in std::env::split_paths(&raw) {
            let dir = match suffix {
                Some(s) => p.join(s),
                None => p,
            };
            push_unique_path(paths, dir);
        }
    }
}

fn extend_from_cli_path_env(
    paths: &mut Vec<std::path::PathBuf>,
    value: Option<std::ffi::OsString>,
) {
    if let Some(raw) = value {
        for p in std::env::split_paths(&raw) {
            if should_skip_cli_path_env_dir(&p) {
                continue;
            }
            push_unique_path(paths, p);
        }
    }
}

fn should_skip_cli_path_env_dir(path: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        is_windows_app_execution_alias_dir(path)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        false
    }
}

#[cfg(target_os = "windows")]
fn is_windows_app_execution_alias_dir(path: &Path) -> bool {
    let normalized = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    normalized
        .trim_end_matches('\\')
        .ends_with("\\microsoft\\windowsapps")
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn push_env_child_dir(
    paths: &mut Vec<std::path::PathBuf>,
    value: Option<std::ffi::OsString>,
    child: &str,
) {
    if let Some(raw) = value {
        push_unique_path(paths, std::path::PathBuf::from(raw).join(child));
    }
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn extend_existing_child_search_paths(
    paths: &mut Vec<std::path::PathBuf>,
    base: &Path,
    suffix: Option<&str>,
) {
    if !base.exists() {
        return;
    }

    if let Ok(entries) = std::fs::read_dir(base) {
        for entry in entries.flatten() {
            let path = match suffix {
                Some(suffix) => entry.path().join(suffix),
                None => entry.path(),
            };
            if path.exists() {
                push_unique_path(paths, path);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn extend_windows_cli_manager_search_paths(paths: &mut Vec<std::path::PathBuf>, home: &Path) {
    push_env_single_dir(paths, std::env::var_os("PNPM_HOME"));
    push_env_child_dir(paths, std::env::var_os("VOLTA_HOME"), "bin");
    push_env_single_dir(paths, std::env::var_os("NVM_SYMLINK"));
    push_env_child_dir(paths, std::env::var_os("SCOOP"), "shims");
    push_env_child_dir(paths, std::env::var_os("SCOOP_GLOBAL"), "shims");

    if let Some(nvm_home) = std::env::var_os("NVM_HOME") {
        let nvm_home = std::path::PathBuf::from(nvm_home);
        push_unique_path(paths, nvm_home.clone());
        extend_existing_child_search_paths(paths, &nvm_home, None);
    }

    if let Some(appdata) = dirs::data_dir() {
        let nvm_home = appdata.join("nvm");
        push_unique_path(paths, nvm_home.clone());
        extend_existing_child_search_paths(paths, &nvm_home, None);
    }

    if !home.as_os_str().is_empty() {
        push_unique_path(paths, home.join("scoop").join("shims"));
    }

    if let Some(local_data) = dirs::data_local_dir() {
        push_unique_path(paths, local_data.join("pnpm"));
        push_unique_path(paths, local_data.join("Volta").join("bin"));
        push_unique_path(paths, local_data.join("Yarn").join("bin"));
    }

    let program_data = std::env::var_os("ProgramData")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("C:\\ProgramData"));
    push_unique_path(paths, program_data.join("scoop").join("shims"));
}

/// OpenCode install.sh 路径优先级（见 https://github.com/anomalyco/opencode README）:
///   $OPENCODE_INSTALL_DIR > $XDG_BIN_DIR > $HOME/bin > $HOME/.opencode/bin
/// 额外扫描 Bun 默认全局安装路径（~/.bun/bin）
/// 和 Go 安装路径（~/go/bin、$GOPATH/*/bin）。
fn opencode_extra_search_paths(
    home: &Path,
    opencode_install_dir: Option<std::ffi::OsString>,
    xdg_bin_dir: Option<std::ffi::OsString>,
    gopath: Option<std::ffi::OsString>,
) -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();

    push_env_single_dir(&mut paths, opencode_install_dir);
    push_env_single_dir(&mut paths, xdg_bin_dir);

    if !home.as_os_str().is_empty() {
        push_unique_path(&mut paths, home.join("bin"));
        push_unique_path(&mut paths, home.join(".opencode").join("bin"));
        push_unique_path(&mut paths, home.join(".bun").join("bin"));
        push_unique_path(&mut paths, home.join("go").join("bin"));
    }

    extend_from_path_list(&mut paths, gopath, Some("bin"));

    paths
}

fn tool_cli_executable_name(tool: &str) -> &str {
    // `agy` is the documented Antigravity CLI name. Do not probe
    // Antigravity.exe with `--version`: it is a desktop application and may
    // launch or mutate user state instead of behaving like a CLI.
    if tool == "antigravity" {
        "agy"
    } else {
        tool
    }
}

/// Grok's official installer writes the launcher to `$GROK_BIN_DIR` or, by
/// default, `~/.grok/bin`. Keep these ahead of generic npm/Node locations so
/// version probing and anchored updates can see the native distribution even
/// when the GUI process inherited a stale PATH.
fn grok_extra_search_paths(
    home: &Path,
    grok_bin_dir: Option<std::ffi::OsString>,
) -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();
    push_env_single_dir(&mut paths, grok_bin_dir);
    if !home.as_os_str().is_empty() {
        push_unique_path(&mut paths, home.join(".grok").join("bin"));
    }
    paths
}

fn tool_executable_candidates(tool: &str, dir: &Path) -> Vec<std::path::PathBuf> {
    let name = tool_cli_executable_name(tool);

    #[cfg(target_os = "windows")]
    {
        let extensionless = dir.join(name);
        let mut candidates = vec![
            dir.join(format!("{name}.cmd")),
            dir.join(format!("{name}.exe")),
        ];
        if windows_runnable_sibling_for_extensionless_tool(&extensionless).is_none() {
            candidates.push(extensionless);
        }
        candidates
    }

    #[cfg(not(target_os = "windows"))]
    {
        vec![dir.join(name)]
    }
}

fn extend_mise_node_search_paths(paths: &mut Vec<std::path::PathBuf>, home: &Path) {
    if home.as_os_str().is_empty() {
        return;
    }

    let mise_base = home.join(".local/share/mise");
    push_unique_path(paths, mise_base.join("shims"));

    let node_installs = mise_base.join("installs").join("node");
    if node_installs.exists() {
        if let Ok(entries) = std::fs::read_dir(&node_installs) {
            for entry in entries.flatten() {
                let bin_path = entry.path().join("bin");
                if bin_path.exists() {
                    push_unique_path(paths, bin_path);
                }
            }
        }
    }
}

/// 构建某工具的候选搜索目录（原生安装优先，PATH 兜底）。
/// 单探兜底 (`scan_cli_version`) 与全量枚举 (`enumerate_tool_installations`) 共用，
/// 确保两条路径看到的是同一组安装位置。
fn build_tool_search_paths(tool: &str) -> Vec<std::path::PathBuf> {
    let home = dirs::home_dir().unwrap_or_default();

    // 常见的安装路径（原生安装优先）
    let mut search_paths: Vec<std::path::PathBuf> = Vec::new();
    if tool == "grok" {
        let extra_paths = grok_extra_search_paths(&home, std::env::var_os("GROK_BIN_DIR"));
        for path in extra_paths {
            push_unique_path(&mut search_paths, path);
        }
    }
    if !home.as_os_str().is_empty() {
        push_unique_path(&mut search_paths, home.join(".local/bin"));
        push_unique_path(&mut search_paths, home.join(".npm-global/bin"));
        push_unique_path(&mut search_paths, home.join("n/bin"));
        push_unique_path(&mut search_paths, home.join(".volta/bin"));
        extend_mise_node_search_paths(&mut search_paths, &home);
    }

    #[cfg(target_os = "macos")]
    {
        push_unique_path(
            &mut search_paths,
            std::path::PathBuf::from("/opt/homebrew/bin"),
        );
        push_unique_path(
            &mut search_paths,
            std::path::PathBuf::from("/usr/local/bin"),
        );
        if tool == "hermes" {
            let python_base = home.join("Library").join("Python");
            if python_base.exists() {
                if let Ok(entries) = std::fs::read_dir(&python_base) {
                    for entry in entries.flatten() {
                        let bin_path = entry.path().join("bin");
                        if bin_path.exists() {
                            push_unique_path(&mut search_paths, bin_path);
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        push_unique_path(
            &mut search_paths,
            std::path::PathBuf::from("/usr/local/bin"),
        );
        push_unique_path(&mut search_paths, std::path::PathBuf::from("/usr/bin"));
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(appdata) = dirs::data_dir() {
            push_unique_path(&mut search_paths, appdata.join("npm"));
            if tool == "hermes" {
                let python_base = appdata.join("Python");
                if python_base.exists() {
                    if let Ok(entries) = std::fs::read_dir(&python_base) {
                        for entry in entries.flatten() {
                            let scripts_path = entry.path().join("Scripts");
                            if scripts_path.exists() {
                                push_unique_path(&mut search_paths, scripts_path);
                            }
                        }
                    }
                }
            }
        }
        if tool == "codex" {
            if let Some(local_data) = dirs::data_local_dir() {
                // Official Codex standalone installer exposes this bin directory
                // as a Junction to CODEX_HOME\packages\standalone\current\bin.
                push_unique_path(
                    &mut search_paths,
                    local_data
                        .join("Programs")
                        .join("OpenAI")
                        .join("Codex")
                        .join("bin"),
                );
            }
        }
        if tool == "antigravity" {
            if let Some(local_data) = dirs::data_local_dir() {
                // This is the documented `agy` CLI installation root. Desktop
                // application paths are intentionally not searched.
                push_unique_path(&mut search_paths, local_data.join("agy").join("bin"));
            }
        }
        if tool == "hermes" {
            if let Some(local_data) = dirs::data_local_dir() {
                let programs_python = local_data.join("Programs").join("Python");
                if programs_python.exists() {
                    if let Ok(entries) = std::fs::read_dir(&programs_python) {
                        for entry in entries.flatten() {
                            let scripts_path = entry.path().join("Scripts");
                            if scripts_path.exists() {
                                push_unique_path(&mut search_paths, scripts_path);
                            }
                        }
                    }
                }
            }
        }
        push_unique_path(
            &mut search_paths,
            std::path::PathBuf::from("C:\\Program Files\\nodejs"),
        );
        extend_windows_cli_manager_search_paths(&mut search_paths, &home);
    }

    let fnm_base = home.join(".local/state/fnm_multishells");
    if fnm_base.exists() {
        if let Ok(entries) = std::fs::read_dir(&fnm_base) {
            for entry in entries.flatten() {
                let bin_path = entry.path().join("bin");
                if bin_path.exists() {
                    push_unique_path(&mut search_paths, bin_path);
                }
            }
        }
    }

    let nvm_base = home.join(".nvm/versions/node");
    if nvm_base.exists() {
        if let Ok(entries) = std::fs::read_dir(&nvm_base) {
            for entry in entries.flatten() {
                let bin_path = entry.path().join("bin");
                if bin_path.exists() {
                    push_unique_path(&mut search_paths, bin_path);
                }
            }
        }
    }

    if tool == "opencode" {
        let extra_paths = opencode_extra_search_paths(
            &home,
            std::env::var_os("OPENCODE_INSTALL_DIR"),
            std::env::var_os("XDG_BIN_DIR"),
            std::env::var_os("GOPATH"),
        );

        for path in extra_paths {
            push_unique_path(&mut search_paths, path);
        }
    }

    let path_env = std::env::var_os("PATH");
    extend_from_cli_path_env(&mut search_paths, path_env);
    search_paths
}

#[cfg(target_os = "windows")]
fn is_windows_command_script(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn windows_runnable_sibling_for_extensionless_tool(path: &Path) -> Option<std::path::PathBuf> {
    if path.extension().is_some() {
        return None;
    }

    ["cmd", "exe"]
        .iter()
        .map(|ext| path.with_extension(ext))
        .find(|candidate| candidate.is_file())
}

#[cfg(target_os = "windows")]
fn run_windows_tool_version_command(
    tool_path: &Path,
    new_path: &str,
) -> std::io::Result<std::process::Output> {
    use std::process::Command;

    if is_windows_command_script(tool_path) {
        let path = tool_path.to_string_lossy();
        let command = format!("call {} --version", win_quote_path_for_batch(&path));
        let mut cmd = Command::new("cmd");
        return cmd
            .args(["/D", "/S", "/C"])
            .raw_arg(&command)
            .env("PATH", new_path)
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }

    Command::new(tool_path)
        .arg("--version")
        .env("PATH", new_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
}

/// 扫描常见路径查找 CLI（PATH 主命令未命中时的兜底单探）。
fn scan_cli_version(tool: &str) -> ShellProbe {
    #[cfg(not(target_os = "windows"))]
    use std::process::Command;

    let search_paths = build_tool_search_paths(tool);
    let current_path = std::env::var_os("PATH")
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();

    // Record the first nonzero `--version` status. It distinguishes an installed
    // but unrunnable tool from "not installed" without exposing tool-controlled output.
    let mut exec_diagnostic: Option<String> = None;

    for path in &search_paths {
        #[cfg(target_os = "windows")]
        let new_path = format!("{};{}", path.display(), current_path);

        #[cfg(not(target_os = "windows"))]
        let new_path = format!("{}:{}", path.display(), current_path);

        for tool_path in tool_executable_candidates(tool, path) {
            if !tool_path.exists() {
                continue;
            }

            #[cfg(target_os = "windows")]
            let output = run_windows_tool_version_command(&tool_path, &new_path);

            #[cfg(not(target_os = "windows"))]
            let output = {
                Command::new(&tool_path)
                    .arg("--version")
                    .env("PATH", &new_path)
                    .output()
            };

            if let Ok(out) = output {
                let stdout = decode_command_output(&out.stdout).trim().to_string();
                let stderr = decode_command_output(&out.stderr).trim().to_string();
                if out.status.success() {
                    let raw = if stdout.is_empty() { &stderr } else { &stdout };
                    if !raw.is_empty() {
                        return ShellProbe::Found(extract_version(raw));
                    }
                } else if exec_diagnostic.is_none() {
                    exec_diagnostic = Some(version_check_failure(out.status.code()));
                }
            }
        }
    }

    // 有诊断 = 找到了可执行文件但 --version 报错（装了跑不起来）；否则视作未安装。
    match exec_diagnostic {
        Some(detail) => ShellProbe::FoundButFailed(detail),
        None => ShellProbe::NotFound(NOT_INSTALLED.to_string()),
    }
}

/// 单个工具在系统中的一处安装，用于"多处安装互相打架"的冲突诊断。
/// 字段保持 snake_case（与 `ToolVersion` 一致），前端按同名字段读取。
#[derive(Debug, serde::Serialize)]
pub struct ToolInstallation {
    /// 候选入口路径（用户实际在 PATH 里看到/输入的那个，未解析软链）。
    path: String,
    /// `--version` 成功时解析出的版本号。
    version: Option<String>,
    /// `--version` 是否 exit 0（装了且能在当前环境跑起来）。
    runnable: bool,
    /// A stable, redacted version-check failure summary safe to render in the UI.
    error: Option<String>,
    /// 由路径前缀推断的安装来源（nvm/homebrew/...），驱动 UI 徽章。
    source: String,
    /// 是否为 PATH 解析到的那处（= 命令行默认，也是升级会作用的目标）。
    is_path_default: bool,
    /// canonicalize 解析后的真身路径(brew 形如 `Cellar/<formula>/...`、claude 原生形如
    /// `~/.local/share/claude/versions/...`),用于 `anchored_command_from_paths` 的真身
    /// 判定。`enumerate_tool_installations` 已经为去重算过一次,这里复用避免上游
    /// `installs_anchored_command` 再 canonicalize 一遍——消除冗余 syscall + 闭合
    /// "enumerate 与 anchor 看到同一真身"的一致性边界(否则两次 canonicalize 之间
    /// symlink 被换会让锚定指向不同真身)。`#[serde(skip)]` 不外露给前端。
    #[serde(skip)]
    real: std::path::PathBuf,
}

/// 由可执行文件路径前缀推断安装来源。纯字符串匹配、无副作用。
/// 顺序敏感：Homebrew 的 Cellar 真身要先于通用规则命中。
fn infer_install_source(path: &Path) -> &'static str {
    let s = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    if s.contains("/.nvm/") {
        "nvm"
    } else if s.contains("/homebrew/") || s.contains("/cellar/") {
        "homebrew"
    // `.volta` 是 macOS/Linux 默认安装(`~/.volta/bin`),`/volta/` 兜底覆盖
    // Windows 的 `%LOCALAPPDATA%\Volta\bin` / `%VOLTA_HOME%\bin`(无前导点)。
    } else if s.contains("/.volta/") || s.contains("/volta/") {
        "volta"
    } else if s.contains("fnm_multishells") {
        "fnm"
    } else if s.contains("/mise/") {
        "mise"
    } else if s.contains("/.bun/") {
        "bun"
    // pnpm 全局包目录: macOS 一般 `~/.local/share/pnpm`(已 normalize 到 `/pnpm/`)
    // 与 Windows `%LOCALAPPDATA%\pnpm` / `%PNPM_HOME%` 都命中 `/pnpm/`。
    } else if s.contains("/pnpm/") {
        "pnpm"
    } else if s.contains("/scoop/") {
        "scoop"
    } else if s.contains("/library/python")
        || s.contains("/scripts/")
        || s.contains("/site-packages/")
    {
        "pip"
    } else {
        "system"
    }
}

/// 从 shell 输出里挑出第一个绝对路径行（trim 后以 `/` 开头），跳过交互式登录 shell
/// （`-lic`）里 .zshrc 打印的欢迎语/提示符等噪音。canonicalize 由调用方做（碰 FS）。
#[cfg(not(target_os = "windows"))]
fn first_abs_path_line(raw: &str) -> Option<&str> {
    raw.lines().map(str::trim).find(|l| l.starts_with('/'))
}

/// 用与 `try_get_version` 相同的登录 shell 解析 PATH 默认命中的可执行文件路径，
/// canonicalize 后作为"命令行默认 / 升级目标"的锚点（与升级会作用的那处对齐）。
#[cfg(not(target_os = "windows"))]
fn resolve_path_default(tool: &str) -> Option<std::path::PathBuf> {
    use std::process::Command;
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| is_valid_shell(s))
        .unwrap_or_else(|| "sh".to_string());
    let flag = default_flag_for_shell(&shell);
    let out = Command::new(shell)
        .arg(flag)
        .arg(format!("command -v {tool}"))
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = decode_command_output(&out.stdout);
    // 不能死取第一行：交互式 .zshrc 可能先打印欢迎语（如 "🚀 Welcome back"），
    // command -v 的真实路径在其后；取第一个 `/` 开头的行才稳。
    let first = first_abs_path_line(&raw)?;
    std::fs::canonicalize(first).ok()
}

#[cfg(target_os = "windows")]
fn resolve_path_default(tool: &str) -> Option<std::path::PathBuf> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    let out = Command::new("cmd")
        .args(["/C", &format!("where {tool}")])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = decode_command_output(&out.stdout);
    let first = raw.lines().next()?.trim();
    if first.is_empty() {
        return None;
    }
    let path = Path::new(first);
    let preferred =
        windows_runnable_sibling_for_extensionless_tool(path).unwrap_or_else(|| path.to_path_buf());
    std::fs::canonicalize(preferred).ok()
}

/// 枚举工具在系统中的所有安装（不短路）。与 `scan_cli_version` 共用
/// `build_tool_search_paths`，但不在首个命中处停止——而是对每个去重后的真实
/// 可执行文件都跑一次 `--version`，从而能发现"升级写入 A 处、PATH 实际用 B 处"。
fn enumerate_tool_installations(tool: &str) -> Vec<ToolInstallation> {
    #[cfg(not(target_os = "windows"))]
    use std::process::Command;

    let search_paths = build_tool_search_paths(tool);
    let current_path = std::env::var_os("PATH")
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    let path_default = resolve_path_default(tool);

    let mut seen: std::collections::HashSet<std::path::PathBuf> = std::collections::HashSet::new();
    let mut installs: Vec<ToolInstallation> = Vec::new();

    for dir in &search_paths {
        #[cfg(target_os = "windows")]
        let new_path = format!("{};{}", dir.display(), current_path);
        #[cfg(not(target_os = "windows"))]
        let new_path = format!("{}:{}", dir.display(), current_path);

        for tool_path in tool_executable_candidates(tool, dir) {
            if !tool_path.exists() {
                continue;
            }
            // canonicalize 解析软链后去重：/opt/homebrew/bin/x → Cellar/...、nvm shim 等
            // 多个入口可能指向同一真实文件，只算一处安装。
            let real = std::fs::canonicalize(&tool_path).unwrap_or_else(|_| tool_path.clone());
            if !seen.insert(real.clone()) {
                continue;
            }

            #[cfg(target_os = "windows")]
            let output = run_windows_tool_version_command(&tool_path, &new_path);
            #[cfg(not(target_os = "windows"))]
            let output = Command::new(&tool_path)
                .arg("--version")
                .env("PATH", &new_path)
                .output();

            let (version, runnable, error) = match output {
                Ok(out) if out.status.success() => {
                    let stdout = decode_command_output(&out.stdout).trim().to_string();
                    let stderr = decode_command_output(&out.stderr).trim().to_string();
                    let raw = if stdout.is_empty() { stderr } else { stdout };
                    (Some(extract_version(&raw)), true, None)
                }
                Ok(out) => (
                    None,
                    false,
                    Some(format!(
                        "Version check failed (exit code: {})",
                        out.status
                            .code()
                            .map(|code| code.to_string())
                            .unwrap_or_else(|| "terminated".to_string())
                    )),
                ),
                Err(_) => (
                    None,
                    false,
                    Some("Version check could not be started".to_string()),
                ),
            };

            let is_path_default = path_default.as_ref() == Some(&real);
            let path_str = tool_path.display().to_string();
            let source = infer_install_source(&tool_path);

            installs.push(ToolInstallation {
                path: path_str,
                version,
                runnable,
                error,
                source: source.to_string(),
                is_path_default,
                // 复用上面 line ~1357 已 canonicalize 的真身,避免下游
                // installs_anchored_command 再 canonicalize 一遍同一文件。
                real: real.clone(),
            });
        }
    }

    // PATH 默认那处排最前，UI 一眼看到"命令行默认用的是哪处"。
    installs.sort_by_key(|i| std::cmp::Reverse(i.is_path_default));
    installs
}

/// 工具对应的 npm 包名（hermes 走自己的 CLI/installer，不在此表）。锚定升级据此拼 `npm i -g`。
/// 全平台共用一张表——Windows 锚定层(`anchored_command_from_paths` 的 windows 版)也读这里。
fn npm_package_for(tool: &str) -> Option<&'static str> {
    match tool {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "grok" => Some("@xai-official/grok"),
        "opencode" => Some("opencode-ai"),
        "openclaw" => Some("openclaw"),
        _ => None,
    }
}

/// 取路径的父目录(纯字符串截断,不碰 fs):`/a/b/npm` → `/a/b`、`C:\a\b\npm.cmd`
/// → `C:\a\b`、混合分隔符 `C:\a/b\npm` → `C:\a/b`。无父目录返回空串。
///
/// 平台无关:`\` 和 `/` 都识别,取两者最右出现位置。`Option<usize>` 的 Ord 让
/// `None < Some(_)`,所以 `rfind('\\').max(rfind('/'))` 自动取存在的那个、两者都
/// 存在时取靠右的——比 `or_else` 优先取一种正确(混合分隔符不会拿错父目录)。
/// 跨平台 fs separator 在两侧均接受,使 macOS/Linux 上的 cargo test 也能跑 Windows
/// 路径用例(`parent_dir_cases::mixed_separators_takes_rightmost`)。空串语义由上游
/// `sibling_bin` 的 `is_empty()` 检查转成 None → 锚定整体退化到静态兜底。
fn parent_dir(p: &str) -> String {
    match p.rfind('\\').max(p.rfind('/')) {
        Some(i) if i > 0 => p[..i].to_string(),
        _ => String::new(),
    }
}

/// 从 canonicalize 后的真身路径提取 Homebrew formula 名：
/// `/opt/homebrew/Cellar/gemini-cli/0.13.0/...` → `Some("gemini-cli")`。
/// 非 Cellar 路径（= 不是 formula，可能是 Homebrew 的 node 装的 npm 全局包）返回 None。
/// 关键区分：formula 即便内部用 node，真身也落在 `Cellar/<formula>/` 下；而 Homebrew
/// npm 全局包落在 `/opt/homebrew/lib/node_modules`（不含 Cellar）。两者升级命令不同。
#[cfg(not(target_os = "windows"))]
fn brew_formula_from_path(real: &str) -> Option<String> {
    let mut segs = real.split('/');
    while let Some(seg) = segs.next() {
        if seg.eq_ignore_ascii_case("Cellar") {
            return segs.next().filter(|s| !s.is_empty()).map(|s| s.to_string());
        }
    }
    None
}

/// xAI's native installer uses `~/.grok/bin` for its launchers and
/// `~/.grok/downloads/grok-<platform>` for the downloaded binary. The launcher
/// directory also covers the default Windows layout, where the executable is
/// copied instead of symlinked. Checking the real target additionally supports
/// a custom `$GROK_BIN_DIR` on POSIX, whose launcher still points into the
/// standard downloads directory.
fn is_grok_native_install(bin_path: &str, real_target: &str) -> bool {
    [bin_path, real_target].iter().any(|path| {
        let normalized = path.replace('\\', "/").to_ascii_lowercase();
        normalized.contains("/.grok/bin/") || normalized.contains("/.grok/downloads/grok-")
    })
}

/// Quote an executable path whenever it has characters with shell meaning.
/// Absolute, ordinary paths stay readable in the confirmation UI; whitespace,
/// control characters, backslashes, quotes, expansions, and POSIX operators are
/// single-quoted before they are embedded in `bash -c` input.
#[cfg(not(target_os = "windows"))]
fn quote_path_for_shell(p: &str) -> String {
    let needs_quote = p.chars().any(|c| {
        c.is_whitespace()
            || c.is_control()
            || matches!(
                c,
                '\\' | '\''
                    | '"'
                    | '$'
                    | '`'
                    | '!'
                    | '#'
                    | '~'
                    | '*'
                    | '?'
                    | '['
                    | ']'
                    | ';'
                    | '&'
                    | '|'
                    | '('
                    | ')'
                    | '<'
                    | '>'
            )
    });
    if needs_quote {
        shell_single_quote(p)
    } else {
        p.to_string()
    }
}

/// 锚定路径走 `.bat` 文件且**被 `call` 调用**,需要为 batch 特殊字符做两层防御:
///
/// **(1) `%` 经历两轮 percent expansion → 用 4 个 `%` 转义**。.bat 中字面 `%` 的
/// 标准转义是 `%%`,但 `call` 命令(Microsoft `call /?`:"percent (%) expansion is
/// performed on each parameter")**在 batch parser 处理完 `%%` → `%` 后自己再做一轮**。
/// 所以源 .bat 里写 `%%FOO%%`,batch 一轮变 `%FOO%`,call 二轮当成 variable reference
/// 又展开一次——要让最终 call 看到字面 `%FOO%` 必须写 `%%%%FOO%%%%`(一轮 → `%%FOO%%`,
/// 二轮 → `%FOO%` 字面)。这是 cmd 唯一**引号无法保护**的字符:引号内的 `%` 仍参与
/// 两轮 expansion。
///
/// **(2) token 边界 / escape 字符触发外层双引号**:`' '` `'&'` `'('` `')'` `'^'`
/// `';'` `'<'` `'>'` `'|'` `','` 任一出现即包引号。NTFS 允许这些字符出现在路径中,
/// 不包会让 cmd 把路径切成多 token、`^` 又会触发 escape;引号内它们是字面意义,
/// 而且 call 二次解析对引号内的它们也不会做特殊处理(`^` 在引号内失去 escape 作用,
/// token 边界字符在引号内是字面)。
///
/// `!`(delayed expansion)只在 `setlocal enabledelayedexpansion` 下生效——我们
/// .bat 头只有 `@echo off`、没开,所以不需要处理。`'` 在 cmd 中无特殊意义。
///
/// 镜像 POSIX `quote_path_for_shell` 的"轻量条件包装"语义:不含任何特殊字符就保持
/// 裸路径(命令展示更干净),否则用 `win_double_quote` 包并做必要转义。
#[cfg(target_os = "windows")]
fn win_quote_path_for_batch(p: &str) -> String {
    // `%` 经历两轮 expansion:.bat parser 一轮 + `call` 二轮(Microsoft `call /?`:
    // "percent (%) expansion is performed on each parameter")。要让 call 最终看到
    // 字面 `%` 需要 4 个 → `%%%%`(batch 一轮 → `%%`,call 二轮 → `%` 字面)。
    // 引号内仍参与两轮 expansion,所以这一步独立于外层引号、必须无条件做。
    let escaped = if p.contains('%') {
        p.replace('%', "%%%%")
    } else {
        p.to_string()
    };
    // 注:`needs_quote` 基于**原路径** `p` 判断,不能用 `escaped`——后者引入的 `%`
    // 字符不算"特殊触发字符",否则含 `%` 的路径会被错误地额外加引号。
    let needs_quote = p
        .chars()
        .any(|c| matches!(c, ' ' | '&' | '(' | ')' | '^' | ';' | '<' | '>' | '|' | ','));
    if needs_quote {
        win_double_quote(&escaped)
    } else {
        escaped
    }
}

/// Windows 版 sibling 推导:在 `<bin_path 父目录>` 下按 `ext_candidates` 顺序找
/// 第一个存在的 `<exe_basename>.<ext>` 文件,返回该绝对路径。
///
/// **与 POSIX `sibling_bin` 的关键区别:这里碰 fs**——Windows 上 npm/pnpm 的入口
/// 实际扩展名可能是 `.cmd` 也可能是 `.exe`(Node.js installer 装的是 `npm.cmd`、
/// 部分 pnpm 是 `pnpm.exe`),纯字符串拼接无法知道哪个真的存在,猜错会拼出
/// "GUI 执行时 file not found" 的命令。fs 检查放进 helper、单测用 tempdir 覆盖,
/// 让上层 `anchored_command_from_paths` 仍保持"接收已锚定路径"的接口形态。
///
/// **TOCTOU 是 by design**:预检 `is_file` 是为了让确认对话框展示真实命令字符串;
/// 检查到执行之间被外部进程(卸载器 / nvm switch / 杀软隔离)移走文件 → cmd /C
/// 报 ENOENT,toast 显示错误。不要在执行前再做二次预检——双重 syscall 也解决不了 race。
///
/// 候选扩展名顺序按工具 idiom:npm/pnpm 优先 `.cmd`(node 装的),volta 优先 `.exe`
/// (Volta 是 Rust 写的 native binary)。
///
/// **不用 `which::which_in` 的理由**:per-tool 扩展名优先级(volta 偏 `.exe`、npm/pnpm
/// 偏 `.cmd`)与 PATHEXT 的固定顺序不一致,而且只为这一处加 `which` 依赖收益不抵 audit
/// surface。`PathBuf::join` 让 separator 选择交给 std,避免 `format!("{dir}\\...")`
/// 硬编码 `\\` 在混合分隔符 bin_path 下产出丑陋路径。
///
/// 空 dir 或所有候选都不存在 → None,上游退化到静态命令,与 POSIX 路径同款语义。
#[cfg(target_os = "windows")]
fn sibling_bin_with_ext(
    bin_path: &str,
    exe_basename: &str,
    ext_candidates: &[&str],
) -> Option<String> {
    let dir = parent_dir(bin_path);
    if dir.is_empty() {
        return None;
    }
    let dir = std::path::PathBuf::from(dir);
    for ext in ext_candidates {
        let candidate = dir.join(format!("{exe_basename}.{ext}"));
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

/// 返回 `<bin_path 同目录>/<exe>` 的绝对路径。bin_path 是命令行命中的入口
/// (如 `/opt/homebrew/bin/gemini`、`~/.volta/bin/codex`),`exe` 是与之共处一个
/// bin 目录的另一个可执行(`brew` / `volta` / `bun` / `npm`)——这些包管理器
/// 都把自己的 cli 跟它们安装的命令并列放在同一个 bin 目录,所以"同目录推导"
/// 是可靠的绝对路径来源。
///
/// **dir 为空(bin_path 不含 `/`) → 返回 None**:此时无法推导出绝对路径,让上游
/// `anchored_command_from_paths` 整体退化为 None,调用方落到静态命令兜底——而非
/// 悄悄拼出 `npm i -g <pkg>` 这种依赖 PATH 的指令,违背"必须绝对路径"不变量。
/// 实际从 `enumerate_tool_installations` 走的 bin_path 都是 `Path::display()` 出
/// 来的绝对路径,这条防线不期望被触发,但闭合了 helper 与函数文档的语义一致。
#[cfg(not(target_os = "windows"))]
fn sibling_bin(bin_path: &str, exe: &str) -> Option<String> {
    let dir = parent_dir(bin_path);
    if dir.is_empty() {
        None
    } else {
        Some(format!("{dir}/{exe}"))
    }
}

/// Build an npm command anchored to the same Node installation as `bin_path`.
///
/// npm's POSIX launcher is normally a JavaScript file with an
/// `#!/usr/bin/env node` shebang. Calling npm by absolute path therefore does
/// not make it independent of PATH: `env` still needs to find `node`. GUI apps
/// commonly inherit only the system PATH, while nvm/fnm/mise keep Node in a
/// user directory. Prefixing npm's sibling directory makes both npm and its
/// transitive Node interpreter resolve to the installation we selected.
#[cfg(not(target_os = "windows"))]
fn anchored_npm_command(bin_path: &str, args: &str) -> Option<String> {
    let dir = parent_dir(bin_path);
    if dir.is_empty() {
        return None;
    }
    let npm = sibling_bin(bin_path, "npm")?;
    Some(format!(
        "PATH={}:\"$PATH\" {} {args}",
        shell_single_quote(&dir),
        quote_path_for_shell(&npm)
    ))
}

#[cfg(not(target_os = "windows"))]
fn anchored_official_update_command(tool: &str, bin_path: &str) -> Option<String> {
    official_update_args(tool).map(|args| format!("{} {args}", quote_path_for_shell(bin_path)))
}

#[cfg(target_os = "windows")]
fn anchored_official_update_command(tool: &str, bin_path: &str) -> Option<String> {
    official_update_args(tool).map(|args| format!("{} {args}", win_quote_path_for_batch(bin_path)))
}

/// 哪些工具的"官方 self-update"优先于包管理器升级（生成 `<tool> update || <pkg-mgr>`）。
///
/// **codex 刻意不在此列**：`codex update` 在 npm 安装上只是裸 `npm install -g
/// @openai/codex`（无 `@latest` / `--include=optional` / 不先卸载），却只检查 exit code、
/// 无条件打印 “Update ran successfully”。当 npm 把平台二进制 optional 依赖
/// `@openai/codex-<triple>` 漏装时它仍 **exit 0 假成功**，使外层 `||` 兜底被短路、损坏被
/// 成功 toast 掩盖（用户报告的 “Missing optional dependency” 即源于此）。因此 codex 一律走
/// npm 锚定升级；真正损坏（`runnable=false`）时由 `installs_anchored_command` 的门控改用
/// `codex_repair_command` 的 uninstall+install 自愈，而非交给 codex 自身的 self-update。
fn prefers_official_update(tool: &str, shell: LifecycleCommandShell) -> bool {
    match shell {
        LifecycleCommandShell::Posix => {
            matches!(tool, "claude" | "opencode" | "openclaw")
        }
        LifecycleCommandShell::WindowsBatch => {
            matches!(
                tool,
                // OpenCode 的 Windows `upgrade` 在 anomalyco/opencode#17295 修复前可能因
                // 安装方式探测失败弹交互 prompt（spawn npm.cmd 没传 shell:true）；静默
                // lifecycle 没有 stdin 会挂死，Windows 先锚到包管理器路径，等上游修了
                // 再把 opencode 加回这里。
                "claude" | "openclaw"
            )
        }
    }
}

/// Codex 平台分发包损坏的自愈命令。Codex 的 npm 包是「主包 `@openai/codex`（纯 JS
/// launcher）+ 平台二进制 optional 依赖 `@openai/codex-<triple>`」的分发模式（同 esbuild/swc）。
/// 当平台二进制缺失时 codex 跑不起来——`enumerate_tool_installations` 跑 `--version` 会拿到
/// “Missing optional dependency” 的非 0 退出，标记 `runnable=false`。此状态下普通
/// `npm i -g @pkg@latest` 是 **no-op**：npm 视 optional 依赖缺失为非致命，reify 又认为主包已是
/// 最新（外加半损坏留下的空 nested `node_modules` 残骸强化「tree 已满足」判断），不会补回平台
/// 二进制。唯一实测可靠的修复是先 `uninstall` 清掉残骸、再 `install` 装回完整的主包 + 平台二进制
/// （实测输出 `added 2 packages`）。
///
/// 锚定到与 codex 入口同目录的 npm，并把该目录放到每条 npm 命令的 PATH 首位，使 npm
/// 的 `#!/usr/bin/env node` 能找到同一安装下的 node，不依赖 GUI 非登录进程的 PATH。
/// `|| true` 让 uninstall 失败（如 nvm 上对半损坏包静默返回非 0）不触发外层 `set -e`
/// 中止，但随后的 install 若失败仍会被 `set -e` 捕获并上报给前端 toast。
///
/// **仅对会锚定到 sibling npm 的 node 管理器来源（nvm/fnm/mise/homebrew npm）生效**：
/// `runnable=false` 是宽信号（权限 / node 版本 / 任意 `--version` 失败皆可触发），非 npm
/// 全局安装各有自己的二进制分发与修复方式，无脑套 npm uninstall+install 会出错——Homebrew
/// formula（real 在 `Cellar/`）本应 `brew upgrade codex`，npm 够不到它反而旁路装第二份 npm
/// 全局 codex；Volta/Bun 本应 `volta install`/`bun add`，且 `~/.bun/bin` 下没有 npm、
/// `sibling_bin` 会拼出不存在的路径；system/未知来源无可靠 sibling npm。这些来源一律返回
/// None，让上游继续走 source-specific 的 `anchored_command_from_paths`。白名单与
/// `package_manager_anchored_command_from_paths` 的 sibling-npm 分支对齐。
/// 刻意**不**额外用 `inst.error` 文本确认「确系缺二进制」：enumerate 只保留 stderr 末尾 4 行，
/// 而 codex.js 抛错的 "Missing optional dependency" 行会被尾部 node stack `at ...` 行挤出窗口
/// （实测用户原始错误即如此），强加该条件反而漏修真实缺包；对 npm 全局安装，uninstall+install
/// 对各类损坏都是合理且不会更糟的修复。
#[cfg(not(target_os = "windows"))]
fn codex_repair_command(bin_path: &str, real: &str) -> Option<String> {
    // brew formula（real 在 Cellar）→ 不归 npm 管，交回 anchored 走 brew upgrade。
    if brew_formula_from_path(real).is_some() {
        return None;
    }
    // 只认会落到 sibling npm 的 node 管理器来源；volta/bun/system/未知交回 anchored。
    if !matches!(
        infer_install_source(Path::new(bin_path)),
        "nvm" | "fnm" | "mise" | "homebrew"
    ) {
        return None;
    }
    let pkg = "@openai/codex";
    let uninstall = anchored_npm_command(bin_path, &format!("uninstall -g {pkg}"))?;
    let install = anchored_npm_command(bin_path, &format!("i -g {pkg}@latest"))?;
    Some(format!("{uninstall} || true; {install}"))
}

/// Windows 暂不做平台分发自愈：Windows 上 codex 的破坏模式不同（EPERM 文件锁 / 版本 bump
/// 残留，见 openai/codex#21872、#19824），且 `.bat` 链的错误处理与 POSIX `set -e` 语义不同，
/// 需要单独设计；先在本问题实际发生的 POSIX 平台落地。返回 None → 上游走正常锚定命令。
#[cfg(target_os = "windows")]
fn codex_repair_command(_bin_path: &str, _real: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "windows"))]
fn package_manager_anchored_command_from_paths(
    tool: &str,
    bin_path: &str,
    real_target: &str,
) -> Option<String> {
    if let Some(formula) = brew_formula_from_path(real_target) {
        let brew = sibling_bin(bin_path, "brew")?;
        return Some(format!("{} upgrade {formula}", quote_path_for_shell(&brew)));
    }
    let pkg = npm_package_for(tool)?;
    match infer_install_source(Path::new(bin_path)) {
        "volta" => {
            let volta = sibling_bin(bin_path, "volta")?;
            return Some(format!("{} install {pkg}", quote_path_for_shell(&volta)));
        }
        "bun" => {
            let bun = sibling_bin(bin_path, "bun")?;
            return Some(format!(
                "{} add -g {pkg}@latest",
                quote_path_for_shell(&bun)
            ));
        }
        // 自带同级 npm 的 node 管理器：落到下面锚定到那处的 npm。
        "nvm" | "fnm" | "mise" | "homebrew" => {}
        // system / 未知来源通常没有同级 npm，不能拼 `<dir>/npm`。若工具有官方
        // self-update，上层会直接锚到 CLI 自身；否则返回 None 走静态兜底。
        _ => return None,
    }
    anchored_npm_command(bin_path, &format!("i -g {pkg}@latest"))
}

/// Protected POSIX routes prove that the selected executable and absolute
/// manager belong to the same global package installation. Unlike the ordinary
/// lifecycle resolver above, no source heuristic or tool-owned updater is enough.
#[cfg(not(target_os = "windows"))]
fn protected_posix_package_manager_command(tool: &str, bin_path: &str) -> Option<String> {
    let package = npm_package_for(tool)?;

    match infer_install_source(Path::new(bin_path)) {
        "volta" => {
            let volta = sibling_bin(bin_path, "volta")?;
            prove_posix_volta_package_ownership(tool, bin_path, package, Path::new(&volta))?;
            Some(format!(
                "{} install {package}",
                quote_path_for_shell(&volta)
            ))
        }
        "pnpm" => {
            let pnpm = sibling_bin(bin_path, "pnpm")?;
            prove_posix_pnpm_package_ownership(bin_path, package, Path::new(&pnpm))?;
            Some(format!(
                "{} add -g {package}@latest",
                quote_path_for_shell(&pnpm)
            ))
        }
        "nvm" | "fnm" | "mise" | "homebrew" => {
            let npm = sibling_bin(bin_path, "npm")?;
            prove_posix_npm_package_ownership(bin_path, package, Path::new(&npm))?;
            Some(format!(
                "{} i -g {package}@latest",
                quote_path_for_shell(&npm)
            ))
        }
        // Bun and unrecognized layouts do not provide enough fixed, local
        // ownership evidence for a protected link. Leave the update manual.
        _ => None,
    }
}

#[cfg(not(target_os = "windows"))]
fn posix_manager_output(manager: &Path, args: &[&str]) -> Option<String> {
    use std::process::Command;

    if !manager.is_absolute() || !manager.is_file() {
        return None;
    }
    let output = Command::new(manager).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    decode_command_output(&output.stdout)
        .lines()
        .map(str::trim)
        .rev()
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

#[cfg(not(target_os = "windows"))]
fn posix_canonical_package_root(root: &Path, expected_package: &str) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    let manifest = root.join("package.json");
    let contents = std::fs::read_to_string(manifest).ok()?;
    let package: serde_json::Value = serde_json::from_str(&contents).ok()?;
    (package.get("name").and_then(serde_json::Value::as_str) == Some(expected_package))
        .then_some(root)
}

#[cfg(not(target_os = "windows"))]
fn posix_selected_and_manager_share_bin(bin_path: &str, manager: &Path) -> Option<PathBuf> {
    // npm-style CLI entries are commonly symlinks into the package tree. Prove
    // the directory containing that entry rather than following the entry and
    // losing its global-bin relationship.
    let selected_bin = std::fs::canonicalize(Path::new(bin_path).parent()?).ok()?;
    let manager_bin = std::fs::canonicalize(manager.parent()?).ok()?;
    (selected_bin == manager_bin).then_some(selected_bin)
}

#[cfg(not(target_os = "windows"))]
fn prove_posix_npm_package_ownership(
    bin_path: &str,
    expected_package: &str,
    npm: &Path,
) -> Option<PathBuf> {
    posix_selected_and_manager_share_bin(bin_path, npm)?;
    let reported_root = posix_manager_output(npm, &["root", "-g", "--ignore-scripts"])?;
    let reported_root = std::fs::canonicalize(reported_root).ok()?;
    posix_canonical_package_root(&reported_root.join(expected_package), expected_package)
}

#[cfg(not(target_os = "windows"))]
fn prove_posix_pnpm_package_ownership(
    bin_path: &str,
    expected_package: &str,
    pnpm: &Path,
) -> Option<PathBuf> {
    let selected = posix_selected_and_manager_share_bin(bin_path, pnpm)?;
    let reported_bin = posix_manager_output(pnpm, &["bin", "-g"])?;
    let reported_bin = std::fs::canonicalize(reported_bin).ok()?;
    (selected.parent()? == reported_bin).then_some(())?;

    let reported_root = posix_manager_output(pnpm, &["root", "-g"])?;
    let reported_root = std::fs::canonicalize(reported_root).ok()?;
    posix_canonical_package_root(&reported_root.join(expected_package), expected_package)
}

#[cfg(not(target_os = "windows"))]
fn prove_posix_volta_package_ownership(
    tool: &str,
    bin_path: &str,
    expected_package: &str,
    volta: &Path,
) -> Option<PathBuf> {
    posix_selected_and_manager_share_bin(bin_path, volta)?;
    let resolved = posix_manager_output(volta, &["which", tool_cli_executable_name(tool)])?;
    posix_package_root_containing_executable(Path::new(&resolved), expected_package)
}

#[cfg(not(target_os = "windows"))]
fn posix_package_root_containing_executable(
    executable: &Path,
    expected_package: &str,
) -> Option<PathBuf> {
    let executable = std::fs::canonicalize(executable).ok()?;
    let mut ancestor = executable.parent();
    while let Some(dir) = ancestor {
        if let Some(root) = posix_canonical_package_root(dir, expected_package) {
            return Some(root);
        }
        ancestor = dir.parent();
    }
    None
}

/// 给定工具、原始 bin 路径（命令行命中的入口）、canonicalize 后的真身路径，
/// 推断"写回同一处"的锚定升级命令。**POSIX 版是纯函数（不碰 FS）**——真实 canonicalize
/// 由调用方做（`installs_anchored_command` 复用 enumerate 时算出的 `inst.real`),
/// 便于单测覆盖各包管理器分支。Windows 版同名函数因 sibling 扩展名歧义必须读 fs,
/// 是刻意保留的平台差异(详见 Windows 版本 doc)。
///
/// **关键不变量：返回的命令必须用绝对路径调用执行体；若执行体通过
/// `#!/usr/bin/env` 查找解释器，还必须把其同级 bin 目录显式放到 PATH 首位**。
/// 这条命令最终在 `run_tool_lifecycle_silently` 的非登录 `bash -c` 里执行——
/// GUI App 启动的进程 PATH 由 launchd / Windows Service / systemd 给,通常**不含**
/// `~/.local/bin` / `/opt/homebrew/bin` / `~/.volta/bin` 等用户级 bin 目录;而探测
/// 阶段 `try_get_version` 用的是 `$SHELL -lic`(登录+交互式,会读 .zshrc/.zprofile),
/// 两者 PATH 不对称。裸 `claude update` / `brew upgrade ...` 在 GUI 进程里大概率
/// `command not found`(exit 127)→ `set -e` 中止 → 用户看到失败 toast,锚定决策却
/// 已展示给用户"将写回原生那处"——欺骗性故障。
///
/// 判定顺序（命中即返回）：
/// ① Hermes → `<bin_path 绝对> update`;Hermes CLI 自己知道安装环境,避免 cc-switch
///    猜系统 `python3`/`python` 时撞上 Python 版本或 pyenv shim 问题。
/// ② Claude / Grok 原生安装器 → `<bin_path 绝对> update`；
///    bin_path 指向 launcher,launcher 内部 dispatch update 子命令。它不归 npm 管,
///    且在 PATH 里比 nvm/homebrew 更靠前,用 npm 升级会装到别处且被原生那份遮蔽。
/// ③ Homebrew formula（真身在 `Cellar/<formula>/`）→ `<bin_path 同目录>/brew upgrade <formula>`;
///    formula 由 Homebrew 拥有,避免 self-update 尝试改动包管理器管理的安装。
/// ④ 其余支持官方自升级的工具 → `<bin_path 绝对> update/upgrade || <原锚定包管理器命令>`；
///    Codex 的 self-update 只在部分 release 可用,所以保留 npm/brew/bun/volta fallback。
/// ⑤ 不支持官方自升级的 npm 全局包（例如非原生安装的 Grok Build）→ 锚定到
///    "那处 bin 目录的 npm"。
#[cfg(not(target_os = "windows"))]
fn anchored_command_from_paths(tool: &str, bin_path: &str, real_target: &str) -> Option<String> {
    let real_lower = real_target.to_ascii_lowercase();

    if tool == "hermes" {
        return anchored_official_update_command(tool, bin_path);
    }
    if tool == "claude"
        && (real_lower.contains("/.local/share/claude/")
            || real_lower.contains("/claude/versions/"))
    {
        return anchored_official_update_command(tool, bin_path);
    }
    if tool == "grok" && is_grok_native_install(bin_path, real_target) {
        return anchored_official_update_command(tool, bin_path);
    }
    let package_command = package_manager_anchored_command_from_paths(tool, bin_path, real_target);
    if brew_formula_from_path(real_target).is_some() {
        return package_command;
    }
    if prefers_official_update(tool, LifecycleCommandShell::Posix) {
        let update = anchored_official_update_command(tool, bin_path)?;
        return Some(match package_command {
            Some(fallback) => chain_update_commands(update, fallback, LifecycleCommandShell::Posix),
            None => update,
        });
    }
    package_command
}

#[cfg(target_os = "windows")]
fn package_manager_anchored_command_from_paths(tool: &str, bin_path: &str) -> Option<String> {
    let pkg = npm_package_for(tool)?;

    match infer_install_source(Path::new(bin_path)) {
        "volta" => {
            let volta = sibling_bin_with_ext(bin_path, "volta", &["exe", "cmd"])?;
            Some(format!(
                "{} install {pkg}",
                win_quote_path_for_batch(&volta)
            ))
        }
        "pnpm" => {
            let pnpm = sibling_bin_with_ext(bin_path, "pnpm", &["cmd", "exe"])?;
            Some(format!(
                "{} add -g {pkg}@latest",
                win_quote_path_for_batch(&pnpm)
            ))
        }
        // 普通目录的既有升级规划保留 sibling npm 兜底。受保护链接根不能
        // 调用这个分支，而是经 `protected_link_package_manager_command` 复核 npm
        // 的全局包根，避免把恰好同目录的 npm 误当成 OpenCode 的所有者。
        _ => {
            let npm = sibling_bin_with_ext(bin_path, "npm", &["cmd", "exe"])?;
            Some(format!(
                "{} i -g {pkg}@latest",
                win_quote_path_for_batch(&npm)
            ))
        }
    }
}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, PartialEq, Eq)]
struct PackageManifestIdentity {
    name: String,
    version: String,
}

#[cfg(target_os = "windows")]
fn package_manifest_identity(
    root: &Path,
    expected_package: &str,
) -> Result<PackageManifestIdentity, String> {
    let root_metadata = fs::symlink_metadata(root)
        .map_err(|_| "package_junction_restore_failed:source".to_string())?;
    if lifecycle_metadata_is_link(&root_metadata) || !root_metadata.is_dir() {
        return Err("package_junction_restore_failed:source".to_string());
    }

    let manifest = root.join("package.json");
    let manifest_metadata = fs::symlink_metadata(&manifest)
        .map_err(|_| "package_junction_restore_failed:manifest".to_string())?;
    if lifecycle_metadata_is_link(&manifest_metadata) || !manifest_metadata.is_file() {
        return Err("package_junction_restore_failed:manifest".to_string());
    }
    let contents = fs::read_to_string(manifest)
        .map_err(|_| "package_junction_restore_failed:manifest".to_string())?;
    let package: serde_json::Value = serde_json::from_str(&contents)
        .map_err(|_| "package_junction_restore_failed:manifest".to_string())?;
    let name = package
        .get("name")
        .and_then(serde_json::Value::as_str)
        .filter(|name| *name == expected_package)
        .ok_or_else(|| "package_junction_restore_failed:package".to_string())?;
    let version = package
        .get("version")
        .and_then(serde_json::Value::as_str)
        .filter(|version| !version.trim().is_empty())
        .ok_or_else(|| "package_junction_restore_failed:version".to_string())?;
    Ok(PackageManifestIdentity {
        name: name.to_string(),
        version: version.to_string(),
    })
}

#[cfg(target_os = "windows")]
fn package_junction_restore_plan(
    tool: &str,
    package_entry: &Path,
    package_snapshot: &ConfigLinkSnapshot,
    expected_package: &str,
) -> Option<PackageJunctionRestorePlan> {
    if tool != "codex"
        || !package_snapshot.entry_is_link
        || !junction::exists(package_entry).ok()?
    {
        return None;
    }

    let package_entry_parent_snapshot = snapshot_config_path(package_entry.parent()?).ok()??;
    let junction_target = junction::get_target(package_entry).ok()?;
    let target = fs::canonicalize(junction_target).ok()?;
    if !windows_paths_equal(&target, &package_snapshot.resolved_target) {
        return None;
    }
    let target_parent_snapshot = snapshot_config_path(target.parent()?).ok()??;
    let target_snapshot = snapshot_config_path(&target).ok()??;
    if package_entry_parent_snapshot.entry_is_link
        || target_parent_snapshot.entry_is_link
        || target_snapshot.entry_is_link
        || target_snapshot.resolved_target != target
        || canonical_package_root(&target, expected_package).as_deref() != Some(target.as_path())
    {
        return None;
    }

    Some(PackageJunctionRestorePlan {
        tool: tool.to_string(),
        package_entry: package_entry.to_path_buf(),
        target,
        expected_package: expected_package.to_string(),
        package_entry_parent_snapshot,
        target_parent_snapshot,
        target_snapshot,
    })
}

/// 受保护配置链接的 Windows 更新路由比普通目录更严格：Volta/pnpm 的目录布局
/// 本身可确认包管理器所有权；npm 则必须证明该 npm 的 `root -g` 正是 CLI shim
/// 对应的全局包根。npm 允许把最终包目录做成 Junction，但该目标不能与受保护配置
/// 目标重叠。绝不因一个同目录 npm.cmd 或无关 Junction 就授权更新。
#[cfg(target_os = "windows")]
struct ProtectedPackageManagerPlan {
    command: String,
    snapshots: Vec<ConfigLinkSnapshot>,
    package_junction_restore: Option<PackageJunctionRestorePlan>,
}

#[cfg(target_os = "windows")]
fn lifecycle_component_is_separate_from_protected_target(
    component: &Path,
    protected_config_target: Option<&Path>,
) -> Option<()> {
    let component = std::fs::canonicalize(component).ok()?;
    package_root_is_separate_from_protected_target(&component, protected_config_target)
}

#[cfg(target_os = "windows")]
fn protected_package_manager_snapshots(
    package_path: &Path,
    manager: &Path,
    bin_path: &Path,
    ownership_probe: PackageOwnershipProbe,
) -> Option<Vec<ConfigLinkSnapshot>> {
    let mut package_snapshot = snapshot_lifecycle_path(package_path).ok()??;
    package_snapshot.ownership_probe = Some(ownership_probe);
    let mut manager_snapshot = snapshot_lifecycle_path(manager).ok()??;
    let mut bin_snapshot = snapshot_lifecycle_path(bin_path).ok()??;
    // These paths authorize launch, but a successful global update may replace
    // the package root and CLI shim. Only the protected config link is invariant
    // across execution, so route evidence is intentionally pre-launch-only.
    package_snapshot.verify_after_execution = false;
    manager_snapshot.verify_after_execution = false;
    bin_snapshot.verify_after_execution = false;
    let snapshots = vec![package_snapshot, manager_snapshot, bin_snapshot];
    snapshots
        .iter()
        .all(|snapshot| verify_config_link_snapshot(snapshot).is_ok())
        .then_some(snapshots)
}

#[cfg(target_os = "windows")]
fn protected_link_package_manager_plan(
    tool: &str,
    bin_path: &str,
    protected_config_target: Option<&Path>,
) -> Option<ProtectedPackageManagerPlan> {
    protected_link_package_manager_plan_from_candidates(
        tool,
        bin_path,
        windows_npm_command_candidates(bin_path),
        protected_config_target,
    )
}

#[cfg(target_os = "windows")]
fn protected_link_package_manager_command(
    tool: &str,
    bin_path: &str,
    protected_config_target: Option<&Path>,
) -> Option<String> {
    protected_link_package_manager_plan(tool, bin_path, protected_config_target)
        .map(|plan| plan.command)
}

#[cfg(target_os = "windows")]
fn protected_link_package_manager_command_from_candidates(
    tool: &str,
    bin_path: &str,
    npm_candidates: Vec<PathBuf>,
    protected_config_target: Option<&Path>,
) -> Option<String> {
    protected_link_package_manager_plan_from_candidates(
        tool,
        bin_path,
        npm_candidates,
        protected_config_target,
    )
    .map(|plan| plan.command)
}

#[cfg(target_os = "windows")]
fn protected_link_package_manager_plan_from_candidates(
    tool: &str,
    bin_path: &str,
    npm_candidates: Vec<PathBuf>,
    protected_config_target: Option<&Path>,
) -> Option<ProtectedPackageManagerPlan> {
    let pkg = npm_package_for(tool)?;
    let source = infer_install_source(Path::new(bin_path));
    let protected_target = protected_config_target.map(Path::to_path_buf);

    match source {
        "volta" => {
            let volta = sibling_bin_with_ext(bin_path, "volta", &["exe", "cmd"])?;
            let package_root =
                prove_volta_package_ownership(tool, bin_path, pkg, Path::new(&volta))?;
            package_root_is_separate_from_protected_target(&package_root, protected_config_target)?;
            lifecycle_component_is_separate_from_protected_target(
                Path::new(&volta),
                protected_config_target,
            )?;
            lifecycle_component_is_separate_from_protected_target(
                Path::new(bin_path),
                protected_config_target,
            )?;
            let snapshots = protected_package_manager_snapshots(
                &package_root,
                Path::new(&volta),
                Path::new(bin_path),
                PackageOwnershipProbe::Volta {
                    tool: tool.to_string(),
                    bin_path: bin_path.to_string(),
                    expected_package: pkg.to_string(),
                    manager: PathBuf::from(&volta),
                    package_root: package_root.clone(),
                    protected_target: protected_target.clone(),
                },
            )?;
            return Some(ProtectedPackageManagerPlan {
                command: format!("{} install {pkg}", win_quote_path_for_batch(&volta)),
                snapshots,
                package_junction_restore: None,
            });
        }
        "pnpm" => {
            let pnpm = sibling_bin_with_ext(bin_path, "pnpm", &["cmd", "exe"])?;
            let package_root = prove_pnpm_package_ownership(bin_path, pkg, Path::new(&pnpm))?;
            package_root_is_separate_from_protected_target(&package_root, protected_config_target)?;
            lifecycle_component_is_separate_from_protected_target(
                Path::new(&pnpm),
                protected_config_target,
            )?;
            lifecycle_component_is_separate_from_protected_target(
                Path::new(bin_path),
                protected_config_target,
            )?;
            let snapshots = protected_package_manager_snapshots(
                &package_root,
                Path::new(&pnpm),
                Path::new(bin_path),
                PackageOwnershipProbe::Pnpm {
                    bin_path: bin_path.to_string(),
                    expected_package: pkg.to_string(),
                    manager: PathBuf::from(&pnpm),
                    package_root: package_root.clone(),
                    protected_target: protected_target.clone(),
                },
            )?;
            return Some(ProtectedPackageManagerPlan {
                command: format!("{} add -g {pkg}@latest", win_quote_path_for_batch(&pnpm)),
                snapshots,
                package_junction_restore: None,
            });
        }
        _ => {}
    }

    let (global_root, package_root) = npm_global_package_ownership_for_cli(bin_path, pkg)?;
    package_root_is_separate_from_protected_target(&package_root, protected_config_target)?;
    package_root_is_separate_from_protected_target(&global_root, protected_config_target)?;
    lifecycle_component_is_separate_from_protected_target(
        Path::new(bin_path),
        protected_config_target,
    )?;
    let npm = npm_candidates.into_iter().find(|candidate| {
        candidate.is_absolute()
            && npm_global_root_for_command(candidate).as_deref() == Some(global_root.as_path())
    })?;
    lifecycle_component_is_separate_from_protected_target(&npm, protected_config_target)?;
    let package_entry = Path::new(bin_path).parent()?.join("node_modules").join(pkg);
    let snapshots = protected_package_manager_snapshots(
        &package_entry,
        &npm,
        Path::new(bin_path),
        PackageOwnershipProbe::Npm {
            bin_path: bin_path.to_string(),
            expected_package: pkg.to_string(),
            manager: npm.clone(),
            global_root,
            package_root,
            protected_target,
        },
    )?;
    let package_junction_restore =
        package_junction_restore_plan(tool, &package_entry, snapshots.first()?, pkg);
    Some(ProtectedPackageManagerPlan {
        command: format!(
            "{} i -g {pkg}@latest",
            win_quote_path_for_batch(&npm.to_string_lossy())
        ),
        snapshots,
        package_junction_restore,
    })
}

#[cfg(target_os = "windows")]
fn package_root_is_separate_from_protected_target(
    package_root: &Path,
    protected_config_target: Option<&Path>,
) -> Option<()> {
    let Some(protected_target) = protected_config_target else {
        return Some(());
    };
    let protected_target = std::fs::canonicalize(protected_target).ok()?;
    (!path_is_within(package_root, &protected_target)
        && !path_is_within(&protected_target, package_root))
    .then_some(())
}

#[cfg(target_os = "windows")]
fn windows_paths_equal(left: &Path, right: &Path) -> bool {
    left.to_string_lossy().to_ascii_lowercase() == right.to_string_lossy().to_ascii_lowercase()
}

#[cfg(target_os = "windows")]
fn open_package_path_guard(path: &Path, reason: &str) -> Result<fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    const FILE_READ_ATTRIBUTES: u32 = 0x0080;
    fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| format!("package_junction_restore_failed:{reason}"))
}

#[cfg(target_os = "windows")]
fn copy_package_tree_no_follow(
    source: &Path,
    destination: &Path,
) -> Result<ConfigLinkEntryIdentity, String> {
    use std::io;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    fn copy_directory(
        source: &Path,
        destination: &Path,
        source_guard: fs::File,
        destination_guard: fs::File,
    ) -> Result<(), String> {
        let source_metadata = source_guard
            .metadata()
            .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
        let destination_metadata = destination_guard
            .metadata()
            .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
        if lifecycle_metadata_is_link(&source_metadata)
            || lifecycle_metadata_is_link(&destination_metadata)
            || !source_metadata.is_dir()
            || !destination_metadata.is_dir()
        {
            return Err("package_junction_restore_failed:reparse".to_string());
        }

        for entry in
            fs::read_dir(source).map_err(|_| "package_junction_restore_failed:copy".to_string())?
        {
            let entry = entry.map_err(|_| "package_junction_restore_failed:copy".to_string())?;
            let source_path = entry.path();
            let destination_path = destination.join(entry.file_name());
            let child_guard = open_package_path_guard(&source_path, "copy")?;
            let metadata = child_guard
                .metadata()
                .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
            if lifecycle_metadata_is_link(&metadata) {
                return Err("package_junction_restore_failed:reparse".to_string());
            }
            if metadata.is_dir() {
                fs::create_dir(&destination_path)
                    .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
                let destination_child_guard = open_package_path_guard(&destination_path, "copy")?;
                copy_directory(
                    &source_path,
                    &destination_path,
                    child_guard,
                    destination_child_guard,
                )?;
            } else if metadata.is_file() {
                let mut source_file = fs::OpenOptions::new()
                    .read(true)
                    .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(&source_path)
                    .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
                let opened_metadata = source_file
                    .metadata()
                    .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
                if lifecycle_metadata_is_link(&opened_metadata) || !opened_metadata.is_file() {
                    return Err("package_junction_restore_failed:reparse".to_string());
                }
                let mut destination_file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                    .open(&destination_path)
                    .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
                io::copy(&mut source_file, &mut destination_file)
                    .map_err(|_| "package_junction_restore_failed:copy".to_string())?;
            } else {
                return Err("package_junction_restore_failed:entry".to_string());
            }
        }
        Ok(())
    }

    let source_guard = open_package_path_guard(source, "source")?;
    let source_metadata = source_guard
        .metadata()
        .map_err(|_| "package_junction_restore_failed:source".to_string())?;
    if lifecycle_metadata_is_link(&source_metadata) || !source_metadata.is_dir() {
        return Err("package_junction_restore_failed:source".to_string());
    }
    if fs::symlink_metadata(destination).is_ok() {
        return Err("package_junction_restore_failed:staging".to_string());
    }
    fs::create_dir(destination)
        .map_err(|_| "package_junction_restore_failed:staging".to_string())?;
    let destination_guard = open_package_path_guard(destination, "staging")?;
    let destination_metadata = destination_guard
        .metadata()
        .map_err(|_| "package_junction_restore_failed:staging".to_string())?;
    let destination_identity = config_link_entry_identity(destination, &destination_metadata)?;
    copy_directory(source, destination, source_guard, destination_guard)?;
    Ok(destination_identity)
}

#[cfg(target_os = "windows")]
fn verify_normal_path_identity(
    path: &Path,
    expected_identity: &ConfigLinkEntryIdentity,
    reason: &str,
) -> Result<(), String> {
    let guard = open_package_path_guard(path, reason)?;
    let metadata = guard
        .metadata()
        .map_err(|_| format!("package_junction_restore_failed:{reason}"))?;
    if lifecycle_metadata_is_link(&metadata)
        || !metadata.is_dir()
        || &config_link_entry_identity(path, &metadata)? != expected_identity
    {
        return Err(format!("package_junction_restore_failed:{reason}"));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_package_delete_guard(path: &Path) -> Result<fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };

    const DELETE_ACCESS: u32 = 0x0001_0000;
    const FILE_READ_ATTRIBUTES: u32 = 0x0080;
    fs::OpenOptions::new()
        .access_mode(DELETE_ACCESS | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| "package_junction_restore_failed:cleanup".to_string())
}

#[cfg(target_os = "windows")]
fn delete_package_path_by_handle(file: fs::File) -> Result<(), String> {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };

    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    let deleted = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            &disposition as *const FILE_DISPOSITION_INFO as *const std::ffi::c_void,
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if deleted == 0 {
        return Err("package_junction_restore_failed:cleanup".to_string());
    }
    drop(file);
    Ok(())
}

#[cfg(target_os = "windows")]
fn remove_verified_normal_tree(
    path: &Path,
    expected_identity: &ConfigLinkEntryIdentity,
) -> Result<(), String> {
    fn remove_children(path: &Path, directory_guard: &fs::File) -> Result<(), String> {
        let metadata = directory_guard
            .metadata()
            .map_err(|_| "package_junction_restore_failed:cleanup".to_string())?;
        if lifecycle_metadata_is_link(&metadata) || !metadata.is_dir() {
            return Err("package_junction_restore_failed:cleanup_reparse".to_string());
        }

        for entry in
            fs::read_dir(path).map_err(|_| "package_junction_restore_failed:cleanup".to_string())?
        {
            let entry = entry.map_err(|_| "package_junction_restore_failed:cleanup".to_string())?;
            let child = entry.path();
            let child_guard = open_package_delete_guard(&child)?;
            let child_metadata = child_guard
                .metadata()
                .map_err(|_| "package_junction_restore_failed:cleanup".to_string())?;
            if lifecycle_metadata_is_link(&child_metadata) {
                return Err("package_junction_restore_failed:cleanup_reparse".to_string());
            }
            if child_metadata.is_dir() {
                remove_children(&child, &child_guard)?;
            } else if !child_metadata.is_file() {
                return Err("package_junction_restore_failed:cleanup_entry".to_string());
            }
            delete_package_path_by_handle(child_guard)?;
        }
        Ok(())
    }

    let root_guard = open_package_delete_guard(path)?;
    let metadata = root_guard
        .metadata()
        .map_err(|_| "package_junction_restore_failed:cleanup".to_string())?;
    if lifecycle_metadata_is_link(&metadata)
        || !metadata.is_dir()
        || &config_link_entry_identity(path, &metadata)? != expected_identity
    {
        return Err("package_junction_restore_failed:cleanup_identity".to_string());
    }
    remove_children(path, &root_guard)?;
    delete_package_path_by_handle(root_guard)
}

#[cfg(target_os = "windows")]
fn delete_verified_junction(
    path: &Path,
    expected_identity: &ConfigLinkEntryIdentity,
) -> Result<(), String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("package_junction_restore_failed:rollback".to_string()),
    };
    if !lifecycle_metadata_is_link(&metadata)
        || &config_link_entry_identity(path, &metadata)? != expected_identity
        || !junction::exists(path)
            .map_err(|_| "package_junction_restore_failed:rollback".to_string())?
    {
        return Err("package_junction_restore_failed:rollback".to_string());
    }
    junction::delete(path).map_err(|_| "package_junction_restore_failed:rollback".to_string())?;
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(metadata)
            if !lifecycle_metadata_is_link(&metadata)
                && metadata.is_dir()
                && config_link_entry_identity(path, &metadata)? == *expected_identity =>
        {
            fs::remove_dir(path).map_err(|_| "package_junction_restore_failed:rollback".to_string())
        }
        _ => Err("package_junction_restore_failed:rollback".to_string()),
    }
}

#[cfg(target_os = "windows")]
fn verify_package_junction(
    package_entry: &Path,
    target: &Path,
    expected_package: &str,
    expected_manifest: &PackageManifestIdentity,
) -> Result<(), String> {
    let entry_metadata = fs::symlink_metadata(package_entry)
        .map_err(|_| "package_junction_restore_failed:verify".to_string())?;
    if !lifecycle_metadata_is_link(&entry_metadata)
        || !junction::exists(package_entry)
            .map_err(|_| "package_junction_restore_failed:verify".to_string())?
    {
        return Err("package_junction_restore_failed:verify".to_string());
    }
    let resolved = fs::canonicalize(package_entry)
        .map_err(|_| "package_junction_restore_failed:verify".to_string())?;
    if !windows_paths_equal(&resolved, target)
        || package_manifest_identity(target, expected_package)? != *expected_manifest
    {
        return Err("package_junction_restore_failed:verify".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn verify_restored_package_junctions(plans: &[ToolLifecycleSafetyPlan]) -> Result<(), String> {
    for restore in plans
        .iter()
        .filter_map(|plan| plan.package_junction_restore.as_ref())
    {
        let manifest = package_manifest_identity(&restore.target, &restore.expected_package)
            .map_err(|_| {
                format!(
                    "tool_lifecycle_safety:package_junction_restore_failed:{}:{}",
                    restore.tool,
                    restore.package_entry.display()
                )
            })?;
        verify_package_junction(
            &restore.package_entry,
            &restore.target,
            &restore.expected_package,
            &manifest,
        )
        .map_err(|_| {
            format!(
                "tool_lifecycle_safety:package_junction_restore_failed:{}:{}",
                restore.tool,
                restore.package_entry.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn unique_restore_path(parent: &Path, label: &str) -> PathBuf {
    parent.join(format!(".ai-switch-{label}-{}", uuid::Uuid::new_v4()))
}

#[cfg(target_os = "windows")]
#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PackageJunctionRestoreFailpoint {
    AfterStaging,
    AfterTemporaryJunction,
    AfterTargetActivation,
    AfterSourceBackup,
    BeforeJunctionActivation,
}

#[cfg(target_os = "windows")]
fn restore_package_junction(
    plan: &PackageJunctionRestorePlan,
) -> Result<PackageJunctionRestoreReport, String> {
    restore_package_junction_with_failpoint(plan, None)
}

#[cfg(target_os = "windows")]
fn restore_package_junction_with_failpoint(
    plan: &PackageJunctionRestorePlan,
    failpoint: Option<PackageJunctionRestoreFailpoint>,
) -> Result<PackageJunctionRestoreReport, String> {
    for snapshot in [
        &plan.package_entry_parent_snapshot,
        &plan.target_parent_snapshot,
        &plan.target_snapshot,
    ] {
        verify_lifecycle_path_snapshot(snapshot)
            .map_err(|_| "package_junction_restore_failed:guard".to_string())?;
    }

    let entry_metadata = fs::symlink_metadata(&plan.package_entry)
        .map_err(|_| "package_junction_restore_failed:source".to_string())?;
    if lifecycle_metadata_is_link(&entry_metadata) {
        let manifest = package_manifest_identity(&plan.target, &plan.expected_package)?;
        verify_package_junction(
            &plan.package_entry,
            &plan.target,
            &plan.expected_package,
            &manifest,
        )?;
        return Ok(PackageJunctionRestoreReport {
            tool: plan.tool.clone(),
            package_entry: plan.package_entry.display().to_string(),
            target: plan.target.display().to_string(),
        });
    }
    if !entry_metadata.is_dir() {
        return Err("package_junction_restore_failed:source".to_string());
    }

    let source_identity = config_link_entry_identity(&plan.package_entry, &entry_metadata)?;
    let source_manifest = package_manifest_identity(&plan.package_entry, &plan.expected_package)?;
    let package_parent = plan
        .package_entry
        .parent()
        .ok_or_else(|| "package_junction_restore_failed:guard".to_string())?;
    let target_parent = plan
        .target
        .parent()
        .ok_or_else(|| "package_junction_restore_failed:guard".to_string())?;
    let staging = unique_restore_path(target_parent, "codex-stage");
    let target_backup = unique_restore_path(target_parent, "codex-target-backup");
    let source_backup = unique_restore_path(package_parent, "codex-source-backup");
    let temporary_junction = unique_restore_path(package_parent, "codex-junction");

    let cleanup_staging = |identity: &ConfigLinkEntryIdentity| {
        if let Err(cleanup_error) = remove_verified_normal_tree(&staging, identity) {
            log::warn!(
                "Codex package restoration could not clean staging {}: {cleanup_error}",
                staging.display()
            );
        }
    };

    let staging_identity = match copy_package_tree_no_follow(&plan.package_entry, &staging) {
        Ok(identity) => identity,
        Err(error) => {
            if let Ok(metadata) = fs::symlink_metadata(&staging) {
                if !lifecycle_metadata_is_link(&metadata) && metadata.is_dir() {
                    if let Ok(identity) = config_link_entry_identity(&staging, &metadata) {
                        cleanup_staging(&identity);
                    }
                }
            }
            return Err(error);
        }
    };
    let staged_manifest = match package_manifest_identity(&staging, &plan.expected_package) {
        Ok(manifest) => manifest,
        Err(error) => {
            cleanup_staging(&staging_identity);
            return Err(error);
        }
    };
    if staged_manifest != source_manifest {
        cleanup_staging(&staging_identity);
        return Err("package_junction_restore_failed:copy_verify".to_string());
    }
    if failpoint == Some(PackageJunctionRestoreFailpoint::AfterStaging) {
        cleanup_staging(&staging_identity);
        return Err("package_junction_restore_failed:test_staging".to_string());
    }

    if junction::create(&plan.target, &temporary_junction).is_err() {
        cleanup_staging(&staging_identity);
        return Err("package_junction_restore_failed:junction".to_string());
    }
    let temporary_metadata = match fs::symlink_metadata(&temporary_junction) {
        Ok(metadata) => metadata,
        Err(_) => {
            cleanup_staging(&staging_identity);
            return Err("package_junction_restore_failed:junction".to_string());
        }
    };
    let temporary_identity =
        match config_link_entry_identity(&temporary_junction, &temporary_metadata) {
            Ok(identity) => identity,
            Err(error) => {
                cleanup_staging(&staging_identity);
                return Err(error);
            }
        };
    let temporary_is_expected = lifecycle_metadata_is_link(&temporary_metadata)
        && junction::exists(&temporary_junction).unwrap_or(false)
        && fs::canonicalize(&temporary_junction)
            .map(|resolved| windows_paths_equal(&resolved, &plan.target))
            .unwrap_or(false);
    if !temporary_is_expected {
        if let Err(cleanup_error) =
            delete_verified_junction(&temporary_junction, &temporary_identity)
        {
            log::warn!(
                "Codex package restoration could not clean temporary Junction {}: {cleanup_error}",
                temporary_junction.display()
            );
        }
        cleanup_staging(&staging_identity);
        return Err("package_junction_restore_failed:junction".to_string());
    }
    if failpoint == Some(PackageJunctionRestoreFailpoint::AfterTemporaryJunction) {
        if let Err(cleanup_error) =
            delete_verified_junction(&temporary_junction, &temporary_identity)
        {
            log::warn!(
                "Codex package restoration could not clean temporary Junction {}: {cleanup_error}",
                temporary_junction.display()
            );
        }
        cleanup_staging(&staging_identity);
        return Err("package_junction_restore_failed:test_junction_prepare".to_string());
    }

    let mut target_moved = false;
    let mut target_activated = false;
    let mut source_moved = false;
    let mut junction_activated = false;
    let transaction = (|| -> Result<(), String> {
        verify_normal_path_identity(
            &plan.target,
            &plan.target_snapshot.entry_identity,
            "target_guard",
        )?;
        verify_normal_path_identity(&plan.package_entry, &source_identity, "source_guard")?;
        verify_normal_path_identity(&staging, &staging_identity, "staging_guard")?;
        fs::rename(&plan.target, &target_backup)
            .map_err(|_| "package_junction_restore_failed:target_backup".to_string())?;
        target_moved = true;
        verify_normal_path_identity(
            &target_backup,
            &plan.target_snapshot.entry_identity,
            "target_backup",
        )?;
        fs::rename(&staging, &plan.target)
            .map_err(|_| "package_junction_restore_failed:target_activate".to_string())?;
        target_activated = true;
        verify_normal_path_identity(&plan.target, &staging_identity, "target_activate")?;
        if failpoint == Some(PackageJunctionRestoreFailpoint::AfterTargetActivation) {
            return Err("package_junction_restore_failed:test_target".to_string());
        }
        verify_normal_path_identity(&plan.package_entry, &source_identity, "source_guard")?;
        fs::rename(&plan.package_entry, &source_backup)
            .map_err(|_| "package_junction_restore_failed:source_backup".to_string())?;
        source_moved = true;
        verify_normal_path_identity(&source_backup, &source_identity, "source_backup")?;
        if failpoint == Some(PackageJunctionRestoreFailpoint::AfterSourceBackup) {
            return Err("package_junction_restore_failed:test_source".to_string());
        }
        if failpoint == Some(PackageJunctionRestoreFailpoint::BeforeJunctionActivation) {
            return Err("package_junction_restore_failed:test_junction".to_string());
        }
        let temporary_metadata = fs::symlink_metadata(&temporary_junction)
            .map_err(|_| "package_junction_restore_failed:junction_activate".to_string())?;
        if !lifecycle_metadata_is_link(&temporary_metadata)
            || config_link_entry_identity(&temporary_junction, &temporary_metadata)?
                != temporary_identity
            || !junction::exists(&temporary_junction).unwrap_or(false)
        {
            return Err("package_junction_restore_failed:junction_activate".to_string());
        }
        fs::rename(&temporary_junction, &plan.package_entry)
            .map_err(|_| "package_junction_restore_failed:junction_activate".to_string())?;
        junction_activated = true;
        verify_package_junction(
            &plan.package_entry,
            &plan.target,
            &plan.expected_package,
            &source_manifest,
        )
    })();

    if let Err(error) = transaction {
        let mut rollback_failed = false;
        let junction_path = if junction_activated {
            &plan.package_entry
        } else {
            &temporary_junction
        };
        if let Err(rollback_error) = delete_verified_junction(junction_path, &temporary_identity) {
            rollback_failed = true;
            log::error!(
                "Codex package rollback could not remove Junction {}: {rollback_error}",
                junction_path.display()
            );
        }
        if source_moved {
            if verify_normal_path_identity(&source_backup, &source_identity, "rollback").is_err()
                || fs::rename(&source_backup, &plan.package_entry).is_err()
            {
                rollback_failed = true;
            }
        }
        if target_activated
            && (verify_normal_path_identity(&plan.target, &staging_identity, "rollback").is_err()
                || fs::rename(&plan.target, &staging).is_err())
        {
            rollback_failed = true;
        }
        if target_moved
            && (verify_normal_path_identity(
                &target_backup,
                &plan.target_snapshot.entry_identity,
                "rollback",
            )
            .is_err()
                || fs::rename(&target_backup, &plan.target).is_err())
        {
            rollback_failed = true;
        }
        if rollback_failed {
            return Err("package_junction_restore_failed:rollback".to_string());
        }
        if fs::symlink_metadata(&staging).is_ok() {
            cleanup_staging(&staging_identity);
        }
        return Err(error);
    }

    if let Err(error) = remove_verified_normal_tree(&source_backup, &source_identity) {
        log::warn!("Codex package Junction restored, but source backup cleanup failed: {error}");
    }
    if let Err(error) =
        remove_verified_normal_tree(&target_backup, &plan.target_snapshot.entry_identity)
    {
        log::warn!("Codex package Junction restored, but target backup cleanup failed: {error}");
    }

    Ok(PackageJunctionRestoreReport {
        tool: plan.tool.clone(),
        package_entry: plan.package_entry.display().to_string(),
        target: plan.target.display().to_string(),
    })
}

#[cfg(target_os = "windows")]
fn canonical_package_root(root: &Path, expected_package: &str) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    let manifest = root.join("package.json");
    let contents = std::fs::read_to_string(manifest).ok()?;
    let package: serde_json::Value = serde_json::from_str(&contents).ok()?;
    (package.get("name").and_then(serde_json::Value::as_str) == Some(expected_package))
        .then_some(root)
}

#[cfg(target_os = "windows")]
fn path_is_within(path: &Path, root: &Path) -> bool {
    // Windows filesystem paths are case-insensitive, while `Path::strip_prefix`
    // compares components byte-for-byte. Normalize only for this containment
    // comparison after both inputs have already been canonicalized.
    let path = path.to_string_lossy().to_ascii_lowercase();
    let root = root.to_string_lossy().to_ascii_lowercase();
    let path = Path::new(&path);
    let root = Path::new(&root);
    path == root || path.strip_prefix(root).is_ok()
}

/// Run a fixed read-only package-manager query through the system command
/// processor. Callers pass compile-time manager subcommands only; user-provided
/// values never reach this command string.
#[cfg(target_os = "windows")]
fn windows_manager_output(manager: &Path, args: &[&str]) -> Option<String> {
    use std::process::Command;

    if !manager.is_absolute() || !manager.is_file() {
        return None;
    }
    let command = format!(
        "call {} {}",
        win_quote_path_for_batch(&manager.to_string_lossy()),
        args.join(" ")
    );
    let output = Command::new(windows_cmd_path().ok()?)
        .args(["/D", "/S", "/C"])
        .raw_arg(&command)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    decode_command_output(&output.stdout)
        .lines()
        .map(str::trim)
        .rev()
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

#[cfg(target_os = "windows")]
fn canonical_package_root_containing_executable(
    executable: &Path,
    expected_package: &str,
) -> Option<PathBuf> {
    let executable = std::fs::canonicalize(executable).ok()?;
    let mut ancestor = executable.parent();
    while let Some(dir) = ancestor {
        if let Some(root) = canonical_package_root(dir, expected_package) {
            return Some(root);
        }
        ancestor = dir.parent();
    }
    None
}

/// Volta's public shim lives outside package directories, so it must identify its
/// selected executable itself. The returned executable is then tied to an exact
/// package manifest before the update route is allowed.
#[cfg(target_os = "windows")]
fn prove_volta_package_ownership(
    tool: &str,
    bin_path: &str,
    expected_package: &str,
    volta: &Path,
) -> Option<PathBuf> {
    let selected = std::fs::canonicalize(bin_path).ok()?;
    let manager_parent = std::fs::canonicalize(volta.parent()?).ok()?;
    (selected.parent()? == manager_parent).then_some(())?;
    let resolved = windows_manager_output(volta, &["which", tool_cli_executable_name(tool)])?;
    canonical_package_root_containing_executable(Path::new(&resolved), expected_package)
}

/// pnpm exposes both global roots needed to establish ownership. Its reported
/// global bin directory must contain the selected shim, while its reported global
/// package root must contain the exact expected package manifest.
#[cfg(target_os = "windows")]
fn prove_pnpm_package_ownership(
    bin_path: &str,
    expected_package: &str,
    pnpm: &Path,
) -> Option<PathBuf> {
    let selected = std::fs::canonicalize(bin_path).ok()?;
    let manager_parent = std::fs::canonicalize(pnpm.parent()?).ok()?;
    (selected.parent()? == manager_parent).then_some(())?;

    let reported_bin = windows_manager_output(pnpm, &["bin", "-g"])?;
    let reported_bin = std::fs::canonicalize(reported_bin).ok()?;
    (selected.parent()? == reported_bin).then_some(())?;

    let reported_root = windows_manager_output(pnpm, &["root", "-g"])?;
    let reported_root = std::fs::canonicalize(reported_root).ok()?;
    canonical_package_root(&reported_root.join(expected_package), expected_package)
}

#[cfg(target_os = "windows")]
fn npm_global_package_ownership_for_cli(bin_path: &str, pkg: &str) -> Option<(PathBuf, PathBuf)> {
    let bin_dir = Path::new(bin_path).parent()?;
    let global_entry = bin_dir.join("node_modules");
    let global_root = std::fs::canonicalize(&global_entry).ok()?;
    let package_entry = global_entry.join(pkg);

    // npm permits the final package entry to be a Junction (for example when a user
    // moves a large package to another drive). Prove that the entry's parent is still
    // owned by this exact global root, then validate the manifest through the entry.
    // Canonicalizing the package itself first and requiring its target to remain under
    // node_modules would incorrectly reject that supported layout.
    let package_parent = std::fs::canonicalize(package_entry.parent()?).ok()?;
    path_is_within(&package_parent, &global_root).then_some(())?;
    let package_root = canonical_package_root(&package_entry, pkg)?;
    Some((global_root, package_root))
}

/// Candidate npm launchers are always absolute filesystem paths. A candidate is
/// not trusted until `npm_global_root_for_command` proves it owns the selected
/// CLI's package directory.
#[cfg(target_os = "windows")]
fn windows_npm_command_candidates(bin_path: &str) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut add_from_dir = |dir: &Path| {
        for name in ["npm.cmd", "npm.exe"] {
            let candidate = dir.join(name);
            // `canonicalize` on Windows adds the `\\?\\` extended-path prefix,
            // which cmd.exe cannot reliably execute. Validate existence without
            // rewriting the command path; relative PATH entries are rejected by
            // the absolute-path check below.
            if candidate.is_absolute() && candidate.is_file() && !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
    };

    if let Some(dir) = Path::new(bin_path).parent() {
        add_from_dir(dir);
    }
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            add_from_dir(&dir);
        }
    }
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        add_from_dir(&PathBuf::from(program_files).join("nodejs"));
    }
    candidates
}

#[cfg(target_os = "windows")]
fn npm_global_root_for_command(npm: &Path) -> Option<PathBuf> {
    use std::process::Command;

    let npm = npm.to_string_lossy();
    let command = format!(
        "call {} root -g --ignore-scripts",
        win_quote_path_for_batch(&npm)
    );
    let output = Command::new(windows_cmd_path().ok()?)
        .args(["/D", "/S", "/C"])
        .raw_arg(&command)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }

    let raw = decode_command_output(&output.stdout);
    let root = raw
        .lines()
        .map(str::trim)
        .rev()
        .find(|line| !line.is_empty())?;
    std::fs::canonicalize(root).ok()
}

/// Windows 版锚定命令生成。对平台确认可静默运行的工具优先使用官方 CLI 自升级；
/// 对 npm/Volta/pnpm 这类可确认写回位置的安装，再接一个包管理器 fallback。不存在 brew/bun/claude-native
/// (Windows 没 Homebrew、Bun for Windows 仍 preview；Grok native 使用 PowerShell installer)。
/// Scoop/Chocolatey/winget/nvm-windows/MS Store node 都归 npm 类——它们都只是"如何装
/// node"的不同入口,全局包真正的 idiom 仍是 sibling `npm.cmd`。
///
/// **与 POSIX 版的语义差异**:POSIX 版是纯函数(不碰 fs),Windows 版通过
/// `sibling_bin_with_ext` 读 fs 来探明扩展名(`.cmd` vs `.exe`)——Node installer
/// 装 `.cmd`、Volta 装 `.exe`,纯字符串拼接无法消歧。这一平台差异**被刻意保留**:
/// 测试用 tempdir 隔离 fs,生产侧 TOCTOU 是 by design(见 `sibling_bin_with_ext` doc)。
///
/// `real_target` 维持与 POSIX 版的签名对称，并辅助识别 Grok native。若未来加 Scoop
/// persist 锚定(scoop 装的工具真身在 `<scoop_root>/persist/<app>/...`),也从这里取真身。
///
/// **关键不变量同 POSIX 版:返回的命令必须用绝对路径,不依赖 PATH**。Windows GUI
/// 进程 PATH 由 Service Control Manager / explorer.exe 给,通常不含用户 `%LOCALAPPDATA%`
/// 下的 Volta/pnpm 路径;`$SHELL -lic` 的探测时 PATH 与执行时 PATH 不对称。
///
/// 判定顺序(命中即返回):
/// ① hermes / Grok native → `<bin_path> update`;CLI 自己处理安装环境。
/// ② 支持官方自升级且 Windows 可安全静默执行的工具 → `<bin_path> update/upgrade || call <包管理器 fallback>`。
/// ③ 其余 npm 工具 → sibling `npm.cmd`/`.exe` i -g <pkg>@latest。
///
/// 包管理器 fallback 的 sibling 探测都通过 `sibling_bin_with_ext`(碰 fs):该处无候选
/// 扩展名存在时,支持官方自升级的工具仍返回 `<bin_path> update/upgrade`,其余工具
/// 才返 None 让上游兜回静态命令、`anchored=false`。
#[cfg(target_os = "windows")]
fn anchored_command_from_paths(tool: &str, bin_path: &str, real_target: &str) -> Option<String> {
    if tool == "hermes" {
        return anchored_official_update_command(tool, bin_path);
    }
    if tool == "grok" && is_grok_native_install(bin_path, real_target) {
        return anchored_official_update_command(tool, bin_path);
    }
    let package_command = package_manager_anchored_command_from_paths(tool, bin_path);
    if prefers_official_update(tool, LifecycleCommandShell::WindowsBatch) {
        let update = anchored_official_update_command(tool, bin_path)?;
        return Some(match package_command {
            Some(fallback) => {
                chain_update_commands(update, fallback, LifecycleCommandShell::WindowsBatch)
            }
            None => update,
        });
    }
    package_command
}

/// 从枚举结果里取"命令行实际命中的那处"：优先 `is_path_default`；否则（解析不到
/// PATH 默认、但只有一处）取唯一那处；多处且无默认标记 → None（无从锚定）。
///
/// 全平台共用——POSIX 和 Windows 版的 `anchored_command_from_paths` 都通过
/// `installs_anchored_command` 调它,取默认那处再 canonicalize 拿真身。
fn default_install(installs: &[ToolInstallation]) -> Option<&ToolInstallation> {
    installs.iter().find(|i| i.is_path_default).or_else(|| {
        if installs.len() == 1 {
            installs.first()
        } else {
            None
        }
    })
}

/// 基于已枚举的安装列表生成锚定升级命令（复用 enumerate 结果，避免二次探测）。
/// 读取 enumerate 时已 canonicalize 写入的 `inst.real`,**不再二次 canonicalize**——
/// 既消除冗余 syscall,也闭合"enumerate 与 anchor 看到同一真身"的一致性边界
/// (两次 canonicalize 之间 symlink 被换会让锚定指向不同真身)。
///
/// 全平台共用——`anchored_command_from_paths` 自身是 cfg 二选一(POSIX 五分支 /
/// Windows 三分支),这里只负责取默认那处 + 转发。
fn installs_anchored_command(tool: &str, installs: &[ToolInstallation]) -> Option<String> {
    let inst = default_install(installs)?;
    #[cfg(target_os = "windows")]
    if tool == "codex" {
        if let Some(command) = codex_standalone_update_command_for_installation(inst, None) {
            return Some(command);
        }
    }

    let real = inst.real.to_string_lossy();
    // Codex 平台分发包损坏自愈：主包在但平台二进制缺失时 codex 跑不起来
    // （runnable=false），此时正常锚定的 `npm i -g @latest` 是 no-op 修不好——改用
    // uninstall+install 重装补回平台二进制。**但仅限会锚定到 sibling npm 的 node 管理器
    // 来源**（codex_repair_command 内按 source/real 收窄，brew/volta/bun/system 交回下方
    // source-specific 锚定，避免误用 npm 重装）。runnable=true 的正常升级也走下方普通锚定
    // 路径（且因 codex 不在 prefers_official_update，不会再跑会假成功掩盖损坏的 `codex update`）。
    if tool == "codex" && !inst.runnable {
        if let Some(cmd) = codex_repair_command(&inst.path, &real) {
            return Some(cmd);
        }
    }
    anchored_command_from_paths(tool, &inst.path, &real)
}

/// 静态命令（= 平台可安全静默执行的官方 CLI 自升级 || `npm i -g <pkg>@latest` /
/// 官方 installer）。锚定探不到默认安装时回退到它；npm fallback 仍等同于
/// "装到 PATH 第一个 npm"的旧行为。
fn static_fallback_command_for(tool: &str, action: ToolLifecycleAction) -> String {
    tool_action_shell_command(tool, action).unwrap_or_default()
}

fn static_fallback_command(tool: &str) -> String {
    static_fallback_command_for(tool, ToolLifecycleAction::Update)
}

/// 新装(install)的命令:对有官方 installer 的工具走「上游推荐 || npm 兜底」短路链,
/// 其余工具透传到 install 静态命令。update fallback 会在平台可安全静默执行时
/// 优先跑官方 CLI 自升级,但 install 端不能先跑 `tool update`,
/// 否则“未安装时安装”的路径会多一次无效失败。
///
/// 设计理由:
/// - install 没有锚点可言(从无到有),但**有"上游推荐方式"这一事实** ——
///   Anthropic、xAI 和 SST(OpenCode)都已将自家 native installer 列为首推、把 npm 列为替代方式。
///   把这层认知补进来,让 install 表与 update 端的锚定决策树共用同一份"上游事实"。
/// - Hermes 使用官方 installer,避免用系统 Python/pip 安装时踩 Python >=3.11 与 pyenv
///   `python` shim 问题;更新路径若能锚定已安装 CLI,则走 `<hermes> update`。
///   **Hermes 没有 npm 包,install 端不享受 `||` 降级**——上游 installer 不可达就只能等。
/// - 对**有 npm 包**的工具(claude/grok/opencode),短路链(POSIX `||`)保证官方脚本不可达/
///   防火墙拦截时仍能装上,降级到裸 `npm i -g`。官方脚本本身不用 pipe,
///   所以这条路径在 WSL 的 `sh -c` 子 shell 中也不依赖外层 `pipefail`。
/// - Windows 上 Claude/OpenCode 原生不启用（对应 installer 都是 bash 脚本）；Grok
///   使用官方 PowerShell installer，并同样保留 npm fallback。WSL 作为 Linux 环境
///   复用这套 POSIX 安装优先级。
fn installer_with_npm_fallback(installer: &str, tool: &str) -> String {
    match npm_install_command_for(tool) {
        Some(npm) => chain_update_commands(
            installer.to_string(),
            npm.to_string(),
            LifecycleCommandShell::Posix,
        ),
        None => installer.to_string(),
    }
}

fn posix_install_command_for(tool: &str) -> String {
    match tool {
        "claude" => installer_with_npm_fallback(CLAUDE_INSTALL_UNIX, tool),
        "grok" => installer_with_npm_fallback(GROK_INSTALL_UNIX, tool),
        "opencode" => installer_with_npm_fallback(OPENCODE_INSTALL_UNIX, tool),
        "antigravity" => AGY_INSTALL_UNIX.to_string(),
        "hermes" => HERMES_INSTALL_UNIX.to_string(),
        _ => static_fallback_command_for(tool, ToolLifecycleAction::Install),
    }
}

#[cfg(not(target_os = "windows"))]
fn install_command_for(tool: &str) -> String {
    posix_install_command_for(tool)
}

/// 计算某工具的升级命令与"是否需确认"。全平台共用一份:
/// - **Windows + WSL 工具**(override 是 `\\wsl$\<distro>\...` UNC 路径)的升级规划
///   始终走 POSIX 静态命令、不锚定:锚定命令是 Windows 主机绝对路径,跨 `wsl.exe`
///   边界进入 distro 文件系统后完全无效;且 `enumerate_tool_installations` 不参与
///   WSL 文件系统、锚定无锚点。这一类显式短路到 `(unix_static, false, false)`,
///   前端不会弹确认。
///   **必须用 `wsl_tool_action_shell_command`(unix 版)而非 `static_fallback_command`**
///   ——后者读 `tool_action_shell_command`,Windows target 给 hermes 返回 PowerShell
///   installer,跨 wsl.exe 后不适用;`build_tool_action_line` 的 WSL 分支也用同一 wrapper,
///   保证 plan 展示给前端的命令与实际执行落 .bat 的命令一致。
/// - 其他平台与 Windows 原生工具走 `installs_anchored_command`:命中 → 锚定;
///   None(无默认 / sibling 不存在等)→ 静态兜底、`anchored=false`,
///   前端据此给"默认入口无法确定"诚实文案。
fn plan_command_for(tool: &str, installs: &[ToolInstallation]) -> (String, bool, bool) {
    if !supports_managed_lifecycle(tool) || !supports_foreground_update(tool) {
        return (String::new(), false, false);
    }

    #[cfg(target_os = "windows")]
    {
        if wsl_distro_for_tool(tool).is_some() {
            let cmd = wsl_tool_action_shell_command(tool, ToolLifecycleAction::Update)
                .unwrap_or_default();
            return (cmd, false, false);
        }
    }
    match installs_anchored_command(tool, installs) {
        Some(command) => (command, installs.len() >= 2, true),
        None => (static_fallback_command(tool), installs.len() >= 2, false),
    }
}

/// 多处安装是否构成"真冲突"：≥2 处，且(版本分歧 或 有的能跑有的跑不起来)。
/// 同版本装两份且都能跑不算冲突（不打扰用户）。诊断展示据此判定。
fn is_conflicting(installs: &[ToolInstallation]) -> bool {
    if installs.len() < 2 {
        return false;
    }
    let distinct_versions: std::collections::HashSet<&Option<String>> =
        installs.iter().map(|i| &i.version).collect();
    let runnable_mixed =
        installs.iter().any(|i| i.runnable) && installs.iter().any(|i| !i.runnable);
    distinct_versions.len() > 1 || runnable_mixed
}

/// 一次"探测工具安装分布"的结果：枚举到的所有安装 + 各项衍生判定。同时服务两条
/// 路径——诊断展示（`is_conflict`）与升级确认（`needs_confirmation`/`command`/`anchored`）。
/// 字段保持 snake_case（与 `ToolInstallation` 一致），前端按同名读取。
#[derive(Debug, serde::Serialize)]
pub struct ToolInstallationReport {
    tool: String,
    /// 该工具枚举到的所有安装。
    installs: Vec<ToolInstallation>,
    /// 严阈值：≥2 且(版本分歧或运行态混合)。诊断按钮/自动补诊据此展示冲突。
    is_conflict: bool,
    /// 宽阈值：≥2 处。升级确认据此弹窗（升级只动一处，任何多处都该让用户知情）。
    needs_confirmation: bool,
    /// 锚定后将执行的升级命令（仅展示；真正执行时后端会重新生成，不信任前端回传）。
    command: String,
    /// 是否成功锚定到某处具体安装。false = 退到裸 fallback 命令（无法确定命令行实际
    /// 命中哪处，或该处无同级 npm）；前端据此给出"默认入口无法确定"的诚实文案。
    anchored: bool,
}

/// 探测各工具的安装分布：枚举所有安装、标记冲突、生成锚定升级命令。只读、无副作用。
/// 诊断按钮、升级前确认、升级后补诊共用此命令，各取所需字段——避免对同一份枚举结果
/// 散落多套下游判定。
#[tauri::command]
pub async fn probe_tool_installations(
    tools: Vec<String>,
) -> Result<Vec<ToolInstallationReport>, String> {
    let requested = normalize_requested_tools(&tools);
    if requested.is_empty() {
        return Err("No supported tools selected".to_string());
    }
    tokio::task::spawn_blocking(move || {
        requested
            .into_iter()
            .map(|tool| {
                let installs = enumerate_tool_installations(tool);
                let (command, needs_confirmation, anchored) = plan_command_for(tool, &installs);
                let is_conflict = is_conflicting(&installs);
                ToolInstallationReport {
                    tool: tool.to_string(),
                    installs,
                    is_conflict,
                    needs_confirmation,
                    command,
                    anchored,
                }
            })
            .collect()
    })
    .await
    .map_err(|e| format!("probe task join error: {e}"))
}

#[cfg(target_os = "windows")]
fn wsl_distro_for_tool(tool: &str) -> Option<String> {
    let override_dir = match tool {
        "claude" => crate::settings::get_claude_override_dir(),
        "codex" => crate::settings::get_codex_override_dir(),
        "grok" => crate::settings::get_grok_override_dir(),
        "opencode" => crate::settings::get_opencode_override_dir(),
        "openclaw" => crate::settings::get_openclaw_override_dir(),
        "hermes" => crate::settings::get_hermes_override_dir(),
        _ => None,
    }?;

    wsl_distro_from_path(&override_dir)
}

/// 从 UNC 路径中提取 WSL 发行版名称
/// 支持 `\\wsl$\Ubuntu\...` 和 `\\wsl.localhost\Ubuntu\...` 两种格式
#[cfg(target_os = "windows")]
fn wsl_distro_from_path(path: &Path) -> Option<String> {
    use std::path::{Component, Prefix};
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return None;
    };
    match prefix.kind() {
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let server_name = server.to_string_lossy();
            if server_name.eq_ignore_ascii_case("wsl$")
                || server_name.eq_ignore_ascii_case("wsl.localhost")
            {
                let distro = share.to_string_lossy().to_string();
                if !distro.is_empty() {
                    return Some(distro);
                }
            }
            None
        }
        _ => None,
    }
}

/// 打开指定提供商的终端
///
/// 根据提供商配置的环境变量启动一个带有该提供商特定设置的终端
/// 无需检查是否为当前激活的提供商，任何提供商都可以打开终端
#[allow(non_snake_case)]
#[tauri::command]
pub async fn open_provider_terminal(
    state: State<'_, crate::store::AppState>,
    app: String,
    #[allow(non_snake_case)] providerId: String,
    cwd: Option<String>,
) -> Result<bool, String> {
    let app_type = AppType::from_str(&app).map_err(|e| e.to_string())?;
    let launch_cwd = resolve_launch_cwd(cwd)?;

    // 获取提供商配置
    let providers = ProviderService::list(state.inner(), app_type.clone())
        .map_err(|e| format!("获取提供商列表失败: {e}"))?;

    let provider = providers
        .get(&providerId)
        .ok_or_else(|| format!("提供商 {providerId} 不存在"))?;

    let config = &provider.settings_config;

    // Codex may use either a provider API key or OAuth material in auth.json.
    // Only provider-key launches receive OPENAI_API_KEY; OAuth launches explicitly
    // remove a stale inherited value from the new terminal process.
    if app_type == AppType::Codex {
        let api_key = extract_codex_terminal_api_key(config);
        launch_codex_terminal(api_key.as_deref(), launch_cwd.as_deref())
            .map_err(|e| format!("启动 Codex 终端失败: {e}"))?;
    } else {
        // Claude and Gemini retain their existing provider-settings launch flow.
        let env_vars = extract_env_vars_from_config(config, &app_type);
        launch_terminal_with_env(env_vars, &providerId, launch_cwd.as_deref())
            .map_err(|e| format!("启动终端失败: {e}"))?;
    }

    Ok(true)
}

fn extract_codex_terminal_api_key(config: &serde_json::Value) -> Option<String> {
    let obj = config.as_object()?;
    crate::codex_config::extract_codex_api_key(
        obj.get("auth"),
        obj.get("config").and_then(serde_json::Value::as_str),
    )
}

/// 从提供商配置中提取环境变量
fn extract_env_vars_from_config(
    config: &serde_json::Value,
    app_type: &AppType,
) -> Vec<(String, String)> {
    let mut env_vars = Vec::new();

    let Some(obj) = config.as_object() else {
        return env_vars;
    };

    // 处理 env 字段（Claude/Gemini 通用）
    if let Some(env) = obj.get("env").and_then(|v| v.as_object()) {
        for (key, value) in env {
            if let Some(str_val) = value.as_str() {
                env_vars.push((key.clone(), str_val.to_string()));
            }
        }

        // 处理 base_url: 根据应用类型添加对应的环境变量
        let base_url_key = match app_type {
            AppType::Claude | AppType::ClaudeDesktop => Some("ANTHROPIC_BASE_URL"),
            AppType::Gemini => Some("GOOGLE_GEMINI_BASE_URL"),
            _ => None,
        };

        if let Some(key) = base_url_key {
            if let Some(url_str) = env.get(key).and_then(|v| v.as_str()) {
                env_vars.push((key.to_string(), url_str.to_string()));
            }
        }
    }

    // Codex stores credentials as { auth: { OPENAI_API_KEY }, config }.
    if *app_type == AppType::Codex {
        if let Some(api_key) = obj
            .get("auth")
            .and_then(crate::codex_config::extract_codex_auth_api_key)
        {
            env_vars.push(("OPENAI_API_KEY".to_string(), api_key));
        }
    }

    // Gemini 使用 api_key 字段转换为 GEMINI_API_KEY
    if *app_type == AppType::Gemini {
        if let Some(api_key) = obj.get("api_key").and_then(|v| v.as_str()) {
            env_vars.push(("GEMINI_API_KEY".to_string(), api_key.to_string()));
        }
    }

    env_vars
}

fn resolve_launch_cwd(cwd: Option<String>) -> Result<Option<PathBuf>, String> {
    let Some(raw_path) = cwd.filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };

    if raw_path.contains('\n') || raw_path.contains('\r') {
        return Err("目录路径包含非法换行符".to_string());
    }

    let path = Path::new(&raw_path);
    if !path.exists() {
        return Err(format!("目录不存在: {raw_path}"));
    }

    let resolved = std::fs::canonicalize(path).map_err(|e| format!("解析目录失败: {e}"))?;
    if !resolved.is_dir() {
        return Err(format!("选择的路径不是文件夹: {}", resolved.display()));
    }

    // Strip Windows extended-length prefix that canonicalize produces,
    // as it can break batch scripts and other shell commands.
    // Special-case \\?\UNC\server\share -> \\server\share for network/WSL paths.
    #[cfg(target_os = "windows")]
    let resolved = {
        let s = resolved.to_string_lossy();
        if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
            PathBuf::from(format!(r"\\{unc}"))
        } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
            PathBuf::from(stripped)
        } else {
            resolved
        }
    };

    Ok(Some(resolved))
}

/// 创建临时配置文件并启动 claude 终端
/// 使用 --settings 参数传入提供商特定的 API 配置
fn launch_terminal_with_env(
    env_vars: Vec<(String, String)>,
    provider_id: &str,
    cwd: Option<&Path>,
) -> Result<(), String> {
    let temp_dir = std::env::temp_dir();
    let config_file = temp_dir.join(format!(
        "claude_{}_{}.json",
        provider_id,
        std::process::id()
    ));

    // 创建并写入配置文件
    write_claude_config(&config_file, &env_vars)?;

    #[cfg(target_os = "macos")]
    {
        launch_macos_terminal(&config_file, cwd)?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        launch_linux_terminal(&config_file, cwd)?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        launch_windows_terminal(&temp_dir, &config_file, cwd)?;
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    Err("不支持的操作系统".to_string())
}

#[cfg(target_os = "windows")]
fn build_windows_codex_terminal_command(
    api_key: Option<&str>,
    cwd: Option<&Path>,
) -> Result<std::process::Command, String> {
    let mut command = std::process::Command::new(windows_cmd_path()?);
    command
        .arg("/D")
        .arg("/K")
        .arg("codex")
        .creation_flags(CREATE_NEW_CONSOLE);
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    if let Some(api_key) = api_key {
        command.env("OPENAI_API_KEY", api_key);
    } else {
        // OAuth providers must not inherit a stale key from AIswitch+ itself.
        command.env_remove("OPENAI_API_KEY");
    }
    Ok(command)
}

#[cfg(target_os = "windows")]
fn launch_codex_terminal(api_key: Option<&str>, cwd: Option<&Path>) -> Result<(), String> {
    build_windows_codex_terminal_command(api_key, cwd)?
        .spawn()
        .map_err(|error| format!("启动 cmd 失败: {error}"))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn launch_codex_terminal(_api_key: Option<&str>, _cwd: Option<&Path>) -> Result<(), String> {
    Err("Codex 提供商终端当前仅支持 Windows".to_string())
}

#[cfg(target_os = "macos")]
#[allow(dead_code)]
fn launch_codex_terminal_macos_disabled(api_key: &str, cwd: Option<&Path>) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let temp_dir = std::env::temp_dir();
    let env_file = temp_dir.join(format!("cc_switch_codex_env_{}.sh", std::process::id()));
    let script_file = temp_dir.join(format!("cc_switch_codex_{}.sh", std::process::id()));
    let cleanup_files = || {
        let _ = std::fs::remove_file(&env_file);
        let _ = std::fs::remove_file(&script_file);
    };
    let env_content = format!("export OPENAI_API_KEY={}\n", shell_single_quote(api_key));
    if let Err(error) = std::fs::write(&env_file, env_content) {
        cleanup_files();
        return Err(format!("写入 Codex 环境文件失败: {error}"));
    }
    if let Err(error) = std::fs::set_permissions(&env_file, std::fs::Permissions::from_mode(0o600))
    {
        cleanup_files();
        return Err(format!("设置 Codex 环境文件权限失败: {error}"));
    }

    let shell = get_user_shell();
    let exec_line = build_exec_line(&shell, cwd);
    let final_cd_command = build_final_shell_cd_command(&shell, cwd);
    let provider_command = build_codex_command_line(&shell, cwd);
    let script_content = format!(
        r#"#!/usr/bin/env sh
trap 'rm -f "{env_file}" "{script_file}"' EXIT
. {quoted_env_file}
{provider_command}
{final_cd_command}
{exec_line}
"#,
        env_file = env_file.display(),
        script_file = script_file.display(),
        quoted_env_file = shell_single_quote(&env_file.to_string_lossy()),
        provider_command = provider_command,
        final_cd_command = final_cd_command,
        exec_line = exec_line,
    );
    if let Err(error) = std::fs::write(&script_file, script_content) {
        cleanup_files();
        return Err(format!("写入 Codex 启动脚本失败: {error}"));
    }
    if let Err(error) =
        std::fs::set_permissions(&script_file, std::fs::Permissions::from_mode(0o755))
    {
        cleanup_files();
        return Err(format!("设置 Codex 启动脚本权限失败: {error}"));
    }

    let preferred = crate::settings::get_preferred_terminal();
    let terminal = preferred.as_deref().unwrap_or("terminal");
    let result = match terminal {
        "iterm2" => launch_macos_iterm2(&script_file),
        "warp" => launch_macos_warp(&script_file),
        "alacritty" => launch_macos_open_app("Alacritty", &script_file, true),
        "kitty" => launch_macos_open_app("kitty", &script_file, false),
        "ghostty" => launch_macos_ghostty(&script_file),
        "wezterm" => launch_macos_open_app("WezTerm", &script_file, true),
        "kaku" => launch_macos_open_app("Kaku", &script_file, true),
        _ => launch_macos_terminal_app(&script_file),
    };
    let result = if result.is_err() && terminal != "terminal" {
        log::warn!(
            "首选终端 {} 启动失败，回退到 Terminal.app: {:?}",
            terminal,
            result.as_ref().err()
        );
        launch_macos_terminal_app(&script_file)
    } else {
        result
    };

    if result.is_err() {
        cleanup_files();
    }

    result
}

/// 写入 claude 配置文件
fn write_claude_config(
    config_file: &std::path::Path,
    env_vars: &[(String, String)],
) -> Result<(), String> {
    let mut config_obj = serde_json::Map::new();
    let mut env_obj = serde_json::Map::new();

    for (key, value) in env_vars {
        env_obj.insert(key.clone(), serde_json::Value::String(value.clone()));
    }

    config_obj.insert("env".to_string(), serde_json::Value::Object(env_obj));

    let config_json =
        serde_json::to_string_pretty(&config_obj).map_err(|e| format!("序列化配置失败: {e}"))?;

    std::fs::write(config_file, config_json).map_err(|e| format!("写入配置文件失败: {e}"))
}

/// macOS: 根据用户首选终端启动
#[cfg(target_os = "macos")]
fn launch_macos_terminal(config_file: &std::path::Path, cwd: Option<&Path>) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let preferred = crate::settings::get_preferred_terminal();
    let terminal = preferred.as_deref().unwrap_or("terminal");

    let shell = get_user_shell();
    let exec_line = build_exec_line(&shell, cwd);
    let final_cd_command = build_final_shell_cd_command(&shell, cwd);

    let temp_dir = std::env::temp_dir();
    let script_file = temp_dir.join(format!("cc_switch_launcher_{}.sh", std::process::id()));
    let config_path = config_file.to_string_lossy();
    let provider_command = build_provider_command_line(&shell, &config_path, cwd);

    // Write the shell script to a temp file
    // 脚本使用 POSIX sh 语法确保可移植性，exec 行切换到用户交互式 shell
    let script_content = format!(
        r#"#!/usr/bin/env sh
trap 'rm -f "{config_path}" "{script_file}"' EXIT
echo "Using provider-specific claude config:"
echo "{config_path}"
{provider_command}
{final_cd_command}
{exec_line}
"#,
        config_path = config_path,
        script_file = script_file.display(),
        provider_command = provider_command,
        final_cd_command = final_cd_command,
        exec_line = exec_line,
    );

    std::fs::write(&script_file, &script_content).map_err(|e| format!("写入启动脚本失败: {e}"))?;

    // Make script executable
    std::fs::set_permissions(&script_file, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("设置脚本权限失败: {e}"))?;

    // Try the preferred terminal first, fall back to Terminal.app if it fails
    // Note: Kitty doesn't need the -e flag, others do
    let result = match terminal {
        "iterm2" => launch_macos_iterm2(&script_file),
        "warp" => launch_macos_warp(&script_file),
        "alacritty" => launch_macos_open_app("Alacritty", &script_file, true),
        "kitty" => launch_macos_open_app("kitty", &script_file, false),
        "ghostty" => launch_macos_ghostty(&script_file),
        "wezterm" => launch_macos_open_app("WezTerm", &script_file, true),
        "kaku" => launch_macos_open_app("Kaku", &script_file, true),
        _ => launch_macos_terminal_app(&script_file),
    };

    // If preferred terminal fails and it's not the default, try Terminal.app as fallback
    if result.is_err() && terminal != "terminal" {
        log::warn!(
            "首选终端 {} 启动失败，回退到 Terminal.app: {:?}",
            terminal,
            result.as_ref().err()
        );
        return launch_macos_terminal_app(&script_file);
    }

    result
}

/// Escape a value as an AppleScript string literal.
#[cfg(target_os = "macos")]
fn applescript_string_literal(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Build the launcher command literal used by AppleScript.
#[cfg(target_os = "macos")]
fn applescript_launcher_command(script_file: &std::path::Path) -> String {
    applescript_string_literal(&format!(
        "sh {}",
        shell_single_quote(&script_file.to_string_lossy())
    ))
}

/// Build a launcher command that replaces the terminal-created shell session.
#[cfg(target_os = "macos")]
fn applescript_exec_launcher_command(script_file: &std::path::Path) -> String {
    applescript_string_literal(&format!(
        "exec sh {}",
        shell_single_quote(&script_file.to_string_lossy())
    ))
}

/// macOS: Terminal.app AppleScript.
/// A cold `activate` creates a default empty window before `do script` opens the command session.
/// Use `launch` for cold starts so `do script` can create the only new session without reusing restored windows.
#[cfg(target_os = "macos")]
fn build_macos_terminal_applescript(script_file: &std::path::Path) -> String {
    format!(
        r#"set launcher_script to {launcher}
set was_running to application "Terminal" is running
tell application "Terminal"
    if was_running then
        activate
        do script launcher_script
    else
        launch
        do script launcher_script
        activate
    end if
end tell"#,
        launcher = applescript_exec_launcher_command(script_file)
    )
}

/// Run AppleScript through `osascript -e` with shared error handling.
#[cfg(target_os = "macos")]
fn run_terminal_osascript(applescript: &str, terminal_label: &str) -> Result<(), String> {
    use std::process::Command;

    let output = Command::new("osascript")
        .arg("-e")
        .arg(applescript)
        .output()
        .map_err(|e| format!("执行 osascript 失败: {e}"))?;

    if !output.status.success() {
        let stderr = decode_command_output(&output.stderr);
        return Err(format!(
            "{terminal_label} 执行失败 (exit code: {:?}): {}",
            output.status.code(),
            stderr
        ));
    }

    Ok(())
}

/// macOS: Terminal.app
#[cfg(target_os = "macos")]
fn launch_macos_terminal_app(script_file: &std::path::Path) -> Result<(), String> {
    run_terminal_osascript(
        &build_macos_terminal_applescript(script_file),
        "Terminal.app",
    )
}

/// macOS: iTerm2
#[cfg(target_os = "macos")]
fn build_macos_iterm2_applescript(script_file: &std::path::Path) -> String {
    format!(
        r#"set launcher_script to {launcher}
set was_running to application "iTerm" is running
tell application "iTerm"
    if was_running then
        activate
        if (count of windows) = 0 then
            create window with default profile
        else
            tell current window
                create tab with default profile
            end tell
        end if
    else
        activate
        set waited to 0
        repeat while (count of windows) = 0
            delay 0.1
            set waited to waited + 1
            if waited >= 30 then exit repeat
        end repeat
        if (count of windows) = 0 then
            create window with default profile
        end if
    end if
    tell current session of current window
        write text launcher_script
    end tell
end tell"#,
        launcher = applescript_exec_launcher_command(script_file)
    )
}

/// macOS: iTerm2
#[cfg(target_os = "macos")]
fn launch_macos_iterm2(script_file: &std::path::Path) -> Result<(), String> {
    run_terminal_osascript(&build_macos_iterm2_applescript(script_file), "iTerm2")
}

/// Keep the launcher path inside a `sh -c` string.
/// A bare `.sh` passed through `open --args` may also be opened as a document.
#[cfg(target_os = "macos")]
fn build_macos_dash_c_command(script_file: &std::path::Path) -> String {
    format!(
        "exec sh {}",
        shell_single_quote(&script_file.to_string_lossy())
    )
}

/// macOS: Ghostty.
/// Warm starts use AppleScript to create one command window.
/// Cold starts use `initial-command` so the first default surface runs the launcher.
/// Do not use `initial-window=false` plus `new window`: cold launch can still create the default window first.
#[cfg(target_os = "macos")]
fn build_macos_ghostty_applescript(script_file: &std::path::Path) -> String {
    format!(
        r#"set launcher_command to {launcher}
set was_running to application "Ghostty" is running
if was_running then
    tell application "Ghostty"
        new window with configuration {{command:launcher_command}}
    end tell
else
    do shell script "open -na Ghostty --args --quit-after-last-window-closed=true " & quoted form of ("--initial-command=" & launcher_command)
end if
"#,
        launcher = applescript_launcher_command(script_file)
    )
}

/// macOS: Ghostty
#[cfg(target_os = "macos")]
fn launch_macos_ghostty(script_file: &std::path::Path) -> Result<(), String> {
    match run_terminal_osascript(&build_macos_ghostty_applescript(script_file), "Ghostty") {
        Ok(()) => Ok(()),
        Err(applescript_error) => {
            log::warn!(
                "Ghostty AppleScript launch failed, falling back to open -na: {applescript_error}"
            );
            launch_macos_open_app("Ghostty", script_file, true)
        }
    }
}

/// macOS: 使用 open -na 启动支持 --args 参数的终端（Alacritty/Kitty/WezTerm/Kaku）
#[cfg(target_os = "macos")]
fn launch_macos_open_app(
    app_name: &str,
    script_file: &std::path::Path,
    use_e_flag: bool,
) -> Result<(), String> {
    use std::process::Command;

    let mut cmd = Command::new("open");
    cmd.arg("-na").arg(app_name).arg("--args");

    if use_e_flag {
        cmd.arg("-e");
    }
    // Keep the script path inside `sh -c`; a trailing bare `.sh` can be opened as a document.
    cmd.arg("sh")
        .arg("-c")
        .arg(build_macos_dash_c_command(script_file));

    let output = cmd
        .output()
        .map_err(|e| format!("启动 {app_name} 失败: {e}"))?;

    if !output.status.success() {
        let stderr = decode_command_output(&output.stderr);
        return Err(format!(
            "{} 启动失败 (exit code: {:?}): {}",
            app_name,
            output.status.code(),
            stderr
        ));
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_macos_warp(script_file: &std::path::Path) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let mut cmd = Command::new("open");
    cmd.arg("-a").arg("Warp");

    // Warp URI scheme cannot work well with script_file, because:
    //
    // 1. script_file's name ends up with .sh, so Warp would open the file rather than execute it
    // 2. script_file has no execution permission, so we need to add one more indirection
    let mut second_script_file = tempfile::Builder::new()
        .disable_cleanup(true)
        .permissions(std::fs::Permissions::from_mode(0o755))
        .tempfile()
        .map_err(|e| format!("Failed to create temporary script file: {e}"))?;

    writeln!(
        &mut second_script_file,
        r#"#!/usr/bin/env sh

        rm -- "$0"

        exec sh {quoted_script}
        "#,
        quoted_script = shell_single_quote(&script_file.to_string_lossy()),
    )
    .map_err(|e| format!("Failed to write to temporary script file for Warp: {e}"))?;

    let mut warp_url = url::Url::parse("warp://action/new_tab").unwrap();
    warp_url
        .query_pairs_mut()
        .append_pair("path", &second_script_file.path().to_string_lossy());
    let warp_url = warp_url.to_string();
    cmd.arg(warp_url);

    let output = cmd.output().map_err(|e| format!("启动 Warp 失败: {e}"))?;
    if !output.status.success() {
        let stderr = decode_command_output(&output.stderr);
        return Err(format!(
            "Warp 启动失败 (exit code: {:?}): {}",
            output.status.code(),
            stderr
        ));
    }

    Ok(())
}

/// Linux: 根据用户首选终端启动
#[cfg(target_os = "linux")]
fn launch_linux_terminal(config_file: &std::path::Path, cwd: Option<&Path>) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let preferred = crate::settings::get_preferred_terminal();

    let shell = get_user_shell();
    let exec_line = build_exec_line(&shell, cwd);
    let final_cd_command = build_final_shell_cd_command(&shell, cwd);

    // Default terminal list with their arguments
    let default_terminals = [
        ("gnome-terminal", vec!["--"]),
        ("konsole", vec!["-e"]),
        ("xfce4-terminal", vec!["-e"]),
        ("mate-terminal", vec!["--"]),
        ("lxterminal", vec!["-e"]),
        ("alacritty", vec!["-e"]),
        ("kitty", vec!["-e"]),
        ("ghostty", vec!["-e"]),
    ];

    // Create temp script file
    let temp_dir = std::env::temp_dir();
    let script_file = temp_dir.join(format!("cc_switch_launcher_{}.sh", std::process::id()));
    let config_path = config_file.to_string_lossy();
    let provider_command = build_provider_command_line(&shell, &config_path, cwd);

    let script_content = format!(
        r#"#!/usr/bin/env sh
trap 'rm -f "{config_path}" "{script_file}"' EXIT
echo "Using provider-specific claude config:"
echo "{config_path}"
{provider_command}
{final_cd_command}
{exec_line}
"#,
        config_path = config_path,
        script_file = script_file.display(),
        provider_command = provider_command,
        final_cd_command = final_cd_command,
        exec_line = exec_line,
    );

    std::fs::write(&script_file, &script_content).map_err(|e| format!("写入启动脚本失败: {e}"))?;

    std::fs::set_permissions(&script_file, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("设置脚本权限失败: {e}"))?;

    // Build terminal list: preferred terminal first (if specified), then defaults
    let terminals_to_try: Vec<(&str, Vec<&str>)> = if let Some(ref pref) = preferred {
        // Find the preferred terminal's args from default list
        let pref_args = default_terminals
            .iter()
            .find(|(name, _)| *name == pref.as_str())
            .map(|(_, args)| args.to_vec())
            .unwrap_or_else(|| vec!["-e"]); // Default args for unknown terminals

        let mut list = vec![(pref.as_str(), pref_args)];
        // Add remaining terminals as fallbacks
        for (name, args) in &default_terminals {
            if *name != pref.as_str() {
                list.push((*name, args.to_vec()));
            }
        }
        list
    } else {
        default_terminals
            .iter()
            .map(|(name, args)| (*name, args.to_vec()))
            .collect()
    };

    let mut last_error = String::from("未找到可用的终端");

    for (terminal, args) in terminals_to_try {
        // Check if terminal exists in common paths
        let terminal_exists = std::path::Path::new(&format!("/usr/bin/{}", terminal)).exists()
            || std::path::Path::new(&format!("/bin/{}", terminal)).exists()
            || std::path::Path::new(&format!("/usr/local/bin/{}", terminal)).exists()
            || which_command(terminal);

        if terminal_exists {
            let result = Command::new(terminal)
                .args(&args)
                .arg("sh")
                .arg(script_file.to_string_lossy().as_ref())
                .spawn();

            match result {
                Ok(_) => return Ok(()),
                Err(e) => {
                    last_error = format!("执行 {} 失败: {}", terminal, e);
                }
            }
        }
    }

    // Clean up on failure
    let _ = std::fs::remove_file(&script_file);
    let _ = std::fs::remove_file(config_file);
    Err(last_error)
}

/// Check if a command exists using `which`
#[cfg(target_os = "linux")]
fn which_command(cmd: &str) -> bool {
    use std::process::Command;
    Command::new("which")
        .arg(cmd)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Windows: 根据用户首选终端启动
#[cfg(target_os = "windows")]
fn launch_windows_terminal(
    temp_dir: &std::path::Path,
    config_file: &std::path::Path,
    cwd: Option<&Path>,
) -> Result<(), String> {
    let preferred = crate::settings::get_preferred_terminal();
    let terminal = preferred.as_deref().unwrap_or("cmd");

    let bat_file = temp_dir.join(format!("cc_switch_claude_{}.bat", std::process::id()));
    let config_path_for_batch = escape_windows_batch_value(&config_file.to_string_lossy());
    let cwd_command = build_windows_cwd_command(cwd);

    let content = format!(
        "@echo off
{cwd_command}
echo Using provider-specific claude config:
echo {}
claude --settings \"{}\"
del \"{}\" >nul 2>&1
del \"%~f0\" >nul 2>&1
",
        config_path_for_batch,
        config_path_for_batch,
        config_path_for_batch,
        cwd_command = cwd_command,
    );

    std::fs::write(&bat_file, &content).map_err(|e| format!("写入批处理文件失败: {e}"))?;

    let bat_path = bat_file.to_string_lossy();
    let ps_cmd = format!("& '{}'", bat_path);

    // Try the preferred terminal first
    let result = match terminal {
        "powershell" => run_windows_start_command(
            &["powershell", "-NoExit", "-Command", &ps_cmd],
            "PowerShell",
        ),
        "wt" => run_windows_start_command(&["wt", "cmd", "/K", &bat_path], "Windows Terminal"),
        _ => run_windows_start_command(&["cmd", "/K", &bat_path], "cmd"), // "cmd" or default
    };

    // If preferred terminal fails and it's not the default, try cmd as fallback
    if result.is_err() && terminal != "cmd" {
        log::warn!(
            "首选终端 {} 启动失败，回退到 cmd: {:?}",
            terminal,
            result.as_ref().err()
        );
        return run_windows_start_command(&["cmd", "/K", &bat_path], "cmd");
    }

    result
}

#[cfg_attr(windows, allow(dead_code))]
fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_windows_unc_path(path: &str) -> bool {
    path.starts_with(r"\\")
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn build_windows_cwd_command_str(path: &str) -> String {
    let escaped = escape_windows_batch_value(path);

    if is_windows_unc_path(path) {
        // `cmd.exe` cannot make a UNC path current via `cd`; `pushd` maps it first.
        format!("pushd \"{escaped}\" || exit /b 1\r\n")
    } else {
        format!("cd /d \"{escaped}\" || exit /b 1\r\n")
    }
}

#[cfg(target_os = "windows")]
fn build_windows_cwd_command(cwd: Option<&Path>) -> String {
    cwd.map(|dir| build_windows_cwd_command_str(&dir.to_string_lossy()))
        .unwrap_or_default()
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn escape_windows_batch_value(value: &str) -> String {
    value
        .replace('^', "^^")
        .replace('%', "%%")
        .replace('&', "^&")
        .replace('|', "^|")
        .replace('<', "^<")
        .replace('>', "^>")
        .replace('(', "^(")
        .replace(')', "^)")
}
/// Windows: Run a start command with common error handling.
#[cfg(target_os = "windows")]
fn run_windows_start_command(args: &[&str], terminal_name: &str) -> Result<(), String> {
    run_windows_start_command_with_env(args, terminal_name, &[])
}

/// Start the terminal with environment variables inherited by the launched
/// terminal process. Values are not interpolated into batch files or command
/// arguments.
#[cfg(target_os = "windows")]
fn run_windows_start_command_with_env(
    args: &[&str],
    terminal_name: &str,
    env_vars: &[(&str, &str)],
) -> Result<(), String> {
    use std::process::Command;

    let mut full_args = vec!["/C", "start"];
    full_args.extend(args);

    let output = Command::new("cmd")
        .args(&full_args)
        .envs(env_vars.iter().copied())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动 {} 失败: {e}", terminal_name))?;

    if !output.status.success() {
        let stderr = decode_command_output(&output.stderr);
        return Err(format!(
            "{} 启动失败 (exit code: {:?}): {}",
            terminal_name,
            output.status.code(),
            stderr
        ));
    }

    Ok(())
}

/// 打开用户首选终端并在其中执行一段可信命令脚本。脚本尾部 `read -r` / `pause`
/// 是刻意设计的——让命令退出后窗口不要瞬间关闭，用户才看得到 `command
/// not found` / `ModuleNotFoundError` 这类诊断信息。
///
/// **Security**：`command_line` 会被原样拼进 shell/batch 脚本，调用方必须
/// 保证它是可信字符串（当前只由后端硬编码调用）。
pub(crate) fn launch_terminal_running(command_line: &str, label: &str) -> Result<(), String> {
    let temp_dir = std::env::temp_dir();
    let pid = std::process::id();

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let (script_file, script_content) = {
        let file = temp_dir.join(format!("cc_switch_{}_{}.sh", label, pid));
        let content = format!(
            r#"#!/usr/bin/env sh
trap 'rm -f "{script_path}"' EXIT
echo "[cc-switch] Starting: {label}"
echo ""
{cmd}
echo ""
echo "[cc-switch] Command exited. Press Enter to close."
read -r _
"#,
            script_path = file.display(),
            label = label,
            cmd = command_line,
        );
        (file, content)
    };

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;

        std::fs::write(&script_file, &script_content)
            .map_err(|e| format!("写入启动脚本失败: {e}"))?;
        std::fs::set_permissions(&script_file, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("设置脚本权限失败: {e}"))?;

        let preferred = crate::settings::get_preferred_terminal();
        let terminal = preferred.as_deref().unwrap_or("terminal");

        let result = match terminal {
            "iterm2" => launch_macos_iterm2(&script_file),
            "warp" => launch_macos_warp(&script_file),
            "alacritty" => launch_macos_open_app("Alacritty", &script_file, true),
            "kitty" => launch_macos_open_app("kitty", &script_file, false),
            "ghostty" => launch_macos_ghostty(&script_file),
            "wezterm" => launch_macos_open_app("WezTerm", &script_file, true),
            "kaku" => launch_macos_open_app("Kaku", &script_file, true),
            _ => launch_macos_terminal_app(&script_file),
        };

        if result.is_err() && terminal != "terminal" {
            log::warn!(
                "首选终端 {} 启动失败，回退到 Terminal.app: {:?}",
                terminal,
                result.as_ref().err()
            );
            return launch_macos_terminal_app(&script_file);
        }
        result
    }

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;

        std::fs::write(&script_file, &script_content)
            .map_err(|e| format!("写入启动脚本失败: {e}"))?;
        std::fs::set_permissions(&script_file, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("设置脚本权限失败: {e}"))?;

        let preferred = crate::settings::get_preferred_terminal();
        let default_terminals = [
            ("gnome-terminal", vec!["--"]),
            ("konsole", vec!["-e"]),
            ("xfce4-terminal", vec!["-e"]),
            ("mate-terminal", vec!["--"]),
            ("lxterminal", vec!["-e"]),
            ("alacritty", vec!["-e"]),
            ("kitty", vec!["-e"]),
            ("ghostty", vec!["-e"]),
        ];

        let terminals_to_try: Vec<(&str, Vec<&str>)> = if let Some(ref pref) = preferred {
            let pref_args = default_terminals
                .iter()
                .find(|(name, _)| *name == pref.as_str())
                .map(|(_, args)| args.to_vec())
                .unwrap_or_else(|| vec!["-e"]);
            let mut list = vec![(pref.as_str(), pref_args)];
            for (name, args) in &default_terminals {
                if *name != pref.as_str() {
                    list.push((*name, args.to_vec()));
                }
            }
            list
        } else {
            default_terminals
                .iter()
                .map(|(name, args)| (*name, args.to_vec()))
                .collect()
        };

        let mut last_error = String::from("未找到可用的终端");

        for (terminal, args) in terminals_to_try {
            let terminal_exists = which_command(terminal)
                || ["/usr/bin", "/bin", "/usr/local/bin"]
                    .iter()
                    .any(|dir| std::path::Path::new(&format!("{}/{}", dir, terminal)).exists());

            if terminal_exists {
                let spawn_result = Command::new(terminal)
                    .args(&args)
                    .arg("sh")
                    .arg(script_file.to_string_lossy().as_ref())
                    .spawn();
                match spawn_result {
                    Ok(_) => return Ok(()),
                    Err(e) => {
                        last_error = format!("执行 {} 失败: {}", terminal, e);
                    }
                }
            }
        }

        let _ = std::fs::remove_file(&script_file);
        Err(last_error)
    }

    #[cfg(target_os = "windows")]
    {
        let preferred = crate::settings::get_preferred_terminal();
        let terminal = preferred.as_deref().unwrap_or("cmd");

        let bat_file = temp_dir.join(format!("cc_switch_{}_{}.bat", label, pid));
        let content = format!(
            "@echo off\r\necho [cc-switch] Starting: {label}\r\necho.\r\n{cmd}\r\necho.\r\necho [cc-switch] Command exited. Press any key to close.\r\npause >nul\r\ndel \"%~f0\" >nul 2>&1\r\n",
            label = label,
            cmd = command_line,
        );
        std::fs::write(&bat_file, &content).map_err(|e| format!("写入批处理文件失败: {e}"))?;

        let bat_path = bat_file.to_string_lossy();
        let ps_cmd = format!("& '{}'", bat_path);

        let result = match terminal {
            "powershell" => run_windows_start_command(
                &["powershell", "-NoExit", "-Command", &ps_cmd],
                "PowerShell",
            ),
            "wt" => run_windows_start_command(&["wt", "cmd", "/K", &bat_path], "Windows Terminal"),
            _ => run_windows_start_command(&["cmd", "/K", &bat_path], "cmd"),
        };

        let final_result = if result.is_err() && terminal != "cmd" {
            log::warn!(
                "首选终端 {} 启动失败，回退到 cmd: {:?}",
                terminal,
                result.as_ref().err()
            );
            run_windows_start_command(&["cmd", "/K", &bat_path], "cmd")
        } else {
            result
        };

        // The .bat self-deletes (`del "%~f0"`) after it runs, but that only
        // fires if *some* terminal actually launched it. If every attempt
        // failed, sweep the temp file ourselves to avoid pollution.
        if final_result.is_err() {
            let _ = std::fs::remove_file(&bat_file);
        }
        final_result
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (temp_dir, pid, command_line, label);
        Err("不支持的操作系统".to_string())
    }
}

/// 设置窗口主题（Windows/macOS 标题栏颜色）
/// theme: "dark" | "light" | "system"
#[tauri::command]
pub async fn set_window_theme(window: tauri::Window, theme: String) -> Result<(), String> {
    use tauri::Theme;

    let tauri_theme = match theme.as_str() {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None, // system default
    };

    window.set_theme(tauri_theme).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn cc_switch_upstream_release_accepts_the_fixed_release_shape() {
        let release = parse_cc_switch_upstream_release(&serde_json::json!({
            "draft": false,
            "prerelease": false,
            "tag_name": "v3.19.0",
            "html_url": "https://github.com/farion1231/cc-switch/releases/tag/v3.19.0",
            "published_at": "2026-07-23T00:00:00Z"
        }))
        .expect("the fixed upstream release should parse");

        assert_eq!(release.tracked_version, "3.18.0");
        assert_eq!(release.latest_version, "3.19.0");
        assert_eq!(
            release.release_url,
            "https://github.com/farion1231/cc-switch/releases/tag/v3.19.0"
        );
    }

    #[test]
    fn cc_switch_upstream_release_rejects_prerelease_and_untrusted_urls() {
        let prerelease = serde_json::json!({
            "draft": false,
            "prerelease": true,
            "tag_name": "v3.19.0-rc.1",
            "html_url": "https://github.com/farion1231/cc-switch/releases/tag/v3.19.0-rc.1"
        });
        assert!(parse_cc_switch_upstream_release(&prerelease).is_none());

        let untrusted_url = serde_json::json!({
            "draft": false,
            "prerelease": false,
            "tag_name": "v3.19.0",
            "html_url": "https://example.com/releases/tag/v3.19.0"
        });
        assert!(parse_cc_switch_upstream_release(&untrusted_url).is_none());
    }

    #[test]
    fn cc_switch_upstream_release_accepts_the_fixed_latest_redirect() {
        let release =
            parse_cc_switch_upstream_release_redirect("/farion1231/cc-switch/releases/tag/v3.19.0")
                .expect("the upstream latest redirect should parse");

        assert_eq!(release.latest_version, "3.19.0");
        assert_eq!(
            release.release_url,
            "https://github.com/farion1231/cc-switch/releases/tag/v3.19.0"
        );
        assert!(parse_cc_switch_upstream_release_redirect(
            "https://example.com/farion1231/cc-switch/releases/tag/v3.19.0"
        )
        .is_none());
    }

    fn lifecycle_fixture_dir() -> tempfile::TempDir {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("project root")
            .join(".tmp");
        match std::fs::symlink_metadata(&root) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
            Ok(_) => panic!("project-local .tmp fixture root must be an ordinary directory"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&root).expect("create project-local temporary root");
            }
            Err(error) => panic!("inspect project-local .tmp fixture root: {error}"),
        }
        tempfile::Builder::new()
            .prefix("tool-lifecycle-safety-")
            .tempdir_in(root)
            .expect("create project-local lifecycle fixture")
    }

    #[test]
    fn antigravity_is_an_installable_agy_cli_without_a_foreground_updater() {
        assert_eq!(tool_cli_executable_name("antigravity"), "agy");
        assert!(supports_managed_lifecycle("antigravity"));
        assert!(!supports_foreground_update("antigravity"));
        assert!(
            tool_config_dir("antigravity").is_err(),
            "agy must not resolve through Gemini or a desktop configuration root"
        );

        let fixture = lifecycle_fixture_dir();
        let install_root = fixture.path().join("agy").join("bin");
        let install_preflight =
            preflight_agy_lifecycle_at_root(ToolLifecycleAction::Install, &install_root);
        assert!(install_preflight.report.allows_execution);
        assert_eq!(install_preflight.report.reason, "agy_install_root_normal");
        assert!(
            !install_root.exists(),
            "preflight must not create the install root"
        );

        let update_preflight =
            preflight_agy_lifecycle_at_root(ToolLifecycleAction::Update, &install_root);
        assert!(!update_preflight.report.allows_execution);
        assert_eq!(update_preflight.report.reason, "agy_no_foreground_update");

        let install = tool_action_shell_command("antigravity", ToolLifecycleAction::Install)
            .expect("agy has an official install command");
        #[cfg(target_os = "windows")]
        {
            assert!(install.starts_with("powershell -NoProfile -ExecutionPolicy Bypass"));
            assert!(
                AGY_INSTALL_WINDOWS_SCRIPT.contains("https://antigravity.google/cli/install.ps1")
            );
            assert!(!AGY_INSTALL_WINDOWS_SCRIPT.contains("Antigravity.exe"));
            assert!(!AGY_INSTALL_WINDOWS_SCRIPT.contains("agy update"));
        }
        #[cfg(not(target_os = "windows"))]
        {
            assert!(install.contains("https://antigravity.google/cli/install.sh"));
            assert!(!install.contains("Antigravity.exe"));
            assert!(!install.contains("agy update"));
            assert!(!install.contains("npm "));
        }
        assert_eq!(
            tool_action_shell_command("antigravity", ToolLifecycleAction::Update),
            None,
            "the installer is not an update substitute"
        );
        assert_eq!(
            plan_command_for("antigravity", &[]),
            (String::new(), false, false),
            "update diagnostics must not emit an agy command"
        );
    }

    #[test]
    fn agy_install_blocks_a_linked_binary_root_or_ancestor() {
        let fixture = lifecycle_fixture_dir();
        let target = fixture.path().join("target");
        let linked = fixture.path().join("linked");
        std::fs::create_dir(&target).expect("create synthetic target");

        #[cfg(target_os = "windows")]
        {
            let output = std::process::Command::new("cmd")
                .args(["/D", "/S", "/C", "mklink /J"])
                .arg(&linked)
                .arg(&target)
                .output()
                .expect("create synthetic Junction");
            assert!(output.status.success(), "mklink /J must succeed");
        }
        #[cfg(not(target_os = "windows"))]
        std::os::unix::fs::symlink(&target, &linked).expect("create synthetic directory symlink");

        let install_root = linked.join("agy").join("bin");
        let preflight =
            preflight_agy_lifecycle_at_root(ToolLifecycleAction::Install, &install_root);
        assert!(!preflight.report.allows_execution);
        assert_eq!(preflight.report.reason, "agy_install_root_linked");
        assert!(
            !install_root.exists(),
            "blocked preflight must not create a directory through the link"
        );
        verify_config_link_snapshot(
            &snapshot_config_link(&linked)
                .expect("inspect synthetic link")
                .expect("linked fixture must be snapshotted"),
        )
        .expect("blocked preflight must preserve the linked entry");
    }

    #[test]
    fn agy_install_revalidates_a_root_that_becomes_linked_after_preflight() {
        let fixture = lifecycle_fixture_dir();
        let future_parent = fixture.path().join("future-agy-root");
        let install_root = future_parent.join("bin");
        let plan = preflight_agy_lifecycle_at_root(ToolLifecycleAction::Install, &install_root);
        assert!(plan.report.allows_execution);

        let target = fixture.path().join("target");
        std::fs::create_dir(&target).expect("create synthetic target");
        #[cfg(target_os = "windows")]
        {
            let output = std::process::Command::new("cmd")
                .args(["/D", "/S", "/C", "mklink /J"])
                .arg(&future_parent)
                .arg(&target)
                .output()
                .expect("create synthetic Junction");
            assert!(output.status.success(), "mklink /J must succeed");
        }
        #[cfg(not(target_os = "windows"))]
        std::os::unix::fs::symlink(&target, &future_parent)
            .expect("create synthetic directory symlink");

        let error = verify_protected_link_snapshots(&[plan], false)
            .expect_err("a newly linked install root must block process launch");
        assert!(error.contains("link_changed"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn antigravity_cli_candidates_exclude_the_desktop_executable() {
        let candidates = tool_executable_candidates("antigravity", Path::new("C:\\tools"));
        assert!(candidates.iter().any(|path| path.ends_with("agy.cmd")));
        assert!(candidates.iter().any(|path| path.ends_with("agy.exe")));
        assert!(
            !candidates
                .iter()
                .any(|path| path.ends_with("Antigravity.exe")),
            "the desktop executable must never be invoked with --version"
        );
    }

    #[test]
    fn lifecycle_link_inspection_is_read_only_for_missing_and_normal_directories() {
        let fixture = lifecycle_fixture_dir();
        let missing = fixture.path().join("missing-config");
        assert!(snapshot_config_link(&missing)
            .expect("inspect missing config path")
            .is_none());
        assert!(!missing.exists(), "inspection must not create a directory");

        let directory = fixture.path().join("normal-config");
        std::fs::create_dir(&directory).expect("create synthetic normal directory");
        assert!(snapshot_config_link(&directory)
            .expect("inspect normal config path")
            .is_none());
        let normal_snapshot = snapshot_config_path(&directory)
            .expect("inspect normal config baseline")
            .expect("normal directory must retain a baseline");
        assert!(!normal_snapshot.entry_is_link);
        assert!(directory.is_dir());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn normal_config_snapshot_rejects_a_prelaunch_junction_swap() {
        let fixture = lifecycle_fixture_dir();
        let config = fixture.path().join("normal-config");
        let target = fixture.path().join("replacement-target");
        std::fs::create_dir(&config).expect("create normal config root");
        std::fs::create_dir(&target).expect("create replacement target");
        let snapshot = snapshot_config_path(&config)
            .expect("snapshot normal config root")
            .expect("normal config root must exist");
        assert!(!snapshot.entry_is_link);

        std::fs::remove_dir(&config).expect("remove normal config root");
        let status = std::process::Command::new(
            windows_cmd_path().expect("locate Windows command processor"),
        )
        .args(["/C", "mklink", "/J"])
        .arg(&config)
        .arg(&target)
        .status()
        .expect("replace normal config root with Junction");
        assert!(status.success());
        assert_eq!(
            verify_lifecycle_path_snapshot(&snapshot),
            Err("link_changed".to_string())
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn missing_config_path_rejects_a_prelaunch_junction_creation() {
        let fixture = lifecycle_fixture_dir();
        let config = fixture.path().join("missing-config");
        let target = fixture.path().join("replacement-target");
        std::fs::create_dir(&target).expect("create replacement target");

        let plan = ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "codex".to_string(),
                allows_execution: true,
                reason: "normal_directory".to_string(),
                config_path: config.display().to_string(),
                config_is_link: false,
            },
            command_override: None,
            link_snapshots: Vec::new(),
            absent_config_paths: vec![config.clone()],
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };
        verify_protected_link_snapshots(std::slice::from_ref(&plan), false)
            .expect("an absent config root should pass before it is created");

        let status = std::process::Command::new(
            windows_cmd_path().expect("locate Windows command processor"),
        )
        .args(["/C", "mklink", "/J"])
        .arg(&config)
        .arg(&target)
        .status()
        .expect("create Junction at the missing config root");
        assert!(status.success());
        let junction = snapshot_config_path(&config)
            .expect("inspect new config Junction")
            .expect("new config Junction must exist");
        assert!(
            junction.entry_is_link,
            "a Windows Junction is a protected link"
        );

        let error = verify_protected_link_snapshots(&[plan], false)
            .expect_err("a newly linked config root must block process launch");
        assert!(error.contains("link_changed"));
    }

    #[test]
    fn missing_config_path_allows_a_normal_directory_created_by_the_installer() {
        let fixture = lifecycle_fixture_dir();
        let config = fixture.path().join("missing-config");
        verify_absent_config_path(&config, false).expect("config root starts absent");

        std::fs::create_dir(&config).expect("installer creates a normal config root");
        verify_absent_config_path(&config, true)
            .expect("post-execution verification permits a newly created normal directory");
        assert_eq!(
            verify_absent_config_path(&config, false),
            Err("link_changed".to_string())
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn missing_config_guard_rejects_a_prelaunch_ancestor_junction_swap() {
        let fixture = lifecycle_fixture_dir();
        let parent = fixture.path().join("config-parent");
        let config = parent.join("missing-config");
        let target = fixture.path().join("replacement-parent");
        std::fs::create_dir(&parent).expect("create initial normal parent");
        std::fs::create_dir(&target).expect("create replacement parent");

        let (link_snapshots, absent_config_paths) =
            snapshot_missing_config_path_guards(&config).expect("snapshot missing config guards");
        assert!(link_snapshots
            .iter()
            .all(|snapshot| !snapshot.entry_is_link));
        assert!(absent_config_paths.contains(&config));
        let plan = ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "codex".to_string(),
                allows_execution: true,
                reason: "normal_directory".to_string(),
                config_path: config.display().to_string(),
                config_is_link: false,
            },
            command_override: None,
            link_snapshots,
            absent_config_paths,
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };

        std::fs::remove_dir(&parent).expect("remove initial normal parent");
        let status = std::process::Command::new(
            windows_cmd_path().expect("locate Windows command processor"),
        )
        .args(["/C", "mklink", "/J"])
        .arg(&parent)
        .arg(&target)
        .status()
        .expect("replace config parent with Junction");
        assert!(status.success());
        let junction = snapshot_config_path(&parent)
            .expect("inspect replacement Junction")
            .expect("replacement Junction must exist");
        assert!(
            junction.entry_is_link,
            "a Windows Junction is a protected link"
        );

        let error = verify_protected_link_snapshots(&[plan], false)
            .expect_err("a replaced config ancestor must block process launch");
        assert!(error.contains("link_changed"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_update_uses_verified_npm_global_owner_not_self_updater() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("npm-global");
        let package = bin
            .join("node_modules")
            .join("@anthropic-ai")
            .join("claude-code");
        std::fs::create_dir_all(&package).expect("create synthetic npm package directory");
        std::fs::write(
            package.join("package.json"),
            r#"{"name":"@anthropic-ai/claude-code"}"#,
        )
        .expect("create synthetic npm package metadata");
        let cli = bin.join("claude.cmd");
        let npm = bin.join("npm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create synthetic cli");
        std::fs::write(&npm, "@echo off\r\necho %~dp0node_modules\r\n")
            .expect("create synthetic npm root probe");

        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "system".to_string(),
            is_path_default: true,
            real: cli,
        };
        let command = package_manager_update_command_for_installation("claude", &[install])
            .expect("verified npm global owner should provide an inspectable update route");
        assert!(command.contains("npm.cmd"));
        assert!(command.contains("@anthropic-ai/claude-code@latest"));
        assert!(!command.contains("claude update"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_opencode_route_preserves_synthetic_junction_target() {
        use std::process::Command;

        let fixture = lifecycle_fixture_dir();
        let target = fixture.path().join("target");
        let junction = fixture.path().join("linked-opencode-config");
        let bin = fixture.path().join("npm-global");
        let package = bin.join("node_modules").join("opencode-ai");
        std::fs::create_dir_all(&package).expect("create synthetic npm package");
        std::fs::create_dir(&target).expect("create synthetic junction target");
        std::fs::write(target.join("sentinel.txt"), "synthetic user data")
            .expect("seed synthetic target data");
        std::fs::write(package.join("package.json"), r#"{"name":"opencode-ai"}"#)
            .expect("create synthetic package metadata");
        let cli = bin.join("opencode.cmd");
        let npm = bin.join("npm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create synthetic cli");
        std::fs::write(&npm, "@echo off\r\necho %~dp0node_modules\r\n")
            .expect("create synthetic npm root probe");
        let status = Command::new(windows_cmd_path().expect("locate Windows command processor"))
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .expect("create project-local synthetic Junction");
        assert!(status.success());

        let snapshot = snapshot_config_link(&junction)
            .expect("inspect synthetic OpenCode Junction")
            .expect("Junction must be protected");
        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "system".to_string(),
            is_path_default: true,
            real: cli,
        };
        let command = package_manager_update_command_for_installation("opencode", &[install])
            .expect("verified npm OpenCode installation should permit a protected-link route");
        assert!(command.contains("opencode-ai@latest"));
        assert!(!command.contains("opencode upgrade"));
        verify_config_link_snapshot(&snapshot).expect("route planning must not alter Junction");
        assert_eq!(
            std::fs::read_to_string(target.join("sentinel.txt"))
                .expect("read synthetic target sentinel"),
            "synthetic user data"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_update_rejects_coincidental_sibling_npm() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("native-opencode");
        std::fs::create_dir(&bin).expect("create synthetic native directory");
        let cli = bin.join("opencode.cmd");
        let npm = bin.join("npm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create synthetic cli");
        std::fs::write(&npm, "@echo off\r\necho %~dp0node_modules\r\n")
            .expect("create coincidental synthetic npm");

        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "system".to_string(),
            is_path_default: true,
            real: cli,
        };
        assert_eq!(
            package_manager_update_command_for_installation("opencode", &[install]),
            None,
            "a sibling npm without the selected package's global metadata is not ownership proof"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_npm_routes_all_mapped_cli_packages() {
        for (tool, command_name, package_name) in [
            ("claude", "claude", "@anthropic-ai/claude-code"),
            ("codex", "codex", "@openai/codex"),
            ("opencode", "opencode", "opencode-ai"),
            ("openclaw", "openclaw", "openclaw"),
        ] {
            let fixture = lifecycle_fixture_dir();
            let bin = fixture.path().join(command_name);
            let package = bin.join("node_modules").join(package_name);
            std::fs::create_dir_all(&package).expect("create synthetic npm package");
            std::fs::write(
                package.join("package.json"),
                format!(r#"{{"name":"{package_name}"}}"#),
            )
            .expect("write package metadata");
            let cli = bin.join(format!("{command_name}.cmd"));
            std::fs::write(&cli, "@echo off\r\n").expect("create cli");
            std::fs::write(
                bin.join("npm.cmd"),
                "@echo off\r\necho %~dp0node_modules\r\n",
            )
            .expect("create npm root probe");

            let install = ToolInstallation {
                path: cli.display().to_string(),
                version: Some("1.0.0".to_string()),
                runnable: true,
                error: None,
                source: "system".to_string(),
                is_path_default: true,
                real: cli,
            };
            let command = package_manager_update_command_for_installation(tool, &[install])
                .expect("a proven global package must allow its manager route");
            assert!(command.contains("npm.cmd"), "{tool}: {command}");
            assert!(
                command.contains(&format!("{package_name}@latest")),
                "{tool}: {command}"
            );
            assert!(
                !command.contains(&format!("{command_name} update"))
                    && !command.contains(&format!("{command_name} upgrade")),
                "protected route must not use the tool updater: {tool}: {command}"
            );
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_never_routes_hermes_or_an_absent_openclaw() {
        let hermes = ToolInstallation {
            path: "C:\\synthetic\\hermes.cmd".to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "system".to_string(),
            is_path_default: true,
            real: PathBuf::from("C:\\synthetic\\hermes.cmd"),
        };
        assert_eq!(
            package_manager_update_command_for_installation("hermes", &[hermes]),
            None,
            "Hermes has no verified package-manager ownership route"
        );
        assert_eq!(
            package_manager_update_command_for_installation("openclaw", &[]),
            None,
            "an absent OpenClaw installation cannot produce an update command"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_npm_rejects_manifest_name_mismatch() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("npm-mismatch");
        let package = bin.join("node_modules").join("opencode-ai");
        std::fs::create_dir_all(&package).expect("create package directory");
        std::fs::write(package.join("package.json"), r#"{"name":"other-package"}"#)
            .expect("write mismatched manifest");
        let cli = bin.join("opencode.cmd");
        let npm = bin.join("npm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create cli");
        std::fs::write(&npm, "@echo off\r\necho %~dp0node_modules\r\n").expect("create npm");
        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "system".to_string(),
            is_path_default: true,
            real: cli,
        };
        assert!(package_manager_update_command_for_installation("opencode", &[install]).is_none());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_volta_path_without_package_proof_is_blocked() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("Volta").join("bin");
        std::fs::create_dir_all(&bin).expect("create Volta bin directory");
        let cli = bin.join("codex.cmd");
        let volta = bin.join("volta.exe");
        std::fs::write(&cli, "@echo off\r\n").expect("create cli");
        std::fs::write(&volta, "synthetic").expect("create volta");
        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "volta".to_string(),
            is_path_default: true,
            real: cli,
        };
        assert!(package_manager_update_command_for_installation("codex", &[install]).is_none());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_pnpm_path_without_package_proof_is_blocked() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("pnpm");
        std::fs::create_dir_all(&bin).expect("create pnpm bin directory");
        let cli = bin.join("codex.cmd");
        let pnpm = bin.join("pnpm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create cli");
        std::fs::write(&pnpm, "@echo off\r\n").expect("create pnpm");
        let install = ToolInstallation {
            path: cli.display().to_string(),
            version: Some("1.0.0".to_string()),
            runnable: true,
            error: None,
            source: "pnpm".to_string(),
            is_path_default: true,
            real: cli,
        };
        assert!(package_manager_update_command_for_installation("codex", &[install]).is_none());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_pnpm_requires_manager_reported_bin_and_root() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("pnpm").join("bin");
        let package = bin
            .join("global")
            .join("node_modules")
            .join("@openai")
            .join("codex");
        std::fs::create_dir_all(&package).expect("create pnpm package");
        std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#)
            .expect("write pnpm package metadata");
        let cli = bin.join("codex.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create pnpm cli shim");
        let pnpm = bin.join("pnpm.cmd");
        let pnpm_probe = "@echo off\r\nif /I \"%~1\"==\"bin\" (echo %~dp0 & exit /b 0)\r\nif /I \"%~1\"==\"root\" (echo %~dp0global\\node_modules & exit /b 0)\r\nexit /b 1\r\n";
        std::fs::write(&pnpm, pnpm_probe).expect("create pnpm probe");
        let plan = protected_link_package_manager_plan("codex", &cli.to_string_lossy(), None)
            .expect("pnpm must prove its selected bin and global package root");
        let package_snapshot = plan
            .snapshots
            .into_iter()
            .find(|snapshot| snapshot.ownership_probe.is_some())
            .expect("retain pnpm package ownership evidence");
        assert!(plan
            .command
            .contains("pnpm.cmd add -g @openai/codex@latest"));

        let package_child = package.join("protected-child");
        std::fs::create_dir_all(&package_child).expect("create protected child");
        for protected_target in [
            package.as_path(),
            package.parent().expect("package parent"),
            package_child.as_path(),
        ] {
            assert_eq!(
                protected_link_package_manager_command(
                    "codex",
                    &cli.to_string_lossy(),
                    Some(protected_target),
                ),
                None,
                "pnpm package roots must not equal, contain, or be contained by the protected target"
            );
        }

        let alternate_package = bin
            .join("alternate-global")
            .join("node_modules")
            .join("@openai")
            .join("codex");
        std::fs::create_dir_all(&alternate_package).expect("create alternate pnpm package");
        std::fs::write(
            alternate_package.join("package.json"),
            r#"{"name":"@openai/codex"}"#,
        )
        .expect("write alternate pnpm package metadata");
        std::fs::write(
            &pnpm,
            format!(
                "@echo off\r\nif /I \"%~1\"==\"bin\" (echo %~dp0 & exit /b 0)\r\nif /I \"%~1\"==\"root\" (echo {} & exit /b 0)\r\nexit /b 1\r\n",
                bin.join("alternate-global").join("node_modules").display()
            ),
        )
        .expect("change pnpm package-root report");
        assert_eq!(
            verify_config_link_snapshot(&package_snapshot),
            Err("link_changed".to_string()),
            "a changed pnpm package-root report after planning must be rejected"
        );
        std::fs::write(&pnpm, pnpm_probe).expect("restore pnpm package-root report");
        verify_config_link_snapshot(&package_snapshot)
            .expect("restoring the planned pnpm owner should verify");

        std::fs::remove_dir_all(&package).expect("replace synthetic pnpm package root");
        std::fs::create_dir_all(&package).expect("recreate pnpm package root");
        std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#)
            .expect("rewrite pnpm package metadata");
        assert_eq!(
            verify_config_link_snapshot(&package_snapshot),
            Err("link_changed".to_string()),
            "a pnpm package-root replacement after preflight must be rejected"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_verifies_manager_identity_before_running_ownership_probe() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("pnpm").join("bin");
        let package = bin
            .join("global")
            .join("node_modules")
            .join("@openai")
            .join("codex");
        std::fs::create_dir_all(&package).expect("create pnpm package");
        std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#)
            .expect("write pnpm package metadata");
        let cli = bin.join("codex.cmd");
        let pnpm = bin.join("pnpm.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create pnpm cli shim");
        std::fs::write(
            &pnpm,
            "@echo off\r\nif /I \"%~1\"==\"bin\" (echo %~dp0 & exit /b 0)\r\nif /I \"%~1\"==\"root\" (echo %~dp0global\\node_modules & exit /b 0)\r\nexit /b 1\r\n",
        )
        .expect("create pnpm probe");
        let plan = protected_link_package_manager_plan("codex", &cli.to_string_lossy(), None)
            .expect("create protected pnpm plan");

        let marker = fixture.path().join("unexpected-probe.txt");
        std::fs::write(
            &pnpm,
            format!(
                "@echo off\r\necho invoked>\"{}\"\r\nif /I \"%~1\"==\"bin\" (echo %~dp0 & exit /b 0)\r\nif /I \"%~1\"==\"root\" (echo %~dp0global\\node_modules & exit /b 0)\r\nexit /b 1\r\n",
                marker.display()
            ),
        )
        .expect("replace pnpm manager after planning");
        let safety_plan = ToolLifecycleSafetyPlan {
            report: ToolLifecycleSafetyReport {
                tool: "codex".to_string(),
                allows_execution: true,
                reason: "linked_config_package_manager_only".to_string(),
                config_path: fixture.path().display().to_string(),
                config_is_link: true,
            },
            command_override: Some(plan.command),
            link_snapshots: plan.snapshots,
            absent_config_paths: Vec::new(),
            agy_install_root: None,
            #[cfg(target_os = "windows")]
            package_junction_restore: None,
        };

        assert!(
            verify_protected_link_snapshots(std::slice::from_ref(&safety_plan), false).is_err()
        );
        assert!(
            !marker.exists(),
            "a manager that already changed must not run during ownership verification"
        );
        verify_protected_link_snapshots(std::slice::from_ref(&safety_plan), true).expect(
            "post-execution checks must ignore package-manager paths the update may replace",
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn protected_link_volta_requires_manager_resolved_package() {
        let fixture = lifecycle_fixture_dir();
        let bin = fixture.path().join("Volta").join("bin");
        let package = fixture
            .path()
            .join("Volta")
            .join("tools")
            .join("image")
            .join("packages")
            .join("@openai")
            .join("codex")
            .join("1.0.0");
        let actual_cli = package.join("bin").join("codex.cmd");
        std::fs::create_dir_all(actual_cli.parent().expect("actual CLI parent"))
            .expect("create Volta package");
        std::fs::create_dir_all(&bin).expect("create Volta shims");
        std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#)
            .expect("write Volta package metadata");
        std::fs::write(&actual_cli, "@echo off\r\n").expect("create managed Volta cli");
        let cli = bin.join("codex.cmd");
        std::fs::write(&cli, "@echo off\r\n").expect("create Volta cli shim");
        let volta = bin.join("volta.cmd");
        let volta_probe = format!(
            "@echo off\r\nif /I \"%~1\"==\"which\" (echo {} & exit /b 0)\r\nexit /b 1\r\n",
            actual_cli.display()
        );
        std::fs::write(&volta, &volta_probe).expect("create Volta probe");
        let plan = protected_link_package_manager_plan("codex", &cli.to_string_lossy(), None)
            .expect("Volta must prove its resolved package executable");
        let package_snapshot = plan
            .snapshots
            .into_iter()
            .find(|snapshot| snapshot.ownership_probe.is_some())
            .expect("retain Volta package ownership evidence");
        assert!(plan.command.contains("volta.cmd install @openai/codex"));

        let package_child = package.join("protected-child");
        std::fs::create_dir_all(&package_child).expect("create protected child");
        for protected_target in [
            package.as_path(),
            package.parent().expect("package parent"),
            package_child.as_path(),
        ] {
            assert_eq!(
                protected_link_package_manager_command(
                    "codex",
                    &cli.to_string_lossy(),
                    Some(protected_target),
                ),
                None,
                "Volta package roots must not equal, contain, or be contained by the protected target"
            );
        }

        let alternate_package = fixture
            .path()
            .join("Volta")
            .join("tools")
            .join("image")
            .join("packages")
            .join("@openai")
            .join("codex")
            .join("2.0.0");
        let alternate_cli = alternate_package.join("bin").join("codex.cmd");
        std::fs::create_dir_all(alternate_cli.parent().expect("alternate CLI parent"))
            .expect("create alternate Volta package");
        std::fs::write(
            alternate_package.join("package.json"),
            r#"{"name":"@openai/codex"}"#,
        )
        .expect("write alternate Volta package metadata");
        std::fs::write(&alternate_cli, "@echo off\r\n").expect("create alternate Volta cli");
        std::fs::write(
            &volta,
            format!(
                "@echo off\r\nif /I \"%~1\"==\"which\" (echo {} & exit /b 0)\r\nexit /b 1\r\n",
                alternate_cli.display()
            ),
        )
        .expect("change Volta package resolution");
        assert_eq!(
            verify_config_link_snapshot(&package_snapshot),
            Err("link_changed".to_string()),
            "a changed Volta package resolution after planning must be rejected"
        );
        std::fs::write(&volta, &volta_probe).expect("restore Volta package resolution");
        verify_config_link_snapshot(&package_snapshot)
            .expect("restoring the planned Volta owner should verify");

        std::fs::remove_dir_all(&package).expect("replace synthetic Volta package root");
        std::fs::create_dir_all(&package).expect("recreate Volta package root");
        std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#)
            .expect("rewrite Volta package metadata");
        assert_eq!(
            verify_config_link_snapshot(&package_snapshot),
            Err("link_changed".to_string()),
            "a Volta package-root replacement after preflight must be rejected"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_runner_uses_the_system_command_processor() {
        let cmd = windows_cmd_path().expect("locate Windows command processor");
        assert!(cmd.is_file());
        assert!(
            cmd.parent()
                .and_then(Path::file_name)
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.eq_ignore_ascii_case("System32"))
                && cmd
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe")),
            "lifecycle execution must not resolve a bare cmd executable through PATH"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_runner_preserves_quoted_paths() {
        let fixture = lifecycle_fixture_dir();
        let tool_dir = fixture.path().join("tool with spaces");
        let result = fixture.path().join("result with spaces.txt");
        std::fs::create_dir(&tool_dir).expect("create synthetic tool directory");
        let script = tool_dir.join("write result.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n> \"%~1\" echo command runner works\r\n",
        )
        .expect("create synthetic command script");

        let command = format!(
            "@echo off\r\ncall {} {}\r\nif errorlevel 1 exit 1",
            win_quote_path_for_batch(&script.display().to_string()),
            win_quote_path_for_batch(&result.display().to_string())
        );
        run_tool_lifecycle_silently(&command, "quoted_path_test", None)
            .expect("run command through the Windows command processor");
        assert_eq!(
            std::fs::read_to_string(&result)
                .expect("read synthetic command result")
                .trim(),
            "command runner works"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_runner_stops_after_a_failed_command() {
        let fixture = lifecycle_fixture_dir();
        let failing = fixture.path().join("failing.cmd");
        let later = fixture.path().join("later.cmd");
        let result = fixture.path().join("must-not-exist.txt");
        std::fs::write(&failing, "@echo off\r\nexit /b 7\r\n")
            .expect("create synthetic failing command");
        std::fs::write(&later, "@echo off\r\n> \"%~1\" echo should not run\r\n")
            .expect("create synthetic later command");

        let mut overrides = HashMap::new();
        overrides.insert(
            "claude",
            win_quote_path_for_batch(&failing.display().to_string()),
        );
        overrides.insert(
            "codex",
            format!(
                "{} {}",
                win_quote_path_for_batch(&later.display().to_string()),
                win_quote_path_for_batch(&result.display().to_string())
            ),
        );
        let command = build_tool_lifecycle_command(
            &["claude", "codex"],
            ToolLifecycleAction::Update,
            None,
            Some(&overrides),
        )
        .expect("build synthetic lifecycle command");
        assert_eq!(
            command.matches("if errorlevel 1 exit 1").count(),
            2,
            "the builder must guard every lifecycle command"
        );
        assert_eq!(
            run_tool_lifecycle_silently(&command, "failure_stops_batch_test", None)
                .expect_err("a failing lifecycle command must stop the sequence"),
            "tool_lifecycle_failed:1"
        );
        assert!(
            !result.exists(),
            "commands after a lifecycle failure must not run"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_runner_rejects_percent_escaped_paths() {
        let fixture = lifecycle_fixture_dir();
        let tool_dir = fixture.path().join("tool %PATH% with spaces");
        let result = fixture.path().join("result %PATH% with spaces.txt");
        std::fs::create_dir(&tool_dir).expect("create synthetic tool directory");
        let script = tool_dir.join("write result.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n> \"%~1\" echo command runner works\r\n",
        )
        .expect("create synthetic command script");

        let command = format!(
            "@echo off\r\ncall {} {}\r\nif errorlevel 1 exit 1",
            win_quote_path_for_batch(&script.display().to_string()),
            win_quote_path_for_batch(&result.display().to_string())
        );
        assert_eq!(
            run_tool_lifecycle_silently(&command, "percent_path_test", None)
                .expect_err("unsafe literal percent path must be blocked"),
            "tool_lifecycle_failed:prepare"
        );
        assert!(
            !result.exists(),
            "a blocked lifecycle command must not run the synthetic script"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_link_snapshot_preserves_synthetic_junction_identity() {
        use std::process::Command;

        let fixture = lifecycle_fixture_dir();
        let target = fixture.path().join("target");
        let junction = fixture.path().join("linked-config");
        std::fs::create_dir(&target).expect("create synthetic junction target");
        std::fs::write(target.join("sentinel.txt"), "synthetic user data")
            .expect("seed synthetic target data");
        let status = Command::new(windows_cmd_path().expect("locate Windows command processor"))
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .expect("create synthetic Junction");
        assert!(status.success(), "synthetic Junction creation must succeed");

        let snapshot = snapshot_config_link(&junction)
            .expect("inspect synthetic Junction")
            .expect("Junction should be classified as a protected link");
        verify_config_link_snapshot(&snapshot).expect("unchanged Junction should verify");
        assert!(std::fs::symlink_metadata(&junction)
            .expect("inspect junction entry")
            .file_type()
            .is_symlink());

        // A replacement Junction with the same target is still a changed entry and
        // must never pass as the user-owned link captured before the update.
        std::fs::remove_dir(&junction).expect("remove synthetic Junction entry");
        let status = Command::new(windows_cmd_path().expect("locate Windows command processor"))
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .expect("recreate synthetic Junction");
        assert!(
            status.success(),
            "synthetic Junction recreation must succeed"
        );
        assert_eq!(
            verify_config_link_snapshot(&snapshot).expect_err("replacement must be detected"),
            "link_changed"
        );
        assert_eq!(
            std::fs::read_to_string(target.join("sentinel.txt")).expect("read target data"),
            "synthetic user data"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn lifecycle_link_snapshot_detects_replaced_target_directory() {
        use std::process::Command;

        let fixture = lifecycle_fixture_dir();
        let target = fixture.path().join("target");
        let old_target = fixture.path().join("old-target");
        let junction = fixture.path().join("linked-config");
        std::fs::create_dir(&target).expect("create synthetic target");
        let status = Command::new(windows_cmd_path().expect("locate Windows command processor"))
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .expect("create synthetic Junction");
        assert!(status.success(), "synthetic Junction creation must succeed");

        let snapshot = snapshot_config_link(&junction)
            .expect("inspect synthetic Junction")
            .expect("Junction should be classified as a protected link");
        std::fs::rename(&target, &old_target).expect("move original target directory");
        std::fs::create_dir(&target).expect("replace target directory at the same path");

        assert_eq!(
            verify_config_link_snapshot(&snapshot)
                .expect_err("target replacement must be detected"),
            "link_changed"
        );
    }

    #[cfg(unix)]
    fn set_test_executable(path: &Path, executable: bool) {
        use std::os::unix::fs::PermissionsExt;

        let mode = if executable { 0o755 } else { 0o644 };
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
            .expect("fixture permissions should be set");
    }

    #[test]
    fn test_build_exec_line() {
        assert_eq!(build_exec_line("/bin/zsh", None), "exec '/bin/zsh' -l");
        assert_eq!(build_exec_line("/bin/bash", None), "exec '/bin/bash'");
        assert_eq!(
            build_exec_line("/opt/homebrew dir/bin/fish", None),
            "exec '/opt/homebrew dir/bin/fish'"
        );
        assert_eq!(build_exec_line("/bin/sh", None), "exec '/bin/sh'");
        assert_eq!(
            build_exec_line("/tmp/shell'quote/zsh", None),
            "exec '/tmp/shell'\"'\"'quote/zsh' -l"
        );
        assert_eq!(
            build_exec_line("/bin/zsh", Some(Path::new("/tmp/project"))),
            r#"exec '/bin/zsh' -lc 'cd '"'"'/tmp/project'"'"' || exit 1; exec '"'"'/bin/zsh'"'"' -i'"#
        );
    }

    #[test]
    fn test_build_provider_command_line_uses_user_shell_environment() {
        assert_eq!(
            build_provider_command_line("/bin/zsh", "/tmp/claude config.json", None),
            "'/bin/zsh' -lic 'claude --settings '\"'\"'/tmp/claude config.json'\"'\"''"
        );
        assert_eq!(
            build_provider_command_line(
                "/bin/bash",
                "/tmp/claude config.json",
                Some(Path::new("/tmp/project"))
            ),
            r#"'/bin/bash' -ic 'cd '"'"'/tmp/project'"'"' && claude --settings '"'"'/tmp/claude config.json'"'"''"#
        );
        assert_eq!(
            build_provider_command_line(
                "/bin/sh",
                "/tmp/claude config.json",
                Some(Path::new("/tmp/project O'Brien"))
            ),
            r#"'/bin/sh' -c 'cd '"'"'/tmp/project O'"'"'"'"'"'"'"'"'Brien'"'"' && claude --settings '"'"'/tmp/claude config.json'"'"''"#
        );
    }

    #[test]
    fn codex_terminal_uses_nested_api_key_without_leaking_it_into_the_command() {
        let config = serde_json::json!({
            "auth": { "OPENAI_API_KEY": "sk-test-codex-secret" },
            "config": "model_provider = \"custom\""
        });

        assert_eq!(
            extract_codex_terminal_api_key(&config).as_deref(),
            Some("sk-test-codex-secret")
        );

        let command = build_codex_command_line("/bin/bash", Some(Path::new("/tmp/project")));
        assert!(command.contains("codex"));
        assert!(!command.contains("claude"));
        assert!(!command.contains("--settings"));
        assert!(!command.contains("sk-test-codex-secret"));
    }

    #[test]
    fn codex_terminal_supports_live_bearer_token_and_oauth_without_a_key() {
        let bearer = serde_json::json!({
            "auth": {},
            "config": r#"model_provider = "vendor"
[model_providers.vendor]
experimental_bearer_token = "sk-live-bearer"
"#
        });
        assert_eq!(
            extract_codex_terminal_api_key(&bearer).as_deref(),
            Some("sk-live-bearer")
        );

        for config in [
            serde_json::json!({}),
            serde_json::json!({ "auth": {} }),
            serde_json::json!({ "auth": { "OPENAI_API_KEY": "   " } }),
            serde_json::json!({ "auth": { "tokens": { "access_token": "oauth" } } }),
            serde_json::json!({ "auth": "legacy-string" }),
        ] {
            assert_eq!(extract_codex_terminal_api_key(&config), None);
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_codex_terminal_uses_only_child_environment_and_no_temp_script() {
        let cwd = Path::new(r"C:\synthetic project\workspace");
        let secret = "sk-test-terminal-only";
        let command = build_windows_codex_terminal_command(Some(secret), Some(cwd)).unwrap();
        let args = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect::<Vec<_>>();

        assert_eq!(args, ["/D", "/K", "codex"]);
        assert_eq!(command.get_current_dir(), Some(cwd));
        assert!(args.iter().all(|arg| !arg.contains(secret)));
        assert_eq!(
            command
                .get_envs()
                .find(|(key, _)| *key == "OPENAI_API_KEY")
                .and_then(|(_, value)| value),
            Some(std::ffi::OsStr::new(secret))
        );

        let oauth_command = build_windows_codex_terminal_command(None, Some(cwd)).unwrap();
        assert_eq!(oauth_command.get_current_dir(), Some(cwd));
        assert!(matches!(
            oauth_command
                .get_envs()
                .find(|(key, _)| *key == "OPENAI_API_KEY"),
            Some((_, None))
        ));
    }

    #[test]
    fn codex_nested_auth_key_takes_precedence_over_env_key() {
        let config = serde_json::json!({
            "env": { "OPENAI_API_KEY": "stale-env-key" },
            "auth": { "OPENAI_API_KEY": "selected-auth-key" }
        });
        let env_vars = extract_env_vars_from_config(&config, &AppType::Codex);

        assert_eq!(
            env_vars
                .iter()
                .rfind(|(key, _)| key == "OPENAI_API_KEY")
                .map(|(_, value)| value.as_str()),
            Some("selected-auth-key")
        );
    }

    #[test]
    fn test_build_final_shell_cd_command() {
        assert_eq!(build_final_shell_cd_command("/bin/zsh", None), "");
        assert_eq!(
            build_final_shell_cd_command("/bin/zsh", Some(Path::new("/tmp/project"))),
            ""
        );
        assert_eq!(
            build_final_shell_cd_command("/bin/bash", Some(Path::new("/tmp/project O'Brien"))),
            "cd '/tmp/project O'\"'\"'Brien' || exit 1\n"
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_get_user_shell_fallback() {
        // $SHELL 未设置时应按平台 fallback
        // 此测试验证 fallback 逻辑，但不验证环境变量值（取决于运行环境）
        let shell = get_user_shell();
        // 至少应返回一个合法的绝对路径
        assert!(valid_user_shell_path(&shell));
        // basename 应为合法 shell 名
        let basename = shell.rsplit('/').next().unwrap_or("sh");
        assert!(["sh", "bash", "zsh", "fish", "dash"].contains(&basename));
    }

    #[cfg(unix)]
    #[test]
    fn test_valid_user_shell_path() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let executable_zsh = temp.path().join("zsh");
        std::fs::write(&executable_zsh, "#!/usr/bin/env sh\n")
            .expect("shell fixture should be written");
        set_test_executable(&executable_zsh, true);

        let executable_fish_dir = temp.path().join("homebrew dir/bin");
        std::fs::create_dir_all(&executable_fish_dir)
            .expect("shell fixture directory should be created");
        let executable_fish = executable_fish_dir.join("fish");
        std::fs::write(&executable_fish, "#!/usr/bin/env sh\n")
            .expect("shell fixture should be written");
        set_test_executable(&executable_fish, true);

        let non_executable_bash = temp.path().join("bash");
        std::fs::write(&non_executable_bash, "#!/usr/bin/env sh\n")
            .expect("shell fixture should be written");
        set_test_executable(&non_executable_bash, false);

        assert!(valid_user_shell_path(&executable_zsh.to_string_lossy()));
        assert!(valid_user_shell_path(&executable_fish.to_string_lossy()));
        assert!(!valid_user_shell_path(""));
        assert!(!valid_user_shell_path("zsh"));
        assert!(!valid_user_shell_path(
            &temp.path().join("missing/zsh").to_string_lossy()
        ));
        assert!(!valid_user_shell_path(
            &non_executable_bash.to_string_lossy()
        ));
        assert!(!valid_user_shell_path(
            &temp.path().join("zsh; rm -rf /").to_string_lossy()
        ));
        assert!(!valid_user_shell_path(&format!(
            "{}\n/bin/bash",
            executable_zsh.to_string_lossy()
        )));
        assert!(!valid_user_shell_path("/usr/bin/powershell"));
    }

    #[test]
    fn test_extract_version() {
        assert_eq!(extract_version("claude 1.0.20"), "1.0.20");
        assert_eq!(extract_version("v2.3.4-beta.1"), "2.3.4-beta.1");
        assert_eq!(
            extract_version("sensitive tool-controlled output without a version"),
            "unrecognized version"
        );
    }

    #[test]
    fn grok_lifecycle_metadata_is_consistent() {
        let requested = vec!["unsupported".to_string(), "grok".to_string()];
        assert_eq!(normalize_requested_tools(&requested), vec!["grok"]);
        assert_eq!(tool_display_name("grok"), "Grok Build");
        assert_eq!(
            tool_config_dir("grok").expect("Grok config directory"),
            crate::grok_config::get_grok_config_dir()
        );
        assert_eq!(npm_package_for("grok"), Some("@xai-official/grok"));
        assert_eq!(
            npm_install_command_for("grok"),
            Some("npm i -g @xai-official/grok@latest")
        );
        assert_eq!(official_update_args("grok"), Some("update"));

        for action in [ToolLifecycleAction::Install, ToolLifecycleAction::Update] {
            assert_eq!(
                tool_action_shell_command_for_shell("grok", action, LifecycleCommandShell::Posix)
                    .as_deref(),
                Some("npm i -g @xai-official/grok@latest")
            );
        }

        // Static update remains package-manager based. Only a path positively
        // identified as xAI's native install may run `grok update`.
        assert_eq!(
            tool_action_shell_command_for_shell(
                "grok",
                ToolLifecycleAction::Update,
                LifecycleCommandShell::WindowsBatch,
            )
            .as_deref(),
            Some("npm i -g @xai-official/grok@latest")
        );
    }

    #[test]
    fn test_compare_semver() {
        use std::cmp::Ordering;
        assert_eq!(
            compare_semver("2.1.156", "2.1.154"),
            Some(Ordering::Greater)
        );
        assert_eq!(compare_semver("2.1.154", "2.1.156"), Some(Ordering::Less));
        assert_eq!(compare_semver("2.1.156", "2.1.156"), Some(Ordering::Equal));
        // 预发布 < 同核心正式版
        assert_eq!(
            compare_semver("2.1.156-beta.1", "2.1.156"),
            Some(Ordering::Less)
        );
        // core 更高的预发布仍高于较低的正式版（gemini nightly 场景）
        assert_eq!(
            compare_semver("0.45.0-nightly.1", "0.44.1"),
            Some(Ordering::Greater)
        );
        // 大 patch（codex 时间戳式）不溢出
        assert_eq!(
            compare_semver("0.1.2505172116", "0.135.0"),
            Some(Ordering::Less)
        );
        // 无法解析返回 None（gemini 的 `false` 脏 tag）
        assert_eq!(compare_semver("false", "1.0.0"), None);
    }

    #[test]
    fn antigravity_latest_release_requires_a_strict_agy_tag_name() {
        use serde_json::json;

        assert_eq!(
            parse_antigravity_latest_release(&json!({"tag_name": "v1.1.2"})),
            Some("1.1.2".to_string())
        );
        assert_eq!(
            parse_antigravity_latest_release(&json!({"tag_name": "1.1.2-rc.1"})),
            Some("1.1.2-rc.1".to_string())
        );
        assert_eq!(
            parse_antigravity_latest_release(&json!({"tag_name": "1.1.2+invalid!"})),
            None
        );
        assert_eq!(
            parse_antigravity_latest_release(&json!({"tag_name": "01.1.2"})),
            None
        );
        assert_eq!(
            parse_antigravity_latest_release(&json!({"tag_name": "latest"})),
            None
        );
        assert_eq!(
            parse_antigravity_latest_release(&json!({"name": "1.1.2"})),
            None
        );
    }

    #[test]
    fn antigravity_latest_web_redirect_requires_the_official_release_path() {
        assert_eq!(
            parse_antigravity_latest_redirect(
                "https://github.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2"
            ),
            Some("1.1.2".to_string())
        );
        assert_eq!(
            parse_antigravity_latest_redirect(
                "/google-antigravity/antigravity-cli/releases/tag/1.2.0-rc.1"
            ),
            Some("1.2.0-rc.1".to_string())
        );
        for location in [
            "https://example.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2",
            "http://github.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2",
            "https://github.com/google-antigravity/other/releases/tag/v1.1.2",
            "https://github.com/google-antigravity/antigravity-cli/releases/tag/latest",
            "https://github.com/google-antigravity/antigravity-cli/releases/tag/v01.1.2",
            "https://github.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2/extra",
            "https://github.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2?x=1",
            "//example.com/google-antigravity/antigravity-cli/releases/tag/v1.1.2",
        ] {
            assert_eq!(
                parse_antigravity_latest_redirect(location),
                None,
                "redirect should be rejected: {location}"
            );
        }
    }

    #[test]
    fn test_pick_latest_version() {
        use serde_json::json;
        let tags = json!({
            "latest": "2.1.154",
            "next": "2.1.156",
            "stable": "2.1.145"
        });
        let map = tags.as_object().unwrap();

        // 本地领先 latest（在 next 通道）→ 补查到 next，数字对齐
        assert_eq!(
            pick_latest_version(map, &["next"], Some("2.1.156")),
            Some("2.1.156".to_string())
        );
        // 本地等于 latest → 不补查，仍显示 latest
        assert_eq!(
            pick_latest_version(map, &["next"], Some("2.1.154")),
            Some("2.1.154".to_string())
        );
        // 本地落后 latest（稳定通道用户）→ 不补查，不被推向预发布版
        assert_eq!(
            pick_latest_version(map, &["next"], Some("2.1.145")),
            Some("2.1.154".to_string())
        );
        // 无预发布白名单 → 永远只看 latest（不解析 local，避免脏 local 触发）
        assert_eq!(
            pick_latest_version(map, &[], Some("2.1.156")),
            Some("2.1.154".to_string())
        );
        // 本地版本未知 → 保守只看 latest
        assert_eq!(
            pick_latest_version(map, &["next"], None),
            Some("2.1.154".to_string())
        );
    }

    #[test]
    fn test_pick_latest_version_filters_dirty_prerelease() {
        use serde_json::json;
        // 模拟 codex：beta 是低于 latest 的时间戳式脏版本
        let tags = json!({
            "latest": "0.135.0",
            "beta": "0.1.2505172116"
        });
        let map = tags.as_object().unwrap();
        // 即便本地领先 latest，低于 latest 的脏 beta 也不会被选
        assert_eq!(
            pick_latest_version(map, &["beta"], Some("0.200.0")),
            Some("0.135.0".to_string())
        );
    }

    /// `parent_dir` 是锚定层"由 bin 路径推导同目录绝对路径"的基石,跨平台共用——
    /// 这里固化 `\`/`/`/混合分隔符/根边界四种情况,避免未来重构悄悄改语义。
    mod parent_dir_cases {
        use super::super::*;

        #[test]
        fn unix_path() {
            assert_eq!(
                parent_dir("/Users/me/.volta/bin/codex"),
                "/Users/me/.volta/bin"
            );
        }

        #[test]
        fn windows_backslash() {
            assert_eq!(
                parent_dir("C:\\Users\\me\\AppData\\Local\\Volta\\bin\\codex.exe"),
                "C:\\Users\\me\\AppData\\Local\\Volta\\bin"
            );
        }

        #[test]
        fn mixed_separators_takes_rightmost() {
            // Windows 上 `Path::join` 与字符串拼接可能产出混合分隔符;取**两种之中最右
            // 出现**的位置,而非"优先 `\`"——后者在混合时会取错父目录。
            assert_eq!(
                parent_dir("C:\\Users\\me/Code/openclaw\\codex.cmd"),
                "C:\\Users\\me/Code/openclaw"
            );
        }

        #[test]
        fn no_separator_returns_empty() {
            // 无父目录 → 空串,锚定层据此返 None、回退静态命令。
            assert_eq!(parent_dir("codex"), "");
        }

        #[test]
        fn separator_at_root_returns_empty() {
            // `/codex`:根目录是 index 0,`i > 0` 不满足 → 空串。同款行为对 Windows
            // 上的 `\codex` 也成立(实际不会出现,但语义对齐)。
            assert_eq!(parent_dir("/codex"), "");
            assert_eq!(parent_dir("\\codex"), "");
        }
    }

    /// Windows-only 锚定升级回归(等价类压缩到 3 种 idiom:volta/pnpm/npm)。整块通过
    /// `cfg(target_os = "windows")` gate,在 macOS/Linux 上不参与 cargo test;Windows
    /// CI 跑全套验证。tempdir 模拟 sibling 入口存在/不存在,锁定"扩展名顺序优先级 +
    /// 含空格路径自动加双引号 + 探不到 sibling → None 退静态"三件事。
    #[cfg(target_os = "windows")]
    mod anchored_upgrade_windows {
        use super::super::*;

        /// 在 tempdir 下创建子目录 `subdir`(空字符串则用 tempdir 根),放入 `entry`
        /// 与若干 `siblings` 假文件。返回 `(TempDir, 子目录, 入口绝对路径)`——TempDir
        /// 必须保活,否则析构后 fs 文件消失、`is_file()` 失败,测试假绿。
        fn setup_sibling(
            subdir: &str,
            entry: &str,
            siblings: &[&str],
        ) -> (tempfile::TempDir, std::path::PathBuf, String) {
            let dir = tempfile::tempdir().unwrap();
            let sub = if subdir.is_empty() {
                dir.path().to_path_buf()
            } else {
                dir.path().join(subdir)
            };
            std::fs::create_dir_all(&sub).unwrap();
            std::fs::write(sub.join(entry), "").unwrap();
            for s in siblings {
                std::fs::write(sub.join(s), "").unwrap();
            }
            let bin_path = sub.join(entry).to_string_lossy().to_string();
            (dir, sub, bin_path)
        }

        /// **必须与 `win_quote_path_for_batch` 主体保持镜像**——给 anchored 测试动态算
        /// expected,让用例在 temp 根目录含空格 / `&` / `(` / `%` 等特殊字符的开发机上
        /// 也能通过(默认 Windows `%TEMP%` = `C:\Users\<user>\AppData\Local\Temp`,
        /// 用户名带空格的机器整条 path 含空格、生产代码会正确加引号、测试硬编码无引号
        /// expected 会假失败)。
        ///
        /// 镜像引入"两边必须同步"的隐性依赖——回归防护层是 `win_quote_*` 那 7 个独立
        /// 单测,它们用硬编码字面值锁住 quoting 规则本身,即便此镜像漂移也会被那一组
        /// 测试 catch;反之亦然。
        fn expect_quoted_path(p: &str) -> String {
            let escaped = p.replace('%', "%%%%");
            let needs_quote = p
                .chars()
                .any(|c| matches!(c, ' ' | '&' | '(' | ')' | '^' | ';' | '<' | '>' | '|' | ','));
            if needs_quote {
                format!("\"{escaped}\"")
            } else {
                escaped
            }
        }

        #[test]
        fn volta_windows_uses_volta_install() {
            // tempdir 路径里不含 "volta" 子串,所以在 tempdir 下手建一个 `Volta` 子目录
            // 才能让 `infer_install_source` 通过路径 normalize 后命中 `/volta/` 分支。
            // sibling 候选顺序 `[exe, cmd]`——Volta 是 Rust 写的 native binary,首选 .exe。
            // expected 通过 `expect_quoted_path` 算出,以适应 temp 根目录含特殊字符的环境。
            let (_dir, sub, bin_path) = setup_sibling("Volta", "codex.cmd", &["volta.exe"]);
            let cmd = anchored_command_from_paths("codex", &bin_path, &bin_path);
            let volta_full = format!("{}\\volta.exe", sub.to_string_lossy());
            // codex 自 5092fe51 起不在 prefers_official_update：直接锚定包管理器，无 `codex update ||` 前缀。
            let expected = format!("{} install @openai/codex", expect_quoted_path(&volta_full));
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn codex_standalone_uses_official_installer_for_its_verified_home() {
            let dir = super::lifecycle_fixture_dir();
            let home = dir.path().join("codex-home");
            let release_bin = home
                .join("packages")
                .join("standalone")
                .join("releases")
                .join("rust-v0.144.4")
                .join("bin");
            std::fs::create_dir_all(&release_bin).unwrap();
            let executable = release_bin.join("codex.exe");
            std::fs::write(&executable, "synthetic").unwrap();
            let real = std::fs::canonicalize(&executable).unwrap();
            let installation = ToolInstallation {
                path: executable.display().to_string(),
                version: Some("0.144.4".to_string()),
                runnable: true,
                error: None,
                source: "system".to_string(),
                is_path_default: true,
                real,
            };

            let canonical_home = std::fs::canonicalize(&home).unwrap();
            assert_eq!(
                codex_standalone_home_from_real(&installation.real).as_deref(),
                Some(canonical_home.as_path())
            );
            let script = codex_standalone_installer_script(&canonical_home).unwrap();
            assert!(script.contains("$env:CODEX_HOME"));
            assert!(script.contains("https://chatgpt.com/codex/install.ps1"));
            assert!(script.contains("Invoke-WebRequest"));
            assert!(script.contains("Remove-Item"));
            assert!(!script.contains("Invoke-Expression"));

            let command =
                codex_standalone_update_command_for_installation(&installation, Some(&home))
                    .expect("verified standalone install should use the official installer");
            let powershell = windows_powershell_path().unwrap();
            assert!(command.starts_with(&win_quote_path_for_batch(&powershell.to_string_lossy())));
            assert!(!command.starts_with("powershell "));

            let other_home = dir.path().join("other-home");
            std::fs::create_dir(&other_home).unwrap();
            assert_eq!(
                codex_standalone_update_command_for_installation(&installation, Some(&other_home)),
                None,
                "a linked config target must match the standalone home exactly"
            );
        }

        #[test]
        fn linked_codex_prefers_the_standalone_install_owned_by_the_link_target() {
            let dir = super::lifecycle_fixture_dir();
            let home = dir.path().join("codex-home");
            let release_bin = home
                .join("packages")
                .join("standalone")
                .join("releases")
                .join("rust-v0.144.4")
                .join("bin");
            std::fs::create_dir_all(&release_bin).unwrap();
            let executable = release_bin.join("codex.exe");
            std::fs::write(&executable, "synthetic").unwrap();
            let standalone = ToolInstallation {
                path: executable.display().to_string(),
                version: Some("0.144.4".to_string()),
                runnable: true,
                error: None,
                source: "system".to_string(),
                is_path_default: false,
                real: std::fs::canonicalize(&executable).unwrap(),
            };
            let unrelated_default = ToolInstallation {
                path: r"C:\unrelated\npm\codex.cmd".to_string(),
                version: Some("0.145.0".to_string()),
                runnable: true,
                error: None,
                source: "npm".to_string(),
                is_path_default: true,
                real: PathBuf::from(r"C:\unrelated\npm\codex.cmd"),
            };
            let expected =
                codex_standalone_update_command_for_installation(&standalone, Some(home.as_path()))
                    .unwrap();
            let installs = vec![unrelated_default, standalone];

            let update = protected_link_update_plan("codex", &installs, home.as_path())
                .expect("select standalone route owned by the linked target");
            assert_eq!(update.command, expected);
            assert_eq!(update.reason, "linked_config_verified_cli_update");
            assert_eq!(update.snapshots.len(), 1);
            assert_eq!(
                update.snapshots[0].entry_path,
                std::fs::canonicalize(&executable).unwrap()
            );

            let other_home = dir.path().join("other-home");
            std::fs::create_dir(&other_home).unwrap();
            assert_eq!(
                protected_link_update_command("codex", &installs, other_home.as_path()),
                None,
                "a discovered standalone install must not fall back to an unrelated default"
            );
        }

        #[test]
        fn unrelated_standalone_does_not_suppress_verified_package_route() {
            let dir = super::lifecycle_fixture_dir();
            let npm_global = dir.path().join("npm-global");
            let package = npm_global
                .join("node_modules")
                .join("@openai")
                .join("codex");
            std::fs::create_dir_all(&package).unwrap();
            std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#).unwrap();
            let codex = npm_global.join("codex.cmd");
            let npm = npm_global.join("npm.cmd");
            std::fs::write(&codex, "@echo off\r\n").unwrap();
            std::fs::write(&npm, "@echo off\r\necho %~dp0node_modules\r\n").unwrap();

            let other_home = dir.path().join("other-codex-home");
            let standalone_executable = other_home
                .join("packages")
                .join("standalone")
                .join("releases")
                .join("rust-v0.144.4")
                .join("bin")
                .join("codex.exe");
            std::fs::create_dir_all(standalone_executable.parent().unwrap()).unwrap();
            std::fs::write(&standalone_executable, "synthetic").unwrap();
            let protected_target = dir.path().join("linked-codex-home");
            std::fs::create_dir(&protected_target).unwrap();
            let installs = vec![
                ToolInstallation {
                    path: codex.display().to_string(),
                    version: Some("0.145.0".to_string()),
                    runnable: true,
                    error: None,
                    source: "npm".to_string(),
                    is_path_default: true,
                    real: std::fs::canonicalize(&codex).unwrap(),
                },
                ToolInstallation {
                    path: standalone_executable.display().to_string(),
                    version: Some("0.144.4".to_string()),
                    runnable: true,
                    error: None,
                    source: "system".to_string(),
                    is_path_default: false,
                    real: std::fs::canonicalize(&standalone_executable).unwrap(),
                },
            ];

            let plan = protected_link_update_plan("codex", &installs, &protected_target)
                .expect("unrelated standalone must not suppress the verified npm route");
            assert_eq!(plan.reason, "linked_config_package_manager_only");
            assert!(plan.command.contains("npm.cmd i -g @openai/codex@latest"));
            assert!(plan
                .snapshots
                .iter()
                .any(|snapshot| snapshot.ownership_probe.is_some()));
        }

        #[test]
        fn codex_standalone_rejects_lookalike_release_paths() {
            for path in [
                PathBuf::from(r"C:\home\packages\standalone\current\bin\codex.exe"),
                PathBuf::from(r"C:\home\packages\standalone\releases\v1\other\codex.exe"),
                PathBuf::from(r"C:\home\packages\other\releases\v1\bin\codex.exe"),
                PathBuf::from(r"C:\home\packages\standalone\releases\v1\bin\other.exe"),
            ] {
                assert_eq!(codex_standalone_home_from_real(&path), None, "{path:?}");
            }
            assert_eq!(
                codex_standalone_home_from_real(Path::new(
                    r"C:\home\packages\standalone\releases\v1\codex.exe"
                )),
                Some(PathBuf::from(r"C:\home")),
                "the legacy standalone layout remains supported"
            );
        }

        #[test]
        fn pnpm_windows_uses_pnpm_add() {
            // bin_path 落 `%LOCALAPPDATA%\pnpm\codex.cmd`,sibling 有 `pnpm.cmd` → 锚定到
            // `<dir>\pnpm.cmd add -g @openai/codex@latest`。用 add+@latest 而非 update,
            // 兼容"之前没通过 pnpm 装过"的幂等性场景。
            let (_dir, sub, bin_path) = setup_sibling("pnpm", "codex.cmd", &["pnpm.cmd"]);
            let cmd = anchored_command_from_paths("codex", &bin_path, &bin_path);
            let pnpm_full = format!("{}\\pnpm.cmd", sub.to_string_lossy());
            // codex 自 5092fe51 起不在 prefers_official_update：直接锚定包管理器，无 `codex update ||` 前缀。
            let expected = format!(
                "{} add -g @openai/codex@latest",
                expect_quoted_path(&pnpm_full)
            );
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn opencode_windows_uses_package_fallback_without_official_upgrade() {
            let (_dir, sub, bin_path) = setup_sibling("pnpm", "opencode.cmd", &["pnpm.cmd"]);
            let cmd = anchored_command_from_paths("opencode", &bin_path, &bin_path);
            let pnpm_full = format!("{}\\pnpm.cmd", sub.to_string_lossy());
            let expected = format!(
                "{} add -g opencode-ai@latest",
                expect_quoted_path(&pnpm_full)
            );
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn opencode_windows_static_fallback_skips_official_upgrade() {
            let cmd = static_fallback_command("opencode");
            assert_eq!(cmd, "npm i -g opencode-ai@latest");
            assert!(!cmd.contains("opencode upgrade"));
        }

        #[test]
        fn protected_link_opencode_requires_verified_npm_global_root() {
            let dir = tempfile::tempdir().unwrap();
            let npm_global = dir.path().join("npm-global");
            let node = dir.path().join("nodejs");
            std::fs::create_dir_all(npm_global.join("node_modules").join("opencode-ai")).unwrap();
            std::fs::create_dir_all(&node).unwrap();
            let opencode = npm_global.join("opencode.cmd");
            let npm = node.join("npm.cmd");
            std::fs::write(&opencode, "@echo off\r\n").unwrap();
            std::fs::write(
                npm_global
                    .join("node_modules")
                    .join("opencode-ai")
                    .join("package.json"),
                r#"{"name":"opencode-ai"}"#,
            )
            .unwrap();
            std::fs::write(
                &npm,
                format!(
                    "@echo off\r\necho {}\r\n",
                    npm_global.join("node_modules").display()
                ),
            )
            .unwrap();

            let command = protected_link_package_manager_command_from_candidates(
                "opencode",
                &opencode.to_string_lossy(),
                vec![npm],
                None,
            )
            .expect("matching npm global root should authorize protected-link update");
            assert!(command.contains("opencode-ai@latest"));
            assert!(!command.contains("opencode upgrade"));
        }

        #[test]
        fn protected_link_codex_accepts_verified_external_package_junction() {
            let fixture = super::lifecycle_fixture_dir();
            let npm_global = fixture.path().join("npm-global");
            let package_scope = npm_global.join("node_modules").join("@openai");
            let package_target = fixture.path().join("external-codex-package");
            let package_entry = package_scope.join("codex");
            let node = fixture.path().join("nodejs");
            let protected_config_target = fixture.path().join("codex-home");
            std::fs::create_dir_all(&package_scope).unwrap();
            std::fs::create_dir_all(&package_target).unwrap();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::create_dir_all(&protected_config_target).unwrap();
            std::fs::write(
                package_target.join("package.json"),
                r#"{"name":"@openai/codex"}"#,
            )
            .unwrap();
            let status = std::process::Command::new(
                windows_cmd_path().expect("locate Windows command processor"),
            )
            .args(["/C", "mklink", "/J"])
            .arg(&package_entry)
            .arg(&package_target)
            .status()
            .expect("create synthetic package Junction");
            assert!(status.success());

            let codex = npm_global.join("codex.cmd");
            let npm = node.join("npm.cmd");
            std::fs::write(&codex, "@echo off\r\n").unwrap();
            std::fs::write(
                &npm,
                format!(
                    "@echo off\r\necho {}\r\n",
                    npm_global.join("node_modules").display()
                ),
            )
            .unwrap();

            let plan = protected_link_package_manager_plan_from_candidates(
                "codex",
                &codex.to_string_lossy(),
                vec![npm.clone()],
                Some(&protected_config_target),
            )
            .expect("a verified npm-owned package Junction should allow Codex update");
            assert!(
                plan.package_junction_restore.is_some(),
                "verified Codex package Junction must retain a restoration plan"
            );
            let package_snapshot = plan
                .snapshots
                .into_iter()
                .find(|snapshot| snapshot.ownership_probe.is_some())
                .expect("retain npm package ownership evidence");
            verify_config_link_snapshot(&package_snapshot)
                .expect("unchanged package Junction must verify");
            assert!(plan.command.contains("@openai/codex@latest"));
            assert!(plan.command.contains("nodejs"));

            let alternate_global = fixture.path().join("alternate-npm-global");
            let alternate_package = alternate_global
                .join("node_modules")
                .join("@openai")
                .join("codex");
            std::fs::create_dir_all(&alternate_package).unwrap();
            std::fs::write(
                alternate_package.join("package.json"),
                r#"{"name":"@openai/codex"}"#,
            )
            .unwrap();
            std::fs::write(
                &npm,
                format!(
                    "@echo off\r\necho {}\r\n",
                    alternate_global.join("node_modules").display()
                ),
            )
            .unwrap();
            assert_eq!(
                verify_config_link_snapshot(&package_snapshot),
                Err("link_changed".to_string()),
                "a changed npm global-root report after planning must be rejected"
            );
            std::fs::write(
                &npm,
                format!(
                    "@echo off\r\necho {}\r\n",
                    npm_global.join("node_modules").display()
                ),
            )
            .unwrap();
            verify_config_link_snapshot(&package_snapshot)
                .expect("restoring the planned npm owner should verify");

            let package_child = package_target.join("protected-child");
            std::fs::create_dir_all(&package_child).unwrap();
            for protected_target in [
                package_target.as_path(),
                package_target.parent().expect("package target parent"),
                package_child.as_path(),
            ] {
                assert_eq!(
                    protected_link_package_manager_command_from_candidates(
                        "codex",
                        &codex.to_string_lossy(),
                        vec![node.join("npm.cmd")],
                        Some(protected_target),
                    ),
                    None,
                    "npm package roots must not equal, contain, or be contained by the protected target"
                );
            }

            std::fs::remove_dir(&package_entry).expect("remove synthetic package Junction");
            let replacement_target = fixture.path().join("replacement-codex-package");
            std::fs::create_dir_all(&replacement_target).unwrap();
            std::fs::write(
                replacement_target.join("package.json"),
                r#"{"name":"@openai/codex"}"#,
            )
            .unwrap();
            let status = std::process::Command::new(
                windows_cmd_path().expect("locate Windows command processor"),
            )
            .args(["/C", "mklink", "/J"])
            .arg(&package_entry)
            .arg(&replacement_target)
            .status()
            .expect("replace synthetic package Junction");
            assert!(status.success());
            assert_eq!(
                verify_config_link_snapshot(&package_snapshot),
                Err("link_changed".to_string()),
                "a package Junction swap after preflight must be rejected"
            );
        }

        fn write_codex_manifest(path: &Path, version: &str) {
            std::fs::write(
                path.join("package.json"),
                format!(r#"{{"name":"@openai/codex","version":"{version}"}}"#),
            )
            .unwrap();
        }

        fn codex_restore_fixture() -> (
            tempfile::TempDir,
            PackageJunctionRestorePlan,
            PathBuf,
            ConfigLinkSnapshot,
        ) {
            let fixture = super::lifecycle_fixture_dir();
            let npm_global = fixture.path().join("npm-global");
            let package_scope = npm_global.join("node_modules").join("@openai");
            let package_target = fixture.path().join("external-codex-package");
            let package_entry = package_scope.join("codex");
            let node = fixture.path().join("nodejs");
            let config_target = fixture.path().join("codex-home");
            let config_entry = fixture.path().join(".codex");
            std::fs::create_dir_all(&package_scope).unwrap();
            std::fs::create_dir_all(&package_target).unwrap();
            std::fs::create_dir_all(&node).unwrap();
            std::fs::create_dir_all(&config_target).unwrap();
            write_codex_manifest(&package_target, "1.0.0");
            std::fs::write(package_target.join("old.txt"), "old").unwrap();
            junction::create(&package_target, &package_entry).unwrap();
            junction::create(&config_target, &config_entry).unwrap();
            let config_snapshot = snapshot_config_path(&config_entry).unwrap().unwrap();

            let codex = npm_global.join("codex.cmd");
            let npm = node.join("npm.cmd");
            std::fs::write(&codex, "@echo off\r\n").unwrap();
            std::fs::write(
                &npm,
                format!(
                    "@echo off\r\necho {}\r\n",
                    npm_global.join("node_modules").display()
                ),
            )
            .unwrap();
            let package_plan = protected_link_package_manager_plan_from_candidates(
                "codex",
                &codex.to_string_lossy(),
                vec![npm],
                Some(&config_target),
            )
            .expect("verified npm Codex Junction should produce an update plan");
            let restore = package_plan
                .package_junction_restore
                .expect("verified npm Codex Junction should retain its target");
            (fixture, restore, config_entry, config_snapshot)
        }

        fn simulate_npm_replacing_package_junction(
            plan: &PackageJunctionRestorePlan,
            package_name: &str,
        ) {
            let metadata = std::fs::symlink_metadata(&plan.package_entry).unwrap();
            let identity = config_link_entry_identity(&plan.package_entry, &metadata).unwrap();
            delete_verified_junction(&plan.package_entry, &identity).unwrap();
            std::fs::create_dir(&plan.package_entry).unwrap();
            std::fs::write(
                plan.package_entry.join("package.json"),
                format!(r#"{{"name":"{package_name}","version":"2.0.0"}}"#),
            )
            .unwrap();
            std::fs::write(plan.package_entry.join("new.txt"), "new").unwrap();
        }

        fn assert_no_restore_artifacts(plan: &PackageJunctionRestorePlan) {
            for parent in [
                plan.package_entry.parent().unwrap(),
                plan.target.parent().unwrap(),
            ] {
                let artifacts = std::fs::read_dir(parent)
                    .unwrap()
                    .filter_map(Result::ok)
                    .filter_map(|entry| entry.file_name().into_string().ok())
                    .filter(|name| name.starts_with(".ai-switch-codex-"))
                    .collect::<Vec<_>>();
                assert!(
                    artifacts.is_empty(),
                    "temporary restoration artifacts remained in {}: {artifacts:?}",
                    parent.display()
                );
            }
        }

        #[test]
        fn codex_restore_planner_requires_an_actual_codex_junction() {
            let fixture = super::lifecycle_fixture_dir();
            let package_parent = fixture.path().join("npm-global/node_modules/@openai");
            let package_entry = package_parent.join("codex");
            let target = fixture.path().join("codex-target");
            std::fs::create_dir_all(&package_entry).unwrap();
            std::fs::create_dir_all(&target).unwrap();
            write_codex_manifest(&package_entry, "1.0.0");
            write_codex_manifest(&target, "1.0.0");

            let normal_snapshot = snapshot_config_path(&package_entry).unwrap().unwrap();
            assert!(package_junction_restore_plan(
                "codex",
                &package_entry,
                &normal_snapshot,
                "@openai/codex"
            )
            .is_none());

            std::fs::remove_dir_all(&package_entry).unwrap();
            junction::create(&target, &package_entry).unwrap();
            let junction_snapshot = snapshot_config_path(&package_entry).unwrap().unwrap();
            assert!(package_junction_restore_plan(
                "codex",
                &package_entry,
                &junction_snapshot,
                "@openai/codex"
            )
            .is_some());
            assert!(package_junction_restore_plan(
                "opencode",
                &package_entry,
                &junction_snapshot,
                "@openai/codex"
            )
            .is_none());
        }

        #[test]
        fn codex_package_cleanup_rejects_child_junction_without_following_it() {
            let fixture = super::lifecycle_fixture_dir();
            let cleanup_root = fixture.path().join("cleanup-root");
            let external_target = fixture.path().join("external-target");
            let child_junction = cleanup_root.join("linked-child");
            std::fs::create_dir_all(&cleanup_root).unwrap();
            std::fs::create_dir_all(&external_target).unwrap();
            let sentinel = external_target.join("keep.txt");
            std::fs::write(&sentinel, "keep").unwrap();
            junction::create(&external_target, &child_junction).unwrap();
            let metadata = std::fs::symlink_metadata(&cleanup_root).unwrap();
            let identity = config_link_entry_identity(&cleanup_root, &metadata).unwrap();

            assert_eq!(
                remove_verified_normal_tree(&cleanup_root, &identity),
                Err("package_junction_restore_failed:cleanup_reparse".to_string())
            );
            assert_eq!(std::fs::read_to_string(&sentinel).unwrap(), "keep");
            assert!(junction::exists(&child_junction).unwrap());

            let junction_metadata = std::fs::symlink_metadata(&child_junction).unwrap();
            let junction_identity =
                config_link_entry_identity(&child_junction, &junction_metadata).unwrap();
            delete_verified_junction(&child_junction, &junction_identity).unwrap();
            std::fs::remove_dir(&cleanup_root).unwrap();
        }

        #[test]
        fn codex_package_junction_preparation_failures_clean_artifacts() {
            for failpoint in [
                PackageJunctionRestoreFailpoint::AfterStaging,
                PackageJunctionRestoreFailpoint::AfterTemporaryJunction,
            ] {
                let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
                simulate_npm_replacing_package_junction(&plan, "@openai/codex");

                assert!(restore_package_junction_with_failpoint(&plan, Some(failpoint)).is_err());
                assert_eq!(
                    package_manifest_identity(&plan.package_entry, "@openai/codex")
                        .unwrap()
                        .version,
                    "2.0.0"
                );
                assert_eq!(
                    package_manifest_identity(&plan.target, "@openai/codex")
                        .unwrap()
                        .version,
                    "1.0.0"
                );
                assert_no_restore_artifacts(&plan);
                verify_config_link_snapshot(&config_snapshot)
                    .expect("configuration Junction must remain unchanged");
            }
        }

        #[test]
        fn codex_package_junction_restore_moves_updated_package_to_original_target() {
            let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
            simulate_npm_replacing_package_junction(&plan, "@openai/codex");

            let report = restore_package_junction(&plan).expect("restore package Junction");
            assert_eq!(report.tool, "codex");
            assert!(junction::exists(&plan.package_entry).unwrap());
            assert!(windows_paths_equal(
                &std::fs::canonicalize(&plan.package_entry).unwrap(),
                &plan.target
            ));
            assert_eq!(
                package_manifest_identity(&plan.target, "@openai/codex")
                    .unwrap()
                    .version,
                "2.0.0"
            );
            assert_eq!(
                std::fs::read_to_string(plan.target.join("new.txt")).unwrap(),
                "new"
            );
            assert!(!plan.target.join("old.txt").exists());
            assert_no_restore_artifacts(&plan);
            verify_config_link_snapshot(&config_snapshot)
                .expect("configuration Junction must remain unchanged");
        }

        #[test]
        fn codex_package_junction_restore_is_noop_when_npm_preserves_it() {
            let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();

            restore_package_junction(&plan).expect("preserved Junction should be accepted");
            assert!(junction::exists(&plan.package_entry).unwrap());
            assert_eq!(
                package_manifest_identity(&plan.target, "@openai/codex")
                    .unwrap()
                    .version,
                "1.0.0"
            );
            verify_config_link_snapshot(&config_snapshot)
                .expect("configuration Junction must remain unchanged");
        }

        #[test]
        fn codex_package_junction_restore_rejects_wrong_package_before_mutation() {
            let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
            simulate_npm_replacing_package_junction(&plan, "not-codex");

            assert!(restore_package_junction(&plan).is_err());
            assert!(!lifecycle_metadata_is_link(
                &std::fs::symlink_metadata(&plan.package_entry).unwrap()
            ));
            assert_eq!(
                package_manifest_identity(&plan.target, "@openai/codex")
                    .unwrap()
                    .version,
                "1.0.0"
            );
            verify_config_link_snapshot(&config_snapshot)
                .expect("configuration Junction must remain unchanged");
        }

        #[test]
        fn codex_package_junction_restore_rejects_target_and_parent_swaps() {
            {
                let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
                simulate_npm_replacing_package_junction(&plan, "@openai/codex");
                let displaced_target = plan.target.with_extension("displaced");
                std::fs::rename(&plan.target, &displaced_target).unwrap();
                std::fs::create_dir(&plan.target).unwrap();
                write_codex_manifest(&plan.target, "1.0.0");

                assert!(restore_package_junction(&plan).is_err());
                assert!(!lifecycle_metadata_is_link(
                    &std::fs::symlink_metadata(&plan.package_entry).unwrap()
                ));
                verify_config_link_snapshot(&config_snapshot)
                    .expect("configuration Junction must remain unchanged");
            }

            {
                let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
                simulate_npm_replacing_package_junction(&plan, "@openai/codex");
                let package_parent = plan.package_entry.parent().unwrap();
                let displaced_parent = package_parent.with_extension("displaced");
                std::fs::rename(package_parent, &displaced_parent).unwrap();
                std::fs::create_dir(package_parent).unwrap();
                std::fs::create_dir(&plan.package_entry).unwrap();
                write_codex_manifest(&plan.package_entry, "2.0.0");

                assert!(restore_package_junction(&plan).is_err());
                assert!(!lifecycle_metadata_is_link(
                    &std::fs::symlink_metadata(&plan.package_entry).unwrap()
                ));
                verify_config_link_snapshot(&config_snapshot)
                    .expect("configuration Junction must remain unchanged");
            }
        }

        #[test]
        fn codex_package_junction_restore_rejects_source_reparse_point() {
            let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
            simulate_npm_replacing_package_junction(&plan, "@openai/codex");
            let child_target = plan.package_entry.parent().unwrap().join("child-target");
            std::fs::create_dir(&child_target).unwrap();
            junction::create(&child_target, plan.package_entry.join("linked-child")).unwrap();

            let error = restore_package_junction(&plan).unwrap_err();
            assert!(error.contains("reparse"));
            assert!(!lifecycle_metadata_is_link(
                &std::fs::symlink_metadata(&plan.package_entry).unwrap()
            ));
            assert_eq!(
                package_manifest_identity(&plan.target, "@openai/codex")
                    .unwrap()
                    .version,
                "1.0.0"
            );
            assert_no_restore_artifacts(&plan);
            verify_config_link_snapshot(&config_snapshot)
                .expect("configuration Junction must remain unchanged");
        }

        #[test]
        fn codex_package_junction_restore_rolls_back_each_activation_boundary() {
            for failpoint in [
                PackageJunctionRestoreFailpoint::AfterTargetActivation,
                PackageJunctionRestoreFailpoint::AfterSourceBackup,
                PackageJunctionRestoreFailpoint::BeforeJunctionActivation,
            ] {
                let (_fixture, plan, _config_entry, config_snapshot) = codex_restore_fixture();
                simulate_npm_replacing_package_junction(&plan, "@openai/codex");

                assert!(restore_package_junction_with_failpoint(&plan, Some(failpoint)).is_err());
                assert!(!lifecycle_metadata_is_link(
                    &std::fs::symlink_metadata(&plan.package_entry).unwrap()
                ));
                assert_eq!(
                    package_manifest_identity(&plan.package_entry, "@openai/codex")
                        .unwrap()
                        .version,
                    "2.0.0"
                );
                assert_eq!(
                    package_manifest_identity(&plan.target, "@openai/codex")
                        .unwrap()
                        .version,
                    "1.0.0"
                );
                assert_no_restore_artifacts(&plan);
                verify_config_link_snapshot(&config_snapshot)
                    .expect("configuration Junction must remain unchanged");
            }
        }

        #[test]
        fn npm_windows_default_branch() {
            // 任意 system 类路径(不命中 volta/pnpm)→ 兜底 sibling npm.cmd 锚定。
            // 模拟 nvm-windows 的实际形态:`<NVM_HOME>\v22.0.0\codex.cmd`。
            let (_dir, sub, bin_path) = setup_sibling("v22.0.0", "codex.cmd", &["npm.cmd"]);
            let cmd = anchored_command_from_paths("codex", &bin_path, &bin_path);
            let npm_full = format!("{}\\npm.cmd", sub.to_string_lossy());
            // codex 自 5092fe51 起不在 prefers_official_update：直接锚定包管理器，无 `codex update ||` 前缀。
            let expected = format!(
                "{} i -g @openai/codex@latest",
                expect_quoted_path(&npm_full)
            );
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn windows_codex_without_a_package_manager_has_no_update_command() {
            // Codex self-update can report success while leaving a broken optional
            // platform dependency in place. Without a sibling package manager,
            // fail closed instead of invoking `codex update`.
            let (_dir, _sub, bin_path) = setup_sibling("", "codex.cmd", &[]);
            assert_eq!(
                anchored_command_from_paths("codex", &bin_path, &bin_path),
                None
            );
        }

        #[test]
        fn grok_windows_anchors_to_sibling_npm() {
            let (_dir, sub, bin_path) = setup_sibling("v22.0.0", "grok.cmd", &["npm.cmd"]);
            let cmd = anchored_command_from_paths("grok", &bin_path, &bin_path);
            let npm_full = format!("{}\\npm.cmd", sub.to_string_lossy());
            let expected = format!(
                "{} i -g @xai-official/grok@latest",
                expect_quoted_path(&npm_full)
            );
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn grok_native_windows_uses_self_update() {
            let (_dir, _sub, bin_path) = setup_sibling(".grok/bin", "grok.exe", &["npm.cmd"]);
            let cmd = anchored_command_from_paths("grok", &bin_path, &bin_path);
            let expected = format!("{} update", expect_quoted_path(&bin_path));
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn grok_windows_install_uses_native_installer_without_npm_fallback() {
            let install = static_fallback_command_for("grok", ToolLifecycleAction::Install);
            let native = grok_install_windows_command();
            assert_eq!(install, native);
            let expected_encoded = powershell_encoded_command(GROK_INSTALL_WINDOWS_SCRIPT);
            assert_eq!(
                native
                    .split_once("-EncodedCommand ")
                    .map(|(_, encoded)| encoded),
                Some(expected_encoded.as_str())
            );
        }

        #[test]
        fn windows_no_sibling_uses_cli_update_without_package_fallback() {
            // sibling 包管理器不存在(纯独立二进制)时,仍可锚定到 CLI 自身跑官方 update。
            // 只是没有包管理器 fallback。用 claude —— codex 自 5092fe51 起一律走 npm 锚定,
            // 已不再有官方 self-update 分支,故改用仍在 prefers_official_update 的 claude 覆盖此路径。
            let (_dir, _sub, bin_path) = setup_sibling("", "claude.cmd", &[]);
            let cmd = anchored_command_from_paths("claude", &bin_path, &bin_path);
            let expected = format!("{} update", expect_quoted_path(&bin_path));
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn hermes_windows_uses_cli_update() {
            // Hermes 自带 `hermes update`,不要再回退到 py/python/pip。即便同目录有
            // npm.cmd,也不应走 npm 分支。
            let (_dir, _sub, bin_path) = setup_sibling("", "hermes.exe", &["npm.cmd"]);
            let cmd = anchored_command_from_paths("hermes", &bin_path, &bin_path);
            let expected = format!("{} update", expect_quoted_path(&bin_path));
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn hermes_windows_static_fallback_uses_powershell_installer_without_pip() {
            let install = static_fallback_command_for("hermes", ToolLifecycleAction::Install);
            assert!(
                install
                    .starts_with("powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand "),
                "should use PowerShell EncodedCommand installer: {install}"
            );
            let encoded = install
                .split_once("-EncodedCommand ")
                .map(|(_, encoded)| encoded)
                .expect("installer should include encoded command");
            assert_eq!(
                encoded,
                powershell_encoded_command(HERMES_INSTALL_WINDOWS_SCRIPT)
            );
            let install_prefix = install
                .split_once("-EncodedCommand ")
                .map(|(prefix, _)| prefix)
                .expect("installer should include encoded command");
            assert!(
                !install_prefix.contains("|")
                    && !install_prefix.contains("-Command")
                    && !install_prefix.contains("python")
                    && !install_prefix.contains("pip"),
                "should hide PowerShell pipe from cmd.exe and avoid system Python/pip: {install}"
            );

            let update = static_fallback_command("hermes");
            assert!(
                update.starts_with(
                    "hermes update || powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand "
                ),
                "should try CLI update before PowerShell installer: {update}"
            );
            let fallback = update
                .split_once("||")
                .map(|(_, fallback)| fallback)
                .expect("update should include a fallback command");
            let fallback_prefix = fallback
                .split_once("-EncodedCommand ")
                .map(|(prefix, _)| prefix)
                .expect("fallback should include encoded command");
            assert!(
                !fallback_prefix.contains('|')
                    && !fallback_prefix.contains("-Command")
                    && !update.contains("call powershell")
                    && !fallback_prefix.contains("python")
                    && !fallback_prefix.contains("pip"),
                "PowerShell fallback should be encoded, not called like a batch file or use pip: {update}"
            );
        }

        #[test]
        fn windows_path_with_space_is_double_quoted() {
            // 含空格的路径(`C:\Program Files\...`)在生成命令时必须用双引号包,否则
            // bat / cmd /C 解析会把第一个空格当 token 分隔符,后续参数串错。**精确等值断言
            // 锁定引号位置**(starts_with+contains 会放过"双引号位置错了但仍能命中"的回归)。
            let (_dir, sub, bin_path) = setup_sibling("Program Files", "codex.cmd", &["npm.cmd"]);
            let cmd = anchored_command_from_paths("codex", &bin_path, &bin_path);
            let npm_full = format!("{}\\npm.cmd", sub.to_string_lossy());
            // codex 走 npm 锚定(5092fe51),含空格的 npm 全路径仍必须被双引号包裹。
            let expected = format!(
                "{} i -g @openai/codex@latest",
                expect_quoted_path(&npm_full)
            );
            assert_eq!(cmd.as_deref(), Some(expected.as_str()));
        }

        #[test]
        fn windows_full_batch_line_for_percent_path_uses_quadruple_escape() {
            // **完整生成的 batch 行**(`call ` + anchored cmd)对含字面 `%` 的路径必须
            // 4 倍转义 `%foo%` → `%%%%foo%%%%`:.bat parser 一轮还原为 `%%foo%%`,call
            // 二轮再还原为 `%foo%` 字面。helper 单测验证的是 `win_quote_path_for_batch`
            // 内部转义,这条 integration 测验证 anchored_command_from_paths 输出 + call
            // 包装后,**最终落到 .bat 的字符串**仍然闭合两轮 expansion。
            let (_dir, sub, bin_path) = setup_sibling("path%foo%", "codex.cmd", &["npm.cmd"]);
            let anchored = anchored_command_from_paths("codex", &bin_path, &bin_path).unwrap();
            // build_tool_action_line Windows 分支最终拼的就是 `call <anchored>`(中间
            // 没有其他变换),这里直接用 format! 复刻那一步,无需暴露内部 API。
            let batch_line = format!("call {anchored}");
            // 用 `expect_quoted_path` 算 npm 全路径的期望 quoting,**同时覆盖 temp 根
            // 含空格的环境**(否则 sub 本身含空格 + 子目录 `path%foo%` 触发 4 倍 `%` 转义
            // 会让 expected 漏引号、假失败)。
            let npm_full = format!("{}\\npm.cmd", sub.to_string_lossy());
            // codex 走 npm 锚定(5092fe51)：batch 行 = `call <npm 全路径> i -g ...`，
            // 含字面 `%` 的 npm 路径仍须 4 倍转义。
            let expected = format!(
                "call {} i -g @openai/codex@latest",
                expect_quoted_path(&npm_full)
            );
            assert_eq!(batch_line, expected);
            // 双重锁定:确认 4 倍转义子串存在 + 不出现"残留的二倍转义或字面 `%foo%`"。
            assert!(
                batch_line.contains("%%%%foo%%%%"),
                "batch 行应含 4 倍转义 `%%%%foo%%%%`: {batch_line}"
            );
            assert!(
                !batch_line.contains("path%foo%"),
                "batch 行不应含未转义的字面 `%foo%`(会被 call 二次解析展开): {batch_line}"
            );
        }
    }

    /// Windows-only helpers 单测——在 macOS/Linux 上整块通过 cfg 排除,不参与 `cargo test`。
    /// Windows CI(或本机 Windows 跑 cargo test)会激活这些用例。覆盖:①双引号
    /// quoting 镜像 POSIX 版;②sibling_bin_with_ext 在 fs 上按 ext 顺序探到第一个存在的、
    /// 全部不存在/空 dir 时返 None。tempdir 提供干净 fs 沙盒。
    #[cfg(target_os = "windows")]
    mod windows_helpers {
        use super::super::*;

        #[test]
        fn win_quote_clean_path_stays_bare() {
            // 普通路径不含特殊字符 → 不加引号,命令展示干净。
            assert_eq!(
                win_quote_path_for_batch("C:\\Users\\me\\npm.cmd"),
                "C:\\Users\\me\\npm.cmd"
            );
        }

        #[test]
        fn win_quote_spaced_path_gets_quoted() {
            assert_eq!(
                win_quote_path_for_batch("C:\\Program Files\\nodejs\\npm.cmd"),
                "\"C:\\Program Files\\nodejs\\npm.cmd\""
            );
        }

        #[test]
        fn win_quote_ampersand_path_gets_quoted() {
            // `&` 是 cmd 命令分隔符,NTFS 允许在路径中出现;没有引号会让 `call C:\A&B\npm.cmd`
            // 被解析为 `call C:\A` + `B\npm.cmd` 两条命令,执行错乱。
            assert_eq!(
                win_quote_path_for_batch("C:\\Tools&Dev\\npm.cmd"),
                "\"C:\\Tools&Dev\\npm.cmd\""
            );
        }

        #[test]
        fn win_quote_parens_path_gets_quoted() {
            // `(` / `)` 在 .bat 中是代码块语义,引号内才是字面意义。
            assert_eq!(
                win_quote_path_for_batch("C:\\Foo(x86)\\npm.cmd"),
                "\"C:\\Foo(x86)\\npm.cmd\""
            );
        }

        #[test]
        fn win_quote_caret_path_gets_quoted() {
            // `^` 是 cmd 的 escape character;包引号后是字面意义。
            assert_eq!(
                win_quote_path_for_batch("C:\\foo^bar\\npm.cmd"),
                "\"C:\\foo^bar\\npm.cmd\""
            );
        }

        #[test]
        fn win_quote_percent_is_escaped_to_quadruple_percent() {
            // `%` 经历 .bat 一轮 + call 二轮 expansion,要让 call 最终看到字面 `%FOO%`
            // 需要源 .bat 里写 `%%%%FOO%%%%`(一轮 → `%%FOO%%`,二轮 → `%FOO%` 字面)。
            // 用 `%%` 二倍转义只在 echo / 直接执行场景对,call 调用时会被还原成 variable
            // reference 进而被替换。**这一条用例锁住"call 二次解析"必须被 4 倍转义闭合**。
            assert_eq!(
                win_quote_path_for_batch("C:\\path%foo%\\npm.cmd"),
                "C:\\path%%%%foo%%%%\\npm.cmd"
            );
        }

        #[test]
        fn win_quote_percent_with_space_gets_both() {
            // `%` 4 倍转义与外层引号正交——含空格触发引号、含 `%` 触发 `%%%%` 转义,叠加。
            assert_eq!(
                win_quote_path_for_batch("C:\\my %dir%\\npm.cmd"),
                "\"C:\\my %%%%dir%%%%\\npm.cmd\""
            );
        }

        #[test]
        fn win_quote_needs_quote_uses_original_path() {
            // 回归 guard:`needs_quote` 判定基于**原路径**,不能用 escape 后字符串——
            // 否则原本无 token 边界字符的路径(如 `C:\path%foo%\npm.cmd`)在 escape
            // 引入更多 `%` 后被错误识别成"需要引号"。这是实现 bug 的隐性入口。
            // 入参不含任何 token 边界字符 → 不应加外层引号、只做 `%` 4 倍转义。
            let out = win_quote_path_for_batch("C:\\foo%bar%\\npm.cmd");
            assert!(!out.starts_with('"'), "纯 `%` 路径不应加外层引号: {out}");
        }

        #[test]
        fn sibling_bin_picks_first_existing_extension() {
            // 同目录同时存在 `npm.cmd` 和 `npm.exe` 时,候选顺序 `[cmd, exe]` 应取 .cmd——
            // 这是 Node.js 官方 installer 装出来的 idiom(.cmd 是入口、.exe 是 wrapper)。
            let dir = tempfile::tempdir().unwrap();
            let cmd_path = dir.path().join("npm.cmd");
            let exe_path = dir.path().join("npm.exe");
            std::fs::write(&cmd_path, "").unwrap();
            std::fs::write(&exe_path, "").unwrap();

            let codex = dir.path().join("codex.cmd").to_string_lossy().to_string();
            let found = sibling_bin_with_ext(&codex, "npm", &["cmd", "exe"]).unwrap();
            assert_eq!(found, cmd_path.to_string_lossy());
        }

        #[test]
        fn sibling_bin_volta_prefers_exe() {
            // Volta 是 Rust 写的 native binary,扩展名顺序应是 [exe, cmd]——若只有 .exe
            // 存在(常见情形),探到的就是它。
            let dir = tempfile::tempdir().unwrap();
            let exe_path = dir.path().join("volta.exe");
            std::fs::write(&exe_path, "").unwrap();

            let codex = dir.path().join("codex.exe").to_string_lossy().to_string();
            let found = sibling_bin_with_ext(&codex, "volta", &["exe", "cmd"]).unwrap();
            assert_eq!(found, exe_path.to_string_lossy());
        }

        #[test]
        fn sibling_bin_returns_none_when_none_exist() {
            // 同目录下没有任何候选 → None,锚定层据此退到静态命令。
            let dir = tempfile::tempdir().unwrap();
            let codex = dir.path().join("codex.cmd").to_string_lossy().to_string();
            assert!(sibling_bin_with_ext(&codex, "npm", &["cmd", "exe"]).is_none());
        }

        #[test]
        fn sibling_bin_returns_none_when_no_parent() {
            // bin_path 没有目录部分(纯文件名) → parent_dir 空串 → 返 None。
            assert!(sibling_bin_with_ext("codex.cmd", "npm", &["cmd"]).is_none());
        }

        #[test]
        fn wsl_hermes_command_uses_unix_installer_not_powershell_or_pip() {
            // 跨 wsl.exe 边界后跑的是 Linux,Windows PowerShell installer 不适用;
            // 也不要再走 python3/python pip 链,避免 Python 版本/pyenv shim 问题。
            let update_cmd =
                wsl_tool_action_shell_command("hermes", ToolLifecycleAction::Update).unwrap();
            assert!(
                update_cmd.starts_with("hermes update || bash -c 'tmp=$(mktemp) && curl -fsSL "),
                "WSL hermes 更新应先尝试 CLI 自更新再回退官方 installer,得到: {update_cmd}"
            );
            let fallback = update_cmd
                .split_once("||")
                .map(|(_, fallback)| fallback)
                .expect("update should include installer fallback");
            assert!(
                !fallback.contains('|')
                    && fallback.contains(" -o $tmp && bash $tmp")
                    && !update_cmd.contains("powershell")
                    && !update_cmd.contains("pip"),
                "WSL hermes fallback 不能依赖 pipefail/Windows installer/pip,得到: {update_cmd}"
            );

            let install_cmd =
                wsl_tool_action_shell_command("hermes", ToolLifecycleAction::Install).unwrap();
            assert!(
                install_cmd.starts_with("bash -c 'tmp=$(mktemp) && curl -fsSL "),
                "WSL hermes 安装应直接走官方 Unix installer,得到: {install_cmd}"
            );
            assert!(
                !install_cmd.contains('|') && install_cmd.contains(" -o $tmp && bash $tmp"),
                "WSL hermes 安装不应依赖 pipefail,得到: {install_cmd}"
            );
        }

        #[test]
        fn wsl_hermes_install_line_does_not_depend_on_outer_pipefail() {
            let line = build_wsl_tool_action_line("Ubuntu", HERMES_INSTALL_UNIX, None, None)
                .expect("valid WSL command line");
            assert!(line.starts_with("wsl.exe -d Ubuntu -- sh -c "));
            assert!(
                !line.contains("| bash") && line.contains(" -o $tmp && bash $tmp"),
                "WSL 子 shell 内不能出现 curl 管道安装器: {line}"
            );
        }

        #[test]
        fn wsl_install_uses_posix_install_priority() {
            let claude =
                wsl_tool_action_shell_command("claude", ToolLifecycleAction::Install).unwrap();
            assert!(
                claude.starts_with("bash -c 'tmp=$(mktemp) && curl -fsSL https://claude.ai/install.sh ")
                    && claude.contains(" || npm i -g @anthropic-ai/claude-code@latest"),
                "WSL claude install should prefer native POSIX installer with npm fallback: {claude}"
            );
            assert!(!claude.contains("| bash"));

            let opencode =
                wsl_tool_action_shell_command("opencode", ToolLifecycleAction::Install).unwrap();
            assert!(
                opencode.starts_with(
                    "bash -c 'tmp=$(mktemp) && curl -fsSL https://opencode.ai/install "
                ) && opencode.contains(" || npm i -g opencode-ai@latest"),
                "WSL opencode install should prefer native POSIX installer with npm fallback: {opencode}"
            );
            assert!(!opencode.contains("| bash"));

            let codex =
                wsl_tool_action_shell_command("codex", ToolLifecycleAction::Install).unwrap();
            assert_eq!(codex, "npm i -g @openai/codex@latest");

            let grok = wsl_tool_action_shell_command("grok", ToolLifecycleAction::Install).unwrap();
            assert!(
                grok.starts_with(
                    "bash -c 'tmp=$(mktemp) && curl -fsSL https://x.ai/cli/install.sh "
                ) && grok.contains(" || npm i -g @xai-official/grok@latest"),
                "WSL grok install should prefer native POSIX installer with npm fallback: {grok}"
            );
            assert!(!grok.contains("| bash"));
        }

        #[test]
        fn wsl_npm_tools_use_posix_update_chain_without_batch_call() {
            // WSL 内跑的是 POSIX shell,不能带 Windows batch 的 `call`。同时 update
            // fallback 仍应先尝试官方 CLI 自升级。
            let cmd = wsl_tool_action_shell_command("claude", ToolLifecycleAction::Update).unwrap();
            assert_eq!(
                cmd,
                "claude update || npm i -g @anthropic-ai/claude-code@latest"
            );
        }
    }

    /// `infer_install_source` 是判定锚定 idiom 的入口——nvm/homebrew/volta/pnpm/...
    /// 各对应不同的升级命令形态。函数内部已 `replace('\\','/').to_ascii_lowercase()`
    /// 归一化,Windows 反斜杠 + 大小写差异在此处不需要分平台。这里固化"哪条路径
    /// 算哪种来源"的归类断言,避免未来调整子串顺序时静默改变分类。
    mod install_source_classification {
        use super::super::*;
        use std::path::Path;

        #[test]
        fn macos_volta_with_dot_prefix() {
            assert_eq!(
                infer_install_source(Path::new("/Users/me/.volta/bin/codex")),
                "volta"
            );
        }

        #[test]
        fn windows_volta_localappdata_no_dot() {
            // `%LOCALAPPDATA%\Volta\bin\codex.exe` —— 没有前导点,靠兜底的 `/volta/`
            // 命中(归一化后小写)。如果只识别 `/.volta/`,Windows 这一类会落到 system。
            assert_eq!(
                infer_install_source(Path::new(
                    "C:\\Users\\me\\AppData\\Local\\Volta\\bin\\codex.exe"
                )),
                "volta"
            );
        }

        #[test]
        fn windows_pnpm_localappdata() {
            // `%LOCALAPPDATA%\pnpm\codex.cmd` —— pnpm 全局 bin 目录,识别为 pnpm 后
            // 锚定命令走 `pnpm add -g <pkg>@latest`,而不是 sibling npm。
            assert_eq!(
                infer_install_source(Path::new("C:\\Users\\me\\AppData\\Local\\pnpm\\codex.cmd")),
                "pnpm"
            );
        }

        #[test]
        fn windows_nvm_falls_back_to_system() {
            // nvm-windows 安装的工具路径不含 `.nvm`(它通常装在 `%APPDATA%\nvm` 或
            // `C:\Program Files\nodejs` symlink),刻意不识别成专属 source——锚定层
            // 会按 system → sibling npm.cmd 处理,跟 nvm-windows 的实际 idiom 一致
            // (它的全局包就是当前选中的 node 的 npm 装的)。
            assert_eq!(
                infer_install_source(Path::new(
                    "C:\\Users\\me\\AppData\\Roaming\\nvm\\v22.0.0\\codex.cmd"
                )),
                "system"
            );
        }

        #[test]
        fn windows_scoop_still_identified() {
            // Scoop 已有 `/scoop/` 分支;我们的 6 个工具都不是 scoop formula,所以这条
            // 实际不影响锚定决策(锚定层会用 sibling npm.cmd),但归类保留方便未来。
            assert_eq!(
                infer_install_source(Path::new("C:\\Users\\me\\scoop\\shims\\codex.cmd")),
                "scoop"
            );
        }
    }

    /// 锚定升级命令生成：用真实勘察到的安装路径固化为回归断言——
    /// 一台机器上 4 个工具恰好对应 4 种升级方式（原生 self-update / brew / nvm npm /
    /// homebrew npm），任何改动若打破其中一种都会立刻被这些用例拦下。
    #[cfg(not(target_os = "windows"))]
    mod anchored_upgrade {
        use super::super::*;
        use std::path::Path;

        fn inst(path: &str, is_default: bool) -> ToolInstallation {
            ToolInstallation {
                path: path.to_string(),
                version: None,
                runnable: true,
                error: None,
                source: infer_install_source(Path::new(path)).to_string(),
                is_path_default: is_default,
                // 测试场景下不需要走 fs canonicalize——POSIX 锚定测试关心的是
                // path/real 都被传给 anchored_command_from_paths 的纯字符串判定,
                // 已有用例(brew_formula_extraction / claude_native_*)是直接
                // 调 anchored_command_from_paths,不通过 installs_anchored_command,
                // 这里 real 是给上层 default_install + read 用,填同值即可。
                real: std::path::PathBuf::from(path),
            }
        }

        #[test]
        fn claude_native_installer_uses_self_update() {
            // ~/.local/bin/claude → 真身在 ~/.local/share/claude/versions/,自带 self-update;
            // 它不归 npm 管,且在 PATH 里比 nvm/homebrew 更靠前,用 npm 升级纯属白装。
            // **绝对路径调用 launcher** 避免 GUI 非登录 `bash -c` 时 PATH 没有
            // ~/.local/bin 导致 `claude: not found`(exit 127)而失败。
            let cmd = anchored_command_from_paths(
                "claude",
                "/Users/me/.local/bin/claude",
                "/Users/me/.local/share/claude/versions/2.1.146",
            );
            assert_eq!(cmd.as_deref(), Some("/Users/me/.local/bin/claude update"));
        }

        #[test]
        fn grok_native_installer_uses_self_update() {
            // ~/.grok/bin/grok is a launcher symlink into ~/.grok/downloads.
            // Updating it through npm would create or mutate a different install.
            let cmd = anchored_command_from_paths(
                "grok",
                "/Users/me/.grok/bin/grok",
                "/Users/me/.grok/downloads/grok-macos-aarch64",
            );
            assert_eq!(cmd.as_deref(), Some("/Users/me/.grok/bin/grok update"));
        }

        #[test]
        fn grok_custom_bin_dir_is_native_when_target_is_official_download() {
            let cmd = anchored_command_from_paths(
                "grok",
                "/Users/me/bin/grok",
                "/Users/me/.grok/downloads/grok-macos-aarch64",
            );
            assert_eq!(cmd.as_deref(), Some("/Users/me/bin/grok update"));
        }

        fn codex_homebrew_formula_uses_brew_not_self_update() {
            // Homebrew formula 归 brew 管理;即使 Codex 有 self-update,也不先改动
            // Cellar 内的安装内容。
            let cmd = anchored_command_from_paths(
                "codex",
                "/opt/homebrew/bin/codex",
                "/opt/homebrew/Cellar/codex/1.2.3/bin/codex",
            );
            assert_eq!(cmd.as_deref(), Some("/opt/homebrew/bin/brew upgrade codex"));
        }

        #[test]
        fn grok_nvm_anchors_to_npm_without_cli_update() {
            let cmd = anchored_command_from_paths(
                "grok",
                "/Users/me/.nvm/versions/node/v22.14.0/bin/grok",
                "/Users/me/.nvm/versions/node/v22.14.0/lib/node_modules/@xai-official/grok/bin/grok",
            );
            assert_eq!(
                cmd.as_deref(),
                Some(
                    "PATH='/Users/me/.nvm/versions/node/v22.14.0/bin':\"$PATH\" /Users/me/.nvm/versions/node/v22.14.0/bin/npm i -g @xai-official/grok@latest"
                )
            );
        }

        #[test]
        fn codex_nvm_anchors_to_that_npm() {
            // Codex 不走 self-update（`codex update` 在 npm 安装上只是裸 `npm install -g`，
            // 却会假成功掩盖平台二进制漏装）——直接锚定到同一个 node 的 npm，而非 PATH
            // 第一个 npm。损坏时的 uninstall+install 自愈见 codex_missing_platform_binary_*。
            let cmd = anchored_command_from_paths(
                "codex",
                "/Users/me/.nvm/versions/node/v22.14.0/bin/codex",
                "/Users/me/.nvm/versions/node/v22.14.0/lib/node_modules/@openai/codex/bin/codex.js",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("PATH='/Users/me/.nvm/versions/node/v22.14.0/bin':\"$PATH\" /Users/me/.nvm/versions/node/v22.14.0/bin/npm i -g @openai/codex@latest")
            );
        }

        #[test]
        fn homebrew_npm_global_package_anchors_not_brew() {
            // openclaw 装在 Homebrew node 的全局目录(lib/node_modules，非 Cellar)：
            // 是 npm 全局包，官方 update 失败后走 npm 锚定而非 brew upgrade。
            let cmd = anchored_command_from_paths(
                "openclaw",
                "/opt/homebrew/bin/openclaw",
                "/opt/homebrew/lib/node_modules/openclaw/openclaw.mjs",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("/opt/homebrew/bin/openclaw update --yes || PATH='/opt/homebrew/bin':\"$PATH\" /opt/homebrew/bin/npm i -g openclaw@latest")
            );
        }

        #[test]
        fn volta_self_update_chain_anchors_to_volta() {
            // `~/.volta/bin` 通常不在 GUI 非登录 `bash -c` 的 PATH 里,且用户可能
            // PATH 上还有另一份 volta → 必须绝对路径锚定到命令行命中的这一份。
            // 用 openclaw（仍在 prefers_official_update）覆盖 volta 分支的 self-update 链;
            // codex 已改为不 self-update（见 codex_volta_anchors_to_volta_install）。
            let cmd = anchored_command_from_paths(
                "openclaw",
                "/Users/me/.volta/bin/openclaw",
                "/Users/me/.volta/tools/image/packages/openclaw/lib/node_modules/openclaw",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("/Users/me/.volta/bin/openclaw update --yes || /Users/me/.volta/bin/volta install openclaw")
            );
        }

        #[test]
        fn codex_volta_anchors_to_volta_install() {
            // codex 锚定到命令行命中的那份 volta，但不 self-update：纯 `volta install`。
            let cmd = anchored_command_from_paths(
                "codex",
                "/Users/me/.volta/bin/codex",
                "/Users/me/.volta/tools/image/packages/codex/lib/node_modules/@openai/codex",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("/Users/me/.volta/bin/volta install @openai/codex")
            );
        }

        #[test]
        fn bun_uses_bun_add() {
            // OpenCode 先跑官方 upgrade;失败后 bun 同 volta:绝对路径写回原安装源。
            let cmd = anchored_command_from_paths(
                "opencode",
                "/Users/me/.bun/bin/opencode",
                "/Users/me/.bun/install/global/node_modules/opencode-ai/bin/opencode",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("/Users/me/.bun/bin/opencode upgrade || /Users/me/.bun/bin/bun add -g opencode-ai@latest")
            );
        }

        #[test]
        fn volta_path_with_space_is_quoted() {
            // volta 分支用 `<dir>/volta`,目录含空格时同样要 POSIX 引号包裹。
            let cmd = anchored_command_from_paths(
                "codex",
                "/Users/my name/.volta/bin/codex",
                "/Users/my name/.volta/tools/image/packages/codex/lib/node_modules/@openai/codex",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("'/Users/my name/.volta/bin/volta' install @openai/codex")
            );
        }

        #[test]
        fn bun_path_with_space_is_quoted() {
            // bun 分支与 volta 共享 sibling_bin + quote_path_for_shell,
            // 这条用例锁住 `bun add -g` 命令头部的引号包裹形态。
            let cmd = anchored_command_from_paths(
                "opencode",
                "/Users/my name/.bun/bin/opencode",
                "/Users/my name/.bun/install/global/node_modules/opencode-ai/bin/opencode",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("'/Users/my name/.bun/bin/opencode' upgrade || '/Users/my name/.bun/bin/bun' add -g opencode-ai@latest")
            );
        }

        #[test]
        fn hermes_uses_cli_update_anchor() {
            // Hermes 自带 `hermes update`;锚定到命令行默认那处 CLI,避免 cc-switch 猜
            // 系统 Python/pip 时撞上 Python >=3.11 或 pyenv shim 问题。
            let cmd = anchored_command_from_paths(
                "hermes",
                "/usr/local/bin/hermes",
                "/usr/local/bin/hermes",
            );
            assert_eq!(cmd.as_deref(), Some("/usr/local/bin/hermes update"));
        }

        #[test]
        fn opencode_native_install_uses_cli_upgrade_without_package_fallback() {
            // opencode install.sh 装到 ~/.opencode/bin（独立二进制、无同级 npm）：
            // 不能锚定到 `<dir>/npm`（必失败），但可以锚定到 CLI 自身跑官方 upgrade。
            let cmd = anchored_command_from_paths(
                "opencode",
                "/Users/me/.opencode/bin/opencode",
                "/Users/me/.opencode/bin/opencode",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("/Users/me/.opencode/bin/opencode upgrade")
            );
        }

        #[test]
        fn go_bin_opencode_uses_cli_upgrade_without_package_fallback() {
            // ~/go/bin 同理：无同级 npm，但 OpenCode 官方 upgrade 可由 CLI 自己处理。
            let cmd = anchored_command_from_paths(
                "opencode",
                "/Users/me/go/bin/opencode",
                "/Users/me/go/bin/opencode",
            );
            assert_eq!(cmd.as_deref(), Some("/Users/me/go/bin/opencode upgrade"));
        }

        #[test]
        fn fnm_install_anchors_to_that_npm() {
            // fnm 是自带同级 npm 的 node 管理器 → 锚定到那处的 npm。
            let cmd = anchored_command_from_paths(
                "codex",
                "/Users/me/.local/share/fnm_multishells/12345_abc/bin/codex",
                "/Users/me/.local/share/fnm_multishells/12345_abc/lib/node_modules/@openai/codex/bin/codex.js",
            );
            assert_eq!(
                cmd.as_deref(),
                Some(
                    "PATH='/Users/me/.local/share/fnm_multishells/12345_abc/bin':\"$PATH\" /Users/me/.local/share/fnm_multishells/12345_abc/bin/npm i -g @openai/codex@latest"
                )
            );
        }

        #[test]
        fn shell_metacharacters_in_executable_paths_are_quoted() {
            let path = "/Users/me/evil;touch/.nvm/versions/node/v22/bin/codex";
            let command = quote_path_for_shell(path);
            assert_eq!(
                command,
                "'/Users/me/evil;touch/.nvm/versions/node/v22/bin/codex'"
            );
        }

        #[test]
        fn shell_single_quotes_in_executable_paths_are_escaped() {
            assert_eq!(
                quote_path_for_shell("/Users/o'connor/.nvm/bin/npm"),
                "'/Users/o'\"'\"'connor/.nvm/bin/npm'"
            );
        }

        #[test]
        fn path_with_space_is_quoted() {
            let cmd = anchored_command_from_paths(
                "codex",
                "/Users/my name/.nvm/versions/node/v22/bin/codex",
                "/Users/my name/.nvm/versions/node/v22/lib/node_modules/@openai/codex/bin/codex.js",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("PATH='/Users/my name/.nvm/versions/node/v22/bin':\"$PATH\" '/Users/my name/.nvm/versions/node/v22/bin/npm' i -g @openai/codex@latest")
            );
        }

        #[test]
        fn npm_anchor_supplies_sibling_node_to_env_shebang() {
            use std::os::unix::fs::PermissionsExt;
            use std::process::Command;

            let temp = tempfile::tempdir().expect("temp dir should be created");
            let bin = temp.path().join("home dir/.nvm/versions/node/v22.14.0/bin");
            std::fs::create_dir_all(&bin).expect("node bin should be created");

            let marker = temp.path().join("sibling-node-used");
            let node = bin.join("node");
            let npm = bin.join("npm");
            std::fs::write(
                &node,
                format!(
                    "#!/bin/sh\nprintf sibling-node > {}\n",
                    shell_single_quote(&marker.to_string_lossy())
                ),
            )
            .expect("fake node should be written");
            std::fs::write(&npm, "#!/usr/bin/env node\n").expect("fake npm should be written");
            for executable in [&node, &npm] {
                let mut permissions = std::fs::metadata(executable)
                    .expect("fake executable metadata should exist")
                    .permissions();
                permissions.set_mode(0o755);
                std::fs::set_permissions(executable, permissions)
                    .expect("fake executable should be executable");
            }

            let codex = bin.join("codex").to_string_lossy().into_owned();
            let real = temp
                .path()
                .join("home dir/.nvm/versions/node/v22.14.0/lib/node_modules/@openai/codex/bin/codex.js")
                .to_string_lossy()
                .into_owned();
            let command = anchored_command_from_paths("codex", &codex, &real)
                .expect("nvm codex should produce an anchored npm command");
            let output = Command::new("/bin/bash")
                .args(["-c", &command])
                .env("PATH", "/usr/bin:/bin")
                .output()
                .expect("anchored npm command should start");

            assert!(
                output.status.success(),
                "anchored npm command failed: {}",
                decode_command_output(&output.stderr)
            );
            assert_eq!(
                std::fs::read_to_string(marker).expect("sibling node should leave a marker"),
                "sibling-node"
            );
        }

        #[test]
        fn claude_native_path_with_space_is_quoted() {
            // claude 分支同样要 POSIX 引号包裹含空格的 bin_path,
            // 否则 `/Users/my name/.local/bin/claude update` 会被 shell 拆词。
            let cmd = anchored_command_from_paths(
                "claude",
                "/Users/my name/.local/bin/claude",
                "/Users/my name/.local/share/claude/versions/2.1.146",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("'/Users/my name/.local/bin/claude' update")
            );
        }

        #[test]
        fn brew_path_with_space_is_quoted() {
            // brew 分支用 `<bin_path 同目录>/brew`,目录含空格时同样要引号包裹。
            let cmd = anchored_command_from_paths(
                "codex",
                "/opt/my brew/bin/codex",
                "/opt/my brew/Cellar/codex/1.2.3/bin/codex",
            );
            assert_eq!(
                cmd.as_deref(),
                Some("'/opt/my brew/bin/brew' upgrade codex")
            );
        }

        #[test]
        fn brew_formula_extraction() {
            assert_eq!(
                brew_formula_from_path("/opt/homebrew/Cellar/codex/1.2.3/bin/codex").as_deref(),
                Some("codex")
            );
            // node 全局包不在 Cellar 下 → 不是 formula。
            assert_eq!(
                brew_formula_from_path("/opt/homebrew/lib/node_modules/openclaw/openclaw.mjs"),
                None
            );
            assert_eq!(
                brew_formula_from_path("/Users/me/.nvm/versions/node/v22/lib/node_modules/x"),
                None
            );
        }

        #[test]
        fn sibling_bin_returns_none_when_bin_path_has_no_directory() {
            // bin_path 不含 `/` → parent_dir 返回空 → sibling_bin 不能拼出绝对路径
            // → None,让上游 anchored_command_from_paths 整体退化为静态命令兜底,
            // 而不是悄悄拼出 `npm i -g <pkg>` 这种依赖 PATH 的指令(违背"必须绝对路径"
            // 不变量)。实际从 enumerate_tool_installations 走的 bin_path 都是绝对路径,
            // 这条防线不期望被触发,但闭合了 helper 与函数文档的语义一致。
            assert_eq!(sibling_bin("codex", "npm"), None);
            assert_eq!(sibling_bin("", "brew"), None);
            // 含 `/` 即可拼出绝对路径——这是常规路径。
            assert_eq!(
                sibling_bin("/opt/homebrew/bin/gemini", "brew").as_deref(),
                Some("/opt/homebrew/bin/brew")
            );
        }

        #[test]
        fn default_install_prefers_path_default() {
            let installs = vec![
                inst("/opt/homebrew/bin/openclaw", false),
                inst("/Users/me/.nvm/versions/node/v22/bin/openclaw", true),
            ];
            assert_eq!(
                default_install(&installs).map(|i| i.path.as_str()),
                Some("/Users/me/.nvm/versions/node/v22/bin/openclaw")
            );
        }

        #[test]
        fn default_install_falls_back_to_sole_entry() {
            let installs = vec![inst("/opt/homebrew/bin/gemini", false)];
            assert_eq!(
                default_install(&installs).map(|i| i.path.as_str()),
                Some("/opt/homebrew/bin/gemini")
            );
        }

        #[test]
        fn default_install_none_when_ambiguous() {
            let installs = vec![
                inst("/opt/homebrew/bin/openclaw", false),
                inst("/Users/me/.nvm/versions/node/v22/bin/openclaw", false),
            ];
            assert!(default_install(&installs).is_none());
        }

        #[test]
        fn codex_missing_platform_binary_self_heals_via_uninstall_install() {
            // 平台二进制缺失 → `codex --version` 报 "Missing optional dependency" 退出非 0
            // → enumerate 标记 runnable=false。此状态下普通 `npm i -g @latest` 是 no-op 修不好,
            // 升级路径改用 uninstall+install 重装补回平台二进制（`|| true` 让 uninstall 在
            // set -e 下对半损坏包返回非 0 时仍继续 install）。
            let mut broken = inst("/Users/me/.nvm/versions/node/v22.14.0/bin/codex", true);
            broken.runnable = false;
            assert_eq!(
                installs_anchored_command("codex", &[broken]).as_deref(),
                Some("PATH='/Users/me/.nvm/versions/node/v22.14.0/bin':\"$PATH\" /Users/me/.nvm/versions/node/v22.14.0/bin/npm uninstall -g @openai/codex || true; PATH='/Users/me/.nvm/versions/node/v22.14.0/bin':\"$PATH\" /Users/me/.nvm/versions/node/v22.14.0/bin/npm i -g @openai/codex@latest")
            );
        }

        #[test]
        fn codex_runnable_uses_plain_npm_not_self_heal() {
            // 正常（runnable=true）的 codex 升级：锚定 npm，既不重装、也不跑会假成功
            // 掩盖损坏的 `codex update`。
            let healthy = inst("/Users/me/.nvm/versions/node/v22.14.0/bin/codex", true);
            let cmd = installs_anchored_command("codex", &[healthy]);
            assert_eq!(
                cmd.as_deref(),
                Some("PATH='/Users/me/.nvm/versions/node/v22.14.0/bin':\"$PATH\" /Users/me/.nvm/versions/node/v22.14.0/bin/npm i -g @openai/codex@latest")
            );
            assert!(!cmd.unwrap().contains("uninstall"));
        }

        #[test]
        fn codex_broken_homebrew_formula_uses_brew_not_npm_repair() {
            // brew formula 装的坏 codex（real 在 Cellar）：自愈门控必须收窄放行，回落到
            // `brew upgrade codex`——若误走 npm 重装，npm 够不到 Cellar 那份、反而旁路
            // 装第二份 npm 全局 codex 制造双安装。
            let broken = ToolInstallation {
                path: "/opt/homebrew/bin/codex".to_string(),
                version: None,
                runnable: false,
                error: None,
                source: "homebrew".to_string(),
                is_path_default: true,
                real: std::path::PathBuf::from("/opt/homebrew/Cellar/codex/1.2.3/bin/codex"),
            };
            assert_eq!(
                installs_anchored_command("codex", &[broken]).as_deref(),
                Some("/opt/homebrew/bin/brew upgrade codex")
            );
        }

        #[test]
        fn codex_broken_volta_uses_volta_install_not_npm_repair() {
            // volta 装的坏 codex：回落到 `volta install`，不走 npm 重装。
            let mut broken = inst("/Users/me/.volta/bin/codex", true);
            broken.runnable = false;
            assert_eq!(
                installs_anchored_command("codex", &[broken]).as_deref(),
                Some("/Users/me/.volta/bin/volta install @openai/codex")
            );
        }

        #[test]
        fn codex_broken_bun_uses_bun_add_not_phantom_npm() {
            // bun 装的坏 codex：回落到 `bun add`，且**绝不**拼出 `~/.bun/bin/npm`
            // （bun 目录下没有 npm，那条路径不存在、执行会直接失败）。
            let mut broken = inst("/Users/me/.bun/bin/codex", true);
            broken.runnable = false;
            let cmd = installs_anchored_command("codex", &[broken]);
            assert_eq!(
                cmd.as_deref(),
                Some("/Users/me/.bun/bin/bun add -g @openai/codex@latest")
            );
            assert!(!cmd.unwrap().contains("npm"));
        }

        #[test]
        fn first_abs_path_line_skips_shell_noise() {
            // 交互式 .zshrc 先打印欢迎语（如 powerlevel10k / 自定义提示），
            // command -v 的真实路径在其后 → 跳过噪音取真路径。
            assert_eq!(
                first_abs_path_line("🚀 Welcome back!\n/Users/me/.local/bin/claude\n"),
                Some("/Users/me/.local/bin/claude")
            );
            // 无噪音时取第一行。
            assert_eq!(
                first_abs_path_line("/opt/homebrew/bin/gemini\n"),
                Some("/opt/homebrew/bin/gemini")
            );
            // 输出里没有任何绝对路径 → None。
            assert_eq!(first_abs_path_line("welcome\nbye\n"), None);
        }

        #[test]
        fn is_conflicting_thresholds() {
            let make = |version: Option<&str>, runnable: bool| ToolInstallation {
                path: "/x".to_string(),
                version: version.map(str::to_string),
                runnable,
                error: None,
                source: "nvm".to_string(),
                is_path_default: false,
                real: std::path::PathBuf::from("/x"),
            };
            // 单处 → 不冲突。
            assert!(!is_conflicting(&[make(Some("1.0.0"), true)]));
            // 两处同版本、都能跑 → 不冲突（同版本装两遍不打扰）。
            assert!(!is_conflicting(&[
                make(Some("1.0.0"), true),
                make(Some("1.0.0"), true)
            ]));
            // 版本分歧 → 冲突。
            assert!(is_conflicting(&[
                make(Some("1.0.0"), true),
                make(Some("2.0.0"), true)
            ]));
            // 同版本但运行态混合（一个能跑、一个跑不起来）→ 冲突。
            assert!(is_conflicting(&[
                make(Some("1.0.0"), true),
                make(Some("1.0.0"), false)
            ]));
        }
    }

    /// install 端的"上游推荐 || npm 兜底"短路链:把工具→官方安装方式这一上游事实
    /// 固化为回归断言。任何方案改动若打破短路链结构或 URL,都会被这些用例拦下。
    #[cfg(not(target_os = "windows"))]
    mod install_strategy {
        use super::super::*;

        #[test]
        fn claude_install_prefers_native_with_npm_fallback() {
            // Anthropic 现在主推 native installer(claude.ai/install.sh),
            // 网络不通时短路到 npm 仍能装上;两段都得在,顺序也得对。
            let cmd = install_command_for("claude");
            assert!(
                cmd.contains("https://claude.ai/install.sh"),
                "should include official installer URL: {cmd}"
            );
            assert!(
                cmd.contains("@anthropic-ai/claude-code@latest"),
                "should keep npm package as fallback: {cmd}"
            );
            let parts: Vec<&str> = cmd.split("||").collect();
            assert_eq!(parts.len(), 2, "should be a two-step short-circuit chain");
            assert!(parts[0].contains("install.sh"), "native first: {cmd}");
            assert!(
                !parts[0].contains('|'),
                "native installer should avoid pipe: {cmd}"
            );
            assert!(parts[1].contains("npm i -g"), "npm second: {cmd}");
        }

        #[test]
        fn opencode_install_prefers_native_with_npm_fallback() {
            // SST 自家 install.sh 与 claude 同形态:bash 脚本、网络下载、装到 ~/.opencode/bin。
            let cmd = install_command_for("opencode");
            assert!(
                cmd.contains("https://opencode.ai/install"),
                "should include official installer URL: {cmd}"
            );
            assert!(
                cmd.contains("opencode-ai@latest"),
                "should keep npm package as fallback: {cmd}"
            );
            assert!(cmd.contains("||"), "should chain fallback: {cmd}");
            assert!(
                !cmd.split("||").next().unwrap_or_default().contains('|'),
                "native installer should avoid pipe: {cmd}"
            );
        }

        #[test]
        fn codex_install_keeps_static_npm() {
            // OpenAI 暂无独立 native installer,保持原裸 npm,不引入兜底链(无东西可兜底)。
            let cmd = install_command_for("codex");
            assert_eq!(cmd, "npm i -g @openai/codex@latest");
            assert!(!cmd.contains("||"));
        }

        #[test]
        fn grok_install_prefers_native_with_npm_fallback() {
            let cmd = install_command_for("grok");
            assert!(
                cmd.contains("https://x.ai/cli/install.sh"),
                "should include official installer URL: {cmd}"
            );
            assert!(
                cmd.contains("@xai-official/grok@latest"),
                "should keep npm package as fallback: {cmd}"
            );
            let parts: Vec<&str> = cmd.split("||").collect();
            assert_eq!(parts.len(), 2, "should be a two-step short-circuit chain");
            assert!(parts[0].contains("install.sh"), "native first: {cmd}");
            assert!(
                !parts[0].contains('|'),
                "native installer should avoid pipe: {cmd}"
            );
            assert!(parts[1].contains("npm i -g"), "npm second: {cmd}");
        }

        #[test]
        fn openclaw_install_keeps_static_npm() {
            let cmd = install_command_for("openclaw");
            assert_eq!(cmd, "npm i -g openclaw@latest");
        }

        #[test]
        fn update_fallbacks_use_official_cli_only_when_supported() {
            assert_eq!(
                static_fallback_command("claude"),
                "claude update || npm i -g @anthropic-ai/claude-code@latest"
            );
            assert_eq!(
                static_fallback_command("codex"),
                "npm i -g @openai/codex@latest"
            );
            assert!(!static_fallback_command("codex").contains("codex update"));
            assert_eq!(
                static_fallback_command("grok"),
                "npm i -g @xai-official/grok@latest"
            );
            assert!(!static_fallback_command("grok").contains("grok update"));
            assert_eq!(
                static_fallback_command("opencode"),
                "opencode upgrade || npm i -g opencode-ai@latest"
            );
            assert_eq!(
                static_fallback_command("openclaw"),
                "openclaw update --yes || npm i -g openclaw@latest"
            );
        }

        #[test]
        fn hermes_install_uses_official_installer() {
            // Hermes 官方 installer 会处理 Python 3.11+/uv 等运行时;不要再从 cc-switch
            // 里走 `python3 || python` pip 链。
            let cmd = install_command_for("hermes");
            assert!(
                cmd.starts_with("bash -c 'tmp=$(mktemp) && curl -fsSL ")
                    && cmd.contains("install.sh -o $tmp && bash $tmp"),
                "should use official installer: {cmd}"
            );
            assert!(
                !cmd.contains('|') && !cmd.contains("python") && !cmd.contains("pip"),
                "should not depend on pipefail or system Python/pip: {cmd}"
            );
        }

        #[test]
        fn hermes_update_fallback_uses_cli_update_then_installer() {
            // 锚定失败时也不回退 pip:先让 PATH 上的 hermes 自更新,找不到/失败再跑官方
            // installer。这样 pyenv 的 `python` shim 不会参与错误路径。
            let cmd = static_fallback_command("hermes");
            assert!(
                cmd.starts_with("hermes update || bash -c 'tmp=$(mktemp) && curl -fsSL "),
                "should try CLI update before official installer: {cmd}"
            );
            let fallback = cmd
                .split_once("||")
                .map(|(_, fallback)| fallback)
                .expect("update should include installer fallback");
            assert!(
                !fallback.contains('|') && !cmd.contains("python") && !cmd.contains("pip"),
                "should not depend on pipefail or system Python/pip: {cmd}"
            );
        }
    }

    #[cfg(target_os = "windows")]
    mod wsl_helpers {
        use super::super::*;

        #[test]
        fn test_is_valid_shell() {
            assert!(is_valid_shell("bash"));
            assert!(is_valid_shell("zsh"));
            assert!(is_valid_shell("sh"));
            assert!(is_valid_shell("fish"));
            assert!(is_valid_shell("dash"));
            assert!(is_valid_shell("/usr/bin/bash"));
            assert!(is_valid_shell("/bin/zsh"));
            assert!(!is_valid_shell("powershell"));
            assert!(!is_valid_shell("cmd"));
            assert!(!is_valid_shell(""));
        }

        #[test]
        fn test_is_valid_shell_flag() {
            assert!(is_valid_shell_flag("-c"));
            assert!(is_valid_shell_flag("-lc"));
            assert!(is_valid_shell_flag("-lic"));
            assert!(!is_valid_shell_flag("-x"));
            assert!(!is_valid_shell_flag(""));
            assert!(!is_valid_shell_flag("--login"));
        }

        #[test]
        fn test_default_flag_for_shell() {
            assert_eq!(default_flag_for_shell("sh"), "-c");
            assert_eq!(default_flag_for_shell("dash"), "-c");
            assert_eq!(default_flag_for_shell("/bin/dash"), "-c");
            assert_eq!(default_flag_for_shell("fish"), "-lc");
            assert_eq!(default_flag_for_shell("bash"), "-lic");
            assert_eq!(default_flag_for_shell("zsh"), "-lic");
            assert_eq!(default_flag_for_shell("/usr/bin/zsh"), "-lic");
        }

        #[test]
        fn test_is_valid_wsl_distro_name() {
            assert!(is_valid_wsl_distro_name("Ubuntu"));
            assert!(is_valid_wsl_distro_name("Ubuntu-22.04"));
            assert!(is_valid_wsl_distro_name("my_distro"));
            assert!(!is_valid_wsl_distro_name(""));
            assert!(!is_valid_wsl_distro_name("distro with spaces"));
            assert!(!is_valid_wsl_distro_name(&"a".repeat(65)));
        }
    }

    #[test]
    fn opencode_extra_search_paths_includes_install_and_fallback_dirs() {
        let home = PathBuf::from("/home/tester");
        let install_dir = Some(std::ffi::OsString::from("/custom/opencode/bin"));
        let xdg_bin_dir = Some(std::ffi::OsString::from("/xdg/bin"));
        let gopath =
            std::env::join_paths([PathBuf::from("/go/path1"), PathBuf::from("/go/path2")]).ok();

        let paths = opencode_extra_search_paths(&home, install_dir, xdg_bin_dir, gopath);

        assert_eq!(paths[0], PathBuf::from("/custom/opencode/bin"));
        assert_eq!(paths[1], PathBuf::from("/xdg/bin"));
        assert!(paths.contains(&PathBuf::from("/home/tester/bin")));
        assert!(paths.contains(&PathBuf::from("/home/tester/.opencode/bin")));
        assert!(paths.contains(&PathBuf::from("/home/tester/.bun/bin")));
        assert!(paths.contains(&PathBuf::from("/home/tester/go/bin")));
        assert!(paths.contains(&PathBuf::from("/go/path1/bin")));
        assert!(paths.contains(&PathBuf::from("/go/path2/bin")));
    }

    #[test]
    fn opencode_extra_search_paths_deduplicates_repeated_entries() {
        let home = PathBuf::from("/home/tester");
        let same_dir = Some(std::ffi::OsString::from("/same/path"));

        let paths = opencode_extra_search_paths(&home, same_dir.clone(), same_dir, None);

        let count = paths
            .iter()
            .filter(|path| path.as_path() == Path::new("/same/path"))
            .count();
        assert_eq!(count, 1);
    }

    #[test]
    fn opencode_extra_search_paths_deduplicates_bun_default_dir() {
        let home = PathBuf::from("/home/tester");
        let paths = opencode_extra_search_paths(&home, None, None, None);

        let count = paths
            .iter()
            .filter(|path| path.as_path() == Path::new("/home/tester/.bun/bin"))
            .count();
        assert_eq!(count, 1);
    }

    #[test]
    fn grok_extra_search_paths_prefers_override_then_default_native_dir() {
        let home = PathBuf::from("/home/tester");
        let paths =
            grok_extra_search_paths(&home, Some(std::ffi::OsString::from("/custom/grok/bin")));

        assert_eq!(paths[0], PathBuf::from("/custom/grok/bin"));
        assert_eq!(paths[1], PathBuf::from("/home/tester/.grok/bin"));
    }

    #[test]
    fn grok_extra_search_paths_deduplicates_default_override() {
        let home = PathBuf::from("/home/tester");
        let paths = grok_extra_search_paths(
            &home,
            Some(std::ffi::OsString::from("/home/tester/.grok/bin")),
        );

        assert_eq!(paths, vec![PathBuf::from("/home/tester/.grok/bin")]);
    }

    #[test]
    fn cli_path_env_search_paths_include_path_entries_and_dedupe() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        std::fs::create_dir_all(&first).expect("first dir should be created");
        std::fs::create_dir_all(&second).expect("second dir should be created");

        let path_env = std::env::join_paths([first.clone(), second.clone(), first.clone()])
            .expect("test path env should be joinable");
        let mut paths = vec![first.clone()];

        extend_from_cli_path_env(&mut paths, Some(path_env));

        assert!(paths.contains(&second));
        assert_eq!(paths.iter().filter(|path| *path == &first).count(), 1);
    }

    #[test]
    fn child_search_paths_include_existing_children_with_suffix() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let base = temp.path().join("node");
        let bin = base.join("25.8.0").join("bin");
        std::fs::create_dir_all(&bin).expect("version bin should be created");

        let mut paths = Vec::new();
        extend_existing_child_search_paths(&mut paths, &base, Some("bin"));

        assert!(paths.contains(&bin));
    }

    #[test]
    fn env_child_dir_appends_child_and_dedupes() {
        let base = std::ffi::OsString::from("/custom/toolchain");
        let mut paths = Vec::new();

        push_env_child_dir(&mut paths, Some(base.clone()), "bin");
        push_env_child_dir(&mut paths, Some(base), "bin");

        assert_eq!(paths, vec![PathBuf::from("/custom/toolchain").join("bin")]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cli_path_env_skips_windows_apps_alias_dir() {
        assert!(is_windows_app_execution_alias_dir(Path::new(
            r"C:\Users\tester\AppData\Local\Microsoft\WindowsApps"
        )));
        assert!(!is_windows_app_execution_alias_dir(Path::new(
            r"C:\Users\tester\AppData\Roaming\npm"
        )));
    }

    #[test]
    fn mise_node_search_paths_include_shims_and_installed_node_bins() {
        let temp = tempfile::tempdir().expect("temp dir should be created");
        let home = temp.path();
        let node_bin = home
            .join(".local/share/mise/installs/node/25.8.0")
            .join("bin");
        std::fs::create_dir_all(&node_bin).expect("node bin should be created");

        let mut paths = Vec::new();
        extend_mise_node_search_paths(&mut paths, home);

        assert!(paths.contains(&home.join(".local/share/mise/shims")));
        assert!(paths.contains(&node_bin));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn tool_executable_candidates_non_windows_uses_plain_binary_name() {
        let dir = PathBuf::from("/usr/local/bin");
        let candidates = tool_executable_candidates("opencode", &dir);

        assert_eq!(candidates, vec![PathBuf::from("/usr/local/bin/opencode")]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn tool_executable_candidates_windows_includes_cmd_exe_and_plain_name() {
        let dir = PathBuf::from("C:\\tools");
        let candidates = tool_executable_candidates("opencode", &dir);

        assert_eq!(
            candidates,
            vec![
                PathBuf::from("C:\\tools\\opencode.cmd"),
                PathBuf::from("C:\\tools\\opencode.exe"),
                PathBuf::from("C:\\tools\\opencode"),
            ]
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn tool_executable_candidates_windows_skips_shadowed_npm_unix_shim() {
        let dir = tempfile::tempdir().expect("temp dir should be created");
        let extensionless = dir.path().join("codex");
        let cmd = dir.path().join("codex.cmd");
        std::fs::write(&extensionless, "").expect("extensionless shim should be created");
        std::fs::write(&cmd, "").expect("cmd shim should be created");

        let candidates = tool_executable_candidates("codex", dir.path());

        assert_eq!(candidates, vec![cmd.clone(), dir.path().join("codex.exe")]);
        assert!(!candidates.contains(&extensionless));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_runnable_sibling_prefers_cmd_over_extensionless_tool() {
        let dir = tempfile::tempdir().expect("temp dir should be created");
        let extensionless = dir.path().join("codex");
        let cmd = dir.path().join("codex.cmd");
        std::fs::write(&extensionless, "").expect("extensionless shim should be created");
        std::fs::write(&cmd, "").expect("cmd shim should be created");

        let preferred = windows_runnable_sibling_for_extensionless_tool(&extensionless);

        assert_eq!(preferred.as_deref(), Some(cmd.as_path()));
    }

    #[test]
    fn resolve_launch_cwd_accepts_existing_directory() {
        let resolved =
            resolve_launch_cwd(Some(std::env::temp_dir().to_string_lossy().into_owned()))
                .expect("temp dir should resolve")
                .expect("temp dir should be present");

        assert!(resolved.is_dir());
    }

    #[test]
    fn resolve_launch_cwd_rejects_missing_directory() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock should be after epoch")
            .as_nanos();
        let missing = std::env::temp_dir().join(format!("cc-switch-missing-{unique}"));

        let error = resolve_launch_cwd(Some(missing.to_string_lossy().into_owned()))
            .expect_err("missing directory should fail");

        assert!(error.contains("目录不存在"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn iterm2_applescript_cold_start_avoids_current_window_before_one_exists() {
        let script = build_macos_iterm2_applescript(Path::new("/tmp/cc_switch_launcher.sh"));

        let cold_start_branch = script
            .split("else\n        activate")
            .nth(1)
            .expect("cold start branch should be present")
            .split("    end if\n    tell current session")
            .next()
            .expect("cold start branch should end before writing command");

        assert!(cold_start_branch.contains("repeat while (count of windows) = 0"));
        assert!(cold_start_branch.contains("create window with default profile"));
        assert!(!cold_start_branch.contains("tell current window"));
        assert!(!cold_start_branch.contains("create tab with default profile"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn iterm2_applescript_keeps_new_tab_behavior_for_existing_windows() {
        let script = build_macos_iterm2_applescript(Path::new("/tmp/cc_switch_launcher.sh"));

        let running_branch = script
            .split("if was_running then")
            .nth(1)
            .expect("already-running branch should be present")
            .split("else\n        activate")
            .next()
            .expect("already-running branch should end before cold start branch");

        assert!(running_branch.contains("if (count of windows) = 0 then"));
        assert!(running_branch.contains("create window with default profile"));
        assert!(running_branch.contains("create tab with default profile"));
    }

    /// Terminal `activate` creates a default empty window on cold start; `launch` does not.
    #[cfg(target_os = "macos")]
    #[test]
    fn terminal_applescript_cold_start_uses_launch_before_do_script() {
        let script = build_macos_terminal_applescript(Path::new("/tmp/cc_switch_launcher.sh"));

        assert!(
            script.contains(r#"set was_running to application "Terminal" is running"#),
            "missing was_running detection:\n{script}"
        );
        // Cold launches avoid `activate` until after `do script`, so no default empty window is created first.
        assert!(
            script.contains(
                "else\n        launch\n        do script launcher_script\n        activate"
            ),
            "cold start should launch before activating:\n{script}"
        );
        // Already-running launches should create a fresh session.
        assert!(
            script.contains(
                "if was_running then\n        activate\n        do script launcher_script\n"
            ),
            "already-running branch should use bare do script:\n{script}"
        );
        assert!(
            script.contains(r#"set launcher_script to "exec sh '/tmp/cc_switch_launcher.sh'""#),
            "Terminal should replace the auto-created shell:\n{script}"
        );
    }

    /// Restored windows should not receive the launcher command.
    #[cfg(target_os = "macos")]
    #[test]
    fn terminal_applescript_does_not_hijack_restored_windows() {
        let script = build_macos_terminal_applescript(Path::new("/tmp/cc_switch_launcher.sh"));
        assert!(
            !script.contains(" in window 1"),
            "should not inject into an existing/restored Terminal window:\n{script}"
        );
        assert!(
            !script.contains("count of windows"),
            "should not infer restored-window safety from window count:\n{script}"
        );
    }

    /// Ghostty cold starts use `initial-command`; warm starts use the scripting dictionary.
    #[cfg(target_os = "macos")]
    #[test]
    fn ghostty_applescript_cold_start_uses_initial_command() {
        let script = build_macos_ghostty_applescript(Path::new("/tmp/cc_switch_launcher.sh"));

        // Warm launches execute through the AppleScript command property, not `open -na ... -e`.
        assert!(
            script.contains(r#"set launcher_command to "sh '/tmp/cc_switch_launcher.sh'""#),
            "missing launcher_command:\n{script}"
        );
        assert!(script.contains("if was_running then"));
        assert!(script.contains("new window with configuration {command:launcher_command}"));
        assert!(
            !script.contains(" --args -e"),
            "should not execute through open -na -e:\n{script}"
        );
        // Cold launches make Ghostty's first default surface execute the launcher.
        assert!(script.contains(r#"set was_running to application "Ghostty" is running"#));
        assert!(
            script.contains(
                r#"do shell script "open -na Ghostty --args --quit-after-last-window-closed=true " & quoted form of ("--initial-command=" & launcher_command)"#
            ),
            "cold start should use initial-command:\n{script}"
        );
        assert!(
            !script.contains("--initial-window=false"),
            "should not rely on initial-window=false:\n{script}"
        );
        assert!(
            !script.contains("delay 0.5"),
            "should not rely on a fixed delay:\n{script}"
        );
        assert!(
            !script.contains("old_ids"),
            "should not track default windows for closing:\n{script}"
        );
        assert!(
            !script.contains("close window"),
            "should not close a default window:\n{script}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dash_c_command_wraps_script_path_inside_quoted_arg() {
        // The script path must stay inside the `-c` string, not as a bare argv.
        let s = build_macos_dash_c_command(Path::new("/tmp/cc_switch_launcher_1.sh"));
        assert_eq!(s, "exec sh '/tmp/cc_switch_launcher_1.sh'");

        // Spaces and single quotes must stay shell-safe too.
        let s2 = build_macos_dash_c_command(Path::new("/Users/me/it's dir/x.sh"));
        assert_eq!(s2, r#"exec sh '/Users/me/it'"'"'s dir/x.sh'"#);
    }

    /// AppleScript launchers need both shell-path quoting and AppleScript string quoting.
    #[cfg(target_os = "macos")]
    #[test]
    fn applescript_builders_safely_quote_special_paths() {
        // First shell-quote the path, then wrap the whole command as an AppleScript string.
        let expected = r#""sh '/Users/me/it'\"'\"'s dir/x.sh'""#;
        let p = Path::new("/Users/me/it's dir/x.sh");
        assert_eq!(applescript_launcher_command(p), expected);
        assert_eq!(
            applescript_exec_launcher_command(p),
            r#""exec sh '/Users/me/it'\"'\"'s dir/x.sh'""#
        );
        assert!(
            build_macos_terminal_applescript(p)
                .contains(r#""exec sh '/Users/me/it'\"'\"'s dir/x.sh'""#),
            "Terminal did not quote safely"
        );
        assert!(
            build_macos_iterm2_applescript(p)
                .contains(r#""exec sh '/Users/me/it'\"'\"'s dir/x.sh'""#),
            "iTerm2 did not quote safely"
        );
        assert!(
            build_macos_ghostty_applescript(p).contains(expected),
            "Ghostty did not keep the non-exec launcher"
        );
    }

    #[test]
    fn build_windows_cwd_command_str_uses_cd_for_drive_paths() {
        let command = build_windows_cwd_command_str(r"C:\work\repo");

        assert_eq!(command, "cd /d \"C:\\work\\repo\" || exit /b 1\r\n");
    }

    #[test]
    fn build_windows_cwd_command_str_uses_pushd_for_unc_paths() {
        let command = build_windows_cwd_command_str(r"\\wsl$\Ubuntu\home\coder\repo");

        assert_eq!(
            command,
            "pushd \"\\\\wsl$\\Ubuntu\\home\\coder\\repo\" || exit /b 1\r\n"
        );
    }

    #[test]
    fn build_windows_cwd_command_str_escapes_batch_metacharacters() {
        let command = build_windows_cwd_command_str(r"\\server\share\100%&(test)");

        assert_eq!(
            command,
            "pushd \"\\\\server\\share\\100%%^&^(test^)\" || exit /b 1\r\n"
        );
    }
}
