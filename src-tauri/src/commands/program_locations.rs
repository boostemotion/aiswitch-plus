//! Keep npm-installed CLI payloads at user-selected locations while preserving
//! the original npm package path as a Junction for existing launchers.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const FILE_NAME: &str = "managed-program-dirs.json";

pub(crate) fn supports_custom_location(tool: &str) -> bool {
    cfg!(target_os = "windows")
        && matches!(
            tool,
            "claude"
                | "codex"
                | "gemini"
                | "grok"
                | "opencode"
                | "openclaw"
                | "pi"
                | "mcode"
                | "dsh"
                | "omp"
        )
}

fn file_path() -> PathBuf {
    crate::config::get_app_config_dir().join(FILE_NAME)
}

fn load() -> BTreeMap<String, String> {
    fs::read(file_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(dirs: &BTreeMap<String, String>) -> Result<(), String> {
    let path = file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Unable to create program directory settings: {e}"))?;
    }
    let data = serde_json::to_vec_pretty(dirs)
        .map_err(|e| format!("Unable to serialize program directory settings: {e}"))?;
    fs::write(path, data).map_err(|e| format!("Unable to save program directory settings: {e}"))
}

fn saved(tool: &str) -> Option<PathBuf> {
    load().get(tool).map(PathBuf::from)
}

fn save_tool(tool: &str, path: &Path) -> Result<(), String> {
    let mut dirs = load();
    dirs.insert(tool.to_string(), path.to_string_lossy().into_owned());
    save(&dirs)
}

pub(crate) fn managed_program_dir(tool: &str) -> Option<String> {
    saved(tool).map(|path| path.display().to_string())
}

pub(crate) fn remove_managed_program(tool: &str, expected: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(expected);
        if saved(tool).as_deref() != Some(target.as_path()) {
            return Err("托管程序位置已变化，拒绝删除".into());
        }
        if !target.exists() {
            let mut dirs = load();
            dirs.remove(tool);
            return save(&dirs);
        }
        if tool == "omp" {
            let metadata = fs::symlink_metadata(&target)
                .map_err(|e| format!("无法检查 Oh My Pi 程序目录: {e}"))?;
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Err("Oh My Pi 程序目录类型已变化，拒绝删除".into());
            }
            let executable = target.join("omp.exe");
            match fs::symlink_metadata(&executable) {
                Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                    fs::remove_file(&executable)
                        .map_err(|e| format!("无法删除 Oh My Pi 程序文件: {e}"))?;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err("Oh My Pi 程序文件类型已变化，拒绝删除".into()),
            }
            if fs::read_dir(&target)
                .map_err(|e| format!("无法读取 Oh My Pi 程序目录: {e}"))?
                .next()
                .is_none()
            {
                fs::remove_dir(&target)
                    .map_err(|e| format!("无法删除空的 Oh My Pi 程序目录: {e}"))?;
            }
            let mut dirs = load();
            dirs.remove(tool);
            return save(&dirs);
        }
        let metadata =
            fs::symlink_metadata(&target).map_err(|e| format!("无法检查托管程序目录: {e}"))?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("托管程序目录类型已变化，拒绝删除".into());
        }
        super::tool_spec(tool)
            .npm_package
            .ok_or_else(|| format!("{tool} 没有关联的 npm 包"))?;
        let manifest: serde_json::Value = serde_json::from_slice(
            &fs::read(target.join("package.json"))
                .map_err(|e| format!("无法验证托管程序包: {e}"))?,
        )
        .map_err(|e| format!("无法解析托管程序包信息: {e}"))?;
        if !manifest_package_matches(tool, &manifest) {
            return Err("托管程序目录中的 npm 包名不匹配，拒绝删除".into());
        }
        fs::remove_dir_all(&target).map_err(|e| format!("无法删除托管程序目录: {e}"))?;
        let mut dirs = load();
        dirs.remove(tool);
        save(&dirs)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (tool, expected);
        Err("托管程序目录卸载目前仅支持 Windows".into())
    }
}

