import { invoke } from "@tauri-apps/api/core";

export interface PluginMarketplace {
  name: string;
  source: string | null;
}

export interface PluginEntry {
  id: string;
  name: string;
  marketplace: string | null;
  version: string | null;
  description: string | null;
  installed: boolean;
  enabled: boolean;
  available: boolean;
}

export interface PluginStorageEntry {
  app: string;
  source: string;
  managed: boolean;
  target: string | null;
}

export const pluginsApi = {
  async listMarketplaces(app: string): Promise<PluginMarketplace[]> {
    return await invoke("list_plugin_marketplaces", { app });
  },

  async addMarketplace(app: string, source: string): Promise<void> {
    return await invoke("add_plugin_marketplace", { app, source });
  },

  async removeMarketplace(app: string, name: string): Promise<void> {
    return await invoke("remove_plugin_marketplace", { app, name });
  },

  async updateMarketplaces(app: string): Promise<void> {
    return await invoke("update_plugin_marketplaces", { app });
  },

  async listPlugins(app: string): Promise<PluginEntry[]> {
    return await invoke("list_plugins", { app });
  },

  async install(app: string, pluginId: string): Promise<void> {
    return await invoke("install_plugin", { app, pluginId });
  },

  async uninstall(app: string, pluginId: string): Promise<void> {
    return await invoke("uninstall_plugin", { app, pluginId });
  },

  async setEnabled(
    app: string,
    pluginId: string,
    enabled: boolean,
  ): Promise<void> {
    return await invoke("set_plugin_enabled", { app, pluginId, enabled });
  },

  async getStorageStatus(): Promise<PluginStorageEntry[]> {
    return await invoke("get_plugin_storage_status");
  },

  async migrateStorage(app: string, targetDir: string): Promise<void> {
    return await invoke("migrate_plugin_storage", { app, targetDir });
  },
};
