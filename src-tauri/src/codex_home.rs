use std::fs;
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
const DEFAULT_MANAGED_CODEX_HOME: &str = r"D:\AI\codex\home";

#[cfg(target_os = "windows")]
pub fn managed_codex_home_dir() -> PathBuf {
    crate::settings::get_codex_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_MANAGED_CODEX_HOME))
}

#[cfg(target_os = "windows")]
fn source_codex_home_dir() -> PathBuf {
    crate::config::get_home_dir().join(".codex")
}

/// Returns whether the default shared Codex home contains data that needs an
/// explicitly confirmed migration. This deliberately operates on `~/.codex`,
/// rather than AIswitch+'s optional Codex config override: the desktop App and
/// CLI both use the default directory and must remain on one shared root.
#[cfg(target_os = "windows")]
pub fn managed_codex_home_requires_migration() -> Result<bool, String> {
    requires_migration_at(&source_codex_home_dir(), &managed_codex_home_dir())
}

#[cfg(target_os = "windows")]
pub fn is_managed_codex_junction(path: &Path) -> Result<bool, String> {
    if !junction::exists(path).unwrap_or(false) {
        return Ok(false);
    }
    junction_matches(path, &managed_codex_home_dir())
}

/// Move the shared Codex home to a user-selected location and retain the
/// original path as a Junction. The Codex desktop App must be closed because it
/// owns SQLite files under this directory while it is running.
#[cfg(target_os = "windows")]
pub fn prepare_managed_codex_home(
    target_override: Option<&Path>,
    allow_migration: bool,
) -> Result<PathBuf, String> {
    let source = source_codex_home_dir();
    let current_target = managed_codex_home_dir();
    let target = target_override
        .map(Path::to_path_buf)
        .unwrap_or_else(|| current_target.clone());
    validate_target(&source, &target)?;

    if junction::exists(&source).unwrap_or(false) && junction_matches(&source, &target)? {
        save_target(&target)?;
        return Ok(target);
    }

    ensure_codex_is_not_running()?;

    if junction::exists(&source).unwrap_or(false) {
        if !junction_matches(&source, &current_target)? {
            return Err(format!(
                "Codex home Junction points to an unexpected target: {}",
                source.display()
            ));
        }
        relocate_existing_home(&source, &current_target, &target, allow_migration)?;
    } else {
        prepare_default_home(&source, &target, allow_migration)?;
    }

    save_target(&target)?;
    Ok(target)
}

#[cfg(target_os = "windows")]
fn save_target(target: &Path) -> Result<(), String> {
    crate::settings::set_codex_home_override_dir(target)
        .map_err(|error| format!("Unable to save Codex home setting: {error}"))
}

