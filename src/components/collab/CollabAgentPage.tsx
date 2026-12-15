import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  FolderOpen,
  History,
  RefreshCw,
  Sparkles,
  Terminal,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";

type CollabSkillStatus = {
  app: string;
  label: string;
  installed: boolean;
  path: string;
};

type CollabWorkerSummary = {
  project: string;
  sessionId: string;
  model: string;
  thinking: string;
  runs: number;
  lastStatus: string;
  lastUsedAt?: string;
  lastError: string;
  lastJobId?: string;
  lastSummary?: string;
  lastLogPath?: string;
  wakeStatus?: string;
  wakeAgent?: string;
  wakeError?: string;
};

type CollabStatus = {
  bridgeInstalled: boolean;
  bridgePath: string;
  stateDir: string;
  nodeVersion?: string;
  piCliPath?: string;
  piAgentDir?: string;
  provider: string;
  model: string;
  thinking: string;
  workerCount: number;
  workers: CollabWorkerSummary[];
  apps: CollabSkillStatus[];
};

function StatusPill({
  ok,
  children,
}: {
  ok: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption",
        ok
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "bg-warning-soft text-warning-text",
      )}
    >
      {ok ? (
        <CheckCircle2 className="size-3.5" />
      ) : (
        <AlertCircle className="size-3.5" />
      )}
      {children}
    </span>
  );
}

