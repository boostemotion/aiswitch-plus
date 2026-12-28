import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setBackgroundColor = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setBackgroundColor }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

type Theme = "light" | "dark" | "system";

async function renderWithTheme(defaultTheme: Theme) {
  vi.resetModules();
  const { ThemeProvider, useTheme } = await import(
    "@/components/theme-provider"
  );
  function Probe() {
    const { theme, setTheme } = useTheme();
    return (
      <div>
        <span>{theme}</span>
        <button onClick={() => setTheme("light")}>set-light</button>
        <button onClick={() => setTheme("dark")}>set-dark</button>
        <button onClick={() => setTheme("system")}>set-system</button>
      </div>
    );
  }
  return render(
    <ThemeProvider defaultTheme={defaultTheme}>
      <Probe />
    </ThemeProvider>,
  );
}

describe("ThemeProvider native window background", () => {
  beforeEach(() => {
    setBackgroundColor.mockClear();
    document.documentElement.className = "";
    window.matchMedia ??= vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("applies the light background on first render", async () => {
    await renderWithTheme("light");
    await waitFor(() =>
      expect(setBackgroundColor).toHaveBeenCalledWith("#ffffff"),
    );
  });

  it("syncs even when the matching class is already on <html>", async () => {
    document.documentElement.classList.add("light");
    await renderWithTheme("light");
    await waitFor(() =>
      expect(setBackgroundColor).toHaveBeenCalledWith("#ffffff"),
    );
  });

  it("switches to the dark background and dedupes repeat calls", async () => {
    await renderWithTheme("light");
    await waitFor(() =>
      expect(setBackgroundColor).toHaveBeenCalledWith("#ffffff"),
    );
    setBackgroundColor.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "set-dark" }));
    await waitFor(() =>
      expect(setBackgroundColor).toHaveBeenCalledWith("#1c1c1e"),
    );
    const callsAfterDark = setBackgroundColor.mock.calls.length;

    // 再次选同一主题（组件内主题不变）不应重复调用。
    fireEvent.click(screen.getByRole("button", { name: "set-dark" }));
    expect(setBackgroundColor.mock.calls.length).toBe(callsAfterDark);
  });

  it("uses the dark background under the system theme when the OS is dark", async () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as typeof window.matchMedia;
    await renderWithTheme("system");
    await waitFor(() =>
      expect(setBackgroundColor).toHaveBeenCalledWith("#1c1c1e"),
    );
  });
});
