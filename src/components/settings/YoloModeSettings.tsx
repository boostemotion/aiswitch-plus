import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Circle,
  FolderOpen,
  Loader2,
  Shield,
  Zap,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { ClaudeIcon, CodexIcon } from "@/components/BrandIcons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { enhanceApi, settingsApi, type YoloProvider } from "@/lib/api";

interface YoloModeCardProps {
  icon: React.ReactNode;
  name: string;
  enabled: boolean;
  pending: boolean;
  disabled?: boolean;
  onEnable: () => void;
}

function YoloModeCard({
  icon,
  name,
  enabled,
  pending,
  disabled = false,
  onEnable,
}: YoloModeCardProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:bg-subtle disabled:cursor-default disabled:opacity-100"
      disabled={disabled || enabled || pending}
      onClick={onEnable}
      aria-label={
        enabled
          ? t("enhance.yoloEnabledWithName", { name })
          : t("enhance.yoloEnableWithName", { name })
      }
    >
      <div className="flex items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-subtle ring-1 ring-border">
          {icon}
        </div>
        <span className="text-sm font-medium">{name}</span>
      </div>
      {enabled ? (
        <span className="flex items-center gap-1 text-xs text-green-500">
          <CheckCircle2 className="size-3.5" />
          {t("enhance.yoloEnabled")}
        </span>
      ) : (
        <span className="flex items-center gap-1 text-xs text-fg-2">
          {pending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Circle className="size-3.5" />
          )}
          {pending
            ? t("enhance.yoloEnabling")
            : t("enhance.yoloClickToEnable")}
        </span>
      )}
    </button>
  );
}

/**
 * 自动审批模式设置区块：一键为 Codex 和 Claude 开启 YOLO 模式。
 */
export function YoloModeSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showConfirm, setShowConfirm] = useState(false);
  const [isEnabling, setIsEnabling] = useState(false);
  const [providerToEnable, setProviderToEnable] = useState<YoloProvider | null>(
    null,
  );
  const [isEnablingProvider, setIsEnablingProvider] = useState(false);
  const [isOpeningConfigFolder, setIsOpeningConfigFolder] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ["yolo-status"],
    queryFn: () => enhanceApi.getYoloStatus(),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const allEnabled = status?.allEnabled ?? false;

  const handleEnable = async () => {
    setShowConfirm(false);
    setIsEnabling(true);
    try {
      const result = await enhanceApi.enableYoloMode();
      await queryClient.invalidateQueries({ queryKey: ["yolo-status"] });
      toast.success(t("enhance.yoloEnableSuccess"));
      if (result.backupDir) {
        toast.info(t("enhance.yoloBackupCreated", { dir: result.backupDir }));
      }
    } catch (error) {
      console.error("Failed to enable YOLO mode:", error);
      toast.error(t("enhance.yoloEnableFailed"));
    } finally {
      setIsEnabling(false);
    }
  };

  const handleEnableProvider = async () => {
    if (!providerToEnable || isEnablingProvider) return;
    const provider = providerToEnable;
    const providerName = provider === "claude" ? "Claude" : "Codex";
    setIsEnablingProvider(true);
    try {
      const result = await enhanceApi.enableYoloProvider(provider);
      await queryClient.invalidateQueries({ queryKey: ["yolo-status"] });
      toast.success(
        t("enhance.yoloProviderEnableSuccess", {
          provider: providerName,
          defaultValue: "已开启 {{provider}} 自动审批模式",
        }),
      );
      if (result.backupDir) {
        toast.info(t("enhance.yoloBackupCreated", { dir: result.backupDir }));
      }
    } catch (error) {
      console.error(`Failed to enable ${provider} YOLO mode:`, error);
      toast.error(t("enhance.yoloEnableFailed"));
    } finally {
      setIsEnablingProvider(false);
      setProviderToEnable(null);
    }
  };

  const handleOpenConfigFolder = async () => {
    if (isOpeningConfigFolder) return;
    setIsOpeningConfigFolder(true);
    try {
      await settingsApi.openConfigFolder("claude");
    } catch (error) {
      console.error("Failed to open current Claude config folder:", error);
      toast.error(
        t("enhance.yoloConfigFolderOpenFailed", {
          defaultValue: "打开当前配置目录失败，请重试",
        }),
      );
    } finally {
      setIsOpeningConfigFolder(false);
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-border/40">
        <Shield className="h-4 w-4 text-fg-1" />
        <h3 className="text-sm font-medium">{t("enhance.sectionTitle")}</h3>
      </div>

      <div className="flex items-center justify-between gap-4 px-1">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">
            {t("enhance.sectionDescription")}
          </p>
        </div>
        <Button
          type="button"
          variant={allEnabled ? "neutral" : "neutral"}
          size="sm"
          className="shrink-0 gap-1.5"
          disabled={isEnabling || isEnablingProvider || isLoading}
          onClick={() => {
            if (allEnabled) {
              toast.info(t("enhance.yoloAlreadyEnabled"), { duration: 3000 });
            } else {
              setShowConfirm(true);
            }
          }}
        >
          {isEnabling ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Zap className="size-3.5" />
          )}
          {allEnabled ? t("enhance.yoloEnabled") : t("enhance.yoloEnable")}
        </Button>
      </div>

      <div className="flex justify-end px-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={isOpeningConfigFolder}
          onClick={() => void handleOpenConfigFolder()}
        >
          {isOpeningConfigFolder ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <FolderOpen className="size-3.5" />
          )}
          {t("enhance.yoloOpenConfigFolder", {
            defaultValue: "打开当前 Claude 配置文件夹",
          })}
        </Button>
      </div>

      {/* Codex + Claude 状态卡片 */}
      <div className="grid grid-cols-2 gap-2 px-1">
        <YoloModeCard
          icon={<CodexIcon size={16} />}
          name="Codex"
          enabled={status?.codexEnabled ?? false}
          pending={isEnablingProvider && providerToEnable === "codex"}
          disabled={isLoading || isEnabling || isEnablingProvider}
          onEnable={() => setProviderToEnable("codex")}
        />
        <YoloModeCard
          icon={<ClaudeIcon size={16} />}
          name="Claude Code"
          enabled={status?.claudeEnabled ?? false}
          pending={isEnablingProvider && providerToEnable === "claude"}
          disabled={isLoading || isEnabling || isEnablingProvider}
          onEnable={() => setProviderToEnable("claude")}
        />
      </div>

      <ConfirmDialog
        isOpen={showConfirm}
        title={t("enhance.yoloConfirmTitle")}
        message={t("enhance.yoloConfirmMessage")}
        confirmText={t("enhance.yoloConfirmAction")}
        variant="info"
        pending={isEnabling}
        onConfirm={() => void handleEnable()}
        onCancel={() => setShowConfirm(false)}
      />

      <ConfirmDialog
        isOpen={providerToEnable !== null}
        title={t("enhance.yoloProviderConfirmTitle", {
          defaultValue: "开启 {{provider}} 自动审批模式",
          provider: providerToEnable === "claude" ? "Claude" : "Codex",
        })}
        message={t("enhance.yoloProviderConfirmMessage", {
          defaultValue:
            "将仅为 {{provider}} 开启 YOLO 自动审批模式，保留另一个 CLI 的当前设置。",
          provider: providerToEnable === "claude" ? "Claude" : "Codex",
        })}
        confirmText={t("enhance.yoloConfirmAction")}
        variant="info"
        pending={isEnablingProvider}
        onConfirm={() => void handleEnableProvider()}
        onCancel={() => {
          if (!isEnablingProvider) setProviderToEnable(null);
        }}
      />
    </section>
  );
}
