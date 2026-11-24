import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderInput, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { settingsApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { isWindows } from "@/lib/platform";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SettingsBlock, SettingsCard, SettingsRow } from "./SettingsLayout";

const TOOLS = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["grok", "Grok Build"],
  ["opencode", "OpenCode"],
  ["agy", "Antigravity"],
  ["hermes", "Hermes"],
  ["pi", "Pi"],
  ["mcode", "MiniMax Code"],
  ["kimi", "Kimi Code"],
  ["dsh", "DeepSeek Harness"],
  ["omp", "Oh My Pi"],
] as const;
type Tool = (typeof TOOLS)[number][0];
const ADDITIONAL_TOOLS = new Set<Tool>([
  "hermes",
  "pi",
  "mcode",
  "kimi",
  "dsh",
  "omp",
]);
const HOME_STATUS_COMMANDS: Record<Tool, string> = {
  claude: "get_claude_home_status",
  codex: "get_codex_home_status",
  grok: "get_grok_home_status",
  opencode: "get_opencode_home_status",
  agy: "get_agy_home_status",
  hermes: "get_additional_home_status",
  pi: "get_additional_home_status",
  mcode: "get_additional_home_status",
  kimi: "get_additional_home_status",
  dsh: "get_additional_home_status",
  omp: "get_additional_home_status",
};
const HOME_PREPARE_COMMANDS: Record<Tool, string> = {
  claude: "prepare_claude_home",
  codex: "prepare_codex_home",
  grok: "prepare_grok_home",
  opencode: "prepare_opencode_home",
  agy: "prepare_agy_home",
  hermes: "prepare_additional_home",
  pi: "prepare_additional_home",
  mcode: "prepare_additional_home",
  kimi: "prepare_additional_home",
  dsh: "prepare_additional_home",
  omp: "prepare_additional_home",
};
interface HomeStatus {
  managed: boolean;
  needsMigration: boolean;
  targetDir: string;
  currentDirs: string[];
  desktopCompatible: boolean;
}

const managedHomeApi = {
  getStatus: (tool: Tool) =>
    invoke<HomeStatus>(
      HOME_STATUS_COMMANDS[tool],
      ADDITIONAL_TOOLS.has(tool) ? { tool } : undefined,
    ),
  prepare: (tool: Tool, path: string) =>
    invoke(HOME_PREPARE_COMMANDS[tool], {
      ...(ADDITIONAL_TOOLS.has(tool) ? { tool } : {}),
      targetDir: path,
      confirmMigration: true,
    }),
};

export function ManagedHomeSettings() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [pending, setPending] = useState<{ tool: Tool; path: string } | null>(
    null,
  );
  const [busy, setBusy] = useState<Tool | null>(null);
  const { data, error } = useQuery({
    queryKey: ["managed-home-status"],
    enabled: isWindows(),
    queryFn: async () =>
      Object.fromEntries(
        await Promise.all(
          TOOLS.map(async ([tool]) => [
            tool,
            await managedHomeApi.getStatus(tool),
          ]),
        ),
      ) as Record<Tool, HomeStatus>,
  });

  if (!isWindows()) return null;

  const choose = async (tool: Tool) => {
    try {
      const path = await settingsApi.pickDirectory(data?.[tool].targetDir);
      if (path) setPending({ tool, path });
    } catch (error) {
      toast.error(String(error));
    }
  };

  const migrate = async () => {
    if (!pending) return;
    const { tool, path } = pending;
    setBusy(tool);
    try {
      await managedHomeApi.prepare(tool, path);
      setPending(null);
      await client.invalidateQueries({ queryKey: ["managed-home-status"] });
      toast.success(
        t("managedHome.migrationComplete", { defaultValue: "迁移完成" }),
      );
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const pendingMigrationNote =
    pending?.tool === "hermes"
      ? `\n\n${t("managedHome.hermesNote", {
          defaultValue:
            "Hermes 会整体迁移整个 Hermes Home 和 Desktop 用户数据；程序、会话、配置、技能、插件及缓存都会随目录一起移动。",
        })}`
      : "";

  return (
    <SettingsBlock
      title={t("managedHome.title", { defaultValue: "CLI 数据目录迁移" })}
    >
      <p className="text-body text-fg-2">
        {t("managedHome.description", {
          defaultValue:
            "选择新的程序或数据目录，原路径保留兼容入口。迁移前请退出对应应用；升级工具会沿用现有位置。",
        })}
      </p>
      {error && <p className="text-body text-danger">{String(error)}</p>}
      <SettingsCard>
        {TOOLS.map(([tool, name]) => (
          <SettingsRow
            key={tool}
            label={name}
            description={
              <>
                {!data
                  ? t("managedHome.loading", { defaultValue: "读取目录中…" })
                  : data[tool].currentDirs.length === 0
                    ? t("managedHome.notCreated", {
                        defaultValue: "尚未生成数据目录",
                      })
                    : data[tool].currentDirs.map((path) => (
                        <div key={path}>{path}</div>
                      ))}
                {data?.[tool].managed && data[tool].currentDirs.length > 0
                  ? ` · ${t("managedHome.migrated", {
                      defaultValue: "已迁移",
                    })}`
                  : ""}
                {data?.[tool].desktopCompatible
                  ? ` · ${t("managedHome.desktopCompatible", {
                      defaultValue: "Desktop 兼容模式",
                    })}`
                  : ""}
              </>
            }
            control={
              <Button
                variant="neutral"
                size="compact"
                disabled={!data || busy !== null}
                onClick={() => void choose(tool)}
              >
                {busy === tool ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <FolderInput className="size-3.5" />
                )}
                {t("managedHome.migrate", { defaultValue: "迁移" })}
              </Button>
            }
          />
        ))}
      </SettingsCard>
      <ConfirmDialog
        isOpen={pending !== null}
        title={t("managedHome.confirmTitle", {
          defaultValue: "迁移 CLI 数据目录",
        })}
        message={`${t("managedHome.confirmMessage", {
          path: pending?.path ?? "",
          defaultValue: "将数据迁移到 {{path}}。\n请先退出对应 CLI / Desktop。",
        })}${pendingMigrationNote}${
          pending?.tool === "codex"
            ? `\n${t("managedHome.codexNote", {
                defaultValue:
                  "Codex 会把根目录、凭据和数据库留在本机，仅迁移静态会话数据。",
              })}`
            : ""
        }`}
        confirmText={t("managedHome.confirmAction", {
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
