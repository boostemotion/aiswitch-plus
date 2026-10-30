import { invoke } from "@tauri-apps/api/core";

export interface YoloModeResult {
  claudeSettingsPath: string;
  codexConfigPath: string;
  claudeAlreadyEnabled: boolean;
  codexAlreadyEnabled: boolean;
  backupDir?: string;
}

export interface YoloModeStatus {
  claudeEnabled: boolean;
  codexEnabled: boolean;
  allEnabled: boolean;
}

export type YoloProvider = "claude" | "codex";

export const enhanceApi = {
  /** 查询 Codex + Claude 的 YOLO 自动审批模式状态。 */
  async getYoloStatus(): Promise<YoloModeStatus> {
    return await invoke("get_yolo_status");
  },

  /** 一键开启 Codex + Claude 的 YOLO 自动审批模式。 */
  async enableYoloMode(): Promise<YoloModeResult> {
    return await invoke("enable_yolo_mode");
  },

  /** 仅为指定 CLI 开启 YOLO 自动审批模式。 */
  async enableYoloProvider(provider: YoloProvider): Promise<YoloModeResult> {
    return await invoke("enable_yolo_provider", { provider });
  },
};
