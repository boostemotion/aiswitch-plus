import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { AlertTriangle, ChevronDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HelpTip } from "@/components/ui/help-tip";
import { shortenHomePath } from "@/components/sessions/utils";
import { cn } from "@/lib/utils";

export type CollabGoalStopPolicy = {
  pendingAtDeadline?: string;
  waitForRunning?: boolean;
  shutdown?: boolean;
};

export type CollabGoalDecisionPolicy = {
  onDecisionRequired?: string;
};

export type CollabGoalSummary = {
  goalId: string;
  title: string;
  status: string;
  deadline?: string | null;
  deadlineMode?: string;
  specHash?: string;
  taskCount?: number;
  taskCounts?: Record<string, number>;
  createdAt?: string;
  updatedAt?: string;
};

export type CollabGoalProject = {
  project: string;
  goals: CollabGoalSummary[];
};

export type CollabGoalsResponse = {
  projects: CollabGoalProject[];
  warnings: string[];
};

export type CollabGoalStage = {
  status?: string;
  verdict?: string;
  reason?: string;
  summary?: string;
  error?: string;
  round?: number;
  queueId?: string;
  jobId?: string;
  logPath?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  isolated?: boolean;
};

export type CollabGoalDecision = {
  required?: boolean;
  automatic?: boolean;
  reason?: string;
  round?: number | null;
  maxRounds?: number | null;
  source?: string;
  verdict?: string;
  summary?: string;
  evidence?: string[];
  recordedAt?: string | null;
};

export type CollabGoalTask = {
  taskId?: string;
  title?: string;
  description?: string;
  role?: string;
  tier?: string;
  dependsOn?: string[];
  status?: string;
  phase?: string;
  round?: number;
  reworkCount?: number;
  maxReworkRounds?: number;
  lastVerdict?: string;
  error?: string;
  summary?: string;
  blockedReason?: string;
  skipReason?: string;
  decision?: CollabGoalDecision | null;
  verification?: CollabGoalStage | null;
  review?: CollabGoalStage | null;
  implementation?: {
    summary?: string;
    logPath?: string;
    round?: number;
  } | null;
  lastFailure?: { reason?: string; summary?: string; verdict?: string } | null;
  reworkHistory?: Array<{
    round?: number;
    source?: string;
    reason?: string;
    verdict?: string;
    summary?: string;
  }>;
  verificationHistory?: CollabGoalStage[];
  reviewHistory?: CollabGoalStage[];
  logPath?: string;
  reportPath?: string;
  evidence?: string[];
  startedAt?: string | null;
  finishedAt?: string | null;
};

export type CollabGoalWake = {
  status?: string;
  agent?: string;
  error?: string;
  finishedAt?: string | null;
};

export type CollabGoalShutdown = {
  enabled?: boolean;
  authorized?: boolean;
  authorizedAt?: string | null;
  status?: string;
  requestedAt?: string | null;
  finishedAt?: string | null;
  error?: string;
  platform?: string;
  program?: string;
  args?: string[];
  dryRun?: boolean;
  recoveredFromPending?: boolean;
};

export type CollabGoalFinalReport = {
  reportVersion?: number;
  final?: boolean;
  goalId?: string;
  title?: string;
  objective?: string;
  status?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  deadline?: string | null;
  deadlineMode?: string;
  stopPolicy?: CollabGoalStopPolicy;
  decisionPolicy?: CollabGoalDecisionPolicy;
  taskCounts?: Record<string, number>;
  tasks?: CollabGoalTask[];
  verification?: Array<Record<string, unknown>>;
  review?: Array<Record<string, unknown>>;
  blocked?: Array<{ taskId?: string; title?: string; reason?: string }>;
  needsDecision?: Array<{
    taskId?: string;
    title?: string;
    reason?: string;
    decision?: CollabGoalDecision | null;
  }>;
  nextSteps?: string[];
  artifacts?: Array<{
    taskId?: string;
    title?: string;
    reportPath?: string;
    logPath?: string;
    evidence?: string[];
  }>;
  unverified?: Array<{
    taskId?: string;
    title?: string;
    status?: string;
    phase?: string;
    reason?: string;
  }>;
  wake?: CollabGoalWake;
  shutdown?: CollabGoalShutdown;
};

export type CollabGoal = CollabGoalSummary & {
  project?: string;
  objective?: string;
  specVersion?: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  summary?: string;
  stopPolicy?: CollabGoalStopPolicy;
  decisionPolicy?: CollabGoalDecisionPolicy;
  tasks?: CollabGoalTask[];
  finalReport?: CollabGoalFinalReport | null;
  wakeStatus?: string;
  wakeAgent?: string;
  wakeError?: string;
  wakeFinishedAt?: string | null;
  shutdownAuthorizedAt?: string | null;
  shutdown?: CollabGoalShutdown | null;
};

const GOAL_POLL_INTERVAL_MS = 3000;
const UNKNOWN_PROJECT_KEY = "__unknown_project__";

const asArray = <T,>(value: unknown): T[] =>
  Array.isArray(value) ? (value as T[]) : [];

const isActiveGoalStatus = (status?: string) =>
  status === "active" || status === "running";

const goalKeyOf = (project: string, goalId: string) =>
  `${project}\u0000${goalId}`;

const formatGoalTime = (value?: string | null) => {
  if (!value) return "—";
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : value;
};

const resolveDeadlineMode = (
  goal: Pick<CollabGoalSummary, "deadline" | "deadlineMode">,
): "deadline" | "all-terminal" => {
  if (
    goal.deadlineMode === "deadline" ||
    goal.deadlineMode === "all-terminal"
  ) {
    return goal.deadlineMode;
  }
  return goal.deadline ? "deadline" : "all-terminal";
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function unwrapGoal(value: unknown): CollabGoal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.goal &&
    typeof record.goal === "object" &&
    !Array.isArray(record.goal)
  ) {
    return record.goal as CollabGoal;
  }
  return record as CollabGoal;
}

const goalStatusLabel = (status: string | undefined, t: TFunction) => {
  switch (status) {
    case "active":
      return t("collab.goalStatusActive", { defaultValue: "Active" });
    case "running":
      return t("collab.goalStatusRunning", { defaultValue: "Running" });
    case "completed":
      return t("collab.goalStatusCompleted", { defaultValue: "Completed" });
    case "completed_with_issues":
      return t("collab.goalStatusCompletedWithIssues", {
        defaultValue: "Completed with issues",
      });
    case "deadline_reached":
      return t("collab.goalStatusDeadlineReached", {
        defaultValue: "Deadline reached",
      });
    default:
      return status || "—";
  }
};

