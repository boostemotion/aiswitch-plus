# opendesign（OpenCode）Kimi K3.2 Flash 用不了 & 模型列表缺失 —— 只读排查报告

（全程只读：未发送任何推理请求，未回显 API Key，未修改文件）

## 结论先行

1. **`insufficient_balance` 的直接原因：用户用的是 OpenDesign「国内站」（`api.opendesign.cn` / `go.opendesign.cn`）的 Key，而 `kimi-k3.2-flash` 不在国内站 Go 套餐的 Coding Plan 里，工作空间又从未充值过 API 钱包**，请求落到「API 钱包」扣费，于是返回 `needs its first API wallet recharge`，并给出国内站充值链接。这是**账户/套餐归属问题，不是 AIswitch 配置错**。
2. **用户看到的“Go 计划支持 Kimi K3.2 Flash + Eco”是海外国际站（`open-design.ai`）的套餐页**。国内站与国际站的账号、Key、余额完全隔离（文档明示、实测同一 Key 在国内站 200 / 国际站 401）。
3. **“Kimi K3.2 Flash Eco”在国内站根本不存在**：国内站官方 24 款文本模型清单、`/models`（35 个 ID）里都没有它；只有国际站模型目录有 `kimi-k3.2-flash-eco`（页 slug `kimi-k3-2-flash-eco`）。所以 AIswitch 拉不到它是**供应商 `/models` 未返回**，不是 AIswitch 过滤。
4. **`kimi-k3.2-flash` 在国内站 `/models` 里其实有返回**（实测 200，ID=`kimi-k3.2-flash`），AIswitch 的拉取链不会过滤它。用户没看到，可能原因见第 5 节（多为预设 baseURL 仍指向国际站导致 401 / 搜索框只认原始 ID 等），AIswitch 确有可改进点，但主因是账户与站点。
5. AIswitch 侧有一个真实预设问题：OpenDesign 预设写死国际站 `https://amr-link.open-design.ai/v1` 且只列 3 个模型（不含 Kimi），国内站用户需要换 `https://api.opendesign.cn/v1` + 国内站 Key，预设里没有地区选项与 Kimi 模型。

## 1. 本机配置与 DB（密钥已脱敏）

- `C:\Users\b1497\.config\opencode\opencode.json` 的 `providers.opendesign`（OpenCode v2 区块，`provider` 里只有 command/sub）：
  - `package: "@ai-sdk/openai-compatible"`，`settings.baseURL: "https://api.opendesign.cn/v1"`（国内站），`apiKey: <redacted>`，`compatibility: {supportsPromptCacheKey: true}`。
  - models（3 个）：`deepseek-v4.1-flash-1214`（capabilities.reasoning.effort [low,high,max]）、`deepseek-v4.1-flash-eco`（同）、`kimi-k3.2-flash`（effort [low,medium,high,xhigh,max]）。**当前 live 配置没有 Kimi eco 条目**。
- `cc-switch.db`（`app_type=opencode`，id/name=`opendesign`/OpenDesign）与 live 一致：`settings.baseURL=https://api.opendesign.cn/v1`、`meta.opencodeConfigFormat="v2"`、models 同上 3 个。未存 `meta.usage_script`（与用量无关）。
- AIswitch OpenCode 预设 `src/config/opencodeProviderPresets.ts:3829-3879`：`baseURL: "https://amr-link.open-design.ai/v1"`（国际站），`apiKeyUrl: "https://open-design.ai/cloud/api-keys"`，只列 `deepseek-v4.1-flash / glm-5.3-flash / minimax-m4` 三个模型，**不含 Kimi，也没有国内站变体**。

## 2. 网络探测（只读，未发推理请求）

用配置中的 Key 对 `https://api.opendesign.cn/v1/models` 发 GET（Bearer，仅打印状态与 ID）：

- **HTTP 200，共 35 个 ID**。Kimi 系：`kimi-k2.7-code`、`kimi-k3`、`kimi-k3.1-pro`、**`kimi-k3.2-flash`**；DeepSeek 系：`deepseek-v4-flash`、`deepseek-v4-pro`、`deepseek-v4.1-flash`、**`deepseek-v4.1-flash-1214`**、**`deepseek-v4.1-flash-eco`**。
- **没有 `kimi-k3.2-flash-eco`**（也没有任何 Kimi eco 变体）。
- `kimi-k3.2-flash` 条目字段：`kind:"chat"`、`context_length:1048000`、`max_completion_tokens:32000`、`supports_reasoning:true`、`architecture.input_modalities:["text"]`、`metadata.cost:"high"`、`metadata.capability:"advanced"`、`enabled:true`。
- 同 Key 请求国际站 `https://amr-link.open-design.ai/v1/models` → **HTTP 401 `invalid_api_key`**（两站 Key 不通用，实测佐证）。
- `GET https://api.opendesign.cn/v1/models?type=chat` → 200 同一列表（35 个）。

