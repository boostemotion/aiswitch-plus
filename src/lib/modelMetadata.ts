import {
  normalizeModelsDevModelId,
  type ModelsDevModel,
  type ModelsDevResponse,
} from "./modelsDev";
import type {
  OpenRouterModel,
  OpenRouterModelsResponse,
} from "./openRouterModels";
import type { FetchedModel } from "./api/model-fetch";
import type { ModelInfoDevCatalog, ModelInfoDevModel } from "./modelInfoDev";

/**
 * 一个模型的已知参数，供表单在用户从拉取列表里选中模型时补全空着的字段。
 * 各应用把它换成自己的字段格式（Codex `contextWindow`、Hermes `context_length`、
 * OpenCode `limit.context`……）。
 */
export interface KnownModelMetadata {
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoning?: boolean;
  /** 模型接受的思考档位（models.dev `reasoning_options` 里 effort 类的取值）。 */
  reasoningEfforts?: string[];
  /**
   * 同地址 Pi 预设里人工核对过的思考档位映射。映射只在预设的协议和 compat 下
   * 成立（例如 Moonshot 要靠 compat 打开 `reasoning_effort`），三者一起带出。
   */
  piThinking?: {
    thinkingLevelMap: Readonly<Record<string, string | null>>;
    api: string;
    baseUrl: string;
    compat?: Readonly<Record<string, unknown>>;
  };
  inputModalities?: string[];
  outputModalities?: string[];
  /** 美元 / 百万 token。只取自同一家供应商，原厂兜底不带价格。 */
  cost?: {
    input: number;
    output: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
}

/**
 * 参数来自哪里：供应商模型列表、同地址预设或 Pi、模型目录（models.dev / modelinfo.dev）、
 * 本地目录、OpenCode 历史与 OpenRouter。
 */
export type ModelMetadataSource =
  | "provider"
  | "preset"
  | "pi"
  | "opencode-history"
  | "opencode-default"
  | "builtin"
  | "models-dev"
  | "modelinfo-dev"
  | "openrouter";

export interface ResolvedModelMetadata extends KnownModelMetadata {
  /** 实际贡献了字段的来源，按优先级排序。 */
  sources: ModelMetadataSource[];
}

/** 一个预设的地址和它手工核实过的模型参数。 */
export interface PresetModelSource {
  baseUrl: string;
  models: ReadonlyMap<string, KnownModelMetadata>;
}

/**
 * 旧版本曾把所有无法按地址识别的 GPT 中转窗口强制封顶到这个值。这个值本身
 * 常是压缩阈值，并非模型的真实上下文窗口；只保留常量用于修复已写入表单的
 * 旧自动补全值，新的解析不再使用它。
 */
export const CHATGPT_SUBSCRIPTION_CONTEXT_WINDOW = 272_000;

/**
 * 本地已经核对过、且不依赖某一家中转地址的精确模型元数据。
 * 只在供应商实报、同地址预设和 models.dev 都没给出对应字段时兜底。
 */
const BUILTIN_MODEL_METADATA = new Map<string, KnownModelMetadata>([
  [
    "codex-auto-review",
    {
      contextWindow: 272_000,
      reasoning: true,
      reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      inputModalities: ["text", "image"],
    },
  ],
  [
    "deepseek-v4.1-flash",
    {
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
      reasoning: true,
      reasoningEfforts: ["low", "high", "max"],
      inputModalities: ["text", "image"],
    },
  ],
  [
    "deepseek-v4.1-flash-1017",
    {
      contextWindow: 1_048_576,
      maxOutputTokens: 131_072,
      reasoning: true,
      reasoningEfforts: ["low", "high", "max"],
      inputModalities: ["text", "image"],
    },
  ],
]);

function findBuiltinModel(modelId: string): KnownModelMetadata | undefined {
  const withoutNamespace =
    modelId.trim().split("/").at(-1)?.toLowerCase() ?? "";
  const exact = BUILTIN_MODEL_METADATA.get(withoutNamespace);
  if (exact) return exact;
  // 受控家族回退：供应商给基础模型加数字或 eco 后缀（deepseek-v4.1-flash-1214 /
  // -eco）时按基础条目取已知档位；只剥一层这类后缀，不做任意前缀猜测。
  const familyBase = withoutNamespace.replace(/-(?:\d+|eco)$/, "");
  if (familyBase !== withoutNamespace) {
    return BUILTIN_MODEL_METADATA.get(familyBase);
  }
  return undefined;
}

/** 是不是 OpenAI 的 GPT 模型（`gpt-6-astra`、`openai/gpt-5.6-sol`、`openai-gpt-6-1-sol`）。 */
export function isGptModelId(modelId: string): boolean {
  return /(?:^|[^a-z0-9])gpt-/.test(normalizeModelsDevModelId(modelId));
}

const VERSION_SEGMENT = /^v\d+(?:(?:alpha|beta)\d*)?$/;
const REQUEST_SEGMENTS = new Set(["responses", "messages"]);

/**
 * 同一个接口的新旧地址（归一后的写法）。OpenCode 的 Zen / Go 在 models.dev
 * 里改成了 `/inference/...`（2026-10），以前保存的卡片仍是 `/zen/...`，两者
 * 都能用、计费相同。
 */
const ENDPOINT_ALIASES: Record<string, string> = {
  "opencode.ai/zen": "opencode.ai/inference/openai",
  "opencode.ai/zen/go": "opencode.ai/inference/go/openai",
};

/**
 * 把地址归一成「域名 + 路径」，去掉末尾的版本号（`v1`、`v4`、`v1beta`）和请求
 * 路径（`chat/completions`、`responses`、`messages`）：这些写不写都是同一个接口。
 * 其余路径必须完全一致才算同一个接口——`opencode.ai/zen/v1` 和 `/zen/go/v1`、
 * `api.z.ai/api/paas/v4` 和 `/api/coding/paas/v4` 都是同域名下的不同套餐，
 * 窗口和价格不同，不能因为一方是另一方的上级路径就混用。
 */
function endpointKey(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
  } catch {
    return null;
  }
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  for (;;) {
    const last = segments[segments.length - 1];
    if (last === "completions" && segments[segments.length - 2] === "chat") {
      segments.length -= 2;
    } else if (REQUEST_SEGMENTS.has(last) || VERSION_SEGMENT.test(last)) {
      segments.length -= 1;
    } else {
      break;
    }
  }
  const key = [parsed.hostname.toLowerCase(), ...segments].join("/");
  return ENDPOINT_ALIASES[key] ?? key;
}

