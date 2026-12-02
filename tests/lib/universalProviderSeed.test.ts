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
        codex: true,
        gemini: false,
        pi: false,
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
      apps: { pi: true, codex: false },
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
});
