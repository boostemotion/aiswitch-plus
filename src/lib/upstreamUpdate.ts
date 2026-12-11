import { isUpdateAvailable } from "./version";

// Update this when the fork is rebased onto a newer upstream release.
export const UPSTREAM_BASELINE_VERSION = "4.0.52";
export const UPSTREAM_RELEASES_URL =
  "https://github.com/farion1231/cc-switch/releases/latest";

export interface UpstreamUpdate {
  version: string;
  available: boolean;
  notes: string;
}

export async function checkUpstreamUpdate(): Promise<UpstreamUpdate> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(
      "https://api.github.com/repos/farion1231/cc-switch/releases/latest",
      {
        signal: controller.signal,
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    if (!response.ok) throw new Error(`GitHub: ${response.status}`);
    const release: unknown = await response.json();
    const tag = (release as { tag_name?: unknown } | null)?.tag_name;
    if (
      typeof tag !== "string" ||
      !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)
    ) {
      throw new Error("Invalid upstream release version");
    }
    const version = tag.replace(/^v/, "");
    return {
      version,
      available: isUpdateAvailable(UPSTREAM_BASELINE_VERSION, version),
      notes:
        typeof (release as { body?: unknown }).body === "string"
          ? (release as { body: string }).body.slice(0, 20000)
          : "",
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
