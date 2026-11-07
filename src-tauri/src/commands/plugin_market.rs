//! 插件市场管理（AIswitch+ 特色功能）
//!
//! 统一管理 Claude Code / Codex 的原生插件市场：市场源的添加/移除/更新、
//! 插件的浏览/安装/卸载/启停。所有操作都通过各家 CLI 的原生子命令完成
//! （`claude plugin …` / `codex plugin …`），不手改插件注册表 JSON / config.toml，
//! 避免与 CLI 运行时写文件冲突。安装直接从市场源行上的按钮发起（源名@源名），
//! 无市场浏览列表、无批量安装；官方/内置市场源及其插件对界面隐藏。
//!
//! Windows 下所有子进程 spawn 都带 CREATE_NO_WINDOW，GUI 触发不闪控制台。

use serde::Serialize;
use std::path::PathBuf;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 支持插件管理的应用
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PluginApp {
    Claude,
    Codex,
}

impl PluginApp {
    fn parse(app: &str) -> Result<Self, String> {
        match app {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            other => Err(format!("不支持插件管理的应用: {other}")),
        }
    }

    fn cli_name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

// ========== 数据结构（前端消费） ==========

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMarketplace {
    pub name: String,
    /// GitHub repo / URL / 本地路径（尽力从 CLI 输出提取，可能为空）
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntry {
    /// `name@marketplace` 形式，安装/卸载用它
    pub id: String,
    pub name: String,
    pub marketplace: Option<String>,
    pub version: Option<String>,
    /// 插件简介（市场浏览时帮助挑选）
    pub description: Option<String>,
    pub installed: bool,
    pub enabled: bool,
    /// 已安装但当前不可用（市场已移除等）
    pub available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginStorageEntry {
    pub app: String,
    /// 原始路径（~/.claude/plugins 或 ~/.codex/plugins）
    pub source: String,
    pub managed: bool,
    /// Junction 当前指向（未托管时为 null）
    pub target: Option<String>,
}

// ========== 子进程执行 ==========

/// 定位并运行 CLI 的方式：直接 spawn .exe，或经 `cmd /C` 运行 npm 的 .cmd shim。
enum ToolInvocation {
    Direct(PathBuf),
    ViaCmd(PathBuf),
}

impl ToolInvocation {
    fn build(&self) -> std::process::Command {
        match self {
            Self::Direct(path) => std::process::Command::new(path),
            Self::ViaCmd(path) => {
                let mut cmd = std::process::Command::new("cmd");
                cmd.arg("/C").arg(path);
                cmd
            }
        }
    }
}

/// 解析 CLI 可执行文件。npm 全局安装的是无扩展名 shim + `claude.cmd`，
/// 并没有 claude.exe，所以不能按扩展名过滤 exe；优先 .exe 直跑，
/// 否则经 cmd /C 执行 .cmd shim。GUI 的 PATH 可能窄于终端，where 失败时
/// 回退到 %APPDATA%\npm 兜底目录。
fn resolve_cli_invocation(app: PluginApp) -> Result<ToolInvocation, String> {
    let tool = app.cli_name();

    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut where_ok = false;
    let mut cmd = std::process::Command::new("where.exe");
    cmd.arg(tool);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(output) = cmd.output() {
        if output.status.success() {
            where_ok = true;
            candidates.extend(
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .map(|line| PathBuf::from(line.trim()))
                    .filter(|path| path.exists()),
            );
        }
    }
    if !where_ok {
        if let Some(app_data) = std::env::var_os("APPDATA") {
            let npm_dir = PathBuf::from(&app_data).join("npm");
            for ext in ["exe", "cmd", "bat"] {
                let candidate = npm_dir.join(format!("{tool}.{ext}"));
                if candidate.exists() {
                    candidates.push(candidate);
                }
            }
        }
    }

    for candidate in &candidates {
        if candidate.extension().is_some_and(|ext| ext == "exe") {
            return Ok(ToolInvocation::Direct(candidate.clone()));
        }
    }
    for candidate in &candidates {
        if candidate
            .extension()
            .is_some_and(|ext| ext == "cmd" || ext == "bat")
        {
            return Ok(ToolInvocation::ViaCmd(candidate.clone()));
        }
    }
    Err(format!(
        "未找到 {tool} 命令行（已查找 PATH 与 %APPDATA%\\npm），请先安装"
    ))
}

fn spawn_silent(exe: &ToolInvocation, args: &[&str]) -> std::io::Result<std::process::Output> {
    let mut cmd = exe.build();
    cmd.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // 插件 CLI 内部可能再 spawn git/npm，继承当前 PATH
    cmd.output()
}

/// 执行命令并要求成功；失败时回传 stderr/stdout 末行供 toast 展示。
fn run_ok(exe: &ToolInvocation, args: &[&str], action: &str) -> Result<(), String> {
    let output = spawn_silent(exe, args).map_err(|e| format!("无法执行 {action}: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let tail = |bytes: &[u8]| {
        String::from_utf8_lossy(bytes)
            .lines()
            .rfind(|line| !line.trim().is_empty())
            .unwrap_or_default()
            .to_string()
    };
    let err = tail(&output.stderr);
    let out = tail(&output.stdout);
    Err(format!(
        "{action}失败: {}",
        if err.is_empty() { out } else { err }
    ))
}

fn run_json(
    exe: &ToolInvocation,
    args: &[&str],
    action: &str,
) -> Result<serde_json::Value, String> {
    let output = spawn_silent(exe, args).map_err(|e| format!("无法执行 {action}: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "{action}失败: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("{action}返回了无法解析的数据: {e}"))
}

// ========== CLI 输出解析 ==========

fn parse_claude_marketplaces(value: &serde_json::Value) -> Vec<PluginMarketplace> {
    let mut list: Vec<PluginMarketplace> = value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let source = item
                        .pointer("/source/repo")
                        .and_then(serde_json::Value::as_str)
                        .map(|repo| format!("github:{repo}"))
                        .or_else(|| {
                            item.pointer("/source/source")
                                .and_then(serde_json::Value::as_str)
                                .map(|s| s.to_string())
                        });
                    PluginMarketplace {
                        name: item
                            .get("name")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        source,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    list.retain(|m| !is_official_marketplace(&m.name));
    list
}

/// 对界面隐藏的内置市场：Codex 运行时自带的（openai-primary-runtime /
/// openai-api-curated）随运行时安装更新；claude-plugins-official 是 Anthropic
/// 官方大仓库（约 300 个插件），按 AIswitch+ 设计直接隐藏，用户只看到自己加的源
fn is_official_marketplace(name: &str) -> bool {
    matches!(
        name,
        "openai-primary-runtime" | "openai-api-curated" | "claude-plugins-official"
    )
}

fn parse_codex_marketplaces(value: &serde_json::Value) -> Vec<PluginMarketplace> {
    let mut list: Vec<PluginMarketplace> = value
        .pointer("/marketplaces")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| PluginMarketplace {
                    name: item
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    source: item
                        .get("root")
                        .and_then(serde_json::Value::as_str)
                        .map(|s| s.to_string()),
                })
                .collect()
        })
        .unwrap_or_default();
    list.retain(|m| !is_official_marketplace(&m.name));
    list
}

fn plugin_id(name: &str, marketplace: Option<&str>) -> String {
    match marketplace {
        Some(m) if !m.is_empty() => format!("{name}@{m}"),
        _ => name.to_string(),
    }
}

fn parse_claude_installed(value: &serde_json::Value) -> Vec<PluginEntry> {
    let mut list: Vec<PluginEntry> = value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let id = item
                        .get("id")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let name = id.split('@').next().unwrap_or(&id).to_string();
                    let marketplace = id.split('@').nth(1).map(|s| s.to_string());
                    PluginEntry {
                        id,
                        name,
                        marketplace,
                        version: item
                            .get("version")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.to_string()),
                        description: item
                            .get("description")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.to_string()),
                        installed: true,
                        enabled: item
                            .get("enabled")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(true),
                        available: true,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    // 隐藏市场源（官方）下的插件不在界面展示
    list.retain(|p| {
        !p.marketplace
            .as_deref()
            .is_some_and(is_official_marketplace)
    });
    list
}

fn parse_codex_installed(value: &serde_json::Value) -> Vec<PluginEntry> {
    let mut list: Vec<PluginEntry> = value
        .pointer("/installed")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let name = item
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let marketplace = item
                        .get("marketplaceName")
                        .and_then(serde_json::Value::as_str)
                        .map(|s| s.to_string());
                    PluginEntry {
                        id: item
                            .get("pluginId")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| plugin_id(&name, marketplace.as_deref())),
                        name,
                        marketplace,
                        version: item
                            .get("version")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.to_string()),
                        description: item
                            .get("description")
                            .and_then(serde_json::Value::as_str)
                            .map(|s| s.to_string()),
                        installed: true,
                        enabled: item
                            .get("enabled")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(true),
                        available: true,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    // 官方运行时自带的插件不在界面展示（用户没有管理它们的必要）
    list.retain(|p| {
        !p.marketplace
            .as_deref()
            .is_some_and(is_official_marketplace)
    });
    list
}

// ========== 插件存储（Junction 托管） ==========

#[cfg(target_os = "windows")]
fn plugin_dir(app: PluginApp) -> PathBuf {
    match app {
        PluginApp::Claude => crate::config::get_home_dir().join(".claude/plugins"),
        // ~/.codex 本身可能是 Junction；canonicalize 取真实目标后再拼 plugins，
        // 避免在 Junction 上再叠 Junction
        PluginApp::Codex => crate::config::get_home_dir()
            .join(".codex")
            .canonicalize()
            .unwrap_or_else(|_| crate::config::get_home_dir().join(".codex"))
            .join("plugins"),
    }
}

#[cfg(not(target_os = "windows"))]
fn plugin_dir(app: PluginApp) -> PathBuf {
    let _ = app;
    PathBuf::new()
}

fn storage_entry(app: PluginApp) -> Result<PluginStorageEntry, String> {
    let source = plugin_dir(app);
    // canonicalize / junction::get_target 会返回 \\?\ verbatim 长路径，
    // 展示前剥掉前缀，保持 C:\... 的可读形式
    let clean = |path: &std::path::Path| {
        let text = path.display().to_string();
        text.strip_prefix("\\\\?\\").unwrap_or(&text).to_string()
    };
    #[cfg(target_os = "windows")]
    {
        let is_junction = junction::exists(&source).unwrap_or(false);
        let target = if is_junction {
            junction::get_target(&source).ok().map(|p| clean(&p))
        } else {
            None
        };
        Ok(PluginStorageEntry {
            app: app.cli_name().to_string(),
            source: clean(&source),
            managed: is_junction,
            target,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(PluginStorageEntry {
            app: app.cli_name().to_string(),
            source: source.display().to_string(),
            managed: false,
            target: None,
        })
    }
}

// ========== Tauri 命令 ==========

#[tauri::command]
pub async fn list_plugin_marketplaces(app: String) -> Result<Vec<PluginMarketplace>, String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_json(
            &exe,
            &["plugin", "marketplace", "list", "--json"],
            "读取插件市场列表",
        )?;
        Ok(match app {
            PluginApp::Claude => parse_claude_marketplaces(&value),
            PluginApp::Codex => parse_codex_marketplaces(&value),
        })
    })
    .await
    .map_err(|e| format!("插件市场任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn add_plugin_marketplace(app: String, source: String) -> Result<(), String> {
    let source = source.trim().to_string();
    if source.is_empty() {
        return Err("市场地址不能为空".to_string());
    }
    if source.contains('\n') || source.contains('\r') {
        return Err("市场地址包含非法换行符".to_string());
    }
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_ok(
            &exe,
            &["plugin", "marketplace", "add", &source],
            "添加插件市场",
        )
    })
    .await
    .map_err(|e| format!("添加插件市场任务执行失败: {e}"))?
}

