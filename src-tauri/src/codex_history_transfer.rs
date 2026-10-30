//! Portable Codex history export and import.
//!
//! History packages deliberately contain only rollout JSONL files and matching
//! session-index rows. Authentication, configuration, and SQLite state are
//! machine-local and are never included.

use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::codex_config::{get_codex_config_dir, read_codex_config_text};
use crate::codex_history_migration::{
    current_codex_model_provider_id, lock_codex_history_operation,
};
use crate::config::{atomic_write, get_app_config_dir};

const PACKAGE_KIND: &str = "aiswitch-codex-history";
const PACKAGE_VERSION: u32 = 1;
const MANIFEST_ENTRY: &str = "manifest.json";
const SESSION_INDEX_ENTRY: &str = "session_index.jsonl";
const MAX_ARCHIVE_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_SESSION_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 20_000;
const MAX_SESSION_PATH_LENGTH: usize = 1_024;
const MAX_SESSION_ID_LENGTH: usize = 200;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_INDEX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_SCAN_JSONL_BYTES: usize = 512 * 1024;
const APP_SERVER_RESPONSE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryExportOutcome {
    pub exported_session_count: usize,
    pub skipped_session_file_count: usize,
    pub export_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryImportOutcome {
    pub imported_session_count: usize,
    pub skipped_session_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
    pub target_provider_id: String,
    pub metadata_rebuilt: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata_rebuild_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryPackageManifest {
    kind: String,
    version: u32,
    exported_at: String,
    sessions: Vec<HistoryPackageSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryPackageSession {
    session_id: String,
    file_path: String,
    size_bytes: u64,
    sha256: String,
    // Optional display metadata (added after v1 shipped): old packages simply
    // lack these fields, and old readers ignore unknown fields.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    updated_at: Option<i64>,
}

#[derive(Debug)]
struct SessionSourceFile {
    session_id: String,
    file_path: String,
    source_path: PathBuf,
    cwd: Option<String>,
    updated_at: Option<i64>,
}

#[derive(Debug)]
struct PlannedImport {
    session_id: String,
    target_path: PathBuf,
    content: Vec<u8>,
    session_index_entry: Option<Value>,
    updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryImportPreviewSession {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    pub size_bytes: u64,
    /// One of: ready | duplicate | conflict | invalid
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryImportPreview {
    pub exported_at: String,
    pub sessions: Vec<CodexHistoryImportPreviewSession>,
    pub importable_session_count: usize,
}

/// Export user session rollouts from the active Codex directory.
///
/// When `session_ids` is provided, only those sessions are packaged; `None`
/// exports every valid session.
pub fn export_codex_history(
    export_path: &str,
    session_ids: Option<Vec<String>>,
) -> Result<CodexHistoryExportOutcome, String> {
    let _operation_guard = lock_codex_history_operation();
    export_codex_history_from_dir(
        &get_codex_config_dir(),
        Path::new(export_path.trim()),
        normalize_session_id_filter(session_ids)?,
    )
}

/// Import a history package into the active Codex directory.
///
/// When `session_ids` is provided, only those sessions are imported; `None`
/// imports every session in the package. Codex must be stopped because it can
/// hold and rewrite the state database while its app server reconstructs
/// metadata after the import.
pub fn import_codex_history(
    import_path: &str,
    session_ids: Option<Vec<String>>,
) -> Result<CodexHistoryImportOutcome, String> {
    ensure_codex_is_not_running()?;
    let _operation_guard = lock_codex_history_operation();

    let codex_dir = get_codex_config_dir();
    let config_text = read_codex_config_text().unwrap_or_default();
    let target_provider_id =
        current_codex_model_provider_id(&config_text).map_err(|error| error.to_string())?;
    let mut outcome = import_codex_history_from_dir(
        &codex_dir,
        Path::new(import_path.trim()),
        &target_provider_id,
        &get_app_config_dir(),
        normalize_session_id_filter(session_ids)?,
    )?;

    if outcome.imported_session_count > 0 {
        match rebuild_thread_metadata(&codex_dir) {
            Ok(()) => outcome.metadata_rebuilt = true,
            Err(error) => {
                log::warn!("Codex history was imported but metadata rebuild failed: {error}");
                outcome.metadata_rebuild_error = Some(error);
            }
        }
    }
    Ok(outcome)
}

/// Inspect a history package without importing it, classifying each session
/// against the current Codex directory so the UI can offer a checklist.
pub fn preview_codex_history_import(
    import_path: &str,
) -> Result<CodexHistoryImportPreview, String> {
    let _operation_guard = lock_codex_history_operation();
    preview_codex_history_import_from_dir(&get_codex_config_dir(), Path::new(import_path.trim()))
}

fn normalize_session_id_filter(
    session_ids: Option<Vec<String>>,
) -> Result<Option<HashSet<String>>, String> {
    match session_ids {
        None => Ok(None),
        Some(ids) => {
            let filter: HashSet<String> = ids
                .into_iter()
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty())
                .collect();
            if filter.is_empty() {
                return Err("Choose at least one Codex session".to_string());
            }
            for id in &filter {
                validate_session_id(id)?;
            }
            Ok(Some(filter))
        }
    }
}

fn export_codex_history_from_dir(
    codex_dir: &Path,
    export_path: &Path,
    session_id_filter: Option<HashSet<String>>,
) -> Result<CodexHistoryExportOutcome, String> {
    if export_path.as_os_str().is_empty() {
        return Err("Choose a ZIP file for the Codex history export".to_string());
    }
    if export_path.extension().and_then(|value| value.to_str()) != Some("zip") {
        return Err("Codex history export must use a .zip file".to_string());
    }
    if let Some(parent) = export_path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Failed to create export directory {}: {error}",
                parent.display()
            )
        })?;
    }

    let (session_files, mut skipped_session_file_count) = collect_session_source_files(codex_dir)?;
    let session_files: Vec<SessionSourceFile> = match &session_id_filter {
        Some(filter) => {
            let skipped = session_files
                .iter()
                .filter(|s| !filter.contains(&s.session_id))
                .count();
            skipped_session_file_count += skipped;
            session_files
                .into_iter()
                .filter(|session| filter.contains(&session.session_id))
                .collect()
        }
        None => session_files,
    };
    let index_entries = read_session_index_entries(&codex_dir.join(SESSION_INDEX_ENTRY))?;
    let session_ids: HashSet<&str> = session_files
        .iter()
        .map(|session| session.session_id.as_str())
        .collect();
    let index_content = serialize_session_index_entries(
        index_entries
            .iter()
            .filter(|(session_id, _)| session_ids.contains(session_id.as_str()))
            .map(|(session_id, value)| (session_id.clone(), value.clone())),
    )?;

    let mut manifest_sessions = Vec::with_capacity(session_files.len());
    for source in &session_files {
        let (size_bytes, sha256) = sha256_file(&source.source_path)?;
        if size_bytes > MAX_SESSION_FILE_BYTES {
            return Err(format!(
                "Codex session file exceeds the {} MiB export limit: {}",
                MAX_SESSION_FILE_BYTES / 1024 / 1024,
                source.source_path.display()
            ));
        }
        let title = index_entries
            .get(&source.session_id)
            .and_then(|entry| entry.get("thread_name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        manifest_sessions.push(HistoryPackageSession {
            session_id: source.session_id.clone(),
            file_path: source.file_path.clone(),
            size_bytes,
            sha256,
            title,
            cwd: source.cwd.clone(),
            updated_at: source.updated_at,
        });
    }

    let manifest = HistoryPackageManifest {
        kind: PACKAGE_KIND.to_string(),
        version: PACKAGE_VERSION,
        exported_at: Utc::now().to_rfc3339(),
        sessions: manifest_sessions,
    };
    write_history_package(export_path, &manifest, &session_files, &index_content)?;

    Ok(CodexHistoryExportOutcome {
        exported_session_count: manifest.sessions.len(),
        skipped_session_file_count,
        export_path: export_path.to_string_lossy().to_string(),
    })
}

