//! CLI 通知监控命令层。

use crate::services::cli_monitor::{self, CliMonitorStatus};

/// 查询 CLI 监控状态。
#[tauri::command]
pub async fn get_cli_monitor_status() -> Result<CliMonitorStatus, String> {
    Ok(cli_monitor::get_status())
}

/// 开启或关闭 CLI 监控。修改后持久化到 AppSettings。
#[tauri::command]
pub async fn set_cli_monitor_enabled(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    // 持久化设置
    crate::settings::mutate_settings(|settings| {
        settings.cli_monitor_enabled = enabled;
    })
    .map_err(|e| e.to_string())?;

    if enabled {
        cli_monitor::start(app);
    } else {
        cli_monitor::stop();
    }
    Ok(())
}

/// 开启或关闭单个 Agent 的完成通知监控。修改后无需重启整体监控服务。
#[tauri::command]
pub async fn set_cli_monitor_agent_enabled(
    app: tauri::AppHandle,
    agent: String,
    enabled: bool,
) -> Result<(), String> {
    let cli = crate::services::cli_monitor::CliType::from_id(&agent)
        .ok_or_else(|| format!("Unknown CLI monitor agent: {agent}"))?;
    crate::settings::mutate_settings(|settings| match cli {
        crate::services::cli_monitor::CliType::Codex => {
            settings.cli_monitor_codex_enabled = enabled
        }
        crate::services::cli_monitor::CliType::Claude => {
            settings.cli_monitor_claude_enabled = enabled
        }
        crate::services::cli_monitor::CliType::OpenCode => {
            settings.cli_monitor_opencode_enabled = enabled
        }
        crate::services::cli_monitor::CliType::Pi => settings.cli_monitor_pi_enabled = enabled,
        crate::services::cli_monitor::CliType::Omp => settings.cli_monitor_omp_enabled = enabled,
        crate::services::cli_monitor::CliType::Agy => settings.cli_monitor_agy_enabled = enabled,
    })
    .map_err(|error| error.to_string())?;
    crate::services::cli_monitor::set_agent_enabled(&agent, enabled)?;
    if crate::settings::get_settings().cli_monitor_enabled {
        crate::services::cli_monitor::restart(app);
    }
    Ok(())
}

/// 发送一条测试通知，用于验证系统通知链路是否可用。
#[tauri::command]
pub async fn send_cli_monitor_test_notification(app: tauri::AppHandle) -> Result<(), String> {
    cli_monitor::send_test_notification(&app)
}
