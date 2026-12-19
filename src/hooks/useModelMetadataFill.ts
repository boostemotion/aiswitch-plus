import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/toast";
import {
  modelInfoDevQueryOptions,
  type ModelInfoDevCatalog,
} from "@/lib/modelInfoDev";
import { modelsDevQueryOptions, type ModelsDevResponse } from "@/lib/modelsDev";
import {
  openRouterModelsQueryOptions,
  type OpenRouterModelsResponse,
} from "@/lib/openRouterModels";
import {
  MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
  pricingSyncConfigQueryOptions,
} from "@/lib/modelsDevAutoSync";
import {
  metadataFromFetchedModel,
  resolveModelMetadata,
  type KnownModelMetadata,
  type ModelMetadataSource,
  type PresetModelSource,
  type ResolvedModelMetadata,
} from "@/lib/modelMetadata";
import type { FetchedModel } from "@/lib/api/model-fetch";
import {
  normalizeModelCatalogSource,
  type ModelCatalogSource,
  type ModelsDevSyncState,
} from "@/types/usage";
import { useLatestRef } from "./useLatestRef";

const FILLED_TOAST_ID = "model-metadata-filled";

/**
 * 表单从拉取列表里选中模型后，调 `fill(modelId, apply)` 补这一行空着的参数。
 *
 * `apply(metadata)` 把参数补进当时仍是这个模型的那一行并提交，返回是否真的改动
 * 了字段。它会被调用最多两次：当场一次（同地址预设 + 已缓存的目录数据），
 * 远程目录数据晚到时再一次，所以调用方先提交「改模型 ID」，`apply` 读最新的
 * 行、确认模型没被用户改掉、只补空字段。有改动时由这里提示用户核对；同一轮里
 * 补了几个模型（批量添加、两次先后到达）只合并成一条提示。从选择弹窗加入的模型
 * 传 `silent`：弹窗里已经显示过这些参数，不再提示。
 *
 * `prefetch` 为真（已经拉过模型列表）时只预取当前选定的数据源（models.dev 或
 * modelinfo.dev 二选一），和价格导入共用同一份查询缓存；离线或下载失败时只用
 * 预设里的值，不打扰用户。
 */
