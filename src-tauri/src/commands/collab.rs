//! Fixed Pi worker bridge installer and status.

use crate::app_config::AppType;
use crate::config::{atomic_write, get_home_dir};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;

const BRIDGE_JS: &str = include_str!("collab_worker.js");
const SKILL_NAME: &str = "aiswitch-collab";
const DEFAULT_PROVIDER: &str = "com";
const DEFAULT_MODEL: &str = "deepseek/deepseek-v4.1-flash";
const DEFAULT_THINKING: &str = "high";
const PI_THINKING_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabSkillStatus {
    pub app: String,
    pub label: String,
    pub installed: bool,
    pub outdated: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollabPiModel {
    pub provider: String,
    pub model: String,
    pub thinking_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabWorkerSummary {
    pub project: String,
    pub role: String,
    pub session_id: String,
    pub model: String,
    pub thinking: String,
    pub runs: u64,
    pub last_status: String,
    pub last_used_at: Option<String>,
    pub last_error: String,
    pub last_job_id: String,
    pub last_summary: String,
    pub last_log_path: String,
    pub wake_status: String,
    pub wake_agent: String,
    pub wake_error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabStatus {
    pub bridge_installed: bool,
    pub bridge_outdated: bool,
    pub bridge_path: String,
    pub state_dir: String,
    pub node_version: Option<String>,
    pub pi_cli_path: Option<String>,
    pub pi_agent_dir: Option<String>,
    pub provider: String,
    pub model: String,
    pub thinking: String,
    pub worker_count: usize,
    pub workers: Vec<CollabWorkerSummary>,
    pub apps: Vec<CollabSkillStatus>,
}

pub(crate) fn collab_root_dir() -> PathBuf {
    get_home_dir().join(".aiswitch-collab")
}

fn bridge_path() -> PathBuf {
    collab_root_dir().join("aiswitch-collab.mjs")
}

fn config_path() -> PathBuf {
    collab_root_dir().join("config.json")
}

fn projects_dir() -> PathBuf {
    collab_root_dir().join("projects")
}

fn app_config_root(app: &AppType) -> PathBuf {
    if let Some(dir) = crate::settings::get_override_dir(app) {
        return dir;
    }
    match app {
        AppType::Codex => get_home_dir().join(".codex"),
        AppType::Claude => get_home_dir().join(".claude"),
        AppType::OpenCode => get_home_dir().join(".config").join("opencode"),
        _ => get_home_dir().join(".config").join("aiswitch"),
    }
}

fn skill_dir(app: &AppType) -> PathBuf {
    app_config_root(app).join("skills").join(SKILL_NAME)
}

fn skill_path(app: &AppType) -> PathBuf {
    skill_dir(app).join("SKILL.md")
}

fn find_pi_cli() -> Option<PathBuf> {
    if let Ok(value) = std::env::var("AISWITCH_PI_CLI") {
        let path = PathBuf::from(value);
        if path.is_file() {
            return Some(path);
        }
    }
    let mut roots = Vec::new();
    if let Some(dir) = crate::commands::misc::program_locations::managed_program_dir("pi") {
        roots.push(PathBuf::from(dir));
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push(
            PathBuf::from(appdata)
                .join("npm")
                .join("node_modules")
                .join("@earendil-works")
                .join("pi-coding-agent"),
        );
    }
    roots.push(get_home_dir().join(".pi").join("agent"));
    for root in roots {
        for candidate in [
            root.join("dist").join("bundle").join("cli.js"),
            root.join("node_modules")
                .join("@earendil-works")
                .join("pi-coding-agent")
                .join("dist")
                .join("bundle")
                .join("cli.js"),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

static NODE_VERSION: OnceLock<Option<String>> = OnceLock::new();

fn node_command() -> Command {
    let command = Command::new("node");
    #[cfg(windows)]
    let command = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut command = command;
        command.creation_flags(CREATE_NO_WINDOW);
        command
    };
    command
}

fn node_version() -> Option<String> {
    NODE_VERSION
        .get_or_init(|| {
            let output = node_command().arg("--version").output().ok()?;
            output
                .status
                .success()
                .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
        })
        .clone()
}

fn default_bridge_config() -> Value {
    json!({
        "provider": DEFAULT_PROVIDER,
        "model": DEFAULT_MODEL,
        "thinking": DEFAULT_THINKING,
        "role": "coder",
        "piCli": find_pi_cli().map(|path| path.to_string_lossy().to_string()).unwrap_or_default(),
        "piAgentDir": crate::pi_config::get_pi_agent_dir().map(|path| path.to_string_lossy().to_string()).unwrap_or_default(),
        "tools": "read,grep,find,ls,bash,powershell,edit,write"
    })
}

fn read_stored_config() -> Option<Value> {
    let raw = std::fs::read_to_string(config_path()).ok()?;
    let value = serde_json::from_str::<Value>(&raw).ok()?;
    value.is_object().then_some(value)
}

fn bridge_config() -> Value {
    let defaults = default_bridge_config();
    let mut config = defaults.clone();
    if let Some(existing) = read_stored_config() {
        if let (Some(base), Some(extra)) = (config.as_object_mut(), existing.as_object()) {
            for (key, value) in extra {
                if (key == "piCli" || key == "piAgentDir")
                    && value.as_str().is_some_and(|text| text.trim().is_empty())
                {
                    continue;
                }
                base.insert(key.clone(), value.clone());
            }
        }
    }
    if let Some(object) = config.as_object_mut() {
        for key in ["provider", "model"] {
            let valid = object
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty());
            if !valid {
                if let Some(default_value) = defaults.get(key) {
                    object.insert(key.to_string(), default_value.clone());
                }
            }
        }
        let thinking = object
            .get("thinking")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !PI_THINKING_LEVELS.contains(&thinking) {
            object.insert(
                "thinking".to_string(),
                Value::String(DEFAULT_THINKING.to_string()),
            );
        }
    }
    config
}

fn validate_thinking(thinking: &str) -> Result<&str, String> {
    let trimmed = thinking.trim();
    if PI_THINKING_LEVELS.contains(&trimmed) {
        Ok(trimmed)
    } else {
        Err(format!(
            "不支持的思考档位: {thinking}（可选: {}）",
            PI_THINKING_LEVELS.join(", ")
        ))
    }
}

fn save_collab_config_inner(
    provider: String,
    model: String,
    thinking: String,
) -> Result<CollabStatus, String> {
    let provider = provider.trim();
    let model = model.trim();
    if provider.is_empty() {
        return Err("Provider 不能为空".to_string());
    }
    if model.is_empty() {
        return Err("模型不能为空".to_string());
    }
    let thinking = validate_thinking(&thinking)?;
    let root = collab_root_dir();
    std::fs::create_dir_all(&root).map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    let mut config = bridge_config();
    let Some(object) = config.as_object_mut() else {
        return Err("协作代理配置格式无效".to_string());
    };
    object.insert("provider".to_string(), Value::String(provider.to_string()));
    object.insert("model".to_string(), Value::String(model.to_string()));
    object.insert("thinking".to_string(), Value::String(thinking.to_string()));
    let data = serde_json::to_vec_pretty(&config)
        .map_err(|error| format!("生成协作代理配置失败: {error}"))?;
    atomic_write(&config_path(), &data)
        .map_err(|error| format!("写入协作代理配置失败: {error}"))?;
    Ok(get_collab_status_inner())
}

fn parse_bool_cell(value: &str) -> bool {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "" | "-" | "--" | "—" | "no" | "false" | "n" | "0" | "none" | "✗" | "✘" | "×"
    )
}

fn is_table_border_line(line: &str) -> bool {
    let mut has_border = false;
    for ch in line.chars() {
        if ch.is_whitespace() {
            continue;
        }
        if "─━═-+=|│┼├┤┬┴┌┐└┘╭╮╰╯".contains(ch) {
            has_border = true;
            continue;
        }
        return false;
    }
    has_border
}

fn parse_pi_models_table(output: &str) -> Vec<CollabPiModel> {
    use std::collections::BTreeMap;
    let mut found: BTreeMap<(String, String), bool> = BTreeMap::new();
    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() || is_table_border_line(line) {
            continue;
        }
        let cells: Vec<&str> = if line.contains('|') || line.contains('│') {
            line.split(['|', '│'])
                .map(str::trim)
                .filter(|cell| !cell.is_empty())
                .collect()
        } else {
            line.split_whitespace().collect()
        };
        if cells.len() < 5 {
            continue;
        }
        if cells[0].eq_ignore_ascii_case("provider")
            || cells[0].chars().all(|ch| ch == '-' || ch == '=')
        {
            continue;
        }
        let provider = cells[0].trim();
        let model = cells[1].trim();
        if provider.is_empty() || model.is_empty() {
            continue;
        }
        let thinking_supported = cells
            .get(4)
            .map(|cell| parse_bool_cell(cell))
            .unwrap_or(false);
        found
            .entry((provider.to_string(), model.to_string()))
            .and_modify(|supported| *supported = *supported || thinking_supported)
            .or_insert(thinking_supported);
    }
    let mut models: Vec<CollabPiModel> = found
        .into_iter()
        .map(|((provider, model), thinking_supported)| CollabPiModel {
            provider,
            model,
            thinking_supported,
        })
        .collect();
    models.sort_by(|left, right| {
        left.provider
            .to_lowercase()
            .cmp(&right.provider.to_lowercase())
            .then_with(|| left.model.to_lowercase().cmp(&right.model.to_lowercase()))
            .then_with(|| left.provider.cmp(&right.provider))
            .then_with(|| left.model.cmp(&right.model))
    });
    models
}

fn list_collab_pi_models_inner() -> Result<Vec<CollabPiModel>, String> {
    let config = bridge_config();
    let configured_pi_cli = config
        .get("piCli")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|path| path.is_file());
    let pi_cli = find_pi_cli()
        .or(configured_pi_cli)
        .ok_or_else(|| "未找到 Pi CLI".to_string())?;
    let mut command = node_command();
    command.arg(&pi_cli).arg("--offline").arg("--list-models");
    let agent_dir = crate::pi_config::get_pi_agent_dir()
        .ok()
        .filter(|path| !path.as_os_str().is_empty())
        .or_else(|| {
            config
                .get("piAgentDir")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .map(PathBuf::from)
        });
    if let Some(agent_dir) = agent_dir {
        command.env("PI_CODING_AGENT_DIR", agent_dir);
    }
    let output = command
        .output()
        .map_err(|error| format!("读取 Pi 模型列表失败: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if stderr.trim().is_empty() {
            stdout.trim().to_string()
        } else {
            stderr.trim().to_string()
        };
        return Err(format!(
            "读取 Pi 模型列表失败: {}",
            if detail.is_empty() {
                "Pi CLI 退出异常".to_string()
            } else {
                detail
            }
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_pi_models_table(&stdout))
}

fn skill_markdown() -> String {
    let bridge = bridge_path().to_string_lossy().replace('\\', "/");
    format!(
        "---\nname: aiswitch-collab\ndescription: 仅在用户当前消息显式调用 aiswitch-collab Skill 或明确要求“协作代理 / 派 Pi 子代理 / 固定 Pi Worker”时使用；不得因普通编码任务自动使用。Use ONLY when the user's current message explicitly invokes the aiswitch-collab skill or explicitly asks to dispatch the fixed Pi Worker. Never use this skill automatically for ordinary coding tasks.\n---\n\n# AIswitch Collaboration Worker\n\nThis is an explicit-only, single-task workflow. It is NOT a project-wide or persistent mode. Remembered: the fixed Pi session, not an automatic trigger mode（记住的是固定会话，不是自动触发模式）. After one invocation, ordinary later messages must explicitly invoke `aiswitch-collab` or explicitly ask for a fixed Pi Worker / Pi subagent again; otherwise return to normal coding-agent behavior.\n\n## When to use\n\n- Use ONLY when the user's current message explicitly invokes `aiswitch-collab` or explicitly asks for 协作代理 / 派 Pi 子代理 / 固定 Pi Worker.\n- Never use this skill automatically for ordinary coding tasks, and never make a project permanently collaborative.\n- The trigger is single-use. If the user has not explicitly invoked it again in a new message, return to normal coding-agent behavior.\n\n## Roles and dispatch count\n\n- The main agent decides the roles and how many workers to dispatch. Default: one `coder`.\n- Pass `--role <role>` with a safe slug: `coder` (implement/fix), `builder` (build/compile), `verifier` (tests/verification), or another safe slug. Each (project, role) keeps its own fixed Pi session, state and lock.\n- Only add `builder` or `verifier` when the task benefits from it. Expensive compile or verification work can be dispatched to a fixed `builder` or `verifier` session after the `coder` finishes, so it runs in the background instead of occupying the main agent.\n- Do NOT start a `builder` or `verifier` in parallel with a writing `coder` or other writing worker in the same workspace; wait until the writing worker finishes to avoid race conditions.\n- Use `reset` only when the user explicitly asks; pass `--role` to target one role without resetting other roles.\n- Do not modify Codex MCP configuration or restart Codex app-server.\n\n## Dispatch steps (main agent)\n\n1. Understand the user's request.\n2. Write ONE concise self-contained task brief to <project>/.aiswitch-collab-task.md. Include the user request, relevant files or symbols, constraints, and verification commands.\n3. From the project directory run:\n\n   node \"{}\" send --project \"<project>\" --role coder --task-file \"<project>/.aiswitch-collab-task.md\"\n\n4. Remove the brief after dispatch; the bridge already stored its content in the job file.\n5. Reply briefly that the task was dispatched, include the role and job id, and say whether automatic wake is available (`wakeStatus` / `wakeAgent` from the JSON). Then END the turn.\n6. Do NOT sleep, poll, wait (`--wait`), repeatedly call `status`, implement the task yourself, review code, or rerun tests. The Pi Worker runs in the background.\n\n## Completion wake\n\n- A worker completion wake is not a new user task.\n- Report only done/failed, the role, the short worker summary, and the log path.\n- Do not read source or diffs, do not review the implementation, do not rerun tests, and do not modify files unless the user explicitly asks later. If the user explicitly asks for a review later, handle it separately.\n- The Pi Worker is responsible for completing the task, running necessary checks, and writing a concise summary.\n",
        bridge
    )
}

fn workers() -> Vec<CollabWorkerSummary> {
    let Ok(entries) = std::fs::read_dir(projects_dir()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json")
            || path
                .file_stem()
                .and_then(|value| value.to_str())
                .is_some_and(|name| name.starts_with("archive-"))
        {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let Some(project) = value.get("project").and_then(Value::as_str) else {
            continue;
        };
        let Some(session_id) = value.get("sessionId").and_then(Value::as_str) else {
            continue;
        };
        found.push(CollabWorkerSummary {
            project: project.to_string(),
            role: value
                .get("role")
                .and_then(Value::as_str)
                .filter(|role| !role.trim().is_empty())
                .unwrap_or("coder")
                .to_string(),
            session_id: session_id.to_string(),
            model: value
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_MODEL)
                .to_string(),
            thinking: value
                .get("thinking")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_THINKING)
                .to_string(),
            runs: value.get("runs").and_then(Value::as_u64).unwrap_or(0),
            last_status: value
                .get("lastStatus")
                .and_then(Value::as_str)
                .unwrap_or("new")
                .to_string(),
            last_used_at: value
                .get("lastUsedAt")
                .and_then(Value::as_str)
                .map(str::to_string),
            last_error: value
                .get("lastError")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            last_job_id: value
                .get("lastJobId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            last_summary: value
                .get("lastSummary")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            last_log_path: value
                .get("lastLogPath")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            wake_status: value
                .get("wakeStatus")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            wake_agent: value
                .get("wakeAgent")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            wake_error: value
                .get("wakeError")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        });
    }
    found.sort_by(|left, right| right.last_used_at.cmp(&left.last_used_at));
    found
}

fn file_outdated(path: &std::path::Path, expected: &str) -> bool {
    if !path.is_file() {
        return false;
    }
    std::fs::read(path)
        .map(|bytes| bytes != expected.as_bytes())
        .unwrap_or(true)
}

fn skill_status(app: &AppType, label: &str) -> CollabSkillStatus {
    let path = skill_path(app);
    let installed = path.is_file();
    let outdated = file_outdated(&path, &skill_markdown());
    CollabSkillStatus {
        app: match app {
            AppType::Codex => "codex",
            AppType::Claude => "claude",
            AppType::OpenCode => "opencode",
            _ => "unknown",
        }
        .to_string(),
        label: label.to_string(),
        installed,
        outdated,
        path: path.to_string_lossy().to_string(),
    }
}

fn get_collab_status_inner() -> CollabStatus {
    let workers = workers();
    let config = bridge_config();
    let bridge = bridge_path();
    let bridge_installed = bridge.is_file();
    let bridge_outdated = file_outdated(&bridge, BRIDGE_JS);
    CollabStatus {
        bridge_installed,
        bridge_outdated,
        bridge_path: bridge.to_string_lossy().to_string(),
        state_dir: collab_root_dir().to_string_lossy().to_string(),
        node_version: node_version(),
        pi_cli_path: find_pi_cli().map(|path| path.to_string_lossy().to_string()),
        pi_agent_dir: crate::pi_config::get_pi_agent_dir()
            .ok()
            .map(|path| path.to_string_lossy().to_string()),
        provider: config
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_PROVIDER)
            .to_string(),
        model: config
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_MODEL)
            .to_string(),
        thinking: config
            .get("thinking")
            .and_then(Value::as_str)
            .unwrap_or(DEFAULT_THINKING)
            .to_string(),
        worker_count: workers.len(),
        workers,
        apps: vec![
            skill_status(&AppType::Codex, "Codex"),
            skill_status(&AppType::Claude, "Claude Code"),
            skill_status(&AppType::OpenCode, "OpenCode"),
        ],
    }
}

fn install_collab_bridge_inner() -> Result<CollabStatus, String> {
    let root = collab_root_dir();
    std::fs::create_dir_all(root.join("projects"))
        .map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    atomic_write(&bridge_path(), BRIDGE_JS.as_bytes())
        .map_err(|error| format!("写入协作桥接器失败: {error}"))?;
    let config = serde_json::to_vec_pretty(&bridge_config())
        .map_err(|error| format!("生成协作代理配置失败: {error}"))?;
    atomic_write(&config_path(), &config)
        .map_err(|error| format!("写入协作代理配置失败: {error}"))?;
    Ok(get_collab_status_inner())
}

fn install_collab_skill_inner(app: &str) -> Result<CollabStatus, String> {
    let app_type = match app {
        "codex" => AppType::Codex,
        "claude" => AppType::Claude,
        "opencode" => AppType::OpenCode,
        _ => return Err(format!("不支持的协作主代理: {app}")),
    };
    if !bridge_path().is_file() {
        let _ = install_collab_bridge_inner()?;
    }
    let path = skill_path(&app_type);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("创建 Skill 目录失败: {error}"))?;
    }
    atomic_write(&path, skill_markdown().as_bytes())
        .map_err(|error| format!("写入协作 Skill 失败: {error}"))?;
    Ok(get_collab_status_inner())
}