#[cfg(target_os = "windows")]
fn requires_migration_at(source: &Path, target: &Path) -> Result<bool, String> {
    let target_metadata = metadata_or_missing(target)?;
    if let Some(metadata) = target_metadata.as_ref() {
        if is_reparse_point(metadata) || !metadata.is_dir() {
            return Err(format!(
                "Managed Codex home is not a normal directory: {}",
                target.display()
            ));
        }
    }

    let Some(source_metadata) = metadata_or_missing(source)? else {
        return Ok(false);
    };
    if junction::exists(source).unwrap_or(false) {
        if junction_matches(source, target)? {
            return Ok(false);
        }
        return Err(format!(
            "Codex home Junction points to an unexpected target: {}",
            source.display()
        ));
    }
    if is_reparse_point(&source_metadata) || !source_metadata.is_dir() {
        return Err(format!(
            "Codex home is not a normal directory: {}",
            source.display()
        ));
    }

    if directory_is_empty(source)? {
        return Ok(false);
    }
    if target_metadata.is_none() || directory_is_empty(target)? {
        Ok(true)
    } else {
        Err(format!(
            "Both the default Codex home and managed Codex home contain data: {} and {}",
            source.display(),
            target.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn prepare_default_home(source: &Path, target: &Path, allow_migration: bool) -> Result<(), String> {
    let requires_migration = requires_migration_at(source, target)?;
    if requires_migration {
        if !allow_migration {
            return Err("codex_managed_home:migration_confirmation_required".to_string());
        }
        return migrate_default_home(source, target);
    }

    if let Some(metadata) = metadata_or_missing(source)? {
        if is_reparse_point(&metadata) || !metadata.is_dir() {
            return Err(format!(
                "Codex home is not a normal directory: {}",
                source.display()
            ));
        }
        if !directory_is_empty(source)? {
            return Err(format!(
                "Codex home contains data and requires confirmation: {}",
                source.display()
            ));
        }
        fs::remove_dir(source).map_err(|error| {
            format!(
                "Unable to remove empty Codex home {}: {error}",
                source.display()
            )
        })?;
    }
    fs::create_dir_all(target).map_err(|error| {
        format!(
            "Unable to create managed Codex home {}: {error}",
            target.display()
        )
    })?;
    create_and_verify_junction(source, target)
}

#[cfg(target_os = "windows")]
fn relocate_existing_home(
    source: &Path,
    current_target: &Path,
    target: &Path,
    allow_migration: bool,
) -> Result<(), String> {
    if !allow_migration {
        return Err("codex_managed_home:migration_confirmation_required".to_string());
    }
    if junction_matches(source, target)? {
        return Ok(());
    }
    if !junction_matches(source, current_target)? {
        return Err(format!(
            "Codex home Junction points to an unexpected target: {}",
            source.display()
        ));
    }
    validate_relocation_target(current_target, target)?;
    if target.exists() && !directory_is_empty(target)? {
        return Err(format!(
            "Selected Codex home already contains data: {}",
            target.display()
        ));
    }

    let old_data = fs::canonicalize(source).map_err(|error| {
        format!(
            "Unable to resolve current Codex home {}: {error}",
            source.display()
        )
    })?;
    let stage = create_stage_dir(target, ".codex.aiswitch-stage")?;
    if let Err(error) = copy_directory_tree(&old_data, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    if target.exists() {
        fs::remove_dir(target).map_err(|error| {
            format!(
                "Unable to remove empty selected Codex home {}: {error}",
                target.display()
            )
        })?;
    }
    fs::rename(&stage, target)
        .map_err(|error| format!("Unable to promote Codex migration staging directory: {error}"))?;

    remove_junction(source)?;
    if let Err(error) = create_and_verify_junction(source, target) {
        let _ = junction::create(&old_data, source);
        return Err(error);
    }
    if let Err(error) = fs::remove_dir_all(&old_data) {
        log::warn!(
            "Codex home was moved but the old directory could not be removed {}: {error}",
            old_data.display()
        );
    }
    Ok(())
}

/// A staging directory is created beneath the selected target's parent before
/// copying. Allowing the selected target to be inside or contain the current
/// managed home would place that staging directory inside the source tree and
/// recurse while copying it. Reject both directions before creating any
/// filesystem entry.
#[cfg(target_os = "windows")]
fn validate_relocation_target(current_target: &Path, target: &Path) -> Result<(), String> {
    if crate::config::path_is_within(current_target, target)
        || crate::config::path_is_within(target, current_target)
    {
        return Err(
            "Codex home target must not be inside or contain the current managed home".to_string(),
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn migrate_default_home(source: &Path, target: &Path) -> Result<(), String> {
    let stage = create_stage_dir(target, ".codex.aiswitch-stage")?;
    if let Err(error) = copy_directory_tree(source, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    if target.exists() {
        fs::remove_dir(target).map_err(|error| {
            format!(
                "Unable to remove empty managed Codex home {}: {error}",
                target.display()
            )
        })?;
    }
    fs::rename(&stage, target)
        .map_err(|error| format!("Unable to promote Codex migration staging directory: {error}"))?;

    let parent = source
        .parent()
        .ok_or_else(|| format!("Codex home has no parent: {}", source.display()))?;
    let backup = unique_sibling_path(parent, ".codex.aiswitch-backup")?;
    if let Err(error) = fs::rename(source, &backup) {
        let _ = fs::remove_dir_all(target);
        return Err(format!(
            "Unable to preserve original Codex home as backup: {error}"
        ));
    }
    if let Err(error) = create_and_verify_junction(source, target) {
        let _ = fs::remove_dir(source);
        let _ = fs::rename(&backup, source);
        return Err(error);
    }
    if let Err(error) = fs::remove_dir_all(&backup) {
        log::warn!(
            "Codex migration succeeded but the original backup could not be removed {}: {error}",
            backup.display()
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn ensure_codex_is_not_running() -> Result<(), String> {
    let output = std::process::Command::new("tasklist")
        .args(["/FI", "IMAGENAME eq codex.exe", "/NH"])
        .output()
        .map_err(|error| format!("Unable to inspect Codex processes: {error}"))?;
    let entries = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    if entries.contains("codex.exe") {
        return Err("codex_managed_home:close_codex_before_migration".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_target(source: &Path, target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err(format!(
            "Codex home must be an absolute path: {}",
            target.display()
        ));
    }
    if paths_equal(source, target) || target.starts_with(source) {
        return Err("Codex home target must be outside the default user home".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn metadata_or_missing(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Unable to inspect {}: {error}", path.display())),
    }
}

#[cfg(target_os = "windows")]
fn directory_is_empty(path: &Path) -> Result<bool, String> {
    fs::read_dir(path)
        .map_err(|error| format!("Unable to read directory {}: {error}", path.display()))
        .map(|mut entries| entries.next().is_none())
}

#[cfg(target_os = "windows")]
fn create_stage_dir(target: &Path, prefix: &str) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Managed Codex home has no parent: {}", target.display()))?;
    fs::create_dir_all(parent).map_err(|error| {
        format!(
            "Unable to create managed Codex parent {}: {error}",
            parent.display()
        )
    })?;
    let stage = unique_sibling_path(parent, prefix)?;
    fs::create_dir(&stage).map_err(|error| {
        format!(
            "Unable to create Codex migration staging directory {}: {error}",
            stage.display()
        )
    })?;
    Ok(stage)
}

#[cfg(target_os = "windows")]
fn unique_sibling_path(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    let seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("Unable to create a unique Codex migration path: {error}"))?
        .as_nanos();
    for attempt in 0..100_u32 {
        let candidate = parent.join(format!("{prefix}-{seed}-{}-{attempt}", std::process::id()));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Unable to allocate a unique path under {}",
        parent.display()
    ))
}

#[cfg(target_os = "windows")]
fn copy_directory_tree(source: &Path, destination: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Unable to read Codex home {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| format!("Unable to read Codex home entry: {error}"))?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&source_path).map_err(|error| {
            format!(
                "Unable to inspect Codex home entry {}: {error}",
                source_path.display()
            )
        })?;
        if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
            return Err(format!(
                "Codex migration does not follow linked entries: {}",
                source_path.display()
            ));
        }
        if metadata.is_dir() {
            fs::create_dir(&destination_path).map_err(|error| {
                format!(
                    "Unable to create Codex migration directory {}: {error}",
                    destination_path.display()
                )
            })?;
            copy_directory_tree(&source_path, &destination_path)?;
        } else if metadata.is_file() {
            fs::copy(&source_path, &destination_path).map_err(|error| {
                format!(
                    "Unable to copy Codex home file {}: {error}",
                    source_path.display()
                )
            })?;
        } else {
            return Err(format!(
                "Codex migration encountered unsupported entry: {}",
                source_path.display()
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn remove_junction(path: &Path) -> Result<(), String> {
    junction::delete(path).map_err(|error| {
        format!(
            "Unable to remove Codex home Junction {}: {error}",
            path.display()
        )
    })?;
    if path.exists() {
        if !fs::symlink_metadata(path)
            .map_err(|error| {
                format!(
                    "Unable to inspect removed Codex Junction {}: {error}",
                    path.display()
                )
            })?
            .is_dir()
            || !directory_is_empty(path)?
        {
            return Err(format!(
                "Codex home Junction left an unexpected entry behind: {}",
                path.display()
            ));
        }
        fs::remove_dir(path).map_err(|error| {
            format!(
                "Unable to remove empty Codex Junction directory {}: {error}",
                path.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn create_and_verify_junction(source: &Path, target: &Path) -> Result<(), String> {
    junction::create(target, source).map_err(|error| {
        format!(
            "Unable to create Codex home Junction {} -> {}: {error}",
            source.display(),
            target.display()
        )
    })?;
    if junction_matches(source, target)? {
        Ok(())
    } else {
        Err(format!(
            "Codex home Junction resolved to an unexpected target: {}",
            source.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn junction_matches(source: &Path, target: &Path) -> Result<bool, String> {
    if !target.is_dir() {
        return Ok(false);
    }
    let source_target = fs::canonicalize(source).map_err(|error| {
        format!(
            "Unable to resolve Codex home Junction {}: {error}",
            source.display()
        )
    })?;
    let expected_target = fs::canonicalize(target).map_err(|error| {
        format!(
            "Unable to resolve managed Codex home {}: {error}",
            target.display()
        )
    })?;
    Ok(paths_equal(&source_target, &expected_target))
}

#[cfg(target_os = "windows")]
fn paths_equal(left: &Path, right: &Path) -> bool {
    left.to_string_lossy()
        .eq_ignore_ascii_case(&right.to_string_lossy())
}

#[cfg(target_os = "windows")]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn migration_keeps_default_codex_path_as_a_junction() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".codex");
        let target = root.path().join("managed").join("home");
        fs::create_dir_all(source.join("sessions")).expect("create source home");
        fs::write(source.join("sessions").join("history.jsonl"), "history")
            .expect("write source data");

        prepare_default_home(&source, &target, true).expect("migrate default home");

        assert!(junction::exists(&source).expect("inspect Junction"));
        assert_eq!(
            fs::canonicalize(&source).expect("resolve Junction"),
            fs::canonicalize(&target).expect("resolve managed home")
        );
        assert_eq!(
            fs::read_to_string(target.join("sessions").join("history.jsonl"))
                .expect("read migrated history"),
            "history"
        );
    }

    #[test]
    fn migration_can_relocate_an_existing_managed_home() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".codex");
        let first_target = root.path().join("managed").join("first");
        let second_target = root.path().join("other").join("second");
        fs::create_dir_all(&source).expect("create source home");
        fs::write(source.join("state.sqlite"), "state").expect("write source data");
        prepare_default_home(&source, &first_target, true).expect("initial migration");

        relocate_existing_home(&source, &first_target, &second_target, true)
            .expect("relocate managed home");

        assert!(junction_matches(&source, &second_target).expect("verify Junction"));
        assert_eq!(
            fs::read_to_string(second_target.join("state.sqlite")).expect("read relocated data"),
            "state"
        );
        assert!(!first_target.exists());
    }

    #[test]
    fn relocation_rejects_target_inside_current_managed_home() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".codex");
        let current_target = root.path().join("managed").join("current");
        let nested_target = current_target.join("home");
        fs::create_dir_all(&source).expect("create source home");
        fs::write(source.join("state.sqlite"), "state").expect("write source data");
        prepare_default_home(&source, &current_target, true).expect("initial migration");

        let error = relocate_existing_home(&source, &current_target, &nested_target, true)
            .expect_err("nested migration must be rejected");

        assert!(error.contains("must not be"));
        assert!(junction_matches(&source, &current_target).expect("keep original Junction"));
        assert!(!nested_target.exists());
    }

    #[test]
    fn relocation_rejects_target_containing_current_managed_home() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".codex");
        let current_target = root.path().join("managed").join("current");
        let containing_target = current_target.parent().expect("managed parent");
        fs::create_dir_all(&source).expect("create source home");
        fs::write(source.join("state.sqlite"), "state").expect("write source data");
        prepare_default_home(&source, &current_target, true).expect("initial migration");

        let error = relocate_existing_home(&source, &current_target, containing_target, true)
            .expect_err("containing migration must be rejected");

        assert!(error.contains("must not be"));
        assert!(junction_matches(&source, &current_target).expect("keep original Junction"));
    }
}
