import type { AppId } from "@/lib/api";
import type {
  Provider,
  UniversalProvider,
  UniversalProviderModels,
} from "@/types";
import {
  extractCodexExperimentalBearerToken,
  extractCodexModelName,
  extractCodexWireApi,
  extractProviderBaseUrl,
} from "@/utils/codexConfigUtils";

const SHAREABLE_APPS = new Set<AppId>([
  "claude",
  "codex",
  "gemini",
  "pi",
  "opencode",
  "hermes",
]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function firstModel(value: unknown): Record<string, unknown> {
  return Array.isArray(value) ? record(value[0]) : {};
}

function opencodeDeclaration(
  settings: Record<string, unknown>,
  providerId?: string,
): Record<string, unknown> {
  if (!providerId) return settings;
  for (const key of ["providers", "provider"] as const) {
    const declaration = record(record(settings[key])[providerId]);
    if (Object.keys(declaration).length > 0) return declaration;
  }
  return settings;
}

function opencodeCredential(
  settings: Record<string, unknown>,
  providerId: string | undefined,
  key: "baseURL" | "apiKey",
): string | undefined {
  const declaration = opencodeDeclaration(settings, providerId);
  return (
    text(record(declaration.settings)[key]) ||
    text(record(declaration.options)[key]) ||
    text(declaration[key])
  );
}

function opencodeModelId(
  settings: Record<string, unknown>,
  providerId?: string,
): string | undefined {
  const declaration = opencodeDeclaration(settings, providerId);
  const models = declaration.models;
  if (Array.isArray(models)) return text(record(firstModel(models)).id);
  for (const [id, value] of Object.entries(record(models))) {
    if (!id.trim() || record(value).disabled === true) continue;
    return id;
  }
  return undefined;
}

function opencodeUniversalApi(
  settings: Record<string, unknown>,
  providerId?: string,
): NonNullable<UniversalProviderModels["opencode"]>["api"] {
  const declaration = opencodeDeclaration(settings, providerId);
  const pkg = (
    text(declaration.package) ||
    text(declaration.npm) ||
    ""
  ).toLowerCase();
  if (pkg.includes("anthropic")) return "anthropic-messages";
  if (pkg.includes("openai-compatible")) return "openai-completions";
  if (pkg.includes("openai")) return "openai-responses";
  return "openai-completions";
}

function appKey(
  settings: Record<string, unknown>,
  appId: AppId,
  providerId?: string,
) {
  const env = record(settings.env);
  const auth = record(settings.auth);
  if (appId === "claude") {
    return text(env.ANTHROPIC_AUTH_TOKEN) || text(env.ANTHROPIC_API_KEY);
  }
  if (appId === "codex") {
    return (
      text(auth.OPENAI_API_KEY) ||
      text(extractCodexExperimentalBearerToken(text(settings.config)))
    );
  }
  if (appId === "gemini") return text(env.GEMINI_API_KEY);
  if (appId === "pi") return text(settings.apiKey);
  if (appId === "opencode")
    return opencodeCredential(settings, providerId, "apiKey");
  if (appId === "hermes") {
    return text(settings.api_key) || text(settings.apiKey);
  }
  return undefined;
}

function appModel(
  settings: Record<string, unknown>,
  appId: AppId,
  providerId?: string,
) {
  const env = record(settings.env);
  if (appId === "claude") return text(env.ANTHROPIC_MODEL);
  if (appId === "codex") {
    return (
      text(extractCodexModelName(text(settings.config))) ||
      text(record(firstModel(record(settings.modelCatalog).models)).model)
    );
  }
  if (appId === "gemini") {
    return text(env.GEMINI_MODEL) || text(record(settings.model).name);
  }
  if (appId === "pi") return text(firstModel(settings.models).id);
  if (appId === "opencode") return opencodeModelId(settings, providerId);
  if (appId === "hermes") {
    return text(firstModel(settings.models).id) || text(settings.model);
  }
  return undefined;
}

function piApi(
  settings: Record<string, unknown>,
  appId: AppId,
  providerId?: string,
): NonNullable<UniversalProviderModels["pi"]>["api"] {
  if (appId === "pi") {
    const api = text(settings.api);
    if (
      api === "openai-completions" ||
      api === "openai-responses" ||
      api === "anthropic-messages"
    ) {
      return api;
    }
  }
  if (appId === "opencode") {
    return opencodeUniversalApi(settings, providerId);
  }
  if (appId === "codex") {
    const wire = extractCodexWireApi(text(settings.config));
    if (wire === "chat") return "openai-completions";
    if (wire === "anthropic") return "anthropic-messages";
    return "openai-responses";
  }
  if (appId === "claude" || appId === "hermes") {
    return "anthropic-messages";
  }
  return "openai-completions";
}

function hermesApiMode(
  settings: Record<string, unknown>,
  appId: AppId,
  providerId?: string,
): NonNullable<UniversalProviderModels["hermes"]>["apiMode"] {
  if (appId === "hermes") {
    const apiMode = text(settings.api_mode);
    if (
      apiMode === "chat_completions" ||
      apiMode === "anthropic_messages" ||
      apiMode === "codex_responses" ||
      apiMode === "bedrock_converse"
    ) {
      return apiMode;
    }
  }
  if (appId === "opencode") {
    const api = opencodeUniversalApi(settings, providerId);
    if (api === "anthropic-messages") return "anthropic_messages";
    if (api === "openai-responses") return "codex_responses";
    return "chat_completions";
  }
  if (appId === "claude") return "anthropic_messages";
  if (appId === "codex") {
    const wire = extractCodexWireApi(text(settings.config));
    if (wire === "anthropic") return "anthropic_messages";
    if (wire === "chat") return "chat_completions";
    return "codex_responses";
  }
  return "chat_completions";
}

function codexReasoningEffort(settings: Record<string, unknown>) {
  const config = text(settings.config) || "";
  return (
    config.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m)?.[1] ||
    "high"
  );
}

