import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BadgeCheck,
  CircleGauge,
  Download,
  ExternalLink,
  Layers,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { settingsApi } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { SettingsBlock } from "./SettingsLayout";
import { isLinux } from "@/lib/platform";

type Agent = {
  id: string;
  enabled: boolean;
  manageable: boolean;
  path: string;
};

type Status = {
  version: string | null;
  binary: string | null;
  agents: Agent[];
  autoInstallSupported?: boolean;
  manualInstallHint?: string | null;
};

const ATTRIBUTION_URL = "https://github.com/ranxianglei/billion-context";

const names: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "Oh My Pi",
  dsh: "DeepSeek Harness",
  kimi: "Kimi Code",
  hermes: "Hermes Agent",
  zcode: "ZCode",
  workbuddy: "WorkBuddy",
  agy: "Antigravity CLI",
};
const MARKS: Record<string, string> = {
  claude: "CL",
  codex: "CX",
  opencode: "OC",
  pi: "PI",
  omp: "OMP",
  dsh: "DS",
  kimi: "KI",
  hermes: "HE",
  zcode: "ZC",
  workbuddy: "WB",
  agy: "AG",
};

function Metric({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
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
    </div>
  );
}

export function BillionContextSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ["billion-context-status"],
    queryFn: () => invoke<Status>("get_billion_context_status"),
  });
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["billion-context-status"] });
  const install = useMutation({
    mutationFn: () => invoke("install_billion_context"),
    onSuccess: async () => {
      await refresh();
      toast.success(
        t("billionContext.installComplete", {
          defaultValue: "Billion-context installed",
        }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });

  async function setAgent(agent: Agent, enabled: boolean) {
    setBusy(agent.id);
    try {
      await invoke("set_billion_context_agent", { agent: agent.id, enabled });
      toast.success(
        t("billionContext.settingUpdated", {
          defaultValue: "Setting updated. Restart the matching Agent.",
        }),
      );
    } catch (error) {
      toast.error(String(error));
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  const installed = Boolean(status.data?.version);
  const canAutoInstall =
    !isLinux() && status.data?.autoInstallSupported !== false;
  const manualInstallHint = status.data?.manualInstallHint?.trim() || null;
  const enabledCount =
    status.data?.agents.filter((agent) => agent.enabled).length ?? 0;
  const manageableCount =
    status.data?.agents.filter((agent) => agent.manageable).length ?? 0;

  return (
    <div className="space-y-7">
      <SettingsBlock
        title={
          <span className="inline-flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-control bg-subtle text-fg-2">
              <Layers className="size-4" />
            </span>
            Billion-context
          </span>
        }
        actions={
          <Button
            variant="neutral"
            size="compact"
            onClick={() => void refresh()}
            disabled={status.isFetching}
            title={t("billionContext.refresh", { defaultValue: "Refresh" })}
            aria-label={t("billionContext.refresh", {
              defaultValue: "Refresh",
            })}
          >
            <RefreshCw
              className={cn("size-4", status.isFetching && "animate-spin")}
            />
          </Button>
        }
      >
        <div className="overflow-hidden rounded-panel border border-border bg-surface">
          <div className="flex items-start gap-3 border-b border-border px-4 py-4">
            <div
              className={cn(
                "flex size-9 shrink-0 items-center justify-center rounded-control",
                installed
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                  : "bg-warning-soft text-warning-text",
              )}
            >
              <Terminal className="size-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-semibold text-fg-1">
                  {status.isLoading
                    ? t("billionContext.checking", { defaultValue: "Checking" })
                    : installed
                      ? t("billionContext.installedTitle", {
                          defaultValue: "Billion-context is ready",
                        })
                      : t("billionContext.notDetected", {
                          defaultValue: "Billion-context not detected",
                        })}
                </span>
                {installed && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-caption font-medium text-emerald-700 dark:text-emerald-300">
                    <BadgeCheck className="size-3.5" />
                    {status.data?.version}
                  </span>
                )}
              </div>
              <p className="mt-1 break-all text-caption text-fg-3">
                {status.data?.binary ??
                  t("billionContext.installDescription", {
                    defaultValue:
                      "Install billion-context to add native context compression to supported agents. Each Agent remains independently controlled.",
                  })}
              </p>
            </div>
            {!installed && !status.isLoading && canAutoInstall && (
              <Button
                variant="solid"
                size="compact"
                disabled={install.isPending}
                onClick={() => install.mutate()}
              >
                <Download className="size-4" />
                {t("billionContext.install", {
                  defaultValue: "Install Billion-context",
                })}
              </Button>
            )}
          </div>
          {!installed && !status.isLoading && !canAutoInstall && (
            <div className="border-b border-border bg-subtle/40 px-4 py-3 text-caption text-fg-2">
              <div className="font-medium text-fg-1">
                {t("billionContext.manualInstallTitle", {
                  defaultValue: "Manual installation",
                })}
              </div>
              <p className="m-0 mt-1 break-words">
                {manualInstallHint ??
                  t("billionContext.manualInstallFallback", {
                    defaultValue:
                      "Automatic installation is not available on this platform. Run `npm install -g billion-context@latest` and make sure bili is in PATH, then check again.",
                  })}
              </p>
            </div>
          )}

          <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
            <Metric
              icon={<CircleGauge className="size-4" />}
              label={t("billionContext.enabledAgents", {
                defaultValue: "Enabled agents",
              })}
              value={`${enabledCount} / ${manageableCount}`}
            />
            <Metric
              icon={<Terminal className="size-4" />}
              label={t("billionContext.metricCli", {
                defaultValue: "CLI version",
              })}
              value={
                status.data?.version ??
                t("billionContext.missing", { defaultValue: "Not found" })
              }
            />
          </div>
        </div>
        {status.error && (
          <p className="m-0 text-caption text-danger-text">
            {String(status.error)}
          </p>
        )}
      </SettingsBlock>

      <SettingsBlock
        title={t("billionContext.agents", { defaultValue: "Agents" })}
        actions={
          <span className="text-caption tabular-nums text-fg-3">
            {t("billionContext.enabledSummary", {
              defaultValue: "{{enabled}} enabled · {{total}} manageable",
              enabled: enabledCount,
              total: manageableCount,
            })}
          </span>
        }
      >
        <div className="overflow-hidden rounded-panel border border-border bg-surface">
          <div className="flex items-center gap-3 border-b border-border bg-subtle/55 px-4 py-2.5 text-caption font-medium text-fg-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-surface text-fg-3 shadow-v7-sm">
              <Layers className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              {t("billionContext.agentPanelTitle", {
                defaultValue: "Choose the Agents to integrate",
              })}
            </span>
            <span>
              {t("billionContext.integration", { defaultValue: "Status" })}
            </span>
          </div>
          <div className="divide-y divide-border">
            {status.data?.agents.map((agent) => {
              const unsupported = agent.id === "agy";
              const switchDisabled =
                !installed || !agent.manageable || busy !== null;
              const statusLabel = agent.enabled
                ? t("billionContext.statusEnabled", { defaultValue: "Enabled" })
                : agent.manageable
                  ? t("billionContext.statusReady", { defaultValue: "Ready" })
                  : unsupported
                    ? t("billionContext.unsupported", {
                        defaultValue: "Not supported by billion-context",
                      })
                    : t("billionContext.notAdapted", {
                        defaultValue:
                          "This switch is not available with the current configuration",
                      });
              const routingNote =
                agent.id === "codex"
                  ? t("billionContext.codexRoutingNote", {
                      defaultValue:
                        "Routing model traffic still needs the bili proxy/launcher; the native plugin alone does not route Codex traffic.",
                    })
                  : agent.id === "workbuddy"
                    ? t("billionContext.workbuddyRoutingNote", {
                        defaultValue:
                          "WorkBuddy routing still needs the bili proxy/launcher (resident bili).",
                      })
                    : null;
              return (
                <div
                  key={agent.id}
                  className="flex min-h-[68px] items-center gap-3 px-4 py-3"
                >
                  <span
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-control border text-caption font-semibold",
                      agent.enabled
                        ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-border bg-subtle text-fg-3",
                    )}
                    aria-hidden="true"
                  >
                    {MARKS[agent.id] ?? "AI"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-body font-medium text-fg-1">
                        {names[agent.id] ?? agent.id}
                      </span>
                      <span
                        className={cn(
                          "inline-flex h-5 items-center gap-1 rounded-full px-2 text-badge font-medium",
                          agent.enabled
                            ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : agent.manageable
                              ? "bg-subtle text-fg-2"
                              : "bg-warning-soft text-warning-text",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1 rounded-full",
                            agent.enabled
                              ? "bg-emerald-500"
                              : agent.manageable
                                ? "bg-fg-3"
                                : "bg-amber-500",
                          )}
                        />
                        {statusLabel}
                      </span>
                    </div>
                    <p className="m-0 mt-0.5 truncate text-caption text-fg-3">
                      {agent.path ||
                        t("billionContext.noConfigPath", {
                          defaultValue: "No maintainable configuration path",
                        })}
                    </p>
                    {routingNote && (
                      <p className="m-0 mt-1 text-caption text-warning-text">
                        {routingNote}
                      </p>
                    )}
                  </div>
                  <Switch
                    aria-label={names[agent.id] ?? agent.id}
                    checked={agent.enabled}
                    disabled={switchDisabled}
                    onCheckedChange={(value) => void setAgent(agent, value)}
                  />
                </div>
              );
            })}
          </div>
        </div>
        <p className="m-0 text-caption text-fg-3">
          {t("billionContext.restartHint", {
            defaultValue:
              "Restart the matching Agent after changing this setting.",
          })}
        </p>
        <p className="m-0 text-caption text-fg-3">
          <a
            href={ATTRIBUTION_URL}
            onClick={(event) => {
              event.preventDefault();
              void settingsApi.openExternal(ATTRIBUTION_URL);
            }}
            className="inline-flex items-center gap-1 underline decoration-border-strong underline-offset-2 transition-colors hover:text-fg-1"
          >
            {t("billionContext.attribution", {
              defaultValue: "Context compression provided by billion-context",
            })}
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </p>
      </SettingsBlock>
    </div>
  );
}