/** 挑出与地址是同一个接口的候选，保持原有顺序。 */
function matchEndpoint<T>(
  baseUrl: string,
  candidates: readonly T[],
  endpointOf: (candidate: T) => string | null,
): T[] {
  const target = endpointKey(baseUrl);
  if (!target) return [];
  return candidates.filter((candidate) => endpointOf(candidate) === target);
}

function findModelInMap<T>(
  models: ReadonlyMap<string, T>,
  modelId: string,
): T | undefined {
  const exact = models.get(modelId);
  if (exact !== undefined) return exact;
  const lower = modelId.toLowerCase();
  const normalized = normalizeModelsDevModelId(modelId);
  let normalizedMatch: T | undefined;
  for (const [id, value] of models) {
    if (id.toLowerCase() === lower) return value;
    if (
      normalizedMatch === undefined &&
      normalizeModelsDevModelId(id) === normalized
    ) {
      normalizedMatch = value;
    }
  }
  return normalizedMatch;
}

interface IndexedProvider {
  endpoint: string | null;
  models: Map<string, ModelsDevModel>;
}

interface ModelsDevIndex {
  providers: IndexedProvider[];
  byId: Map<string, IndexedProvider>;
  /** 规范化 ID → 各家同名条目，给原厂兜底用。 */
  byNormalizedId: Map<string, { providerId: string; model: ModelsDevModel }[]>;
  /** 被 `canonical_model_id` 指向过的供应商，即原厂。 */
  vendors: Set<string>;
}

const indexCache = new WeakMap<ModelsDevResponse, ModelsDevIndex>();

