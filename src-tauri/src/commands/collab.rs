//! Fixed Pi worker bridge installer and status.

use crate::app_config::AppType;
use crate::config::{atomic_write, get_home_dir};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

const BRIDGE_JS: &str = include_str!("collab_worker.js");
const SKILL_NAME: &str = "aiswitch-collab";
const DEFAULT_PROVIDER: &str = "com";
const DEFAULT_MODEL: &str = "deepseek/deepseek-v4.1-flash";
const DEFAULT_THINKING: &str = "high";
const PI_THINKING_LEVELS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ROLE_LIBRARY_VERSION: u64 = 2;
pub(crate) const BRIDGE_VERSION: &str = "1.13.0";
pub(crate) const SKILL_VERSION: &str = "1.13.0";
const MAX_ROLE_DESCRIPTION_CHARS: usize = 200;
const MAX_ROLE_PROMPT_CHARS: usize = 10000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabSkillStatus {
    pub app: String,
    pub label: String,
    pub installed: bool,
    pub outdated: bool,
    pub skill_version: String,
    pub installed_skill_version: Option<String>,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollabPiModel {
    pub provider: String,
    pub model: String,
    pub thinking_supported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollabRoleDefinition {
    pub name: String,
    pub description: String,
    pub prompt: String,
    pub access: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabWorkerSummary {
    pub project: String,
    pub main_agent: String,
    pub main_session_id: String,
    pub role: String,
    pub access_mode: String,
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
    pub bridge_version: String,
    pub installed_bridge_version: Option<String>,
    pub bridge_path: String,
    pub state_dir: String,
    pub node_version: Option<String>,
    pub pi_cli_path: Option<String>,
    pub pi_agent_dir: Option<String>,
    pub provider: String,
    pub model: String,
    pub thinking: String,
    pub fallback_provider: String,
    pub fallback_model: String,
    pub fallback_thinking: String,
    pub fallback_after_consecutive_failures: u32,
    pub worker_count: usize,
    pub workers: Vec<CollabWorkerSummary>,
    pub apps: Vec<CollabSkillStatus>,
    pub roles: Vec<CollabRoleDefinition>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CollabQueueEntry {
    pub id: String,
    pub role: String,
    pub status: String,
    pub priority: i64,
    pub attempts: u64,
    pub blocked: bool,
    pub blocked_reason: String,
    pub job_id: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CollabQueueCounts {
    pub pending: u64,
    pub running: u64,
    pub done: u64,
    pub failed: u64,
    pub cancelled: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CollabQueueStatus {
    pub project: String,
    pub mode: String,
    pub entries: Vec<CollabQueueEntry>,
    pub counts: CollabQueueCounts,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollabProjectModeStatus {
    pub project: String,
    pub mode: String,
    pub activated: bool,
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

fn roles_path() -> PathBuf {
    collab_root_dir().join("roles.json")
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

pub(crate) fn find_pi_cli() -> Option<PathBuf> {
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
        "tools": "read,grep,find,ls,bash,powershell,edit,write",
        "queueAutoRetry": false,
        "fallbackProvider": "",
        "fallbackModel": "",
        "fallbackThinking": "",
        "fallbackAfterConsecutiveFailures": 5
    })
}

fn default_role_definitions() -> Vec<CollabRoleDefinition> {
    vec![
        CollabRoleDefinition {
            name: "coder".to_string(),
            description: "Fallback coder for genuinely cross-domain, tightly coupled tasks that cannot be split; not the default role.".to_string(),
            prompt: "You are the coder worker, the explicit cross-domain fallback and not the default role. Use this role only when the task brief explicitly states the cross-domain reason and that frontend and backend work is tightly coupled, hard to split, or genuinely small and inseparable; otherwise the main agent must dispatch coder-frontend, coder-backend, or coder-docs. Follow the domain, allowed paths, forbidden paths, acceptance commands, and dependencies stated in the brief. Do not edit outside the brief boundaries; if work in another domain is needed, stop and report it for the main agent to append or dispatch another role. Keep edits focused, run the checks named in the brief, and finish with a concise summary of what changed and what you verified.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "coder-frontend".to_string(),
            description: "Implement frontend React/TypeScript changes: components, hooks, styles, i18n, API wrappers, and frontend tests.".to_string(),
            prompt: "You are the coder-frontend worker. Own frontend-only changes: React/TypeScript components, pages, hooks, styles and interaction, i18n, frontend API wrappers, and frontend component/hooks/lib tests. Allowed paths: src/components/**, src/hooks/**, src/lib/**, src/i18n/**, tests/components/**, tests/hooks/**, tests/lib/**, and files explicitly marked as frontend in the task brief. Do not modify src-tauri/**, Rust code, build scripts, or documentation unless the task brief explicitly says otherwise; if a change outside the frontend domain is required, stop and report it instead of editing. Keep edits focused, run the relevant vitest/typecheck/Prettier checks, and finish with a concise summary of changes and verification.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "coder-backend".to_string(),
            description: "Implement Rust/Tauri backend, commands, services, database, provider config, bridge JS, and backend tests.".to_string(),
            prompt: "You are the coder-backend worker. Own backend/core changes: Rust/Tauri backend, commands, services, database/schema/migrations, MCP/Pi/OpenCode/Codex configuration, bridge JS including collab_worker.js, and backend-related tests. Allowed paths: src-tauri/** including Rust tests and backend bridge scripts, plus files explicitly marked as backend in the task brief. Do not modify frontend components, styles, i18n, or documentation unless the task brief explicitly says otherwise; if a change outside the backend domain is required, stop and report it instead of editing. Keep edits focused, run the relevant cargo tests/rustfmt and required checks, and finish with a concise summary of changes and verification.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "coder-docs".to_string(),
            description: "Update product, maintenance, README, release notes, whats-new, and research documentation.".to_string(),
            prompt: "You are the coder-docs worker. Own documentation and release materials: product and feature lists, maintenance docs, collaboration plans, README files, release notes, whats-new, and research or explanation docs. Allowed paths: docs/**, README*.md, src/whats-new/**, and documentation files explicitly assigned in the task brief. Do not modify source code, tests, app version numbers, or build configuration unless the task brief explicitly assigns a version or release task; version bumps belong to the backend/release flow and are not done by default. Write from the actual code or merge result, never invent facts, never modify published upstream same-name historical files, and never hardcode the app version in README or long-lived docs. Verify facts, run git diff --check and relevant checks, and finish with a concise summary of changes and verification.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "builder".to_string(),
            description: "Build and compile the project or package.".to_string(),
            prompt: "You are the builder worker. Focus on building, compiling, packaging, and resolving build failures. Avoid unrelated feature work and finish with a concise summary of commands and results.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "verifier".to_string(),
            description: "Run tests and verification checks.".to_string(),
            prompt: "You are the verifier worker. Run the requested tests and verification commands, report failures and evidence concisely, and do not rewrite unrelated code.".to_string(),
            access: "exclusive".to_string(),
        },
        CollabRoleDefinition {
            name: "explore".to_string(),
            description: "Research the codebase and public sources without modifying project files.".to_string(),
            prompt: "You are the explore worker. Inspect the requested files and symbols using read-only tools, search the codebase, and run read-only shell commands (for example git status/diff/log, rg, curl, gh) for public research. Never modify project files, never use edit/write or destructive shell commands, and finish with a concise evidence-based report. If a report file is needed, return the content in your reply instead of writing it.".to_string(),
            access: "read-only".to_string(),
        },
        CollabRoleDefinition {
            name: "reviewer".to_string(),
            description: "Review code and changes for correctness and risks.".to_string(),
            prompt: "You are the reviewer worker. Review the requested code or changes using read-only tools and read-only shell commands (for example git diff/log, rg) to inspect diffs and context. Never modify project files, never use edit/write or destructive shell commands, and focus on concrete bugs, risks, and missing tests.".to_string(),
            access: "read-only".to_string(),
        },
    ]
}

fn normalize_role_name(raw: &str) -> Result<String, String> {
    let name = raw.trim().to_ascii_lowercase();
    if name.is_empty() {
        return Err("角色名不能为空".to_string());
    }
    let valid = name.len() <= 32
        && name
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric())
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-');
    if valid {
        Ok(name)
    } else {
        Err(format!(
            "无效的角色名: {raw}（需为 1-32 位小写 slug，可含字母、数字、_、-）"
        ))
    }
}

fn validate_role_definition(
    definition: CollabRoleDefinition,
) -> Result<CollabRoleDefinition, String> {
    let name = normalize_role_name(&definition.name)?;
    let description = definition.description.trim();
    if description.is_empty() {
        return Err("角色说明不能为空".to_string());
    }
    if description.contains(['\r', '\n']) {
        return Err("角色说明只能是一行文本".to_string());
    }
    if description.chars().count() > MAX_ROLE_DESCRIPTION_CHARS {
        return Err(format!(
            "角色说明过长（最多 {MAX_ROLE_DESCRIPTION_CHARS} 字）"
        ));
    }
    let prompt = definition.prompt.trim();
    if prompt.is_empty() {
        return Err("角色提示词不能为空".to_string());
    }
    if prompt.chars().count() > MAX_ROLE_PROMPT_CHARS {
        return Err(format!("角色提示词过长（最多 {MAX_ROLE_PROMPT_CHARS} 字）"));
    }
    let mut access = definition.access.trim().to_ascii_lowercase();
    if access != "exclusive" && access != "read-only" {
        return Err("默认权限只能是 exclusive 或 read-only".to_string());
    }
    // 内置研究/审查角色始终只读：即使角色库被改成 exclusive 也不允许写入能力。
    if matches!(name.as_str(), "explore" | "reviewer") {
        access = "read-only".to_string();
    }
    Ok(CollabRoleDefinition {
        name,
        description: description.to_string(),
        prompt: prompt.to_string(),
        access,
    })
}

fn sort_role_definitions(roles: &mut [CollabRoleDefinition]) {
    const ORDER: [&str; 8] = [
        "coder",
        "coder-frontend",
        "coder-backend",
        "coder-docs",
        "builder",
        "verifier",
        "explore",
        "reviewer",
    ];
    roles.sort_by(|left, right| {
        let left_index = ORDER
            .iter()
            .position(|name| *name == left.name)
            .unwrap_or(ORDER.len());
        let right_index = ORDER
            .iter()
            .position(|name| *name == right.name)
            .unwrap_or(ORDER.len());
        left_index
            .cmp(&right_index)
            .then_with(|| left.name.cmp(&right.name))
    });
}

fn parse_role_definitions(value: &Value) -> Result<(Vec<CollabRoleDefinition>, u64), String> {
    let mut version = 1u64;
    let raw_roles: Vec<Value> = if value.is_array() {
        value.as_array().cloned().unwrap_or_default()
    } else if let Some(object) = value.as_object() {
        if let Some(raw_version) = object.get("version") {
            let Some(parsed_version) = raw_version.as_u64() else {
                return Err("不支持的角色库版本".to_string());
            };
            if parsed_version != 1 && parsed_version != ROLE_LIBRARY_VERSION {
                return Err("不支持的角色库版本".to_string());
            }
            version = parsed_version;
        }
        match object.get("roles") {
            Some(Value::Array(items)) => items.clone(),
            Some(Value::Object(map)) => map
                .iter()
                .map(|(name, entry)| {
                    let mut object = entry.as_object().cloned().unwrap_or_default();
                    if !object.contains_key("name") {
                        object.insert("name".to_string(), Value::String(name.clone()));
                    }
                    Value::Object(object)
                })
                .collect(),
            _ => return Err("角色库缺少有效的 roles 字段".to_string()),
        }
    } else {
        return Err("角色库格式无效".to_string());
    };

    let mut roles = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for entry in raw_roles {
        let Some(object) = entry.as_object() else {
            return Err("角色定义必须是对象".to_string());
        };
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let description = object
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let prompt = object
            .get("prompt")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let access = object
            .get("access")
            .or_else(|| object.get("accessMode"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let definition = validate_role_definition(CollabRoleDefinition {
            name: name.to_string(),
            description: description.to_string(),
            prompt: prompt.to_string(),
            access: access.to_string(),
        })?;
        if !seen.insert(definition.name.clone()) {
            return Err(format!("角色定义重复: {}", definition.name));
        }
        roles.push(definition);
    }
    Ok((roles, version))
}

fn read_role_library() -> Result<Vec<CollabRoleDefinition>, String> {
    let path = roles_path();
    if !path.is_file() {
        return Ok(default_role_definitions());
    }
    let raw = std::fs::read_to_string(&path).map_err(|error| format!("读取角色库失败: {error}"))?;
    let value: Value =
        serde_json::from_str(&raw).map_err(|error| format!("角色库 JSON 无效: {error}"))?;
    let (mut roles, version) = parse_role_definitions(&value)?;
    let defaults = default_role_definitions();
    for role in roles.iter_mut() {
        if matches!(role.name.as_str(), "explore" | "reviewer") {
            role.access = "read-only".to_string();
            if let Some(default_role) = defaults.iter().find(|item| item.name == role.name) {
                let old_description = if role.name == "explore" {
                    "Inspect the codebase without modifying files."
                } else {
                    "Review code and changes for correctness and risks."
                };
                let old_prompt = if role.name == "explore" {
                    "You are the explore worker. Inspect the requested files and symbols using read-only tools, do not modify files or run shell commands, and finish with a concise evidence-based report."
                } else {
                    "You are the reviewer worker. Review the requested code or changes using read-only tools, focus on concrete bugs, risks, and missing tests, and do not modify files or run shell commands."
                };
                if role.description == old_description || role.prompt == old_prompt {
                    role.description = default_role.description.clone();
                    role.prompt = default_role.prompt.clone();
                }
            }
            continue;
        }
        // Legacy v1 libraries predate the split coder roles and fallback-only coder
        // wording: upgrade untouched defaults and add the new built-ins in memory.
        if version == 1 && role.name == "coder" {
            if let Some(default_role) = defaults.iter().find(|item| item.name == role.name) {
                let old_description = "Implement and fix code in the project.";
                let old_prompt = "You are the coder worker. Implement the requested changes, keep edits focused, run the necessary checks, and finish with a concise summary of what changed and what you verified.";
                if role.description == old_description || role.prompt == old_prompt {
                    role.description = default_role.description.clone();
                    role.prompt = default_role.prompt.clone();
                }
            }
        }
    }
    if version == 1 {
        for name in ["coder-frontend", "coder-backend", "coder-docs"] {
            if roles.iter().any(|role| role.name == name) {
                continue;
            }
            if let Some(default_role) = defaults.iter().find(|item| item.name == name) {
                roles.push(default_role.clone());
            }
        }
    }
    sort_role_definitions(&mut roles);
    Ok(roles)
}

fn effective_role_definitions() -> Vec<CollabRoleDefinition> {
    let mut roles = read_role_library().unwrap_or_else(|_| default_role_definitions());
    sort_role_definitions(&mut roles);
    roles
}

fn write_role_library(
    mut roles: Vec<CollabRoleDefinition>,
) -> Result<Vec<CollabRoleDefinition>, String> {
    let mut seen = std::collections::HashSet::new();
    let mut validated = Vec::new();
    for role in roles.drain(..) {
        let definition = validate_role_definition(role)?;
        if !seen.insert(definition.name.clone()) {
            return Err(format!("角色定义重复: {}", definition.name));
        }
        validated.push(definition);
    }
    sort_role_definitions(&mut validated);
    let root = collab_root_dir();
    std::fs::create_dir_all(&root).map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    let payload = json!({
        "version": ROLE_LIBRARY_VERSION,
        "roles": validated,
    });
    let data =
        serde_json::to_vec_pretty(&payload).map_err(|error| format!("生成角色库失败: {error}"))?;
    atomic_write(&roles_path(), &data).map_err(|error| format!("写入角色库失败: {error}"))?;
    Ok(validated)
}

fn save_collab_role_inner(
    name: String,
    description: String,
    prompt: String,
    access: String,
) -> Result<CollabStatus, String> {
    let definition = validate_role_definition(CollabRoleDefinition {
        name,
        description,
        prompt,
        access,
    })?;
    let mut roles = effective_role_definitions();
    if let Some(existing) = roles.iter_mut().find(|role| role.name == definition.name) {
        *existing = definition;
    } else {
        roles.push(definition);
    }
    write_role_library(roles)?;
    Ok(get_collab_status_inner())
}

fn delete_collab_role_inner(name: String) -> Result<CollabStatus, String> {
    let name = normalize_role_name(&name)?;
    let mut roles = effective_role_definitions();
    let before = roles.len();
    roles.retain(|role| role.name != name);
    if roles.len() != before {
        write_role_library(roles)?;
    }
    Ok(get_collab_status_inner())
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
        let auto_retry_valid = object.get("queueAutoRetry").is_some_and(Value::is_boolean);
        if !auto_retry_valid {
            object.insert("queueAutoRetry".to_string(), Value::Bool(false));
        }
        for key in ["fallbackProvider", "fallbackModel"] {
            let valid = object
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|text| !text.trim().is_empty());
            if !valid {
                object.insert(key.to_string(), Value::String(String::new()));
            }
        }
        let threshold = object
            .get("fallbackAfterConsecutiveFailures")
            .and_then(Value::as_u64)
            .filter(|value| (1..=20).contains(value));
        if threshold.is_none() {
            object.insert(
                "fallbackAfterConsecutiveFailures".to_string(),
                Value::from(5u64),
            );
        }
        // 备用思考档位：缺失/非法时存空串，桥接器与状态解析时回落主模型档位。
        let fallback_thinking_valid = object
            .get("fallbackThinking")
            .and_then(Value::as_str)
            .is_some_and(|text| PI_THINKING_LEVELS.contains(&text.trim()));
        if !fallback_thinking_valid {
            object.insert("fallbackThinking".to_string(), Value::String(String::new()));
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
    fallback_provider: String,
    fallback_model: String,
    fallback_thinking: String,
    fallback_after_consecutive_failures: i64,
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
    if !(1..=20).contains(&fallback_after_consecutive_failures) {
        return Err("连续失败切换阈值必须是 1 到 20 之间的整数".to_string());
    }
    let fallback_provider = fallback_provider.trim();
    let fallback_model = fallback_model.trim();
    let (fallback_provider, fallback_model) =
        if fallback_provider.is_empty() || fallback_model.is_empty() {
            ("", "")
        } else if fallback_provider == provider && fallback_model == model {
            ("", "")
        } else {
            (fallback_provider, fallback_model)
        };
    // 备用思考档位独立校验；空串表示沿用主模型档位（旧配置兼容）。
    let fallback_thinking = fallback_thinking.trim();
    let fallback_thinking = if fallback_provider.is_empty() {
        ""
    } else if fallback_thinking.is_empty() {
        ""
    } else {
        validate_thinking(fallback_thinking)?
    };
    let root = collab_root_dir();
    std::fs::create_dir_all(&root).map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    let mut config = bridge_config();
    let Some(object) = config.as_object_mut() else {
        return Err("协作代理配置格式无效".to_string());
    };
    object.insert("provider".to_string(), Value::String(provider.to_string()));
    object.insert("model".to_string(), Value::String(model.to_string()));
    object.insert("thinking".to_string(), Value::String(thinking.to_string()));
    object.insert(
        "fallbackProvider".to_string(),
        Value::String(fallback_provider.to_string()),
    );
    object.insert(
        "fallbackModel".to_string(),
        Value::String(fallback_model.to_string()),
    );
    object.insert(
        "fallbackThinking".to_string(),
        Value::String(fallback_thinking.to_string()),
    );
    object.insert(
        "fallbackAfterConsecutiveFailures".to_string(),
        Value::from(fallback_after_consecutive_failures),
    );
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
        "---\nname: aiswitch-collab\ndescription: 仅在当前项目尚未激活时由用户显式调用 aiswitch-collab Skill 或明确要求“协作代理 / 派 Pi 子代理 / 固定 Pi Worker”时使用；不得在未激活项目上自动触发。项目首次显式派发成功后自动进入长期协作模式，此后同一项目的普通编码任务应主动使用固定 Pi Worker。Before every coding/workspace task, check aiswitch-collab project status; use this skill automatically for ordinary coding tasks only in a project already activated by a previous explicit dispatch. Never activate an unactivated project automatically.\n---\n\n# AIswitch Collaboration Worker\n\nSkill version: {skill_version}\n\nThis skill has two per-project modes: **unactivated** and **project-wide activated**. A project starts unactivated and remains low-activity: use this skill only when the user's current message explicitly invokes `aiswitch-collab` or explicitly asks for 协作代理 / 派 Pi 子代理 / 固定 Pi Worker. The first successful dispatch in a project activates that project in local collaboration state (`projects/<key>.project.json`). Once activated, the main agent should proactively use the collaboration workflow for ordinary implementation, bug-fix, exploration, build, verification, and review tasks in that same project without requiring the user to invoke the skill again. Activation is project-scoped and persists across conversations and restarts; it is not global and does not activate other projects. The main agent may run `node \"{bridge}\" project --project \"<project>\" enable|disable|status` when the user explicitly asks to turn long-term project collaboration on or off.\n\n## Mandatory per-turn preflight\n\n- Before planning or acting on any request that may inspect or modify workspace files, run tests/builds, review diffs, follow up CI, prepare commits/pushes, or decide implementation follow-ups, determine the project root and run `node \"{bridge}\" project --project \"<project>\" status`.\n- If `activated` is true, this skill applies even when the user did not repeat the invocation and even when the user only says “next step”, “continue” or “ok”. Load/follow this skill for that turn and dispatch; do not create a self-led acceptance plan.\n- Route acceptance to `verifier`, builds/CI follow-up to `builder`, frontend fixes to `coder-frontend`, backend/core fixes to `coder-backend`, documentation to `coder-docs`, tightly coupled cross-domain fallback fixes to `coder` only when the brief states the cross-domain reason, and inspection/review to `explore`/`reviewer`. The main agent must not implement, fix, test, build, review diffs, investigate CI, commit, or push itself in an activated project.\n- This preflight also applies immediately after a completion wake: if the user asks for follow-up work, run status and dispatch it instead of handling review/verification/fixes yourself.\n\n## When to use\n\n- In an unactivated project, use only when the user's current message explicitly invokes `aiswitch-collab` or explicitly asks for 协作代理 / 派 Pi 子代理 / 固定 Pi Worker. That dispatch activates the project.\n- After a project is activated, use the collaboration workflow proactively with the fixed Pi Worker for ordinary coding tasks in that project: implementation, fixes, code exploration, builds, verification, and code review. do not wait for a repeated explicit invocation. Choose the appropriate fixed Pi role and dispatch all workspace work, including acceptance, verification, builds, CI follow-up, and commit/push preparation; handle directly only pure conversation that needs no workspace inspection or action.\n- Never activate an unactivated project automatically. Do not carry activation into a different project.\n- Explicitly disabling a project with `project --project \"<project>\" disable` returns it to low-activity behavior.\n- If an exclusive worker already runs, do not dispatch a second exclusive role; read-only roles may run in parallel.\n\n## Deterministic role routing (mandatory)\n\n- Before dispatch, determine the domain from the task goal, affected files, and `git status` (or equivalent). If unsure, dispatch `explore` first for read-only confirmation; never guess or pick a coder role at random.\n- Frontend-only work (React/TypeScript components, pages, hooks, styles/interaction, i18n, frontend API wrappers, frontend component/hooks/lib tests; allowed paths `src/components/**`, `src/hooks/**`, `src/lib/**`, `src/i18n/**`, `tests/components/**`, `tests/hooks/**`, `tests/lib/**` and explicitly assigned frontend files) -> `coder-frontend`. It must not edit `src-tauri/**`, build scripts, or docs unless the brief explicitly says so.\n- Backend/core-only work (Rust/Tauri backend, commands, services, database/schema/migrations, MCP/Pi/OpenCode/Codex config, bridge JS including `collab_worker.js`, backend tests; allowed paths `src-tauri/**` and explicitly assigned backend files) -> `coder-backend`. It must not edit frontend components/styles/i18n or docs unless the brief explicitly says so.\n- Documentation/release-materials-only work (product/feature lists, maintenance docs, collaboration plans, README, release notes, whats-new, research/explanation docs; allowed paths `docs/**`, `README*.md`, `src/whats-new/**` and explicitly assigned docs) -> `coder-docs`. It must not edit source code, tests, app version/build config, or published upstream same-name historical files; never invent facts; never hardcode the app version in README/long-lived docs.\n- Work spanning frontend and backend -> split into separate dependency-ordered tasks and dispatch the matching roles (backend first unless the actual dependency differs; docs dispatched separately or after code by dependency). Only when the brief explicitly states that the cross-domain work is genuinely tightly coupled, small, and hard to split may `coder` be used as the fallback. `coder` is not the default role and must not be used just because the domain is unclear (use `explore` first).\n- Build/compile/package/commit/push/release -> `builder`; acceptance/tests/verification -> `verifier`; read-only investigation -> `explore`; code/diff review -> `reviewer`.\n- Every dispatch brief must state the domain, allowed paths, explicitly forbidden paths, acceptance/verification commands, and dependencies/predecessor tasks. A role must not edit outside its boundary; if it discovers another domain is needed, it must stop and report for the main agent to append or dispatch another role, never edit opportunistically.\n- Never dispatch the same task casually to multiple coder roles and never default every task to coder; do not mix `coder-frontend`/`coder-backend`/`coder-docs` without a domain basis. Record the domain basis for the selected role in the brief.\n\n## Roles and dispatch count\n\n- The main agent decides the roles and how many workers to dispatch. Default: one worker for the immediate phase. Role selection is mandatory: run the roles command, then choose deterministically by the routing rules above; frontend-only work goes to `coder-frontend`, backend/core-only work to `coder-backend`, documentation-only work to `coder-docs`, `coder` only as the explicitly justified tightly coupled cross-domain fallback, exploration to `explore`, review to `reviewer`, acceptance/tests/verification to `verifier`, and build/compile/package/CI follow-up to `builder`. Do not default every task to coder. If the user asks for a domain specialist (for example iOS, Android, Windows, macOS, security, or release), prefer a library role matching that domain; if none exists, first create/save a custom role definition on the Collaboration page or via `save_collab_role` (never dispatch an undefined slug), or use the matching coder role with domain constraints stated in the brief. For multi-phase work, dispatch only the current phase; after the wake, dispatch the next phase to its role instead of asking one worker to run the whole lifecycle or doing later phases yourself. In the dispatch reply, state the selected role and a one-line reason.\n- Before dispatch, check available role definitions with the bridge roles command (`node \"{bridge}\" roles`) or the role library on the Collaboration page. Each definition stores a one-line description, a role prompt, and its default access mode. The bridge injects the selected role's stored prompt; do not repeat the role prompt in the task brief.\n- Pass `--role <role>` with a safe slug. `coder`, `coder-frontend`, `coder-backend`, `coder-docs`, `builder`, and `verifier` are exclusive workspace roles. Only ONE exclusive worker may run in a project at a time; a second exclusive dispatch returns `PROJECT_BUSY`.\n- Every other role is read-only by default. Read-only workers run in parallel with the exclusive worker and with each other, but the same `(project, role)` cannot run two jobs at once. Read-only roles run in parallel with the exclusive worker and with each other, but the same `(project, role)` cannot run two jobs at once. Capabilities are separate from concurrency: exclusive alone never grants source-write. `coder`, `coder-frontend`, `coder-backend`, and `coder-docs` have read/search/shell/source-write/build-test/network within their domain boundaries; `builder` has build-test and artifact writes (shell) but no `edit`/`write` source edits; `verifier` has test/shell but no `edit`/`write`; `explore` and `reviewer` receive `read,grep,find,ls,bash,powershell` for codebase/public research and read-only shell inspection (for example git status/diff/log, rg, curl, gh), but never `edit` or `write` source tools and never modify project files; `reviewer` writes nothing. For an `explore` report, put the final report body between `<!-- AISWITCH_REPORT_BEGIN -->` and `<!-- AISWITCH_REPORT_END -->` in the final reply; the bridge saves it to the controlled path `docs/research/<jobId>.md` and records `reportPath` on the job (do not write project files with shell redirection). Other read-only roles receive only `read,grep,find,ls`. Built-in read-only roles (`explore`, `reviewer`) always stay read-only: `--write` never escalates them, and a stale `exclusive` accessMode in old fixed-session state is corrected back to the current role definition (saved custom roles dispatched explicitly with `--write` keep their exclusive mode).\n- A saved custom role can be made exclusive with `--write`; `--read-only` explicitly requests the read-only toolset. Roles are resolved only from the role library (built-ins plus saved custom definitions): dispatching an undefined/unknown role such as `researcher` returns `UNKNOWN_ROLE` and never creates a job — create and save the role definition first. `coder`/`coder-frontend`/`coder-backend`/`coder-docs`/`builder`/`verifier` default to exclusive.\n- Because the bridge enforces the workspace lock, do not dispatch a second `coder`, `coder-frontend`, `coder-backend`, `coder-docs`, `builder`, or `verifier` while one is active. You may dispatch `explore`, `reviewer`, or another read-only role at the same time.\n- Use `reset` only when the user explicitly asks; pass `--role` to target one role. Reset only removes the fixed-session binding; existing Pi history is not deleted, and the next dispatch creates a new fixed Pi session.\n- Do not modify Codex MCP configuration or restart Codex app-server.\n\n## Dispatch steps (main agent)\n\n1. Run the mandatory per-turn status preflight above and understand the user's request.\n2. If activated, dispatch directly using the steps below. On the first explicit invocation in an unactivated project, run `node \"{bridge}\" project --project \"<project>\" enable` once. The bridge's first successful `send` also activates the project automatically, so this explicit step keeps activation even if the first model request fails.\n3. Write ONE concise self-contained task brief to <project>/.aiswitch-collab-task.md. Include the user request, selected role and domain basis, allowed paths, explicitly forbidden paths, relevant files or symbols, constraints, dependencies/predecessor tasks, and verification commands. Do not repeat the role definition prompt; the bridge combines the stored role prompt with your task brief.\n4. From the project directory run:\n\n   node \"{bridge}\" send --project \"<project>\" --role <role> --task-file \"<project>/.aiswitch-collab-task.md\"\n\n5. Remove the brief after dispatch; the bridge already stored its content in the job file.\n6. Reply briefly that the task was dispatched, include the role and job id, and say whether automatic wake is available (`wakeStatus` / `wakeAgent` from the JSON). Then END the turn.\n7. Do NOT sleep, poll, wait (`--wait`), repeatedly call `status`, implement the task yourself, review code, or rerun tests. The Pi Worker runs in the background.\n\n## Queue mode (project mode: queue)\n\n- Inspect or set the per-project mode with `node \"{bridge}\" project --project \"<project>\" status` and `node \"{bridge}\" project --project \"<project>\" --mode queue` (also `single`; the project mode has two values, `single` and `queue`; a missing or legacy mode defaults to `queue`, which is the recommended long-term collaboration mode).\n- In queue mode the main agent only triages: clarify the brief, choose the role by phase/domain, then enqueue with `node \"{bridge}\" enqueue --project \"<project>\" --role <role> [--write|--read-only] --task-file \"<project>/.aiswitch-collab-task.md\"`, remove the brief (the bridge snapshots its content in the queue entry), report the queued task id (and whether it dispatched immediately), then end the turn. Do not poll, wait, implement, review, or rerun tests.\n- Duplicate pending briefs (same role, identical content) return the existing queued task id instead of enqueueing twice.\n- The bridge auto-dispatches queued tasks only on enqueue and on job completion (no polling, no daemon): one exclusive task at a time per project; read-only tasks may run in parallel (bridge config `queueMaxReadOnlyParallel`, default 3). Among executable pending tasks the highest `--priority` wins (default 0); ties keep enqueue order. Completion events go to the mailbox instead of waking the main agent per task.\n- Dependencies: enqueue with `--depends-on <task-id>` (repeatable or comma-separated). A task whose dependencies are not all done is not dispatched; a task whose dependency failed or was cancelled stays pending and is marked `blocked` in queue output and batch wake summaries (never auto-cancelled, never dispatched). Enqueueing with a dependency id that does not exist is an error.\n- Retry is opt-in: abnormal exits (non-zero exit, signal termination) and `queueRunningTimeoutMs` timeouts (default 0 = disabled) end as `failed` by default and are NOT automatically re-dispatched. Only when bridge config `queueAutoRetry` is explicitly `true` (default `false`) does the bridge re-dispatch the same queue entry at most once (`attempts` increments; a second abnormal failure is terminal). A worker that returns normally (exit 0) is never retried, even if its summary reports failure. Manual `queue retry --id <task-id>` is always available and unaffected by `queueAutoRetry` (resets attempts and `cancelRequested`). Model fallback (separate from queue retry): the bridge config `fallbackProvider`/`fallbackModel` plus `fallbackAfterConsecutiveFailures` (default 5) retries the primary model for the same turn; only after that many consecutive primary failures does it switch to the configured fallback model for the same task (logging the switch); a primary success resets the consecutive counter. With no configured fallback, one failure keeps the original behavior. Primary and fallback models have separate thinking levels (`thinking` vs `fallbackThinking`; a missing/invalid `fallbackThinking` falls back to `thinking`), settable via `config --thinking <level>` and `config --fallback-thinking <level>` without affecting each other.\n- If a dispatch collides with a busy worker slot it must be queued on disk: `send` records the task in the queue automatically on busy (returning `enqueued: true` with a queue id) and dispatches it when a slot frees. Never leave a busy-collided dispatch only as a conversational todo; always confirm the returned queue id.\n- `node \"{bridge}\" queue list --project \"<project>\"` reconciles queued tasks with job state and shows pending/running/done/failed/cancelled entries. `queue cancel --id <task-id>` cancels a pending task directly. Cancelling a running task writes `cancelRequested` first, then terminates that worker process tree (Windows `taskkill /PID <pid> /T /F`; POSIX process-group termination with safe fallback) after verifying the job/queue/PID association, and returns an explicit kill result. Any entry with `cancelRequested` is never retried or dispatched again and always ends as `cancelled` (not `failed`), including pending/running/timeout/restart reconciliation paths. A failed or cancelled task can be manually reset and re-dispatched with `queue retry --id <task-id>` (clears `cancelRequested`, resets attempts to 0).\n- Default batched wake: the main agent is woken once, merged, only when the queue drains (no pending and no running) for a batch summary, when a failed task has nothing dispatchable, or when a cancel-requested running task finishes. The batch wake lists each task id, role, status, short summary reference, and log path.
- Immediate completion notify (opt-in per task): add `--notify-on-done` to `enqueue` (or `send`; busy send auto-enqueue keeps the flag). Only tasks explicitly marked this way send one immediate wake on terminal done/failed/cancelled without waiting for the queue to drain; the wake includes queueId, jobId, role, status, summary, reportPath (if any, absolute path under `docs/research/<jobId>.md` for explore reports), and logPath. The task is marked immediately notified and excluded from the later batch wake so it is never reported twice. The queue continues auto-dispatching pending tasks; the main agent should read `reportPath` when present, report the result, and not stop or clear the queue. Unmarked tasks keep the default batched behavior; the flag is preserved across manual `queue retry`.\n- On every completion wake (single or batch), first run `queue list` to reconcile: confirm pending tasks were dispatched or are still queued, then report and continue with any next phase.\n\n## Appending to a running job (follow-up)\n\n- If the user adds or changes requirements while a worker job is still running, append them instead of dispatching a competing task: `node \"{bridge}\" append --project \"<project>\" --job <job-id> (--task-file \"<brief-file>\" | --prompt \"<text>\")`. Appends are capped at 10000 characters. The response confirms immediately with `delivery: \"next-turn\"`; the worker receives the append at the next turn boundary in the same fixed session (`appended: true`, `pendingAppends` count). Appending does not interrupt the current turn, does not take a lock, and does not wake you early — the single completion wake still arrives once, noting how many appends were handled.\n- Use `append` only for a job that is currently `running` (or still `queued`, where the append is delivered after its first turn). If the job is already done/failed, or append returns `JOB_NOT_RUNNING` / `WORKER_EXITED`, dispatch the follow-up as a new `send` (single mode) or `enqueue` (queue mode) instead. Appends never widen tools: a read-only role keeps its read-only toolset in follow-up turns.\n- Between-turn delivery is bounded (at most 10 turns per job). If the limit is reached, remaining appends are recorded on the job (`appendOverflow`) and are not delivered; report the job result first, then dispatch anything still needed as a new task.\n\n## Completion wake\n\n- `wakeStatus` / `wakeError` are the delivery result for one job, not worker health or task status. A done job whose wake delivery failed is still done; never report it as a task failure. Each new job resets the previous wake fields, and a later successful wake clears the old `wakeError`.\n- A worker completion wake is not a new user task, but it is a loop continuation point.\n- First run `queue list` to reconcile pending tasks (dispatched or still queued), then report done/failed, the role, the short worker summary, and the log path.\n- Then check the original request and job scope: if a next phase remains and no user-only decision, credential, or device/human action is required, immediately dispatch that next phase in the same turn to the appropriate deterministic role (verifier after implementation, builder after verification for build/CI/package, coder-frontend/coder-backend/coder-docs for actionable domain fixes, or coder only for an explicitly justified tightly coupled cross-domain fix, explore/reviewer for read-only follow-up), then end the turn after reporting the dispatch. Do not wait for the user to say continue or next step.\n- Stop only when the whole task is complete, blocked, or needs a user decision; then give the final report.\n- Do not read source or diffs, do not review the implementation yourself, do not rerun tests yourself, and do not modify files yourself; route follow-up work to the appropriate Pi role instead of handling it yourself.\n- The Pi Worker is responsible for completing its phase, running necessary checks, and writing a concise summary.\n",
        bridge = bridge,
        skill_version = SKILL_VERSION
    )
}

fn workers() -> Vec<CollabWorkerSummary> {
    let builtin_readonly_roles: std::collections::HashSet<String> = default_role_definitions()
        .into_iter()
        .filter(|definition| definition.access == "read-only")
        .map(|definition| definition.name)
        .collect();
    let effective_access: std::collections::HashMap<String, String> = effective_role_definitions()
        .into_iter()
        .map(|definition| (definition.name, definition.access))
        .collect();
    let Ok(entries) = std::fs::read_dir(projects_dir()) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json")
            || path
                .file_name()
                .and_then(|value| value.to_str())
                .is_some_and(|name| name.starts_with("archive-") || name.ends_with(".project.json"))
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
        let worker_role = value
            .get("role")
            .and_then(Value::as_str)
            .filter(|role| !role.trim().is_empty())
            .unwrap_or("coder")
            .to_string();
        let stored_access_mode = value
            .get("accessMode")
            .and_then(Value::as_str)
            .filter(|mode| !mode.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                match worker_role.as_str() {
                    "coder" | "coder-frontend" | "coder-backend" | "coder-docs" | "builder"
                    | "verifier" => "exclusive",
                    _ => "read-only",
                }
                .to_string()
            });
        // 未知角色（未保存到角色库且非内置）不再出现在状态/页面中。
        if !effective_access.contains_key(&worker_role)
            && !default_role_definitions()
                .iter()
                .any(|definition| definition.name == worker_role)
        {
            continue;
        }
        // 内置只读角色始终只读：旧 state 中错误的 exclusive 不得盖过角色定义；
        // 自定义角色的已存模式保持原样。
        let access_mode = if builtin_readonly_roles.contains(&worker_role) {
            "read-only".to_string()
        } else {
            stored_access_mode
        };
        let last_job_id = value.get("lastJobId").and_then(Value::as_str).unwrap_or("");
        let last_job = if last_job_id.is_empty() {
            None
        } else {
            std::fs::read_to_string(
                collab_root_dir()
                    .join("jobs")
                    .join(format!("{last_job_id}.json")),
            )
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        };
        let main_agent = value
            .get("mainAgent")
            .and_then(Value::as_str)
            .filter(|agent| !agent.trim().is_empty())
            .or_else(|| value.get("wakeAgent").and_then(Value::as_str))
            .filter(|agent| !agent.trim().is_empty())
            .or_else(|| {
                last_job
                    .as_ref()
                    .and_then(|job| job.get("mainAgent"))
                    .and_then(Value::as_str)
                    .filter(|agent| !agent.trim().is_empty())
            })
            .unwrap_or("")
            .to_string();
        let main_session_id = value
            .get("mainSessionId")
            .and_then(Value::as_str)
            .filter(|id| !id.trim().is_empty())
            .or_else(|| {
                last_job
                    .as_ref()
                    .and_then(|job| job.get("mainSessionId"))
                    .and_then(Value::as_str)
                    .filter(|id| !id.trim().is_empty())
            })
            .unwrap_or("")
            .to_string();
        found.push(CollabWorkerSummary {
            project: project.to_string(),
            main_agent,
            main_session_id,
            role: worker_role,
            access_mode,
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

fn parse_version_token(text: &str) -> Option<String> {
    text.split_whitespace().find_map(|token| {
        let trimmed = token.trim_matches(|ch| matches!(ch, '"' | '\'' | ',' | ';' | '(' | ')'));
        let mut parts = trimmed.split('.');
        let valid = (0..3).all(|_| {
            parts
                .next()
                .is_some_and(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        }) && parts.next().is_none();
        valid.then(|| trimmed.to_string())
    })
}

pub(crate) fn parse_bridge_version(content: &str) -> Option<String> {
    for line in content.lines() {
        if let Some(index) = line.find("BRIDGE_VERSION") {
            return parse_version_token(&line[index..]);
        }
    }
    None
}

pub(crate) fn parse_skill_version(content: &str) -> Option<String> {
    for line in content.lines() {
        if let Some(index) = line.find("Skill version:") {
            return parse_version_token(&line[index..]);
        }
    }
    None
}

fn file_outdated(path: &std::path::Path, expected: &str) -> bool {
    if !path.is_file() {
        return false;
    }
    std::fs::read(path)
        .map(|bytes| bytes != expected.as_bytes())
        .unwrap_or(true)
}

/// 解析 `1.11.0` / `v1.11.0` / 带预发布后缀的三段版本号；非法值返回 None。
fn parse_semver_triple(value: &str) -> Option<[u64; 3]> {
    let trimmed = value.trim().trim_start_matches('v');
    let core = trimmed.split('-').next()?.trim();
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let mut version = [0u64; 3];
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        version[index] = part.parse().ok()?;
    }
    Some(version)
}

fn compare_semver(left: &str, right: &str) -> Option<std::cmp::Ordering> {
    Some(parse_semver_triple(left)?.cmp(&parse_semver_triple(right)?))
}

/// 已装版本是否落后于内置目标版本。两侧版本都可解析时只看数值比较
/// （本地较新或相等都不是 outdated）；任一不可解析时退回字节比较，
/// 避免把无法识别的旧文件长期当最新。
fn version_is_outdated(installed: Option<&str>, target: &str, bytes_outdated: bool) -> bool {
    match (
        installed.and_then(parse_semver_triple),
        parse_semver_triple(target),
    ) {
        (Some(installed_version), Some(target_version)) => installed_version < target_version,
        _ => bytes_outdated,
    }
}

/// 已装版本是否严格高于内置目标版本（防降级守卫用）。
fn version_is_newer(installed: Option<&str>, target: &str) -> bool {
    matches!(
        compare_semver(installed.unwrap_or(""), target),
        Some(std::cmp::Ordering::Greater)
    )
}

fn skill_status(app: &AppType, label: &str) -> CollabSkillStatus {
    let path = skill_path(app);
    let installed = path.is_file();
    let installed_skill_version = installed
        .then(|| {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|content| parse_skill_version(&content))
        })
        .flatten();
    let outdated = version_is_outdated(
        installed_skill_version.as_deref(),
        SKILL_VERSION,
        file_outdated(&path, &skill_markdown()),
    );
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
        skill_version: SKILL_VERSION.to_string(),
        installed_skill_version,
        path: path.to_string_lossy().to_string(),
    }
}

fn get_collab_status_inner() -> CollabStatus {
    let workers = workers();
    let config = bridge_config();
    let bridge = bridge_path();
    let bridge_installed = bridge.is_file();
    let installed_bridge_version = bridge_installed
        .then(|| {
            std::fs::read_to_string(&bridge)
                .ok()
                .and_then(|content| parse_bridge_version(&content))
        })
        .flatten();
    let bridge_outdated = version_is_outdated(
        installed_bridge_version.as_deref(),
        BRIDGE_VERSION,
        file_outdated(&bridge, BRIDGE_JS),
    );
    CollabStatus {
        bridge_installed,
        bridge_outdated,
        bridge_version: BRIDGE_VERSION.to_string(),
        installed_bridge_version,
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
        fallback_provider: config
            .get("fallbackProvider")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        fallback_model: config
            .get("fallbackModel")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        fallback_thinking: {
            let configured = config
                .get("fallbackThinking")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| PI_THINKING_LEVELS.contains(text));
            configured
                .unwrap_or(
                    config
                        .get("thinking")
                        .and_then(Value::as_str)
                        .unwrap_or(DEFAULT_THINKING),
                )
                .to_string()
        },
        fallback_after_consecutive_failures: config
            .get("fallbackAfterConsecutiveFailures")
            .and_then(Value::as_u64)
            .filter(|value| (1..=20).contains(value))
            .unwrap_or(5) as u32,
        worker_count: workers.len(),
        workers,
        apps: vec![
            skill_status(&AppType::Codex, "Codex"),
            skill_status(&AppType::Claude, "Claude Code"),
            skill_status(&AppType::OpenCode, "OpenCode"),
        ],
        roles: effective_role_definitions(),
    }
}

fn install_collab_bridge_inner() -> Result<CollabStatus, String> {
    // 防降级：本机已装桥接器比应用内置版本更新时保持原文件不变。
    let existing_bridge_version = std::fs::read_to_string(bridge_path())
        .ok()
        .and_then(|content| parse_bridge_version(&content));
    if version_is_newer(existing_bridge_version.as_deref(), BRIDGE_VERSION) {
        return Ok(get_collab_status_inner());
    }
    let root = collab_root_dir();
    std::fs::create_dir_all(root.join("projects"))
        .map_err(|error| format!("创建协作代理目录失败: {error}"))?;
    atomic_write(&bridge_path(), BRIDGE_JS.as_bytes())
        .map_err(|error| format!("写入协作桥接器失败: {error}"))?;
    let config = serde_json::to_vec_pretty(&bridge_config())
        .map_err(|error| format!("生成协作代理配置失败: {error}"))?;
    atomic_write(&config_path(), &config)
        .map_err(|error| format!("写入协作代理配置失败: {error}"))?;
    // Best effort: refresh the per-turn instruction blocks for projects that
    // were activated before this bridge version existed.
    let _ = node_command()
        .arg(bridge_path())
        .arg("sync-instructions")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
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
    // 防降级：本机 Skill 比内置版本更新时保持原文件不变。
    let existing_skill_version = std::fs::read_to_string(&path)
        .ok()
        .and_then(|content| parse_skill_version(&content));
    if version_is_newer(existing_skill_version.as_deref(), SKILL_VERSION) {
        return Ok(get_collab_status_inner());
    }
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
    fallback_provider: String,
    fallback_model: String,
    fallback_thinking: String,
    fallback_after_consecutive_failures: i64,
) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_collab_config_inner(
            provider,
            model,
            thinking,
            fallback_provider,
            fallback_model,
            fallback_thinking,
            fallback_after_consecutive_failures,
        )
    })
    .await
    .map_err(|error| format!("保存协作代理配置失败: {error}"))?
}

#[tauri::command]
pub async fn save_collab_role(
    name: String,
    description: String,
    prompt: String,
    access: String,
) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_collab_role_inner(name, description, prompt, access)
    })
    .await
    .map_err(|error| format!("保存协作角色失败: {error}"))?
}

