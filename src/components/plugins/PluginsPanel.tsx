import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import {
  Download,
  Loader2,
  Plus,
  Puzzle,
  RefreshCw,
  Store,
  Trash2,
  HardDriveDownload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ProviderIcon } from "@/components/ProviderIcon";
import { pluginsApi, settingsApi } from "@/lib/api";
import type {
  PluginEntry,
  PluginMarketplace,
  PluginStorageEntry,
} from "@/lib/api";
import { extractErrorMessage } from "@/utils/errorUtils";
import { isWindows } from "@/lib/platform";

type PluginAppId = "claude" | "codex";

export function PluginsPanel() {
  const { t } = useTranslation();
  const [app, setApp] = useState<PluginAppId>("claude");

  const [marketplaces, setMarketplaces] = useState<PluginMarketplace[]>([]);
  const [installedPlugins, setInstalledPlugins] = useState<PluginEntry[]>([]);
  const [storage, setStorage] = useState<PluginStorageEntry[]>([]);

  const [isLoading, setIsLoading] = useState(false);
  const [isAddingMarketplace, setIsAddingMarketplace] = useState(false);
  const [marketplaceInput, setMarketplaceInput] = useState("");
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [removeMarketplaceTarget, setRemoveMarketplaceTarget] = useState<{
    app: PluginAppId;
    name: string;
  } | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<{
    app: PluginAppId;
    plugin: PluginEntry;
  } | null>(null);
  const [migratingApp, setMigratingApp] = useState<PluginAppId | null>(null);

  const load = useCallback(
    async (targetApp: PluginAppId, showSpinner: boolean) => {
      if (showSpinner) setIsLoading(true);
      try {
        const [mkts, plugins] = await Promise.all([
          pluginsApi.listMarketplaces(targetApp),
          pluginsApi.listPlugins(targetApp),
        ]);
        setMarketplaces(mkts);
        setInstalledPlugins(plugins);
      } catch (error) {
        toast.error(extractErrorMessage(error) || t("plugins.loadFailed"), {
          closeButton: true,
        });
      } finally {
        if (showSpinner) setIsLoading(false);
      }
    },
    [t],
  );

  const loadStorage = useCallback(async () => {
    if (!isWindows()) return;
    try {
      setStorage(await pluginsApi.getStorageStatus());
    } catch {
      // 存储状态读取失败不打扰主流程
    }
  }, []);

  useEffect(() => {
    void load(app, true);
  }, [app, load]);

  useEffect(() => {
    void loadStorage();
  }, [loadStorage]);

  const handleAddMarketplace = async () => {
    const source = marketplaceInput.trim();
    // 按钮保持亮色，空输入点击时弹提示而不是靠 disabled 变暗
    if (!source) {
      toast.error(t("plugins.emptyMarketplace"), { closeButton: true });
      return;
    }
    if (isAddingMarketplace) return;
    setIsAddingMarketplace(true);
    try {
      await pluginsApi.addMarketplace(app, source);
      setMarketplaceInput("");
      toast.success(t("plugins.marketplaceAdded"), { closeButton: true });
      await load(app, false);
    } catch (error) {
      toast.error(extractErrorMessage(error) || t("plugins.addFailed"), {
        closeButton: true,
      });
    } finally {
      setIsAddingMarketplace(false);
    }
  };

  const handleRemoveMarketplace = async () => {
    const target = removeMarketplaceTarget;
    setRemoveMarketplaceTarget(null);
    if (!target) return;
    try {
      await pluginsApi.removeMarketplace(target.app, target.name);
      toast.success(t("plugins.marketplaceRemoved"), { closeButton: true });
      await load(target.app, false);
    } catch (error) {
      toast.error(extractErrorMessage(error) || t("plugins.removeFailed"), {
        closeButton: true,
      });
    }
  };

  const handleUpdateMarketplaces = async () => {
    try {
      await pluginsApi.updateMarketplaces(app);
      toast.success(t("plugins.marketplacesUpdated"), { closeButton: true });
      await load(app, false);
    } catch (error) {
      toast.error(extractErrorMessage(error) || t("plugins.updateFailed"), {
        closeButton: true,
      });
    }
  };

  const runPluginAction = async (
    action: () => Promise<unknown>,
    successKey: string,
  ) => {
    try {
      await action();
      toast.success(t(successKey), { closeButton: true });
      await load(app, false);
    } catch (error) {
      toast.error(extractErrorMessage(error), { closeButton: true });
    } finally {
      setBusyPluginId(null);
    }
  };

  // 安装：市场源行上的按钮直接装「源名@源名」（这类仓库本身就是单个插件合集），
  // 浏览列表里的安装也走这里
  const handleInstall = (pluginId: string) => {
    if (busyPluginId) return;
    setBusyPluginId(pluginId);
    void runPluginAction(
      () => pluginsApi.install(app, pluginId),
      "plugins.installSuccess",
    );
  };

  const handleUninstall = async () => {
    const target = uninstallTarget;
    setUninstallTarget(null);
    if (!target) return;
    setBusyPluginId(target.plugin.id);
    await runPluginAction(
      () => pluginsApi.uninstall(target.app, target.plugin.id),
      "plugins.uninstallSuccess",
    );
  };

  const handleToggleEnabled = (plugin: PluginEntry, enabled: boolean) => {
    if (busyPluginId) return;
    setBusyPluginId(plugin.id);
    void runPluginAction(
      () => pluginsApi.setEnabled(app, plugin.id, enabled),
      "plugins.statusChanged",
    );
  };

  const handleMigrateStorage = async (targetApp: PluginAppId) => {
    if (migratingApp) return;
    try {
      const picked = await settingsApi.pickDirectory();
      if (!picked) return;
      if (
        !window.confirm(
          t("plugins.migrateConfirm", {
            app: targetApp === "claude" ? "Claude Code" : "Codex",
            target: picked,
          }),
        )
      ) {
        return;
      }
      setMigratingApp(targetApp);
      await pluginsApi.migrateStorage(targetApp, picked);
      toast.success(t("plugins.migrateDone"), { closeButton: true });
      await loadStorage();
    } catch (error) {
      toast.error(extractErrorMessage(error) || t("plugins.migrateFailed"), {
        closeButton: true,
      });
    } finally {
      setMigratingApp(null);
    }
  };

  const installed = installedPlugins;
  // 市场源行用：该源「源名@源名」是否已安装
  const installedIds = new Set(installed.map((plugin) => plugin.id));

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-6">
      <div className="flex-1 overflow-y-auto overflow-x-hidden pb-12 pt-4">
        <div className="space-y-6">
          <header className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Puzzle className="h-4 w-4 text-fg-1" />
              <h3 className="text-sm font-medium">
                {t("plugins.title", { defaultValue: "插件市场" })}
              </h3>
            </div>
            {/* 与主页 AppSwitcher 同一套分段控件：品牌图标 + transition-all duration-200 */}
            <div className="inline-flex gap-1 rounded-xl bg-subtle p-1">
              {(
                [
                  ["claude", "claude", "Claude Code"],
                  ["codex", "openai", "Codex"],
                ] as const
              ).map(([id, icon, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setApp(id)}
                  title={label}
                  aria-label={label}
                  aria-pressed={app === id}
                  className={`group inline-flex h-8 items-center rounded-md px-3 transition-all duration-200 ${
                    app === id
                      ? "bg-background text-foreground shadow-sm"
                      : "text-fg-2 hover:bg-surface hover:text-foreground"
                  }`}
                >
                  <ProviderIcon icon={icon} name={label} size={20} />
                </button>
              ))}
            </div>
          </header>

          {/* 插件市场源 */}
          <section className="rounded-xl border border-border/60 bg-card/60 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Store className="h-4 w-4 text-fg-2" />
                <h4 className="text-sm font-medium">
                  {t("plugins.marketplaces", { defaultValue: "插件市场源" })}
                </h4>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                onClick={() => void handleUpdateMarketplaces()}
                disabled={isLoading}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("plugins.updateMarketplaces", { defaultValue: "更新市场" })}
              </Button>
            </div>

            <div className="mb-3 flex gap-2">
              <Input
                value={marketplaceInput}
                onChange={(event) => setMarketplaceInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void handleAddMarketplace();
                }}
                placeholder={t("plugins.addMarketplacePlaceholder", {
                  defaultValue: "GitHub 仓库，如 obra/superpowers-marketplace",
                })}
                className="h-8 text-xs"
              />
              <Button
                size="sm"
                className="h-8 shrink-0 gap-1.5 text-xs"
                onClick={() => void handleAddMarketplace()}
                disabled={isAddingMarketplace}
              >
                {isAddingMarketplace ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {t("plugins.addMarketplace", { defaultValue: "添加" })}
              </Button>
            </div>

            {isLoading ? (
              <p className="text-xs text-fg-2">{t("common.loading")}</p>
            ) : marketplaces.length === 0 ? (
              <p className="text-xs text-fg-2">
                {t("plugins.noMarketplaces", {
                  defaultValue: "还没有配置插件市场",
                })}
              </p>
            ) : (
              <ul className="space-y-2">
                {marketplaces.map((marketplace) => (
                  <li
                    key={marketplace.name}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {marketplace.name}
                      </p>
                      {marketplace.source && (
                        <p className="truncate text-xs text-fg-2">
                          {marketplace.source}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {installedIds.has(
                        `${marketplace.name}@${marketplace.name}`,
                      ) ? (
                        <Badge variant="secondary" className="text-[10px]">
                          {t("plugins.alreadyInstalled", {
                            defaultValue: "已安装",
                          })}
                        </Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1.5 text-xs"
                          disabled={busyPluginId !== null}
                          onClick={() =>
                            handleInstall(
                              `${marketplace.name}@${marketplace.name}`,
                            )
                          }
                        >
                          {busyPluginId ===
                          `${marketplace.name}@${marketplace.name}` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          {t("plugins.install", { defaultValue: "安装" })}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0"
                        title={t("plugins.removeMarketplace", {
                          defaultValue: "移除市场",
                        })}
                        onClick={() =>
                          setRemoveMarketplaceTarget({
                            app,
                            name: marketplace.name,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-fg-2" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 已安装插件 */}
          <section className="rounded-xl border border-border/60 bg-card/60 p-4">
            <h4 className="mb-3 text-sm font-medium">
              {t("plugins.installed", { defaultValue: "已安装插件" })}
            </h4>
            {installed.length === 0 ? (
              <p className="text-xs text-fg-2">
                {t("plugins.noneInstalled", { defaultValue: "尚未安装插件" })}
              </p>
            ) : (
              <ul className="space-y-2">
                {installed.map((plugin) => (
                  <li
                    key={plugin.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium">
                          {plugin.name}
                        </p>
                        {plugin.version && (
                          <Badge variant="secondary" className="text-[10px]">
                            v{plugin.version}
                          </Badge>
                        )}
                      </div>
                      <p className="truncate text-xs text-fg-2">{plugin.id}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {/* Codex CLI 无启停子命令，开关对它只是摆设——禁用并提示，
                          避免用户点了收到后端报错 */}
                      <Switch
                        checked={plugin.enabled}
                        disabled={busyPluginId !== null || app === "codex"}
                        title={
                          app === "codex"
                            ? t("plugins.codexToggleUnsupported", {
                                defaultValue: "Codex 插件暂不支持启停",
                              })
                            : undefined
                        }
                        onCheckedChange={(checked) =>
                          handleToggleEnabled(plugin, checked)
                        }
                        aria-label={t("plugins.toggleEnabled", {
                          defaultValue: "启用/停用插件",
                        })}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        title={t("plugins.uninstall", { defaultValue: "卸载" })}
                        disabled={busyPluginId !== null}
                        onClick={() => setUninstallTarget({ app, plugin })}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-fg-2" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 插件存储迁移（Junction，跟随当前页签只显示对应应用） */}
          {isWindows() && storage.some((entry) => entry.app === app) && (
            <section className="rounded-xl border border-border/60 bg-card/60 p-4">
              <div className="mb-3 flex items-center gap-2">
                <HardDriveDownload className="h-4 w-4 text-fg-2" />
                <h4 className="text-sm font-medium">
                  {t("plugins.storage", { defaultValue: "插件存储位置" })}
                </h4>
              </div>
              <ul className="space-y-2">
                {storage
                  .filter((entry) => entry.app === app)
                  .map((entry) => {
                    const entryApp = entry.app as PluginAppId;
                    return (
                      <li
                        key={entry.app}
                        className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {entry.app === "claude" ? "Claude Code" : "Codex"}
                            {entry.managed && (
                              <Badge
                                variant="secondary"
                                className="ml-2 text-[10px]"
                              >
                                {t("plugins.managed", {
                                  defaultValue: "已迁移",
                                })}
                              </Badge>
                            )}
                          </p>
                          <p
                            className="truncate text-xs text-fg-2"
                            title={entry.target ?? entry.source}
                          >
                            {entry.managed && entry.target
                              ? `${entry.source} → ${entry.target}`
                              : entry.source}
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 shrink-0 gap-1.5 text-xs"
                          disabled={migratingApp !== null}
                          onClick={() => void handleMigrateStorage(entryApp)}
                        >
                          {migratingApp === entryApp ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <HardDriveDownload className="h-3.5 w-3.5" />
                          )}
                          {entry.managed
                            ? t("plugins.remigrate", { defaultValue: "改迁" })
                            : t("plugins.migrate", { defaultValue: "迁移" })}
                        </Button>
                      </li>
                    );
                  })}
              </ul>
            </section>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={removeMarketplaceTarget !== null}
        title={t("plugins.removeMarketplaceConfirmTitle", {
          defaultValue: "移除插件市场",
        })}
        message={t("plugins.removeMarketplaceConfirmMessage", {
          defaultValue:
            "将移除市场「{{name}}」，其下的插件可能一并失效。此操作不可恢复。",
          name: removeMarketplaceTarget?.name ?? "",
        })}
        confirmText={t("plugins.removeMarketplace", {
          defaultValue: "移除市场",
        })}
        cancelText={t("common.cancel", { defaultValue: "取消" })}
        variant="destructive"
        onConfirm={() => void handleRemoveMarketplace()}
        onCancel={() => setRemoveMarketplaceTarget(null)}
      />

      <ConfirmDialog
        isOpen={uninstallTarget !== null}
        title={t("plugins.uninstallConfirmTitle", {
          defaultValue: "卸载插件",
        })}
        message={t("plugins.uninstallConfirmMessage", {
          defaultValue: "将卸载插件「{{name}}」。此操作不可恢复。",
          name: uninstallTarget?.plugin.name ?? "",
        })}
        confirmText={t("plugins.uninstall", { defaultValue: "卸载" })}
        cancelText={t("common.cancel", { defaultValue: "取消" })}
        variant="destructive"
        onConfirm={() => void handleUninstall()}
        onCancel={() => setUninstallTarget(null)}
      />
    </div>
  );
}
