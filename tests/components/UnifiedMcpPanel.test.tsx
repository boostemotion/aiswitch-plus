import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { http, HttpResponse } from "msw";
import UnifiedMcpPanel from "@/components/mcp/UnifiedMcpPanel";
import { settingsApi } from "@/lib/api";
import type { McpApps, McpServer, McpServerSpec } from "@/types";
import type { McpUpdateStatus } from "@/lib/api/mcp";
import { server } from "../msw/server";
import { waitForOverlayTransition } from "../utils/overlayTransition";

const mocks = vi.hoisted(() => ({
  discovery: {
    servers: [] as { id: string; apps: string[] }[],
    failedApps: [] as string[],
  },
  discoveryError: false,
  scan: vi.fn(),
  serversMap: {} as Record<string, McpServer>,
  isLoading: false,
  isError: false,
  toggle: vi.fn(),
  bulkToggle: vi.fn(),
  deleteServer: vi.fn(),
  importServers: vi.fn(),
  resync: vi.fn(),
  refetch: vi.fn(),
  updateStates: {} as Record<
    string,
    {
      data?: McpUpdateStatus;
      isPending: boolean;
      isFetching: boolean;
      isError: boolean;
      error: unknown;
    }
  >,
  updatePackage: vi.fn(),
  refreshUpdateStatuses: vi.fn(),
  updateStatusFetching: false,
  updateStatusError: false,
  updateStatusHookCalls: [] as Array<{ serverIds: string[]; enabled: boolean }>,
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  visibleApps: ["claude", "codex", "gemini"] as string[],
  connectivity: {
    states: { alpha: "connected", beta: "disconnected" } as Record<
      string,
      string
    >,
    checking: false,
    canCheck: true,
    checkAll: vi.fn(),
    checkServer: vi.fn(),
  },
}));

vi.mock("@/hooks/useMcp", () => ({
  MCP_UPSERT_MUTATION_KEY: ["mcp", "upsert"],
  useAllMcpServers: () => ({
    data: mocks.serversMap,
    isLoading: mocks.isLoading,
    isError: mocks.isError,
    error: mocks.isError ? new Error("database is locked") : null,
    refetch: mocks.refetch,
  }),
  useMcpDiscovery: () => ({
    data: mocks.discovery,
    isError: mocks.discoveryError,
    isFetching: false,
    refetch: mocks.scan,
  }),
  useToggleMcpApp: () => ({ mutateAsync: mocks.toggle, isPending: false }),
  useBulkToggleMcpApp: () => ({
    mutateAsync: mocks.bulkToggle,
    isPending: false,
  }),
  useDeleteMcpServer: () => ({
    mutateAsync: mocks.deleteServer,
    isPending: false,
  }),
  useImportMcpFromApps: () => ({
    mutateAsync: mocks.importServers,
    isPending: false,
  }),
  useResyncMcpToApps: () => ({
    mutateAsync: mocks.resync,
    isPending: false,
  }),
  useMcpUpdateStatuses: (serverIds: string[], enabled: boolean) => {
    mocks.updateStatusHookCalls.push({ serverIds: [...serverIds], enabled });
    return {
      states: mocks.updateStates,
      isPending: false,
      isFetching: mocks.updateStatusFetching,
      isError: mocks.updateStatusError,
      error: mocks.updateStatusError ? new Error("bulk failed") : null,
      refresh: mocks.refreshUpdateStatuses,
    };
  },
  useUpdateMcpPackage: () => ({
    mutateAsync: mocks.updatePackage,
    isPending: false,
  }),
}));

vi.mock("@/components/mcp/useVisibleAppIds", () => ({
  useVisibleAppIds: (ids: string[]) =>
    ids.filter((id) => mocks.visibleApps.includes(id)),
}));

vi.mock("@/hooks/useMcpConnectivity", () => ({
  useMcpConnectivity: () => mocks.connectivity,
}));

vi.mock("@/components/mcp/McpFormModal", () => ({
  default: ({ editingId }: { editingId?: string }) => (
    <div data-testid="mcp-drawer">{editingId ?? "add"}</div>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    info: vi.fn(),
  },
}));

type ServerOverrides = Partial<Omit<McpServer, "apps" | "server">> & {
  apps?: Partial<McpApps>;
  server?: Partial<McpServerSpec>;
};

function makeServer(id: string, overrides: ServerOverrides = {}): McpServer {
  const { apps, server, ...metadata } = overrides;
  return {
    id,
    name: id,
    ...metadata,
    server: { type: "stdio", command: "default-command", ...server },
    apps: {
      claude: false,
      codex: false,
      gemini: false,
      grokbuild: false,
      opencode: false,
      openclaw: false,
      hermes: false,
      ...apps,
    },
  } as McpServer;
}

const renderPanel = (
  onBlocked?: (blocked: boolean) => void,
  extra?: React.ReactNode,
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UnifiedMcpPanel onInteractionBlockedChange={onBlocked} />
      {extra}
    </QueryClientProvider>,
  );

