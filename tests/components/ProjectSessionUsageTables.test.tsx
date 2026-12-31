import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ProjectUsageTable,
  SessionUsageTable,
} from "@/components/usage/ProjectSessionUsageTables";
import type { ProjectUsageRow, SessionUsageRow } from "@/types/usage";

const translations: Record<string, string> = {
  "usage.breakdown.unknownProject": "Unknown project",
  "usage.breakdown.unknownSession": "Unknown session",
  "usage.breakdown.unpricedRequests": "{{count}} unpriced requests",
  "usage.breakdown.project": "Project",
  "usage.breakdown.session": "Session",
  "usage.breakdown.sessionCount": "Sessions",
  "usage.breakdown.apps": "Apps",
  "usage.breakdown.providers": "Providers",
  "usage.breakdown.models": "Models",
  "usage.breakdown.lastUsed": "Last Used",
  "usage.breakdown.loadFailed": "Failed to load usage details",
  "usage.breakdown.retry": "Retry",
  "usage.breakdown.refresh": "Refresh",
  "usage.breakdown.toggleProject":
    "Expand or collapse sessions for {{project}}",
  "usage.breakdown.noSessionsInProject": "No session details for this project",
  "usage.projectStats": "Project Usage",
  "usage.sessionStats": "Session Usage",
  "usage.unpriced": "Unpriced",
  "usage.noData": "No data",
  "usage.requests": "Requests",
  "usage.tokens": "Tokens",
  "usage.cost": "Cost",
  "usage.inputTokens": "Input",
  "usage.outputTokens": "Output",
  "usage.cacheReadTokens": "Cache Hit",
  "usage.cacheWriteCost": "Cache Creation",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const raw = translations[key] ?? key;
      return raw.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
        String(options?.[name] ?? ""),
      );
    },
    i18n: { resolvedLanguage: "en", language: "en" },
  }),
}));

vi.mock("@/hooks/useMoneyFormat", () => ({
  useMoneyFormat: () => ({
    currency: "USD",
    rate: 1,
    money: (usd: unknown, digits: number, fallback = "--") => {
      const num = Number(usd);
      return Number.isFinite(num) ? `$${num.toFixed(digits)}` : fallback;
    },
    moneyTitle: (usd: unknown, digits: number) =>
      `$${Number(usd).toFixed(digits)}`,
    moneyCompact: (usd: number) => `$${usd.toFixed(3)}`,
    moneyShort: (usd: unknown) => `$${Number(usd).toFixed(2)}`,
    moneyTick: (value: unknown) => `$${String(value)}`,
    usdHint: () => undefined,
  }),
}));

const BASE_TIME = 1_700_000_000;

const projectRow = (
  overrides: Partial<ProjectUsageRow> = {},
): ProjectUsageRow => ({
  projectDir: "/Users/alice/projAlpha",
  sessionCount: 2,
  appTypes: ["pi", "codex"],
  providers: ["tokey"],
  models: ["auto/kimi-k3.2-flash"],
  requestCount: 4,
  successRate: 100,
  inputTokens: 800_000,
  outputTokens: 150_000,
  cacheReadTokens: 40_000,
  cacheCreationTokens: 10_000,
  totalTokens: 950_000,
  realTotalTokens: 1_000_000,
  cacheHitRate: 0.04,
  totalCost: "2.500000",
  unpriced: false,
  costKnown: true,
  unpricedRequestCount: 0,
  lastUsedAt: BASE_TIME + 100,
  dataSources: ["pi_session", "codex_session"],
  ...overrides,
});

const sessionRow = (
  overrides: Partial<SessionUsageRow> = {},
): SessionUsageRow => ({
  appType: "pi",
  sessionId: "session-alpha-1",
  projectDir: "/Users/alice/projAlpha",
  title: "Alpha run",
  providers: ["tokey"],
  models: ["auto/kimi-k3.2-flash"],
  requestCount: 3,
  successRate: 100,
  inputTokens: 700_000,
  outputTokens: 120_000,
  cacheReadTokens: 30_000,
  cacheCreationTokens: 5_000,
  totalTokens: 820_000,
  realTotalTokens: 855_000,
  cacheHitRate: 0.04,
  totalCost: "1.250000",
  unpriced: false,
  costKnown: true,
  unpricedRequestCount: 0,
  lastUsedAt: BASE_TIME + 50,
  dataSources: ["pi_session"],
  ...overrides,
});