fn import_codex_history_from_dir(
    codex_dir: &Path,
    import_path: &Path,
    target_provider_id: &str,
    app_config_dir: &Path,
    session_id_filter: Option<HashSet<String>>,
) -> Result<CodexHistoryImportOutcome, String> {
    if import_path.as_os_str().is_empty() {
        return Err("Choose a Codex history ZIP file to import".to_string());
    }
    let import_metadata = fs::metadata(import_path).map_err(|error| {
        format!(
            "Unable to read history package {}: {error}",
            import_path.display()
        )
    })?;
    if !import_metadata.is_file() {
        return Err(format!(
            "History package is not a file: {}",
            import_path.display()
        ));
    }
    if import_metadata.len() > MAX_ARCHIVE_FILE_BYTES {
        return Err(format!(
            "History package exceeds the {} GiB compressed-size limit",
            MAX_ARCHIVE_FILE_BYTES / 1024 / 1024 / 1024
        ));
    }

    let file = File::open(import_path).map_err(|error| {
        format!(
            "Unable to open history package {}: {error}",
            import_path.display()
        )
    })?;
    let mut archive = ZipArchive::new(file)
        .map_err(|error| format!("Unable to read history package ZIP: {error}"))?;
    let (manifest, package_index_entries) = read_and_validate_history_package(&mut archive)?;

    let existing_session_ids = collect_existing_session_ids(codex_dir)?;
    let original_index_content = read_optional_file(&codex_dir.join(SESSION_INDEX_ENTRY))?;
    let mut planned_imports = Vec::new();
    let mut skipped_session_count = 0usize;
    let mut reserved_target_paths = HashSet::new();

    for session in &manifest.sessions {
        if let Some(filter) = &session_id_filter {
            if !filter.contains(&session.session_id) {
                continue;
            }
        }
        let content = read_validated_session_from_archive(&mut archive, session)?;
        let rewritten_content =
            rewrite_session_model_provider(&content, &session.session_id, target_provider_id)?;

        if existing_session_ids.contains(&session.session_id) {
            skipped_session_count += 1;
            continue;
        }

        let target_path = unique_import_target_path(
            codex_dir,
            &session.file_path,
            &session.session_id,
            &reserved_target_paths,
        )?;
        reserved_target_paths.insert(target_path.clone());
        planned_imports.push(PlannedImport {
            session_id: session.session_id.clone(),
            target_path,
            content: rewritten_content,
            session_index_entry: package_index_entries.get(&session.session_id).cloned(),
            updated_at: session.updated_at,
        });
    }

    let next_index_content = build_merged_index_content(&original_index_content, &planned_imports)?;
    let index_will_change = next_index_content != original_index_content;
    let backup_dir = if index_will_change {
        Some(backup_session_index(
            app_config_dir,
            original_index_content.as_deref(),
        )?)
    } else {
        None
    };

    let mut written_files = Vec::new();
    for import in &planned_imports {
        if let Some(parent) = import.target_path.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                format!(
                    "Unable to create Codex session directory {}: {error}",
                    parent.display()
                )
            })?;
        }
        if let Err(error) = atomic_write(&import.target_path, &import.content) {
            cleanup_imported_files(&written_files);
            return Err(format!(
                "Unable to write imported Codex session {}: {error}",
                import.target_path.display()
            ));
        }
        // Keep the source timeline: Codex orders sessions by file time before
        // its metadata database is rebuilt.
        if let Some(updated_at) = import.updated_at {
            if let Err(error) = filetime::set_file_mtime(
                &import.target_path,
                filetime::FileTime::from_unix_time(updated_at, 0),
            ) {
                log::warn!(
                    "Unable to restore modified time for imported Codex session {}: {error}",
                    import.target_path.display()
                );
            }
        }
        written_files.push(import.target_path.clone());
    }

    if let Some(index_content) = next_index_content {
        let index_path = codex_dir.join(SESSION_INDEX_ENTRY);
        if let Some(parent) = index_path.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                cleanup_imported_files(&written_files);
                format!(
                    "Unable to create Codex directory {}: {error}",
                    parent.display()
                )
            })?;
        }
        if let Err(error) = atomic_write(&index_path, index_content.as_bytes()) {
            cleanup_imported_files(&written_files);
            let _ = restore_optional_file(&index_path, original_index_content.as_deref());
            return Err(format!("Unable to update Codex session index: {error}"));
        }
    }

    Ok(CodexHistoryImportOutcome {
        imported_session_count: planned_imports.len(),
        skipped_session_count,
        backup_dir: backup_dir.map(|path| path.to_string_lossy().to_string()),
        target_provider_id: target_provider_id.to_string(),
        metadata_rebuilt: false,
        metadata_rebuild_error: None,
    })
}