/** 模拟编辑页发起、一直没完成的保存 */
function PendingEditorSave() {
  const save = useMutation({
    mutationKey: ["mcp", "upsert"],
    mutationFn: () => new Promise<void>(() => {}),
  });
  return (
    <button type="button" onClick={() => save.mutate()}>
      start-editor-save
    </button>
  );
}

const rowNames = () =>
  within(screen.getByRole("list", { name: "mcpPage.listLabel" }))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("span[title].truncate")?.textContent);

describe("UnifiedMcpPanel", () => {
  beforeEach(() => {
    mocks.discovery = { servers: [], failedApps: [] };
    mocks.discoveryError = false;
    mocks.scan.mockReset().mockResolvedValue({ data: mocks.discovery });
    mocks.serversMap = {};
    mocks.isLoading = false;
    mocks.isError = false;
    mocks.visibleApps = ["claude", "codex", "gemini"];
    mocks.connectivity.states = { alpha: "connected", beta: "disconnected" };
    mocks.connectivity.checking = false;
    mocks.connectivity.canCheck = true;
    mocks.connectivity.checkAll.mockReset();
    mocks.connectivity.checkServer.mockReset();
    mocks.toggle.mockReset().mockResolvedValue(true);
    mocks.bulkToggle.mockReset().mockImplementation(async ({ serverIds }) => ({
      succeeded: serverIds,
      failed: [],
    }));
    mocks.deleteServer.mockReset().mockResolvedValue(true);
    mocks.importServers.mockReset().mockResolvedValue(0);
    mocks.resync.mockReset().mockImplementation(async (apps?: string[]) =>
      (apps ?? ["claude", "codex", "gemini"]).map((app) => ({
        app,
        ok: true,
      })),
    );
    mocks.toastWarning.mockReset();
    mocks.refetch.mockReset().mockResolvedValue({ data: mocks.serversMap });
    mocks.toastError.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.updateStates = {};
    mocks.updatePackage.mockReset();
    mocks.refreshUpdateStatuses.mockReset().mockResolvedValue(undefined);
    mocks.updateStatusFetching = false;
    mocks.updateStatusError = false;
    mocks.updateStatusHookCalls = [];
  });

  it("searches the allow-listed fields but never env or header values", async () => {
    mocks.serversMap = {
      alpha: makeServer("alpha", {
        server: { command: "uvx", args: ["fetch-tool"] },
      }),
      beta: makeServer("beta", {
        server: {
          type: "http",
          url: "https://beta.example.com/mcp",
          headers: { Authorization: "secret-token" },
          env: { API_KEY: "hidden-value" },
        },
      }),
    };
    renderPanel();
    expect(rowNames()).toEqual(["alpha", "beta"]);
    // 第二行显示命令 / 去掉协议的 URL，不显示请求头
    expect(screen.getByText("uvx fetch-tool")).toBeInTheDocument();
    expect(screen.getByText("beta.example.com/mcp")).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();

    const search = screen.getByRole("textbox", {
      name: "mcp.unifiedPanel.searchAriaLabel",
    });
    await userEvent.type(search, "fetch-tool");
    expect(rowNames()).toEqual(["alpha"]);
    await userEvent.clear(search);
    await userEvent.type(search, "secret-token");
    expect(screen.getByText("mcpPage.noMatch")).toBeInTheDocument();
    await userEvent.clear(search);
    await userEvent.type(search, "hidden-value");
    expect(screen.getByText("mcpPage.noMatch")).toBeInTheDocument();
  });

  it("lists unreadable servers apart from the table", async () => {
    server.use(
      http.post("http://tauri.local/get_unreadable_mcp_servers", () =>
        HttpResponse.json([
          {
            id: "broken",
            name: "Broken",
            error: "MCP 服务器 broken 的 server_config 无法解析",
          },
        ]),
      ),
    );
    renderPanel();
    expect(
      await screen.findByText("「Broken」的数据无法读取"),
    ).toBeInTheDocument();
    expect(screen.getByText("mcpPage.emptyTitle")).toBeInTheDocument();
  });

  it("shows the empty state, not a search miss, when there are no servers", () => {
    renderPanel();
    expect(screen.getByText("mcpPage.emptyTitle")).toBeInTheDocument();
    expect(screen.queryByText("mcpPage.noMatch")).not.toBeInTheDocument();
  });

  it("shows compact connectivity lights separately from app enablement", () => {
    mocks.serversMap = {
      alpha: makeServer("alpha", { apps: { claude: true } }),
      beta: makeServer("beta", { apps: { codex: true } }),
      pending: makeServer("pending", { apps: { claude: true } }),
      oauth: makeServer("oauth", { apps: { claude: true } }),
      disabled: makeServer("disabled"),
    };
    mocks.connectivity.states.oauth = "authRequired";
    renderPanel();
    expect(
      screen.getByRole("img", { name: "mcpPage.connection.connected" }),
    ).toHaveClass("bg-success", "rounded-full");
    expect(
      screen.getByRole("img", { name: "mcpPage.connection.disconnected" }),
    ).toHaveClass("bg-danger", "rounded-full");
    expect(
      screen.getByRole("img", { name: "mcpPage.connection.authRequired" }),
    ).toHaveClass("bg-warning", "rounded-full");
    expect(
      screen.getByRole("img", { name: "mcpPage.connection.unchecked" }),
    ).toHaveClass("bg-fg-3");
    expect(
      screen.queryByRole("img", { name: "mcpPage.connection.checking" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "mcpPage.connection.disabled" }),
    ).toHaveClass("bg-fg-3");
  });

  it("checks connectivity only when asked, for the page or a single row", async () => {
    mocks.serversMap = {
      alpha: makeServer("alpha", { apps: { claude: true } }),
      disabled: makeServer("disabled"),
    };
    renderPanel();
    expect(mocks.connectivity.checkAll).not.toHaveBeenCalled();
    expect(mocks.connectivity.checkServer).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.checkConnectivity" }),
    );
    expect(mocks.connectivity.checkAll).toHaveBeenCalledTimes(1);

    const [alphaMore, disabledMore] = screen.getAllByRole("button", {
      name: "mcpPage.rowMoreAria",
    });
    await userEvent.click(alphaMore);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "mcpPage.testConnection" }),
    );
    expect(mocks.connectivity.checkServer).toHaveBeenCalledWith("alpha");

    await userEvent.click(disabledMore);
    await screen.findByRole("menuitem", { name: "mcpPage.copyJson" });
    expect(
      screen.queryByRole("menuitem", { name: "mcpPage.testConnection" }),
    ).not.toBeInTheDocument();
  });

  it("disables the page check while a check runs or nothing is enabled", () => {
    mocks.serversMap = {
      alpha: makeServer("alpha", { apps: { claude: true } }),
    };
    mocks.connectivity.checking = true;
    const { unmount } = renderPanel();
    expect(
      screen.getByRole("button", { name: "mcpPage.checkConnectivity" }),
    ).toBeDisabled();
    unmount();
    mocks.connectivity.checking = false;
    mocks.connectivity.canCheck = false;
    renderPanel();
    expect(
      screen.getByRole("button", { name: "mcpPage.checkConnectivity" }),
    ).toBeDisabled();
  });

  it("shows the load error instead of the empty state", () => {
    mocks.isError = true;
    renderPanel();
    expect(screen.getByText("mcpPage.loadFailed")).toBeInTheDocument();
    expect(screen.getByText("database is locked")).toBeInTheDocument();
    expect(screen.queryByText("mcpPage.emptyTitle")).not.toBeInTheDocument();
  });

  it("only renders columns for apps shown on the Apps page", () => {
    mocks.serversMap = { alpha: makeServer("alpha") };
    renderPanel();
    const header = screen.getByTestId("mcp-matrix");
    expect(
      within(header).getAllByRole("button", { name: /appMatrix.columnAria/ }),
    ).toHaveLength(3);
  });

  it("highlights a column for its cells but shows the app name only when hovering the header", async () => {
    const user = userEvent.setup();
    mocks.serversMap = { alpha: makeServer("alpha") };
    renderPanel();
    const columns = screen.getAllByRole("button", {
      name: /appMatrix.columnAria/,
    });
    const cell = screen.getAllByRole("button", { name: /appMatrix.cell/ })[1];
    act(() => cell.focus());
    expect(columns[1]).toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("matrix-column-name")).not.toBeInTheDocument();
    act(() => cell.blur());
    expect(columns[1]).not.toHaveAttribute("data-highlighted");

    await user.hover(cell);
    expect(columns[1]).toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("matrix-column-name")).not.toBeInTheDocument();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "appMatrix.cell.off",
    );
    await user.click(cell);
    expect(screen.queryByTestId("matrix-column-name")).not.toBeInTheDocument();

    await user.hover(columns[1]);
    expect(screen.getByTestId("matrix-column-name")).toHaveTextContent("Codex");
    await user.unhover(columns[1]);
    expect(screen.queryByTestId("matrix-column-name")).not.toBeInTheDocument();

    await user.hover(columns[1]);
    await user.hover(cell);
    expect(columns[1]).toHaveAttribute("data-highlighted");
    expect(screen.queryByTestId("matrix-column-name")).not.toBeInTheDocument();
  });

  it("warns when Antigravity will ignore a server's auth fields", async () => {
    mocks.visibleApps = ["codex", "agy"];
    const helper = {
      type: "http" as const,
      url: "https://example.test/mcp",
      http_headers_helper: "/path/to/helper.py",
    };
    mocks.serversMap = {
      remote: makeServer("remote", { server: helper }),
      plain: makeServer("plain"),
    };
    renderPanel();
    // 每行依次是 Codex、Antigravity
    const cells = screen.getAllByRole("button", {
      name: "appMatrix.cell.off",
    });
    expect(cells).toHaveLength(4);

    await userEvent.click(cells[0]);
    await waitFor(() => expect(mocks.toggle).toHaveBeenCalledTimes(1));
    await userEvent.click(cells[3]);
    await waitFor(() => expect(mocks.toggle).toHaveBeenCalledTimes(2));
    expect(mocks.toastWarning).not.toHaveBeenCalled();

    await userEvent.click(cells[1]);
    await waitFor(() => expect(mocks.toastWarning).toHaveBeenCalledTimes(1));
    expect(mocks.toggle).toHaveBeenLastCalledWith({
      serverId: "remote",
      app: "agy",
      enabled: true,
    });
    expect(mocks.toastWarning.mock.calls[0][0]).toBe(
      "mcpPage.toast.authIgnored",
    );
  });

  it("bulk-enables only the rows left by the search and offers undo", async () => {
    mocks.serversMap = {
      "alpha-one": makeServer("alpha-one"),
      "alpha-two": makeServer("alpha-two", { apps: { codex: true } }),
      beta: makeServer("beta"),
    };
    renderPanel();
    await userEvent.type(
      screen.getByRole("textbox", { name: "mcp.unifiedPanel.searchAriaLabel" }),
      "alpha",
    );
    const codexColumn = screen.getAllByRole("button", {
      name: /appMatrix.columnAria/,
    })[1];
    await userEvent.click(codexColumn);
    expect(screen.getByText("appMatrix.pop.scopeSearch")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "appMatrix.pop.enableRest" }),
    );

    await waitFor(() => expect(mocks.bulkToggle).toHaveBeenCalledTimes(1));
    expect(mocks.bulkToggle).toHaveBeenCalledWith({
      serverIds: ["alpha-one"],
      app: "codex",
      enabled: true,
    });
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    const [, options] = mocks.toastSuccess.mock.calls[0];
    expect(options.action.label).toBe("appMatrix.undo");

    options.action.onClick();
    await waitFor(() => expect(mocks.bulkToggle).toHaveBeenCalledTimes(2));
    expect(mocks.bulkToggle).toHaveBeenLastCalledWith({
      serverIds: ["alpha-one"],
      app: "codex",
      enabled: false,
    });
  });

  it.each<["error" | "warning", string[]]>([
    ["error", ["alpha", "beta"]],
    ["warning", ["beta"]],
  ])("shows a %s toast when bulk writes fail", async (level, failedIds) => {
    mocks.serversMap = {
      alpha: makeServer("alpha"),
      beta: makeServer("beta"),
    };
    mocks.bulkToggle.mockImplementationOnce(async ({ serverIds }) => ({
      succeeded: serverIds.filter((id: string) => !failedIds.includes(id)),
      failed: failedIds.map((item) => ({ item, error: "write failed" })),
    }));
    renderPanel();
    await userEvent.click(
      screen.getAllByRole("button", { name: /appMatrix.columnAria/ })[1],
    );
    await userEvent.click(
      screen.getByRole("button", { name: "appMatrix.pop.enableRest" }),
    );

    const expected = level === "error" ? mocks.toastError : mocks.toastWarning;
    await waitFor(() =>
      expect(expected).toHaveBeenCalledWith(
        expect.stringContaining("appMatrix.toast.partialFail"),
        expect.objectContaining({ closeButton: true }),
      ),
    );
    // 全部失败没有可撤销的，部分失败只撤销写成功的那些
    expect(Boolean(expected.mock.calls[0][1].action)).toBe(level === "warning");
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(
      screen.getAllByRole("button", { name: "appMatrix.cell.fail" }),
    ).toHaveLength(failedIds.length);
  });

  it.each(["success", "partial", "total", "rejected"] as const)(
    "reports the real result of a bulk undo (%s)",
    async (outcome) => {
      mocks.serversMap = {
        alpha: makeServer("alpha"),
        beta: makeServer("beta"),
      };
      renderPanel();
      await userEvent.click(
        screen.getAllByRole("button", { name: /appMatrix.columnAria/ })[1],
      );
      await userEvent.click(
        screen.getByRole("button", { name: "appMatrix.pop.enableRest" }),
      );
      await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledTimes(1));
      const [, options] = mocks.toastSuccess.mock.calls[0];
      mocks.toastSuccess.mockClear();

      const failedIds =
        outcome === "success"
          ? []
          : outcome === "partial"
            ? ["beta"]
            : ["alpha", "beta"];
      if (outcome === "rejected") {
        mocks.bulkToggle.mockRejectedValueOnce(new Error("undo failed"));
      } else {
        mocks.bulkToggle.mockImplementationOnce(async ({ serverIds }) => ({
          succeeded: serverIds.filter((id: string) => !failedIds.includes(id)),
          failed: failedIds.map((item) => ({ item, error: "undo failed" })),
        }));
      }
      act(() => options.action.onClick());

      const expected =
        outcome === "success"
          ? mocks.toastSuccess
          : outcome === "partial"
            ? mocks.toastWarning
            : mocks.toastError;
      await waitFor(() =>
        expect(expected).toHaveBeenCalledWith(
          outcome === "success"
            ? "appMatrix.toast.undone"
            : "common.bulkToggleFailed",
          { closeButton: true },
        ),
      );
      for (const other of [
        mocks.toastSuccess,
        mocks.toastWarning,
        mocks.toastError,
      ]) {
        if (other !== expected) expect(other).not.toHaveBeenCalled();
      }
      expect(mocks.bulkToggle).toHaveBeenLastCalledWith({
        serverIds: ["alpha", "beta"],
        app: "codex",
        enabled: false,
      });
    },
  );

  it("marks a failed write with a warning and retries the wanted state", async () => {
    mocks.serversMap = { serena: makeServer("serena") };
    mocks.toggle.mockRejectedValueOnce(new Error("config.toml line 12"));
    renderPanel();

    await userEvent.click(
      screen.getAllByRole("button", { name: "appMatrix.cell.off" })[1],
    );
    await waitFor(() =>
      expect(screen.getByText("mcpPage.failNoticeTitle")).toBeInTheDocument(),
    );
    expect(mocks.toggle).toHaveBeenCalledWith({
      serverId: "serena",
      app: "codex",
      enabled: true,
    });
    const failCell = screen.getByRole("button", {
      name: "appMatrix.cell.fail",
    });

    await userEvent.click(failCell);
    await waitFor(() => expect(mocks.toggle).toHaveBeenCalledTimes(2));
    expect(mocks.toggle).toHaveBeenLastCalledWith({
      serverId: "serena",
      app: "codex",
      enabled: true,
    });
    await waitFor(() =>
      expect(
        screen.queryByText("mcpPage.failNoticeTitle"),
      ).not.toBeInTheDocument(),
    );
  });

  it("retries a failed app from the notice by resyncing that app", async () => {
    mocks.serversMap = { serena: makeServer("serena") };
    mocks.toggle.mockRejectedValueOnce(new Error("config.toml line 12"));
    renderPanel();

    await userEvent.click(
      screen.getAllByRole("button", { name: "appMatrix.cell.off" })[1],
    );
    await waitFor(() =>
      expect(screen.getByText("mcpPage.failNoticeTitle")).toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole("button", { name: "common.retry" }));

    await waitFor(() => expect(mocks.resync).toHaveBeenCalledWith(["codex"]));
    expect(mocks.toggle).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        screen.queryByText("mcpPage.failNoticeTitle"),
      ).not.toBeInTheDocument(),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "mcpPage.toast.written",
      expect.anything(),
    );
  });

  it("rewrites Oh My Pi cell by cell on retry, because the toggle never reached the DB", async () => {
    // omp commits only after the config write succeeds (`sync_and_commit`), so a
    // failed write leaves the row's flag unset: the retry must re-write that
    // value instead of resyncing from the (unchanged) database state.
    mocks.visibleApps = ["omp"];
    mocks.serversMap = { serena: makeServer("serena") };
    mocks.toggle.mockRejectedValueOnce(new Error("models.yml line 3"));
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: "appMatrix.cell.off" }),
    );
    await waitFor(() =>
      expect(screen.getByText("mcpPage.failNoticeTitle")).toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole("button", { name: "common.retry" }));

    await waitFor(() =>
      expect(mocks.bulkToggle).toHaveBeenCalledWith({
        serverIds: ["serena"],
        app: "omp",
        enabled: true,
      }),
    );
    expect(mocks.toggle).toHaveBeenCalledTimes(1);
    expect(mocks.resync).not.toHaveBeenCalled();
  });

  it("explains Oh My Pi's discovery in its column popover only", async () => {
    const openExternal = vi
      .spyOn(settingsApi, "openExternal")
      .mockResolvedValue(undefined);
    mocks.visibleApps = ["codex", "omp"];
    mocks.serversMap = { serena: makeServer("serena") };
    renderPanel();
    const [codexColumn, ompColumn] = screen.getAllByRole("button", {
      name: /appMatrix.columnAria/,
    });

    await userEvent.click(codexColumn);
    expect(
      screen.queryByRole("button", { name: "appMatrix.ompDiscovery.docsLink" }),
    ).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(ompColumn);
    expect(
      screen.getByRole("button", { name: "appMatrix.ompDiscovery.title" }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "appMatrix.ompDiscovery.docsLink" }),
    );
    expect(openExternal).toHaveBeenCalledWith(
      expect.stringContaining("oh-my-pi/blob/main/docs/context-files.md"),
    );
    openExternal.mockRestore();
  });

  it("keeps the notice when the resync retry fails again", async () => {
    mocks.serversMap = { serena: makeServer("serena") };
    mocks.toggle.mockRejectedValueOnce(new Error("config.toml line 12"));
    mocks.resync.mockResolvedValueOnce([
      { app: "codex", ok: false, error: "still broken" },
    ]);
    renderPanel();

    await userEvent.click(
      screen.getAllByRole("button", { name: "appMatrix.cell.off" })[1],
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "common.retry" }),
    );

    await waitFor(() => expect(mocks.resync).toHaveBeenCalledTimes(1));
    expect(screen.getByText("mcpPage.failNoticeTitle")).toBeInTheDocument();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("resyncs every app from the more menu and reports the ones that failed", async () => {
    mocks.serversMap = {
      serena: makeServer("serena", { apps: { codex: true } }),
    };
    mocks.resync.mockResolvedValueOnce([
      { app: "claude", ok: true },
      { app: "codex", ok: false, error: "config.toml line 12" },
    ]);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.moreActions" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "mcpPage.resync" }),
    );

    await waitFor(() => expect(mocks.resync).toHaveBeenCalledWith(undefined));
    await waitFor(() =>
      expect(screen.getByText("mcpPage.failNoticeTitle")).toBeInTheDocument(),
    );
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "mcpPage.toast.resyncPartial",
      expect.anything(),
    );

    // 再来一次全部成功：通知条消失
    await waitForOverlayTransition();
    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.moreActions" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "mcpPage.resync" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("mcpPage.failNoticeTitle"),
      ).not.toBeInTheDocument(),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "mcpPage.toast.resynced",
      expect.anything(),
    );
  });

  it("opens the edit drawer from the pencil button", async () => {
    mocks.serversMap = {
      serena: makeServer("serena", { apps: { claude: true, hermes: true } }),
    };
    renderPanel();
    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.editAria" }),
    );
    expect(screen.getByTestId("mcp-drawer")).toHaveTextContent("serena");
  });

  it("deletes after confirming in the dialog", async () => {
    mocks.serversMap = {
      serena: makeServer("serena", { apps: { claude: true } }),
    };
    renderPanel();
    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.rowMoreAria" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "mcpPage.deleteEllipsis" }),
    );
    expect(screen.getByText("mcpPage.deleteBodyApps")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "common.delete" }),
    );
    await waitFor(() =>
      expect(mocks.deleteServer).toHaveBeenCalledWith("serena"),
    );
  });

  it("reports which servers an import added", async () => {
    mocks.serversMap = {};
    mocks.refetch.mockResolvedValue({
      data: {
        context7: makeServer("context7"),
        fetch: makeServer("fetch"),
      },
    });
    renderPanel();
    await userEvent.click(
      screen.getAllByRole("button", { name: "mcpPage.importFromApps" })[0],
    );
    await waitFor(() =>
      expect(screen.getByText("mcpPage.import.title")).toBeInTheDocument(),
    );
    expect(mocks.importServers).toHaveBeenCalled();
    expect(screen.getByText("mcpPage.import.added")).toBeInTheDocument();
  });

  it("locks navigation while the editor page is saving", async () => {
    const onBlocked = vi.fn();
    renderPanel(onBlocked, <PendingEditorSave />);
    expect(onBlocked).toHaveBeenLastCalledWith(false);
    await userEvent.click(
      screen.getByRole("button", { name: "start-editor-save" }),
    );
    await waitFor(() => expect(onBlocked).toHaveBeenLastCalledWith(true));
  });

  it("does not lock navigation just because the editor page is open", async () => {
    const onBlocked = vi.fn();
    mocks.serversMap = { alpha: makeServer("alpha") };
    renderPanel(onBlocked);
    expect(onBlocked).toHaveBeenLastCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: "mcpPage.add" }));
    expect(onBlocked).toHaveBeenLastCalledWith(false);
  });
});

