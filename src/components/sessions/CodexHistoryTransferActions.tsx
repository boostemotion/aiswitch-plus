import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { settingsApi } from "@/lib/api";

interface CodexHistoryTransferActionsProps {
  onImportComplete?: () => void | Promise<void>;
}

export function CodexHistoryTransferActions({
  onImportComplete,
}: CodexHistoryTransferActionsProps) {
  const { t } = useTranslation();
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [pendingImportPath, setPendingImportPath] = useState<string | null>(
    null,
  );

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      const filePath = await settingsApi.saveZipFileDialog(
        `codex-history-${date}.zip`,
      );
      if (!filePath) return;

      const result = await settingsApi.exportCodexHistory(filePath);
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
      if (filePath) setPendingImportPath(filePath);
    } catch (error) {
      console.error("Failed to select Codex history package:", error);
      toast.error(t("sessionManager.codexHistoryImportFailed"));
    }
  };

  const handleImport = async () => {
    const filePath = pendingImportPath;
    setPendingImportPath(null);
    if (!filePath) return;

    setIsImporting(true);
    try {
      const result = await settingsApi.importCodexHistory(filePath);
      await onImportComplete?.();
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

  const isBusy = isExporting || isImporting;

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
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
      </div>

      <ConfirmDialog
        isOpen={pendingImportPath !== null}
        title={t("confirm.codexHistoryImport.title")}
        message={t("confirm.codexHistoryImport.message")}
        confirmText={t("confirm.codexHistoryImport.confirm")}
        variant="info"
        onConfirm={() => void handleImport()}
        onCancel={() => setPendingImportPath(null)}
      />
    </>
  );
}
