# CC Switch User Manual / 用户手册 / ユーザーマニュアル

> Claude Code / Claude Desktop / Codex / Gemini CLI / Grok Build / OpenCode / OpenClaw / Hermes Agent / Pi / MiniMax Code / Kimi Code / DeepSeek Harness / Antigravity / Oh My Pi / GitHub Copilot CLI / WorkBuddy / CodeBuddy CLI / ZCode / Qoder CLI

## Language / 语言 / 言語

| Language                  | Link                     |
| ------------------------- | ------------------------ |
| [中文](./zh/README.md)    | 简体中文用户手册         |
| [English](./en/README.md) | English User Manual      |
| [日本語](./ja/README.md)  | 日本語ユーザーマニュアル |

## Version / 版本 / バージョン

- Fork documentation: AIswitch+
- Fork notes updated: 2026-12-18
- General chapters retain upstream documentation; historical examples may refer to older releases.
- [AIswitch+ Windows feature inventory and limitations (中文)](../AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)
- [AIswitch+ Linux features and adaptation scope (独立维护, 中文)](../AISWITCH_PLUS_FEATURES_LINUX_ZH.md)
- [Windows build instructions (中文)](../maintenance/windows-build-zh.md)
- [AIswitch+ releases](https://github.com/boostemotion/aiswitch-plus/releases)
- Compatible with CC Switch v4.0.64+

## AIswitch+ Goal 模式（夜间自动推进）

Goal 模式在现有协作代理队列之上运行，用于“给一份计划书作为 Goal、连续自动推进到截止时间、最终汇总”，不依赖 PR/CI/worktree。当前 M1–M4 已实现，M5 Worktree 并行模式仍在规划中。

### Goal Spec 要点

- 使用 JSON 文件（JSON-only，不支持 YAML/Markdown 直接解析），`goalId`/`title`/`objective` 必填；`specVersion` 可省略，缺省 1。
- `tasks[]` 必填非空，每项包含 `taskId`、`role`（内置或角色库可解析角色）、`tier`（T0–T4）、`allowedPaths`（非空，相对路径/glob，拒绝绝对路径、`..`、空与控制字符）、`acceptance`（非空字符串或字符串数组）；可选 `dependsOn`（无自依赖/无环/去重）、`forbiddenPaths`、`maxRetries`、`optional`。
- `deadline` 可选：缺省/null 或带时区 ISO-8601；无 deadline 时 `deadlineMode` 为 `all-terminal`（全部任务终态且无可派发任务即结束），有 deadline 时到点不再派新任务，运行中阶段不强杀，完成后 `deadline_reached`。
- `stopPolicy` 可选，默认 `{ pendingAtDeadline: "skip", waitForRunning: true, shutdown: false }`；`pendingAtDeadline` 支持 `skip`/`cancel`/`keep`。
- `decisionPolicy` 可选，默认 `{ onDecisionRequired: "skip-and-record" }`（仅存储，不自动执行决策跳过）。
- `tier` 分层：T0/T1/T4 不自动衍生验证/审查；T2 工作类任务实现后自动 verifier + isolated blind reviewer（默认 1 轮回修）；T3 自动 verifier + 单层 isolated blind final reviewer（默认/硬上限 2 轮，第 3 次失败转 `needs_decision`）。

### CLI 示例

```text
node "<bridge>" goal create --project <dir> --file <spec.json>
node "<bridge>" goal list --project <dir>
node "<bridge>" goal status --project <dir> [--goal-id <id>]
node "<bridge>" goal start --project <dir> --goal-id <id> [--allow-shutdown]
node "<bridge>" goal advance --project <dir> --goal-id <id>
node "<bridge>" goal decision --project <dir> --goal-id <id> --task-id <taskId> --reason <text>
node "<bridge>" goal report --project <dir> --goal-id <id> [--format json|markdown|text]
node "<bridge>" goal --help
```

- `goal create` 只校验/落盘 Goal（`projects/goals/<projectKey>.json`），不自动入队；`goal list/status/report` 为纯读；`goal report` 默认输出 JSON，`markdown`/`text` 为固定章节（目标概览/任务与计数/验证与审查/阻塞/待确认/次日建议/产物日志/未验证/唤醒关机），不输出原始日志正文或密钥。
- `goal start` 启动或恢复 running Goal；同项目同时仅允许一个 running Goal。`goal advance` 仅推进/对账 running Goal（active 返回 `GOAL_NOT_STARTED`）。`goal decision` 把 pending/blocked 任务标为 `needs_decision` 并推进独立任务/依赖 blocked。
- 严格 verdict：自动 verifier/reviewer 的最后一条非空行需为 `GOAL_VERDICT: PASS` 或 `GOAL_VERDICT: FAIL: <reason>`；缺失/非法按失败保守处理。
- 无后台守护/定时器：deadline 到点处理和推进只在后续桥接调用（`goal start/advance/decision/report`、队列完成/对账、`queue list/status` 等）触发；系统完全空闲无调用时不会在截止瞬间主动处理/唤醒。

### 协作页 Goal 页签（只读）

- 页签顺序：概览 / Goal / 队列任务 / 固定会话 / 角色定义；Goal 页签只读查看列表（按项目分组、状态、deadlineMode、计数、更新时间、warnings）、选中 Goal 的详情与最终报告各章节；不提供 start/advance/decision/cancel/关机按钮或开关。
- 仅 Goal 页签激活时查询；存在 active/running Goal 时每 3 秒轮询，切走或终态停止；旧数据缺字段时回退推导并提示来源。

### 可选关机（默认关闭，双重门控）

- 必须同时满足：Goal Spec 中 `stopPolicy.shutdown === true` **且** `goal start` 显式传入 `--allow-shutdown`；`goal create` 不授权，`goal advance --allow-shutdown` 不会授权（返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START`）。
- 终态/`finalReport` 先持久化再调用钩子；使用固定绝对路径 argv（Windows `shutdown.exe`；Linux `systemctl poweroff --no-wall`；macOS/其他 `unsupported`）；支持 `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1` 仅记录 `dry_run` 不实际关机；at-most-once，崩溃 pending 恢复标 failed 不重试。
- 真实关机未在实机验证（测试全程 dry-run/注入 runner）；不要在未确认时执行真实关机。`waitForRunning=false` 与 `decisionPolicy` 仍仅存储。

### Worktree（M5 规划中）

- 后续 M5 计划增加可选 worktree 并行模式：默认 `shared` 保持现状，显式启用；并行度默认 `auto`（建议 1–3，用户可覆盖，Goal Runner 硬上限 3）；managed local worktree + 任务分支；verifier/reviewer/rework 在同一 worktree；PASS 本地合入 Goal 集成分支；Goal 完成且主工作区 clean 时自动本地合入 `main`（不 push/不发布）；冲突/决策保留 worktree 并转 `needs_decision`；人工 worktree 永不自动删；不做 PR/CI/跨机。当前尚未实现。
- 桥接器与 Skill 版本独立；Skill 文案当前未包含 Goal 说明，请以 `goal --help`、Goal 页签与 [Goal 模式设计与增量路线](../AISWITCH_GOAL_MODE_PLAN_ZH.md) 为准。

## Links

- [GitHub Issues](https://github.com/farion1231/cc-switch/issues)
- [GitHub Repository](https://github.com/farion1231/cc-switch)
