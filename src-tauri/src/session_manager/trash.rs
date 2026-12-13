use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const TRASH_VERSION_DIR: &str = "session-trash/v1";
const MANIFEST_FILENAME: &str = "manifest.json";
const PAYLOAD_FILENAME: &str = "payload";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashManifest {
    id: String,
    provider_id: String,
    session_id: String,
    source_path: PathBuf,
    deleted_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashedSession {
    pub id: String,
    pub provider_id: String,
    pub session_id: String,
    pub source_path: String,
    pub deleted_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSessionRequest {
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSessionOutcome {
    pub id: String,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn trash_root() -> PathBuf {
    crate::config::get_app_config_dir().join(TRASH_VERSION_DIR)
}

pub fn move_to_trash(
    provider_id: &str,
    session_id: &str,
    source_path: &Path,
) -> Result<(), String> {
    move_to_trash_in_root(&trash_root(), provider_id, session_id, source_path)
}

fn move_to_trash_in_root(
    root: &Path,
    provider_id: &str,
    session_id: &str,
    source_path: &Path,
) -> Result<(), String> {
    let id = Uuid::new_v4().to_string();
    let entry_dir = root.join(&id);
    let payload_path = entry_dir.join(PAYLOAD_FILENAME);
    fs::create_dir_all(&entry_dir)
        .map_err(|e| format!("Failed to create session trash entry: {e}"))?;

    let manifest = TrashManifest {
        id,
        provider_id: provider_id.to_string(),
        session_id: session_id.to_string(),
        source_path: source_path.to_path_buf(),
        deleted_at: Utc::now().timestamp_millis(),
    };
    write_manifest(&entry_dir, &manifest)?;

    if let Err(error) = move_path(source_path, &payload_path) {
        let _ = fs::remove_dir_all(&entry_dir);
        return Err(error);
    }

    Ok(())
}

pub fn list_trashed_sessions() -> Result<Vec<TrashedSession>, String> {
    list_trashed_sessions_in_root(&trash_root())
}

fn list_trashed_sessions_in_root(root: &Path) -> Result<Vec<TrashedSession>, String> {
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut sessions = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| format!("Failed to read session trash: {e}"))? {
        let entry = entry.map_err(|e| format!("Failed to read session trash entry: {e}"))?;
        let entry_dir = entry.path();
        if !entry_dir.is_dir() || Uuid::parse_str(&entry.file_name().to_string_lossy()).is_err() {
            continue;
        }
        let manifest = match read_manifest(&entry_dir) {
            Ok(manifest) => manifest,
            Err(error) => {
                log::warn!(
                    "Ignoring invalid session trash entry {}: {error}",
                    entry_dir.display()
                );
                continue;
            }
        };
        if !entry_dir.join(PAYLOAD_FILENAME).exists() {
            continue;
        }
        sessions.push(TrashedSession {
            id: manifest.id,
            provider_id: manifest.provider_id,
            session_id: manifest.session_id,
            source_path: manifest.source_path.display().to_string(),
            deleted_at: manifest.deleted_at,
        });
    }
    sessions.sort_by_key(|entry| Reverse(entry.deleted_at));
    Ok(sessions)
}

pub fn restore_sessions(
    requests: &[RestoreSessionRequest],
    validate_destination: impl Fn(&str, &Path) -> Result<(), String>,
) -> Vec<RestoreSessionOutcome> {
    let root = trash_root();
    requests
        .iter()
        .map(|request| {
            let result = restore_session_in_root(&root, &request.id, &validate_destination);
            RestoreSessionOutcome {
                id: request.id.clone(),
                success: result.is_ok(),
                error: result.err(),
            }
        })
        .collect()
}

fn delete_trashed_session_in_root(root: &Path, id: &str) -> Result<(), String> {
    let id = Uuid::parse_str(id)
        .map_err(|_| "Invalid session trash entry ID".to_string())?
        .to_string();
    let entry_dir = root.join(id);
    // Validate the entry before deleting so a malformed path can never wipe
    // anything outside the trash root.
    read_manifest(&entry_dir)?;
    fs::remove_dir_all(&entry_dir)
        .map_err(|e| format!("Failed to delete session trash entry: {e}"))?;
    Ok(())
}

fn delete_trashed_sessions_in_root(root: &Path, ids: &[String]) -> Vec<RestoreSessionOutcome> {
    ids.iter()
        .map(|id| {
            let result = delete_trashed_session_in_root(root, id);
            RestoreSessionOutcome {
                id: id.clone(),
                success: result.is_ok(),
                error: result.err(),
            }
        })
        .collect()
}

pub fn delete_trashed_sessions(requests: &[RestoreSessionRequest]) -> Vec<RestoreSessionOutcome> {
    let root = trash_root();
    let ids: Vec<String> = requests.iter().map(|request| request.id.clone()).collect();
    delete_trashed_sessions_in_root(&root, &ids)
}

fn restore_session_in_root(
    root: &Path,
    id: &str,
    validate_destination: &impl Fn(&str, &Path) -> Result<(), String>,
) -> Result<(), String> {
    let id = Uuid::parse_str(id)
        .map_err(|_| "Invalid session trash entry ID".to_string())?
        .to_string();
    let entry_dir = root.join(id);
    let manifest = read_manifest(&entry_dir)?;
    let payload_path = entry_dir.join(PAYLOAD_FILENAME);
    if !payload_path.exists() {
        return Err("Session trash payload is missing".to_string());
    }
    if manifest.source_path.exists() {
        return Err(format!(
            "Refusing to restore because the original path already exists: {}",
            manifest.source_path.display()
        ));
    }
    validate_destination(&manifest.provider_id, &manifest.source_path)?;
    let parent = manifest
        .source_path
        .parent()
        .ok_or_else(|| "Session source path has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create session source directory: {e}"))?;
    move_path(&payload_path, &manifest.source_path)?;
    fs::remove_dir_all(&entry_dir)
        .map_err(|e| format!("Session restored but failed to remove trash metadata: {e}"))?;
    Ok(())
}

fn write_manifest(entry_dir: &Path, manifest: &TrashManifest) -> Result<(), String> {
    let content = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Failed to serialize session trash manifest: {e}"))?;
    fs::write(entry_dir.join(MANIFEST_FILENAME), content)
        .map_err(|e| format!("Failed to write session trash manifest: {e}"))
}

fn read_manifest(entry_dir: &Path) -> Result<TrashManifest, String> {
    let content = fs::read(entry_dir.join(MANIFEST_FILENAME))
        .map_err(|e| format!("Failed to read session trash manifest: {e}"))?;
    let manifest: TrashManifest = serde_json::from_slice(&content)
        .map_err(|e| format!("Invalid session trash manifest: {e}"))?;
    let entry_id = entry_dir
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Invalid session trash entry directory".to_string())?;
    if manifest.id != entry_id || Uuid::parse_str(&manifest.id).is_err() {
        return Err("Session trash manifest ID does not match its entry".to_string());
    }
    Ok(manifest)
}

fn move_path(source: &Path, destination: &Path) -> Result<(), String> {
    if destination.exists() {
        return Err(format!(
            "Session trash destination already exists: {}",
            destination.display()
        ));
    }
    match fs::rename(source, destination) {
        Ok(()) => Ok(()),
        Err(rename_error) => {
            copy_path(source, destination)?;
            remove_path(source)?;
            log::debug!(
                "Moved session across filesystems by copy/remove after rename failed: {rename_error}"
            );
            Ok(())
        }
    }
}

fn copy_path(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source)
        .map_err(|e| format!("Failed to inspect session path {}: {e}", source.display()))?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "Refusing to move symbolic link in session data: {}",
            source.display()
        ));
    }
    if metadata.is_file() {
        fs::copy(source, destination)
            .map_err(|e| format!("Failed to copy session file {}: {e}", source.display()))?;
        return Ok(());
    }
    if !metadata.is_dir() {
        return Err(format!(
            "Unsupported session path type: {}",
            source.display()
        ));
    }
    fs::create_dir(destination).map_err(|e| {
        format!(
            "Failed to create session directory {}: {e}",
            destination.display()
        )
    })?;
    for entry in
        fs::read_dir(source).map_err(|e| format!("Failed to read session directory: {e}"))?
    {
        let entry = entry.map_err(|e| format!("Failed to read session directory entry: {e}"))?;
        copy_path(&entry.path(), &destination.join(entry.file_name()))?;
    }
    Ok(())
}

