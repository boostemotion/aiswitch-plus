import { describe, expect, it } from "vitest";
import {
  defaultOpenCodeReasoningEfforts,
  isStructuredNativeOpencodeConfig,
  openCodeReasoningEfforts,
  parseOpencodeConfig,
  upgradeOpencodeFragmentToNative,
  withModelReasoning,
  withOpenCodeReasoningEfforts,
} from "@/components/providers/forms/helpers/opencodeFormUtils";

describe("OpenCode native structured editor support", () => {
  it("matches OpenCode's built-in OpenAI variant sets", () => {
    expect(
      defaultOpenCodeReasoningEfforts("@ai-sdk/openai-compatible"),
    ).toEqual(["low", "medium", "high"]);
    expect(defaultOpenCodeReasoningEfforts("@ai-sdk/openai")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(defaultOpenCodeReasoningEfforts("vendor/custom")).toEqual([]);
  });

  it("upgrades a V1 provider fragment without leaving duplicate root fields", () => {
    const upgraded = upgradeOpencodeFragmentToNative({
      npm: "@ai-sdk/openai-compatible",
      options: {
        baseURL: "https://api.example/v1",
        apiKey: "key",
        setCacheKey: true,
        headers: { "X-Tenant": "example" },
      },
      models: { m: { name: "Model" } },
    });

    expect(upgraded).toEqual({
      package: "@ai-sdk/openai-compatible",
      settings: {
        baseURL: "https://api.example/v1",
        apiKey: "key",
        setCacheKey: true,
      },
      headers: { "X-Tenant": "example" },
      models: { m: { name: "Model" } },
    });
    expect(upgraded).not.toHaveProperty("npm");
    expect(upgraded).not.toHaveProperty("options");
  });

  it("maps a native fragment back into the structured editor fields", () => {
    expect(
      parseOpencodeConfig({
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: "https://api.example/v1", timeout: 600000 },
        headers: { "X-Tenant": "example" },
        models: { m: { name: "Model" } },
      }),
    ).toEqual({
      npm: "@opencode/ai/providers/openai-compatible",
      options: {
        baseURL: "https://api.example/v1",
        timeout: 600000,
        headers: { "X-Tenant": "example" },
      },
      models: { m: { name: "Model" } },
    });
    expect(
      isStructuredNativeOpencodeConfig(
        JSON.stringify({
          package: "@opencode/ai/providers/openai-compatible",
          models: {},
        }),
      ),
    ).toBe(true);
  });

  it("writes official capabilities.reasoning instead of the legacy switch", () => {
    const enabled = withModelReasoning(
      { name: "Model", reasoning: true },
      true,
      "opencode",
    );
    expect(enabled).toEqual({
      name: "Model",
      capabilities: { reasoning: { supported: true } },
    });

    const leveled = withOpenCodeReasoningEfforts(enabled, [
      "low",
      "high",
      "high",
    ]);
    expect(openCodeReasoningEfforts(leveled)).toEqual(["low", "high"]);
    expect(leveled).toEqual({
      name: "Model",
      capabilities: {
        reasoning: { supported: true, effort: ["low", "high"] },
      },
    });
  });
});
