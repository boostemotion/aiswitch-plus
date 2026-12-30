import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { mcpApi, type McpUpdateStatus } from "@/lib/api/mcp";
import { useMcpUpdateStatuses, useUpdateMcpPackage } from "@/hooks/useMcp";
import { server } from "../msw/server";

const updatedStatus: McpUpdateStatus = {
  serverId: "rea",
  supported: true,
  packageName: "rea-agents",
  currentVersion: "6.11.0",
  latestVersion: "6.11.0",
  updateAvailable: false,
  status: "up_to_date",
};

const availableStatus: McpUpdateStatus = {
  ...updatedStatus,
  currentVersion: "6.10.1",
  latestVersion: "6.11.0",
  updateAvailable: true,
  status: "update_available",
};

const unsupportedStatus: McpUpdateStatus = {
  serverId: "alpha",
  supported: false,
  updateAvailable: false,
  status: "unsupported",
};

describe("MCP npm update hooks", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("loads all update statuses in one query and refreshes the cache after an update", async () => {
    const getAll = vi
      .spyOn(mcpApi, "getAllUpdateStatuses")
      .mockResolvedValue([availableStatus, unsupportedStatus]);
    const updatePackage = vi
      .spyOn(mcpApi, "updatePackage")
      .mockResolvedValue(updatedStatus);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const statusHook = renderHook(
      () => useMcpUpdateStatuses(["rea", "alpha"]),
      { wrapper },
    );
    await waitFor(() => {
      expect(statusHook.result.current.states.rea?.data?.status).toBe(
        "update_available",
      );
      expect(statusHook.result.current.states.alpha?.data?.status).toBe(
        "unsupported",
      );
    });
    expect(getAll).toHaveBeenCalledTimes(1);

    await act(async () => {
      await statusHook.result.current.refresh();
    });
    expect(getAll).toHaveBeenCalledTimes(2);

    const updateHook = renderHook(() => useUpdateMcpPackage(), { wrapper });
    let result: McpUpdateStatus | undefined;
    await act(async () => {
      result = await updateHook.result.current.mutateAsync("rea");
    });
    expect(result).toEqual(updatedStatus);
    expect(updatePackage).toHaveBeenCalledWith("rea");
    await waitFor(() =>
      expect(statusHook.result.current.states.rea?.data?.status).toBe(
        "up_to_date",
      ),
    );
  });

  it("calls the update status, bulk status and update package Tauri commands", async () => {
    const calls: string[] = [];
    server.use(
      http.post(
        "http://tauri.local/get_mcp_update_status",
        async ({ request }) => {
          const body = (await request.json()) as { serverId?: string };
          calls.push(`status:${body.serverId}`);
          return HttpResponse.json(availableStatus);
        },
      ),
      http.post("http://tauri.local/get_all_mcp_update_statuses", () => {
        calls.push("status:all");
        return HttpResponse.json([availableStatus, unsupportedStatus]);
      }),
      http.post(
        "http://tauri.local/update_mcp_package",
        async ({ request }) => {
          const body = (await request.json()) as { serverId?: string };
          calls.push(`update:${body.serverId}`);
          return HttpResponse.json(updatedStatus);
        },
      ),
    );
    await expect(mcpApi.getUpdateStatus("rea")).resolves.toEqual(
      availableStatus,
    );
    await expect(mcpApi.getAllUpdateStatuses()).resolves.toEqual([
      availableStatus,
      unsupportedStatus,
    ]);
    await expect(mcpApi.updatePackage("rea")).resolves.toEqual(updatedStatus);
    expect(calls).toEqual(["status:rea", "status:all", "update:rea"]);
  });
});
