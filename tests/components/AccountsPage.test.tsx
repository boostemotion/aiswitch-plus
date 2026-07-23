import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccountsPage } from "@/components/accounts/AccountsPage";

vi.mock("@/components/settings/AuthCenterPanel", () => ({
  AuthCenterPanel: () => <div data-testid="account-management">accounts</div>,
}));

describe("AccountsPage", () => {
  it("composes the existing account-management surface once", () => {
    render(<AccountsPage />);

    expect(screen.getAllByTestId("account-management")).toHaveLength(1);
  });
});
