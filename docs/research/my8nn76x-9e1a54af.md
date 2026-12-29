# OpenDesign（OpenCode）为何无法像 Command Code 显示用量 —— 只读调研结论

## 结论（直接回答）
**当前做不到，原因不是 AIswitch 漏配一个开关，而是 OpenDesign 官方尚未提供公开的用量/额度查询 API。** 其文档 FAQ 明确写明：per-API-key 聚合与 public quota-query API “not yet available and are tracked on our roadmap”，用量只能在登录后的 Cloud Console 查看。Command Code 之所以能显示，是因为 AIswitch 适配了其**未公开文档化的 `/alpha/*` 控制面接口**（官方 CLI 在用），而 OpenDesign 没有可用的对等接口。此外 AIswitch 也确实**没有** OpenDesign 的用量适配条目，所以卡片显示 `—`。

## 1. Command Code 用量来源（AIswitch 已有适配）
- 识别：`src-tauri/src/services/coding_plan.rs:65-76` `detect_provider` 只在 `api.commandcode.ai` 且 path 为 `/provider` 或 `/provider/...` 时命中 `CodingPlanProvider::CommandCode`；前端路由表 `src/config/codingPlanProviders.ts:90-101` 同步 `command_code` 项，注释明说「余额与窗口接口由官方 CLI 使用，当前未公开文档化」。
- 查询：`coding_plan.rs:1393-1488` `query_command_code_at` 依次 GET 四个接口（Bearer API Key，15s 超时）：
  - `https://api.commandcode.ai/alpha/whoami?limits=1`（拿 orgId 与窗口上限）
  - `/alpha/billing/credits?orgId=…`（`monthlyCredits/purchasedCredits/freeCredits`）
  - `/alpha/billing/subscriptions?orgId=…`（周期起止、planId）
  - `/alpha/usage/summary?since=…`（`totalCost`）
  解析在 `parse_command_code_quota`（`:1290-1391`）与 `command_code_window_tier`（`:1273-1288`），产出 5 小时/每周/每月三档 `QuotaTier`——正对应用户截图里的「5 小时剩余、每周、每月」。
- 生效链路：DB 中 `command` 行 `meta.usage_script = {enabled:true, templateType:"token_plan", codingPlanProvider:"command_code", autoQueryInterval:5}`（新建时由 `injectCodingPlanUsageScript`，`codingPlanProviders.ts:214-253` 自动注入）；前端 `ProviderCard.tsx:323-326` `.enabled` 决定是否查询，`UsageFooter.tsx:130-137` 读取 `templateType==="token_plan"` 渲染进度条，`lib/api/subscription.ts:51` invoke `get_coding_plan_quota`（`coding_plan.rs:2029-2043`）。

## 2. 为什么 `OpenDesign` 和 `SUB` 显示 `—`
- DB（`C:\Users\b1497\.cc-switch\cc-switch.db`，`providers` 表 `app_type=opencode`）核对：
  - `opendesign`（OpenDesign，`@ai-sdk/openai-compatible`，baseURL `https://api.opendesign.cn/v1`）：`meta` 只有 `endpointAutoSelect/liveConfigManaged/opencodeConfigFormat`，**无 `usage_script`**。
  - `sub`（SUB，`@ai-sdk/openai`，baseURL `https://subsg.midnight.de5.net/v1`）：同样**无 `usage_script`**。
- 前端 `ProviderCard.tsx:323-326` `usageEnabled = provider.meta?.usage_script?.enabled ?? (仅官方绑定账号) ` → 对这两行为 `false`，`UsageFooter.tsx:161-162` 直接 `return null`，列表占位即 `—`。即 **— 的直接原因是该供应商没有启用/可用的用量查询脚本**。
- 全仓核对无 OpenDesign 用量适配：`coding_plan.rs:31-84` 的 `CodingPlanProvider` 枚举与 `detect_provider`、`balance.rs:36-76` 的余额 `detect_provider`、前端 `codingPlanProviders.ts:34-125` 与 `balanceProviders.ts:26-73` 均**不含** open-design.ai / opendesign.cn / amr-link.open-design.ai。预设 `opencodeProviderPresets.ts:3829-3879` 只有模型与 `setCacheKey`，未注入 usage_script；唯一出现 opendesign 的 Rust 代码是 `model_fetch.rs:1485` 的思考档位解析测试夹具，与用量无关。

