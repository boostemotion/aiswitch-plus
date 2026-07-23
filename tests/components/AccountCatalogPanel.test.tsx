import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountCatalogPanel } from "@/components/settings/AccountCatalogPanel";
import type { AccountImportPreview, AccountSummary } from "@/lib/api/accounts";

const selectImport = vi.fn();
const cancelPreview = vi.fn();
const confirmPreview = vi.fn();
const removeAccount = vi.fn();
const checkHealth = vi.fn();

type CatalogState = {
  accounts: AccountSummary[];
  isLoadingAccounts: boolean;
  isAccountsError: boolean;
  preview: AccountImportPreview | null;
  selectImport: () => void;
  cancelPreview: () => void;
  confirmPreview: (ownershipAttested: boolean) => void;
  removeAccount: (accountId: string) => void;
  checkHealth: (accountId: string) => void;
  isSelectingImport: boolean;
  isCancellingPreview: boolean;
  isConfirmingImport: boolean;
  isManagingAccount: boolean;
  removingAccountId: string | null;
  checkingAccountId: string | null;
  operationError: boolean;
};

let catalogState: CatalogState;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string; count?: number }) =>
      values?.name
        ? `${key}:${values.name}`
        : values?.count !== undefined
          ? `${key}:${values.count}`
          : key,
  }),
}));

vi.mock("sonner", () => ({
  toast: { error: () => undefined },
}));

vi.mock("@/components/settings/useAccountCatalog", () => ({
  useAccountCatalog: () => catalogState,
}));

function createCatalogState(
  overrides: Partial<CatalogState> = {},
): CatalogState {
  return {
    accounts: [] as AccountSummary[],
    isLoadingAccounts: false,
    isAccountsError: false,
    preview: null as AccountImportPreview | null,
    selectImport,
    cancelPreview,
    confirmPreview,
    removeAccount,
    checkHealth,
    isSelectingImport: false,
    isCancellingPreview: false,
    isConfirmingImport: false,
    isManagingAccount: false,
    removingAccountId: null as string | null,
    checkingAccountId: null as string | null,
    operationError: false,
    ...overrides,
  };
}

const preview: AccountImportPreview = {
  previewId: "preview-1",
  sourceLabel: "secret-source-file.json",
  sourceFormat: "json",
  expiresAt: Math.floor(Date.now() / 1000) + 10 * 60,
  validCount: 1,
  invalidCount: 1,
  duplicateCount: 0,
  rows: [
    {
      row: 1,
      appType: "codex",
      displayName: "Codex account",
      identifierHint: "u•••@example.test",
      credentialKind: "access_token",
      credentialPresent: true,
      duplicate: false,
      error: null,
    },
    {
      row: 2,
      appType: null,
      displayName: null,
      identifierHint: null,
      credentialKind: null,
      credentialPresent: false,
      duplicate: false,
      error: "invalid_record",
    },
  ],
};

const unsupportedAccount: AccountSummary = {
  id: "account-unsupported",
  appType: "opencode",
  credentialKind: "api_key",
  displayName: "OpenCode account",
  identifierHint: null,
  endpointConfigured: false,
  ownershipAttested: true,
  createdAt: 1_700_000_000,
  lastHealthCheck: null,
};

describe("AccountCatalogPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalogState = createCatalogState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps import metadata and invalid-row detail redacted", () => {
    const unsafePreview: AccountImportPreview = {
      ...preview,
      rows: [
        preview.rows[0],
        {
          ...preview.rows[1],
          error: "credential leaked by parser" as "invalid_record",
        },
      ],
    };
    catalogState = createCatalogState({ preview: unsafePreview });

    render(<AccountCatalogPanel />);

    expect(
      screen.getByText("settings.authCenter.accountCatalog.invalidRecord"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("secret-source-file.json"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("credential leaked by parser"),
    ).not.toBeInTheDocument();
  });

  it("requires attestation before confirmation and passes it explicitly", () => {
    catalogState = createCatalogState({ preview });

    render(<AccountCatalogPanel />);

    const confirmButton = screen.getByRole("button", {
      name: "settings.authCenter.accountCatalog.confirmImport",
    });
    expect(confirmButton).toBeDisabled();

    fireEvent.click(
      screen.getByLabelText("settings.authCenter.accountCatalog.attestation"),
    );
    expect(confirmButton).toBeEnabled();

    fireEvent.click(confirmButton);
    expect(confirmPreview).toHaveBeenCalledWith(true);
  });

  it("automatically cancels an expired preview", () => {
    const now = Date.now();
    vi.useFakeTimers({ now });
    catalogState = createCatalogState({
      preview: {
        ...preview,
        expiresAt: Math.floor(now / 1000) - 1,
      },
    });

    const rendered = render(<AccountCatalogPanel />);

    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(cancelPreview).toHaveBeenCalledTimes(1);

    const retryCancelPreview = vi.fn();
    catalogState = {
      ...catalogState,
      cancelPreview: retryCancelPreview,
    };
    rendered.rerender(<AccountCatalogPanel />);

    act(() => {
      vi.runOnlyPendingTimers();
    });

    expect(retryCancelPreview).not.toHaveBeenCalled();
  });

  it("does not offer a manual check for unsupported account types", () => {
    catalogState = createCatalogState({ accounts: [unsupportedAccount] });

    render(<AccountCatalogPanel />);

    expect(
      screen.getByText("settings.authCenter.accountCatalog.healthUnavailable"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "settings.authCenter.accountCatalog.checkOne:OpenCode account",
      }),
    ).not.toBeInTheDocument();
  });

  it("serializes account removal and health-check actions", () => {
    const account: AccountSummary = {
      ...unsupportedAccount,
      id: "account-codex",
      appType: "codex",
      displayName: "Codex account",
    };
    catalogState = createCatalogState({
      accounts: [account],
      isManagingAccount: true,
      checkingAccountId: account.id,
    });

    render(<AccountCatalogPanel />);

    expect(
      screen.getByRole("button", {
        name: "settings.authCenter.accountCatalog.checkOne:Codex account",
      }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: "settings.authCenter.accountCatalog.remove:Codex account",
      }),
    ).toBeDisabled();
  });
});
