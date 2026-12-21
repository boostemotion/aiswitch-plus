import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollabAgentPage } from "@/components/collab/CollabAgentPage";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));

const EXPANDED_PROJECTS_KEY = "cc-switch.collab.expandedProjects";

vi.mock("@tauri-apps/api/core", () => ({ invoke: api.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) => {
      const raw = String(options?.defaultValue ?? _key);
      return raw.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
        String(options?.[name] ?? ""),
      );
    },
  }),
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const baseStatus = {
  bridgeInstalled: true,
  bridgeOutdated: false,
  bridgeVersion: "1.3.0",
  installedBridgeVersion: "1.3.0",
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
      accessMode: "exclusive",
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
  roles: [
    {
      name: "coder",
      description: "Implement and fix code in the project.",
      prompt: "You are the coder worker.",
      access: "exclusive",
    },
    {
      name: "explore",
      description: "Inspect the codebase without modifying files.",
      prompt: "You are the explore worker.",
      access: "read-only",
    },
  ],
  apps: [
    {
      app: "codex",
      label: "Codex",
      installed: true,
      outdated: false,
      skillVersion: "1.3.0",
      installedSkillVersion: "1.3.0",
      path: "C:/Users/test/.codex/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "claude",
      label: "Claude Code",
      installed: true,
      outdated: false,
      skillVersion: "1.3.0",
      installedSkillVersion: "1.3.0",
      path: "C:/Users/test/.claude/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "opencode",
      label: "OpenCode",
      installed: true,
      outdated: false,
      skillVersion: "1.3.0",
      installedSkillVersion: "1.3.0",
      path: "C:/Users/test/.config/opencode/skills/aiswitch-collab/SKILL.md",
    },
  ],
};

const defaultQueue = () => ({
  project: "D:/project",
  mode: "multi",
  entries: [
    {
      id: "q-pending",
      role: "coder",
      status: "pending",
      priority: 5,
      attempts: 0,
      blocked: false,
      blockedReason: "",
      cancelRequested: false,
      jobId: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "q-running",
      role: "explore",
      status: "running",
      priority: 0,
      attempts: 1,
      blocked: false,
      blockedReason: "",
      cancelRequested: false,
      jobId: "job-running-123456",
      createdAt: "2026-01-01T00:01:00.000Z",
    },
    {
      id: "q-done",
      role: "coder",
      status: "done",
      priority: 0,
      attempts: 1,
      blocked: false,
      blockedReason: "",
      cancelRequested: false,
      jobId: "job-done-1",
      createdAt: "2026-01-01T00:02:00.000Z",
    },
    {
      id: "q-failed",
      role: "builder",
      status: "failed",
      priority: 0,
      attempts: 2,
      blocked: false,
      blockedReason: "",
      cancelRequested: false,
      jobId: "job-failed-1",
      createdAt: "2026-01-01T00:03:00.000Z",
    },
    {
      id: "q-blocked",
      role: "reviewer",
      status: "pending",
      priority: 0,
      attempts: 0,
      blocked: true,
      blockedReason: "Dependency failed or cancelled: q-failed",
      cancelRequested: false,
      jobId: "",
      createdAt: "2026-01-01T00:04:00.000Z",
    },
  ],
  counts: { pending: 2, running: 1, done: 1, failed: 1, cancelled: 0 },
});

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
  let queueState = defaultQueue();
  const recountQueue = () => {
    const counts = { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
    for (const entry of queueState.entries) {
      if (counts[entry.status as keyof typeof counts] !== undefined) {
        counts[entry.status as keyof typeof counts] += 1;
      }
    }
    queueState = { ...queueState, counts };
    return structuredClone(queueState);
  };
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
    if (command === "get_collab_queue") {
      return Promise.resolve(structuredClone(queueState));
    }
    if (command === "set_collab_project_mode") {
      queueState = { ...queueState, mode: args?.mode };
      return Promise.resolve({
        project: args?.project,
        mode: args?.mode,
        activated: true,
      });
    }
    if (command === "cancel_collab_queue_task") {
      queueState = {
        ...queueState,
        entries: queueState.entries.map((entry) => {
          if (entry.id !== args?.id) return entry;
          if (entry.status === "pending") {
            return { ...entry, status: "cancelled" };
          }
          if (entry.status === "running") {
            return { ...entry, cancelRequested: true };
          }
          return entry;
        }),
      };
      return Promise.resolve(recountQueue());
    }
    if (command === "retry_collab_queue_task") {
      queueState = {
        ...queueState,
        entries: queueState.entries.map((entry) =>
          entry.id === args?.id
            ? {
                ...entry,
                status: "running",
                attempts: 1,
                blocked: false,
                blockedReason: "",
                jobId: "job-retry-1",
              }
            : entry,
        ),
      };
      return Promise.resolve(recountQueue());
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
    if (command === "save_collab_role") {
      const savedRole = {
        name: args?.name,
        description: args?.description,
        prompt: args?.prompt,
        access: args?.access,
      };
      return Promise.resolve({
        ...current,
        roles: [
          ...(current.roles ?? []).filter(
            (role) => role.name !== savedRole.name,
          ),
          savedRole,
        ].sort((left, right) => left.name.localeCompare(right.name)),
      });
    }
    if (command === "delete_collab_role") {
      return Promise.resolve({
        ...current,
        roles: (current.roles ?? []).filter((role) => role.name !== args?.name),
      });
    }
    return Promise.resolve(current);
  });
}

