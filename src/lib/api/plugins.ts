import { invoke } from "@tauri-apps/api/core";

export type PluginStorageApp = "claude" | "codex";

export interface PluginStorageEntry {
  app: PluginStorageApp;
  source: string;
  managed: boolean;
  target: string | null;
}

export const pluginStorageApi = {
  getStatus: () => invoke<PluginStorageEntry[]>("get_plugin_storage_status"),
  migrate: (app: PluginStorageApp, targetDir: string) =>
    invoke<void>("migrate_plugin_storage", { app, targetDir }),
};
