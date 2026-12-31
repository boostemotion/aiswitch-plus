import { afterEach, describe, expect, it, vi } from "vitest";
import {
  UPSTREAM_BASELINE_VERSION,
  checkUpstreamUpdate,
} from "@/lib/upstreamUpdate";
import { isUpdateAvailable } from "@/lib/version";

afterEach(() => vi.unstubAllGlobals());

describe("upstream release check", () => {
  it("reports a release newer than the upstream baseline as available", async () => {
    expect(UPSTREAM_BASELINE_VERSION).toBe("4.0.65");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "v4.0.66", body: "## 新增\n- 新功能" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(checkUpstreamUpdate()).resolves.toEqual({
      version: "4.0.66",
      available: true,
      notes: "## 新增\n- 新功能",
    });
    expect(isUpdateAvailable(UPSTREAM_BASELINE_VERSION, "4.0.66")).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/farion1231/cc-switch/releases/latest",
    );
  });

  it("does not report the baseline or an older release as newer", async () => {
    expect(isUpdateAvailable("4.0.65", "4.0.62")).toBe(false);
    expect(isUpdateAvailable("4.0.65", "4.0.65")).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tag_name: "v4.0.62" }),
      }),
    );
    await expect(checkUpstreamUpdate()).resolves.toEqual({
      version: "4.0.62",
      available: false,
      notes: "",
    });
  });

  it("reports malformed releases and HTTP errors as failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
        .mockResolvedValueOnce({ ok: false, status: 403 }),
    );
    await expect(checkUpstreamUpdate()).rejects.toThrow();
    await expect(checkUpstreamUpdate()).rejects.toThrow("403");
  });
});
