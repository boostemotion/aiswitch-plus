use std::fs;
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
const DEFAULT_MANAGED_AGY_HOME: &str = r"D:\AI\agy";

#[cfg(target_os = "windows")]
fn source_agy_home_dir() -> PathBuf {
    crate::config::get_home_dir()
        .join("AppData")
        .join("Local")
        .join("agy")
}

#[cfg(target_os = "windows")]
pub fn managed_agy_home_dir() -> PathBuf {
    crate::settings::get_agy_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_MANAGED_AGY_HOME))
}

#[cfg(target_os = "windows")]
pub fn managed_agy_home_requires_migration() -> Result<bool, String> {
    let source = source_agy_home_dir();
    let target = managed_agy_home_dir();
    if junction::exists(&source).unwrap_or(false) {
        return Ok(!junction_matches(&source, &target)?);
    }
    if !source.exists() {
        return Ok(false);
    }
    if !source.is_dir() {
        return Err(format!(
            "agy install root is not a directory: {}",
            source.display()
        ));
    }
    Ok(!directory_is_empty(&source)? || !target.exists())
}

#[cfg(target_os = "windows")]
pub fn is_managed_agy_junction(path: &Path) -> Result<bool, String> {
    Ok(junction::exists(path).unwrap_or(false) && junction_matches(path, &managed_agy_home_dir())?)
}

#[cfg(target_os = "windows")]
pub fn prepare_managed_agy_home(
    target_override: Option<&Path>,
    allow_migration: bool,
) -> Result<PathBuf, String> {
    let source = source_agy_home_dir();
    let current_target = managed_agy_home_dir();
    let target = target_override
        .map(Path::to_path_buf)
        .unwrap_or_else(|| current_target.clone());
    validate_target(&source, &target)?;

    if junction::exists(&source).unwrap_or(false) {
        if junction_matches(&source, &target)? {
            crate::settings::set_agy_home_override_dir(&target)
                .map_err(|error| format!("Unable to save agy home setting: {error}"))?;
            return Ok(target);
        }
        ensure_agy_is_not_running()?;
        if !junction_matches(&source, &current_target)? {
            return Err(format!(
                "agy install root Junction points to an unexpected target: {}",
                source.display()
            ));
        }
        validate_distinct_targets(&current_target, &target)?;
        if !allow_migration {
            return Err("agy_managed_home:migration_confirmation_required".to_string());
        }
        copy_then_replace(&source, &current_target, &target)?;
    } else if !source.exists() {
        if !allow_migration && target.exists() && !directory_is_empty(&target)? {
            return Err("agy_managed_home:migration_confirmation_required".to_string());
        }
        fs::create_dir_all(&target)
            .map_err(|error| format!("Unable to create agy managed directory: {error}"))?;
        create_junction(&source, &target)?;
    } else {
        ensure_agy_is_not_running()?;
        if !allow_migration {
            return Err("agy_managed_home:migration_confirmation_required".to_string());
        }
        copy_then_replace(&source, &source, &target)?;
    }

    crate::settings::set_agy_home_override_dir(&target)
        .map_err(|error| format!("Unable to save agy home setting: {error}"))?;
    Ok(target)
}

