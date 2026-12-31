use futures::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::mcp_update::{self, NpmLatestInfo};
use crate::config::get_app_config_dir;
use crate::pi_config;

const PI_UPDATE_TIMEOUT_SECS: u64 = 180;
const MAX_PACKAGE_FETCH_CONCURRENCY: usize = 4;

static PI_PACKAGE_UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PiPackageStatus {
    pub source: String,
    pub name: Option<String>,
    pub scope: String,
    pub supported: bool,
    pub pinned: bool,
    pub declared_range: Option<String>,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub engines_node: Option<String>,
    pub update_available: bool,
    pub status: String,
    pub install_path: Option<String>,
    pub error: Option<String>,
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedPiPackage {
    source: String,
    name: Option<String>,
    declared_range: Option<String>,
    pinned: bool,
    supported: bool,
    error: Option<String>,
}

fn parse_package_source(source: &str) -> ParsedPiPackage {
    if let Some(rest) = source.strip_prefix("npm:") {
        if let Some((name, range)) = mcp_update::split_package_spec(rest) {
            return ParsedPiPackage {
                source: source.to_string(),
                name: Some(name),
                pinned: range.is_some(),
                declared_range: range,
                supported: true,
                error: None,
            };
        }
        return ParsedPiPackage {
            source: source.to_string(),
            name: None,
            declared_range: None,
            pinned: false,
            supported: false,
            error: Some("无效的 npm 包来源".to_string()),
        };
    }

    ParsedPiPackage {
        source: source.to_string(),
        name: None,
        declared_range: None,
        pinned: false,
        supported: false,
        error: Some("仅支持 npm: 来源的 Pi 扩展自动更新".to_string()),
    }
}

fn parse_settings_packages(settings: &Value) -> Vec<ParsedPiPackage> {
    let Some(packages) = settings.get("packages").and_then(Value::as_array) else {
        return Vec::new();
    };

    let mut seen = HashSet::new();
    let mut parsed = Vec::new();
    for entry in packages {
        let source = match entry {
            Value::String(value) => value.trim(),
            Value::Object(object) => object
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim(),
            _ => continue,
        };
        if source.is_empty() || !seen.insert(source.to_string()) {
            continue;
        }
        parsed.push(parse_package_source(source));
    }
    parsed
}

fn package_install_dir(npm_dir: &Path, package_name: &str) -> PathBuf {
    let mut dir = npm_dir.join("node_modules");
    for part in package_name.split('/') {
        dir.push(part);
    }
    dir
}

fn read_installed_package(
    npm_dir: &Path,
    package_name: &str,
) -> (PathBuf, Option<String>, Option<String>) {
    let install_dir = package_install_dir(npm_dir, package_name);
    let manifest_path = install_dir.join("package.json");
    if !manifest_path.is_file() {
        return (install_dir, None, None);
    }

    let raw = match fs::read_to_string(&manifest_path) {
        Ok(raw) => raw,
        Err(err) => {
            return (
                install_dir,
                None,
                Some(format!("无法读取已安装扩展的 package.json：{err}")),
            );
        }
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(manifest) => {
            let version = manifest
                .get("version")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|version| !version.is_empty())
                .map(str::to_string);
            if version.is_none() {
                return (
                    install_dir,
                    None,
                    Some("已安装扩展的 package.json 缺少 version 字段".to_string()),
                );
            }
            (install_dir, version, None)
        }
        Err(err) => (
            install_dir,
            None,
            Some(format!("已安装扩展的 package.json 解析失败：{err}")),
        ),
    }
}

