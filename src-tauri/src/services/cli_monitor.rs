//! CLI 事件监控服务：轮询 Codex / Claude 的会话 JSONL 文件，
//! 检测到回答完成、需要审核、错误时发送 Windows 系统通知。
//!
//! ## 低资源策略
//!
//! - 每 5 秒扫描一次会话目录（仅 stat 文件大小，不读内容）
//! - 文件大小变化才读取新增行（seek 到上次偏移）
//! - 连续 30 分钟无事件 → 降频到每 60 秒扫描
//! - 同一会话同类型事件 30 秒防抖

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use crate::codex_config::get_codex_config_dir;

// ---------------------------------------------------------------------------
// 公共类型
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CliType {
    Codex,
    Claude,
}

impl CliType {
    pub fn label(&self) -> &'static str {
        match self {
            CliType::Codex => "Codex",
            CliType::Claude => "Claude",
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliMonitorStatus {
    pub running: bool,
    pub event_count: u64,
    pub last_event_at: Option<String>,
    pub notify_error_count: u64,
    pub last_notify_error: Option<String>,
    // 诊断字段
    pub files_watched: u64,
    pub bytes_read: u64,
    pub events_parsed: u64,
    pub read_errors: u64,
    pub last_read_error: Option<String>,
    pub last_scan_at: Option<String>,
}

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------

static MONITOR_GENERATION: AtomicU64 = AtomicU64::new(0);
static MONITOR_RUNNING: AtomicBool = AtomicBool::new(false);
static EVENT_COUNT: AtomicU64 = AtomicU64::new(0);
static LAST_EVENT_AT: Mutex<Option<String>> = Mutex::new(None);
static NOTIFY_ERROR_COUNT: AtomicU64 = AtomicU64::new(0);
static LAST_NOTIFY_ERROR: Mutex<Option<String>> = Mutex::new(None);

// --- 诊断计数（用于排查监控链路，展示在设置页状态栏） ---
static FILES_WATCHED: AtomicU64 = AtomicU64::new(0);
static BYTES_READ: AtomicU64 = AtomicU64::new(0);
static EVENTS_PARSED: AtomicU64 = AtomicU64::new(0);
static READ_ERRORS: AtomicU64 = AtomicU64::new(0);
static LAST_READ_ERROR: Mutex<Option<String>> = Mutex::new(None);
static LAST_SCAN_AT: Mutex<Option<String>> = Mutex::new(None);

/// Claude 会话里最近一条 assistant 文本（按 session id 缓存），
/// 供 turn_duration（回答完成）事件生成通知预览。
static LAST_CLAUDE_TEXT: std::sync::LazyLock<Mutex<HashMap<String, String>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// 启动 CLI 监控后台任务（幂等，重复调用无效）。
pub fn start(app: AppHandle) {
    if MONITOR_RUNNING.swap(true, Ordering::SeqCst) {
        log::debug!("CLI monitor already running");
        return;
    }
    let generation = MONITOR_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(monitor_loop(app, generation));
    log::info!("CLI monitor started");
}

pub fn stop() {
    MONITOR_RUNNING.store(false, Ordering::SeqCst);
    MONITOR_GENERATION.fetch_add(1, Ordering::SeqCst);
}

pub fn is_running() -> bool {
    MONITOR_RUNNING.load(Ordering::SeqCst)
}

pub fn get_status() -> CliMonitorStatus {
    let last_event_at = LAST_EVENT_AT.lock().ok().and_then(|guard| guard.clone());
    let last_notify_error = LAST_NOTIFY_ERROR
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let last_read_error = LAST_READ_ERROR.lock().ok().and_then(|guard| guard.clone());
    let last_scan_at = LAST_SCAN_AT.lock().ok().and_then(|guard| guard.clone());
    CliMonitorStatus {
        running: is_running(),
        event_count: EVENT_COUNT.load(Ordering::Relaxed),
        last_event_at,
        notify_error_count: NOTIFY_ERROR_COUNT.load(Ordering::Relaxed),
        last_notify_error,
        files_watched: FILES_WATCHED.load(Ordering::Relaxed),
        bytes_read: BYTES_READ.load(Ordering::Relaxed),
        events_parsed: EVENTS_PARSED.load(Ordering::Relaxed),
        read_errors: READ_ERRORS.load(Ordering::Relaxed),
        last_read_error,
        last_scan_at,
    }
}

/// 发送一条测试通知，用于验证通知链路（权限 / AUMID / 系统设置）。
pub fn send_test_notification(app: &AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("AIswitch+")
        .body("CLI 通知监控测试：看到这条消息说明通知功能正常。")
        .show()
        .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 监控循环
// ---------------------------------------------------------------------------

const POLL_INTERVAL_ACTIVE: Duration = Duration::from_secs(5);
const POLL_INTERVAL_IDLE: Duration = Duration::from_secs(60);
const IDLE_THRESHOLD: Duration = Duration::from_secs(30 * 60);
/// 同会话同类型事件的防抖窗口。仅用于抑制同一逻辑事件的重复触发
/// （如文件轮转后的重读），新解析器一轮回答只触发一次，
/// 窗口不需要很长，避免吞掉快速连问的合法事件。
const EVENT_DEBOUNCE: Duration = Duration::from_secs(5);

async fn monitor_loop(app: AppHandle, generation: u64) {
    // file_path → (last_size_bytes, file_offset_for_next_read)
    let mut known_files: HashMap<PathBuf, (u64, u64)> = HashMap::new();
    // event_key → last_emit_time
    let mut debounce: HashMap<String, Instant> = HashMap::new();
    let mut last_event_time = Instant::now();

    while MONITOR_RUNNING.load(Ordering::SeqCst)
        && MONITOR_GENERATION.load(Ordering::SeqCst) == generation
    {
        let poll_interval = if last_event_time.elapsed() > IDLE_THRESHOLD {
            POLL_INTERVAL_IDLE
        } else {
            POLL_INTERVAL_ACTIVE
        };

        // 收集所有会话文件
        let files = collect_session_files();
        FILES_WATCHED.store(files.len() as u64, Ordering::Relaxed);
        if let Ok(mut guard) = LAST_SCAN_AT.lock() {
            *guard = Some(chrono::Utc::now().to_rfc3339());
        }
        let mut current_paths = std::collections::HashSet::new();

        for path in &files {
            current_paths.insert(path.clone());
            let Ok(metadata) = std::fs::metadata(path) else {
                continue;
            };
            let current_size = metadata.len();

            let Some(&(last_size, mut offset)) = known_files.get(path) else {
                // 首次发现：跳过全部历史内容，只监控之后新追加的行，
                // 避免应用启动时对每个历史会话刷屏。
                known_files.insert(path.clone(), (current_size, current_size));
                continue;
            };

            if current_size < last_size {
                // 文件被截断/重建，从头读
                offset = 0;
            }

            if current_size > offset {
                match read_events_from(path, offset, current_size) {
                    Ok((new_events, next_offset)) => {
                        BYTES_READ.fetch_add(next_offset - offset, Ordering::Relaxed);
                        EVENTS_PARSED.fetch_add(new_events.len() as u64, Ordering::Relaxed);
                        for event in new_events {
                            // 防抖：同会话同类型事件 5 秒内不重复
                            let key = format!(
                                "{:?}:{}:{}",
                                event.cli_type(),
                                event.session_id(),
                                event.kind.key()
                            );
                            let now = Instant::now();
                            let should_emit = debounce
                                .get(&key)
                                .map(|t| now.duration_since(*t) > EVENT_DEBOUNCE)
                                .unwrap_or(true);
                            if should_emit {
                                debounce.insert(key, now);
                                last_event_time = now;
                                emit_event(&app, &event);
                            }
                        }
                        // 只推进到最后一条完整行的末尾；
                        // 跨快照的半截行留到下一轮补读完整。
                        known_files.insert(path.clone(), (current_size, next_offset));
                    }
                    Err(e) => {
                        READ_ERRORS.fetch_add(1, Ordering::Relaxed);
                        if let Ok(mut guard) = LAST_READ_ERROR.lock() {
                            *guard = Some(format!("{}: {e}", path.display()));
                        }
                        log::warn!("CLI monitor read error: {e}");
                        // 读取失败：保持原偏移，下轮重试
                        known_files.insert(path.clone(), (current_size, offset));
                    }
                }
            } else {
                known_files.insert(path.clone(), (current_size, offset));
            }
        }

        // 清理已删除的文件
        known_files.retain(|path, _| current_paths.contains(path));
        // 清理过期的防抖记录
        debounce.retain(|_, t| t.elapsed() < EVENT_DEBOUNCE * 2);

        tokio::time::sleep(poll_interval).await;
    }

    log::info!("CLI monitor stopped");
}

// ---------------------------------------------------------------------------
// 事件解析
// ---------------------------------------------------------------------------

/// 从 JSONL 文件的 offset 位置读到 file_size（快照大小），解析出 CLI 事件。
///
/// 返回 `(事件列表, 下一条完整行的偏移)`。不以换行结尾的半截行（写入方
/// 仍在追加）不会被消费，返回值中的偏移停在它之前，等下一轮补读完整，
/// 避免跨快照的行被读成残缺 JSON 后永久丢半个事件。
pub(crate) fn read_events_from(
    path: &Path,
    offset: u64,
    file_size: u64,
) -> Result<(Vec<ParsedEvent>, u64), String> {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

    let file = std::fs::File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut reader = BufReader::new(file);
    reader
        .seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek {}: {e}", path.display()))?;

    let bytes_to_read = file_size.saturating_sub(offset);
    let mut limited = reader.take(bytes_to_read);
    let mut line = String::new();
    let mut events = Vec::new();
    // 已消费的完整行字节数（相对 offset）
    let mut consumed: u64 = 0;

    loop {
        line.clear();
        match limited.read_line(&mut line) {
            Ok(0) => break, // EOF
            Ok(_) => {
                // 只有以换行结尾的才算完整行；半截行留到下一轮
                let Some('\n') = line.chars().last() else {
                    break;
                };
                consumed += line.len() as u64;
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(event) = parse_event(path, &value) {
                        events.push(event);
                    }
                }
            }
            Err(e) => {
                // 半截行可能切在多字节字符中间导致 UTF-8 错误——同样留到下一轮
                log::debug!("CLI monitor partial line read from {}: {e}", path.display());
                break;
            }
        }
    }

    Ok((events, offset + consumed))
}

/// 已解析的 CLI 事件（内部表示，包含检测所需的所有字段）。
#[derive(Debug, Clone)]
pub(crate) struct ParsedEvent {
    pub cli: CliType,
    pub session_id: String,
    pub kind: ParsedEventKind,
}

#[derive(Debug, Clone)]
pub(crate) enum ParsedEventKind {
    ResponseComplete { preview: String },
    ApprovalNeeded,
    Error { message: String },
}

impl ParsedEvent {
    pub fn cli_type(&self) -> CliType {
        self.cli
    }
    pub fn session_id(&self) -> &str {
        &self.session_id
    }
}

impl ParsedEventKind {
    /// 防抖 key 的一部分：同会话不同类型事件互不抑制。
    pub fn key(&self) -> &'static str {
        match self {
            ParsedEventKind::ResponseComplete { .. } => "complete",
            ParsedEventKind::ApprovalNeeded => "approval",
            ParsedEventKind::Error { .. } => "error",
        }
    }
}

/// 根据文件路径判断 CLI 类型。
fn cli_type_from_path(path: &Path) -> Option<CliType> {
    let path_str = path.to_string_lossy();
    if path_str.contains(".codex") || path_str.contains("codex") {
        Some(CliType::Codex)
    } else if path_str.contains(".claude") || path_str.contains("claude") {
        Some(CliType::Claude)
    } else {
        None
    }
}

/// 从会话文件名提取 session id：
/// - Codex: `rollout-2026-09-07T16-33-58-<session-id>.jsonl`
/// - Claude: `<session-id>.jsonl`
fn session_id_from_path(path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    let stripped = stem.strip_prefix("rollout-").unwrap_or(stem);
    // 去掉 19 字符时间戳前缀（YYYY-MM-DDTHH-MM-SS）及其后的连字符
    if stripped.len() > 20 && stripped.as_bytes().get(19) == Some(&b'-') {
        stripped[20..].to_string()
    } else {
        stripped.to_string()
    }
}

/// 解析一行 JSONL 事件。
pub(crate) fn parse_event(path: &Path, value: &Value) -> Option<ParsedEvent> {
    let cli = cli_type_from_path(path)?;
    let session_id = session_id_from_path(path);

    match cli {
        CliType::Codex => parse_codex_event(value, session_id),
        CliType::Claude => parse_claude_event(value, session_id),
    }
}

fn truncate_preview(text: &str) -> String {
    const MAX: usize = 200;
    if text.chars().count() <= MAX {
        text.to_string()
    } else {
        format!("{}…", text.chars().take(MAX).collect::<String>())
    }
}

/// Codex 事件格式（codex-rs rollout，经真实文件验证）：
/// ```json
/// {"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"..."}}
/// {"type":"event_msg","payload":{"type":"exec_approval_request","command":"..."}}
/// {"type":"event_msg","payload":{"type":"error","message":"..."}}
/// ```
fn parse_codex_event(value: &Value, session_id: String) -> Option<ParsedEvent> {
    if value.get("type").and_then(Value::as_str) != Some("event_msg") {
        return None;
    }
    let payload = value.get("payload")?;
    let payload_type = payload.get("type").and_then(Value::as_str)?;

    match payload_type {
        // 一轮回答完成（TurnComplete，旧名 task_complete）
        "task_complete" | "turn_complete" => {
            let preview = truncate_preview(
                payload
                    .get("last_agent_message")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            );
            Some(ParsedEvent {
                cli: CliType::Codex,
                session_id,
                kind: ParsedEventKind::ResponseComplete { preview },
            })
        }
        // 需要用户审核 / 输入
        "exec_approval_request"
        | "apply_patch_approval_request"
        | "request_permissions"
        | "request_user_input"
        | "elicitation_request" => Some(ParsedEvent {
            cli: CliType::Codex,
            session_id,
            kind: ParsedEventKind::ApprovalNeeded,
        }),
        // 错误 / 异常
        "error" | "stream_error" => {
            let message = payload
                .get("message")
                .and_then(Value::as_str)
                .or_else(|| {
                    payload
                        .pointer("/codex_error_info/message")
                        .and_then(Value::as_str)
                })
                .unwrap_or("Unknown error")
                .to_string();
            Some(ParsedEvent {
                cli: CliType::Codex,
                session_id,
                kind: ParsedEventKind::Error { message },
            })
        }
        _ => None,
    }
}

/// Claude Code 事件格式（~/.claude/projects/**/*.jsonl，经真实文件验证）：
/// ```json
/// {"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"..."}]}}
/// {"type":"system","subtype":"turn_duration","sessionId":"..."}
/// ```
fn parse_claude_event(value: &Value, session_id: String) -> Option<ParsedEvent> {
    match value.get("type").and_then(Value::as_str)? {
        "assistant" => {
            let message = value.get("message")?;

            // API 错误
            if message.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true) {
                let text = last_content_text(message).unwrap_or_else(|| "API error".to_string());
                return Some(ParsedEvent {
                    cli: CliType::Claude,
                    session_id,
                    kind: ParsedEventKind::Error {
                        message: truncate_preview(&text),
                    },
                });
            }

            // 缓存最近一条 assistant 文本，供 turn_duration 生成预览
            if let Some(text) = last_content_text(message) {
                if let Ok(mut cache) = LAST_CLAUDE_TEXT.lock() {
                    cache.insert(session_id.clone(), truncate_preview(&text));
                }
            }

            // AskUserQuestion = 等待用户回答
            let asks_user = message
                .get("content")
                .and_then(Value::as_array)
                .map(|items| {
                    items.iter().any(|item| {
                        item.get("type").and_then(Value::as_str) == Some("tool_use")
                            && item.get("name").and_then(Value::as_str) == Some("AskUserQuestion")
                    })
                })
                .unwrap_or(false);
            if asks_user {
                return Some(ParsedEvent {
                    cli: CliType::Claude,
                    session_id,
                    kind: ParsedEventKind::ApprovalNeeded,
                });
            }
            None
        }
        // 一轮回答完成
        "system" if value.get("subtype").and_then(Value::as_str) == Some("turn_duration") => {
            let preview = LAST_CLAUDE_TEXT
                .lock()
                .ok()
                .and_then(|cache| cache.get(&session_id).cloned())
                .unwrap_or_default();
            Some(ParsedEvent {
                cli: CliType::Claude,
                session_id,
                kind: ParsedEventKind::ResponseComplete { preview },
            })
        }
        _ => None,
    }
}

