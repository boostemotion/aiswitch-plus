import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUpstreamUpdate } from "@/lib/upstreamUpdate";

afterEach(() => vi.unstubAllGlobals());

describe("upstream release check", () => {
  it("compares the official release with the upstream baseline", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
        json: async () => ({ tag_name: "v4.0.24", body: "## 新增\n- 新功能" }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(checkUpstreamUpdate()).resolves.toEqual({
      version: "4.0.24",
      available: true,
      notes: "## 新增\n- 新功能",
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.github.com/repos/farion1231/cc-switch/releases/latest",
    );
  });

  it("does not report the baseline as newer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
          json: async () => ({ tag_name: "v4.0.23" }),
      }),
    );
    await expect(checkUpstreamUpdate()).resolves.toEqual({
      version: "4.0.23",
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
