import { renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { useModelMetadataFill } from "@/hooks/useModelMetadataFill";
import type { FetchedModel } from "@/lib/api/model-fetch";
import type { PresetModelSource } from "@/lib/modelMetadata";
import { server } from "../msw/server";
import { createTestQueryClient } from "../utils/testQueryClient";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

const presets = (): PresetModelSource[] => [
  {
    baseUrl: "https://api.example.com/v1",
    models: new Map([
      ["model-x", { contextWindow: 500000 }],
      ["model-y", { contextWindow: 1000 }],
    ]),
  },
];

const renderFill = (fetchedModels: FetchedModel[] = []) => {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () =>
      useModelMetadataFill({
        baseUrl: "https://api.example.com/v1",
        presets,
        prefetch: false,
        fetchedModels,
      }),
    { wrapper },
  );
};

describe("useModelMetadataFill", () => {
  it("applies preset values at once and models.dev values when they arrive", async () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.json(
          JSON.stringify({
            example: {
              api: "https://api.example.com/v1",
              models: {
                "model-x": { limit: { context: 1000000, output: 64000 } },
              },
            },
          }),
        ),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("model-x", apply);

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({
      contextWindow: 500000,
      sources: ["preset"],
    });
    await waitFor(() =>
      expect(apply).toHaveBeenLastCalledWith({
        contextWindow: 500000,
        maxOutputTokens: 64000,
        sources: ["preset", "models-dev"],
      }),
    );
  });

  it("looks a row up by its own address when it overrides the form's", () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("model-x", apply, {
      baseUrl: "https://other.example.com/v1",
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("uses provider-reported metadata even when models.dev is unavailable", () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("gpt-6.2-sol", apply, {
      silent: true,
      reportedMetadata: {
        contextWindow: 1_050_000,
        maxOutputTokens: 128_000,
      },
    });

    expect(apply).toHaveBeenCalledWith({
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      sources: ["provider"],
    });
  });

  it("uses capabilities from the selected fetched model automatically", () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    const { result } = renderFill([
      {
        id: "workbuddy/deepseek-v4.1-flash",
        ownedBy: null,
        contextWindow: 1_000_000,
        maxOutputTokens: 393_216,
        reasoning: true,
        inputModalities: ["text", "image"],
        reasoningEfforts: ["none", "low", "high", "max"],
      },
    ]);
    const apply = vi.fn(() => true);

    result.current("workbuddy/deepseek-v4.1-flash", apply);

    expect(apply).toHaveBeenCalledWith({
      contextWindow: 1_000_000,
      maxOutputTokens: 393_216,
      reasoning: true,
      inputModalities: ["text", "image"],
      reasoningEfforts: ["none", "low", "high", "max"],
      sources: ["provider"],
    });
  });

  it("merges matching Pi and OpenCode history levels", () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("relay/pi-only-model", apply, {
      fallbackMetadata: {
        reasoning: true,
        reasoningEfforts: ["low", "high", "max"],
      },
      historyMetadata: {
        reasoning: true,
        reasoningEfforts: ["xhigh"],
      },
    });

    expect(apply).toHaveBeenCalledWith({
      reasoning: true,
      reasoningEfforts: ["low", "high", "xhigh", "max"],
      sources: ["pi", "opencode-history"],
    });
  });

  it("fills a missing context window from OpenRouter", async () => {
    toastInfo.mockClear();
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.json(JSON.stringify({})),
      ),
      http.post("http://tauri.local/fetch_openrouter_models", () =>
        HttpResponse.json(
          JSON.stringify({
            data: [
              {
                id: "openai/gpt-6-astra",
                context_length: 1_050_000,
                max_completion_tokens: 128_000,
              },
            ],
          }),
        ),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("gpt-6-astra", apply);

    await waitFor(() =>
      expect(apply).toHaveBeenLastCalledWith({
        contextWindow: 1_050_000,
        sources: ["openrouter"],
      }),
    );
    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(
        "已补全 gpt-6-astra 的上下文等参数（来源：OpenRouter），请核对",
        { id: "model-metadata-filled" },
      ),
    );
    expect(apply).not.toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: 128_000 }),
    );
  });

  it("keeps preset values and stays quiet when models.dev is unreachable", async () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("unknown", apply);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(apply).not.toHaveBeenCalled();
  });

  it("merges fills that changed something into one reminder", async () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    toastInfo.mockClear();
    const { result } = renderFill();

    result.current("model-x", () => true);
    result.current("model-y", () => true);
    result.current("model-x", () => false);
    await waitFor(() => expect(toastInfo).toHaveBeenCalledTimes(1));
    expect(toastInfo).toHaveBeenCalledWith(
      "已补全 2 个模型的上下文等参数（来源：预设），请核对",
      { id: "model-metadata-filled" },
    );

    toastInfo.mockClear();
    result.current("model-y", () => false);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(toastInfo).not.toHaveBeenCalled();
  });
  it("fills without a reminder when asked to stay silent", async () => {
    server.use(
      http.post("http://tauri.local/fetch_models_dev", () =>
        HttpResponse.error(),
      ),
    );
    toastInfo.mockClear();
    const { result } = renderFill();
    const apply = vi.fn(() => true);

    result.current("model-x", apply, { silent: true });
    expect(apply).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(toastInfo).not.toHaveBeenCalled();
  });
});
