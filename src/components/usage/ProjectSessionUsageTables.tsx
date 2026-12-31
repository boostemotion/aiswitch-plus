import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import type { TFunction } from "i18next";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { shortenHomePath } from "@/components/sessions/utils";
import type { AppId } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useMoneyFormat } from "@/hooks/useMoneyFormat";
import type { ProjectUsageRow, SessionUsageRow } from "@/types/usage";
import {
  fmtInt,
  formatTokensCompact,
  getLocaleFromLanguage,
  getResolvedLang,
  parseFiniteNumber,
} from "./format";
import { getUsageProviderLabel, usageProviderTitle } from "./providerLabel";
import { TablePagination, useClientPagination } from "./TablePagination";
import { usageTable } from "./usageTable";

export interface SessionOpenTarget {
  appId: string;
  sessionId: string;
  projectDir?: string;
}

export type OnOpenUsageSession = (target: SessionOpenTarget) => void;

const UNKNOWN_PROJECT_KEY = "__unknown_project__";

type BreakdownSortKey = "name" | "requests" | "cost" | "tokens" | "lastUsed";
type BreakdownSortDirection = "asc" | "desc";

interface BreakdownSort {
  key: BreakdownSortKey;
  direction: BreakdownSortDirection;
}

const DEFAULT_BREAKDOWN_SORT: BreakdownSort = {
  key: "lastUsed",
  direction: "desc",
};

const FIRST_SORT_DIRECTION: Record<BreakdownSortKey, BreakdownSortDirection> = {
  name: "asc",
  requests: "desc",
  cost: "desc",
  tokens: "desc",
  lastUsed: "desc",
};

interface BreakdownSortRow {
  requestCount: number;
  totalCost: string;
  realTotalTokens: number;
  lastUsedAt: number;
}

const isKnownAppId = (appType: string): appType is AppId =>
  appType in APP_DISPLAY_NAME;

const appDisplayName = (appType: string) =>
  isKnownAppId(appType) ? APP_DISPLAY_NAME[appType] : appType;

const pad2 = (value: number) => String(value).padStart(2, "0");
const isSameLocalDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

const formatLogTime = (createdAt: number, now = new Date()) => {
  const date = new Date(createdAt * 1000);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (isSameLocalDay(date, now)) {
    return `${clock}:${pad2(date.getSeconds())}`;
  }
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clock}`;
};

const formatLogFullTime = (createdAt: number) => {
  const date = new Date(createdAt * 1000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds(),
  )}`;
};

const projectKeyOf = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
};

const projectLabelOf = (value: string | null | undefined, t: TFunction) => {
  const key = projectKeyOf(value);
  return key ? shortenHomePath(key) : t("usage.breakdown.unknownProject");
};

const shortSessionId = (value: string) =>
  value.length > 12 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;

const shortTime = (lastUsedAt: number, now: Date) =>
  lastUsedAt > 0 ? formatLogTime(lastUsedAt, now) : "—";

function sortValueOf(
  row: BreakdownSortRow,
  key: Exclude<BreakdownSortKey, "name">,
): number | null {
  switch (key) {
    case "requests":
      return row.requestCount;
    case "cost":
      return parseFiniteNumber(row.totalCost);
    case "tokens":
      return row.realTotalTokens;
    case "lastUsed":
      return row.lastUsedAt > 0 ? row.lastUsedAt : null;
  }
}

function sortBreakdownRows<T extends BreakdownSortRow>(
  rows: readonly T[],
  sort: BreakdownSort,
  getName: (row: T) => string,
): T[] {
  const sign = sort.direction === "asc" ? 1 : -1;
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  const byName = (a: T, b: T) => collator.compare(getName(a), getName(b));
  const tieBreak = (a: T, b: T) =>
    b.lastUsedAt - a.lastUsedAt ||
    b.realTotalTokens - a.realTotalTokens ||
    b.requestCount - a.requestCount ||
    byName(a, b);

  return [...rows].sort((a, b) => {
    if (sort.key === "name") {
      return sign * byName(a, b) || tieBreak(a, b);
    }
    const va = sortValueOf(a, sort.key);
    const vb = sortValueOf(b, sort.key);
    if (va == null || vb == null) {
      if (va == null && vb == null) return tieBreak(a, b);
      return va == null ? 1 : -1;
    }
    return sign * (va - vb) || tieBreak(a, b);
  });
}