const taskStatusLabel = (status: string | undefined, t: TFunction) => {
  switch (status) {
    case "pending":
      return t("collab.goalTaskStatusPending", { defaultValue: "Pending" });
    case "running":
      return t("collab.goalTaskStatusRunning", { defaultValue: "Running" });
    case "done":
      return t("collab.goalTaskStatusDone", { defaultValue: "Done" });
    case "failed":
      return t("collab.goalTaskStatusFailed", { defaultValue: "Failed" });
    case "cancelled":
      return t("collab.goalTaskStatusCancelled", {
        defaultValue: "Cancelled",
      });
    case "blocked":
      return t("collab.goalTaskStatusBlocked", { defaultValue: "Blocked" });
    case "skipped":
      return t("collab.goalTaskStatusSkipped", { defaultValue: "Skipped" });
    case "needs_decision":
      return t("collab.goalTaskStatusNeedsDecision", {
        defaultValue: "Needs decision",
      });
    default:
      return status || "—";
  }
};

const shutdownStatusLabel = (status: string | undefined, t: TFunction) => {
  switch (status) {
    case "not_requested":
      return t("collab.goalShutdownStatusNotRequested", {
        defaultValue: "Not requested",
      });
    case "not_authorized":
      return t("collab.goalShutdownStatusNotAuthorized", {
        defaultValue: "Not authorized",
      });
    case "not_started":
      return t("collab.goalShutdownStatusNotStarted", {
        defaultValue: "Not started",
      });
    case "pending":
      return t("collab.goalShutdownStatusPending", {
        defaultValue: "Pending",
      });
    case "requested":
      return t("collab.goalShutdownStatusRequested", {
        defaultValue: "Requested",
      });
    case "dry_run":
      return t("collab.goalShutdownStatusDryRun", {
        defaultValue: "Dry run",
      });
    case "failed":
      return t("collab.goalShutdownStatusFailed", {
        defaultValue: "Failed",
      });
    case "unsupported":
      return t("collab.goalShutdownStatusUnsupported", {
        defaultValue: "Unsupported",
      });
    case "skipped":
      return t("collab.goalShutdownStatusSkipped", {
        defaultValue: "Skipped",
      });
    default:
      return status || "—";
  }
};

const goalStatusClass = (status?: string) => {
  switch (status) {
    case "running":
      return "bg-sky-500/10 text-sky-700 dark:text-sky-300";
    case "active":
      return "bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "completed":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "completed_with_issues":
      return "bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "deadline_reached":
      return "bg-red-500/10 text-red-700 dark:text-red-300";
    default:
      return "bg-subtle text-fg-2";
  }
};

const taskStatusClass = (status?: string) => {
  switch (status) {
    case "running":
      return "bg-sky-500/10 text-sky-700 dark:text-sky-300";
    case "done":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "failed":
      return "bg-red-500/10 text-red-700 dark:text-red-300";
    case "blocked":
    case "needs_decision":
      return "bg-amber-500/10 text-amber-700 dark:text-amber-300";
    case "cancelled":
    case "skipped":
      return "bg-subtle text-fg-2";
    default:
      return "bg-subtle text-fg-2";
  }
};

function StatusBadge({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-caption font-medium",
        className,
      )}
    >
      {children}
    </span>
  );
}

function DetailField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="text-caption text-fg-3">{label}</div>
      <div className="mt-0.5 break-words text-sm text-fg-1">{children}</div>
    </div>
  );
}

