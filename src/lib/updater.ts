import { invoke } from "@tauri-apps/api/core";

export type UpdateChannel = "stable" | "beta";

export type UpdateInstallMode = "auto" | "manual";

export interface UpdateInfo {
  currentVersion: string;
  availableVersion: string;
  notes?: string;
  pubDate?: string;
  releaseUrl: string;
  /** 当前平台标识：windows-x64 / linux-x64 / macos-universal */
  platform?: string;
  /** 运行时安装包形态：appimage / deb / rpm / nsis / msi 等 */
  packageKind?: string | null;
  /** 更新清单为当前平台选中的资产形态；无匹配资产时为 null */
  assetKind?: string | null;
  /** auto = 支持应用内自动安装；manual = 仅提示下载/系统包管理器 */
  installMode?: UpdateInstallMode;
}

/** 自动更新在后台下好、等用户确认安装的版本（后端 `app_update::ReadyUpdate`）。 */
export interface ReadyUpdate {
  version: string;
  notes?: string | null;
}

/** 后端 `app_update::AutoUpdateStatus`。 */
export interface AutoUpdateStatus {
  /** 这台机器能不能自动安装（仅 Windows 安装版支持；Linux/macOS 与便携版均需手动更新） */
  supported: boolean;
  /** 自动下载开关是否打开 */
  enabled: boolean;
  downloading: boolean;
  ready: ReadyUpdate | null;
  /** 有应用在用路由服务：重启会切断进行中的请求 */
  routingInUse: boolean;
  /** 当前平台标识：windows-x64 / linux-x64 / macos-universal */
  platform?: string;
  /** 运行时安装包形态：appimage / deb / rpm / nsis / msi 等 */
  packageKind?: string | null;
  /** auto = 支持应用内自动安装；manual = 仅提示下载/系统包管理器 */
  installMode?: UpdateInstallMode;
}

/** 待安装版本变了的事件，载荷是 {@link ReadyUpdate}；null 表示下好的版本被撤回 */
export const UPDATE_READY_EVENT = "app-update-ready";

export interface CheckOptions {
  timeout?: number;
  channel?: UpdateChannel;
}

export type UpdateCheckOutcome = "available" | "up-to-date" | "unavailable";

export async function checkForUpdate(
  _opts: CheckOptions = {},
): Promise<
  | { status: "up-to-date" }
  | { status: "available"; info: UpdateInfo }
  | { status: "unavailable"; message: string }
> {
  try {
    const info = await invoke<UpdateInfo | null>("check_aiswitch_update");
    return info ? { status: "available", info } : { status: "up-to-date" };
  } catch (error) {
    const message =
      typeof error === "string"
        ? error
        : error instanceof Error
          ? error.message
          : String(error);
    if (message.includes("404") || message.includes("更新清单")) {
      return { status: "unavailable", message };
    }
    throw error instanceof Error ? error : new Error(message);
  }
}
