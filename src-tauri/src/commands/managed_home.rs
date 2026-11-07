use std::path::PathBuf;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AdditionalHomeTool {
    Hermes,
    Pi,
    Mcode,
    Kimi,
    Dsh,
    Omp,
}

#[cfg(target_os = "windows")]
impl AdditionalHomeTool {
    fn sources(self) -> Result<Vec<PathBuf>, String> {
        match self {
            Self::Hermes => Ok(vec![
                crate::hermes_config::get_hermes_native_home_dir(),
                crate::hermes_config::get_hermes_desktop_dir(),
            ]),
            Self::Pi => crate::pi_config::get_pi_agent_dir()
                .map(|path| vec![path])
                .map_err(|error| error.to_string()),
            Self::Mcode => Ok(vec![crate::mcode_config::data_dir()]),
            Self::Kimi => Ok(vec![crate::kimi_config::data_dir()]),
            Self::Dsh => Ok(vec![crate::dsh_config::data_dir()]),
            Self::Omp => crate::omp_config::get_omp_data_dir()
                .map(|path| vec![path])
                .map_err(|error| error.to_string()),
        }
    }

    fn source(self) -> Result<PathBuf, String> {
        self.sources()?
            .into_iter()
            .next()
            .ok_or_else(|| "managed_home:no_source_path".to_string())
    }

    fn target(self) -> PathBuf {
        let settings = crate::settings::get_settings();
        let (saved, fallback) = match self {
            Self::Hermes => (settings.hermes_home_dir, r"D:\AI\hermes"),
            Self::Pi => (settings.pi_home_dir, r"D:\AI\pi"),
            Self::Mcode => (settings.mcode_home_dir, r"D:\AI\minimax"),
            Self::Kimi => (settings.kimi_home_dir, r"D:\AI\kimi"),
            Self::Dsh => (settings.dsh_home_dir, r"D:\AI\deepseek"),
            Self::Omp => (settings.omp_home_dir, r"D:\AI\omp"),
        };
        saved
            .as_deref()
            .map(crate::settings::resolve_override_path)
            .unwrap_or_else(|| PathBuf::from(fallback))
    }

    fn paths(self, target: PathBuf) -> Result<Vec<crate::managed_home::ManagedPath>, String> {
        let sources = self.sources()?;
        let suffixes = match self {
            Self::Hermes => vec!["home", "desktop"],
            _ => vec![""],
        };
        if sources.len() != suffixes.len() {
            return Err("managed_home:unexpected_source_count".to_string());
        }
        let current_root = self.target();
        sources
            .into_iter()
            .zip(suffixes)
            .map(|(source, suffix)| {
                if !source.is_absolute() {
                    return Err(format!(
                        "CLI data directory must be absolute: {}",
                        source.display()
                    ));
                }
                let current_target = if suffix.is_empty() {
                    current_root.clone()
                } else {
                    current_root.join(suffix)
                };
                let requested_target = if suffix.is_empty() {
                    target.clone()
                } else {
                    target.join(suffix)
                };
                Ok(crate::managed_home::ManagedPath {
                    source,
                    current_target,
                    requested_target,
                    preserve_internal_junctions: matches!(self, Self::Hermes),
                })
            })
            .collect()
    }

    fn save_target(self, target: &std::path::Path) -> Result<(), String> {
        let path = Some(target.to_string_lossy().into_owned());
        crate::settings::mutate_settings(|settings| match self {
            Self::Hermes => settings.hermes_home_dir = path,
            Self::Pi => settings.pi_home_dir = path,
            Self::Mcode => settings.mcode_home_dir = path,
            Self::Kimi => settings.kimi_home_dir = path,
            Self::Dsh => settings.dsh_home_dir = path,
            Self::Omp => settings.omp_home_dir = path,
        })
        .map_err(|error| error.to_string())
    }

    fn ensure_no_running_processes(self) -> Result<(), String> {
        if matches!(self, Self::Hermes) {
            ensure_hermes_is_not_running()
        } else {
            Ok(())
        }
    }
}

