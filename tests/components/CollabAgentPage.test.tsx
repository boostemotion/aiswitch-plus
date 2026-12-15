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

const baseStatus = {
  bridgeInstalled: true,
  bridgeOutdated: false,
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
      role: "coder",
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
      installed: true,
      outdated: false,
      path: "C:/Users/test/.codex/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "claude",
      label: "Claude Code",
      installed: true,
      outdated: false,
      path: "C:/Users/test/.claude/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "opencode",
      label: "OpenCode",
      installed: true,
      outdated: false,
      path: "C:/Users/test/.config/opencode/skills/aiswitch-collab/SKILL.md",
    },
  ],
};

const models = [
  {
    provider: "com",
    model: "deepseek/deepseek-v4.1-flash",
    thinkingSupported: true,
  },
  { provider: "openai", model: "gpt-5.4", thinkingSupported: true },
  { provider: "anthropic", model: "claude-sonnet", thinkingSupported: false },
];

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

function mockApi(
  statusOverride: Partial<typeof baseStatus> = {},
  options: {
    models?: typeof models;
    modelsError?: Error;
    nextStatus?: Partial<typeof baseStatus>;
  } = {},
) {
  const current = { ...baseStatus, ...statusOverride };
  api.invoke.mockImplementation((command: string, args?: any) => {
    if (command === "get_collab_status") return Promise.resolve(current);
    if (command === "list_collab_pi_models") {
      return options.modelsError
        ? Promise.reject(options.modelsError)
        : Promise.resolve(options.models ?? models);
    }
    if (command === "save_collab_config") {
      return Promise.resolve({
        ...current,
        ...(options.nextStatus ?? {}),
        provider: args?.provider ?? current.provider,
        model: args?.model ?? current.model,
        thinking: args?.thinking ?? current.thinking,
      });
    }
    if (command === "install_collab_all") {
      return Promise.resolve({
        ...current,
        ...(options.nextStatus ?? {}),
        bridgeOutdated: false,
        apps: current.apps.map((app) => ({
          ...app,
          installed: true,
          outdated: false,
        })),
      });
    }
    if (command === "install_collab_skill") {
      return Promise.resolve({
        ...current,
        apps: current.apps.map((app) =>
          app.app === args?.app
            ? { ...app, installed: true, outdated: false }
            : app,
        ),
      });
    }
    if (command === "uninstall_collab_skill") {
      return Promise.resolve({
        ...current,
        apps: current.apps.map((app) =>
          app.app === args?.app
            ? { ...app, installed: false, outdated: false }
            : app,
        ),
      });
    }
    if (command === "reset_collab_worker") {
      return Promise.resolve(
        JSON.stringify({
          project: args?.project,
          role: args?.role,
          reset: true,
        }),
      );
    }
    return Promise.resolve(current);
  });
}

describe("CollabAgentPage", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    mockApi();
  });

  it("shows the fixed worker and keeps the all-main-agents action disabled when current", async () => {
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
    const currentButton = screen.getByRole("button", { name: "已是最新" });
    expect(currentButton).toBeDisabled();
    fireEvent.click(currentButton);
    expect(api.invoke).not.toHaveBeenCalledWith("install_collab_all");
  });

  it("offers install when missing and update-all when bridge or skills are outdated", async () => {
    mockApi({
      bridgeInstalled: false,
      apps: baseStatus.apps.map((app) => ({
        ...app,
        installed: false,
        outdated: false,
      })),
    });
    const { unmount } = renderPage();
    const installButton = await screen.findByRole("button", {
      name: "安装到全部主代理",
    });
    expect(
      screen.queryByRole("button", { name: "卸载 Skill" }),
    ).not.toBeInTheDocument();
    fireEvent.click(installButton);
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("install_collab_all"),
    );
    unmount();

    const outdatedStatus = {
      ...baseStatus,
      bridgeOutdated: true,
      apps: baseStatus.apps.map((app) =>
        app.app === "codex"
          ? { ...app, outdated: true }
          : app.app === "claude"
            ? { ...app, installed: false, outdated: false }
            : app,
      ),
    };
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_status")
        return Promise.resolve(outdatedStatus);
      if (command === "list_collab_pi_models") return Promise.resolve(models);
      if (command === "install_collab_all") return Promise.resolve(baseStatus);
      return Promise.resolve(outdatedStatus);
    });
    renderPage();
    expect(
      await screen.findByRole("button", { name: "更新全部" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("需更新").length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByRole("button", { name: "更新 Skill" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "安装 Skill" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "重新安装" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更新全部" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("install_collab_all"),
    );
    expect(
      await screen.findByRole("button", { name: "已是最新" }),
    ).toBeDisabled();
  });

  it("uninstalls a single agent skill and refreshes its installed state", async () => {
    renderPage();
    await screen.findByText("com / deepseek/deepseek-v4.1-flash");
    expect(screen.getAllByRole("button", { name: "卸载 Skill" })).toHaveLength(
      3,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "卸载 Skill" })[0]);
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("uninstall_collab_skill", {
        app: "codex",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "卸载 Skill" }),
      ).toHaveLength(2),
    );
    expect(
      screen.getByRole("button", { name: "安装 Skill" }),
    ).toBeInTheDocument();
  });

  it("resets only the fixed worker role shown in the session list", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          role: "builder",
          sessionId: "builder-session-1",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText("builder-session-1")).toBeInTheDocument();
    expect(screen.getAllByText(/builder/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "重置会话" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("reset_collab_worker", {
        project: "D:/project",
        role: "builder",
      }),
    );
  });

  it("lets the user choose a model and thinking level and saves the config", async () => {
    renderPage();
    const modelSelect = await screen.findByRole("combobox", { name: "模型" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent(
        "com / deepseek/deepseek-v4.1-flash",
      ),
    );
    fireEvent.click(modelSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "openai / gpt-5.4" }),
    );
    fireEvent.click(screen.getByRole("combobox", { name: "思考档位" }));
    fireEvent.click(await screen.findByRole("option", { name: "max" }));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "openai",
        model: "gpt-5.4",
        thinking: "max",
      }),
    );
  });

  it("keeps the current model and thinking when loading the Pi model list fails", async () => {
    mockApi({}, { modelsError: new Error("pi failed") });
    renderPage();
    const modelSelect = await screen.findByRole("combobox", { name: "模型" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent(
        "com / deepseek/deepseek-v4.1-flash",
      ),
    );
    expect(
      screen.getByRole("combobox", { name: "思考档位" }),
    ).toHaveTextContent("high");
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
      }),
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