/// 取 message.content 里最后一个 text 块的文本。
fn last_content_text(message: &Value) -> Option<String> {
    let items = message.get("content").and_then(Value::as_array)?;
    items
        .iter()
        .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|item| item.get("text").and_then(Value::as_str).map(str::to_string))
        .next_back()
}

// ---------------------------------------------------------------------------
// 通知发送
// ---------------------------------------------------------------------------

fn emit_event(app: &AppHandle, event: &ParsedEvent) {
    let (title, body) = match &event.kind {
        ParsedEventKind::ResponseComplete { preview } => (
            format!("{} 回答完成", event.cli.label()),
            if preview.is_empty() {
                "点击返回 AIswitch+".to_string()
            } else {
                preview.clone()
            },
        ),
        ParsedEventKind::ApprovalNeeded => (
            format!("{} 需要审核", event.cli.label()),
            "有操作等待你的确认，点击返回".to_string(),
        ),
        ParsedEventKind::Error { message } => {
            (format!("{} 出错", event.cli.label()), message.clone())
        }
    };

    EVENT_COUNT.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut guard) = LAST_EVENT_AT.lock() {
        *guard = Some(chrono::Utc::now().to_rfc3339());
    }

    let result = app
        .notification()
        .builder()
        .title(&title)
        .body(&body)
        .show();

    if let Err(e) = result {
        NOTIFY_ERROR_COUNT.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut guard) = LAST_NOTIFY_ERROR.lock() {
            *guard = Some(format!("{title}: {e}"));
        }
        log::warn!("Failed to show notification: {e}");
    }
}

