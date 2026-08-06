use std::{
    collections::{HashMap, HashSet},
    fs,
    net::IpAddr,
    path::{Path, PathBuf},
    sync::Mutex,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde_json::{Map, Value};
use sha2::Sha256;
use url::Url;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use crate::{
    accounts::{
        is_supported_app_type, is_supported_credential_kind, load_or_create_account_key,
        AccountImportPreview, AccountImportPreviewRow, MAX_IMPORT_FILE_BYTES, MAX_IMPORT_RECORDS,
        PREVIEW_TTL_SECONDS,
    },
    database::Database,
    error::AppError,
};

const MAX_VALUE_LENGTH: usize = 8192;
const MAX_NESTING: usize = 32;
const PREVIEW_CAPACITY: usize = 4;
const SELECTION_TTL_SECONDS: i64 = 5 * 60;

#[derive(Default)]
pub struct AccountFileSelectionState {
    selections: Mutex<HashMap<String, PendingAccountFileSelection>>,
}

struct PendingAccountFileSelection {
    path: PathBuf,
    expires_at: i64,
}

#[derive(Default)]
pub struct AccountPreviewState {
    sessions: Mutex<HashMap<String, PendingAccountImport>>,
}

#[derive(Debug, Clone)]
pub struct PendingAccountImport {
    pub source_label: String,
    pub source_format: String,
    pub expires_at: i64,
    pub records: Vec<NormalizedAccount>,
}

#[derive(Debug, Clone)]
pub struct NormalizedAccount {
    pub row: usize,
    pub app_type: String,
    pub display_name: String,
    pub identifier_hint: Option<String>,
    pub credential_kind: String,
    pub secret: Zeroizing<String>,
    pub endpoint_url: Option<String>,
    pub duplicate_key: String,
}

impl AccountFileSelectionState {
    pub fn register(&self, path: PathBuf) -> Result<String, AppError> {
        let mut selections = self
            .selections
            .lock()
            .map_err(|_| AppError::Database("账号导入文件选择锁不可用".to_string()))?;
        prune_expired_selections(&mut selections);
        if selections.len() >= PREVIEW_CAPACITY {
            return Err(AppError::InvalidInput(
                "同时打开的账号导入文件选择过多，请稍后重试".to_string(),
            ));
        }

        let selection_id = Uuid::new_v4().to_string();
        selections.insert(
            selection_id.clone(),
            PendingAccountFileSelection {
                path,
                expires_at: Utc::now().timestamp() + SELECTION_TTL_SECONDS,
            },
        );
        Ok(selection_id)
    }

    pub fn take(&self, selection_id: &str) -> Result<PathBuf, AppError> {
        let mut selections = self
            .selections
            .lock()
            .map_err(|_| AppError::Database("账号导入文件选择锁不可用".to_string()))?;
        prune_expired_selections(&mut selections);
        selections
            .remove(selection_id)
            .map(|selection| selection.path)
            .ok_or_else(|| {
                AppError::InvalidInput("账号导入文件选择已过期或不存在，请重新选择文件".to_string())
            })
    }
}

impl AccountPreviewState {
    pub fn take(&self, preview_id: &str) -> Result<PendingAccountImport, AppError> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::Database("账号导入预览锁不可用".to_string()))?;
        prune_expired(&mut sessions);
        sessions.remove(preview_id).ok_or_else(|| {
            AppError::InvalidInput("账号导入预览已过期、已取消或不存在，请重新选择文件".to_string())
        })
    }

    pub fn cancel(&self, preview_id: &str) -> Result<(), AppError> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::Database("账号导入预览锁不可用".to_string()))?;
        sessions.remove(preview_id);
        Ok(())
    }

    pub fn restore(
        &self,
        preview_id: String,
        pending: PendingAccountImport,
    ) -> Result<(), AppError> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::Database("账号导入预览锁不可用".to_string()))?;
        prune_expired(&mut sessions);
        if pending.expires_at <= Utc::now().timestamp() {
            return Ok(());
        }
        sessions.insert(preview_id, pending);
        Ok(())
    }

    fn insert(&self, preview_id: String, pending: PendingAccountImport) -> Result<(), AppError> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| AppError::Database("账号导入预览锁不可用".to_string()))?;
        prune_expired(&mut sessions);
        if sessions.len() >= PREVIEW_CAPACITY {
            return Err(AppError::InvalidInput(
                "同时打开的账号导入预览过多，请先取消一个预览".to_string(),
            ));
        }
        sessions.insert(preview_id, pending);
        Ok(())
    }
}

