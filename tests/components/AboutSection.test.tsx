import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AboutSection } from "@/components/settings/AboutSection";

const platform = vi.hoisted(() => ({ linux: false }));

const update = vi.hoisted(() => ({
  hasUpdate: false,
  updateInfo: null as {
    currentVersion: string;
    availableVersion: string;
    notes?: string;
    releaseUrl?: string;
    platform?: string;
    packageKind?: string | null;
    assetKind?: string | null;
    installMode?: "auto" | "manual";
  } | null,
  isChecking: false,
  autoUpdateSupported: true,
  autoUpdateDownloading: false,
  readyUpdate: null as { version: string } | null,
  checkUpdate: vi.fn(async () => false),
  resetDismiss: vi.fn(),
  refreshAutoUpdate: vi.fn(async () => {}),
  startAutoDownload: vi.fn(async () => {}),
}));

const api = vi.hoisted(() => ({
  installUpdateAndRestart: vi.fn(async () => true),
  openPortableUpdateDownload: vi.fn(async () => {}),
  checkUpdates: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { version?: string }) =>
      options?.version !== undefined ? `${key}:${options.version}` : key,
  }),
}));

vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => update,
}));

vi.mock("@/lib/api", () => ({
  settingsApi: api,
  providersApi: { updateTrayMenu: vi.fn(async () => {}) },
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/components/WhatsNewDialog", () => ({
  WhatsNewDialog: () => null,
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: vi.fn(async () => "4.0.59"),
}));

vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isLinux: () => platform.linux,
}));

const AVAILABLE = {
  currentVersion: "4.0.59",
  availableVersion: "9.9.9",
};

async function renderAbout(autoUpdateEnabled = false) {
  render(
    <AboutSection isPortable={false} autoUpdateEnabled={autoUpdateEnabled} />,
  );
  await screen.findByText("v4.0.59");
}

