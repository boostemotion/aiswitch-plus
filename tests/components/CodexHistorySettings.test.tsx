import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodexHistorySettings } from "@/components/settings/CodexHistorySettings";

const api = vi.hoisted(() => ({
  openZipFileDialog: vi.fn(),
  previewCodexHistoryImport: vi.fn(),
  importCodexHistory: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ settingsApi: api }));

function SessionList({ load }: { load: () => Promise<string[]> }) {
  const { data = [] } = useQuery({
    queryKey: ["sessions"],
    queryFn: load,
    staleTime: Infinity,
  });
  return <div>{data.join(", ")}</div>;
}

describe("Codex history import refresh", () => {
  beforeEach(() => {
    api.openZipFileDialog.mockResolvedValue("history.zip");
    api.previewCodexHistoryImport.mockResolvedValue({
      exportedAt: "2026-10-29",
      importableSessionCount: 1,
      sessions: [{ sessionId: "new-session", sizeBytes: 128, status: "ready" }],
    });
  });

  it("refreshes an active session list after import, including a pending metadata rebuild", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let imported = false;
    const load = vi.fn(async () =>
      imported ? ["existing-session", "new-session"] : ["existing-session"],
    );
    api.importCodexHistory.mockImplementation(async () => {
      imported = true;
      return {
        importedSessionCount: 1,
        skippedSessionCount: 0,
        metadataRebuildError: "pending",
      };
    });
    render(
      <QueryClientProvider client={client}>
        <CodexHistorySettings />
        <SessionList load={load} />
      </QueryClientProvider>,
    );
    await screen.findByText("existing-session");
    fireEvent.click(
      screen.getByRole("button", {
        name: "sessionManager.codexHistoryImportAction",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "sessionManager.codexHistoryImportConfirmAction",
      }),
    );
    await screen.findByText("existing-session, new-session");
    expect(api.importCodexHistory).toHaveBeenCalledWith("history.zip", [
      "new-session",
    ]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("marks a cached session list stale so reopening the page loads imported sessions", async () => {
    const client = new QueryClient();
    client.setQueryData(["sessions"], ["existing-session"]);
    api.importCodexHistory.mockResolvedValue({
      importedSessionCount: 1,
      skippedSessionCount: 0,
    });
    render(
      <QueryClientProvider client={client}>
        <CodexHistorySettings />
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "sessionManager.codexHistoryImportAction",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "sessionManager.codexHistoryImportConfirmAction",
      }),
    );
    await waitFor(() =>
      expect(client.getQueryState(["sessions"])?.isInvalidated).toBe(true),
    );
  });
});