pub fn create_import_preview(
    state: &AccountPreviewState,
    db: &Database,
    file_path: &Path,
) -> Result<AccountImportPreview, AppError> {
    let metadata = fs::metadata(file_path).map_err(|_| {
        AppError::InvalidInput("无法读取账号导入文件；请选择一个可访问的本地文件".to_string())
    })?;
    if !metadata.is_file() || metadata.len() > MAX_IMPORT_FILE_BYTES {
        return Err(AppError::InvalidInput(format!(
            "账号导入文件必须是小于 {} KiB 的普通文件",
            MAX_IMPORT_FILE_BYTES / 1024
        )));
    }

    let source_label = file_path
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("accounts")
        .chars()
        .take(128)
        .collect::<String>();
    let content = Zeroizing::new(
        fs::read_to_string(file_path)
            .map_err(|_| AppError::InvalidInput("账号导入文件必须是 UTF-8 文本".to_string()))?,
    );
    let (source_format, values) = parse_records(file_path, content.as_str())?;

    let fingerprint_key = load_or_create_account_key()?;
    let mut rows = Vec::with_capacity(values.len());
    let mut normalized = Vec::new();
    let mut invalid_count = 0;
    let mut duplicate_count = 0;
    let mut seen_duplicate_keys = HashSet::new();

    for (index, mut value) in values.into_iter().enumerate() {
        match normalize_record(index + 1, &value, &fingerprint_key) {
            Ok(record) => {
                let duplicate = db.account_duplicate_exists(&record.duplicate_key)?
                    || !seen_duplicate_keys.insert(record.duplicate_key.clone());
                duplicate_count += usize::from(duplicate);
                rows.push(AccountImportPreviewRow {
                    row: record.row,
                    app_type: Some(record.app_type.clone()),
                    display_name: Some(record.display_name.clone()),
                    identifier_hint: record.identifier_hint.clone(),
                    credential_kind: Some(record.credential_kind.clone()),
                    credential_present: true,
                    duplicate,
                    error: None,
                });
                normalized.push(record);
            }
            Err(_) => {
                invalid_count += 1;
                rows.push(AccountImportPreviewRow {
                    row: index + 1,
                    app_type: None,
                    display_name: None,
                    identifier_hint: None,
                    credential_kind: None,
                    credential_present: false,
                    duplicate: false,
                    error: Some("invalid_record".to_string()),
                });
            }
        }
        zeroize_json_value(&mut value);
    }

    let preview_id = Uuid::new_v4().to_string();
    let expires_at = Utc::now().timestamp() + PREVIEW_TTL_SECONDS;
    let valid_count = normalized.len();
    state.insert(
        preview_id.clone(),
        PendingAccountImport {
            source_label: source_label.clone(),
            source_format: source_format.clone(),
            expires_at,
            records: normalized,
        },
    )?;

    Ok(AccountImportPreview {
        preview_id,
        source_label,
        source_format,
        expires_at,
        rows,
        valid_count,
        invalid_count,
        duplicate_count,
    })
}

fn validate_configured_endpoint(value: &str) -> Result<(), String> {
    let endpoint = Url::parse(value).map_err(|_| "端点 URL 无效".to_string())?;
    if endpoint.scheme() != "https"
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.port().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
    {
        return Err("端点必须是无凭据、无查询参数的标准 HTTPS URL".to_string());
    }
    let Some(host) = endpoint.host_str() else {
        return Err("端点 URL 缺少主机名".to_string());
    };
    if host.eq_ignore_ascii_case("localhost")
        || host.ends_with(".localhost")
        || host.ends_with(".local")
    {
        return Err("端点不能指向本地网络主机".to_string());
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err("端点不能指向私有、保留或本地网络地址".to_string());
        }
    }
    Ok(())
}

