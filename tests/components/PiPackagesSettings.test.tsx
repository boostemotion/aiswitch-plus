import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PiPackagesSettings } from "@/components/settings/PiPackagesSettings";
import { SETTINGS_SECTIONS } from "@/lib/navigation";
import type { PiPackageStatus } from "@/lib/api/pi";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));
const toastMock = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("@/lib/toast", () => toastMock);
const messages: Record<string, string> = {
  "piPackages.title": "Pi extensions",
  "piPackages.refresh": "Check for updates",
  "piPackages.refreshing": "Checking...",
  "piPackages.updatableCount": "{{count}} update(s) available",
  "piPackages.loading": "Loading Pi extensions...",
  "piPackages.loadFailed": "Failed to load Pi extensions",
  "piPackages.retry": "Retry",
  "piPackages.empty": "No packages declared in Pi settings.json",
  "piPackages.nameColumn": "Package",
  "piPackages.versionColumn": "Installed version",
  "piPackages.statusColumn": "Status",
  "piPackages.actionsColumn": "Actions",
  "piPackages.update": "Update",
  "piPackages.updating": "Updating...",
  "piPackages.upToDate": "Up to date",
  "piPackages.available": "Update available {{version}}",
  "piPackages.pinned": "Pinned ({{range}})",
  "piPackages.unsupported": "Not supported",
  "piPackages.notInstalled": "Not installed",
  "piPackages.unknown": "Unable to check",
  "piPackages.updateSuccess": "Updated {{name}} to {{version}}",
  "piPackages.backupSaved": "Backup saved: {{path}}",
  "piPackages.updateFailed": "Failed to update {{name}}",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      let value =
        typeof options?.defaultValue === "string"
          ? options.defaultValue
          : (messages[key] ?? key);
      if (options) {
        for (const [name, replacement] of Object.entries(options)) {
          if (name === "defaultValue") continue;
          value = value.split(`{{${name}}}`).join(String(replacement));
        }
      }
      return value;
    },
  }),
}));

const updateAvailable: PiPackageStatus = {
  source: "npm:@narumitw/pi-plan-mode",
  name: "@narumitw/pi-plan-mode",
  scope: "user",
  supported: true,
  pinned: false,
  declaredRange: null,
  installedVersion: "0.68.0",
  latestVersion: "0.68.1",
  enginesNode: ">=22",
  updateAvailable: true,
  status: "update_available",
  installPath:
    "C:\\Users\\test\\.pi\\agent\\npm\\node_modules\\@narumitw\\pi-plan-mode",
  error: null,
  backupPath: null,
};

const upToDate: PiPackageStatus = {
  source: "npm:pi-subagents",
  name: "pi-subagents",
  scope: "user",
  supported: true,
  pinned: false,
  declaredRange: null,
  installedVersion: "1.2.3",
  latestVersion: "1.2.3",
  enginesNode: null,
  updateAvailable: false,
  status: "up_to_date",
  installPath: "C:\\Users\\test\\.pi\\agent\\npm\\node_modules\\pi-subagents",
  error: null,
  backupPath: null,
};

const pinned: PiPackageStatus = {
  source: "npm:pi-web-access@0.5.0",
  name: "pi-web-access",
  scope: "user",
  supported: true,
  pinned: true,
  declaredRange: "0.5.0",
  installedVersion: "0.5.0",
  latestVersion: null,
  enginesNode: null,
  updateAvailable: false,
  status: "pinned",
  installPath: "C:\\Users\\test\\.pi\\agent\\npm\\node_modules\\pi-web-access",
  error: null,
  backupPath: null,
};

const unsupported: PiPackageStatus = {
  source: "git:https://example.com/demo.git",
  name: null,
  scope: "user",
  supported: false,
  pinned: false,
  declaredRange: null,
  installedVersion: null,
  latestVersion: null,
  enginesNode: null,
  updateAvailable: false,
  status: "unsupported",
  installPath: null,
  error: "仅支持 npm: 来源的 Pi 扩展自动更新",
  backupPath: null,
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PiPackagesSettings />
    </QueryClientProvider>,
  );
}