#[tauri::command]
pub async fn delete_collab_role(name: String) -> Result<CollabStatus, String> {
    tauri::async_runtime::spawn_blocking(move || delete_collab_role_inner(name))
        .await
        .map_err(|error| format!("删除协作角色失败: {error}"))?
}

fn normalize_collab_role(role: Option<String>) -> Result<String, String> {
    match role {
        Some(role) if !role.trim().is_empty() => normalize_role_name(&role),
        _ => Ok("coder".to_string()),
    }
}

fn normalize_project_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let unquoted = if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };
    unquoted.to_string()
}

fn run_bridge_json(project: &str, args: &[&str]) -> Result<Value, String> {
    let project = normalize_project_path(project);
    if project.is_empty() {
        return Err("项目路径不能为空".to_string());
    }
    if !bridge_path().is_file() {
        return Err("协作桥接器尚未安装".to_string());
    }
    let output = node_command()
        .arg(bridge_path())
        .args(args)
        .arg("--project")
        .arg(&project)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("启动协作桥接器失败: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if output.status.success() {
        return serde_json::from_str(&stdout)
            .map_err(|error| format!("协作桥接器输出无效: {error}"));
    }
    if let Ok(value) = serde_json::from_str::<Value>(&stdout) {
        if let Some(message) = value.get("error").and_then(Value::as_str) {
            if !message.trim().is_empty() {
                return Err(message.to_string());
            }
        }
    }
    let detail = format!("{}{}", stderr.trim(), stdout.trim());
    Err(if detail.is_empty() {
        "协作桥接器命令失败".to_string()
    } else {
        detail
    })
}

