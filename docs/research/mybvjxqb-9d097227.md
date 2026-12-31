# 请求日志“未定价”调查：Pi `tokey` 模型 `group/auto-deepseek-v4-1-flash`

## 1. 结论

1. **核心根因是价格查询的别名归一化缺失，不是 `deepseek-v4.1-flash` 没有价格。**
   - 数据库定价表已经有 `deepseek-v4.1-flash`：`0.3 / 1.2 / 0.006 / 0`（输入/输出/缓存读/缓存写，每百万 tokens）。
   - 但 Pi 实际响应模型被记录为 `group/auto-deepseek-v4-1-flash`（截图对应的点号变体为 `group/auto-deepseek-v4.1-flash`）。`clean_model_id_for_pricing` 只去掉最后一个 `/` 前的命名空间，得到 `auto-deepseek-v4-1-flash`；`dashed_version_dot` 能把 `deepseek-v4-1-flash` 转成 `deepseek-v4.1-flash`，但 **`auto-` 前缀没有被剥离**，因此永远匹配不到 `deepseek-v4.1-flash`，成本按 0 写入，前端显示“未定价”。
2. **这是 Pi 会话导入路径的系统性问题，影响所有同形态的 `group/auto-*` 响应模型**：
   - `group/auto-deepseek-v4-1-flash`：当前库中 7,953 条成功且有 token 的零成本行（全部 `pi_session`、`provider=tokey`）；
   - `group/auto-kimi-k3-2-flash`：1 条；定价表已有 `kimi-k3.2-flash`，同一根因；
   - 未来任何 `group/auto-<canonical>` 都会同样失败。
3. **另有一批“未定价”不是这个别名 bug，而是确实缺价格数据/未确认的 SKU**：
   - `meta/muse-ember-1.1`（Pi/OpenCode/Codex 多源，合计约 4.5k 行）在 `model_pricing` 中没有对应行（只有 Muse Spark 1.3、Muse Wonder 1.0），不能凭空编价；
   - `deepseek-v4.1-flash-fast`、`deepseek-v4.1-flash-free`、`deepseek-v4.1-flash-eco` 等也没有对应定价行，需要用户提供官方价格或确认它们是否应复用 Flash 价格；
   - `pi/tokey/auto/deepseek-v4.1-flash` 的 141 条是 HTTP 500/499、零 token 的错误行，不属于“成功但未定价”。
4. **已定价模型不受影响**：`opencode` 的 `auto/deepseek-v4.1-flash` 有 338 条且成本 $5.692613；Pi 的 `deepseek/deepseek-v4.1-flash`、`workbuddy/deepseek-v4.1-flash`、OpenDesign 的 `deepseek-v4.1-flash-1214` 均正常定价，证明定价表和导入链路本身可用，问题只在特定别名前缀。
5. **修复应放在 Rust 后端价格解析层，而不是给 `group/auto-...` 单独造价格行，也不是改前端显示。** 增加 `auto-` 网关前缀的精确归一化并用现有 canonical 价格，新增导入和历史零成本明细会在启动回填/定价更新回填时重算；已剪枝超过 30 天的旧汇总无法从明细恢复，只能保留未定价计数。

## 2. 定价链路摘要

### 2.1 Pi 导入链路

`src-tauri/src/services/session_usage_pi.rs`：

- 从 Pi assistant 消息读取：
  - `provider_id` = `message.provider`（本样本 `tokey`）；
  - `request_model` = `message.model`（本样本 `auto/deepseek-v4.1-flash`）；
  - `model` = `responseModel`（若存在），否则 `message.model`（本样本 `group/auto-deepseek-v4-1-flash`）。
  - 对应 `:1181-1192`。
- `record.costs.reported()` 只有在 Pi 自己报告了非零费用时才使用；零报告/缺失时 `self_priced = true`，回退到 `find_model_pricing(conn, &record.model)`（`:1665-1680`）。
- 写入 `proxy_request_logs` 时 `pricing_model` 直接写 `record.model`（`:1692-1710`），因此未定价行保存的计价基准就是 `group/auto-deepseek-v4-1-flash`。
- 写入后若 `self_priced` 为 true，会调用 `Database::apply_session_peak_pricing(..., &record.model, ...)`（`:1740`），峰谷计价也依赖同一模型名解析。

### 2.2 价格解析与别名归一化

`src-tauri/src/services/usage_stats.rs`：