fn manifest_package_matches(tool: &str, manifest: &serde_json::Value) -> bool {
    let Some(name) = manifest.get("name").and_then(|value| value.as_str()) else {
        return false;
    };
    if tool == "opencode" {
        return matches!(name, "@opencode/cli" | "opencode-ai");
    }
    super::tool_spec(tool).npm_package == Some(name)
}

pub(crate) fn program_dir_for_display(tool: &str) -> Option<String> {
    if let Some(path) = managed_program_dir(tool) {
        return Some(path);
    }
    #[cfg(target_os = "windows")]
    {
        if !supports_custom_location(tool) {
            return None;
        }
        let source = npm_package_path(tool)?;
        let metadata = fs::symlink_metadata(&source).ok()?;
        if !metadata.file_type().is_symlink() {
            return None;
        }
        return fs::canonicalize(source)
            .ok()
            .map(|path| path.display().to_string());
    }
    #[cfg(not(target_os = "windows"))]
    None
}

pub(crate) fn program_dir_for_launcher(tool: &str, launcher: &Path) -> Option<String> {
    let target = saved(tool);
    #[cfg(target_os = "windows")]
    {
        if tool == "omp" {
            let target = target?;
            let executable = target.join("omp.exe");
            let launcher = fs::canonicalize(launcher).ok()?;
            let executable = fs::canonicalize(executable).ok()?;
            return (launcher == executable).then(|| target.display().to_string());
        }
        let source = npm_package_path(tool)?;
        let metadata = fs::symlink_metadata(&source).ok()?;
        if !metadata.file_type().is_symlink() {
            return None;
        }
        let resolved_source = fs::canonicalize(&source).ok()?;
        if let Some(target) = target.as_deref() {
            let expected = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
            if resolved_source != expected {
                return None;
            }
        }
        let modules = source.ancestors().find(|path| {
            path.file_name()
                .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("node_modules"))
        })?;
        let prefix = modules.parent()?;
        let launcher_dir = fs::canonicalize(launcher.parent()?).ok()?;
        let prefix = fs::canonicalize(prefix).ok()?;
        return (launcher_dir == prefix)
            .then(|| target.unwrap_or(resolved_source).display().to_string());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = launcher;
        target.map(|path| path.display().to_string())
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn selected_target(base: &str, tool: &str) -> Result<PathBuf, String> {
    let target = PathBuf::from(base);
    if tool == "omp" {
        validate_standalone_target(&target)?;
        if target.exists()
            && saved(tool).as_deref() != Some(target.as_path())
            && has_entries(&target)?
        {
            return Err(format!("目标程序目录已有内容: {}", target.display()));
        }
        return Ok(target);
    }
    let source = npm_package_path(tool).ok_or_else(|| "无法确定 npm 全局包目录".to_string())?;
    validate_target(&target, &source)?;
    if target.exists() && saved(tool).as_deref() != Some(target.as_path()) && has_entries(&target)?
    {
        return Err(format!("目标程序目录已有内容: {}", target.display()));
    }
    Ok(target)
}

#[cfg(target_os = "windows")]
fn validate_standalone_target(target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err("程序目录必须是绝对路径".into());
    }
    if target
        .to_string_lossy()
        .chars()
        .any(|c| c == '\0' || c == '\r' || c == '\n')
    {
        return Err("程序目录包含无效字符".into());
    }
    if fs::symlink_metadata(target).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("程序目标不能是符号链接或 Junction".into());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_omp_executable(target: &Path) -> Result<(), String> {
    let executable = target.join("omp.exe");
    let metadata = fs::symlink_metadata(&executable)
        .map_err(|e| format!("无法验证 Oh My Pi 程序文件 {}: {e}", executable.display()))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Oh My Pi 安装器没有在所选程序目录生成 omp.exe".into());
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn selected_target(_base: &str, _tool: &str) -> Result<PathBuf, String> {
    Err("自定义 CLI 程序目录目前仅支持 Windows".into())
}

#[cfg(target_os = "windows")]
fn npm_package_path_in_root(tool: &str, root: &Path) -> Option<PathBuf> {
    if tool == "opencode" {
        let v2 = root.join("@opencode/cli");
        if v2.join("package.json").is_file() {
            return Some(v2);
        }
        let v1 = root.join("opencode-ai");
        if v1.join("package.json").is_file() {
            return Some(v1);
        }
        // 新安装默认使用 OpenCode 2；首次安装前包还不存在时也按 V2 校验目标路径。
        return Some(v2);
    }
    Some(root.join(super::tool_spec(tool).npm_package?))
}

#[cfg(target_os = "windows")]
fn npm_package_path(tool: &str) -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    if super::tool_spec(tool).npm_package.is_none() {
        return None;
    }
    let output = Command::new("cmd.exe")
        .args(["/D", "/C", "npm root -g"])
        .env("PATH", super::effective_path_string())
        .creation_flags(super::CREATE_NO_WINDOW)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let root = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if root.is_empty() || !Path::new(&root).is_absolute() {
        return None;
    }
    npm_package_path_in_root(tool, Path::new(&root))
}

#[cfg(target_os = "windows")]
fn validate_target(target: &Path, source: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err("程序目录必须是绝对路径".into());
    }
    if target == source {
        return Err("程序目录不能指向 npm 原目录".into());
    }
    if target.starts_with(source) || source.starts_with(target) {
        return Err("程序目录不能嵌套在 npm 原目录中".into());
    }
    if target
        .to_string_lossy()
        .chars()
        .any(|c| c == '\0' || c == '\r' || c == '\n')
    {
        return Err("程序目录包含无效字符".into());
    }
    if fs::symlink_metadata(target).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("程序目标不能是符号链接或 Junction".into());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn junction_points_to(source: &Path, target: &Path) -> Result<bool, String> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|e| format!("无法检查程序 Junction {}: {e}", source.display()))?;
    if !metadata.file_type().is_symlink() {
        return Ok(false);
    }
    let actual = fs::canonicalize(source)
        .map_err(|e| format!("无法解析程序 Junction {}: {e}", source.display()))?;
    let expected = target
        .canonicalize()
        .unwrap_or_else(|_| target.to_path_buf());
    Ok(actual == expected)
}

