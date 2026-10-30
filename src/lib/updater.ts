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

export interface CheckOptions {
  timeout?: number;
  channel?: UpdateChannel;
}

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
  { status: "up-to-date" } | { status: "available"; info: UpdateInfo }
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