function indexModelsDev(data: ModelsDevResponse): ModelsDevIndex {
  const cached = indexCache.get(data);
  if (cached) return cached;

  const providers: IndexedProvider[] = [];
  const byId = new Map<string, IndexedProvider>();
  const byNormalizedId = new Map<
    string,
    { providerId: string; model: ModelsDevModel }[]
  >();
  const vendors = new Set<string>();

  for (const [providerId, provider] of Object.entries(data)) {
    if (!provider || typeof provider !== "object") continue;
    const models = new Map<string, ModelsDevModel>();
    for (const [modelId, model] of Object.entries(provider.models ?? {})) {
      if (!model || typeof model !== "object") continue;
      models.set(modelId, model);
      const normalized = normalizeModelsDevModelId(modelId);
      if (normalized) {
        const list = byNormalizedId.get(normalized) ?? [];
        list.push({ providerId, model });
        byNormalizedId.set(normalized, list);
      }
      const canonical = model.canonical_model_id;
      if (typeof canonical === "string" && canonical.includes("/")) {
        vendors.add(canonical.slice(0, canonical.indexOf("/")));
      }
    }
    const indexed: IndexedProvider = {
      endpoint:
        typeof provider.api === "string" ? endpointKey(provider.api) : null,
      models,
    };
    providers.push(indexed);
    byId.set(providerId, indexed);
  }

  const index = { providers, byId, byNormalizedId, vendors };
  indexCache.set(data, index);
  return index;
}

interface ModelInfoDevIndex {
  byId: Map<string, ModelInfoDevModel>;
  byLowerId: Map<string, ModelInfoDevModel>;
  byNormalizedId: Map<string, ModelInfoDevModel[]>;
}

const modelInfoIndexCache = new WeakMap<
  ModelInfoDevCatalog,
  ModelInfoDevIndex
>();

function isActiveModelInfo(model: ModelInfoDevModel): boolean {
  const status = model.info?.status?.toLowerCase();
  return status !== "deprecated" && status !== "retired";
}

function indexModelInfoDev(catalog: ModelInfoDevCatalog): ModelInfoDevIndex {
  const cached = modelInfoIndexCache.get(catalog);
  if (cached) return cached;

  const byId = new Map<string, ModelInfoDevModel>();
  const byLowerId = new Map<string, ModelInfoDevModel>();
  const byNormalizedId = new Map<string, ModelInfoDevModel[]>();

  for (const model of catalog.models) {
    if (!model || typeof model.id !== "string" || !model.id) continue;
    const existing = byId.get(model.id);
    if (
      !existing ||
      (!isActiveModelInfo(existing) && isActiveModelInfo(model))
    ) {
      byId.set(model.id, model);
    }
    const lower = model.id.toLowerCase();
    const existingLower = byLowerId.get(lower);
    if (
      !existingLower ||
      (!isActiveModelInfo(existingLower) && isActiveModelInfo(model))
    ) {
      byLowerId.set(lower, model);
    }
    const normalized = normalizeModelsDevModelId(model.id);
    if (normalized) {
      const list = byNormalizedId.get(normalized) ?? [];
      list.push(model);
      byNormalizedId.set(normalized, list);
    }
  }

  const index = { byId, byLowerId, byNormalizedId };
  modelInfoIndexCache.set(catalog, index);
  return index;
}

function findInModelInfoDev(
  index: ModelInfoDevIndex,
  modelId: string,
): ModelInfoDevModel | undefined {
  const exact = index.byId.get(modelId);
  if (exact) return exact;
  const lower = index.byLowerId.get(modelId.toLowerCase());
  if (lower) return lower;
  const normalized = normalizeModelsDevModelId(modelId);
  const candidates = index.byNormalizedId.get(normalized);
  if (!candidates?.length) return undefined;
  return candidates.find(isActiveModelInfo) ?? candidates[0];
}

const MODELINFO_STANDARD_MODALITIES = new Set([
  "text",
  "image",
  "audio",
  "video",
  "pdf",
]);

function normalizeModelInfoModalities(value: unknown): string[] | undefined {
  const list = stringList(value);
  if (!list) return undefined;
  const normalized = [
    ...new Set(
      list
        .map((item) => (item === "document" ? "pdf" : item))
        .filter((item) => MODELINFO_STANDARD_MODALITIES.has(item)),
    ),
  ];
  return normalized.length > 0 ? normalized : undefined;
}

