//! Claude Code / Codex 插件目录迁移。
//!
//! 插件市场、安装、启停和卸载由各应用自己的官方 CLI 管理；AIswitch+ 只保留
//! 插件目录的 Junction 迁移能力。

use serde::Serialize;
use std::path::PathBuf;

/// 支持插件目录迁移的应用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PluginStorageApp {
    Claude,
    Codex,
}

impl PluginStorageApp {
    fn parse(app: &str) -> Result<Self, String> {
        match app {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            other => Err(format!("不支持插件目录迁移的应用: {other}")),
        }
    }

    fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginStorageEntry {
    pub app: String,
    /// 原始路径（~/.claude/plugins 或 ~/.codex/plugins）。
    pub source: String,
    pub managed: bool,
    /// Junction 当前指向；未托管时为 null。
    pub target: Option<String>,
}

#[cfg(target_os = "windows")]
fn plugin_dir(app: PluginStorageApp) -> PathBuf {
    match app {
        PluginStorageApp::Claude => crate::config::get_home_dir().join(".claude/plugins"),
        // ~/.codex 本身可能是 Junction；先解析真实目标，避免再叠一层 Junction。
        PluginStorageApp::Codex => crate::config::get_home_dir()
            .join(".codex")
            .canonicalize()
            .unwrap_or_else(|_| crate::config::get_home_dir().join(".codex"))
            .join("plugins"),
    }
}

#[cfg(not(target_os = "windows"))]
fn plugin_dir(app: PluginStorageApp) -> PathBuf {
    match app {
        PluginStorageApp::Claude => crate::config::get_home_dir().join(".claude/plugins"),
        PluginStorageApp::Codex => crate::config::get_home_dir().join(".codex/plugins"),
    }
}

fn storage_entry(app: PluginStorageApp) -> PluginStorageEntry {
    let source = plugin_dir(app);
    #[cfg(target_os = "windows")]
    {
        let clean = |path: &std::path::Path| {
            let text = path.display().to_string();
            text.strip_prefix("\\\\?\\").unwrap_or(&text).to_string()
        };
        let managed = junction::exists(&source).unwrap_or(false);
        let target = if managed {
            junction::get_target(&source).ok().map(|path| clean(&path))
        } else {
            None
        };
        PluginStorageEntry {
            app: app.id().to_string(),
            source: clean(&source),
            managed,
            target,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        PluginStorageEntry {
            app: app.id().to_string(),
            source: source.display().to_string(),
            managed: false,
            target: None,
        }
    }
}

/// 查询 Claude Code / Codex 的插件目录托管状态。
#[tauri::command]
pub async fn get_plugin_storage_status() -> Result<Vec<PluginStorageEntry>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(vec![
            storage_entry(PluginStorageApp::Claude),
            storage_entry(PluginStorageApp::Codex),
        ])
    })
    .await
    .map_err(|error| format!("读取插件存储状态失败: {error}"))?
}

/// 把插件目录迁移到目标位置，原路径保留 Junction。
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn migrate_plugin_storage(app: String, target_dir: String) -> Result<(), String> {
    let app = PluginStorageApp::parse(&app)?;
    let trimmed = target_dir.trim();
    if trimmed.is_empty() {
        return Err("目标目录不能为空".to_string());
    }
    let target = PathBuf::from(trimmed);
    tauri::async_runtime::spawn_blocking(move || {
        let source = plugin_dir(app);
        if !source.exists() {
            std::fs::create_dir_all(&source)
                .map_err(|error| format!("创建插件目录失败: {error}"))?;
        }
        let current_target = if junction::exists(&source).unwrap_or(false) {
            junction::get_target(&source)
                .map_err(|error| format!("解析现有 Junction 失败: {error}"))?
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
    .map_err(|error| format!("迁移插件存储任务执行失败: {error}"))?
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn migrate_plugin_storage(_app: String, _target_dir: String) -> Result<(), String> {
    Err("插件存储迁移仅支持 Windows".to_string())
}
