import { afterEach, describe, expect, it, vi } from "vitest";
import { checkForUpdate } from "@/lib/updater";

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "4.0.53"),
}));

describe("checkForUpdate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats a private GitHub repository as a non-fatal manual-update state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );

    await expect(checkForUpdate()).resolves.toMatchObject({
      status: "unavailable",
    });
  });

  it("still reports real gateway failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );

    await expect(checkForUpdate()).rejects.toThrow(
      "GitHub Releases request failed: 500",
    );
  });
});
