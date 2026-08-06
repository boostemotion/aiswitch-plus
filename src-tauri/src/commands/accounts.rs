use std::{collections::HashSet, path::PathBuf};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::{
    accounts::{
        check_account_health, create_import_preview, encrypt_secret, load_or_create_account_key,
        AccountFileSelectionState, AccountImportPreview, AccountImportResult, AccountPreviewState,
        AccountSummary, NewAccountRecord,
    },
    error::AppError,
    store::AppState,
};

#[tauri::command]
pub async fn account_select_import_file<R: tauri::Runtime>(
    app: AppHandle<R>,
    selections: State<'_, AccountFileSelectionState>,
) -> Result<Option<String>, String> {
    let result = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Account files", &["json", "json5", "toml", "csv"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| "无法打开账号导入文件选择器".to_string())?;
    result
        .map(|path| selections.register(PathBuf::from(path.to_string())))
        .transpose()
        .map_err(|error| error.to_string())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn account_preview_import(
    selection_id: String,
    state: State<'_, AppState>,
    selections: State<'_, AccountFileSelectionState>,
    previews: State<'_, AccountPreviewState>,
) -> Result<AccountImportPreview, AppError> {
    let path = selections.take(&selection_id)?;
    create_import_preview(&previews, state.db.as_ref(), &path)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn account_cancel_import(
    preview_id: String,
    previews: State<'_, AccountPreviewState>,
) -> Result<(), AppError> {
    previews.cancel(&preview_id)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn account_confirm_import(
    preview_id: String,
    ownership_attested: bool,
    state: State<'_, AppState>,
    previews: State<'_, AccountPreviewState>,
) -> Result<AccountImportResult, AppError> {
    if !ownership_attested {
        return Err(AppError::InvalidInput(
            "必须确认你拥有这些账号或获得明确授权后才能导入".to_string(),
        ));
    }
    // Keep the preview recoverable after a transient vault, encryption, or database
    // failure. The pending secrets remain only in bounded, expiring backend memory.
    let pending = previews.take(&preview_id)?;
    let pending_count = pending.records.len();
    let result = (|| {
        let key = load_or_create_account_key()?;
        let mut records = Vec::with_capacity(pending_count);
        let mut queued_duplicate_keys = HashSet::new();
        for record in &pending.records {
            if state.db.account_duplicate_exists(&record.duplicate_key)?
                || !queued_duplicate_keys.insert(record.duplicate_key.clone())
            {
                continue;
            }
            let id = Uuid::new_v4().to_string();
            let encrypted =
                encrypt_secret(&key, &id, &record.credential_kind, record.secret.as_str())?;
            records.push(NewAccountRecord {
                id,
                app_type: record.app_type.clone(),
                credential_kind: record.credential_kind.clone(),
                display_name: record.display_name.clone(),
                identifier_hint: record.identifier_hint.clone(),
                endpoint_url: record.endpoint_url.clone(),
                duplicate_key: record.duplicate_key.clone(),
                encrypted,
            });
        }
        let mut result =
            state
                .db
                .import_accounts(&pending.source_label, &pending.source_format, &records)?;
        result.skipped_duplicate_count += pending_count.saturating_sub(records.len());
        Ok(result)
    })();

    if result.is_err() {
        if let Err(error) = previews.restore(preview_id, pending) {
            log::warn!("无法恢复失败的账号导入预览: {error}");
        }
    }
    result
}

#[tauri::command]
pub fn account_list(state: State<'_, AppState>) -> Result<Vec<AccountSummary>, AppError> {
    state.db.list_accounts()
}

#[tauri::command(rename_all = "camelCase")]
pub fn account_remove(account_id: String, state: State<'_, AppState>) -> Result<bool, AppError> {
    state.db.delete_account(&account_id)
}

#[tauri::command(rename_all = "camelCase")]
pub async fn account_check_health(
    account_id: String,
    state: State<'_, AppState>,
) -> Result<crate::accounts::AccountHealthCheck, AppError> {
    check_account_health(state.db.as_ref(), &account_id).await
}
