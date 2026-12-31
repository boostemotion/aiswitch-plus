import { useEffect, useMemo, useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Copy,
  Play,
  ChevronDown,
  FolderOpen,
  House,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PageTabs } from "@/components/ui/page-tabs";
import { HelpTip } from "@/components/ui/help-tip";
import { SearchField } from "@/components/ui/search-field";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/ui/searchable-select";
import {
  buildSessionResumeCommand,
  formatRelativeTime,
} from "@/components/sessions/utils";
import { copyText } from "@/lib/clipboard";
import { sessionsApi } from "@/lib/api/sessions";
import { useSettingsQuery } from "@/lib/query";
import { isMac, isWindows } from "@/lib/platform";
import { PI_THINKING_LEVELS } from "@/config/piThinkingProfiles";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { CollabGoalPanel } from "./CollabGoalPanel";

type CollabSkillStatus = {
  app: string;
  label: string;
  installed: boolean;
  outdated: boolean;
  skillVersion?: string;
  installedSkillVersion?: string | null;
  path: string;
};

type CollabPiModel = {
  provider: string;
  model: string;
  thinkingSupported: boolean;
};

type CollabRoleDefinition = {
  name: string;
  description: string;
  prompt: string;
  access: "exclusive" | "read-only";
};

type CollabRoleDraft = {
  originalName: string | null;
  name: string;
  description: string;
  prompt: string;
  access: "exclusive" | "read-only";
};

type CollabWorkerSummary = {
  project: string;
  mainAgent?: string;
  mainSessionId?: string;
  role?: string;
  accessMode?: string;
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
  bridgeVersion?: string;
  installedBridgeVersion?: string | null;
  bridgePath: string;
  stateDir: string;
  nodeVersion?: string;
  piCliPath?: string;
  piAgentDir?: string;
  provider: string;
  model: string;
  thinking: string;
  fallbackProvider?: string;
  fallbackModel?: string;
  fallbackThinking?: string;
  fallbackAfterConsecutiveFailures?: number;
  workerCount: number;
  workers: CollabWorkerSummary[];
  apps: CollabSkillStatus[];
  roles?: CollabRoleDefinition[];
};

type CollabQueueEntry = {
  id: string;
  role: string;
  status: string;
  priority: number;
  attempts: number;
  blocked: boolean;
  blockedReason?: string;
  cancelRequested?: boolean;
  jobId?: string;
  brief?: string;
  startedAt?: string | null;
  createdAt?: string;
};

type CollabQueueCounts = {
  pending: number;
  running: number;
  done: number;
  failed: number;
  cancelled: number;
};

type CollabQueueStatus = {
  project: string;
  mode: string;
  entries: CollabQueueEntry[];
  counts: CollabQueueCounts;
};

export type CollabCategory =
  | "overview"
  | "goals"
  | "queue"
  | "workers"
  | "roles";

const QUEUE_POLL_INTERVAL_MS = 3000;
const UNKNOWN_AGENT_KEY = "__unknown__";
const UNKNOWN_PROJECT_KEY = "__unknown_project__";

