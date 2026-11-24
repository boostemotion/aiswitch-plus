import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/lib/updater", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/updater")>()),
  checkForUpdate: vi.fn().mockResolvedValue({ status: "up-to-date" }),
}));
vi.mock("@/lib/upstreamUpdate", () => ({
  checkUpstreamUpdate: vi.fn().mockResolvedValue({
    version: "4.0.23",
    available: true,
    notes: "更新说明",
  }),
}));
vi.mock("@/lib/api/settings", () => ({
  settingsApi: {
    getAutoUpdateStatus: vi.fn().mockResolvedValue({
      supported: true,
      enabled: false,
      downloading: false,
      ready: null,
      routingInUse: false,
    }),
    downloadAppUpdate: vi.fn().mockResolvedValue(null),
  },
}));

import { UpdateProvider, useUpdate } from "@/contexts/UpdateContext";
import { checkUpstreamUpdate } from "@/lib/upstreamUpdate";

afterEach(() => vi.clearAllMocks());

describe("independent upstream status", () => {
  it("reports upstream updates without setting the product update state", async () => {
    const { result } = renderHook(() => useUpdate(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <UpdateProvider>{children}</UpdateProvider>
      ),
    });
    await act(async () => result.current.refreshUpstream());
    await waitFor(() =>
      expect(result.current.upstreamUpdate?.version).toBe("4.0.23"),
    );
    expect(result.current.upstreamUpdate?.available).toBe(true);
    expect(result.current.hasUpdate).toBe(false);
    expect(checkUpstreamUpdate).toHaveBeenCalledTimes(1);
  });
});
