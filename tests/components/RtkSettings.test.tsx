import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RtkSettings } from "@/components/settings/RtkSettings";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
}));
const platform = vi.hoisted(() => ({ linux: false }));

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
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isLinux: () => platform.linux,
}));

const status = {
  version: "1.2.3",
  autoInstallSupported: true,
  manualInstallHint: null as string | null,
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

const uninstalledStatus = {
  ...status,
  version: null,
  binary: null,
  summary: null,
  autoInstallSupported: false,
  manualInstallHint:
    "Linux 暂不支持 RTK 自动安装，请手动安装 RTK 并确保 rtk 位于 ~/.local/bin 或 PATH 后重试检测",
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
    vi.clearAllMocks();
    platform.linux = false;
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

  it("installs RTK automatically on Windows when not installed", async () => {
    api.invoke.mockImplementation((command: string) =>
      command === "get_rtk_status"
        ? Promise.resolve({
            ...uninstalledStatus,
            autoInstallSupported: true,
            manualInstallHint: null,
          })
        : Promise.resolve(),
    );
    renderRtk();

    const install = await screen.findByRole("button", {
      name: "rtk.install",
    });
    fireEvent.click(install);
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith("install_rtk"));
    expect(screen.queryByText(/手动安装/)).not.toBeInTheDocument();
  });

  it("hides automatic installation on Linux and shows the manual install hint", async () => {
    platform.linux = true;
    api.invoke.mockImplementation((command: string) =>
      command === "get_rtk_status"
        ? Promise.resolve(uninstalledStatus)
        : Promise.resolve(),
    );
    renderRtk();

    expect(
      await screen.findByText(uninstalledStatus.manualInstallHint),
    ).toBeInTheDocument();
    expect(screen.getByText("Manual installation")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "rtk.install" }),
    ).not.toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_rtk_status");
  });

  it("falls back to generic manual guidance when Linux has no hint", async () => {
    platform.linux = true;
    api.invoke.mockImplementation((command: string) =>
      command === "get_rtk_status"
        ? Promise.resolve({
            ...uninstalledStatus,
            manualInstallHint: null,
          })
        : Promise.resolve(),
    );
    renderRtk();

    expect(
      await screen.findByText(
        /Automatic installation is not available on this platform/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "rtk.install" }),
    ).not.toBeInTheDocument();
  });

  it("keeps showing the installed version on Linux without auto install or manual hint", async () => {
    platform.linux = true;
    api.invoke.mockImplementation((command: string) =>
      command === "get_rtk_status"
        ? Promise.resolve({
            ...status,
            autoInstallSupported: false,
            manualInstallHint: uninstalledStatus.manualInstallHint,
          })
        : Promise.resolve(),
    );
    renderRtk();

    expect(await screen.findByText("1.2.3")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "rtk.install" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(uninstalledStatus.manualInstallHint),
    ).not.toBeInTheDocument();
  });
});
