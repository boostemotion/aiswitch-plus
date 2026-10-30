import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { settingsApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import type { SessionMeta } from "@/types";
import { Button } from "@/components/ui/button";

export function ExportCodexHistoryButton({
  sessions,
}: {
  sessions: SessionMeta[];
}) {
  const [busy, setBusy] = useState(false);
  const codex = sessions.filter((session) => session.providerId === "codex");
  if (codex.length === 0) return null;

  const exportSelected = async () => {
    setBusy(true);
    try {
      const path = await settingsApi.saveZipFileDialog(
        `codex-history-${new Date().toISOString().slice(0, 10)}.zip`,
      );
      if (!path) return;
      const result = await settingsApi.exportCodexHistory(
        path,
        codex.map((session) => session.sessionId),
      );
      toast.success(`已导出 ${result.exportedSessionCount} 个 Codex 会话`);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="neutral"
      size="regular"
      disabled={busy}
      onClick={() => void exportSelected()}
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <Download className="size-3.5" />
      )}
      导出 {codex.length} 个 Codex 会话
    </Button>
  );
}
