import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openExternal: vi.fn(),
  installUpdateAndRestart: vi.fn(),
  openPortableUpdateDownload: vi.fn(),
  checkUpdate: vi.fn(),
  refreshUpstream: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "4.0.21" }));
vi.mock("@/lib/api", () => ({
  settingsApi: {
    openExternal: mocks.openExternal,
    installUpdateAndRestart: mocks.installUpdateAndRestart,
    openPortableUpdateDownload: mocks.openPortableUpdateDownload,
    checkUpdates: vi.fn(),
  },
}));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({
    hasUpdate: false,
    updateInfo: null,
    checkUpdate: mocks.checkUpdate,
    resetDismiss: vi.fn(),
    isChecking: false,
    autoUpdateSupported: false,
    autoUpdateDownloading: false,
    readyUpdate: null,
    refreshAutoUpdate: vi.fn(),
    startAutoDownload: vi.fn(),
    upstreamUpdate: {
      version: "4.0.23",
      available: true,
      notes: "## 新增\n新功能说明",
    },
    upstreamChecking: false,
    upstreamError: false,
    refreshUpstream: mocks.refreshUpstream,
  }),
}));
vi.mock("@/components/WhatsNewDialog", () => ({ WhatsNewDialog: () => null }));
vi.mock("@/components/sessions/reader/SessionMarkdown", () => ({
  SessionMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { AboutSection } from "@/components/settings/AboutSection";
import {
  UPSTREAM_BASELINE_VERSION,
  UPSTREAM_RELEASES_URL,
} from "@/lib/upstreamUpdate";

describe("upstream release notes", () => {
  it("shows the retrieved version and notes below the about information", async () => {
    render(<AboutSection isPortable={false} />);
    const notes = await screen.findByRole("region", {
      name: "Upstream release notes",
    });
    expect(notes).toHaveTextContent("v4.0.23");
    expect(notes).toHaveTextContent("新功能说明");
  });

  it("keeps the two update sources distinct and only refreshes or opens the upstream page", async () => {
    render(<AboutSection isPortable={false} />);
    expect(
      screen.getByRole("heading", { name: "AIswitch+ self update" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Upstream CC Switch" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/boostemotion\/aiswitch-plus/)).toBeInTheDocument();
    expect(screen.getByText(/farion1231\/cc-switch/)).toBeInTheDocument();
    expect(
      screen.getByText(
        new RegExp(
          `Baseline v${UPSTREAM_BASELINE_VERSION.replace(/\./g, "\\.")}`,
        ),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Latest v4\.0\.23/)).toBeInTheDocument();
    expect(
      screen.getByText(/never installs upstream CC Switch/),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Check upstream release" }),
    );
    await waitFor(() => expect(mocks.refreshUpstream).toHaveBeenCalledTimes(1));
    expect(mocks.checkUpdate).not.toHaveBeenCalled();
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();
    expect(mocks.openPortableUpdateDownload).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Open upstream releases" }),
    );
    await waitFor(() =>
      expect(mocks.openExternal).toHaveBeenCalledWith(UPSTREAM_RELEASES_URL),
    );
    expect(mocks.installUpdateAndRestart).not.toHaveBeenCalled();
    expect(mocks.openPortableUpdateDownload).not.toHaveBeenCalled();
  });
});