fn build_package_status(
    parsed: &ParsedPiPackage,
    installed_version: Option<String>,
    install_path: Option<PathBuf>,
    latest: Result<NpmLatestInfo, String>,
) -> PiPackageStatus {
    let install_path = install_path.map(|path| path.to_string_lossy().to_string());
    if !parsed.supported {
        return PiPackageStatus {
            source: parsed.source.clone(),
            name: parsed.name.clone(),
            scope: "user".to_string(),
            supported: false,
            pinned: parsed.pinned,
            declared_range: parsed.declared_range.clone(),
            installed_version,
            latest_version: None,
            engines_node: None,
            update_available: false,
            status: "unsupported".to_string(),
            install_path,
            error: parsed.error.clone(),
            backup_path: None,
        };
    }

    let Some(installed) = installed_version.clone() else {
        return PiPackageStatus {
            source: parsed.source.clone(),
            name: parsed.name.clone(),
            scope: "user".to_string(),
            supported: true,
            pinned: parsed.pinned,
            declared_range: parsed.declared_range.clone(),
            installed_version: None,
            latest_version: None,
            engines_node: None,
            update_available: false,
            status: "not_installed".to_string(),
            install_path,
            error: None,
            backup_path: None,
        };
    };

    if parsed.pinned {
        return PiPackageStatus {
            source: parsed.source.clone(),
            name: parsed.name.clone(),
            scope: "user".to_string(),
            supported: true,
            pinned: true,
            declared_range: parsed.declared_range.clone(),
            installed_version: Some(installed),
            latest_version: None,
            engines_node: None,
            update_available: false,
            status: "pinned".to_string(),
            install_path,
            error: None,
            backup_path: None,
        };
    }

    let (latest_version, engines_node, update_available, status, error) = match latest {
        Ok(info) => match mcp_update::latest_is_newer(&info.version, &installed) {
            Some(true) => (
                Some(info.version),
                info.engines_node,
                true,
                "update_available".to_string(),
                None,
            ),
            Some(false) => (
                Some(info.version),
                info.engines_node,
                false,
                "up_to_date".to_string(),
                None,
            ),
            None => (
                Some(info.version.clone()),
                info.engines_node,
                false,
                "unknown".to_string(),
                Some(format!(
                    "无法比较版本：已安装 {installed}，最新 {}",
                    info.version
                )),
            ),
        },
        Err(err) => (None, None, false, "unknown".to_string(), Some(err)),
    };

    PiPackageStatus {
        source: parsed.source.clone(),
        name: parsed.name.clone(),
        scope: "user".to_string(),
        supported: true,
        pinned: false,
        declared_range: parsed.declared_range.clone(),
        installed_version: Some(installed),
        latest_version,
        engines_node,
        update_available,
        status,
        install_path,
        error,
        backup_path: None,
    }
}

pub(crate) async fn get_pi_packages_for_agent(
    agent_dir: &Path,
) -> Result<Vec<PiPackageStatus>, String> {
    let settings_path = agent_dir.join("settings.json");
    let settings = if settings_path.is_file() {
        pi_config::read_json5_value(&settings_path, "Pi settings")
            .map_err(|err| format!("无法读取 Pi settings.json：{err}"))?
    } else {
        Value::Object(Default::default())
    };
    let parsed = parse_settings_packages(&settings);
    let npm_dir = agent_dir.join("npm");
    let mut statuses: Vec<Option<PiPackageStatus>> = vec![None; parsed.len()];
    let mut fetch_targets = Vec::new();

    for (index, entry) in parsed.iter().enumerate() {
        if !entry.supported {
            statuses[index] = Some(build_package_status(
                entry,
                None,
                None,
                Err("unsupported".to_string()),
            ));
            continue;
        }
        let package_name = entry.name.as_deref().unwrap_or_default();
        let (install_dir, installed_version, read_error) =
            read_installed_package(&npm_dir, package_name);
        if let Some(error) = read_error {
            statuses[index] = Some(PiPackageStatus {
                source: entry.source.clone(),
                name: entry.name.clone(),
                scope: "user".to_string(),
                supported: true,
                pinned: entry.pinned,
                declared_range: entry.declared_range.clone(),
                installed_version: None,
                latest_version: None,
                engines_node: None,
                update_available: false,
                status: "unknown".to_string(),
                install_path: Some(install_dir.to_string_lossy().to_string()),
                error: Some(error),
                backup_path: None,
            });
            continue;
        }
        if installed_version.is_none() {
            statuses[index] = Some(build_package_status(
                entry,
                None,
                Some(install_dir),
                Err("not installed".to_string()),
            ));
            continue;
        }
        if entry.pinned {
            statuses[index] = Some(build_package_status(
                entry,
                installed_version,
                Some(install_dir),
                Err("pinned".to_string()),
            ));
            continue;
        }
        fetch_targets.push((index, entry.clone(), installed_version, install_dir));
    }

    let fetched: Vec<(usize, PiPackageStatus)> =
        futures::stream::iter(fetch_targets.into_iter().map(
            |(index, entry, installed_version, install_dir)| async move {
                let package_name = entry.name.as_deref().unwrap_or_default();
                let latest = mcp_update::fetch_npm_latest_info(package_name).await;
                let status =
                    build_package_status(&entry, installed_version, Some(install_dir), latest);
                (index, status)
            },
        ))
        .buffer_unordered(MAX_PACKAGE_FETCH_CONCURRENCY)
        .collect()
        .await;

    for (index, status) in fetched {
        statuses[index] = Some(status);
    }

    Ok(statuses.into_iter().map(|status| status.unwrap()).collect())
}

