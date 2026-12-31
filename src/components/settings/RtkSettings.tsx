import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BadgeCheck,
  CircleGauge,
  Download,
  RefreshCw,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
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
type Summary = {
  total_commands: number;
  total_saved: number;
  avg_savings_pct: number;
};
type Status = {
  version: string | null;
  binary: string | null;
  summary: Summary | null;
  agents: Agent[];
  autoInstallSupported?: boolean;
  manualInstallHint?: string | null;
};

const names: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Antigravity CLI",
  opencode: "OpenCode",
  pi: "Pi",
  omp: "Oh My Pi",
  deepseek: "DeepSeek Harness",
  kimi: "Kimi Code",
  grok: "Grok Build",
};
const MARKS: Record<string, string> = {
  claude: "CL",
  codex: "CX",
  agy: "AG",
  opencode: "OC",
  pi: "PI",
  omp: "OMP",
  deepseek: "DS",
  kimi: "KI",
  grok: "GK",
};

function Metric({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: string;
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
      {detail && (
        <div className="mt-0.5 truncate text-caption text-fg-3">{detail}</div>
      )}
    </div>
  );
}

export function RtkSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ["rtk-status"],
    queryFn: () => invoke<Status>("get_rtk_status"),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["rtk-status"] });
  const install = useMutation({
    mutationFn: () => invoke("install_rtk"),
    onSuccess: async () => {
      await refresh();
      toast.success(t("rtk.installComplete"));
    },
    onError: (error) => toast.error(String(error)),
  });

  async function setAgent(agent: Agent, enabled: boolean) {
    setBusy(agent.id);
    try {
      await invoke("set_rtk_agent", { agent: agent.id, enabled });
      toast.success(t("rtk.settingUpdated"));
    } catch (error) {
      toast.error(String(error));
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  const summary = status.data?.summary;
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
              <Sparkles className="size-4" />
            </span>
            RTK
          </span>
        }
        actions={
          <Button
            variant="neutral"
            size="compact"
            onClick={() => void refresh()}
            disabled={status.isFetching}
            title={t("rtk.refresh")}
            aria-label={t("rtk.refresh")}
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
                    ? t("rtk.checking")
                    : installed
                      ? t("rtk.installedTitle", { defaultValue: "RTK 已就绪" })
                      : t("rtk.notDetected")}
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
                  t("rtk.installDescription", {
                    defaultValue:
                      "安装后可压缩终端命令输出；是否启用由你逐个 Agent 决定。",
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
                {t("rtk.install")}
              </Button>
            )}
          </div>
          {!installed && !status.isLoading && !canAutoInstall && (
            <div className="border-b border-border bg-subtle/40 px-4 py-3 text-caption text-fg-2">
              <div className="font-medium text-fg-1">
                {t("rtk.manualInstallTitle", {
                  defaultValue: "Manual installation",
                })}
              </div>
              <p className="m-0 mt-1 break-words">
                {manualInstallHint ??
                  t("rtk.manualInstallFallback", {
                    defaultValue:
                      "Automatic installation is not available on this platform. Install RTK manually and make sure rtk is in PATH, then check again.",
                  })}
              </p>
            </div>
          )}

          <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
            <Metric
              icon={<CircleGauge className="size-4" />}
              label={t("rtk.enabledAgents", {
                defaultValue: "已启用 Agent",
              })}
              value={`${enabledCount} / ${manageableCount}`}
            />
            <Metric
              icon={<Terminal className="size-4" />}
              label={t("rtk.totalCommands", {
                defaultValue: "处理命令",
              })}
              value={(summary?.total_commands ?? 0).toLocaleString()}
            />
            <Metric
              icon={<Sparkles className="size-4" />}
              label={t("rtk.tokensSaved", {
                defaultValue: "估算节省",
              })}
              value={(summary?.total_saved ?? 0).toLocaleString()}
              detail="tokens"
            />
            <Metric
              icon={<BadgeCheck className="size-4" />}
              label={t("rtk.outputReduced", {
                defaultValue: "输出压缩",
              })}
              value={`${(summary?.avg_savings_pct ?? 0).toFixed(1)}%`}
            />
          </div>
        </div>
        <p className="m-0 text-caption text-fg-3">{t("rtk.statsNote")}</p>
        {status.error && (
          <p className="m-0 text-caption text-danger-text">
            {String(status.error)}
          </p>
        )}
      </SettingsBlock>

      <SettingsBlock
        title={t("rtk.agents")}
        actions={
          <span className="text-caption tabular-nums text-fg-3">
            {t("rtk.enabledSummary", {
              defaultValue: "{{enabled}} 已启用 · {{total}} 可管理",
              enabled: enabledCount,
              total: manageableCount,
            })}
          </span>
        }
      >
        <div className="overflow-hidden rounded-panel border border-border bg-surface">
          <div className="flex items-center gap-3 border-b border-border bg-subtle/55 px-4 py-2.5 text-caption font-medium text-fg-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-surface text-fg-3 shadow-v7-sm">
              <Terminal className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              {t("rtk.agentPanelTitle", { defaultValue: "选择要接入的 Agent" })}
            </span>
            <span>{t("rtk.integration", { defaultValue: "接入状态" })}</span>
          </div>
          <div className="divide-y divide-border">
            {status.data?.agents.map((agent) => {
              const unsupported = ["deepseek", "kimi", "grok"].includes(
                agent.id,
              );
              const switchDisabled =
                !agent.manageable ||
                (!status.data?.version &&
                  !(agent.enabled && ["opencode", "agy"].includes(agent.id))) ||
                busy !== null;
              const statusKey = agent.enabled
                ? "rtk.statusEnabled"
                : agent.manageable
                  ? "rtk.statusReady"
                  : unsupported
                    ? "rtk.unsupported"
                    : "rtk.notAdapted";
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
                        {t(statusKey)}
                      </span>
                    </div>
                    <p className="m-0 mt-0.5 truncate text-caption text-fg-3">
                      {agent.path ||
                        t("rtk.noConfigPath", {
                          defaultValue: "暂无可安全接管的配置路径",
                        })}
                    </p>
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
        <p className="m-0 text-caption text-fg-3">{t("rtk.restartHint")}</p>
      </SettingsBlock>
    </div>
  );
}