fn remove_path(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|e| {
        format!(
            "Failed to remove original session path {}: {e}",
            path.display()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn moves_and_restores_a_session_across_roots() {
        let source_root = tempdir().expect("source root");
        let trash_root = tempdir().expect("trash root");
        let source = source_root.path().join("nested/session.jsonl");
        fs::create_dir_all(source.parent().unwrap()).expect("create parent");
        fs::write(&source, "history").expect("write session");

        move_to_trash_in_root(trash_root.path(), "codex", "session-1", &source)
            .expect("move to trash");
        assert!(!source.exists());
        let entries = list_trashed_sessions_in_root(trash_root.path()).expect("list trash");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].session_id, "session-1");

        restore_session_in_root(trash_root.path(), &entries[0].id, &|provider, path| {
            assert_eq!(provider, "codex");
            assert!(path.starts_with(source_root.path()));
            Ok(())
        })
        .expect("restore session");
        assert_eq!(
            fs::read_to_string(&source).expect("read restored"),
            "history"
        );
        assert!(list_trashed_sessions_in_root(trash_root.path())
            .expect("list after restore")
            .is_empty());
    }

    #[test]
    fn delete_permanently_removes_trash_entry() {
        let source_root = tempdir().expect("source root");
        let trash_root = tempdir().expect("trash root");
        let source = source_root.path().join("session.jsonl");
        fs::write(&source, "history").expect("write session");
        move_to_trash_in_root(trash_root.path(), "codex", "session-1", &source)
            .expect("move to trash");
        let entry = list_trashed_sessions_in_root(trash_root.path())
            .expect("list trash")
            .pop()
            .expect("entry");

        let outcomes =
            delete_trashed_sessions_in_root(trash_root.path(), std::slice::from_ref(&entry.id));
        assert!(outcomes[0].success, "delete must succeed");
        assert!(list_trashed_sessions_in_root(trash_root.path())
            .expect("list after delete")
            .is_empty());
        assert!(!source.exists());
    }

    #[test]
    fn delete_rejects_invalid_entry_ids() {
        let trash_root = tempdir().expect("trash root");
        let outcomes = delete_trashed_sessions_in_root(trash_root.path(), &["../../etc".into()]);
        assert!(!outcomes[0].success);
    }

    #[test]
    fn restore_refuses_to_overwrite_existing_session() {
        let source_root = tempdir().expect("source root");
        let trash_root = tempdir().expect("trash root");
        let source = source_root.path().join("session.jsonl");
        fs::write(&source, "old").expect("write session");
        move_to_trash_in_root(trash_root.path(), "codex", "session-1", &source)
            .expect("move to trash");
        fs::write(&source, "new").expect("write replacement");
        let entry = list_trashed_sessions_in_root(trash_root.path())
            .expect("list trash")
            .pop()
            .expect("entry");

        let error = restore_session_in_root(trash_root.path(), &entry.id, &|_, _| Ok(()))
            .expect_err("must reject overwrite");
        assert!(error.contains("already exists"));
        assert_eq!(
            fs::read_to_string(&source).expect("read replacement"),
            "new"
        );
    }
}