#[tauri::command]
pub fn get_additional_home_status(tool: AdditionalHomeTool) -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = tool.target();
        let paths = tool.paths(target.clone())?;
        Ok(ManagedHomeStatus {
            managed: crate::managed_home::is_managed(&paths)?,
            needs_migration: crate::managed_home::requires_migration(&paths)?,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&tool.sources()?)?,
            desktop_compatible: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = tool;
        Err("managed_home_unsupported_platform".into())
    }
}

#[tauri::command]
pub fn prepare_additional_home(
    tool: AdditionalHomeTool,
    target_dir: String,
    confirm_migration: bool,
) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("managed_home_invalid_target".into());
    }
    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        let previous_target = tool.target();
        prevent_data_only_relocation_of_program(tool, &target)?;
        let paths = tool.paths(target.clone())?;
        if confirm_migration && crate::managed_home::requires_migration(&paths)? {
            tool.ensure_no_running_processes()?;
        }
        crate::managed_home::prepare(&paths, confirm_migration)?;
        if matches!(tool, AdditionalHomeTool::Hermes)
            && !previous_target
                .to_string_lossy()
                .eq_ignore_ascii_case(&target.to_string_lossy())
        {
            // Hermes owns two leaf directories under one vendor root. managed_home
            // removes each old leaf after relocation; remove the now-empty root too.
            if let Err(error) = std::fs::remove_dir(&previous_target) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    log::debug!(
                        "Hermes old managed root was kept because it is not empty: {} ({error})",
                        previous_target.display()
                    );
                }
            }
        }
        tool.save_target(&target)?;
        Ok(target.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (tool, confirm_migration);
        Err("managed_home_unsupported_platform".into())
    }
}

