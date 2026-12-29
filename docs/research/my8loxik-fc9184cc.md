# opendesign/OpenCode 思考档位自动识别问题排查（已按更正重查，密钥脱敏）

## 结论
问题不在 Pi 本体，而在 **AIswitch+ 的 OpenCode 模型拉取与自动填充链**：从供应商 `/models` 拉到 `deepseek-v4.1-flash-1214/-eco` 后，AIswitch+ 拿不到该模型真实的 effort 列表，最终回退到 `@ai-sdk/openai-compatible` 包的默认档位 `[low, medium, high]` 写入配置——比正确结果多出 `medium`、缺失 `max`。用户手动改好的 live 配置是对的；AIswitch+ 重新拉取添加该模型时仍会再次生成错误列表。

## 手动改好后的正确配置（现状证据）
`C:\Users\b1497\.config\opencode\opencode.json:472-566` 的 opendesign 条目：`package:"@ai-sdk/openai-compatible"`，`settings.baseURL:"https://api.opendesign.cn/v1"`，两个 deepseek 模型均为 `capabilities.reasoning:{supported:true, effort:["low","high","max"]}`（`-1214` 在 `:491-500`，`-eco` 在 `:519-527`），kimi 为全档位。AIswitch+ 数据库里 `app_type=opencode` 的 opendesign 行与之完全一致（含相同 effort 列表），说明手动修正已同步进库；显示层本身没问题——`openCodeReasoningEfforts()`（`src/components/providers/forms/helpers/opencodeFormUtils.ts:384-390`）正确读取 `capabilities.reasoning.effort`，开关组件（`OpenCodeFormFields.tsx:267-361,1265-1277`）按此渲染。

## 错误生成的代码链（逐环证据）
1. **拉取解析丢字段**：Rust `model_reasoning_efforts`（`src-tauri/src/services/model_fetch.rs:243-256`）只认 `reasoning_levels/reasoningEfforts` 直字段与 models.dev 式 `reasoning_options`，不解析 `capabilities.reasoning.effort` 数组；`capabilities` 在该文件仅用于窗口/输出/输入模态（`:167,191,217-240`）。供应商实报这一最高优先级来源因此为空。
2. **其余来源也命不中这两个 id**（`resolveModelMetadata`，`src/lib/modelMetadata.ts:604-711` 的优先级链）：
   - 本地 Pi 回退（`src-tauri/src/commands/pi.rs:139-166`）：Pi 的 `models.json` 里这两个条目只有 `reasoning:true`、无 `thinkingLevelMap`，派生 efforts 为空；
   - models.dev：`api.opendesign.cn` 非目录供应商，归一化（`src/lib/modelsDev.ts:79-87`）也不剥 `-1214/-eco` 后缀，`findByVendor/findByProvider` 皆落空；
   - 本地内置：`BUILTIN_MODEL_METADATA`（`modelMetadata.ts:93-110`）只有精确 id `deepseek-v4.1-flash` 与 `-1017`（efforts 正是 `[low,high,max]`），`findBuiltinModel`（`:112-118`）仅去命名空间、不去后缀别名；
   - OpenCode 历史档位：该供应商尚无本地使用记录，无可合并的历史 efforts。
3. **回退到包默认档位并写入**：异步填充时若元数据无 efforts，`OpenCodeFormFields.tsx:548-589` 用 `defaultOpenCodeReasoningEfforts(npm)` 兜底——该函数（`opencodeFormUtils.ts:396-410`）对 `@ai-sdk/openai-compatible` 返回 `["low","medium","high"]`；随后 `fillOpenCodeModel`（`modelMetadataFill.ts:180-213`，写入条件在 `:210-212`）把这三个档位写进新行 `capabilities.reasoning.effort`。新拉取的行初始仅 `{name:id}`（`OpenCodeFormFields.tsx:640-650`），正走此路。

## 与手动配置的差异
手动/live 配置：`["low","high","max"]`；AIswitch+ 自动生成：`["low","medium","high"]`。差异根源不在用户配置写错，而是自动填充在元数据缺失时用「OpenCode 对 openai-compatible 包的通用默认」冒充该模型真实档位，且拉取解析器恰好不认该供应商返回的 `capabilities.reasoning.effort` 形状。

## 修复范围建议（未实施）
1. **首选（Rust 拉取层）**：`src-tauri/src/services/model_fetch.rs` 的 `model_reasoning_efforts` 增加 `capabilities.reasoning.effort` 解析（数组形态，兼容 `{supported, effort}` 对象）——供应商实报是 `resolveModelMetadata` 的第一优先级（`modelMetadata.ts:644-646`），修好后填充链自然用真实档位、不再触发包默认。
2. **TS 回退层**：`findBuiltinModel` 对 `deepseek-v4.1-flash-*` 变体做受控的家族回退（或把已核实的变体 id 补进内置表），使离线/目录不可用时也能得到 `[low,high,max]`。
3. **测试点**：`model_fetch` 单测增加 capabilities 形状夹具；TS 侧增加「opendesign 端点 + `deepseek-v4.1-flash-1214` 拉取添加后 effort 应为 [low,high,max]、且不得落入包默认 [low,medium,high]」的填充用例。不需改 Pi 配置文件本身（其 `thinkingLevelMap` 缺失是独立小问题，与本次 OpenCode 自动加载链无关）。

全程只读，未修改任何文件；未输出任何 API Key。
