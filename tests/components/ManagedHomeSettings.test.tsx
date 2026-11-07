import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ManagedHomeSettings } from "@/components/settings/ManagedHomeSettings";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), pickDirectory: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/lib/api", () => ({
  settingsApi: { pickDirectory: mocks.pickDirectory },
}));
vi.mock("@/lib/platform", () => ({
  isWindows: () => true,
  DRAG_REGION_ENABLED: true,
  DRAG_REGION_ATTR: {},
  DRAG_REGION_STYLE: {},
}));

describe("managed data directories", () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.pickDirectory.mockReset();
    mocks.invoke.mockResolvedValue({
      managed: false,
      needsMigration: true,
      targetDir: "D:/AI/test",
      currentDirs: ["C:/Users/test/native-data"],
      desktopCompatible: false,
    });
    mocks.pickDirectory.mockResolvedValue("D:/AI/selected");
  });

  it.each([
    ["pi", "Pi"],
    ["mcode", "MiniMax Code"],
    ["kimi", "Kimi Code"],
    ["dsh", "DeepSeek Harness"],
    ["omp", "Oh My Pi"],
    ["hermes", "Hermes"],
  ])(
    "migrates %s only after directory selection and confirmation",
    async (tool, name) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <ManagedHomeSettings />
        </QueryClientProvider>,
      );
      const label = await screen.findByText(name);
      const row = label.closest("div.px-4")! as HTMLElement;
      const button = within(row).getByRole("button", { name: "迁移" });
      await waitFor(() => expect(button).toBeEnabled());
      expect(
        within(row).getByText("C:/Users/test/native-data"),
      ).toBeInTheDocument();
      expect(screen.queryByText("D:/AI/test")).not.toBeInTheDocument();
      expect(mocks.invoke).toHaveBeenCalledWith("get_additional_home_status", {
        tool,
      });
      fireEvent.click(button);
      await screen.findByRole("button", { name: "开始迁移" });
      const dialog = screen.getByRole("dialog");
      expect(dialog).not.toHaveTextContent("Codex 会把");
      if (tool === "hermes") {
        expect(dialog).toHaveTextContent(
          "整体迁移整个 Hermes Home 和 Desktop 用户数据",
        );
      }
      expect(
        mocks.invoke.mock.calls.some(([command]) =>
          command.startsWith("prepare_"),
        ),
      ).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "开始迁移" }));
      await waitFor(() =>
        expect(mocks.invoke).toHaveBeenCalledWith("prepare_additional_home", {
          tool,
          targetDir: "D:/AI/selected",
          confirmMigration: true,
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    },
  );

  it("shows an absent directory without presenting a suggested target as its current path", async () => {
    mocks.invoke.mockResolvedValue({
      managed: false,
      needsMigration: false,
      targetDir: "D:/AI/test",
      currentDirs: [],
      desktopCompatible: false,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ManagedHomeSettings />
      </QueryClientProvider>,
    );
    await screen.findAllByText("尚未生成数据目录");
    expect(screen.queryByText("D:/AI/test")).not.toBeInTheDocument();
  });

  it("shows the detected Junction destination after migration", async () => {
    mocks.invoke.mockResolvedValue({
      managed: true,
      needsMigration: false,
      targetDir: "D:/AI/suggested",
      currentDirs: ["E:/actual/data"],
      desktopCompatible: false,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ManagedHomeSettings />
      </QueryClientProvider>,
    );
    await screen.findAllByText("E:/actual/data");
    expect(screen.queryByText("D:/AI/suggested")).not.toBeInTheDocument();
    expect(screen.getAllByText("· 已迁移")).toHaveLength(11);
  });
});
