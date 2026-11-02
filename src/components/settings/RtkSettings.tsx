import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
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
      toast.success("RTK 安装完成");
    },
    onError: (e) => toast.error(String(e)),
  });
  async function setAgent(agent: Agent, enabled: boolean) {
    setBusy(true);
    try {
      await invoke("set_rtk_agent", { agent: agent.id, enabled });
      toast.success("设置已更新，请重启对应 Agent");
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
            title="刷新"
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
              (status.isLoading ? "检测中" : "未检测到 RTK")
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
                  安装 RTK
                </Button>
              )
            }
          />
          {status.data?.summary && (
            <SettingsRow
              label={`已处理 ${status.data.summary.total_commands} 条命令`}
              description={`估算节省 ${status.data.summary.total_saved.toLocaleString()} token，命令输出减少 ${status.data.summary.avg_savings_pct.toFixed(1)}%`}
            />
          )}
        </SettingsCard>
        <p className="text-caption text-fg-2">
          统计来自本机 RTK，不区分 Agent。节省比例仅针对命令输出，并非总费用。
        </p>
        {status.error && (
          <p className="text-caption text-danger">{String(status.error)}</p>
        )}
      </SettingsBlock>
      <SettingsBlock title="Agent">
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
                        ? "RTK 暂不支持"
                        : "此开关尚未适配"}
                  </span>
                  <Switch
                    aria-label={names[agent.id]}
                    checked={agent.enabled}
                    disabled={
                      !agent.manageable ||
                      (!status.data?.version &&
                        !(agent.enabled && ["opencode", "agy"].includes(agent.id))) ||
                      busy
                    }
                    onCheckedChange={(value) => void setAgent(agent, value)}
                  />
                </>
              }
            />
          ))}
        </SettingsCard>
        <p className="text-caption text-fg-2">更改后重启对应 Agent。</p>
      </SettingsBlock>
    </div>
  );
}
