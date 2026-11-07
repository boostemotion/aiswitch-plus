#[cfg(target_os = "windows")]
use std::fs;
#[cfg(target_os = "windows")]
use std::path::{Path, PathBuf};

/// One native application directory and the data directory it is managed into.
/// The original location remains a Junction so the respective CLI always finds
/// its default path after installation or self-update.
#[cfg(target_os = "windows")]
#[derive(Clone)]
pub struct ManagedPath {
    pub source: PathBuf,
    pub current_target: PathBuf,
    pub requested_target: PathBuf,
    /// Preserve nested Junctions whose destinations stay inside this managed tree.
    /// Disabled by default because most tools can keep their external links intact
    /// only by leaving those entries outside the migration.
    pub preserve_internal_junctions: bool,
}

#[cfg(target_os = "windows")]
pub fn requires_migration(paths: &[ManagedPath]) -> Result<bool, String> {
    paths.iter().try_fold(false, |needs_migration, path| {
        validate_target(&path.source, &path.current_target)?;
        let source = inspect_source(&path.source, &path.current_target)?;
        Ok(needs_migration
            || source.has_data
            || (source.is_current_junction
                && !same_path(&path.current_target, &path.requested_target)))
    })
}

#[cfg(target_os = "windows")]
pub fn is_managed(paths: &[ManagedPath]) -> Result<bool, String> {
    paths.iter().try_fold(true, |managed, path| {
        let source = inspect_source(&path.source, &path.current_target)?;
        Ok(managed && source.is_current_junction)
    })
}

#[cfg(target_os = "windows")]
pub fn prepare(paths: &[ManagedPath], confirm_migration: bool) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }

    let needs_migration = requires_migration(paths)?;
    for path in paths {
        validate_target(&path.source, &path.requested_target)?;
        if path.requested_target.exists() && !directory_is_empty(&path.requested_target)? {
            let source = inspect_source(&path.source, &path.current_target)?;
            if !source.is_current_junction
                || !same_path(&path.current_target, &path.requested_target)
            {
                return Err(format!(
                    "Selected managed directory already contains data: {}",
                    path.requested_target.display()
                ));
            }
        }
    }
    if needs_migration && !confirm_migration {
        return Err("managed_home:migration_confirmation_required".to_string());
    }

    for path in paths {
        prepare_one(path)?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
struct SourceState {
    has_data: bool,
    is_current_junction: bool,
}

#[cfg(target_os = "windows")]
fn inspect_source(source: &Path, current_target: &Path) -> Result<SourceState, String> {
    if junction::exists(source).unwrap_or(false) {
        if !junction_matches(source, current_target)? {
            return Err(format!(
                "Managed Junction points to an unexpected target: {}",
                source.display()
            ));
        }
        return Ok(SourceState {
            has_data: !directory_is_empty(current_target)?,
            is_current_junction: true,
        });
    }

    let metadata = match fs::symlink_metadata(source) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SourceState {
                has_data: false,
                is_current_junction: false,
            });
        }
        Err(error) => return Err(format!("Unable to inspect {}: {error}", source.display())),
    };
    if !metadata.is_dir() || is_reparse_point(&metadata) {
        return Err(format!(
            "Managed source is not a normal directory: {}",
            source.display()
        ));
    }
    Ok(SourceState {
        has_data: !directory_is_empty(source)?,
        is_current_junction: false,
    })
}

#[cfg(target_os = "windows")]
fn prepare_one(path: &ManagedPath) -> Result<(), String> {
    let state = inspect_source(&path.source, &path.current_target)?;
    if state.is_current_junction {
        if same_path(&path.current_target, &path.requested_target) {
            return Ok(());
        }
        return relocate_junction(
            &path.source,
            &path.current_target,
            &path.requested_target,
            path.preserve_internal_junctions,
        );
    }

    if state.has_data {
        return migrate_default_directory(
            &path.source,
            &path.requested_target,
            path.preserve_internal_junctions,
        );
    }

    if path.source.exists() {
        fs::remove_dir(&path.source).map_err(|error| {
            format!(
                "Unable to remove empty source {}: {error}",
                path.source.display()
            )
        })?;
    }
    fs::create_dir_all(&path.requested_target).map_err(|error| {
        format!(
            "Unable to create managed directory {}: {error}",
            path.requested_target.display()
        )
    })?;
    create_junction(&path.source, &path.requested_target)
}

