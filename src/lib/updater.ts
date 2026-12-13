import { getVersion } from "@tauri-apps/api/app";
import { isUpdateAvailable } from "./version";

export type UpdateChannel = "stable" | "beta";

export interface UpdateInfo {
  currentVersion: string;
  availableVersion: string;
  notes?: string;
  pubDate?: string;
  releaseUrl: string;
}

/** 自动更新在后台下好、等用户确认安装的版本（后端 `app_update::ReadyUpdate`）。 */
export interface ReadyUpdate {
  version: string;
  notes?: string | null;
}

/** 后端 `app_update::AutoUpdateStatus`。 */
export interface AutoUpdateStatus {
  /** 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行） */
  supported: boolean;
  /** 自动下载开关是否打开 */
  enabled: boolean;
  downloading: boolean;
  ready: ReadyUpdate | null;
  /** 有应用在用路由服务：重启会切断进行中的请求 */
  routingInUse: boolean;
}

/** 待安装版本变了的事件，载荷是 {@link ReadyUpdate}；null 表示下好的版本被撤回 */
export const UPDATE_READY_EVENT = "app-update-ready";

export interface CheckOptions {
  timeout?: number;
  channel?: UpdateChannel;
}

export type UpdateCheckOutcome = "available" | "up-to-date" | "unavailable";

export async function getCurrentVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return "";
  }
}

export async function checkForUpdate(
  opts: CheckOptions = {},
): Promise<
  | { status: "up-to-date" }
  | { status: "available"; info: UpdateInfo }
  | { status: "unavailable"; message: string }
> {
  // 动态引入，避免在未安装插件时导致打包期问题
  const currentVersion = await getCurrentVersion();
  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    opts.timeout ?? 30000,
  );
  let release: {
    tag_name?: unknown;
    html_url?: unknown;
    body?: unknown;
    published_at?: unknown;
  };
  try {
    const response = await fetch(
      "https://api.github.com/repos/boostemotion/aiswitch-plus/releases/latest",
      {
        signal: controller.signal,
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    if (response.status === 404 || response.status === 403) {
      return {
        status: "unavailable",
        message:
          "AIswitch+ 发布仓库为私有 GitHub 仓库，应用无法匿名检查更新；请使用设置页中的发布链接手动下载。",
      };
    }
    if (!response.ok) {
      throw new Error(`GitHub Releases request failed: ${response.status}`);
    }
    release = await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
  const availableVersion =
    typeof release.tag_name === "string"
      ? release.tag_name.replace(/^v/, "")
      : "";
  if (
    !availableVersion ||
    !isUpdateAvailable(currentVersion, availableVersion)
  ) {
    return { status: "up-to-date" };
  }

  const info: UpdateInfo = {
    currentVersion,
    availableVersion,
    notes: typeof release.body === "string" ? release.body : undefined,
    pubDate:
      typeof release.published_at === "string"
        ? release.published_at
        : undefined,
    releaseUrl:
      typeof release.html_url === "string"
        ? release.html_url
        : "https://github.com/boostemotion/aiswitch-plus/releases/latest",
  };

  return { status: "available", info };
}
