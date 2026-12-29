import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  FetchedModelPicker,
  normalizeModelSearchText,
} from "@/components/providers/forms/FetchedModelPicker";
import type { FetchedModel } from "@/lib/api/model-fetch";
import { createTestQueryClient } from "../utils/testQueryClient";

const models: FetchedModel[] = [
  { id: "kimi-k3.2-flash", ownedBy: "OpenDesign" },
  { id: "deepseek-v4.1-flash-1214", ownedBy: "深度求索" },
  { id: "glm-5.3-flash", ownedBy: "OpenDesign" },
];

function renderPicker(
  overrides: Partial<{ configuredModelIds: string[] }> = {},
) {
  const onApply = vi.fn();
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <FetchedModelPicker
        models={models}
        configuredModelIds={overrides.configuredModelIds ?? []}
        onApply={onApply}
        onFetch={vi.fn()}
        isFetching={false}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "providerForm.modelPicker.title" }),
  );
  return { onApply };
}

const search = () =>
  screen.getByRole("textbox", {
    name: "providerForm.searchModelPlaceholder",
  });

describe("FetchedModelPicker search normalization", () => {
  it("normalizes separators, repeated whitespace and case", () => {
    expect(normalizeModelSearchText(" Kimi  K3.2__Flash ")).toBe(
      "kimi k3 2 flash",
    );
    expect(normalizeModelSearchText("kimi-k3.2-flash")).toBe("kimi k3 2 flash");
    expect(normalizeModelSearchText("GLM-5.3_FLASH")).toBe("glm 5 3 flash");
  });

  it("matches display-style names with spaces, dots and different case", () => {
    renderPicker();
    fireEvent.change(search(), { target: { value: "Kimi K3.2 Flash" } });
    expect(
      screen.getByRole("checkbox", { name: "kimi-k3.2-flash" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "glm-5.3-flash" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "KIMI-K3.2_FLASH" } });
    expect(
      screen.getByRole("checkbox", { name: "kimi-k3.2-flash" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "deepseek-v4.1-flash-1214" }),
    ).not.toBeInTheDocument();

    // 原有大小写不敏感子串匹配仍有效。
    fireEvent.change(search(), { target: { value: "glm" } });
    expect(
      screen.getByRole("checkbox", { name: "glm-5.3-flash" }),
    ).toBeInTheDocument();
  });

  it("matches Chinese owner names and shows the empty state for no matches", () => {
    renderPicker();
    fireEvent.change(search(), { target: { value: "深度求索" } });
    expect(
      screen.getByRole("checkbox", { name: "deepseek-v4.1-flash-1214" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "kimi-k3.2-flash" }),
    ).not.toBeInTheDocument();

    fireEvent.change(search(), { target: { value: "不存在的模型 zzz" } });
    expect(
      screen.getByText("providerForm.searchModelEmpty"),
    ).toBeInTheDocument();
  });

  it("keeps selection and apply behavior after filtering", () => {
    const { onApply } = renderPicker();
    fireEvent.change(search(), { target: { value: "Kimi K3.2 Flash" } });
    const checkbox = screen.getByRole("checkbox", {
      name: "kimi-k3.2-flash",
    });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    fireEvent.click(
      screen.getByRole("button", { name: "providerForm.modelPicker.apply" }),
    );
    expect(onApply).toHaveBeenCalledWith({
      add: ["kimi-k3.2-flash"],
      remove: [],
    });
  });

  it("preserves configured models missing from the provider list", () => {
    renderPicker({ configuredModelIds: ["kimi-k3.2-flash-eco"] });
    const extra = screen.getByRole("checkbox", {
      name: "kimi-k3.2-flash-eco",
    });
    expect(extra).toBeChecked();
    expect(
      within(extra.closest("li") as HTMLElement).getByText(
        "kimi-k3.2-flash-eco",
      ),
    ).toBeInTheDocument();
  });
});
