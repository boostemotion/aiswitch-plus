#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexSessionVisibilityRepairResult {
    pub target_provider_id: String,
    pub repaired_jsonl_files: usize,
    pub repaired_state_rows: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryExportResult {
    pub exported_session_count: usize,
    pub skipped_session_file_count: usize,
    pub export_path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexHistoryImportResult {
    pub imported_session_count: usize,
    pub skipped_session_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_dir: Option<String>,
    pub target_provider_id: String,
    pub metadata_rebuilt: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata_rebuild_error: Option<String>,
}

/// Export local Codex conversation records without auth or provider settings.
/// When `sessionIds` is given, only those sessions are packaged.
#[tauri::command]
pub async fn export_codex_history(
    #[allow(non_snake_case)] filePath: String,
    #[allow(non_snake_case)] sessionIds: Option<Vec<String>>,
) -> Result<CodexHistoryExportResult, String> {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        crate::codex_history_transfer::export_codex_history(&filePath, sessionIds)
    })
    .await
    .map_err(|error| error.to_string())??;

    Ok(CodexHistoryExportResult {
        exported_session_count: outcome.exported_session_count,
        skipped_session_file_count: outcome.skipped_session_file_count,
        export_path: outcome.export_path,
    })
}

/// Inspect a Codex history package and classify each session against the
/// current Codex home (ready / duplicate / conflict / invalid).
#[tauri::command]
pub async fn preview_codex_history_import(
    #[allow(non_snake_case)] filePath: String,
) -> Result<crate::codex_history_transfer::CodexHistoryImportPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::codex_history_transfer::preview_codex_history_import(&filePath)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Import a portable Codex history package into the active Codex home.
/// When `sessionIds` is given, only those sessions are imported.
#[tauri::command]
pub async fn import_codex_history(
    #[allow(non_snake_case)] filePath: String,
    #[allow(non_snake_case)] sessionIds: Option<Vec<String>>,
) -> Result<CodexHistoryImportResult, String> {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        crate::codex_history_transfer::import_codex_history(&filePath, sessionIds)
    })
    .await
    .map_err(|error| error.to_string())??;

    Ok(CodexHistoryImportResult {
        imported_session_count: outcome.imported_session_count,
        skipped_session_count: outcome.skipped_session_count,
        backup_dir: outcome.backup_dir,
        target_provider_id: outcome.target_provider_id,
        metadata_rebuilt: outcome.metadata_rebuilt,
        metadata_rebuild_error: outcome.metadata_rebuild_error,
    })
}

/// Repair local Codex history records so they are visible to the currently
/// configured model provider. Conversation content and auth files are not changed.
#[tauri::command]
pub async fn repair_codex_session_visibility() -> Result<CodexSessionVisibilityRepairResult, String>
{
    let outcome = tauri::async_runtime::spawn_blocking(|| {
        crate::codex_history_migration::repair_codex_session_visibility()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    Ok(CodexSessionVisibilityRepairResult {
        target_provider_id: outcome.target_provider_id,
        repaired_jsonl_files: outcome.repaired_jsonl_files,
        repaired_state_rows: outcome.repaired_state_rows,
        backup_dir: outcome
            .backup_dir
            .map(|path| path.to_string_lossy().to_string()),
    })
}

use tauri_plugin_dialog::DialogExt;
#[tauri::command]
pub async fn save_zip_file_dialog<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    #[allow(non_snake_case)] defaultName: String,
) -> Result<Option<String>, String> {
    let dialog = app.dialog();
    let result = dialog
        .file()
        .add_filter("ZIP", &["zip"])
        .set_file_name(&defaultName)
        .blocking_save_file();

    Ok(result.map(|p| p.to_string()))
}