fn preview_codex_history_import_from_dir(
    codex_dir: &Path,
    import_path: &Path,
) -> Result<CodexHistoryImportPreview, String> {
    if import_path.as_os_str().is_empty() {
        return Err("Choose a Codex history ZIP file to import".to_string());
    }
    let file = File::open(import_path).map_err(|error| {
        format!(
            "Unable to open history package {}: {error}",
            import_path.display()
        )
    })?;
    let mut archive = ZipArchive::new(file)
        .map_err(|error| format!("Unable to read history package ZIP: {error}"))?;
    let manifest_bytes = read_zip_entry_by_name(&mut archive, MANIFEST_ENTRY, MAX_MANIFEST_BYTES)?;
    let manifest: HistoryPackageManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("History package manifest is invalid: {error}"))?;
    if manifest.kind != PACKAGE_KIND || manifest.version != PACKAGE_VERSION {
        return Err("This ZIP is not a supported AIswitch+ Codex history package".to_string());
    }

    let existing_sessions = collect_session_source_files(codex_dir)?
        .0
        .into_iter()
        .map(|session| (session.session_id, session.source_path))
        .collect::<HashMap<_, _>>();

    let mut sessions = Vec::with_capacity(manifest.sessions.len());
    let mut importable_session_count = 0usize;
    for session in &manifest.sessions {
        let status = if validate_manifest_session(session).is_err() {
            "invalid"
        } else if let Some(existing_path) = existing_sessions.get(&session.session_id) {
            match sha256_file(existing_path) {
                Ok((_, hash)) if hash.eq_ignore_ascii_case(&session.sha256) => "duplicate",
                Ok(_) => "conflict",
                Err(_) => "conflict",
            }
        } else {
            importable_session_count += 1;
            "ready"
        };
        sessions.push(CodexHistoryImportPreviewSession {
            session_id: session.session_id.clone(),
            title: session.title.clone(),
            cwd: session.cwd.clone(),
            updated_at: session.updated_at,
            size_bytes: session.size_bytes,
            status: status.to_string(),
        });
    }

    Ok(CodexHistoryImportPreview {
        exported_at: manifest.exported_at,
        sessions,
        importable_session_count,
    })
}

fn collect_session_source_files(
    codex_dir: &Path,
) -> Result<(Vec<SessionSourceFile>, usize), String> {
    let mut paths = Vec::new();
    collect_session_paths(&codex_dir.join("sessions"), 0, &mut paths)?;
    collect_session_paths(&codex_dir.join("archived_sessions"), 0, &mut paths)?;
    paths.sort();

    let mut sessions = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut skipped = 0;
    for path in crate::codex_rollout_file::dedupe_siblings(paths) {
        let Some((session_id, cwd)) = read_session_meta_basics(&path)? else {
            skipped += 1;
            continue;
        };
        if !seen_ids.insert(session_id.clone()) {
            skipped += 1;
            continue;
        }
        let relative_path = path.strip_prefix(codex_dir).map_err(|error| {
            format!(
                "Unable to resolve Codex session path {}: {error}",
                path.display()
            )
        })?;
        let file_path =
            normalize_session_path(&crate::codex_rollout_file::logical_path(relative_path))?;
        let updated_at = fs::metadata(&path)
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_secs() as i64);
        sessions.push(SessionSourceFile {
            session_id,
            file_path,
            source_path: path,
            cwd,
            updated_at,
        });
    }
    Ok((sessions, skipped))
}

fn collect_session_paths(dir: &Path, depth: u8, paths: &mut Vec<PathBuf>) -> Result<(), String> {
    if depth > 10 || !dir.is_dir() {
        return Ok(());
    }
    let mut entries = fs::read_dir(dir)
        .map_err(|error| {
            format!(
                "Unable to read Codex session directory {}: {error}",
                dir.display()
            )
        })?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            format!(
                "Unable to enumerate Codex session directory {}: {error}",
                dir.display()
            )
        })?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).map_err(|error| {
            format!(
                "Unable to inspect Codex session path {}: {error}",
                path.display()
            )
        })?;
        if metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            collect_session_paths(&path, depth + 1, paths)?;
        } else if metadata.is_file()
            && crate::codex_rollout_file::is_rollout_file(&path)
            && metadata.len() <= MAX_SESSION_FILE_BYTES
        {
            paths.push(path);
        }
    }
    Ok(())
}

fn read_session_meta_basics(path: &Path) -> Result<Option<(String, Option<String>)>, String> {
    let file = crate::codex_rollout_file::open_reader(path)
        .map_err(|error| format!("Unable to open Codex session {}: {error}", path.display()))?;
    let mut read_bytes = 0usize;
    for line in BufReader::new(file).lines() {
        let line = line
            .map_err(|error| format!("Unable to read Codex session {}: {error}", path.display()))?;
        read_bytes = read_bytes.saturating_add(line.len());
        if read_bytes > MAX_SCAN_JSONL_BYTES {
            break;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("session_meta") {
            continue;
        }
        let Some(session_id) = value
            .pointer("/payload/id")
            .and_then(Value::as_str)
            .map(str::trim)
        else {
            continue;
        };
        validate_session_id(session_id)?;
        let cwd = value
            .pointer("/payload/cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        return Ok(Some((session_id.to_string(), cwd)));
    }
    Ok(None)
}

fn read_session_index_entries(path: &Path) -> Result<BTreeMap<String, Value>, String> {
    let Some(content) = read_optional_file(path)? else {
        return Ok(BTreeMap::new());
    };
    let mut entries = BTreeMap::new();
    for line in content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(session_id) = value.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if validate_session_id(session_id).is_ok() && value.is_object() {
            entries.insert(session_id.to_string(), value);
        }
    }
    Ok(entries)
}

fn serialize_session_index_entries(
    entries: impl IntoIterator<Item = (String, Value)>,
) -> Result<String, String> {
    let mut lines = Vec::new();
    for (_, value) in entries {
        lines.push(
            serde_json::to_string(&value)
                .map_err(|error| format!("Unable to serialize Codex session index: {error}"))?,
        );
    }
    Ok(if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    })
}

fn write_history_package(
    export_path: &Path,
    manifest: &HistoryPackageManifest,
    session_files: &[SessionSourceFile],
    index_content: &str,
) -> Result<(), String> {
    let temporary_path = temporary_sibling_path(export_path, "codex-history-export")?;
    let result = (|| {
        let file = File::create(&temporary_path).map_err(|error| {
            format!(
                "Unable to create history export {}: {error}",
                temporary_path.display()
            )
        })?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .last_modified_time(zip::DateTime::default());

        for (session, manifest_session) in session_files.iter().zip(&manifest.sessions) {
            let content = read_session_bytes(&session.source_path).map_err(|error| {
                format!(
                    "Unable to read Codex session {}: {error}",
                    session.source_path.display()
                )
            })?;
            if content.len() as u64 != manifest_session.size_bytes
                || !hex_sha256(&content).eq_ignore_ascii_case(&manifest_session.sha256)
            {
                return Err(format!(
                    "Codex session changed during export; retry after it is no longer being written: {}",
                    session.source_path.display()
                ));
            }
            writer
                .start_file(&session.file_path, options)
                .map_err(|error| {
                    format!("Unable to add Codex session to history export: {error}")
                })?;
            writer.write_all(&content).map_err(|error| {
                format!("Unable to write Codex session to history export: {error}")
            })?;
        }
        writer
            .start_file(SESSION_INDEX_ENTRY, options)
            .map_err(|error| {
                format!("Unable to add Codex session index to history export: {error}")
            })?;
        writer
            .write_all(index_content.as_bytes())
            .map_err(|error| {
                format!("Unable to write Codex session index to history export: {error}")
            })?;
        let manifest_content = serde_json::to_vec_pretty(manifest)
            .map_err(|error| format!("Unable to serialize history export manifest: {error}"))?;
        writer
            .start_file(MANIFEST_ENTRY, options)
            .map_err(|error| format!("Unable to add history export manifest: {error}"))?;
        writer
            .write_all(&manifest_content)
            .map_err(|error| format!("Unable to write history export manifest: {error}"))?;
        writer
            .finish()
            .map_err(|error| format!("Unable to finish history export ZIP: {error}"))?;
        Ok::<(), String>(())
    })();

    if let Err(error) = result {
        let _ = fs::remove_file(&temporary_path);
        return Err(error);
    }
    replace_file(&temporary_path, export_path)
}