function metadataFromModelInfoDev(
  model: ModelInfoDevModel,
  _baseUrl: string,
): KnownModelMetadata {
  let contextWindow =
    positiveInteger(model.limits?.context) ??
    positiveInteger(model.limits?.input);
  return {
    contextWindow,
    maxOutputTokens: positiveInteger(model.limits?.output),
    reasoning:
      typeof model.reasoning?.supported === "boolean"
        ? model.reasoning.supported
        : undefined,
    reasoningEfforts: stringList(model.reasoning?.efforts),
    inputModalities: normalizeModelInfoModalities(model.modalities?.input),
    outputModalities: normalizeModelInfoModalities(model.modalities?.output),
  };
}

/** 正整数（接受数字字符串，表单里的窗口常存成字符串）；其余返回 undefined。 */
export function positiveInteger(value: unknown): number | undefined {
  const parsed =
    typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? Math.trunc(parsed)
    : undefined;
}

/** 去空、小写、去重后的字符串列表；空列表返回 undefined。 */
export function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? [...new Set(list)] : undefined;
}

/**
 * 把 `/models` 返回的可选窗口字段转成统一模型参数。供应商直报值优先于
 * 本地预设和 models.dev；字段缺失时不伪造默认值。
 */
export function metadataFromFetchedModel(
  model:
    | Pick<
        FetchedModel,
        | "contextWindow"
        | "maxOutputTokens"
        | "reasoning"
        | "inputModalities"
        | "reasoningEfforts"
      >
    | undefined,
): KnownModelMetadata | undefined {
  if (!model) return undefined;
  const metadata: KnownModelMetadata = {
    contextWindow: positiveInteger(model.contextWindow),
    maxOutputTokens: positiveInteger(model.maxOutputTokens),
    reasoning:
      typeof model.reasoning === "boolean" ? model.reasoning : undefined,
    inputModalities: stringList(model.inputModalities),
    reasoningEfforts: stringList(model.reasoningEfforts),
  };
  return metadata.contextWindow === undefined &&
    metadata.maxOutputTokens === undefined &&
    metadata.reasoning === undefined &&
    metadata.inputModalities === undefined &&
    metadata.reasoningEfforts === undefined
    ? undefined
    : metadata;
}

function metadataFromModelsDev(
  model: ModelsDevModel,
  withCost: boolean,
): KnownModelMetadata {
  const efforts = stringList(
    (model.reasoning_options ?? [])
      .filter((option) => option?.type === "effort")
      .flatMap((option) => option.values ?? []),
  );
  const cost = model.cost;
  const hasCost =
    withCost &&
    typeof cost?.input === "number" &&
    typeof cost?.output === "number";
  return {
    contextWindow: positiveInteger(model.limit?.context),
    maxOutputTokens: positiveInteger(model.limit?.output),
    reasoning:
      typeof model.reasoning === "boolean" ? model.reasoning : undefined,
    reasoningEfforts: efforts,
    inputModalities: stringList(model.modalities?.input),
    outputModalities: stringList(model.modalities?.output),
    cost: hasCost
      ? {
          input: cost.input as number,
          output: cost.output as number,
          ...(typeof cost.cache_read === "number"
            ? { cacheRead: cost.cache_read }
            : {}),
          ...(typeof cost.cache_write === "number"
            ? { cacheWrite: cost.cache_write }
            : {}),
        }
      : undefined,
  };
}

/** 按地址认出 models.dev 里的那家供应商，再查它名下的这个模型。 */
function findByProvider(
  index: ModelsDevIndex,
  baseUrl: string,
  modelId: string,
): ModelsDevModel | undefined {
  for (const provider of matchEndpoint(
    baseUrl,
    index.providers,
    (p) => p.endpoint,
  )) {
    const model = findModelInMap(provider.models, modelId);
    if (model) return model;
  }
  return undefined;
}

/**
 * 原厂兜底：同名条目指向的原厂条目；指向都落空（没写，或原厂名下没有这一条）
 * 时，才用原厂自己名下的同名条目。指向不止一家原厂时说不清是哪个模型，放弃。
 *
 * 「原厂名下」只是退路：原厂也会托管别家的模型（NVIDIA 名下有
 * `minimaxai/minimax-m2.7`），和指向结果并列就会被当成第二家原厂。
 * 自己指向别家的条目也不算自有：指向的条目缺失时（models.dev 的 deepseek 名下
 * 没有 `deepseek-v4.1-flash-1017`），thinkingmachines 名下指回 deepseek 的 LoRA
 * 微调条目只收文字、窗口 262144，不能冒充原厂资料（#8765）。
 */
