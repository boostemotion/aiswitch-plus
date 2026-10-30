import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Loader2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { cliMonitorApi } from "@/lib/api";

/**
 * CLI 通知监控设置区块：后台监控 Codex / Claude 会话文件，
 * 在回答完成、需要审核、出错时发送系统通知。
 */
export function CliMonitorSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isToggling, setIsToggling] = useState(false);
  const [isSendingTest, setIsSendingTest] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ["cli-monitor-status"],
    queryFn: () => cliMonitorApi.getStatus(),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });

  const enabled = status?.running ?? false;

  const handleToggle = async () => {
    setIsToggling(true);
    try {
      await cliMonitorApi.setEnabled(!enabled);
      await queryClient.invalidateQueries({ queryKey: ["cli-monitor-status"] });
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

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-border/40">
        <Bell className="h-4 w-4 text-fg-1" />
        <h3 className="text-sm font-medium">{t("cliMonitor.sectionTitle")}</h3>
      </div>

      <div className="flex items-center justify-between gap-4 px-1">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">
            {t("cliMonitor.sectionDescription")}
          </p>
          <p className="text-xs text-fg-2">{t("cliMonitor.trayHint")}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {enabled ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="gap-1.5"
              disabled={isSendingTest}
              onClick={() => void handleSendTest()}
            >
              {isSendingTest ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Bell className="size-3.5" />
              )}
              {t("cliMonitor.sendTest")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant={enabled ? "neutral" : "neutral"}
            size="sm"
            className="gap-1.5"
            disabled={isToggling || isLoading}
            onClick={() => void handleToggle()}
          >
            {isToggling ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : enabled ? (
              <BellOff className="size-3.5" />
            ) : (
              <Bell className="size-3.5" />
            )}
            {enabled ? t("cliMonitor.disable") : t("cliMonitor.enable")}
          </Button>
        </div>
      </div>

      {/* 运行状态 */}
      {enabled && status ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 rounded-lg border border-border bg-surface text-xs text-fg-2">
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-green-500" />
              {t("cliMonitor.statusRunning")}
            </span>
            <span>
              {t("cliMonitor.eventCount", { count: status.eventCount })}
            </span>
            <span>
              {t("cliMonitor.filesWatched", { count: status.filesWatched })}
            </span>
            <span>
              {t("cliMonitor.eventsParsed", { count: status.eventsParsed })}
            </span>
            {status.lastEventAt ? (
              <span>
                {t("cliMonitor.lastEvent", {
                  time: new Date(status.lastEventAt).toLocaleString(),
                })}
              </span>
            ) : null}
          </div>
          {status.readErrors > 0 ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-800 dark:text-red-200"
            >
              <BellOff className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t("cliMonitor.readError", {
                  count: status.readErrors,
                  error: status.lastReadError ?? "",
                })}
              </span>
            </div>
          ) : null}
          {status.notifyErrorCount > 0 ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <BellOff className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t("cliMonitor.notifyError", {
                  count: status.notifyErrorCount,
                  error: status.lastNotifyError ?? "",
                })}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
