use crate::config::{ensure_config_directory, write_json_file};
use crate::error::AppError;
use crate::provider::OpenCodeProviderConfig;
use crate::settings::{
    get_opencode_home_override_dir, get_opencode_override_dir, set_opencode_home_override_dir,
};
use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const STANDARD_OMO_PLUGIN_PREFIXES: [&str; 2] = ["oh-my-openagent", "oh-my-opencode"];
const SLIM_OMO_PLUGIN_PREFIXES: [&str; 1] = ["oh-my-opencode-slim"];

fn matches_plugin_prefix(plugin_name: &str, prefix: &str) -> bool {
    plugin_name == prefix
        || plugin_name
            .strip_prefix(prefix)
            .map(|suffix| suffix.starts_with('@'))
            .unwrap_or(false)
}

fn matches_any_plugin_prefix(plugin_name: &str, prefixes: &[&str]) -> bool {
    prefixes
        .iter()
        .any(|prefix| matches_plugin_prefix(plugin_name, prefix))
}

fn canonicalize_plugin_name(plugin_name: &str) -> String {
    if let Some(suffix) = plugin_name.strip_prefix("oh-my-opencode") {
        if suffix.is_empty() || suffix.starts_with('@') {
            return format!("oh-my-openagent{suffix}");
        }
    }
    plugin_name.to_string()
}

pub fn get_opencode_dir() -> PathBuf {
    if let Some(override_dir) = get_opencode_override_dir() {
        return override_dir;
    }

    crate::config::get_home_dir()
        .join(".config")
        .join("opencode")
}

pub fn get_opencode_config_path() -> PathBuf {
    get_opencode_dir().join("opencode.json")
}

/// 获取 OpenCode SQLite 数据库路径
/// 优先级: OPENCODE_DB 环境变量 > XDG_DATA_HOME > ~/.local/share/opencode
pub fn get_opencode_db_path() -> PathBuf {
    // 支持 OPENCODE_DB 环境变量覆盖（忽略空字符串）
    if let Ok(custom_path) = std::env::var("OPENCODE_DB") {
        if !custom_path.is_empty() {
            let path = PathBuf::from(&custom_path);
            if path.is_absolute() {
                return path;
            }
            // 相对路径基于数据目录
            return get_opencode_data_dir().join(path);
        }
    }

    get_opencode_data_dir().join("opencode.db")
}

fn get_opencode_data_dir() -> PathBuf {
    // 尊重 XDG_DATA_HOME（按 XDG 规范，空字符串视为未设置）
    if let Ok(xdg_data) = std::env::var("XDG_DATA_HOME") {
        if !xdg_data.is_empty() {
            return PathBuf::from(xdg_data).join("opencode");
        }
    }

    // OpenCode 使用 xdg-basedir，不遵守 macOS/Windows 平台约定，
    // 所有平台默认都落在 ~/.local/share/opencode
    crate::config::get_home_dir()
        .join(".local")
        .join("share")
        .join("opencode")
}

#[cfg(target_os = "windows")]
const MANAGED_OPENCODE_HOME: &str = r"D:\AI\opencode";

#[cfg(target_os = "windows")]
pub fn managed_opencode_home_dir() -> PathBuf {
    get_opencode_home_override_dir().unwrap_or_else(|| PathBuf::from(MANAGED_OPENCODE_HOME))
}

#[cfg(target_os = "windows")]
pub fn managed_opencode_home_requires_migration() -> Result<bool, String> {
    let target = managed_opencode_home_dir();
    let has_data =
        directory_has_data(&get_opencode_dir())? || directory_has_data(&get_opencode_data_dir())?;
    if !has_data {
        return Ok(false);
    }
    let config_managed = managed_junction_matches(&get_opencode_dir(), &target.join("config"))?;
    let data_managed = managed_junction_matches(&get_opencode_data_dir(), &target.join("data"))?;
    Ok(!(config_managed && data_managed))
}

