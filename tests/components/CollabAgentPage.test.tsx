import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
const clipboard = vi.hoisted(() => ({
  copyText: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/clipboard", () => ({ copyText: clipboard.copyText }));

const selectCategory = async (label: string) => {
  fireEvent.click(await screen.findByRole("tab", { name: label }));
};

const baseStatus = {
  bridgeInstalled: true,
  bridgeOutdated: false,
  bridgeVersion: "1.13.0",
  installedBridgeVersion: "1.13.0",
  bridgePath: "C:/Users/test/.aiswitch-collab/aiswitch-collab.mjs",
  stateDir: "C:/Users/test/.aiswitch-collab",
  nodeVersion: "v24.0.0",
  piCliPath: "D:/AI/PI/program/dist/bundle/cli.js",
  piAgentDir: "D:/AI/PI",
  provider: "com",
  model: "deepseek/deepseek-v4.1-flash",
  thinking: "high",
  fallbackProvider: "",
  fallbackModel: "",
  fallbackAfterConsecutiveFailures: 5,
  workerCount: 1,
  workers: [
    {
      project: "D:/project",
      mainAgent: "codex",
      mainSessionId: "codex-main-session-1",
      role: "coder",
      accessMode: "exclusive",
      sessionId: "session-1",
      model: "deepseek/deepseek-v4.1-flash",
      thinking: "high",
      runs: 2,
      lastStatus: "done",
      lastUsedAt: "2026-01-01T00:00:00.000Z",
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
      name: "coder-frontend",
      description: "Implement frontend React/TypeScript changes.",
      prompt: "You are the coder-frontend worker.",
      access: "exclusive",
    },
    {
      name: "coder-backend",
      description: "Implement Rust/Tauri backend changes.",
      prompt: "You are the coder-backend worker.",
      access: "exclusive",
    },
    {
      name: "coder-docs",
      description: "Update documentation and release materials.",
      prompt: "You are the coder-docs worker.",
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
      skillVersion: "1.13.0",
      installedSkillVersion: "1.13.0",
      path: "C:/Users/test/.codex/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "claude",
      label: "Claude Code",
      installed: true,
      outdated: false,
      skillVersion: "1.13.0",
      installedSkillVersion: "1.13.0",
      path: "C:/Users/test/.claude/skills/aiswitch-collab/SKILL.md",
    },
    {
      app: "opencode",
      label: "OpenCode",
      installed: true,
      outdated: false,
      skillVersion: "1.13.0",
      installedSkillVersion: "1.13.0",
      path: "C:/Users/test/.config/opencode/skills/aiswitch-collab/SKILL.md",
    },
  ],
};

const defaultQueue = () => ({
  project: "D:/project",
  mode: "queue",
  entries: [
    {
      id: "q-pending",
      brief: "TASK_OK queue-pending-brief",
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
      brief: "TASK_OK queue-running-brief",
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
      brief: "TASK_OK queue-done-brief",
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
      brief: "TASK_FAIL queue-failed-brief",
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
      brief: "TASK_OK queue-blocked-brief",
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
    queue?: ReturnType<typeof defaultQueue>;
    queues?: Record<string, ReturnType<typeof defaultQueue>>;
    goals?: {
      projects: Array<{
        project: string;
        goals: Array<Record<string, unknown>>;
      }>;
      warnings: string[];
    };
    goalDetails?: Record<string, unknown>;
  } = {},
) {
  const current = { ...baseStatus, ...statusOverride };
  let queueState = structuredClone(options.queue ?? defaultQueue());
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
      return Promise.resolve(
        structuredClone(options.queues?.[args?.project] ?? queueState),
      );
    }
    if (command === "get_collab_goals") {
      return Promise.resolve(
        structuredClone(options.goals ?? { projects: [], warnings: [] }),
      );
    }
    if (command === "get_collab_goal") {
      const key = `${args?.project}:${args?.goalId}`;
      return Promise.resolve(
        structuredClone(
          options.goalDetails?.[key] ??
            options.goalDetails?.[args?.goalId] ?? {
              goalId: args?.goalId,
              title: args?.goalId,
              status: "running",
              tasks: [],
            },
        ),
      );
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
    await selectCategory("固定会话");
    expect(
      await screen.findByText("Fixed login flow and verified tests."),
    ).toBeInTheDocument();
    // 已结束任务只显示任务状态，不长期保留历史唤醒投递结果。
    expect(screen.queryByText(/唤醒 已唤醒/)).not.toBeInTheDocument();
    expect(screen.getByText("桥接器版本 1.13.0")).toBeInTheDocument();
    expect(screen.getAllByText("Skill 版本 1.13.0")).toHaveLength(3);
    const currentButton = screen.getByRole("button", { name: "已是最新" });
    expect(currentButton).toBeDisabled();
    fireEvent.click(currentButton);
    expect(api.invoke).not.toHaveBeenCalledWith("install_collab_all");
  });

  it("does not keep a historical wake failure on a finished worker", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          lastStatus: "done",
          wakeStatus: "failed",
          wakeError: "Wake command timed out after 120000ms",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    expect(await screen.findByText("已完成")).toBeInTheDocument();
    expect(screen.queryByText(/唤醒失败/)).not.toBeInTheDocument();
    expect(screen.queryByText(/唤醒 唤醒失败/)).not.toBeInTheDocument();
  });

  it("still shows a real task failure and hides its wake delivery failure", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          lastStatus: "failed",
          lastError: "TASK_FAILURE_BOOM",
          lastSummary: "Task failed.",
          wakeStatus: "failed",
          wakeError: "Wake command exited with code 3",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    expect(await screen.findAllByText("失败")).not.toHaveLength(0);
    expect(screen.queryByText(/唤醒失败/)).not.toBeInTheDocument();
    expect(screen.getByText("Task failed.")).toBeInTheDocument();
  });

  it("shows wake status while a worker is still active and tolerates old state without wake fields", async () => {
    const legacyWorker = { ...baseStatus.workers[0] };
    delete (legacyWorker as any).wakeStatus;
    delete (legacyWorker as any).wakeError;
    delete (legacyWorker as any).wakeFinishedAt;
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          lastStatus: "running",
          wakeStatus: "pending",
        },
        {
          ...legacyWorker,
          role: "builder",
          sessionId: "session-legacy",
          lastStatus: "done",
        },
      ],
    });
    renderPage();
    expect(await screen.findByText(/唤醒 等待唤醒/)).toBeInTheDocument();
    expect(screen.getByText("session-legacy")).toBeInTheDocument();
  });

  it("shows only the overview category by default and preserves state across tabs", async () => {
    renderPage();
    expect(await screen.findByRole("tab", { name: "概览" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "队列任务" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(
      document.getElementById("collab-category-panel-overview"),
    ).toBeVisible();
    expect(
      document.getElementById("collab-category-panel-goals"),
    ).not.toBeVisible();
    expect(
      document.getElementById("collab-category-panel-queue"),
    ).not.toBeVisible();
    expect(
      document.getElementById("collab-category-panel-workers"),
    ).not.toBeVisible();
    expect(
      document.getElementById("collab-category-panel-roles"),
    ).not.toBeVisible();

    // 页签行与 Skills 页一致：左对齐满宽容器（px-6 pt-1）、h-11 高，没有居中限宽 wrapper。
    const tabsRoot = screen.getByRole("tablist").parentElement!;
    expect(tabsRoot.className).toContain("h-11");
    const tabsWrapper = tabsRoot.parentElement!;
    expect(tabsWrapper.className).toContain("px-6");
    expect(tabsWrapper.className).toContain("pt-1");
    expect(tabsWrapper.className).not.toContain("max-w-5xl");
    expect(tabsWrapper.className).not.toContain("mx-auto");

    // 未保存的搜索输入在切页签后保留。
    await selectCategory("固定会话");
    expect(
      document.getElementById("collab-category-panel-workers"),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "固定会话" })).toBeVisible();
    const search = screen.getByLabelText("搜索固定会话");
    fireEvent.change(search, { target: { value: "coder" } });

    await selectCategory("队列任务");
    expect(screen.getByRole("heading", { name: "队列任务" })).toBeVisible();
    expect(
      document.getElementById("collab-category-panel-overview"),
    ).not.toBeVisible();

    await selectCategory("概览");
    expect(screen.getByRole("heading", { name: "协作配置" })).toBeVisible();
    await selectCategory("固定会话");
    expect(screen.getByLabelText("搜索固定会话")).toHaveValue("coder");
  });

  it("orders category tabs and places panels in goal, queue, workers, roles order", async () => {
    renderPage();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "概览",
      "Goal",
      "队列任务",
      "固定会话",
      "角色定义",
    ]);
    expect(screen.getByRole("tab", { name: "概览" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // DOM 顺序为 Goal、队列、固定会话、角色定义（面板隐藏挂载）。
    const headings = Array.from(document.querySelectorAll("h2"));
    const headingOf = (text: string) =>
      headings.find((h) => h.textContent?.trim() === text)!;
    expect(
      headingOf("Goals").compareDocumentPosition(headingOf("队列任务")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      headingOf("队列任务").compareDocumentPosition(headingOf("固定会话")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      headingOf("固定会话").compareDocumentPosition(headingOf("角色定义")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await selectCategory("Goal");
    expect(screen.getByRole("heading", { name: "Goals" })).toBeVisible();
    await selectCategory("队列任务");
    expect(screen.getByRole("heading", { name: "队列任务" })).toBeVisible();
    await selectCategory("固定会话");
    expect(screen.getByRole("heading", { name: "固定会话" })).toBeVisible();
    await selectCategory("角色定义");
    expect(screen.getByRole("heading", { name: "角色定义" })).toBeVisible();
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
    expect(
      screen.getByText("桥接器版本 unknown -> 1.13.0"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Skill 版本 unknown -> 1.13.0"),
    ).toBeInTheDocument();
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

  it("treats a newer locally installed bridge and skills as ready instead of downgrading", async () => {
    mockApi({
      bridgeVersion: "1.10.0",
      installedBridgeVersion: "1.13.0",
      bridgeOutdated: false,
      apps: baseStatus.apps.map((app) => ({
        ...app,
        skillVersion: "1.10.0",
        installedSkillVersion: "1.13.0",
        outdated: false,
      })),
    });
    renderPage();
    expect(await screen.findAllByText("本地较新")).toHaveLength(4);
    expect(screen.queryByText("需更新")).not.toBeInTheDocument();
    expect(screen.queryByText(/1\.13\.0 -> 1\.10\.0/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/桥接器版本 1\.13\.0（本地较新，高于内置 1\.10\.0）/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/Skill 版本 1\.13\.0（本地较新，高于内置 1\.10\.0）/),
    ).toHaveLength(3);
    expect(screen.getByRole("button", { name: "已是最新" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "安装 / 更新桥接器" }),
    ).toBeDisabled();
    for (const button of screen.getAllByRole("button", {
      name: "重新安装",
    })) {
      expect(button).toBeDisabled();
    }
  });

  it("shows an older locally installed bridge and skills as needing update toward the embedded version", async () => {
    mockApi({
      installedBridgeVersion: "1.10.0",
      bridgeOutdated: true,
      apps: baseStatus.apps.map((app) => ({
        ...app,
        installedSkillVersion: "1.10.0",
        outdated: true,
      })),
    });
    renderPage();
    expect(
      (await screen.findAllByText("需更新")).length,
    ).toBeGreaterThanOrEqual(4);
    expect(screen.getByText("桥接器版本 1.10.0 -> 1.13.0")).toBeInTheDocument();
    expect(screen.getAllByText("Skill 版本 1.10.0 -> 1.13.0")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "更新全部" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "安装 / 更新桥接器" }),
    ).toBeEnabled();
    for (const button of screen.getAllByRole("button", {
      name: "更新 Skill",
    })) {
      expect(button).toBeEnabled();
    }
  });

  it("falls back to the outdated flag for an unparseable installed version", async () => {
    mockApi({
      installedBridgeVersion: "abc",
      bridgeOutdated: true,
    });
    renderPage();
    expect(
      await screen.findByText("桥接器版本 abc -> 1.13.0"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("需更新").length).toBeGreaterThanOrEqual(1);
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

  it("shows fixed sessions flat in the project with running rows first and toggles by project header", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          role: "coder",
          accessMode: "exclusive",
          sessionId: "codex-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-03T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "explore",
          accessMode: "read-only",
          sessionId: "claude-running",
          lastStatus: "running",
          lastUsedAt: "2026-01-02T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "reviewer",
          accessMode: "read-only",
          sessionId: "claude-review",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    // 项目组内直接是会话行，没有内层主代理组头/折叠层。
    expect(await screen.findByText("claude-running")).toBeInTheDocument();
    expect(screen.getByText("codex-session")).toBeInTheDocument();
    expect(screen.getByText("claude-review")).toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button")
        .filter((button) =>
          button.getAttribute("aria-controls")?.startsWith("collab-agent-"),
        ),
    ).toHaveLength(0);
    expect(screen.getByText(/3 个会话/)).toBeInTheDocument();
    expect(screen.getAllByText("只读研究")).toHaveLength(2);
    // 运行中置顶，其后按最近活动倒序。
    const ids = ["claude-running", "codex-session", "claude-review"].map(
      (sessionId) => screen.getByText(sessionId),
    );
    expect(
      ids[0].compareDocumentPosition(ids[1]) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      ids[1].compareDocumentPosition(ids[2]) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const projectToggle = screen.getByRole("button", { name: /D:\/project/ });
    fireEvent.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("claude-running")).not.toBeInTheDocument();

    fireEvent.click(projectToggle);
    expect(screen.getByText("claude-running")).toBeInTheDocument();
  });

  it("expands the first project group by default when nothing is running and toggles on click", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          sessionId: "codex-old",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "opencode",
          sessionId: "opencode-recent",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "",
          wakeAgent: "",
          sessionId: "unknown-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-02T00:00:00.000Z",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    const toggle = await screen.findByRole("button", { name: /D:\/project/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("opencode-recent")).toBeInTheDocument();
    expect(screen.getByText("codex-old")).toBeInTheDocument();
    expect(screen.getByText("unknown-session")).toBeInTheDocument();
    expect(screen.getAllByText("未知主代理").length).toBeGreaterThan(0);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("opencode-recent")).not.toBeInTheDocument();
    expect(screen.queryByText("codex-old")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(await screen.findByText("opencode-recent")).toBeInTheDocument();
    expect(screen.getByText("codex-old")).toBeInTheDocument();
  });

  it("expands running project groups even when they are not first and leaves idle groups collapsed", async () => {
    mockApi({
      workerCount: 4,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/recent-idle",
          sessionId: "idle-recent-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/running-other",
          role: "builder",
          sessionId: "running-other-session",
          lastStatus: "running",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/queued-other",
          role: "explore",
          accessMode: "read-only",
          sessionId: "queued-other-session",
          lastStatus: "queued",
          lastUsedAt: "2026-01-02T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/older-idle",
          role: "reviewer",
          accessMode: "read-only",
          sessionId: "idle-old-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    const toggleFor = (pattern: RegExp) =>
      screen.getByRole("button", { name: pattern });
    expect(
      await screen.findByRole("button", { name: /D:\/recent-idle/ }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(toggleFor(/D:\/running-other/)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(toggleFor(/D:\/queued-other/)).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(toggleFor(/D:\/older-idle/)).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText("running-other-session")).toBeInTheDocument();
    expect(screen.getByText("queued-other-session")).toBeInTheDocument();
    expect(screen.queryByText("idle-recent-session")).not.toBeInTheDocument();
    expect(screen.queryByText("idle-old-session")).not.toBeInTheDocument();
  });

  it("expands the first sorted project group by default when nothing is running", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/old-idle",
          sessionId: "old-idle-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/recent-idle",
          role: "builder",
          sessionId: "recent-idle-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/mid-idle",
          role: "explore",
          accessMode: "read-only",
          sessionId: "mid-idle-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-03T00:00:00.000Z",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    const toggleFor = (pattern: RegExp) =>
      screen.getByRole("button", { name: pattern });
    expect(
      await screen.findByRole("button", { name: /D:\/recent-idle/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(toggleFor(/D:\/old-idle/)).toHaveAttribute("aria-expanded", "false");
    expect(toggleFor(/D:\/mid-idle/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("recent-idle-session")).toBeInTheDocument();
    expect(screen.queryByText("old-idle-session")).not.toBeInTheDocument();
    expect(screen.queryByText("mid-idle-session")).not.toBeInTheDocument();

    fireEvent.click(toggleFor(/D:\/old-idle/));
    expect(toggleFor(/D:\/old-idle/)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("old-idle-session")).toBeInTheDocument();
    expect(screen.getByText("recent-idle-session")).toBeInTheDocument();
  });

  it("keeps manual toggles while running state changes expand untouched groups on refresh", async () => {
    mockApi({
      workerCount: 2,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/project",
          sessionId: "session-1",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/other",
          role: "builder",
          sessionId: "other-running-session",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    const toggleFor = (pattern: RegExp) =>
      screen.getByRole("button", { name: pattern });
    expect(
      await screen.findByRole("button", { name: /D:\/project/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(toggleFor(/D:\/other/)).toHaveAttribute("aria-expanded", "false");

    // 用户手动收起首个分组；之后其他项目进入运行态时不被覆盖。
    fireEvent.click(toggleFor(/D:\/project/));
    expect(toggleFor(/D:\/project/)).toHaveAttribute("aria-expanded", "false");

    const runningStatus = {
      ...baseStatus,
      workerCount: 2,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/project",
          sessionId: "session-1",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/other",
          role: "builder",
          sessionId: "other-running-session",
          lastStatus: "running",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const originalImpl = api.invoke.getMockImplementation()!;
    api.invoke.mockImplementation((command: string, args?: unknown) =>
      command === "get_collab_status"
        ? Promise.resolve(structuredClone(runningStatus))
        : originalImpl(command, args),
    );
    const statusCallCount = () =>
      api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_status")
        .length;
    let callsBefore = statusCallCount();
    fireEvent.click(screen.getAllByRole("button", { name: "刷新" })[0]);
    await waitFor(() => expect(statusCallCount()).toBeGreaterThan(callsBefore));
    await waitFor(() =>
      expect(toggleFor(/D:\/other/)).toHaveAttribute("aria-expanded", "true"),
    );
    expect(toggleFor(/D:\/project/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("other-running-session")).toBeInTheDocument();
    expect(screen.queryByText("session-1")).not.toBeInTheDocument();

    // 手动收起正在运行的分组后，刷新也不强制改回展开。
    fireEvent.click(toggleFor(/D:\/other/));
    expect(toggleFor(/D:\/other/)).toHaveAttribute("aria-expanded", "false");
    callsBefore = statusCallCount();
    fireEvent.click(screen.getAllByRole("button", { name: "刷新" })[0]);
    await waitFor(() => expect(statusCallCount()).toBeGreaterThan(callsBefore));
    expect(toggleFor(/D:\/other/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("other-running-session")).not.toBeInTheDocument();
  });

  it("filters fixed sessions by role/model search and shows matching rows", async () => {
    mockApi({
      workerCount: 2,
      workers: [
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          role: "coder",
          model: "model-alpha",
          sessionId: "codex-session",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "explore",
          accessMode: "read-only",
          model: "model-beta",
          sessionId: "explore-session",
        },
      ],
    });
    renderPage();
    const search = await screen.findByLabelText("搜索固定会话");
    // 无运行任务时默认展开首个（唯一）项目分组；搜索命中时筛选自动展开。
    expect(await screen.findByText("codex-session")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "explore" } });
    expect(screen.getByText("explore-session")).toBeInTheDocument();
    expect(screen.queryByText("codex-session")).not.toBeInTheDocument();
    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);

    fireEvent.change(search, { target: { value: "MODEL-ALPHA" } });
    expect(screen.getByText("codex-session")).toBeInTheDocument();
    expect(screen.queryByText("explore-session")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "zzz-no-match" } });
    expect(screen.getByText("没有匹配的固定会话。")).toBeInTheDocument();
  });

  it("filters fixed sessions by main-agent chips without creating agent groups", async () => {
    mockApi({
      workerCount: 2,
      workers: [
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          sessionId: "codex-session",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "explore",
          accessMode: "read-only",
          sessionId: "claude-session",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    expect(await screen.findByText("codex-session")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(screen.getByText("claude-session")).toBeInTheDocument();
    expect(screen.queryByText("codex-session")).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole("button")
        .filter((button) =>
          button.getAttribute("aria-controls")?.startsWith("collab-agent-"),
        ),
    ).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    // 清除筛选后无运行任务，首个项目分组按默认规则展开。
    expect(await screen.findByText("codex-session")).toBeInTheDocument();
    expect(screen.getByText("claude-session")).toBeInTheDocument();
  });

  it("orders project rows by recent activity with running rows first and chips following agent recency", async () => {
    mockApi({
      workerCount: 6,
      workers: [
        // Intentionally scrambled input order.
        {
          ...baseStatus.workers[0],
          mainAgent: "opencode",
          role: "coder",
          sessionId: "opencode-old",
          lastStatus: "done",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          role: "reviewer",
          accessMode: "read-only",
          sessionId: "codex-newer-done",
          lastStatus: "done",
          lastUsedAt: "2026-01-04T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          role: "explore",
          accessMode: "read-only",
          sessionId: "codex-running",
          lastStatus: "running",
          lastUsedAt: "2026-01-02T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          role: "builder",
          sessionId: "codex-mid",
          lastStatus: "done",
          lastUsedAt: "2026-01-03T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "coder",
          sessionId: "claude-newest",
          lastStatus: "done",
          lastUsedAt: "2026-01-05T00:00:00.000Z",
        },
        {
          ...baseStatus.workers[0],
          mainAgent: "claude",
          role: "builder",
          sessionId: "claude-notime",
          lastStatus: "done",
          lastUsedAt: "",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    expect(await screen.findByText("codex-running")).toBeInTheDocument();

    // 没有内层主代理组头；chips 仍按各主代理最近活动排序。
    expect(
      screen
        .getAllByRole("button")
        .filter((button) =>
          button.getAttribute("aria-controls")?.startsWith("collab-agent-"),
        ),
    ).toHaveLength(0);
    const pressedLabels = screen
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed"))
      .map((button) => button.textContent?.trim());
    const chips = pressedLabels.slice(pressedLabels.indexOf("全部"));
    expect(chips).toEqual(["全部", "Claude Code", "Codex", "OpenCode"]);

    // 项目内扁平排序：运行中置顶，其后最近活动倒序，无时间最后。
    const expectedOrder = [
      "codex-running",
      "claude-newest",
      "codex-newer-done",
      "codex-mid",
      "opencode-old",
      "claude-notime",
    ];
    const rowOrder = expectedOrder.map((sessionId) =>
      screen.getByText(sessionId),
    );
    for (let index = 0; index < rowOrder.length - 1; index += 1) {
      expect(
        rowOrder[index].compareDocumentPosition(rowOrder[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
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
    await selectCategory("固定会话");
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
    await selectCategory("角色定义");
    expect(
      await screen.findByRole("heading", { name: "角色定义" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/权限由桥接器强制执行/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByRole("button", { name: "添加角色" })).toBeEnabled();

    // 角色定义不再折叠：无展开/收起按钮，内容始终可见。
    expect(
      screen.queryByRole("button", { name: "展开角色定义" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "收起角色定义" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("You are the coder worker.")).toBeInTheDocument();
    expect(
      screen.getByText("You are the coder-frontend worker."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("You are the coder-backend worker."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("You are the coder-docs worker."),
    ).toBeInTheDocument();
    expect(screen.getByText("You are the explore worker.")).toBeInTheDocument();
    expect(
      screen.getByText("Implement frontend React/TypeScript changes."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Implement Rust/Tauri backend changes."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Update documentation and release materials."),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("独占（可写/执行）").length,
    ).toBeGreaterThanOrEqual(4);
    expect(screen.getAllByText("只读（并行）").length).toBeGreaterThanOrEqual(
      1,
    );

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
    expect(
      screen.getByRole("combobox", { name: "备用模型思考档位" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "openai",
        model: "gpt-5.4",
        thinking: "max",
        fallbackProvider: "",
        fallbackModel: "",
        fallbackThinking: "",
        fallbackAfterConsecutiveFailures: 5,
      }),
    );
  });

  it("filters primary model options by typed keywords and selects a filtered model", async () => {
    renderPage();
    const modelSelect = await screen.findByRole("combobox", { name: "模型" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent(
        "com / deepseek/deepseek-v4.1-flash",
      ),
    );
    fireEvent.click(modelSelect);
    const search = await screen.findByPlaceholderText("搜索模型…");

    fireEvent.change(search, { target: { value: "OPENAI gpt" } });
    expect(
      screen.getByRole("option", { name: "openai / gpt-5.4" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", {
        name: "anthropic / claude-sonnet",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", {
        name: "com / deepseek/deepseek-v4.1-flash",
      }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "claude" } });
    expect(
      screen.getByRole("option", { name: "anthropic / claude-sonnet" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "openai / gpt-5.4" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "openai gpt-5.4" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent("openai / gpt-5.4"),
    );
    expect(screen.queryByPlaceholderText("搜索模型…")).not.toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "思考档位" }),
    ).toHaveTextContent("high");

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "openai",
        model: "gpt-5.4",
        thinking: "high",
        fallbackProvider: "",
        fallbackModel: "",
        fallbackThinking: "",
        fallbackAfterConsecutiveFailures: 5,
      }),
    );
  });

  it("shows no matching models, closes on Escape, and resets search on reopen", async () => {
    renderPage();
    const modelSelect = await screen.findByRole("combobox", { name: "模型" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent(
        "com / deepseek/deepseek-v4.1-flash",
      ),
    );
    fireEvent.click(modelSelect);
    const search = await screen.findByPlaceholderText("搜索模型…");
    fireEvent.change(search, { target: { value: "not-a-model" } });
    expect(screen.getByText("没有匹配的模型")).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(modelSelect).toHaveTextContent("com / deepseek/deepseek-v4.1-flash");

    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByPlaceholderText("搜索模型…"),
      ).not.toBeInTheDocument(),
    );
    expect(modelSelect).toHaveTextContent("com / deepseek/deepseek-v4.1-flash");

    await act(() => new Promise((resolve) => window.setTimeout(resolve, 220)));
    fireEvent.click(modelSelect);
    const reopenedSearch = await screen.findByPlaceholderText("搜索模型…");
    expect(reopenedSearch).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("filters fallback model options and saves the selected fallback", async () => {
    renderPage();
    const fallbackSelect = await screen.findByRole("combobox", {
      name: "备用模型",
    });
    expect(fallbackSelect).toHaveTextContent("不使用备用模型");
    fireEvent.click(fallbackSelect);
    const search = await screen.findByPlaceholderText("搜索模型…");

    fireEvent.change(search, { target: { value: "ANTHROPIC" } });
    expect(
      screen.getByRole("option", { name: "anthropic / claude-sonnet" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "openai / gpt-5.4" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "不使用备用模型" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "nothing" } });
    expect(screen.getByText("没有匹配的模型")).toBeInTheDocument();
    expect(fallbackSelect).toHaveTextContent("不使用备用模型");

    fireEvent.change(search, { target: { value: "anthropic" } });
    fireEvent.click(
      screen.getByRole("option", { name: "anthropic / claude-sonnet" }),
    );
    expect(fallbackSelect).toHaveTextContent("anthropic / claude-sonnet");
    expect(
      screen.getByRole("combobox", { name: "备用模型思考档位" }),
    ).not.toBeDisabled();

    await act(() => new Promise((resolve) => window.setTimeout(resolve, 220)));
    fireEvent.click(fallbackSelect);
    const reopenedSearch = await screen.findByPlaceholderText("搜索模型…");
    expect(reopenedSearch).toHaveValue("");
    expect(
      screen.getByRole("option", { name: "openai / gpt-5.4" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "不使用备用模型" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(reopenedSearch, { key: "Escape" });

    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        fallbackProvider: "anthropic",
        fallbackModel: "claude-sonnet",
        fallbackThinking: "high",
        fallbackAfterConsecutiveFailures: 5,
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
        fallbackProvider: "",
        fallbackModel: "",
        fallbackThinking: "",
        fallbackAfterConsecutiveFailures: 5,
      }),
    );
  });

  it("lets the user choose a fallback model and threshold and saves them with the config", async () => {
    renderPage();
    const fallbackSelect = await screen.findByRole("combobox", {
      name: "备用模型",
    });
    expect(fallbackSelect).toHaveTextContent("不使用备用模型");
    fireEvent.click(fallbackSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "anthropic / claude-sonnet" }),
    );
    const threshold = screen.getByRole("spinbutton", {
      name: "连续失败切换阈值",
    });
    expect(threshold).toHaveValue(5);
    fireEvent.change(threshold, { target: { value: "3" } });
    const fallbackThinkingSelect = screen.getByRole("combobox", {
      name: "备用模型思考档位",
    });
    expect(fallbackThinkingSelect).toHaveTextContent("high");
    fireEvent.click(fallbackThinkingSelect);
    fireEvent.click(await screen.findByRole("option", { name: "medium" }));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("save_collab_config", {
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        fallbackProvider: "anthropic",
        fallbackModel: "claude-sonnet",
        fallbackThinking: "medium",
        fallbackAfterConsecutiveFailures: 3,
      }),
    );
  });

  it("places both thinking selectors in one row before the fallback threshold", async () => {
    renderPage();
    const modelSelect = await screen.findByRole("combobox", { name: "模型" });
    await waitFor(() =>
      expect(modelSelect).toHaveTextContent(
        "com / deepseek/deepseek-v4.1-flash",
      ),
    );
    const primaryThinking = screen.getByRole("combobox", {
      name: "思考档位",
    });
    const fallbackThinking = screen.getByRole("combobox", {
      name: "备用模型思考档位",
    });
    const threshold = screen.getByRole("spinbutton", {
      name: "连续失败切换阈值",
    });

    const thinkingRow = primaryThinking.parentElement?.parentElement;
    expect(thinkingRow).not.toBeNull();
    expect(thinkingRow).toBe(fallbackThinking.parentElement?.parentElement);
    expect(thinkingRow).toHaveClass("grid", "md:grid-cols-2", "md:col-span-2");
    expect(thinkingRow).not.toContainElement(threshold);
    expect(
      thinkingRow!.compareDocumentPosition(threshold) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const thresholdRow = threshold.closest(".md\\:col-span-2");
    expect(thresholdRow).not.toBeNull();
    expect(thresholdRow).not.toBe(thinkingRow);
    expect(
      thinkingRow!.compareDocumentPosition(thresholdRow!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("桥接器路径")).toBeInTheDocument();
    expect(screen.getByText("状态目录")).toBeInTheDocument();
  });

  it("warns and ignores a fallback model identical to the primary model", async () => {
    renderPage();
    const fallbackSelect = await screen.findByRole("combobox", {
      name: "备用模型",
    });
    fireEvent.click(fallbackSelect);
    fireEvent.click(
      await screen.findByRole("option", {
        name: "com / deepseek/deepseek-v4.1-flash",
      }),
    );
    expect(
      await screen.findByText("备用模型与主模型相同，将忽略备用模型"),
    ).toBeInTheDocument();
  });

  it("groups active queue tasks by project without mode controls or failed counts", async () => {
    renderPage();
    await selectCategory("队列任务");
    expect(
      await screen.findByRole("heading", { name: "队列任务" }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/待处理 2 · 运行中 1/)).toBeInTheDocument();
    expect(screen.queryByText("失败 1")).not.toBeInTheDocument();
    expect(
      screen.queryAllByText(/失败 \d/).filter((el) => !el.closest(".sr-only")),
    ).toHaveLength(0);
    expect(
      screen.queryAllByText(/已取消/).filter((el) => !el.closest(".sr-only")),
    ).toHaveLength(0);
    expect(screen.queryByText(/job-done/)).not.toBeInTheDocument();
    expect(screen.queryByText(/job-failed/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "重试任务 q-failed" }),
    ).not.toBeInTheDocument();
    // 不再有项目下拉与模式切换控件（固定为队列协作）。
    expect(
      screen.queryByRole("combobox", { name: "项目" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("项目模式")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "单 coder" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "队列协作" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "主多子协作" }),
    ).not.toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_queue", {
      project: "D:/project",
    });
    expect(
      screen.getByText("Dependency failed or cancelled: q-failed"),
    ).toBeInTheDocument();
    expect(screen.getByText(/job job-runn…/)).toBeInTheDocument();
    expect(screen.getByText(/优先级 5/)).toBeInTheDocument();
    expect(screen.getByText(/尝试 1 次/)).toBeInTheDocument();
    expect(screen.getByText("TASK_OK queue-running-brief")).toBeInTheDocument();

    // 项目组头可折叠：收起后行隐藏，再展开恢复。
    const toggle = screen.getByRole("button", { name: /D:\/project/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByText("TASK_OK queue-running-brief"),
    ).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(
      await screen.findByText("TASK_OK queue-running-brief"),
    ).toBeInTheDocument();
  });

  it("shows multiple projects as collapsible queue groups with running projects expanded first", async () => {
    mockApi(
      {
        workers: [
          baseStatus.workers[0],
          {
            ...baseStatus.workers[0],
            project: "D:/other",
            role: "builder",
            sessionId: "other-session",
            lastStatus: "done",
          },
        ],
      },
      {
        queues: {
          "D:/project": defaultQueue(),
          "D:/other": {
            project: "D:/other",
            mode: "queue",
            entries: [
              {
                id: "q-other-pending",
                brief: "TASK_OK other-pending-brief",
                role: "builder",
                status: "pending",
                priority: 0,
                attempts: 0,
                blocked: false,
                blockedReason: "",
                cancelRequested: false,
                jobId: "",
                createdAt: "2026-01-01T00:05:00.000Z",
              },
              {
                id: "q-other-failed",
                brief: "TASK_FAIL other-failed-brief",
                role: "builder",
                status: "failed",
                priority: 0,
                attempts: 1,
                blocked: false,
                blockedReason: "",
                cancelRequested: false,
                jobId: "job-other-failed",
                createdAt: "2026-01-01T00:06:00.000Z",
              },
            ],
            counts: {
              pending: 1,
              running: 0,
              done: 0,
              failed: 1,
              cancelled: 0,
            },
          },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");

    // 运行中的项目组默认展开并显示其活跃行。
    expect(
      await screen.findByText("TASK_OK queue-running-brief"),
    ).toBeInTheDocument();
    const projectToggle = screen.getByRole("button", { name: /D:\/project/ });
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");

    // 待处理项目组存在但默认收起，展开后才显示其行；失败行不显示。
    const otherToggle = screen.getByRole("button", { name: /D:\/other/ });
    expect(otherToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByText("TASK_OK other-pending-brief"),
    ).not.toBeInTheDocument();
    fireEvent.click(otherToggle);
    expect(
      await screen.findByText("TASK_OK other-pending-brief"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/other-failed-brief/)).not.toBeInTheDocument();
    expect(screen.queryByText("失败 1")).not.toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_queue", {
      project: "D:/other",
    });
  });

  it("keeps queue project groups collapsed when only pending rows exist", async () => {
    mockApi(
      {
        workers: [
          baseStatus.workers[0],
          {
            ...baseStatus.workers[0],
            project: "D:/other",
            role: "builder",
            sessionId: "other-session",
            lastStatus: "done",
          },
        ],
      },
      {
        queues: {
          "D:/project": {
            project: "D:/project",
            mode: "queue",
            entries: [
              {
                id: "q-pending-only",
                brief: "TASK_OK pending-only-brief",
                role: "coder",
                status: "pending",
                priority: 0,
                attempts: 0,
                blocked: false,
                blockedReason: "",
                cancelRequested: false,
                jobId: "",
                createdAt: "2026-01-01T00:05:00.000Z",
              },
            ],
            counts: {
              pending: 1,
              running: 0,
              done: 0,
              failed: 0,
              cancelled: 0,
            },
          },
          "D:/other": {
            project: "D:/other",
            mode: "queue",
            entries: [
              {
                id: "q-other-pending",
                brief: "TASK_OK other-pending-brief",
                role: "builder",
                status: "pending",
                priority: 0,
                attempts: 0,
                blocked: false,
                blockedReason: "",
                cancelRequested: false,
                jobId: "",
                createdAt: "2026-01-01T00:05:00.000Z",
              },
            ],
            counts: {
              pending: 1,
              running: 0,
              done: 0,
              failed: 0,
              cancelled: 0,
            },
          },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");
    const projectToggle = await screen.findByRole("button", {
      name: /D:\/project/,
    });
    const otherToggle = screen.getByRole("button", { name: /D:\/other/ });
    expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    expect(otherToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByText("TASK_OK pending-only-brief"),
    ).not.toBeInTheDocument();

    // 手动展开仍有效。
    fireEvent.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      await screen.findByText("TASK_OK pending-only-brief"),
    ).toBeInTheDocument();
  });

  it("expands every queue project that has running tasks by default", async () => {
    mockApi(
      {
        workers: [
          baseStatus.workers[0],
          {
            ...baseStatus.workers[0],
            project: "D:/other",
            role: "builder",
            sessionId: "other-session",
            lastStatus: "done",
          },
        ],
      },
      {
        queues: {
          "D:/project": defaultQueue(),
          "D:/other": {
            project: "D:/other",
            mode: "queue",
            entries: [
              {
                id: "q-other-running",
                brief: "TASK_OK other-running-brief",
                role: "builder",
                status: "running",
                priority: 0,
                attempts: 1,
                blocked: false,
                blockedReason: "",
                cancelRequested: false,
                jobId: "job-other-running",
                createdAt: "2026-01-01T00:05:00.000Z",
              },
            ],
            counts: {
              pending: 0,
              running: 1,
              done: 0,
              failed: 0,
              cancelled: 0,
            },
          },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");
    const projectToggle = await screen.findByRole("button", {
      name: /D:\/project/,
    });
    const otherToggle = screen.getByRole("button", { name: /D:\/other/ });
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    expect(otherToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      await screen.findByText("TASK_OK queue-running-brief"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("TASK_OK other-running-brief"),
    ).toBeInTheDocument();
  });

  it("cancels pending and running queue tasks and hides finished entries", async () => {
    renderPage();
    await selectCategory("队列任务");
    await screen.findByText(/待处理 2 · 运行中 1/);
    expect(screen.queryByText("失败 1")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "重试任务 q-failed" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消任务 q-pending" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("cancel_collab_queue_task", {
        project: "D:/project",
        id: "q-pending",
      }),
    );
    expect(await screen.findByText(/待处理 1 · 运行中 1/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "取消任务 q-pending" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryAllByText(/已取消/).filter((el) => !el.closest(".sr-only")),
    ).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "取消任务 q-running" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("cancel_collab_queue_task", {
        project: "D:/project",
        id: "q-running",
      }),
    );
    expect(await screen.findByText("已请求取消")).toBeInTheDocument();
    expect(
      screen.getAllByText(
        "取消运行中的任务会先标记请求，再终止对应 worker 进程树。",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("shows the queue empty state when only finished tasks exist", async () => {
    const seed = defaultQueue();
    mockApi(
      {},
      {
        queue: {
          project: "D:/project",
          mode: "queue",
          entries: [
            seed.entries[2],
            seed.entries[3],
            {
              ...seed.entries[0],
              id: "q-cancelled",
              status: "cancelled",
              priority: 0,
              jobId: "",
            },
          ],
          counts: { pending: 0, running: 0, done: 1, failed: 1, cancelled: 1 },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");
    expect(await screen.findByText("暂无活跃队列任务。")).toBeInTheDocument();
    expect(screen.queryByText(/待处理 \d/)).not.toBeInTheDocument();
    expect(
      screen.queryAllByText(/已取消/).filter((el) => !el.closest(".sr-only")),
    ).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "重试任务 q-failed" }),
    ).not.toBeInTheDocument();
  });

  it("tells the user a direct worker is still running when the queue is empty", async () => {
    mockApi(
      {
        workers: [
          {
            ...baseStatus.workers[0],
            lastStatus: "running",
            lastJobId: "job-direct-9",
          },
        ],
      },
      {
        queue: {
          project: "D:/project",
          mode: "queue",
          entries: [],
          counts: { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "队列为空；该项目的固定会话仍在运行旧任务（coder / job-direct-9）。完成后会自动派发队列任务并唤醒主代理。",
    );
    expect(screen.queryByText("暂无活跃队列任务。")).not.toBeInTheDocument();
  });

  it("keeps the plain empty state when the project's workers are finished", async () => {
    mockApi(
      {
        workers: [{ ...baseStatus.workers[0], lastStatus: "done" }],
      },
      {
        queue: {
          project: "D:/project",
          mode: "queue",
          entries: [],
          counts: { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 },
        },
      },
    );
    renderPage();
    await selectCategory("队列任务");
    expect(await screen.findByText("暂无活跃队列任务。")).toBeInTheDocument();
    expect(screen.queryByText(/仍在运行旧任务/)).not.toBeInTheDocument();
  });

  it("polls the queue only while the queue category is active", async () => {
    vi.useFakeTimers();
    try {
      mockApi(
        {},
        {
          queue: {
            project: "D:/project",
            mode: "queue",
            entries: [],
            counts: {
              pending: 0,
              running: 0,
              done: 0,
              failed: 0,
              cancelled: 0,
            },
          },
        },
      );
      renderPage();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const queueCalls = () =>
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_queue")
          .length;
      // 其他分类（概览）不查询也不轮询。
      const beforeQueueTab = queueCalls();
      expect(beforeQueueTab).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(queueCalls()).toBe(beforeQueueTab);

      fireEvent.click(screen.getByRole("tab", { name: "队列任务" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const beforePoll = queueCalls();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3200);
      });
      expect(queueCalls()).toBeGreaterThan(beforePoll);

      fireEvent.click(screen.getByRole("tab", { name: "固定会话" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const afterSwitch = queueCalls();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(queueCalls()).toBe(afterSwitch);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads Goals only when the Goal tab is active and renders goal details read-only", async () => {
    mockApi(
      {},
      {
        goals: {
          projects: [
            {
              project: "D:/project",
              goals: [
                {
                  goalId: "g1",
                  title: "Goal One",
                  status: "running",
                  deadline: null,
                  deadlineMode: "all-terminal",
                  specHash: "hash-1",
                  taskCount: 1,
                  taskCounts: { pending: 0, running: 1, done: 0 },
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-02T00:00:00.000Z",
                },
              ],
            },
          ],
          warnings: ["warn-file"],
        },
        goalDetails: {
          "D:/project:g1": {
            goalId: "g1",
            title: "Goal One",
            status: "running",
            objective: "Ship the Goal tab",
            deadlineMode: "all-terminal",
            stopPolicy: {
              pendingAtDeadline: "skip",
              waitForRunning: true,
              shutdown: false,
            },
            decisionPolicy: { onDecisionRequired: "skip-and-record" },
            tasks: [
              {
                taskId: "t1",
                title: "Task One",
                role: "coder",
                tier: "T2",
                status: "needs_decision",
                phase: "reviewing",
                round: 1,
                reworkCount: 0,
                maxReworkRounds: 1,
                lastVerdict: "FAIL",
                verification: {
                  status: "done",
                  verdict: "PASS",
                  round: 1,
                  reason: "verified",
                },
                review: {
                  status: "done",
                  verdict: "FAIL",
                  round: 1,
                  isolated: true,
                  reason: "review issue",
                },
                decision: { required: true, reason: "pick option" },
              },
            ],
          },
        },
      },
    );
    renderPage();
    expect(
      await screen.findByRole("tab", { name: "Goal" }),
    ).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith("get_collab_goals");

    await selectCategory("Goal");
    expect(await screen.findByText("Goal One")).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_goals");
    expect(api.invoke).toHaveBeenCalledWith("get_collab_goal", {
      project: "D:/project",
      goalId: "g1",
    });
    expect(await screen.findByText("Ship the Goal tab")).toBeInTheDocument();
    expect(screen.getByText("warn-file")).toBeInTheDocument();
    expect(screen.getByText("Task One")).toBeInTheDocument();
    expect(screen.getByText("pick option")).toBeInTheDocument();
    expect(screen.getByText(/Goal is still in progress/)).toBeInTheDocument();

    const goalCommands = api.invoke.mock.calls
      .map(([command]) => String(command))
      .filter((command) => command.includes("goal"));
    expect(new Set(goalCommands)).toEqual(
      new Set(["get_collab_goals", "get_collab_goal"]),
    );
    expect(
      screen.queryByRole("button", { name: /start|advance|decision/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the no-project queue state without requesting the queue", async () => {
    mockApi({ workers: [] });
    renderPage();
    expect(await screen.findByText("暂无活跃队列任务。")).toBeInTheDocument();
    expect(api.invoke).not.toHaveBeenCalledWith(
      "get_collab_queue",
      expect.anything(),
    );
  });

  it("shows hover help beside the page title", async () => {
    renderPage();
    const titleHelp = await screen.findByRole("button", {
      name: "协作代理说明",
    });
    expect(
      screen.getByRole("heading", { name: "协作代理" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/固定 Pi 子代理协作/)).toHaveLength(1);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(titleHelp);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /固定 Pi 子代理协作/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows hover help beside section titles", async () => {
    renderPage();
    // 概览页签：Pi / 桥接器 / 主代理接入问号。
    expect(
      await screen.findByRole("button", { name: "Pi 编码代理配置" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "桥接器状态" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "主代理接入说明" }),
    ).toBeInTheDocument();

    await selectCategory("队列任务");
    const queueHelp = await screen.findByRole("button", {
      name: "队列说明",
    });
    expect(
      screen.queryByRole("button", { name: "项目模式说明" }),
    ).not.toBeInTheDocument();

    // Before hovering, only HelpTip's sr-only copy is present; no card.
    expect(
      screen.getAllByText(/已完成、失败和已取消的条目不在页面显示/),
    ).toHaveLength(1);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(queueHelp);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /只显示待处理和运行中的任务/,
      );
      expect(
        screen.getAllByText(/已完成、失败和已取消的条目不在页面显示/),
      ).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }

    await selectCategory("固定会话");
    expect(
      screen.getByRole("button", { name: "固定会话说明" }),
    ).toBeInTheDocument();
    await selectCategory("角色定义");
    expect(
      screen.getByRole("button", { name: "角色定义说明" }),
    ).toBeInTheDocument();
  });

  it("shows config and role definitions always expanded without collapse buttons", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "协作配置" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /保存配置/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "收起协作配置" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "展开协作配置" }),
    ).not.toBeInTheDocument();

    await selectCategory("角色定义");
    expect(screen.getByText("You are the coder worker.")).toBeVisible();
    expect(screen.getByRole("button", { name: "添加角色" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "收起角色定义" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "展开角色定义" }),
    ).not.toBeInTheDocument();
  });

  it("merges Pi config and main-agent access into one always-expanded card", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "协作配置" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "收起协作配置" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "展开协作配置" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Pi 编码代理" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "主代理接入" })).toBeVisible();
    expect(screen.getByRole("button", { name: /保存配置/ })).toBeVisible();
  });

  it("shows fixed sessions flat under the project group and collapses the project", async () => {
    renderPage();
    await selectCategory("固定会话");
    const projectToggle = await screen.findByRole("button", {
      name: /D:\/project/,
    });
    // 无运行任务时默认展开排序后的首个项目分组。
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    // 不再有内层主代理组头：只剩筛选 chip 这一个 Codex 按钮；
    // 行内以文本标签标明主代理。
    expect(screen.getAllByRole("button", { name: "Codex" })).toHaveLength(1);
    expect(screen.getAllByText("Codex").length).toBeGreaterThan(0);
    expect(await screen.findByText("session-1")).toBeInTheDocument();

    fireEvent.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("session-1")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /D:\/project/ }),
    ).toBeInTheDocument();

    fireEvent.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("session-1")).toBeInTheDocument();
  });

  it("expands every project with running workers by default and keeps idle projects collapsed", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/project",
          sessionId: "session-running-a",
          lastStatus: "running",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/other",
          role: "builder",
          sessionId: "session-queued-b",
          lastStatus: "queued",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/third",
          role: "reviewer",
          sessionId: "session-done-c",
          lastStatus: "done",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");

    const toggleFor = (pattern: RegExp) =>
      screen.getByRole("button", { name: pattern });
    expect(
      await screen.findByRole("button", { name: /D:\/project/ }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(toggleFor(/D:\/other/)).toHaveAttribute("aria-expanded", "true");
    expect(toggleFor(/D:\/third/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("session-running-a")).toBeInTheDocument();
    expect(screen.getByText("session-queued-b")).toBeInTheDocument();
    expect(screen.queryByText("session-done-c")).not.toBeInTheDocument();

    // 手动展开空闲项目、收起运行项目仍有效。
    fireEvent.click(toggleFor(/D:\/third/));
    expect(screen.getByText("session-done-c")).toBeInTheDocument();
    fireEvent.click(toggleFor(/D:\/project/));
    expect(screen.queryByText("session-running-a")).not.toBeInTheDocument();
    expect(screen.getByText("session-queued-b")).toBeInTheDocument();
  });

  it("labels a built-in read-only role as read-only even when old state says exclusive", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          role: "explore",
          accessMode: "exclusive",
          sessionId: "explore-session",
          lastStatus: "done",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    expect(await screen.findByText("explore-session")).toBeInTheDocument();
    expect(screen.getByText("只读研究")).toBeInTheDocument();
    expect(screen.queryByText("独占可写/执行")).not.toBeInTheDocument();
  });

  it("aligns copy, launch and summary in fixed grid columns before the summary text", async () => {
    mockApi({
      workerCount: 3,
      workers: [
        baseStatus.workers[0],
        {
          ...baseStatus.workers[0],
          role: "explore",
          accessMode: "read-only",
          sessionId: "session-2",
          lastStatus: "done",
        },
        {
          ...baseStatus.workers[0],
          role: "builder",
          accessMode: "read-only",
          sessionId: "session-3",
          lastStatus: "done",
        },
      ],
    });
    renderPage({ onOpenSession: vi.fn() });
    await selectCategory("固定会话");

    const summary = await screen.findByText(/3 个会话/);
    const actions = summary.parentElement!;
    const home = within(actions).getByRole("button", {
      name: "打开 project 的主页",
    });
    const launch = within(actions).getByRole("button", {
      name: "一键启动主代理会话",
    });
    const copy = within(actions).getByRole("button", {
      name: "复制主代理恢复命令",
    });
    // 整行占满、右侧操作区固定列贴右：打开主页/复制/启动/摘要在各项目行对齐。
    expect(actions).toHaveClass("grid");
    expect(actions).toHaveClass("shrink-0", "ms-auto");
    expect(actions).toHaveClass("grid-cols-[2rem_2rem_2rem_9.5rem]");
    expect(Array.from(actions.children)).toEqual([home, copy, launch, summary]);
    expect(home).toHaveClass("w-8", "px-0");
    expect(home).toHaveTextContent("");
    expect(home.querySelector("svg")).toBeInTheDocument();
    expect(copy).toHaveClass("w-8");
    expect(launch).toHaveClass("w-8");
    expect(summary).toHaveClass("w-full", "truncate", "text-end");
    const row = actions.parentElement!;
    expect(row).toHaveClass("flex", "h-9", "w-full", "justify-between");
    expect(row.querySelector("h3")).toHaveClass("min-w-0", "flex-1");
    expect(
      launch.compareDocumentPosition(summary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      copy.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "一键启动主代理会话" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "复制主代理恢复命令" }),
    ).toHaveLength(1);

    const rows = screen.getAllByRole("link", {
      name: /打开 .* 的固定会话/,
    });
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(
        within(row).queryByRole("button", { name: "一键启动主代理会话" }),
      ).not.toBeInTheDocument();
      expect(
        within(row).queryByRole("button", { name: "复制主代理恢复命令" }),
      ).not.toBeInTheDocument();
    }
  });

  it("keeps the same fixed action columns across project groups with different name widths", async () => {
    mockApi({
      workerCount: 2,
      workers: [
        {
          ...baseStatus.workers[0],
          project: "D:/aiswitch-plus",
          sessionId: "session-short",
        },
        {
          ...baseStatus.workers[0],
          project: "D:/downloads/a-very-long-project-name",
          role: "explore",
          accessMode: "read-only",
          sessionId: "session-long",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    const summaries = await screen.findAllByText(/1 个会话/);
    expect(summaries).toHaveLength(2);
    const grids = summaries.map((summary) => summary.parentElement!);
    for (const grid of grids) {
      expect(grid).toHaveClass("grid", "ms-auto");
      expect(grid).toHaveClass("grid-cols-[2rem_2rem_2rem_9.5rem]");
      const home = within(grid).getByRole("button", {
        name: /打开 .* 的主页/,
      });
      const copy = within(grid).getByRole("button", {
        name: "复制主代理恢复命令",
      });
      const launch = within(grid).getByRole("button", {
        name: "一键启动主代理会话",
      });
      const summary = grid.children[3];
      expect(Array.from(grid.children)).toEqual([home, copy, launch, summary]);
      expect(home).toHaveClass("w-8");
      expect(copy).toHaveClass("w-8");
      expect(launch).toHaveClass("w-8");
      expect(summary).toHaveClass("text-end", "truncate");
      expect(grid.parentElement).toHaveClass("w-full", "justify-between");
    }
    expect(new Set(grids.map((grid) => grid.className)).size).toBe(1);
  });

  it("copies the main agent resume command from a fixed session row instead of the worker session", async () => {
    clipboard.copyText.mockClear();
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
    try {
      renderPage();
      await selectCategory("固定会话");
      const copy = await screen.findByRole("button", {
        name: "复制主代理恢复命令",
      });
      expect(copy).toBeEnabled();
      fireEvent.click(copy);
      await waitFor(() =>
        expect(clipboard.copyText).toHaveBeenCalledWith(
          "Set-Location -LiteralPath 'D:/project'; codex resume codex-main-session-1",
        ),
      );
      expect(clipboard.copyText).not.toHaveBeenCalledWith(
        expect.stringContaining("session-1;"),
      );
      expect(
        screen.queryByText(
          /Set-Location -LiteralPath 'D:\/project'; codex resume session-1$/,
        ),
      ).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("launches the main agent session through the same terminal command as session history", async () => {
    const original = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      get: () => "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
    try {
      mockApi({
        workers: [
          {
            ...baseStatus.workers[0],
            mainAgent: "opencode",
            mainSessionId: "ses_abc123",
            sessionId: "worker-session-1",
          },
        ],
      });
      renderPage();
      await selectCategory("固定会话");
      const launch = await screen.findByRole("button", {
        name: "一键启动主代理会话",
      });
      expect(launch).toBeEnabled();
      fireEvent.click(launch);
      await waitFor(() =>
        expect(api.invoke).toHaveBeenCalledWith("launch_session_terminal", {
          command: "opencode -s ses_abc123",
          cwd: "D:/project",
        }),
      );
      expect(api.invoke).not.toHaveBeenCalledWith(
        "launch_session_terminal",
        expect.objectContaining({
          command: expect.stringContaining("worker-session-1"),
        }),
      );
    } finally {
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("disables main-agent session actions when mainSessionId is missing", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          mainAgent: "codex",
          mainSessionId: "",
        },
      ],
    });
    renderPage();
    await selectCategory("固定会话");
    const copy = await screen.findByRole("button", {
      name: "复制主代理恢复命令",
    });
    const launch = screen.getByRole("button", { name: "一键启动主代理会话" });
    const home = screen.getByRole("button", { name: "打开 project 的主页" });
    expect(copy).toBeDisabled();
    expect(launch).toBeDisabled();
    expect(home).toBeDisabled();
    expect(home).toHaveAttribute(
      "title",
      "缺少主代理会话 ID，无法恢复主代理会话",
    );
    expect(copy).toHaveAttribute(
      "title",
      "缺少主代理会话 ID，无法恢复主代理会话",
    );
    expect(launch).toHaveAttribute(
      "title",
      "缺少主代理会话 ID，无法恢复主代理会话",
    );
  });

  it("opens the main-agent conversation from the title bar and home button, while worker rows open their own fixed session", async () => {
    const onOpenSession = vi.fn();
    renderPage({ onOpenSession });
    await selectCategory("固定会话");
    const toggle = await screen.findByRole("button", {
      name: /D:\/project/,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const projectTitle = screen.getByRole("button", {
      name: "打开 project 的主代理对话",
    });
    fireEvent.click(projectTitle);
    expect(onOpenSession).toHaveBeenLastCalledWith({
      project: "D:/project",
      sessionId: "codex-main-session-1",
      appId: "codex",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    const home = screen.getByRole("button", {
      name: "打开 project 的主页",
    });
    expect(home).toBeEnabled();
    fireEvent.click(home);
    expect(onOpenSession).toHaveBeenCalledTimes(2);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    // 折叠箭头只切换展开，不触发打开会话。
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(onOpenSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("session-1")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(onOpenSession).toHaveBeenCalledTimes(2);

    expect(
      screen.queryByRole("button", { name: "查看会话历史" }),
    ).not.toBeInTheDocument();
    const row = await screen.findByRole("link", {
      name: "打开 coder 的固定会话",
    });
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveClass("cursor-pointer");
    fireEvent.click(row);
    expect(onOpenSession).toHaveBeenLastCalledWith({
      project: "D:/project",
      sessionId: "session-1",
      appId: "pi",
    });
    expect(onOpenSession).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(row, { key: "Enter" });
    expect(onOpenSession).toHaveBeenCalledTimes(4);
    fireEvent.keyDown(row, { key: " " });
    expect(onOpenSession).toHaveBeenCalledTimes(5);
    expect(onOpenSession).toHaveBeenLastCalledWith({
      project: "D:/project",
      sessionId: "session-1",
      appId: "pi",
    });
  });

  it("opens each worker row with its own session even when the main agent session is missing", async () => {
    mockApi({
      workers: [
        {
          ...baseStatus.workers[0],
          mainSessionId: "",
          sessionId: "worker-session-coder",
        },
        {
          ...baseStatus.workers[0],
          role: "explore",
          accessMode: "read-only",
          mainSessionId: "",
          sessionId: "worker-session-explore",
        },
      ],
    });
    const onOpenSession = vi.fn();
    renderPage({ onOpenSession });
    await selectCategory("固定会话");

    const home = screen.getByRole("button", {
      name: "打开 project 的主页",
    });
    expect(home).toBeDisabled();

    const coderRow = screen.getByRole("link", {
      name: "打开 coder 的固定会话",
    });
    const exploreRow = screen.getByRole("link", {
      name: "打开 explore 的固定会话",
    });
    fireEvent.click(coderRow);
    expect(onOpenSession).toHaveBeenLastCalledWith({
      project: "D:/project",
      sessionId: "worker-session-coder",
      appId: "pi",
    });
    fireEvent.click(exploreRow);
    expect(onOpenSession).toHaveBeenLastCalledWith({
      project: "D:/project",
      sessionId: "worker-session-explore",
      appId: "pi",
    });
    expect(onOpenSession).toHaveBeenCalledTimes(2);
  });

  it("does not open session history when clicking inline actions and keeps launch/copy working", async () => {
    const onOpenSession = vi.fn();
    clipboard.copyText.mockClear();
    renderPage({ onOpenSession });
    await selectCategory("固定会话");
    const row = await screen.findByRole("link", {
      name: "打开 coder 的固定会话",
    });

    fireEvent.click(screen.getByRole("button", { name: "复制主代理恢复命令" }));
    await waitFor(() =>
      expect(clipboard.copyText).toHaveBeenCalledWith(
        expect.stringContaining("codex resume codex-main-session-1"),
      ),
    );
    expect(onOpenSession).not.toHaveBeenCalled();
    expect(row).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "一键启动主代理会话" }));
    await waitFor(() =>
      expect(clipboard.copyText).toHaveBeenCalledWith(
        expect.stringContaining("codex resume codex-main-session-1"),
      ),
    );
    expect(onOpenSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "更换固定会话" }));
    await waitFor(() =>
      expect(api.invoke).toHaveBeenCalledWith("reset_collab_worker", {
        project: "D:/project",
        role: "coder",
      }),
    );
    expect(onOpenSession).not.toHaveBeenCalled();
  });
});