fn read_and_validate_history_package(
    archive: &mut ZipArchive<File>,
) -> Result<(HistoryPackageManifest, HashMap<String, Value>), String> {
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err(format!(
            "History package has too many entries (limit: {MAX_ARCHIVE_ENTRIES})"
        ));
    }
    let manifest_bytes = read_zip_entry_by_name(archive, MANIFEST_ENTRY, MAX_MANIFEST_BYTES)?;
    let manifest: HistoryPackageManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|error| format!("History package manifest is invalid: {error}"))?;
    if manifest.kind != PACKAGE_KIND || manifest.version != PACKAGE_VERSION {
        return Err("This ZIP is not a supported AIswitch+ Codex history package".to_string());
    }
    if manifest.sessions.len() > MAX_ARCHIVE_ENTRIES.saturating_sub(2) {
        return Err("History package contains too many session records".to_string());
    }

    let mut session_ids = HashSet::new();
    let mut file_paths = HashSet::new();
    for session in &manifest.sessions {
        validate_manifest_session(session)?;
        if !session_ids.insert(session.session_id.clone()) {
            return Err(format!(
                "History package contains duplicate session ID: {}",
                session.session_id
            ));
        }
        if !file_paths.insert(session.file_path.clone()) {
            return Err(format!(
                "History package contains duplicate session file: {}",
                session.file_path
            ));
        }
    }

    let allowed_files: HashSet<&str> = manifest
        .sessions
        .iter()
        .map(|session| session.file_path.as_str())
        .chain([MANIFEST_ENTRY, SESSION_INDEX_ENTRY])
        .collect();
    let mut total_uncompressed = 0u64;
    let mut seen_entries = HashSet::new();
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("Unable to inspect history package entry: {error}"))?;
        let name = entry.name().to_string();
        if !allowed_files.contains(name.as_str()) || !seen_entries.insert(name.clone()) {
            return Err(format!(
                "History package contains an unexpected ZIP entry: {name}"
            ));
        }
        if name != MANIFEST_ENTRY && name != SESSION_INDEX_ENTRY {
            validate_archive_session_path(&name)?;
        }
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        if total_uncompressed > MAX_UNCOMPRESSED_BYTES {
            return Err(format!(
                "History package exceeds the {} GiB uncompressed-size limit",
                MAX_UNCOMPRESSED_BYTES / 1024 / 1024 / 1024
            ));
        }
    }
    if !seen_entries.contains(MANIFEST_ENTRY) || !seen_entries.contains(SESSION_INDEX_ENTRY) {
        return Err("History package is missing its manifest or session index".to_string());
    }
    for session in &manifest.sessions {
        if !seen_entries.contains(&session.file_path) {
            return Err(format!(
                "History package is missing session file: {}",
                session.file_path
            ));
        }
    }

    let index_content = read_zip_entry_by_name(archive, SESSION_INDEX_ENTRY, MAX_INDEX_BYTES)?;
    let index_entries = parse_package_index_entries(&index_content, &session_ids)?;
    Ok((manifest, index_entries))
}

fn validate_manifest_session(session: &HistoryPackageSession) -> Result<(), String> {
    validate_session_id(&session.session_id)?;
    validate_archive_session_path(&session.file_path)?;
    if session.size_bytes == 0 || session.size_bytes > MAX_SESSION_FILE_BYTES {
        return Err(format!(
            "Invalid size for Codex session {}",
            session.session_id
        ));
    }
    if session.sha256.len() != 64
        || !session
            .sha256
            .bytes()
            .all(|value| value.is_ascii_hexdigit())
    {
        return Err(format!(
            "Invalid SHA-256 for Codex session {}",
            session.session_id
        ));
    }
    Ok(())
}

fn read_validated_session_from_archive(
    archive: &mut ZipArchive<File>,
    session: &HistoryPackageSession,
) -> Result<Vec<u8>, String> {
    let content = read_zip_entry_by_name(archive, &session.file_path, MAX_SESSION_FILE_BYTES)?;
    if content.len() as u64 != session.size_bytes {
        return Err(format!(
            "Size check failed for Codex session {}",
            session.session_id
        ));
    }
    let digest = hex_sha256(&content);
    if !digest.eq_ignore_ascii_case(&session.sha256) {
        return Err(format!(
            "Integrity check failed for Codex session {}",
            session.session_id
        ));
    }
    Ok(content)
}

fn read_zip_entry_by_name(
    archive: &mut ZipArchive<File>,
    entry_name: &str,
    limit: u64,
) -> Result<Vec<u8>, String> {
    let mut entry = archive
        .by_name(entry_name)
        .map_err(|error| format!("Unable to read history package entry {entry_name}: {error}"))?;
    if entry.size() > limit {
        return Err(format!("History package entry is too large: {entry_name}"));
    }
    let mut content = Vec::with_capacity(entry.size() as usize);
    entry
        .by_ref()
        .take(limit.saturating_add(1))
        .read_to_end(&mut content)
        .map_err(|error| format!("Unable to read history package entry {entry_name}: {error}"))?;
    if content.len() as u64 > limit {
        return Err(format!("History package entry is too large: {entry_name}"));
    }
    Ok(content)
}

fn parse_package_index_entries(
    content: &[u8],
    session_ids: &HashSet<String>,
) -> Result<HashMap<String, Value>, String> {
    let content = std::str::from_utf8(content)
        .map_err(|error| format!("History package session index is not UTF-8: {error}"))?;
    let mut entries = HashMap::new();
    for line in content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let value: Value = serde_json::from_str(line)
            .map_err(|error| format!("History package session index is invalid: {error}"))?;
        let Some(session_id) = value
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_string)
        else {
            return Err("History package session index entry is missing id".to_string());
        };
        validate_session_id(&session_id)?;
        if !value.is_object() || !session_ids.contains(&session_id) {
            return Err("History package session index has an unexpected entry".to_string());
        }
        if entries.insert(session_id.clone(), value).is_some() {
            return Err(format!(
                "History package has duplicate session-index ID: {session_id}"
            ));
        }
    }
    Ok(entries)
}