fn create_backup_dir(backup_root: &Path, package_name: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(backup_root).map_err(|err| format!("无法创建 Pi 扩展备份目录：{err}"))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let safe_name: String = package_name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let mut candidate = backup_root.join(format!("{stamp}-{safe_name}"));
    let mut suffix = 1;
    while candidate.exists() {
        candidate = backup_root.join(format!("{stamp}-{safe_name}-{suffix}"));
        suffix += 1;
    }
    fs::create_dir_all(&candidate).map_err(|err| format!("无法创建 Pi 扩展备份目录：{err}"))?;
    Ok(candidate)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|err| format!("无法创建备份目录 {}：{err}", dst.display()))?;
    let entries =
        fs::read_dir(src).map_err(|err| format!("无法读取目录 {}：{err}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|err| format!("读取目录项失败：{err}"))?;
        let file_type = entry
            .file_type()
            .map_err(|err| format!("读取文件类型失败：{err}"))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if file_type.is_file() {
            fs::copy(&from, &to).map_err(|err| {
                format!("复制文件失败 {} -> {}：{err}", from.display(), to.display())
            })?;
        } else if file_type.is_symlink() {
            if let Ok(metadata) = fs::metadata(&from) {
                if metadata.is_file() {
                    fs::copy(&from, &to).map_err(|err| {
                        format!(
                            "复制符号链接文件失败 {} -> {}：{err}",
                            from.display(),
                            to.display()
                        )
                    })?;
                }
            }
        }
    }
    Ok(())
}

fn backup_pi_package(
    npm_dir: &Path,
    package_dir: &Path,
    package_name: &str,
    source: &str,
    installed_version: Option<&str>,
    backup_root: &Path,
) -> Result<PathBuf, String> {
    let backup_dir = create_backup_dir(backup_root, package_name)?;
    let result = (|| -> Result<(), String> {
        for file_name in ["package.json", "package-lock.json"] {
            let src = npm_dir.join(file_name);
            if src.is_file() {
                fs::copy(&src, backup_dir.join(file_name))
                    .map_err(|err| format!("备份 {file_name} 失败：{err}"))?;
            }
        }
        if package_dir.is_dir() {
            copy_dir_recursive(package_dir, &backup_dir.join("package"))?;
        }
        let metadata = json!({
            "source": source,
            "name": package_name,
            "installedVersion": installed_version,
            "createdAt": SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_millis())
                .unwrap_or(0),
        });
        let metadata_bytes = serde_json::to_vec_pretty(&metadata)
            .map_err(|err| format!("生成备份元数据失败：{err}"))?;
        fs::write(backup_dir.join("metadata.json"), metadata_bytes)
            .map_err(|err| format!("写入备份元数据失败：{err}"))?;
        Ok(())
    })();

    if let Err(err) = result {
        let _ = fs::remove_dir_all(&backup_dir);
        return Err(format!("备份 Pi 扩展失败：{err}"));
    }
    Ok(backup_dir)
}

fn restore_pi_package_backup(
    backup_dir: &Path,
    npm_dir: &Path,
    package_dir: &Path,
) -> Result<(), String> {
    let mut errors = Vec::new();
    for file_name in ["package.json", "package-lock.json"] {
        let backed_up = backup_dir.join(file_name);
        let target = npm_dir.join(file_name);
        if backed_up.is_file() {
            if let Err(err) = fs::copy(&backed_up, &target) {
                errors.push(format!("恢复 {file_name} 失败：{err}"));
            }
        } else if target.is_file() {
            if let Err(err) = fs::remove_file(&target) {
                errors.push(format!("移除更新新增的 {file_name} 失败：{err}"));
            }
        }
    }

    let backed_up_package = backup_dir.join("package");
    if backed_up_package.is_dir() {
        if package_dir.exists() {
            if let Err(err) = fs::remove_dir_all(package_dir) {
                errors.push(format!("清理更新后的扩展目录失败：{err}"));
            }
        }
        if let Err(err) = copy_dir_recursive(&backed_up_package, package_dir) {
            errors.push(format!("恢复扩展目录失败：{err}"));
        }
    } else if package_dir.exists() {
        if let Err(err) = fs::remove_dir_all(package_dir) {
            errors.push(format!("移除更新新增的扩展目录失败：{err}"));
        }
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}

fn hidden_tokio_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn pi_package_node_error(
    package_name: &str,
    latest: &NpmLatestInfo,
    current_node: Option<&str>,
) -> Option<String> {
    let required = latest.engines_node.as_deref()?;
    let current = current_node?;
    mcp_update::node_requirement_error(package_name, &latest.version, required, current)
}

/// 从 Pi CLI 的安装位置推导可执行 node：优先 Pi 所在 Node 前缀的 `bin/node`
/// （自定义 npm 前缀如 `/opt/openbot-tools/node26`），其次 PATH 中的 `node`。
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn resolve_node_program(pi_cli: &Path, path_dirs: &[PathBuf], node_name: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(parent) = pi_cli.parent() {
        candidates.push(parent.join(node_name));
    }
    for ancestor in pi_cli.ancestors() {
        let is_lib = ancestor
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name == "lib");
        if is_lib && ancestor.join("node_modules").is_dir() {
            if let Some(prefix) = ancestor.parent() {
                candidates.push(prefix.join("bin").join(node_name));
                candidates.push(prefix.join(node_name));
            }
        }
    }
    for dir in path_dirs {
        if !dir.as_os_str().is_empty() {
            candidates.push(dir.join(node_name));
        }
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

fn node_program_for_pi_cli(pi_cli: &Path) -> OsString {
    #[cfg(target_os = "windows")]
    {
        let _ = pi_cli;
        OsString::from("node")
    }
    #[cfg(not(target_os = "windows"))]
    {
        let path_dirs: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).collect())
            .unwrap_or_default();
        resolve_node_program(pi_cli, &path_dirs, "node")
            .map(PathBuf::into_os_string)
            .unwrap_or_else(|| OsString::from("node"))
    }
}