#[cfg(target_os = "windows")]
fn migrate_default_directory(
    source: &Path,
    target: &Path,
    preserve_internal_junctions: bool,
) -> Result<(), String> {
    let prepared = copy_to_stage(source, target, preserve_internal_junctions)?;
    remove_empty_target(target)?;
    fs::rename(&prepared.stage, target)
        .map_err(|error| format!("Unable to promote managed migration: {error}"))?;
    if let Err(error) = materialize_internal_junctions(target, &prepared.junctions) {
        let _ = fs::remove_dir_all(target);
        return Err(error);
    }

    let backup = unique_sibling(source, ".aiswitch-backup")?;
    if let Err(error) = fs::rename(source, &backup) {
        let _ = fs::remove_dir_all(target);
        return Err(format!("Unable to preserve original directory: {error}"));
    }
    if let Err(error) = create_junction(source, target) {
        let _ = fs::remove_dir(source);
        let _ = fs::rename(&backup, source);
        return Err(error);
    }
    if let Err(error) = fs::remove_dir_all(&backup) {
        log::warn!(
            "Managed migration succeeded but could not remove {}: {error}",
            backup.display()
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn relocate_junction(
    source: &Path,
    current_target: &Path,
    requested_target: &Path,
    preserve_internal_junctions: bool,
) -> Result<(), String> {
    let prepared = copy_to_stage(
        current_target,
        requested_target,
        preserve_internal_junctions,
    )?;
    remove_empty_target(requested_target)?;
    fs::rename(&prepared.stage, requested_target)
        .map_err(|error| format!("Unable to promote managed relocation: {error}"))?;
    if let Err(error) = materialize_internal_junctions(requested_target, &prepared.junctions) {
        let _ = fs::remove_dir_all(requested_target);
        return Err(error);
    }
    delete_junction(source)?;
    if let Err(error) = create_junction(source, requested_target) {
        let _ = junction::create(current_target, source);
        return Err(error);
    }
    if let Err(error) = fs::remove_dir_all(current_target) {
        log::warn!(
            "Managed relocation succeeded but could not remove {}: {error}",
            current_target.display()
        );
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn validate_target(source: &Path, target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err(format!(
            "Managed directory must be an absolute path: {}",
            target.display()
        ));
    }
    if same_path(source, target) || target.starts_with(source) {
        return Err(format!(
            "Managed directory must be outside its default path: {}",
            source.display()
        ));
    }
    if let Ok(metadata) = fs::symlink_metadata(target) {
        if !metadata.is_dir() || is_reparse_point(&metadata) {
            return Err(format!(
                "Managed target is not a normal directory: {}",
                target.display()
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
#[derive(Debug)]
struct PreservedJunction {
    link_relative: PathBuf,
    target_relative: PathBuf,
}

#[cfg(target_os = "windows")]
struct PreparedCopy {
    stage: PathBuf,
    junctions: Vec<PreservedJunction>,
}

#[cfg(target_os = "windows")]
fn copy_to_stage(
    source: &Path,
    target: &Path,
    preserve_internal_junctions: bool,
) -> Result<PreparedCopy, String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Managed target has no parent: {}", target.display()))?;
    fs::create_dir_all(parent).map_err(|error| {
        format!(
            "Unable to create managed parent {}: {error}",
            parent.display()
        )
    })?;
    let stage = unique_sibling(target, ".aiswitch-stage")?;
    fs::create_dir(&stage).map_err(|error| {
        format!(
            "Unable to create migration stage {}: {error}",
            stage.display()
        )
    })?;
    let mut junctions = Vec::new();
    if let Err(error) = copy_directory_tree(
        source,
        &stage,
        source,
        preserve_internal_junctions,
        &mut junctions,
    ) {
        let _ = fs::remove_dir_all(&stage);
        return Err(error);
    }
    Ok(PreparedCopy { stage, junctions })
}

#[cfg(target_os = "windows")]
fn unique_sibling(path: &Path, prefix: &str) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Managed path has no parent: {}", path.display()))?;
    let name = path
        .file_name()
        .ok_or_else(|| format!("Managed path has no name: {}", path.display()))?
        .to_string_lossy();
    for attempt in 0..100_u32 {
        let candidate = parent.join(format!("{name}{prefix}-{}-{attempt}", std::process::id()));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Unable to allocate migration path under {}",
        parent.display()
    ))
}

#[cfg(target_os = "windows")]
fn copy_directory_tree(
    source: &Path,
    destination: &Path,
    source_root: &Path,
    preserve_internal_junctions: bool,
    junctions: &mut Vec<PreservedJunction>,
) -> Result<(), String> {
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Unable to read {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| format!("Unable to read managed entry: {error}"))?;
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&from)
            .map_err(|error| format!("Unable to inspect {}: {error}", from.display()))?;
        if metadata.file_type().is_symlink() && is_windows_symbolic_link(&from)? {
            copy_symbolic_link(&from, &to, source_root)?;
            continue;
        }
        if is_reparse_point(&metadata) {
            if preserve_internal_junctions
                && junction::exists(&from).unwrap_or(false)
                && collect_internal_junction(&from, source_root, junctions)?
            {
                continue;
            }
            return Err(format!(
                "Managed migration does not follow linked entries: {}",
                from.display()
            ));
        }
        if metadata.is_dir() {
            fs::create_dir(&to)
                .map_err(|error| format!("Unable to create {}: {error}", to.display()))?;
            copy_directory_tree(
                &from,
                &to,
                source_root,
                preserve_internal_junctions,
                junctions,
            )?;
        } else if metadata.is_file() {
            fs::copy(&from, &to)
                .map_err(|error| format!("Unable to copy {}: {error}", from.display()))?;
        } else {
            return Err(format!(
                "Managed migration encountered unsupported entry: {}",
                from.display()
            ));
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn collect_internal_junction(
    source: &Path,
    source_root: &Path,
    junctions: &mut Vec<PreservedJunction>,
) -> Result<bool, String> {
    let canonical_source_root = fs::canonicalize(source_root).map_err(|error| {
        format!(
            "Unable to resolve migration source {}: {error}",
            source_root.display()
        )
    })?;
    let target = fs::canonicalize(source)
        .map_err(|error| format!("Unable to resolve Junction {}: {error}", source.display()))?;
    let Ok(target_relative) = target.strip_prefix(&canonical_source_root) else {
        return Ok(false);
    };
    let link_relative = source.strip_prefix(source_root).map_err(|error| {
        format!(
            "Unable to locate Junction {} inside its migration source: {error}",
            source.display()
        )
    })?;
    junctions.push(PreservedJunction {
        link_relative: link_relative.to_path_buf(),
        target_relative: target_relative.to_path_buf(),
    });
    Ok(true)
}

#[cfg(target_os = "windows")]
fn materialize_internal_junctions(
    destination_root: &Path,
    junctions: &[PreservedJunction],
) -> Result<(), String> {
    for preserved in junctions {
        let link = destination_root.join(&preserved.link_relative);
        let target = destination_root.join(&preserved.target_relative);
        if !target.is_dir() {
            return Err(format!(
                "Internal Junction target was not copied: {}",
                target.display()
            ));
        }
        if let Some(parent) = link.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "Unable to create Junction parent {}: {error}",
                    parent.display()
                )
            })?;
        }
        junction::create(&target, &link).map_err(|error| {
            format!(
                "Unable to recreate internal Junction {} -> {}: {error}",
                link.display(),
                target.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn copy_symbolic_link(source: &Path, destination: &Path, root: &Path) -> Result<(), String> {
    use std::os::windows::fs::{symlink_dir, symlink_file, FileTypeExt};

    let target = fs::read_link(source)
        .map_err(|error| format!("Unable to read symbolic link {}: {error}", source.display()))?;
    if !target.is_absolute() {
        return Err(format!(
            "Managed migration cannot safely preserve a relative symbolic link: {}",
            source.display()
        ));
    }
    let resolved = fs::canonicalize(source).map_err(|error| {
        format!(
            "Unable to resolve symbolic link {}: {error}",
            source.display()
        )
    })?;
    let root = fs::canonicalize(root).map_err(|error| {
        format!(
            "Unable to resolve migration source {}: {error}",
            root.display()
        )
    })?;
    if resolved.starts_with(&root) {
        return Err(format!(
            "Managed migration cannot preserve a link into its source: {}",
            source.display()
        ));
    }
    let kind = fs::symlink_metadata(source)
        .map_err(|error| {
            format!(
                "Unable to inspect symbolic link {}: {error}",
                source.display()
            )
        })?
        .file_type();
    let result = if kind.is_symlink_dir() {
        symlink_dir(&target, destination)
    } else if kind.is_symlink_file() {
        symlink_file(&target, destination)
    } else {
        return Err(format!(
            "Managed migration encountered unsupported symbolic link target: {}",
            source.display()
        ));
    };
    result.map_err(|error| {
        format!(
            "Unable to preserve symbolic link {}: {error}",
            destination.display()
        )
    })
}

#[cfg(target_os = "windows")]
fn is_windows_symbolic_link(path: &Path) -> Result<bool, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW};

    const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000000C;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if handle == INVALID_HANDLE_VALUE {
        return Err(format!(
            "Unable to inspect link {}: {}",
            path.display(),
            std::io::Error::last_os_error()
        ));
    }
    unsafe { FindClose(handle) };
    Ok(data.dwReserved0 == IO_REPARSE_TAG_SYMLINK)
}

#[cfg(target_os = "windows")]
fn directory_is_empty(path: &Path) -> Result<bool, String> {
    fs::read_dir(path)
        .map_err(|error| format!("Unable to read {}: {error}", path.display()))
        .map(|mut entries| entries.next().is_none())
}

#[cfg(target_os = "windows")]
fn remove_empty_target(path: &Path) -> Result<(), String> {
    if path.exists() {
        if !directory_is_empty(path)? {
            return Err(format!(
                "Selected managed directory already contains data: {}",
                path.display()
            ));
        }
        fs::remove_dir(path).map_err(|error| {
            format!("Unable to remove empty target {}: {error}", path.display())
        })?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn create_junction(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = source.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Unable to create source parent {}: {error}",
                parent.display()
            )
        })?;
    }
    junction::create(target, source).map_err(|error| {
        format!(
            "Unable to create Junction {} -> {}: {error}",
            source.display(),
            target.display()
        )
    })?;
    if junction_matches(source, target)? {
        Ok(())
    } else {
        Err(format!(
            "Managed Junction resolved unexpectedly: {}",
            source.display()
        ))
    }
}

#[cfg(target_os = "windows")]
fn delete_junction(source: &Path) -> Result<(), String> {
    junction::delete(source)
        .map_err(|error| format!("Unable to remove Junction {}: {error}", source.display()))?;
    if source.exists() {
        fs::remove_dir(source).map_err(|error| {
            format!(
                "Unable to remove Junction directory {}: {error}",
                source.display()
            )
        })?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn junction_matches(source: &Path, target: &Path) -> Result<bool, String> {
    if !target.is_dir() || !junction::exists(source).unwrap_or(false) {
        return Ok(false);
    }
    let source_target = fs::canonicalize(source)
        .map_err(|error| format!("Unable to resolve Junction {}: {error}", source.display()))?;
    let expected_target = fs::canonicalize(target)
        .map_err(|error| format!("Unable to resolve target {}: {error}", target.display()))?;
    Ok(same_path(&source_target, &expected_target))
}

#[cfg(target_os = "windows")]
fn same_path(left: &Path, right: &Path) -> bool {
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

    fn mapping(source: PathBuf, current_target: PathBuf, requested_target: PathBuf) -> ManagedPath {
        ManagedPath {
            source,
            current_target,
            requested_target,
            preserve_internal_junctions: false,
        }
    }

    fn mapping_with_internal_junctions(
        source: PathBuf,
        current_target: PathBuf,
        requested_target: PathBuf,
    ) -> ManagedPath {
        ManagedPath {
            preserve_internal_junctions: true,
            ..mapping(source, current_target, requested_target)
        }
    }

    #[test]
    fn first_migration_keeps_the_default_path_as_a_junction() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".grok");
        let target = root.path().join("managed").join("grok");
        fs::create_dir_all(source.join("sessions")).expect("create source");
        fs::write(source.join("sessions").join("history.jsonl"), "history").expect("write source");

        prepare(
            &[mapping(source.clone(), target.clone(), target.clone())],
            true,
        )
        .expect("migrate source");

        assert!(junction::exists(&source).expect("inspect junction"));
        assert!(junction_matches(&source, &target).expect("verify target"));
        assert_eq!(
            fs::read_to_string(target.join("sessions").join("history.jsonl")).expect("read target"),
            "history"
        );
    }

    #[test]
    fn migration_can_be_repeated_for_a_new_directory() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".config").join("opencode");
        let first = root.path().join("managed").join("first");
        let second = root.path().join("managed").join("second");
        fs::create_dir_all(&source).expect("create source");
        fs::write(source.join("config.json"), "config").expect("write source");

        prepare(
            &[mapping(source.clone(), first.clone(), first.clone())],
            true,
        )
        .expect("initial migration");
        prepare(
            &[mapping(source.clone(), first.clone(), second.clone())],
            true,
        )
        .expect("repeat migration");

        assert!(junction_matches(&source, &second).expect("verify second target"));
        assert_eq!(
            fs::read_to_string(second.join("config.json")).expect("read second target"),
            "config"
        );
        assert!(!first.exists());
    }

    #[test]
    fn migration_refuses_a_nonempty_selected_directory() {
        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".grok");
        let target = root.path().join("managed").join("grok");
        fs::create_dir_all(&source).expect("create source");
        fs::create_dir_all(&target).expect("create target");
        fs::write(source.join("source.json"), "source").expect("write source");
        fs::write(target.join("target.json"), "target").expect("write target");

        assert!(prepare(&[mapping(source.clone(), target.clone(), target)], true).is_err());
        assert_eq!(
            fs::read_to_string(source.join("source.json")).expect("source remains"),
            "source"
        );
    }

    #[test]
    fn migration_preserves_symbolic_links_without_following_them() {
        use std::os::windows::fs::symlink_dir;

        let root = tempfile::TempDir::new().expect("create fixture");
        let source = root.path().join(".omp").join("agent");
        let destination = root.path().join("managed").join("omp");
        let external = root.path().join("external-skills");
        fs::create_dir_all(&source).expect("create source");
        fs::create_dir_all(&external).expect("create external target");
        fs::write(external.join("skill.md"), "external").expect("write external target");
        symlink_dir(&external, source.join("skills")).expect("create symbolic link");

        prepare(
            &[mapping(
                source.clone(),
                destination.clone(),
                destination.clone(),
            )],
            true,
        )
        .expect("migrate source with symbolic link");

        let copied = destination.join("skills");
        assert!(fs::symlink_metadata(&copied)
            .expect("inspect copied link")
            .file_type()
            .is_symlink());
        assert_eq!(fs::read_link(copied).expect("read copied link"), external);
        assert_eq!(
            fs::read_to_string(external.join("skill.md")).expect("external target remains"),
            "external"
        );
        assert!(junction_matches(&source, &destination).expect("source stays compatible"));
    }

    #[test]
    fn migration_refuses_nested_junction_and_keeps_source() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source");
        let external = root.path().join("external");
        let target = root.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&external).unwrap();
        fs::write(external.join("keep"), "data").unwrap();
        junction::create(&external, source.join("linked")).unwrap();
        assert!(prepare(
            &[mapping(source.clone(), target.clone(), target.clone())],
            true
        )
        .is_err());
        assert_eq!(fs::read_to_string(external.join("keep")).unwrap(), "data");
        assert!(junction::exists(source.join("linked")).unwrap());
        assert!(!target.exists());
    }

    #[test]
    fn opted_in_migration_rebuilds_internal_junctions_at_the_new_root() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("hermes");
        let target = root.path().join("managed").join("hermes");
        let actual = source.join("hermes-agent").join("apps").join("desktop");
        fs::create_dir_all(&actual).unwrap();
        fs::write(actual.join("package.json"), "{\"name\":\"hermes\"}").unwrap();
        junction::create(&actual, source.join("hermes-agent").join("linked-desktop")).unwrap();

        prepare(
            &[mapping_with_internal_junctions(
                source.clone(),
                target.clone(),
                target.clone(),
            )],
            true,
        )
        .expect("migrate an opted-in tree with internal Junctions");

        let migrated_link = target.join("hermes-agent").join("linked-desktop");
        let migrated_target = target.join("hermes-agent").join("apps").join("desktop");
        assert!(junction::exists(&migrated_link).unwrap());
        assert_eq!(
            fs::canonicalize(&migrated_link).unwrap(),
            fs::canonicalize(&migrated_target).unwrap()
        );
        assert_eq!(
            fs::read_to_string(migrated_link.join("package.json")).unwrap(),
            "{\"name\":\"hermes\"}"
        );
        assert!(junction_matches(&source, &target).unwrap());
    }
}