fn rewrite_session_model_provider(
    content: &[u8],
    expected_session_id: &str,
    target_provider_id: &str,
) -> Result<Vec<u8>, String> {
    let text = std::str::from_utf8(content)
        .map_err(|error| format!("Codex session is not UTF-8 JSONL: {error}"))?;
    let mut found_session_meta = false;
    let mut output = String::with_capacity(text.len().saturating_add(target_provider_id.len()));
    for line in text.lines() {
        let mut rewritten = None;
        if let Ok(mut value) = serde_json::from_str::<Value>(line) {
            if value.get("type").and_then(Value::as_str) == Some("session_meta") {
                let payload = value
                    .get_mut("payload")
                    .and_then(Value::as_object_mut)
                    .ok_or_else(|| "Codex session metadata is invalid".to_string())?;
                let session_id = payload
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .ok_or_else(|| "Codex session metadata is missing id".to_string())?;
                if session_id != expected_session_id {
                    return Err(format!(
                        "History package session ID does not match its rollout: {expected_session_id}"
                    ));
                }
                payload.insert(
                    "model_provider".to_string(),
                    Value::String(target_provider_id.to_string()),
                );
                rewritten = Some(serde_json::to_string(&value).map_err(|error| {
                    format!("Unable to update Codex session metadata: {error}")
                })?);
                found_session_meta = true;
            }
        }
        output.push_str(rewritten.as_deref().unwrap_or(line));
        output.push('\n');
    }
    if !found_session_meta {
        return Err(format!(
            "Codex session metadata is missing for {expected_session_id}"
        ));
    }
    Ok(output.into_bytes())
}

fn collect_existing_session_ids(codex_dir: &Path) -> Result<HashSet<String>, String> {
    let (files, _) = collect_session_source_files(codex_dir)?;
    let mut ids: HashSet<String> = files.into_iter().map(|file| file.session_id).collect();
    ids.extend(read_session_index_entries(&codex_dir.join(SESSION_INDEX_ENTRY))?.into_keys());
    Ok(ids)
}

fn unique_import_target_path(
    codex_dir: &Path,
    file_path: &str,
    session_id: &str,
    reserved_paths: &HashSet<PathBuf>,
) -> Result<PathBuf, String> {
    let relative_path = validate_archive_session_path(file_path)?;
    let candidate = codex_dir.join(relative_path);
    if !candidate.exists() && !reserved_paths.contains(&candidate) {
        return Ok(candidate);
    }
    let parent = candidate
        .parent()
        .ok_or_else(|| "Codex session path has no parent".to_string())?;
    let stem = candidate
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Codex session path has an invalid filename".to_string())?;
    let session_slug = session_id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect::<String>();
    for attempt in 1..=1000_u32 {
        let path = parent.join(format!("{stem}-import-{session_slug}-{attempt}.jsonl"));
        if !path.exists() && !reserved_paths.contains(&path) {
            return Ok(path);
        }
    }
    Err("Unable to allocate a safe path for the imported Codex session".to_string())
}

fn build_merged_index_content(
    original_content: &Option<String>,
    imports: &[PlannedImport],
) -> Result<Option<String>, String> {
    let mut additional_lines = Vec::new();
    for import in imports {
        let Some(mut entry) = import.session_index_entry.clone() else {
            continue;
        };
        let object = entry
            .as_object_mut()
            .ok_or_else(|| "Imported Codex session-index entry is invalid".to_string())?;
        object.insert("id".to_string(), Value::String(import.session_id.clone()));
        additional_lines.push(serde_json::to_string(&entry).map_err(|error| {
            format!("Unable to serialize imported session-index entry: {error}")
        })?);
    }
    if additional_lines.is_empty() {
        return Ok(original_content.clone());
    }
    let mut output = original_content.clone().unwrap_or_default();
    if !output.is_empty() && !output.ends_with('\n') {
        output.push('\n');
    }
    output.push_str(&additional_lines.join("\n"));
    output.push('\n');
    Ok(Some(output))
}

fn backup_session_index(
    app_config_dir: &Path,
    original_content: Option<&str>,
) -> Result<PathBuf, String> {
    let parent = app_config_dir
        .join("backups")
        .join("codex-history-import-v1");
    fs::create_dir_all(&parent).map_err(|error| {
        format!(
            "Unable to create Codex history import backup directory {}: {error}",
            parent.display()
        )
    })?;
    let backup_dir =
        unique_directory_path(&parent, &Local::now().format("%Y%m%d_%H%M%S").to_string())?;
    fs::create_dir(&backup_dir).map_err(|error| {
        format!(
            "Unable to create Codex history import backup {}: {error}",
            backup_dir.display()
        )
    })?;
    let backup_index_path = backup_dir.join(SESSION_INDEX_ENTRY);
    if let Err(error) = atomic_write(
        &backup_index_path,
        original_content.unwrap_or_default().as_bytes(),
    ) {
        let _ = fs::remove_dir_all(&backup_dir);
        return Err(format!("Unable to back up Codex session index: {error}"));
    }
    let metadata = serde_json::to_vec_pretty(&serde_json::json!({
        "sessionIndexExisted": original_content.is_some(),
        "createdAt": Utc::now().to_rfc3339(),
    }))
    .map_err(|error| format!("Unable to write Codex history backup metadata: {error}"))?;
    if let Err(error) = atomic_write(&backup_dir.join("manifest.json"), &metadata) {
        let _ = fs::remove_dir_all(&backup_dir);
        return Err(format!(
            "Unable to write Codex history backup metadata: {error}"
        ));
    }
    Ok(backup_dir)
}

fn read_optional_file(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let metadata = fs::metadata(path)
        .map_err(|error| format!("Unable to inspect {}: {error}", path.display()))?;
    if metadata.len() > MAX_INDEX_BYTES {
        return Err(format!(
            "Codex session index exceeds the {} MiB limit: {}",
            MAX_INDEX_BYTES / 1024 / 1024,
            path.display()
        ));
    }
    fs::read_to_string(path)
        .map(Some)
        .map_err(|error| format!("Unable to read {}: {error}", path.display()))
}

fn restore_optional_file(path: &Path, content: Option<&str>) -> Result<(), String> {
    match content {
        Some(content) => atomic_write(path, content.as_bytes())
            .map_err(|error| format!("Unable to restore {}: {error}", path.display())),
        None if path.exists() => fs::remove_file(path)
            .map_err(|error| format!("Unable to remove {}: {error}", path.display())),
        None => Ok(()),
    }
}