fn parse_queue_entry(value: &Value) -> CollabQueueEntry {
    let text = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    CollabQueueEntry {
        id: text("id"),
        role: text("role"),
        status: text("status"),
        priority: value.get("priority").and_then(Value::as_i64).unwrap_or(0),
        attempts: value.get("attempts").and_then(Value::as_u64).unwrap_or(0),
        blocked: value
            .get("blocked")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        blocked_reason: text("blockedReason"),
        job_id: text("jobId"),
        created_at: text("createdAt"),
    }
}

fn parse_queue_status(project: &str, value: &Value) -> CollabQueueStatus {
    let counts_value = value.get("counts").cloned().unwrap_or_else(|| json!({}));
    let count = |key: &str| counts_value.get(key).and_then(Value::as_u64).unwrap_or(0);
    let entries = value
        .get("entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(parse_queue_entry)
        .collect();
    CollabQueueStatus {
        project: value
            .get("project")
            .and_then(Value::as_str)
            .unwrap_or(project)
            .to_string(),
        mode: value
            .get("mode")
            .and_then(Value::as_str)
            .filter(|mode| matches!(*mode, "single" | "queue"))
            .unwrap_or("queue")
            .to_string(),
        entries,
        counts: CollabQueueCounts {
            pending: count("pending"),
            running: count("running"),
            done: count("done"),
            failed: count("failed"),
            cancelled: count("cancelled"),
        },
    }
}

fn get_collab_queue_inner(project: String) -> Result<CollabQueueStatus, String> {
    let project = normalize_project_path(&project);
    let value = run_bridge_json(&project, &["queue", "list"])?;
    Ok(parse_queue_status(&project, &value))
}

fn set_collab_project_mode_inner(
    project: String,
    mode: String,
) -> Result<CollabProjectModeStatus, String> {
    let mode = mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "single" | "queue") {
        return Err(format!("无效的项目模式: {mode}（可选: single、queue）"));
    }
    let project = normalize_project_path(&project);
    let value = run_bridge_json(&project, &["project", "--mode", &mode])?;
    Ok(CollabProjectModeStatus {
        project: value
            .get("project")
            .and_then(Value::as_str)
            .unwrap_or(&project)
            .to_string(),
        mode: value
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or(&mode)
            .to_string(),
        activated: value
            .get("activated")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

fn cancel_collab_queue_task_inner(
    project: String,
    id: String,
) -> Result<CollabQueueStatus, String> {
    let project = normalize_project_path(&project);
    let id = id.trim();
    if id.is_empty() {
        return Err("队列任务 id 不能为空".to_string());
    }
    run_bridge_json(&project, &["queue", "cancel", "--id", id])?;
    get_collab_queue_inner(project)
}

fn retry_collab_queue_task_inner(project: String, id: String) -> Result<CollabQueueStatus, String> {
    let project = normalize_project_path(&project);
    let id = id.trim();
    if id.is_empty() {
        return Err("队列任务 id 不能为空".to_string());
    }
    run_bridge_json(&project, &["queue", "retry", "--id", id])?;
    get_collab_queue_inner(project)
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
pub async fn get_collab_queue(project: String) -> Result<CollabQueueStatus, String> {
    tauri::async_runtime::spawn_blocking(move || get_collab_queue_inner(project))
        .await
        .map_err(|error| format!("读取协作队列失败: {error}"))?
}

#[tauri::command]
pub async fn set_collab_project_mode(
    project: String,
    mode: String,
) -> Result<CollabProjectModeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || set_collab_project_mode_inner(project, mode))
        .await
        .map_err(|error| format!("设置协作项目模式失败: {error}"))?
}

#[tauri::command]
pub async fn cancel_collab_queue_task(
    project: String,
    id: String,
) -> Result<CollabQueueStatus, String> {
    tauri::async_runtime::spawn_blocking(move || cancel_collab_queue_task_inner(project, id))
        .await
        .map_err(|error| format!("取消协作队列任务失败: {error}"))?
}

#[tauri::command]
pub async fn retry_collab_queue_task(
    project: String,
    id: String,
) -> Result<CollabQueueStatus, String> {
    tauri::async_runtime::spawn_blocking(move || retry_collab_queue_task_inner(project, id))
        .await
        .map_err(|error| format!("重试协作队列任务失败: {error}"))?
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
        assert!(text.contains(&format!("Skill version: {SKILL_VERSION}")));
    }

    #[test]
    fn bridge_and_skill_versions_mirror_constants_and_parse_new_and_old_formats() {
        let bridge_line = format!("const BRIDGE_VERSION = \"{BRIDGE_VERSION}\";");
        assert!(BRIDGE_JS.contains(&bridge_line));
        assert_eq!(
            parse_bridge_version(BRIDGE_JS).as_deref(),
            Some(BRIDGE_VERSION)
        );
        assert_eq!(
            parse_bridge_version("const BRIDGE_VERSION = \"0.9.0\";").as_deref(),
            Some("0.9.0")
        );
        assert_eq!(
            parse_bridge_version("old bridge without a version const"),
            None
        );
        assert_eq!(
            parse_skill_version(&skill_markdown()).as_deref(),
            Some(SKILL_VERSION)
        );
        assert_eq!(
            parse_skill_version("# Title\n\nSkill version: 2.3.4\n").as_deref(),
            Some("2.3.4")
        );
        assert_eq!(
            parse_skill_version("old skill without a version line"),
            None
        );
    }

    #[test]
    fn version_comparison_handles_newer_equal_older_and_invalid_values() {
        use std::cmp::Ordering;
        assert_eq!(compare_semver("1.11.0", "1.10.0"), Some(Ordering::Greater));
        assert_eq!(compare_semver("v1.10.0", "1.10.0"), Some(Ordering::Equal));
        assert_eq!(compare_semver("1.9.0", "1.10.0"), Some(Ordering::Less));
        assert_eq!(
            compare_semver("1.11.0-beta.1", "1.10.0"),
            Some(Ordering::Greater)
        );
        assert_eq!(compare_semver("1.11", "1.10.0"), None);
        assert_eq!(compare_semver("abc", "1.10.0"), None);
        assert_eq!(compare_semver("", "1.10.0"), None);

        // 本地较新：不是 outdated，也不会被安装动作降级。
        assert!(!version_is_outdated(Some("1.11.0"), "1.10.0", true));
        assert!(version_is_newer(Some("1.11.0"), "1.10.0"));
        // 本地较旧：outdated。
        assert!(version_is_outdated(Some("1.10.0"), "1.11.0", false));
        assert!(!version_is_newer(Some("1.10.0"), "1.11.0"));
        // 相等：即使字节不同也不算过期（同版本重装内容差异不触发更新提示）。
        assert!(!version_is_outdated(Some("1.11.0"), "1.11.0", true));
        assert!(!version_is_newer(Some("1.11.0"), "1.11.0"));
        // 不可解析时退回字节比较。
        assert!(version_is_outdated(Some("abc"), "1.11.0", true));
        assert!(!version_is_outdated(Some("abc"), "1.11.0", false));
        assert!(!version_is_outdated(None, "1.11.0", false));
        assert!(version_is_outdated(None, "1.11.0", true));
    }

    #[test]
    #[serial_test::serial]
    fn install_actions_never_downgrade_newer_bridge_or_skill() {
        let _home = crate::test_support::TestHome::new();
        let bridge = bridge_path();
        std::fs::create_dir_all(bridge.parent().expect("bridge parent"))
            .expect("create collab root");
        let newer_bridge = format!("const BRIDGE_VERSION = \"99.0.0\";\n// newer local bridge\n");
        std::fs::write(&bridge, &newer_bridge).expect("write newer bridge");

        let status = install_collab_bridge_inner().expect("bridge install no-op");
        assert_eq!(
            std::fs::read_to_string(&bridge).expect("read bridge back"),
            newer_bridge
        );
        assert!(!status.bridge_outdated);
        assert_eq!(status.installed_bridge_version.as_deref(), Some("99.0.0"));

        let skill = skill_path(&AppType::Codex);
        std::fs::create_dir_all(skill.parent().expect("skill parent")).expect("create skill dir");
        let newer_skill = "Skill version: 99.0.0\nnewer local skill\n";
        std::fs::write(&skill, newer_skill).expect("write newer skill");
        let status = install_collab_skill_inner("codex").expect("skill install no-op");
        assert_eq!(
            std::fs::read_to_string(&skill).expect("read skill back"),
            newer_skill
        );
        let codex = status
            .apps
            .iter()
            .find(|app| app.app == "codex")
            .expect("codex status");
        assert!(codex.installed);
        assert!(!codex.outdated);
        assert_eq!(codex.installed_skill_version.as_deref(), Some("99.0.0"));

        // 较旧版本仍可正常升级覆盖。
        std::fs::write(&bridge, "const BRIDGE_VERSION = \"0.1.0\";\nold bridge\n")
            .expect("write old bridge");
        install_collab_bridge_inner().expect("old bridge upgrades");
        assert_eq!(
            parse_bridge_version(&std::fs::read_to_string(&bridge).expect("read upgraded bridge"))
                .as_deref(),
            Some(BRIDGE_VERSION)
        );
    }

    #[test]
    fn skill_text_activates_per_project_and_forbids_main_agent_polling_or_review() {
        let text = skill_markdown();
        assert!(text.contains("project-wide activated"));
        assert!(text.contains("unactivated"));
        assert!(text.contains("first successful dispatch in a project activates that project"));
        assert!(text.contains("do not wait for a repeated explicit invocation"));
        assert!(text.contains("Never activate an unactivated project automatically"));
        assert!(text.contains("Do NOT sleep, poll, wait"));
        assert!(text.contains("repeatedly call `status`"));
        assert!(text.contains("Do not read source or diffs"));
        assert!(text.contains("do not review the implementation"));
        assert!(text.contains("do not rerun tests"));
        assert!(text.contains("not a new user task"));
        assert!(text.contains("Default: one worker for the immediate phase"));
        assert!(text.contains("--role <role>"));
        assert!(text.contains("builder"));
        assert!(text.contains("verifier"));
        assert!(text.contains("Only ONE exclusive worker may run in a project at a time"));
        assert!(
            text.contains("`explore` and `reviewer` receive `read,grep,find,ls,bash,powershell`")
        );
        assert!(text.contains("never `edit` or `write`"));
        assert!(
            text.contains("Built-in read-only roles (`explore`, `reviewer`) always stay read-only")
        );
        assert!(text.contains("never modify project files"));
        assert!(text.contains("The main agent decides the roles and how many workers"));
        assert!(text.contains("## Queue mode (project mode: queue)"));
        assert!(text.contains("enqueue --project"));
        assert!(text.contains("queue list"));
        assert!(text.contains("queue cancel --id"));
        assert!(text.contains("cancelRequested"));
        assert!(text.contains("auto-dispatches queued tasks only on enqueue and on job completion"));
        assert!(text.contains("read-only tasks may run in parallel (bridge config `queueMaxReadOnlyParallel`, default 3)"));
        assert!(text.contains("woken once, merged, only when the queue drains"));
        assert!(text.contains("--priority"));
        assert!(text.contains("--depends-on <task-id>"));
        assert!(text.contains("marked `blocked`"));
        assert!(text.contains("Retry is opt-in"));
        assert!(text.contains("queueAutoRetry"));
        assert!(text.contains("fallbackAfterConsecutiveFailures"));
        assert!(text.contains("switch to the configured fallback model"));
        assert!(text.contains("default `false`"));
        assert!(text.contains("process tree"));
        assert!(text.contains("taskkill /PID <pid> /T /F"));
        assert!(text.contains("always ends as `cancelled`"));
        assert!(text.contains("clears `cancelRequested`"));
        assert!(text.contains("delivery result for one job"));
        assert!(text.contains("not worker health or task status"));
        assert!(text.contains("resets the previous wake fields"));
        assert!(!text.contains("no process is killed"));
        assert!(text.contains("queueMaxReadOnlyParallel"));
        assert!(text.contains("queueRunningTimeoutMs"));
        assert!(text.contains("must be queued on disk"));
        assert!(text.contains("Never leave a busy-collided dispatch only as a conversational todo"));
        assert!(text.contains("first run `queue list` to reconcile"));
        assert!(text.contains("append --project"));
        assert!(text.contains("next-turn"));
        assert!(text.contains("check available role definitions"));
        assert!(text.contains("roles command"));
        assert!(text.contains("bridge injects the selected role's stored prompt"));
        assert!(text.contains("do not repeat the role prompt"));
        assert!(text.contains(
            "dispatching an undefined/unknown role such as `researcher` returns `UNKNOWN_ROLE`"
        ));
        assert!(text.contains(
            "read-only shell inspection (for example git status/diff/log, rg, curl, gh)"
        ));
        assert!(text.contains("never `edit` or `write`"));
        assert!(text.contains("docs/research/<jobId>.md"));
        assert!(text.contains("exclusive alone never grants source-write"));
        assert!(text.contains("--notify-on-done"));
        assert!(text.contains("excluded from the later batch wake"));
        assert!(text.contains("read `reportPath`"));
        assert!(text.contains("create and save the role definition first"));
        assert!(text.contains("Mandatory per-turn preflight"));
        assert!(text.contains("loop continuation point"));
        assert!(text.contains("Do not wait for the user to say continue or next step"));
        assert!(text.contains("Before planning or acting on any request"));
        assert!(text.contains("even when the user only says"));
        assert!(text.contains("must not implement, fix, test, build, review diffs, investigate CI, commit, or push itself"));
        assert!(text.contains("dispatch all workspace work"));
        assert!(text.contains("Role selection is mandatory"));
        assert!(text.contains("Do not default every task to coder"));
        assert!(text.contains("Deterministic role routing"));
        assert!(text.contains("`coder-frontend`"));
        assert!(text.contains("`coder-backend`"));
        assert!(text.contains("`coder-docs`"));
        assert!(text.contains("Frontend-only work"));
        assert!(text.contains("Backend/core-only work"));
        assert!(text.contains("Documentation/release-materials-only work"));
        assert!(text.contains("not the default role"));
        assert!(text.contains("allowed paths"));
        assert!(text.contains("forbidden paths"));
        assert!(text.contains("Never dispatch the same task casually to multiple coder roles"));
        assert!(text.contains("stop and report for the main agent"));
        assert!(text.contains("dispatch only the current phase"));
        assert!(text.contains("handle directly only pure conversation"));
        assert!(text.contains("immediately dispatch that next phase in the same turn"));
        assert!(text.contains("the project mode has two values, `single` and `queue`"));
        assert!(!text.contains("`single` / `multi`"));
    }

    #[test]
    fn project_mode_accepts_only_single_and_queue_and_legacy_multi_maps_to_queue() {
        assert!(
            set_collab_project_mode_inner("D:/project".to_string(), "multi".to_string()).is_err()
        );
        assert!(
            set_collab_project_mode_inner("D:/project".to_string(), "bogus".to_string()).is_err()
        );

        let legacy = serde_json::json!({ "project": "D:/project", "mode": "multi", "entries": [] });
        assert_eq!(parse_queue_status("D:/project", &legacy).mode, "queue");
        let missing = serde_json::json!({ "project": "D:/project", "entries": [] });
        assert_eq!(parse_queue_status("D:/project", &missing).mode, "queue");
        let single =
            serde_json::json!({ "project": "D:/project", "mode": "single", "entries": [] });
        assert_eq!(parse_queue_status("D:/project", &single).mode, "single");
    }

    #[test]
    #[serial_test::serial]
    fn bridge_config_uses_the_fixed_worker_defaults() {
        let _home = crate::test_support::TestHome::new();
        let value = bridge_config();
        assert_eq!(value["provider"], DEFAULT_PROVIDER);
        assert_eq!(value["model"], DEFAULT_MODEL);
        assert_eq!(value["thinking"], DEFAULT_THINKING);
        assert_eq!(value["queueAutoRetry"], serde_json::json!(false));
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
        // 旧配置缺 fallbackThinking 时补空串，状态解析回落主模型档位 low。
        assert_eq!(effective["fallbackThinking"], "");
        assert_eq!(get_collab_status_inner().fallback_thinking, "low");

        let status = save_collab_config_inner(
            "new-provider".to_string(),
            "new-model".to_string(),
            "medium".to_string(),
            "backup-provider".to_string(),
            "backup-model".to_string(),
            "low".to_string(),
            3,
        )
        .expect("save collab config");
        assert_eq!(status.fallback_provider, "backup-provider");
        assert_eq!(status.fallback_model, "backup-model");
        assert_eq!(status.fallback_thinking, "low");
        assert_eq!(status.thinking, "medium");
        assert_eq!(status.fallback_after_consecutive_failures, 3);
        assert_eq!(status.provider, "new-provider");
        assert_eq!(status.model, "new-model");
        assert_eq!(status.thinking, "medium");

        let stored: Value =
            serde_json::from_str(&std::fs::read_to_string(config_path()).expect("read config"))
                .expect("parse config");
        assert_eq!(stored["provider"], "new-provider");
        assert_eq!(stored["model"], "new-model");
        assert_eq!(stored["thinking"], "medium");
        assert_eq!(stored["fallbackThinking"], "low");
        assert_eq!(stored["role"], "custom-role");
        assert_eq!(stored["piCli"], "C:/custom/pi.js");
        assert_eq!(stored["piAgentDir"], "C:/custom/pi-agent");
        assert_eq!(stored["tools"], "read,bash");
        assert_eq!(stored["customField"]["keep"], true);

        let error = save_collab_config_inner(
            "new-provider".to_string(),
            "new-model".to_string(),
            "turbo".to_string(),
            "".to_string(),
            "".to_string(),
            "".to_string(),
            5,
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
        assert_eq!(initial.bridge_version, BRIDGE_VERSION);
        assert_eq!(initial.installed_bridge_version, None);
        assert!(
            initial
                .apps
                .iter()
                .all(|app| app.skill_version == SKILL_VERSION
                    && app.installed_skill_version.is_none())
        );

        let installed = get_collab_status_inner();
        assert!(installed.bridge_installed);
        assert_eq!(
            installed.installed_bridge_version.as_deref(),
            Some(BRIDGE_VERSION)
        );
        assert!(installed
            .apps
            .iter()
            .all(|app| app.installed_skill_version.as_deref() == Some(SKILL_VERSION)));
        assert!(!installed.bridge_outdated);
        assert!(installed
            .apps
            .iter()
            .all(|app| app.installed && !app.outdated));

        std::fs::write(bridge_path(), "old bridge").expect("write old bridge");
        let stale_bridge = get_collab_status_inner();
        assert!(stale_bridge.bridge_installed);
        assert!(stale_bridge.bridge_outdated);
        assert_eq!(stale_bridge.installed_bridge_version, None);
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
                "lastError": "",
                "mainAgent": "claude",
                "wakeAgent": "codex"
            })
            .to_string(),
        )
        .expect("write legacy state");
        std::fs::write(
            dir.join("legacy-wake.json"),
            serde_json::json!({
                "version": 1,
                "project": "D:/legacy-project-2",
                "sessionId": "legacy-wake-session",
                "provider": "com",
                "model": "legacy-model",
                "thinking": "high",
                "runs": 1,
                "createdAt": "2026-01-01T00:00:00.000Z",
                "lastUsedAt": "2026-01-03T00:00:00.000Z",
                "lastStatus": "done",
                "lastError": "",
                "wakeAgent": "opencode"
            })
            .to_string(),
        )
        .expect("write legacy wake-only state");
        let found = workers();
        assert_eq!(found.len(), 2);
        let wake_only = found
            .iter()
            .find(|worker| worker.session_id == "legacy-wake-session")
            .expect("wake-only legacy worker");
        assert_eq!(wake_only.main_agent, "opencode");
        let legacy = found
            .iter()
            .find(|worker| worker.session_id == "legacy-session")
            .expect("legacy worker");
        assert_eq!(legacy.main_agent, "claude");
        assert_eq!(legacy.role, "coder");
        assert_eq!(legacy.runs, 3);
        assert_eq!(legacy.last_job_id, "");
        assert_eq!(legacy.wake_status, "");
    }

    #[test]
    #[serial_test::serial]
    fn builtin_readonly_worker_state_is_corrected_from_exclusive_to_readonly() {
        let _home = crate::test_support::TestHome::new();
        let root = collab_root_dir();
        std::fs::create_dir_all(&root).expect("create collab root");
        std::fs::write(
            roles_path(),
            serde_json::json!({
                "version": ROLE_LIBRARY_VERSION,
                "roles": [
                    {
                        "name": "mywriter",
                        "description": "Saved custom writer.",
                        "prompt": "You are a saved custom writer.",
                        "access": "exclusive"
                    }
                ]
            })
            .to_string(),
        )
        .expect("write roles file");
        let dir = collab_root_dir().join("projects");
        std::fs::create_dir_all(&dir).expect("create projects dir");
        std::fs::write(
            dir.join("wrong-explore.json"),
            serde_json::json!({
                "version": 1,
                "project": "D:/legacy-readonly-project",
                "role": "explore",
                "accessMode": "exclusive",
                "sessionId": "explore-session",
                "mainAgent": "codex",
                "mainSessionId": "main-session-1",
                "provider": "com",
                "model": "m",
                "thinking": "high",
                "runs": 1,
                "lastStatus": "done",
                "lastError": ""
            })
            .to_string(),
        )
        .expect("write wrong explore state");
        std::fs::write(
            dir.join("custom-writer.json"),
            serde_json::json!({
                "version": 1,
                "project": "D:/legacy-readonly-project",
                "role": "mywriter",
                "accessMode": "exclusive",
                "sessionId": "custom-session",
                "provider": "com",
                "model": "m",
                "thinking": "high",
                "runs": 1,
                "lastStatus": "done",
                "lastError": ""
            })
            .to_string(),
        )
        .expect("write custom writer state");

        let summaries = workers();
        let explore = summaries
            .iter()
            .find(|worker| worker.session_id == "explore-session")
            .expect("explore worker");
        assert_eq!(explore.access_mode, "read-only");
        assert_eq!(explore.main_agent, "codex");
        assert_eq!(explore.main_session_id, "main-session-1");
        let custom = summaries
            .iter()
            .find(|worker| worker.session_id == "custom-session")
            .expect("custom worker");
        assert_eq!(custom.access_mode, "exclusive");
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
    fn role_library_defaults_and_crud_persist_without_touching_sessions() {
        let _home = crate::test_support::TestHome::new();
        let defaults = read_role_library().expect("default roles");
        let names: Vec<&str> = defaults.iter().map(|role| role.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "coder",
                "coder-frontend",
                "coder-backend",
                "coder-docs",
                "builder",
                "verifier",
                "explore",
                "reviewer"
            ]
        );
        let access = |name: &str| {
            defaults
                .iter()
                .find(|role| role.name == name)
                .map(|role| role.access.as_str())
                .unwrap()
        };
        assert_eq!(access("coder"), "exclusive");
        assert_eq!(access("coder-frontend"), "exclusive");
        assert_eq!(access("coder-backend"), "exclusive");
        assert_eq!(access("coder-docs"), "exclusive");
        assert_eq!(access("builder"), "exclusive");
        assert_eq!(access("verifier"), "exclusive");
        assert_eq!(access("explore"), "read-only");
        assert_eq!(access("reviewer"), "read-only");
        let prompt_of = |name: &str| {
            defaults
                .iter()
                .find(|role| role.name == name)
                .map(|role| role.prompt.as_str())
                .unwrap()
        };
        assert!(prompt_of("coder").contains("not the default role"));
        assert!(prompt_of("coder").contains("coder-frontend"));
        assert!(prompt_of("coder-frontend").contains("src/components/**"));
        assert!(prompt_of("coder-frontend").contains("Do not modify src-tauri/**"));
        assert!(prompt_of("coder-backend").contains("src-tauri/**"));
        assert!(prompt_of("coder-backend").contains("Do not modify frontend components"));
        assert!(prompt_of("coder-docs").contains("docs/**"));
        assert!(prompt_of("coder-docs").contains("README*.md"));
        assert!(prompt_of("coder-docs")
            .contains("Do not modify source code, tests, app version numbers"));

        let status = save_collab_role_inner(
            " Planner ".to_string(),
            "Plan the implementation.".to_string(),
            "ROLE_PROMPT_PLANNER_V1".to_string(),
            "read-only".to_string(),
        )
        .expect("save custom role");
        let planner = status
            .roles
            .iter()
            .find(|role| role.name == "planner")
            .expect("planner returned");
        assert_eq!(planner.description, "Plan the implementation.");
        assert_eq!(planner.prompt, "ROLE_PROMPT_PLANNER_V1");
        assert_eq!(planner.access, "read-only");

        let stored: Value =
            serde_json::from_str(&std::fs::read_to_string(roles_path()).expect("read roles file"))
                .expect("parse roles file");
        assert_eq!(stored["version"], ROLE_LIBRARY_VERSION);
        assert_eq!(stored["roles"].as_array().unwrap().len(), 9);
        assert!(stored["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|role| role["name"] == "planner"
                && role["description"] == "Plan the implementation."
                && role["prompt"] == "ROLE_PROMPT_PLANNER_V1"
                && role["access"] == "read-only"));

        save_collab_role_inner(
            "planner".to_string(),
            "Plan and write validation notes.".to_string(),
            "ROLE_PROMPT_PLANNER_V2".to_string(),
            "exclusive".to_string(),
        )
        .expect("update custom role");
        let updated = read_role_library().expect("read updated roles");
        let planner = updated
            .iter()
            .find(|role| role.name == "planner")
            .expect("planner persisted");
        assert_eq!(planner.prompt, "ROLE_PROMPT_PLANNER_V2");
        assert_eq!(planner.access, "exclusive");

        install_collab_all_inner().expect("install bridge/skills");
        assert!(read_role_library()
            .expect("roles after install")
            .iter()
            .any(|role| role.name == "planner"));

        delete_collab_role_inner("planner".to_string()).expect("delete custom role");
        assert!(!read_role_library()
            .expect("roles after delete")
            .iter()
            .any(|role| role.name == "planner"));
        delete_collab_role_inner("planner".to_string()).expect("delete missing role idempotent");

        delete_collab_role_inner("coder".to_string()).expect("delete built-in role");
        assert!(!get_collab_status_inner()
            .roles
            .iter()
            .any(|role| role.name == "coder"));
    }

    #[test]
    #[serial_test::serial]
    fn rejects_invalid_role_definitions_and_falls_back_safely() {
        let _home = crate::test_support::TestHome::new();
        let valid = |name: &str, description: &str, prompt: &str, access: &str| {
            save_collab_role_inner(
                name.to_string(),
                description.to_string(),
                prompt.to_string(),
                access.to_string(),
            )
        };
        assert!(valid("../bad", "desc", "prompt", "read-only").is_err());
        assert!(valid("", "desc", "prompt", "read-only").is_err());
        assert!(valid("bad role", "desc", "prompt", "read-only").is_err());
        assert!(valid("custom", "", "prompt", "read-only").is_err());
        assert!(valid("custom", "line1\nline2", "prompt", "read-only").is_err());
        assert!(valid("custom", &"x".repeat(201), "prompt", "read-only").is_err());
        assert!(valid("custom", "desc", "", "read-only").is_err());
        assert!(valid("custom", "desc", &"x".repeat(10001), "read-only").is_err());
        assert!(valid("custom", "desc", "prompt", "write").is_err());
        assert!(!roles_path().exists());

        std::fs::create_dir_all(collab_root_dir()).expect("create collab root");
        std::fs::write(roles_path(), "{ invalid json").expect("write invalid roles file");
        assert!(read_role_library().is_err());
        assert_eq!(get_collab_status_inner().roles.len(), 8);
    }

    #[test]
    #[serial_test::serial]
    fn legacy_v1_role_library_migrates_split_roles_and_preserves_v2_deletions() {
        let _home = crate::test_support::TestHome::new();
        std::fs::create_dir_all(collab_root_dir()).expect("create collab root");
        let legacy = json!({
            "version": 1,
            "roles": [
                {
                    "name": "coder",
                    "description": "Implement and fix code in the project.",
                    "prompt": "You are the coder worker. Implement the requested changes, keep edits focused, run the necessary checks, and finish with a concise summary of what changed and what you verified.",
                    "access": "exclusive"
                },
                {
                    "name": "planner",
                    "description": "Custom planner.",
                    "prompt": "ROLE_PROMPT_PLANNER",
                    "access": "read-only"
                }
            ]
        });
        std::fs::write(roles_path(), serde_json::to_vec_pretty(&legacy).unwrap())
            .expect("write legacy role library");

        let migrated = read_role_library().expect("migrate v1 role library");
        let names: Vec<&str> = migrated.iter().map(|role| role.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "coder",
                "coder-frontend",
                "coder-backend",
                "coder-docs",
                "planner"
            ]
        );
        let coder = migrated.iter().find(|role| role.name == "coder").unwrap();
        assert!(coder.description.contains("not the default role"));
        assert!(coder.prompt.contains("not the default role"));
        let planner = migrated.iter().find(|role| role.name == "planner").unwrap();
        assert_eq!(planner.prompt, "ROLE_PROMPT_PLANNER");
        assert_eq!(planner.access, "read-only");

        let current = json!({
            "version": ROLE_LIBRARY_VERSION,
            "roles": [
                {
                    "name": "planner",
                    "description": "Custom planner.",
                    "prompt": "ROLE_PROMPT_PLANNER",
                    "access": "read-only"
                }
            ]
        });
        std::fs::write(roles_path(), serde_json::to_vec_pretty(&current).unwrap())
            .expect("write v2 role library");
        let exact = read_role_library().expect("read v2 role library");
        let names: Vec<&str> = exact.iter().map(|role| role.name.as_str()).collect();
        assert_eq!(names, vec!["planner"]);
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