// ---------------------------------------------------------------------------
// 会话文件收集
// ---------------------------------------------------------------------------

/// 收集所有 Codex / Claude 会话 JSONL 文件路径。
fn collect_session_files() -> Vec<PathBuf> {
    let mut files = Vec::new();

    // Codex: ~/.codex/sessions/**/*.jsonl
    let codex_dir = get_codex_config_dir();
    collect_jsonl_files(&codex_dir.join("sessions"), &mut files);
    collect_jsonl_files(&codex_dir.join("archived_sessions"), &mut files);

    // Claude: ~/.claude/projects/**/*.jsonl
    let claude_dir = claude_projects_dir();
    collect_jsonl_files(&claude_dir, &mut files);

    files
}

#[cfg(target_os = "windows")]
fn claude_projects_dir() -> PathBuf {
    crate::config::get_claude_config_dir().join("projects")
}

#[cfg(not(target_os = "windows"))]
fn claude_projects_dir() -> PathBuf {
    crate::config::get_home_dir()
        .join(".claude")
        .join("projects")
}

/// 递归收集目录下所有 .jsonl 文件（最多 3 层，避免过深遍历）。
fn collect_jsonl_files(dir: &Path, files: &mut Vec<PathBuf>) {
    collect_jsonl_files_inner(dir, 0, files);
}