fn configured_endpoint_matches_app_type(value: &str, app_type: &str) -> bool {
    let Ok(endpoint) = Url::parse(value) else {
        return false;
    };
    let Some(host) = endpoint.host_str() else {
        return false;
    };
    match app_type {
        "claude" | "claude-desktop" => {
            host.eq_ignore_ascii_case("api.anthropic.com") && endpoint.path() == "/v1/models"
        }
        "codex" => host.eq_ignore_ascii_case("api.openai.com") && endpoint.path() == "/v1/models",
        "gemini" | "antigravity" => {
            host.eq_ignore_ascii_case("generativelanguage.googleapis.com")
                && matches!(endpoint.path(), "/v1/models" | "/v1beta/models")
        }
        _ => false,
    }
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [first, second, third, _] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_unspecified()
                || ip.is_multicast()
                || first == 0
                || (first == 100 && (64..=127).contains(&second))
                || (first == 192 && (second == 0 || second == 2))
                || (first == 198 && (second == 18 || second == 19 || second == 51))
                || (first == 203 && second == 0 && third == 113)
                || first >= 240)
        }
        IpAddr::V6(ip) => {
            !(ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_unicast_link_local()
                || ((ip.segments()[0] & 0xfe00) == 0xfc00))
        }
    }
}

fn parse_records(path: &Path, content: &str) -> Result<(String, Vec<Value>), AppError> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match extension.as_str() {
        "csv" => parse_csv(content).map(|records| ("csv".to_string(), records)),
        "toml" => parse_toml(content).map(|records| ("toml".to_string(), records)),
        "json" | "json5" => parse_json5(content).map(|records| ("json".to_string(), records)),
        _ => parse_json5(content)
            .map(|records| ("json".to_string(), records))
            .or_else(|_| parse_toml(content).map(|records| ("toml".to_string(), records))),
    }
}

fn parse_json5(content: &str) -> Result<Vec<Value>, AppError> {
    let value: Value = json5::from_str(content)
        .map_err(|_| AppError::InvalidInput("账号导入文件不是有效的 JSON/JSON5".to_string()))?;
    reject_excessive_nesting(&value, 0)?;
    extract_records(value)
}

fn parse_toml(content: &str) -> Result<Vec<Value>, AppError> {
    let value: toml::Value = toml::from_str(content)
        .map_err(|_| AppError::InvalidInput("账号导入文件不是有效的 TOML".to_string()))?;
    let value = serde_json::to_value(value)
        .map_err(|_| AppError::InvalidInput("账号导入 TOML 无法转换".to_string()))?;
    reject_excessive_nesting(&value, 0)?;
    extract_records(value)
}

fn parse_csv(content: &str) -> Result<Vec<Value>, AppError> {
    let mut reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(content.as_bytes());
    let headers = reader
        .headers()
        .map_err(|_| AppError::InvalidInput("账号 CSV 缺少有效表头".to_string()))?
        .clone();
    let mut records = Vec::new();
    for row in reader.records().take(MAX_IMPORT_RECORDS + 1) {
        let row = row.map_err(|_| AppError::InvalidInput("账号 CSV 包含无效行".to_string()))?;
        let mut object = Map::new();
        for (header, value) in headers.iter().zip(row.iter()) {
            object.insert(header.to_string(), Value::String(value.to_string()));
        }
        records.push(Value::Object(object));
    }
    enforce_record_limit(&records)?;
    Ok(records)
}

fn extract_records(value: Value) -> Result<Vec<Value>, AppError> {
    let records = match value {
        Value::Array(records) => records,
        Value::Object(mut object) => {
            for key in ["accounts", "account", "credentials"] {
                if let Some(Value::Array(records)) = object.remove(key) {
                    return enforce_records(records);
                }
            }
            vec![Value::Object(object)]
        }
        _ => {
            return Err(AppError::InvalidInput(
                "账号导入文件必须包含对象或对象数组".to_string(),
            ))
        }
    };
    enforce_records(records)
}

fn enforce_records(records: Vec<Value>) -> Result<Vec<Value>, AppError> {
    enforce_record_limit(&records)?;
    if records.iter().any(|record| !record.is_object()) {
        return Err(AppError::InvalidInput(
            "账号导入文件中的每条记录必须是对象".to_string(),
        ));
    }
    Ok(records)
}

