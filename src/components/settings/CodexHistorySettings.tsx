import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Archive, Download, Loader2, Upload, Wrench } from "lucide-react";
import { toast } from "@/lib/toast";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  settingsApi,
  type CodexHistoryImportPreview,
  type CodexHistoryImportPreviewSession,
} from "@/lib/api";

interface PendingImport {
  filePath: string;
  preview: CodexHistoryImportPreview;
}

function formatSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Codex 历史迁移设置区块：导出全部 / 导入 / 修复历史可见性。
 * 选择性导出在会话列表的批量操作栏中（勾选会话后出现）。
 */
export function CodexHistorySettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isRepairing, setIsRepairing] = useState(false);
  const [showRepairConfirm, setShowRepairConfirm] = useState(false);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(
    null,
  );
  const [checkedImportIds, setCheckedImportIds] = useState<Set<string>>(
    new Set(),
  );

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      const filePath = await settingsApi.saveZipFileDialog(
        `codex-history-${date}.zip`,
      );
      if (!filePath) return;

      const result = await settingsApi.exportCodexHistory(filePath, undefined);
      toast.success(
        t("sessionManager.codexHistoryExportCompleted", {
          count: result.exportedSessionCount,
        }),
      );
      if (result.skippedSessionFileCount > 0) {
        toast.info(
          t("sessionManager.codexHistoryExportSkipped", {
            count: result.skippedSessionFileCount,
          }),
        );
      }
    } catch (error) {
      console.error("Failed to export Codex history:", error);
      toast.error(t("sessionManager.codexHistoryExportFailed"));
    } finally {
      setIsExporting(false);
    }
  };

  const handleChooseImport = async () => {
    try {
      const filePath = await settingsApi.openZipFileDialog();
      if (!filePath) return;
      const preview = await settingsApi.previewCodexHistoryImport(filePath);
      setCheckedImportIds(
        new Set(
          preview.sessions
            .filter((session) => session.status === "ready")
            .map((session) => session.sessionId),
        ),
      );
      setPendingImport({ filePath, preview });
    } catch (error) {
      console.error("Failed to preview Codex history package:", error);
      toast.error(t("sessionManager.codexHistoryImportFailed"));
    }
  };

  const handleImport = async () => {
    const pending = pendingImport;
    setPendingImport(null);
    if (!pending || checkedImportIds.size === 0) return;

    setIsImporting(true);
    try {
      const result = await settingsApi.importCodexHistory(pending.filePath, [
        ...checkedImportIds,
      ]);
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      toast.success(
        t("sessionManager.codexHistoryImportCompleted", {
          count: result.importedSessionCount,
          skipped: result.skippedSessionCount,
        }),
      );
      if (result.metadataRebuildError) {
        toast.info(t("sessionManager.codexHistoryMetadataRebuildPending"));
      }
    } catch (error) {
      console.error("Failed to import Codex history:", error);
      toast.error(t("sessionManager.codexHistoryImportFailed"));
    } finally {
      setIsImporting(false);
    }
  };

  const handleRepair = async () => {
    setShowRepairConfirm(false);
    setIsRepairing(true);
    try {
      const result = await settingsApi.repairCodexSessionVisibility();
      if (result.repairedJsonlFiles === 0 && result.repairedStateRows === 0) {
        toast.info(
          t("settings.repairCodexSessionVisibilityNoChanges", {
            provider: result.targetProviderId,
          }),
        );
      } else {
        toast.success(
          t("settings.repairCodexSessionVisibilityCompleted", {
            files: result.repairedJsonlFiles,
            rows: result.repairedStateRows,
            provider: result.targetProviderId,
          }),
        );
      }
    } catch (error) {
      console.error("Failed to repair Codex session visibility:", error);
      toast.error(t("settings.repairCodexSessionVisibilityFailed"));
    } finally {
      setIsRepairing(false);
    }
  };

  const toggleImportId = (sessionId: string, checked: boolean) => {
    setCheckedImportIds((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(sessionId);
      } else {
        next.delete(sessionId);
      }
      return next;
    });
  };

  const statusBadgeVariant = (
    status: CodexHistoryImportPreviewSession["status"],
  ) => (status === "ready" ? "default" : "secondary");

  const isBusy = isExporting || isImporting || isRepairing;

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2 pb-2 border-b border-border/40">
        <Archive className="h-4 w-4 text-fg-1" />
        <h3 className="text-sm font-medium">
          {t("settings.codexHistory.title")}
        </h3>
      </div>

      <p className="px-1 text-sm text-fg-2">
        {t("settings.codexHistory.description")}
      </p>

      <div className="flex flex-wrap items-center gap-2 px-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={isBusy}
          onClick={() => void handleExport()}
        >
          {isExporting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Download className="size-3.5" />
          )}
          {t("sessionManager.codexHistoryExportAction")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={isBusy}
          onClick={() => void handleChooseImport()}
        >
          {isImporting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Upload className="size-3.5" />
          )}
          {t("sessionManager.codexHistoryImportAction")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={isBusy}
          onClick={() => setShowRepairConfirm(true)}
        >
          {isRepairing ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Wrench className="size-3.5" />
          )}
          {t("settings.repairCodexSessionVisibilityAction")}
        </Button>
      </div>

      <Dialog
        open={pendingImport !== null}
        onOpenChange={(open) => {
          if (!open) setPendingImport(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t("sessionManager.codexHistoryImportPreviewTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("sessionManager.codexHistoryImportPreviewDescription", {
                ready: pendingImport?.preview.importableSessionCount ?? 0,
                total: pendingImport?.preview.sessions.length ?? 0,
              })}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-72">
            <div className="space-y-2 pr-3">
              {pendingImport?.preview.sessions.map((session) => {
                const selectable = session.status === "ready";
                return (
                  <label
                    key={session.sessionId}
                    className="flex items-center gap-3 rounded-md border px-3 py-2 text-sm"
                  >
                    <Checkbox
                      disabled={!selectable}
                      checked={checkedImportIds.has(session.sessionId)}
                      onCheckedChange={(checked) =>
                        toggleImportId(session.sessionId, checked === true)
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">
                        {session.title || session.sessionId}
                      </div>
                      <div className="truncate text-xs text-fg-2">
                        {session.cwd ?? ""}
                        {session.cwd ? " · " : ""}
                        {formatSize(session.sizeBytes)}
                      </div>
                    </div>
                    <Badge variant={statusBadgeVariant(session.status)}>
                      {t(
                        `sessionManager.codexHistoryImportStatus.${session.status}`,
                      )}
                    </Badge>
                  </label>
                );
              })}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPendingImport(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={checkedImportIds.size === 0}
              onClick={() => void handleImport()}
            >
              {t("sessionManager.codexHistoryImportConfirmAction", {
                count: checkedImportIds.size,
              })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        isOpen={showRepairConfirm}
        title={t("codexSessionVisibilityRepair.title")}
        message={t("codexSessionVisibilityRepair.message")}
        confirmText={t("codexSessionVisibilityRepair.confirm")}
        variant="info"
        onConfirm={() => void handleRepair()}
        onCancel={() => setShowRepairConfirm(false)}
      />
    </section>
  );
}