describe("MCP local discovery", () => {
  const unmanaged = [
    { id: "alpha-local", apps: ["claude", "codex"] },
    { id: "beta-local", apps: ["gemini"] },
  ];

  beforeEach(() => {
    mocks.serversMap = { managed: makeServer("managed") };
    mocks.isLoading = false;
    mocks.isError = false;
    mocks.discoveryError = false;
    mocks.discovery = { servers: unmanaged, failedApps: [] };
    mocks.scan.mockReset().mockResolvedValue({ data: mocks.discovery });
    mocks.importServers.mockReset().mockResolvedValue(1);
    mocks.refetch.mockReset().mockResolvedValue({ data: mocks.serversMap });
  });

  it("discovers local MCPs and imports only the ones ticked in the dialog", async () => {
    renderPanel();
    expect(screen.getByText("mcpPage.discovery.available")).toBeInTheDocument();
    expect(rowNames()).toEqual(["managed"]);
    expect(
      screen.queryByRole("button", { name: /expand|group/i }),
    ).not.toBeInTheDocument();
    expect(mocks.importServers).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.discovery.review" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("alpha-local")).toBeInTheDocument();
    expect(within(dialog).getByText("beta-local")).toBeInTheDocument();
    expect(mocks.importServers).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByLabelText(/beta-local/));
    await userEvent.click(
      within(dialog).getByRole("button", { name: "mcpPage.discovery.submit" }),
    );
    await waitFor(() =>
      expect(mocks.importServers).toHaveBeenCalledWith(["alpha-local"]),
    );
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
  });

  it("hides the notice after Ignore until the unmanaged list changes", async () => {
    const view = renderPanel();
    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.discovery.ignore" }),
    );
    expect(
      screen.queryByText("mcpPage.discovery.available"),
    ).not.toBeInTheDocument();

    mocks.discovery = {
      servers: [...unmanaged, { id: "gamma-local", apps: ["claude"] }],
      failedApps: [],
    };
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <UnifiedMcpPanel />
      </QueryClientProvider>,
    );
    expect(screen.getByText("mcpPage.discovery.available")).toBeInTheDocument();
  });

  it("shows partial source failures while keeping local discovery available", () => {
    mocks.discovery = { servers: unmanaged, failedApps: ["codex"] };
    renderPanel();
    expect(screen.getByText("mcpPage.discovery.available")).toBeInTheDocument();
    expect(screen.getByText("mcpPage.discovery.partial")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "mcpPage.discovery.retry" }),
    ).toBeEnabled();
  });

  it("allows retrying a discovery failure without importing", async () => {
    mocks.discovery = { servers: [], failedApps: [] };
    mocks.discoveryError = true;
    renderPanel();
    expect(screen.getByText("mcpPage.discovery.failed")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "mcpPage.discovery.retry" }),
    );
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    expect(mocks.importServers).not.toHaveBeenCalled();
  });

  it("does not add discovery notices when everything is already managed", () => {
    mocks.discovery = { servers: [], failedApps: [] };
    renderPanel();
    expect(
      screen.queryByText("mcpPage.discovery.available"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("mcpPage.discovery.partial"),
    ).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["managed"]);
  });
  it("shows npm update status for rea, updates on click, and refreshes the row state", async () => {
    mocks.serversMap = {
      rea: makeServer("rea", {
        name: "rea",
        server: {
          command: "D:\\nodejs\\node.exe",
          args: [
            "C:\\Users\\b1497\\AppData\\Roaming\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs",
            "mcp",
          ],
          env: { JAVA_HOME: "D:\\DevTools\\jdk-17" },
        },
      }),
      alpha: makeServer("alpha"),
    };
    const initial: McpUpdateStatus = {
      serverId: "rea",
      supported: true,
      packageName: "rea-agents",
      installPath: "C:/Users/b1497/AppData/Roaming/npm/node_modules/rea-agents",
      currentVersion: "6.10.1",
      latestVersion: "6.11.0",
      updateAvailable: true,
      status: "update_available",
    };
    const updated: McpUpdateStatus = {
      ...initial,
      currentVersion: "6.11.0",
      updateAvailable: false,
      status: "up_to_date",
    };
    mocks.updateStates = {
      rea: {
        data: initial,
        isPending: false,
        isFetching: false,
        isError: false,
        error: null,
      },
    };
    mocks.updatePackage.mockImplementation(async () => {
      mocks.updateStates = {
        rea: {
          data: updated,
          isPending: false,
          isFetching: false,
          isError: false,
          error: null,
        },
      };
      return updated;
    });
    renderPanel();

    expect(await screen.findByText("版本")).toBeInTheDocument();
    expect(screen.getByText("可更新 1 个")).toBeInTheDocument();
    const row = screen
      .getByRole("list", { name: "mcpPage.listLabel" })
      .querySelectorAll("li")[0] as HTMLElement;
    expect(row).toHaveTextContent("rea-agents");
    expect(row.children[1]).toHaveClass("w-[9rem]");
    expect(within(row).getByText("6.10.1")).toBeInTheDocument();
    expect(within(row).getByText("有更新 6.11.0")).toBeInTheDocument();
    const updateButton = within(row).getByRole("button", {
      name: "更新 rea-agents 到 6.11.0",
    });
    expect(updateButton).toHaveTextContent("更新");
    expect(updateButton.parentElement).toHaveClass("w-[8.5rem]");
    expect(mocks.updateStatusHookCalls.at(-1)).toEqual({
      serverIds: ["rea", "alpha"],
      enabled: true,
    });
    const refreshButton = screen.getByRole("button", { name: "检查更新" });
    await userEvent.click(refreshButton);
    expect(mocks.refreshUpdateStatuses).toHaveBeenCalledTimes(1);

    // 普通 MCP 行版本列显示占位符，不显示更新状态/入口。
    const alphaRow = screen
      .getByRole("list", { name: "mcpPage.listLabel" })
      .querySelectorAll("li")[1] as HTMLElement;
    expect(within(alphaRow).getByText("—")).toBeInTheDocument();
    expect(within(alphaRow).queryByText(/有更新|已是最新|无法检测/)).toBeNull();
    expect(
      within(alphaRow).queryByRole("button", { name: /^更新 / }),
    ).toBeNull();
    expect(
      within(alphaRow).getByRole("button", { name: /mcpPage.editAria/ }),
    ).toBeInTheDocument();

    await userEvent.click(updateButton);
    await waitFor(() =>
      expect(mocks.updatePackage).toHaveBeenCalledWith("rea"),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "rea-agents 已更新到 6.11.0",
    );
    expect(await screen.findByText("已是最新")).toBeInTheDocument();
    expect(within(row).getByText("6.11.0")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "更新 rea-agents 到 6.11.0" }),
    ).not.toBeInTheDocument();
    // 更新按钮阻止冒泡，不打开编辑抽屉。
    expect(screen.queryByTestId("mcp-drawer")).not.toBeInTheDocument();
  });

  it("keeps the update status and reports an error toast when npm update fails", async () => {
    mocks.serversMap = { rea: makeServer("rea", { name: "rea" }) };
    mocks.updateStates = {
      rea: {
        data: {
          serverId: "rea",
          supported: true,
          packageName: "rea-agents",
          currentVersion: "6.10.1",
          latestVersion: "6.11.0",
          updateAvailable: true,
          status: "update_available",
        },
        isPending: false,
        isFetching: false,
        isError: false,
        error: null,
      },
    };
    mocks.updatePackage.mockRejectedValueOnce(new Error("npm install failed"));
    renderPanel();
    const button = await screen.findByRole("button", {
      name: "更新 rea-agents 到 6.11.0",
    });
    await userEvent.click(button);
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "更新 rea-agents 失败：npm install failed",
      ),
    );
    expect(screen.getByText("6.10.1")).toBeInTheDocument();
    expect(screen.getByText("有更新 6.11.0")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更新 rea-agents 到 6.11.0" }),
    ).toBeEnabled();
  });

  it("renders up-to-date, checking and unknown update states", async () => {
    mocks.serversMap = {
      latest: makeServer("latest"),
      checking: makeServer("checking"),
      unreachable: makeServer("unreachable"),
    };
    mocks.updateStates = {
      latest: {
        data: {
          serverId: "latest",
          supported: true,
          packageName: "latest-pkg",
          currentVersion: "2.0.0",
          latestVersion: "2.0.0",
          updateAvailable: false,
          status: "up_to_date",
        },
        isPending: false,
        isFetching: false,
        isError: false,
        error: null,
      },
      checking: {
        data: {
          serverId: "checking",
          supported: true,
          packageName: "checking-pkg",
          currentVersion: "1.0.0",
          latestVersion: "1.0.0",
          updateAvailable: false,
          status: "up_to_date",
        },
        isPending: false,
        isFetching: true,
        isError: false,
        error: null,
      },
      unreachable: {
        data: {
          serverId: "unreachable",
          supported: true,
          packageName: "unreachable-pkg",
          currentVersion: "1.0.0",
          latestVersion: "3.0.0",
          updateAvailable: false,
          status: "unknown",
          error: "npm registry 返回 HTTP 404",
        },
        isPending: false,
        isFetching: false,
        isError: false,
        error: null,
      },
    };
    renderPanel();
    const rows = screen
      .getByRole("list", { name: "mcpPage.listLabel" })
      .querySelectorAll("li");
    expect(
      within(rows[0] as HTMLElement).getByText("2.0.0"),
    ).toBeInTheDocument();
    expect(
      within(rows[0] as HTMLElement).getByText("已是最新"),
    ).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText("检测更新中…"),
    ).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText("1.0.0"),
    ).toBeInTheDocument();
    const unknown = within(rows[2] as HTMLElement).getByText("无法检测");
    expect(unknown).toHaveAttribute("title", "npm registry 返回 HTTP 404");
    expect(
      screen.queryByRole("button", { name: /^更新 / }),
    ).not.toBeInTheDocument();
  });
  it("auto-loads statuses on mount and shows pending state only for npm candidates", async () => {
    mocks.serversMap = {
      rea: makeServer("rea", {
        name: "rea",
        server: {
          command: "D:\\nodejs\\node.exe",
          args: [
            "C:\\Users\\b1497\\AppData\\Roaming\\npm\\node_modules\\rea-agents\\scripts\\rea.mjs",
            "mcp",
          ],
        },
      }),
      alpha: makeServer("alpha"),
    };
    mocks.updateStatusFetching = true;
    mocks.updateStates = {
      rea: {
        isPending: true,
        isFetching: true,
        isError: false,
        error: null,
      },
      alpha: {
        isPending: true,
        isFetching: true,
        isError: false,
        error: null,
      },
    };
    renderPanel();
    const rows = screen
      .getByRole("list", { name: "mcpPage.listLabel" })
      .querySelectorAll("li");
    expect(
      within(rows[0] as HTMLElement).getByText("检测更新中…"),
    ).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText("—")).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).queryByText("检测更新中…"),
    ).not.toBeInTheDocument();
    expect(mocks.updateStatusHookCalls.at(-1)).toEqual({
      serverIds: ["rea", "alpha"],
      enabled: true,
    });
    const refresh = screen.getByRole("button", { name: "检查更新" });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent("检查中...");
  });
});
