use rusqlite::{backup::Backup, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use crate::error::AppError;

pub const APP_CONFIG_DIR_NAME: &str = ".aiswitch";
pub const APP_DATABASE_FILE_NAME: &str = "ai-switch.db";
const LEGACY_APP_CONFIG_DIR_NAME: &str = ".cc-switch";
const LEGACY_APP_DATABASE_FILE_NAME: &str = "cc-switch.db";

/// Ensure a managed configuration directory exists without replacing a user-owned link.
///
/// `fs::metadata` follows directory symlinks and Windows reparse points (including
/// NTFS directory junctions), so a resolved directory is safe to reuse. In contrast,
/// `symlink_metadata` lets us report a broken or otherwise unusable link without
/// ever removing or recreating it.
pub fn ensure_config_directory(path: &Path, app_name: &str) -> Result<(), AppError> {
    if inspect_config_directory(path, app_name)? {
        return Ok(());
    }

    if let Err(create_error) = fs::create_dir_all(path) {
        // A competing process may have created the directory after the initial
        // inspection. Re-inspect before reporting an error so an existing usable
        // directory link is never treated as a create failure.
        if inspect_config_directory(path, app_name)? {
            return Ok(());
        }

        return Err(AppError::localized(
            "config.directory.create_failed",
            format!(
                "无法创建 {app_name} 配置目录：{}（{create_error}）",
                path.display()
            ),
            format!(
                "Unable to create the {app_name} configuration directory: {} ({create_error})",
                path.display()
            ),
        ));
    }

    // Validate the newly-created path as well. This keeps the same guarantees for
    // races and unusual filesystem providers as the existing-path branch.
    if inspect_config_directory(path, app_name)? {
        return Ok(());
    }

    Err(AppError::localized(
        "config.directory.disappeared",
        format!(
            "无法使用 {app_name} 配置目录：{}（目录在创建后消失）",
            path.display()
        ),
        format!(
            "Unable to use the {app_name} configuration directory: {} (the directory disappeared after creation)",
            path.display()
        ),
    ))
}

/// Return `true` when `path` already exists as a usable directory, `false` when it
/// is absent, and a diagnostic error for files, broken links, and inaccessible paths.
fn inspect_config_directory(path: &Path, app_name: &str) -> Result<bool, AppError> {
    let link_metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => {
            return Err(AppError::localized(
                "config.directory.inspect_failed",
                format!(
                    "无法检查 {app_name} 配置目录：{}（检测目录项失败：{error}）",
                    path.display()
                ),
                format!(
                    "Unable to inspect the {app_name} configuration directory: {} (failed to inspect the directory entry: {error})",
                    path.display()
                ),
            ));
        }
    };

    match fs::metadata(path) {
        Ok(metadata) if metadata.is_dir() => Ok(true),
        Ok(metadata) => Err(invalid_config_directory_error(
            path,
            app_name,
            describe_config_directory_entry(&link_metadata, &metadata),
        )),
        Err(error) => Err(invalid_config_directory_error(
            path,
            app_name,
            if link_metadata.file_type().is_symlink() {
                format!(
                    "directory symlink or Windows reparse point with an unavailable or inaccessible target ({error})"
                )
            } else {
                format!("inaccessible directory entry ({error})")
            },
        )),
    }
}

fn describe_config_directory_entry(
    link_metadata: &fs::Metadata,
    resolved_metadata: &fs::Metadata,
) -> &'static str {
    if link_metadata.file_type().is_symlink() {
        "directory symlink or Windows reparse point whose target is not a directory"
    } else if resolved_metadata.is_file() {
        "regular file"
    } else {
        "non-directory filesystem entry"
    }
}

fn invalid_config_directory_error(
    path: &Path,
    app_name: &str,
    detected_type: impl AsRef<str>,
) -> AppError {
    let detected_type = detected_type.as_ref();
    AppError::localized(
        "config.directory.invalid",
        format!(
            "{app_name} 配置目录不可用：{}（检测到：{detected_type}）。为保护用户数据，AIswitch+ 不会删除、重命名或替换该路径。",
            path.display()
        ),
        format!(
            "The {app_name} configuration directory is unusable: {} (detected: {detected_type}). To protect user data, AIswitch+ will not delete, rename, or replace this path.",
            path.display()
        ),
    )
}

