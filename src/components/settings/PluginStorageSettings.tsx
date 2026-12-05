import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderInput, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SettingsBlock, SettingsCard, SettingsRow } from "./SettingsLayout";
import { settingsApi } from "@/lib/api";
import { pluginStorageApi, type PluginStorageApp } from "@/lib/api/plugins";
import { isWindows } from "@/lib/platform";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

const APPS: ReadonlyArray<[PluginStorageApp, string]> = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
];

export function PluginStorageSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [pending, setPending] = useState<{
    app: PluginStorageApp;
    path: string;
  } | null>(null);
  const [busy, setBusy] = useState<PluginStorageApp | null>(null);
  const { data, error } = useQuery({
    queryKey: ["plugin-storage-status"],
    enabled: isWindows(),
    queryFn: pluginStorageApi.getStatus,
  });

  if (!isWindows()) return null;

  const choose = async (app: PluginStorageApp) => {
    try {
      const current = data?.find((entry) => entry.app === app);
      const picked = await settingsApi.pickDirectory(
        current?.target ?? undefined,
      );
      if (picked) setPending({ app, path: picked });
    } catch (cause) {
      toast.error(extractErrorMessage(cause) || String(cause));
    }
  };

  const migrate = async () => {
    if (!pending) return;
    setBusy(pending.app);
    try {
      await pluginStorageApi.migrate(pending.app, pending.path);
      setPending(null);
      await client.invalidateQueries({ queryKey: ["plugin-storage-status"] });
      toast.success(t("pluginStorage.migrationComplete"), {
        closeButton: true,
      });
    } catch (cause) {
      toast.error(
        extractErrorMessage(cause) || t("pluginStorage.migrationFailed"),
        {
          closeButton: true,
        },
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsBlock
      title={t("pluginStorage.title", { defaultValue: "插件目录迁移" })}
      help={{
        title: t("pluginStorage.helpTitle", { defaultValue: "插件目录迁移" }),
        body: t("pluginStorage.help", {
          defaultValue:
            "只迁移 Claude Code 和 Codex 的 plugins 目录，原路径保留 Junction；插件的安装、卸载和启停仍由各自官方 CLI 管理。",
        }),
      }}
    >
      {error && (
        <p className="text-body text-danger">{extractErrorMessage(error)}</p>
      )}
      <SettingsCard>
        {APPS.map(([app, name]) => {
          const entry = data?.find((item) => item.app === app);
          const description = !entry
            ? t("pluginStorage.loading", { defaultValue: "读取目录中…" })
            : entry.managed && entry.target
              ? `${entry.source} → ${entry.target}`
              : entry.source;
          return (
            <SettingsRow
              key={app}
              label={name}
              description={description}
              control={
                <Button
                  variant="neutral"
                  size="compact"
                  disabled={!data || busy !== null}
                  onClick={() => void choose(app)}
                >
                  {busy === app ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FolderInput className="size-3.5" />
                  )}
                  {entry?.managed
                    ? t("pluginStorage.remigrate", { defaultValue: "改迁" })
                    : t("pluginStorage.migrate", { defaultValue: "迁移" })}
                </Button>
              }
            />
          );
        })}
      </SettingsCard>
      <ConfirmDialog
        isOpen={pending !== null}
        title={t("pluginStorage.confirmTitle", {
          defaultValue: "迁移插件目录",
        })}
        message={t("pluginStorage.confirmMessage", {
          defaultValue:
            "将把 {{app}} 的插件目录迁移到：\n{{path}}\n\n原路径会保留为 Junction 链接。请先退出对应应用。",
          app: pending?.app === "claude" ? "Claude Code" : "Codex",
          path: pending?.path ?? "",
        })}
        confirmText={t("pluginStorage.confirmAction", {
          defaultValue: "开始迁移",
        })}
        variant="info"
        pending={busy !== null}
        onConfirm={() => void migrate()}
        onCancel={() => setPending(null)}
      />
    </SettingsBlock>
  );
}