fn cleanup_imported_files(paths: &[PathBuf]) {
    for path in paths.iter().rev() {
        if let Err(error) = fs::remove_file(path) {
            log::warn!(
                "Unable to remove failed Codex history import file {}: {error}",
                path.display()
            );
        }
    }
}

fn validate_archive_session_path(path: &str) -> Result<PathBuf, String> {
    if path.len() > MAX_SESSION_PATH_LENGTH || path.contains('\\') {
        return Err("Codex history package has an invalid session path".to_string());
    }
    let parsed = Path::new(path);
    let mut components = parsed.components();
    let first = components
        .next()
        .and_then(|component| match component {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .ok_or_else(|| "Codex history package has an invalid session path".to_string())?;
    if first != "sessions" && first != "archived_sessions" {
        return Err("Codex history package may only contain session files".to_string());
    }
    let mut normalized = PathBuf::from(first);
    let mut depth = 1usize;
    for component in components {
        let Component::Normal(value) = component else {
            return Err("Codex history package has an unsafe session path".to_string());
        };
        depth += 1;
        if depth > 12 {
            return Err("Codex history package session path is too deep".to_string());
        }
        normalized.push(value);
    }
    if normalized.extension().and_then(|value| value.to_str()) != Some("jsonl") || depth < 2 {
        return Err("Codex history package has an invalid session filename".to_string());
    }
    Ok(normalized)
}

fn normalize_session_path(path: &Path) -> Result<String, String> {
    let normalized = validate_archive_session_path(&path.to_string_lossy().replace('\\', "/"))?;
    Ok(normalized.to_string_lossy().replace('\\', "/"))
}

fn validate_session_id(session_id: &str) -> Result<(), String> {
    if session_id.is_empty()
        || session_id.len() > MAX_SESSION_ID_LENGTH
        || session_id.chars().any(char::is_control)
    {
        return Err("Codex history package has an invalid session ID".to_string());
    }
    Ok(())
}

fn sha256_file(path: &Path) -> Result<(u64, String), String> {
    let file = crate::codex_rollout_file::open_reader(path)
        .map_err(|error| format!("Unable to open {} for hashing: {error}", path.display()))?;
    let mut reader = BufReader::new(file);
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    let mut size = 0_u64;
    loop {
        let read = reader
            .read(&mut buffer)
            .map_err(|error| format!("Unable to hash {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        size = size.saturating_add(read as u64);
        hash.update(&buffer[..read]);
    }
    Ok((size, format!("{:x}", hash.finalize())))
}

fn hex_sha256(content: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(content);
    format!("{:x}", hash.finalize())
}

fn temporary_sibling_path(path: &Path, prefix: &str) -> Result<PathBuf, String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Path has no parent: {}", path.display()))?;
    unique_path(
        parent,
        prefix,
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("tmp"),
    )
}

fn unique_directory_path(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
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
        "Unable to allocate a unique directory under {}",
        parent.display()
    ))
}

fn unique_path(parent: &Path, prefix: &str, extension: &str) -> Result<PathBuf, String> {
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("Unable to create a temporary file name: {error}"))?
        .as_nanos();
    for attempt in 0..100_u32 {
        let candidate = parent.join(format!(
            ".{prefix}-{timestamp}-{}-{attempt}.{extension}",
            std::process::id()
        ));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(format!(
        "Unable to allocate a temporary path under {}",
        parent.display()
    ))
}

fn replace_file(temporary_path: &Path, destination: &Path) -> Result<(), String> {
    #[cfg(windows)]
    if destination.exists() {
        fs::remove_file(destination).map_err(|error| {
            format!(
                "Unable to replace existing history export {}: {error}",
                destination.display()
            )
        })?;
    }
    fs::rename(temporary_path, destination).map_err(|error| {
        format!(
            "Unable to finalize history export {}: {error}",
            destination.display()
        )
    })
}

fn ensure_codex_is_not_running() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("tasklist");
        cmd.args(["/FI", "IMAGENAME eq codex.exe", "/NH"]);
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let output = cmd
            .output()
            .map_err(|error| format!("Unable to inspect Codex processes: {error}"))?;
        if String::from_utf8_lossy(&output.stdout)
            .to_ascii_lowercase()
            .contains("codex.exe")
        {
            return Err("Close Codex before importing history".to_string());
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if Command::new("pgrep")
            .args(["-x", "codex"])
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
        {
            return Err("Close Codex before importing history".to_string());
        }
    }
    Ok(())
}

fn rebuild_thread_metadata(codex_dir: &Path) -> Result<(), String> {
    let mut command = build_codex_app_server_command()?;
    command
        .args(["app-server", "--listen", "stdio://"])
        .env("CODEX_HOME", codex_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("Unable to start Codex app-server: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Unable to read Codex app-server output".to_string())?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Unable to write to Codex app-server".to_string())?;
    let stderr = child.stderr.take();
    let (sender, receiver) = mpsc::channel();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = sender.send(line);
        }
    });
    let stderr_reader = stderr.map(|stderr| {
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log::warn!("Codex app-server stderr while rebuilding history metadata: {line}");
            }
        })
    });

    let result = (|| {
        send_app_server_request(
            &mut stdin,
            serde_json::json!({
                "method": "initialize",
                "id": 1,
                "params": {
                    "clientInfo": { "name": "aiswitch-plus", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": null,
                },
            }),
        )?;
        wait_for_app_server_response(&receiver, 1)?;
        send_app_server_request(
            &mut stdin,
            serde_json::json!({
                "method": "thread/list",
                "id": 2,
                "params": {
                    "cursor": null,
                    "limit": 1,
                    "sortKey": "updated_at",
                    "sortDirection": "desc",
                    "modelProviders": null,
                    "sourceKinds": [],
                    "archived": false,
                },
            }),
        )?;
        wait_for_app_server_response(&receiver, 2)
    })();
    finish_child(&mut child);
    let _ = reader.join();
    if let Some(stderr_reader) = stderr_reader {
        let _ = stderr_reader.join();
    }
    result
}