/// CLI 移除市场源后残留的缓存目录（实测 `claude plugin marketplace remove`
/// 只清注册表，留下 cache/<源名> 里几百 MB 的插件克隆）。
/// 尽力清理，任何失败都不影响移除结果。
fn cleanup_marketplace_leftovers(app: PluginApp, name: &str) {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | ':' | '\0') || c.is_control())
    {
        log::warn!("Skipping invalid marketplace cache name");
        return;
    }
    let home = crate::config::get_home_dir();
    let mut dirs = Vec::new();
    match app {
        PluginApp::Claude => {
            let base = crate::config::get_claude_config_dir().join("plugins");
            dirs.push(base.join("cache").join(name));
            dirs.push(base.join("marketplaces").join(name));
        }
        PluginApp::Codex => {
            // ~/.codex 可能是 Junction，先取真实目标再拼路径
            let base = home
                .join(".codex")
                .canonicalize()
                .unwrap_or_else(|_| home.join(".codex"))
                .join("plugins");
            dirs.push(base.join("cache").join(name));
            dirs.push(base.join("marketplaces").join(name));
        }
    }
    for dir in dirs {
        if dir.is_dir() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[tauri::command]
pub async fn remove_plugin_marketplace(app: String, name: String) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        run_ok(
            &exe,
            &["plugin", "marketplace", "remove", &name],
            "移除插件市场",
        )?;
        cleanup_marketplace_leftovers(app, &name);
        Ok(())
    })
    .await
    .map_err(|e| format!("移除插件市场任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn update_plugin_marketplaces(app: String) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || match app {
        PluginApp::Claude => run_ok(&exe, &["plugin", "marketplace", "update"], "更新插件市场"),
        // codex 子命令叫 upgrade
        PluginApp::Codex => run_ok(&exe, &["plugin", "marketplace", "upgrade"], "更新插件市场"),
    })
    .await
    .map_err(|e| format!("更新插件市场任务执行失败: {e}"))?
}