describe("AboutSection update button", () => {
  beforeEach(() => {
    update.hasUpdate = false;
    update.updateInfo = null;
    update.isChecking = false;
    update.autoUpdateSupported = true;
    update.autoUpdateDownloading = false;
    update.readyUpdate = null;
    update.checkUpdate.mockResolvedValue(false);
    platform.linux = false;
    api.installUpdateAndRestart.mockClear();
    api.openPortableUpdateDownload.mockClear();
    api.openExternal.mockClear();
  });

  it("disables the button and shows download status during auto download", async () => {
    update.hasUpdate = true;
    update.updateInfo = AVAILABLE;
    update.autoUpdateDownloading = true;
    await renderAbout(true);

    const button = screen.getByRole("button", {
      name: "settings.updating",
    });
    expect(button).toBeDisabled();
    expect(
      screen.getByText("autoUpdate.downloadingInline"),
    ).toBeInTheDocument();

    fireEvent.click(button);
    expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
    expect(update.checkUpdate).not.toHaveBeenCalled();
  });

  it("keeps the button clickable to install once an update is available", async () => {
    update.hasUpdate = true;
    update.updateInfo = AVAILABLE;
    await renderAbout();

    const button = screen.getByRole("button", {
      name: "settings.updateTo:9.9.9",
    });
    expect(button).toBeEnabled();

    await userEvent.click(button);
    expect(api.installUpdateAndRestart).toHaveBeenCalledTimes(1);
    expect(update.resetDismiss).toHaveBeenCalled();
  });

  it("disables the button while checking for updates", async () => {
    update.isChecking = true;
    await renderAbout();

    expect(
      screen.getByRole("button", { name: "settings.selfUpdate.checking" }),
    ).toBeDisabled();
  });

  it("runs an update check when no update is pending", async () => {
    await renderAbout();

    await userEvent.click(
      screen.getByRole("button", { name: "settings.selfUpdate.check" }),
    );
    expect(update.checkUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows AppImage guidance on Linux, uses the Releases link, and disables auto-download", async () => {
    platform.linux = true;
    update.hasUpdate = true;
    update.updateInfo = {
      ...AVAILABLE,
      platform: "linux-x64",
      packageKind: "appimage",
      assetKind: "appimage",
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v9.9.9",
    };
    update.autoUpdateSupported = false;
    const onAutoSave = vi.fn(async () => true);
    render(
      <AboutSection
        isPortable={false}
        autoUpdateEnabled={false}
        onAutoSave={onAutoSave}
      />,
    );
    await screen.findByText("v4.0.59");

    expect(
      screen.getByText("settings.selfUpdate.linuxAppImageHint"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "settings.updateTo:9.9.9" }),
    ).not.toBeInTheDocument();
    const download = screen.getByRole("button", {
      name: "settings.downloadUpdate:9.9.9",
    });
    await userEvent.click(download);
    expect(api.openExternal).toHaveBeenCalledWith(update.updateInfo.releaseUrl);
    expect(api.installUpdateAndRestart).not.toHaveBeenCalled();

    const toggle = screen.getByRole("switch", {
      name: "autoUpdate.toggle",
    });
    expect(toggle).toBeDisabled();
    expect(screen.getByText("autoUpdate.unsupportedLinux")).toBeInTheDocument();
  });

  it.each([
    ["deb", "settings.selfUpdate.linuxDebHint"],
    ["rpm", "settings.selfUpdate.linuxRpmHint"],
  ])("shows %s package manager guidance on Linux", async (kind, hintKey) => {
    platform.linux = true;
    update.hasUpdate = true;
    update.updateInfo = {
      ...AVAILABLE,
      platform: "linux-x64",
      packageKind: kind,
      assetKind: kind,
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v9.9.9",
    };
    update.autoUpdateSupported = false;
    await renderAbout();

    expect(screen.getByText(hintKey)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "settings.downloadUpdate:9.9.9" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "settings.updateTo:9.9.9" }),
    ).not.toBeInTheDocument();
  });

  it("keeps a Releases entry on Linux when the release has no matching asset even for an AppImage build", async () => {
    platform.linux = true;
    update.hasUpdate = true;
    update.updateInfo = {
      ...AVAILABLE,
      platform: "linux-x64",
      packageKind: "appimage",
      assetKind: null,
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v9.9.9",
    };
    update.autoUpdateSupported = false;
    await renderAbout();

    expect(
      screen.getByText("settings.selfUpdate.linuxNoAssetHint"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("settings.selfUpdate.linuxAppImageHint"),
    ).not.toBeInTheDocument();
    const download = screen.getByRole("button", {
      name: "settings.downloadUpdate:9.9.9",
    });
    await userEvent.click(download);
    expect(api.openExternal).toHaveBeenCalledWith(update.updateInfo.releaseUrl);
    expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
  });

  it("uses the release asset kind instead of the running package kind for Linux hints", async () => {
    platform.linux = true;
    update.hasUpdate = true;
    update.updateInfo = {
      ...AVAILABLE,
      platform: "linux-x64",
      packageKind: "appimage",
      assetKind: "deb",
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v9.9.9",
    };
    update.autoUpdateSupported = false;
    await renderAbout();

    expect(
      screen.getByText("settings.selfUpdate.linuxDebHint"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("settings.selfUpdate.linuxAppImageHint"),
    ).not.toBeInTheDocument();
  });

  it("hides in-app install for any manual installMode update", async () => {
    update.hasUpdate = true;
    update.updateInfo = {
      ...AVAILABLE,
      platform: "macos-universal",
      packageKind: "dmg",
      assetKind: "dmg",
      installMode: "manual",
    };
    update.autoUpdateSupported = false;
    await renderAbout();

    expect(
      screen.getByText("settings.selfUpdate.manualHint"),
    ).toBeInTheDocument();
    const download = screen.getByRole("button", {
      name: "settings.downloadUpdate:9.9.9",
    });
    await userEvent.click(download);
    expect(api.openPortableUpdateDownload).toHaveBeenCalledWith("9.9.9");
    expect(api.installUpdateAndRestart).not.toHaveBeenCalled();
  });
});
