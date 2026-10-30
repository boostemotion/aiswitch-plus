//! 一键增强：为 Codex 和 Claude 开启 YOLO（自动审批 / 免确认）模式。
//!
//! - Claude: `~/.claude/settings.json` → `permissions.defaultMode = "bypassPermissions"`
//!   (同时兼容旧版 `acceptEdits` + 全工具 allow 白名单)
//! - Codex: `~/.codex/config.toml` → `approval_policy = "never"`
//!
//! 两份配置在修改前都会自动备份到 `~/.cc-switch/backups/yolo-enable-v1/`。

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use toml_edit::DocumentMut;

use crate::config::{atomic_write, get_app_config_dir};

/// Claude Code 自动审批所需的工具白名单。
const CLAUDE_YOLO_TOOLS: &[&str] = &[
    "Bash",
    "Edit",
    "Write",
    "Read",
    "Glob",
    "Grep",
    "WebFetch",
    "WebSearch",
    "NotebookEdit",
];

const CLAUDE_YOLO_DEFAULT_MODE: &str = "bypassPermissions";
const CLAUDE_YOLO_LEGACY_MODE: &str = "acceptEdits";
const CODEX_YOLO_APPROVAL_POLICY: &str = "never";
const BACKUP_DIR_NAME: &str = "yolo-enable-v1";
const MAX_YOLO_BACKUPS: usize = 10;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YoloModeResult {
    pub claude_settings_path: String,
    pub codex_config_path: String,
    pub claude_already_enabled: bool,
    pub codex_already_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YoloModeStatus {
    pub claude_enabled: bool,
    pub codex_enabled: bool,
    pub all_enabled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum YoloTarget {
    Claude,
    Codex,
}

/// 解析 Claude Code 的 settings.json 路径。
///
/// 优先使用 AIswitch+ 管理的 Claude home（Windows 下默认为 Junction 目标），
/// 回退到 `~/.claude`。
fn claude_settings_path() -> PathBuf {
    claude_home_dir().join("settings.json")
}

fn claude_home_dir() -> PathBuf {
    crate::config::get_claude_config_dir()
}

/// 解析 Codex 的 config.toml 路径。
fn codex_config_path() -> PathBuf {
    crate::codex_config::get_codex_config_dir().join("config.toml")
}

/// 一键开启 Codex + Claude 的 YOLO 自动审批模式。
#[tauri::command]
pub async fn enable_yolo_mode() -> Result<YoloModeResult, String> {
    tauri::async_runtime::spawn_blocking(|| enable_yolo_mode_inner(None))
        .await
        .map_err(|error| error.to_string())?
}

/// 单独为某个 CLI 开启 YOLO 模式，保留设置页中的一键增强入口。
#[tauri::command]
pub async fn enable_yolo_provider(provider: String) -> Result<YoloModeResult, String> {
    let target = match provider.trim().to_ascii_lowercase().as_str() {
        "claude" => YoloTarget::Claude,
        "codex" => YoloTarget::Codex,
        _ => return Err(format!("Unsupported YOLO provider: {provider}")),
    };
    tauri::async_runtime::spawn_blocking(move || enable_yolo_mode_inner(Some(target)))
        .await
        .map_err(|error| error.to_string())?
}

fn enable_yolo_mode_inner(target: Option<YoloTarget>) -> Result<YoloModeResult, String> {
    let claude_path = claude_settings_path();
    let codex_path = codex_config_path();

    let claude_already_enabled = claude_yolo_is_enabled(&claude_path)?;
    let codex_already_enabled = codex_yolo_is_enabled(&codex_path)?;
    let should_enable_claude = target
        .map(|target| target == YoloTarget::Claude)
        .unwrap_or(true)
        && !claude_already_enabled;
    let should_enable_codex = target
        .map(|target| target == YoloTarget::Codex)
        .unwrap_or(true)
        && !codex_already_enabled;

    // 备份原始配置（仅当至少一份需要修改时）
    let backup_dir = if !should_enable_claude && !should_enable_codex {
        None
    } else {
        Some(backup_original_configs(&claude_path, &codex_path)?)
    };

    // Claude settings.json
    if should_enable_claude {
        enable_claude_yolo(&claude_path)?;
    }

    // Codex config.toml（写到解析出的实际路径）
    if should_enable_codex {
        let existing_text = read_optional_text(&codex_path)?.unwrap_or_default();
        write_codex_yolo_to_path(&codex_path, &existing_text)?;
    }

    Ok(YoloModeResult {
        claude_settings_path: claude_path.to_string_lossy().to_string(),
        codex_config_path: codex_path.to_string_lossy().to_string(),
        claude_already_enabled,
        codex_already_enabled,
        backup_dir: backup_dir.map(|path| path.to_string_lossy().to_string()),
    })
}

/// 查询当前 YOLO 模式状态。
#[tauri::command]
pub async fn get_yolo_status() -> Result<YoloModeStatus, String> {
    tauri::async_runtime::spawn_blocking(get_yolo_status_inner)
        .await
        .map_err(|error| error.to_string())?
}

fn get_yolo_status_inner() -> Result<YoloModeStatus, String> {
    let claude_enabled = claude_yolo_is_enabled(&claude_settings_path())?;
    let codex_enabled = codex_yolo_is_enabled(&codex_config_path())?;
    Ok(YoloModeStatus {
        claude_enabled,
        codex_enabled,
        all_enabled: claude_enabled && codex_enabled,
    })
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

fn claude_yolo_is_enabled(settings_path: &Path) -> Result<bool, String> {
    let Some(settings) = read_json_file(settings_path)? else {
        return Ok(false);
    };
    let permissions = settings.get("permissions").and_then(Value::as_object);
    let Some(permissions) = permissions else {
        return Ok(false);
    };
    let default_mode = permissions
        .get("defaultMode")
        .and_then(Value::as_str)
        .map(str::trim);
    if default_mode == Some(CLAUDE_YOLO_DEFAULT_MODE) {
        return Ok(true);
    }
    if default_mode != Some(CLAUDE_YOLO_LEGACY_MODE) {
        return Ok(false);
    }
    let allow = permissions
        .get("allow")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<BTreeSet<_>>()
        })
        .unwrap_or_default();
    Ok(CLAUDE_YOLO_TOOLS.iter().all(|tool| allow.contains(*tool)))
}

fn enable_claude_yolo(settings_path: &Path) -> Result<(), String> {
    let mut settings = read_json_file(settings_path)?.unwrap_or(Value::Object(Map::new()));
    let root = settings
        .as_object_mut()
        .ok_or_else(|| "Claude settings.json root is not an object".to_string())?;

    let permissions = root
        .entry("permissions".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let permissions = permissions
        .as_object_mut()
        .ok_or_else(|| "Claude settings permissions is not an object".to_string())?;

    permissions.insert(
        "defaultMode".to_string(),
        Value::String(CLAUDE_YOLO_DEFAULT_MODE.to_string()),
    );

    // 合并 allow 列表：保留用户已有的条目，补充缺失的 YOLO 工具
    let mut allow_set: BTreeSet<String> = permissions
        .get("allow")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    for tool in CLAUDE_YOLO_TOOLS {
        allow_set.insert(tool.to_string());
    }
    let allow_array: Vec<Value> = allow_set.into_iter().map(Value::String).collect();
    permissions.insert("allow".to_string(), Value::Array(allow_array));

    let content = serde_json::to_string_pretty(&settings)
        .map_err(|error| format!("Unable to serialize Claude settings.json: {error}"))?;
    if let Some(parent) = settings_path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Unable to create Claude settings directory {}: {error}",
                parent.display()
            )
        })?;
    }
    atomic_write(settings_path, content.as_bytes())
        .map_err(|error| format!("Unable to write Claude settings.json: {error}"))
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

