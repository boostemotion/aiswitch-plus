import { invoke } from "@tauri-apps/api/core";

export interface CliMonitorAgentStatus {
  id: string;
  label: string;
  enabled: boolean;
}

export interface CliMonitorStatus {
  running: boolean;
  eventCount: number;
  lastEventAt?: string | null;
  notifyErrorCount: number;
  lastNotifyError?: string | null;
  agents: CliMonitorAgentStatus[];
  // 诊断字段
  filesWatched: number;
  bytesRead: number;
  eventsParsed: number;
  readErrors: number;
  lastReadError?: string | null;
  lastScanAt?: string | null;
}

export const cliMonitorApi = {
  /** 查询 CLI 通知监控状态。 */
  async getStatus(): Promise<CliMonitorStatus> {
    return await invoke("get_cli_monitor_status");
  },

  /** 开启或关闭 CLI 通知监控（持久化到应用设置）。 */
  async setEnabled(enabled: boolean): Promise<void> {
    return await invoke("set_cli_monitor_enabled", { enabled });
  },

  /** 开启或关闭单个 Agent 的完成通知监控。 */
  async setAgentEnabled(agent: string, enabled: boolean): Promise<void> {
    return await invoke("set_cli_monitor_agent_enabled", { agent, enabled });
  },

  /** 发送一条测试通知，验证系统通知链路。 */
  async sendTestNotification(): Promise<void> {
    return await invoke("send_cli_monitor_test_notification");
  },
};