export function CollabAgentPage({
  onOpenSession,
}: {
  onOpenSession?: (target: { project: string; sessionId: string }) => void;
} = {}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const status = useQuery({
    queryKey: ["collab-status"],
    queryFn: () => invoke<CollabStatus>("get_collab_status"),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const setStatus = (next: CollabStatus) =>
    client.setQueryData(["collab-status"], next);
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["collab-status"] });
  const bridge = useMutation({
    mutationFn: () => invoke<CollabStatus>("install_collab_bridge"),
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.bridgeInstalled", { defaultValue: "协作桥接器已安装" }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const skill = useMutation({
    mutationFn: (app: string) =>
      invoke<CollabStatus>("install_collab_skill", { app }),
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.skillInstalled", { defaultValue: "协作 Skill 已安装" }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const all = useMutation({
    mutationFn: () => invoke<CollabStatus>("install_collab_all"),
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.allInstalled", {
          defaultValue: "协作代理已安装到全部主代理",
        }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const reset = useMutation({
    mutationFn: (project: string) =>
      invoke<string>("reset_collab_worker", { project }),
    onSuccess: async () => {
      await refresh();
      toast.success(
        t("collab.resetDone", {
          defaultValue: "下次派发会创建新的固定 Pi 会话",
        }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const data = status.data;
  const busy =
    all.isPending || bridge.isPending || skill.isPending || reset.isPending;
  const wakeStatusLabel = (wakeStatus?: string) => {
    switch (wakeStatus) {
      case "pending":
        return t("collab.wakePending", { defaultValue: "等待唤醒" });
      case "success":
        return t("collab.wakeSuccess", { defaultValue: "已唤醒" });
      case "failed":
        return t("collab.wakeFailed", { defaultValue: "唤醒失败" });
      case "unavailable":
        return t("collab.wakeUnavailable", { defaultValue: "无法唤醒" });
      case "skipped":
        return t("collab.wakeSkipped", { defaultValue: "未唤醒" });
      default:
        return "";
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<Sparkles className="h-5 w-5" strokeWidth={1.5} />}
        title={t("collab.title", { defaultValue: "协作代理" })}
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="neutral"
              size="compact"
              onClick={() => void refresh()}
              disabled={status.isFetching}
            >
              <RefreshCw
                className={cn("size-4", status.isFetching && "animate-spin")}
              />
              {t("collab.refresh", { defaultValue: "刷新" })}
            </Button>
            <Button size="compact" onClick={() => all.mutate()} disabled={busy}>
              <Bot className="size-4" />
              {t("collab.installAll", { defaultValue: "安装到全部主代理" })}
            </Button>
          </div>
        }
      />
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto w-full max-w-5xl space-y-6 px-6 py-5">
          <section className="grid gap-px overflow-hidden rounded-panel border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            <Metric
              label={t("collab.metricBridge", { defaultValue: "桥接器" })}
              ok={data?.bridgeInstalled}
              value={
                data?.bridgeInstalled
                  ? t("collab.ready", { defaultValue: "已安装" })
                  : t("collab.notInstalled", { defaultValue: "未安装" })
              }
            />
            <Metric
              label={t("collab.metricNode", { defaultValue: "Node.js" })}
              ok={Boolean(data?.nodeVersion)}
              value={
                data?.nodeVersion ||
                t("collab.missing", { defaultValue: "未找到" })
              }
            />
            <Metric
              label={t("collab.metricPi", { defaultValue: "Pi CLI" })}
              ok={Boolean(data?.piCliPath)}
              value={
                data?.piCliPath
                  ? t("collab.ready", { defaultValue: "已检测" })
                  : t("collab.missing", { defaultValue: "未找到" })
              }
            />
            <Metric
              label={t("collab.metricWorker", { defaultValue: "固定 Worker" })}
              ok={Boolean(data?.bridgeInstalled)}
              value={String(data?.workerCount ?? 0)}
            />
          </section>

          <section className="rounded-panel border border-border bg-surface">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <h2 className="m-0 text-body font-semibold text-fg-1">
                  {t("collab.workerTitle", { defaultValue: "Pi 编码代理" })}
                </h2>
                <p className="mt-1 text-sm text-fg-2">
                  {t("collab.workerBody", {
                    defaultValue: "每个项目复用一个固定 Pi 会话。",
                  })}
                </p>
              </div>
              <StatusPill ok={Boolean(data?.bridgeInstalled)}>
                {data?.bridgeInstalled
                  ? t("collab.ready", { defaultValue: "已安装" })
                  : t("collab.notInstalled", { defaultValue: "未安装" })}
              </StatusPill>
            </div>
            <div className="grid gap-4 px-5 py-4 md:grid-cols-2">
              <Info
                label={t("collab.model", { defaultValue: "模型" })}
                value={data ? data.provider + " / " + data.model : "-"}
              />
              <Info
                label={t("collab.thinking", { defaultValue: "思考档位" })}
                value={data?.thinking || "high"}
              />
              <Info
                label={t("collab.bridgePath", { defaultValue: "桥接器路径" })}
                value={data?.bridgePath || "-"}
                mono
              />
              <Info
                label={t("collab.statePath", { defaultValue: "状态目录" })}
                value={data?.stateDir || "-"}
                mono
              />
            </div>
            <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3">
              <Button
                variant="outline"
                size="compact"
                onClick={() => bridge.mutate()}
                disabled={busy}
              >
                <Terminal className="size-4" />
                {t("collab.installBridge", {
                  defaultValue: "安装 / 更新桥接器",
                })}
              </Button>
              <Button
                variant="ghost"
                size="compact"
                onClick={() => void invoke("open_collab_folder")}
              >
                <FolderOpen className="size-4" />
                {t("collab.openFolder", { defaultValue: "打开目录" })}
              </Button>
            </div>
          </section>

          <section className="rounded-panel border border-border bg-surface">
            <div className="border-b border-border px-5 py-4">
              <h2 className="m-0 text-body font-semibold text-fg-1">
                {t("collab.mainAgentsTitle", { defaultValue: "主代理接入" })}
              </h2>
              <p className="mt-1 text-sm text-fg-2">
                {t("collab.mainAgentsBody", {
                  defaultValue: "只安装协作 Skill，对下一次新对话生效。",
                })}
              </p>
            </div>
            <div className="divide-y divide-border">
              {data?.apps.map((app) => (
                <div
                  key={app.app}
                  className="flex flex-wrap items-center gap-3 px-5 py-3.5"
                >
                  <div className="min-w-44 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-fg-1">{app.label}</span>
                      <StatusPill ok={app.installed}>
                        {app.installed
                          ? t("collab.ready", { defaultValue: "已接入" })
                          : t("collab.notInstalled", {
                              defaultValue: "未接入",
                            })}
                      </StatusPill>
                    </div>
                    <div
                      className="mt-1 truncate text-xs text-fg-3"
                      title={app.path}
                    >
                      {app.path}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="compact"
                    onClick={() => skill.mutate(app.app)}
                    disabled={busy}
                  >
                    {app.installed
                      ? t("collab.updateSkill", { defaultValue: "更新 Skill" })
                      : t("collab.installSkill", {
                          defaultValue: "安装 Skill",
                        })}
                  </Button>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-panel border border-border bg-surface">
            <div className="border-b border-border px-5 py-4">
              <h2 className="m-0 text-body font-semibold text-fg-1">
                {t("collab.workersTitle", { defaultValue: "固定会话" })}
              </h2>
              <p className="mt-1 text-sm text-fg-2">
                {t("collab.workersBody", {
                  defaultValue: "每个项目固定复用同一个会话。",
                })}
              </p>
            </div>
            {data && data.workers.length > 0 ? (
              <div className="divide-y divide-border">
                {data.workers.map((worker) => (
                  <div
                    key={worker.project + worker.sessionId}
                    className="flex flex-wrap items-center gap-3 px-5 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-fg-1">
                        {worker.project}
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-fg-3">
                        {worker.sessionId}
                      </div>
                      <div className="mt-1 text-xs text-fg-2">
                        {worker.model} · {worker.thinking} · {worker.runs}{" "}
                        {t("collab.runs", { defaultValue: "次派发" })} ·{" "}
                        {worker.lastStatus}
                        {wakeStatusLabel(worker.wakeStatus) && (
                          <span
                            title={worker.wakeError || undefined}
                            className={
                              worker.wakeStatus === "failed"
                                ? " text-destructive"
                                : undefined
                            }
                          >
                            {" "}
                            ·{" "}
                            {t("collab.wakeLabel", {
                              defaultValue: "唤醒",
                            })}{" "}
                            {wakeStatusLabel(worker.wakeStatus)}
                          </span>
                        )}
                      </div>
                      {worker.lastSummary && (
                        <div
                          className="mt-1 truncate text-xs text-fg-3"
                          title={worker.lastSummary}
                        >
                          {worker.lastSummary.replace(/\s+/g, " ")}
                        </div>
                      )}
                    </div>
                    {onOpenSession && (
                      <Button
                        variant="outline"
                        size="compact"
                        onClick={() =>
                          onOpenSession({
                            project: worker.project,
                            sessionId: worker.sessionId,
                          })
                        }
                      >
                        <History className="size-4" />
                        {t("collab.openSession", {
                          defaultValue: "查看会话历史",
                        })}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="compact"
                      onClick={() => reset.mutate(worker.project)}
                      disabled={busy}
                    >
                      {t("collab.reset", { defaultValue: "重置会话" })}
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-5 py-8 text-center text-sm text-fg-2">
                {t("collab.noWorkers", {
                  defaultValue: "还没有固定会话，派发第一个任务后会自动创建。",
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  ok,
}: {
  label: string;
  value: string;
  ok?: boolean;
}) {
  return (
    <div className="min-w-0 bg-surface px-4 py-4">
      <div className="flex items-center gap-2 text-caption text-fg-2">
        {ok === undefined ? null : (
          <span
            className={cn(
              "size-1.5 rounded-full",
              ok ? "bg-emerald-500" : "bg-warning-text",
            )}
          />
        )}
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-2 truncate text-title font-semibold tabular-nums text-fg-1">
        {value}
      </div>
    </div>
  );
}

function Info({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-fg-3">{label}</div>
      <div
        className={cn(
          "mt-1 break-all text-sm text-fg-1",
          mono && "font-mono text-xs",
        )}
      >
        {value}
      </div>
    </div>
  );
}