function nextSort(
  current: BreakdownSort,
  key: BreakdownSortKey,
): BreakdownSort {
  if (current.key !== key) {
    return { key, direction: FIRST_SORT_DIRECTION[key] };
  }
  return {
    key,
    direction: current.direction === "asc" ? "desc" : "asc",
  };
}

function BreakdownHeader({
  sortKey,
  sort,
  onSort,
  className,
  children,
}: {
  sortKey: BreakdownSortKey;
  sort: BreakdownSort;
  onSort: (key: BreakdownSortKey) => void;
  className?: string;
  children: React.ReactNode;
}) {
  const active = sort.key === sortKey;
  const Icon = sort.direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      className={cn(usageTable.th, className)}
      aria-sort={
        active
          ? sort.direction === "asc"
            ? "ascending"
            : "descending"
          : undefined
      }
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="-mx-1 inline-flex cursor-pointer items-center gap-1 rounded-[4px] px-1 font-medium transition-colors hover:text-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
        {active && (
          <Icon
            aria-hidden="true"
            className="h-3 w-3 text-fg-3"
            strokeWidth={2}
          />
        )}
      </button>
    </th>
  );
}

function AppSummary({ appTypes }: { appTypes: readonly string[] }) {
  const apps = appTypes.filter(Boolean);
  if (apps.length === 0) return <span className="text-fg-3">—</span>;
  const labels = apps.map(appDisplayName);
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5"
      title={labels.join(", ")}
    >
      <span className="inline-flex shrink-0 items-center gap-0.5">
        {apps
          .slice(0, 3)
          .map((app) =>
            isKnownAppId(app) ? (
              <AppGlyph key={app} app={app as AppId} size={14} />
            ) : null,
          )}
      </span>
      <span className="max-w-[160px] truncate">{labels.join(", ")}</span>
    </span>
  );
}

function providerSummary(providers: readonly string[], t: TFunction) {
  const labels = providers
    .filter(Boolean)
    .map((name) => getUsageProviderLabel(name, t));
  if (labels.length === 0) {
    return { text: "—", title: undefined, empty: true };
  }
  const names = labels.map((label) => label.shortLabel);
  return {
    text: names.join(", "),
    title: labels.map((label) => usageProviderTitle(label)).join("\n"),
    empty: false,
  };
}

function TokenCell({
  row,
  locale,
}: {
  row: Pick<
    SessionUsageRow | ProjectUsageRow,
    | "realTotalTokens"
    | "inputTokens"
    | "outputTokens"
    | "cacheReadTokens"
    | "cacheCreationTokens"
  >;
  locale: string;
}) {
  const { t } = useTranslation();
  const title = [
    `${t("usage.inputTokens")}: ${fmtInt(row.inputTokens, locale)}`,
    `${t("usage.outputTokens")}: ${fmtInt(row.outputTokens, locale)}`,
    `${t("usage.cacheReadTokens")}: ${fmtInt(row.cacheReadTokens, locale)}`,
    `${t("usage.cacheWriteCost")}: ${fmtInt(row.cacheCreationTokens, locale)}`,
  ].join(" · ");
  return (
    <td className={usageTable.td} title={title}>
      {formatTokensCompact(row.realTotalTokens, locale)}
    </td>
  );
}