function findByVendor(
  index: ModelsDevIndex,
  modelId: string,
): ModelsDevModel | undefined {
  const normalized = normalizeModelsDevModelId(modelId);
  const pointed = new Map<string, ModelsDevModel>();
  const owned = new Map<string, ModelsDevModel>();
  for (const { providerId, model } of index.byNormalizedId.get(normalized) ??
    []) {
    const canonical = model.canonical_model_id;
    if (typeof canonical === "string" && canonical.includes("/")) {
      const vendorId = canonical.slice(0, canonical.indexOf("/"));
      const vendorModel = index.byId
        .get(vendorId)
        ?.models.get(canonical.slice(vendorId.length + 1));
      if (vendorModel) {
        pointed.set(canonical, vendorModel);
        continue;
      }
      if (vendorId !== providerId) continue;
    }
    if (index.vendors.has(providerId)) {
      owned.set(`${providerId}/${model.id ?? normalized}`, model);
    }
  }
  const found = pointed.size > 0 ? pointed : owned;
  return found.size === 1 ? found.values().next().value : undefined;
}

function mergeMissing(
  primary: KnownModelMetadata,
  fallback: KnownModelMetadata,
): KnownModelMetadata {
  const merged: KnownModelMetadata = { ...primary };
  for (const [key, value] of Object.entries(fallback) as [
    keyof KnownModelMetadata,
    KnownModelMetadata[keyof KnownModelMetadata],
  ][]) {
    if (merged[key] === undefined && value !== undefined) {
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

function mergeOpenCodeHistory(
  primary: KnownModelMetadata,
  history: KnownModelMetadata,
): KnownModelMetadata {
  const merged = mergeMissing(primary, history);
  if (primary.reasoningEfforts?.length && history.reasoningEfforts?.length) {
    const order = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    merged.reasoningEfforts = [
      ...new Set([...primary.reasoningEfforts, ...history.reasoningEfforts]),
    ].sort(
      (left, right) =>
        (order.indexOf(left.toLowerCase()) < 0
          ? order.length
          : order.indexOf(left.toLowerCase())) -
        (order.indexOf(right.toLowerCase()) < 0
          ? order.length
          : order.indexOf(right.toLowerCase())),
    );
  }
  return merged;
}

/**
 * 从 OpenRouter 公开目录找唯一匹配。先认完整 ID，再认去掉命名空间后的 ID；
 * 同名模型由多家托管时归一 ID 会冲突，此时放弃自动补全，避免把别家的窗口写进来。
 */
function findOpenRouterModel(
  data: OpenRouterModelsResponse | undefined,
  modelId: string,
): OpenRouterModel | undefined {
  const models = data?.data?.filter(
    (model): model is OpenRouterModel & { id: string } =>
      typeof model?.id === "string" && model.id.trim().length > 0,
  );
  if (!models?.length) return undefined;

  const lower = modelId.trim().toLowerCase();
  const exact = models.filter((model) => model.id.toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;

  // 不带变体后缀的条目才是模型本体的默认路由；`:free`、`:batch`、`:online`
  // 和 `~` 别名不能参与命名空间抹平后的匹配，否则同一模型的多个变体会被误当成
  // 多方冲突，或者反过来把某个变体的窗口当成默认值。
  const canonicalModels = models.filter(
    (model) => !model.id.startsWith("~") && !model.id.includes(":"),
  );
  const normalized = normalizeModelsDevModelId(modelId);
  if (!normalized) return undefined;
  const normalizedMatches = canonicalModels.filter(
    (model) => normalizeModelsDevModelId(model.id) === normalized,
  );
  return normalizedMatches.length === 1 ? normalizedMatches[0] : undefined;
}

function metadataFromOpenRouter(model: OpenRouterModel): KnownModelMetadata {
  // context_length 是总上下文窗口；max_completion_tokens 是输出预算，不能拿来
  // 冒充上下文窗口。其他字段仍优先由 models.dev 提供。
  return {
    contextWindow: positiveInteger(model.context_length),
  };
}

/**
 * 查一个模型的已知参数。逐字段按优先级取值：
 * 1. 供应商 `/models` 直接返回的模型参数（同一地址最可靠的实时值）；
 * 2. 同地址预设或本机 Pi 里已经核实过的那一行（同一个模型各家部署的窗口差很多，
 *    比如 glm-5.2 从 200K 到 1M 都有，预设写的就是这一家的真实值）；
 * 3. 当前选定的目录数据源（models.dev / modelinfo.dev 二选一）；models.dev 先按地址认供应商，
 *    再回落原厂条目，modelinfo.dev 按模型 ID 查厂商条目；
 * 4. 本地精确模型目录；
 * 5. OpenCode 本地历史里已经实际使用过的思考档位；
 * 6. OpenRouter 公开目录，只在前面都没有上下文窗口时补总窗口，不使用其输出上限。
 * 都查不到返回 null。
 */
export function resolveModelMetadata(
  modelId: string,
  options: {
    baseUrl: string;
    presets?: readonly PresetModelSource[];
    modelsDev?: ModelsDevResponse;
    openRouterModels?: OpenRouterModelsResponse;
    /** 供应商的 `/models` 响应中直接报告的参数。 */
    reportedMetadata?: KnownModelMetadata;
    /** 同一地址、同一模型在本机 Pi 配置里已经核对过的参数。 */
    fallbackMetadata?: KnownModelMetadata;
    /** OpenCode 已经实际使用过的思考档位。 */
    historyMetadata?: KnownModelMetadata;
    /** OpenCode 对当前 SDK 格式生成的默认思考档位。 */
    defaultMetadata?: KnownModelMetadata;
    modelInfoDev?: ModelInfoDevCatalog;
  },
): ResolvedModelMetadata | null {
  const id = modelId.trim();
  if (!id) return null;

  let metadata: KnownModelMetadata = {};
  const sources: ModelMetadataSource[] = [];
  const add = (source: ModelMetadataSource, found: KnownModelMetadata) => {
    const before = JSON.stringify(metadata);
    metadata =
      source === "opencode-history"
        ? mergeOpenCodeHistory(metadata, found)
        : mergeMissing(metadata, found);
    if (JSON.stringify(metadata) !== before && !sources.includes(source)) {
      sources.push(source);
    }
  };

  if (options.reportedMetadata) {
    add("provider", options.reportedMetadata);
  }

  for (const preset of matchEndpoint(
    options.baseUrl,
    options.presets ?? [],
    (source) => endpointKey(source.baseUrl),
  )) {
    const presetModel = findModelInMap(preset.models, id);
    if (presetModel) {
      add("preset", presetModel);
      break;
    }
  }

  if (options.fallbackMetadata) {
    add("pi", options.fallbackMetadata);
  }

  if (options.modelsDev) {
    const index = indexModelsDev(options.modelsDev);
    const providerModel = findByProvider(index, options.baseUrl, id);
    if (providerModel) {
      add("models-dev", metadataFromModelsDev(providerModel, true));
    }
    const vendorModel = findByVendor(index, id);
    if (vendorModel) {
      add("models-dev", metadataFromModelsDev(vendorModel, false));
    }
  }

  const builtinModel = findBuiltinModel(id);
  if (builtinModel) {
    add("builtin", builtinModel);
  }

  if (options.historyMetadata) {
    add("opencode-history", options.historyMetadata);
  }

  if (options.defaultMetadata) {
    add("opencode-default", options.defaultMetadata);
  }

  if (options.modelInfoDev) {
    const index = indexModelInfoDev(options.modelInfoDev);
    const model = findInModelInfoDev(index, id);
    if (model) {
      add("modelinfo-dev", metadataFromModelInfoDev(model, options.baseUrl));
    }
  }

  if (options.openRouterModels) {
    const openRouterModel = findOpenRouterModel(options.openRouterModels, id);
    if (openRouterModel) {
      add("openrouter", metadataFromOpenRouter(openRouterModel));
    }
  }

  if (sources.length === 0) return null;
  return { ...metadata, sources };
}