fn codex_yolo_is_enabled(config_path: &Path) -> Result<bool, String> {
    let Some(text) = read_optional_text(config_path)? else {
        return Ok(false);
    };
    let doc = text
        .parse::<DocumentMut>()
        .map_err(|error| format!("Unable to parse Codex config.toml: {error}"))?;
    Ok(doc
        .get("approval_policy")
        .and_then(|item| item.as_str())
        .map(str::trim)
        == Some(CODEX_YOLO_APPROVAL_POLICY))
}

/// 将 YOLO 配置写入指定的 config.toml 路径。
/// 测试可以直接传入临时目录路径。
fn write_codex_yolo_to_path(config_path: &Path, existing_text: &str) -> Result<(), String> {
    let mut doc = existing_text
        .parse::<DocumentMut>()
        .map_err(|error| format!("Unable to parse Codex config.toml: {error}"))?;
    doc["approval_policy"] = toml_edit::value(CODEX_YOLO_APPROVAL_POLICY);
    let new_text = doc.to_string();

    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Unable to create Codex config directory {}: {error}",
                parent.display()
            )
        })?;
    }
    atomic_write(config_path, new_text.as_bytes())
        .map_err(|error| format!("Unable to write Codex config.toml: {error}"))
}

// ---------------------------------------------------------------------------
// 备份
// ---------------------------------------------------------------------------