export function supportsUniversalProviderSeed(appId: AppId): boolean {
  return SHAREABLE_APPS.has(appId);
}

/**
 * Turn one existing custom provider into the common values used by the
 * universal-provider form. The form remains editable, so app-specific model
 * names or protocols can be corrected before anything is saved.
 */
export function buildUniversalProviderSeed(
  appId: AppId,
  provider: Provider,
): UniversalProvider | null {
  if (!supportsUniversalProviderSeed(appId)) return null;
  const settings = record(provider.settingsConfig);
  const baseUrl =
    text(extractProviderBaseUrl(settings)) ||
    (appId === "opencode"
      ? opencodeCredential(settings, provider.id, "baseURL")
      : undefined);
  const apiKey = appKey(settings, appId, provider.id);
  if (!baseUrl || !apiKey) return null;

  const model = appModel(settings, appId, provider.id);
  const models: UniversalProviderModels = {
    claude: {
      model,
      haikuModel: model,
      sonnetModel: model,
      opusModel: model,
    },
    codex: {
      model,
      reasoningEffort: codexReasoningEffort(settings),
    },
    gemini: { model },
    pi: { model, api: piApi(settings, appId, provider.id) },
    opencode: { model, api: piApi(settings, appId, provider.id) },
    hermes: { model, apiMode: hermesApiMode(settings, appId, provider.id) },
  };

  return {
    id: `seed-${provider.id}`,
    name: provider.name,
    providerType: "custom_gateway",
    // A copied provider is meant to be sent to another app; don't preselect the
    // source app (or any target) so a stray click cannot sync it back to itself.
    apps: {
      claude: false,
      codex: false,
      gemini: false,
      pi: false,
      opencode: false,
      hermes: false,
    },
    baseUrl,
    apiKey,
    models,
    websiteUrl: provider.websiteUrl,
    notes: provider.notes,
    icon: provider.icon,
    iconColor: provider.iconColor,
    createdAt: Date.now(),
  };
}