/// 获取用户主目录，带回退和日志
///
/// ## Windows 注意事项
///
/// - `dirs::home_dir()` 在 Windows 上使用 `SHGetKnownFolderPath(FOLDERID_Profile)`，
///   返回的是真实用户目录（类似 `C:\\Users\\Alice`），与 v3.10.2 行为一致。
/// - 不要直接使用 `HOME` 环境变量：它可能由 Git/Cygwin/MSYS 等第三方工具注入，
///   且不一定等于用户目录，可能导致 `.cc-switch/cc-switch.db` 路径变化，从而“看起来像数据丢失”。
///
/// ## 测试隔离
///
/// 为了让 Windows CI/本地测试能稳定隔离真实用户数据，可通过 `CC_SWITCH_TEST_HOME`
/// 显式覆盖 home dir（仅用于测试/调试场景）。
pub fn get_home_dir() -> PathBuf {
    if let Ok(home) = std::env::var("CC_SWITCH_TEST_HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    dirs::home_dir().unwrap_or_else(|| {
        log::warn!("无法获取用户主目录，回退到当前目录");
        PathBuf::from(".")
    })
}

/// 获取 Claude Code 配置目录路径
pub fn get_claude_config_dir() -> PathBuf {
    if let Some(custom) = crate::settings::get_claude_override_dir() {
        return custom;
    }

    get_home_dir().join(".claude")
}

/// 默认 Claude MCP 配置文件路径 (~/.claude.json)
pub fn get_default_claude_mcp_path() -> PathBuf {
    get_home_dir().join(".claude.json")
}

fn normalize_path_lexically(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();

    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    normalized.push(component.as_os_str());
                }
            }
            Component::Normal(part) => normalized.push(part),
            Component::RootDir | Component::Prefix(_) => normalized.push(component.as_os_str()),
        }
    }

    normalized
}

fn comparable_path_key(path: &Path) -> String {
    let mut key = normalize_path_lexically(path).to_string_lossy().to_string();

    #[cfg(windows)]
    {
        key = key.replace('\\', "/");
    }

    while key.len() > 1 && key.ends_with('/') {
        key.pop();
    }

    #[cfg(windows)]
    {
        key.make_ascii_lowercase();
    }

    key
}

fn path_eq_lexical(left: &Path, right: &Path) -> bool {
    comparable_path_key(left) == comparable_path_key(right)
}

#[cfg(windows)]
fn derive_wsl_default_mcp_path(dir: &Path) -> Option<PathBuf> {
    use std::path::Prefix;

    let normalized = normalize_path_lexically(dir);
    let mut components = normalized.components();
    let prefix = match components.next()? {
        Component::Prefix(prefix) => prefix,
        _ => return None,
    };

    let server = match prefix.kind() {
        Prefix::UNC(server, _) | Prefix::VerbatimUNC(server, _) => server.to_string_lossy(),
        _ => return None,
    };

    if !server.eq_ignore_ascii_case("wsl$") && !server.eq_ignore_ascii_case("wsl.localhost") {
        return None;
    }

    let mut parts = Vec::new();
    for component in components {
        match component {
            Component::RootDir | Component::CurDir => {}
            Component::Normal(part) => parts.push(part.to_string_lossy().to_string()),
            Component::ParentDir | Component::Prefix(_) => return None,
        }
    }

    let is_wsl_home_default =
        parts.len() == 3 && parts[0] == "home" && !parts[1].is_empty() && parts[2] == ".claude";
    let is_wsl_root_default = parts.len() == 2 && parts[0] == "root" && parts[1] == ".claude";

    if is_wsl_home_default || is_wsl_root_default {
        return normalized
            .parent()
            .map(|parent| parent.join(".claude.json"));
    }

    None
}