- `find_model_pricing`（`:3501`）→ `find_model_pricing_row`（`:3571`）→ `lookup_model_pricing`（`:3583`）→ `model_pricing_candidates`（`:3858`）。
- `model_pricing_candidates` 的候选顺序：原始模型名 → `clean_model_id_for_pricing` 结果 → 已知命名空间/Claude Desktop/Bedrock/日期/推理档位等派生候选 → `dashed_version_dot`（`:4261`）把 `v4-1` 转换成 `v4.1`。
- `clean_model_id_for_pricing`（`:3995-4009`）只执行 `rsplit_once('/')`，即只去掉**最后一个路径段**：
  - `group/auto-deepseek-v4-1-flash` → `auto-deepseek-v4-1-flash`
  - `auto-deepseek-v4-1-flash` → `auto-deepseek-v4.1-flash`（由 `dashed_version_dot` 生成）
  - `deepseek-v4.1-flash` → `deepseek-v4.1-flash`（定价表存在）
- `strip_known_model_namespace`（`:4033-4056`）只处理 `openai./anthropic./google./moonshot./bedrock./global.` 和 `claude-` 等前缀，**不处理 `auto-`**。
- 因此 `find_model_pricing_row(conn, "group/auto-deepseek-v4-1-flash")` 的所有候选都不会命中 `deepseek-v4.1-flash`，返回 `None`；`find_model_pricing` 返回 `None`；Pi 写入零成本。
- 现有测试 `usage_stats/tests.rs` 的 `preset_gateway_model_ids_resolve_to_seeded_pricing`（约 `:5610`）覆盖了 `deepseek/deepseek-v4.1-flash-*`、Fireworks、MiniMax 等，但没有 `group/auto-*` 形态；`dashed_version_ids_resolve_to_dotted_pricing` 覆盖了裸 `deepseek-v4-1-flash-*`，也没有 `auto-` 前缀。

### 2.3 前端“未定价”判定

- `src/types/usage.ts:497-` 的 `isUnpricedUsage`：状态 2xx、有 token、倍率非 0、`totalCostUsd === 0`。
- `RequestLogTable.tsx:399,441,648` 据此显示 `usage.unpriced`；`RequestDetailPanel.tsx:308-332` 通过 `resolveUnpricedModelId`（优先 `pricingModel`）预填快速定价模型 ID。
- 前端逻辑本身正确：它只反映后端写入的零成本；修复价格解析后这些行会自动显示成本，无需改 UI。

### 2.4 历史回填与汇总

- `usage_stats.rs:3137-3250`：`backfill_missing_usage_costs_on_conn` 扫描 `total_cost_usd <= 0` 且有 token 的明细，`maybe_backfill_log_costs`（`:3206-3250`）按 `pricing_model`（非占位符优先）重新查价并写回成本；这是修好别名解析后历史明细自动修复的关键路径。
- `lib.rs:1419`：启动后的后台任务调用 `db.backfill_missing_usage_costs()`；`usage_rollup.rs:79-84` 在 `rollup_and_prune` 剪枝前也先回填；`model_pricing.rs` 在定价同步/更新后调用回填。
- 当前样本明细都在 `proxy_request_logs`（约 38,955 行，日期范围约 2026-12-01..12-31），启动回填可覆盖这些零成本行；若某行已被 30 天 rollup 剪枝，明细已不存在，`usage_daily_rollups`/`usage_session_daily_rollups` 中的 0 成本汇总**不能**再逐条恢复，只能保留 `unpriced_request_count`/未定价状态。
- 当前 `usage_session_daily_rollups` 仅有 9 行，未定价计数和为 0；`usage_daily_rollups` 165 行，不包含该别名维度，因此本次主要修复对象是尚在明细表中的最近 30 天 Pi 数据。

## 3. 只读数据库证据

对本机 `cc-switch.db` 进行只读聚合（未输出请求正文/密钥）得到：