export function useModelMetadataFill({
  baseUrl,
  presets,
  prefetch,
  fetchedModels = [],
}: {
  baseUrl: string;
  presets: () => readonly PresetModelSource[];
  prefetch: boolean;
  fetchedModels?: readonly FetchedModel[];
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const cachedCatalogSource = useCallback(() => {
    const state = queryClient.getQueryData<ModelsDevSyncState>(
      MODELS_DEV_SYNC_CONFIG_QUERY_KEY,
    );
    return state ? normalizeModelCatalogSource(state.config.source) : undefined;
  }, [queryClient]);

  const resolveActiveSource = useCallback(async (): Promise<
    ModelCatalogSource | undefined
  > => {
    const cached = cachedCatalogSource();
    if (cached) return cached;
    try {
      await queryClient.fetchQuery(pricingSyncConfigQueryOptions);
      return cachedCatalogSource();
    } catch {
      // 读取配置失败时只使用预设，不能假定用户选了默认目录。
      return undefined;
    }
  }, [cachedCatalogSource, queryClient]);

  // 只下载当前数据源不订阅：表单不读这份数据，数据到了也不必重渲染。
  useEffect(() => {
    if (!prefetch) return;
    let active = true;
    void queryClient.prefetchQuery(openRouterModelsQueryOptions);
    void resolveActiveSource().then((source) => {
      if (!active || !source || source !== cachedCatalogSource()) return;
      if (source === "modelinfo.dev") {
        void queryClient.prefetchQuery(modelInfoDevQueryOptions);
      } else {
        void queryClient.prefetchQuery(modelsDevQueryOptions);
      }
    });
    return () => {
      active = false;
    };
  }, [cachedCatalogSource, prefetch, queryClient, resolveActiveSource]);

  const baseUrlRef = useLatestRef(baseUrl);
  const presetsRef = useLatestRef(presets);

  const pending = useRef<{
    models: Set<string>;
    sources: Set<ModelMetadataSource>;
    timer?: ReturnType<typeof setTimeout>;
  }>({ models: new Set(), sources: new Set() });
  useEffect(() => () => clearTimeout(pending.current.timer), []);

  const notify = useCallback(
    (modelId: string, sources: readonly ModelMetadataSource[]) => {
      const batch = pending.current;
      batch.models.add(modelId);
      for (const source of sources) batch.sources.add(source);
      clearTimeout(batch.timer);
      batch.timer = setTimeout(() => {
        const models = [...batch.models];
        const fromProvider = batch.sources.has("provider");
        const fromPreset = batch.sources.has("preset");
        const fromPi = batch.sources.has("pi");
        const fromOpenCodeHistory = batch.sources.has("opencode-history");
        const fromOpenCodeDefault = batch.sources.has("opencode-default");
        const fromBuiltin = batch.sources.has("builtin");
        const fromModelsDev = batch.sources.has("models-dev");
        const fromModelInfoDev = batch.sources.has("modelinfo-dev");
        const fromOpenRouter = batch.sources.has("openrouter");
        batch.models.clear();
        batch.sources.clear();
        const hasExtraSource =
          fromProvider ||
          fromPi ||
          fromOpenCodeHistory ||
          fromOpenCodeDefault ||
          fromBuiltin ||
          fromOpenRouter;
        const hasBothRemoteCatalogs = fromModelInfoDev && fromModelsDev;
        const remoteSource = fromModelInfoDev
          ? "modelinfo.dev"
          : fromModelsDev
            ? "models.dev"
            : null;
        let source: string;
        if (!hasExtraSource && !hasBothRemoteCatalogs) {
          source =
            fromPreset && remoteSource
              ? t("providerForm.modelMetadataSourceBoth", {
                  source: remoteSource,
                  defaultValue: `预设和 ${remoteSource}`,
                })
              : fromPreset
                ? t("providerForm.modelMetadataSourcePreset", {
                    defaultValue: "预设",
                  })
                : (remoteSource ?? "models.dev");
        } else {
          const sourceLabels = [
            ...(fromProvider
              ? [
                  t("providerForm.modelMetadataSourceProvider", {
                    defaultValue: "供应商模型列表",
                  }),
                ]
              : []),
            ...(fromPreset
              ? [
                  t("providerForm.modelMetadataSourcePreset", {
                    defaultValue: "预设",
                  }),
                ]
              : []),
            ...(fromPi ? ["Pi"] : []),
            ...(fromOpenCodeHistory ? ["OpenCode 历史"] : []),
            ...(fromOpenCodeDefault ? ["OpenCode"] : []),
            ...(fromBuiltin
              ? [
                  t("providerForm.modelMetadataSourceBuiltin", {
                    defaultValue: "内置模型目录",
                  }),
                ]
              : []),
            ...(fromModelInfoDev ? ["modelinfo.dev"] : []),
            ...(fromModelsDev ? ["models.dev"] : []),
            ...(fromOpenRouter ? ["OpenRouter"] : []),
          ];
          source = sourceLabels.join(" / ");
        }
        toast.info(
          models.length === 1
            ? t("providerForm.modelMetadataFilled", {
                model: models[0],
                source,
                defaultValue:
                  "已补全 {{model}} 的上下文等参数（来源：{{source}}），请核对",
              })
            : t("providerForm.modelMetadataFilledMany", {
                count: models.length,
                source,
                defaultValue:
                  "已补全 {{count}} 个模型的上下文等参数（来源：{{source}}），请核对",
              }),
          { id: FILLED_TOAST_ID },
        );
      }, 50);
    },
    [t],
  );

  return useCallback(
    (
      modelId: string,
      apply: (metadata: ResolvedModelMetadata) => boolean,
      options?: {
        /** 这一行实际请求的地址（模型级覆盖时传入），默认用表单的地址。 */
        baseUrl?: string;
        silent?: boolean;
        /** 供应商 `/models` 直接返回的窗口和输出上限。 */
        reportedMetadata?: KnownModelMetadata;
        /** 同一地址、同一模型在本机 Pi 配置里已经核对过的参数。 */
        fallbackMetadata?: KnownModelMetadata;
        /** OpenCode 已经实际使用过的思考档位。 */
        historyMetadata?: KnownModelMetadata;
        /** OpenCode 对当前 SDK 格式生成的默认思考档位。 */
        defaultMetadata?: KnownModelMetadata;
      },
    ): void => {
      const fetchedMetadata = metadataFromFetchedModel(
        fetchedModels.find((model) => model.id === modelId),
      );
      const reportedMetadata = options?.reportedMetadata
        ? { ...fetchedMetadata, ...options.reportedMetadata }
        : fetchedMetadata;
      const resolve = (catalog?: {
        modelsDev?: ModelsDevResponse;
        modelInfoDev?: ModelInfoDevCatalog;
        openRouterModels?: OpenRouterModelsResponse;
      }) =>
        resolveModelMetadata(modelId, {
          baseUrl: options?.baseUrl || baseUrlRef.current,
          presets: presetsRef.current(),
          modelsDev: catalog?.modelsDev,
          modelInfoDev: catalog?.modelInfoDev,
          openRouterModels: catalog?.openRouterModels,
          reportedMetadata,
          fallbackMetadata: options?.fallbackMetadata,
          historyMetadata: options?.historyMetadata,
          defaultMetadata: options?.defaultMetadata,
        });
      const run = (metadata: ResolvedModelMetadata | null) => {
        if (metadata && apply(metadata) && !options?.silent) {
          notify(modelId, metadata.sources);
        }
      };

      const cachedSource = cachedCatalogSource();
      let modelsDev =
        cachedSource === "models.dev"
          ? queryClient.getQueryData(modelsDevQueryOptions.queryKey)
          : undefined;
      let modelInfoDev =
        cachedSource === "modelinfo.dev"
          ? queryClient.getQueryData(modelInfoDevQueryOptions.queryKey)
          : undefined;
      let openRouterModels = queryClient.getQueryData(
        openRouterModelsQueryOptions.queryKey,
      );

      const applyCurrent = () =>
        run(
          resolve({
            modelsDev,
            modelInfoDev,
            openRouterModels,
          }),
        );
      applyCurrent();

      const fetchOpenRouterIfNeeded = () => {
        if (openRouterModels !== undefined) return;
        if (resolve({ modelsDev, modelInfoDev })?.contextWindow) return;
        void queryClient
          .fetchQuery(openRouterModelsQueryOptions)
          .then((data) => {
            openRouterModels = data;
            applyCurrent();
          })
          .catch(() => {
            // 离线或 OpenRouter 不可用：保留其他目录与预设补过的值。
          });
      };

      if (modelsDev || modelInfoDev) {
        fetchOpenRouterIfNeeded();
        return;
      }

      void resolveActiveSource()
        .then(async (source) => {
          if (!source || source !== cachedCatalogSource()) return;
          if (source === "modelinfo.dev") {
            modelInfoDev = await queryClient.fetchQuery(
              modelInfoDevQueryOptions,
            );
          } else {
            modelsDev = await queryClient.fetchQuery(modelsDevQueryOptions);
          }
          // 下载期间用户可能已切到另一家目录。旧数据可以缓存，不能填入表单。
          if (source === cachedCatalogSource()) {
            applyCurrent();
            fetchOpenRouterIfNeeded();
          }
        })
        .catch(() => {
          fetchOpenRouterIfNeeded();
        });
    },
    [
      baseUrlRef,
      cachedCatalogSource,
      fetchedModels,
      notify,
      presetsRef,
      queryClient,
      resolveActiveSource,
    ],
  );
}