function TaskCountBadges({
  counts,
  fallbackCount,
}: {
  counts?: Record<string, number>;
  fallbackCount?: number;
}) {
  const { t } = useTranslation();
  const entries = Object.entries(counts ?? {}).filter(
    ([, count]) => Number(count) > 0,
  );
  if (entries.length === 0) {
    return (
      <span className="text-caption text-fg-3">
        {t("collab.goalTaskCount", {
          defaultValue: "{{count}} tasks",
          count: fallbackCount ?? 0,
        })}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {entries.map(([status, count]) => (
        <StatusBadge key={status} className={taskStatusClass(status)}>
          {taskStatusLabel(status, t)} {count}
        </StatusBadge>
      ))}
    </span>
  );
}

function StageLine({
  label,
  stage,
}: {
  label: string;
  stage: CollabGoalStage | null | undefined;
}) {
  const { t } = useTranslation();
  if (!stage || typeof stage !== "object") return null;
  const parts: string[] = [];
  if (stage.status) {
    parts.push(
      `${t("collab.goalStageStatus", { defaultValue: "Status" })}: ${stage.status}`,
    );
  }
  if (stage.verdict) {
    parts.push(
      `${t("collab.goalStageVerdict", { defaultValue: "Verdict" })}: ${stage.verdict}`,
    );
  }
  if (stage.round != null) {
    parts.push(
      `${t("collab.goalStageRound", { defaultValue: "Round" })}: ${stage.round}`,
    );
  }
  if (stage.isolated !== undefined) {
    parts.push(
      `${t("collab.goalStageIsolated", { defaultValue: "Isolated" })}: ${
        stage.isolated
          ? t("collab.goalPolicyYes", { defaultValue: "Yes" })
          : t("collab.goalPolicyNo", { defaultValue: "No" })
      }`,
    );
  }
  const reason = stage.reason || stage.summary || stage.error;
  return (
    <div className="mt-1 text-caption text-fg-2">
      <span className="font-medium text-fg-1">{label}: </span>
      {parts.length > 0 ? parts.join(" · ") : "—"}
      {reason && (
        <div className="mt-0.5 break-words text-fg-3">
          {t("collab.goalStageReason", { defaultValue: "Reason" })}: {reason}
        </div>
      )}
    </div>
  );
}

function ShutdownInfo({
  goal,
  shutdown,
  showFallbackNote = false,
}: {
  goal?: CollabGoal | null;
  shutdown?: CollabGoalShutdown | null;
  showFallbackNote?: boolean;
}) {
  const { t } = useTranslation();
  const policyEnabled = goal?.stopPolicy?.shutdown === true;
  // 旧终态报告的 finalReport.shutdown 可能缺失 / 只含部分字段：逐字段回退到
  // goal.shutdown / stopPolicy.shutdown / shutdownAuthorizedAt，避免显示成“未请求”。
  const stored: CollabGoalShutdown = {
    ...(goal?.shutdown ?? {}),
    ...(shutdown ?? {}),
  };
  const enabled = stored.enabled ?? policyEnabled;
  const authorized = stored.authorized ?? Boolean(goal?.shutdownAuthorizedAt);
  const status =
    stored.status ||
    (!enabled
      ? "not_requested"
      : !authorized
        ? "not_authorized"
        : "not_started");
  return (
    <div className="space-y-1.5 text-caption text-fg-2">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>
          {t("collab.goalShutdownEnabled", {
            defaultValue: "Requested by spec",
          })}
          :{" "}
          {enabled
            ? t("collab.goalPolicyOn", { defaultValue: "On" })
            : t("collab.goalPolicyOff", { defaultValue: "Off" })}
        </span>
        <span>
          {t("collab.goalShutdownAuthorized", {
            defaultValue: "Authorized",
          })}
          :{" "}
          {authorized
            ? t("collab.goalPolicyYes", { defaultValue: "Yes" })
            : t("collab.goalPolicyNo", { defaultValue: "No" })}
        </span>
        <span>
          {t("collab.goalShutdownStatus", { defaultValue: "Status" })}:{" "}
          {shutdownStatusLabel(status, t)}
        </span>
      </div>
      {stored.dryRun && (
        <div>
          {t("collab.goalShutdownDryRun", { defaultValue: "Dry run" })}:{" "}
          {t("collab.goalPolicyYes", { defaultValue: "Yes" })}
        </div>
      )}
      {stored.platform && (
        <div>
          {t("collab.goalShutdownPlatform", { defaultValue: "Platform" })}:{" "}
          {stored.platform}
        </div>
      )}
      {stored.requestedAt && (
        <div>
          {t("collab.goalShutdownRequestedAt", {
            defaultValue: "Requested",
          })}
          : {formatGoalTime(stored.requestedAt)}
        </div>
      )}
      {stored.finishedAt && (
        <div>
          {t("collab.goalShutdownFinishedAt", { defaultValue: "Finished" })}:{" "}
          {formatGoalTime(stored.finishedAt)}
        </div>
      )}
      {stored.error && (
        <div className="break-words text-danger-text">
          {t("collab.goalShutdownError", { defaultValue: "Error" })}:{" "}
          {stored.error}
        </div>
      )}
      {showFallbackNote && (
        <div className="text-fg-3">
          {t("collab.goalShutdownFallbackSource", {
            defaultValue:
              "Final report has no shutdown section; showing shutdown state from Goal progress.",
          })}
        </div>
      )}
      <div className="text-fg-3">
        {t("collab.goalShutdownDefaultOff", {
          defaultValue:
            "Automatic shutdown is off by default and requires explicit authorization.",
        })}
      </div>
    </div>
  );
}

function TaskCard({ task }: { task: CollabGoalTask }) {
  const { t } = useTranslation();
  const status = task.status || "pending";
  const evidence = asArray<string>(task.evidence);
  const dependsOn = asArray<string>(task.dependsOn);
  const reworkHistory = asArray<
    NonNullable<CollabGoalTask["reworkHistory"]>[number]
  >(task.reworkHistory);
  const verificationHistory = asArray<CollabGoalStage>(
    task.verificationHistory,
  );
  const reviewHistory = asArray<CollabGoalStage>(task.reviewHistory);
  const hasHistory =
    evidence.length > 0 ||
    reworkHistory.length > 0 ||
    verificationHistory.length > 0 ||
    reviewHistory.length > 0;
  const decision = task.decision;
  return (
    <div className="rounded-control border border-border bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {task.taskId && (
          <span className="font-mono text-caption text-fg-3">
            {task.taskId}
          </span>
        )}
        <span className="font-medium text-fg-1">
          {task.title || task.taskId || "—"}
        </span>
        <StatusBadge className={taskStatusClass(status)}>
          {taskStatusLabel(status, t)}
        </StatusBadge>
        {task.role && (
          <span className="rounded-full bg-subtle px-2 py-0.5 text-caption text-fg-2">
            {task.role}
          </span>
        )}
        {task.tier && (
          <span className="rounded-full bg-subtle px-2 py-0.5 text-caption text-fg-2">
            {task.tier}
          </span>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-caption text-fg-3">
        <span>
          {t("collab.goalPhase", { defaultValue: "Phase" })}:{" "}
          {task.phase || "—"}
        </span>
        <span>
          {t("collab.goalRound", { defaultValue: "Round" })}: {task.round ?? 0}
        </span>
        <span>
          {t("collab.goalRework", { defaultValue: "Rework" })}:{" "}
          {task.reworkCount ?? 0}/{task.maxReworkRounds ?? "—"}
        </span>
        {task.lastVerdict && (
          <span>
            {t("collab.goalLastVerdict", { defaultValue: "Last verdict" })}:{" "}
            {task.lastVerdict}
          </span>
        )}
      </div>
      {task.description && (
        <p className="m-0 mt-2 whitespace-pre-wrap text-sm text-fg-2">
          {task.description}
        </p>
      )}
      {task.summary && (
        <div className="mt-2 break-words text-sm text-fg-2">
          <span className="font-medium text-fg-1">
            {t("collab.goalSummary", { defaultValue: "Summary" })}:{" "}
          </span>
          {task.summary}
        </div>
      )}
      {task.error && (
        <div className="mt-1 break-words text-sm text-danger-text">
          <span className="font-medium">
            {t("collab.goalError", { defaultValue: "Error" })}:{" "}
          </span>
          {task.error}
        </div>
      )}
      {task.blockedReason && (
        <div className="mt-1 break-words text-sm text-amber-700 dark:text-amber-300">
          <span className="font-medium">
            {t("collab.goalBlockedReason", {
              defaultValue: "Blocked reason",
            })}
            :{" "}
          </span>
          {task.blockedReason}
        </div>
      )}
      {task.skipReason && (
        <div className="mt-1 break-words text-sm text-fg-2">
          <span className="font-medium">
            {t("collab.goalSkipReason", { defaultValue: "Skip reason" })}:{" "}
          </span>
          {task.skipReason}
        </div>
      )}
      {decision && (
        <div className="mt-1 break-words text-caption text-fg-2">
          <span className="font-medium text-fg-1">
            {t("collab.goalDecision", { defaultValue: "Decision" })}:{" "}
          </span>
          {[decision.reason, decision.summary, decision.verdict]
            .filter(Boolean)
            .join(" · ") || "—"}
        </div>
      )}
      {task.verification && (
        <StageLine
          label={t("collab.goalVerification", {
            defaultValue: "Verification",
          })}
          stage={task.verification}
        />
      )}
      {task.review && (
        <StageLine
          label={t("collab.goalReview", { defaultValue: "Review" })}
          stage={task.review}
        />
      )}
      {task.logPath && (
        <div className="mt-1 break-all font-mono text-caption text-fg-3">
          {t("collab.goalLogPath", { defaultValue: "Log" })}: {task.logPath}
        </div>
      )}
      {task.reportPath && (
        <div className="mt-1 break-all font-mono text-caption text-fg-3">
          {t("collab.goalReportPath", { defaultValue: "Report" })}:{" "}
          {task.reportPath}
        </div>
      )}
      {dependsOn.length > 0 && (
        <div className="mt-1 text-caption text-fg-3">
          {t("collab.goalDependsOn", { defaultValue: "Depends on" })}:{" "}
          {dependsOn.join(", ")}
        </div>
      )}
      {hasHistory && (
        <details className="mt-2 text-caption text-fg-2">
          <summary className="cursor-pointer select-none text-fg-3 hover:text-fg-1">
            {t("collab.goalHistory", { defaultValue: "History & evidence" })}
          </summary>
          <div className="mt-1.5 space-y-1.5">
            {evidence.length > 0 && (
              <div>
                <div className="font-medium text-fg-1">
                  {t("collab.goalEvidence", { defaultValue: "Evidence" })}
                </div>
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {evidence.map((item, index) => (
                    <li key={`${item}-${index}`} className="break-words">
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {reworkHistory.length > 0 && (
              <div>
                <div className="font-medium text-fg-1">
                  {t("collab.goalReworkHistory", {
                    defaultValue: "Rework history",
                  })}
                </div>
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {reworkHistory.map((item, index) => (
                    <li key={index} className="break-words">
                      {[
                        item.round != null ? `#${item.round}` : "",
                        item.source,
                        item.verdict,
                        item.reason || item.summary,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {verificationHistory.length > 0 && (
              <div>
                <div className="font-medium text-fg-1">
                  {t("collab.goalVerificationHistory", {
                    defaultValue: "Verification history",
                  })}
                </div>
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {verificationHistory.map((item, index) => (
                    <li key={index} className="break-words">
                      {[
                        item.round != null ? `#${item.round}` : "",
                        item.status,
                        item.verdict,
                        item.reason || item.summary,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {reviewHistory.length > 0 && (
              <div>
                <div className="font-medium text-fg-1">
                  {t("collab.goalReviewHistory", {
                    defaultValue: "Review history",
                  })}
                </div>
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {reviewHistory.map((item, index) => (
                    <li key={index} className="break-words">
                      {[
                        item.round != null ? `#${item.round}` : "",
                        item.status,
                        item.verdict,
                        item.reason || item.summary,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

function ReportStageList({ items }: { items: Array<Record<string, unknown>> }) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return (
      <p className="m-0 text-sm text-fg-3">
        {t("collab.goalReportNone", { defaultValue: "None" })}
      </p>
    );
  }
  return (
    <ul className="m-0 list-none space-y-1.5 p-0">
      {items.map((item, index) => {
        const record = item as Record<string, unknown>;
        const stage: CollabGoalStage = {
          status: typeof record.status === "string" ? record.status : "",
          verdict: typeof record.verdict === "string" ? record.verdict : "",
          round: typeof record.round === "number" ? record.round : undefined,
          reason:
            typeof record.reason === "string"
              ? record.reason
              : typeof record.summary === "string"
                ? record.summary
                : typeof record.error === "string"
                  ? record.error
                  : "",
          isolated:
            typeof record.isolated === "boolean" ? record.isolated : undefined,
        };
        const taskId =
          typeof record.taskId === "string" ? record.taskId : `#${index + 1}`;
        return (
          <li
            key={`${taskId}-${index}`}
            className="rounded-control border border-border bg-surface px-3 py-2 text-caption"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-fg-3">{taskId}</span>
              {typeof record.title === "string" && record.title && (
                <span className="font-medium text-fg-1">{record.title}</span>
              )}
            </div>
            <StageLine
              label={t("collab.goalStageStatus", { defaultValue: "Status" })}
              stage={stage}
            />
          </li>
        );
      })}
    </ul>
  );
}

function ReportListSection({
  title,
  items,
  renderItem,
}: {
  title: string;
  items: unknown[];
  renderItem: (item: Record<string, unknown>, index: number) => React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section className="space-y-2">
      <h4 className="m-0 text-sm font-semibold text-fg-1">{title}</h4>
      {items.length === 0 ? (
        <p className="m-0 text-sm text-fg-3">
          {t("collab.goalReportNone", { defaultValue: "None" })}
        </p>
      ) : (
        <ul className="m-0 list-none space-y-1.5 p-0">
          {items.map((item, index) => (
            <li
              key={index}
              className="rounded-control border border-border bg-surface px-3 py-2 text-caption text-fg-2"
            >
              {renderItem(
                item && typeof item === "object"
                  ? (item as Record<string, unknown>)
                  : {},
                index,
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FinalReportView({
  report,
  goal,
}: {
  report: CollabGoalFinalReport;
  goal?: CollabGoal | null;
}) {
  const { t } = useTranslation();
  const tasks = asArray<CollabGoalTask>(report.tasks);
  const verification = asArray<Record<string, unknown>>(report.verification);
  const review = asArray<Record<string, unknown>>(report.review);
  const blocked = asArray<Record<string, unknown>>(report.blocked);
  const needsDecision = asArray<Record<string, unknown>>(report.needsDecision);
  const nextSteps = asArray<string>(report.nextSteps);
  const artifacts = asArray<Record<string, unknown>>(report.artifacts);
  const unverified = asArray<Record<string, unknown>>(report.unverified);
  const wake: CollabGoalWake = report.wake ?? {};
  const reportShutdown = report.shutdown;
  const reportHasShutdown =
    reportShutdown != null &&
    (reportShutdown.enabled !== undefined ||
      reportShutdown.authorized !== undefined ||
      reportShutdown.status !== undefined ||
      reportShutdown.requestedAt != null ||
      reportShutdown.finishedAt != null ||
      Boolean(reportShutdown.error) ||
      Boolean(reportShutdown.platform) ||
      Boolean(reportShutdown.dryRun));
  const showShutdownFallback = !reportHasShutdown && Boolean(goal);
  return (
    <div className="space-y-5">
      <section className="space-y-3 rounded-panel border border-border bg-surface px-4 py-4">
        <h3 className="m-0 text-body font-semibold text-fg-1">
          {t("collab.goalFinalReportTitle", { defaultValue: "Final report" })}
        </h3>
        <div className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportOverview", { defaultValue: "Overview" })}
          </h4>
          <div className="grid gap-3 sm:grid-cols-2">
            <DetailField
              label={t("collab.goalReportTitle", { defaultValue: "Title" })}
            >
              {report.title || report.goalId || "—"}
            </DetailField>
            <DetailField
              label={t("collab.goalReportStatus", { defaultValue: "Status" })}
            >
              {goalStatusLabel(report.status, t)}
            </DetailField>
            <DetailField
              label={t("collab.goalObjective", { defaultValue: "Objective" })}
            >
              <span className="whitespace-pre-wrap">
                {report.objective || "—"}
              </span>
            </DetailField>
            <DetailField
              label={t("collab.goalReportStartedAt", {
                defaultValue: "Started",
              })}
            >
              {formatGoalTime(report.startedAt)}
            </DetailField>
            <DetailField
              label={t("collab.goalReportFinishedAt", {
                defaultValue: "Finished",
              })}
            >
              {formatGoalTime(report.finishedAt)}
            </DetailField>
            <DetailField
              label={t("collab.goalReportDeadline", {
                defaultValue: "Deadline",
              })}
            >
              {report.deadline
                ? report.deadline
                : t("collab.goalNoDeadline", {
                    defaultValue: "No deadline (ends when all tasks finish)",
                  })}
            </DetailField>
          </div>
        </div>
        <div className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportTaskCounts", {
              defaultValue: "Task counts",
            })}
          </h4>
          <TaskCountBadges counts={report.taskCounts} />
        </div>
      </section>

      <section className="space-y-2 rounded-panel border border-border bg-surface px-4 py-4">
        <h4 className="m-0 text-sm font-semibold text-fg-1">
          {t("collab.goalReportTasks", { defaultValue: "Task details" })}
        </h4>
        {tasks.length === 0 ? (
          <p className="m-0 text-sm text-fg-3">
            {t("collab.goalReportNone", { defaultValue: "None" })}
          </p>
        ) : (
          <div className="space-y-2">
            {tasks.map((task, index) => (
              <TaskCard key={task.taskId || `task-${index}`} task={task} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-panel border border-border bg-surface px-4 py-4">
        <section className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportVerification", {
              defaultValue: "Verification",
            })}
          </h4>
          <ReportStageList items={verification} />
        </section>
        <section className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportReview", { defaultValue: "Review" })}
          </h4>
          <ReportStageList items={review} />
        </section>
        <ReportListSection
          title={t("collab.goalReportBlocked", { defaultValue: "Blocked" })}
          items={blocked}
          renderItem={(item) => (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5">
              <span className="font-mono text-fg-3">
                {typeof item.taskId === "string" ? item.taskId : "—"}
              </span>
              {typeof item.title === "string" && item.title && (
                <span className="font-medium text-fg-1">{item.title}</span>
              )}
              <span className="break-words">
                {typeof item.reason === "string" && item.reason
                  ? item.reason
                  : "—"}
              </span>
            </div>
          )}
        />
        <ReportListSection
          title={t("collab.goalReportNeedsDecision", {
            defaultValue: "Needs decision",
          })}
          items={needsDecision}
          renderItem={(item) => (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5">
              <span className="font-mono text-fg-3">
                {typeof item.taskId === "string" ? item.taskId : "—"}
              </span>
              {typeof item.title === "string" && item.title && (
                <span className="font-medium text-fg-1">{item.title}</span>
              )}
              <span className="break-words">
                {typeof item.reason === "string" && item.reason
                  ? item.reason
                  : "—"}
              </span>
            </div>
          )}
        />
        <section className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportNextSteps", {
              defaultValue: "Next steps",
            })}
          </h4>
          {nextSteps.length === 0 ? (
            <p className="m-0 text-sm text-fg-3">
              {t("collab.goalReportNoNextSteps", {
                defaultValue: "No pending next steps",
              })}
            </p>
          ) : (
            <ul className="m-0 list-disc space-y-1 pl-4 text-sm text-fg-2">
              {nextSteps.map((step, index) => (
                <li key={index} className="break-words">
                  {step}
                </li>
              ))}
            </ul>
          )}
        </section>
        <ReportListSection
          title={t("collab.goalReportArtifacts", {
            defaultValue: "Artifacts",
          })}
          items={artifacts}
          renderItem={(item) => {
            const evidence = asArray<string>(item.evidence);
            return (
              <div className="space-y-1">
                <div className="flex flex-wrap gap-x-2">
                  <span className="font-mono text-fg-3">
                    {typeof item.taskId === "string" ? item.taskId : "—"}
                  </span>
                  {typeof item.title === "string" && item.title && (
                    <span className="font-medium text-fg-1">{item.title}</span>
                  )}
                </div>
                {typeof item.reportPath === "string" && item.reportPath && (
                  <div className="break-all font-mono text-caption text-fg-3">
                    {t("collab.goalReportPath", { defaultValue: "Report" })}:{" "}
                    {item.reportPath}
                  </div>
                )}
                {typeof item.logPath === "string" && item.logPath && (
                  <div className="break-all font-mono text-caption text-fg-3">
                    {t("collab.goalLogPath", { defaultValue: "Log" })}:{" "}
                    {item.logPath}
                  </div>
                )}
                {evidence.length > 0 && (
                  <div className="break-words text-caption text-fg-3">
                    {t("collab.goalEvidence", { defaultValue: "Evidence" })}:{" "}
                    {evidence.join(" · ")}
                  </div>
                )}
              </div>
            );
          }}
        />
        <ReportListSection
          title={t("collab.goalReportUnverified", {
            defaultValue: "Unverified",
          })}
          items={unverified}
          renderItem={(item) => (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5">
              <span className="font-mono text-fg-3">
                {typeof item.taskId === "string" ? item.taskId : "—"}
              </span>
              {typeof item.title === "string" && item.title && (
                <span className="font-medium text-fg-1">{item.title}</span>
              )}
              {typeof item.status === "string" && item.status && (
                <StatusBadge className={taskStatusClass(item.status)}>
                  {taskStatusLabel(item.status, t)}
                </StatusBadge>
              )}
              <span className="break-words">
                {typeof item.reason === "string" && item.reason
                  ? item.reason
                  : "—"}
              </span>
            </div>
          )}
        />
        <section className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportWake", { defaultValue: "Final wake" })}
          </h4>
          <div className="space-y-1 text-caption text-fg-2">
            <div>
              {t("collab.goalStageStatus", { defaultValue: "Status" })}:{" "}
              {wake.status || "—"}
            </div>
            {wake.agent && (
              <div>
                {t("collab.goalWakeAgent", { defaultValue: "Agent" })}:{" "}
                {wake.agent}
              </div>
            )}
            {wake.finishedAt && (
              <div>
                {t("collab.goalWakeFinishedAt", { defaultValue: "Finished" })}:{" "}
                {formatGoalTime(wake.finishedAt)}
              </div>
            )}
            {wake.error && (
              <div className="break-words text-danger-text">
                {t("collab.goalWakeError", { defaultValue: "Error" })}:{" "}
                {wake.error}
              </div>
            )}
          </div>
        </section>
        <section className="space-y-2">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportShutdown", { defaultValue: "Shutdown" })}
          </h4>
          <ShutdownInfo
            goal={goal}
            shutdown={reportShutdown}
            showFallbackNote={showShutdownFallback}
          />
        </section>
      </section>
    </div>
  );
}

function GoalDetailView({ goal }: { goal: CollabGoal }) {
  const { t } = useTranslation();
  const tasks = asArray<CollabGoalTask>(goal.tasks);
  const finalReport =
    goal.finalReport && typeof goal.finalReport === "object"
      ? goal.finalReport
      : null;
  const stopPolicy = goal.stopPolicy ?? {};
  const decisionPolicy = goal.decisionPolicy ?? {};
  const pendingPolicy = stopPolicy.pendingAtDeadline || "skip";
  const pendingPolicyLabel =
    pendingPolicy === "cancel"
      ? t("collab.goalPolicyPendingCancel", { defaultValue: "Cancel" })
      : pendingPolicy === "keep"
        ? t("collab.goalPolicyPendingKeep", { defaultValue: "Keep" })
        : t("collab.goalPolicyPendingSkip", { defaultValue: "Skip" });
  const decisionPolicyValue =
    decisionPolicy.onDecisionRequired === "skip-and-record" ||
    !decisionPolicy.onDecisionRequired
      ? t("collab.goalPolicyDecisionSkipAndRecord", {
          defaultValue: "Skip and record",
        })
      : decisionPolicy.onDecisionRequired;
  const deadlineMode = resolveDeadlineMode(goal);
  const deadlineModeLabel =
    deadlineMode === "deadline"
      ? t("collab.goalDeadlineModeDeadline", { defaultValue: "Fixed deadline" })
      : t("collab.goalDeadlineModeAllTerminal", {
          defaultValue: "Ends when all tasks finish",
        });
  return (
    <div className="space-y-5">
      <section className="space-y-3 rounded-panel border border-border bg-surface px-4 py-4">
        <h3 className="m-0 text-body font-semibold text-fg-1">
          {t("collab.goalsDetailTitle", { defaultValue: "Goal details" })}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <DetailField
            label={t("collab.goalObjective", { defaultValue: "Objective" })}
          >
            <span className="whitespace-pre-wrap">{goal.objective || "—"}</span>
          </DetailField>
          <DetailField
            label={t("collab.goalDeadlineMode", {
              defaultValue: "Deadline mode",
            })}
          >
            {deadlineModeLabel}
          </DetailField>
          <DetailField
            label={t("collab.goalDeadline", { defaultValue: "Deadline" })}
          >
            {goal.deadline
              ? goal.deadline
              : t("collab.goalNoDeadline", {
                  defaultValue: "No deadline (ends when all tasks finish)",
                })}
          </DetailField>
          <DetailField
            label={t("collab.goalStopPolicy", { defaultValue: "Stop policy" })}
          >
            <div className="space-y-0.5 text-caption text-fg-2">
              <div>
                {t("collab.goalStopPolicyPendingAtDeadline", {
                  defaultValue: "Pending at deadline",
                })}
                : {pendingPolicyLabel}
              </div>
              <div>
                {t("collab.goalStopPolicyWaitForRunning", {
                  defaultValue: "Wait for running tasks",
                })}
                :{" "}
                {stopPolicy.waitForRunning !== false
                  ? t("collab.goalPolicyYes", { defaultValue: "Yes" })
                  : t("collab.goalPolicyNo", { defaultValue: "No" })}
              </div>
              <div>
                {t("collab.goalStopPolicyShutdown", {
                  defaultValue: "Automatic shutdown",
                })}
                :{" "}
                {stopPolicy.shutdown === true
                  ? t("collab.goalPolicyOn", { defaultValue: "On" })
                  : t("collab.goalPolicyOff", { defaultValue: "Off" })}
              </div>
            </div>
          </DetailField>
          <DetailField
            label={t("collab.goalDecisionPolicy", {
              defaultValue: "Decision policy",
            })}
          >
            <div className="text-caption text-fg-2">
              {t("collab.goalDecisionPolicyOnDecisionRequired", {
                defaultValue: "When a decision is needed",
              })}
              : {decisionPolicyValue}
            </div>
          </DetailField>
        </div>
        <div className="space-y-1.5">
          <h4 className="m-0 text-sm font-semibold text-fg-1">
            {t("collab.goalReportShutdown", { defaultValue: "Shutdown" })}
          </h4>
          <ShutdownInfo goal={goal} shutdown={goal.shutdown} />
        </div>
      </section>

      <section className="space-y-2">
        <h4 className="m-0 text-sm font-semibold text-fg-1">
          {t("collab.goalTasksTitle", { defaultValue: "Tasks" })}
        </h4>
        {tasks.length === 0 ? (
          <p className="m-0 text-sm text-fg-3">
            {t("collab.goalNoTasks", { defaultValue: "No tasks" })}
          </p>
        ) : (
          <div className="space-y-2">
            {tasks.map((task, index) => (
              <TaskCard key={task.taskId || `task-${index}`} task={task} />
            ))}
          </div>
        )}
      </section>

      {finalReport ? (
        <FinalReportView report={finalReport} goal={goal} />
      ) : (
        <section className="rounded-panel border border-border bg-subtle/40 px-4 py-4 text-sm text-fg-2">
          {isActiveGoalStatus(goal.status)
            ? t("collab.goalFinalReportInProgress", {
                defaultValue:
                  "Goal is still in progress; no final report has been generated yet.",
              })
            : t("collab.goalFinalReportMissing", {
                defaultValue: "No final report available.",
              })}
        </section>
      )}
    </div>
  );
}

export function CollabGoalPanel({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const [manualSelectedKey, setManualSelectedKey] = useState<
    string | null | undefined
  >(undefined);
  const listQuery = useQuery({
    queryKey: ["collab-goals"],
    queryFn: () => invoke<CollabGoalsResponse>("get_collab_goals"),
    enabled: active,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: (query) => {
      if (!active) return false;
      const data = query.state.data as CollabGoalsResponse | undefined;
      const hasActive = asArray<CollabGoalProject>(data?.projects).some(
        (project) =>
          asArray<CollabGoalSummary>(project.goals).some((goal) =>
            isActiveGoalStatus(goal.status),
          ),
      );
      return hasActive ? GOAL_POLL_INTERVAL_MS : false;
    },
  });
  const data = listQuery.data;
  const warnings = asArray<string>(data?.warnings);
  const projects = asArray<CollabGoalProject>(data?.projects).filter(
    (project) => asArray<CollabGoalSummary>(project.goals).length > 0,
  );
  const allEntries = useMemo(
    () =>
      projects.flatMap((project) =>
        asArray<CollabGoalSummary>(project.goals).map((goal) => ({
          project: project.project,
          goal,
        })),
      ),
    [projects],
  );
  const defaultKey = useMemo(() => {
    const preferred =
      allEntries.find((entry) => entry.goal.status === "running") ??
      allEntries.find((entry) => entry.goal.status === "active") ??
      allEntries[0];
    return preferred
      ? goalKeyOf(preferred.project, preferred.goal.goalId ?? "")
      : null;
  }, [allEntries]);
  const effectiveSelectedKey =
    manualSelectedKey === undefined ? defaultKey : manualSelectedKey;
  const selectedEntry =
    allEntries.find(
      (entry) =>
        goalKeyOf(entry.project, entry.goal.goalId ?? "") ===
        effectiveSelectedKey,
    ) ?? null;
  useEffect(() => {
    if (
      manualSelectedKey &&
      !allEntries.some(
        (entry) =>
          goalKeyOf(entry.project, entry.goal.goalId ?? "") ===
          manualSelectedKey,
      )
    ) {
      setManualSelectedKey(undefined);
    }
  }, [allEntries, manualSelectedKey]);

  const selectedProject = selectedEntry?.project ?? "";
  const selectedGoalId = selectedEntry?.goal.goalId ?? "";
  const selectedListStatus = selectedEntry?.goal.status;
  const detailQuery = useQuery({
    queryKey: ["collab-goal", selectedProject, selectedGoalId],
    queryFn: async () => {
      const raw = await invoke<unknown>("get_collab_goal", {
        project: selectedProject,
        goalId: selectedGoalId,
      });
      return unwrapGoal(raw);
    },
    enabled: active && Boolean(selectedProject && selectedGoalId),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval:
      active && isActiveGoalStatus(selectedEntry?.goal.status)
        ? GOAL_POLL_INTERVAL_MS
        : false,
  });
  const previousSelectedStatusRef = useRef<{
    key: string;
    status?: string;
  }>({ key: "", status: undefined });
  useEffect(() => {
    if (!active || !selectedProject || !selectedGoalId) {
      previousSelectedStatusRef.current = { key: "", status: undefined };
      return;
    }
    const key = goalKeyOf(selectedProject, selectedGoalId);
    const previous = previousSelectedStatusRef.current;
    const wasActive =
      previous.key === key && isActiveGoalStatus(previous.status);
    const isTerminalNow =
      selectedListStatus !== undefined &&
      !isActiveGoalStatus(selectedListStatus);
    if (wasActive && isTerminalNow) {
      void detailQuery.refetch();
    }
    previousSelectedStatusRef.current = {
      key,
      status: selectedListStatus,
    };
  }, [
    active,
    detailQuery.refetch,
    selectedGoalId,
    selectedListStatus,
    selectedProject,
  ]);

  const listFetching = listQuery.isFetching;
  const detailFetching = detailQuery.isFetching;
  const refreshAll = () => {
    void listQuery.refetch();
    if (selectedProject && selectedGoalId) void detailQuery.refetch();
  };
  const toggleGoal = (key: string) => {
    setManualSelectedKey((current) => {
      const effective = current === undefined ? defaultKey : current;
      return effective === key ? null : key;
    });
  };
  const projectLabelOf = (project: string) => {
    const trimmed = project.trim();
    if (!trimmed)
      return t("collab.goalsUnknownProject", {
        defaultValue: "Unknown project",
      });
    return shortenHomePath(trimmed);
  };

  return (
    <section
      className="rounded-panel border border-border bg-surface"
      aria-label={t("collab.goalsTitle", { defaultValue: "Goals" })}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h2 className="m-0 text-body font-semibold text-fg-1">
              {t("collab.goalsTitle", { defaultValue: "Goals" })}
            </h2>
            <HelpTip
              title={t("collab.goalsHelpTitle", {
                defaultValue: "Goal mode (read-only)",
              })}
            >
              {t("collab.goalsHelpBody", {
                defaultValue:
                  "Shows project Goals, task progress, and final reports. Actions such as start/advance/decision remain in CLI; automatic shutdown is off by default and requires explicit authorization.",
              })}
            </HelpTip>
            <span className="rounded-full bg-subtle px-2 py-0.5 text-caption text-fg-2">
              {t("collab.goalReadOnly", { defaultValue: "Read-only" })}
            </span>
          </div>
          <p className="mt-1 text-sm text-fg-2">
            {t("collab.goalsBody", {
              defaultValue:
                "Read-only view of Goal progress and final reports. Create and advance Goals via CLI/Spec; this page never starts, advances, or shuts down anything.",
            })}
          </p>
        </div>
        <Button
          variant="outline"
          size="compact"
          onClick={refreshAll}
          disabled={!active || listFetching || detailFetching}
          title={t("collab.goalsRefresh", { defaultValue: "Refresh Goals" })}
          aria-label={t("collab.goalsRefresh", {
            defaultValue: "Refresh Goals",
          })}
        >
          <RefreshCw
            className={cn(
              "size-4",
              (listFetching || detailFetching) && "animate-spin",
            )}
          />
        </Button>
      </div>

      <div className="space-y-4 px-5 py-4">
        {warnings.length > 0 && (
          <div
            role="alert"
            className="rounded-control border border-warning-border bg-warning-soft px-3.5 py-2.5 text-caption text-warning-text"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="size-3.5" />
              {t("collab.goalsWarningsTitle", { defaultValue: "Warnings" })}
            </div>
            <ul className="m-0 mt-1 list-disc space-y-0.5 pl-4">
              {warnings.map((warning, index) => (
                <li key={index} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          </div>
        )}

        {listQuery.isLoading ? (
          <div className="py-2 text-sm text-fg-2">
            {t("collab.goalsLoading", { defaultValue: "Loading Goals…" })}
          </div>
        ) : listQuery.isError ? (
          <div className="space-y-2 py-2 text-sm text-danger-text">
            <div>
              {t("collab.goalsLoadFailed", {
                defaultValue: "Failed to load Goals",
              })}
              : {errorText(listQuery.error)}
            </div>
            <Button
              variant="outline"
              size="compact"
              onClick={() => void listQuery.refetch()}
            >
              {t("collab.goalsRetry", { defaultValue: "Retry" })}
            </Button>
          </div>
        ) : projects.length === 0 ? (
          <div className="py-6 text-center">
            <p className="m-0 text-sm font-medium text-fg-1">
              {t("collab.goalsEmptyTitle", { defaultValue: "No Goals yet" })}
            </p>
            <p className="m-0 mt-1 text-sm text-fg-2">
              {t("collab.goalsEmptyBody", {
                defaultValue:
                  "Create a Goal Spec and run the CLI (goal create/start) to see it here. This view is read-only.",
              })}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {projects.map((project) => {
              const goals = asArray<CollabGoalSummary>(project.goals);
              const projectKey = project.project || UNKNOWN_PROJECT_KEY;
              return (
                <div
                  key={projectKey}
                  className="overflow-hidden rounded-panel border border-border"
                >
                  <div className="flex h-9 items-center gap-2 bg-subtle px-3">
                    <span
                      className="min-w-0 flex-1 truncate font-semibold text-body text-fg-1"
                      title={project.project || undefined}
                    >
                      {projectLabelOf(project.project)}
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-fg-3">
                      {t("collab.goalTaskCount", {
                        defaultValue: "{{count}} tasks",
                        count: goals.reduce(
                          (sum, goal) => sum + (goal.taskCount ?? 0),
                          0,
                        ),
                      })}
                    </span>
                  </div>
                  <div className="divide-y divide-border">
                    {goals.map((goal, index) => {
                      const goalId = goal.goalId ?? "";
                      const key = goalKeyOf(project.project, goalId);
                      const open = effectiveSelectedKey === key;
                      const activeGoal = isActiveGoalStatus(goal.status);
                      const contentId = `collab-goal-${encodeURIComponent(project.project)}-${encodeURIComponent(goalId)}`;
                      return (
                        <div key={goalId || `goal-${index}`}>
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-controls={contentId}
                            onClick={() => toggleGoal(key)}
                            className="flex w-full min-w-0 items-start gap-2.5 bg-surface px-3 py-2.5 text-left transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            <ChevronDown
                              aria-hidden="true"
                              strokeWidth={2}
                              className={cn(
                                "mt-0.5 h-4 w-4 shrink-0 text-fg-2 transition-transform duration-150",
                                !open && "-rotate-90",
                              )}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="min-w-0 truncate font-medium text-fg-1">
                                  {goal.title || goalId || "—"}
                                </span>
                                <StatusBadge
                                  className={goalStatusClass(goal.status)}
                                >
                                  {goalStatusLabel(goal.status, t)}
                                </StatusBadge>
                                {activeGoal && (
                                  <span
                                    aria-hidden="true"
                                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-sky-500"
                                  />
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-3">
                                <span className="font-mono">
                                  {goalId || "—"}
                                </span>
                                <span>
                                  {goal.deadline
                                    ? t("collab.goalDeadline", {
                                        defaultValue: "Deadline: {{deadline}}",
                                        deadline: goal.deadline,
                                      })
                                    : t("collab.goalNoDeadline", {
                                        defaultValue:
                                          "No deadline (ends when all tasks finish)",
                                      })}
                                </span>
                                <span
                                  title={
                                    goal.updatedAt
                                      ? formatGoalTime(goal.updatedAt)
                                      : undefined
                                  }
                                >
                                  {t("collab.goalUpdatedAt", {
                                    defaultValue: "Updated {{time}}",
                                    time: formatGoalTime(goal.updatedAt),
                                  })}
                                </span>
                              </div>
                              <div className="mt-1.5">
                                <TaskCountBadges
                                  counts={goal.taskCounts}
                                  fallbackCount={goal.taskCount}
                                />
                              </div>
                            </div>
                          </button>
                          {open && (
                            <div
                              id={contentId}
                              className="border-t border-border bg-subtle/25 px-3 py-4"
                            >
                              {detailQuery.isLoading ? (
                                <div className="py-2 text-sm text-fg-2">
                                  {t("collab.goalsLoading", {
                                    defaultValue: "Loading Goals…",
                                  })}
                                </div>
                              ) : detailQuery.isError ? (
                                <div className="space-y-2 py-2 text-sm text-danger-text">
                                  <div>
                                    {t("collab.goalsDetailLoadFailed", {
                                      defaultValue:
                                        "Failed to load Goal details",
                                    })}
                                    : {errorText(detailQuery.error)}
                                  </div>
                                  <Button
                                    variant="outline"
                                    size="compact"
                                    onClick={() => void detailQuery.refetch()}
                                  >
                                    {t("collab.goalsRetry", {
                                      defaultValue: "Retry",
                                    })}
                                  </Button>
                                </div>
                              ) : detailQuery.data ? (
                                <GoalDetailView goal={detailQuery.data} />
                              ) : null}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