function CostCell({
  row,
  money,
  moneyTitle,
}: {
  row: Pick<
    SessionUsageRow | ProjectUsageRow,
    "totalCost" | "unpriced" | "costKnown" | "unpricedRequestCount"
  >;
  money: (usd: unknown, digits: number, fallback?: string) => string;
  moneyTitle: (usd: unknown, digits: number) => string;
}) {
  const { t } = useTranslation();
  if (row.unpriced || !row.costKnown) {
    const title =
      row.unpricedRequestCount > 0
        ? t("usage.breakdown.unpricedRequests", {
            count: row.unpricedRequestCount,
          })
        : t("usage.unpriced");
    return (
      <td className={cn(usageTable.td, "text-fg-3")} title={title}>
        {t("usage.unpriced")}
      </td>
    );
  }
  return (
    <td
      className={cn(usageTable.td, "font-medium")}
      title={moneyTitle(row.totalCost, 6)}
    >
      {money(row.totalCost, 2)}
    </td>
  );
}

function TimeCell({ lastUsedAt, now }: { lastUsedAt: number; now: Date }) {
  const full = lastUsedAt > 0 ? formatLogFullTime(lastUsedAt) : undefined;
  return (
    <td
      className={cn(usageTable.td, lastUsedAt <= 0 && "text-fg-3")}
      title={full}
    >
      {shortTime(lastUsedAt, now)}
    </td>
  );
}

function ErrorState({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 py-10 text-center"
    >
      <p className="m-0 text-body text-fg-2">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex h-8 items-center rounded-control border border-border-strong bg-surface px-3 text-body font-medium text-fg-1 transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {retryLabel}
      </button>
    </div>
  );
}

function SessionTitleCell({
  session,
  onOpenSession,
}: {
  session: SessionUsageRow;
  onOpenSession?: OnOpenUsageSession;
}) {
  const { t } = useTranslation();
  const sessionId = session.sessionId.trim();
  const rawTitle = session.title.trim();
  const displayTitle =
    rawTitle && rawTitle !== sessionId
      ? rawTitle
      : shortSessionId(sessionId) || t("usage.breakdown.unknownSession");
  const canOpen = Boolean(onOpenSession && sessionId);
  return (
    <div className="min-w-0">
      {canOpen ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenSession?.({
              appId: session.appType,
              sessionId,
              projectDir: session.projectDir ?? undefined,
            });
          }}
          title={displayTitle}
          className="block max-w-[260px] truncate rounded-[4px] text-start font-medium text-fg-1 transition-colors hover:text-fg-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {displayTitle}
        </button>
      ) : (
        <span
          className="block max-w-[260px] truncate font-medium text-fg-1"
          title={displayTitle}
        >
          {displayTitle}
        </span>
      )}
      <span
        className={cn(
          "block max-w-[260px] truncate font-mono text-caption",
          sessionId ? "text-fg-3" : "text-fg-3",
        )}
        title={sessionId || undefined}
      >
        {sessionId || "—"}
      </span>
    </div>
  );
}

function ProviderText({
  providers,
  className,
}: {
  providers: readonly string[];
  className?: string;
}) {
  const { t } = useTranslation();
  const provider = providerSummary(providers, t);
  return (
    <span
      className={cn(
        "block max-w-[180px] truncate",
        provider.empty && "text-fg-3",
        className,
      )}
      title={provider.title}
    >
      {provider.text}
    </span>
  );
}

function ModelText({
  models,
  className,
}: {
  models: readonly string[];
  className?: string;
}) {
  const text = models.filter(Boolean).join(", ");
  return (
    <span
      className={cn(
        "block max-w-[180px] truncate font-mono",
        !text && "text-fg-3",
        className,
      )}
      title={text || undefined}
    >
      {text || "—"}
    </span>
  );
}