fn default_mcp_path_for_config_dir(dir: &Path) -> Option<PathBuf> {
    let default_config_dir = get_home_dir().join(".claude");
    if path_eq_lexical(dir, &default_config_dir) {
        return Some(get_default_claude_mcp_path());
    }

    #[cfg(windows)]
    {
        if let Some(path) = derive_wsl_default_mcp_path(dir) {
            return Some(path);
        }
    }

    None
}

fn derive_mcp_path_from_override(dir: &Path) -> PathBuf {
    dir.join(".claude.json")
}

/// 获取 Claude MCP 配置文件路径
pub fn get_claude_mcp_path() -> PathBuf {
    if let Some(custom_dir) = crate::settings::get_claude_override_dir() {
        if let Some(path) = default_mcp_path_for_config_dir(&custom_dir) {
            return path;
        }
        return derive_mcp_path_from_override(&custom_dir);
    }
    get_default_claude_mcp_path()
}

/// 获取 Claude Code 主配置文件路径
pub fn get_claude_settings_path() -> PathBuf {
    let dir = get_claude_config_dir();
    let settings = dir.join("settings.json");
    if settings.exists() {
        return settings;
    }
    // 兼容旧版命名：若存在旧文件则继续使用
    let legacy = dir.join("claude.json");
    if legacy.exists() {
        return legacy;
    }
    // 默认新建：回落到标准文件名 settings.json（不再生成 claude.json）
    settings
}

/// 获取 AIswitch+ 配置目录路径（默认 ~/.aiswitch）。
pub fn get_app_config_dir() -> PathBuf {
    if let Some(custom) = crate::app_store::get_app_config_dir_override() {
        return custom;
    }

    get_home_dir().join(APP_CONFIG_DIR_NAME)
}

pub fn get_app_database_path() -> PathBuf {
    get_app_config_dir().join(APP_DATABASE_FILE_NAME)
}

fn get_legacy_app_config_dir() -> PathBuf {
    get_home_dir().join(LEGACY_APP_CONFIG_DIR_NAME)
}

/// Copy existing CCSwitch state into an empty AIswitch+ directory without ever
/// modifying the legacy source. The SQLite database is copied through SQLite's
/// backup API so a WAL-backed source remains internally consistent.
pub fn migrate_legacy_app_data_if_needed() -> Result<bool, AppError> {
    if crate::app_store::get_app_config_dir_override().is_some() {
        return Ok(false);
    }

    migrate_legacy_app_data(&get_legacy_app_config_dir(), &get_app_config_dir())
}

fn migrate_legacy_app_data(source: &Path, target: &Path) -> Result<bool, AppError> {
    let source_metadata = match fs::metadata(source) {
        Ok(metadata) if metadata.is_dir() => metadata,
        Ok(_) => {
            return Err(AppError::Config(format!(
                "旧 CCSwitch 配置路径不是目录: {}",
                source.display()
            )));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(AppError::io(source, error)),
    };
    let _ = source_metadata;

    if target.exists() {
        if !target.is_dir() {
            return Err(AppError::Config(format!(
                "AIswitch+ 配置路径不是目录: {}",
                target.display()
            )));
        }
        if fs::read_dir(target)
            .map_err(|error| AppError::io(target, error))?
            .next()
            .is_some()
        {
            return Ok(false);
        }
    } else {
        fs::create_dir_all(target).map_err(|error| AppError::io(target, error))?;
    }

    for entry in fs::read_dir(source).map_err(|error| AppError::io(source, error))? {
        let entry = entry.map_err(|error| AppError::io(source, error))?;
        let source_path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if matches!(
            name.as_ref(),
            LEGACY_APP_DATABASE_FILE_NAME | "cc-switch.db-wal" | "cc-switch.db-shm"
        ) {
            continue;
        }
        copy_legacy_entry(&source_path, &target.join(entry.file_name()))?;
    }

    let legacy_db = source.join(LEGACY_APP_DATABASE_FILE_NAME);
    if legacy_db.is_file() {
        copy_sqlite_snapshot(&legacy_db, &target.join(APP_DATABASE_FILE_NAME))?;
    }

    Ok(true)
}

fn copy_legacy_entry(source: &Path, target: &Path) -> Result<(), AppError> {
    let metadata = fs::symlink_metadata(source).map_err(|error| AppError::io(source, error))?;
    if metadata.file_type().is_symlink() {
        return Err(AppError::Config(format!(
            "迁移旧 CCSwitch 数据时拒绝跟随链接: {}",
            source.display()
        )));
    }

    if metadata.is_dir() {
        fs::create_dir_all(target).map_err(|error| AppError::io(target, error))?;
        for entry in fs::read_dir(source).map_err(|error| AppError::io(source, error))? {
            let entry = entry.map_err(|error| AppError::io(source, error))?;
            copy_legacy_entry(&entry.path(), &target.join(entry.file_name()))?;
        }
        return Ok(());
    }

    if metadata.is_file() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|error| AppError::io(parent, error))?;
        }
        fs::copy(source, target).map_err(|error| AppError::IoContext {
            context: format!(
                "复制旧 CCSwitch 文件失败 ({} -> {})",
                source.display(),
                target.display()
            ),
            source: error,
        })?;
        return Ok(());
    }

    Err(AppError::Config(format!(
        "迁移旧 CCSwitch 数据时遇到不支持的目录项: {}",
        source.display()
    )))
}