fn uninstall_collab_skill_inner(app: &str) -> Result<CollabStatus, String> {
    let app_type = match app {
        "codex" => AppType::Codex,
        "claude" => AppType::Claude,
        "opencode" => AppType::OpenCode,
        _ => return Err(format!("不支持的协作主代理: {app}")),
    };
    let dir = skill_dir(&app_type);
    if dir.file_name().and_then(|name| name.to_str()) != Some(SKILL_NAME) {
        return Err("拒绝删除非协作 Skill 目录".to_string());
    }
    match std::fs::symlink_metadata(&dir) {
        Ok(_) => {
            if let Err(error) = std::fs::remove_dir_all(&dir) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!("卸载协作 Skill 失败: {error}"));
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("读取协作 Skill 目录失败: {error}")),
    }
    Ok(get_collab_status_inner())
}

fn install_collab_all_inner() -> Result<CollabStatus, String> {
    install_collab_bridge_inner()?;
    for app in ["codex", "claude", "opencode"] {
        install_collab_skill_inner(app)?;
    }
    Ok(get_collab_status_inner())
}

#[tauri::command]
pub async fn list_collab_pi_models() -> Result<Vec<CollabPiModel>, String> {
    tauri::async_runtime::spawn_blocking(list_collab_pi_models_inner)
        .await
        .map_err(|error| format!("读取 Pi 模型列表失败: {error}"))?
}

