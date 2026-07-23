import { invoke } from "@tauri-apps/api/core";
import { isUpdateAvailable } from "./version";

export const UPSTREAM_REPOSITORY_URL =
  "https://github.com/farion1231/cc-switch";

export interface UpstreamRelease {
  trackedVersion: string;
  latestVersion: string;
  releaseUrl: string;
  publishedAt?: string;
}

export interface CheckOptions {
  timeout?: number;
}

export function isUpstreamReleaseAvailable(release: UpstreamRelease): boolean {
  return isUpdateAvailable(release.trackedVersion, release.latestVersion);
}

export async function checkForUpstreamRelease(
  _opts: CheckOptions = {},
): Promise<UpstreamRelease> {
  return await invoke<UpstreamRelease>("check_upstream_release");
}
