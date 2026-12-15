import { useEffect, useState } from "react";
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
  Save,
  Sparkles,
  Terminal,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PI_THINKING_LEVELS } from "@/config/piThinkingProfiles";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";

type CollabSkillStatus = {
  app: string;
  label: string;
  installed: boolean;
  outdated: boolean;
  path: string;
};

type CollabPiModel = {
  provider: string;
  model: string;
  thinkingSupported: boolean;
};

type CollabWorkerSummary = {
  project: string;
  role?: string;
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
  bridgeOutdated: boolean;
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

const modelOptionValue = (provider: string, model: string) =>
  JSON.stringify([provider, model]);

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
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  const modelsQuery = useQuery({
    queryKey: ["collab-pi-models"],
    queryFn: () => invoke<CollabPiModel[]>("list_collab_pi_models"),
    enabled: Boolean(status.data?.piCliPath),
    staleTime: 60_000,
    retry: false,
  });
  const setStatus = (next: CollabStatus) =>
    client.setQueryData(["collab-status"], next);
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["collab-status"] });
  const [selectedProvider, setSelectedProvider] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedThinking, setSelectedThinking] = useState("high");
  const data = status.data;
  useEffect(() => {
    if (!data) return;
    setSelectedProvider(data.provider);
    setSelectedModel(data.model);
    setSelectedThinking(data.thinking || "high");
  }, [data?.provider, data?.model, data?.thinking]);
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
    mutationFn: (target: { project: string; role: string }) =>
      invoke<string>("reset_collab_worker", target),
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
  const removeSkill = useMutation({
    mutationFn: (app: string) =>
      invoke<CollabStatus>("uninstall_collab_skill", { app }),
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.skillUninstalled", {
          defaultValue: "协作 Skill 已卸载",
        }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const saveConfig = useMutation({
    mutationFn: () =>
      invoke<CollabStatus>("save_collab_config", {
        provider: selectedProvider,
        model: selectedModel,
        thinking: selectedThinking,
      }),
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.configSaved", { defaultValue: "模型配置已保存" }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const busy =
    all.isPending ||
    bridge.isPending ||
    skill.isPending ||
    removeSkill.isPending ||
    reset.isPending ||
    saveConfig.isPending;
  const hasOutdated = Boolean(
    data && (data.bridgeOutdated || data.apps.some((app) => app.outdated)),
  );
  const allInstalled = Boolean(
    data &&
      data.bridgeInstalled &&
      data.apps.length > 0 &&
      data.apps.every((app) => app.installed),
  );
  const primaryUpToDate = allInstalled && !hasOutdated;
  const primaryLabel = hasOutdated
    ? t("collab.updateAll", { defaultValue: "更新全部" })
    : allInstalled
      ? t("collab.upToDate", { defaultValue: "已是最新" })
      : t("collab.installAll", { defaultValue: "安装到全部主代理" });
  const modelOptions = (() => {
    const loaded = modelsQuery.data ?? [];
    if (
      !data?.provider ||
      !data?.model ||
      loaded.some(
        (option) =>
          option.provider === data.provider && option.model === data.model,
      )
    ) {
      return loaded;
    }
    return [
      {
        provider: data.provider,
        model: data.model,
        thinkingSupported: true,
      },
      ...loaded,
    ];
  })();
  const selectedModelValue =
    selectedProvider && selectedModel
      ? modelOptionValue(selectedProvider, selectedModel)
      : "";
  const handleModelChange = (value: string) => {
    const match = modelOptions.find(
      (option) => modelOptionValue(option.provider, option.model) === value,
    );
    if (!match) return;
    setSelectedProvider(match.provider);
    setSelectedModel(match.model);
  };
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
            <Button
              size="compact"
              onClick={() => all.mutate()}
              disabled={busy || primaryUpToDate}
            >
              <Bot className="size-4" />
              {primaryLabel}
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
              ok={Boolean(data?.bridgeInstalled && !data?.bridgeOutdated)}
              value={
                !data?.bridgeInstalled
                  ? t("collab.notInstalled", { defaultValue: "未安装" })
                  : data.bridgeOutdated
                    ? t("collab.outdated", { defaultValue: "需更新" })
                    : t("collab.ready", { defaultValue: "已安装" })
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
              <StatusPill
                ok={Boolean(data?.bridgeInstalled && !data?.bridgeOutdated)}
              >
                {!data?.bridgeInstalled
                  ? t("collab.notInstalled", { defaultValue: "未安装" })
                  : data.bridgeOutdated
                    ? t("collab.outdated", { defaultValue: "需更新" })
                    : t("collab.ready", { defaultValue: "已安装" })}
              </StatusPill>
            </div>
            <div className="grid gap-4 px-5 py-4 md:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <div className="text-xs text-fg-3">
                  {t("collab.model", { defaultValue: "模型" })}
                </div>
                <Select
                  value={selectedModelValue}
                  onValueChange={handleModelChange}
                >
                  <SelectTrigger
                    aria-label={t("collab.model", { defaultValue: "模型" })}
                    className="w-full"
                  >
                    <SelectValue
                      placeholder={t("collab.chooseModel", {
                        defaultValue: "选择模型",
                      })}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {modelOptions.map((option) => (
                      <SelectItem
                        key={modelOptionValue(option.provider, option.model)}
                        value={modelOptionValue(option.provider, option.model)}
                      >
                        {option.provider} / {option.model}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <div className="text-xs text-fg-3">
                  {t("collab.thinking", { defaultValue: "思考档位" })}
                </div>
                <Select
                  value={selectedThinking}
                  onValueChange={setSelectedThinking}
                >
                  <SelectTrigger
                    aria-label={t("collab.thinking", {
                      defaultValue: "思考档位",
                    })}
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PI_THINKING_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {t(`pi.form.thinkingLevels.${level}`, {
                          defaultValue: level,
                        })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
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
                onClick={() => saveConfig.mutate()}
                disabled={
                  busy ||
                  !selectedProvider ||
                  !selectedModel ||
                  !selectedThinking
                }
              >
                <Save className="size-4" />
                {t("collab.saveConfig", { defaultValue: "保存配置" })}
              </Button>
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
                      <StatusPill ok={app.installed && !app.outdated}>
                        {!app.installed
                          ? t("collab.notInstalled", {
                              defaultValue: "未接入",
                            })
                          : app.outdated
                            ? t("collab.outdated", { defaultValue: "需更新" })
                            : t("collab.ready", { defaultValue: "已接入" })}
                      </StatusPill>
                    </div>
                    <div
                      className="mt-1 truncate text-xs text-fg-3"
                      title={app.path}
                    >
                      {app.path}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="compact"
                      onClick={() => skill.mutate(app.app)}
                      disabled={busy}
                    >
                      {!app.installed
                        ? t("collab.installSkill", {
                            defaultValue: "安装 Skill",
                          })
                        : app.outdated
                          ? t("collab.updateSkill", {
                              defaultValue: "更新 Skill",
                            })
                          : t("collab.reinstallSkill", {
                              defaultValue: "重新安装",
                            })}
                    </Button>
                    {app.installed && (
                      <Button
                        variant="ghost"
                        size="compact"
                        className="text-fg-2 hover:text-destructive"
                        onClick={() => removeSkill.mutate(app.app)}
                        disabled={busy}
                      >
                        {t("collab.uninstallSkill", {
                          defaultValue: "卸载 Skill",
                        })}
                      </Button>
                    )}
                  </div>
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
                    key={
                      worker.project +
                      ":" +
                      (worker.role || "coder") +
                      ":" +
                      worker.sessionId
                    }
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
                        {worker.role || "coder"} · {worker.model} ·{" "}
                        {worker.thinking} · {worker.runs}{" "}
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
                      onClick={() =>
                        reset.mutate({
                          project: worker.project,
                          role: worker.role || "coder",
                        })
                      }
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
