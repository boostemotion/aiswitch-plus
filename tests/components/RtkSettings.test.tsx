import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RtkSettings } from "@/components/settings/RtkSettings";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      options?.defaultValue ?? key,
  }),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const status = {
  version: "1.2.3",
  binary: "C:\\Users\\test\\rtk.exe",
  summary: {
    total_commands: 1200,
    total_saved: 15400,
    avg_savings_pct: 42.5,
  },
  agents: [
    {
      id: "codex",
      enabled: true,
      manageable: true,
      path: "C:\\Users\\test\\.codex\\hooks.json",
    },
    {
      id: "opencode",
      enabled: false,
      manageable: true,
      path: "C:\\Users\\test\\.config\\opencode\\opencode.json",
    },
    {
      id: "deepseek",
      enabled: false,
      manageable: false,
      path: "",
    },
  ],
};

function renderRtk() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RtkSettings />
    </QueryClientProvider>,
  );
}

describe("RtkSettings", () => {
  beforeEach(() => {
    api.invoke.mockImplementation((command: string) =>
      command === "get_rtk_status"
        ? Promise.resolve(status)
        : Promise.resolve(),
    );
  });

  it("shows RTK status, metrics, and updates one agent", async () => {
    renderRtk();

    expect(await screen.findByText("1.2.3")).toBeInTheDocument();
    expect(screen.getByText("1,200")).toBeInTheDocument();
    expect(screen.getByText("15,400")).toBeInTheDocument();
    expect(screen.getByText("42.5%")).toBeInTheDocument();
    expect(screen.getByText("rtk.statusEnabled")).toBeInTheDocument();
    expect(
      screen.getByText("C:\\Users\\test\\.codex\\hooks.json"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "Codex" }));

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("set_rtk_agent", {
        agent: "codex",
        enabled: false,
      }),
    );
  });
});
