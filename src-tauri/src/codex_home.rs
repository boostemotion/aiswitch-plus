use std::fs;
use std::path::{Component, Path, PathBuf};

#[cfg(target_os = "windows")]
const DEFAULT_MANAGED_CODEX_HOME: &str = r"D:\AI\codex\home";

/// Only these relatively static data directories may be placed on the
/// managed drive. Config, credentials, SQLite state, caches, plugins and
/// every other root entry stay in the real local `.codex` directory so the
/// Store desktop app can perform local atomic writes safely.
#[cfg(target_os = "windows")]
const SELECTIVE_CODEX_HOME_ENTRIES: &[&str] = &["sessions", "archived_sessions", "attachments"];

#[cfg(target_os = "windows")]
pub fn managed_codex_home_dir() -> PathBuf {
    crate::settings::get_codex_home_override_dir()
        .unwrap_or_else(|| PathBuf::from(DEFAULT_MANAGED_CODEX_HOME))
}

#[cfg(target_os = "windows")]
fn source_codex_home_dir() -> PathBuf {
    crate::config::get_home_dir().join(".codex")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg(target_os = "windows")]
pub struct CodexHomeStatus {
    pub managed: bool,
    pub needs_migration: bool,
    pub desktop_compatible: bool,
}

/// Return the safe local-root status used by the settings UI.
///
/// `managed` no longer means "the whole `.codex` root is a Junction". It
/// means the local root is safe for Codex Desktop and all non-static state is
/// local. Existing root Junctions deliberately report `needs_migration` so a
/// user-confirmed repair can convert them without deleting the old target.
#[cfg(target_os = "windows")]
pub fn codex_home_status() -> Result<CodexHomeStatus, String> {
    let source = source_codex_home_dir();
    let needs_migration = managed_codex_home_requires_migration()?;
    let source_is_local = match metadata_or_missing(&source)? {
        None => true,
        Some(metadata) => !is_reparse_point(&metadata) && metadata.is_dir(),
    };

    Ok(CodexHomeStatus {
        managed: source_is_local && !needs_migration,
        needs_migration,
        desktop_compatible: is_microsoft_store_codex_installed(),
    })
}

/// Returns whether the default shared Codex home contains data that needs an
/// explicitly confirmed selective migration or legacy-root repair.
#[cfg(target_os = "windows")]
pub fn managed_codex_home_requires_migration() -> Result<bool, String> {
    requires_selective_migration_at(&source_codex_home_dir(), &managed_codex_home_dir())
}