fn enforce_record_limit(records: &[Value]) -> Result<(), AppError> {
    if records.is_empty() || records.len() > MAX_IMPORT_RECORDS {
        return Err(AppError::InvalidInput(format!(
            "账号导入文件必须包含 1 到 {MAX_IMPORT_RECORDS} 条记录"
        )));
    }
    Ok(())
}

fn reject_excessive_nesting(value: &Value, depth: usize) -> Result<(), AppError> {
    if depth > MAX_NESTING {
        return Err(AppError::InvalidInput(
            "账号导入 JSON 嵌套层级过深".to_string(),
        ));
    }
    match value {
        Value::Array(values) => {
            for value in values {
                reject_excessive_nesting(value, depth + 1)?;
            }
        }
        Value::Object(values) => {
            for value in values.values() {
                reject_excessive_nesting(value, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn zeroize_json_value(value: &mut Value) {
    match value {
        Value::Array(values) => values.iter_mut().for_each(zeroize_json_value),
        Value::Object(values) => values.values_mut().for_each(zeroize_json_value),
        Value::String(value) => value.zeroize(),
        _ => {}
    }
}

fn normalize_record(
    row: usize,
    value: &Value,
    fingerprint_key: &[u8; 32],
) -> Result<NormalizedAccount, String> {
    let object = value
        .as_object()
        .ok_or_else(|| "记录不是对象".to_string())?;
    let app_type = lookup(object, &["app_type", "appType", "app", "tool", "service"])
        .map(normalize_app_type)
        .ok_or_else(|| "缺少受支持的 app_type".to_string())?;
    if !is_supported_app_type(&app_type) {
        return Err("app_type 不受支持".to_string());
    }

    let (credential_kind, secret) =
        credential_from(object).ok_or_else(|| "缺少受支持的凭据字段".to_string())?;
    if secret.is_empty() || secret.len() > MAX_VALUE_LENGTH {
        return Err("凭据长度无效".to_string());
    }

    let identifier = lookup(
        object,
        &[
            "email",
            "login",
            "username",
            "account_id",
            "accountId",
            "user_id",
            "userId",
        ],
    )
    .filter(|value| value.len() <= 256)
    .map(mask_identifier);
    // Never project arbitrary source labels to the UI or database: import files
    // may incorrectly place a credential in a display field. Identity is exposed
    // only through the separately masked identifier hint above.
    let display_name = format!("{} account", display_app_type(&app_type));
    // `endpoint` is an exact manual-check URL. Deliberately do not treat broad
    // `base_url`/`url` configuration values as credential destinations.
    let endpoint_url = lookup(object, &["endpoint"])
        .filter(|value| value.len() <= 2048)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(endpoint_url) = endpoint_url.as_deref() {
        validate_configured_endpoint(endpoint_url)?;
        if !configured_endpoint_matches_app_type(endpoint_url, &app_type) {
            return Err("端点必须使用该应用受支持的官方 API 主机和路径".to_string());
        }
    }

    let mut mac = Hmac::<Sha256>::new_from_slice(fingerprint_key)
        .map_err(|_| "无法计算账号重复标识".to_string())?;
    mac.update(app_type.as_bytes());
    mac.update(&[0]);
    mac.update(credential_kind.as_bytes());
    mac.update(&[0]);
    mac.update(secret.as_bytes());
    let duplicate_key = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());

    Ok(NormalizedAccount {
        row,
        app_type,
        display_name,
        identifier_hint: identifier,
        credential_kind,
        secret: Zeroizing::new(secret),
        endpoint_url,
        duplicate_key,
    })
}

fn credential_from(object: &Map<String, Value>) -> Option<(String, String)> {
    for (field, kind) in [
        ("api_key", "api_key"),
        ("apiKey", "api_key"),
        ("token", "access_token"),
        ("access_token", "access_token"),
        ("accessToken", "access_token"),
        ("id_token", "id_token"),
        ("idToken", "id_token"),
    ] {
        if let Some(value) = lookup(object, &[field]) {
            if is_supported_credential_kind(kind) {
                return Some((kind.to_string(), value.to_owned()));
            }
        }
    }
    None
}

fn lookup<'a>(object: &'a Map<String, Value>, fields: &[&str]) -> Option<&'a str> {
    fields.iter().find_map(|field| object.get(*field)?.as_str())
}

fn normalize_app_type(value: &str) -> String {
    value.trim().to_ascii_lowercase().replace(['_', ' '], "-")
}

fn display_app_type(value: &str) -> String {
    match value {
        "claude-desktop" => "Claude Desktop".to_string(),
        "opencode" => "OpenCode".to_string(),
        "openclaw" => "OpenClaw".to_string(),
        "antigravity" => "Antigravity".to_string(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => "Account".to_string(),
            }
        }
    }
}

fn mask_identifier(value: &str) -> String {
    let trimmed = value.trim();
    if let Some((local, domain)) = trimmed.split_once('@') {
        let prefix = local.chars().next().unwrap_or('•');
        return format!("{prefix}•••@{domain}");
    }
    let visible = trimmed.chars().take(2).collect::<String>();
    format!("{visible}•••")
}

fn prune_expired(sessions: &mut HashMap<String, PendingAccountImport>) {
    let now = Utc::now().timestamp();
    sessions.retain(|_, session| session.expires_at > now);
}

fn prune_expired_selections(selections: &mut HashMap<String, PendingAccountFileSelection>) {
    let now = Utc::now().timestamp();
    selections.retain(|_, selection| selection.expires_at > now);
}

#[cfg(test)]
mod tests {
    use super::{
        configured_endpoint_matches_app_type, normalize_record, parse_json5,
        validate_configured_endpoint, AccountFileSelectionState,
    };
    use std::path::PathBuf;

    const SYNTHETIC_FINGERPRINT_KEY: [u8; 32] = [7; 32];
    use serde_json::json;

    #[test]
    fn file_selection_capability_is_one_time_use() {
        let selections = AccountFileSelectionState::default();
        let selection_id = selections
            .register(PathBuf::from("synthetic-accounts.json"))
            .expect("register synthetic selection");
        assert_eq!(
            selections
                .take(&selection_id)
                .expect("consume synthetic selection"),
            PathBuf::from("synthetic-accounts.json")
        );
        assert!(selections.take(&selection_id).is_err());
    }

    #[test]
    fn preview_normalization_preserves_synthetic_credential_value() {
        let record = normalize_record(
            1,
            &json!({
                "app_type": "codex",
                "email": "synthetic@example.test",
                "access_token": "synthetic-token"
            }),
            &SYNTHETIC_FINGERPRINT_KEY,
        )
        .expect("normalize synthetic record");
        assert_eq!(record.identifier_hint.as_deref(), Some("s•••@example.test"));
        assert_eq!(record.display_name, "Codex account");
        assert_eq!(record.secret.as_str(), "synthetic-token");
        assert_ne!(record.duplicate_key, "synthetic-token");
    }

    #[test]
    fn import_does_not_treat_base_urls_as_health_endpoints() {
        let record = normalize_record(
            1,
            &json!({
                "app_type": "codex",
                "access_token": "synthetic-token",
                "base_url": "https://api.openai.com/v1"
            }),
            &SYNTHETIC_FINGERPRINT_KEY,
        )
        .expect("normalize synthetic record");
        assert_eq!(record.endpoint_url, None);
    }

    #[test]
    fn parser_rejects_non_object_records() {
        assert!(parse_json5("[1]").is_err());
    }

    #[test]
    fn configured_endpoint_rejects_unsafe_or_credential_bearing_urls() {
        assert!(validate_configured_endpoint("https://api.openai.com/v1/models").is_ok());
        assert!(validate_configured_endpoint("http://api.openai.com/v1/models").is_err());
        assert!(
            validate_configured_endpoint("https://user:pass@api.openai.com/v1/models").is_err()
        );
        assert!(validate_configured_endpoint("https://127.0.0.1/v1/models").is_err());
        assert!(
            validate_configured_endpoint("https://api.openai.com/v1/models?key=synthetic").is_err()
        );
        assert!(configured_endpoint_matches_app_type(
            "https://api.openai.com/v1/models",
            "codex"
        ));
        assert!(!configured_endpoint_matches_app_type(
            "https://example.test/v1/models",
            "codex"
        ));
        assert!(!configured_endpoint_matches_app_type(
            "https://api.openai.com/v1/arbitrary",
            "codex"
        ));
        assert!(!configured_endpoint_matches_app_type(
            "https://api.openai.com/v1/models",
            "opencode"
        ));
    }
}