fn backup_original_configs(claude_path: &Path, codex_path: &Path) -> Result<PathBuf, String> {
    let parent = get_app_config_dir().join("backups").join(BACKUP_DIR_NAME);
    fs::create_dir_all(&parent).map_err(|error| {
        format!(
            "Unable to create YOLO backup directory {}: {error}",
            parent.display()
        )
    })?;

    let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
    let backup_dir = unique_directory(&parent, &timestamp)?;
    fs::create_dir(&backup_dir).map_err(|error| {
        format!(
            "Unable to create YOLO backup {}: {error}",
            backup_dir.display()
        )
    })?;

    copy_if_exists(claude_path, &backup_dir.join("claude_settings.json"))?;
    copy_if_exists(codex_path, &backup_dir.join("codex_config.toml"))?;

    let manifest = serde_json::to_vec_pretty(&serde_json::json!({
        "createdAt": chrono::Utc::now().to_rfc3339(),
        "claudeSettingsExisted": claude_path.exists(),
        "codexConfigExisted": codex_path.exists(),
    }))
    .map_err(|error| format!("Unable to serialize YOLO backup manifest: {error}"))?;
    atomic_write(&backup_dir.join("manifest.json"), &manifest)
        .map_err(|error| format!("Unable to write YOLO backup manifest: {error}"))?;

    if let Err(error) = prune_yolo_backups(&parent) {
        log::warn!("Unable to prune old YOLO backups: {error}");
    }

    Ok(backup_dir)
}

/// Keep only the newest automatic backups. Generated directory names begin
/// with a sortable local timestamp, so lexical order is chronological.
fn prune_yolo_backups(parent: &Path) -> Result<(), String> {
    let mut backups = fs::read_dir(parent)
        .map_err(|error| format!("Unable to list YOLO backups: {error}"))?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            (path.is_dir() && path.join("manifest.json").is_file()).then_some(path)
        })
        .collect::<Vec<_>>();

    if backups.len() <= MAX_YOLO_BACKUPS {
        return Ok(());
    }

    backups.sort_by_key(|path| path.file_name().map(|name| name.to_os_string()));
    let remove_count = backups.len() - MAX_YOLO_BACKUPS;
    for path in backups.into_iter().take(remove_count) {
        fs::remove_dir_all(&path).map_err(|error| {
            format!(
                "Unable to remove old YOLO backup {}: {error}",
                path.display()
            )
        })?;
    }
    Ok(())
}

fn copy_if_exists(source: &Path, target: &Path) -> Result<(), String> {
    if source.exists() {
        fs::copy(source, target).map_err(|error| {
            format!(
                "Unable to back up {} to {}: {error}",
                source.display(),
                target.display()
            )
        })?;
    }
    Ok(())
}

fn unique_directory(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    for attempt in 0..100_u32 {
        let candidate = parent.join(if attempt == 0 {
            prefix.to_string()
        } else {
            format!("{prefix}-{attempt}")
        });
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Unable to allocate a unique backup directory under {}",
        parent.display()
    ))
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

fn read_json_file(path: &Path) -> Result<Option<Value>, String> {
    let Some(text) = read_optional_text(path)? else {
        return Ok(None);
    };
    let value: Value = serde_json::from_str(&text)
        .map_err(|error| format!("Unable to parse {}: {error}", path.display()))?;
    Ok(Some(value))
}