fn copy_sqlite_snapshot(source: &Path, target: &Path) -> Result<(), AppError> {
    let source_conn =
        Connection::open(source).map_err(|error| AppError::Database(error.to_string()))?;
    let mut target_conn =
        Connection::open(target).map_err(|error| AppError::Database(error.to_string()))?;
    let backup = Backup::new(&source_conn, &mut target_conn)
        .map_err(|error| AppError::Database(error.to_string()))?;
    backup
        .step(-1)
        .map_err(|error| AppError::Database(error.to_string()))?;
    Ok(())
}

/// 获取应用配置文件路径
pub fn get_app_config_path() -> PathBuf {
    get_app_config_dir().join("config.json")
}

/// 清理供应商名称，确保文件名安全
#[allow(dead_code)]
pub fn sanitize_provider_name(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            _ => c,
        })
        .collect::<String>()
        .to_lowercase()
}

/// 获取供应商配置文件路径
#[allow(dead_code)]
pub fn get_provider_config_path(provider_id: &str, provider_name: Option<&str>) -> PathBuf {
    let base_name = provider_name
        .map(sanitize_provider_name)
        .unwrap_or_else(|| sanitize_provider_name(provider_id));

    get_claude_config_dir().join(format!("settings-{base_name}.json"))
}

/// 读取 JSON 配置文件
pub fn read_json_file<T: for<'a> Deserialize<'a>>(path: &Path) -> Result<T, AppError> {
    if !path.exists() {
        return Err(AppError::Config(format!("文件不存在: {}", path.display())));
    }

    let content = fs::read_to_string(path).map_err(|e| AppError::io(path, e))?;

    serde_json::from_str(&content).map_err(|e| AppError::json(path, e))
}

/// 递归排序 JSON 对象的键（按字母顺序），确保序列化输出是确定性的
fn sort_json_keys(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut sorted_map = Map::new();
            let mut keys: Vec<_> = map.keys().collect();
            keys.sort();
            for key in keys {
                sorted_map.insert(key.clone(), sort_json_keys(&map[key]));
            }
            Value::Object(sorted_map)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(sort_json_keys).collect()),
        other => other.clone(),
    }
}

/// 写入 JSON 配置文件（键按字母排序，确保确定性输出）
pub fn write_json_file<T: Serialize>(path: &Path, data: &T) -> Result<(), AppError> {
    // The caller may point at an app directory represented by a symlink or
    // Windows junction. Validate and reuse it rather than recreating the link.
    if let Some(parent) = path.parent() {
        ensure_config_directory(parent, "application")?;
    }

    let value = serde_json::to_value(data).map_err(|e| AppError::JsonSerialize { source: e })?;
    let sorted_value = sort_json_keys(&value);
    let json = serde_json::to_string_pretty(&sorted_value)
        .map_err(|e| AppError::JsonSerialize { source: e })?;

    atomic_write(path, json.as_bytes())
}