const MAIN_AGENT_NAMES: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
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
  initialCategory,
  onCategoryChange,
  initialExpandedProjects,
  onExpandedProjectsChange,
  initialExpandedQueueProjects,
  onExpandedQueueProjectsChange,
}: {
  onOpenSession?: (target: {
    project: string;
    sessionId: string;
    appId?: string;
  }) => void;
  initialCategory?: CollabCategory;
  onCategoryChange?: (category: CollabCategory) => void;
  initialExpandedProjects?: string[] | null;
  onExpandedProjectsChange?: (projects: string[]) => void;
  initialExpandedQueueProjects?: string[] | null;
  onExpandedQueueProjectsChange?: (projects: string[]) => void;
} = {}) {
  const { t } = useTranslation();
  const { data: settings } = useSettingsQuery();
  const terminalName = useMemo(() => {
    if (!isMac() && !isWindows()) return null;
    const platform = isMac() ? "macos" : "windows";
    const fallback = isMac() ? "terminal" : "cmd";
    const windowsTerminals = new Set(["cmd", "powershell", "wt"]);
    const configured = settings?.preferredTerminal;
    const value =
      platform === "windows" && configured && !windowsTerminals.has(configured)
        ? fallback
        : configured || fallback;
    const key = `settings.terminal.options.${platform}.${value}`;
    const label = t(key);
    return label === key ? value : label;
  }, [settings?.preferredTerminal, t]);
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
  const [selectedFallbackThinking, setSelectedFallbackThinking] =
    useState("high");
  const [selectedFallbackProvider, setSelectedFallbackProvider] = useState("");
  const [selectedFallbackModel, setSelectedFallbackModel] = useState("");
  const [fallbackThreshold, setFallbackThreshold] = useState("5");
  const [roleDraft, setRoleDraft] = useState<CollabRoleDraft | null>(null);
  const [category, setCategoryState] = useState<CollabCategory>(
    initialCategory ?? "overview",
  );
  const setCategory = (next: CollabCategory) => {
    setCategoryState(next);
    onCategoryChange?.(next);
  };
  const data = status.data;
  useEffect(() => {
    if (!data) return;
    setSelectedProvider(data.provider);
    setSelectedModel(data.model);
    setSelectedThinking(data.thinking || "high");
    setSelectedFallbackThinking(
      data.fallbackThinking || data.thinking || "high",
    );
    setSelectedFallbackProvider(data.fallbackProvider || "");
    setSelectedFallbackModel(data.fallbackModel || "");
    setFallbackThreshold(String(data.fallbackAfterConsecutiveFailures ?? 5));
  }, [
    data?.provider,
    data?.model,
    data?.thinking,
    data?.fallbackProvider,
    data?.fallbackModel,
    data?.fallbackThinking,
    data?.fallbackAfterConsecutiveFailures,
  ]);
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
    mutationFn: () => {
      const threshold = Number(fallbackThreshold);
      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 20) {
        throw new Error(
          t("collab.fallbackThresholdInvalid", {
            defaultValue: "连续失败切换阈值必须是 1 到 20 之间的整数",
          }),
        );
      }
      const sameAsPrimary =
        selectedFallbackProvider === selectedProvider &&
        selectedFallbackModel === selectedModel;
      return invoke<CollabStatus>("save_collab_config", {
        provider: selectedProvider,
        model: selectedModel,
        thinking: selectedThinking,
        fallbackProvider: sameAsPrimary ? "" : selectedFallbackProvider,
        fallbackModel: sameAsPrimary ? "" : selectedFallbackModel,
        fallbackThinking:
          sameAsPrimary || !selectedFallbackModel
            ? ""
            : selectedFallbackThinking,
        fallbackAfterConsecutiveFailures: threshold,
      });
    },
    onSuccess: (next) => {
      setStatus(next);
      toast.success(
        t("collab.configSaved", { defaultValue: "模型配置已保存" }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const saveRole = useMutation({
    mutationFn: (draft: CollabRoleDraft) =>
      invoke<CollabStatus>("save_collab_role", {
        name: draft.name.trim(),
        description: draft.description.trim(),
        prompt: draft.prompt.trim(),
        access: draft.access,
      }),
    onSuccess: (next) => {
      setStatus(next);
      setRoleDraft(null);
      toast.success(t("collab.roleSaved", { defaultValue: "角色定义已保存" }));
    },
    onError: (error) => toast.error(String(error)),
  });
  const deleteRole = useMutation({
    mutationFn: (name: string) =>
      invoke<CollabStatus>("delete_collab_role", { name }),
    onSuccess: (next, name) => {
      setStatus(next);
      setRoleDraft((current) =>
        current?.originalName === name ? null : current,
      );
      toast.success(
        t("collab.roleDeleted", { defaultValue: "角色定义已删除" }),
      );
    },
    onError: (error) => toast.error(String(error)),
  });
  const queueProjects: string[] = [];
  for (const worker of data?.workers ?? []) {
    if (worker.project && !queueProjects.includes(worker.project)) {
      queueProjects.push(worker.project);
    }
  }
  // 队列分类按项目聚合：以 collab-status 的 workers 收集全部协作项目，
  // 每个项目各发一次 get_collab_queue（复用现有命令，不新增接口）。
  const queueQueries = useQueries({
    queries: queueProjects.map((project) => ({
      queryKey: ["collab-queue", project],
      queryFn: () => invoke<CollabQueueStatus>("get_collab_queue", { project }),
      enabled: category === "queue" && Boolean(project),
      staleTime: 0,
      refetchOnMount: "always",
      retry: false,
      // 仅队列分类轮询；切走分类即停，窗口不可见时不轮询（TanStack 默认）。
      refetchInterval:
        category === "queue" && project ? QUEUE_POLL_INTERVAL_MS : false,
    })),
  });
  const queueProjectGroups = queueProjects
    .map((project, index) => {
      const entries = (queueQueries[index]?.data?.entries ?? []).filter(
        (entry) => entry.status === "pending" || entry.status === "running",
      );
      const runningWorkers = (data?.workers ?? []).filter(
        (worker) =>
          worker.project === project &&
          (worker.lastStatus === "running" || worker.lastStatus === "queued"),
      );
      const pending = entries.filter(
        (entry) => entry.status === "pending",
      ).length;
      const running = entries.length - pending;
      return {
        project,
        query: queueQueries[index],
        entries,
        pending,
        running,
        runningWorkers,
        hasRunning: running > 0 || runningWorkers.length > 0,
      };
    })
    .filter(
      (group) => group.entries.length > 0 || group.runningWorkers.length > 0,
    )
    .sort(
      (left, right) =>
        Number(right.hasRunning) - Number(left.hasRunning) ||
        right.entries.length - left.entries.length ||
        left.project.localeCompare(right.project),
    );
  const [expandedQueueProjects, setExpandedQueueProjects] =
    useState<Set<string> | null>(() =>
      initialExpandedQueueProjects
        ? new Set(initialExpandedQueueProjects)
        : null,
    );
  // 默认展开规则：有运行中队列任务的项目组全部展开（可多个），无运行任务时全部收起；
  // 仅 pending 的项目组不自动展开；手动展开/收起优先。
  const defaultExpandedQueueProjects = new Set(
    queueProjectGroups
      .filter(
        (group) =>
          group.running > 0 ||
          (group.entries.length === 0 && group.runningWorkers.length > 0),
      )
      .map((group) => group.project),
  );
  const isQueueProjectOpen = (project: string) =>
    expandedQueueProjects
      ? expandedQueueProjects.has(project)
      : defaultExpandedQueueProjects.has(project);
  const toggleQueueProject = (project: string) => {
    const next = new Set(expandedQueueProjects ?? defaultExpandedQueueProjects);
    if (next.has(project)) {
      next.delete(project);
    } else {
      next.add(project);
    }
    setExpandedQueueProjects(next);
    onExpandedQueueProjectsChange?.([...next]);
  };
  const queueAnyLoading = queueQueries.some((query) => query?.isLoading);
  const queueAnyFetching = queueQueries.some((query) => query?.isFetching);
  const queueFirstError = queueQueries.find((query) => query?.isError)?.error;
  const cancelQueueTask = useMutation({
    mutationFn: (target: { project: string; id: string }) =>
      invoke<CollabQueueStatus>("cancel_collab_queue_task", {
        project: target.project,
        id: target.id,
      }),
    onSuccess: (next, target) => {
      client.setQueryData(["collab-queue", target.project], next);
      toast.success(
        t("collab.queueCancelled", { defaultValue: "队列任务已取消" }),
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
    saveConfig.isPending ||
    saveRole.isPending ||
    deleteRole.isPending ||
    cancelQueueTask.isPending;
  const roleDefinitions = data?.roles ?? [];
  const startAddRole = () => {
    setRoleDraft({
      originalName: null,
      name: "",
      description: "",
      prompt: "",
      access: "read-only",
    });
  };
  const startEditRole = (role: CollabRoleDefinition) => {
    setRoleDraft({
      originalName: role.name,
      name: role.name,
      description: role.description,
      prompt: role.prompt,
      access: role.access,
    });
  };
  const parseSemverTriple = (value?: string | null) => {
    if (!value) return null;
    const core = value.trim().replace(/^v/i, "").split("-")[0];
    const parts = core.split(".");
    if (parts.length !== 3 || parts.some((part) => !/^\d+$/.test(part))) {
      return null;
    }
    return parts.map((part) => Number(part)) as [number, number, number];
  };
  const compareSemver = (
    left: string | null | undefined,
    right: string | null | undefined,
  ) => {
    const a = parseSemverTriple(left);
    const b = parseSemverTriple(right);
    if (!a || !b) return null;
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    }
    return 0;
  };
  const isLocalVersionNewer = (
    installedVersion: string | null | undefined,
    embeddedVersion: string | undefined,
  ) => compareSemver(installedVersion, embeddedVersion) === 1;
  const formatVersionLabel = (
    installedVersion: string | null | undefined,
    embeddedVersion: string | undefined,
    outdated: boolean | undefined,
    installed: boolean | undefined,
  ) => {
    const embedded = embeddedVersion ?? "unknown";
    const installedLabel = installedVersion ?? "unknown";
    if (!installed) return embedded;
    if (isLocalVersionNewer(installedVersion, embeddedVersion)) {
      return `${installedLabel}（${t("collab.localVersionNewerThanEmbedded", {
        defaultValue: "本地较新，高于内置 {{embedded}}",
        embedded,
      })}）`;
    }
    return outdated ? `${installedLabel} -> ${embedded}` : installedLabel;
  };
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
    const extras: typeof loaded = [];
    const pushIfMissing = (provider?: string, model?: string) => {
      if (
        provider &&
        model &&
        !loaded.some(
          (option) => option.provider === provider && option.model === model,
        ) &&
        !extras.some(
          (option) => option.provider === provider && option.model === model,
        )
      ) {
        extras.push({ provider, model, thinkingSupported: true });
      }
    };
    pushIfMissing(data?.provider, data?.model);
    pushIfMissing(data?.fallbackProvider, data?.fallbackModel);
    if (extras.length === 0) return loaded;
    return [...extras, ...loaded.filter((option) => !extras.includes(option))];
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
  const NO_FALLBACK_VALUE = "__ai_switch_no_fallback__";
  const selectedFallbackValue =
    selectedFallbackProvider && selectedFallbackModel
      ? modelOptionValue(selectedFallbackProvider, selectedFallbackModel)
      : NO_FALLBACK_VALUE;
  const fallbackSameAsPrimary =
    Boolean(selectedFallbackProvider && selectedFallbackModel) &&
    selectedFallbackProvider === selectedProvider &&
    selectedFallbackModel === selectedModel;
  const handleFallbackChange = (value: string) => {
    if (value === NO_FALLBACK_VALUE) {
      setSelectedFallbackProvider("");
      setSelectedFallbackModel("");
      return;
    }
    const match = modelOptions.find(
      (option) => modelOptionValue(option.provider, option.model) === value,
    );
    if (!match) return;
    setSelectedFallbackProvider(match.provider);
    setSelectedFallbackModel(match.model);
  };
  const modelSelectOptions: SearchableSelectOption[] = modelOptions.map(
    (option) => ({
      value: modelOptionValue(option.provider, option.model),
      label: `${option.provider} / ${option.model}`,
      keywords: [option.provider, option.model],
    }),
  );
  const fallbackSelectOptions: SearchableSelectOption[] = [
    {
      value: NO_FALLBACK_VALUE,
      label: t("collab.fallbackNone", {
        defaultValue: "不使用备用模型",
      }),
      keywords: [t("collab.fallbackNone", { defaultValue: "不使用备用模型" })],
    },
    ...modelSelectOptions,
  ];
  const searchModelsPlaceholder = t("collab.searchModels", {
    defaultValue: "搜索模型…",
  });
  const noMatchingModelsText = t("collab.noMatchingModels", {
    defaultValue: "没有匹配的模型",
  });
  const workerStatusLabel = (status?: string) => {
    switch (status) {
      case "queued":
        return t("collab.statusQueued", { defaultValue: "等待执行" });
      case "running":
        return t("collab.statusRunning", { defaultValue: "正在执行" });
      case "done":
        return t("collab.statusDone", { defaultValue: "已完成" });
      case "failed":
        return t("collab.statusFailed", { defaultValue: "失败" });
      case "new":
        return t("collab.statusNew", { defaultValue: "尚未派发" });
      default:
        return (
          status || t("collab.statusUnknown", { defaultValue: "未知状态" })
        );
    }
  };
  const mainAgentKeyOf = (worker: CollabWorkerSummary) =>
    worker.mainAgent || worker.wakeAgent || UNKNOWN_AGENT_KEY;
  const mainAgentLabelOf = (key: string) =>
    key === UNKNOWN_AGENT_KEY
      ? t("collab.unknownMainAgent", { defaultValue: "未知主代理" })
      : (MAIN_AGENT_NAMES[key] ?? key);
  const workerActivityTime = (worker: CollabWorkerSummary) => {
    const ms = worker.lastUsedAt ? Date.parse(worker.lastUsedAt) : NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  const isWorkerRunning = (worker: CollabWorkerSummary) =>
    worker.lastStatus === "running" || worker.lastStatus === "queued";
  // Running rows first, then most recent activity, then role name.
  const sortWorkersForDisplay = (workers: CollabWorkerSummary[]) =>
    [...workers].sort((left, right) => {
      const runningDiff =
        Number(isWorkerRunning(right)) - Number(isWorkerRunning(left));
      if (runningDiff !== 0) return runningDiff;
      const timeDiff = workerActivityTime(right) - workerActivityTime(left);
      if (timeDiff !== 0) return timeDiff;
      return (left.role || "coder").localeCompare(right.role || "coder");
    });
  const groupWorkersByAgent = (workers: CollabWorkerSummary[]) => {
    const groups = new Map<string, CollabWorkerSummary[]>();
    for (const worker of workers) {
      const key = mainAgentKeyOf(worker);
      const current = groups.get(key) ?? [];
      current.push(worker);
      groups.set(key, current);
    }
    return Array.from(groups, ([key, members]) => {
      const latest = members.reduce(
        (latestWorker, worker) =>
          workerActivityTime(worker) > workerActivityTime(latestWorker)
            ? worker
            : latestWorker,
        members[0],
      );
      return {
        key,
        label: mainAgentLabelOf(key),
        workers: sortWorkersForDisplay(members),
        lastUsedAt: latest?.lastUsedAt,
        latestTime: latest ? workerActivityTime(latest) : 0,
      };
    }).sort((left, right) => right.latestTime - left.latestTime);
  };
  const allAgentGroups = groupWorkersByAgent(data?.workers ?? []);
  const projectKeyOf = (worker: CollabWorkerSummary) =>
    worker.project?.trim() ? worker.project : UNKNOWN_PROJECT_KEY;
  const projectLabelOf = (key: string) =>
    key === UNKNOWN_PROJECT_KEY
      ? t("collab.unknownProject", { defaultValue: "未知项目" })
      : (key.split(/[\\/]/).filter(Boolean).pop() ?? key);
  const groupWorkersByProject = (workers: CollabWorkerSummary[]) => {
    const groups = new Map<string, CollabWorkerSummary[]>();
    for (const worker of workers) {
      const key = projectKeyOf(worker);
      const current = groups.get(key) ?? [];
      current.push(worker);
      groups.set(key, current);
    }
    return Array.from(groups, ([key, members]) => {
      const latestTime = members.reduce(
        (max, worker) => Math.max(max, workerActivityTime(worker)),
        0,
      );
      return {
        key,
        label: projectLabelOf(key),
        workers: sortWorkersForDisplay(members),
        workersCount: members.length,
        latestTime,
      };
    }).sort((left, right) => right.latestTime - left.latestTime);
  };
  const allProjectGroups = groupWorkersByProject(data?.workers ?? []);
  // 默认展开规则：有运行中 Worker（running/queued）的项目组全部展开（含多个）；
  // 没有任何运行中项目时展开排序后的第一个分组；手动展开/收起按分组单独覆盖默认值，
  // 这样切换一个分组不会冻结其他分组随运行状态变化自动展开/收起的行为。
  const runningProjectKeys = new Set(
    allProjectGroups
      .filter((group) =>
        group.workers.some((worker) => isWorkerRunning(worker)),
      )
      .map((group) => group.key),
  );
  const defaultExpandedProjects = new Set(
    runningProjectKeys.size > 0
      ? runningProjectKeys
      : allProjectGroups[0]
        ? [allProjectGroups[0].key]
        : [],
  );
  const initialExpandedProjectSet = useMemo(
    () => (initialExpandedProjects ? new Set(initialExpandedProjects) : null),
    [initialExpandedProjects],
  );
  const [workerQuery, setWorkerQuery] = useState("");
  const [agentFilter, setAgentFilter] = useState("all");
  const [manualProjectStates, setManualProjectStates] = useState<
    Map<string, boolean>
  >(() => new Map());
  const [initialProjectSnapshotApplied, setInitialProjectSnapshotApplied] =
    useState(() => initialExpandedProjectSet === null);
  useEffect(() => {
    if (initialProjectSnapshotApplied || allProjectGroups.length === 0) return;
    setManualProjectStates(
      new Map(
        allProjectGroups.map((group) => [
          group.key,
          initialExpandedProjectSet?.has(group.key) ?? false,
        ]),
      ),
    );
    setInitialProjectSnapshotApplied(true);
  }, [
    allProjectGroups,
    initialExpandedProjectSet,
    initialProjectSnapshotApplied,
  ]);
  const isFilteringWorkers = workerQuery.trim() !== "" || agentFilter !== "all";
  const visibleWorkers = (data?.workers ?? []).filter((worker) => {
    if (agentFilter !== "all" && mainAgentKeyOf(worker) !== agentFilter) {
      return false;
    }
    const query = workerQuery.trim().toLowerCase();
    return (
      !query ||
      (worker.role || "").toLowerCase().includes(query) ||
      (worker.model || "").toLowerCase().includes(query) ||
      (worker.project || "").toLowerCase().includes(query)
    );
  });
  const projectGroups = groupWorkersByProject(visibleWorkers);
  const resolveProjectGroupOpen = (
    key: string,
    states: Map<string, boolean>,
  ) => {
    if (states.has(key)) return states.get(key) ?? false;
    if (!initialProjectSnapshotApplied) {
      return initialExpandedProjectSet?.has(key) ?? false;
    }
    return defaultExpandedProjects.has(key);
  };
  const isProjectGroupOpen = (key: string) =>
    isFilteringWorkers || resolveProjectGroupOpen(key, manualProjectStates);
  const toggleProjectGroup = (key: string) => {
    const next = new Map(manualProjectStates);
    next.set(key, !resolveProjectGroupOpen(key, manualProjectStates));
    setManualProjectStates(next);
    setInitialProjectSnapshotApplied(true);
    onExpandedProjectsChange?.(
      allProjectGroups
        .filter((group) => resolveProjectGroupOpen(group.key, next))
        .map((group) => group.key),
    );
  };
  const queueEntrySummary = (entry: CollabQueueEntry) => {
    const text = (entry.brief || "")
      .split("\n")
      .map((line) => line.trim().replace(/\s+/g, " "))
      .find(Boolean);
    if (!text) return "";
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  };

  const BUILTIN_READONLY_ROLE_NAMES = new Set(["explore", "reviewer"]);
  const mainSessionTargetOf = (worker?: CollabWorkerSummary | null) => {
    if (!worker) return null;
    const agent = (worker.mainAgent || worker.wakeAgent || "")
      .trim()
      .toLowerCase();
    const sessionId = (worker.mainSessionId || "").trim();
    if (!sessionId || !/^[A-Za-z0-9._:-]+$/.test(sessionId)) return null;
    if (agent !== "codex" && agent !== "claude" && agent !== "opencode") {
      return null;
    }
    return { appId: agent, sessionId };
  };
  // Fixed Pi Worker rows open their own Pi session (which is hidden from the
  // history list), not the project's main-agent conversation.
  const workerSessionTargetOf = (worker: CollabWorkerSummary) => {
    const sessionId = (worker.sessionId || "").trim();
    if (!sessionId || !/^[A-Za-z0-9._:-]+$/.test(sessionId)) return null;
    return { appId: "pi", sessionId };
  };
  const openWorkerSessionConversation = (
    worker: CollabWorkerSummary,
    project: string,
  ) => {
    const target = workerSessionTargetOf(worker);
    if (!target || !onOpenSession) return;
    const projectDir =
      project === UNKNOWN_PROJECT_KEY ? "" : (worker.project ?? project);
    onOpenSession({
      project: projectDir,
      sessionId: target.sessionId,
      appId: target.appId,
    });
  };
  const mainSessionCommandOf = (worker: CollabWorkerSummary) => {
    const target = mainSessionTargetOf(worker);
    if (!target) return null;
    if (target.appId === "codex") return `codex resume ${target.sessionId}`;
    if (target.appId === "claude") return `claude --resume ${target.sessionId}`;
    return `opencode -s ${target.sessionId}`;
  };
  const portableMainSessionCommandOf = (worker: CollabWorkerSummary) => {
    const command = mainSessionCommandOf(worker);
    if (!command) return null;
    return (
      buildSessionResumeCommand({
        projectDir: worker.project,
        resumeCommand: command,
      }) ?? command
    );
  };
  const copyMainSessionCommand = async (worker: CollabWorkerSummary) => {
    const command = portableMainSessionCommandOf(worker);
    if (!command) return;
    try {
      await copyText(command);
      toast.success(
        t("collab.resumeCopied", {
          defaultValue: "已复制主代理恢复命令",
        }),
      );
    } catch (error) {
      toast.error(
        t("collab.resumeCopyFailed", {
          defaultValue: "复制失败：{{error}}",
          error: String(error),
        }),
      );
    }
  };
  const launchMainSession = async (worker: CollabWorkerSummary) => {
    const command = mainSessionCommandOf(worker);
    const portable = portableMainSessionCommandOf(worker);
    if (!command || !portable) return;
    if (!terminalName) {
      try {
        await copyText(portable);
        toast.success(
          t("collab.resumeCopied", {
            defaultValue: "已复制主代理恢复命令",
          }),
        );
      } catch (error) {
        toast.error(
          t("collab.resumeCopyFailed", {
            defaultValue: "复制失败：{{error}}",
            error: String(error),
          }),
        );
      }
      return;
    }
    try {
      await sessionsApi.launchTerminal({
        command,
        cwd: worker.project || undefined,
      });
      toast.success(
        t("collab.resumeLaunched", {
          defaultValue: "已在 {{terminal}} 中启动主代理会话",
          terminal: terminalName,
        }),
      );
    } catch (error) {
      try {
        await copyText(portable);
      } catch {}
      toast.error(
        t("collab.resumeLaunchFailed", {
          defaultValue:
            "无法打开 {{terminal}}：{{error}}。恢复命令已复制，可粘贴到终端运行。",
          terminal: terminalName,
          error: String(error),
        }),
      );
    }
  };
  const openMainSessionConversation = (
    worker: CollabWorkerSummary | undefined,
    project: string,
  ) => {
    const target = mainSessionTargetOf(worker);
    if (!target) {
      toast.error(
        t("collab.openMainSessionUnavailable", {
          defaultValue: "无法打开主代理对话：缺少有效的主代理会话 ID",
        }),
      );
      return;
    }
    if (!onOpenSession) return;
    const projectDir =
      project === UNKNOWN_PROJECT_KEY ? "" : (worker?.project ?? project);
    onOpenSession({
      project: projectDir,
      sessionId: target.sessionId,
      appId: target.appId,
    });
  };

  // 内置只读角色以当前角色定义为准：旧 state 里错误的 exclusive 不得盖过定义。
  const effectiveWorkerAccessMode = (worker: CollabWorkerSummary) => {
    const role = worker.role || "coder";
    if (!BUILTIN_READONLY_ROLE_NAMES.has(role)) {
      return worker.accessMode;
    }
    const definition = (data?.roles ?? []).find((item) => item.name === role);
    if (definition ? definition.access === "read-only" : true) {
      return "read-only";
    }
    return worker.accessMode;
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
        titleExtra={
          <HelpTip
            title={t("collab.titleHelpTitle", {
              defaultValue: "协作代理说明",
            })}
          >
            {t("collab.titleHelpBody", {
              defaultValue:
                "固定 Pi 子代理协作：主代理接入、固定会话与队列任务都在这里。",
            })}
          </HelpTip>
        }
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
      <div className="shrink-0 px-6 pt-1">
        <PageTabs<CollabCategory>
          className="h-11"
          aria-label={t("collab.categoryLabel", {
            defaultValue: "协作代理分类",
          })}
          idPrefix="collab-category"
          value={category}
          onValueChange={setCategory}
          items={[
            {
              value: "overview",
              label: t("collab.categoryOverview", {
                defaultValue: "概览",
              }),
            },
            {
              value: "goals",
              label: t("collab.goalTab", {
                defaultValue: "Goal",
              }),
            },
            {
              value: "queue",
              label: t("collab.queueTitle", {
                defaultValue: "队列任务",
              }),
            },
            {
              value: "workers",
              label: t("collab.workersTitle", {
                defaultValue: "固定会话",
              }),
            },
            {
              value: "roles",
              label: t("collab.roleLibraryTitle", {
                defaultValue: "角色定义",
              }),
            },
          ]}
        />
      </div>
      <div
        id="main-content"
        className="min-h-0 flex-1 overflow-y-auto scroll-stable"
      >
        <div className="mx-auto w-full max-w-5xl px-6 py-5">
          <div
            role="tabpanel"
            id="collab-category-panel-overview"
            aria-labelledby="collab-category-overview"
            hidden={category !== "overview"}
            className={category === "overview" ? "space-y-6" : "hidden"}
          >
            <section className="grid gap-px overflow-hidden rounded-panel border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
              <Metric
                label={t("collab.metricBridge", { defaultValue: "桥接器" })}
                ok={Boolean(data?.bridgeInstalled && !data?.bridgeOutdated)}
                value={
                  !data?.bridgeInstalled
                    ? t("collab.notInstalled", { defaultValue: "未安装" })
                    : data.bridgeOutdated
                      ? t("collab.outdated", { defaultValue: "需更新" })
                      : isLocalVersionNewer(
                            data.installedBridgeVersion,
                            data.bridgeVersion,
                          )
                        ? t("collab.localNewer", {
                            defaultValue: "本地较新",
                          })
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
                label={t("collab.metricWorker", {
                  defaultValue: "固定 Worker",
                })}
                ok={Boolean(data?.bridgeInstalled)}
                value={String(data?.workerCount ?? 0)}
              />
            </section>

            <section className="rounded-panel border border-border bg-surface">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
                <div className="flex items-center gap-1.5">
                  <h2 className="m-0 text-body font-semibold text-fg-1">
                    {t("collab.configCardTitle", {
                      defaultValue: "协作配置",
                    })}
                  </h2>
                </div>
                <div className="flex items-start gap-2">
                  <div className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-1">
                      <StatusPill
                        ok={Boolean(
                          data?.bridgeInstalled && !data?.bridgeOutdated,
                        )}
                      >
                        {!data?.bridgeInstalled
                          ? t("collab.notInstalled", { defaultValue: "未安装" })
                          : data.bridgeOutdated
                            ? t("collab.outdated", { defaultValue: "需更新" })
                            : t("collab.ready", { defaultValue: "已安装" })}
                      </StatusPill>
                      <HelpTip
                        title={t("collab.bridgeHelpTitle", {
                          defaultValue: "桥接器状态",
                        })}
                      >
                        {t("collab.bridgeHelpBody", {
                          defaultValue:
                            "显示桥接器与各主代理 Skill 的安装和过期状态；内容过期时可一键更新全部。",
                        })}
                      </HelpTip>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-fg-3">
                      {t("collab.bridgeVersionLabel", {
                        defaultValue: "桥接器版本 {{version}}",
                        version: formatVersionLabel(
                          data?.installedBridgeVersion,
                          data?.bridgeVersion,
                          data?.bridgeOutdated,
                          data?.bridgeInstalled,
                        ),
                      })}
                    </span>
                  </div>
                </div>
              </div>
              <div>
                <div className="px-5 pt-4">
                  <div className="flex items-center gap-1.5">
                    <h2 className="m-0 text-body font-semibold text-fg-1">
                      {t("collab.workerTitle", {
                        defaultValue: "Pi 编码代理",
                      })}
                    </h2>
                    <HelpTip
                      title={t("collab.workerHelpTitle", {
                        defaultValue: "Pi 编码代理配置",
                      })}
                    >
                      {t("collab.workerHelpBody", {
                        defaultValue:
                          "固定 Pi Worker 由主代理经桥接器派发，并复用各项目与角色的固定会话；模型与思考档位在这里保存。",
                      })}
                    </HelpTip>
                  </div>
                  <p className="mt-1 text-sm text-fg-2">
                    {t("collab.workerBody", {
                      defaultValue: "每个项目复用一个固定 Pi 会话。",
                    })}
                  </p>
                </div>
                <div className="grid gap-4 px-5 py-4 md:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <div className="text-xs text-fg-3">
                      {t("collab.model", { defaultValue: "模型" })}
                    </div>
                    <SearchableSelect
                      value={selectedModelValue}
                      options={modelSelectOptions}
                      onValueChange={handleModelChange}
                      aria-label={t("collab.model", {
                        defaultValue: "模型",
                      })}
                      placeholder={t("collab.chooseModel", {
                        defaultValue: "选择模型",
                      })}
                      searchPlaceholder={searchModelsPlaceholder}
                      emptyText={noMatchingModelsText}
                      className="w-full"
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <div className="text-xs text-fg-3">
                      {t("collab.fallbackModel", {
                        defaultValue: "备用模型",
                      })}
                    </div>
                    <SearchableSelect
                      value={selectedFallbackValue}
                      options={fallbackSelectOptions}
                      onValueChange={handleFallbackChange}
                      aria-label={t("collab.fallbackModel", {
                        defaultValue: "备用模型",
                      })}
                      placeholder={t("collab.fallbackNone", {
                        defaultValue: "不使用备用模型",
                      })}
                      searchPlaceholder={searchModelsPlaceholder}
                      emptyText={noMatchingModelsText}
                      className="w-full"
                    />
                    {fallbackSameAsPrimary && (
                      <div className="text-xs text-warning-text">
                        {t("collab.fallbackSameAsPrimary", {
                          defaultValue: "备用模型与主模型相同，将忽略备用模型",
                        })}
                      </div>
                    )}
                  </div>
                  <div className="grid min-w-0 gap-4 md:col-span-2 md:grid-cols-2">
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
                    <div className="min-w-0 space-y-1.5">
                      <div className="text-xs text-fg-3">
                        {t("collab.fallbackThinking", {
                          defaultValue: "备用模型思考档位",
                        })}
                      </div>
                      <Select
                        value={selectedFallbackThinking}
                        onValueChange={setSelectedFallbackThinking}
                        disabled={!selectedFallbackModel}
                      >
                        <SelectTrigger
                          aria-label={t("collab.fallbackThinking", {
                            defaultValue: "备用模型思考档位",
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
                  </div>
                  <div className="min-w-0 md:col-span-2 md:grid md:grid-cols-2 md:gap-4">
                    <div className="min-w-0 space-y-1.5">
                      <div className="text-xs text-fg-3">
                        {t("collab.fallbackThreshold", {
                          defaultValue: "连续失败切换阈值",
                        })}
                      </div>
                      <Input
                        type="number"
                        min={1}
                        max={20}
                        step={1}
                        aria-label={t("collab.fallbackThreshold", {
                          defaultValue: "连续失败切换阈值",
                        })}
                        value={fallbackThreshold}
                        onChange={(event) =>
                          setFallbackThreshold(event.target.value)
                        }
                        className="w-full"
                      />
                      <div className="text-caption text-fg-3">
                        {t("collab.fallbackThresholdHint", {
                          defaultValue:
                            "主模型连续失败达到阈值后才切换备用模型，成功一次即清零计数",
                        })}
                      </div>
                    </div>
                  </div>
                  <Info
                    label={t("collab.bridgePath", {
                      defaultValue: "桥接器路径",
                    })}
                    value={data?.bridgePath || "-"}
                    mono
                  />
                  <Info
                    label={t("collab.statePath", {
                      defaultValue: "状态目录",
                    })}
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
                    disabled={
                      busy ||
                      isLocalVersionNewer(
                        data?.installedBridgeVersion,
                        data?.bridgeVersion,
                      )
                    }
                    title={
                      isLocalVersionNewer(
                        data?.installedBridgeVersion,
                        data?.bridgeVersion,
                      )
                        ? t("collab.localNewerNoDowngrade", {
                            defaultValue: "本地版本较新，无需更新",
                          })
                        : undefined
                    }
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
                <div className="border-t border-border">
                  <div className="border-b border-border px-5 py-4">
                    <div className="flex items-center gap-1.5">
                      <h2 className="m-0 text-body font-semibold text-fg-1">
                        {t("collab.mainAgentsTitle", {
                          defaultValue: "主代理接入",
                        })}
                      </h2>
                      <HelpTip
                        title={t("collab.mainAgentsHelpTitle", {
                          defaultValue: "主代理接入说明",
                        })}
                      >
                        {t("collab.mainAgentsHelpBody", {
                          defaultValue:
                            "为 Codex、Claude Code、OpenCode 安装、更新或卸载协作 Skill；内容过期时会显示需更新。",
                        })}
                      </HelpTip>
                    </div>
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
                            <span className="font-medium text-fg-1">
                              {app.label}
                            </span>
                            <StatusPill ok={app.installed && !app.outdated}>
                              {!app.installed
                                ? t("collab.notInstalled", {
                                    defaultValue: "未接入",
                                  })
                                : app.outdated
                                  ? t("collab.outdated", {
                                      defaultValue: "需更新",
                                    })
                                  : isLocalVersionNewer(
                                        app.installedSkillVersion,
                                        app.skillVersion,
                                      )
                                    ? t("collab.localNewer", {
                                        defaultValue: "本地较新",
                                      })
                                    : t("collab.ready", {
                                        defaultValue: "已接入",
                                      })}
                            </StatusPill>
                            <span className="font-mono text-xs tabular-nums text-fg-3">
                              {t("collab.skillVersionLabel", {
                                defaultValue: "Skill 版本 {{version}}",
                                version: formatVersionLabel(
                                  app.installedSkillVersion,
                                  app.skillVersion,
                                  app.outdated,
                                  app.installed,
                                ),
                              })}
                            </span>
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
                            disabled={
                              busy ||
                              isLocalVersionNewer(
                                app.installedSkillVersion,
                                app.skillVersion,
                              )
                            }
                            title={
                              isLocalVersionNewer(
                                app.installedSkillVersion,
                                app.skillVersion,
                              )
                                ? t("collab.localNewerNoDowngrade", {
                                    defaultValue: "本地版本较新，无需更新",
                                  })
                                : undefined
                            }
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
                </div>
              </div>
            </section>
          </div>
          <div
            role="tabpanel"
            id="collab-category-panel-goals"
            aria-labelledby="collab-category-goals"
            hidden={category !== "goals"}
            className={category === "goals" ? undefined : "hidden"}
          >
            <CollabGoalPanel active={category === "goals"} />
          </div>
          <div
            role="tabpanel"
            id="collab-category-panel-queue"
            aria-labelledby="collab-category-queue"
            hidden={category !== "queue"}
            className={category === "queue" ? undefined : "hidden"}
          >
            <section className="rounded-panel border border-border bg-surface">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h2 className="m-0 text-body font-semibold text-fg-1">
                      {t("collab.queueTitle", { defaultValue: "队列任务" })}
                    </h2>
                    <HelpTip
                      title={t("collab.queueHelpTitle", {
                        defaultValue: "队列说明",
                      })}
                    >
                      {t("collab.queueHelpBody", {
                        defaultValue:
                          "这里只显示待处理和运行中的任务；已完成、失败和已取消的条目不在页面显示，但仍保留在桥接器中可通过 queue list 查询。任务会自动派发，完成后合并唤醒主代理。",
                      })}
                    </HelpTip>
                  </div>
                  <p className="mt-1 text-sm text-fg-2">
                    {t("collab.queueBody", {
                      defaultValue:
                        "按项目查看排队任务；队列任务通过桥接器自动派发。",
                    })}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="compact"
                  onClick={() =>
                    queueQueries.forEach((query) => void query?.refetch())
                  }
                  disabled={queueAnyFetching || queueProjects.length === 0}
                  title={t("collab.refresh", { defaultValue: "刷新" })}
                  aria-label={t("collab.refresh", { defaultValue: "刷新" })}
                >
                  <RefreshCw
                    className={cn("size-4", queueAnyFetching && "animate-spin")}
                  />
                </Button>
              </div>
              <div className="space-y-4 px-5 py-4">
                {queueAnyLoading && queueProjectGroups.length === 0 ? (
                  <div className="py-2 text-sm text-fg-2">
                    {t("collab.queueLoading", {
                      defaultValue: "加载中…",
                    })}
                  </div>
                ) : queueFirstError && queueProjectGroups.length === 0 ? (
                  <div className="py-2 text-sm text-danger-text">
                    {t("collab.queueLoadFailed", {
                      defaultValue: "加载队列失败",
                    })}
                    {": "}
                    {String(queueFirstError)}
                  </div>
                ) : queueProjectGroups.length === 0 ? (
                  <div className="py-2 text-sm text-fg-2">
                    {t("collab.queueEmpty", {
                      defaultValue: "暂无活跃队列任务。",
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {queueProjectGroups.map((group) => {
                      const open = isQueueProjectOpen(group.project);
                      const contentId = `collab-queue-project-${encodeURIComponent(group.project)}`;
                      return (
                        <div key={group.project}>
                          <div className="flex h-9 items-center gap-3 bg-subtle pe-3 ps-2.5">
                            <h3 className="m-0 flex min-w-0 flex-1 text-body font-semibold text-fg-1">
                              <button
                                type="button"
                                aria-expanded={open}
                                aria-controls={contentId}
                                onClick={() =>
                                  toggleQueueProject(group.project)
                                }
                                title={group.project}
                                className="flex h-7 w-full min-w-0 max-w-full items-center gap-2.5 rounded-control pe-2 ps-1.5 text-left font-semibold transition-colors hover:bg-selected"
                              >
                                <ChevronDown
                                  aria-hidden="true"
                                  strokeWidth={2}
                                  className={cn(
                                    "h-4 w-4 shrink-0 text-fg-2 transition-transform duration-150",
                                    !open && "-rotate-90",
                                  )}
                                />
                                {group.hasRunning && (
                                  <span
                                    aria-hidden="true"
                                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
                                  />
                                )}
                                <span className="shrink-0 whitespace-nowrap">
                                  {projectLabelOf(group.project)}
                                </span>
                                <span className="flex min-w-0 whitespace-nowrap text-caption font-normal text-fg-3">
                                  <span className="min-w-0 truncate">
                                    {group.project}
                                  </span>
                                </span>
                              </button>
                            </h3>
                            <span className="min-w-0 max-w-[55%] truncate whitespace-nowrap text-caption tabular-nums text-fg-2">
                              {t("collab.queueCounts", {
                                defaultValue:
                                  "待处理 {{pending}} · 运行中 {{running}}",
                                pending: group.pending,
                                running: group.running,
                              })}
                            </span>
                          </div>
                          {open && (
                            <div
                              id={contentId}
                              className="divide-y divide-border"
                            >
                              {group.entries.map((entry) => {
                                const queueBusy = cancelQueueTask.isPending;
                                const statusLabel =
                                  entry.status === "running"
                                    ? t("collab.queueStatusRunning", {
                                        defaultValue: "运行中",
                                      })
                                    : t("collab.queueStatusPending", {
                                        defaultValue: "等待中",
                                      });
                                const summary = queueEntrySummary(entry);
                                const startedMs = entry.startedAt
                                  ? Date.parse(entry.startedAt)
                                  : NaN;
                                return (
                                  <div
                                    key={entry.id}
                                    className="group flex flex-wrap items-center gap-2.5 bg-surface pe-3 ps-4 py-2.5 transition-colors hover:bg-subtle focus-within:bg-subtle"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                        <span className="rounded-full bg-subtle px-2 py-0.5 text-caption font-medium text-fg-1">
                                          {entry.role}
                                        </span>
                                        {entry.status === "running" && (
                                          <span
                                            aria-hidden="true"
                                            className="size-1.5 animate-pulse rounded-full bg-emerald-500"
                                          />
                                        )}
                                        <span
                                          className={cn(
                                            "inline-flex items-center rounded-full px-2 py-0.5 text-caption",
                                            entry.status === "running"
                                              ? "bg-sky-500/10 text-sky-700 dark:text-sky-300"
                                              : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                                          )}
                                        >
                                          {statusLabel}
                                        </span>
                                        {entry.cancelRequested && (
                                          <span className="text-xs text-warning-text">
                                            {t("collab.queueCancelRequested", {
                                              defaultValue: "已请求取消",
                                            })}
                                          </span>
                                        )}
                                      </div>
                                      {summary && (
                                        <div
                                          className="mt-0.5 truncate text-body text-fg-1"
                                          title={summary}
                                        >
                                          {summary}
                                        </div>
                                      )}
                                      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 whitespace-nowrap text-caption text-fg-2">
                                        <span>
                                          {t("collab.queuePriority", {
                                            defaultValue: "优先级 {{priority}}",
                                            priority: entry.priority,
                                          })}
                                          {" · "}
                                          {t("collab.queueAttempts", {
                                            defaultValue:
                                              "尝试 {{attempts}} 次",
                                            attempts: entry.attempts,
                                          })}
                                          {entry.jobId &&
                                            ` · job ${entry.jobId.length > 8 ? `${entry.jobId.slice(0, 8)}…` : entry.jobId}`}
                                          {Number.isFinite(startedMs) && (
                                            <>
                                              {" "}
                                              ·{" "}
                                              {t("collab.queueStarted", {
                                                defaultValue: "开始 {{time}}",
                                                time: formatRelativeTime(
                                                  startedMs,
                                                  t,
                                                ),
                                              })}
                                            </>
                                          )}
                                        </span>
                                      </div>
                                      {entry.blocked && (
                                        <div className="text-xs text-warning-text">
                                          {entry.blockedReason ||
                                            t("collab.queueBlocked", {
                                              defaultValue:
                                                "已阻塞：依赖失败或已取消",
                                            })}
                                        </div>
                                      )}
                                      {entry.status === "running" && (
                                        <div className="text-xs text-fg-3">
                                          {t("collab.queueCancelRunningNote", {
                                            defaultValue:
                                              "取消运行中的任务会先标记请求，再终止对应 worker 进程树。",
                                          })}
                                        </div>
                                      )}
                                    </div>
                                    <Button
                                      variant="ghost"
                                      size="compact"
                                      className="text-fg-2 hover:text-destructive"
                                      aria-label={t("collab.queueCancelLabel", {
                                        defaultValue: "取消任务 {{id}}",
                                        id: entry.id,
                                      })}
                                      onClick={() =>
                                        cancelQueueTask.mutate({
                                          project: group.project,
                                          id: entry.id,
                                        })
                                      }
                                      disabled={queueBusy}
                                    >
                                      {t("collab.queueCancel", {
                                        defaultValue: "取消",
                                      })}
                                    </Button>
                                  </div>
                                );
                              })}
                              {group.entries.length === 0 &&
                                group.runningWorkers.length > 0 && (
                                  <div
                                    role="status"
                                    aria-live="polite"
                                    className="px-5 py-3 text-sm text-fg-2"
                                  >
                                    {t("collab.queueEmptyWorkerRunning", {
                                      defaultValue:
                                        "队列为空；该项目的固定会话仍在运行旧任务（{{role}} / {{job}}）。完成后会自动派发队列任务并唤醒主代理。",
                                      role:
                                        group.runningWorkers[0].role || "coder",
                                      job:
                                        group.runningWorkers[0].lastJobId ||
                                        t("collab.queueWorkerUnknownJob", {
                                          defaultValue: "任务 ID 未知",
                                        }),
                                    })}
                                  </div>
                                )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>
          <div
            role="tabpanel"
            id="collab-category-panel-workers"
            aria-labelledby="collab-category-workers"
            hidden={category !== "workers"}
            className={category === "workers" ? undefined : "hidden"}
          >
            <section className="rounded-panel border border-border bg-surface">
              <div className="border-b border-border px-5 py-4">
                <div className="flex items-center gap-1.5">
                  <h2 className="m-0 text-body font-semibold text-fg-1">
                    {t("collab.workersTitle", { defaultValue: "固定会话" })}
                  </h2>
                  <HelpTip
                    title={t("collab.workersHelpTitle", {
                      defaultValue: "固定会话说明",
                    })}
                  >
                    {t("collab.workersHelpBody", {
                      defaultValue:
                        "按项目分组的固定 Pi 会话，运行中的会话置顶；更换固定会话只解除该角色绑定，不删除旧 Pi 历史。",
                    })}
                  </HelpTip>
                </div>
                <p className="mt-1 text-sm text-fg-2">
                  {t("collab.workersBody", {
                    defaultValue:
                      "固定会话按项目分组；每个角色复用一条 Pi 对话。",
                  })}
                </p>
                <p className="mt-2 rounded-control bg-subtle px-3 py-2 text-xs text-fg-2">
                  {t("collab.workersLimitBody", {
                    defaultValue:
                      "同一项目同时只允许一个可写或执行任务的 Worker，其他角色为只读并可并行。“更换固定会话”只会解除这个角色的绑定，下次派发创建新会话，旧 Pi 历史仍保留。",
                  })}
                </p>
              </div>
              {data && (data.workers?.length ?? 0) > 0 ? (
                <>
                  <div className="space-y-3 border-b border-border px-5 py-4">
                    <SearchField
                      id="collab-worker-search"
                      value={workerQuery}
                      onValueChange={setWorkerQuery}
                      clearLabel={t("collab.workerSearchClear", {
                        defaultValue: "清空搜索",
                      })}
                      aria-label={t("collab.workerSearch", {
                        defaultValue: "搜索固定会话",
                      })}
                      placeholder={t("collab.workerSearchPlaceholder", {
                        defaultValue: "搜索角色或模型",
                      })}
                      autoComplete="off"
                    />
                    <div
                      className="flex flex-wrap gap-1.5"
                      role="group"
                      aria-label={t("collab.workerAgentFilter", {
                        defaultValue: "按主代理筛选",
                      })}
                    >
                      <button
                        type="button"
                        aria-pressed={agentFilter === "all"}
                        onClick={() => setAgentFilter("all")}
                        className={cn(
                          "rounded-full border px-2.5 py-1 text-caption transition-colors",
                          agentFilter === "all"
                            ? "border-border-strong bg-subtle font-medium text-fg-1"
                            : "border-border bg-surface text-fg-2 hover:text-fg-1",
                        )}
                      >
                        {t("collab.allMainAgents", {
                          defaultValue: "全部",
                        })}
                      </button>
                      {allAgentGroups.map((group) => (
                        <button
                          key={group.key}
                          type="button"
                          aria-pressed={agentFilter === group.key}
                          onClick={() => setAgentFilter(group.key)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-caption transition-colors",
                            agentFilter === group.key
                              ? "border-border-strong bg-subtle font-medium text-fg-1"
                              : "border-border bg-surface text-fg-2 hover:text-fg-1",
                          )}
                        >
                          {group.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {projectGroups.length > 0 ? (
                    <div className="divide-y divide-border">
                      {projectGroups.map((projectGroup) => {
                        const projectOpen = isProjectGroupOpen(
                          projectGroup.key,
                        );
                        const projectContentId = `collab-project-${encodeURIComponent(projectGroup.key)}`;
                        // 主代理启动/复制动作属于项目分组：同一项目优先取带有效主代理会话的 Worker。
                        const headerWorker =
                          projectGroup.workers.find((worker) =>
                            Boolean(mainSessionCommandOf(worker)),
                          ) ?? projectGroup.workers[0];
                        const headerMainSessionTarget =
                          mainSessionTargetOf(headerWorker);
                        const headerMainSessionCommand = headerWorker
                          ? mainSessionCommandOf(headerWorker)
                          : null;
                        const headerMainSessionMissingReason =
                          headerWorker?.mainSessionId
                            ? t("collab.resumeUnknownMainAgent", {
                                defaultValue:
                                  "主代理类型未知，无法生成恢复命令",
                              })
                            : t("collab.resumeMissingMainSession", {
                                defaultValue:
                                  "缺少主代理会话 ID，无法恢复主代理会话",
                              });
                        const openHeaderMainSession = () =>
                          openMainSessionConversation(
                            headerWorker,
                            projectGroup.key,
                          );
                        return (
                          <div key={projectGroup.key}>
                            <div className="flex h-9 w-full items-center justify-between gap-2 bg-subtle pe-3 ps-2.5">
                              <h3 className="m-0 flex min-w-0 flex-1 items-center gap-0.5 text-body font-semibold text-fg-1">
                                <button
                                  type="button"
                                  aria-expanded={projectOpen}
                                  aria-controls={projectContentId}
                                  aria-label={t("collab.toggleProject", {
                                    defaultValue: "展开或收起 {{project}}",
                                    project: projectGroup.key,
                                  })}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    toggleProjectGroup(projectGroup.key);
                                  }}
                                  title={
                                    projectGroup.key === UNKNOWN_PROJECT_KEY
                                      ? undefined
                                      : projectGroup.key
                                  }
                                  className="flex h-7 w-6 shrink-0 items-center justify-center rounded-control text-fg-2 transition-colors hover:bg-selected"
                                >
                                  <ChevronDown
                                    aria-hidden="true"
                                    strokeWidth={2}
                                    className={cn(
                                      "h-4 w-4 shrink-0 transition-transform duration-150",
                                      !projectOpen && "-rotate-90",
                                    )}
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label={t(
                                    "collab.openProjectMainSession",
                                    {
                                      defaultValue:
                                        "打开 {{project}} 的主代理对话",
                                      project: projectGroup.label,
                                    },
                                  )}
                                  title={
                                    headerMainSessionTarget
                                      ? t("collab.openMainSessionHint", {
                                          defaultValue:
                                            "在会话历史中打开该项目的主代理对话",
                                        })
                                      : headerMainSessionMissingReason
                                  }
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    openHeaderMainSession();
                                  }}
                                  className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-control px-1.5 text-left font-semibold transition-colors hover:bg-selected"
                                >
                                  <span className="shrink-0 whitespace-nowrap">
                                    {projectGroup.label}
                                  </span>
                                  {projectGroup.key !== UNKNOWN_PROJECT_KEY && (
                                    <span className="min-w-0 truncate text-caption font-normal text-fg-3">
                                      {projectGroup.key}
                                    </span>
                                  )}
                                </button>
                              </h3>
                              {/* 整行右侧固定列：打开主页 / 复制 / 启动 / 摘要，所有项目行共享右边界的固定竖列。 */}
                              <div className="ms-auto grid shrink-0 grid-cols-[2rem_2rem_2rem_9.5rem] items-center gap-1">
                                <Button
                                  variant="ghost"
                                  size="compact"
                                  className="w-8 px-0"
                                  aria-label={t("collab.openHomeForProject", {
                                    defaultValue: "打开 {{project}} 的主页",
                                    project: projectGroup.label,
                                  })}
                                  title={
                                    headerMainSessionTarget
                                      ? t("collab.openMainSessionHint", {
                                          defaultValue:
                                            "在会话历史中打开该项目的主代理对话",
                                        })
                                      : headerMainSessionMissingReason
                                  }
                                  disabled={!headerMainSessionTarget}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    openHeaderMainSession();
                                  }}
                                >
                                  <House className="size-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="compact"
                                  className="w-8 px-0"
                                  aria-label={t(
                                    "collab.copyMainSessionCommand",
                                    {
                                      defaultValue: "复制主代理恢复命令",
                                    },
                                  )}
                                  title={
                                    headerMainSessionCommand
                                      ? portableMainSessionCommandOf(
                                          headerWorker,
                                        ) || headerMainSessionCommand
                                      : headerMainSessionMissingReason
                                  }
                                  disabled={!headerMainSessionCommand}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (headerWorker) {
                                      void copyMainSessionCommand(headerWorker);
                                    }
                                  }}
                                >
                                  <Copy className="size-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="compact"
                                  className="w-8 px-0"
                                  aria-label={t("collab.launchMainSession", {
                                    defaultValue: "一键启动主代理会话",
                                  })}
                                  title={
                                    headerMainSessionCommand
                                      ? terminalName
                                        ? t("collab.launchMainSessionHint", {
                                            defaultValue:
                                              "在 {{terminal}} 中启动主代理会话",
                                            terminal: terminalName,
                                          })
                                        : t(
                                            "collab.launchMainSessionNoTerminal",
                                            {
                                              defaultValue:
                                                "当前平台未配置可用终端，点击复制恢复命令",
                                            },
                                          )
                                      : headerMainSessionMissingReason
                                  }
                                  disabled={!headerMainSessionCommand}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (headerWorker) {
                                      void launchMainSession(headerWorker);
                                    }
                                  }}
                                >
                                  <Play className="size-4" />
                                </Button>
                                <span
                                  className="min-w-0 w-full truncate whitespace-nowrap text-end text-caption tabular-nums text-fg-2"
                                  title={
                                    projectGroup.key === UNKNOWN_PROJECT_KEY
                                      ? undefined
                                      : projectGroup.key
                                  }
                                >
                                  {t("collab.workerProjectGroupMeta", {
                                    defaultValue: "{{count}} 个会话 · {{time}}",
                                    count: projectGroup.workersCount,
                                    time:
                                      projectGroup.latestTime > 0
                                        ? formatRelativeTime(
                                            projectGroup.latestTime,
                                            t,
                                          )
                                        : "-",
                                  })}
                                </span>
                              </div>
                            </div>
                            {projectOpen && (
                              <div
                                id={projectContentId}
                                className="divide-y divide-border"
                              >
                                {projectGroup.workers.map((worker) => {
                                  const readOnly =
                                    effectiveWorkerAccessMode(worker) ===
                                    "read-only";
                                  const roleName = worker.role || "coder";
                                  const builtinResearchRole =
                                    BUILTIN_READONLY_ROLE_NAMES.has(roleName);
                                  const isRunning =
                                    worker.lastStatus === "running" ||
                                    worker.lastStatus === "queued";
                                  const lastActiveMs = worker.lastUsedAt
                                    ? Date.parse(worker.lastUsedAt)
                                    : NaN;
                                  const openWorkerSession =
                                    onOpenSession &&
                                    workerSessionTargetOf(worker)
                                      ? () =>
                                          openWorkerSessionConversation(
                                            worker,
                                            projectGroup.key,
                                          )
                                      : undefined;
                                  return (
                                    <div
                                      key={
                                        worker.project +
                                        ":" +
                                        (worker.role || "coder") +
                                        ":" +
                                        worker.sessionId
                                      }
                                      role={
                                        openWorkerSession ? "link" : undefined
                                      }
                                      tabIndex={
                                        openWorkerSession ? 0 : undefined
                                      }
                                      aria-label={
                                        openWorkerSession
                                          ? t(
                                              "collab.openWorkerSessionRowLabel",
                                              {
                                                defaultValue:
                                                  "打开 {{role}} 的固定会话",
                                                role: worker.role || "coder",
                                              },
                                            )
                                          : undefined
                                      }
                                      onClick={openWorkerSession}
                                      onKeyDown={(event) => {
                                        if (
                                          !openWorkerSession ||
                                          event.target !== event.currentTarget
                                        ) {
                                          return;
                                        }
                                        if (
                                          event.key === "Enter" ||
                                          event.key === " "
                                        ) {
                                          event.preventDefault();
                                          openWorkerSession();
                                        }
                                      }}
                                      className={cn(
                                        "group flex flex-wrap items-center gap-2.5 bg-surface pe-3 ps-4 py-2.5 transition-colors hover:bg-subtle focus-within:bg-subtle",
                                        openWorkerSession &&
                                          "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                      )}
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                          <span className="rounded-full bg-subtle px-2 py-0.5 text-caption font-medium text-fg-1">
                                            {worker.role || "coder"}
                                          </span>
                                          <span className="rounded-full bg-subtle px-2 py-0.5 text-caption text-fg-2">
                                            {mainAgentLabelOf(
                                              mainAgentKeyOf(worker),
                                            )}
                                          </span>
                                          {isRunning && (
                                            <span
                                              aria-hidden="true"
                                              title={workerStatusLabel(
                                                worker.lastStatus,
                                              )}
                                              className="size-1.5 animate-pulse rounded-full bg-emerald-500"
                                            />
                                          )}
                                          <span
                                            className={cn(
                                              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption",
                                              readOnly
                                                ? "bg-sky-500/10 text-sky-700 dark:text-sky-300"
                                                : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                                            )}
                                            title={
                                              readOnly && builtinResearchRole
                                                ? t(
                                                    "collab.accessReadOnlyResearchHint",
                                                    {
                                                      defaultValue:
                                                        "只读研究：read/grep/find/ls 与只读 shell 搜索（bash/powershell），不可 edit/write 项目文件",
                                                    },
                                                  )
                                                : undefined
                                            }
                                          >
                                            {readOnly
                                              ? builtinResearchRole
                                                ? t(
                                                    "collab.accessReadOnlyResearch",
                                                    {
                                                      defaultValue: "只读研究",
                                                    },
                                                  )
                                                : t("collab.accessReadOnly", {
                                                    defaultValue: "只读并行",
                                                  })
                                              : t("collab.accessExclusive", {
                                                  defaultValue: "独占可写/执行",
                                                })}
                                          </span>
                                        </div>
                                        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 whitespace-nowrap text-caption text-fg-2">
                                          <span className="truncate">
                                            {worker.model} · {worker.thinking} ·{" "}
                                            {worker.runs}{" "}
                                            {t("collab.runs", {
                                              defaultValue: "次派发",
                                            })}
                                          </span>
                                          <span aria-hidden="true">·</span>
                                          <span className="truncate font-mono">
                                            {worker.sessionId}
                                          </span>
                                        </div>
                                        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 whitespace-nowrap text-caption text-fg-2">
                                          {workerStatusLabel(worker.lastStatus)}
                                          {Number.isFinite(lastActiveMs) && (
                                            <span>
                                              {" "}
                                              ·{" "}
                                              {t("collab.lastActive", {
                                                defaultValue:
                                                  "上次活动 {{time}}",
                                                time: formatRelativeTime(
                                                  lastActiveMs,
                                                  t,
                                                ),
                                              })}
                                            </span>
                                          )}
                                          {(worker.lastStatus === "running" ||
                                            worker.lastStatus === "queued") &&
                                            wakeStatusLabel(
                                              worker.wakeStatus,
                                            ) && (
                                              <span
                                                title={
                                                  worker.wakeError || undefined
                                                }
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
                                                {wakeStatusLabel(
                                                  worker.wakeStatus,
                                                )}
                                              </span>
                                            )}
                                        </div>
                                        {worker.lastSummary && (
                                          <div
                                            className="mt-0.5 truncate text-caption text-fg-3"
                                            title={worker.lastSummary}
                                          >
                                            {worker.lastSummary.replace(
                                              /\s+/g,
                                              " ",
                                            )}
                                          </div>
                                        )}
                                      </div>
                                      <Button
                                        variant="ghost"
                                        size="compact"
                                        title={t("collab.replaceSessionHint", {
                                          defaultValue:
                                            "解除当前会话绑定；旧 Pi 历史不会删除，下次派发会创建一条新会话。",
                                        })}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          reset.mutate({
                                            project: worker.project,
                                            role: worker.role || "coder",
                                          });
                                        }}
                                        disabled={busy}
                                      >
                                        {t("collab.replaceSession", {
                                          defaultValue: "更换固定会话",
                                        })}
                                      </Button>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="px-5 py-8 text-center text-sm text-fg-2">
                      {t("collab.noWorkerMatches", {
                        defaultValue: "没有匹配的固定会话。",
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className="px-5 py-8 text-center text-sm text-fg-2">
                  {t("collab.noWorkers", {
                    defaultValue:
                      "还没有固定会话，派发第一个任务后会自动创建。",
                  })}
                </div>
              )}
            </section>
          </div>
          <div
            role="tabpanel"
            id="collab-category-panel-roles"
            aria-labelledby="collab-category-roles"
            hidden={category !== "roles"}
            className={category === "roles" ? undefined : "hidden"}
          >
            <section className="rounded-panel border border-border bg-surface">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h2 className="m-0 text-body font-semibold text-fg-1">
                      {t("collab.roleLibraryTitle", {
                        defaultValue: "角色定义",
                      })}
                    </h2>
                    <HelpTip
                      title={t("collab.roleLibraryHelpTitle", {
                        defaultValue: "角色定义说明",
                      })}
                    >
                      {t("collab.roleLibraryHelpBody", {
                        defaultValue:
                          "每个角色包含说明、提示词与默认权限；权限由桥接器强制执行，定义本身不赋予额外权限。",
                      })}
                    </HelpTip>
                  </div>
                  <p className="mt-1 text-sm text-fg-2">
                    {t("collab.roleLibraryBody", {
                      defaultValue:
                        "权限由桥接器强制执行：同一项目仅一个独占 Worker，只读角色只能使用只读工具；角色定义不会赋予超出这些规则的能力。",
                    })}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="compact"
                    onClick={startAddRole}
                    disabled={busy || roleDraft !== null}
                  >
                    <Plus className="size-4" />
                    {t("collab.addRole", { defaultValue: "添加角色" })}
                  </Button>
                </div>
              </div>

              <div>
                {roleDraft && (
                  <div className="space-y-3 border-b border-border bg-subtle/40 px-5 py-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          htmlFor="collab-role-name"
                          className="block text-xs text-fg-3"
                        >
                          {t("collab.roleName", { defaultValue: "角色名称" })}
                        </label>
                        <Input
                          id="collab-role-name"
                          aria-label={t("collab.roleName", {
                            defaultValue: "角色名称",
                          })}
                          value={roleDraft.name}
                          disabled={Boolean(roleDraft.originalName)}
                          placeholder={t("collab.roleNamePlaceholder", {
                            defaultValue: "例如 coder、builder",
                          })}
                          onChange={(event) =>
                            setRoleDraft({
                              ...roleDraft,
                              name: event.target.value,
                            })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="collab-role-access"
                          className="block text-xs text-fg-3"
                        >
                          {t("collab.roleAccess", {
                            defaultValue: "默认权限",
                          })}
                        </label>
                        <Select
                          value={roleDraft.access}
                          onValueChange={(value) =>
                            setRoleDraft({
                              ...roleDraft,
                              access: value as CollabRoleDraft["access"],
                            })
                          }
                        >
                          <SelectTrigger
                            id="collab-role-access"
                            aria-label={t("collab.roleAccess", {
                              defaultValue: "默认权限",
                            })}
                            className="w-full"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="exclusive">
                              {t("collab.roleAccessExclusive", {
                                defaultValue: "独占（可写/执行）",
                              })}
                            </SelectItem>
                            <SelectItem value="read-only">
                              {t("collab.roleAccessReadOnly", {
                                defaultValue: "只读（并行）",
                              })}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <label
                          htmlFor="collab-role-description"
                          className="block text-xs text-fg-3"
                        >
                          {t("collab.roleDescription", {
                            defaultValue: "一行说明",
                          })}
                        </label>
                        <Input
                          id="collab-role-description"
                          aria-label={t("collab.roleDescription", {
                            defaultValue: "一行说明",
                          })}
                          maxLength={200}
                          value={roleDraft.description}
                          placeholder={t("collab.roleDescriptionPlaceholder", {
                            defaultValue: "简要说明这个角色的职责",
                          })}
                          onChange={(event) =>
                            setRoleDraft({
                              ...roleDraft,
                              description: event.target.value,
                            })
                          }
                        />
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <label
                          htmlFor="collab-role-prompt"
                          className="block text-xs text-fg-3"
                        >
                          {t("collab.rolePrompt", {
                            defaultValue: "角色提示词",
                          })}
                        </label>
                        <Textarea
                          id="collab-role-prompt"
                          aria-label={t("collab.rolePrompt", {
                            defaultValue: "角色提示词",
                          })}
                          rows={4}
                          value={roleDraft.prompt}
                          placeholder={t("collab.rolePromptPlaceholder", {
                            defaultValue: "写入该角色给 Pi Worker 的指令",
                          })}
                          onChange={(event) =>
                            setRoleDraft({
                              ...roleDraft,
                              prompt: event.target.value,
                            })
                          }
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="solid"
                        size="compact"
                        onClick={() => saveRole.mutate(roleDraft)}
                        disabled={
                          busy ||
                          !roleDraft.name.trim() ||
                          !roleDraft.description.trim() ||
                          !roleDraft.prompt.trim()
                        }
                      >
                        <Save className="size-4" />
                        {t("collab.saveRole", { defaultValue: "保存角色" })}
                      </Button>
                      <Button
                        variant="ghost"
                        size="compact"
                        onClick={() => setRoleDraft(null)}
                        disabled={busy}
                      >
                        {t("collab.cancelRole", { defaultValue: "取消" })}
                      </Button>
                    </div>
                  </div>
                )}

                {roleDefinitions.length > 0 ? (
                  <div className="divide-y divide-border">
                    {roleDefinitions.map((role) => (
                      <div
                        key={role.name}
                        className="flex flex-wrap items-start gap-3 px-5 py-3.5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-medium text-fg-1">
                              {role.name}
                            </span>
                            <span
                              className={cn(
                                "inline-flex items-center rounded-full px-2 py-0.5 text-caption",
                                role.access === "read-only"
                                  ? "bg-sky-500/10 text-sky-700 dark:text-sky-300"
                                  : "bg-amber-500/10 text-amber-700 dark:text-amber-300",
                              )}
                            >
                              {role.access === "read-only"
                                ? t("collab.roleAccessReadOnly", {
                                    defaultValue: "只读（并行）",
                                  })
                                : t("collab.roleAccessExclusive", {
                                    defaultValue: "独占（可写/执行）",
                                  })}
                            </span>
                          </div>
                          <div className="text-xs text-fg-2">
                            {role.description}
                          </div>
                          <div
                            className="line-clamp-2 whitespace-pre-line text-xs text-fg-3"
                            title={role.prompt}
                          >
                            {role.prompt}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="compact"
                            aria-label={t("collab.editRoleLabel", {
                              defaultValue: "编辑角色 {{name}}",
                              name: role.name,
                            })}
                            onClick={() => startEditRole(role)}
                            disabled={busy}
                          >
                            <Pencil className="size-4" />
                            {t("collab.editRole", { defaultValue: "编辑" })}
                          </Button>
                          <Button
                            variant="ghost"
                            size="compact"
                            className="text-fg-2 hover:text-destructive"
                            aria-label={t("collab.deleteRoleLabel", {
                              defaultValue: "删除角色 {{name}}",
                              name: role.name,
                            })}
                            onClick={() => deleteRole.mutate(role.name)}
                            disabled={busy}
                          >
                            <Trash2 className="size-4" />
                            {t("collab.deleteRole", { defaultValue: "删除" })}
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-5 py-6 text-center text-sm text-fg-2">
                    {t("collab.noRoles", { defaultValue: "暂无角色定义" })}
                  </div>
                )}
              </div>
            </section>
          </div>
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
