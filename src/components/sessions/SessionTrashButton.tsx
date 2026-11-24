import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Clock3, Inbox, Loader2, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface TrashEntry {
  id: string;
  providerId: string;
  sessionId: string;
  sourcePath: string;
  deletedAt: number;
}
interface Outcome {
  id: string;
  success: boolean;
  error?: string;
}

export function SessionTrashButton() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const {
    data = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ["session-trash"],
    enabled: open,
    queryFn: () => invoke<TrashEntry[]>("list_trashed_sessions"),
  });
  const ids = data
    .filter((entry) => selected.has(entry.id))
    .map((entry) => entry.id);

  const run = async (remove: boolean) => {
    setBusy(true);
    try {
      const results = await invoke<Outcome[]>(
        remove ? "delete_trashed_sessions" : "restore_trashed_sessions",
        {
          items: ids.map((id) => ({ id })),
        },
      );
      const successful = new Set(
        results.filter((result) => result.success).map((result) => result.id),
      );
      setSelected(
        (previous) =>
          new Set([...previous].filter((id) => !successful.has(id))),
      );
      await client.invalidateQueries({ queryKey: ["session-trash"] });
      await client.invalidateQueries({ queryKey: ["sessions"] });
      if (successful.size)
        toast.success(
          `${remove ? "已永久删除" : "已恢复"} ${successful.size} 个会话`,
        );
      const errors = results.filter((result) => !result.success);
      if (errors.length) toast.error(errors[0].error ?? "操作失败");
      setConfirmDelete(false);
      if (remove && errors.length === 0 && successful.size === data.length) {
        setOpen(false);
      }
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="neutral" size="compact" onClick={() => setOpen(true)}>
        <Trash2 className="size-3.5" />
        {t("sessionManager.trashButton", { defaultValue: "废纸篓" })}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="max-w-xl gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-border px-5 pb-4 pt-5 sm:px-6">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-subtle text-fg-2">
                <Trash2 className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>
                    {t("sessionManager.trashTitle", {
                      defaultValue: "会话废纸篓",
                    })}
                  </DialogTitle>
                  {!isLoading && !error && (
                    <span className="rounded-control bg-subtle px-2 py-0.5 text-caption text-fg-2">
                      {t("sessionManager.trashItems", {
                        count: data.length,
                        defaultValue: "{{count}} 项",
                      })}
                    </span>
                  )}
                </div>
                <DialogDescription className="mt-1">
                  {t("sessionManager.trashDescription", {
                    defaultValue:
                      "已删除的会话可恢复到原始位置，不会覆盖任何已存在的文件。",
                  })}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col px-5 py-4 sm:px-6">
            {error ? (
              <div
                role="alert"
                className="rounded-control border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger"
              >
                {String(error)}
              </div>
            ) : isLoading ? (
              <div className="flex min-h-52 flex-col items-center justify-center gap-3 text-fg-2">
                <Loader2 className="size-5 animate-spin" />
                <span className="text-sm">
                  {t("sessionManager.trashLoading", {
                    defaultValue: "正在加载废纸篓...",
                  })}
                </span>
              </div>
            ) : data.length === 0 ? (
              <div className="flex min-h-52 flex-col items-center justify-center gap-2 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-subtle text-fg-3">
                  <Inbox className="size-6" />
                </span>
                <p className="mt-1 text-sm font-medium text-fg-1">
                  {t("sessionManager.trashEmpty", {
                    defaultValue: "废纸篓为空",
                  })}
                </p>
                <p className="text-caption text-fg-2">
                  {t("sessionManager.trashEmptyHint", {
                    defaultValue: "删除的会话会显示在这里",
                  })}
                </p>
              </div>
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="text-caption text-fg-2">
                    {t("sessionManager.trashSelectedCount", {
                      selected: ids.length,
                      total: data.length,
                      defaultValue: "已选择 {{selected}} / {{total}}",
                    })}
                  </p>
                  <Button
                    variant="quiet"
                    size="compact"
                    disabled={busy}
                    onClick={() =>
                      setSelected(
                        ids.length === data.length
                          ? new Set()
                          : new Set(data.map((entry) => entry.id)),
                      )
                    }
                  >
                    {ids.length === data.length
                      ? t("sessionManager.trashClearSelection", {
                          defaultValue: "取消全选",
                        })
                      : t("sessionManager.trashSelectAll", {
                          defaultValue: "全选",
                        })}
                  </Button>
                </div>
                <div className="max-h-[min(52vh,30rem)] min-h-0 overflow-y-auto rounded-control border border-border">
                  {data.map((entry) => (
                    <label
                      key={entry.id}
                      className="flex cursor-pointer items-start gap-3 border-b border-border px-3 py-3 last:border-0 hover:bg-subtle/60"
                    >
                      <Checkbox
                        className="mt-0.5"
                        checked={selected.has(entry.id)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(entry.id);
                            else next.delete(entry.id);
                            return next;
                          })
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-sm font-medium text-fg-1">
                            {entry.sessionId}
                          </span>
                          <span className="rounded-control border border-border px-1.5 py-0.5 text-caption text-fg-2">
                            {entry.providerId}
                          </span>
                        </span>
                        <span className="mt-1 flex items-center gap-1 text-caption text-fg-2">
                          <Clock3 className="size-3 shrink-0" />
                          {new Date(entry.deletedAt).toLocaleString()}
                        </span>
                        <span className="mt-1 block break-all text-caption text-fg-3">
                          {entry.sourcePath}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-subtle/30 px-5 py-3 sm:px-6">
            <span className="text-caption text-fg-2">
              {ids.length > 0
                ? t("sessionManager.trashSelected", {
                    count: ids.length,
                    defaultValue: "已选择 {{count}} 项",
                  })
                : t("sessionManager.trashSelectionHint", {
                    defaultValue: "选择会话以执行操作",
                  })}
            </span>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                size="compact"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                {t("common.close", { defaultValue: "关闭" })}
              </Button>
              <Button
                variant="neutral"
                size="compact"
                disabled={busy || ids.length === 0}
                onClick={() => void run(false)}
              >
                <ArchiveRestore className="size-3.5" />
                {t("sessionManager.trashRestoreSelected", {
                  defaultValue: "恢复所选",
                })}
              </Button>
              <Button
                variant="destructive"
                size="compact"
                disabled={busy || ids.length === 0}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="size-3.5" />
                {t("sessionManager.trashDeleteSelected", {
                  defaultValue: "永久删除所选",
                })}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        isOpen={confirmDelete}
        title={t("sessionManager.trashDeleteConfirmTitle", {
          defaultValue: "彻底删除会话",
        })}
        message={t("sessionManager.trashDeleteConfirmMessage", {
          count: ids.length,
          defaultValue:
            "将永久删除废纸篓中选中的 {{count}} 个会话，文件将直接从磁盘移除，无法恢复。\n\n此操作不可撤销。",
        })}
        pending={busy}
        onConfirm={() => void run(true)}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
