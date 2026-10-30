import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SessionTrashButton } from "@/components/sessions/SessionTrashButton";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function renderTrash() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <button type="button">应用仍可操作</button>
      <SessionTrashButton />
    </QueryClientProvider>,
  );
}

describe("SessionTrashButton", () => {
  it("closes both dialogs after permanently deleting every trash entry", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "list_trashed_sessions") {
        return Promise.resolve([
          {
            id: "trash-a",
            providerId: "codex",
            sessionId: "session-a",
            sourcePath: "C:/sessions/a.jsonl",
            deletedAt: 1,
          },
        ]);
      }
      if (command === "delete_trashed_sessions") {
        return Promise.resolve([{ id: "trash-a", success: true }]);
      }
      return Promise.resolve([]);
    });

    renderTrash();
    fireEvent.click(screen.getByRole("button", { name: "废纸篓" }));
    await screen.findByText("session-a");
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    fireEvent.click(screen.getByRole("button", { name: "永久删除所选" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "common.confirm" }),
    );

    await waitFor(() =>
      expect(screen.queryByText("会话废纸篓")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "应用仍可操作" })).toBeEnabled();
  });

  it("keeps an explicit close action when the trash is empty", async () => {
    invoke.mockResolvedValue([]);
    renderTrash();
    fireEvent.click(screen.getByRole("button", { name: "废纸篓" }));
    await screen.findByText("废纸篓为空");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByText("会话废纸篓")).not.toBeInTheDocument(),
    );
  });

  it("keeps failed entries available after a partial permanent-delete failure", async () => {
    const entries = [
      {
        id: "trash-a",
        providerId: "codex",
        sessionId: "session-a",
        sourcePath: "C:/sessions/a.jsonl",
        deletedAt: 1,
      },
      {
        id: "trash-b",
        providerId: "codex",
        sessionId: "session-b",
        sourcePath: "C:/sessions/b.jsonl",
        deletedAt: 2,
      },
    ];
    let listCalls = 0;
    invoke.mockImplementation((command: string) => {
      if (command === "list_trashed_sessions") {
        listCalls += 1;
        return Promise.resolve(listCalls === 1 ? entries : [entries[1]]);
      }
      if (command === "delete_trashed_sessions")
        return Promise.resolve([
          { id: "trash-a", success: true },
          { id: "trash-b", success: false, error: "文件正被占用" },
        ]);
      return Promise.resolve([]);
    });

    renderTrash();
    fireEvent.click(screen.getByRole("button", { name: "废纸篓" }));
    await screen.findByText("session-a");
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    fireEvent.click(screen.getByRole("button", { name: "永久删除所选" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "common.confirm" }),
    );

    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("delete_trashed_sessions", {
        items: [{ id: "trash-a" }, { id: "trash-b" }],
      }),
    );
    expect(screen.getByText("会话废纸篓")).toBeInTheDocument();
    expect(screen.getByText("session-b")).toBeInTheDocument();
    expect(screen.queryByText("session-a")).not.toBeInTheDocument();
  });
});
