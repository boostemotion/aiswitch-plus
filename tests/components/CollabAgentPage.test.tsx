import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollabAgentPage } from "@/components/collab/CollabAgentPage";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) =>
      options?.defaultValue ?? _key,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const status = {
  bridgeInstalled: true,
  bridgePath: "C:/Users/test/.aiswitch-collab/aiswitch-collab.mjs",
  stateDir: "C:/Users/test/.aiswitch-collab",
  nodeVersion: "v24.0.0",
  piCliPath: "D:/AI/PI/program/dist/bundle/cli.js",
  piAgentDir: "D:/AI/PI",
  provider: "com",
  model: "deepseek/deepseek-v4.1-flash",
  thinking: "high",
  workerCount: 1,
  workers: [
    {
      project: "D:/project",
      sessionId: "session-1",
      model: "deepseek/deepseek-v4.1-flash",
      thinking: "high",
      runs: 2,
      lastStatus: "done",
      lastError: "",
      lastJobId: "job-1",
      lastSummary: "Fixed login flow and verified tests.",
      lastLogPath: "C:/Users/test/.aiswitch-collab/logs/project-job-1.log",
      wakeStatus: "success",
      wakeAgent: "codex",
      wakeError: "",
    },
  ],
  apps: [
    {
      app: "codex",
      label: "Codex",
      installed: false,
      path: "C:/Users/test/.codex/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "claude",
      label: "Claude Code",
      installed: true,
      path: "C:/Users/test/.claude/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "opencode",
      label: "OpenCode",
      installed: true,
      path: "C:/Users/test/.config/opencode/skills/aiswitch-collab/SKILL.md",
    },
  ],
};

function renderPage(
  props: Partial<Parameters<typeof CollabAgentPage>[0]> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CollabAgentPage {...props} />
    </QueryClientProvider>,
  );
}

describe("CollabAgentPage", () => {
  beforeEach(() => {
    api.invoke.mockImplementation((command: string) =>
      command === "get_collab_status"
        ? Promise.resolve(status)
        : Promise.resolve(status),
    );
  });

  it("shows the fixed worker and installs all main-agent skills", async () => {
    renderPage();
    expect(
      await screen.findByText("com / deepseek/deepseek-v4.1-flash"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("只安装协作 Skill，对下一次新对话生效。"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Codex 使用 Skill \+ Shell/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Fixed login flow and verified tests."),
    ).toBeInTheDocument();
    expect(screen.getByText(/唤醒 已唤醒/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "安装到全部主代理" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("install_collab_all"),
    );
  });

  it("opens the fixed worker's Pi session history", async () => {
    const onOpenSession = vi.fn();
    renderPage({ onOpenSession });
    const button = await screen.findByRole("button", {
      name: "查看会话历史",
    });
    fireEvent.click(button);
    expect(onOpenSession).toHaveBeenCalledWith({
      project: "D:/project",
      sessionId: "session-1",
    });
  });
});
