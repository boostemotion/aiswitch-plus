import { Channel, invoke } from "@tauri-apps/api/core";
import type { McpServer, McpServersMap, UnreadableEntry } from "@/types";
import type { AppId } from "./types";

/** 还没纳入 CC Switch 的本机 MCP：名字和在哪些应用里找到（连接定义和凭据不出后端） */
export interface UnmanagedMcpServer {
  id: string;
  apps: string[];
}

export interface McpDiscoveryResult {
  servers: UnmanagedMcpServer[];
  failedApps: string[];
}

export interface McpConnectivityResult {
  serverId: string;
  /** `authRequired`: the server answered 401 and wants the client's own sign-in. */
  status: "connected" | "authRequired" | "failed";
}

export interface McpUpdateStatus {
  serverId: string;
  supported: boolean;
  packageName?: string;
  installPath?: string;
  currentVersion?: string;
  declaredVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  status: "unsupported" | "update_available" | "up_to_date" | "unknown";
  error?: string;
}

export const mcpApi = {
  async scanUnmanaged(): Promise<McpDiscoveryResult> {
    return await invoke("scan_unmanaged_mcp_servers");
  },
  async startConnectivityChecks(
    serverIds: string[],
    onResult: (result: McpConnectivityResult) => void,
  ): Promise<string> {
    const channel = new Channel<McpConnectivityResult>();
    channel.onmessage = onResult;
    return await invoke("start_mcp_connectivity_checks", {
      serverIds,
      onResult: channel,
    });
  },

  async cancelConnectivityChecks(batchId: string): Promise<void> {
    await invoke("cancel_mcp_connectivity_checks", { batchId });
  },

  /** 检测 npm 安装的 MCP 服务器是否有新版本；非 npm 服务器返回 supported=false */
  async getUpdateStatus(serverId: string): Promise<McpUpdateStatus> {
    return await invoke("get_mcp_update_status", { serverId });
  },

  /** 一次性检测全部 MCP 服务器的 npm 更新状态（非 npm 行返回 supported=false） */
  async getAllUpdateStatuses(): Promise<McpUpdateStatus[]> {
    return await invoke("get_all_mcp_update_statuses");
  },

  /** 用户显式点击后更新 npm 全局包，不修改 MCP 配置 */
  async updatePackage(serverId: string): Promise<McpUpdateStatus> {
    return await invoke("update_mcp_package", { serverId });
  },

  // ========================================================================
  // v3.7.0 新增：统一 MCP 管理 API
  // ========================================================================

  /**
   * 获取所有 MCP 服务器（统一结构）
   */
  async getAllServers(): Promise<McpServersMap> {
    return await invoke("get_mcp_servers");
  },

  /** 库里读不出来的 MCP 服务器：不在 getAllServers 里，只能删除 */
  async getUnreadableServers(): Promise<UnreadableEntry[]> {
    return await invoke("get_unreadable_mcp_servers");
  },

  /**
   * 添加或更新 MCP 服务器（统一结构）
   */
  async upsertUnifiedServer(server: McpServer): Promise<void> {
    return await invoke("upsert_mcp_server", { server });
  },

  /**
   * 删除 MCP 服务器
   */
  async deleteUnifiedServer(id: string): Promise<boolean> {
    return await invoke("delete_mcp_server", { id });
  },

  /**
   * 切换 MCP 服务器在指定应用的启用状态
   */
  async toggleApp(
    serverId: string,
    app: AppId,
    enabled: boolean,
  ): Promise<void> {
    return await invoke("toggle_mcp_app", { serverId, app, enabled });
  },

  /**
   * 从所有应用导入 MCP 服务器
   */
  /** 不传 `ids` 导入全部；传了只导入这些名字（MCP 页勾选导入） */
  async importFromApps(ids?: string[]): Promise<number> {
    return await invoke("import_mcp_from_apps", ids ? { ids } : undefined);
  },

  /**
   * 按这里的开关把 MCP 重新写进各应用的配置，逐应用返回结果。
   * 不传 apps 时同步全部受管应用；单个应用失败不影响其余应用。
   */
  async resyncToApps(apps?: AppId[]): Promise<McpAppSyncOutcome[]> {
    return await invoke("resync_mcp_to_apps", { apps: apps ?? null });
  },
};

/** 「重新同步到各应用」里单个应用的结果 */
export interface McpAppSyncOutcome {
  app: AppId;
  ok: boolean;
  error?: string;
}
