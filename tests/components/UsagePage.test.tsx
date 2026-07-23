import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UsagePage } from "@/components/usage/UsagePage";

const updateSettingsMock = vi.hoisted(() => vi.fn());
const autoSaveSettingsMock = vi.hoisted(() => vi.fn());
const toastErrorMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: string) => fallback ?? "Save failed",
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: toastErrorMock },
}));

vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: { usageDashboardRefreshIntervalMs: 30000 },
    updateSettings: updateSettingsMock,
    autoSaveSettings: autoSaveSettingsMock,
  }),
}));

vi.mock("@/components/usage/UsageDashboard", () => ({
  UsageDashboard: ({
    refreshIntervalMs,
    onRefreshIntervalChange,
  }: {
    refreshIntervalMs?: number;
    onRefreshIntervalChange: (next: number) => Promise<boolean>;
  }) => (
    <div>
      <output data-testid="refresh-interval">{refreshIntervalMs}</output>
      <button onClick={() => void onRefreshIntervalChange(5000)} type="button">
        save-5000
      </button>
    </div>
  ),
}));

describe("UsagePage", () => {
  beforeEach(() => {
    updateSettingsMock.mockReset();
    autoSaveSettingsMock.mockReset();
    toastErrorMock.mockReset();
  });

  it("passes the saved refresh interval to the dashboard", () => {
    render(<UsagePage />);

    expect(screen.getByTestId("refresh-interval")).toHaveTextContent("30000");
  });

  it("persists a changed refresh interval", async () => {
    autoSaveSettingsMock.mockResolvedValue({ requiresRestart: false });
    render(<UsagePage />);

    fireEvent.click(screen.getByRole("button", { name: "save-5000" }));

    await waitFor(() =>
      expect(autoSaveSettingsMock).toHaveBeenCalledWith({
        usageDashboardRefreshIntervalMs: 5000,
      }),
    );
    expect(updateSettingsMock).toHaveBeenCalledTimes(1);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("rolls back a changed interval when persistence fails", async () => {
    autoSaveSettingsMock.mockResolvedValue(null);
    render(<UsagePage />);

    fireEvent.click(screen.getByRole("button", { name: "save-5000" }));

    await waitFor(() => expect(updateSettingsMock).toHaveBeenCalledTimes(2));
    expect(updateSettingsMock).toHaveBeenNthCalledWith(1, {
      usageDashboardRefreshIntervalMs: 5000,
    });
    expect(updateSettingsMock).toHaveBeenNthCalledWith(2, {
      usageDashboardRefreshIntervalMs: 30000,
    });
    expect(toastErrorMock).toHaveBeenCalledOnce();
  });
});