fn read_optional_text(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(path)
        .map(Some)
        .map_err(|error| format!("Unable to read {}: {error}", path.display()))
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn claude_yolo_is_enabled_in(dir: &TempDir) -> bool {
        claude_yolo_is_enabled(&dir.path().join("settings.json")).expect("check claude yolo")
    }

    fn codex_yolo_is_enabled_in(dir: &TempDir) -> bool {
        codex_yolo_is_enabled(&dir.path().join("config.toml")).expect("check codex yolo")
    }

    #[test]
    fn enables_claude_yolo_on_empty_settings() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("settings.json");

        assert!(!claude_yolo_is_enabled_in(&dir));
        enable_claude_yolo(&path).expect("enable claude yolo");

        let content = fs::read_to_string(&path).expect("read settings");
        let value: Value = serde_json::from_str(&content).expect("parse settings");
        let permissions = value["permissions"]
            .as_object()
            .expect("permissions object");
        assert_eq!(
            permissions["defaultMode"].as_str().expect("defaultMode"),
            "bypassPermissions"
        );
        let allow: BTreeSet<&str> = permissions["allow"]
            .as_array()
            .expect("allow array")
            .iter()
            .map(|v| v.as_str().expect("string"))
            .collect();
        for tool in CLAUDE_YOLO_TOOLS {
            assert!(allow.contains(tool), "missing tool {tool}");
        }
    }

    #[test]
    fn merges_claude_allow_without_overwriting_existing() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("settings.json");
        fs::write(
            &path,
            r#"{"permissions":{"defaultMode":"plan","allow":["Bash","CustomTool"]}}"#,
        )
        .expect("write settings");

        assert!(!claude_yolo_is_enabled_in(&dir));
        enable_claude_yolo(&path).expect("enable claude yolo");
        assert!(claude_yolo_is_enabled_in(&dir));

        let value: Value =
            serde_json::from_str(&fs::read_to_string(&path).expect("read")).expect("parse");
        let allow: Vec<&str> = value["permissions"]["allow"]
            .as_array()
            .expect("allow")
            .iter()
            .map(|v| v.as_str().expect("string"))
            .collect();
        assert!(allow.contains(&"CustomTool"), "existing entry preserved");
        assert!(allow.contains(&"Edit"), "missing tool added");
    }

    #[test]
    fn detects_claude_already_enabled() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("settings.json");
        enable_claude_yolo(&path).expect("enable claude yolo");
        assert!(claude_yolo_is_enabled_in(&dir));
    }

    #[test]
    fn detects_legacy_accept_edits_yolo() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("settings.json");
        fs::write(
            &path,
            r#"{"permissions":{"defaultMode":"acceptEdits","allow":["Bash","Edit","Write","Read","Glob","Grep","WebFetch","WebSearch","NotebookEdit"]}}"#,
        )
        .expect("write settings");
        assert!(claude_yolo_is_enabled_in(&dir));
    }

    #[test]
    fn enables_codex_yolo_on_empty_config() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("config.toml");

        assert!(!codex_yolo_is_enabled_in(&dir));
        write_codex_yolo_to_path(&path, "").expect("enable codex yolo");

        let content = fs::read_to_string(&path).expect("read config");
        let doc: DocumentMut = content.parse().expect("parse toml");
        assert_eq!(
            doc["approval_policy"].as_str().expect("approval_policy"),
            "never"
        );
    }

    #[test]
    fn detects_codex_already_enabled() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("config.toml");
        fs::write(&path, "approval_policy = \"never\"\n").expect("write config");
        assert!(codex_yolo_is_enabled_in(&dir));
    }

    #[test]
    fn backup_copies_original_files() {
        let temp = TempDir::new().expect("tempdir");
        let claude_path = temp.path().join("claude_settings.json");
        let codex_path = temp.path().join("codex_config.toml");
        fs::write(&claude_path, r#"{"permissions":{}}"#).expect("write claude");
        fs::write(&codex_path, "model = \"gpt-5\"\n").expect("write codex");

        // 备份目录在 app_config_dir 下，测试时通过 CC_SWITCH_TEST_HOME 隔离
        let backup = backup_original_configs(&claude_path, &codex_path).expect("backup");
        assert!(backup.join("claude_settings.json").exists());
        assert!(backup.join("codex_config.toml").exists());
        assert!(backup.join("manifest.json").exists());
    }

    #[test]
    fn prunes_oldest_yolo_backups_and_keeps_unrelated_directories() {
        let temp = TempDir::new().expect("create backup root");
        for index in 0..12 {
            let backup = temp.path().join(format!("20260908_10{index:02}"));
            fs::create_dir(&backup).expect("create backup");
            fs::write(backup.join("manifest.json"), "{}").expect("write manifest");
        }
        let unrelated = temp.path().join("keep-me");
        fs::create_dir(&unrelated).expect("create unrelated directory");

        prune_yolo_backups(temp.path()).expect("prune backups");

        assert!(!temp.path().join("20260908_1000").exists());
        assert!(!temp.path().join("20260908_1001").exists());
        assert!(temp.path().join("20260908_1002").exists());
        assert!(temp.path().join("20260908_1011").exists());
        assert!(unrelated.exists());
    }
}