async fn run_pi_update(pi_cli: &Path, agent_dir: &Path, source: &str) -> Result<(), String> {
    if !pi_cli.is_file() {
        return Err(format!("未找到 Pi CLI：{}", pi_cli.display()));
    }
    let mut command = hidden_tokio_command(node_program_for_pi_cli(pi_cli));
    command
        .arg(pi_cli)
        .arg("update")
        .arg("--extension")
        .arg(source)
        .env("PI_CODING_AGENT_DIR", agent_dir)
        .current_dir(agent_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(
        Duration::from_secs(PI_UPDATE_TIMEOUT_SECS),
        command.output(),
    )
    .await
    .map_err(|_| format!("Pi 更新超时（{PI_UPDATE_TIMEOUT_SECS} 秒）"))?
    .map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            format!(
                "无法启动 Pi CLI：未找到 Node.js（{err}）；请确认 Node.js 已安装并在 PATH 中，或与 Pi CLI 位于同一 Node 前缀"
            )
        } else {
            format!("无法启动 Pi CLI：{err}")
        }
    })?;

    if output.status.success() {
        return Ok(());
    }

    let mut detail = String::new();
    mcp_update::append_limited_output(&mut detail, &output.stderr);
    mcp_update::append_limited_output(&mut detail, &output.stdout);
    if detail.trim().is_empty() {
        detail = "Pi CLI 未返回错误输出".to_string();
    }
    let code = output
        .status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "unknown".to_string());
    Err(format!("Pi 更新命令失败（退出码 {code}）：{detail}"))
}

async fn update_pi_package_with_latest(
    source: &str,
    agent_dir: &Path,
    pi_cli: &Path,
    backup_root: &Path,
    latest_before: Option<NpmLatestInfo>,
) -> Result<PiPackageStatus, String> {
    let settings_path = agent_dir.join("settings.json");
    if !settings_path.is_file() {
        return Err("未找到 Pi settings.json，无法更新扩展".to_string());
    }
    let settings = pi_config::read_json5_value(&settings_path, "Pi settings")
        .map_err(|err| format!("无法读取 Pi settings.json：{err}"))?;
    let parsed = parse_settings_packages(&settings);
    let source = source.trim();
    let Some(entry) = parsed.iter().find(|entry| entry.source == source) else {
        return Err("该扩展不在当前 Pi settings.json 的 packages 中，拒绝更新".to_string());
    };
    if !entry.supported {
        return Err(entry
            .error
            .clone()
            .unwrap_or_else(|| "不支持更新该 Pi 扩展来源".to_string()));
    }
    if entry.pinned {
        return Err("该 Pi 扩展已固定版本，拒绝自动更新".to_string());
    }
    let package_name = entry
        .name
        .clone()
        .ok_or_else(|| "无效的 npm 包来源".to_string())?;
    let npm_dir = agent_dir.join("npm");
    let (package_dir, installed_version, read_error) =
        read_installed_package(&npm_dir, &package_name);
    if let Some(error) = read_error {
        return Err(error);
    }
    let Some(installed_version) = installed_version else {
        return Err("该 Pi 扩展尚未安装，无法更新".to_string());
    };

    if let Some(latest) = &latest_before {
        if let Some(required) = latest.engines_node.as_deref() {
            let current_node = mcp_update::read_node_version(None).await;
            if let Some(err) = pi_package_node_error(&package_name, latest, current_node.as_deref())
            {
                return Err(format!("当前 Node.js 不满足扩展要求（{required}）：{err}"));
            }
        }
    }

    let backup_dir = backup_pi_package(
        &npm_dir,
        &package_dir,
        &package_name,
        source,
        Some(&installed_version),
        backup_root,
    )?;

    if let Err(err) = run_pi_update(pi_cli, agent_dir, source).await {
        let restore = restore_pi_package_backup(&backup_dir, &npm_dir, &package_dir);
        let mut message = format!(
            "更新 {package_name} 失败：{err}；备份目录：{}",
            backup_dir.display()
        );
        match restore {
            Ok(()) => message.push_str("；已恢复更新前文件"),
            Err(restore_err) => {
                message.push_str(&format!("；恢复备份失败：{restore_err}"));
            }
        }
        return Err(message);
    }

    let (fresh_dir, fresh_version, fresh_error) = read_installed_package(&npm_dir, &package_name);
    if let Some(error) = fresh_error {
        return Err(format!(
            "更新命令已完成，但无法重新读取扩展版本：{error}；备份目录：{}",
            backup_dir.display()
        ));
    }
    let latest_after = match latest_before {
        Some(latest) => Ok(latest),
        None => mcp_update::fetch_npm_latest_info(&package_name).await,
    };
    let mut status = build_package_status(entry, fresh_version, Some(fresh_dir), latest_after);
    status.backup_path = Some(backup_dir.to_string_lossy().to_string());
    Ok(status)
}