| app/provider/model | 行数 | 成功且有 token 的零成本 | 已定价 | 合计成本 | 定价表对应 |
| --- | ---: | ---: | ---: | ---: | --- |
| `pi/tokey/group/auto-deepseek-v4-1-flash`（request_model=`auto/deepseek-v4.1-flash`，pricing_model 同 model） | 7,959 | 7,953 | 0 | $0 | `deepseek-v4.1-flash` 0.3/1.2/0.006 |
| `pi/tokey/group/auto-kimi-k3-2-flash`（request_model=`auto/kimi-k3.2-flash`） | 1 | 1 | 0 | $0 | `kimi-k3.2-flash` 0.3/1.2/0.006/0.3 |
| `opencode/_opencode_session/auto/deepseek-v4.1-flash` | 338 | 0（未定价判定不成立） | 338 | $5.692613 | 同一 canonical 行 |
| `pi/com/deepseek/deepseek-v4.1-flash` | 2,998 | 0 | 2,920 | $13.415703 | 证明 canonical 定价正常 |
| `pi/relaycorecn-copy/workbuddy/deepseek-v4.1-flash` | 4,836 | 0 | 4,719 | $28.163885 | 同上 |
| `pi/opendesign/deepseek-v4.1-flash-1214` | 2,528 | 0 | 2,520 | $11.754365 | 同上 |
| `pi/com/meta/muse-ember-1.1` | 3,923 | 3,811 | 0 | $0 | **无对应定价行** |
| `opencode/_opencode_session/meta/muse-ember-1.1` | 398 | 398 | 0 | $0 | 无对应定价行 |
| `codex/_codex_session/muse-ember-1.1` | 376 | 376 | 0 | $0 | 无对应定价行 |
| `pi/com/deepseek/deepseek-v4.1-flash-fast` | 101 | 100 | 0 | $0 | 无 `-fast` 定价行 |
| `pi/opendesign/deepseek-v4.1-flash-eco` | 1 | 1 | 0 | $0 | 无 `-eco` 定价行 |
| `pi/_pi_session/unknown` | 32 | 32 | 0 | $0 | 模型未知/不可定价 |

另外 `model_pricing` 表当前 279 行，包含：

- `deepseek-v4.1-flash`：`0.3/1.2/0.006/0`
- `deepseek-v4.1-flash-1214`：`0.3/1.2/0.006/0`
- `kimi-k3.2-flash`：`0.3/1.2/0.006/0.3`
- 没有 `auto-*`、`group/*`、`muse-ember-1.1` 条目；用户本地 `model-pricing.json` 的自定义条目也没有这些别名（只有 `deepseek-flash`、`deepseek-v4-pro`、`kimi-k3.2-flash` 等）。

> 注：`tokey` 另有 141 条 `auto/deepseek-v4.1-flash`，但状态为 500/499 且零 token，不属于成功未定价；不要按它们计算成本。

## 4. 根因分类

| 分类 | 结论 | 证据 |
| --- | --- | --- |
| 代码 bug：别名归一化缺失 | **主因**：`group/auto-<model>` 的 `auto-` 前缀未剥离，`deepseek-v4.1-flash`/`kimi-k3.2-flash` 明明有价格却查不到 | `usage_stats.rs:3858-3898`、`:3995-4009`、`:4033-4056`、`:4261`；`session_usage_pi.rs:1665-1680`、`:1707-1709`；DB 对照 |
| 代码 bug：`pricing_model` 固化别名 | 零成本行的 `pricing_model` 被写为 `record.model`（`group/auto-...`），回填只按该列查价；同一别名解析缺失导致无法回填 | `session_usage_pi.rs:1707-1709`；`usage_stats.rs:3467-3487`（`get_log_model_pricing_cached` 优先 `pricing_model`） |
| 数据缺失 | `muse-ember-1.1`、`deepseek-v4.1-flash-fast/free/eco` 等没有价格行；与 `group/auto` 别名 bug 独立 | DB `model_pricing` 无这些 ID；`find_model_pricing` 无候选命中 |
| 历史汇总 | 超过 30 天已 rollup/剪枝的零成本汇总无法按明细重算，只能保留未定价计数；当前样本明细大多尚保留，可由启动回填修复 | `usage_rollup.rs:79-84`、`usage_stats.rs:3137-3250` |

## 5. 最小修复方案

### 5.1 推荐：在 Rust 价格候选层增加网关 `auto-` 精确别名

位置：`src-tauri/src/services/usage_stats.rs` 的 `model_pricing_candidates`（`:3858`），必要时同样加入 `find_direct_model_pricing_row`（`:3519`）以保持统计合并一致。

建议增加一个纯函数，例如：

```rust
fn strip_gateway_auto_prefix(model_id: &str) -> Option<String> {
    model_id.strip_prefix("auto-").map(str::to_owned)
}
```

在候选队列中生成 **exact-only** 候选（不要 `LIKE 'base-%'` 宽带前缀匹配）：

```rust
if let Some(stripped) = strip_gateway_auto_prefix(&candidate) {
    queue.push_back(PricingCandidate {
        model_id: stripped,
        allow_prefix_match: false,
    });
}
```

这样：