/// 列出已安装插件 + 各市场源里还可安装的插件（按源分组展示在前端）。
/// Codex 官方运行时自带的市场/插件已在此过滤。
/// 列出已安装插件。官方/内置市场源及其插件已在解析层过滤；
/// 界面不再提供市场浏览列表（安装直接从市场源行上的按钮发起）。
#[tauri::command]
pub async fn list_plugins(app: String) -> Result<Vec<PluginEntry>, String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let value = run_json(&exe, &["plugin", "list", "--json"], "读取已安装插件")?;
        Ok(match app {
            PluginApp::Claude => parse_claude_installed(&value),
            PluginApp::Codex => parse_codex_installed(&value),
        })
    })
    .await
    .map_err(|e| format!("读取插件列表任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn install_plugin(app: String, plugin_id: String) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || match app {
        PluginApp::Claude => run_ok(&exe, &["plugin", "install", &plugin_id], "安装插件"),
        PluginApp::Codex => run_ok(&exe, &["plugin", "add", &plugin_id], "安装插件"),
    })
    .await
    .map_err(|e| format!("安装插件任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn uninstall_plugin(app: String, plugin_id: String) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    let exe = resolve_cli_invocation(app)?;
    tauri::async_runtime::spawn_blocking(move || match app {
        PluginApp::Claude => run_ok(&exe, &["plugin", "uninstall", &plugin_id], "卸载插件"),
        PluginApp::Codex => run_ok(&exe, &["plugin", "remove", &plugin_id], "卸载插件"),
    })
    .await
    .map_err(|e| format!("卸载插件任务执行失败: {e}"))?
}

/// 启用/停用插件。Codex CLI 无对应子命令（启停写在 config.toml [plugins] 段，
/// 与 ChatGPT 桌面端共写同一文件的风险高），v1 仅 Claude 支持，其余返回明确错误。
#[tauri::command]
pub async fn set_plugin_enabled(
    app: String,
    plugin_id: String,
    enabled: bool,
) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    if app != PluginApp::Claude {
        return Err("Codex 插件暂不支持启停，可卸载后重新安装".to_string());
    }
    let exe = resolve_cli_invocation(app)?;
    let verb = if enabled { "enable" } else { "disable" };
    tauri::async_runtime::spawn_blocking(move || {
        run_ok(&exe, &["plugin", verb, &plugin_id], "切换插件状态")
    })
    .await
    .map_err(|e| format!("切换插件状态任务执行失败: {e}"))?
}