async fn update_pi_package_for_agent(
    source: &str,
    agent_dir: &Path,
    pi_cli: &Path,
    backup_root: &Path,
) -> Result<PiPackageStatus, String> {
    let settings_path = agent_dir.join("settings.json");
    let package_to_fetch = if settings_path.is_file() {
        pi_config::read_json5_value(&settings_path, "Pi settings")
            .ok()
            .and_then(|settings| {
                parse_settings_packages(&settings)
                    .into_iter()
                    .find(|entry| entry.source == source.trim())
            })
            .filter(|entry| entry.supported && !entry.pinned)
            .and_then(|entry| entry.name)
    } else {
        None
    };
    let latest_before = match package_to_fetch {
        Some(name) => mcp_update::fetch_npm_latest_info(&name).await.ok(),
        None => None,
    };
    update_pi_package_with_latest(source, agent_dir, pi_cli, backup_root, latest_before).await
}

async fn update_pi_package_locked(
    source: &str,
    agent_dir: &Path,
    pi_cli: &Path,
    backup_root: &Path,
) -> Result<PiPackageStatus, String> {
    let _guard = PI_PACKAGE_UPDATE_LOCK.lock().await;
    update_pi_package_for_agent(source, agent_dir, pi_cli, backup_root).await
}

#[tauri::command]
pub async fn get_pi_packages() -> Result<Vec<PiPackageStatus>, String> {
    let agent_dir =
        pi_config::get_pi_agent_dir().map_err(|err| format!("无法确定 Pi 配置目录：{err}"))?;
    get_pi_packages_for_agent(&agent_dir).await
}