const projects: ProjectUsageRow[] = [
  projectRow(),
  projectRow({
    projectDir: "/Users/alice/projBeta",
    sessionCount: 1,
    appTypes: ["claude"],
    providers: ["relay"],
    models: ["claude-x"],
    requestCount: 1,
    inputTokens: 600,
    outputTokens: 400,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 1_000,
    realTotalTokens: 1_000,
    totalCost: "0.000000",
    unpriced: true,
    costKnown: false,
    unpricedRequestCount: 3,
    lastUsedAt: BASE_TIME + 300,
  }),
  projectRow({
    projectDir: null,
    sessionCount: 0,
    appTypes: ["codex"],
    providers: [],
    models: [],
    requestCount: 5,
    totalTokens: 3_000,
    realTotalTokens: 3_000,
    totalCost: "0.500000",
    lastUsedAt: 0,
  }),
];

const sessions: SessionUsageRow[] = [
  sessionRow(),
  sessionRow({
    title: "Alpha second",
    sessionId: "session-alpha-2",
    lastUsedAt: BASE_TIME + 20,
    totalCost: "0.300000",
    realTotalTokens: 200_000,
    requestCount: 1,
  }),
  sessionRow({
    projectDir: "/Users/alice/projBeta",
    appType: "claude",
    sessionId: "session-beta-1",
    title: "Beta run",
    providers: ["relay"],
    models: ["claude-x"],
    totalCost: "0.000000",
    unpriced: true,
    costKnown: false,
    unpricedRequestCount: 3,
    realTotalTokens: 1_000,
    requestCount: 1,
    lastUsedAt: BASE_TIME + 300,
  }),
  sessionRow({
    projectDir: null,
    appType: "codex",
    sessionId: "",
    title: "",
    providers: [],
    models: [],
    totalCost: "0.250000",
    realTotalTokens: 2_000,
    requestCount: 2,
    lastUsedAt: 0,
  }),
];

const projectRowTexts = () =>
  within(screen.getByRole("table", { name: "Project Usage" }))
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");

const sessionRowTexts = () =>
  within(screen.getByRole("table", { name: "Session Usage" }))
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.textContent ?? "");

describe("ProjectUsageTable", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows project summaries, unpriced costs, unknown projects, and expands matching sessions", () => {
    const onOpenSession = vi.fn();
    render(
      <ProjectUsageTable
        rows={projects}
        sessions={sessions}
        isLoading={false}
        isError={false}
        onRetry={vi.fn()}
        onOpenSession={onOpenSession}
      />,
    );

    expect(screen.getByText("~/projAlpha")).toBeInTheDocument();
    expect(screen.getByText("~/projBeta")).toBeInTheDocument();
    expect(screen.getByText("Unknown project")).toBeInTheDocument();
    expect(screen.getByText("$2.50")).toBeInTheDocument();
    expect(screen.getByText("Unpriced")).toBeInTheDocument();
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
    expect(screen.getByText("1M")).toBeInTheDocument();
    expect(screen.getAllByText("tokey").length).toBeGreaterThan(0);
    expect(screen.getAllByText("auto/kimi-k3.2-flash").length).toBeGreaterThan(
      0,
    );

    const alphaToggle = screen.getByRole("button", {
      name: "Expand or collapse sessions for ~/projAlpha",
    });
    expect(alphaToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(alphaToggle);
    expect(alphaToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Alpha run")).toBeInTheDocument();
    expect(screen.getByText("Alpha second")).toBeInTheDocument();
    expect(screen.queryByText("Beta run")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Alpha run" }));
    expect(onOpenSession).toHaveBeenCalledWith({
      appId: "pi",
      sessionId: "session-alpha-1",
      projectDir: "/Users/alice/projAlpha",
    });
    expect(screen.getByText("session-alpha-1")).toBeInTheDocument();

    const unknownToggle = screen.getByRole("button", {
      name: "Expand or collapse sessions for Unknown project",
    });
    fireEvent.click(unknownToggle);
    expect(screen.getByText("Unknown session")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Unknown session" }),
    ).not.toBeInTheDocument();
  });

  it("sorts projects by last used, cost, and tokens", () => {
    render(
      <ProjectUsageTable
        rows={projects}
        sessions={sessions}
        isLoading={false}
        isError={false}
        onRetry={vi.fn()}
      />,
    );

    // 默认最近使用倒序：Beta (300) → Alpha (100) → Unknown (0)
    expect(projectRowTexts()[0]).toContain("~/projBeta");
    expect(projectRowTexts()[1]).toContain("~/projAlpha");
    expect(projectRowTexts()[2]).toContain("Unknown project");

    fireEvent.click(screen.getByRole("button", { name: "Cost" }));
    // 费用倒序：Alpha $2.50 → Unknown $0.50 → Beta unpriced(0)
    expect(projectRowTexts()[0]).toContain("~/projAlpha");
    expect(projectRowTexts()[1]).toContain("Unknown project");
    expect(projectRowTexts()[2]).toContain("~/projBeta");

    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    // 用量倒序：Alpha 1M → Unknown 3,000 → Beta 1,000
    expect(projectRowTexts()[0]).toContain("~/projAlpha");
    expect(projectRowTexts()[1]).toContain("Unknown project");
    expect(projectRowTexts()[2]).toContain("~/projBeta");

    fireEvent.click(screen.getByRole("button", { name: "Last Used" }));
    expect(projectRowTexts()[0]).toContain("~/projBeta");
  });

  it("shows loading, error with retry, empty, and session-detail states", () => {
    const onRetry = vi.fn();
    const { container, rerender } = render(
      <ProjectUsageTable
        rows={[]}
        sessions={[]}
        isLoading
        isError={false}
        onRetry={onRetry}
      />,
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();

    rerender(
      <ProjectUsageTable
        rows={[]}
        sessions={[]}
        isLoading={false}
        isError
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Failed to load usage details",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <ProjectUsageTable
        rows={[]}
        sessions={[]}
        isLoading={false}
        isError={false}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText("No data")).toBeInTheDocument();

    rerender(
      <ProjectUsageTable
        rows={[projectRow()]}
        sessions={[]}
        isLoading={false}
        isError={false}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Expand or collapse sessions for ~/projAlpha",
      }),
    );
    expect(
      screen.getByText("No session details for this project"),
    ).toBeInTheDocument();
  });
});

