import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { SettingsBlock } from "./SettingsLayout";

interface ToolLog {
  timestamp: string;
  tools: string[];
  action: string;
  command: string;
  success: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export function ToolDiagnosticsSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const {
    data = [],
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["tool-update-logs"],
    queryFn: () => invoke<ToolLog[]>("get_tool_update_logs"),
  });
  const run = async (command: string) => {
    try {
      await invoke(command);
      if (command === "clear_tool_update_logs")
        await client.invalidateQueries({ queryKey: ["tool-update-logs"] });
    } catch (error) {
      toast.error(String(error));
    }
  };
  return (
    <SettingsBlock
      title={t("toolDiagnostics.title")}
      actions={
        <>
          <Button
            variant="quiet"
            size="compact"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {t("toolDiagnostics.refresh")}
          </Button>
          <Button
            variant="neutral"
            size="compact"
            onClick={() => void run("open_tool_update_log_folder")}
          >
            {t("toolDiagnostics.openFolder")}
          </Button>
          <Button
            variant="quiet"
            size="compact"
            disabled={!data.length}
            onClick={() => void run("clear_tool_update_logs")}
          >
            {t("toolDiagnostics.clear")}
          </Button>
        </>
      }
    >
      <p className="text-caption text-fg-2">{t("toolDiagnostics.retention")}</p>
      {error && <p className="text-body text-danger">{String(error)}</p>}
      <div className="divide-y divide-border rounded-panel border border-border bg-surface">
        {!data.length && (
          <p className="p-4 text-body text-fg-2">
            {t("toolDiagnostics.empty")}
          </p>
        )}
        {data.slice(0, 20).map((entry, index) => (
          <details
            key={`${entry.timestamp}-${index}`}
            className="p-3 text-body"
          >
            <summary className="cursor-pointer">
              {entry.success
                ? t("toolDiagnostics.success")
                : t("toolDiagnostics.failure")}{" "}
              · {entry.tools.join(", ")} · {entry.action} ·{" "}
              {new Date(entry.timestamp).toLocaleString()}
            </summary>
            <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-all text-caption text-fg-2">
              {[entry.command, entry.error, entry.stdout, entry.stderr]
                .filter(Boolean)
                .join("\n\n")}
            </pre>
          </details>
        ))}
      </div>
    </SettingsBlock>
  );
}
