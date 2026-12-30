import { invoke } from "@tauri-apps/api/core";
import type { UsageScript } from "@/types";
import type { AppIdWith } from "@/config/appSpecs";

export interface PiCurrentState {
  enabledProviderIds: string[];
  defaultProviderId: string | null;
  defaultModel?: string | null;
  /** Step Code only. No credential values are returned. */
  nativeAuthProviderIds?: string[];
  reservedDefaultModelIds?: string[];
}

export interface PiModelMetadata {
  id: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoning?: boolean;
  reasoningEfforts?: string[];
  inputModalities?: string[];
}

export type PiSessionDiscovery =
  | {
      status: "available";
    }
  | {
      status: "requires_project_context";
      configuredPath: string;
    }
  | {
      status: "unavailable";
      reason: string;
    };

export interface PiPackageStatus {
  source: string;
  name: string | null;
  scope: string;
  supported: boolean;
  pinned: boolean;
  declaredRange: string | null;
  installedVersion: string | null;
  latestVersion: string | null;
  enginesNode: string | null;
  updateAvailable: boolean;
  status:
    | "update_available"
    | "up_to_date"
    | "pinned"
    | "unsupported"
    | "not_installed"
    | "unknown";
  installPath: string | null;
  error: string | null;
  backupPath: string | null;
}

export const piApi = {
  async getCurrentState(
    app: AppIdWith<"piFamily"> = "pi",
  ): Promise<PiCurrentState> {
    return await invoke(`get_${app}_current_state`);
  },

  async updateProviderUsageScript(
    id: string,
    usageScript: UsageScript,
    app: AppIdWith<"piFamily"> = "pi",
  ): Promise<boolean> {
    return await invoke("update_pi_provider_usage_script", {
      app,
      id,
      usageScript,
    });
  },

  async getSessionDiscovery(): Promise<PiSessionDiscovery> {
    return await invoke("get_pi_session_discovery");
  },

  /** Reuse model capabilities already checked in Pi for the same endpoint. */
  async getModelMetadata(baseUrl: string): Promise<PiModelMetadata[]> {
    return await invoke("get_pi_model_metadata", { baseUrl });
  },

  async setStepcodeDefaultModel(
    providerId: string,
    modelId?: string | null,
  ): Promise<boolean> {
    return await invoke("set_stepcode_default_model", {
      providerId,
      modelId: modelId ?? null,
    });
  },

  async getPackages(): Promise<PiPackageStatus[]> {
    return await invoke("get_pi_packages");
  },

  async updatePackage(source: string): Promise<PiPackageStatus> {
    return await invoke("update_pi_package", { source });
  },
};