- `group/auto-deepseek-v4-1-flash` → clean `auto-deepseek-v4-1-flash` → strip `auto-` → `deepseek-v4-1-flash` → `dashed_version_dot` → `deepseek-v4.1-flash` → 命中现有 seed 定价；
- `group/auto-deepseek-v4.1-flash` → `auto-deepseek-v4.1-flash` → strip → `deepseek-v4.1-flash` 直接命中；
- `group/auto-kimi-k3-2-flash` → `auto-kimi-k3-2-flash` → strip → `kimi-k3-2-flash` → `dashed_version_dot` → `kimi-k3.2-flash` 命中；
- 未知 `group/auto-zz-9.1-flash` 若无对应 canonical 行仍返回 `None`，不会借用邻近模型价格；用户已显式添加的原始 `group/auto-*` 价格仍在候选中优先，不会被规则覆盖。

**不推荐**直接给 `group/auto-deepseek-v4-1-flash` 单独插一条重复价格：会造成多个别名行、未来变体继续未定价，也无法解释 `group/auto-kimi...`；而 canonical price 已存在。

### 5.2 `pricing_model` 与 Pi 解析

- **不需要改** `session_usage_pi.rs` 的 `pricing_model=record.model` 存储方式：保留原始实际响应模型有利于审计；修复统一价格解析后，新导入和回填都能命中。
- **不建议**把 Pi `model` 改成 `request_model`：`model` 是上游实际响应模型，`request_model` 是客户端别名；现有 `usage_stats` 已明确避免在真实 model 缺价时回退到 request_model（`usage_stats.rs:3467-3487`、测试 `test_backfill_skips_request_model_fallback_for_real_unpriced_model`），改动会带来路由接管下的错误定价。
- 如果后续希望 UI 快速定价预填 canonical，而不是 raw `group/auto...`，可让 `resolveUnpricedModelId`/QuickAdd 使用后端归一化结果；但这属于 UX 改进，不是本 bug 必要条件，且需要新增 API/类型约定，建议单独决策。

### 5.3 历史回填

- 修复上线后，应用启动的 `db.backfill_missing_usage_costs()`（`lib.rs:1419`）会扫描零成本明细并按 `pricing_model` 重算；本次 7,953 条 `pi/tokey` 明细应被自动回填（前提是它们尚未被 30 天剪枝）。
- `update_model_pricing`/`sync_local_model_pricing` 的回填也会生效；无需手动 SQL。
- 如果产品希望给用户一个确定入口，可增加“重新计算历史成本/修复定价”的显式命令或设置按钮；但不应默认每次启动全表重算（现有启动回填已经覆盖）。
- 已汇总删除的旧明细：无法恢复逐条成本；可在 UI/文档明确“历史汇总为未定价请求数，不能从已剪枝明细恢复”，不要承诺完全历史修正。
- 当前 `usage_session_daily_rollups` 中未定价计数为 0，不是本次主要数据面；如未来出现需同步 rollup 修复策略。

### 5.4 `muse-ember-1.1` 等数据缺口

- `muse-ember-1.1` 没有 `model_pricing` 行：**不要映射到 `muse-spark-1.3`/`muse-wonder-1.0` 或编造价格**；需要用户提供官方单价/币种/价格来源，或通过 models.dev 同步 / 设置 → 定价手动添加。
- `deepseek-v4.1-flash-fast` / `-free` / `-eco` 同理：先确认是否为独立计费 SKU、是否应使用 Flash 价格；在确认前保持“未定价”是正确行为。
- `unknown` 模型保持未定价；不应给未知模型回退任意价格。

### 5.5 待用户确认

1. **`group/auto-deepseek...` 应按哪个价格计算？**
   - 推荐使用现有 seed canonical `deepseek-v4.1-flash` = **0.3 / 1.2 / 0.006 / 0**，与已正常计价的 OpenCode `auto/deepseek-v4.1-flash` 一致；
   - 用户本地 `model-pricing.json` 另有 `deepseek-flash` = **0.15 / 0.6 / 0.003 / 0**（显示名 “DeepSeek V4.1 Flash 1214”），如果这是用户希望用于该别名的手工价，需要明确指定；否则默认 canonical seed 更一致。
2. `meta/muse-ember-1.1`、`deepseek-v4.1-flash-fast/free/eco` 的真实价格/是否免费/是否复用 Flash 价；未确认前应继续显示未定价，而不是 0 或猜测价。
3. 是否需要修复已剪枝超过 30 天的旧汇总；由于明细已删除，通常只能记录未定价计数，不能重算逐条成本。

