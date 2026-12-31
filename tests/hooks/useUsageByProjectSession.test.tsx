import type { PropsWithChildren } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  usageKeys,
  useUsageByProject,
  useUsageBySession,
} from "@/lib/query/usage";
import type { ProjectUsageRow, SessionUsageRow } from "@/types/usage";
import { createTestQueryClient } from "../utils/testQueryClient";

const apiMock = vi.hoisted(() => ({
  getUsageByProject: vi.fn(),
  getUsageBySession: vi.fn(),
}));

vi.mock("@/lib/api/usage", () => ({ usageApi: apiMock }));

const projectRows: ProjectUsageRow[] = [
  {
    projectDir: "/work/alpha",
    sessionCount: 1,
    appTypes: ["pi"],
    providers: ["tokey"],
    models: ["auto/kimi-k3.2-flash"],
    requestCount: 2,
    successRate: 100,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 10,
    cacheCreationTokens: 0,
    totalTokens: 150,
    realTotalTokens: 160,
    cacheHitRate: 0.09,
    totalCost: "0.120000",
    unpriced: false,
    costKnown: true,
    unpricedRequestCount: 0,
    lastUsedAt: 1_700_000_000,
    dataSources: ["pi_session"],
  },
];

const sessionRows: SessionUsageRow[] = [
  {
    appType: "pi",
    sessionId: "session-alpha",
    projectDir: "/work/alpha",
    title: "Alpha session",
    providers: ["tokey"],
    models: ["auto/kimi-k3.2-flash"],
    requestCount: 2,
    successRate: 100,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 10,
    cacheCreationTokens: 0,
    totalTokens: 150,
    realTotalTokens: 160,
    cacheHitRate: 0.09,
    totalCost: "0.120000",
    unpriced: false,
    costKnown: true,
    unpricedRequestCount: 0,
    lastUsedAt: 1_700_000_000,
    dataSources: ["pi_session"],
  },
];

describe("project and session usage hooks", () => {
  beforeEach(() => {
    apiMock.getUsageByProject.mockReset().mockResolvedValue(projectRows);
    apiMock.getUsageBySession.mockReset().mockResolvedValue(sessionRows);
  });

  it("requests project usage with the range and normalized scope filters", async () => {
    const client = createTestQueryClient();
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () =>
        useUsageByProject(
          { preset: "7d" },
          { appType: "all", providerName: "tokey", model: "auto/kimi" },
        ),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toEqual(projectRows));
    expect(apiMock.getUsageByProject).toHaveBeenCalledTimes(1);
    expect(apiMock.getUsageByProject).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number),
      undefined,
      "tokey",
      "auto/kimi",
    );
    client.clear();
  });

  it("requests session usage with the app filter and keeps query keys under usageKeys.all", async () => {
    const client = createTestQueryClient();
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useUsageBySession({ preset: "all" }, { appType: "pi" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.data).toEqual(sessionRows));
    expect(apiMock.getUsageBySession).toHaveBeenCalledTimes(1);
    expect(apiMock.getUsageBySession).toHaveBeenCalledWith(
      0,
      expect.any(Number),
      "pi",
      undefined,
      undefined,
    );
    const projectKey = usageKeys.projectRows("all", undefined, undefined, {
      appType: "pi",
    });
    const sessionKey = usageKeys.sessionRows("all", undefined, undefined, {
      appType: "pi",
    });
    expect(projectKey.slice(0, usageKeys.all.length)).toEqual([
      ...usageKeys.all,
    ]);
    expect(sessionKey.slice(0, usageKeys.all.length)).toEqual([
      ...usageKeys.all,
    ]);
    expect(projectKey).not.toEqual(sessionKey);
    client.clear();
  });
});
