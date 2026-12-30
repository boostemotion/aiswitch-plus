import { describe, expect, it } from "vitest";
import { buildUniversalProviderSeed } from "@/lib/universalProviderSeed";
import type { Provider } from "@/types";

const provider = (
  settingsConfig: Record<string, unknown>,
  overrides: Partial<Provider> = {},
): Provider => ({
  id: "source",
  name: "sub-sg",
  settingsConfig,
  createdAt: 1,
  inFailoverQueue: false,
  ...overrides,
});

describe("buildUniversalProviderSeed", () => {
  it("extracts a Codex Responses provider into all supported app models", () => {
    const seed = buildUniversalProviderSeed(
      "codex",
      provider({
        auth: { OPENAI_API_KEY: "sk-test" },
        config: `model = "gpt-6.2-sol"
model_reasoning_effort = "max"
model_provider = "custom"

[model_providers.custom]
base_url = "https://subsg.example/v1"
wire_api = "responses"
`,
      }),
    );

    expect(seed).toMatchObject({
      name: "sub-sg",
      providerType: "custom_gateway",
      baseUrl: "https://subsg.example/v1",
      apiKey: "sk-test",
      apps: {
        claude: false,
        codex: false,
        gemini: false,
        pi: false,
        opencode: false,
        hermes: false,
      },
      models: {
        codex: {
          model: "gpt-6.2-sol",
          reasoningEffort: "max",
        },
        pi: {
          model: "gpt-6.2-sol",
          api: "openai-responses",
        },
        opencode: {
          model: "gpt-6.2-sol",
          api: "openai-responses",
        },
        hermes: {
          model: "gpt-6.2-sol",
          apiMode: "codex_responses",
        },
      },
    });
  });

  it("extracts a Pi provider and preserves its protocol", () => {
    const seed = buildUniversalProviderSeed(
      "pi",
      provider({
        name: "sub-sg",
        baseUrl: "https://subsg.example/v1",
        apiKey: "sk-pi",
        api: "openai-completions",
        models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek" }],
      }),
    );

    expect(seed).toMatchObject({
      baseUrl: "https://subsg.example/v1",
      apiKey: "sk-pi",
      apps: {
        pi: false,
        codex: false,
        claude: false,
        gemini: false,
        opencode: false,
        hermes: false,
      },
      models: {
        pi: {
          model: "deepseek-v4.1-flash",
          api: "openai-completions",
        },
        codex: { model: "deepseek-v4.1-flash" },
      },
    });
  });

  it("does not offer sharing when the source lacks a URL or key", () => {
    expect(
      buildUniversalProviderSeed(
        "pi",
        provider({
          baseUrl: "https://subsg.example/v1",
          apiKey: "",
          models: [{ id: "model" }],
        }),
      ),
    ).toBeNull();
  });

  it("copies the source name and icon without preselecting any target app", () => {
    const seed = buildUniversalProviderSeed(
      "codex",
      provider(
        {
          auth: { OPENAI_API_KEY: "sk-test" },
          config: `model = "gpt-6.2-sol"
model_provider = "custom"

[model_providers.custom]
base_url = "https://subsg.example/v1"
wire_api = "responses"
`,
        },
        {
          name: "My Relay",
          icon: "openai",
          iconColor: "#123456",
        },
      ),
    );

    expect(seed).toMatchObject({
      name: "My Relay",
      icon: "openai",
      iconColor: "#123456",
      apps: {
        claude: false,
        codex: false,
        gemini: false,
        pi: false,
        opencode: false,
        hermes: false,
      },
    });
  });

  it("extracts a V1 OpenCode provider into all supported app models", () => {
    const seed = buildUniversalProviderSeed(
      "opencode",
      provider({
        npm: "@ai-sdk/anthropic",
        options: {
          baseURL: "https://subsg.example/v1",
          apiKey: "sk-oc",
        },
        models: { "claude-sonnet-4-5": { name: "Claude Sonnet" } },
      }),
    );

    expect(seed).toMatchObject({
      baseUrl: "https://subsg.example/v1",
      apiKey: "sk-oc",
      apps: {
        opencode: false,
        pi: false,
        claude: false,
        codex: false,
        gemini: false,
        hermes: false,
      },
      models: {
        opencode: { model: "claude-sonnet-4-5", api: "anthropic-messages" },
        pi: { model: "claude-sonnet-4-5", api: "anthropic-messages" },
        hermes: { model: "claude-sonnet-4-5", apiMode: "anthropic_messages" },
      },
    });
  });

  it("extracts a native V2 OpenCode fragment", () => {
    const seed = buildUniversalProviderSeed(
      "opencode",
      provider({
        package: "@ai-sdk/openai-compatible",
        settings: {
          baseURL: "https://subsg.example/v1",
          apiKey: "sk-oc-v2",
        },
        models: { "deepseek-v4.1-flash": { name: "DeepSeek" } },
      }),
    );

    expect(seed).toMatchObject({
      baseUrl: "https://subsg.example/v1",
      apiKey: "sk-oc-v2",
      apps: {
        opencode: false,
        pi: false,
        claude: false,
        codex: false,
        gemini: false,
        hermes: false,
      },
      models: {
        opencode: { model: "deepseek-v4.1-flash", api: "openai-completions" },
        pi: { model: "deepseek-v4.1-flash", api: "openai-completions" },
        hermes: { model: "deepseek-v4.1-flash", apiMode: "chat_completions" },
      },
    });
  });
});