/// Move Codex data into a selective managed layout while retaining a real
/// local `~/.codex` root. If an older AIswitch+ version created a root
/// Junction, this first restores the local root from the old target and then
/// creates only the approved child Junctions.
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

    validate_source_parent(&source)?;
    validate_target(&source, &target)?;
    validate_managed_target(&target)?;

    if junction::exists(&source).unwrap_or(false) {
        if !junction_matches(&source, &current_target)? {
            return Err(format!(
                "Codex home Junction points to an unexpected target: {}",
                source.display()
            ));
        }
        if !allow_migration {
            return Err("codex_managed_home:migration_confirmation_required".to_string());
        }

        ensure_codex_is_not_running()?;
        restore_legacy_root_junction(&source, &current_target)?;
        if !paths_equal(&current_target, &target) {
            selective_migrate_local_home(&source, &current_target, &target)?;
        }
    } else {
        let needs_migration = requires_selective_migration_at(&source, &current_target)?;
        let has_existing_selective_links = selective_layout_has_links(&source, &current_target)?;
        if needs_migration || has_existing_selective_links && !paths_equal(&current_target, &target)
        {
            if !allow_migration {
                return Err("codex_managed_home:migration_confirmation_required".to_string());
            }
            ensure_codex_is_not_running()?;
            selective_migrate_local_home(&source, &current_target, &target)?;
        } else if !source.exists() {
            fs::create_dir_all(&source).map_err(|error| {
                format!(
                    "Unable to create local Codex home {}: {error}",
                    source.display()
                )
            })?;
        }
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
fn requires_selective_migration_at(source: &Path, target: &Path) -> Result<bool, String> {
    validate_source_parent(source)?;
    validate_managed_target(target)?;

    let Some(source_metadata) = metadata_or_missing(source)? else {
        return Ok(false);
    };
    if junction::exists(source).unwrap_or(false) {
        if junction_matches(source, target)? {
            return Ok(true);
        }
        return Err(format!(
            "Codex home Junction points to an unexpected target: {}",
            source.display()
        ));
    }
    if is_reparse_point(&source_metadata) || !source_metadata.is_dir() {
        return Err(format!(
            "Codex home is not a normal local directory: {}",
            source.display()
        ));
    }

    for name in SELECTIVE_CODEX_HOME_ENTRIES {
        let child = source.join(name);
        let Some(metadata) = metadata_or_missing(&child)? else {
            continue;
        };
        if junction::exists(&child).unwrap_or(false) {
            if !junction_matches(&child, &target.join(name))? {
                return Err(format!(
                    "Codex home entry Junction points to an unexpected target: {}",
                    child.display()
                ));
            }
            continue;
        }
        if is_reparse_point(&metadata) || !metadata.is_dir() {
            return Err(format!(
                "Codex home entry is not a normal directory: {}",
                child.display()
            ));
        }
        if !directory_is_empty(&child)? {
            return Ok(true);
        }
    }

    Ok(false)
}

#[cfg(target_os = "windows")]
fn selective_migrate_local_home(
    source: &Path,
    current_target: &Path,
    target: &Path,
) -> Result<(), String> {
    if paths_equal(current_target, target) && selective_layout_is_ready(source, target)? {
        return Ok(());
    }
    validate_relocation_target(current_target, target)?;
    validate_managed_target(target)?;

    let entries = collect_selective_sources(source, current_target)?;
    if entries.is_empty() {
        return Ok(());
    }
    if let Some(metadata) = metadata_or_missing(target)? {
        if is_reparse_point(&metadata) || !metadata.is_dir() {
            return Err(format!(
                "Managed Codex target is not a normal directory: {}",
                target.display()
            ));
        }
        if !directory_is_empty(target)? {
            validate_directory_tree_no_reparse(target)?;
            return Err(format!(
                "Selected Codex home already contains data: {}",
                target.display()
            ));
        }
    }

    let stage = create_stage_dir(target, ".codex.aiswitch-stage")?;
    for (name, resolved_source) in &entries {
        let destination = stage.join(name);
        if let Err(error) = fs::create_dir(&destination).map_err(|error| {
            format!(
                "Unable to create Codex migration directory {}: {error}",
                destination.display()
            )
        }) {
            let _ = fs::remove_dir_all(&stage);
            return Err(error);
        }
        if let Err(error) = copy_directory_contents(resolved_source, &destination) {
            let _ = fs::remove_dir_all(&stage);
            return Err(error);
        }
    }

    promote_empty_stage(stage, target)?;
    link_selective_children(source, target)
}

#[cfg(target_os = "windows")]
fn restore_legacy_root_junction(source: &Path, target: &Path) -> Result<(), String> {
    if !junction_matches(source, target)? {
        return Err(format!(
            "Codex home Junction points to an unexpected target: {}",
            source.display()
        ));
    }
    validate_directory_tree_no_reparse(target)?;

    let stage = create_stage_dir_for_source(source, ".codex.aiswitch-restore-stage")?;
    if let Err(error) = copy_nonselective_entries(target, &stage) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }

    remove_junction(source)?;
    if let Err(error) = fs::rename(&stage, source) {
        let _ = create_and_verify_junction(source, target);
        return Err(format!(
            "Unable to restore local Codex home {}: {error}",
            source.display()
        ));
    }

    if let Err(error) = link_selective_children(source, target) {
        let parent = source
            .parent()
            .ok_or_else(|| format!("Codex home has no parent: {}", source.display()))?;
        let backup = unique_sibling_path(parent, ".codex.aiswitch-restore-backup")?;
        if let Err(backup_error) = fs::rename(source, &backup) {
            return Err(format!(
                "Codex root restore failed and rollback backup could not be created: {error}; {backup_error}"
            ));
        }
        if let Err(junction_error) = create_and_verify_junction(source, target) {
            let _ = fs::remove_dir(source);
            let _ = fs::rename(&backup, source);
            return Err(format!(
                "Codex root restore failed and legacy Junction rollback failed: {error}; {junction_error}"
            ));
        }
        return Err(format!(
            "Codex root restore rolled back; local backup retained at {}: {error}",
            backup.display()
        ));
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn collect_selective_sources(
    source: &Path,
    current_target: &Path,
) -> Result<Vec<(String, PathBuf)>, String> {
    let Some(metadata) = metadata_or_missing(source)? else {
        return Ok(Vec::new());
    };
    if is_reparse_point(&metadata)
        || !metadata.is_dir()
        || junction::exists(source).unwrap_or(false)
    {
        return Err(format!(
            "Codex home must be a real local directory before selective migration: {}",
            source.display()
        ));
    }

    let mut entries = Vec::new();
    for name in SELECTIVE_CODEX_HOME_ENTRIES {
        let child = source.join(name);
        let Some(metadata) = metadata_or_missing(&child)? else {
            continue;
        };
        let resolved = if junction::exists(&child).unwrap_or(false) {
            let expected = current_target.join(name);
            if !junction_matches(&child, &expected)? {
                return Err(format!(
                    "Codex home entry Junction points to an unexpected target: {}",
                    child.display()
                ));
            }
            fs::canonicalize(&child).map_err(|error| {
                format!(
                    "Unable to resolve Codex home entry {}: {error}",
                    child.display()
                )
            })?
        } else {
            if is_reparse_point(&metadata) || !metadata.is_dir() {
                return Err(format!(
                    "Codex home entry is not a normal directory: {}",
                    child.display()
                ));
            }
            child
        };
        validate_directory_tree_no_reparse(&resolved)?;
        if !directory_is_empty(&resolved)? {
            entries.push(((*name).to_string(), resolved));
        }
    }
    Ok(entries)
}

#[cfg(target_os = "windows")]
fn link_selective_children(source: &Path, target: &Path) -> Result<(), String> {
    let mut moved_backups: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut moved_links: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut created_links: Vec<PathBuf> = Vec::new();

    for name in SELECTIVE_CODEX_HOME_ENTRIES {
        let source_child = source.join(name);
        let target_child = target.join(name);
        validate_selective_junction_policy(name, &source_child, &target_child)?;
        let target_metadata = match metadata_or_missing(&target_child) {
            Ok(metadata) => metadata,
            Err(error) => {
                return rollback_selective_links(
                    &mut moved_backups,
                    &mut moved_links,
                    &mut created_links,
                    error,
                )
            }
        };
        let Some(target_metadata) = target_metadata else {
            continue;
        };
        if is_reparse_point(&target_metadata) || !target_metadata.is_dir() {
            return rollback_selective_links(
                &mut moved_backups,
                &mut moved_links,
                &mut created_links,
                format!(
                    "Selective Codex target is not a normal directory: {}",
                    target_child.display()
                ),
            );
        }
        let target_is_empty = match directory_is_empty(&target_child) {
            Ok(value) => value,
            Err(error) => {
                return rollback_selective_links(
                    &mut moved_backups,
                    &mut moved_links,
                    &mut created_links,
                    error,
                )
            }
        };
        if target_is_empty {
            continue;
        }

        let source_metadata = match metadata_or_missing(&source_child) {
            Ok(metadata) => metadata,
            Err(error) => {
                return rollback_selective_links(
                    &mut moved_backups,
                    &mut moved_links,
                    &mut created_links,
                    error,
                )
            }
        };
        if let Some(source_metadata) = source_metadata {
            if junction::exists(&source_child).unwrap_or(false) {
                let already_linked = match junction_matches(&source_child, &target_child) {
                    Ok(value) => value,
                    Err(error) => {
                        return rollback_selective_links(
                            &mut moved_backups,
                            &mut moved_links,
                            &mut created_links,
                            error,
                        )
                    }
                };
                if already_linked {
                    continue;
                }
                let previous_target = match fs::canonicalize(&source_child) {
                    Ok(path) => path,
                    Err(error) => {
                        return rollback_selective_links(
                            &mut moved_backups,
                            &mut moved_links,
                            &mut created_links,
                            format!(
                                "Unable to resolve Selective Codex source Junction {}: {error}",
                                source_child.display()
                            ),
                        )
                    }
                };
                if let Err(error) = remove_junction(&source_child) {
                    return rollback_selective_links(
                        &mut moved_backups,
                        &mut moved_links,
                        &mut created_links,
                        error,
                    );
                }
                moved_links.push((source_child.clone(), previous_target));
            }
            if !junction::exists(&source_child).unwrap_or(false)
                && is_reparse_point(&source_metadata)
                && !moved_links.iter().any(|(path, _)| path == &source_child)
            {
                return rollback_selective_links(
                    &mut moved_backups,
                    &mut moved_links,
                    &mut created_links,
                    format!(
                        "Selective Codex source is not a normal directory: {}",
                        source_child.display()
                    ),
                );
            }
            let source_is_link = junction::exists(&source_child).unwrap_or(false);
            if !source_is_link
                && source_child.is_dir()
                && match directory_is_empty(&source_child) {
                    Ok(value) => value,
                    Err(error) => {
                        return rollback_selective_links(
                            &mut moved_backups,
                            &mut moved_links,
                            &mut created_links,
                            error,
                        )
                    }
                }
            {
                continue;
            }

            if !moved_links.iter().any(|(path, _)| path == &source_child) {
                if !source_metadata.is_dir() {
                    return rollback_selective_links(
                        &mut moved_backups,
                        &mut moved_links,
                        &mut created_links,
                        format!(
                            "Selective Codex source is not a normal directory: {}",
                            source_child.display()
                        ),
                    );
                }
                let parent = match source_child.parent() {
                    Some(parent) => parent,
                    None => {
                        return rollback_selective_links(
                            &mut moved_backups,
                            &mut moved_links,
                            &mut created_links,
                            format!("Codex home entry has no parent: {}", source_child.display()),
                        )
                    }
                };
                let backup = match unique_sibling_path(parent, ".codex.aiswitch-backup") {
                    Ok(path) => path,
                    Err(error) => {
                        return rollback_selective_links(
                            &mut moved_backups,
                            &mut moved_links,
                            &mut created_links,
                            error,
                        )
                    }
                };
                if let Err(error) = fs::rename(&source_child, &backup) {
                    return rollback_selective_links(
                        &mut moved_backups,
                        &mut moved_links,
                        &mut created_links,
                        format!(
                            "Unable to stage Codex home entry {}: {error}",
                            source_child.display()
                        ),
                    );
                }
                moved_backups.push((source_child.clone(), backup));
            }
        }

        if let Err(error) = create_and_verify_junction(&source_child, &target_child) {
            return rollback_selective_links(
                &mut moved_backups,
                &mut moved_links,
                &mut created_links,
                error,
            );
        }
        created_links.push(source_child);
    }

    Ok(())
}

#[cfg(target_os = "windows")]
fn rollback_selective_links(
    moved_backups: &mut Vec<(PathBuf, PathBuf)>,
    moved_links: &mut Vec<(PathBuf, PathBuf)>,
    created_links: &mut Vec<PathBuf>,
    error: String,
) -> Result<(), String> {
    for link in created_links.drain(..).rev() {
        let _ = remove_junction(&link);
    }
    for (original, backup) in moved_backups.drain(..).rev() {
        if !original.exists() {
            let _ = fs::rename(&backup, &original);
        }
    }
    for (source, previous_target) in moved_links.drain(..).rev() {
        if !source.exists() {
            let _ = create_and_verify_junction(&source, &previous_target);
        }
    }
    Err(error)
}

#[cfg(target_os = "windows")]
fn selective_layout_is_ready(source: &Path, target: &Path) -> Result<bool, String> {
    let Some(metadata) = metadata_or_missing(source)? else {
        return Ok(true);
    };
    if junction::exists(source).unwrap_or(false)
        || is_reparse_point(&metadata)
        || !metadata.is_dir()
    {
        return Ok(false);
    }
    for name in SELECTIVE_CODEX_HOME_ENTRIES {
        let child = source.join(name);
        let Some(child_metadata) = metadata_or_missing(&child)? else {
            continue;
        };
        if junction::exists(&child).unwrap_or(false) {
            if !junction_matches(&child, &target.join(name))? {
                return Ok(false);
            }
        } else if is_reparse_point(&child_metadata)
            || !child_metadata.is_dir()
            || !directory_is_empty(&child)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(target_os = "windows")]
fn selective_layout_has_links(source: &Path, target: &Path) -> Result<bool, String> {
    for name in SELECTIVE_CODEX_HOME_ENTRIES {
        let child = source.join(name);
        if junction::exists(&child).unwrap_or(false)
            && junction_matches(&child, &target.join(name))?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(target_os = "windows")]
fn copy_nonselective_entries(source: &Path, destination: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source).map_err(|error| {
        format!(
            "Unable to read legacy Codex home {}: {error}",
            source.display()
        )
    })? {
        let entry =
            entry.map_err(|error| format!("Unable to read legacy Codex home entry: {error}"))?;
        let name = entry.file_name();
        if SELECTIVE_CODEX_HOME_ENTRIES
            .iter()
            .any(|allowed| name.to_string_lossy().eq_ignore_ascii_case(allowed))
        {
            continue;
        }
        copy_entry_without_reparse(&entry.path(), &destination.join(name))?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn copy_directory_contents(source: &Path, destination: &Path) -> Result<(), String> {
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Unable to read Codex home {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| format!("Unable to read Codex home entry: {error}"))?;
        copy_entry_without_reparse(&entry.path(), &destination.join(entry.file_name()))?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn copy_entry_without_reparse(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source).map_err(|error| {
        format!(
            "Unable to inspect Codex home entry {}: {error}",
            source.display()
        )
    })?;
    if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
        return Err(format!(
            "Codex migration does not follow linked entries: {}",
            source.display()
        ));
    }
    if metadata.is_dir() {
        fs::create_dir(destination).map_err(|error| {
            format!(
                "Unable to create Codex migration directory {}: {error}",
                destination.display()
            )
        })?;
        copy_directory_contents(source, destination)
    } else if metadata.is_file() {
        fs::copy(source, destination).map_err(|error| {
            format!(
                "Unable to copy Codex home file {}: {error}",
                source.display()
            )
        })?;
        Ok(())
    } else {
        Err(format!(
            "Codex migration encountered unsupported entry: {}",
            source.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn promote_empty_stage(stage: PathBuf, target: &Path) -> Result<(), String> {
    if let Some(metadata) = metadata_or_missing(target)? {
        if is_reparse_point(&metadata) || !metadata.is_dir() || !directory_is_empty(target)? {
            let _ = fs::remove_dir_all(&stage);
            return Err(format!(
                "Selected Codex home already contains data: {}",
                target.display()
            ));
        }
        fs::remove_dir(target).map_err(|error| {
            let _ = fs::remove_dir_all(&stage);
            format!(
                "Unable to remove empty selected Codex home {}: {error}",
                target.display()
            )
        })?;
    }
    fs::rename(&stage, target)
        .map_err(|error| format!("Unable to promote Codex migration staging directory: {error}"))
}

#[cfg(target_os = "windows")]
fn validate_source_parent(source: &Path) -> Result<(), String> {
    let parent = source
        .parent()
        .ok_or_else(|| format!("Codex home has no parent: {}", source.display()))?;
    validate_parent_chain(parent)
}

#[cfg(target_os = "windows")]
fn validate_target(source: &Path, target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err(format!(
            "Codex home must be an absolute path: {}",
            target.display()
        ));
    }
    if crate::config::path_is_within(source, target)
        || crate::config::path_is_within(target, source)
    {
        return Err("Codex home target must be outside the default user home".to_string());
    }
    validate_not_desktop_private_path(target)?;
    if paths_are_on_different_volumes(source, target) {
        log::info!(
            "Codex selective migration target is on another volume; only static data entries may be linked: {}",
            target.display()
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_relocation_target(current_target: &Path, target: &Path) -> Result<(), String> {
    if paths_equal(current_target, target) {
        return Ok(());
    }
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
fn validate_managed_target(target: &Path) -> Result<(), String> {
    validate_parent_chain(target)?;
    if let Some(metadata) = metadata_or_missing(target)? {
        if is_reparse_point(&metadata) || !metadata.is_dir() {
            return Err(format!(
                "Managed Codex home is not a normal directory: {}",
                target.display()
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_parent_chain(path: &Path) -> Result<(), String> {
    let mut cursor = path.to_path_buf();
    loop {
        if let Some(metadata) = metadata_or_missing(&cursor)? {
            if is_reparse_point(&metadata) {
                return Err(format!(
                    "Codex migration path contains a reparse point: {}",
                    cursor.display()
                ));
            }
            if !metadata.is_dir() {
                return Err(format!(
                    "Codex migration path is not a directory: {}",
                    cursor.display()
                ));
            }
            break;
        }
        let Some(parent) = cursor.parent() else {
            break;
        };
        if paths_equal(parent, &cursor) {
            break;
        }
        cursor = parent.to_path_buf();
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_not_desktop_private_path(target: &Path) -> Result<(), String> {
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let roaming_app_data = std::env::var_os("APPDATA").map(PathBuf::from);
    let mut forbidden = Vec::new();
    if let Some(local) = local_app_data {
        forbidden.push(local.join("OpenAI").join("Codex"));
        // Reject the Packages root as well as package children. This avoids
        // accidentally placing a migration staging directory next to a Store
        // package when the exact package version is changing.
        forbidden.push(local.join("Packages"));
    }
    if let Some(roaming) = roaming_app_data {
        forbidden.push(roaming.join("Codex"));
    }
    if forbidden.iter().any(|path| {
        crate::config::path_is_within(path, target) || crate::config::path_is_within(target, path)
    }) {
        return Err(format!(
            "Codex home target must not overlap Codex Desktop private directories: {}",
            target.display()
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_selective_junction_policy(
    entry_name: &str,
    source: &Path,
    target: &Path,
) -> Result<(), String> {
    if !SELECTIVE_CODEX_HOME_ENTRIES
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(entry_name))
    {
        return Err(format!(
            "Codex Desktop high-frequency state cannot use a Junction: {}",
            source.display()
        ));
    }
    if paths_are_on_different_volumes(source, target) {
        log::debug!(
            "Codex cross-volume Junction limited to static entry {}: {} -> {}",
            entry_name,
            source.display(),
            target.display()
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn paths_are_on_different_volumes(left: &Path, right: &Path) -> bool {
    match (windows_volume_key(left), windows_volume_key(right)) {
        (Some(left), Some(right)) => !left.eq_ignore_ascii_case(&right),
        _ => false,
    }
}

#[cfg(target_os = "windows")]
fn windows_volume_key(path: &Path) -> Option<String> {
    match path.components().next()? {
        Component::Prefix(prefix) => Some(prefix.as_os_str().to_string_lossy().into_owned()),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn is_microsoft_store_codex_installed() -> bool {
    if let Some(program_files) = std::env::var_os("ProgramFiles") {
        let windows_apps = PathBuf::from(program_files).join("WindowsApps");
        if fs::read_dir(windows_apps)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .starts_with("openai.codex_")
            })
        {
            return true;
        }
    }

    // 桌面端 GUI 进程没有控制台：不加 CREATE_NO_WINDOW 时 powershell 的
    // 控制台窗口会每次闪现（「关于」页打开时本函数被 get_codex_home_status 调用）。
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Name",
    ]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = cmd.output();
    output
        .ok()
        .filter(|result| result.status.success())
        .map(|result| {
            String::from_utf8_lossy(&result.stdout)
                .trim()
                .eq_ignore_ascii_case("OpenAI.Codex")
        })
        .unwrap_or(false)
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
    validate_parent_chain(parent)?;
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
fn create_stage_dir_for_source(source: &Path, prefix: &str) -> Result<PathBuf, String> {
    let parent = source
        .parent()
        .ok_or_else(|| format!("Codex home has no parent: {}", source.display()))?;
    validate_parent_chain(parent)?;
    let stage = unique_sibling_path(parent, prefix)?;
    fs::create_dir(&stage).map_err(|error| {
        format!(
            "Unable to create Codex restore staging directory {}: {error}",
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
fn ensure_codex_is_not_running() -> Result<(), String> {
    let mut cmd = std::process::Command::new("tasklist");
    cmd.args(["/FI", "IMAGENAME eq codex.exe", "/NH"]);
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = cmd
        .output()
        .map_err(|error| format!("Unable to inspect Codex processes: {error}"))?;
    let entries = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    if entries.contains("codex.exe") {
        return Err("codex_managed_home:close_codex_before_migration".to_string());
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_directory_tree_no_reparse(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| {
        format!(
            "Unable to inspect Codex directory {}: {error}",
            path.display()
        )
    })?;
    if is_reparse_point(&metadata) || !metadata.is_dir() {
        return Err(format!(
            "Codex directory is not a normal directory: {}",
            path.display()
        ));
    }
    for entry in fs::read_dir(path)
        .map_err(|error| format!("Unable to read Codex directory {}: {error}", path.display()))?
    {
        let entry =
            entry.map_err(|error| format!("Unable to read Codex directory entry: {error}"))?;
        let child = entry.path();
        let child_metadata = fs::symlink_metadata(&child).map_err(|error| {
            format!(
                "Unable to inspect Codex directory entry {}: {error}",
                child.display()
            )
        })?;
        if child_metadata.file_type().is_symlink() || is_reparse_point(&child_metadata) {
            return Err(format!(
                "Codex migration path contains a reparse point: {}",
                child.display()
            ));
        }
        if child_metadata.is_dir() {
            validate_directory_tree_no_reparse(&child)?;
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
        let metadata = fs::symlink_metadata(path).map_err(|error| {
            format!(
                "Unable to inspect removed Codex Junction {}: {error}",
                path.display()
            )
        })?;
        if !metadata.is_dir() || !directory_is_empty(path)? {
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
    if !target.is_dir() || !junction::exists(source).unwrap_or(false) {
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

    fn fixture_paths(root: &tempfile::TempDir) -> (PathBuf, PathBuf) {
        (
            root.path().join(".codex"),
            root.path().join("managed").join("home"),
        )
    }

    #[test]
    fn selective_migration_keeps_root_local_and_moves_only_static_entries() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let (source, target) = fixture_paths(&root);
        fs::create_dir_all(source.join("sessions")).expect("create sessions");
        fs::create_dir_all(source.join("plugins")).expect("create plugins");
        fs::write(source.join("sessions").join("history.jsonl"), "history").expect("write history");
        fs::write(source.join("config.toml"), "config").expect("write config");

        selective_migrate_local_home(&source, &target, &target).expect("selective migration");

        assert!(!junction::exists(&source).unwrap_or(false));
        assert!(junction::exists(&source.join("sessions")).expect("sessions should be a Junction"));
        assert_eq!(
            fs::read_to_string(source.join("config.toml")).unwrap(),
            "config"
        );
        assert_eq!(
            fs::read_to_string(target.join("sessions").join("history.jsonl")).unwrap(),
            "history"
        );
        assert!(source.join("plugins").is_dir());
        assert!(!junction::exists(&source.join("plugins")).unwrap_or(false));
    }

    #[test]
    fn legacy_root_junction_is_restored_without_deleting_old_target() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let (source, target) = fixture_paths(&root);
        fs::create_dir_all(target.join("sessions")).expect("create target sessions");
        fs::write(target.join("sessions").join("history.jsonl"), "history").expect("write history");
        fs::create_dir_all(target.join(".tmp")).expect("create target temp");
        fs::write(target.join("config.toml"), "config").expect("write config");
        create_and_verify_junction(&source, &target).expect("create legacy root Junction");

        restore_legacy_root_junction(&source, &target).expect("restore local root");

        assert!(!junction::exists(&source).unwrap_or(false));
        assert!(junction::exists(&source.join("sessions")).expect("sessions should remain linked"));
        assert_eq!(
            fs::read_to_string(source.join("config.toml")).unwrap(),
            "config"
        );
        assert!(target.join("config.toml").is_file());
        assert_eq!(
            fs::read_to_string(target.join("sessions").join("history.jsonl")).unwrap(),
            "history"
        );
    }

    #[test]
    fn legacy_root_junction_can_move_selective_data_to_a_new_target() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let (source, old_target) = fixture_paths(&root);
        let new_target = root.path().join("managed").join("next");
        fs::create_dir_all(old_target.join("sessions")).expect("create old sessions");
        fs::write(old_target.join("sessions").join("history.jsonl"), "history")
            .expect("write history");
        fs::write(old_target.join("config.toml"), "config").expect("write config");
        create_and_verify_junction(&source, &old_target).expect("create legacy root Junction");

        restore_legacy_root_junction(&source, &old_target).expect("restore local root");
        selective_migrate_local_home(&source, &old_target, &new_target)
            .expect("move selective data to new target");

        assert!(!junction::exists(&source).unwrap_or(false));
        assert!(
            junction_matches(&source.join("sessions"), &new_target.join("sessions"))
                .expect("verify new sessions Junction")
        );
        assert!(old_target.join("sessions").join("history.jsonl").is_file());
        assert_eq!(
            fs::read_to_string(new_target.join("sessions").join("history.jsonl")).unwrap(),
            "history"
        );
        assert_eq!(
            fs::read_to_string(source.join("config.toml")).unwrap(),
            "config"
        );
    }

    #[test]
    fn target_inside_current_managed_home_is_rejected() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let current = root.path().join("managed").join("current");
        let nested = current.join("nested");
        let error =
            validate_relocation_target(&current, &nested).expect_err("nested target must fail");
        assert!(error.contains("must not be"));
    }

    #[test]
    fn cross_volume_policy_is_only_applied_to_static_entries() {
        let source = Path::new(r"C:\Users\me\.codex\sessions");
        let target = Path::new(r"D:\AI\codex\home\sessions");
        assert!(paths_are_on_different_volumes(source, target));
        validate_selective_junction_policy("sessions", source, target)
            .expect("sessions is an allowed static entry");
        let error = validate_selective_junction_policy(
            "state_5.sqlite",
            Path::new(r"C:\Users\me\.codex\state_5.sqlite"),
            Path::new(r"D:\AI\codex\home\state_5.sqlite"),
        )
        .expect_err("high-frequency state must stay local");
        assert!(error.contains("high-frequency"));
    }
}