## 3. 官方文档证据（国内站 vs 国际站）

**国内站**（`go.opendesign.cn`，错误链接所指站点）：
- `https://go.opendesign.cn/docs/md/zh/billing.md`：国内站 **Coding Plan 模型仅 9 款**：DeepSeek V4.1 Flash Eco、DeepSeek V4.1 Flash 1214、DeepSeek V4 Pro、GLM-5.4、**Kimi K2.7 Code**、Hunyuan Hy4 / Hy4 Flash、MiMo V2.6 Pro / Flash。**不含 Kimi K3.2 Flash / Eco**。
- `https://go.opendesign.cn/docs/md/zh/text-models.md`：「国内站 24 款已备案文本模型」中 Moonshot 只有 Kimi K3.1 Pro、Kimi K3、**Kimi K2.7 Code**；无 K3.2 Flash / Eco。
- `https://go.opendesign.cn/go/`：Go 页列出 9 款 Coding Plan 模型，无 Kimi K3.2；「15 款旗舰与通用按量」列表有 Kimi K3.1 Pro / K3，也无 K3.2。
- `https://go.opendesign.cn/docs/md/zh/quickstart.md`：「国内站…与海外国际站完全独立，不互通且不可迁移」；`troubleshooting.md`：「不可混用海外站密钥」「调用未上架模型 ID 将返回错误，请以全部模型目录中的准确模型 ID 为准」。
- `go.opendesign.cn/models/` 目录页实测不含 `Kimi K3.2 Flash` / `kimi-k3.2-flash-eco`。

**国际站**（`open-design.ai` / `router.open-design.ai`）：
- 定价页 `https://open-design.ai/pricing/`：Go 及更高档的 Coding Plan 列表含 **Kimi K3.2 Flash** 与 **Kimi K3.2 Flash Eco**；模型目录页 `router.open-design.ai/models/` 有 `data-id="kimi-k3.2-flash-eco"` 条目；HTML 中 slug 为 `kimi-k3-2-flash` / `kimi-k3-2-flash-eco`。
- 这解释了用户“Go 计划支持 Kimi K3.2 Flash 和 eco”的印象——那是国际站的页面，不是国内站权益。

## 4. `insufficient_balance` 根因链

1. 用户 Key / baseURL 指向**国内站**（`api.opendesign.cn/v1`；报错链接 `go.opendesign.cn/cloud/dashboard?...&billing=recharge`）。
2. 国内站 Go 套餐 Coding Plan 只覆盖 9 款（无 `kimi-k3.2-flash`），故调用该模型不能扣 Coding Plan 额度（`billing.md` 扣费顺序：Coding Plan → 会员赠送 → API 钱包）。
3. 工作空间从未充值 API 钱包、也无可用会员赠送额度 → 落到 API 钱包时返回 `insufficient_balance`：**“This workspace needs its first API wallet recharge.”**
4. 因此这是**供应商侧账户/套餐/站点隔离问题**，不是 AIswitch baseURL、package 或 Key 填错（baseURL 已正确指向国内站；Key 对国内站有效，200）。

## 5. 为什么 AIswitch 拉模型列表看不到这两个模型

- **Kimi K3.2 Flash Eco**：上游 `api.opendesign.cn/v1/models` 本身不返回（35 个里没有），AIswitch 无从展示——**供应商侧缺失**（且国内站目录本就没有该模型）。
- **Kimi K3.2 Flash**：上游 `api.opendesign.cn/v1/models` **有** `kimi-k3.2-flash`。AIswitch 拉取链**不会过滤它**：
  - `src-tauri/src/services/model_fetch.rs:119-136` `is_non_chat_model` 只按 `supported_endpoint_types`（new-api 字段）过滤，OpenDesign 响应没有该字段，`kind:"chat"` 也不参与过滤 → 35 个全部保留；
  - `models_from_response`（`model_fetch.rs:495-510`）取 `data` 原样排序返回，`model_fetch.rs:556-604` 候选 URL 对 `baseURL=https://api.opendesign.cn/v1` 会直接命中 `/v1/models`（200）。
- 所以若用户是在 `api.opendesign.cn/v1` 的卡片上点“获取模型列表”，列表里**应该**有 `kimi-k3.2-flash`（以及 `deepseek-v4.1-flash-1214/-eco`）。看不到的可能来源（属 AIswitch 体验问题，非过滤 bug）：
  1. 卡片 baseURL 仍是预设的国际站 `https://amr-link.open-design.ai/v1` → 国内 Key 实测 401，拉取报错/空列表；
  2. 选择弹窗搜索框（`src/components/providers/forms/FetchedModelPicker.tsx:151-159`）只按 `id/ownedBy` 小写子串匹配，输入带空格的显示名 “Kimi K3.2 Flash” 匹配不到 `kimi-k3.2-flash`（需输入 `kimi` 或 `k3.2`）；
  3. 抓取时点早于上游把该模型加进 `/models`（国内站目录页至今未列它，API 与官网不一致）；
  4. 注意：即便拉到了并添加，国内站 Go 套餐也不含它（见第 4 节），仍会报余额不足——上游 /models 把未在国内站 Go 的模型也列了出来，属于供应商目录与套餐不一致。