/// 原子写入文本文件（用于 TOML/纯文本）
pub fn write_text_file(path: &Path, data: &str) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        ensure_config_directory(parent, "application")?;
    }
    atomic_write(path, data.as_bytes())
}

/// 原子写入：写入同一目录中的临时文件后 rename 替换文件，避免半写状态。
///
/// The directory itself is never renamed, removed, or replaced. This is important
/// when the parent is a user-owned directory symlink or Windows junction.
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        ensure_config_directory(parent, "application")?;
    }

    let parent = path
        .parent()
        .ok_or_else(|| AppError::Config("无效的路径".to_string()))?;
    let mut tmp = parent.to_path_buf();
    let file_name = path
        .file_name()
        .ok_or_else(|| AppError::Config("无效的文件名".to_string()))?
        .to_string_lossy()
        .to_string();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    tmp.push(format!("{file_name}.tmp.{ts}"));

    {
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|e| AppError::io(&tmp, e))?;
        f.write_all(data).map_err(|e| AppError::io(&tmp, e))?;
        f.flush().map_err(|e| AppError::io(&tmp, e))?;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            let perm = meta.permissions().mode();
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(perm));
        }
    }

    #[cfg(windows)]
    {
        use std::iter::once;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        let tmp_wide: Vec<u16> = tmp.as_os_str().encode_wide().chain(once(0)).collect();
        let path_wide: Vec<u16> = path.as_os_str().encode_wide().chain(once(0)).collect();
        // Unlike remove_file + rename, MoveFileExW replaces only the destination file
        // and never removes or recreates the containing directory or its junction.
        // SAFETY: both vectors are non-null, NUL-terminated UTF-16 paths that remain
        // alive for the call; the flags are valid MoveFileExW options.
        if unsafe {
            MoveFileExW(
                tmp_wide.as_ptr(),
                path_wide.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(AppError::IoContext {
                context: format!("原子替换失败: {} -> {}", tmp.display(), path.display()),
                source: std::io::Error::last_os_error(),
            });
        }
    }

    #[cfg(not(windows))]
    {
        fs::rename(&tmp, path).map_err(|e| AppError::IoContext {
            context: format!("原子替换失败: {} -> {}", tmp.display(), path.display()),
            source: e,
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn derive_mcp_path_from_override_uses_config_dir_for_custom_path() {
        let override_dir = PathBuf::from("/tmp/profile/.claude");
        let derived = derive_mcp_path_from_override(&override_dir);
        assert_eq!(derived, PathBuf::from("/tmp/profile/.claude/.claude.json"));
    }

    #[test]
    fn derive_mcp_path_from_override_uses_config_dir_for_non_hidden_folder() {
        let override_dir = PathBuf::from("/data/claude-config");
        let derived = derive_mcp_path_from_override(&override_dir);
        assert_eq!(derived, PathBuf::from("/data/claude-config/.claude.json"));
    }

    #[test]
    fn derive_mcp_path_from_override_supports_relative_rootless_dir() {
        let override_dir = PathBuf::from("claude");
        let derived = derive_mcp_path_from_override(&override_dir);
        assert_eq!(derived, PathBuf::from("claude/.claude.json"));
    }

    #[test]
    fn derive_mcp_path_from_root_like_dir_uses_root_file() {
        let override_dir = PathBuf::from("/");
        let derived = derive_mcp_path_from_override(&override_dir);
        assert_eq!(derived, PathBuf::from("/.claude.json"));
    }

    #[test]
    fn derive_mcp_path_from_override_preserves_leading_parent_dirs() {
        let override_dir = PathBuf::from("../../profiles/work/.claude");
        let derived = derive_mcp_path_from_override(&override_dir);
        assert_eq!(derived, override_dir.join(".claude.json"));
    }

    #[cfg(windows)]
    #[test]
    fn wsl_unc_home_default_uses_split_mcp_path() {
        let override_dir = PathBuf::from(r"\\wsl$\Ubuntu\home\travis\.claude");
        let derived = default_mcp_path_for_config_dir(&override_dir)
            .expect("WSL home default should use split MCP path");
        assert_eq!(
            derived,
            PathBuf::from(r"\\wsl$\Ubuntu\home\travis\.claude.json")
        );
    }

    #[cfg(windows)]
    #[test]
    fn wsl_unc_root_default_uses_split_mcp_path() {
        let override_dir = PathBuf::from(r"\\wsl.localhost\Ubuntu\root\.claude");
        let derived = default_mcp_path_for_config_dir(&override_dir)
            .expect("WSL root default should use split MCP path");
        assert_eq!(
            derived,
            PathBuf::from(r"\\wsl.localhost\Ubuntu\root\.claude.json")
        );
    }

    #[cfg(windows)]
    #[test]
    fn wsl_unc_custom_dir_uses_nested_mcp_path() {
        let override_dir = PathBuf::from(r"\\wsl$\Ubuntu\opt\claude\.claude");
        assert!(default_mcp_path_for_config_dir(&override_dir).is_none());
        assert_eq!(
            derive_mcp_path_from_override(&override_dir),
            PathBuf::from(r"\\wsl$\Ubuntu\opt\claude\.claude\.claude.json")
        );
    }

    #[test]
    fn sort_json_keys_sorts_top_level_object() {
        let input = serde_json::json!({
            "z": 1,
            "a": 2,
            "m": 3,
        });
        let sorted = sort_json_keys(&input);
        let serialized = serde_json::to_string(&sorted).unwrap();
        assert_eq!(serialized, r#"{"a":2,"m":3,"z":1}"#);
    }

    #[test]
    fn sort_json_keys_recurses_into_nested_objects() {
        let input = serde_json::json!({
            "outer_b": {"z": 1, "a": 2},
            "outer_a": {"y": 3, "b": 4},
        });
        let sorted = sort_json_keys(&input);
        let serialized = serde_json::to_string(&sorted).unwrap();
        assert_eq!(
            serialized,
            r#"{"outer_a":{"b":4,"y":3},"outer_b":{"a":2,"z":1}}"#
        );
    }

    #[test]
    fn sort_json_keys_preserves_array_order() {
        let input = serde_json::json!([3, 1, 2]);
        let sorted = sort_json_keys(&input);
        let serialized = serde_json::to_string(&sorted).unwrap();
        assert_eq!(serialized, "[3,1,2]");
    }

    #[test]
    fn sort_json_keys_sorts_objects_inside_arrays_but_keeps_array_order() {
        let input = serde_json::json!([
            {"z": 1, "a": 2},
            {"y": 3, "b": 4},
        ]);
        let sorted = sort_json_keys(&input);
        let serialized = serde_json::to_string(&sorted).unwrap();
        assert_eq!(serialized, r#"[{"a":2,"z":1},{"b":4,"y":3}]"#);
    }

    #[test]
    fn sort_json_keys_passes_through_primitives() {
        let cases = vec![
            serde_json::json!("hello"),
            serde_json::json!(42),
            serde_json::json!(3.5),
            serde_json::json!(true),
            serde_json::json!(null),
        ];
        for value in cases {
            let sorted = sort_json_keys(&value);
            assert_eq!(sorted, value);
        }
    }

    #[test]
    fn sort_json_keys_handles_empty_collections() {
        let empty_obj = serde_json::json!({});
        assert_eq!(
            serde_json::to_string(&sort_json_keys(&empty_obj)).unwrap(),
            "{}"
        );

        let empty_arr = serde_json::json!([]);
        assert_eq!(
            serde_json::to_string(&sort_json_keys(&empty_arr)).unwrap(),
            "[]"
        );
    }

    #[test]
    fn sort_json_keys_produces_identical_output_for_different_insertion_orders() {
        // 核心保证：同一逻辑配置无论键的插入顺序如何，写出的字节序列必须一致。
        let mut a = Map::new();
        a.insert("env".to_string(), serde_json::json!({"PATH": "/usr/bin"}));
        a.insert("model".to_string(), serde_json::json!("claude-sonnet-4-5"));
        a.insert("permissions".to_string(), serde_json::json!({"allow": []}));

        let mut b = Map::new();
        b.insert("permissions".to_string(), serde_json::json!({"allow": []}));
        b.insert("model".to_string(), serde_json::json!("claude-sonnet-4-5"));
        b.insert("env".to_string(), serde_json::json!({"PATH": "/usr/bin"}));

        let sorted_a = sort_json_keys(&Value::Object(a));
        let sorted_b = sort_json_keys(&Value::Object(b));

        assert_eq!(
            serde_json::to_string(&sorted_a).unwrap(),
            serde_json::to_string(&sorted_b).unwrap(),
        );
    }

    #[test]
    fn ensure_config_directory_creates_missing_directory_and_reuses_directory() {
        let temp = TempDir::new().expect("create temp directory");
        let missing = temp.path().join("missing");

        ensure_config_directory(&missing, "Codex").expect("create missing directory");
        assert!(missing.is_dir());

        ensure_config_directory(&missing, "Codex").expect("reuse existing directory");
        assert!(missing.is_dir());
    }

    #[test]
    fn ensure_config_directory_rejects_regular_file_without_modifying_it() {
        let temp = TempDir::new().expect("create temp directory");
        let file = temp.path().join("not-a-directory");
        fs::write(&file, "user data").expect("write regular file");

        let error = ensure_config_directory(&file, "Codex").expect_err("regular file must fail");
        let message = error.to_string();
        assert!(message.contains("Codex"));
        assert!(message.contains(&file.display().to_string()));
        assert!(message.contains("regular file"));
        assert_eq!(fs::read_to_string(&file).unwrap(), "user data");
    }

    #[cfg(unix)]
    #[test]
    fn ensure_config_directory_reuses_directory_symlink() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().expect("create temp directory");
        let target = temp.path().join("target");
        let link = temp.path().join("link");
        fs::create_dir(&target).expect("create target directory");
        symlink(&target, &link).expect("create directory symlink");

        ensure_config_directory(&link, "Codex").expect("reuse directory symlink");
        write_text_file(&link.join("config.toml"), "model = \"test\"")
            .expect("write through directory symlink");

        assert!(fs::symlink_metadata(&link)
            .expect("read symlink metadata")
            .file_type()
            .is_symlink());
        assert_eq!(
            fs::read_to_string(target.join("config.toml")).unwrap(),
            "model = \"test\""
        );
    }

    #[cfg(unix)]
    #[test]
    fn ensure_config_directory_rejects_broken_directory_symlink_without_replacing_it() {
        use std::os::unix::fs::symlink;

        let temp = TempDir::new().expect("create temp directory");
        let link = temp.path().join("broken-link");
        symlink(temp.path().join("missing-target"), &link).expect("create broken symlink");

        let error = ensure_config_directory(&link, "Codex").expect_err("broken link must fail");
        assert!(error.to_string().contains("Codex"));
        assert!(fs::symlink_metadata(&link)
            .expect("broken symlink must remain")
            .file_type()
            .is_symlink());
    }

    #[cfg(windows)]
    fn create_directory_junction(link: &Path, target: &Path) {
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .expect("run mklink");
        assert!(
            output.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[cfg(windows)]
    #[test]
    fn ensure_config_directory_reuses_windows_directory_junction_without_replacing_it() {
        let temp = TempDir::new().expect("create temp directory");
        let target = temp.path().join("target");
        let junction = temp.path().join("junction");
        fs::create_dir(&target).expect("create junction target");
        fs::write(target.join("config.toml"), "model = \"previous\"")
            .expect("create existing config file");
        create_directory_junction(&junction, &target);

        ensure_config_directory(&junction, "Codex").expect("reuse directory junction");
        write_text_file(&junction.join("config.toml"), "model = \"test\"")
            .expect("write through directory junction");

        assert!(fs::symlink_metadata(&junction)
            .expect("junction must remain")
            .file_type()
            .is_symlink());
        assert_eq!(
            fs::canonicalize(&junction).expect("resolve junction"),
            fs::canonicalize(&target).expect("resolve target")
        );
        assert_eq!(
            fs::read_to_string(target.join("config.toml")).unwrap(),
            "model = \"test\""
        );
    }

    #[cfg(windows)]
    #[test]
    fn ensure_config_directory_rejects_broken_windows_junction_without_replacing_it() {
        let temp = TempDir::new().expect("create temp directory");
        let target = temp.path().join("target");
        let junction = temp.path().join("junction");
        fs::create_dir(&target).expect("create junction target");
        create_directory_junction(&junction, &target);
        fs::remove_dir(&target).expect("remove junction target");

        let error =
            ensure_config_directory(&junction, "Codex").expect_err("broken junction must fail");
        assert!(error.to_string().contains("Codex"));
        assert!(fs::symlink_metadata(&junction)
            .expect("broken junction must remain")
            .file_type()
            .is_symlink());
    }

    #[test]
    fn legacy_config_migration_copies_data_to_an_independent_aiswitch_directory() {
        let temp = TempDir::new().expect("create temporary root");
        let legacy = temp.path().join(".cc-switch");
        let target = temp.path().join(".aiswitch");
        fs::create_dir_all(legacy.join("skills")).expect("create legacy skills directory");
        fs::write(legacy.join("settings.json"), "{\"language\":\"zh\"}")
            .expect("write legacy settings");
        fs::write(legacy.join("skills").join("example.md"), "legacy skill")
            .expect("write legacy skill");

        let legacy_db = legacy.join("cc-switch.db");
        let conn = rusqlite::Connection::open(&legacy_db).expect("open legacy database");
        conn.execute_batch(
            "CREATE TABLE migration_probe (value TEXT NOT NULL);
             INSERT INTO migration_probe (value) VALUES ('preserve-me');",
        )
        .expect("seed legacy database");
        drop(conn);

        assert!(
            migrate_legacy_app_data(&legacy, &target).expect("migrate legacy data"),
            "the first migration should report a copy"
        );
        assert_eq!(
            fs::read_to_string(legacy.join("settings.json")).unwrap(),
            "{\"language\":\"zh\"}",
            "the legacy source must stay untouched"
        );
        assert_eq!(
            fs::read_to_string(target.join("skills").join("example.md")).unwrap(),
            "legacy skill"
        );
        assert!(!target.join("cc-switch.db").exists());

        let copied_db = rusqlite::Connection::open(target.join("ai-switch.db"))
            .expect("open migrated database");
        let value: String = copied_db
            .query_row("SELECT value FROM migration_probe", [], |row| row.get(0))
            .expect("read migrated row");
        assert_eq!(value, "preserve-me");
    }

    #[test]
    fn legacy_config_migration_never_overwrites_an_initialized_aiswitch_directory() {
        let temp = TempDir::new().expect("create temporary root");
        let legacy = temp.path().join(".cc-switch");
        let target = temp.path().join(".aiswitch");
        fs::create_dir_all(&legacy).expect("create legacy directory");
        fs::write(legacy.join("settings.json"), "legacy").expect("write legacy settings");
        fs::create_dir_all(&target).expect("create target directory");
        fs::write(target.join("settings.json"), "aiswitch").expect("write target settings");

        assert!(
            !migrate_legacy_app_data(&legacy, &target).expect("inspect initialized target"),
            "an initialized target must not be replaced"
        );
        assert_eq!(
            fs::read_to_string(target.join("settings.json")).unwrap(),
            "aiswitch"
        );
    }
}

/// 复制文件
pub fn copy_file(from: &Path, to: &Path) -> Result<(), AppError> {
    fs::copy(from, to).map_err(|e| AppError::IoContext {
        context: format!("复制文件失败 ({} -> {})", from.display(), to.display()),
        source: e,
    })?;
    Ok(())
}

/// 删除文件
pub fn delete_file(path: &Path) -> Result<(), AppError> {
    if path.exists() {
        fs::remove_file(path).map_err(|e| AppError::io(path, e))?;
    }
    Ok(())
}

/// 检查 Claude Code 配置状态
#[derive(Serialize, Deserialize)]
pub struct ConfigStatus {
    pub exists: bool,
    pub path: String,
}

/// 获取 Claude Code 配置状态
pub fn get_claude_config_status() -> ConfigStatus {
    let path = get_claude_settings_path();
    ConfigStatus {
        exists: path.exists(),
        path: path.to_string_lossy().to_string(),
    }
}