/// 查询两家插件目录的托管（Junction）状态
#[tauri::command]
pub async fn get_plugin_storage_status() -> Result<Vec<PluginStorageEntry>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(vec![
            storage_entry(PluginApp::Claude)?,
            storage_entry(PluginApp::Codex)?,
        ])
    })
    .await
    .map_err(|e| format!("读取插件存储状态失败: {e}"))?
}

/// 把某应用的插件目录迁移到目标目录（源路径保留 Junction），
/// 与「关于」页的托管 home 同一套 managed_home 机制。
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn migrate_plugin_storage(app: String, target_dir: String) -> Result<(), String> {
    let app = PluginApp::parse(&app)?;
    let trimmed = target_dir.trim();
    if trimmed.is_empty() {
        return Err("目标目录不能为空".to_string());
    }
    let target = PathBuf::from(trimmed);
    tauri::async_runtime::spawn_blocking(move || {
        let source = plugin_dir(app);
        if !source.exists() {
            std::fs::create_dir_all(&source).map_err(|e| format!("创建插件目录失败: {e}"))?;
        }
        let current_target = if junction::exists(&source).unwrap_or(false) {
            junction::get_target(&source).map_err(|e| format!("解析现有 Junction 失败: {e}"))?
        } else {
            source.clone()
        };
        crate::managed_home::prepare(
            &[crate::managed_home::ManagedPath {
                source,
                current_target,
                requested_target: target,
                preserve_internal_junctions: false,
            }],
            true,
        )
    })
    .await
    .map_err(|e| format!("迁移插件存储任务执行失败: {e}"))?
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn migrate_plugin_storage(_app: String, _target_dir: String) -> Result<(), String> {
    Err("插件存储迁移仅支持 Windows".to_string())
}
