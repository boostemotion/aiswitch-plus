import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsBlock, SettingsCard, SettingsRow } from "./SettingsLayout";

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

export function RtkSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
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
    onError: (e) => toast.error(String(e)),
  });
  async function setAgent(agent: Agent, enabled: boolean) {
    setBusy(true);
    try {
      await invoke("set_rtk_agent", { agent: agent.id, enabled });
      toast.success(t("rtk.settingUpdated"));
    } catch (error) {
      toast.error(String(error));
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <div className="space-y-6">
      <SettingsBlock
        title="RTK"
        actions={
          <Button
            variant="neutral"
            size="compact"
            onClick={() => void refresh()}
            disabled={status.isFetching}
            title={t("rtk.refresh")}
          >
            <RefreshCw
              className={status.isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"}
            />
          </Button>
        }
      >
        <SettingsCard>
          <SettingsRow
            label={
              status.data?.version ??
              (status.isLoading ? t("rtk.checking") : t("rtk.notDetected"))
            }
            description={status.data?.binary ?? undefined}
            control={
              !status.data?.version && (
                <Button
                  variant="neutral"
                  size="compact"
                  disabled={install.isPending}
                  onClick={() => install.mutate()}
                >
                  <Download className="h-4 w-4" />
                  {t("rtk.install")}
                </Button>
              )
            }
          />
          {status.data?.summary && (
            <SettingsRow
              label={t("rtk.commandsProcessed", {
                count: status.data.summary.total_commands,
              })}
              description={t("rtk.savings", {
                saved: status.data.summary.total_saved.toLocaleString(),
                percent: status.data.summary.avg_savings_pct.toFixed(1),
              })}
            />
          )}
        </SettingsCard>
        <p className="text-caption text-fg-2">{t("rtk.statsNote")}</p>
        {status.error && (
          <p className="text-caption text-danger">{String(status.error)}</p>
        )}
      </SettingsBlock>
      <SettingsBlock title={t("rtk.agents")}>
        <SettingsCard>
          {status.data?.agents.map((agent) => (
            <SettingsRow
              key={agent.id}
              label={names[agent.id] ?? agent.id}
              description={agent.path || undefined}
              control={
                <>
                  <span className="text-caption text-fg-2">
                    {agent.manageable
                      ? ""
                      : ["deepseek", "kimi", "grok"].includes(agent.id)
                        ? t("rtk.unsupported")
                        : t("rtk.notAdapted")}
                  </span>
                  <Switch
                    aria-label={names[agent.id]}
                    checked={agent.enabled}
                    disabled={
                      !agent.manageable ||
                      (!status.data?.version &&
                        !(
                          agent.enabled &&
                          ["opencode", "agy"].includes(agent.id)
                        )) ||
                      busy
                    }
                    onCheckedChange={(value) => void setAgent(agent, value)}
                  />
                </>
              }
            />
          ))}
        </SettingsCard>
        <p className="text-caption text-fg-2">{t("rtk.restartHint")}</p>
      </SettingsBlock>
    </div>
  );
}