#[tauri::command]
pub async fn update_pi_package(source: String) -> Result<PiPackageStatus, String> {
    let agent_dir =
        pi_config::get_pi_agent_dir().map_err(|err| format!("无法确定 Pi 配置目录：{err}"))?;
    let pi_cli = super::collab::find_pi_cli()
        .ok_or_else(|| "未找到 Pi CLI，无法执行扩展更新".to_string())?;
    let backup_root = get_app_config_dir().join("backups").join("pi-packages");
    update_pi_package_locked(&source, &agent_dir, &pi_cli, &backup_root).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_test_dir(label: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let count = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "aiswitch-pi-packages-{label}-{}-{}-{count}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn setup_agent_dir(label: &str, packages: Value) -> (PathBuf, PathBuf) {
        let root = temp_test_dir(label);
        let agent_dir = root.join("agent");
        let backup_root = root.join("backups").join("pi-packages");
        fs::create_dir_all(&agent_dir).unwrap();
        write_file(
            &agent_dir.join("settings.json"),
            &serde_json::to_string_pretty(&json!({ "packages": packages })).unwrap(),
        );
        (agent_dir, backup_root)
    }

    fn install_fake_package(agent_dir: &Path, name: &str, version: &str) {
        let npm_dir = agent_dir.join("npm");
        write_file(
            &npm_dir.join("package.json"),
            &serde_json::to_string_pretty(&json!({
                "name": "pi-packages-root",
                "private": true,
                "dependencies": { name: version }
            }))
            .unwrap(),
        );
        write_file(
            &npm_dir.join("package-lock.json"),
            &serde_json::to_string_pretty(&json!({
                "name": "pi-packages-root",
                "lockfileVersion": 3,
                "packages": {}
            }))
            .unwrap(),
        );
        let package_dir = package_install_dir(&npm_dir, name);
        write_file(
            &package_dir.join("package.json"),
            &serde_json::to_string_pretty(&json!({
                "name": name,
                "version": version
            }))
            .unwrap(),
        );
        write_file(
            &package_dir.join("index.js"),
            "module.exports = 'original';\n",
        );
    }

    fn write_mock_pi_cli(root: &Path) -> PathBuf {
        let path = root.join("mock-pi-cli.js");
        write_file(
            &path,
            r#"
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const agentDir = process.env.PI_CODING_AGENT_DIR;
const record = { args, cwd: process.cwd(), agentDir };
if (agentDir) {
  fs.writeFileSync(path.join(agentDir, 'mock-pi-log.json'), JSON.stringify(record));
  const npmDir = path.join(agentDir, 'npm');
  const pkgDir = path.join(npmDir, 'node_modules', 'mock-pkg');
  fs.writeFileSync(path.join(npmDir, 'package.json'), '{"changed":true}');
  fs.writeFileSync(path.join(npmDir, 'package-lock.json'), '{"changed":true}');
  fs.writeFileSync(path.join(pkgDir, 'package.json'), '{"changed":true}');
  if (fs.existsSync(path.join(agentDir, 'fail.flag'))) {
    console.error('mock pi update failed');
    process.exit(1);
  }
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: 'mock-pkg', version: '1.0.1' })
  );
  fs.writeFileSync(path.join(pkgDir, 'index.js'), 'module.exports = "updated";\n');
}
"#,
        );
        path
    }

    #[test]
    fn parse_settings_packages_supports_strings_objects_and_pinning() {
        let settings = json!({
            "packages": [
                "npm:pi-subagents",
                "npm:@narumitw/pi-plan-mode@0.68.0",
                { "source": "npm:@scope/object-pkg" },
                { "source": "npm:@scope/object-pkg" },
                "git:https://example.com/pkg.git",
                { "source": "local:./extensions/demo" },
                "npm:",
            ]
        });
        let parsed = parse_settings_packages(&settings);
        assert_eq!(parsed.len(), 6);
        assert_eq!(parsed[0].name.as_deref(), Some("pi-subagents"));
        assert!(parsed[0].supported);
        assert!(!parsed[0].pinned);
        assert_eq!(parsed[1].name.as_deref(), Some("@narumitw/pi-plan-mode"));
        assert!(parsed[1].pinned);
        assert_eq!(parsed[1].declared_range.as_deref(), Some("0.68.0"));
        assert_eq!(parsed[2].name.as_deref(), Some("@scope/object-pkg"));
        assert!(!parsed[2].pinned);
        assert!(!parsed[3].supported);
        assert!(parsed[3].error.as_deref().unwrap().contains("npm:"));
        assert!(!parsed[4].supported);
        assert!(!parsed[5].supported);
    }

    #[test]
    fn parse_settings_packages_handles_missing_or_invalid_packages() {
        assert!(parse_settings_packages(&json!({})).is_empty());
        assert!(parse_settings_packages(&json!({"packages": "npm:foo"})).is_empty());
        assert!(parse_settings_packages(&json!({"packages": [1, null, ""]})).is_empty());
    }

    #[test]
    fn read_installed_package_reads_scoped_and_detects_missing() {
        let root = temp_test_dir("installed");
        let npm_dir = root.join("npm");
        let package_dir = package_install_dir(&npm_dir, "@scope/demo");
        write_file(
            &package_dir.join("package.json"),
            r#"{"name":"@scope/demo","version":"1.2.3"}"#,
        );
        let (resolved_dir, version, error) = read_installed_package(&npm_dir, "@scope/demo");
        assert_eq!(resolved_dir, package_dir);
        assert_eq!(version.as_deref(), Some("1.2.3"));
        assert!(error.is_none());

        let (missing_dir, missing_version, missing_error) =
            read_installed_package(&npm_dir, "missing-pkg");
        assert_eq!(missing_dir, npm_dir.join("node_modules/missing-pkg"));
        assert!(missing_version.is_none());
        assert!(missing_error.is_none());
    }

    #[test]
    fn build_package_status_covers_all_detection_states() {
        let base = parse_package_source("npm:demo");
        let latest = NpmLatestInfo {
            version: "2.0.0".to_string(),
            engines_node: Some(">=20.0.0".to_string()),
        };
        let status = build_package_status(
            &base,
            Some("1.0.0".to_string()),
            Some(PathBuf::from("/npm/node_modules/demo")),
            Ok(latest.clone()),
        );
        assert_eq!(status.status, "update_available");
        assert!(status.update_available);
        assert_eq!(status.latest_version.as_deref(), Some("2.0.0"));
        assert_eq!(status.engines_node.as_deref(), Some(">=20.0.0"));

        let up_to_date =
            build_package_status(&base, Some("2.0.0".to_string()), None, Ok(latest.clone()));
        assert_eq!(up_to_date.status, "up_to_date");
        assert!(!up_to_date.update_available);

        let pinned_entry = parse_package_source("npm:demo@1.0.0");
        let pinned = build_package_status(
            &pinned_entry,
            Some("1.0.0".to_string()),
            None,
            Ok(latest.clone()),
        );
        assert_eq!(pinned.status, "pinned");
        assert!(pinned.pinned);
        assert!(!pinned.update_available);

        let not_installed = build_package_status(&base, None, None, Ok(latest));
        assert_eq!(not_installed.status, "not_installed");
        assert!(!not_installed.update_available);

        let unknown = build_package_status(
            &base,
            Some("1.0.0".to_string()),
            None,
            Err("registry unavailable".to_string()),
        );
        assert_eq!(unknown.status, "unknown");
        assert_eq!(unknown.error.as_deref(), Some("registry unavailable"));

        let unsupported_entry = parse_package_source("git:https://example.com/demo.git");
        let unsupported = build_package_status(
            &unsupported_entry,
            None,
            None,
            Err("unsupported".to_string()),
        );
        assert_eq!(unsupported.status, "unsupported");
        assert!(!unsupported.supported);
    }

    #[test]
    fn node_requirement_error_reports_incompatible_node() {
        let latest = NpmLatestInfo {
            version: "2.0.0".to_string(),
            engines_node: Some(">=22.19.0".to_string()),
        };
        let error = pi_package_node_error("demo", &latest, Some("20.1.0")).unwrap();
        assert!(error.contains("要求 Node"));
        assert!(pi_package_node_error("demo", &latest, Some("22.19.0")).is_none());
        assert!(pi_package_node_error("demo", &latest, None).is_none());
    }

    #[tokio::test]
    async fn update_rejects_missing_pinned_and_unsupported_sources() {
        let (agent_dir, backup_root) = setup_agent_dir(
            "validation",
            json!([
                "npm:mock-pkg",
                "npm:pinned-pkg@1.0.0",
                "git:https://example.com/demo.git"
            ]),
        );
        install_fake_package(&agent_dir, "pinned-pkg", "1.0.0");
        let cli = write_mock_pi_cli(&agent_dir);

        let missing = update_pi_package_with_latest(
            "npm:not-in-settings",
            &agent_dir,
            &cli,
            &backup_root,
            None,
        )
        .await
        .unwrap_err();
        assert!(missing.contains("不在当前 Pi settings.json"));

        let pinned = update_pi_package_with_latest(
            "npm:pinned-pkg@1.0.0",
            &agent_dir,
            &cli,
            &backup_root,
            None,
        )
        .await
        .unwrap_err();
        assert!(pinned.contains("固定版本"));

        let unsupported = update_pi_package_with_latest(
            "git:https://example.com/demo.git",
            &agent_dir,
            &cli,
            &backup_root,
            None,
        )
        .await
        .unwrap_err();
        assert!(unsupported.contains("npm:"));

        let not_installed =
            update_pi_package_with_latest("npm:mock-pkg", &agent_dir, &cli, &backup_root, None)
                .await
                .unwrap_err();
        assert!(not_installed.contains("尚未安装"));
        assert!(
            fs::read_dir(&backup_root).is_err()
                || fs::read_dir(&backup_root).unwrap().next().is_none()
        );
    }

    #[tokio::test]
    async fn update_runs_single_extension_command_and_backs_up_before_success() {
        let (agent_dir, backup_root) = setup_agent_dir("success", json!(["npm:mock-pkg"]));
        install_fake_package(&agent_dir, "mock-pkg", "1.0.0");
        let cli = write_mock_pi_cli(agent_dir.parent().unwrap());
        let log_path = agent_dir.join("mock-pi-log.json");
        let latest = NpmLatestInfo {
            version: "1.0.1".to_string(),
            engines_node: None,
        };

        let status = update_pi_package_with_latest(
            "npm:mock-pkg",
            &agent_dir,
            &cli,
            &backup_root,
            Some(latest),
        )
        .await
        .unwrap();
        assert_eq!(status.installed_version.as_deref(), Some("1.0.1"));
        assert_eq!(status.latest_version.as_deref(), Some("1.0.1"));
        assert_eq!(status.status, "up_to_date");
        assert!(!status.update_available);
        let backup_path = PathBuf::from(status.backup_path.as_deref().unwrap());
        assert!(backup_path.is_dir());
        assert!(backup_path.join("package.json").is_file());
        assert!(backup_path.join("package-lock.json").is_file());
        assert!(backup_path.join("metadata.json").is_file());
        assert!(backup_path.join("package/package.json").is_file());
        let metadata: Value =
            serde_json::from_str(&fs::read_to_string(backup_path.join("metadata.json")).unwrap())
                .unwrap();
        assert_eq!(metadata["installedVersion"], "1.0.0");
        assert_eq!(metadata["source"], "npm:mock-pkg");

        let log: Value = serde_json::from_str(&fs::read_to_string(&log_path).unwrap()).unwrap();
        assert_eq!(
            log["args"],
            json!(["update", "--extension", "npm:mock-pkg"])
        );
        let canonical_agent_dir = fs::canonicalize(&agent_dir).unwrap();
        assert_eq!(
            fs::canonicalize(log["cwd"].as_str().unwrap()).unwrap(),
            canonical_agent_dir
        );
        assert_eq!(
            fs::canonicalize(log["agentDir"].as_str().unwrap()).unwrap(),
            canonical_agent_dir
        );
        assert_eq!(
            fs::read_to_string(agent_dir.join("npm/node_modules/mock-pkg/index.js")).unwrap(),
            "module.exports = \"updated\";\n"
        );
    }

    #[tokio::test]
    async fn update_restores_backup_on_command_failure_and_includes_output() {
        let (agent_dir, backup_root) = setup_agent_dir("failure", json!(["npm:mock-pkg"]));
        install_fake_package(&agent_dir, "mock-pkg", "1.0.0");
        write_file(&agent_dir.join("fail.flag"), "1");
        let cli = write_mock_pi_cli(agent_dir.parent().unwrap());
        let original_manifest = fs::read_to_string(agent_dir.join("npm/package.json")).unwrap();
        let original_lock = fs::read_to_string(agent_dir.join("npm/package-lock.json")).unwrap();
        let original_package =
            fs::read_to_string(agent_dir.join("npm/node_modules/mock-pkg/package.json")).unwrap();
        let original_index =
            fs::read_to_string(agent_dir.join("npm/node_modules/mock-pkg/index.js")).unwrap();

        let error =
            update_pi_package_with_latest("npm:mock-pkg", &agent_dir, &cli, &backup_root, None)
                .await
                .unwrap_err();
        assert!(error.contains("退出码 1"));
        assert!(error.contains("mock pi update failed"));
        assert!(error.contains("已恢复更新前文件"));
        assert!(error.contains("备份目录"));
        assert_eq!(
            fs::read_to_string(agent_dir.join("npm/package.json")).unwrap(),
            original_manifest
        );
        assert_eq!(
            fs::read_to_string(agent_dir.join("npm/package-lock.json")).unwrap(),
            original_lock
        );
        assert_eq!(
            fs::read_to_string(agent_dir.join("npm/node_modules/mock-pkg/package.json")).unwrap(),
            original_package
        );
        assert_eq!(
            fs::read_to_string(agent_dir.join("npm/node_modules/mock-pkg/index.js")).unwrap(),
            original_index
        );
        let backup_entries: Vec<_> = fs::read_dir(&backup_root)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert_eq!(backup_entries.len(), 1);
        assert!(backup_entries[0].path().join("metadata.json").is_file());
    }

    #[tokio::test]
    async fn update_lock_serializes_concurrent_updates() {
        let guard = PI_PACKAGE_UPDATE_LOCK.lock().await;
        let (agent_dir, backup_root) = setup_agent_dir("lock", json!(["npm:mock-pkg"]));
        install_fake_package(&agent_dir, "mock-pkg", "1.0.0");
        let cli = write_mock_pi_cli(agent_dir.parent().unwrap());
        let handle = tokio::spawn(async move {
            let _guard = PI_PACKAGE_UPDATE_LOCK.lock().await;
            update_pi_package_with_latest("npm:mock-pkg", &agent_dir, &cli, &backup_root, None)
                .await
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!handle.is_finished());
        drop(guard);
        let result = handle.await.unwrap();
        assert!(result.is_ok());
    }

    #[test]
    fn node_program_resolves_pi_prefix_before_path_fallback() {
        let root = temp_test_dir("node-program");
        let prefix = root.join("node26");
        let pi_cli =
            prefix.join("lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
        write_file(&pi_cli, "console.log('pi')\n");
        let prefix_node = prefix.join("bin/node");
        write_file(&prefix_node, "#!/bin/sh\n");
        assert_eq!(
            resolve_node_program(&pi_cli, &[], "node"),
            Some(prefix_node.clone())
        );

        let path_dir = root.join("path-bin");
        let path_node = path_dir.join("node");
        write_file(&path_node, "#!/bin/sh\n");
        let other_cli = root.join("other/cli.js");
        write_file(&other_cli, "console.log('other')\n");
        assert_eq!(
            resolve_node_program(&other_cli, std::slice::from_ref(&path_dir), "node"),
            Some(path_node)
        );

        let sibling_dir = root.join("sibling-bin");
        write_file(&sibling_dir.join("pi"), "#!/bin/sh\n");
        write_file(&sibling_dir.join("node"), "#!/bin/sh\n");
        assert_eq!(
            resolve_node_program(&sibling_dir.join("pi"), &[], "node"),
            Some(sibling_dir.join("node"))
        );

        assert_eq!(resolve_node_program(&other_cli, &[], "node"), None);
    }
}
