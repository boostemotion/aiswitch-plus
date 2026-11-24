use super::misc::decode_command_output;
use std::sync::LazyLock;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const TOOL_UPDATE_LOG_FILE_NAME: &str = "tool-updates.log";
const TOOL_UPDATE_LOG_LIMIT: usize = 100;
const TOOL_UPDATE_OUTPUT_LIMIT: usize = 64 * 1024;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolUpdateLogEntry {
    pub timestamp: String,
    pub tools: Vec<String>,
    pub action: String,
    pub command: String,
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub error: Option<String>,
}

impl ToolUpdateLogEntry {
    pub(crate) fn from_process(
        tools: &[&str],
        action: &str,
        command: &str,
        output: Option<&std::process::Output>,
        launch_error: Option<&str>,
    ) -> Self {
        let (success, exit_code, stdout, stderr) = output
            .map(|output| {
                (
                    output.status.success(),
                    output.status.code(),
                    limit_tool_log_text(&decode_command_output(&output.stdout)),
                    limit_tool_log_text(&decode_command_output(&output.stderr)),
                )
            })
            .unwrap_or((false, None, String::new(), String::new()));
        Self {
            timestamp: chrono::Utc::now().to_rfc3339(),
            tools: tools.iter().map(|tool| (*tool).to_string()).collect(),
            action: action.trim_start_matches("tool_").to_string(),
            command: limit_tool_log_text(command),
            success: success && launch_error.is_none(),
            exit_code,
            stdout,
            stderr,
            error: launch_error.map(|error| limit_tool_log_text(error)),
        }
    }
}

fn tool_update_log_path() -> PathBuf {
    crate::config::get_app_config_dir()
        .join("logs")
        .join(TOOL_UPDATE_LOG_FILE_NAME)
}

fn limit_tool_log_text(text: &str) -> String {
    if text.len() <= TOOL_UPDATE_OUTPUT_LIMIT {
        return text.to_string();
    }
    let mut start = text.len().saturating_sub(TOOL_UPDATE_OUTPUT_LIMIT);
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    format!("[日志过长，已截取末尾内容]\n{}", &text[start..])
}

fn retain_latest_tool_update_logs(path: &Path) -> Result<(), String> {
    let contents = fs::read_to_string(path)
        .map_err(|error| format!("读取工具日志以清理旧记录失败: {error}"))?;
    let lines: Vec<&str> = contents.lines().collect();
    if lines.len() > TOOL_UPDATE_LOG_LIMIT {
        let retained = format!(
            "{}\n",
            lines[lines.len() - TOOL_UPDATE_LOG_LIMIT..].join("\n")
        );
        fs::write(path, retained).map_err(|error| format!("清理旧工具日志失败: {error}"))?;
    }
    Ok(())
}

pub(crate) fn append_tool_update_log(entry: ToolUpdateLogEntry) {
    use std::io::Write;
    static LOG_LOCK: LazyLock<std::sync::Mutex<()>> = LazyLock::new(|| std::sync::Mutex::new(()));

    let _guard = LOG_LOCK.lock().ok();
    let path = tool_update_log_path();
    let result = (|| -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建工具日志目录失败: {error}"))?;
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|error| format!("打开工具日志失败: {error}"))?;
        serde_json::to_writer(&mut file, &entry)
            .map_err(|error| format!("序列化工具日志失败: {error}"))?;
        file.write_all(b"\n")
            .map_err(|error| format!("写入工具日志失败: {error}"))?;
        file.flush()
            .map_err(|error| format!("刷新工具日志失败: {error}"))?;
        drop(file);

        // Keep the on-disk JSONL bounded as well as the UI result. This makes
        // the retention policy deterministic even when the settings panel is
        // never opened.
        retain_latest_tool_update_logs(&path)?;
        Ok(())
    })();
    if let Err(error) = result {
        log::warn!("工具安装/更新日志写入失败（不影响生命周期结果）: {error}");
    }
}

#[tauri::command]
pub fn get_tool_update_logs() -> Result<Vec<ToolUpdateLogEntry>, String> {
    let path = tool_update_log_path();
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let contents =
        fs::read_to_string(&path).map_err(|error| format!("读取工具日志失败: {error}"))?;
    retain_latest_tool_update_logs(&path)?;
    Ok(contents
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<ToolUpdateLogEntry>(line).ok())
        .take(TOOL_UPDATE_LOG_LIMIT)
        .collect())
}

#[tauri::command]
pub fn clear_tool_update_logs() -> Result<bool, String> {
    let path = tool_update_log_path();
    if path.exists() {
        fs::remove_file(path).map_err(|error| format!("清理工具日志失败: {error}"))?;
    }
    Ok(true)
}

#[tauri::command]
pub async fn open_tool_update_log_folder(handle: AppHandle) -> Result<bool, String> {
    let dir = tool_update_log_path()
        .parent()
        .ok_or_else(|| "获取工具日志目录失败".to_string())?
        .to_path_buf();
    fs::create_dir_all(&dir).map_err(|error| format!("创建工具日志目录失败: {error}"))?;
    handle
        .opener()
        .open_path(dir.to_string_lossy().to_string(), None::<String>)
        .map_err(|error| format!("打开工具日志目录失败: {error}"))?;
    Ok(true)
}
