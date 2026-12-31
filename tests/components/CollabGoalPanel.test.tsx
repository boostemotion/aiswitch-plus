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
import { CollabGoalPanel } from "@/components/collab/CollabGoalPanel";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));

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

function renderPanel(active = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = (nextActive: boolean) => (
    <QueryClientProvider client={client}>
      <CollabGoalPanel active={nextActive} />
    </QueryClientProvider>
  );
  const result = render(ui(active));
  return {
    ...result,
    client,
    rerenderActive: (nextActive: boolean) => result.rerender(ui(nextActive)),
  };
}

const summary = (overrides: Record<string, unknown> = {}) => ({
  goalId: "g1",
  title: "Goal One",
  status: "running",
  deadline: null,
  deadlineMode: "all-terminal",
  specHash: "hash",
  taskCount: 1,
  taskCounts: { pending: 0, running: 1, done: 0 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  ...overrides,
});

const goalCalls = () =>
  api.invoke.mock.calls
    .map(([command]) => String(command))
    .filter((command) => command.includes("goal"));

describe("CollabGoalPanel", () => {
  beforeEach(() => {
    api.invoke.mockReset();
  });

  it("shows warnings and the read-only empty state", async () => {
    api.invoke.mockResolvedValue({
      projects: [],
      warnings: ["broken.json: invalid goal state"],
    });
    renderPanel(true);

    expect(await screen.findByText("No Goals yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        /Create a Goal Spec and run the CLI \(goal create\/start\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Warnings")).toBeInTheDocument();
    expect(
      screen.getByText("broken.json: invalid goal state"),
    ).toBeInTheDocument();
    expect(screen.getByText("Read-only")).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_goals");
    expect(api.invoke).not.toHaveBeenCalledWith(
      "get_collab_goal",
      expect.anything(),
    );
  });

  it("shows the loading state and supports manual refresh", async () => {
    let resolveList: ((value: unknown) => void) | undefined;
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        return new Promise((resolve) => {
          resolveList = resolve;
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(screen.getByText("Loading Goals…")).toBeInTheDocument();
    await act(async () => {
      resolveList?.({ projects: [], warnings: [] });
    });
    expect(await screen.findByText("No Goals yet")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refresh Goals" }));
    await waitFor(() =>
      expect(
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_goals"),
      ).toHaveLength(2),
    );
  });

  it("groups goals by project, defaults to the running goal, and loads only the selected detail", async () => {
    api.invoke.mockImplementation((command: string, args?: any) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "/home/alice/proj-a",
              goals: [
                summary({
                  goalId: "g-done",
                  title: "Done Goal",
                  status: "completed",
                  taskCounts: { done: 2 },
                  deadline: "2026-02-01T00:00:00.000Z",
                  deadlineMode: "deadline",
                }),
                summary({
                  goalId: "g-run",
                  title: "Run Goal",
                  status: "running",
                  taskCounts: { running: 2, done: 1 },
                }),
              ],
            },
            {
              project: "/home/alice/proj-b",
              goals: [
                summary({
                  goalId: "g-active",
                  title: "Active Goal",
                  status: "active",
                  deadlineMode: "all-terminal",
                }),
              ],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") {
        if (args?.goalId === "g-run") {
          return Promise.resolve({
            goalId: "g-run",
            title: "Run Goal",
            status: "running",
            objective: "Run objective",
            tasks: [],
          });
        }
        if (args?.goalId === "g-active") {
          return Promise.resolve({
            goal: {
              goalId: "g-active",
              title: "Active Goal",
              status: "active",
              objective: "Active objective",
              tasks: [],
            },
          });
        }
        return Promise.resolve({
          goalId: "g-done",
          title: "Done Goal",
          status: "completed",
          objective: "Done objective",
          tasks: [],
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(await screen.findByText("Run Goal")).toBeInTheDocument();
    expect(screen.getByText("Done Goal")).toBeInTheDocument();
    expect(screen.getByText("Active Goal")).toBeInTheDocument();
    expect(screen.getByText("~/proj-a")).toBeInTheDocument();
    expect(screen.getByText("~/proj-b")).toBeInTheDocument();
    expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Running 2")).toBeInTheDocument();
    expect(screen.getByText("Done 1")).toBeInTheDocument();
    expect(
      screen.getByText("Deadline: 2026-02-01T00:00:00.000Z"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("No deadline (ends when all tasks finish)").length,
    ).toBeGreaterThan(0);

    await waitFor(() =>
      expect(screen.getByText("Run objective")).toBeInTheDocument(),
    );
    expect(api.invoke).toHaveBeenCalledWith("get_collab_goal", {
      project: "/home/alice/proj-a",
      goalId: "g-run",
    });
    expect(
      api.invoke.mock.calls.filter(
        ([command]) => command === "get_collab_goal",
      ),
    ).toHaveLength(1);
    expect(api.invoke).not.toHaveBeenCalledWith("get_collab_goal", {
      project: "/home/alice/proj-a",
      goalId: "g-done",
    });

    fireEvent.click(screen.getByRole("button", { name: /Active Goal/ }));
    expect(await screen.findByText("Active objective")).toBeInTheDocument();
    expect(api.invoke).toHaveBeenCalledWith("get_collab_goal", {
      project: "/home/alice/proj-b",
      goalId: "g-active",
    });
    expect(
      api.invoke.mock.calls.filter(
        ([command]) => command === "get_collab_goal",
      ),
    ).toHaveLength(2);
    expect(api.invoke).not.toHaveBeenCalledWith("get_collab_goal", {
      project: "/home/alice/proj-a",
      goalId: "g-done",
    });
  });

  it("renders task details and every final report section without mutation calls", async () => {
    const detail = {
      goalId: "g-final",
      title: "Final Goal",
      status: "completed_with_issues",
      objective: "Final objective",
      deadline: "2026-02-01T00:00:00.000Z",
      deadlineMode: "deadline",
      stopPolicy: {
        pendingAtDeadline: "cancel",
        waitForRunning: false,
        shutdown: true,
      },
      decisionPolicy: { onDecisionRequired: "skip-and-record" },
      shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z",
      shutdown: {
        enabled: true,
        authorized: true,
        status: "dry_run",
        dryRun: true,
        platform: "linux",
      },
      tasks: [
        {
          taskId: "task-1",
          title: "Implement widget",
          role: "coder",
          tier: "T2",
          status: "needs_decision",
          phase: "reviewing",
          round: 2,
          reworkCount: 1,
          maxReworkRounds: 2,
          lastVerdict: "FAIL",
          summary: "Implemented widget",
          error: "boom error",
          blockedReason: "blocked by dep",
          skipReason: "skip reason",
          decision: { required: true, reason: "choose path" },
          verification: {
            status: "done",
            verdict: "PASS",
            round: 2,
            reason: "verified reason",
          },
          review: {
            status: "done",
            verdict: "FAIL",
            round: 2,
            isolated: true,
            reason: "review reason",
          },
          logPath: "logs/task-1.log",
          reportPath: "reports/task-1.md",
          evidence: ["evidence one"],
          reworkHistory: [{ round: 1, reason: "rework reason" }],
          verificationHistory: [{ round: 1, status: "done", verdict: "PASS" }],
          reviewHistory: [{ round: 1, status: "done", verdict: "FAIL" }],
        },
      ],
      finalReport: {
        reportVersion: 1,
        final: true,
        goalId: "g-final",
        title: "Report Title",
        objective: "Report objective",
        status: "completed_with_issues",
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-02T00:00:00.000Z",
        deadline: "2026-02-01T00:00:00.000Z",
        deadlineMode: "deadline",
        taskCounts: { done: 1, failed: 1, needs_decision: 1 },
        tasks: [
          {
            taskId: "report-task",
            title: "Report task",
            status: "done",
            phase: "implementation",
            round: 1,
          },
        ],
        verification: [
          {
            taskId: "task-1",
            title: "Implement widget",
            status: "done",
            verdict: "PASS",
            round: 2,
            reason: "verified summary",
          },
        ],
        review: [
          {
            taskId: "task-1",
            title: "Implement widget",
            status: "done",
            verdict: "FAIL",
            round: 2,
            isolated: true,
            reason: "review summary",
          },
        ],
        blocked: [
          {
            taskId: "task-2",
            title: "Blocked task",
            reason: "dependency missing",
          },
        ],
        needsDecision: [
          { taskId: "task-3", title: "Decision task", reason: "need pick" },
        ],
        nextSteps: ["Resolve task-3", "Re-run failed checks"],
        artifacts: [
          {
            taskId: "task-1",
            title: "Implement widget",
            reportPath: "reports/final.md",
            logPath: "logs/final.log",
            evidence: ["artifact evidence"],
          },
        ],
        unverified: [
          {
            taskId: "task-4",
            title: "Unverified task",
            status: "skipped",
            phase: "implementation",
            reason: "not executed",
          },
        ],
        wake: {
          status: "success",
          agent: "codex",
          error: "",
          finishedAt: "2026-01-02T00:00:00.000Z",
        },
        shutdown: {
          enabled: true,
          authorized: true,
          status: "dry_run",
          dryRun: true,
          platform: "linux",
          requestedAt: "2026-01-02T00:00:00.000Z",
          finishedAt: "2026-01-02T00:01:00.000Z",
          error: "",
        },
      },
    };
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "D:/proj",
              goals: [
                summary({
                  goalId: "g-final",
                  title: "Final Goal",
                  status: "completed_with_issues",
                }),
              ],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") return Promise.resolve(detail);
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(await screen.findByText("Final Goal")).toBeInTheDocument();
    expect(await screen.findByText("Final objective")).toBeInTheDocument();

    expect(screen.getByText("Final report")).toBeInTheDocument();
    expect(screen.getByText("Overview")).toBeInTheDocument();
    expect(screen.getByText("Task counts")).toBeInTheDocument();
    expect(screen.getByText("Task details")).toBeInTheDocument();
    expect(screen.getAllByText("Verification").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Review").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Needs decision").length).toBeGreaterThan(0);
    expect(screen.getByText("Next steps")).toBeInTheDocument();
    expect(screen.getByText("Artifacts")).toBeInTheDocument();
    expect(screen.getByText("Unverified")).toBeInTheDocument();
    expect(screen.getByText("Final wake")).toBeInTheDocument();
    expect(screen.getAllByText("Shutdown").length).toBeGreaterThan(0);

    expect(screen.getByText("Report Title")).toBeInTheDocument();
    expect(screen.getByText("Report objective")).toBeInTheDocument();
    expect(screen.getByText("dependency missing")).toBeInTheDocument();
    expect(screen.getByText("need pick")).toBeInTheDocument();
    expect(screen.getByText("Resolve task-3")).toBeInTheDocument();
    expect(screen.getByText("Re-run failed checks")).toBeInTheDocument();
    expect(screen.getByText(/reports\/final\.md/)).toBeInTheDocument();
    expect(screen.getByText(/logs\/final\.log/)).toBeInTheDocument();
    expect(screen.getByText(/artifact evidence/)).toBeInTheDocument();
    expect(screen.getByText("not executed")).toBeInTheDocument();
    expect(screen.getByText(/Agent: codex/)).toBeInTheDocument();
    expect(screen.getByText(/verified summary/)).toBeInTheDocument();
    expect(screen.getByText(/review summary/)).toBeInTheDocument();

    expect(screen.getAllByText("Implement widget").length).toBeGreaterThan(0);
    expect(screen.getByText(/reviewing/)).toBeInTheDocument();
    expect(screen.getByText(/verified reason/)).toBeInTheDocument();
    expect(screen.getByText(/review reason/)).toBeInTheDocument();
    expect(screen.getByText(/choose path/)).toBeInTheDocument();
    expect(screen.getByText(/blocked by dep/)).toBeInTheDocument();
    expect(screen.getByText(/skip reason/)).toBeInTheDocument();
    expect(screen.getByText(/boom error/)).toBeInTheDocument();
    expect(screen.getByText(/logs\/task-1\.log/)).toBeInTheDocument();
    expect(screen.getByText(/reports\/task-1\.md/)).toBeInTheDocument();
    expect(screen.getByText("evidence one")).toBeInTheDocument();
    expect(screen.getByText(/rework reason/)).toBeInTheDocument();
    expect(screen.getAllByText(/Requested by spec/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/Automatic shutdown is off by default/).length,
    ).toBeGreaterThan(0);

    expect(new Set(goalCalls())).toEqual(
      new Set(["get_collab_goals", "get_collab_goal"]),
    );
  });

  it("derives deadlineMode from deadline when missing and preserves an explicit deadlineMode", async () => {
    const cases: Array<{
      detail: Record<string, unknown>;
      expected: string;
    }> = [
      {
        detail: {
          goalId: "g1",
          title: "Goal One",
          status: "running",
          deadline: "2026-03-01T00:00:00.000Z",
          tasks: [],
        },
        expected: "Fixed deadline",
      },
      {
        detail: {
          goalId: "g1",
          title: "Goal One",
          status: "running",
          deadline: null,
          tasks: [],
        },
        expected: "Ends when all tasks finish",
      },
      {
        detail: {
          goalId: "g1",
          title: "Goal One",
          status: "running",
          deadline: null,
          deadlineMode: "deadline",
          tasks: [],
        },
        expected: "Fixed deadline",
      },
      {
        detail: {
          goalId: "g1",
          title: "Goal One",
          status: "running",
          deadline: "2026-03-01T00:00:00.000Z",
          deadlineMode: "all-terminal",
          tasks: [],
        },
        expected: "Ends when all tasks finish",
      },
    ];

    for (const testCase of cases) {
      api.invoke.mockReset();
      api.invoke.mockImplementation((command: string) => {
        if (command === "get_collab_goals") {
          return Promise.resolve({
            projects: [
              {
                project: "D:/proj",
                goals: [summary({ goalId: "g1", title: "Goal One" })],
              },
            ],
            warnings: [],
          });
        }
        if (command === "get_collab_goal") {
          return Promise.resolve(testCase.detail);
        }
        return Promise.resolve(null);
      });
      const { unmount } = renderPanel(true);
      expect(await screen.findByText("Goal details")).toBeInTheDocument();
      expect(await screen.findByText(testCase.expected)).toBeInTheDocument();
      unmount();
    }
  });

  it("refetches final detail when the selected goal changes from active to terminal", async () => {
    vi.useFakeTimers();
    try {
      let listCalls = 0;
      let detailCalls = 0;
      api.invoke.mockImplementation((command: string) => {
        if (command === "get_collab_goals") {
          listCalls += 1;
          const status = listCalls === 1 ? "running" : "completed_with_issues";
          return Promise.resolve({
            projects: [
              {
                project: "D:/proj",
                goals: [
                  summary({
                    goalId: "g1",
                    title: "Goal One",
                    status,
                    taskCounts:
                      status === "running" ? { running: 1 } : { done: 1 },
                  }),
                ],
              },
            ],
            warnings: [],
          });
        }
        if (command === "get_collab_goal") {
          detailCalls += 1;
          if (detailCalls === 1) {
            return Promise.resolve({
              goalId: "g1",
              title: "Goal One",
              status: "running",
              objective: "Running detail",
              tasks: [],
            });
          }
          return Promise.resolve({
            goalId: "g1",
            title: "Goal One",
            status: "completed_with_issues",
            objective: "Final detail",
            tasks: [],
            finalReport: {
              reportVersion: 1,
              final: true,
              goalId: "g1",
              title: "Goal One",
              status: "completed_with_issues",
              taskCounts: { done: 1 },
              tasks: [],
              verification: [],
              review: [],
              blocked: [],
              needsDecision: [],
              nextSteps: [],
              artifacts: [],
              unverified: [],
              wake: { status: "success", agent: "codex" },
              shutdown: {
                enabled: false,
                authorized: false,
                status: "not_requested",
              },
            },
          });
        }
        return Promise.resolve(null);
      });
      renderPanel(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(listCalls).toBe(1);
      expect(detailCalls).toBe(1);
      expect(
        screen.getByText(/Goal is still in progress; no final report/),
      ).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3200);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(listCalls).toBeGreaterThanOrEqual(2);
      expect(detailCalls).toBeGreaterThanOrEqual(2);
      expect(screen.getByText("Final report")).toBeInTheDocument();
      expect(screen.getByText("Final detail")).toBeInTheDocument();

      const listAfterTerminal = listCalls;
      const detailAfterTerminal = detailCalls;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(listCalls).toBe(listAfterTerminal);
      expect(detailCalls).toBe(detailAfterTerminal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to Goal shutdown state when an old finalReport has no shutdown section", async () => {
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "D:/proj",
              goals: [
                summary({
                  goalId: "g-old",
                  title: "Old Final Goal",
                  status: "completed_with_issues",
                }),
              ],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") {
        return Promise.resolve({
          goalId: "g-old",
          title: "Old Final Goal",
          status: "completed_with_issues",
          stopPolicy: { shutdown: true },
          shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z",
          shutdown: {
            enabled: true,
            authorized: true,
            status: "dry_run",
            dryRun: true,
            platform: "linux",
            requestedAt: "2026-01-02T00:00:00.000Z",
          },
          tasks: [],
          finalReport: {
            reportVersion: 0,
            final: true,
            goalId: "g-old",
            title: "Old Final Goal",
            status: "completed_with_issues",
            tasks: [],
          },
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(await screen.findByText("Old Final Goal")).toBeInTheDocument();
    const fallbackNote = await screen.findByText(
      /Final report has no shutdown section/,
    );
    const shutdownInfo = fallbackNote.parentElement!;
    expect(
      within(shutdownInfo).getByText(/Requested by spec/),
    ).toHaveTextContent("Requested by spec: On");
    expect(within(shutdownInfo).getByText(/Authorized/)).toHaveTextContent(
      "Authorized: Yes",
    );
    expect(within(shutdownInfo).getByText(/Status/)).toHaveTextContent(
      "Status: Dry run",
    );
    expect(screen.queryByText(/Status: Not requested/)).not.toBeInTheDocument();
  });

  it("shows default-off shutdown state for an old finalReport without shutdown config", async () => {
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "D:/proj",
              goals: [
                summary({
                  goalId: "g-old",
                  title: "Plain Old Goal",
                  status: "completed",
                }),
              ],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") {
        return Promise.resolve({
          goalId: "g-old",
          title: "Plain Old Goal",
          status: "completed",
          tasks: [],
          finalReport: {
            reportVersion: 0,
            final: true,
            goalId: "g-old",
            title: "Plain Old Goal",
            status: "completed",
            tasks: [],
          },
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(await screen.findByText("Plain Old Goal")).toBeInTheDocument();
    const fallbackNote = await screen.findByText(
      /Final report has no shutdown section/,
    );
    const shutdownInfo = fallbackNote.parentElement!;
    expect(
      within(shutdownInfo).getByText(/Requested by spec/),
    ).toHaveTextContent("Requested by spec: Off");
    expect(within(shutdownInfo).getByText(/Authorized/)).toHaveTextContent(
      "Authorized: No",
    );
    expect(within(shutdownInfo).getByText(/Status/)).toHaveTextContent(
      "Status: Not requested",
    );
  });

  it("handles legacy goal payloads without optional fields and non-terminal reports safely", async () => {
    api.invoke.mockImplementation((command: string, args?: any) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "D:/legacy",
              goals: [
                summary({
                  goalId: "g-running",
                  title: "Running Legacy",
                  status: "running",
                }),
                summary({
                  goalId: "g-terminal",
                  title: "Terminal Legacy",
                  status: "completed",
                }),
              ],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") {
        if (args?.goalId === "g-running") {
          return Promise.resolve({
            goalId: "g-running",
            title: "Running Legacy",
            status: "running",
            tasks: [{ taskId: "legacy-task" }],
          });
        }
        return Promise.resolve({
          goalId: "g-terminal",
          title: "Terminal Legacy",
          status: "completed",
          tasks: [],
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);

    expect(await screen.findByText("Running Legacy")).toBeInTheDocument();
    expect(
      await screen.findByText(
        /Goal is still in progress; no final report has been generated yet/,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("legacy-task").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /Terminal Legacy/ }));
    expect(
      await screen.findByText("No final report available."),
    ).toBeInTheDocument();
  });

  it("shows list and detail errors with retry", async () => {
    let listAttempts = 0;
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        listAttempts += 1;
        if (listAttempts === 1) return Promise.reject(new Error("list failed"));
        return Promise.resolve({
          projects: [
            {
              project: "D:/proj",
              goals: [summary({ goalId: "g1", title: "Goal One" })],
            },
          ],
          warnings: [],
        });
      }
      return Promise.resolve(null);
    });
    const { unmount } = renderPanel(true);

    expect(await screen.findByText(/Failed to load Goals/)).toBeInTheDocument();
    expect(screen.getByText(/list failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Goal One")).toBeInTheDocument();
    expect(listAttempts).toBe(2);
    unmount();

    let detailAttempts = 0;
    api.invoke.mockImplementation((command: string) => {
      if (command === "get_collab_goals") {
        return Promise.resolve({
          projects: [
            {
              project: "D:/proj",
              goals: [summary({ goalId: "g1", title: "Goal One" })],
            },
          ],
          warnings: [],
        });
      }
      if (command === "get_collab_goal") {
        detailAttempts += 1;
        if (detailAttempts === 1)
          return Promise.reject(new Error("detail failed"));
        return Promise.resolve({
          goalId: "g1",
          title: "Goal One",
          status: "running",
          objective: "Loaded after retry",
          tasks: [],
        });
      }
      return Promise.resolve(null);
    });
    renderPanel(true);
    expect(
      await screen.findByText(/Failed to load Goal details/),
    ).toBeInTheDocument();
    expect(screen.getByText(/detail failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Loaded after retry")).toBeInTheDocument();
    expect(detailAttempts).toBe(2);
  });

  it("polls only while active with active goals and stops when deactivated", async () => {
    vi.useFakeTimers();
    try {
      api.invoke.mockImplementation((command: string) => {
        if (command === "get_collab_goals") {
          return Promise.resolve({
            projects: [
              {
                project: "D:/proj",
                goals: [
                  summary({
                    goalId: "g1",
                    title: "Goal One",
                    status: "running",
                  }),
                ],
              },
            ],
            warnings: [],
          });
        }
        if (command === "get_collab_goal") {
          return Promise.resolve({
            goalId: "g1",
            title: "Goal One",
            status: "running",
            objective: "Objective",
            tasks: [],
          });
        }
        return Promise.resolve(null);
      });
      const { rerenderActive } = renderPanel(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_goals"),
      ).toHaveLength(0);

      rerenderActive(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const listCalls = () =>
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_goals")
          .length;
      const detailCalls = () =>
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_goal")
          .length;
      expect(listCalls()).toBe(1);
      expect(detailCalls()).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3200);
      });
      expect(listCalls()).toBeGreaterThan(1);
      expect(detailCalls()).toBeGreaterThan(1);

      rerenderActive(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const listAfterStop = listCalls();
      const detailAfterStop = detailCalls();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(listCalls()).toBe(listAfterStop);
      expect(detailCalls()).toBe(detailAfterStop);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not poll when there are no active or running goals", async () => {
    vi.useFakeTimers();
    try {
      api.invoke.mockImplementation((command: string) => {
        if (command === "get_collab_goals") {
          return Promise.resolve({
            projects: [
              {
                project: "D:/proj",
                goals: [
                  summary({
                    goalId: "g1",
                    title: "Done Goal",
                    status: "completed",
                  }),
                ],
              },
            ],
            warnings: [],
          });
        }
        if (command === "get_collab_goal") {
          return Promise.resolve({
            goalId: "g1",
            title: "Done Goal",
            status: "completed",
            objective: "Done",
            tasks: [],
            finalReport: { final: true, status: "completed", tasks: [] },
          });
        }
        return Promise.resolve(null);
      });
      renderPanel(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const listCalls = () =>
        api.invoke.mock.calls.filter(([cmd]) => cmd === "get_collab_goals")
          .length;
      expect(listCalls()).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(listCalls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
