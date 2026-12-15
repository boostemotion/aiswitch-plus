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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabSkillStatus {
    pub app: String,
    pub label: String,
    pub installed: bool,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabWorkerSummary {
    pub project: String,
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

fn skill_path(app: &AppType) -> PathBuf {
    app_config_root(app)
        .join("skills")
        .join(SKILL_NAME)
        .join("SKILL.md")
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

fn bridge_config() -> Value {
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

fn skill_markdown() -> String {
    let bridge = bridge_path().to_string_lossy().replace('\\', "/");
    format!(
        "---\nname: aiswitch-collab\ndescription: 仅在用户当前消息显式调用 aiswitch-collab Skill 或明确要求“协作代理 / 派 Pi 子代理 / 固定 Pi Worker”时使用；不得因普通编码任务自动使用。Use ONLY when the user's current message explicitly invokes the aiswitch-collab skill or explicitly asks to dispatch the fixed Pi Worker. Never use this skill automatically for ordinary coding tasks.\n---\n\n# AIswitch Collaboration Worker\n\nThis is an explicit-only, single-task workflow. It is NOT a project-wide or persistent mode.\n\n## When to use\n\n- Use ONLY when the user's current message explicitly invokes `aiswitch-collab` or explicitly asks for 协作代理 / 派 Pi 子代理 / 固定 Pi Worker.\n- Never use this skill automatically for ordinary coding tasks, and never make a project permanently collaborative.\n- The trigger is single-use. If the user has not explicitly invoked it again in a new message, return to normal coding-agent behavior.\n\n## Dispatch steps (main agent)\n\n1. Understand the user's request.\n2. Write ONE concise self-contained task brief to <project>/.aiswitch-collab-task.md. Include the user request, relevant files or symbols, constraints, and verification commands.\n3. From the project directory run:\n\n   node \"{}\" send --project \"<project>\" --task-file \"<project>/.aiswitch-collab-task.md\"\n\n4. Remove the brief after dispatch; the bridge already stored its content in the job file.\n5. Reply briefly that the task was dispatched, include the job id, and say whether automatic wake is available (`wakeStatus` / `wakeAgent` from the JSON). Then END the turn.\n6. Do NOT sleep, poll, wait (`--wait`), repeatedly call `status`, implement the task yourself, review code, or rerun tests. The Pi Worker runs in the background.\n\nThe bridge reuses one fixed Pi worker session per project. Use `reset` only when the user explicitly asks. Do not modify Codex MCP configuration or restart Codex app-server.\n\n## Completion wake\n\n- A worker completion wake is not a new user task.\n- Report only done/failed, the short worker summary, and the log path.\n- Do not read source or diffs, do not review the implementation, do not rerun tests, and do not modify files unless the user explicitly asks later. If the user explicitly asks for a review later, handle it separately.\n- The Pi Worker is responsible for completing the task, running necessary checks, and writing a concise summary.\n",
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

fn skill_status(app: &AppType, label: &str) -> CollabSkillStatus {
    let path = skill_path(app);
    CollabSkillStatus {
        app: match app {
            AppType::Codex => "codex",
            AppType::Claude => "claude",
            AppType::OpenCode => "opencode",
            _ => "unknown",
        }
        .to_string(),
        label: label.to_string(),
        installed: path.is_file(),
        path: path.to_string_lossy().to_string(),
    }
}

fn get_collab_status_inner() -> CollabStatus {
    let workers = workers();
    let config = bridge_config();
    CollabStatus {
        bridge_installed: bridge_path().is_file(),
        bridge_path: bridge_path().to_string_lossy().to_string(),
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

fn install_collab_all_inner() -> Result<CollabStatus, String> {
    install_collab_bridge_inner()?;
    for app in ["codex", "claude", "opencode"] {
        install_collab_skill_inner(app)?;
    }
    Ok(get_collab_status_inner())
}

fn reset_collab_worker_inner(project: String) -> Result<String, String> {
    if !bridge_path().is_file() {
        return Err("协作桥接器尚未安装".to_string());
    }
    let output = node_command()
        .arg(bridge_path())
        .arg("reset")
        .arg("--project")
        .arg(&project)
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
pub async fn install_collab_all() -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(install_collab_all_inner)
        .await
        .map_err(|error| format!("安装协作代理失败: {error}"))?
}

#[tauri::command]
pub async fn reset_collab_worker(project: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || reset_collab_worker_inner(project))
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
    }

    #[test]
    fn bridge_config_uses_the_fixed_worker_defaults() {
        let value = bridge_config();
        assert_eq!(value["provider"], DEFAULT_PROVIDER);
        assert_eq!(value["model"], DEFAULT_MODEL);
        assert_eq!(value["thinking"], DEFAULT_THINKING);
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
                "role": "coder",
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
        assert_eq!(found[0].runs, 3);
        assert_eq!(found[0].last_job_id, "");
        assert_eq!(found[0].wake_status, "");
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
