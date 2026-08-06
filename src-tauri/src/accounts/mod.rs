//! Account catalog for explicitly authorized user-owned credentials.
//!
//! Raw credentials are accepted only by the backend import/health services and
//! are never included in the serializable DTOs exported from this module.

mod crypto;
mod health;
mod import;

pub use crypto::{decrypt_secret, encrypt_secret, load_or_create_account_key, EncryptedSecret};
pub use health::check_account_health;
pub use import::{create_import_preview, AccountFileSelectionState, AccountPreviewState};

use serde::Serialize;

pub const MAX_IMPORT_FILE_BYTES: u64 = 512 * 1024;
pub const MAX_IMPORT_RECORDS: usize = 100;
pub const PREVIEW_TTL_SECONDS: i64 = 10 * 60;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountImportPreview {
    pub preview_id: String,
    pub source_label: String,
    pub source_format: String,
    pub expires_at: i64,
    pub rows: Vec<AccountImportPreviewRow>,
    pub valid_count: usize,
    pub invalid_count: usize,
    pub duplicate_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountImportPreviewRow {
    pub row: usize,
    pub app_type: Option<String>,
    pub display_name: Option<String>,
    pub identifier_hint: Option<String>,
    pub credential_kind: Option<String>,
    pub credential_present: bool,
    pub duplicate: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountImportResult {
    pub imported_count: usize,
    pub skipped_duplicate_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub id: String,
    pub app_type: String,
    pub credential_kind: String,
    pub display_name: String,
    pub identifier_hint: Option<String>,
    pub endpoint_configured: bool,
    pub ownership_attested: bool,
    pub created_at: i64,
    pub last_health_check: Option<AccountHealthCheck>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountHealthCheck {
    pub category: String,
    pub http_status: Option<u16>,
    pub duration_ms: Option<u64>,
    pub checked_at: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct StoredAccountSecret {
    pub account_id: String,
    pub app_type: String,
    pub credential_kind: String,
    pub endpoint_url: Option<String>,
    pub ownership_attested: bool,
    pub encrypted: EncryptedSecret,
}

#[derive(Debug, Clone)]
pub(crate) struct NewAccountRecord {
    pub id: String,
    pub app_type: String,
    pub credential_kind: String,
    pub display_name: String,
    pub identifier_hint: Option<String>,
    pub endpoint_url: Option<String>,
    pub duplicate_key: String,
    pub encrypted: EncryptedSecret,
}

pub(crate) fn is_supported_app_type(value: &str) -> bool {
    matches!(
        value,
        "claude"
            | "claude-desktop"
            | "codex"
            | "gemini"
            | "antigravity"
            | "opencode"
            | "openclaw"
            | "hermes"
    )
}

pub(crate) fn is_supported_credential_kind(value: &str) -> bool {
    matches!(value, "api_key" | "access_token" | "id_token")
}