#[cfg(target_os = "windows")]
pub fn prepare_managed_opencode_home(
    target_override: &Path,
    allow_migration: bool,
) -> Result<PathBuf, String> {
    if !target_override.is_absolute() {
        return Err("OpenCode home must be an absolute path".to_string());
    }
    let config_source = get_opencode_dir();
    let data_source = get_opencode_data_dir();
    let config_target = target_override.join("config");
    let data_target = target_override.join("data");
    prepare_managed_directory(&config_source, &config_target, allow_migration)?;
    prepare_managed_directory(&data_source, &data_target, allow_migration)?;
    set_opencode_home_override_dir(target_override)
        .map_err(|error| format!("Unable to save OpenCode home setting: {error}"))?;
    Ok(target_override.to_path_buf())
}

#[cfg(target_os = "windows")]
fn prepare_managed_directory(
    source: &Path,
    target: &Path,
    allow_migration: bool,
) -> Result<(), String> {
    if junction::exists(source).unwrap_or(false) {
        if managed_junction_matches(source, target)? {
            return Ok(());
        }
        let expected_target = if source == get_opencode_dir() {
            managed_opencode_home_dir().join("config")
        } else {
            managed_opencode_home_dir().join("data")
        };
        if !managed_junction_matches(source, &expected_target)? {
            return Err(format!(
                "OpenCode Junction points to an unexpected target: {}",
                source.display()
            ));
        }
        if !allow_migration {
            return Err("opencode_managed_home:migration_confirmation_required".to_string());
        }
        let previous = fs::canonicalize(source).map_err(|error| {
            format!(
                "Unable to resolve OpenCode Junction {}: {error}",
                source.display()
            )
        })?;
        copy_then_replace_junction(source, &previous, target)?;
        let _ = fs::remove_dir_all(previous);
        return Ok(());
    }
    if !source.exists() {
        fs::create_dir_all(target).map_err(|error| {
            format!(
                "Unable to create OpenCode home {}: {error}",
                target.display()
            )
        })?;
        create_junction(source, target)?;
        return Ok(());
    }
    if !directory_has_data(source)? {
        fs::remove_dir(source).map_err(|error| {
            format!(
                "Unable to remove empty OpenCode directory {}: {error}",
                source.display()
            )
        })?;
        fs::create_dir_all(target).map_err(|error| {
            format!(
                "Unable to create OpenCode home {}: {error}",
                target.display()
            )
        })?;
        return create_junction(source, target);
    }
    if !allow_migration {
        return Err("opencode_managed_home:migration_confirmation_required".to_string());
    }
    copy_then_replace_junction(source, source, target)
}

