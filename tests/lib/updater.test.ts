import { afterEach, describe, expect, it, vi } from "vitest";
import { checkForUpdate } from "@/lib/updater";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "4.0.53+1"),
}));

describe("checkForUpdate", () => {
  afterEach(() => {
    api.invoke.mockReset();
  });

  it("uses the backend release manifest and reports an available update", async () => {
    api.invoke.mockResolvedValue({
      currentVersion: "4.0.53.1",
      availableVersion: "4.0.53.2",
      notes: "fixes",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/builds-latest",
    });

    await expect(checkForUpdate()).resolves.toMatchObject({
      status: "available",
      info: { currentVersion: "4.0.53.1", availableVersion: "4.0.53.2" },
    });
  });

  it("reports up-to-date when the manifest has no newer version", async () => {
    api.invoke.mockResolvedValue(null);
    await expect(checkForUpdate()).resolves.toEqual({ status: "up-to-date" });
  });

  it("treats a missing manifest as a non-fatal manual-update state", async () => {
    api.invoke.mockRejectedValue(
      "检查 AIswitch+ 更新失败: 更新清单返回 HTTP 404",
    );

    await expect(checkForUpdate()).resolves.toMatchObject({
      status: "unavailable",
    });
  });

  it("still reports real gateway failures", async () => {
    api.invoke.mockRejectedValue("检查 AIswitch+ 更新失败: network down");
    await expect(checkForUpdate()).rejects.toThrow("network down");
  });
});