fn collect_jsonl_files_inner(dir: &Path, depth: u8, files: &mut Vec<PathBuf>) {
    if depth > 3 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files_inner(&path, depth + 1, files);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            files.push(path);
        }
    }
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;

    const CODEX_PATH: &str = "/home/user/.codex/sessions/2026/01/01/rollout-2026-01-01T10-00-00-aaaa-bbbb-cccc-dddddddddddd.jsonl";
    const CLAUDE_PATH: &str = "/home/user/.claude/projects/test/claude-session-1.jsonl";

    fn codex_line(payload: &str) -> Value {
        serde_json::from_str(&format!(
            r#"{{"timestamp":"2026-01-01T10:00:00Z","type":"event_msg","payload":{payload}}}"#
        ))
        .expect("parse")
    }

    #[test]
    fn parses_codex_task_complete() {
        let value = codex_line(
            r#"{"type":"task_complete","turn_id":"t-1","last_agent_message":"完成了：修复了登录跳转。"}"#,
        );
        let path = Path::new(CODEX_PATH);
        let event = parse_event(path, &value).expect("event");
        assert_eq!(event.cli, CliType::Codex);
        assert_eq!(event.session_id, "aaaa-bbbb-cccc-dddddddddddd");
        match &event.kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert!(preview.contains("修复了登录跳转"));
            }
            other => panic!("expected ResponseComplete, got {other:?}"),
        }
    }

    #[test]
    fn parses_codex_turn_complete_alias() {
        let value =
            codex_line(r#"{"type":"turn_complete","turn_id":"t-1","last_agent_message":"done"}"#);
        let event = parse_event(Path::new(CODEX_PATH), &value).expect("event");
        assert!(matches!(
            event.kind,
            ParsedEventKind::ResponseComplete { .. }
        ));
    }

    #[test]
    fn parses_codex_approval_needed() {
        for payload_type in [
            "exec_approval_request",
            "apply_patch_approval_request",
            "request_permissions",
            "request_user_input",
        ] {
            let payload = format!(r#"{{"type":"{payload_type}","command":"rm -rf build"}}"#);
            let value = codex_line(&payload);
            let event = parse_event(Path::new(CODEX_PATH), &value).expect("event");
            assert!(
                matches!(event.kind, ParsedEventKind::ApprovalNeeded),
                "{payload_type} should map to ApprovalNeeded"
            );
        }
    }

    #[test]
    fn parses_codex_error() {
        let value = codex_line(
            r#"{"type":"error","message":"API rate limit exceeded","codex_error_info":{"message":"API rate limit exceeded"}}"#,
        );
        let event = parse_event(Path::new(CODEX_PATH), &value).expect("event");
        match &event.kind {
            ParsedEventKind::Error { message } => {
                assert!(message.contains("rate limit"));
            }
            other => panic!("expected Error, got {other:?}"),
        }
    }

    #[test]
    fn ignores_unrelated_codex_events() {
        // token_count / item_completed 等不应产生事件
        let value = codex_line(r#"{"type":"token_count","info":{"total_tokens":100}}"#);
        assert!(parse_event(Path::new(CODEX_PATH), &value).is_none());
    }

    #[test]
    fn parses_claude_turn_duration_complete() {
        let line = r#"{"type":"assistant","sessionId":"claude-session-1","message":{"role":"assistant","content":[{"type":"text","text":"Here is the fix."}]}}"#;
        let value: Value = serde_json::from_str(line).expect("parse");
        assert!(parse_event(Path::new(CLAUDE_PATH), &value).is_none());

        let line = r#"{"type":"system","subtype":"turn_duration","durationMs":5000,"messageCount":12,"sessionId":"claude-session-1"}"#;
        let value: Value = serde_json::from_str(line).expect("parse");
        let event = parse_event(Path::new(CLAUDE_PATH), &value).expect("event");
        assert_eq!(event.cli, CliType::Claude);
        match &event.kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert!(preview.contains("Here is the fix."));
            }
            other => panic!("expected ResponseComplete, got {other:?}"),
        }
    }

    #[test]
    fn parses_claude_ask_user_question() {
        let line = r#"{"type":"assistant","sessionId":"claude-session-1","message":{"role":"assistant","content":[{"type":"tool_use","name":"AskUserQuestion","input":{}}]}}"#;
        let value: Value = serde_json::from_str(line).expect("parse");
        let event = parse_event(Path::new(CLAUDE_PATH), &value).expect("event");
        assert!(matches!(event.kind, ParsedEventKind::ApprovalNeeded));
    }

    #[test]
    fn parses_claude_api_error() {
        let line = r#"{"type":"assistant","sessionId":"claude-session-1","message":{"role":"assistant","isApiErrorMessage":true,"content":[{"type":"text","text":"Overloaded"}]}}"#;
        let value: Value = serde_json::from_str(line).expect("parse");
        let event = parse_event(Path::new(CLAUDE_PATH), &value).expect("event");
        match &event.kind {
            ParsedEventKind::Error { message } => assert!(message.contains("Overloaded")),
            other => panic!("expected Error, got {other:?}"),
        }
    }

    #[test]
    fn read_events_from_offset() {
        let dir = TempDir::new().expect("tempdir");
        // 文件名需包含 "codex"，cli_type_from_path 依赖路径判断 CLI 类型
        let path = dir.path().join("codex_rollout.jsonl");
        let mut file = std::fs::File::create(&path).expect("create");
        writeln!(
            file,
            r#"{{"type":"event_msg","payload":{{"type":"task_complete","last_agent_message":"First"}}}}"#
        )
        .expect("write");
        let offset = std::fs::metadata(&path).expect("meta").len();

        // 追加第二行
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open");
        writeln!(
            file,
            r#"{{"type":"event_msg","payload":{{"type":"task_complete","last_agent_message":"Second"}}}}"#
        )
        .expect("write");
        let new_size = std::fs::metadata(&path).expect("meta").len();

        let (events, next_offset) = read_events_from(&path, offset, new_size).expect("read");
        assert_eq!(events.len(), 1);
        assert_eq!(next_offset, new_size);
        match &events[0].kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert!(preview.contains("Second"));
            }
            other => panic!("expected ResponseComplete, got {other:?}"),
        }
    }

    #[test]
    fn partial_line_at_snapshot_is_not_consumed() {
        let dir = TempDir::new().expect("tempdir");
        let path = dir.path().join("codex_rollout.jsonl");
        let first = r#"{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"First"}}"#;
        let second = r#"{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Second"}}"#;
        let mut file = std::fs::File::create(&path).expect("create");
        writeln!(file, "{first}").expect("write");
        let first_len = std::fs::metadata(&path).expect("meta").len();

        // 模拟写入方正在追加：只写了第二行的一半，快照停在半行中间
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .expect("open");
        let half = &second[..second.len() / 2];
        file.write_all(half.as_bytes()).expect("write half");
        let snapshot = std::fs::metadata(&path).expect("meta").len();

        let (events, next_offset) = read_events_from(&path, first_len, snapshot).expect("read");
        // 半截行不能被解析也不能被消费
        assert!(events.is_empty());
        assert_eq!(next_offset, first_len);

        // 补写完剩余部分后，下一轮能完整读到该事件
        file.write_all(second[second.len() / 2..].as_bytes())
            .expect("write rest");
        writeln!(file).expect("newline");
        let final_size = std::fs::metadata(&path).expect("meta").len();

        let (events, next_offset) = read_events_from(&path, next_offset, final_size).expect("read");
        assert_eq!(events.len(), 1);
        assert_eq!(next_offset, final_size);
        match &events[0].kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert!(preview.contains("Second"));
            }
            other => panic!("expected ResponseComplete, got {other:?}"),
        }
    }

    #[test]
    fn detects_cli_type_from_path() {
        assert_eq!(
            cli_type_from_path(Path::new("/home/.codex/sessions/a.jsonl")),
            Some(CliType::Codex)
        );
        assert_eq!(
            cli_type_from_path(Path::new("/home/.claude/projects/a.jsonl")),
            Some(CliType::Claude)
        );
        assert_eq!(cli_type_from_path(Path::new("/home/other/a.jsonl")), None);
    }

    #[test]
    fn extracts_session_id_from_rollout_filename() {
        assert_eq!(
            session_id_from_path(Path::new(
                "rollout-2026-09-07T16-33-58-01a07b00-b3d0-7951-a0fc-8f5e66370513.jsonl"
            )),
            "01a07b00-b3d0-7951-a0fc-8f5e66370513"
        );
        assert_eq!(
            session_id_from_path(Path::new("6cc12077-29c1-4faf-a38e-caf78dea6c3f.jsonl")),
            "6cc12077-29c1-4faf-a38e-caf78dea6c3f"
        );
    }
}