## 6. 测试建议

在 `src-tauri/src/services/usage_stats/tests.rs`：

- 扩展 `preset_gateway_model_ids_resolve_to_seeded_pricing`（约 `:5609`）：
  ```rust
  ("group/auto-deepseek-v4-1-flash", "deepseek-v4.1-flash")
  ("group/auto-deepseek-v4.1-flash", "deepseek-v4.1-flash")
  ("group/auto-kimi-k3-2-flash", "kimi-k3.2-flash")
  ```
  并断言未知 `group/auto-zz-9-1-flash`、`group/auto-deepseek-v4-1-flash-fast` 仍为 `None`，确保 exact-only 不借用邻近价格。
- 新增回填测试：插入 `pi`/零成本行，字段模拟：
  - `provider_id='tokey'`, `app_type='pi'`, `model='group/auto-deepseek-v4-1-flash'`,
  - `request_model='auto/deepseek-v4.1-flash'`,
  - `pricing_model='group/auto-deepseek-v4-1-flash'`,
  - 非零 input/output/cache tokens、`status_code=200`、`cost_multiplier='1'`、`total_cost_usd='0'`；
  - 调用 `db.backfill_missing_usage_costs()`（或 `_for_model("deepseek-v4.1-flash")`），断言成本 >0、按 canonical price 计算、`pricing_model` 保持原值、重复回填为 0。
- 保留/扩展 `dashed_version_ids_resolve_to_dotted_pricing`（裸 `deepseek-v4-1-flash` → `deepseek-v4.1-flash`）和 `test_backfill_skips_request_model_fallback_for_real_unpriced_model`，避免修复引入“真实缺价模型回退到 request_model”的风险。
- 可选 Pi 导入测试：用 `responseModel='group/auto-deepseek-v4-1-flash'`、`model='auto/deepseek-v4.1-flash'` 的 fixture，确认导入后 `model`/`request_model` 保留原值且成本按 canonical 价格计算。
- 前端可复用现有 `UsageUnpricedQuickPricing.test.tsx`；核心修复不需要改前端，若改 `resolveUnpricedModelId` 预填或 UI 文案再补测试。

## 7. 与现有 CI/工作区状态的关系

- 当前工作区有正在进行的 CI 修复任务，已修改 `.github/workflows/ci.yml`、`src-tauri/src/commands/*`、`lib.rs`、`opencode_config.rs`、`model_fetch.rs`、session provider 文件等；**本报告目标文件** `services/usage_stats.rs`、`services/session_usage_pi.rs`、`services/usage_stats/tests.rs` 当前未在 `git status` 中，适合作为后续独立任务的目标，避免与 CI 修复冲突。
- 本修复不需要数据库 schema 迁移，也不需要前端改动；建议作为 **coder-backend** 任务，在 CI 修复任务完成后或独立 worktree/合并后执行，避免同时改动 `src-tauri/src` 其他文件造成冲突。
- 验证命令建议：`cargo test --manifest-path src-tauri/Cargo.toml --lib usage_stats`（按实际测试过滤名调整）、`cargo test --manifest-path src-tauri/Cargo.toml --lib session_usage_pi`、`cargo check --manifest-path src-tauri/Cargo.toml --locked`；前端若只改后端无需新增改动，但仍可跑相关 usage 测试确认展示不回归。
- 该修复不需要 v4.0.65.6 之前的 release 版本号特殊处理；建议纳入 4.0.65.6 后端改动，启动后的 backfill 自动修复最近明细。不要在本调查中修改任何文件、数据库或 CI。

## 8. 建议下一步任务

派发 **coder-backend**：
1. 在 `usage_stats.rs` 增加 `auto-` 网关前缀 exact-only 候选（并同步 `find_direct_model_pricing_row` 如需），覆盖 `group/auto-deepseek-v4-1-flash`、点号变体、`group/auto-kimi-k3-2-flash`；
2. 在 `usage_stats/tests.rs` 增加别名解析与历史回填测试；
3. 不改 Pi 的 `model`/`request_model` 语义，不改前端 unpriced 判定，不插重复定价行；
4. 修复后确认启动 backfill 能重算当前 7,953 条零成本明细；对 `muse-ember-1.1`、`-fast/-free/-eco` 作为待用户确认的数据缺口单独记录，不擅自补价；
5. 与正在进行的 CI 修复任务错开文件/时间，避免覆盖当前未提交改动。