## 6. 归属划分

| 现象 | 归属 |
| --- | --- |
| `insufficient_balance` / 首充提示 | 国内站账户/套餐（Go Coding Plan 不含 Kimi K3.2；API 钱包未充值） |
| 看不到 `kimi-k3.2-flash-eco` | 供应商 `/models` 未返回，且国内站未上架（仅国际站有） |
| 预设 baseURL 是国际站 + 模型表仅 3 个（无 Kimi、无国内站选项） | **AIswitch 代码侧**（`opencodeProviderPresets.ts:3829-3879`） |
| 搜索带空格显示名匹配不到原始 ID | AIswitch UI 体验（`FetchedModelPicker.tsx:151-159`） |
| 拉取过滤逻辑 | 无问题（35 个原样透传） |

## 7. 可执行建议（未实施）

**用户侧（立即可做）**
- 若要在**国内站**用 Kimi：改用国内站 Go 含的 **`kimi-k2.7-code`**（国内站 9 款 Coding Plan 模型之一，API ID 实测为 `kimi-k2.7-code`）。
- 若坚持用国内站的 `kimi-k3.2-flash`：打开错误里的充值入口（`go.opendesign.cn/cloud/dashboard?...&billing=recharge`）**首次充值 API 钱包**，之后该 Key 可按量付费调用；先确认控制台账单能接受该模型扣费。
- 若要用 Go 套餐内的 **Kimi K3.2 Flash / Kimi K3.2 Flash Eco**：使用**国际站**账号与 Key（`open-design.ai` / `https://amr-link.open-design.ai/v1`）；国内站 Key 不能用于国际站（实测 401）。国际站需创建独立 Key 并在 AIswitch 里把 baseURL 改为 `https://amr-link.open-design.ai/v1`；Eco 型号 ID 可用 `kimi-k3.2-flash-eco`（目录页 data-id），若国际站 `/models` 也不返回则手动添加。
- 不要混用两站 Key/URL；报错里 workspaceId `zjr4sboovh874wnah3y6l898` 是国内站工作空间，可据此确认所在站点。

**AIswitch 代码侧（最小改进，供后续任务）**
1. `src/config/opencodeProviderPresets.ts:3829-3879`：把 OpenDesign 预设按站点拆成两项或加 region 选项——国内站 `baseURL: https://api.opendesign.cn/v1`、`apiKeyUrl: https://go.opendesign.cn/cloud/api-keys`、模型按国内站目录（含 `kimi-k2.7-code`、`deepseek-v4.1-flash-1214/-eco`）；国际站保留 `amr-link.open-design.ai/v1` 并在模型表补 `kimi-k3.2-flash`、`kimi-k3.2-flash-eco`。并可在说明文案提示「两站 Key 不通用」。
2. `src/components/providers/forms/FetchedModelPicker.tsx:151-159`：搜索匹配时同时比较把 `.-_` 归一为空格后的 ID（或增加显示别名），输入 "Kimi K3.2 Flash" 能命中 `kimi-k3.2-flash`。
3. 可选：`opencodeFormUtils`/模型添加后提示「该模型不在供应商模型目录/当前套餐，可能报 insufficient_balance」；或在预设里为「上游 /models 未返回但官网列出」的模型提供手动添加入口说明。
4. 测试点：presets 单测（国内/国际 baseURL、模型表含/不含 Kimi K3.2 与 Eco）、FetchedModelPicker 搜索归一化单测、model_fetch 对含 `kind`/`metadata` 字段响应的透传测试（确认不过滤 `kimi-k3.2-flash`）。

## 8. 附：API 返回的完整模型 ID 摘要（35 个）
`deepseek-v4-flash, deepseek-v4-pro, deepseek-v4.1-flash, deepseek-v4.1-flash-1214, deepseek-v4.1-flash-eco, doubao-seedance-2-0-260128, doubao-seedance-2-5-260628, doubao-seedance-2-5-flash-261115, doubao-seedance-2-6-261215, glm-5.2, glm-5.3, glm-5.3-flash, glm-5.3-flashx, glm-5.4, hy4, hy4-flash, hy4-preview, kimi-k2.7-code, kimi-k3, kimi-k3.1-pro, kimi-k3.2-flash, mimo-v2.6-flash, mimo-v2.6-pro, minimax-m3, minimax-m3.1-flash, minimax-m4, qwen3.7-max, qwen3.8-27b, qwen3.8-max, qwen4-max, seedream-5.0-flash, seedream-5.0-pro, seedream-5.5, wan-2.7, wan3.0-video`

全程只读，未修改任何文件，未输出 API Key。