#[tauri::command]
pub async fn save_collab_config(
    provider: String,
    model: String,
    thinking: String,
) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_collab_config_inner(provider, model, thinking)
    })
    .await
    .map_err(|error| format!("保存协作代理配置失败: {error}"))?
}

fn normalize_collab_role(role: Option<String>) -> Result<String, String> {
    let raw = role.unwrap_or_default().trim().to_ascii_lowercase();
    if raw.is_empty() {
        return Ok("coder".to_string());
    }
    let valid = raw.len() <= 32
        && raw
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric())
        && raw
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-');
    if valid {
        Ok(raw)
    } else {
        Err(format!("无效的协作角色: {raw}"))
    }
}

fn reset_collab_worker_inner(project: String, role: Option<String>) -> Result<String, String> {
    if !bridge_path().is_file() {
        return Err("协作桥接器尚未安装".to_string());
    }
    let role = normalize_collab_role(role)?;
    let output = node_command()
        .arg(bridge_path())
        .arg("reset")
        .arg("--project")
        .arg(&project)
        .arg("--role")
        .arg(&role)
        .output()
        .map_err(|error| format!("启动协作桥接器失败: {error}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[tauri::command]
pub async fn get_collab_status() -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(get_collab_status_inner)
        .await
        .map_err(|error| format!("协作代理状态查询失败: {error}"))
}

#[tauri::command]
pub async fn install_collab_bridge() -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(install_collab_bridge_inner)
        .await
        .map_err(|error| format!("安装协作桥接器失败: {error}"))?
}

#[tauri::command]
pub async fn install_collab_skill(app: String) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || install_collab_skill_inner(&app))
        .await
        .map_err(|error| format!("安装协作 Skill 失败: {error}"))?
}

