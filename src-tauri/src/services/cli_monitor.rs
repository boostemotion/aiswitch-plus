//! CLI 事件监控服务：增量轮询 Codex、Claude、Pi、Oh My Pi、Antigravity
//! 的 JSONL 会话，以及 OpenCode 的 SQLite 会话，在回答完成或失败时发送系统通知。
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
    OpenCode,
    Pi,
    Omp,
    Agy,
}

impl CliType {
    pub const ALL: [Self; 6] = [
        Self::Codex,
        Self::Claude,
        Self::OpenCode,
        Self::Pi,
        Self::Omp,
        Self::Agy,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::OpenCode => "opencode",
            Self::Pi => "pi",
            Self::Omp => "omp",
            Self::Agy => "agy",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "codex" => Some(Self::Codex),
            "claude" => Some(Self::Claude),
            "opencode" => Some(Self::OpenCode),
            "pi" => Some(Self::Pi),
            "omp" => Some(Self::Omp),
            "agy" => Some(Self::Agy),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude Code",
            Self::OpenCode => "OpenCode",
            Self::Pi => "Pi",
            Self::Omp => "Oh My Pi",
            Self::Agy => "Antigravity CLI",
        }
    }

    fn mask(self) -> u64 {
        1u64 << (self as u64)
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliMonitorAgentStatus {
    pub id: String,
    pub label: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliMonitorStatus {
    pub running: bool,
    pub event_count: u64,
    pub last_event_at: Option<String>,
    pub notify_error_count: u64,
    pub last_notify_error: Option<String>,
    pub agents: Vec<CliMonitorAgentStatus>,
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
static ENABLED_AGENT_MASK: AtomicU64 = AtomicU64::new(0b11_1111);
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
fn apply_settings(settings: &crate::settings::AppSettings) {
    let mut mask = 0u64;
    for (cli, enabled) in [
        (CliType::Codex, settings.cli_monitor_codex_enabled),
        (CliType::Claude, settings.cli_monitor_claude_enabled),
        (CliType::OpenCode, settings.cli_monitor_opencode_enabled),
        (CliType::Pi, settings.cli_monitor_pi_enabled),
        (CliType::Omp, settings.cli_monitor_omp_enabled),
        (CliType::Agy, settings.cli_monitor_agy_enabled),
    ] {
        if enabled {
            mask |= cli.mask();
        }
    }
    ENABLED_AGENT_MASK.store(mask, Ordering::SeqCst);
}

pub fn set_agent_enabled(agent: &str, enabled: bool) -> Result<(), String> {
    let cli =
        CliType::from_id(agent).ok_or_else(|| format!("Unknown CLI monitor agent: {agent}"))?;
    let mut mask = ENABLED_AGENT_MASK.load(Ordering::SeqCst);
    if enabled {
        mask |= cli.mask();
    } else {
        mask &= !cli.mask();
    }
    ENABLED_AGENT_MASK.store(mask, Ordering::SeqCst);
    Ok(())
}

fn is_agent_enabled(cli: CliType) -> bool {
    ENABLED_AGENT_MASK.load(Ordering::SeqCst) & cli.mask() != 0
}

pub fn start(app: AppHandle) {
    apply_settings(&crate::settings::get_settings());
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

/// 重新建立文件基线。切换 Agent 时使用，避免重新启用后补发该 Agent 的历史完成事件。
pub fn restart(app: AppHandle) {
    stop();
    start(app);
}

pub fn is_running() -> bool {
    MONITOR_RUNNING.load(Ordering::SeqCst)
}

pub fn get_status() -> CliMonitorStatus {
    apply_settings(&crate::settings::get_settings());
    let last_event_at = LAST_EVENT_AT.lock().ok().and_then(|guard| guard.clone());
    let last_notify_error = LAST_NOTIFY_ERROR
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let last_read_error = LAST_READ_ERROR.lock().ok().and_then(|guard| guard.clone());
    let last_scan_at = LAST_SCAN_AT.lock().ok().and_then(|guard| guard.clone());
    let agents = CliType::ALL
        .into_iter()
        .map(|cli| CliMonitorAgentStatus {
            id: cli.id().to_string(),
            label: cli.label().to_string(),
            enabled: is_agent_enabled(cli),
        })
        .collect();
    CliMonitorStatus {
        running: is_running(),
        event_count: EVENT_COUNT.load(Ordering::Relaxed),
        last_event_at,
        notify_error_count: NOTIFY_ERROR_COUNT.load(Ordering::Relaxed),
        last_notify_error,
        agents,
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
    let mut opencode_state = OpenCodePollState::default();
    let mut initial_scan_completed = false;
    let mut last_event_time = Instant::now();

    while MONITOR_RUNNING.load(Ordering::SeqCst)
        && MONITOR_GENERATION.load(Ordering::SeqCst) == generation
    {
        let poll_interval = if last_event_time.elapsed() > IDLE_THRESHOLD {
            POLL_INTERVAL_IDLE
        } else {
            POLL_INTERVAL_ACTIVE
        };
        let first_scan = !initial_scan_completed;

        // 只收集已启用 Agent 的会话源；OpenCode 使用数据库时额外计为一个监听源。
        let files = collect_session_files();
        let watched_count = files.len() as u64
            + u64::from(
                is_agent_enabled(CliType::OpenCode)
                    && crate::opencode_config::get_opencode_db_path().is_file(),
            );
        FILES_WATCHED.store(watched_count, Ordering::Relaxed);
        if let Ok(mut guard) = LAST_SCAN_AT.lock() {
            *guard = Some(chrono::Utc::now().to_rfc3339());
        }
        let mut current_paths = std::collections::HashSet::new();

        for source in &files {
            let path = &source.path;
            current_paths.insert(path.clone());
            let Ok(metadata) = std::fs::metadata(path) else {
                continue;
            };
            let current_size = metadata.len();

            let last_size;
            let mut offset;
            if let Some(&(known_size, known_offset)) = known_files.get(path) {
                last_size = known_size;
                offset = known_offset;
            } else if initial_scan_completed {
                // 启动后的新会话从头读取，否则 5 秒轮询间隔内完成的新会话会被漏掉。
                last_size = 0;
                offset = 0;
            } else {
                // 应用刚启动：把已有历史会话作为基线，避免对旧内容刷屏。
                known_files.insert(path.clone(), (current_size, current_size));
                continue;
            }

            if current_size < last_size {
                // 文件被截断/重建，从头读
                offset = 0;
            }

            if current_size > offset {
                match read_events_from_for(path, source.cli, offset, current_size) {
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
        initial_scan_completed = true;

        // OpenCode 没有可追加的 JSONL：按数据库时间戳增量读取 assistant 消息。
        if is_agent_enabled(CliType::OpenCode) {
            match poll_opencode(&mut opencode_state, first_scan) {
                Ok(new_events) => {
                    EVENTS_PARSED.fetch_add(new_events.len() as u64, Ordering::Relaxed);
                    for event in new_events {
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
                }
                Err(error) => {
                    READ_ERRORS.fetch_add(1, Ordering::Relaxed);
                    if let Ok(mut guard) = LAST_READ_ERROR.lock() {
                        *guard = Some(error);
                    }
                }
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
    let Some(cli) = cli_type_from_path(path) else {
        return Ok((Vec::new(), offset));
    };
    read_events_from_for(path, cli, offset, file_size)
}

fn read_events_from_for(
    path: &Path,
    cli: CliType,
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
                    if let Some(event) = parse_event_for(cli, path, &value) {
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
    } else if path_str.contains(".omp") || path_str.contains("oh-my-pi") {
        Some(CliType::Omp)
    } else if path_str.contains(".pi") || path_str.contains("/PI/") || path_str.contains("\\PI\\") {
        Some(CliType::Pi)
    } else if path_str.contains(".gemini") || path_str.contains("antigravity") {
        Some(CliType::Agy)
    } else if path_str.contains("opencode") {
        Some(CliType::OpenCode)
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
    parse_event_for(cli, path, value)
}

fn parse_event_for(cli: CliType, path: &Path, value: &Value) -> Option<ParsedEvent> {
    let session_id = match cli {
        CliType::Codex | CliType::Claude => session_id_from_path(path),
        CliType::OpenCode | CliType::Pi | CliType::Omp | CliType::Agy => {
            path.to_string_lossy().into_owned()
        }
    };

    match cli {
        CliType::Codex => parse_codex_event(value, session_id),
        CliType::Claude => parse_claude_event(value, session_id),
        CliType::Pi | CliType::Omp => parse_pi_event(cli, value, session_id),
        CliType::Agy => parse_agy_event(value, session_id),
        CliType::OpenCode => None,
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

/// Pi / Oh My Pi 每条消息一行。最终回答的 assistant 消息带 `stopReason`；
/// `toolUse` 只是准备继续执行工具，`aborted` 不算成功完成。
fn parse_pi_event(cli: CliType, value: &Value, session_id: String) -> Option<ParsedEvent> {
    if value.get("type").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let message = value.get("message")?;
    if message.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let stop_reason = message
        .get("stopReason")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match stop_reason {
        "stop" | "length" => Some(ParsedEvent {
            cli,
            session_id,
            kind: ParsedEventKind::ResponseComplete {
                preview: truncate_preview(
                    &pi_content_text(message.get("content")).unwrap_or_default(),
                ),
            },
        }),
        "error" => Some(ParsedEvent {
            cli,
            session_id,
            kind: ParsedEventKind::Error {
                message: truncate_preview(
                    message
                        .get("errorMessage")
                        .and_then(Value::as_str)
                        .filter(|text| !text.trim().is_empty())
                        .unwrap_or("Unknown error"),
                ),
            },
        }),
        _ => None,
    }
}

fn pi_content_text(content: Option<&Value>) -> Option<String> {
    match content? {
        Value::String(text) => Some(text.clone()),
        Value::Array(items) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .next_back()
            .map(str::to_string),
        _ => None,
    }
}

/// Antigravity 把每轮最终回复写成没有 `tool_calls`、状态为 `DONE` 的
/// `PLANNER_RESPONSE`。带工具的响应只是中间步骤，不触发完成通知。
fn parse_agy_event(value: &Value, session_id: String) -> Option<ParsedEvent> {
    match value.get("type").and_then(Value::as_str)? {
        "ERROR_MESSAGE" => {
            let message = value
                .get("error")
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .or_else(|| value.get("content").and_then(Value::as_str))
                .unwrap_or("Unknown error");
            Some(ParsedEvent {
                cli: CliType::Agy,
                session_id,
                kind: ParsedEventKind::Error {
                    message: truncate_preview(message),
                },
            })
        }
        "PLANNER_RESPONSE"
            if value.get("status").and_then(Value::as_str) == Some("DONE")
                && value
                    .get("tool_calls")
                    .and_then(Value::as_array)
                    .is_none_or(Vec::is_empty) =>
        {
            Some(ParsedEvent {
                cli: CliType::Agy,
                session_id,
                kind: ParsedEventKind::ResponseComplete {
                    preview: truncate_preview(
                        value
                            .get("content")
                            .and_then(Value::as_str)
                            .unwrap_or_default(),
                    ),
                },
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

#[derive(Default)]
struct OpenCodePollState {
    db_path: Option<String>,
    table: Option<&'static str>,
    last_timestamp: i64,
    initialized: bool,
}

fn poll_opencode(
    state: &mut OpenCodePollState,
    skip_history: bool,
) -> Result<Vec<ParsedEvent>, String> {
    poll_opencode_path(
        &crate::opencode_config::get_opencode_db_path(),
        state,
        skip_history,
    )
}

fn poll_opencode_path(
    db_path: &Path,
    state: &mut OpenCodePollState,
    skip_history: bool,
) -> Result<Vec<ParsedEvent>, String> {
    if !db_path.is_file() {
        *state = OpenCodePollState::default();
        return Ok(Vec::new());
    }
    let db_key = db_path.to_string_lossy().into_owned();
    let conn = rusqlite::Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("Open OpenCode database {}: {error}", db_path.display()))?;
    let _ = conn.busy_timeout(Duration::from_millis(250));

    let table_exists = |table: &str| -> bool {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false)
    };
    let table = if table_exists("session_message") {
        "session_message"
    } else if table_exists("message") {
        "message"
    } else {
        return Ok(Vec::new());
    };

    if !state.initialized
        || state.db_path.as_deref() != Some(db_key.as_str())
        || state.table != Some(table)
    {
        let sql = if table == "session_message" {
            "SELECT COALESCE(MAX(time_updated), 0) FROM session_message WHERE type = 'assistant'"
        } else {
            "SELECT COALESCE(MAX(time_created), 0) FROM message"
        };
        state.last_timestamp = if skip_history {
            conn.query_row(sql, [], |row| row.get::<_, i64>(0))
                .unwrap_or(0)
        } else {
            0
        };
        state.db_path = Some(db_key);
        state.table = Some(table);
        state.initialized = true;
        if skip_history {
            return Ok(Vec::new());
        }
    }

    let mut events = Vec::new();
    let mut next_timestamp = state.last_timestamp;
    if table == "session_message" {
        let mut stmt = conn
            .prepare(
                "SELECT session_id, time_updated, data FROM session_message                  WHERE type = 'assistant' AND time_updated > ?1                  ORDER BY time_updated ASC, rowid ASC",
            )
            .map_err(|error| format!("Prepare OpenCode message query: {error}"))?;
        let rows = stmt
            .query_map([state.last_timestamp], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|error| format!("Query OpenCode messages: {error}"))?;
        for row in rows.flatten() {
            next_timestamp = next_timestamp.max(row.1);
            if let Ok(value) = serde_json::from_str::<Value>(&row.2) {
                if let Some(event) = parse_opencode_message(&row.0, &value) {
                    events.push(event);
                }
            }
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT session_id, time_created, data FROM message                  WHERE time_created > ?1 ORDER BY time_created ASC, rowid ASC",
            )
            .map_err(|error| format!("Prepare OpenCode V1 message query: {error}"))?;
        let rows = stmt
            .query_map([state.last_timestamp], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|error| format!("Query OpenCode V1 messages: {error}"))?;
        for row in rows.flatten() {
            next_timestamp = next_timestamp.max(row.1);
            if let Ok(value) = serde_json::from_str::<Value>(&row.2) {
                if value.get("role").and_then(Value::as_str) == Some("assistant") {
                    if let Some(event) = parse_opencode_message(&row.0, &value) {
                        events.push(event);
                    }
                }
            }
        }
    }
    state.last_timestamp = next_timestamp;
    Ok(events)
}

fn parse_opencode_message(session_id: &str, value: &Value) -> Option<ParsedEvent> {
    if let Some(error) = value.get("error").filter(|error| !error.is_null()) {
        let name = error
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if name != "MessageAbortedError" {
            let message = error
                .pointer("/data/message")
                .and_then(Value::as_str)
                .or_else(|| error.get("message").and_then(Value::as_str))
                .or_else(|| error.get("name").and_then(Value::as_str))
                .unwrap_or("Unknown error");
            return Some(ParsedEvent {
                cli: CliType::OpenCode,
                session_id: session_id.to_string(),
                kind: ParsedEventKind::Error {
                    message: truncate_preview(message),
                },
            });
        }
        return None;
    }

    let finish = value.get("finish").and_then(Value::as_str);
    let completed_without_finish = finish.is_none()
        && value
            .pointer("/time/completed")
            .is_some_and(|completed| !completed.is_null());
    if !completed_without_finish && !matches!(finish, Some("stop" | "length" | "content-filter")) {
        return None;
    }

    let preview = value
        .get("text")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| last_content_text(value))
        .or_else(|| pi_content_text(value.get("content")))
        .unwrap_or_default();
    Some(ParsedEvent {
        cli: CliType::OpenCode,
        session_id: session_id.to_string(),
        kind: ParsedEventKind::ResponseComplete {
            preview: truncate_preview(&preview),
        },
    })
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

#[derive(Debug, Clone)]
struct MonitoredFile {
    cli: CliType,
    path: PathBuf,
}

fn push_files(
    files: &mut Vec<MonitoredFile>,
    cli: CliType,
    paths: impl IntoIterator<Item = PathBuf>,
) {
    files.extend(paths.into_iter().map(|path| MonitoredFile { cli, path }));
}

/// 收集已启用 Agent 的 JSONL 会话文件；OpenCode 的 SQLite 在监控循环中单独增量轮询。
fn collect_session_files() -> Vec<MonitoredFile> {
    let mut files = Vec::new();

    if is_agent_enabled(CliType::Codex) {
        let codex_dir = get_codex_config_dir();
        let mut paths = Vec::new();
        collect_jsonl_files(&codex_dir.join("sessions"), &mut paths);
        collect_jsonl_files(&codex_dir.join("archived_sessions"), &mut paths);
        push_files(&mut files, CliType::Codex, paths);
    }

    if is_agent_enabled(CliType::Claude) {
        let mut paths = Vec::new();
        collect_jsonl_files(&claude_projects_dir(), &mut paths);
        push_files(&mut files, CliType::Claude, paths);
    }

    if is_agent_enabled(CliType::Pi) {
        push_files(
            &mut files,
            CliType::Pi,
            crate::session_manager::providers::pi::notification_files(),
        );
    }

    if is_agent_enabled(CliType::Omp) {
        push_files(
            &mut files,
            CliType::Omp,
            crate::session_manager::providers::omp::notification_files(),
        );
    }

    if is_agent_enabled(CliType::Agy) {
        push_files(
            &mut files,
            CliType::Agy,
            crate::session_manager::providers::agy::notification_files(),
        );
    }

    let mut seen = std::collections::HashSet::new();
    files.retain(|file| seen.insert(file.path.clone()));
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
    const PI_PATH: &str = "/home/user/.pi/agent/sessions/project/pi-session.jsonl";
    const OMP_PATH: &str = "/home/user/.omp/agent/sessions/project/omp-session.jsonl";
    const AGY_PATH: &str = "/home/user/.gemini/antigravity-cli/brain/session-id/.system_generated/logs/transcript_full.jsonl";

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
        let midpoint = second.len() / 2;
        file.write_all(&second.as_bytes()[..midpoint])
            .expect("write half");
        let snapshot = std::fs::metadata(&path).expect("meta").len();

        let (events, next_offset) = read_events_from(&path, first_len, snapshot).expect("read");
        // 半截行不能被解析也不能被消费
        assert!(events.is_empty());
        assert_eq!(next_offset, first_len);

        // 补写完剩余部分后，下一轮能完整读到该事件
        file.write_all(&second.as_bytes()[midpoint..])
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
    #[test]
    fn parses_pi_and_omp_final_answers() {
        for (cli, path) in [(CliType::Pi, PI_PATH), (CliType::Omp, OMP_PATH)] {
            let line = r#"{"type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"thinking","thinking":"work"},{"type":"text","text":"finished"}]}}"#;
            let value: Value = serde_json::from_str(line).expect("parse");
            let event = parse_event_for(cli, Path::new(path), &value).expect("event");
            assert_eq!(event.cli, cli);
            match event.kind {
                ParsedEventKind::ResponseComplete { preview } => assert_eq!(preview, "finished"),
                other => panic!("expected completion, got {other:?}"),
            }
        }
    }

    #[test]
    fn pi_tool_use_does_not_complete_but_errors_do() {
        let tool: Value = serde_json::from_str(
            r#"{"type":"message","message":{"role":"assistant","stopReason":"toolUse","content":[{"type":"toolCall","id":"c","name":"bash"}]}}"#,
        )
        .expect("parse");
        assert!(parse_event_for(CliType::Pi, Path::new(PI_PATH), &tool).is_none());
        let error: Value = serde_json::from_str(
            r#"{"type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"provider rejected request","content":[]}}"#,
        )
        .expect("parse");
        let event = parse_event_for(CliType::Pi, Path::new(PI_PATH), &error).expect("event");
        match event.kind {
            ParsedEventKind::Error { message } => assert!(message.contains("provider rejected")),
            other => panic!("expected error, got {other:?}"),
        }
    }

    #[test]
    fn parses_antigravity_final_planner_response_and_error() {
        let final_line: Value = serde_json::from_str(
            r#"{"step_index":4,"type":"PLANNER_RESPONSE","status":"DONE","content":"analysis complete"}"#,
        )
        .expect("parse");
        let event = parse_event_for(CliType::Agy, Path::new(AGY_PATH), &final_line).expect("event");
        match event.kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert_eq!(preview, "analysis complete")
            }
            other => panic!("expected completion, got {other:?}"),
        }
        let tool_line: Value = serde_json::from_str(
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"","tool_calls":[{"name":"run_command"}]}"#,
        )
        .expect("parse");
        assert!(parse_event_for(CliType::Agy, Path::new(AGY_PATH), &tool_line).is_none());
        let error_line: Value = serde_json::from_str(
            r#"{"step_index":5,"type":"ERROR_MESSAGE","error":"quota exceeded"}"#,
        )
        .expect("parse");
        let event = parse_event_for(CliType::Agy, Path::new(AGY_PATH), &error_line).expect("event");
        assert!(matches!(event.kind, ParsedEventKind::Error { .. }));
    }

    #[test]
    fn parses_opencode_assistant_completion_and_ignores_tool_steps() {
        let complete: Value = serde_json::from_str(
            r#"{"role":"assistant","finish":"stop","content":[{"type":"text","text":"opencode done"}]}"#,
        )
        .expect("parse");
        let event = parse_opencode_message("ses_test", &complete).expect("event");
        assert_eq!(event.cli, CliType::OpenCode);
        match event.kind {
            ParsedEventKind::ResponseComplete { preview } => {
                assert_eq!(preview, "opencode done")
            }
            other => panic!("expected completion, got {other:?}"),
        }
        let intermediate: Value =
            serde_json::from_str(r#"{"role":"assistant","finish":"tool-calls"}"#).expect("parse");
        assert!(parse_opencode_message("ses_test", &intermediate).is_none());
        let aborted: Value = serde_json::from_str(
            r#"{"role":"assistant","error":{"name":"MessageAbortedError","data":{"message":"aborted"}}}"#,
        )
        .expect("parse");
        assert!(parse_opencode_message("ses_test", &aborted).is_none());
    }
    #[test]
    fn opencode_sqlite_cursor_skips_history_and_emits_new_completion() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let dir = TempDir::new().expect("tempdir");
        let db = dir.path().join("opencode.db");
        let conn = rusqlite::Connection::open(&db).expect("create db");
        conn.execute_batch(
            "CREATE TABLE session_message (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                type TEXT NOT NULL,
                seq INTEGER NOT NULL,
                data TEXT NOT NULL,
                time_created INTEGER NOT NULL,
                time_updated INTEGER NOT NULL
            );",
        )
        .expect("schema");
        conn.execute(
            "INSERT INTO session_message VALUES ('m_old','ses_1','assistant',1,?1,100,100)",
            [r#"{"finish":"stop","content":[{"type":"text","text":"old"}]}"#],
        )
        .expect("history");
        drop(conn);

        let mut state = OpenCodePollState::default();
        assert!(poll_opencode_path(&db, &mut state, true)
            .expect("baseline")
            .is_empty());
        let conn = rusqlite::Connection::open(&db).expect("reopen db");
        conn.execute(
            "INSERT INTO session_message VALUES ('m_new','ses_2','assistant',2,?1,200,200)",
            [r#"{"finish":"stop","content":[{"type":"text","text":"new answer"}]}"#],
        )
        .expect("new completion");
        drop(conn);

        let events = poll_opencode_path(&db, &mut state, false).expect("poll");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].cli, CliType::OpenCode);
        match &events[0].kind {
            ParsedEventKind::ResponseComplete { preview } => assert_eq!(preview, "new answer"),
            other => panic!("expected completion, got {other:?}"),
        }
    }
}
