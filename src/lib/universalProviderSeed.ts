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

function appKey(settings: Record<string, unknown>, appId: AppId) {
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
  if (appId === "hermes") {
    return text(settings.api_key) || text(settings.apiKey);
  }
  return undefined;
}

function appModel(settings: Record<string, unknown>, appId: AppId) {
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
  if (appId === "hermes") {
    return text(firstModel(settings.models).id) || text(settings.model);
  }
  return undefined;
}

function piApi(
  settings: Record<string, unknown>,
  appId: AppId,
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
  const baseUrl = text(extractProviderBaseUrl(settings));
  const apiKey = appKey(settings, appId);
  if (!baseUrl || !apiKey) return null;

  const model = appModel(settings, appId);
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
    pi: { model, api: piApi(settings, appId) },
    hermes: { model, apiMode: hermesApiMode(settings, appId) },
  };

  return {
    id: `seed-${provider.id}`,
    name: provider.name,
    providerType: "custom_gateway",
    apps: {
      claude: appId === "claude",
      codex: appId === "codex",
      gemini: appId === "gemini",
      pi: appId === "pi",
      hermes: appId === "hermes",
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