fn build_codex_app_server_command() -> Result<Command, String> {
    if let Some(executable) = std::env::var_os("CODEX_APP_SERVER_EXECUTABLE") {
        if !executable.is_empty() {
            return Ok(Command::new(executable));
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut where_cmd = Command::new("where.exe");
        where_cmd.arg("codex");
        {
            use std::os::windows::process::CommandExt;
            where_cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let candidates = where_cmd
            .output()
            .ok()
            .map(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .map(PathBuf::from)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for candidate in candidates {
            if candidate
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.eq_ignore_ascii_case("codex.exe"))
                .unwrap_or(false)
                && candidate
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|value| value.to_str())
                    .map(|value| value.eq_ignore_ascii_case("resources"))
                    .unwrap_or(false)
                && candidate.exists()
            {
                return Ok(Command::new(candidate));
            }
        }
    }
    // The npm CLI also implements app-server. Let PATH resolve it when a
    // Microsoft Store resource executable is unavailable.
    Ok(Command::new("codex"))
}

fn send_app_server_request(stdin: &mut impl Write, request: Value) -> Result<(), String> {
    let serialized = serde_json::to_string(&request)
        .map_err(|error| format!("Unable to serialize Codex app-server request: {error}"))?;
    stdin
        .write_all(serialized.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush())
        .map_err(|error| format!("Unable to call Codex app-server: {error}"))
}

fn wait_for_app_server_response(
    receiver: &mpsc::Receiver<String>,
    request_id: i64,
) -> Result<(), String> {
    loop {
        let line = receiver
            .recv_timeout(APP_SERVER_RESPONSE_TIMEOUT)
            .map_err(|_| format!("Codex app-server timed out while rebuilding history metadata (id={request_id})"))?;
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("id").and_then(Value::as_i64) != Some(request_id) {
            continue;
        }
        if let Some(error) = value.get("error") {
            return Err(format!(
                "Codex app-server rejected metadata rebuild: {error}"
            ));
        }
        return value
            .get("result")
            .is_some()
            .then_some(())
            .ok_or_else(|| "Codex app-server returned an invalid response".to_string());
    }
}

fn finish_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use tempfile::tempdir;

    fn write_session(path: &Path, session_id: &str, provider: &str, message: &str) {
        fs::create_dir_all(path.parent().expect("session parent")).expect("create session parent");
        fs::write(
            path,
            format!(
                "{{\"timestamp\":\"2026-08-07T01:02:03Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{session_id}\",\"cwd\":\"D:/project\",\"model_provider\":\"{provider}\"}}}}\n{{\"timestamp\":\"2026-08-07T01:02:04Z\",\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":\"{message}\"}}}}\n"
            ),
        )
        .expect("write session");
    }

    #[test]
    fn exports_and_imports_history_without_credentials_or_overwrites() {
        let source = tempdir().expect("source tempdir");
        let target = tempdir().expect("target tempdir");
        let app_config = tempdir().expect("app-config tempdir");
        let export_path = source.path().join("codex-history.zip");
        let source_active = source.path().join("sessions/2026/08/07/active.jsonl");
        let source_archived = source
            .path()
            .join("archived_sessions/2026/08/06/archived.jsonl");
        write_session(&source_active, "session-active", "openai", "active");
        write_session(&source_archived, "session-archived", "openai", "archived");
        fs::write(source.path().join("auth.json"), "do-not-export").expect("write auth");
        fs::write(
            source.path().join(SESSION_INDEX_ENTRY),
            "{\"id\":\"session-active\",\"thread_name\":\"Active\"}\n{\"id\":\"session-archived\",\"thread_name\":\"Archived\"}\n{\"id\":\"not-exported\",\"thread_name\":\"Other\"}\n",
        )
        .expect("write source index");

        let exported = export_codex_history_from_dir(source.path(), &export_path, None)
            .expect("export history");
        assert_eq!(exported.exported_session_count, 2);
        let mut archive =
            ZipArchive::new(File::open(&export_path).expect("open export")).expect("open zip");
        let names = (0..archive.len())
            .map(|index| {
                archive
                    .by_index(index)
                    .expect("zip entry")
                    .name()
                    .to_string()
            })
            .collect::<BTreeSet<_>>();
        assert!(names.contains("sessions/2026/08/07/active.jsonl"));
        assert!(names.contains("archived_sessions/2026/08/06/archived.jsonl"));
        assert!(names.contains(SESSION_INDEX_ENTRY));
        assert!(names.contains(MANIFEST_ENTRY));
        assert!(!names.iter().any(|name| name.contains("auth")));
        drop(archive);

        write_session(
            &target.path().join("sessions/existing.jsonl"),
            "session-active",
            "custom",
            "local",
        );
        fs::write(
            target.path().join(SESSION_INDEX_ENTRY),
            "{\"id\":\"session-active\",\"thread_name\":\"Local\"}\n",
        )
        .expect("write target index");

        let imported = import_codex_history_from_dir(
            target.path(),
            &export_path,
            "custom",
            app_config.path(),
            None,
        )
        .expect("import history");
        assert_eq!(imported.imported_session_count, 1);
        assert_eq!(imported.skipped_session_count, 1);
        assert!(imported.backup_dir.is_some());
        let imported_path = target
            .path()
            .join("archived_sessions/2026/08/06/archived.jsonl");
        let imported_content = fs::read_to_string(&imported_path).expect("read imported session");
        assert!(imported_content.contains("\"model_provider\":\"custom\""));
        assert_eq!(
            read_session_meta_basics(&target.path().join("sessions/existing.jsonl"))
                .expect("read existing"),
            Some(("session-active".to_string(), Some("D:/project".to_string())))
        );
        let target_index =
            fs::read_to_string(target.path().join(SESSION_INDEX_ENTRY)).expect("target index");
        assert!(target_index.contains("\"id\":\"session-active\""));
        assert!(target_index.contains("\"id\":\"session-archived\""));
    }

    #[test]
    fn rejects_unsafe_history_paths() {
        assert!(validate_archive_session_path("../auth.json").is_err());
        assert!(validate_archive_session_path("sessions/../../auth.jsonl").is_err());
        assert!(validate_archive_session_path("sessions\\escape.jsonl").is_err());
        assert!(validate_archive_session_path("auth.json").is_err());
        assert!(validate_archive_session_path("sessions/2026/08/valid.jsonl").is_ok());
    }

    #[test]
    fn rewrites_only_session_metadata_provider() {
        let content = b"{\"type\":\"session_meta\",\"payload\":{\"id\":\"session-1\",\"model_provider\":\"openai\"}}\n{\"type\":\"response_item\",\"payload\":{\"content\":\"unchanged\"}}\n";
        let rewritten = rewrite_session_model_provider(content, "session-1", "custom")
            .expect("rewrite provider");
        let rewritten = String::from_utf8(rewritten).expect("utf8");
        assert!(rewritten.contains("\"model_provider\":\"custom\""));
        assert!(rewritten.contains("\"content\":\"unchanged\""));
    }

    #[test]
    fn exports_only_selected_sessions() {
        let source = tempdir().expect("source tempdir");
        write_session(
            &source.path().join("sessions/2026/08/07/a.jsonl"),
            "session-a",
            "openai",
            "a",
        );
        write_session(
            &source.path().join("sessions/2026/08/07/b.jsonl"),
            "session-b",
            "openai",
            "b",
        );
        let export_path = source.path().join("selected.zip");

        let exported = export_codex_history_from_dir(
            source.path(),
            &export_path,
            Some(HashSet::from(["session-b".to_string()])),
        )
        .expect("export selected");

        assert_eq!(exported.exported_session_count, 1);
        let mut archive =
            ZipArchive::new(File::open(&export_path).expect("open export")).expect("open zip");
        let names = (0..archive.len())
            .map(|index| {
                archive
                    .by_index(index)
                    .expect("zip entry")
                    .name()
                    .to_string()
            })
            .collect::<BTreeSet<_>>();
        assert!(names.contains("sessions/2026/08/07/b.jsonl"));
        assert!(!names.contains("sessions/2026/08/07/a.jsonl"));
    }

    #[test]
    fn preview_classifies_ready_duplicate_and_conflict() {
        let source = tempdir().expect("source tempdir");
        let target = tempdir().expect("target tempdir");
        write_session(
            &source.path().join("sessions/2026/08/07/same.jsonl"),
            "session-same",
            "openai",
            "same",
        );
        write_session(
            &source.path().join("sessions/2026/08/07/diff.jsonl"),
            "session-diff",
            "openai",
            "original",
        );
        write_session(
            &source.path().join("sessions/2026/08/07/new.jsonl"),
            "session-new",
            "openai",
            "new",
        );
        let export_path = source.path().join("history.zip");
        export_codex_history_from_dir(source.path(), &export_path, None).expect("export");

        // duplicate: identical bytes; conflict: same id, different content
        write_session(
            &target.path().join("sessions/2026/08/07/same.jsonl"),
            "session-same",
            "openai",
            "same",
        );
        write_session(
            &target.path().join("sessions/2026/08/07/diff.jsonl"),
            "session-diff",
            "openai",
            "changed",
        );

        let preview =
            preview_codex_history_import_from_dir(target.path(), &export_path).expect("preview");
        assert_eq!(preview.sessions.len(), 3);
        assert_eq!(preview.importable_session_count, 1);
        let status_of = |id: &str| {
            preview
                .sessions
                .iter()
                .find(|session| session.session_id == id)
                .map(|session| session.status.as_str())
                .expect("session in preview")
        };
        assert_eq!(status_of("session-same"), "duplicate");
        assert_eq!(status_of("session-diff"), "conflict");
        assert_eq!(status_of("session-new"), "ready");
    }

    #[test]
    fn imports_only_selected_sessions_and_restores_mtime() {
        let source = tempdir().expect("source tempdir");
        let target = tempdir().expect("target tempdir");
        let app_config = tempdir().expect("app-config tempdir");
        let source_a = source.path().join("sessions/2026/08/07/a.jsonl");
        write_session(&source_a, "session-a", "openai", "a");
        write_session(
            &source.path().join("sessions/2026/08/07/b.jsonl"),
            "session-b",
            "openai",
            "b",
        );
        let source_mtime = fs::metadata(&source_a)
            .and_then(|metadata| metadata.modified())
            .expect("source mtime");
        let export_path = source.path().join("history.zip");
        export_codex_history_from_dir(source.path(), &export_path, None).expect("export");

        let imported = import_codex_history_from_dir(
            target.path(),
            &export_path,
            "custom",
            app_config.path(),
            Some(HashSet::from(["session-a".to_string()])),
        )
        .expect("import selected");

        assert_eq!(imported.imported_session_count, 1);
        let imported_a = target.path().join("sessions/2026/08/07/a.jsonl");
        assert!(imported_a.exists());
        assert!(!target.path().join("sessions/2026/08/07/b.jsonl").exists());
        let imported_mtime = fs::metadata(&imported_a)
            .and_then(|metadata| metadata.modified())
            .expect("imported mtime");
        assert_eq!(
            imported_mtime
                .duration_since(std::time::UNIX_EPOCH)
                .expect("mtime epoch")
                .as_secs(),
            source_mtime
                .duration_since(std::time::UNIX_EPOCH)
                .expect("source epoch")
                .as_secs()
        );
    }

    #[test]
    fn manifest_without_display_metadata_still_deserializes() {
        let raw = r#"{
            "kind": "aiswitch-codex-history",
            "version": 1,
            "exportedAt": "2026-08-07T01:02:03Z",
            "sessions": [{
                "sessionId": "session-1",
                "filePath": "sessions/2026/08/07/a.jsonl",
                "sizeBytes": 10,
                "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            }]
        }"#;
        let manifest: HistoryPackageManifest =
            serde_json::from_str(raw).expect("legacy manifest parses");
        assert_eq!(manifest.sessions.len(), 1);
        assert_eq!(manifest.sessions[0].title, None);
        assert_eq!(manifest.sessions[0].updated_at, None);
    }
}

fn read_session_bytes(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    crate::codex_rollout_file::open_reader(path)?
        .take(MAX_SESSION_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_SESSION_FILE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "Session exceeds export limit",
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod upstream_compression_tests {
    use super::*;

    #[test]
    fn compressed_sessions_round_trip_without_exporting_machine_credentials() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let app_data = tempfile::tempdir().unwrap();
        let packages = tempfile::tempdir().unwrap();
        let compressed = source.path().join("sessions/rollout-compressed.jsonl.zst");
        fs::create_dir_all(compressed.parent().unwrap()).unwrap();
        let content = b"{\"type\":\"session_meta\",\"payload\":{\"id\":\"compressed-session\",\"model_provider\":\"openai\",\"cwd\":\"D:/project\"}}\n{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":\"preserve conversation\"}}\n";
        fs::write(
            &compressed,
            zstd::stream::encode_all(content.as_slice(), 1).unwrap(),
        )
        .unwrap();
        fs::write(source.path().join("auth.json"), "machine-secret").unwrap();
        let archive_path = packages.path().join("history.zip");
        let exported = export_codex_history_from_dir(source.path(), &archive_path, None).unwrap();
        assert_eq!(exported.exported_session_count, 1);
        let mut archive = ZipArchive::new(File::open(&archive_path).unwrap()).unwrap();
        let mut exported_content = Vec::new();
        archive
            .by_name("sessions/rollout-compressed.jsonl")
            .unwrap()
            .read_to_end(&mut exported_content)
            .unwrap();
        assert_eq!(exported_content, content);
        assert!(archive.by_name("auth.json").is_err());
        drop(archive);
        let imported = import_codex_history_from_dir(
            target.path(),
            &archive_path,
            "openai",
            app_data.path(),
            None,
        )
        .unwrap();
        assert_eq!(imported.imported_session_count, 1);
        assert_eq!(
            fs::read(target.path().join("sessions/rollout-compressed.jsonl")).unwrap(),
            content
        );
        assert!(compressed.exists());
        assert!(!target.path().join("auth.json").exists());
        let duplicate =
            preview_codex_history_import_from_dir(source.path(), &archive_path).unwrap();
        assert_eq!(duplicate.importable_session_count, 0);
    }
}
