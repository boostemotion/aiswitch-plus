import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodexAuthSettings } from "@/components/settings/CodexAuthSettings";
import type { SettingsFormState } from "@/hooks/useSettings";

const mocks = vi.hoisted(() => ({
  repairCodexSessionVisibility: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  translate: vi.fn((key: string) => key),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: mocks.translate,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
    info: (...args: unknown[]) => mocks.toastInfo(...args),
  },
}));

vi.mock("@/lib/api", () => ({
  settingsApi: {
    hasCodexUnifyHistoryBackup: vi.fn().mockResolvedValue(false),
    restoreCodexUnifiedHistory: vi.fn(),
    repairCodexSessionVisibility: mocks.repairCodexSessionVisibility,
  },
}));

vi.mock("@/components/ui/toggle-row", () => ({
  ToggleRow: ({
    title,
    description,
  }: {
    title: string;
    description: string;
  }) => (
    <div>
      <p>{title}</p>
      <p>{description}</p>
    </div>
  ),
}));

vi.mock("@/components/ConfirmDialog", () => ({
  ConfirmDialog: ({
    isOpen,
    title,
    message,
    confirmText,
    onConfirm,
    onCancel,
  }: {
    isOpen: boolean;
    title: string;
    message: string;
    confirmText?: string;
    onConfirm: (checked: boolean) => void;
    onCancel: () => void;
  }) =>
    isOpen ? (
      <div role="dialog">
        <p>{title}</p>
        <p>{message}</p>
        <button type="button" onClick={() => onConfirm(false)}>
          {confirmText}
        </button>
        <button type="button" onClick={onCancel}>
          cancel
        </button>
      </div>
    ) : null,
}));

describe("CodexAuthSettings", () => {
  beforeEach(() => {
    mocks.repairCodexSessionVisibility.mockReset();
    mocks.translate.mockClear();
  });

  it("repairs history visibility after confirmation", async () => {
    mocks.repairCodexSessionVisibility.mockResolvedValue({
      targetProviderId: "custom",
      repairedJsonlFiles: 2,
      repairedStateRows: 3,
    });
    const onChange = vi.fn();

    render(
      <CodexAuthSettings
        settings={{} as SettingsFormState}
        onChange={onChange}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.repairCodexSessionVisibilityAction",
      }),
    );
    expect(
      screen.getByText("confirm.codexSessionVisibilityRepair.title"),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "confirm.codexSessionVisibilityRepair.confirm",
      }),
    );

    await waitFor(() =>
      expect(mocks.repairCodexSessionVisibility).toHaveBeenCalledTimes(1),
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "settings.repairCodexSessionVisibilityCompleted",
    );
    expect(mocks.translate).toHaveBeenCalledWith(
      "settings.repairCodexSessionVisibilityCompleted",
      { provider: "custom", files: 2, rows: 3 },
    );
  });
});