describe("PiPackagesSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_pi_packages") {
        return Promise.resolve([
          updateAvailable,
          upToDate,
          pinned,
          unsupported,
        ]);
      }
      return Promise.reject(new Error(`unexpected command: ${command}`));
    });
  });

  it("is registered in settings navigation", () => {
    expect(SETTINGS_SECTIONS).toContain("piPackages");
  });

  it("lists package versions, statuses and only offers updates for updatable packages", async () => {
    renderPage();

    await screen.findByText("@narumitw/pi-plan-mode");
    expect(screen.getByText("pi-subagents")).toBeInTheDocument();
    expect(screen.getByText("pi-web-access")).toBeInTheDocument();
    expect(
      screen.getAllByText("git:https://example.com/demo.git").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("0.68.0")).toBeInTheDocument();
    expect(screen.getByText("1.2.3")).toBeInTheDocument();
    expect(screen.getByText("Update available 0.68.1")).toBeInTheDocument();
    expect(screen.getAllByText("Up to date")).toHaveLength(1);
    expect(screen.getByText("Pinned (0.5.0)")).toBeInTheDocument();
    expect(screen.getByText("Not supported")).toBeInTheDocument();
    expect(screen.getByText("1 update(s) available")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Update" })).toHaveLength(1);
    expect(api.invoke).toHaveBeenCalledWith("get_pi_packages");
  });

  it("updates only the selected package and shows the backup path in toast", async () => {
    const updated: PiPackageStatus = {
      ...updateAvailable,
      installedVersion: "0.68.1",
      latestVersion: "0.68.1",
      updateAvailable: false,
      status: "up_to_date",
      backupPath: "C:\\Users\\test\\.cc-switch\\backups\\pi-packages\\backup-1",
    };
    api.invoke.mockImplementation((command: string, args?: unknown) => {
      if (command === "get_pi_packages") {
        return Promise.resolve([updateAvailable, upToDate]);
      }
      if (command === "update_pi_package") {
        expect(args).toEqual({ source: "npm:@narumitw/pi-plan-mode" });
        return new Promise<PiPackageStatus>((resolve) => {
          setTimeout(() => resolve(updated), 10);
        });
      }
      return Promise.reject(new Error(`unexpected command: ${command}`));
    });

    renderPage();
    const button = await screen.findByRole("button", { name: "Update" });
    fireEvent.click(button);

    await waitFor(() => {
      expect(api.invoke).toHaveBeenCalledWith("update_pi_package", {
        source: "npm:@narumitw/pi-plan-mode",
      });
    });
    expect(screen.getByRole("button", { name: "Updating..." })).toBeDisabled();

    await waitFor(() => {
      expect(toastMock.toast.success).toHaveBeenCalled();
    });
    expect(
      screen.queryByRole("button", { name: "Update" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("Up to date").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("1 update(s) available")).not.toBeInTheDocument();
    expect(toastMock.toast.success).toHaveBeenCalledWith(
      "Updated @narumitw/pi-plan-mode to 0.68.1",
      expect.objectContaining({
        description:
          "Backup saved: C:\\Users\\test\\.cc-switch\\backups\\pi-packages\\backup-1",
      }),
    );
  });

  it("shows error toast with backend error details when update fails", async () => {
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_pi_packages") {
        return Promise.resolve([updateAvailable]);
      }
      if (command === "update_pi_package") {
        return Promise.reject(
          new Error(
            "更新 @narumitw/pi-plan-mode 失败：退出码 1；备份目录：C:\\backup",
          ),
        );
      }
      return Promise.reject(new Error(`unexpected command: ${command}`));
    });

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));

    await waitFor(() => {
      expect(toastMock.toast.error).toHaveBeenCalledWith(
        "Failed to update @narumitw/pi-plan-mode",
        expect.objectContaining({
          description: expect.stringContaining("退出码 1"),
        }),
      );
    });
  });

  it("refreshes and handles empty and error states", async () => {
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_pi_packages") return Promise.resolve([]);
      return Promise.reject(new Error(`unexpected command: ${command}`));
    });
    const { unmount } = renderPage();
    expect(
      await screen.findByText("No packages declared in Pi settings.json"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => {
      expect(
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_pi_packages")
          .length,
      ).toBe(2);
    });
    unmount();

    api.invoke.mockRejectedValueOnce(new Error("settings.json 解析失败"));
    renderPage();
    expect(
      await screen.findByText("Failed to load Pi extensions"),
    ).toBeInTheDocument();
    expect(screen.getByText("settings.json 解析失败")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