#[cfg(target_os = "windows")]
fn copy_then_replace_junction(
    source_entry: &Path,
    source_data: &Path,
    target: &Path,
) -> Result<(), String> {
    if target.exists() && directory_has_data(target)? {
        return Err(format!(
            "Selected OpenCode directory already contains data: {}",
            target.display()
        ));
    }
    let parent = target
        .parent()
        .ok_or_else(|| format!("OpenCode target has no parent: {}", target.display()))?;
    fs::create_dir_all(parent).map_err(|error| {
        format!(
            "Unable to create OpenCode parent {}: {error}",
            parent.display()
        )
    })?;
    let stage = parent.join(format!(".opencode.aiswitch-stage-{}", std::process::id()));
    if stage.exists() {
        return Err(format!(
            "OpenCode migration staging directory already exists: {}",
            stage.display()
        ));
    }
    fs::create_dir(&stage)
        .map_err(|error| format!("Unable to create OpenCode staging directory: {error}"))?;
    if let Err(error) = copy_directory(source_data, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    if target.exists() {
        fs::remove_dir(target)
            .map_err(|error| format!("Unable to remove empty OpenCode target: {error}"))?;
    }
    fs::rename(&stage, target)
        .map_err(|error| format!("Unable to promote OpenCode migration: {error}"))?;
    if junction::exists(source_entry).unwrap_or(false) {
        junction::delete(source_entry)
            .map_err(|error| format!("Unable to remove OpenCode Junction: {error}"))?;
    }
    if source_entry.exists() {
        fs::remove_dir_all(source_entry)
            .map_err(|error| format!("Unable to remove OpenCode source: {error}"))?;
    }
    create_junction(source_entry, target)
}

#[cfg(target_os = "windows")]
fn create_junction(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = source.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Unable to create OpenCode source parent: {error}"))?;
    }
    junction::create(target, source).map_err(|error| {
        format!(
            "Unable to create OpenCode Junction {} -> {}: {error}",
            source.display(),
            target.display()
        )
    })?;
    if managed_junction_matches(source, target)? {
        Ok(())
    } else {
        Err(format!(
            "OpenCode Junction resolved unexpectedly: {}",
            source.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn managed_junction_matches(source: &Path, target: &Path) -> Result<bool, String> {
    if !junction::exists(source).unwrap_or(false) || !target.is_dir() {
        return Ok(false);
    }
    Ok(paths_equal(
        &fs::canonicalize(source)
            .map_err(|error| format!("Unable to resolve OpenCode Junction: {error}"))?,
        &fs::canonicalize(target)
            .map_err(|error| format!("Unable to resolve OpenCode target: {error}"))?,
    ))
}

#[cfg(target_os = "windows")]
fn directory_has_data(path: &Path) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    fs::read_dir(path)
        .map_err(|error| {
            format!(
                "Unable to inspect OpenCode directory {}: {error}",
                path.display()
            )
        })
        .map(|mut entries| entries.next().is_some())
}

#[cfg(target_os = "windows")]
fn copy_directory(source: &Path, target: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source).map_err(|error| {
        format!(
            "Unable to read OpenCode directory {}: {error}",
            source.display()
        )
    })? {
        let entry = entry.map_err(|error| format!("Unable to read OpenCode entry: {error}"))?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|error| format!("Unable to inspect OpenCode entry: {error}"))?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "OpenCode migration does not follow linked entries: {}",
                entry.path().display()
            ));
        }
        let destination = target.join(entry.file_name());
        if metadata.is_dir() {
            fs::create_dir(&destination)
                .map_err(|error| format!("Unable to create OpenCode directory: {error}"))?;
            copy_directory(&entry.path(), &destination)?;
        } else if metadata.is_file() {
            fs::copy(entry.path(), destination)
                .map_err(|error| format!("Unable to copy OpenCode file: {error}"))?;
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn paths_equal(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .eq_ignore_ascii_case(&right.to_string_lossy())
}

#[allow(dead_code)]
pub fn get_opencode_env_path() -> PathBuf {
    get_opencode_dir().join(".env")
}

pub fn read_opencode_config() -> Result<Value, AppError> {
    let path = get_opencode_config_path();

    if !path.exists() {
        return Ok(json!({
            "$schema": "https://opencode.ai/config.json"
        }));
    }

    let content = std::fs::read_to_string(&path).map_err(|e| AppError::io(&path, e))?;
    json5::from_str(&content).map_err(|e| {
        AppError::Config(format!(
            "Failed to parse OpenCode config: {}: {e}",
            path.display()
        ))
    })
}

pub fn write_opencode_config(config: &Value) -> Result<(), AppError> {
    ensure_config_directory(&get_opencode_dir(), "OpenCode")?;
    let path = get_opencode_config_path();
    write_json_file(&path, config)?;

    log::debug!("OpenCode config written to {path:?}");
    Ok(())
}

pub fn get_providers() -> Result<Map<String, Value>, AppError> {
    let config = read_opencode_config()?;
    Ok(config
        .get("provider")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default())
}

pub fn set_provider(id: &str, config: Value) -> Result<(), AppError> {
    let mut full_config = read_opencode_config()?;

    if full_config.get("provider").is_none() {
        full_config["provider"] = json!({});
    }

    if let Some(providers) = full_config
        .get_mut("provider")
        .and_then(|v| v.as_object_mut())
    {
        providers.insert(id.to_string(), config);
    }

    write_opencode_config(&full_config)
}

pub fn remove_provider(id: &str) -> Result<(), AppError> {
    let mut config = read_opencode_config()?;

    if let Some(providers) = config.get_mut("provider").and_then(|v| v.as_object_mut()) {
        providers.remove(id);
    }

    write_opencode_config(&config)
}

pub fn get_typed_providers() -> Result<IndexMap<String, OpenCodeProviderConfig>, AppError> {
    let providers = get_providers()?;
    let mut result = IndexMap::new();

    for (id, value) in providers {
        match serde_json::from_value::<OpenCodeProviderConfig>(value.clone()) {
            Ok(config) => {
                result.insert(id, config);
            }
            Err(e) => {
                log::warn!("Failed to parse provider '{id}': {e}");
            }
        }
    }

    Ok(result)
}

pub fn set_typed_provider(id: &str, config: &OpenCodeProviderConfig) -> Result<(), AppError> {
    let value = serde_json::to_value(config).map_err(|e| AppError::JsonSerialize { source: e })?;
    set_provider(id, value)
}

pub fn get_mcp_servers() -> Result<Map<String, Value>, AppError> {
    let config = read_opencode_config()?;
    Ok(config
        .get("mcp")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default())
}

pub fn set_mcp_server(id: &str, config: Value) -> Result<(), AppError> {
    let mut full_config = read_opencode_config()?;

    if full_config.get("mcp").is_none() {
        full_config["mcp"] = json!({});
    }

    if let Some(mcp) = full_config.get_mut("mcp").and_then(|v| v.as_object_mut()) {
        mcp.insert(id.to_string(), config);
    }

    write_opencode_config(&full_config)
}

pub fn remove_mcp_server(id: &str) -> Result<(), AppError> {
    let mut config = read_opencode_config()?;

    if let Some(mcp) = config.get_mut("mcp").and_then(|v| v.as_object_mut()) {
        mcp.remove(id);
    }

    write_opencode_config(&config)
}

pub fn add_plugin(plugin_name: &str) -> Result<(), AppError> {
    let mut config = read_opencode_config()?;
    let normalized_plugin_name = canonicalize_plugin_name(plugin_name);

    let plugins = config.get_mut("plugin").and_then(|v| v.as_array_mut());

    match plugins {
        Some(arr) => {
            // Mutual exclusion: standard OMO and OMO Slim cannot coexist as plugins
            if matches_any_plugin_prefix(&normalized_plugin_name, &STANDARD_OMO_PLUGIN_PREFIXES) {
                arr.retain(|v| {
                    v.as_str()
                        .map(|s| {
                            !matches_any_plugin_prefix(s, &STANDARD_OMO_PLUGIN_PREFIXES)
                                && !matches_any_plugin_prefix(s, &SLIM_OMO_PLUGIN_PREFIXES)
                        })
                        .unwrap_or(true)
                });
            } else if matches_any_plugin_prefix(&normalized_plugin_name, &SLIM_OMO_PLUGIN_PREFIXES)
            {
                arr.retain(|v| {
                    v.as_str()
                        .map(|s| {
                            !matches_any_plugin_prefix(s, &STANDARD_OMO_PLUGIN_PREFIXES)
                                && !matches_any_plugin_prefix(s, &SLIM_OMO_PLUGIN_PREFIXES)
                        })
                        .unwrap_or(true)
                });
            }

            let already_exists = arr
                .iter()
                .any(|v| v.as_str() == Some(normalized_plugin_name.as_str()));
            if !already_exists {
                arr.push(Value::String(normalized_plugin_name));
            }
        }
        None => {
            config["plugin"] = json!([normalized_plugin_name]);
        }
    }

    write_opencode_config(&config)
}

pub fn remove_plugins_by_prefixes(prefixes: &[&str]) -> Result<(), AppError> {
    let mut config = read_opencode_config()?;

    if let Some(arr) = config.get_mut("plugin").and_then(|v| v.as_array_mut()) {
        arr.retain(|v| {
            v.as_str()
                .map(|s| !matches_any_plugin_prefix(s, prefixes))
                .unwrap_or(true)
        });

        if arr.is_empty() {
            config.as_object_mut().map(|obj| obj.remove("plugin"));
        }
    }

    write_opencode_config(&config)
}