describe("SessionUsageTable", () => {
  it("shows session titles, short fallback ids, unpriced costs, and opens sessions", () => {
    const onOpenSession = vi.fn();
    render(
      <SessionUsageTable
        rows={[
          sessionRow(),
          sessionRow({
            title: "",
            sessionId: "sess-fallback-1234567890",
            totalCost: "0.400000",
            lastUsedAt: BASE_TIME + 10,
          }),
          sessionRow({
            title: "Beta run",
            appType: "claude",
            sessionId: "session-beta-1",
            projectDir: "/Users/alice/projBeta",
            totalCost: "0.000000",
            unpriced: true,
            costKnown: false,
            unpricedRequestCount: 3,
            lastUsedAt: BASE_TIME + 20,
          }),
          sessionRow({
            title: "",
            sessionId: "",
            appType: "codex",
            projectDir: null,
            totalCost: "0.000000",
            unpriced: false,
            costKnown: true,
            lastUsedAt: 0,
          }),
        ]}
        isLoading={false}
        isError={false}
        onRetry={vi.fn()}
        onOpenSession={onOpenSession}
      />,
    );

    expect(screen.getByText("Alpha run")).toBeInTheDocument();
    expect(screen.getByText("sess-fal…7890")).toBeInTheDocument();
    expect(screen.getByText("Unknown session")).toBeInTheDocument();
    expect(screen.getByText("Unpriced")).toBeInTheDocument();
    expect(screen.getByText("~/projBeta")).toBeInTheDocument();
    expect(screen.getByText("Unknown project")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Alpha run" }));
    expect(onOpenSession).toHaveBeenCalledWith({
      appId: "pi",
      sessionId: "session-alpha-1",
      projectDir: "/Users/alice/projAlpha",
    });
    expect(
      screen.queryByRole("button", { name: "Unknown session" }),
    ).not.toBeInTheDocument();
  });

  it("sorts sessions by cost, tokens, and last used", () => {
    render(
      <SessionUsageTable
        rows={sessions}
        isLoading={false}
        isError={false}
        onRetry={vi.fn()}
      />,
    );

    expect(sessionRowTexts()[0]).toContain("Beta run");
    expect(sessionRowTexts()[1]).toContain("Alpha run");
    expect(sessionRowTexts()[2]).toContain("Alpha second");
    expect(sessionRowTexts()[3]).toContain("Unknown session");

    fireEvent.click(screen.getByRole("button", { name: "Cost" }));
    expect(sessionRowTexts()[0]).toContain("Alpha run");
    expect(sessionRowTexts()[1]).toContain("Alpha second");
    expect(sessionRowTexts()[2]).toContain("$0.25");
    expect(sessionRowTexts()[3]).toContain("Beta run");

    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    expect(sessionRowTexts()[0]).toContain("Alpha run");
    expect(sessionRowTexts()[1]).toContain("Alpha second");
    expect(sessionRowTexts()[2]).toContain("Codex");
  });

  it("shows error with retry and empty state", () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <SessionUsageTable
        rows={[]}
        isLoading={false}
        isError
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Failed to load usage details",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <SessionUsageTable
        rows={[]}
        isLoading={false}
        isError={false}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByText("No data")).toBeInTheDocument();
  });
});
