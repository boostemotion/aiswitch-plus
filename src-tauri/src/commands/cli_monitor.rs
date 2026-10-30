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

/// 发送一条测试通知，用于验证系统通知链路是否可用。
#[tauri::command]
pub async fn send_cli_monitor_test_notification(app: tauri::AppHandle) -> Result<(), String> {
    cli_monitor::send_test_notification(&app)
}
