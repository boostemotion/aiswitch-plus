import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillionContextSettings } from "@/components/settings/BillionContextSettings";
import { SETTINGS_SECTIONS } from "@/lib/navigation";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  openExternal: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("@/lib/api", () => ({
  settingsApi: { openExternal: api.openExternal },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      options?.defaultValue ?? key,
  }),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const installedStatus = {
  version: "0.1.219",
  binary:
    "C:\\Users\\test\\AppData\\Roaming\\npm\\node_modules\\billion-context\\dist\\index.js",
  agents: [
    {
      id: "claude",
      enabled: true,
      manageable: true,
      path: "C:\\Users\\test\\.claude\\settings.json",
    },
    {
      id: "codex",
      enabled: false,
      manageable: true,
      path: "C:\\Users\\test\\.codex\\config.toml",
    },
    {
      id: "workbuddy",
      enabled: false,
      manageable: true,
      path: "C:\\Users\\test\\.workbuddy\\settings.json",
    },
    {
      id: "agy",
      enabled: false,
      manageable: false,
      path: "",
    },
  ],
};

const uninstalledStatus = {
  version: null,
  binary: null,
  agents: installedStatus.agents.map((agent) => ({
    ...agent,
    enabled: false,
  })),
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BillionContextSettings />
    </QueryClientProvider>,
  );
}

function mockStatus(status: typeof installedStatus | typeof uninstalledStatus) {
  api.invoke.mockImplementation((command: string) => {
    if (command === "get_billion_context_status")
      return Promise.resolve(status);
    if (
      command === "install_billion_context" ||
      command === "set_billion_context_agent"
    ) {
      return Promise.resolve();
    }
    return Promise.reject(new Error(`unexpected command: ${command}`));
  });
}

describe("BillionContextSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStatus(installedStatus);
  });

  it("shows installed version, binary path, statuses and attribution", async () => {
    renderPage();

    expect((await screen.findAllByText("0.1.219")).length).toBeGreaterThan(0);
    expect(screen.getByText(installedStatus.binary)).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(screen.getAllByText("Ready")).toHaveLength(2);
    expect(
      screen.getByText("Not supported by billion-context"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Routing model traffic still needs the bili proxy\/launcher/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /WorkBuddy routing still needs the bili proxy\/launcher/,
      ),
    ).toBeInTheDocument();

    const attribution = screen.getByRole("link", {
      name: "Context compression provided by billion-context",
    });
    expect(attribution).toHaveAttribute(
      "href",
      "https://github.com/ranxianglei/billion-context",
    );
    fireEvent.click(attribution);
    await waitFor(() =>
      expect(api.openExternal).toHaveBeenCalledWith(
        "https://github.com/ranxianglei/billion-context",
      ),
    );
  });

  it("toggles a manageable agent through the official plugin command", async () => {
    renderPage();
    const switcher = await screen.findByRole("switch", { name: "Claude Code" });
    expect(switcher).toBeEnabled();
    fireEvent.click(switcher);

    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("set_billion_context_agent", {
        agent: "claude",
        enabled: false,
      }),
    );
  });

  it("keeps unsupported agents disabled", async () => {
    renderPage();
    const agy = await screen.findByRole("switch", {
      name: "Antigravity CLI",
    });
    expect(agy).toBeDisabled();
  });

  it("installs bili when missing and disables all switches until installed", async () => {
    mockStatus(uninstalledStatus);
    renderPage();

    expect(
      await screen.findByText("Billion-context not detected"),
    ).toBeInTheDocument();
    for (const switcher of screen.getAllByRole("switch")) {
      expect(switcher).toBeDisabled();
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Install Billion-context" }),
    );
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("install_billion_context"),
    );
  });

  it("places Billion-context directly below RTK in settings navigation", () => {
    const rtkIndex = SETTINGS_SECTIONS.indexOf("rtk");
    expect(SETTINGS_SECTIONS[rtkIndex + 1]).toBe("billionContext");
  });
});
