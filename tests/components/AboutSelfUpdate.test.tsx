import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  linux: false,
  installUpdateAndRestart: vi.fn(async () => true),
  checkUpdates: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  openExternal: vi.fn(),
  refreshAutoUpdate: vi.fn(async () => {}),
  checkUpdate: vi.fn(),
  resetDismiss: vi.fn(),
  refreshUpstream: vi.fn(async () => {}),
  updateState: {
    hasUpdate: true,
    updateInfo: {
      availableVersion: "4.0.53.4",
      notes: "修复说明",
      releaseUrl: "",
      platform: "",
      packageKind: null as string | null,
      assetKind: null as string | null,
      installMode: "auto" as "auto" | "manual",
    },
    checkUpdate: vi.fn(),
    resetDismiss: vi.fn(),
    isChecking: false,
    autoUpdateSupported: true,
    autoUpdateDownloading: false,
    readyUpdate: null as { version: string } | null,
    refreshAutoUpdate: vi.fn(async () => {}),
    startAutoDownload: vi.fn(),
    upstreamUpdate: null as any,
    upstreamChecking: false,
    upstreamError: false,
    refreshUpstream: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "4.0.53+3" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isLinux: () => mocks.linux,
}));
vi.mock("@/lib/api", () => ({
  settingsApi: {
    installUpdateAndRestart: mocks.installUpdateAndRestart,
    checkUpdates: mocks.checkUpdates,
    openPortableUpdateDownload: mocks.openPortableUpdateDownload,
    openExternal: mocks.openExternal,
  },
  providersApi: { updateTrayMenu: vi.fn() },
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => mocks.updateState,
}));
vi.mock("@/components/WhatsNewDialog", () => ({ WhatsNewDialog: () => null }));
vi.mock("@/components/sessions/reader/SessionMarkdown", () => ({
  SessionMarkdown: () => null,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { AboutSection } from "@/components/settings/AboutSection";

describe("AIswitch+ self update", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateState.hasUpdate = true;
    mocks.linux = false;
    mocks.updateState.updateInfo = {
      availableVersion: "4.0.53.4",
      notes: "修复说明",
      releaseUrl: "",
      platform: "",
      packageKind: null,
      assetKind: null,
      installMode: "auto",
    };
    mocks.updateState.autoUpdateSupported = true;
    mocks.updateState.checkUpdate = mocks.checkUpdate;
    mocks.updateState.resetDismiss = mocks.resetDismiss;
    mocks.updateState.refreshAutoUpdate = mocks.refreshAutoUpdate;
    mocks.updateState.refreshUpstream = mocks.refreshUpstream;
  });

  it("downloads and installs the available AIswitch+ update in place", async () => {
    render(<AboutSection isPortable={false} autoUpdateEnabled={false} />);
    expect((await screen.findAllByText(/4\.0\.53\.3/)).length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getByRole("heading", { name: "AIswitch+ self update" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/boostemotion\/aiswitch-plus/)).toBeInTheDocument();

    const button = screen.getByRole("button", {
      name: /Download and install v4\.0\.53\.4/,
    });
    fireEvent.click(button);

    await waitFor(() =>
      expect(mocks.installUpdateAndRestart).toHaveBeenCalledTimes(1),
    );
    expect(mocks.checkUpdates).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
    expect(mocks.refreshUpstream).not.toHaveBeenCalled();
  });

  it("checks AIswitch+ updates without touching the upstream channel", async () => {
    mocks.updateState.hasUpdate = false;
    mocks.updateState.updateInfo = null as any;
    mocks.checkUpdate.mockResolvedValue("up-to-date");
    render(<AboutSection isPortable={false} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Check AIswitch+ updates",
      }),
    );
    await waitFor(() => expect(mocks.checkUpdate).toHaveBeenCalledTimes(1));
    expect(mocks.refreshUpstream).not.toHaveBeenCalled();
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();
    expect(mocks.openPortableUpdateDownload).not.toHaveBeenCalled();
  });

  it("downloads the portable zip instead of installing in place", async () => {
    render(<AboutSection isPortable autoUpdateEnabled={false} />);
    const button = await screen.findByRole("button", {
      name: "Download v4.0.53.4",
    });
    fireEvent.click(button);
    await waitFor(() =>
      expect(mocks.openPortableUpdateDownload).toHaveBeenCalledWith("4.0.53.4"),
    );
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();
    expect(mocks.openExternal).not.toHaveBeenCalled();
    expect(mocks.refreshUpstream).not.toHaveBeenCalled();
  });

  it("shows downloaded and downloading state inside the self-update card", async () => {
    mocks.updateState.readyUpdate = { version: "4.0.53.4" };
    const { rerender } = render(
      <AboutSection isPortable={false} autoUpdateEnabled />,
    );
    expect(await screen.findByText("Downloaded")).toBeInTheDocument();

    mocks.updateState.readyUpdate = null;
    mocks.updateState.autoUpdateDownloading = true;
    rerender(<AboutSection isPortable={false} autoUpdateEnabled />);
    expect(
      screen.getByText("Downloading the new version in the background…"),
    ).toBeInTheDocument();
    mocks.updateState.autoUpdateDownloading = false;
  });

  it("toggles automatic downloads through the existing settings callback", async () => {
    const onAutoSave = vi.fn(async () => true);
    render(
      <AboutSection
        isPortable={false}
        autoUpdateEnabled={false}
        onAutoSave={onAutoSave}
      />,
    );
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Download updates automatically",
      }),
    );
    await waitFor(() =>
      expect(onAutoSave).toHaveBeenCalledWith({ autoUpdateEnabled: true }),
    );
    expect(mocks.refreshAutoUpdate).toHaveBeenCalled();
  });

  it("offers a Releases download instead of in-app install for a Linux AppImage", async () => {
    mocks.linux = true;
    mocks.updateState.autoUpdateSupported = false;
    mocks.updateState.updateInfo = {
      availableVersion: "4.0.53.4",
      notes: "修复说明",
      platform: "linux-x64",
      packageKind: "appimage",
      assetKind: "appimage",
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4",
    };
    const onAutoSave = vi.fn(async () => true);
    render(
      <AboutSection
        isPortable={false}
        autoUpdateEnabled={false}
        onAutoSave={onAutoSave}
      />,
    );
    await screen.findAllByText(/4\.0\.53\.3/);

    expect(
      screen.getByText(/This AppImage can't be installed from inside the app/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Download and install/ }),
    ).not.toBeInTheDocument();
    const download = screen.getByRole("button", {
      name: /Download v4\.0\.53\.4/,
    });
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.openExternal).toHaveBeenCalledWith(
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4",
      ),
    );
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();

    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByText(/Not available on Linux/)).toBeInTheDocument();
  });

  it.each([
    ["deb", "apt/dpkg"],
    ["rpm", "dnf/rpm"],
  ])(
    "explains %s system package updates on Linux",
    async (kind, packageManager) => {
      mocks.linux = true;
      mocks.updateState.autoUpdateSupported = false;
      mocks.updateState.updateInfo = {
        availableVersion: "4.0.53.4",
        notes: "修复说明",
        platform: "linux-x64",
        packageKind: kind,
        assetKind: kind,
        installMode: "manual",
        releaseUrl:
          "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4",
      };
      render(<AboutSection isPortable={false} />);
      await screen.findAllByText(/4\.0\.53\.3/);

      expect(
        screen.getByText(new RegExp(packageManager.replace("/", "\\/"))),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Download v4\.0\.53\.4/ }),
      ).toBeEnabled();
      expect(
        screen.queryByRole("button", { name: /Download and install/ }),
      ).not.toBeInTheDocument();
    },
  );

  it("keeps a Releases entry for Linux when the release has no matching asset", async () => {
    mocks.linux = true;
    mocks.updateState.autoUpdateSupported = false;
    mocks.updateState.updateInfo = {
      availableVersion: "4.0.53.4",
      notes: "修复说明",
      platform: "linux-x64",
      packageKind: "appimage",
      assetKind: null,
      installMode: "manual",
      releaseUrl:
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4",
    };
    render(<AboutSection isPortable={false} />);
    await screen.findAllByText(/4\.0\.53\.3/);

    expect(
      screen.getByText(/No matching Linux package was found in this release/),
    ).toBeInTheDocument();
    const download = screen.getByRole("button", {
      name: /Download v4\.0\.53\.4/,
    });
    fireEvent.click(download);
    await waitFor(() =>
      expect(mocks.openExternal).toHaveBeenCalledWith(
        "https://github.com/boostemotion/aiswitch-plus/releases/tag/v4.0.53.4",
      ),
    );
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();
  });
});
