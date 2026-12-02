// OpenRouter 的公开模型目录（https://openrouter.ai/api/v1/models）。
// 只作为 models.dev 的后备：它的 context_length 是总上下文窗口，无需鉴权。

import { invoke } from "@tauri-apps/api/core";
import { queryOptions } from "@tanstack/react-query";

const OPEN_ROUTER_STALE_TIME_MS = 60 * 60 * 1000;

export interface OpenRouterModel {
  id?: string;
  name?: string;
  context_length?: number;
  max_completion_tokens?: number;
}

export interface OpenRouterModelsResponse {
  data?: OpenRouterModel[];
}

export async function fetchOpenRouterModels(): Promise<OpenRouterModelsResponse> {
  // 与 models.dev 一样走后端代理感知客户端，避免系统代理环境下 WebView 直连超时。
  const raw = await invoke<string>("fetch_openrouter_models");
  return JSON.parse(raw) as OpenRouterModelsResponse;
}

export const openRouterModelsQueryOptions = queryOptions({
  queryKey: ["openrouter-models"],
  queryFn: fetchOpenRouterModels,
  staleTime: OPEN_ROUTER_STALE_TIME_MS,
  gcTime: OPEN_ROUTER_STALE_TIME_MS,
});
