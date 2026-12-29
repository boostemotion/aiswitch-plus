import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import type { SessionMeta } from "@/types";
import {
  formatSessionTitle,
  isPermanentDeleteSession,
  isSessionAppId,
  SESSION_APP_IDS,
  SESSION_SOURCE_PATHS,
  type SessionAppId,
} from "./utils";

const dialogClass =
  "max-w-[480px] gap-4 rounded-dialog border-border bg-surface p-6 shadow-v7-lg sm:rounded-dialog";

interface SessionDeleteDialogProps {
  targets: SessionMeta[] | null;
  archiveSelection?: { status: string; query: string; hiddenCount: number };
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 删除确认：按应用写清删了什么、没删什么。会话先移入废纸篓，可恢复。 */
export function SessionDeleteDialog({
  targets,
  archiveSelection,
  pending,
  onConfirm,
  onCancel,
}: SessionDeleteDialogProps) {
  const { t } = useTranslation();
  const list = targets ?? [];
  const single = list.length === 1;
  const permanentCount = list.filter(isPermanentDeleteSession).length;
  const deleteLeadKey =
    permanentCount === 0
      ? "sessionManager.deleteLead"
      : permanentCount === list.length
        ? "sessionManager.deleteLeadPermanent"
        : "sessionManager.deleteLeadMixed";

  const perApp = new Map<string, number>();
  list.forEach((session) =>
    perApp.set(session.providerId, (perApp.get(session.providerId) ?? 0) + 1),
  );
  const apps = [
    ...SESSION_APP_IDS.filter((app) => perApp.has(app)),
    ...Array.from(perApp.keys()).filter((app) => !isSessionAppId(app)),
  ];

  const consequence = (app: string) => {
    const name = isSessionAppId(app) ? APP_DISPLAY_NAME[app] : app;
    switch (app) {
      case "claude":
        return t("sessionManager.consequenceClaude", {
          defaultValue:
            "删除会话文件和同名附属目录。Claude Code 的 Agents 面板里可能还会留一条记录。",
        });
      case "codex":
        return t("sessionManager.consequenceCodex", {
          defaultValue:
            "只删除这一个会话文件。Codex 桌面版的任务列表里可能仍显示它，点开会提示无法继续。",
        });
      case "grokbuild":
        return t("sessionManager.consequenceGrok", {
          defaultValue: "删除这个会话的整个目录。",
        });
      case "opencode": {
        const opencodeSessions = list.filter(
          (session) => session.providerId === "opencode",
        );
        const permanent = opencodeSessions.filter(
          isPermanentDeleteSession,
        ).length;
        if (permanent === opencodeSessions.length) {
          return t("sessionManager.consequenceOpencode", {
            defaultValue:
              "通过 OpenCode 官方删除流程永久删除，不会进入废纸篓。",
          });
        }
        if (permanent > 0) {
          return t("sessionManager.consequenceOpencodeMixed", {
            defaultValue: "旧版文件会话会移入废纸篓；SQLite 会话会被永久删除。",
          });
        }
        return t("sessionManager.consequenceGeneric", {
          defaultValue: "将 {{app}} 的会话记录移入废纸篓。",
          app: name,
        });
      }
      default:
        return t("sessionManager.consequenceGeneric", {
          defaultValue: "从 {{app}} 的本地记录中永久删除。",
          app: name,
        });
    }
  };

  return (
    <Dialog
      open={list.length > 0}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      {list.length > 0 && (
        <DialogContent
          role="alertdialog"
          zIndex="alert"
          className={dialogClass}
        >
          <div className="flex shrink-0 flex-col gap-1.5">
            <DialogTitle className="text-title text-fg-1 [overflow-wrap:anywhere]">
              {single
                ? t("sessionManager.deleteOneTitle", {
                    defaultValue: "删除会话「{{title}}」？",
                    title: formatSessionTitle(list[0]),
                  })
                : t("sessionManager.deleteManyTitle", {
                    defaultValue: "删除 {{count}} 个会话？",
                    count: list.length,
                  })}
            </DialogTitle>
            <DialogDescription className="text-body text-fg-2">
              {t(deleteLeadKey, {
                defaultValue:
                  permanentCount === list.length
                    ? "OpenCode 的 SQLite 会话会被永久删除，无法恢复。"
                    : permanentCount > 0
                      ? "文件会话会移入废纸篓；OpenCode SQLite 会话会被永久删除。"
                      : "会话将移入废纸篓，可恢复到原位置。",
              })}
            </DialogDescription>
            {archiveSelection && (
              <p className="m-0 break-words text-caption text-fg-2">
                {archiveSelection.status}
                {archiveSelection.query && (
                  <>
                    {" · "}
                    <q>{archiveSelection.query}</q>
                  </>
                )}
                {" · "}
                {t("sessionManager.selectedSessions", {
                  defaultValue: "已选 {{count}} 个会话",
                  count: list.length,
                })}
                {archiveSelection.hiddenCount > 0 &&
                  t("sessionManager.hiddenSelected", {
                    defaultValue: " · 其中 {{count}} 个不在当前结果里",
                    count: archiveSelection.hiddenCount,
                  })}
              </p>
            )}
          </div>
          <ul className="m-0 flex min-h-0 flex-auto list-none flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-panel bg-subtle px-3.5 py-3">
            {apps.map((app) => {
              const name = isSessionAppId(app)
                ? APP_DISPLAY_NAME[app as SessionAppId]
                : app;
              return (
                <li key={app} className="flex items-start gap-2.5 text-caption">
                  <span className="flex h-[18px] w-4 shrink-0 items-center">
                    {isSessionAppId(app) && (
                      <AppGlyph
                        app={app}
                        size={14}
                        badgeClassName="bg-subtle"
                      />
                    )}
                  </span>
                  <span>
                    <span className="font-semibold text-fg-1">
                      {single
                        ? name
                        : t("sessionManager.deleteAppCount", {
                            defaultValue: "{{app}} {{count}} 个",
                            app: name,
                            count: perApp.get(app),
                          })}
                    </span>
                    <span className="text-fg-2">：{consequence(app)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="flex shrink-0 flex-wrap justify-end gap-2 pt-1">
            <Button
              variant="neutral"
              size="regular"
              autoFocus
              disabled={pending}
              onClick={onCancel}
            >
              {t("common.cancel", { defaultValue: "取消" })}
            </Button>
            <Button
              variant="destructive"
              size="regular"
              disabled={pending}
              onClick={onConfirm}
            >
              {single
                ? t("sessionManager.deleteConfirmAction", {
                    defaultValue: "删除会话",
                  })
                : t("sessionManager.deleteManyAction", {
                    defaultValue: "删除 {{count}} 个会话",
                    count: list.length,
                  })}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

interface SessionSourcesDialogProps {
  open: boolean;
  onClose: () => void;
}

/** 「会话记录在哪里」：列出 18 个来源的默认位置。 */
export function SessionSourcesDialog({
  open,
  onClose,
}: SessionSourcesDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {open && (
        <DialogContent
          zIndex="alert"
          className={`${dialogClass} max-w-[560px]`}
          onInteractOutside={() => onClose()}
        >
          <div className="flex shrink-0 flex-col gap-1.5">
            <DialogTitle className="text-title text-fg-1">
              {t("sessionManager.whereTitle", {
                defaultValue: "会话记录在哪里",
              })}
            </DialogTitle>
            <DialogDescription className="text-body text-fg-2">
              {t("sessionManager.whereLead", {
                defaultValue:
                  "CC Switch 从这些位置读取会话。Claude Desktop 没有单独的会话记录。",
              })}
            </DialogDescription>
          </div>
          <ul className="m-0 flex min-h-0 flex-auto list-none flex-col gap-2 overflow-y-auto scroll-stable overscroll-contain p-0 pr-1">
            {SESSION_APP_IDS.map((app) => (
              <li key={app} className="flex items-start gap-2.5 text-body">
                <span className="flex h-5 w-4 shrink-0 items-center">
                  <AppGlyph app={app} size={14} badgeClassName="bg-surface" />
                </span>
                <span className="w-[120px] shrink-0 whitespace-nowrap font-medium text-fg-1">
                  {APP_DISPLAY_NAME[app]}
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap gap-x-3">
                  {SESSION_SOURCE_PATHS[app].map((path) => (
                    <code
                      key={path}
                      className="font-mono text-caption leading-5 text-fg-2 [overflow-wrap:anywhere]"
                    >
                      {path}
                    </code>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p className="m-0 shrink-0 text-caption text-fg-2">
            {t("sessionManager.whereNote", {
              defaultValue: "在设置里改过配置目录的应用，按改过的目录读取。",
            })}
          </p>
          <div className="flex shrink-0 justify-end">
            <Button
              variant="neutral"
              size="regular"
              autoFocus
              onClick={onClose}
            >
              {t("common.close", { defaultValue: "关闭" })}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

const MAX_CUSTOM_TITLE_LENGTH = 200;

interface SessionRenameDialogProps {
  session: SessionMeta | null;
  pending: boolean;
  error?: string | null;
  onSave: (title: string) => void;
  onClear: () => void;
  onCancel: () => void;
}

/** 重命名会话：只写 AIswitch+ 的本地标题覆盖，不动原始会话文件。 */
export function SessionRenameDialog({
  session,
  pending,
  error,
  onSave,
  onClear,
  onCancel,
}: SessionRenameDialogProps) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const sessionKey = session
    ? `${session.providerId}:${session.sessionId}`
    : "";

  useEffect(() => {
    if (!session) return;
    setTitle(session.customTitle?.trim() || formatSessionTitle(session));
    // 只在切换到另一个会话或自定义标题变化时重置输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, session?.customTitle]);

  const trimmed = title.trim();
  const charCount = Array.from(trimmed).length;
  const hasControlChars = /[\u0000-\u001f\u007f]/.test(trimmed);
  const empty = trimmed.length === 0;
  const tooLong = charCount > MAX_CUSTOM_TITLE_LENGTH;
  const invalid = empty || tooLong || hasControlChars;
  const validationMessage = empty
    ? t("sessionManager.renameEmptyError", { defaultValue: "标题不能为空" })
    : hasControlChars
      ? t("sessionManager.renameInvalidCharsError", {
          defaultValue: "标题不能包含控制字符",
        })
      : tooLong
        ? t("sessionManager.renameTooLongError", {
            defaultValue: "标题不能超过 {{max}} 个字符",
            max: MAX_CUSTOM_TITLE_LENGTH,
          })
        : null;

  return (
    <Dialog
      open={Boolean(session)}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      {session && (
        <DialogContent zIndex="alert" className={dialogClass}>
          <form
            className="flex min-h-0 flex-1 flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending && !invalid) onSave(trimmed);
            }}
          >
            <div className="flex shrink-0 flex-col gap-1.5">
              <DialogTitle className="text-title text-fg-1">
                {t("sessionManager.renameDialogTitle", {
                  defaultValue: "重命名会话",
                })}
              </DialogTitle>
              <DialogDescription className="text-body text-fg-2">
                {t("sessionManager.renameDialogDescription", {
                  defaultValue:
                    "只在 AIswitch+ 中保存自定义标题，不会修改原始会话文件。",
                })}
              </DialogDescription>
            </div>
            <div className="flex shrink-0 flex-col gap-1.5">
              <label
                htmlFor="session-rename-input"
                className="text-caption text-fg-2"
              >
                {t("sessionManager.renameLabel", { defaultValue: "会话标题" })}
              </label>
              <Input
                id="session-rename-input"
                autoFocus
                value={title}
                maxLength={MAX_CUSTOM_TITLE_LENGTH}
                disabled={pending}
                placeholder={t("sessionManager.renamePlaceholder", {
                  defaultValue: "输入新的会话标题",
                })}
                onChange={(event) => setTitle(event.target.value)}
              />
              {validationMessage && (
                <p role="alert" className="m-0 text-caption text-warning-text">
                  {validationMessage}
                </p>
              )}
              {error && (
                <p role="alert" className="m-0 text-caption text-danger-text">
                  {error}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              {session.customTitle && (
                <Button
                  type="button"
                  variant="ghost"
                  size="regular"
                  disabled={pending}
                  onClick={onClear}
                  className="me-auto text-fg-2 hover:text-fg-1"
                >
                  {t("sessionManager.restoreOriginalTitle", {
                    defaultValue: "恢复原始标题",
                  })}
                </Button>
              )}
              <Button
                type="button"
                variant="neutral"
                size="regular"
                disabled={pending}
                onClick={onCancel}
              >
                {t("common.cancel", { defaultValue: "取消" })}
              </Button>
              <Button
                type="submit"
                variant="solid"
                size="regular"
                disabled={pending || invalid}
              >
                {pending
                  ? t("sessionManager.renameSaving", {
                      defaultValue: "保存中...",
                    })
                  : t("sessionManager.renameSave", {
                      defaultValue: "保存标题",
                    })}
              </Button>
            </div>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