#[cfg(target_os = "windows")]
fn copy_then_replace(source_entry: &Path, source_data: &Path, target: &Path) -> Result<(), String> {
    if target.exists() && !directory_is_empty(target)? {
        return Err(format!(
            "Selected agy directory already contains data: {}",
            target.display()
        ));
    }
    let parent = target
        .parent()
        .ok_or_else(|| format!("agy target has no parent: {}", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Unable to create agy target parent: {error}"))?;
    let stage_id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("Unable to create agy staging path: {error}"))?
        .as_nanos();
    let stage = parent.join(format!(
        ".agy.aiswitch-stage-{}-{stage_id}",
        std::process::id()
    ));
    if stage.exists() {
        return Err(format!(
            "agy migration staging directory already exists: {}",
            stage.display()
        ));
    }
    fs::create_dir(&stage)
        .map_err(|error| format!("Unable to create agy staging directory: {error}"))?;
    if let Err(error) = copy_directory(source_data, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    if target.exists() {
        fs::remove_dir(target)
            .map_err(|error| format!("Unable to remove empty agy target: {error}"))?;
    }
    fs::rename(&stage, target)
        .map_err(|error| format!("Unable to promote agy migration: {error}"))?;
    let source_was_junction = junction::exists(source_entry).unwrap_or(false);
    if source_was_junction {
        junction::delete(source_entry)
            .map_err(|error| format!("Unable to remove agy Junction: {error}"))?;
    }
    if source_entry.exists() {
        fs::remove_dir_all(source_entry)
            .map_err(|error| format!("Unable to remove agy source: {error}"))?;
    }
    create_junction(source_entry, target)?;
    if source_was_junction && source_data.exists() {
        if let Err(error) = fs::remove_dir_all(source_data) {
            log::warn!(
                "agy migration succeeded but the previous target could not be removed {}: {error}",
                source_data.display()
            );
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn create_junction(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = source.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Unable to create agy source parent: {error}"))?;
    }
    junction::create(target, source).map_err(|error| {
        format!(
            "Unable to create agy Junction {} -> {}: {error}",
            source.display(),
            target.display()
        )
    })?;
    if junction_matches(source, target)? {
        Ok(())
    } else {
        Err(format!(
            "agy Junction resolved unexpectedly: {}",
            source.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn junction_matches(source: &Path, target: &Path) -> Result<bool, String> {
    if !junction::exists(source).unwrap_or(false) || !target.is_dir() {
        return Ok(false);
    }
    let source = fs::canonicalize(source)
        .map_err(|error| format!("Unable to resolve agy Junction: {error}"))?;
    let target = fs::canonicalize(target)
        .map_err(|error| format!("Unable to resolve agy target: {error}"))?;
    Ok(source == target)
}

#[cfg(target_os = "windows")]
fn directory_is_empty(path: &Path) -> Result<bool, String> {
    if !path.exists() {
        return Ok(true);
    }
    fs::read_dir(path)
        .map_err(|error| format!("Unable to read agy directory {}: {error}", path.display()))
        .map(|mut entries| entries.next().is_none())
}

#[cfg(target_os = "windows")]
fn copy_directory(source: &Path, target: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Unable to read agy directory {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| format!("Unable to read agy entry: {error}"))?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|error| format!("Unable to inspect agy entry: {error}"))?;
        if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
            return Err(format!(
                "agy migration does not follow linked entries: {}",
                entry.path().display()
            ));
        }
        let destination = target.join(entry.file_name());
        if metadata.is_dir() {
            fs::create_dir(&destination)
                .map_err(|error| format!("Unable to create agy directory: {error}"))?;
            copy_directory(&entry.path(), &destination)?;
        } else if metadata.is_file() {
            fs::copy(entry.path(), destination)
                .map_err(|error| format!("Unable to copy agy file: {error}"))?;
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(target_os = "windows")]
fn ensure_agy_is_not_running() -> Result<(), String> {
    let mut cmd = std::process::Command::new("tasklist");
    cmd.args(["/FI", "IMAGENAME eq agy.exe", "/NH"]);
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = cmd
        .output()
        .map_err(|error| format!("Unable to inspect agy processes: {error}"))?;
    let entries = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    if entries.contains("agy.exe") {
        return Err("agy_managed_home:close_agy_before_migration".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_target(source: &Path, target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err(format!(
            "agy home must be an absolute path: {}",
            target.display()
        ));
    }
    if source == target || target.starts_with(source) {
        return Err(
            "agy home target must be outside the default installation directory".to_string(),
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_distinct_targets(current_target: &Path, target: &Path) -> Result<(), String> {
    if target.starts_with(current_target) || current_target.starts_with(target) {
        return Err("agy home target must not overlap the current managed directory".to_string());
    }
    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    fn test_root(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("aiswitch-agy-home-{name}-{}", std::process::id()))
    }

    fn cleanup(path: &Path) {
        if junction::exists(path).unwrap_or(false) {
            let _ = junction::delete(path);
        }
        let _ = fs::remove_dir_all(path);
    }

    #[test]
    fn migration_keeps_default_install_path_as_a_junction() {
        let source = test_root("initial-source");
        let target = test_root("initial-target");
        cleanup(&source);
        cleanup(&target);
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("bin.txt"), "agy").unwrap();

        copy_then_replace(&source, &source, &target).expect("migrate agy install root");

        assert!(junction::exists(&source).unwrap());
        assert!(junction_matches(&source, &target).unwrap());
        assert_eq!(fs::read_to_string(target.join("bin.txt")).unwrap(), "agy");

        cleanup(&source);
        cleanup(&target);
    }

    #[test]
    fn migration_can_move_an_existing_managed_install_root() {
        let source = test_root("managed-source");
        let current_target = test_root("managed-current");
        let next_target = test_root("managed-next");
        cleanup(&source);
        cleanup(&current_target);
        cleanup(&next_target);
        fs::create_dir_all(&current_target).unwrap();
        fs::write(current_target.join("agy.exe"), "agy").unwrap();
        create_junction(&source, &current_target).expect("create initial agy Junction");

        copy_then_replace(&source, &current_target, &next_target)
            .expect("move managed agy install root");

        assert!(junction_matches(&source, &next_target).unwrap());
        assert_eq!(
            fs::read_to_string(next_target.join("agy.exe")).unwrap(),
            "agy"
        );
        assert!(!current_target.exists());

        cleanup(&source);
        cleanup(&current_target);
        cleanup(&next_target);
    }
}