#[cfg(target_os = "windows")]
fn copy_program_tree(source: &Path, target: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|e| format!("无法读取程序文件 {}: {e}", source.display()))?;
    if metadata.file_type().is_symlink() {
        return Err(format!("程序包包含链接，拒绝跟随: {}", source.display()));
    }
    if metadata.is_file() {
        fs::copy(source, target)
            .map_err(|e| format!("无法复制程序文件 {}: {e}", source.display()))?;
        return Ok(());
    }
    if !metadata.is_dir() {
        return Err(format!("不支持的程序文件类型: {}", source.display()));
    }
    fs::create_dir(target).map_err(|e| format!("无法创建程序目录 {}: {e}", target.display()))?;
    for entry in fs::read_dir(source).map_err(|e| format!("无法读取程序目录: {e}"))? {
        let entry = entry.map_err(|e| format!("无法读取程序目录项: {e}"))?;
        copy_program_tree(&entry.path(), &target.join(entry.file_name()))?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn has_entries(path: &Path) -> Result<bool, String> {
    Ok(fs::read_dir(path)
        .map_err(|e| format!("无法读取程序目录 {}: {e}", path.display()))?
        .next()
        .is_some())
}

#[cfg(target_os = "windows")]
pub(crate) fn remember_existing_managed_program(tool: &str) -> Result<(), String> {
    if tool == "omp" {
        return Ok(());
    }
    if !supports_custom_location(tool) {
        return Ok(());
    }
    let source = npm_package_path(tool).ok_or_else(|| "无法确定 npm 全局包目录".to_string())?;
    let metadata = match fs::symlink_metadata(&source) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法检查 {tool} 的程序目录: {error}")),
    };
    if !metadata.file_type().is_symlink() {
        return Ok(());
    }
    let target =
        fs::canonicalize(&source).map_err(|e| format!("无法解析 {tool} 的程序 Junction: {e}"))?;
    if target != source {
        save_tool(tool, &target)?;
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn remember_existing_managed_program(_tool: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
pub(crate) fn reconcile_managed_program(
    tool: &str,
    requested_target: Option<&str>,
) -> Result<(), String> {
    if !supports_custom_location(tool) {
        return Ok(());
    }
    if tool == "omp" {
        let target = requested_target.map(PathBuf::from).or_else(|| saved(tool));
        let Some(target) = target else {
            return Ok(());
        };
        validate_standalone_target(&target)?;
        validate_omp_executable(&target)?;
        save_tool(tool, &target)?;
        return Ok(());
    }
    let source = npm_package_path(tool).ok_or_else(|| "无法确定 npm 全局包目录".to_string())?;
    let target = requested_target
        .map(PathBuf::from)
        .or_else(|| saved(tool))
        .or_else(|| {
            fs::symlink_metadata(&source)
                .ok()
                .filter(|metadata| metadata.file_type().is_symlink())
                .and_then(|_| fs::canonicalize(&source).ok())
        });
    let Some(target) = target else {
        return Ok(());
    };
    validate_target(&target, &source)?;

    let source_meta = match fs::symlink_metadata(&source) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("无法检查 {tool} 的程序目录: {error}")),
    };
    let source_is_link = source_meta.file_type().is_symlink();
    if source_is_link {
        if junction_points_to(&source, &target)? {
            save_tool(tool, &target)?;
            return Ok(());
        }
        let actual = fs::canonicalize(&source)
            .map_err(|e| format!("无法解析 {tool} 的程序 Junction: {e}"))?;
        return Err(format!(
            "{tool} 当前托管在 {}；不能直接更改目标到 {}，请先从应用目录管理设置中解除托管",
            actual.display(),
            target.display()
        ));
    } else {
        if target.exists() && saved(tool).as_deref() != Some(target.as_path()) {
            if has_entries(&target)? {
                return Err(format!("目标程序目录已有内容: {}", target.display()));
            }
            fs::remove_dir(&target).map_err(|e| format!("无法清理空目标目录: {e}"))?;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建程序目录: {e}"))?;
        }
        let parent = target
            .parent()
            .ok_or_else(|| "程序目标路径没有父目录".to_string())?;
        let stage = parent.join(format!(".aiswitch-program-{}", Uuid::new_v4()));
        if let Err(error) = copy_program_tree(&source, &stage) {
            let _ = fs::remove_dir_all(&stage);
            return Err(error);
        }
        let backup = parent.join(format!(".aiswitch-program-backup-{}", Uuid::new_v4()));
        let had_target = target.exists();
        if had_target {
            fs::rename(&target, &backup)
                .map_err(|e| format!("无法暂存旧的 {tool} 程序目录: {e}"))?;
        }
        if let Err(error) = fs::rename(&stage, &target) {
            let _ = fs::remove_dir_all(&stage);
            if had_target {
                let _ = fs::rename(&backup, &target);
            }
            return Err(format!("无法切换 {tool} 程序目录: {error}"));
        }

        // Keep the installed npm tree recoverable until the compatibility Junction exists.
        let source_backup =
            source.with_file_name(format!(".aiswitch-npm-backup-{}", Uuid::new_v4()));
        if let Err(error) = fs::rename(&source, &source_backup) {
            let _ = fs::remove_dir_all(&target);
            if had_target {
                let _ = fs::rename(&backup, &target);
            }
            return Err(format!("无法暂存 npm 程序目录: {error}"));
        }
        if let Err(error) = junction::create(&target, &source) {
            let _ = fs::remove_dir(&source);
            let source_restore = fs::rename(&source_backup, &source);
            if had_target {
                let _ = fs::remove_dir_all(&target);
                let _ = fs::rename(&backup, &target);
            } else {
                let _ = fs::remove_dir_all(&target);
            }
            if let Err(restore_error) = source_restore {
                return Err(format!(
                    "无法创建 {tool} 程序 Junction: {error}；恢复 npm 程序目录也失败: {restore_error}"
                ));
            }
            return Err(format!("无法创建 {tool} 程序 Junction: {error}"));
        }
        save_tool(tool, &target)?;
        fs::remove_dir_all(&source_backup)
            .map_err(|e| format!("{tool} 已迁移，但无法清理 npm 程序备份: {e}"))?;
        if had_target {
            fs::remove_dir_all(&backup)
                .map_err(|e| format!("{tool} 已升级，但无法清理旧程序备份: {e}"))?;
        }
        return Ok(());
    }
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn reconcile_managed_program(
    _tool: &str,
    _requested_target: Option<&str>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn target_must_be_absolute_and_outside_npm_package() {
        let source = Path::new(r"C:\Users\test\AppData\Roaming\npm\node_modules\@scope\tool");
        assert!(validate_target(Path::new("relative"), source).is_err());
        assert!(validate_target(&source.join("nested"), source).is_err());
        assert!(validate_target(source.parent().unwrap(), source).is_err());
    }

    #[test]
    fn omp_custom_target_must_be_an_empty_normal_directory() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("omp");
        assert!(selected_target(target.to_str().unwrap(), "omp").is_ok());

        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("existing"), "keep").unwrap();
        assert!(selected_target(target.to_str().unwrap(), "omp").is_err());
    }

    #[test]
    fn omp_program_reconcile_requires_the_binary_in_the_selected_directory() {
        let root = tempfile::tempdir().unwrap();
        assert!(validate_omp_executable(root.path()).is_err());
        fs::write(root.path().join("omp.exe"), "binary").unwrap();
        assert!(validate_omp_executable(root.path()).is_ok());
    }

    #[test]
    fn manifest_packages_accept_opencode_two_and_legacy_names() {
        let v2 = serde_json::json!({ "name": "@opencode/cli" });
        let v1 = serde_json::json!({ "name": "opencode-ai" });
        let wrong = serde_json::json!({ "name": "another-package" });
        let missing = serde_json::json!({});

        assert!(manifest_package_matches("opencode", &v2));
        assert!(manifest_package_matches("opencode", &v1));
        assert!(!manifest_package_matches("opencode", &wrong));
        assert!(!manifest_package_matches("opencode", &missing));
        assert!(manifest_package_matches(
            "codex",
            &serde_json::json!({ "name": "@openai/codex" })
        ));
        assert!(!manifest_package_matches("codex", &v2));
    }

    #[test]
    fn opencode_package_choice_prefers_v2_then_falls_back_to_v1() {
        let root = tempfile::tempdir().unwrap();

        assert_eq!(
            npm_package_path_in_root("opencode", root.path()).unwrap(),
            root.path().join("@opencode/cli")
        );

        fs::create_dir_all(root.path().join("opencode-ai")).unwrap();
        fs::write(root.path().join("opencode-ai/package.json"), "{}").unwrap();
        assert_eq!(
            npm_package_path_in_root("opencode", root.path()).unwrap(),
            root.path().join("opencode-ai")
        );

        fs::create_dir_all(root.path().join("@opencode/cli")).unwrap();
        fs::write(root.path().join("@opencode/cli/package.json"), "{}").unwrap();
        assert_eq!(
            npm_package_path_in_root("opencode", root.path()).unwrap(),
            root.path().join("@opencode/cli")
        );
    }

    #[test]
    fn junction_target_check_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("npm-package");
        let target = root.path().join("managed-package");
        fs::create_dir(&target).unwrap();
        junction::create(&target, &source).unwrap();

        assert!(junction_points_to(&source, &target).unwrap());
        assert!(junction_points_to(&source, &target).unwrap());
    }
}
