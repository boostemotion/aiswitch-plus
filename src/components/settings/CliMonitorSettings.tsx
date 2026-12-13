import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  BellOff,
  BellRing,
  CircleCheck,
  FileSearch,
  Loader2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cliMonitorApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SettingsBlock } from "./SettingsLayout";

const AGENTS = [
  { id: "codex", name: "Codex", mark: "CX" },
  { id: "claude", name: "Claude Code", mark: "CL" },
  { id: "opencode", name: "OpenCode", mark: "OC" },
  { id: "pi", name: "Pi", mark: "PI" },
  { id: "omp", name: "Oh My Pi", mark: "OMP" },
  { id: "agy", name: "Antigravity CLI", mark: "AG" },
] as const;

function Metric({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: string | number;
  detail?: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="min-w-0 px-4 py-4">
      <div className="flex items-center gap-2 text-caption text-fg-2">
        <span className="text-fg-3">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-2 truncate text-title font-semibold tabular-nums text-fg-1">
        {value}
      </div>
      {detail ? (
        <div className="mt-0.5 truncate text-caption text-fg-3">{detail}</div>
      ) : null}
    </div>
  );
}

export function CliMonitorSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isToggling, setIsToggling] = useState(false);
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [busyAgent, setBusyAgent] = useState<string | null>(null);

  const { data: status, isLoading } = useQuery({
    queryKey: ["cli-monitor-status"],
    queryFn: () => cliMonitorApi.getStatus(),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });

  const enabled = status?.running ?? false;
  const agentState = new Map(
    (status?.agents ?? []).map((agent) => [agent.id, agent.enabled]),
  );
  const enabledAgentCount = AGENTS.filter((agent) =>
    Boolean(agentState.get(agent.id)),
  ).length;

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["cli-monitor-status"] });

  const handleToggle = async () => {
    setIsToggling(true);
    try {
      await cliMonitorApi.setEnabled(!enabled);
      await refresh();
      toast.success(
        t(enabled ? "cliMonitor.disableSuccess" : "cliMonitor.enableSuccess"),
      );
    } catch (error) {
      console.error("Failed to toggle CLI monitor:", error);
      toast.error(t("cliMonitor.toggleFailed"));
    } finally {
      setIsToggling(false);
    }
  };

  const handleSendTest = async () => {
    setIsSendingTest(true);
    try {
      await cliMonitorApi.sendTestNotification();
      toast.success(t("cliMonitor.testSent"));
    } catch (error) {
      console.error("Failed to send test notification:", error);
      toast.error(
        t("cliMonitor.testFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleAgentToggle = async (agent: string, nextEnabled: boolean) => {
    setBusyAgent(agent);
    try {
      await cliMonitorApi.setAgentEnabled(agent, nextEnabled);
      await refresh();
      toast.success(t("cliMonitor.agentUpdated"));
    } catch (error) {
      console.error("Failed to update CLI monitor agent:", error);
      toast.error(t("cliMonitor.agentUpdateFailed"));
    } finally {
      setBusyAgent(null);
    }
  };

  return (
    <div className="space-y-7">
      <SettingsBlock
        title={
          <span className="inline-flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-control bg-subtle text-fg-2">
              <Bell className="size-4" />
            </span>
            {t("cliMonitor.sectionTitle")}
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            {enabled ? (
              <Button
                type="button"
                variant="neutral"
                size="compact"
                disabled={isSendingTest}
                onClick={() => void handleSendTest()}
              >
                {isSendingTest ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <BellRing className="size-4" />
                )}
                {t("cliMonitor.sendTest")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={enabled ? "neutral" : "solid"}
              size="compact"
              disabled={isToggling || isLoading}
              onClick={() => void handleToggle()}
            >
              {isToggling ? (
                <Loader2 className="size-4 animate-spin" />
              ) : enabled ? (
                <BellOff className="size-4" />
              ) : (
                <Bell className="size-4" />
              )}
              {enabled ? t("cliMonitor.disable") : t("cliMonitor.enable")}
            </Button>
          </div>
        }
      >
        <div className="overflow-hidden rounded-panel border border-border bg-surface">
          <div className="flex items-start gap-3 border-b border-border px-4 py-4">
            <div
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-control",
                enabled
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                  : "bg-warning-soft text-warning-text",
              )}
            >
              {enabled ? (
                <CircleCheck className="size-[18px]" />
              ) : (
                <BellOff className="size-[18px]" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-body font-semibold text-fg-1">
                {enabled
                  ? t("cliMonitor.statusRunning")
                  : t("cliMonitor.statusStopped")}
              </div>
              <p className="mt-1 text-caption text-fg-3">
                {t("cliMonitor.sectionDescription")}
              </p>
              <p className="mt-1 text-caption text-fg-3">
                {t("cliMonitor.trayHint")}
              </p>
            </div>
          </div>
          <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
            <Metric
              icon={<Bell className="size-4" />}
              label={t("cliMonitor.enabledAgents")}
              value={`${enabledAgentCount} / ${AGENTS.length}`}
            />
            <Metric
              icon={<FileSearch className="size-4" />}
              label={t("cliMonitor.sourcesWatched")}
              value={status?.filesWatched ?? 0}
            />
            <Metric
              icon={<Activity className="size-4" />}
              label={t("cliMonitor.eventsParsedShort")}
              value={status?.eventsParsed ?? 0}
            />
            <Metric
              icon={<BellRing className="size-4" />}
              label={t("cliMonitor.notificationsSent")}
              value={status?.eventCount ?? 0}
              detail={
                status?.lastEventAt
                  ? t("cliMonitor.lastEvent", {
                      time: new Date(status.lastEventAt).toLocaleString(),
                    })
                  : undefined
              }
            />
          </div>
        </div>

        {status && status.readErrors > 0 ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-panel border border-danger/30 bg-danger-soft px-3 py-2 text-caption text-danger-text"
          >
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {t("cliMonitor.readError", {
                count: status.readErrors,
                error: status.lastReadError ?? "",
              })}
            </span>
          </div>
        ) : null}
        {status && status.notifyErrorCount > 0 ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-panel border border-warning/30 bg-warning-soft px-3 py-2 text-caption text-warning-text"
          >
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {t("cliMonitor.notifyError", {
                count: status.notifyErrorCount,
                error: status.lastNotifyError ?? "",
              })}
            </span>
          </div>
        ) : null}
      </SettingsBlock>

      <SettingsBlock
        title={t("cliMonitor.agentsTitle")}
        actions={
          <span className="text-caption tabular-nums text-fg-3">
            {t("cliMonitor.enabledSummary", {
              enabled: enabledAgentCount,
              total: AGENTS.length,
            })}
          </span>
        }
      >
        <div className="overflow-hidden rounded-panel border border-border bg-surface">
          {AGENTS.map((agent, index) => {
            const agentEnabled = Boolean(agentState.get(agent.id));
            const isBusy = busyAgent === agent.id;
            return (
              <div
                key={agent.id}
                className={cn(
                  "flex min-h-[72px] items-center gap-3 px-4 py-3",
                  index > 0 && "border-t border-border",
                  !enabled && "opacity-60",
                )}
              >
                <span
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-control border text-caption font-semibold",
                    agentEnabled
                      ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border-border bg-subtle text-fg-3",
                  )}
                >
                  {agent.mark}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body font-medium text-fg-1">
                      {agent.name}
                    </span>
                    <span
                      className={cn(
                        "inline-flex h-5 items-center gap-1 rounded-full px-2 text-badge font-medium",
                        agentEnabled
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "bg-subtle text-fg-2",
                      )}
                    >
                      <span
                        className={cn(
                          "size-1 rounded-full",
                          agentEnabled ? "bg-emerald-500" : "bg-fg-3",
                        )}
                      />
                      {agentEnabled
                        ? t("cliMonitor.agentTracking")
                        : t("cliMonitor.agentPaused")}
                    </span>
                  </div>
                  <p className="m-0 mt-0.5 truncate text-caption text-fg-3">
                    {t(`cliMonitor.sources.${agent.id}`)}
                  </p>
                </div>
                {isBusy ? (
                  <Loader2 className="size-4 animate-spin text-fg-3" />
                ) : (
                  <Switch
                    aria-label={agent.name}
                    checked={agentEnabled}
                    disabled={!enabled || busyAgent !== null}
                    onCheckedChange={(value) =>
                      void handleAgentToggle(agent.id, value)
                    }
                  />
                )}
              </div>
            );
          })}
        </div>
        <p className="m-0 text-caption text-fg-3">
          {t("cliMonitor.agentHint")}
        </p>
      </SettingsBlock>
    </div>
  );
}