#[cfg(target_os = "windows")]
fn prevent_data_only_relocation_of_program(
    tool: AdditionalHomeTool,
    target: &std::path::Path,
) -> Result<(), String> {
    let tool_name = match tool {
        AdditionalHomeTool::Mcode => Some("mcode"),
        AdditionalHomeTool::Kimi => Some("kimi"),
        _ => None,
    };
    if let Some(name) = tool_name {
        if search_paths_contain_nested_launcher(
            &tool.source()?,
            target,
            name,
            &super::misc::build_tool_search_paths(name),
        ) {
            return Err(format!("{name} 的程序入口位于当前数据目录内，单独迁移数据会导致入口失效；当前版本暂不能整体迁移此布局。"));
        }
    }
    let program = match tool {
        AdditionalHomeTool::Pi => {
            super::misc::program_locations::program_dir_for_display("pi").map(PathBuf::from)
        }
        AdditionalHomeTool::Dsh => {
            super::misc::program_locations::program_dir_for_display("dsh").map(PathBuf::from)
        }
        AdditionalHomeTool::Omp => dirs::data_local_dir()
            .map(|path| path.join("omp").join("omp.exe"))
            .filter(|path| path.is_file()),
        _ => None,
    };
    let Some(program) = program else {
        return Ok(());
    };
    if relocation_would_orphan(&tool.source()?, target, &program) {
        return Err("程序位于当前数据目录内，单独迁移数据会导致程序入口失效；当前版本暂不能整体迁移此布局。".into());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn ensure_hermes_is_not_running() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let script = r#"
$ErrorActionPreference = 'Stop'
$matches = @(Get-CimInstance Win32_Process | Where-Object {
    $_.ProcessId -ne $PID -and (
        $_.Name -ieq 'Hermes.exe' -or
        ($_.ExecutablePath -and $_.ExecutablePath -match '(?i)[\\/]AppData[\\/]Local[\\/]hermes[\\/]') -or
        ($_.CommandLine -and $_.CommandLine -match '(?i)hermes_cli(?:\.main|[\\/]main)')
    )
})
if ($matches.Count -gt 0) {
    $process = $matches[0]
    Write-Output ("{0}:{1}" -f $process.ProcessId, $process.Name)
    exit 2
}
"#;
    let output = Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|error| format!("无法检查 Hermes 进程: {error}"))?;
    if output.status.success() {
        return Ok(());
    }

    let detail = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if output.status.code() == Some(2) {
        let process = if detail.is_empty() {
            "Hermes".to_string()
        } else {
            detail
        };
        return Err(format!(
            "Hermes 正在运行（{process}）。请先退出 Hermes Desktop、CLI 和 gateway，再开始迁移。"
        ));
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(format!(
        "无法确认 Hermes 是否已退出，迁移已取消。{}",
        if stderr.is_empty() { detail } else { stderr }
    ))
}

#[cfg(target_os = "windows")]
fn search_paths_contain_nested_launcher(
    source: &std::path::Path,
    target: &std::path::Path,
    name: &str,
    search_paths: &[PathBuf],
) -> bool {
    search_paths.iter().any(|dir| {
        ["exe", "cmd", "ps1"].iter().any(|extension| {
            relocation_would_orphan(source, target, &dir.join(format!("{name}.{extension}")))
        })
    })
}

#[cfg(target_os = "windows")]
fn relocation_would_orphan(
    source: &std::path::Path,
    target: &std::path::Path,
    dependent: &std::path::Path,
) -> bool {
    let Ok(source) = std::fs::canonicalize(source) else {
        return false;
    };
    let Ok(dependent) = std::fs::canonicalize(dependent) else {
        return false;
    };
    let same_target = std::fs::canonicalize(target).is_ok_and(|value| value == source);
    dependent.starts_with(&source) && !same_target
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedHomeStatus {
    pub managed: bool,
    pub needs_migration: bool,
    pub target_dir: String,
    pub current_dirs: Vec<String>,
    /// The Microsoft Store Codex Desktop app is installed. Codex uses a
    /// conservative local-root migration layout when this is true.
    pub desktop_compatible: bool,
}

#[cfg(target_os = "windows")]
fn detect_current_dirs(paths: &[PathBuf]) -> Result<Vec<String>, String> {
    paths
        .iter()
        .filter_map(|path| match std::fs::metadata(path) {
            Ok(metadata) if metadata.is_dir() => Some(
                std::fs::canonicalize(path)
                    .map(|resolved| {
                        let text = resolved.to_string_lossy();
                        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
                            format!(r"\\{unc}")
                        } else {
                            text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
                        }
                    })
                    .map_err(|error| format!("Unable to resolve {}: {error}", path.display())),
            ),
            Ok(_) => Some(Err(format!(
                "CLI data path is not a directory: {}",
                path.display()
            ))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => Some(Err(format!(
                "Unable to inspect {}: {error}",
                path.display()
            ))),
        })
        .collect()
}

#[tauri::command]
pub fn get_claude_home_status() -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::claude_home::managed_claude_home_dir();
        let paths = crate::claude_home::managed_claude_paths(target.clone());
        Ok(ManagedHomeStatus {
            managed: crate::managed_home::is_managed(&paths)?,
            needs_migration: crate::managed_home::requires_migration(&paths)?,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&[crate::config::get_claude_config_dir()])?,
            desktop_compatible: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    Ok(ManagedHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
        current_dirs: Vec::new(),
        desktop_compatible: false,
    })
}

#[tauri::command]
pub fn prepare_claude_home(target_dir: String, confirm_migration: bool) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("claude_home_invalid_target".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let target = PathBuf::from(target_dir);
        let paths = crate::claude_home::managed_claude_paths(target.clone());
        if crate::managed_home::requires_migration(&paths)? {
            crate::claude_home::ensure_claude_is_not_running()?;
        }
        crate::managed_home::prepare(&paths, confirm_migration)?;
        crate::settings::set_claude_home_override_dir(&target)
            .map_err(|error| format!("Unable to save Claude home setting: {error}"))?;
        Ok(target.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("claude_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub fn get_codex_home_status() -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::codex_home::managed_codex_home_dir();
        let status = crate::codex_home::codex_home_status()?;
        Ok(ManagedHomeStatus {
            managed: status.managed,
            needs_migration: status.needs_migration,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&[crate::codex_config::get_codex_config_dir()])?,
            desktop_compatible: status.desktop_compatible,
        })
    }
    #[cfg(not(target_os = "windows"))]
    Ok(ManagedHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
        current_dirs: Vec::new(),
        desktop_compatible: false,
    })
}

