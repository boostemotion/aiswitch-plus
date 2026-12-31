import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BillionContextSettings } from "@/components/settings/BillionContextSettings";
import { SETTINGS_SECTIONS } from "@/lib/navigation";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  openExternal: vi.fn(),
}));
const platform = vi.hoisted(() => ({ linux: false }));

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
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isLinux: () => platform.linux,
}));

const installedStatus = {
  version: "0.1.219",
  autoInstallSupported: true,
  manualInstallHint: null as string | null,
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
  autoInstallSupported: true,
  manualInstallHint: null as string | null,
  agents: installedStatus.agents.map((agent) => ({
    ...agent,
    enabled: false,
  })),
};

const linuxUninstalledStatus = {
  ...uninstalledStatus,
  autoInstallSupported: false,
  manualInstallHint:
    "Linux 暂不支持 Billion-context 自动安装，请手动运行 `npm install -g billion-context@latest`，并确保 bili 位于 PATH、~/.local/bin 或 ~/.npm-global/bin 后重试检测",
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
    platform.linux = false;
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

  it("hides automatic installation on Linux and shows the manual install hint", async () => {
    platform.linux = true;
    mockStatus(linuxUninstalledStatus);
    renderPage();

    expect(
      await screen.findByText(linuxUninstalledStatus.manualInstallHint),
    ).toBeInTheDocument();
    expect(screen.getByText("Manual installation")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Install Billion-context" }),
    ).not.toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_billion_context_status");
  });

  it("falls back to generic manual guidance when Linux has no hint", async () => {
    platform.linux = true;
    mockStatus({
      ...linuxUninstalledStatus,
      manualInstallHint: null,
    });
    renderPage();

    expect(
      await screen.findByText(
        /Automatic installation is not available on this platform/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Install Billion-context" }),
    ).not.toBeInTheDocument();
  });

  it("keeps showing the installed version on Linux without auto install or manual hint", async () => {
    platform.linux = true;
    mockStatus({
      ...installedStatus,
      autoInstallSupported: false,
      manualInstallHint: linuxUninstalledStatus.manualInstallHint,
    });
    renderPage();

    expect((await screen.findAllByText("0.1.219")).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Install Billion-context" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(linuxUninstalledStatus.manualInstallHint),
    ).not.toBeInTheDocument();
  });
});
