import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  installUpdateAndRestart: vi.fn(async () => true),
  checkUpdates: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  refreshAutoUpdate: vi.fn(async () => {}),
  checkUpdate: vi.fn(),
  resetDismiss: vi.fn(),
}));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "4.0.53+2" }));
vi.mock("@/lib/api", () => ({
  settingsApi: {
    installUpdateAndRestart: mocks.installUpdateAndRestart,
    checkUpdates: mocks.checkUpdates,
    openPortableUpdateDownload: mocks.openPortableUpdateDownload,
    openExternal: vi.fn(),
  },
  providersApi: { updateTrayMenu: vi.fn() },
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({
    hasUpdate: true,
    updateInfo: {
      availableVersion: "4.0.53.3",
      notes: "修复说明",
    },
    checkUpdate: mocks.checkUpdate,
    resetDismiss: mocks.resetDismiss,
    isChecking: false,
    autoUpdateSupported: true,
    autoUpdateDownloading: false,
    readyUpdate: null,
    refreshAutoUpdate: mocks.refreshAutoUpdate,
    startAutoDownload: vi.fn(),
    upstreamUpdate: null,
    upstreamChecking: false,
    upstreamError: false,
    refreshUpstream: vi.fn(),
  }),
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
  it("downloads and installs the available AIswitch+ update in place", async () => {
    render(<AboutSection isPortable={false} autoUpdateEnabled={false} />);
    expect(await screen.findByText(/4\.0\.53\.2/)).toBeInTheDocument();

    const button = screen.getByRole("button", {
      name: /settings\.updateTo|4\.0\.53\.3/,
    });
    fireEvent.click(button);

    await waitFor(() =>
      expect(mocks.installUpdateAndRestart).toHaveBeenCalledTimes(1),
    );
    expect(mocks.checkUpdates).not.toHaveBeenCalled();
  });
});