#[tauri::command]
pub async fn uninstall_collab_skill(app: String) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || uninstall_collab_skill_inner(&app))
        .await
        .map_err(|error| format!("卸载协作 Skill 失败: {error}"))?
}

#[tauri::command]
pub async fn install_collab_all() -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(install_collab_all_inner)
        .await
        .map_err(|error| format!("安装协作代理失败: {error}"))?
}

#[tauri::command]
pub async fn reset_collab_worker(project: String, role: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || reset_collab_worker_inner(project, role))
        .await
        .map_err(|error| format!("重置协作 Worker 失败: {error}"))?
}

#[tauri::command]
pub fn open_collab_folder(handle: tauri::AppHandle) -> Result<bool, String> {
    let dir = collab_root_dir();
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    crate::host_open::open_path(&handle, &dir)
        .map_err(|error| format!("打开协作代理目录失败: {error}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_text_points_to_the_installed_bridge() {
        let text = skill_markdown();
        assert!(text.contains("send --project"));
        assert!(text.contains("aiswitch-collab-task.md"));
        assert!(text.contains("fixed Pi Worker"));
    }

    #[test]
    fn skill_text_is_explicit_only_and_forbids_main_agent_polling_or_review() {
        let text = skill_markdown();
        assert!(text.contains("仅在用户当前消息显式调用 aiswitch-collab Skill"));
        assert!(text.contains("不得因普通编码任务自动使用"));
        assert!(text.contains("Use ONLY when the user's current message explicitly"));
        assert!(text.contains("Never use this skill automatically for ordinary coding tasks"));
        assert!(text.contains("NOT a project-wide or persistent mode"));
        assert!(text.contains("single-use"));
        assert!(text.contains("Do NOT sleep, poll, wait"));
        assert!(text.contains("repeatedly call `status`"));
        assert!(text.contains("Do not read source or diffs"));
        assert!(text.contains("do not review the implementation"));
        assert!(text.contains("do not rerun tests"));
        assert!(text.contains("not a new user task"));
        assert!(text.contains("Remembered: the fixed Pi session, not an automatic trigger mode"));
        assert!(text.contains("记住的是固定会话，不是自动触发模式"));
        assert!(text.contains("Default: one `coder`"));
        assert!(text.contains("--role <role>"));
        assert!(text.contains("builder"));
        assert!(text.contains("verifier"));
        assert!(text.contains("race conditions"));
        assert!(text.contains("The main agent decides the roles and how many workers"));
    }

    #[test]
    #[serial_test::serial]
    fn bridge_config_uses_the_fixed_worker_defaults() {
        let _home = crate::test_support::TestHome::new();
        let value = bridge_config();
        assert_eq!(value["provider"], DEFAULT_PROVIDER);
        assert_eq!(value["model"], DEFAULT_MODEL);
        assert_eq!(value["thinking"], DEFAULT_THINKING);
    }

    #[test]
    fn parses_pi_models_table_dedupes_and_sorts() {
        let table = r#"
│ provider │ model │ context │ max-out │ thinking │ images │
├──────────┼───────┼─────────┼─────────┼──────────┼────────┤
│ openai   │ gpt-5 │ 400K    │ 128K    │ yes      │ yes    │
│ com      │ deepseek/deepseek-v4.1-flash │ 128K │ 16K │ yes │ no │
│ anthropic│ claude-sonnet │ 200K | 64K | no | yes |
│ com      │ deepseek/deepseek-v4.1-flash │ 128K │ 16K │ yes │ no │
"#;
        let parsed = parse_pi_models_table(table);
        assert_eq!(
            parsed,
            vec![
                CollabPiModel {
                    provider: "anthropic".to_string(),
                    model: "claude-sonnet".to_string(),
                    thinking_supported: false,
                },
                CollabPiModel {
                    provider: "com".to_string(),
                    model: "deepseek/deepseek-v4.1-flash".to_string(),
                    thinking_supported: true,
                },
                CollabPiModel {
                    provider: "openai".to_string(),
                    model: "gpt-5".to_string(),
                    thinking_supported: true,
                },
            ]
        );
    }

    #[test]
    #[serial_test::serial]
    fn saves_config_preserves_fields_and_survives_bridge_reinstall() {
        let _home = crate::test_support::TestHome::new();
        let root = collab_root_dir();
        std::fs::create_dir_all(&root).expect("create collab root");
        std::fs::write(
            config_path(),
            serde_json::json!({
                "provider": "old-provider",
                "model": "old-model",
                "thinking": "low",
                "role": "custom-role",
                "piCli": "C:/custom/pi.js",
                "piAgentDir": "C:/custom/pi-agent",
                "tools": "read,bash",
                "customField": { "keep": true }
            })
            .to_string(),
        )
        .expect("write config");

        let effective = bridge_config();
        assert_eq!(effective["provider"], "old-provider");
        assert_eq!(effective["model"], "old-model");
        assert_eq!(effective["thinking"], "low");

        let status = save_collab_config_inner(
            "new-provider".to_string(),
            "new-model".to_string(),
            "medium".to_string(),
        )
        .expect("save collab config");
        assert_eq!(status.provider, "new-provider");
        assert_eq!(status.model, "new-model");
        assert_eq!(status.thinking, "medium");

        let stored: Value =
            serde_json::from_str(&std::fs::read_to_string(config_path()).expect("read config"))
                .expect("parse config");
        assert_eq!(stored["provider"], "new-provider");
        assert_eq!(stored["model"], "new-model");
        assert_eq!(stored["thinking"], "medium");
        assert_eq!(stored["role"], "custom-role");
        assert_eq!(stored["piCli"], "C:/custom/pi.js");
        assert_eq!(stored["piAgentDir"], "C:/custom/pi-agent");
        assert_eq!(stored["tools"], "read,bash");
        assert_eq!(stored["customField"]["keep"], true);

        let error = save_collab_config_inner(
            "new-provider".to_string(),
            "new-model".to_string(),
            "turbo".to_string(),
        )
        .expect_err("reject invalid thinking");
        assert!(error.contains("不支持的思考档位"));

        install_collab_bridge_inner().expect("reinstall bridge");
        let after_install: Value =
            serde_json::from_str(&std::fs::read_to_string(config_path()).expect("read config"))
                .expect("parse config");
        assert_eq!(after_install["provider"], "new-provider");
        assert_eq!(after_install["model"], "new-model");
        assert_eq!(after_install["thinking"], "medium");
    }

    #[test]
    #[serial_test::serial]
    fn detects_missing_current_and_outdated_bridge_and_skills() {
        let _home = crate::test_support::TestHome::new();
        let initial = get_collab_status_inner();
        assert!(!initial.bridge_installed);
        assert!(!initial.bridge_outdated);
        assert!(initial
            .apps
            .iter()
            .all(|app| !app.installed && !app.outdated));

        install_collab_all_inner().expect("install all");
        let installed = get_collab_status_inner();
        assert!(installed.bridge_installed);
        assert!(!installed.bridge_outdated);
        assert!(installed
            .apps
            .iter()
            .all(|app| app.installed && !app.outdated));

        std::fs::write(bridge_path(), "old bridge").expect("write old bridge");
        let stale_bridge = get_collab_status_inner();
        assert!(stale_bridge.bridge_installed);
        assert!(stale_bridge.bridge_outdated);
        assert!(stale_bridge.apps.iter().all(|app| !app.outdated));

        std::fs::write(skill_path(&AppType::Codex), "old skill").expect("write old skill");
        let stale_skill = get_collab_status_inner();
        let codex = stale_skill
            .apps
            .iter()
            .find(|app| app.app == "codex")
            .expect("codex status");
        assert!(codex.installed);
        assert!(codex.outdated);
        assert!(stale_skill
            .apps
            .iter()
            .filter(|app| app.app != "codex")
            .all(|app| !app.outdated));

        install_collab_all_inner().expect("update all");
        let updated = get_collab_status_inner();
        assert!(!updated.bridge_outdated);
        assert!(updated.apps.iter().all(|app| !app.outdated));

        std::fs::remove_file(skill_path(&AppType::Claude)).expect("remove claude skill");
        let missing = get_collab_status_inner();
        let claude = missing
            .apps
            .iter()
            .find(|app| app.app == "claude")
            .expect("claude status");
        assert!(!claude.installed);
        assert!(!claude.outdated);
    }

    #[test]
    #[serial_test::serial]
    fn legacy_worker_state_remains_readable() {
        let _home = crate::test_support::TestHome::new();
        let dir = collab_root_dir().join("projects");
        std::fs::create_dir_all(&dir).expect("create projects dir");
        std::fs::write(
            dir.join("legacy.json"),
            serde_json::json!({
                "version": 1,
                "project": "D:/legacy-project",
                "sessionId": "legacy-session",
                "provider": "com",
                "model": "legacy-model",
                "thinking": "high",
                "runs": 3,
                "createdAt": "2026-01-01T00:00:00.000Z",
                "lastUsedAt": "2026-01-02T00:00:00.000Z",
                "lastStatus": "done",
                "lastError": ""
            })
            .to_string(),
        )
        .expect("write legacy state");
        let found = workers();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].session_id, "legacy-session");
        assert_eq!(found[0].role, "coder");
        assert_eq!(found[0].runs, 3);
        assert_eq!(found[0].last_job_id, "");
        assert_eq!(found[0].wake_status, "");
    }

    #[test]
    #[serial_test::serial]
    fn uninstall_removes_only_the_collab_skill_and_is_idempotent() {
        let _home = crate::test_support::TestHome::new();
        install_collab_all_inner().expect("install all");
        let codex_skills = app_config_root(&AppType::Codex).join("skills");
        let other_skill = codex_skills.join("other-skill").join("SKILL.md");
        std::fs::create_dir_all(other_skill.parent().unwrap()).expect("create other skill dir");
        std::fs::write(&other_skill, "keep me").expect("write other skill");

        let status = uninstall_collab_skill_inner("codex").expect("uninstall codex skill");
        let codex = status
            .apps
            .iter()
            .find(|app| app.app == "codex")
            .expect("codex status");
        assert!(!codex.installed);
        assert!(!codex.outdated);
        assert!(!skill_dir(&AppType::Codex).exists());
        assert!(other_skill.is_file());
        assert_eq!(std::fs::read_to_string(&other_skill).unwrap(), "keep me");
        assert!(status
            .apps
            .iter()
            .filter(|app| app.app != "codex")
            .all(|app| app.installed));

        let again = uninstall_collab_skill_inner("codex").expect("idempotent uninstall");
        let codex = again
            .apps
            .iter()
            .find(|app| app.app == "codex")
            .expect("codex status");
        assert!(!codex.installed);
        assert!(!codex.outdated);
    }

    #[test]
    #[serial_test::serial]
    fn installing_collab_does_not_write_codex_mcp_config() {
        let _home = crate::test_support::TestHome::new();
        let status = install_collab_all_inner().expect("install collaboration bridge");
        assert!(status.bridge_installed);
        assert!(status.apps.iter().all(|app| app.installed));
        assert!(!get_home_dir().join(".codex").join("config.toml").exists());
    }
}
