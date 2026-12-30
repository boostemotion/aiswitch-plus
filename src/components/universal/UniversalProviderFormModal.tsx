import { useState, useLayoutEffect, useCallback, useMemo } from "react";
import { useDarkMode } from "@/hooks/useDarkMode";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ProviderIcon } from "@/components/ProviderIcon";
import JsonEditor from "@/components/JsonEditor";
import type { UniversalProvider, UniversalProviderModels } from "@/types";
import {
  universalProviderPresets,
  createUniversalProviderFromPreset,
  type UniversalProviderPreset,
} from "@/config/universalProviderPresets";
import { deepClone } from "@/utils/deepClone";

interface UniversalProviderFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (provider: UniversalProvider) => void;
  onSaveAndSync?: (provider: UniversalProvider) => void;
  editingProvider?: UniversalProvider | null;
  initialProvider?: UniversalProvider | null;
  initialPreset?: UniversalProviderPreset | null;
}

export function UniversalProviderFormModal({
  isOpen,
  onClose,
  onSave,
  onSaveAndSync,
  editingProvider,
  initialProvider,
  initialPreset,
}: UniversalProviderFormModalProps) {
  const isDarkMode = useDarkMode();
  const { t } = useTranslation();
  const isEditMode = !!editingProvider;

  // 表单状态
  const [selectedPreset, setSelectedPreset] =
    useState<UniversalProviderPreset | null>(null);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [icon, setIcon] = useState<string | undefined>(undefined);
  const [iconColor, setIconColor] = useState<string | undefined>(undefined);

  // 应用启用状态
  const [claudeEnabled, setClaudeEnabled] = useState(true);
  const [codexEnabled, setCodexEnabled] = useState(true);
  const [geminiEnabled, setGeminiEnabled] = useState(true);
  const [piEnabled, setPiEnabled] = useState(false);
  const [opencodeEnabled, setOpencodeEnabled] = useState(false);
  const [hermesEnabled, setHermesEnabled] = useState(false);

  // 模型配置
  const [models, setModels] = useState<UniversalProviderModels>({});

  // 保存并同步确认弹窗
  const [syncConfirmOpen, setSyncConfirmOpen] = useState(false);
  const [pendingProvider, setPendingProvider] =
    useState<UniversalProvider | null>(null);

  // Populate before paint so opening the panel never shows empty/stale fields.
  useLayoutEffect(() => {
    setShowApiKey(false);
    setSyncConfirmOpen(false);
    setPendingProvider(null);
    const provided = editingProvider || initialProvider;
    if (provided) {
      // 编辑模式：加载现有数据
      setName(provided.name);
      setBaseUrl(provided.baseUrl);
      setApiKey(provided.apiKey);
      setWebsiteUrl(provided.websiteUrl || "");
      setNotes(provided.notes || "");
      setIcon(provided.icon);
      setIconColor(provided.iconColor);
      setClaudeEnabled(Boolean(provided.apps.claude));
      setCodexEnabled(Boolean(provided.apps.codex));
      setGeminiEnabled(Boolean(provided.apps.gemini));
      setPiEnabled(Boolean(provided.apps.pi));
      setOpencodeEnabled(Boolean(provided.apps.opencode));
      setHermesEnabled(Boolean(provided.apps.hermes));
      setModels(provided.models || {});

      // 尝试匹配预设
      const preset = universalProviderPresets.find(
        (p) => p.providerType === provided.providerType,
      );
      setSelectedPreset(preset || null);
    } else {
      // 新建模式：使用传入的预设或默认选择第一个预设
      const defaultPreset = initialPreset || universalProviderPresets[0];
      setSelectedPreset(defaultPreset);
      setName(defaultPreset.name);
      setBaseUrl("");
      setApiKey("");
      setWebsiteUrl(defaultPreset.websiteUrl || "");
      setNotes("");
      setIcon(defaultPreset.icon);
      setIconColor(defaultPreset.iconColor);
      setClaudeEnabled(defaultPreset.defaultApps.claude);
      setCodexEnabled(defaultPreset.defaultApps.codex);
      setGeminiEnabled(defaultPreset.defaultApps.gemini);
      setPiEnabled(defaultPreset.defaultApps.pi);
      setOpencodeEnabled(defaultPreset.defaultApps.opencode);
      setHermesEnabled(defaultPreset.defaultApps.hermes);
      setModels(deepClone(defaultPreset.defaultModels));
    }
  }, [editingProvider, initialProvider, initialPreset, isOpen]);

  // 选择预设
  const handlePresetSelect = useCallback(
    (preset: UniversalProviderPreset) => {
      setSelectedPreset(preset);
      if (!isEditMode) {
        // When copying from an existing provider, keep its identity even if the
        // user switches the protocol preset; only fresh providers take the preset
        // name and icon.
        if (!initialProvider) {
          setName(preset.name);
          setIcon(preset.icon);
          setIconColor(preset.iconColor);
        }
        setClaudeEnabled(preset.defaultApps.claude);
        setCodexEnabled(preset.defaultApps.codex);
        setGeminiEnabled(preset.defaultApps.gemini);
        setPiEnabled(preset.defaultApps.pi);
        setOpencodeEnabled(preset.defaultApps.opencode);
        setHermesEnabled(preset.defaultApps.hermes);
        setModels(deepClone(preset.defaultModels));
      }
    },
    [isEditMode, initialProvider],
  );

  // 更新模型配置
  const updateModel = useCallback(
    (
      app: "claude" | "codex" | "gemini" | "pi" | "opencode" | "hermes",
      field: string,
      value: string,
    ) => {
      setModels((prev) => ({
        ...prev,
        [app]: {
          ...(prev[app] || {}),
          [field]: value,
        },
      }));
    },
    [],
  );

  // 各档留空时的实际取值（占位与预览共用），与后端 to_claude_provider 一致：
  // 跟主模型走，主模型也没填才用本档默认
  const claudeMain = models.claude?.model?.trim();
  const haikuFallback = claudeMain || "claude-haiku-5-5";
  const sonnetFallback = claudeMain || "claude-sonnet-5-5";
  const opusFallback = claudeMain || "claude-opus-5-5";

  // 计算 Claude 配置 JSON 预览
  const claudeConfigJson = useMemo(() => {
    if (!claudeEnabled) return null;
    const model = claudeMain || "claude-sonnet-5-5";
    const haiku = models.claude?.haikuModel?.trim() || haikuFallback;
    const sonnet = models.claude?.sonnetModel?.trim() || sonnetFallback;
    const opus = models.claude?.opusModel?.trim() || opusFallback;
    return {
      env: {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: haiku,
        ANTHROPIC_DEFAULT_SONNET_MODEL: sonnet,
        ANTHROPIC_DEFAULT_OPUS_MODEL: opus,
      },
    };
  }, [
    claudeEnabled,
    baseUrl,
    apiKey,
    models.claude,
    claudeMain,
    haikuFallback,
    sonnetFallback,
    opusFallback,
  ]);

  // 计算 Codex 配置 JSON 预览
  const codexConfigJson = useMemo(() => {
    if (!codexEnabled) return null;
    const model = models.codex?.model?.trim() || "gpt-6.2-sol";
    const reasoningEffort = models.codex?.reasoningEffort?.trim() || "high";
    // 与后端 to_codex_provider 一致：只有纯域名才补 /v1，带自定义路径的原样保留
    const trimmedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const originOnly = !trimmedBaseUrl.replace(/^.*?:\/\//, "").includes("/");
    const codexBaseUrl =
      originOnly && !trimmedBaseUrl.endsWith("/v1")
        ? `${trimmedBaseUrl}/v1`
        : trimmedBaseUrl;
    const configToml = `model_provider = "custom"
model = "${model}"
model_reasoning_effort = "${reasoningEffort}"

[model_providers.custom]
name = "NewAPI"
base_url = "${codexBaseUrl}"
wire_api = "responses"
requires_openai_auth = true`;
    return {
      auth: {
        OPENAI_API_KEY: apiKey,
      },
      config: configToml,
    };
  }, [codexEnabled, baseUrl, apiKey, models.codex]);

  // 计算 Gemini 配置 JSON 预览
  const geminiConfigJson = useMemo(() => {
    if (!geminiEnabled) return null;
    const model = models.gemini?.model?.trim() || "gemini-4-hydrogen";
    return {
      env: {
        GOOGLE_GEMINI_BASE_URL: baseUrl,
        GEMINI_API_KEY: apiKey,
        GEMINI_MODEL: model,
      },
    };
  }, [geminiEnabled, baseUrl, apiKey, models.gemini]);

  // 计算 Pi 配置 JSON 预览
  const piConfigJson = useMemo(() => {
    if (!piEnabled) return null;
    const model = models.pi?.model || "gpt-5.6-sol";
    return {
      name,
      baseUrl,
      apiKey,
      api: models.pi?.api || "openai-completions",
      models: [{ id: model, name: model, input: ["text", "image"] }],
    };
  }, [piEnabled, name, baseUrl, apiKey, models.pi]);
  // 计算 OpenCode 配置 JSON 预览
  const opencodeConfigJson = useMemo(() => {
    if (!opencodeEnabled) return null;
    const model = models.opencode?.model || "gpt-5.6-sol";
    const api = models.opencode?.api || "openai-completions";
    const npm =
      api === "anthropic-messages"
        ? "@ai-sdk/anthropic"
        : api === "openai-responses"
          ? "@ai-sdk/openai"
          : "@ai-sdk/openai-compatible";
    return {
      npm,
      name,
      options: { baseURL: baseUrl, apiKey },
      models: { [model]: { name: model } },
    };
  }, [opencodeEnabled, name, baseUrl, apiKey, models.opencode]);

  // 计算 Hermes 配置 JSON 预览
  const hermesConfigJson = useMemo(() => {
    if (!hermesEnabled) return null;
    const model = models.hermes?.model || "gpt-5.6-sol";
    return {
      name,
      base_url: baseUrl,
      api_key: apiKey,
      api_mode: models.hermes?.apiMode || "chat_completions",
      models: [{ id: model, name: model, supports_vision: true }],
    };
  }, [hermesEnabled, name, baseUrl, apiKey, models.hermes]);

  const hasSelectedApp =
    claudeEnabled ||
    codexEnabled ||
    geminiEnabled ||
    piEnabled ||
    opencodeEnabled ||
    hermesEnabled;

  // 提交表单
  const handleSubmit = useCallback(() => {
    if (!name.trim() || !baseUrl.trim() || !apiKey.trim() || !hasSelectedApp) {
      return;
    }

    const provider: UniversalProvider = editingProvider
      ? {
          ...editingProvider,
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          websiteUrl: websiteUrl.trim() || undefined,
          notes: notes.trim() || undefined,
          icon,
          iconColor,
          apps: {
            claude: claudeEnabled,
            codex: codexEnabled,
            gemini: geminiEnabled,
            pi: piEnabled,
            opencode: opencodeEnabled,
            hermes: hermesEnabled,
          },
          models,
        }
      : createUniversalProviderFromPreset(
          selectedPreset || universalProviderPresets[0],
          crypto.randomUUID(),
          baseUrl.trim(),
          apiKey.trim(),
          name.trim(),
        );

    // 如果是新建，更新应用启用状态和模型，并保留来源的 name/icon
    if (!editingProvider) {
      provider.name = name.trim();
      provider.icon = icon;
      provider.iconColor = iconColor;
      provider.apps = {
        claude: claudeEnabled,
        codex: codexEnabled,
        gemini: geminiEnabled,
        pi: piEnabled,
        opencode: opencodeEnabled,
        hermes: hermesEnabled,
      };
      provider.models = models;
      provider.websiteUrl = websiteUrl.trim() || undefined;
      provider.notes = notes.trim() || undefined;
    }

    onSave(provider);
    onClose();
  }, [
    editingProvider,
    name,
    baseUrl,
    apiKey,
    websiteUrl,
    notes,
    claudeEnabled,
    codexEnabled,
    geminiEnabled,
    piEnabled,
    opencodeEnabled,
    hermesEnabled,
    models,
    selectedPreset,
    hasSelectedApp,
    onSave,
    onClose,
  ]);

  // 构建 provider 对象的辅助函数
  const buildProvider = useCallback((): UniversalProvider | null => {
    if (!name.trim() || !baseUrl.trim() || !apiKey.trim() || !hasSelectedApp) {
      return null;
    }

    const provider: UniversalProvider = editingProvider
      ? {
          ...editingProvider,
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          websiteUrl: websiteUrl.trim() || undefined,
          notes: notes.trim() || undefined,
          icon,
          iconColor,
          apps: {
            claude: claudeEnabled,
            codex: codexEnabled,
            gemini: geminiEnabled,
            pi: piEnabled,
            opencode: opencodeEnabled,
            hermes: hermesEnabled,
          },
          models,
        }
      : createUniversalProviderFromPreset(
          selectedPreset || universalProviderPresets[0],
          crypto.randomUUID(),
          baseUrl.trim(),
          apiKey.trim(),
          name.trim(),
        );

    // 如果是新建，更新应用启用状态和模型，并保留来源的 name/icon
    if (!editingProvider) {
      provider.name = name.trim();
      provider.icon = icon;
      provider.iconColor = iconColor;
      provider.apps = {
        claude: claudeEnabled,
        codex: codexEnabled,
        gemini: geminiEnabled,
        pi: piEnabled,
        opencode: opencodeEnabled,
        hermes: hermesEnabled,
      };
      provider.models = models;
      provider.websiteUrl = websiteUrl.trim() || undefined;
      provider.notes = notes.trim() || undefined;
    }

    return provider;
  }, [
    editingProvider,
    name,
    baseUrl,
    apiKey,
    websiteUrl,
    notes,
    claudeEnabled,
    codexEnabled,
    geminiEnabled,
    piEnabled,
    opencodeEnabled,
    hermesEnabled,
    models,
    selectedPreset,
    hasSelectedApp,
  ]);

  // 打开保存并同步确认弹窗
  const handleSaveAndSyncClick = useCallback(() => {
    const provider = buildProvider();
    if (!provider || !onSaveAndSync) return;

    setPendingProvider(provider);
    setSyncConfirmOpen(true);
  }, [buildProvider, onSaveAndSync]);

  // 确认保存并同步
  const confirmSaveAndSync = useCallback(() => {
    if (!pendingProvider || !onSaveAndSync) return;

    onSaveAndSync(pendingProvider);
    setSyncConfirmOpen(false);
    setPendingProvider(null);
    onClose();
  }, [pendingProvider, onSaveAndSync, onClose]);

  const footer = (
    <>
      <Button variant="outline" onClick={onClose}>
        {t("common.cancel", { defaultValue: "取消" })}
      </Button>
      {isEditMode && onSaveAndSync ? (
        <Button
          onClick={handleSaveAndSyncClick}
          disabled={
            !name.trim() || !baseUrl.trim() || !apiKey.trim() || !hasSelectedApp
          }
        >
          <RefreshCw className="mr-1.5 h-4 w-4" />
          {t("universalProvider.saveAndSync", { defaultValue: "保存并同步" })}
        </Button>
      ) : (
        <Button
          onClick={handleSubmit}
          disabled={
            !name.trim() || !baseUrl.trim() || !apiKey.trim() || !hasSelectedApp
          }
        >
          {t("common.add", { defaultValue: "添加" })}
        </Button>
      )}
    </>
  );

  return (
    <FullScreenPanel
      isOpen={isOpen}
      trackUnsavedChanges
      title={
        isEditMode
          ? t("universalProvider.edit", { defaultValue: "编辑统一供应商" })
          : t("universalProvider.add", { defaultValue: "添加统一供应商" })
      }
      onClose={onClose}
      footer={footer}
    >
      <div className="space-y-6">
        {/* 预设选择（仅新建模式） */}
        {!isEditMode && (
          <div className="space-y-3">
            <Label>
              {t("universalProvider.selectPreset", {
                defaultValue: "选择预设类型",
              })}
            </Label>
            <div className="flex flex-wrap gap-2">
              {universalProviderPresets.map((preset) => (
                <button
                  key={preset.providerType}
                  type="button"
                  onClick={() => handlePresetSelect(preset)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                    selectedPreset?.providerType === preset.providerType
                      ? "bg-surface text-fg-1 shadow-v7-sm ring-1 ring-border-strong"
                      : "bg-subtle text-fg-2 hover:bg-subtle"
                  }`}
                >
                  <ProviderIcon
                    icon={preset.icon}
                    name={preset.name}
                    size={16}
                  />
                  {preset.name}
                </button>
              ))}
            </div>
            {selectedPreset?.description && (
              <p className="text-xs text-fg-2">{selectedPreset.description}</p>
            )}
          </div>
        )}

        {/* 基本信息 */}
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">
              {t("universalProvider.name", { defaultValue: "名称" })}
            </Label>
            <Input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("universalProvider.namePlaceholder", {
                defaultValue: "例如：我的 NewAPI",
              })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="baseUrl">
              {t("universalProvider.baseUrl", { defaultValue: "API 地址" })}
            </Label>
            <Input
              id="baseUrl"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="apiKey">
              {t("universalProvider.apiKey", { defaultValue: "API Key" })}
            </Label>
            <div className="relative">
              <Input
                id="apiKey"
                type={showApiKey ? "text" : "password"}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
                className="pr-10"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="absolute right-0 top-0 h-full px-3"
                onClick={() => setShowApiKey(!showApiKey)}
              >
                {showApiKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="websiteUrl">
              {t("universalProvider.websiteUrl", { defaultValue: "官网地址" })}
            </Label>
            <Input
              id="websiteUrl"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              placeholder={t("universalProvider.websiteUrlPlaceholder", {
                defaultValue: "https://example.com（可选，用于在列表中显示）",
              })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="notes">
              {t("universalProvider.notes", { defaultValue: "备注" })}
            </Label>
            <Input
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("universalProvider.notesPlaceholder", {
                defaultValue: "可选：添加备注信息",
              })}
            />
          </div>
        </div>

        {/* 应用启用 */}
        <div className="space-y-3">
          <Label>
            {t("universalProvider.enabledApps", { defaultValue: "启用的应用" })}
          </Label>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="claude" name="Claude" size={20} />
                <span className="font-medium">Claude Code</span>
              </div>
              <Switch
                checked={claudeEnabled}
                onCheckedChange={setClaudeEnabled}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="openai" name="Codex" size={20} />
                <span className="font-medium">OpenAI Codex</span>
              </div>
              <Switch
                checked={codexEnabled}
                onCheckedChange={setCodexEnabled}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="gemini" name="Gemini" size={20} />
                <span className="font-medium">Gemini CLI</span>
              </div>
              <Switch
                checked={geminiEnabled}
                onCheckedChange={setGeminiEnabled}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="pi" name="Pi" size={20} />
                <span className="font-medium">Pi</span>
              </div>
              <Switch checked={piEnabled} onCheckedChange={setPiEnabled} />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="opencode" name="OpenCode" size={20} />
                <span className="font-medium">OpenCode</span>
              </div>
              <Switch
                checked={opencodeEnabled}
                onCheckedChange={setOpencodeEnabled}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <ProviderIcon icon="hermes" name="Hermes" size={20} />
                <span className="font-medium">Hermes Agent</span>
              </div>
              <Switch
                checked={hermesEnabled}
                onCheckedChange={setHermesEnabled}
              />
            </div>
          </div>
          {!hasSelectedApp && (
            <p className="text-xs text-warning-text">
              {t("universalProvider.noAppsEnabled", {
                defaultValue: "未启用任何应用",
              })}
            </p>
          )}
        </div>

        {/* 模型配置 */}
        <div className="space-y-4">
          <Label>
            {t("universalProvider.modelConfig", { defaultValue: "模型配置" })}
          </Label>

          {/* Claude 模型 */}
          {claudeEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="claude" name="Claude" size={16} />
                Claude
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("universalProvider.model", { defaultValue: "主模型" })}
                  </Label>
                  <Input
                    value={models.claude?.model || ""}
                    onChange={(e) =>
                      updateModel("claude", "model", e.target.value)
                    }
                    placeholder="claude-sonnet-5-5"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Haiku</Label>
                  <Input
                    value={models.claude?.haikuModel || ""}
                    onChange={(e) =>
                      updateModel("claude", "haikuModel", e.target.value)
                    }
                    placeholder={haikuFallback}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Sonnet</Label>
                  <Input
                    value={models.claude?.sonnetModel || ""}
                    onChange={(e) =>
                      updateModel("claude", "sonnetModel", e.target.value)
                    }
                    placeholder={sonnetFallback}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Opus</Label>
                  <Input
                    value={models.claude?.opusModel || ""}
                    onChange={(e) =>
                      updateModel("claude", "opusModel", e.target.value)
                    }
                    placeholder={opusFallback}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Codex 模型 */}
          {codexEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="openai" name="Codex" size={16} />
                Codex
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("universalProvider.model", { defaultValue: "模型" })}
                  </Label>
                  <Input
                    value={models.codex?.model || ""}
                    onChange={(e) =>
                      updateModel("codex", "model", e.target.value)
                    }
                    placeholder="gpt-6.2-sol"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Reasoning Effort</Label>
                  <Input
                    value={models.codex?.reasoningEffort || ""}
                    onChange={(e) =>
                      updateModel("codex", "reasoningEffort", e.target.value)
                    }
                    placeholder="high"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Gemini 模型 */}
          {geminiEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="gemini" name="Gemini" size={16} />
                Gemini
              </div>
              <div className="space-y-1">
                <Label className="text-xs">
                  {t("universalProvider.model", { defaultValue: "模型" })}
                </Label>
                <Input
                  value={models.gemini?.model || ""}
                  onChange={(e) =>
                    updateModel("gemini", "model", e.target.value)
                  }
                  placeholder="gemini-4-hydrogen"
                />
              </div>
            </div>
          )}

          {/* Pi 模型 */}
          {piEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="pi" name="Pi" size={16} />
                Pi
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("universalProvider.model", { defaultValue: "模型" })}
                  </Label>
                  <Input
                    value={models.pi?.model || ""}
                    onChange={(e) => updateModel("pi", "model", e.target.value)}
                    placeholder="gpt-5.6-sol"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">API</Label>
                  <Input
                    value={models.pi?.api || ""}
                    onChange={(e) => updateModel("pi", "api", e.target.value)}
                    placeholder="openai-completions"
                  />
                </div>
              </div>
            </div>
          )}

          {/* OpenCode 模型 */}
          {opencodeEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="opencode" name="OpenCode" size={16} />
                OpenCode
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("universalProvider.model", { defaultValue: "模型" })}
                  </Label>
                  <Input
                    value={models.opencode?.model || ""}
                    onChange={(e) =>
                      updateModel("opencode", "model", e.target.value)
                    }
                    placeholder="gpt-5.6-sol"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">API</Label>
                  <Input
                    value={models.opencode?.api || ""}
                    onChange={(e) =>
                      updateModel("opencode", "api", e.target.value)
                    }
                    placeholder="openai-completions"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Hermes 模型 */}
          {hermesEnabled && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center gap-2 font-medium">
                <ProviderIcon icon="hermes" name="Hermes" size={16} />
                Hermes Agent
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {t("universalProvider.model", { defaultValue: "模型" })}
                  </Label>
                  <Input
                    value={models.hermes?.model || ""}
                    onChange={(e) =>
                      updateModel("hermes", "model", e.target.value)
                    }
                    placeholder="gpt-5.6-sol"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">API Mode</Label>
                  <Input
                    value={models.hermes?.apiMode || ""}
                    onChange={(e) =>
                      updateModel("hermes", "apiMode", e.target.value)
                    }
                    placeholder="chat_completions"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 配置 JSON 预览 */}
        {(isEditMode || initialProvider) &&
          (claudeEnabled ||
            codexEnabled ||
            geminiEnabled ||
            piEnabled ||
            opencodeEnabled ||
            hermesEnabled) && (
            <div className="space-y-4">
              <Label>
                {t("universalProvider.configJsonPreview", {
                  defaultValue: "配置 JSON 预览",
                })}
              </Label>
              <p className="text-xs text-fg-2">
                {t("universalProvider.configJsonPreviewHint", {
                  defaultValue:
                    "以下是将要同步到各应用的配置内容（仅覆盖显示的字段，保留其他自定义配置）",
                })}
              </p>

              {/* Claude JSON */}
              {claudeConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="claude" name="Claude" size={16} />
                    Claude
                  </div>
                  <JsonEditor
                    value={JSON.stringify(claudeConfigJson, null, 2)}
                    onChange={() => {}}
                    height={180}
                    darkMode={isDarkMode}
                  />
                </div>
              )}

              {/* Codex JSON */}
              {codexConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="openai" name="Codex" size={16} />
                    Codex
                  </div>
                  <JsonEditor
                    value={JSON.stringify(codexConfigJson, null, 2)}
                    onChange={() => {}}
                    height={280}
                    darkMode={isDarkMode}
                  />
                </div>
              )}

              {/* Gemini JSON */}
              {geminiConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="gemini" name="Gemini" size={16} />
                    Gemini
                  </div>
                  <JsonEditor
                    value={JSON.stringify(geminiConfigJson, null, 2)}
                    onChange={() => {}}
                    height={140}
                    darkMode={isDarkMode}
                  />
                </div>
              )}

              {piConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="pi" name="Pi" size={16} />
                    Pi
                  </div>
                  <JsonEditor
                    value={JSON.stringify(piConfigJson, null, 2)}
                    onChange={() => {}}
                    height={180}
                    darkMode={isDarkMode}
                  />
                </div>
              )}

              {opencodeConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="opencode" name="OpenCode" size={16} />
                    OpenCode
                  </div>
                  <JsonEditor
                    value={JSON.stringify(opencodeConfigJson, null, 2)}
                    onChange={() => {}}
                    height={180}
                    darkMode={isDarkMode}
                  />
                </div>
              )}

              {hermesConfigJson && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <ProviderIcon icon="hermes" name="Hermes" size={16} />
                    Hermes Agent
                  </div>
                  <JsonEditor
                    value={JSON.stringify(hermesConfigJson, null, 2)}
                    onChange={() => {}}
                    height={180}
                    darkMode={isDarkMode}
                  />
                </div>
              )}
            </div>
          )}
      </div>

      {/* 保存并同步确认弹窗 */}
      <ConfirmDialog
        isOpen={syncConfirmOpen}
        title={t("universalProvider.syncConfirmTitle", {
          defaultValue: "同步统一供应商",
        })}
        message={t("universalProvider.syncConfirmDescription", {
          defaultValue: `同步 "${name}" 将会更新所选应用中关联的供应商配置。确定要继续吗？`,
          name: name,
        })}
        confirmText={t("universalProvider.saveAndSync", {
          defaultValue: "保存并同步",
        })}
        onConfirm={confirmSaveAndSync}
        onCancel={() => {
          setSyncConfirmOpen(false);
          setPendingProvider(null);
        }}
      />
    </FullScreenPanel>
  );
}
