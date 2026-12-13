import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useOpencodeFormState } from "@/components/providers/forms/hooks/useOpencodeFormState";

describe("useOpencodeFormState native migration", () => {
  it("automatically upgrades to V2 when reasoning capabilities are detected", () => {
    let current = JSON.stringify({
      npm: "@ai-sdk/openai-compatible",
      options: {
        baseURL: "https://api.example/v1",
        apiKey: "key",
        headers: { "X-Tenant": "example" },
      },
      models: { m: { name: "Model" } },
    });
    const onSettingsConfigChange = vi.fn((next: string) => {
      current = next;
    });
    const { result } = renderHook(() =>
      useOpencodeFormState({
        initialData: { settingsConfig: JSON.parse(current) },
        appId: "opencode",
        providerId: "command",
        onSettingsConfigChange,
        getSettingsConfig: () => current,
      }),
    );

    act(() => {
      result.current.handleOpencodeModelsChange({
        m: {
          name: "Model",
          capabilities: {
            reasoning: { supported: true, effort: ["low", "high"] },
          },
        },
      });
    });

    expect(JSON.parse(current)).toEqual({
      package: "@ai-sdk/openai-compatible",
      settings: {
        baseURL: "https://api.example/v1",
        apiKey: "key",
      },
      headers: { "X-Tenant": "example" },
      models: {
        m: {
          name: "Model",
          capabilities: {
            reasoning: { supported: true, effort: ["low", "high"] },
          },
        },
      },
    });
  });
});