describe("CollabAgentPage", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.localStorage.clear();
    window.localStorage.setItem(
      EXPANDED_PROJECTS_KEY,
      JSON.stringify(["D:/project"]),
    );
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
    expect(screen.getByText("桥接器版本 1.3.0")).toBeInTheDocument();
    expect(screen.getAllByText("Skill 版本 1.3.0")).toHaveLength(3);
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
      installedBridgeVersion: null,
      apps: baseStatus.apps.map((app) =>
        app.app === "codex"
          ? { ...app, outdated: true, installedSkillVersion: null }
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
    expect(screen.getByText("桥接器版本 unknown -> 1.3.0")).toBeInTheDocument();
    expect(screen.getByText("Skill 版本 unknown -> 1.3.0")).toBeInTheDocument();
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

  it("collapses fixed-session projects by default and remembers expansion", async () => {
    window.localStorage.removeItem(EXPANDED_PROJECTS_KEY);
    mockApi();
    renderPage();

    expect((await screen.findAllByText("D:/project")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("session-1")).not.toBeInTheDocument();
    const projectButton = screen.getByRole("button", { name: /D:\/project/ });
    expect(projectButton).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(projectButton);
    expect(await screen.findByText("session-1")).toBeInTheDocument();
    expect(projectButton).toHaveAttribute("aria-expanded", "true");
    expect(
      JSON.parse(window.localStorage.getItem(EXPANDED_PROJECTS_KEY) ?? "[]"),
    ).toContain("D:/project");

    fireEvent.click(projectButton);
    expect(screen.queryByText("session-1")).not.toBeInTheDocument();
  });

  it("groups multiple roles under one project and marks read-only roles", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        {
          ...baseStatus.workers[0],
          role: "coder",
          accessMode: "exclusive",
          sessionId: "coder-session",
        },
        {
          ...baseStatus.workers[0],
          role: "explore",
          accessMode: "read-only",
          sessionId: "explore-session",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/other-project",
          role: "reviewer",
          accessMode: "read-only",
          sessionId: "review-session",
        },
      ],
    });
    window.localStorage.setItem(
      EXPANDED_PROJECTS_KEY,
      JSON.stringify(["D:/project", "D:/other-project"]),
    );
    renderPage();
    expect((await screen.findAllByText("D:/project")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText("D:/other-project")).toBeInTheDocument();
    expect(screen.getByText("explore-session")).toBeInTheDocument();
    expect(screen.getByText("review-session")).toBeInTheDocument();
    expect(
      screen.getByText("2 个角色 · 1 个独占 · 1 个只读"),
    ).toBeInTheDocument();
    expect(screen.getByText("独占可写/执行")).toBeInTheDocument();
    expect(screen.getAllByText("只读并行")).toHaveLength(2);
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
    fireEvent.click(screen.getByRole("button", { name: "更换固定会话" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("reset_collab_worker", {
        project: "D:/project",
        role: "builder",
      }),
    );
  });

  it("shows, adds, edits and removes role definitions with bridge-enforced access labels", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "角色定义" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/权限由桥接器强制执行/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加角色" })).toBeEnabled();

    const expandToggle = screen.getByRole("button", {
      name: "展开角色定义",
    });
    expect(expandToggle).toHaveAttribute("aria-expanded", "false");
    expect(expandToggle).toHaveAttribute(
      "aria-controls",
      "collab-role-definitions",
    );
    expect(
      screen.queryByText("You are the coder worker."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("You are the explore worker."),
    ).not.toBeInTheDocument();

    fireEvent.click(expandToggle);
    expect(
      screen.getByRole("button", { name: "收起角色定义" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("You are the coder worker.")).toBeInTheDocument();
    expect(screen.getByText("You are the explore worker.")).toBeInTheDocument();
    expect(screen.getByText("独占（可写/执行）")).toBeInTheDocument();
    expect(screen.getByText("只读（并行）")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起角色定义" }));
    expect(
      screen.queryByText("You are the coder worker."),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "添加角色" }));
    expect(screen.getByLabelText("角色名称")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("角色名称"), {
      target: { value: "planner" },
    });
    fireEvent.change(screen.getByLabelText("一行说明"), {
      target: { value: "Plan implementation steps." },
    });
    fireEvent.change(screen.getByLabelText("角色提示词"), {
      target: { value: "You are the planner worker." },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "默认权限" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "独占（可写/执行）" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存角色" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_role", {
        name: "planner",
        description: "Plan implementation steps.",
        prompt: "You are the planner worker.",
        access: "exclusive",
      }),
    );
    expect(
      await screen.findByText("Plan implementation steps."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "收起角色定义" }));
    expect(
      screen.queryByText("Plan implementation steps."),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开角色定义" }));
    expect(screen.getByText("Plan implementation steps.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "编辑角色 coder" }));
    fireEvent.change(screen.getByLabelText("一行说明"), {
      target: { value: "Updated coder description." },
    });
    fireEvent.change(screen.getByLabelText("角色提示词"), {
      target: { value: "Updated coder prompt." },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "默认权限" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "只读（并行）" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存角色" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_role", {
        name: "coder",
        description: "Updated coder description.",
        prompt: "Updated coder prompt.",
        access: "read-only",
      }),
    );
    expect(
      await screen.findByText("Updated coder description."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除角色 explore" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("delete_collab_role", {
        name: "explore",
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Inspect the codebase without modifying files."),
      ).not.toBeInTheDocument(),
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

  it("shows project mode switch, queue counts and entries with blocked reason and truncated job id", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "队列任务" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        "待处理 2 · 运行中 1 · 已完成 1 · 失败 1 · 已取消 0",
      ),
    ).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_queue", {
      project: "D:/project",
    });
    expect(
      screen.getByText("Dependency failed or cancelled: q-failed"),
    ).toBeInTheDocument();
    expect(screen.getByText(/job job-runn…/)).toBeInTheDocument();
    expect(screen.getByText(/优先级 5/)).toBeInTheDocument();
    expect(screen.getByText(/尝试 2 次/)).toBeInTheDocument();

    const multiButton = screen.getByRole("button", { name: "主多子协作" });
    expect(multiButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "队列协作" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("set_collab_project_mode", {
        project: "D:/project",
        mode: "queue",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "队列协作" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("keeps the old project mode when switching fails", async () => {
    mockApi();
    api.invoke.mockImplementation((command: string, args?: any) => {
      if (command === "set_collab_project_mode") {
        return Promise.reject(new Error("mode switch failed"));
      }
      if (command === "get_collab_queue") {
        return Promise.resolve(defaultQueue());
      }
      if (command === "get_collab_status") return Promise.resolve(baseStatus);
      if (command === "list_collab_pi_models") return Promise.resolve(models);
      return Promise.resolve(baseStatus);
      void args;
    });
    renderPage();
    await screen.findByText(
      "待处理 2 · 运行中 1 · 已完成 1 · 失败 1 · 已取消 0",
    );
    fireEvent.click(screen.getByRole("button", { name: "队列协作" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("set_collab_project_mode", {
        project: "D:/project",
        mode: "queue",
      }),
    );
    expect(screen.getByRole("button", { name: "主多子协作" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("cancels pending and running queue tasks and retries failed ones", async () => {
    renderPage();
    await screen.findByText(
      "待处理 2 · 运行中 1 · 已完成 1 · 失败 1 · 已取消 0",
    );

    fireEvent.click(screen.getByRole("button", { name: "取消任务 q-pending" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("cancel_collab_queue_task", {
        project: "D:/project",
        id: "q-pending",
      }),
    );
    expect(
      await screen.findByText(
        "待处理 1 · 运行中 1 · 已完成 1 · 失败 1 · 已取消 1",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试任务 q-failed" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("retry_collab_queue_task", {
        project: "D:/project",
        id: "q-failed",
      }),
    );
    expect(
      await screen.findByText(
        "待处理 1 · 运行中 2 · 已完成 1 · 失败 0 · 已取消 1",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消任务 q-running" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("cancel_collab_queue_task", {
        project: "D:/project",
        id: "q-running",
      }),
    );
    expect(await screen.findByText("已请求取消")).toBeInTheDocument();
    expect(
      screen.getAllByText("取消只标记请求，不中断正在运行的任务。").length,
    ).toBeGreaterThan(0);
  });

  it("shows the no-project queue state without requesting the queue", async () => {
    mockApi({ workers: [] });
    renderPage();
    expect(
      await screen.findByText("需要先选择或激活一个项目后查看队列。"),
    ).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith(
      "get_collab_queue",
      expect.anything(),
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