function SessionSubTable({
  sessions,
  onOpenSession,
  now,
}: {
  sessions: readonly SessionUsageRow[];
  onOpenSession?: OnOpenUsageSession;
  now: Date;
}) {
  const { t, i18n } = useTranslation();
  const { money, moneyTitle } = useMoneyFormat();
  const locale = getLocaleFromLanguage(getResolvedLang(i18n));
  return (
    <div className="overflow-x-auto rounded-control border border-border bg-surface">
      <table className="w-full min-w-[720px] border-separate border-spacing-0 text-caption tabular-nums">
        <thead>
          <tr className="bg-subtle text-caption text-fg-2 [&>th]:border-b [&>th]:border-border">
            <th className="whitespace-nowrap px-3 py-2 text-start font-medium">
              {t("usage.breakdown.session")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-start font-medium">
              {t("usage.breakdown.apps")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-start font-medium">
              {t("usage.breakdown.providers")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-start font-medium">
              {t("usage.breakdown.models")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-end font-medium">
              {t("usage.requests")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-end font-medium">
              {t("usage.tokens")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-end font-medium">
              {t("usage.cost")}
            </th>
            <th className="whitespace-nowrap px-3 py-2 text-end font-medium">
              {t("usage.breakdown.lastUsed")}
            </th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((session) => (
            <tr
              key={`${session.appType}:${session.sessionId}:${session.projectDir ?? ""}`}
              className="[&:not(:last-child)>td]:border-b [&>td]:border-border"
            >
              <td className="px-3 py-2 first:ps-4">
                <SessionTitleCell
                  session={session}
                  onOpenSession={onOpenSession}
                />
              </td>
              <td className="px-3 py-2">
                <AppSummary appTypes={[session.appType]} />
              </td>
              <td className="px-3 py-2">
                <ProviderText providers={session.providers} />
              </td>
              <td className="px-3 py-2">
                <ModelText models={session.models} className="max-w-[180px]" />
              </td>
              <td className="px-3 py-2 text-end">
                {fmtInt(session.requestCount, locale)}
              </td>
              <td className="px-3 py-2 text-end">
                {formatTokensCompact(session.realTotalTokens, locale)}
              </td>
              <td
                className={cn(
                  "px-3 py-2 text-end",
                  (session.unpriced || !session.costKnown) && "text-fg-3",
                )}
                title={
                  session.unpriced || !session.costKnown
                    ? session.unpricedRequestCount > 0
                      ? t("usage.breakdown.unpricedRequests", {
                          count: session.unpricedRequestCount,
                        })
                      : t("usage.unpriced")
                    : moneyTitle(session.totalCost, 6)
                }
              >
                {session.unpriced || !session.costKnown
                  ? t("usage.unpriced")
                  : money(session.totalCost, 2)}
              </td>
              <td
                className={cn(
                  "px-3 py-2 text-end",
                  session.lastUsedAt <= 0 && "text-fg-3",
                )}
                title={
                  session.lastUsedAt > 0
                    ? formatLogFullTime(session.lastUsedAt)
                    : undefined
                }
              >
                {shortTime(session.lastUsedAt, now)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface ProjectUsageTableProps {
  rows: readonly ProjectUsageRow[];
  sessions: readonly SessionUsageRow[];
  isLoading: boolean;
  isError: boolean;
  sessionsLoading?: boolean;
  sessionsError?: boolean;
  onRetry: () => void;
  onOpenSession?: OnOpenUsageSession;
  resetKey?: string;
}

export function ProjectUsageTable({
  rows,
  sessions,
  isLoading,
  isError,
  sessionsLoading = false,
  sessionsError = false,
  onRetry,
  onOpenSession,
  resetKey = "",
}: ProjectUsageTableProps) {
  const { t, i18n } = useTranslation();
  const { money, moneyTitle } = useMoneyFormat();
  const locale = getLocaleFromLanguage(getResolvedLang(i18n));
  const now = new Date();
  const [sort, setSort] = useState<BreakdownSort>(DEFAULT_BREAKDOWN_SORT);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setExpanded(new Set());
  }, [resetKey]);

  const getName = useCallback(
    (row: ProjectUsageRow) => projectLabelOf(row.projectDir, t),
    [t],
  );
  const sortedRows = useMemo(
    () => sortBreakdownRows(rows, sort, getName),
    [rows, sort, getName],
  );
  const pagination = useClientPagination(
    sortedRows,
    JSON.stringify([resetKey, sort]),
  );
  const sessionsByProject = useMemo(() => {
    const map = new Map<string, SessionUsageRow[]>();
    for (const session of sessions) {
      const key = projectKeyOf(session.projectDir) ?? UNKNOWN_PROJECT_KEY;
      const list = map.get(key) ?? [];
      list.push(session);
      map.set(key, list);
    }
    return map;
  }, [sessions]);
  const onSort = useCallback(
    (key: BreakdownSortKey) => setSort((current) => nextSort(current, key)),
    [],
  );
  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (isLoading) {
    return <div className={usageTable.skeleton} />;
  }
  if (isError) {
    return (
      <ErrorState
        message={t("usage.breakdown.loadFailed")}
        retryLabel={t("usage.breakdown.retry")}
        onRetry={onRetry}
      />
    );
  }

  const sessionsCount = sortedRows.length;
  const totalSessions = sortedRows.reduce(
    (sum, row) => sum + row.sessionCount,
    0,
  );

  return (
    <div className="flex flex-col">
      <div className={usageTable.scroller}>
        <table
          className={cn(usageTable.table, "w-max min-w-full")}
          aria-label={t("usage.projectStats")}
        >
          <thead>
            <tr className={usageTable.headRow}>
              <BreakdownHeader sortKey="name" sort={sort} onSort={onSort}>
                {t("usage.breakdown.project")}
              </BreakdownHeader>
              <th
                className={usageTable.th}
                title={fmtInt(totalSessions, locale)}
              >
                {t("usage.breakdown.sessionCount")}
              </th>
              <th className={usageTable.th}>{t("usage.breakdown.apps")}</th>
              <th className={usageTable.th}>
                {t("usage.breakdown.providers")}
              </th>
              <th className={usageTable.th}>{t("usage.breakdown.models")}</th>
              <BreakdownHeader
                sortKey="requests"
                sort={sort}
                onSort={onSort}
                className={usageTable.groupGap}
              >
                {t("usage.requests")}
              </BreakdownHeader>
              <BreakdownHeader
                sortKey="tokens"
                sort={sort}
                onSort={onSort}
                className={usageTable.groupGap}
              >
                {t("usage.tokens")}
              </BreakdownHeader>
              <BreakdownHeader sortKey="cost" sort={sort} onSort={onSort}>
                {t("usage.cost")}
              </BreakdownHeader>
              <BreakdownHeader sortKey="lastUsed" sort={sort} onSort={onSort}>
                {t("usage.breakdown.lastUsed")}
              </BreakdownHeader>
            </tr>
          </thead>
          <tbody>
            {sessionsCount === 0 ? (
              <tr>
                <td colSpan={9} className={usageTable.empty}>
                  {t("usage.noData")}
                </td>
              </tr>
            ) : (
              pagination.pageRows.map((row) => {
                const key = projectKeyOf(row.projectDir) ?? UNKNOWN_PROJECT_KEY;
                const label = projectLabelOf(row.projectDir, t);
                const open = expanded.has(key);
                const projectSessions = sessionsByProject.get(key) ?? [];
                const provider = providerSummary(row.providers, t);
                const modelText = row.models.filter(Boolean).join(", ");
                const providerText = provider.text;
                return (
                  <Fragment key={key}>
                    <tr className={usageTable.row}>
                      <td className={usageTable.td}>
                        <div className="flex min-w-0 items-center gap-1.5">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={t("usage.breakdown.toggleProject", {
                              project: label,
                            })}
                            onClick={() => toggle(key)}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-fg-2 transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <ChevronRight
                              aria-hidden="true"
                              className={cn(
                                "h-3.5 w-3.5 transition-transform",
                                open && "rotate-90",
                              )}
                            />
                          </button>
                          <span
                            className="block max-w-[260px] truncate font-mono text-caption text-fg-1"
                            title={row.projectDir ?? undefined}
                          >
                            {label}
                          </span>
                        </div>
                      </td>
                      <td className={usageTable.td}>
                        {fmtInt(row.sessionCount, locale)}
                      </td>
                      <td className={usageTable.td}>
                        <AppSummary appTypes={row.appTypes} />
                      </td>
                      <td
                        className={cn(
                          usageTable.td,
                          "max-w-[220px] truncate",
                          provider.empty && "text-fg-3",
                        )}
                        title={provider.title}
                      >
                        {providerText}
                      </td>
                      <td
                        className={cn(
                          usageTable.td,
                          usageTable.mono,
                          "max-w-[180px] truncate",
                          !modelText && "text-fg-3",
                        )}
                        title={modelText || undefined}
                      >
                        {modelText || "—"}
                      </td>
                      <td className={cn(usageTable.td, usageTable.groupGap)}>
                        {fmtInt(row.requestCount, locale)}
                      </td>
                      <TokenCell row={row} locale={locale} />
                      <CostCell
                        row={row}
                        money={money}
                        moneyTitle={moneyTitle}
                      />
                      <TimeCell lastUsedAt={row.lastUsedAt} now={now} />
                    </tr>
                    {open && (
                      <tr>
                        <td
                          colSpan={9}
                          className="border-b border-border bg-subtle/40 px-4 py-3"
                        >
                          {sessionsLoading ? (
                            <div className="h-20 animate-pulse rounded-control bg-subtle" />
                          ) : sessionsError ? (
                            <p className="m-0 text-caption text-fg-2">
                              {t("usage.breakdown.loadFailed")}
                            </p>
                          ) : projectSessions.length === 0 ? (
                            <p className="m-0 text-caption text-fg-3">
                              {t("usage.breakdown.noSessionsInProject")}
                            </p>
                          ) : (
                            <SessionSubTable
                              sessions={projectSessions}
                              onOpenSession={onOpenSession}
                              now={now}
                            />
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <TablePagination
        page={pagination.page}
        totalPages={pagination.totalPages}
        total={pagination.total}
        onPageChange={pagination.setPage}
      />
    </div>
  );
}

export interface SessionUsageTableProps {
  rows: readonly SessionUsageRow[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onOpenSession?: OnOpenUsageSession;
  resetKey?: string;
}

export function SessionUsageTable({
  rows,
  isLoading,
  isError,
  onRetry,
  onOpenSession,
  resetKey = "",
}: SessionUsageTableProps) {
  const { t, i18n } = useTranslation();
  const { money, moneyTitle } = useMoneyFormat();
  const locale = getLocaleFromLanguage(getResolvedLang(i18n));
  const now = new Date();
  const [sort, setSort] = useState<BreakdownSort>(DEFAULT_BREAKDOWN_SORT);
  const getName = useCallback(
    (row: SessionUsageRow) => {
      const sessionId = row.sessionId.trim();
      const rawTitle = row.title.trim();
      return rawTitle && rawTitle !== sessionId
        ? rawTitle
        : shortSessionId(sessionId) || t("usage.breakdown.unknownSession");
    },
    [t],
  );
  const sortedRows = useMemo(
    () => sortBreakdownRows(rows, sort, getName),
    [rows, sort, getName],
  );
  const pagination = useClientPagination(
    sortedRows,
    JSON.stringify([resetKey, sort]),
  );
  const onSort = useCallback(
    (key: BreakdownSortKey) => setSort((current) => nextSort(current, key)),
    [],
  );

  if (isLoading) {
    return <div className={usageTable.skeleton} />;
  }
  if (isError) {
    return (
      <ErrorState
        message={t("usage.breakdown.loadFailed")}
        retryLabel={t("usage.breakdown.retry")}
        onRetry={onRetry}
      />
    );
  }

  return (
    <div className="flex flex-col">
      <div className={usageTable.scroller}>
        <table
          className={cn(usageTable.table, "w-max min-w-full")}
          aria-label={t("usage.sessionStats")}
        >
          <thead>
            <tr className={usageTable.headRow}>
              <BreakdownHeader sortKey="name" sort={sort} onSort={onSort}>
                {t("usage.breakdown.session")}
              </BreakdownHeader>
              <th className={usageTable.th}>{t("usage.breakdown.apps")}</th>
              <th className={usageTable.th}>{t("usage.breakdown.project")}</th>
              <th className={usageTable.th}>
                {t("usage.breakdown.providers")}
              </th>
              <th className={usageTable.th}>{t("usage.breakdown.models")}</th>
              <BreakdownHeader
                sortKey="requests"
                sort={sort}
                onSort={onSort}
                className={usageTable.groupGap}
              >
                {t("usage.requests")}
              </BreakdownHeader>
              <BreakdownHeader
                sortKey="tokens"
                sort={sort}
                onSort={onSort}
                className={usageTable.groupGap}
              >
                {t("usage.tokens")}
              </BreakdownHeader>
              <BreakdownHeader sortKey="cost" sort={sort} onSort={onSort}>
                {t("usage.cost")}
              </BreakdownHeader>
              <BreakdownHeader sortKey="lastUsed" sort={sort} onSort={onSort}>
                {t("usage.breakdown.lastUsed")}
              </BreakdownHeader>
            </tr>
          </thead>
          <tbody>
            {sortedRows.length === 0 ? (
              <tr>
                <td colSpan={10} className={usageTable.empty}>
                  {t("usage.noData")}
                </td>
              </tr>
            ) : (
              pagination.pageRows.map((row) => {
                const projectKey = projectKeyOf(row.projectDir);
                const projectLabel = projectLabelOf(row.projectDir, t);
                const provider = providerSummary(row.providers, t);
                const modelText = row.models.filter(Boolean).join(", ");
                return (
                  <tr
                    key={`${row.appType}:${row.sessionId}:${row.projectDir ?? ""}`}
                    className={usageTable.row}
                  >
                    <td className={usageTable.td}>
                      <SessionTitleCell
                        session={row}
                        onOpenSession={onOpenSession}
                      />
                    </td>
                    <td className={usageTable.td}>
                      <AppSummary appTypes={[row.appType]} />
                    </td>
                    <td
                      className={cn(
                        usageTable.td,
                        "max-w-[240px] truncate font-mono text-caption",
                        !projectKey && "text-fg-3",
                      )}
                      title={row.projectDir ?? undefined}
                    >
                      {projectLabel}
                    </td>
                    <td
                      className={cn(
                        usageTable.td,
                        "max-w-[180px] truncate",
                        provider.empty && "text-fg-3",
                      )}
                      title={provider.title}
                    >
                      {provider.text}
                    </td>
                    <td
                      className={cn(
                        usageTable.td,
                        usageTable.mono,
                        "max-w-[180px] truncate",
                        !modelText && "text-fg-3",
                      )}
                      title={modelText || undefined}
                    >
                      {modelText || "—"}
                    </td>
                    <td className={cn(usageTable.td, usageTable.groupGap)}>
                      {fmtInt(row.requestCount, locale)}
                    </td>
                    <TokenCell row={row} locale={locale} />
                    <CostCell row={row} money={money} moneyTitle={moneyTitle} />
                    <TimeCell lastUsedAt={row.lastUsedAt} now={now} />
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <TablePagination
        page={pagination.page}
        totalPages={pagination.totalPages}
        total={pagination.total}
        onPageChange={pagination.setPage}
      />
    </div>
  );
}
