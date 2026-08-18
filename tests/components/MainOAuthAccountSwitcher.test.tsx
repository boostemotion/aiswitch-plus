import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MainOAuthAccountSwitcher } from "@/components/MainOAuthAccountSwitcher";

const mocks = vi.hoisted(() => ({
  useCodexOauth: vi.fn(),
  useAntigravityOauth: vi.fn(),
  useCodexQuota: vi.fn(),
  useAntigravityQuota: vi.fn(),
}));

vi.mock("@/components/providers/forms/hooks/useCodexOauth", () => ({
  useCodexOauth: mocks.useCodexOauth,
}));

vi.mock("@/components/providers/forms/hooks/useAntigravityOauth", () => ({
  useAntigravityOauth: mocks.useAntigravityOauth,
}));

vi.mock("@/lib/query/subscription", () => ({
  useCodexOauthQuotaByAccountId: mocks.useCodexQuota,
  useAntigravityOauthQuotaByAccountId: mocks.useAntigravityQuota,
}));

vi.mock("@/components/SubscriptionQuotaFooter", () => ({
  SubscriptionQuotaView: () => null,
}));

const account = (id: string, login: string) => ({
  id,
  login,
  avatar_url: null,
  requires_reauth: false,
});

describe("MainOAuthAccountSwitcher", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useCodexQuota.mockReturnValue({
      data: undefined,
      isFetching: false,
      refetch: vi.fn(),
    });
    mocks.useAntigravityQuota.mockReturnValue({
      data: undefined,
      isFetching: false,
      refetch: vi.fn(),
    });
    mocks.useAntigravityOauth.mockReturnValue({
      accounts: [],
      defaultAccountId: null,
      isSettingDefaultAccount: false,
      isAddingAccount: false,
      addAccount: vi.fn(),
      setDefaultAccount: vi.fn(),
    });
  });

  it("renders Codex accounts as cards and switches by clicking a card", () => {
    const setDefaultAccount = vi.fn();
    const addAccount = vi.fn();
    mocks.useCodexOauth.mockReturnValue({
      accounts: [
        account("one", "one@example.com"),
        account("two", "two@example.com"),
      ],
      defaultAccountId: "one",
      isSettingDefaultAccount: false,
      isAddingAccount: false,
      addAccount,
      setDefaultAccount,
    });

    render(<MainOAuthAccountSwitcher provider="codex" />);

    expect(screen.getByText("one@example.com")).toBeInTheDocument();
    expect(screen.getByText("two@example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /添加 ChatGPT 账号/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText("two@example.com"));
    expect(setDefaultAccount).toHaveBeenCalledWith("two");

    fireEvent.click(screen.getByRole("button", { name: /添加 ChatGPT 账号/i }));
    expect(addAccount).toHaveBeenCalledOnce();
  });

  it("renders agy accounts with the same card layout", () => {
    const setDefaultAccount = vi.fn();
    mocks.useCodexOauth.mockReturnValue({
      accounts: [],
      defaultAccountId: null,
      isSettingDefaultAccount: false,
      isAddingAccount: false,
      addAccount: vi.fn(),
      setDefaultAccount: vi.fn(),
    });
    mocks.useAntigravityOauth.mockReturnValue({
      accounts: [account("agy-one", "agy@example.com")],
      defaultAccountId: "agy-one",
      isSettingDefaultAccount: false,
      isAddingAccount: false,
      addAccount: vi.fn(),
      setDefaultAccount,
    });

    render(<MainOAuthAccountSwitcher provider="antigravity" />);

    expect(screen.getByText("agy@example.com")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /添加 agy 账号/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("agy@example.com"));
    expect(setDefaultAccount).not.toHaveBeenCalled();
  });
});
