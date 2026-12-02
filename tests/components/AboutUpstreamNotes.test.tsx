import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "4.0.21" }));
vi.mock("@/lib/api", () => ({ settingsApi: { openExternal: vi.fn() } }));
vi.mock("@/contexts/UpdateContext", () => ({
  useUpdate: () => ({
    hasUpdate: false,
    updateInfo: null,
    checkUpdate: vi.fn(),
    resetDismiss: vi.fn(),
    isChecking: false,
    upstreamUpdate: {
      version: "4.0.23",
      available: true,
      notes: "## 新增\n新功能说明",
    },
    upstreamChecking: false,
    upstreamError: false,
    refreshUpstream: vi.fn(),
  }),
}));
vi.mock("@/components/WhatsNewDialog", () => ({ WhatsNewDialog: () => null }));
vi.mock("@/components/sessions/reader/SessionMarkdown", () => ({
  SessionMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { AboutSection } from "@/components/settings/AboutSection";

describe("upstream release notes", () => {
  it("shows the retrieved version and notes below the about information", async () => {
    render(<AboutSection isPortable={false} />);
    const notes = await screen.findByRole("region", {
      name: "Upstream release notes",
    });
    expect(notes).toHaveTextContent("v4.0.23");
    expect(notes).toHaveTextContent("新功能说明");
  });
});
