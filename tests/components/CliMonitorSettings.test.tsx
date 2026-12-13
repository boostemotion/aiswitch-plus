import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CliMonitorSettings } from "@/components/settings/CliMonitorSettings";

const api = vi.hoisted(() => ({
  getStatus: vi.fn(),
  setEnabled: vi.fn(),
  setAgentEnabled: vi.fn(),
  sendTestNotification: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ cliMonitorApi: api }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.defaultValue ?? key,
  }),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CliMonitorSettings />
    </QueryClientProvider>,
  );
}

describe("CliMonitorSettings", () => {
  beforeEach(() => {
    api.getStatus.mockResolvedValue({
      running: true,
      eventCount: 12,
      notifyErrorCount: 0,
      filesWatched: 9,
      eventsParsed: 20,
      readErrors: 0,
      agents: [
        { id: "codex", label: "Codex", enabled: true },
        { id: "claude", label: "Claude Code", enabled: true },
        { id: "opencode", label: "OpenCode", enabled: false },
        { id: "pi", label: "Pi", enabled: true },
        { id: "omp", label: "Oh My Pi", enabled: false },
        { id: "agy", label: "Antigravity CLI", enabled: true },
      ],
    });
    api.setAgentEnabled.mockResolvedValue(undefined);
  });

  it("renders all supported Agents and updates one switch", async () => {
    renderPage();

    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(6);
    expect(screen.getByRole("switch", { name: "OpenCode" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("switch", { name: "Codex" }));

    await waitFor(() =>
      expect(api.setAgentEnabled).toHaveBeenCalledWith("codex", false),
    );
  });
});