## 3. OpenDesign 外部接口调查（公开只读探测，未发送任何密钥）
公开文档（`https://router.open-design.ai/docs`，`/docs/md/en/*.md`，均 200）：
- **`/docs/md/en/troubleshooting.md:27-29` 原文**：「**Can I query remaining quota via API or view token breakdowns per API key?** … Usage records are currently viewed in the Cloud Console under Usage … **Per-API-key aggregation and a public quota-query API are not yet available and are tracked on our roadmap.**」
- `/docs/md/en/quickstart.md:108`：「You can check your current plan and available models anytime in the **web console**.」；`billing.md:13,49,81` 说明 Coding Plan 有 5 小时/7 天窗口，但查看入口均为 `open-design.ai/cloud/dashboard`、`/cloud/usage-records` 等登录页；`overview.md` 列出的公开 API 只有推理与多模态任务（`/v1/chat/completions`、`/v1/messages`、`/api/v1/media/...`），没有 usage/quota/billing 端点。
- 无鉴权探测状态码（仅确认存在性，不带 Key）：
  - `GET https://open-design.ai/cloud/dashboard?billing=plan` → **404**（控制台为 SPA/需登录，页面内引用 `/cloud/dashboard`）
  - `GET https://api.opendesign.cn/v1/usage`、`/v1/me`、`/v1/dashboard/billing/subscription|usage` → **404 `404 page not found`**
  - `GET https://amr-link.open-design.ai/v1/usage` → **404**；`/v1/models` 无 Key → **401 `missing_api_key`**（说明推理端口只做鉴权不暴露额度）
  - `GET https://router.open-design.ai/api/usage` → **404**
- 对比：Command Code 的 `/alpha/*` 路由在上游是**私有未文档化**（`coding_plan.rs:1211,1233` 注释），靠官方 CLI 逆向适配才可用；OpenDesign 官方 FAQ 明确“没有公开额度查询 API”，并非隐藏路由，AIswitch 无从适配。

## 4. 接入方案与限制
- **现在不可行**：没有公开端点、也没有已知的额度字段/鉴权约定；不建议猜测私有端点或抓取登录态网页（不稳定、需要用户 cookie/密码，违背当前只要 API Key 的安全模型）。可替代做法：卡片保持 `—`，或由用户在「配置用量查询」里不选（保持现状）；文档/提示可加一句「OpenDesign 暂未提供额度 API，请在 OpenDesign Cloud Console 查看」。
- **未来若 OpenDesign 提供候选接口，最小改动模块**：
  1. Rust `coding_plan.rs`：`CodingPlanProvider` 加枚举 `OpenDesign`，`detect_provider` 加 host 判定（`amr-link.open-design.ai` / `api.opendesign.cn`，按实际 API 路径前缀细化，避免误命中普通中转），`detect_provider_id` 映射值；新增 `query_open_design(api_key)` 与 `parse_open_design_quota(body)` 产出 `QuotaTier`（5h/7d/monthly 按官方窗口语义），在 `query_coding_plan` 的 match 分支接入；
  2. 前端 `src/config/codingPlanProviders.ts`：`id` 联合类型与 `CODING_PLAN_PROVIDERS` 加一项（与 Rust 常量由 `tests/config/backendConstants.test.ts` 校验一致，`UsageScriptModal` 下拉/自动注入同步生效）；若走余额而非套餐则改 `balance.rs` + `balanceProviders.ts`；
  3. 测试点：`coding_plan.rs` 单测（检测 host/path 边界、解析 5h/7d/monthly 形状、401 鉴权失败、缺字段容错）、`tests/config/codingPlanProviders.test.ts`（baseURL 命中与反例）、前端 `ProviderCard`/`UsageFooter` 渲染（复用现有 token_plan 用例）。
- **当前可改动范围**：无代码改动必要；最多在 preset 说明或文档补充「OpenDesign 暂无量API」的提示。

## 5. 一句话给用户
Command Code 的用量是 AIswitch 逆向适配了它官方 CLI 的私有 `/alpha` 接口；OpenDesign 官方 FAQ 明确说 **还没有公开的额度/用量查询 API**（只能网页控制台看），所以 AIswitch 既无从适配、OpenDesign 卡片也只能显示 `—`，等 OpenDesign 开放 API 后按上述 `coding_plan.rs` 模式接入即可。