#[tauri::command]
pub fn prepare_codex_home(target_dir: String, confirm_migration: bool) -> Result<String, String> {
    if target_dir.contains(['\r', '\n', '\0']) {
        return Err("codex_home_invalid_target".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        crate::codex_home::prepare_managed_codex_home(
            Some(&PathBuf::from(target_dir)),
            confirm_migration,
        )
        .map(|path| path.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("codex_home_unsupported_platform".to_string())
    }
}

#[tauri::command]
pub fn get_agy_home_status() -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::agy_home::managed_agy_home_dir();
        let needs_migration = crate::agy_home::managed_agy_home_requires_migration()?;
        let source = crate::config::get_home_dir()
            .join("AppData")
            .join("Local")
            .join("agy");
        let managed = !needs_migration && crate::agy_home::is_managed_agy_junction(&source)?;
        Ok(ManagedHomeStatus {
            managed,
            needs_migration,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&[source])?,
            desktop_compatible: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    Ok(ManagedHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
        current_dirs: Vec::new(),
        desktop_compatible: false,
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
        let data_link = crate::config::get_home_dir()
            .join(".gemini")
            .join("antigravity-cli");
        let current = crate::agy_home::managed_agy_home_dir();
        if relocation_would_orphan(&current, &target, &data_link) {
            return Err("Antigravity 会话数据位于当前程序目录内，单独迁移程序会导致数据入口失效；当前版本暂不能整体迁移此布局。".into());
        }
        crate::agy_home::prepare_managed_agy_home(Some(&target), confirm_migration)
            .map(|path| path.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("agy_home_unsupported_platform".to_string())
    }
}

#[cfg(target_os = "windows")]
fn managed_grok_paths(target: PathBuf) -> Vec<crate::managed_home::ManagedPath> {
    let current_target = crate::settings::get_grok_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(r"D:\AI\grok"));
    vec![crate::managed_home::ManagedPath {
        source: crate::config::get_home_dir().join(".grok"),
        current_target,
        requested_target: target,
        preserve_internal_junctions: false,
    }]
}

#[tauri::command]
pub fn get_grok_home_status() -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::settings::get_grok_home_override_dir()
            .unwrap_or_else(|| PathBuf::from(r"D:\AI\grok"));
        let paths = managed_grok_paths(target.clone());
        Ok(ManagedHomeStatus {
            managed: crate::managed_home::is_managed(&paths)?,
            needs_migration: crate::managed_home::requires_migration(&paths)?,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&[crate::grok_config::get_grok_config_dir()])?,
            desktop_compatible: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    Ok(ManagedHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
        current_dirs: Vec::new(),
        desktop_compatible: false,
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
        crate::managed_home::prepare(&managed_grok_paths(target.clone()), confirm_migration)?;
        crate::settings::set_grok_home_override_dir(&target)
            .map_err(|error| format!("Unable to save Grok home setting: {error}"))?;
        Ok(target.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("grok_home_unsupported_platform".to_string())
    }
}

#[cfg(target_os = "windows")]
fn managed_opencode_paths(target: PathBuf) -> Vec<crate::managed_home::ManagedPath> {
    let current_target = crate::settings::get_opencode_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(r"D:\AI\opencode"));
    let home = crate::config::get_home_dir();
    vec![
        crate::managed_home::ManagedPath {
            source: home.join(".config").join("opencode"),
            current_target: current_target.join("config"),
            requested_target: target.join("config"),
            preserve_internal_junctions: false,
        },
        crate::managed_home::ManagedPath {
            source: home.join(".local").join("share").join("opencode"),
            current_target: current_target.join("data"),
            requested_target: target.join("data"),
            preserve_internal_junctions: false,
        },
    ]
}

#[tauri::command]
pub fn get_opencode_home_status() -> Result<ManagedHomeStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let target = crate::settings::get_opencode_home_override_dir()
            .unwrap_or_else(|| PathBuf::from(r"D:\AI\opencode"));
        let paths = managed_opencode_paths(target.clone());
        Ok(ManagedHomeStatus {
            managed: crate::managed_home::is_managed(&paths)?,
            needs_migration: crate::managed_home::requires_migration(&paths)?,
            target_dir: target.display().to_string(),
            current_dirs: detect_current_dirs(&[
                crate::opencode_config::get_opencode_dir(),
                crate::opencode_config::get_opencode_db_path()
                    .parent()
                    .ok_or("OpenCode database path has no parent")?
                    .to_path_buf(),
            ])?,
            desktop_compatible: false,
        })
    }
    #[cfg(not(target_os = "windows"))]
    Ok(ManagedHomeStatus {
        managed: false,
        needs_migration: false,
        target_dir: String::new(),
        current_dirs: Vec::new(),
        desktop_compatible: false,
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
        let current = crate::settings::get_opencode_home_override_dir()
            .unwrap_or_else(|| PathBuf::from(r"D:\AI\opencode"));
        if let Some(program) = super::misc::program_locations::program_dir_for_display("opencode") {
            if relocation_would_orphan(&current, &target, std::path::Path::new(&program)) {
                return Err("OpenCode 程序位于当前工具目录内，单独迁移数据会将程序留在旧目录；当前版本暂不能整体迁移此布局。".into());
            }
        }
        crate::managed_home::prepare(&managed_opencode_paths(target.clone()), confirm_migration)?;
        crate::settings::set_opencode_home_override_dir(&target)
            .map_err(|error| format!("Unable to save OpenCode home setting: {error}"))?;
        Ok(target.display().to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = confirm_migration;
        Err("opencode_home_unsupported_platform".to_string())
    }
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::{env, ffi::OsString, fs};

    #[test]
    fn additional_installers_cannot_be_orphaned_by_data_relocation() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("data");
        let bin = source.join("bin");
        fs::create_dir_all(&bin).unwrap();
        for name in ["mcode", "kimi"] {
            fs::write(bin.join(format!("{name}.exe")), "program").unwrap();
            assert!(search_paths_contain_nested_launcher(
                &source,
                &root.path().join("other"),
                name,
                std::slice::from_ref(&bin),
            ));
            assert!(!search_paths_contain_nested_launcher(
                &source,
                &source,
                name,
                std::slice::from_ref(&bin),
            ));
        }
    }

    #[test]
    fn relocation_rejects_a_nested_live_program_but_allows_the_same_location() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("data");
        let program = source.join("program");
        fs::create_dir_all(&program).unwrap();
        assert!(relocation_would_orphan(
            &source,
            &root.path().join("other"),
            &program
        ));
        assert!(!relocation_would_orphan(&source, &source, &program));
        assert!(!relocation_would_orphan(
            &source,
            &root.path().join("other"),
            &root.path().join("missing")
        ));
    }

    #[test]
    fn detected_directories_exclude_missing_paths_and_resolve_junctions() {
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("missing");
        assert!(detect_current_dirs(&[missing]).unwrap().is_empty());
        let source = root.path().join("native");
        let target = root.path().join("actual-data");
        fs::create_dir(&target).unwrap();
        junction::create(&target, &source).unwrap();
        assert_eq!(
            detect_current_dirs(&[source]).unwrap(),
            vec![target.display().to_string()]
        );
    }

    struct IsolatedHome {
        _root: tempfile::TempDir,
        previous: Vec<(&'static str, Option<OsString>)>,
    }

    impl IsolatedHome {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let keys = [
                "CC_SWITCH_TEST_HOME",
                "PI_CODING_AGENT_DIR",
                "MINIMAX_DATA_DIR",
                "MAVIS_DATA_DIR",
                "KIMI_CODE_HOME",
                "DSH_HOME",
                "PI_CONFIG_DIR",
                "HERMES_HOME",
                "APPDATA",
            ];
            let previous = keys.iter().map(|&key| (key, env::var_os(key))).collect();
            for key in keys {
                env::remove_var(key);
            }
            env::set_var("CC_SWITCH_TEST_HOME", root.path());
            env::set_var(
                "HERMES_HOME",
                root.path().join("AppData").join("Local").join("hermes"),
            );
            env::set_var("APPDATA", root.path().join("AppData").join("Roaming"));
            crate::settings::reload_settings().unwrap();
            Self {
                _root: root,
                previous,
            }
        }
    }

    impl Drop for IsolatedHome {
        fn drop(&mut self) {
            for (key, value) in &self.previous {
                match value {
                    Some(value) => env::set_var(key, value),
                    None => env::remove_var(key),
                }
            }
            crate::settings::reload_settings().unwrap();
        }
    }

    #[test]
    #[serial_test::serial]
    fn hermes_migrates_local_home_and_desktop_as_one_vendor_root() {
        let _home = IsolatedHome::new();
        let home = crate::config::get_home_dir();
        let local = home.join("AppData").join("Local").join("hermes");
        let desktop = home.join("AppData").join("Roaming").join("Hermes");
        fs::create_dir_all(local.join("sessions")).unwrap();
        fs::create_dir_all(local.join("hermes-agent").join("apps").join("desktop")).unwrap();
        fs::create_dir_all(local.join("hermes-agent").join("node_modules")).unwrap();
        fs::create_dir_all(desktop.join("Partitions")).unwrap();
        fs::write(local.join("hermes-agent.runtime"), "program").unwrap();
        fs::write(
            local
                .join("hermes-agent")
                .join("apps")
                .join("desktop")
                .join("package.json"),
            "{\"name\":\"hermes-desktop\"}",
        )
        .unwrap();
        fs::write(local.join("sessions/history.jsonl"), "session").unwrap();
        fs::write(desktop.join("Preferences"), "desktop").unwrap();
        junction::create(
            local.join("hermes-agent").join("apps").join("desktop"),
            local
                .join("hermes-agent")
                .join("node_modules")
                .join("hermes"),
        )
        .unwrap();

        let status = get_additional_home_status(AdditionalHomeTool::Hermes).unwrap();
        assert!(!status.managed);
        assert_eq!(
            status.current_dirs,
            detect_current_dirs(&[local.clone(), desktop.clone()]).unwrap()
        );

        let target_root = home.join("managed").join("hermes");
        assert!(prepare_additional_home(
            AdditionalHomeTool::Hermes,
            target_root.display().to_string(),
            false,
        )
        .is_err());
        assert!(!junction::exists(&local).unwrap_or(false));
        assert!(!junction::exists(&desktop).unwrap_or(false));

        prepare_additional_home(
            AdditionalHomeTool::Hermes,
            target_root.display().to_string(),
            true,
        )
        .unwrap();

        let local_target = target_root.join("home");
        let desktop_target = target_root.join("desktop");
        assert_eq!(
            fs::canonicalize(&local).unwrap(),
            fs::canonicalize(&local_target).unwrap()
        );
        assert_eq!(
            fs::canonicalize(&desktop).unwrap(),
            fs::canonicalize(&desktop_target).unwrap()
        );
        assert_eq!(
            fs::read_to_string(local.join("hermes-agent.runtime")).unwrap(),
            "program"
        );
        assert_eq!(
            fs::read_to_string(desktop.join("Preferences")).unwrap(),
            "desktop"
        );
        assert_eq!(
            fs::read_to_string(
                local
                    .join("hermes-agent")
                    .join("node_modules")
                    .join("hermes")
                    .join("package.json")
            )
            .unwrap(),
            "{\"name\":\"hermes-desktop\"}"
        );
        assert_eq!(
            get_additional_home_status(AdditionalHomeTool::Hermes)
                .unwrap()
                .current_dirs,
            detect_current_dirs(&[local.clone(), desktop.clone()]).unwrap()
        );

        crate::settings::reload_settings().unwrap();
        assert_eq!(AdditionalHomeTool::Hermes.target(), target_root);
        let next_root = home.join("managed").join("hermes-relocated");
        prepare_additional_home(
            AdditionalHomeTool::Hermes,
            next_root.display().to_string(),
            true,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(local.join("sessions/history.jsonl")).unwrap(),
            "session"
        );
        assert_eq!(
            fs::read_to_string(desktop.join("Preferences")).unwrap(),
            "desktop"
        );
        assert_eq!(
            fs::read_to_string(
                local
                    .join("hermes-agent")
                    .join("node_modules")
                    .join("hermes")
                    .join("package.json")
            )
            .unwrap(),
            "{\"name\":\"hermes-desktop\"}"
        );
        assert!(!target_root.exists());
        assert!(
            get_additional_home_status(AdditionalHomeTool::Hermes)
                .unwrap()
                .managed
        );
    }

    #[test]
    #[serial_test::serial]
    fn additional_tools_keep_data_and_junctions_across_migration_and_relocation() {
        let _home = IsolatedHome::new();
        let home = crate::config::get_home_dir();
        for (tool, relative) in [
            (AdditionalHomeTool::Pi, ".pi/agent"),
            (AdditionalHomeTool::Mcode, ".minimax"),
            (AdditionalHomeTool::Kimi, ".kimi-code"),
            (AdditionalHomeTool::Dsh, ".dsh"),
            (AdditionalHomeTool::Omp, ".omp/agent"),
        ] {
            let source = tool.source().unwrap();
            assert_eq!(source, home.join(relative));
            assert!(get_additional_home_status(tool)
                .unwrap()
                .current_dirs
                .is_empty());
            fs::create_dir_all(source.join("sessions")).unwrap();
            fs::write(source.join("config"), "native configuration").unwrap();
            fs::write(source.join("sessions/history"), "session history").unwrap();
            let target = home.join("managed").join(relative.replace('/', "-"));
            assert!(!get_additional_home_status(tool).unwrap().managed);
            assert_eq!(
                get_additional_home_status(tool).unwrap().current_dirs,
                vec![source.display().to_string()]
            );
            assert!(prepare_additional_home(tool, target.display().to_string(), false).is_err());
            assert!(!junction::exists(&source).unwrap_or(false));
            prepare_additional_home(tool, target.display().to_string(), true).unwrap();
            assert!(junction::exists(&source).unwrap());
            assert_eq!(
                fs::canonicalize(&source).unwrap(),
                fs::canonicalize(&target).unwrap()
            );
            assert!(get_additional_home_status(tool).unwrap().managed);
            assert_eq!(
                get_additional_home_status(tool).unwrap().current_dirs,
                vec![target.display().to_string()]
            );
            fs::write(source.join("sessions/new"), "written through original path").unwrap();
            crate::settings::reload_settings().unwrap();
            assert_eq!(tool.target(), target);
            let next = target.with_extension("relocated");
            prepare_additional_home(tool, next.display().to_string(), true).unwrap();
            assert_eq!(
                fs::read_to_string(source.join("config")).unwrap(),
                "native configuration"
            );
            assert_eq!(
                fs::read_to_string(next.join("sessions/history")).unwrap(),
                "session history"
            );
            assert_eq!(
                fs::read_to_string(next.join("sessions/new")).unwrap(),
                "written through original path"
            );
            assert!(!target.exists());
            assert!(get_additional_home_status(tool).unwrap().managed);
            assert_eq!(
                get_additional_home_status(tool).unwrap().current_dirs,
                vec![next.display().to_string()]
            );
        }
    }

    #[test]
    #[serial_test::serial]
    fn additional_tools_migrate_the_native_environment_override() {
        let _home = IsolatedHome::new();
        let home = crate::config::get_home_dir();
        for (tool, key) in [
            (AdditionalHomeTool::Pi, "PI_CODING_AGENT_DIR"),
            (AdditionalHomeTool::Mcode, "MINIMAX_DATA_DIR"),
            (AdditionalHomeTool::Mcode, "MAVIS_DATA_DIR"),
            (AdditionalHomeTool::Kimi, "KIMI_CODE_HOME"),
            (AdditionalHomeTool::Dsh, "DSH_HOME"),
        ] {
            let source = home.join(key);
            env::set_var(key, &source);
            assert_eq!(tool.source().unwrap(), source);
            fs::create_dir_all(&source).unwrap();
            fs::write(source.join("credentials"), "isolated test credential").unwrap();
            let target = source.with_extension("managed");
            prepare_additional_home(tool, target.display().to_string(), true).unwrap();
            assert!(junction::exists(&source).unwrap());
            assert_eq!(
                fs::read_to_string(target.join("credentials")).unwrap(),
                "isolated test credential"
            );
            env::remove_var(key);
        }
    }
}
