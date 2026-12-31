# AIswitch+ Goal 模式（夜间自动推进）设计与增量路线

- 状态：**设计已完成；M1–M5 已实施并验收通过（代码）；外部运行副本已部署 1.18.1；4.0.65.6 已发布；4.0.65.7 补丁待发布**（见 1.3）
- 日期：2026-12-31
- 适用范围：AIswitch+ 协作代理（当前队列模式）之上的 Goal 编排层；不写死应用版本号，实际版本以 `package.json`、Git 标签与发布页为准
- 关系：本文不替代现有 [协作代理队列模式（已实施）](./AISWITCH_COLLAB_QUEUE_PLAN_ZH.md)，而是在其之上规划“计划书作为 Goal、夜间自动连续推进”的上层编排能力。M1–M5 已实现并验收的部分以第 1.3、4.2–4.9 节的“已定稿/已实现”为准；后续扩展仍为建议/待确认，不代表已实现

## 1. 文档状态与定位

### 1.1 一句话目标

在现有协作队列与固定 Pi Worker 之上增加 **Goal 编排层（Goal Runner）**，实现“夜间给一份计划书作为 Goal → 自动连续推进任务 → 到达截止时间停止派发 → 等待最后一个运行中子代理完成后汇总（可选自动关机）”，不依赖 PR/CI 流程，也不默认引入 worktree 并发。

### 1.2 现状与差距

当前 AIswitch+ 协作队列模式已经具备：

- 主 Agent 只做分流，固定 Pi Worker 角色：`coder-frontend` / `coder-backend` / `coder-docs`、`explore`、`verifier`、`reviewer`、`builder`；确定性领域路由与允许/禁止路径边界；
- 同一项目同一时刻仅 1 个独占写者，只读角色可并行（默认并发上限 3）；
- `enqueue`、`priority`、`depends-on`、运行中 `append`、磁盘队列与信箱、批量完成唤醒、失败/取消/重试/超时对账、`--notify-on-done` 等；
- 固定角色 Pi 会话可跨任务保留，适合夜间连续维护。

M1–M5 完成后已经具备 Goal Spec 校验/落盘/查询、Goal 启动/推进/决策/自动派发/对账/deadline 门控/终态单次唤醒/独立锁、T0–T4 分层路由/T2-T3 自动 verifier + isolated blind reviewer/回修上限/严格 `GOAL_VERDICT`、共享报告/`goal report`、只读 Goal 页签与 Rust 只读 API、可选关机钩子（默认关闭、双重门控、dry-run）、结构化脱敏，以及可选 M5 Worktree 并行模式（默认 shared；managed worktree/任务分支、并行调度、任务隔离会话、本地合入 main 不 push、失败/冲突保留、清理安全、共享目录安全）（见 1.3）；仍然**没有/待后续**：

- 仍仅存储/未执行：`optional`、`stopPolicy.waitForRunning=false`、`decisionPolicy` 仍仅存储；`stopPolicy.shutdown` 仅在默认关闭+双重门控下可选执行，且真实关机未在实机验证（仅 dry-run/注入 runner）；
- 没有后台守护/定时器：deadline 到点处理与推进只在后续桥接调用（`goal start/advance/decision/report`、队列完成/对账、`queue list/status` 等）触发；系统完全空闲、无任何调用时不会在截止瞬间主动处理或唤醒；
- 真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实 Tauri invoke、真实关机、Linux `systemctl`/Windows `shutdown` 实机未验证；真实 Pi 模型对严格 `GOAL_VERDICT` 行的遵循度未在真实环境验证（缺失按失败保守处理）；异步 spawn error 未直接测试；
- Worktree 共享目录不自动安装依赖（`node_modules` 链接策略）；Windows junction / POSIX symlink 真实行为、跨平台 worktree 边界待实机验证；worktree 任务可能不激活主项目（已声明边界）；
- 原始 Worker 日志文件仍保留完整 stdout/stderr（未全文脱敏，结构化字段已脱敏）；
- Skill 文案仍为 1.13.0，未包含 Goal / M3 / M4 / M5 说明；主 Agent 通过本文档、`goal --help`、Goal 页签与用户手册了解能力；
- 无 PR/CI/跨机；不自动 push/release（除 Goal 完成且满足保守条件时的本地 `main` 合入，且不 push）；
- 4.0.65.6 已发布（commit `31c75093a`，发布后未关机）；CI Run `53022096625` 暴露 M5 并行锁竞态及测试问题，已在 4.0.65.7 补丁修复（桥接器 1.18.1 已部署）；**4.0.65.7（内部 4.0.65+7）待发布**，未关机（见 5.1）。

Goal 模式要解决的就是上述“编排层缺失”，而不是重写已完成的队列与角色系统。

### 1.3 实施进度（M1–M5 实际结果）

| 里程碑 | 状态 | 摘要 |
| --- | --- | --- |
| M0 设计/术语定稿 | 已完成（文档） | 本文档作为设计与增量路线依据；剩余待确认项见第 6 节 |
| M1 Goal Spec + 状态/查询最小闭环 | 已完成并验收通过（代码）；已随 M2 1.15.0 部署 | 桥接器新增 `goal create/list/status/--help`，JSON-only 校验与 `projects/goals/<projectKey>.json` 落盘 |
| M2 Goal Runner 自动派发 + 截止/停止 | 已完成并验收通过（代码）；已部署 1.15.0（后续沿用） | `goal start/advance/decision`；DAG 自动派发、队列 Goal entry 门控、deadline 门控（skip/cancel/keep）、终态单次唤醒、Goal 独立锁与对账恢复；reviewer 发现项修复后 verifier 复核通过 |
| M3 分层路由 + 审查隔离 + 熔断 | 已完成并验收通过（代码）；已部署 1.16.0（后续沿用） | T0–T4 路由；T2/T3 自动 verifier + isolated blind reviewer；回修上限（T2=1、T3=2 硬上限）；严格 `GOAL_VERDICT` 协议；隔离会话/锁/可取消；脱敏与 deadline/对账适配；reviewer 2 项必须修复后 verifier 复核通过 |
| M4 报告/关机/API/UI | 已完成并验收通过（代码）；已部署 1.17.0（后续沿用） | `buildGoalReport`/`finalReport`、`goal report`（json/markdown/text，纯读）、可选关机双重门控（默认关闭/dry-run/at-most-once）、Rust 只读 API（`get_collab_goals`/`get_collab_goal`）、协作页 Goal 只读页签（五页签序/3s 轮询/旧兼容）、结构化脱敏；reviewer 修复后 verifier 复核通过 |
| M5 Worktree 并行模式 | **已完成并验收通过（代码）；4.0.65.6 已发布；4.0.65.7 补丁待发布（桥接器 1.18.1 已部署）** | `worktree` 配置（默认 shared/false；parallelism auto 或 1–3）/ `goal start --parallelism`；managed worktree/任务分支；并行调度/allowedPaths 冲突；任务级会话隔离；越界 staging 阻断；PASS 合入 integration；保守 main 合并（全 done + clean + baseRef）；失败/冲突保留；共享目录校验/cleanup 安全；`collabWorker.test.ts` 140 passed；reviewer 5 项阻塞修复并复核；后续 4.0.65.7 补丁修复并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`）与 CI 测试，141 passed ×2/M5 auto ×10；真实大仓库/Pi 并发/GUI/关机未验证 |

**M1 已实现范围**

- 版本（M1 历史）：仓库规范源 `src-tauri/src/commands/collab_worker.js` 的 `BRIDGE_VERSION` 升至 `1.14.0`；`src-tauri/src/commands/collab.rs` 同步 `BRIDGE_VERSION = "1.14.0"`，`SKILL_VERSION` 保持 `1.13.0`（Skill 文本本次未增加 goal 说明）。M1 验收时外部运行副本仍为 1.13.0、未部署 1.14.0；**M2 已整体部署 1.15.0（包含 M1）**。
- 命令（JSON stdout；失败返回 `{ok:false, code, error}` 风格，退出码 2）：
  - `goal create --project <dir> --file <spec.json>`
  - `goal list --project <dir>`
  - `goal status --project <dir> [--goal-id <id>]`
  - `goal --help`
- Goal Spec：**JSON-only**（不做 YAML/Markdown 解析）。`goalId`/`title`/`objective` 必填；`deadline` 可选（缺省/null/带时区 ISO-8601；无截止时输出 `deadlineMode: "all-terminal"`，但 M1 不做自动完成判断）；`tasks[]` 必填非空，每项含 `taskId`、`role`（内置或自定义可解析角色）、`tier`（T0–T4，仅校验/存储）、`dependsOn`（存在性/无自依赖/无环/去重校验）、`allowedPaths`（非空，相对路径/glob，拒绝绝对路径、`..`、空与控制字符）、`forbiddenPaths`（可选）、`acceptance`（非空字符串或非空字符串数组，规范化为数组）、可选 `maxRetries`/`optional`。`stopPolicy` 可选，默认 `{ pendingAtDeadline: "skip", waitForRunning: true, shutdown: false }`；`decisionPolicy` 可选，默认 `{ onDecisionRequired: "skip-and-record" }`（仅存储不执行）；未知扩展字段保留兼容。M1 校验还包含 `specVersion`（默认 1）、任务上限 500、goalId/taskId 安全 slug（≤64 字符）、标题/目标长度上限等。
- 状态落盘：`projects/goals/<projectKey>.json`（单项目多 Goal，结构 `{ version: 1, project, goals: [...] }`；子目录避免与现有 `projects/*.json` Worker 扫描/自定义角色冲突）。Goal 初始 `status: "active"`；Task 初始 `status: "pending"`，并含 `queueId/jobId/attempts/evidence/summary/error/decision/skipReason/blockedReason/startedAt/finishedAt/updatedAt` 等字段。
- 幂等与保护：同 `goalId` 同 `specHash` 幂等返回 existing（不重复创建）；同 `goalId` 不同 spec 返回 `GOAL_CONFLICT` 不覆盖；损坏/未知版本返回 `GOAL_STATE_CORRUPT` / `UNSUPPORTED_GOAL_STATE_VERSION` 不覆盖。
- 主要校验错误码：`INVALID_GOAL_SPEC`、`UNKNOWN_ROLE`、`DUPLICATE_TASK_ID`、`DEPENDENCY_NOT_FOUND`、`DEPENDENCY_CYCLE`、`INVALID_PATH_PATTERN`、`INVALID_DEADLINE`、`INVALID_GOAL_ID` / `INVALID_TASK_ID`、`GOAL_STATE_CORRUPT`、`UNSUPPORTED_GOAL_STATE_VERSION`、`GOAL_NOT_FOUND`、`GOAL_ID_REQUIRED`、`GOAL_EXISTS` / `GOAL_CONFLICT`、`GOAL_FILE_REQUIRED`、`GOAL_SPEC_READ_FAILED`、`GOAL_STATE_WRITE_FAILED`、`INVALID_GOAL_ACTION` 等（以实际实现/日志为准）。
- **M1 明确不做**：自动派发/调度/唤醒、任务状态变更命令、`reconcileQueue`、UI、截止/关机执行、tier 路由/审查隔离、自动入队/写队列/信箱/job/lock/project/AGENTS/CLAUDE、部署外部桥接器。

**M1 验证结果**

- verifier 验收通过：`node --check`；`collabWorker.test.ts` 67 passed（首次整套运行观察到 1 个既有队列重试瞬时超时，隔离/整套重跑通过）；`cargo fmt --check`；`cargo check --locked --lib` 63 warnings / 0 error；`cargo test --locked --lib collab` 25 passed；`git diff --check` 通过。
- 临时 `AISWITCH_COLLAB_DIR` 下真实 CLI 冒烟 24/24 通过；确认 `goal` 命令无 queue/mailbox/jobs/lock/project/AGENTS 副作用，纯读取不改变状态文件 mtime；外部 1.13.0 运行副本未被修改。
- 当前工作区既有改动保留，未 commit/push/发布；Linux NAS/其他轮次未在本轮重跑。
- 观察项：`collabWorker.test.ts` 首次整套运行的 1 个既有队列重试瞬时超时已记录为测试稳定性观察，不是 M1 新增失败；如后续复现再单独排查。

**M2 已实现范围**

- 版本与部署：`collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.15.0"`；`SKILL_VERSION` 保持 `1.13.0`（Skill 文本仍无 goal 说明，未改）。**外部真实运行副本已部署 1.15.0**：215,963 字节，SHA256 `7e19fc19602a834d7048b38d4a7ab2a7058a430f14865bc23cb1b53959fd40fd`，`--version` 为 1.15.0，仓库规范源与外部副本一致。
- 新增命令（M1 的 `goal create/list/status/--help` 保留；M1 契约不变：`goal create` 仅写 `projects/goals/<projectKey>.json` 不自动入队，`goal list/status` 纯读不写文件）：
  - `goal start --project <dir> --goal-id <id>`：启动或恢复 running Goal（`active`→`running`）；已终态返回 `GOAL_ALREADY_FINISHED`；同项目同时只允许一个 running Goal，冲突返回 `GOAL_RUNNING_CONFLICT`。
  - `goal advance --project <dir> --goal-id <id>`：仅推进/对账 running Goal；对 `active` 返回 `GOAL_NOT_STARTED`。
  - `goal decision --project <dir> --goal-id <id> --task-id <taskId> --reason <text>`：把 pending/blocked 任务标为 `needs_decision` 并推进依赖 blocked/独立任务继续；running/done 等非法状态报错。
- Goal 状态：`active`（初始未启动）/`running`/终态 `completed`（全部任务 done）/`completed_with_issues`（全部终态但存在 failed/cancelled/skipped/blocked/needs_decision）/`deadline_reached`（deadline 停止后运行中任务完成）。
- Task 映射：Goal task `pending`（未入队，或队列 pending 且无 jobId，保留 queueId）/`running`（队列 running 或已有 jobId）/`done`/`failed`/`cancelled`；依赖为 failed/cancelled/skipped/blocked/needs_decision 时依赖任务转 `blocked`；Goal task 为 running 但队列/job 丢失时转 `failed`（不重复派发）；队列 pending Goal entry 映射保持 pending（不误标 running）。
- DAG/自动派发：只派发 `pending` 且所有 `dependsOn` 为 done 的任务；复用现有队列（独占锁/只读并行上限）。Goal entry 携带 `goalId`/`goalTaskId`、`noWake: true`、`notifyOnDone: false`，不触发普通逐条/批量唤醒，不参与队列自动重试；`queue retry` 对 Goal entry 返回 `GOAL_RETRY_UNSUPPORTED`；`queue cancel` pending Goal entry 后推进 Goal 状态/终态唤醒；`queue list/status` 等 reconcile 路径可恢复/派发已有未过期 pending Goal entry。
- deadline：可选；无 deadline 时 `deadlineMode: "all-terminal"`，所有任务终态且无可派发就绪任务即结束（不死循环）；到点不再派新任务。`pendingAtDeadline`：`skip` → `skipped` 并取消队列 pending；`cancel` → `cancelled` 并取消队列 pending；`keep` → 保持 pending 且队列 entry 标记 blocked/parked（`goalDeadlineKept`，不派发、不影响普通队列批量唤醒）。运行中任务不强杀；若还有运行中任务，Goal 保持 `running` 并记录 `deadlineReachedAt`/`stopping`，最后一个完成后进入 `deadline_reached`。队列 `dispatchQueue` 对 Goal entry 检查 Goal running 且未过期（防 deadline race），普通非 Goal entry 行为不变。
- 唤醒：Goal 中间任务不逐条/批量唤醒；Goal 终态只唤醒一次，最终唤醒包含 goalId/状态/任务计数/失败-阻塞-决策摘要/日志路径；占位 `wakeStatus: "pending"`/`finalizePendingStatus` 持久化后再发送，重复 start/对账不重发；若进程恰在唤醒发送中崩溃，恢复标记 wake failed 不重发（at-most-once，可能丢失一次通知，列为风险）。
- 锁/并发：Goal 使用独立锁（与队列锁分离，具体路径以实现为准）；仅在锁不存在/pid 死亡/文件损坏时接管，取消 30s 强抢；`goal create` 也加锁，busy 返回 `GOAL_LOCK_BUSY`（约 3s 等待）；死锁可接管清理；`goal list/status` 保持无锁纯读。同项目多 Goal 仅允许一个 running；重启/对账/Goal task 丢失/未入队恢复幂等、不重复派发；`goal start` 可恢复 running Goal。
- reviewer 审查修复（已复核）：实现后 reviewer 提出 2 个必须修复项 + 建议项，均已修复并由 verifier 复核通过；修复覆盖 keep 队列 parked/普通批量唤醒不抑制、重启 pending Goal entry 自动派发、pending 状态映射、deadline 最新快照、锁/唤醒占位、`goal create` 加锁、cancel/retry 边界、advance/help 对齐。
- **M2 明确不做/仅存储**：`tier` 仅 metadata（无 T0–T4 路由/盲审/隔离/轮次熔断，M3）；`stopPolicy.waitForRunning=false`、`stopPolicy.shutdown=true`、`decisionPolicy` 仅存储（不执行不同等待方式/不自动关机/决策跳过由 `goal decision` 显式记录实现）；`maxRetries`/`optional` 仅保存不自动重试/无特殊 optional 语义；无 UI；无 worktree/PR/CI/跨机；不自动 commit/push/release；**无后台守护/定时器**——deadline 到点处理/推进只在后续桥接调用（`goal start/advance/decision`、队列完成/reconcile、`queue list/status` 等）触发，系统完全空闲无调用时不会在截止瞬间主动处理/唤醒；无自动返工；Skill 文案未更新（1.13.0），主 Agent 通过文档/`goal --help` 了解命令。

**M2 验证与部署结果**

- 最终 `collabWorker.test.ts` **82 passed / 0 failed**（修复新增 6 项测试：keep parked/batch wake、restart pending Goal entry via start/queue list、deadline final snapshot、locks/create lock、advance active/retry reject、queue cancel advance）。
- `cargo fmt --check`、`cargo check --locked --lib`（63 warnings / 0 error）、`cargo test --locked --lib collab`（25 passed）、`git diff --check`、`node --check` 通过。
- 临时 CLI 冒烟：外部副本 1.15.0 单任务 Goal `start` 自动派发 → `completed`，wake 恰好 1 条；真实项目只读 `goal list` 返回空且无副作用。
- 当前工作区既有改动保留（工作区 100 项状态未变），未 commit/push/发布；外部真实运行副本已部署 1.15.0，仓库规范源与外部副本一致。

**M3 已实现范围**

- 版本与部署：`collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.16.0"`；`SKILL_VERSION` 保持 `1.13.0`（Skill 文案仍无 goal/M3 说明，未改）。**外部真实运行副本已部署 1.16.0**：253,074 字节，SHA256 `053395c3d5503da3f33a59bdac7c3af6d0d9cfc5fc75b1d9778b4c8bf9bc1b7e`，`--version` 为 1.16.0，仓库源与外部副本 hash 一致，无新备份。
- 命令保持：M1 `goal create/list/status/--help`（`create` 只写 goal state 不自动入队；`list/status` 纯读）；M2 `goal start/advance/decision`（`start` 启动/恢复；`advance` 仅 running 推进/对账，active 返回 `GOAL_NOT_STARTED`；`decision` 标 `needs_decision`；同项目单 running Goal；锁/重试/cancel 边界保持）；`goal --help` 新增 M3 路由/verdict/限制说明。
- **Tier 路由**：工作类角色 `coder`/`coder-frontend`/`coder-backend`/`coder-docs`/`builder` 在 T2/T3 自动进入阶段；显式 `explore`/`verifier`/`reviewer` 任务与 T0/T1/T4 不自动衍生阶段、不回修（T0/T1/T4 cap 0；T0/T1/T4 保持 M2 failed/cancelled 语义）。
- **T2**：实现完成 → 自动 verifier → isolated reviewer（隔离盲审）；默认最多 1 轮回修；PASS 后父任务才 done/才放行依赖。
- **T3**：实现 → verifier → 单层 isolated blind final reviewer；默认/硬上限 2 轮回修；第 3 次失败转 `needs_decision`，依赖 blocked、独立任务继续；最终 Goal `completed_with_issues`。
- **回修上限**：T0/T1/T4=0；T2=1；T3=2 硬 cap；`maxRetries > 0` 时取 `min(maxRetries, tierCap)`；T3 绝不超过 2 轮；原实现/回修队列 failed/cancelled、verifier/reviewer FAIL、缺失 verdict 均触发回修或触顶；不无限重试。
- **判定协议**：自动 verifier/reviewer brief 要求最终输出**最后一条非空行**为严格 `GOAL_VERDICT: PASS` 或 `GOAL_VERDICT: FAIL: <reason>`（大小写不敏感、允许首尾空白；FAIL 支持 `: / ： / - / — / 空白` reason；拒绝 `PASS/FAIL`、`PASS or...`、尾随说明、前缀文本）；brief 示例放在 fenced code block；解析只读**最后一次有效尝试最终 stdout 尾部** `finalOutputTail`（8000 字符，已脱敏）优先，不再扫描完整 job log/历史 fallback；旧任务无 tail 时才回退 summary/tail；缺失判定按失败保守处理。
- **盲审/隔离**：自动 reviewer entry `isolated: true`、`accessMode: read-only`；一次性随机 UUID sessionId，不读写固定 reviewer state，不占固定锁；使用隔离锁 `reviewer__isolated__<jobId>` 并在 `resolveRunnerTarget`/queue cancel/释放/reconcile 全路径一致（运行中 isolated reviewer 可被取消/终止、锁无残留、固定 state 不变）；盲审 brief 只含 Goal objective/原任务描述/验收/允许路径/审查范围/上一轮 verifier/reviewer 失败 reason 摘要；**不含实现者 summary/自我证明/固定会话上下文/完整 evidence**；工具仅只读；T3 final 单层；跨模型未新增外部集成（仅会话/上下文隔离）。
- **状态字段**：Goal task 新增/维护 `phase`、`round`、`reworkCount`、`verification`、`review`、`lastVerdict`、`implementation`、`lastFailure`、`reworkPending`、`reworkHistory`、`verificationHistory`、`reviewHistory`；`finalReport` 与终态 wake 包含 tier、轮次、verdict/验证审查摘要；自动队列 entry 带 `goalId`/`goalTaskId`/`goalPhase`/`goalRound`/`isolated`。
- **脱敏**：`redactGoalSensitive`/`redactGoalText` 覆盖 stage error/summary、verification/review reason、history、decision、`finalReport`、`finalOutputTail`、job summary/error（结构化字段）；原始 Worker 日志文件仍保留完整 stdout/stderr（未全文脱敏，列为边界）。
- **deadline/对账/唤醒**：到点不派新 verifier/reviewer/rework，运行中阶段不强杀，完成后 `deadline_reached`；deadline final resync 后再次 apply pending 策略（避免 `deadline_reached` 残留 pending reviewing）；重启按 phase/round 对账已有 pending verifier/reviewer/rework/isolated entry，不重复派发且补齐 `reworkHistory`；同步 launch 失败路径推进 auto 阶段到 `needs_decision`（异步 child error 仅代码审查未故障注入）；终态仍仅一次唤醒（at-most-once 占位边界保留）；M1/M2 契约与非 Goal 队列回归保持。
- **仍仅存储/未做**：`optional`、`stopPolicy.waitForRunning=false`、`stopPolicy.shutdown=true`、`decisionPolicy` 仍仅存储（不执行特殊 optional/不同等待方式/自动关机/决策自动跳过——决策跳过由显式 `goal decision` 记录）；无后台守护/定时器（deadline 仍依赖后续桥接调用触发）；无 UI（M4）；无自动 commit/push/release；无 worktree/PR/CI/跨机；真实 Pi 模型对严格 verdict 行遵循度未在真实环境验证（缺失按失败保守）；异步 spawn error 未直接测试。

**M3 验证与部署结果**

- 首轮 verifier 94 passed；reviewer 提出 2 项必须修复（`GOAL_VERDICT` 解析误判、isolated reviewer 取消锁不匹配）+ 建议项；修复后最终测试 **103 passed / 0 failed**（新增 9 项：strict final verdict、isolated cancel/lock、T3 reviewer 2 轮触顶、auto stage deadline cancel/keep、decision pending/running、restart reviewer/rework history、敏感脱敏、launch failure 推进、fallback 旧 PASS 忽略）。
- `cargo fmt --check`、`cargo check --locked --lib`（63 warnings / 0 error）、`cargo test --locked --lib collab`（25 passed）、`node --check`、`git diff --check` 通过。
- 临时 CLI 冒烟：1.16.0、`goal --help` M3 说明、create/status/list/advance 无副作用；部署后外部副本冒烟：T1 Goal 自动派发 → completed，T2 Goal 自动 coder → verifier → mock PASS isolated reviewer → completed，mock wake 各 1 次；真实项目只读 `goal list` 返回空且无副作用；外部副本 hash 与仓库源一致。
- 当前工作区既有改动保留，未 commit/push/发布。

**M4 已实现范围**

- 版本与部署：`collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.17.0"`；`SKILL_VERSION` 保持 `1.13.0`（Skill 文案仍无 Goal 说明，未改）。**外部真实运行副本已部署 1.17.0**：293,819 字节，SHA256 `677fa007b0fbc4ca26834053262bb1364663a10c139ca6bc666056c4f4978d86`，`--version` 为 1.17.0，与仓库源一致，无新备份。
- **共享报告**：`buildGoalReport`/`finalReport` 顶层字段：`reportVersion`、`final`、`goalId`、`title`、`objective`、`status`、`startedAt`、`finishedAt`、`deadline`、`deadlineMode`、`stopPolicy`、`decisionPolicy`、`taskCounts`、`tasks`、`verification`、`review`、`blocked`、`needsDecision`、`nextSteps`、`artifacts`、`unverified`、`wake`、`shutdown`；确定性 `nextSteps`；脱敏/截断；兼容旧状态；终态唤醒与报告一致。
- **`goal report`**：`goal report --project <dir> --goal-id <id> [--format json|markdown|text]` 纯读（默认 `json`；非终态 `final:false` 进度报告，终态 `final:true` 与 `finalReport` 对齐；Markdown/Text 固定章节：目标概览/任务与计数/验证与审查/阻塞/待确认/次日建议/产物日志/未验证/唤醒关机；不输出原始日志正文/密钥；错误退出码 2）。
- **可选关机钩子**：默认关闭；双重门控 `stopPolicy.shutdown === true` **且** `goal start --allow-shutdown` 显式授权（持久化 `shutdownAuthorizedAt`；`goal create` 不授权；`goal advance --allow-shutdown` 返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START` 不授权；重复 start/恢复保留授权）；终态/`finalReport` 先持久化再调用钩子；`shutdown.status` 包括 `not_requested`/`not_authorized`/`pending`/`requested`/`dry_run`/`failed`/`unsupported`/`skipped` 等；at-most-once，崩溃 pending 恢复标 failed 不重试；固定绝对路径 argv（Windows `%SystemRoot%\System32\shutdown.exe /s /t 60`；Linux `/usr/bin/systemctl` 或 `/bin/systemctl` `poweroff --no-wall`；macOS/其他 `unsupported`；`shell:false`、`windowsHide`、timeout）；`AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1` 仅记录 `dry_run` 不 spawn；真实关机从未执行（测试全程 dry-run/注入 runner）。
- **Rust Tauri API（只读）**：`get_collab_goals` 扫描 `projects/goals/*.json`，无 Worker 项目也列出、排序、camelCase、损坏/未知版本 warnings 脱敏、跳过 symlink、不写文件，返回 `{projects, warnings}`；`get_collab_goal(project, goalId)` 调用桥接器 `goal status`，返回完整 goal（合并 wrapper 的 `deadlineMode`，缺失按 deadline 推导；旧桥接器提示更新）；`lib.rs` 已注册；无 mutation API。
- **协作页 Goal 只读页签**：页签顺序：概览、Goal、队列任务、固定会话、角色定义；Goal 列表按项目分组、状态徽标/deadlineMode/计数/updatedAt、warnings/空状态/加载错误重试/手动刷新；仅 Goal 页签激活时查询，有 active/running Goal 时每 3 秒轮询，切走/终态停止；选中 Goal 才加载详情（不并发全部）；详情展示 objective/stopPolicy/decisionPolicy/deadlineMode（缺失回退推导）/任务字段/phase/round/reworkCount/lastVerdict/verification/review/decision/blockedReason/skipReason/summary/error/logPath/reportPath/evidence（折叠）/finalReport 各章节；列表转终态时主动补拉详情；旧 finalReport 缺 shutdown 时回退 goal.shutdown/stopPolicy 并提示 fallback 来源；**只读**，无 start/advance/decision/cancel/关机按钮或开关；8 语言新增 121 个 `collab.goal*` keys 对齐（Goal 相关共 129 keys，0 miss/0 extra）。
- **脱敏**：M4-A 状态/报告/队列/job 结构化字段脱敏；`goal status` 输出层深脱敏/截断（不改状态文件）；Rust warnings 脱敏；Worker 原始日志文件仍保留完整 stdout/stderr（未全文脱敏，已声明边界）；盲审 brief 仅带失败 reason 摘要、不含实现者 summary；M4 reviewer 修复项已复核。
- **M4 仍仅存储/未做**：`waitForRunning=false`、`decisionPolicy`、`optional` 仍仅存储；真实关机未在实机验证（仅 dry-run/注入 runner，绝不执行）；Linux systemctl/Windows shutdown 实机未验证；真实桌面 GUI、真实 Tauri invoke 未验证；无后台守护/定时器；无 M5 Worktree；无 PR/CI/跨机；不自动 commit/push/release；Skill 1.13.0 未更新 Goal 文案。

**M4 验证与部署结果**

- M4-A/B/C 实现完成；reviewer 修复后端/前端项后 verifier 复核通过；部署外部运行副本 1.17.0（hash/大小见上）。
- `collabWorker.test.ts` **114 passed**（一次既有队列优先级 batch wake flake 重跑通过，观察项）；Goal UI 测试 67 passed（`CollabAgentPage` + `CollabGoalPanel`）；`pnpm typecheck` 通过；`tests/config/localeParity.test.ts` 仍有既有 2 项无关失败（德语 grooroute/既有缺失键），本轮 Goal keys 0 缺失/0 多余；Rust `cargo fmt --check`、`cargo check --locked --lib`（63 warnings / 0 error）、`cargo test --locked --lib collab`（29 passed）、`git diff --check` 通过。
- 未运行前端全量（历史 6388 项中 6 项既有失败）、未构建安装包、未真实桌面 GUI/真实 Tauri invoke/真实关机验证；外部副本 1.17.0 冒烟（dry-run）：`goal report` json/md/text 纯读、T1/T2 Goal 自动派发完成/`report final:true`、未真实关机。

**M5 已实现范围**

- **版本与部署**：`collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.18.0"`；`SKILL_VERSION` 保持 `1.13.0`（Skill 文案仍无 Goal/M5 说明，未改）。外部真实运行副本已部署 1.18.0：400,118 字节，SHA256 `1ff26eb592bbb9c66ebb726dc4a979a04b2a62f5cf3d19dcdeb08e6275b6e6da`，`--version` 为 1.18.0；CLI 冒烟 worktree 配置/parallelism/非法 sharedDirectories 拒绝/report 纯读通过。
- **Goal Spec `worktree` 对象**：可选；`enabled` 默认 `false`（缺省/false = shared 原行为）；`parallelism` 为 `"auto"` 或 1/2/3（默认 `"auto"`；实际 `effectiveParallelism`：auto→硬上限 3，整数按值，shared→0）；`baseRef` 默认 `main`（安全分支名校验）；`mergeToMain` 默认 `true`；`sharedDirectories` 默认 `["node_modules"]`（相对目录，拒绝绝对/UNC/`..`/通配元字符/`.git`/任意 `target` 段/控制字符；仅源存在且 realpath 安全时创建 junction/symlink，不复制 `.env`/密钥；排他写入 `.git/info/exclude` 仅成功后写入并在清理时回滚；不自动安装依赖）。
- **`goal start --parallelism auto|1|2|3`**：可覆盖并持久化并行度值（仅 `start`；`advance` 拒绝 `GOAL_PARALLELISM_ONLY_FOR_START`；非法值 `INVALID_GOAL_PARALLELISM`；非 worktree 返回 `WORKTREE_NOT_ENABLED`）；`goal create` 不建树/不覆盖；`goal status`/`goal report`/`finalReport` 包含 worktree/并行/冲突等待/合并摘要。
- **Preflight**：项目必须是 git 仓库根；主工作区 clean（含未跟踪；不 stash/不自动提交用户改动，dirty 返回 `WORKTREE_REQUIRES_CLEAN_TREE`）；本地 `baseRef` 存在。managed 目录 `~/.aiswitch-collab/worktrees/<projectKey>/<goalId>/`；集成分支 `aiswitch/<goalId>/integration` + 任务分支 `aiswitch/<goalId>/task-<taskId>`；每个任务 worktree 从 integration 当前 tip 创建；所有阶段（实现/verifier/reviewer/rework/显式只读）在任务 worktree cwd 执行；完成/失败/取消规则保留/清理仅 managed；人工 worktree 永不自动删；成功清理前先安全解除共享目录 junction/symlink（realpath/managed root 校验，避免伤及主仓库）；失败/取消/needs_decision/冲突保留 worktree/分支；清理失败报告 `cleanupFailed`/nextSteps。
- **并行调度与互斥**：多个无依赖、无 `allowedPaths` 冲突的任务可并行（受 `effectiveParallelism` 限制；auto=3 硬上限；1 等价串行）；allowedPaths 前缀/通配/大小写/POSIX 保守冲突检测，冲突任务等待不占 lane；shared exclusive 与 worktree exclusive 项目级原子互斥（direct `send` 也走 registry/gate；多 worktree 可并行；只读/isolated 不误阻）；Goal 锁竞争等待 + pending-advance/drain 不丢推进。
- **会话隔离**：所有 worktree job 与 isolated reviewer 使用每 job 一次性 UUID sessionId，不读写固定角色 state；shared 普通任务保持固定会话/role state；`append` 复用本 job sessionId；取消/失败/异常一致；worktree 任务不更新固定 role state（结果/历史通过 Goal/job/日志查看）。
- **任务变更/越界阻断**：仅 `git add` allowedPaths 内文件；提交前 staged/commit diff/rename 校验；越界/forbidden 文件（含任务自行提交）→ 不提交/不合入，转 `needs_decision` 保留 worktree/分支并记录文件，依赖 blocked，独立任务继续；不删除越界未跟踪文件。
- **合并**：任务 PASS 后在 Goal 锁下本地 commit + merge 到 integration（固定 git identity 不改全局），冲突 abort→`needs_decision` 保留；Goal 终态保守策略：仅**全部任务 done 且主工作区 clean 且位于 baseRef** 时自动本地 `git merge --no-ff` 合入 `main`（本地 commit，不 push/不发布），成功后清理 integration/task worktree/branch；有 failed/cancelled/skipped/blocked/needs_decision 或 dirty/非 baseRef/main 冲突时保留 integration 并记 `needs_decision`/`awaiting_merge`（`mergeToMain:false` 保留 integration 等待手动），不破坏 main；deadline 不强杀运行中任务、不新建/不派 pending，完成后按策略收尾；重启对账多任务 worktree 不重复建/派发/提交/合并；目标 worktree 任务可能不激活主项目（已声明边界）。
- **M5 未验证/限制**：真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实关机未验证；无后台守护/定时器；共享目录不自动装依赖（`node_modules` 链接策略）；Windows junction / POSIX symlink 真实行为需实机确认；不做 PR/CI/跨机；不 push/发布。

**M5 验证与部署结果**

- `collabWorker.test.ts` **140 passed**（M5 新增 22 项 + 会话隔离/阻塞修复测试；verifier 首轮发现同角色并行固定会话/role state 竞争已修并复核；reviewer 5 项阻塞：清理安全/`git add -A` 越界/exclusive 互斥/Goal 锁竞争/`sharedDirectories` 校验，已修并复核）。
- `pnpm typecheck`、`cargo fmt --check`、`cargo check --locked --lib`、`cargo test --locked --lib collab`（29 passed）、`git diff --check` 通过；外部副本 1.18.0（400,118 字节，SHA256 见上）CLI 冒烟 worktree 配置/parallelism/非法 sharedDirectories 拒绝/report 纯读通过。
- 未验证：真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实关机；无后台守护/定时器；共享目录不自动装依赖；无新备份。

**4.0.65.7 补丁（M5 并行锁竞态修复）**

- 4.0.65.6 已发布（commit `31c75093a`）后，CI Run `53022096625` 暴露 3 项失败：`M5 auto parallelism` 超时（真实运行时竞态）、`M5 parallel deadline` 测试 fixture 漏 `TASK_SLOW`/余量不足、macOS `pi_packages` 测试 `/var` vs `/private/var` 断言问题。
- **Root cause（锁竞态）**：Goal/exclusive 锁先创建空文件再写 JSON；其他并行完成进程读到空/不完整锁会误判 stale 删除，多个进程并发进入 `advanceGoalLocked` 导致状态更新丢失（例如 `t3` done/merged 而 `t1`/`t2` 卡 `running`）。
- **修复**：新增 `PARTIAL_LOCK_GRACE_MS = 5000`；`acquireGoalLock`/`withExclusiveGate` 对新鲜空/半写锁等待并视为占用，旧空锁可回收；新增空锁回归测试；默认 shared 模式行为不变。
- **测试修复**：`M5 parallel deadline` 补 `TASK_SLOW`，设置 `MOCK_PI_SLOW_MS=5500`、deadline +4000ms（仅测试 fixture）；macOS `pi_packages` 断言两边 `fs::canonicalize`（测试兼容，不改生产逻辑）。
- **版本/部署/验证**：桥接器 `collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.18.1"`，Skill 仍 `1.13.0`；外部真实运行副本已部署 1.18.1：389,044 字节，SHA256 `b0cfc1c5effbbd6ba61751038c56fd8c5cb0ecb9d1e032875e6a19e2216c4c5e`，`--version` 为 1.18.1，`PARTIAL_LOCK_GRACE_MS=5000` 存在；CLI 冒烟 worktree config/report 纯读/非法 `sharedDirectories:["*"]` 拒绝/advance active 错误通过；真实状态无 Goals/worktrees。`collabWorker.test.ts` **141 passed**（连续两次）、M5 auto 单测连续 10 次通过、`commands::pi_packages::tests` 10 passed、`collab` 29 passed、`cargo clippy --all-targets -- -D warnings ...` 0 error、`cargo fmt --check`、`cargo check --locked --lib`、`pnpm typecheck`、`pnpm format:check`、`git diff --check` 通过。
- **CI 状态**：Run `53022096625` 中 Ubuntu/Windows backend、两项 Frontend Tests、typecheck/format/knip/build 已通过；剩余 3 项已修复，**仍需 4.0.65.7 推送后由新 CI 确认**，不写成 CI 已全绿。
- **边界**：真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实关机未验证；`4.0.65.7`（内部 `4.0.65+7`）尚未打包/发布、未关机；不写成已发布/已关机。

## 2. 需求与目标 / 非目标

### 2.1 用户场景

参考 2026-12-30/31 夜间自动推进：用户在夜间给出一份计划书作为 Goal，系统从约 00:15 推进到早上 07:00；过程中无需用户实时在场：

- 系统按依赖连续自动推进任务；遇到需要用户选择/决策的问题直接跳过并记录为待确认，不阻塞其余可独立执行的任务；
- 到达截止时间（如 07:00）后不再派发新任务；若仍有运行中的子代理，等其完成唤醒后再汇总并停止，不重试、不自动派下一项；
- 无论完成多少，最终输出固定格式汇总；可选自动关机（默认关闭，需显式开启）。

### 2.2 目标

1. **Goal 清单与状态落盘**：计划书可转换为结构化 Goal Spec，任务状态、依赖、证据、决策项持久化。
2. **依赖 DAG 自动派发**：Goal Runner 复用现有队列自动把就绪任务入队/派发；主 Agent 不再逐任务醒来接力。
3. **最小唤醒**：仅在需要用户决策/阻塞、整个 Goal 完成、到达截止时间且最后一个运行中子代理完成、发生不可恢复失败/需要授权时唤醒主 Agent。
4. **可重启续跑**：重启后对账 Goal/队列/运行中 job，幂等继续，不重复派发已完成任务。
5. **分层减负**：按 T0–T4 路由轻重任务，小任务不套重型审查/全仓回归。
6. **隔离子会话审查**：实现与审查上下文分离，避免自审上下文污染（与现有固定会话兼容方式待设计）。
7. **最终报告与可选关机钩子**：输出任务/测试/构建/阻塞/待确认/次日建议清单；关机钩子默认关闭、显式 opt-in。
8. **不破坏现有模式**：`single`/`queue` 现有行为、角色权限、队列语义保持不变，Goal 模式作为上层可选编排。

### 2.3 非目标 / 暂不做

- **PR 相关**：不做 Draft/Ready PR、PR 评论、PR/CI 收口、自动合并、跨模型 PR 审；用户当前没有 PR 需求。
- **worktree 并发**：不默认做 worktree、常驻 worktree、24 小时清理/赛马双树；未来多线并行再单独设计可选临时树。
- **Orca Bot 连接器/移动端/重型 UI**：不引入外部 Bot 或桌面 IDE 连接器。
- **跨电脑/跨机器调度**：不做 Alma 式跨机 Lead；NAS/本机单工作区优先。
- **自动 commit/push/release**：提交、推送、发布仍保持用户显式决定；Goal 模式只自动改工作区与运行验证。
- **默认自动关机**：只有用户显式开启才执行关机；默认关闭。
- **自动修改角色定义/权限**：Goal Runner 不绕过角色边界、独占锁与只读限制。
- **承诺夜间无人值守处理所有决策**：需要用户决策的事项按规则跳过记录为待确认，可能遗留风险，最终必须列出。

## 3. 外部工作流对比

> 以下根据当前了解与公开描述做概念对比，具体能力以各自官方说明为准；未确认功能不作为本方案的事实依据。

### 3.1 五者简述

| 方案 | 简述 |
| --- | --- |
| **git worktree** | 共享同一 `.git` 对象库，但拥有独立工作目录、分支与 index；适合隔离并行写入，但依赖/缓存/环境需初始化，最终需要 rebase/merge，成本不低 |
| **Orca** | worktree-native Agent IDE：每个任务/worktree/分支/终端，支持 Bots/Workers、共享目录、自动清理、CLI orchestration、PR/CI 等；面向高并发多 PR 开发，偏重、功能多 |
| **Orca-flow（Paul-Jeo/orca-flow）** | Orca 之上的多模型开发流程 Skill（参考版本以外部项目说明为准）；核心按任务轻重做 T0–T4 路由：T0 纯文档主会话直办；T1 小需求复用常驻小需求 worktree、每单新 Session 切短分支；T2 常规/并行自动临时 worktree（本机 ≤3 轨）、单 Worker 端到端 + 红绿自证 + 快速增量检查、Draft PR 与跨模型轻量 Diff 审并行、全仓回归交云端 CI；T3 高危先锁 Spec、可按需双树赛马、仅 1 层 final 总审、硬熔断最多 2 轮；T4 只读/巡检 0 worktree；临时树合入后 24h 冷静期且干净才清理，人工树永不自动删 |
| **Alma Lead** | 跨 Agent/跨电脑/跨工作区的 Lead 指挥模式；`lead spawn/wait/send/read/status/archive/handoff`；线程完成通过 `<lead-report>` 回报；`--isolated` 可做只带简报的盲审/独立评估；git worktree 可作为 cwd/自动折叠，跨机通过 git 传分支 |
| **我们现有队列模式** | AIswitch+ 协作代理队列（桥接器与 Skill）：主 Agent 分流，固定 Pi Worker 角色、领域路由、单独占写者/只读并行、磁盘队列/信箱、批量唤醒、依赖/优先级/append/取消/重试/超时对账；无 worktree、无 Goal Runner、无计划书状态与截止/关机持久策略 |

### 3.2 对比表

| 维度 | git worktree | Orca | Orca-flow | Alma Lead | 我们现有队列 |
| --- | --- | --- | --- | --- | --- |
| 定位 | Git 工作目录隔离机制 | worktree-native Agent IDE | Orca 上的多模型开发流程 Skill | 跨 Agent/电脑 Lead 指挥 | 单仓库固定角色队列编排 |
| 调度 | 无调度语义 | 任务/worktree/Bot/CLI 编排 | T0–T4 分层路由与流程编排 | Lead 命令驱动 spawn/wait/handoff | 队列自动派发/唤醒/依赖/优先级 |
| 隔离 | 独立工作树 | 每任务 worktree/分支/终端 | 按 tier 决定 worktree/常驻/临时/无 | `--isolated` 会话隔离、可 worktree cwd | 单工作区串行独占，只读并行；无 worktree |
| 并发 | 支持多工作树并行 | 高并发多任务/PR | T2 本机 ≤3 轨、T3 双树赛马 | 多 Agent/跨机并行 | 同一项目 1 独占写者，只读默认上限 3 |
| 上下文 | 不涉及 | 每 worktree/会话上下文 | 每单新 Session/独立审上下文 | 独立子会话/盲审/跨机传递 | 固定角色 Pi 会话持久；主 Agent 逐次醒来接力 |
| 质量审查 | 无 | 依赖流程/CI/PR | 红绿自证、跨模型 Diff 审、final 总审、熔断 | 独立评估/盲审/Lead 批量摘要 | verifier/reviewer 角色按需派发；无强制分层/隔离策略 |
| 收尾 | 需 rebase/merge | PR/CI/清理 | Draft/Ready PR、CI 收口、24h 清理 | archive/handoff/跨机分支 | 队列自动派发，结果由主 Agent 汇总；无 Goal 最终报告/关机 |
| 适合场景 | 多分支并行或高风险试验 | 高并发多 PR 开发 | 多模型分级开发与 PR 交付 | 跨 Agent/跨机协作指挥 | 单仓库夜间串行维护与自动推进 |

### 3.3 借鉴 / 不借鉴

- **git worktree**：
  - 借鉴：隔离并行写入的边界清晰；可选临时树适合未来多线并行/双树验证。
  - 不借鉴（当前默认）：单仓库夜间串行模式暂不需要默认 worktree；依赖初始化、rebase/merge 与清理成本高，且会与固定工作区/未提交改动管理复杂化。
- **Orca**：
  - 借鉴：任务/worktree/终端一体的编排思路、CLI orchestration、自动清理边界。
  - 不借鉴：重型 IDE/Bot/PR/CI 全套；用户当前无 PR 需求、单仓库串行，引入成本大于收益。
- **Orca-flow**：
  - 借鉴：T0–T4 分层路由、轻量任务减负、Worker 红绿自证、快速增量检查、独立审、硬熔断最多 2 轮、临时树冷静期清理（未来可选 worktree 时参考）。
  - 不借鉴：PR/CI 收口、worktree 并发/常驻树、云端 CI 全仓回归作为默认路径、重度 Bot/UI；适配为我们“无 PR、单仓库串行/Warm 工作区”的版本。
- **Alma Lead**：
  - 借鉴：Lead 批量摘要、隔离子会话/盲审、清晰交付/交接、统一 `wait/send/status` 生命周期思路。
  - 暂不借鉴：跨电脑/跨机器调度、重型外部工具依赖；当前本地协作桥接器已足够。
- **结论**：Orca 解决高并发执行环境，Alma 解决跨 Agent/跨机器指挥；我们最该补的是**把计划书变成可持久化、自动调度、带截止时间/停止策略/决策跳过与最终汇总的 Goal Runner**。现有队列、固定角色、依赖/唤醒已完成大半，应在其上增量设计，不重写、不引入 PR/worktree 默认负担。

## 4. 目标设计：Goal Mode on AIswitch+ Queue

### 4.1 分层关系

```text
用户 / 主 Agent（定目标、看汇总、处理待确认）
        │
        ▼
Goal Runner（Goal Spec 解析、任务状态机、依赖 DAG、截止/停止、唤醒策略、最终汇总）
        │  复用/扩展
        ▼
现有协作队列与信箱（enqueue/queue list/priority/depends-on/append/取消/唤醒）
        │
        ▼
固定 Pi Worker 角色（coder-frontend / coder-backend / coder-docs / explore / verifier / reviewer / builder）
```

- Goal Runner 是**上层编排**：仍通过现有队列机制派发/取消/唤醒，不绕过角色权限、独占锁与只读边界。
- Worker 在 shared 模式使用固定角色 Pi 会话；Goal Runner 不直接修改 Worker 会话状态机；审查隔离使用一次性隔离会话（见 4.7，M3 已实现）；M5 worktree 模式下 worktree job/isolated reviewer 使用每 job 一次性会话（见 4.9）；默认 shared 不变。

### 4.2 Goal Spec（M1 已定稿 JSON-only；M2–M4 未改 Schema；M5 新增 `worktree` 字段，已实现）

M1 已定稿并实现 JSON-only 的 Goal Spec 校验与存储（Schema version 1，`specVersion` 可省略，缺省按 1 校验；`goalId`/`taskId` 为安全 slug，最长 64 字符；任务上限 500）。不做 YAML/Markdown 解析，也不自动转换自然语言计划书（后续是否由工具/UI 转换待确认）。

| 字段 | M1 已定稿/已实现规则 | 备注 |
| --- | --- | --- |
| `specVersion` | 可选，缺省 1，必须为 1 | 不等于 1 返回 `INVALID_GOAL_SPEC` |
| `goalId` / `title` / `objective` | 必填；`goalId` 安全 slug，`title`/`objective` 非空字符串并有长度上限 | 计划书任务可由主 Agent 生成结构化 JSON 后传入 |
| `tasks[]` | 必填非空数组，最多 500 项；每项含 `taskId`、`role`、`tier`、`dependsOn`、`allowedPaths`、`forbiddenPaths`、`acceptance`、`maxRetries`、`optional` | `role` 须为内置或角色库可解析角色；`tier` 校验/存储并由 M3 路由（见 4.6） |
| `taskId` / `title` / `description` | `taskId` 必填安全 slug；`title`/`description` 可选字符串 | 重复 `taskId` 返回 `DUPLICATE_TASK_ID` |
| `dependsOn` | 可选数组，缺省 `[]`；校验依赖存在、无自依赖、无环、无重复 | 失败返回 `DEPENDENCY_NOT_FOUND` / `DEPENDENCY_CYCLE` / `INVALID_GOAL_SPEC` |
| `allowedPaths` / `forbiddenPaths` | `allowedPaths` 必填非空数组；`forbiddenPaths` 可选；均为相对路径/glob，拒绝绝对路径、`..`、空与控制字符 | 失败返回 `INVALID_PATH_PATTERN` |
| `acceptance` | 必填非空字符串或非空字符串数组，规范化为数组 | 缺失/空返回 `INVALID_GOAL_SPEC` |
| `maxRetries` / `optional` | 可选；`maxRetries` 非负整数（缺省 0），`optional` 布尔（缺省 false） | M3 回修上限取 `min(maxRetries, tierCap)`（T0/T1/T4=0、T2=1、T3=2 硬上限）；`optional` 仍仅存储 |
| `deadline` | **可选**：缺省、`null` 或带时区 ISO-8601 字符串；无截止时输出 `deadlineMode: "all-terminal"` | M2 已实现 deadline 门控；M3 自动 verifier/reviewer/rework 阶段同样受 deadline 门控（见 4.5） |
| `stopPolicy` | 可选，默认 `{ pendingAtDeadline: "skip", waitForRunning: true, shutdown: false }`；`pendingAtDeadline` 允许 `skip`/`cancel`/`keep` | M2 执行 pendingAtDeadline；M3 自动阶段同样受 deadline 门控；`waitForRunning=false`/`shutdown=true` 仍仅存储（M4） |
| `decisionPolicy` | 可选，默认 `{ onDecisionRequired: "skip-and-record" }`（目前仅允许该值） | M1–M4 仅校验/存储，不自动执行；M2/M3 通过显式 `goal decision` 记录 `needs_decision` |
| `worktree`（M5 已实现） | 可选对象：`enabled` 默认 `false`；`parallelism` `"auto"` 或 1/2/3 默认 `"auto"`；`baseRef` 默认 `main`；`mergeToMain` 默认 `true`；`sharedDirectories` 默认 `["node_modules"]` | 见 4.9；shared 默认不启用，字段校验失败返回 `INVALID_GOAL_SPEC`；`goal start --parallelism` 可覆盖并行度 |
| 未知扩展字段 | 保留兼容（不因未识别的扩展字段拒绝） | 后续扩展需保持兼容 |
| 后续参考字段（未实现/未定义） | `start`、`wakePolicy`、`budget`/`limits`、`reportFormat` 等 | 属于后续设计，需定稿后实现，不能当作现有能力 |

- 命令示例（桥接器命令，M1–M5 在仓库规范源已实现，外部运行副本当前已部署 1.18.1；失败为 `{ok:false, code, error}` 风格、退出码 2）：

```text
node "<bridge>" goal create --project <dir> --file <spec.json>
node "<bridge>" goal list --project <dir>
node "<bridge>" goal status --project <dir> [--goal-id <id>]
node "<bridge>" goal start --project <dir> --goal-id <id> [--allow-shutdown] [--parallelism auto|1|2|3]
node "<bridge>" goal advance --project <dir> --goal-id <id>
node "<bridge>" goal decision --project <dir> --goal-id <id> --task-id <taskId> --reason <text>
node "<bridge>" goal report --project <dir> --goal-id <id> [--format json|markdown|text]
node "<bridge>" goal --help
```

### 4.3 状态与持久化

**M1 已实现**

- **落盘位置**：`projects/goals/<projectKey>.json`（桥接器项目状态目录下），单项目多 Goal，结构 `{ version: 1, project, goals: [...] }`；放在 `goals/` 子目录避免与现有 `projects/*.json` Worker 扫描/自定义角色冲突；不新建数据库或外部服务。
- **状态与字段**：Goal 初始 `status: "active"`；Task 初始 `status: "pending"`，并含 `queueId`、`jobId`、`attempts`、`evidence`、`summary`、`error`、`decision`、`skipReason`、`blockedReason`、`startedAt`、`finishedAt`、`updatedAt` 等字段。Task 状态集合（实际实现）：`pending` / `running` / `done` / `failed` / `cancelled` / `blocked` / `skipped` / `needs_decision`；其中 `needs_decision` 即本文/界面口径中的“待确认”。
- **幂等与文件保护**：同 `goalId` 同 `specHash` 幂等返回 existing（不重复创建）；同 `goalId` 不同 spec 返回 `GOAL_CONFLICT` 不覆盖；状态文件损坏/未知版本返回 `GOAL_STATE_CORRUPT` / `UNSUPPORTED_GOAL_STATE_VERSION` 不覆盖原文件。
- **只读/副作用**：`goal list`/`goal status` 为纯读取，不改变状态文件 mtime；`goal` 命令不修改 queue/mailbox/jobs/lock/project/AGENTS/CLAUDE，不自动入队/派发/唤醒。
- **M1 未实现**：任务状态变更命令、`reconcileQueue`、重启后续跑/对账执行、运行中 `append` 与 Goal 状态关联、最终报告字段落盘等；这些均属于 M2–M4，不在 M1 内。

**M2 已实现（状态映射、对账与锁）**

- Goal 状态：`active` → `running` → 终态 `completed` / `completed_with_issues` / `deadline_reached`（定义见 1.3）；同项目同时仅允许一个 running Goal（`GOAL_RUNNING_CONFLICT`），`goal start` 可恢复 running Goal。
- Task 映射与依赖：Goal task 按队列/job 实际状态映射为 `pending`/`running`/`done`/`failed`/`cancelled`；依赖为 failed/cancelled/skipped/blocked/needs_decision 时依赖任务转 `blocked`；running 但队列/job 丢失 → `failed`（不重复派发）；队列 pending Goal entry 保持 pending（不误标 running）；`goal decision` 可把 pending/blocked 标为 `needs_decision` 并继续推进其他独立任务。
- 重启/对账：`goal start/advance`、队列完成/reconcile、`queue list/status` 等路径可对账并恢复/派发已有未过期 pending Goal entry，幂等不重复派发；Goal 使用独立锁（`goal create` 也加锁，busy 返回 `GOAL_LOCK_BUSY` 约 3s 等待；`goal list/status` 无锁纯读）。
- M2 当时未实现、后续 M3 已实现：tier 路由/审查隔离/轮次熔断；后续 M4 已实现：Goal 只读页签/最终报告/可选关机钩子（默认关闭、双重门控、dry-run；见 4.3/4.5）；`stopPolicy.waitForRunning=false`、`decisionPolicy`、`optional` 仍仅存储。

**M3 已实现（阶段状态、历史与脱敏）**

- 自动阶段与轮次：Goal task 维护 `phase`、`round`、`reworkCount`、`verification`、`review`、`lastVerdict`、`implementation`、`lastFailure`、`reworkPending`、`reworkHistory`、`verificationHistory`、`reviewHistory`；自动队列 entry 带 `goalId`/`goalTaskId`/`goalPhase`/`goalRound`/`isolated`。
- 阶段结果：verifier/reviewer 的 PASS/FAIL、失败/取消/缺失 verdict 写入历史与 `lastVerdict`；回修受 tier cap 限制（T0/T1/T4=0、T2=1、T3=2 硬上限）；T3 触顶转 `needs_decision`，依赖 blocked、独立任务继续。
- `finalReport` 与终态 wake 包含 tier、轮次、verdict/验证审查摘要；deadline final resync 后再次 apply pending 策略，避免 `deadline_reached` 残留 pending reviewing；重启按 phase/round 对账已有 pending verifier/reviewer/rework/isolated entry，不重复派发并补齐 `reworkHistory`。
- 脱敏：`redactGoalSensitive`/`redactGoalText` 覆盖 stage error/summary、verification/review reason、history、decision、`finalReport`、`finalOutputTail`、job summary/error（结构化字段）；原始 Worker 日志文件仍保留完整 stdout/stderr（未全文脱敏，见第 7 节）。
- **M4 已实现（报告、关机状态、只读 API/UI）**：共享 `buildGoalReport`/`finalReport`（顶层字段与 `goal report` 对齐）；`goal report --format json|markdown|text` 纯读；关机授权 `shutdownAuthorizedAt` 与 `shutdown.status`（`not_requested`/`not_authorized`/`pending`/`requested`/`dry_run`/`failed`/`unsupported`/`skipped` 等）持久化，终态/`finalReport` 先持久化再调用钩子；Rust 只读 API `get_collab_goals`/`get_collab_goal` 与协作页 Goal 只读页签不写状态文件；兼容旧状态（缺 `shutdown` 等字段时回退并提示）；`goal status` 输出层深脱敏/截断不影响状态文件。
- **M4/M5 状态**：M4 仍仅存储 `waitForRunning=false`、`decisionPolicy`、`optional`；M4 已实现 Goal 只读页签/最终报告/可选关机钩子；M5 已实现 `worktree` 配置、managed worktree/分支、并行调度/会话隔离、staging 越界阻断、integration/main 合并策略与共享目录/清理（见 4.9）；M5 未验证项与限制见 1.3/第 7 节。

### 4.4 自动推进与唤醒策略

**M1 仅校验/落盘/查询；M2 已实现自动派发与终态单次唤醒；M3 已实现 T2/T3 自动 verifier/isolated reviewer/rework 阶段；M4 已实现共享报告/`goal report`、Goal 只读页签与可选关机钩子（默认关闭）；M5 已实现可选 Worktree 并行调度/任务 worktree 执行与合入策略。**

- Goal Runner 按 DAG 自动把就绪任务入队并触发队列自动派发（复用现有 `enqueue`/队列机制）；由 `goal start`/`goal advance`/`goal decision`、队列完成/reconcile、`queue list/status` 等调用触发，**无后台守护/定时器**。
- Goal entry（实现/verifier/reviewer/rework 阶段）携带 `goalId`/`goalTaskId`/`goalPhase`/`goalRound`/`isolated`、`noWake: true`、`notifyOnDone: false`，不触发普通逐条/批量唤醒，不参与队列自动重试；普通任务完成只更新 Goal 状态/证据。
- M3 自动阶段：T2/T3 工作类任务实现完成后自动入队 verifier，再进入 isolated reviewer；verifier/reviewer 的 FAIL、缺失 verdict 或阶段失败触发回修（受 tier cap），PASS 后父任务才 done/才放行依赖；T3 触顶转 `needs_decision`；显式 `explore`/`verifier`/`reviewer` 任务与 T0/T1/T4 不自动衍生。
- **M5 Worktree**：`worktree.enabled=true` 时使用 per-task managed worktree/分支并在任务 worktree cwd 执行所有阶段；多无依赖/无 allowedPaths 冲突任务按 `effectiveParallelism` 并行；shared 与 worktree exclusive 项目级原子互斥；任务级一次性 sessionId 隔离；PASS 后仅在 Goal 锁下本地合入 integration，满足保守条件才本地合入 `main`（不 push）；失败/冲突保留并转 `needs_decision`/`awaiting_merge`（详见 4.9）。
- **终态单次唤醒与报告**：Goal 进入终态时只唤醒一次，最终唤醒与共享 `finalReport` 一致（含 goalId、状态、任务计数、失败/阻塞/决策摘要、tier/轮次/verdict 摘要、worktree/并行/合并摘要、日志路径等）；占位 `wakeStatus: "pending"`/`finalizePendingStatus` 持久化后再发送，重复 start/对账不重发；进程恰在发送中崩溃时恢复标记 wake failed 不重发（at-most-once，可能丢失一次通知，见第 7 节）。
- **M4 关机钩子**：仅在终态/`finalReport` 持久化后、双重门控满足时调用（默认关闭；见 4.5）；`goal report` 为纯读，不触发写入/派发/关机；M4/M5 新增只读 API 与 Goal 只读页签不改变唤醒策略。
- 未做/未验证：`decisionPolicy` 不自动执行（用 `goal decision` 显式记录）；真实关机、真实桌面 GUI/Tauri invoke、真实大仓库/Pi 并发未验证；M5 Worktree 共享目录不自动装依赖。

### 4.5 截止与停止语义

**M1 已定稿/已实现（仅校验/存储）；M2 已实现 deadline 门控与 pending 策略；M3 已实现自动阶段 deadline 门控/对账；M4 已实现可选关机钩子（默认关闭/双重门控/dry-run）；M5 已实现 Worktree 下的 deadline 保守停止与合并策略。**

- `deadline` **可选**：缺省或 `null` 时保存为 null，输出 `deadlineMode: "all-terminal"`；带时区 ISO-8601 字符串会校验并规范化存储；非法值返回 `INVALID_DEADLINE`。M1 不做自动完成判断；M2 在无 deadline 时按 `all-terminal`，所有任务终态且无可派发就绪任务即结束（不死循环）。
- `stopPolicy` 可选，默认 `{ pendingAtDeadline: "skip", waitForRunning: true, shutdown: false }`；`pendingAtDeadline` 允许 `skip` / `cancel` / `keep`。M2/M3 已实现：
  - 到点不再派新任务（M3 也不再派新 verifier/reviewer/rework）；`skip` → pending 任务转 `skipped` 并取消队列 pending；`cancel` → 转 `cancelled` 并取消队列 pending；`keep` → 保持 pending，队列 entry 标记 blocked/parked（`goalDeadlineKept`，不派发、不影响普通队列批量唤醒）；
  - 运行中任务/阶段不强杀；若还有运行中任务/阶段，Goal 保持 `running` 并记录 `deadlineReachedAt`/`stopping`，最后一个完成后进入 `deadline_reached`；M3 deadline final resync 后再次 apply pending 策略（避免 `deadline_reached` 残留 pending reviewing）；
  - 队列 `dispatchQueue` 对 Goal entry 检查 Goal running 且未过期（防 deadline race）；普通非 Goal entry 行为不变；
  - 触发限制：**无后台守护/定时器**，deadline 到点处理/推进只在后续桥接调用（`goal start/advance/decision/report`、队列完成/reconcile、`queue list/status` 等）触发；系统完全空闲无调用时不会在截止瞬间主动处理/唤醒。
- `decisionPolicy` 可选，默认 `{ onDecisionRequired: "skip-and-record" }`；M1–M4 **仅校验/存储，不自动执行**；M2/M3 通过显式 `goal decision --task-id <taskId> --reason <text>` 把 pending/blocked 任务标 `needs_decision` 并推进其他独立任务。
- **M4 可选关机钩子（已实现，默认关闭）**：
  - 双重门控：必须同时满足 `stopPolicy.shutdown === true` **且** `goal start --allow-shutdown` 显式授权（持久化 `shutdownAuthorizedAt`）；`goal create` 不授权；`goal advance --allow-shutdown` 返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START` 不授权；重复 start/恢复保留授权；
  - 终态/`finalReport` 先持久化再调用钩子；`shutdown.status` 包括 `not_requested`/`not_authorized`/`pending`/`requested`/`dry_run`/`failed`/`unsupported`/`skipped` 等；at-most-once，崩溃 pending 恢复标 failed 不重试；
  - 固定绝对路径 argv：Windows `%SystemRoot%\System32\shutdown.exe /s /t 60`；Linux `/usr/bin/systemctl` 或 `/bin/systemctl` `poweroff --no-wall`；macOS/其他 `unsupported`；`shell:false`、`windowsHide`、timeout；
  - `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1` 仅记录 `dry_run` 不 spawn；**真实关机从未执行**（测试全程 dry-run/注入 runner）；真实 Windows shutdown / Linux systemctl 实机未验证；
- **M5 Worktree deadline**：到点不新建/不派 pending worktree 任务，也不强杀运行中任务；完成后按合并策略收尾——仅全部任务 done + 主工作区 clean + 位于 baseRef 才自动本地合入 `main`，否则保留 integration 并记 `needs_decision`/`awaiting_merge`，不破坏 main。
- 仍仅存储/未实现：`stopPolicy.waitForRunning=false` 的不同等待行为、`decisionPolicy` 自动执行、`optional` 特殊语义。

### 4.6 分层路由 T0–T4（无 PR 场景，M3 已实现）

**M3 已实现/已定稿**：T0–T4 路由、T2/T3 自动阶段、回修上限与严格 verdict 协议已实现；M4 已实现 Goal 只读页签/最终报告/可选关机钩子（默认关闭）；M5 已实现可选 Worktree 并行模式（默认 shared，显式启用）；T0–T4 在 worktree 模式下同样生效，所有阶段在任务 worktree 内执行。

| 层级 | 适用任务 | M3 实际流程 | 审查/验证 | 回修/熔断 |
| --- | --- | --- | --- | --- |
| **T0** | 纯文档、宣发、清单/说明更新 | 工作类角色按 M2 派发；不自动衍生 verifier/reviewer/rework 阶段 | 无自动审查阶段（保持 M2 语义） | cap 0；失败/取消保持 M2 语义，不自动回修 |
| **T1** | 单点小修、局部缺陷 | 工作类角色按 M2 派发；不自动衍生阶段 | 无自动审查阶段（保持 M2 语义） | cap 0；失败/取消保持 M2 语义，不自动回修 |
| **T2** | 常规功能/多文件改动 | 工作角色实现完成 → 自动 verifier → isolated reviewer（隔离盲审） | verifier/reviewer 严格 verdict；PASS 后父任务才 done/才放行依赖 | 默认最多 1 轮回修；`maxRetries > 0` 取 `min(maxRetries, 1)`；FAIL/缺失 verdict/阶段失败触发回修或触顶 |
| **T3** | 高危/核心改动（迁移、权限、并发、架构、构建/发布链路等） | 工作角色实现 → verifier → 单层 isolated blind final reviewer | 严格 verdict；单层 final 审查 | 默认/硬上限 2 轮回修；`maxRetries > 0` 取 `min(maxRetries, 2)`；第 3 次失败转 `needs_decision`，依赖 blocked、独立任务继续，Goal `completed_with_issues` |
| **T4** | 只读巡检、调研、分诊 | `explore`/`reviewer` 只读显式任务；不自动衍生阶段 | 0 写、无自动审查阶段 | cap 0；不自动回修 |

- 自动阶段仅适用于工作类角色 `coder`/`coder-frontend`/`coder-backend`/`coder-docs`/`builder` 且 tier 为 T2/T3；显式 `explore`/`verifier`/`reviewer` 任务与 T0/T1/T4 不自动衍生、不回修（cap 0）。
- 回修触发：原实现/回修队列 failed/cancelled、verifier/reviewer FAIL、缺失 verdict、阶段失败均触发回修或触顶；不无限重试，T3 绝不超过 2 轮。
- **严格判定协议**：自动 verifier/reviewer brief 要求最终输出**最后一条非空行**为 `GOAL_VERDICT: PASS` 或 `GOAL_VERDICT: FAIL: <reason>`（大小写不敏感、允许首尾空白；FAIL 支持 `: / ： / - / — / 空白` reason；拒绝 `PASS/FAIL`、`PASS or...`、尾随说明、前缀文本）；brief 示例放在 fenced code block；解析只读**最后一次有效尝试最终 stdout 尾部** `finalOutputTail`（8000 字符，已脱敏）优先，不再扫描完整 job log/历史 fallback；旧任务无 tail 时才回退 summary/tail；缺失判定按失败保守处理。
- **T0 与主 Agent**：现有规则要求文档/发布资料由 `coder-docs` 负责；M3 未允许主 Agent 直办 T0（仍走 `coder-docs`，只是不自动衍生阶段），如未来允许例外需明确允许路径与记录方式（仍待确认）。
- **未实现/仅存储**：`optional`、`stopPolicy.waitForRunning=false`、`decisionPolicy` 仍仅存储（M4 已实现 `stopPolicy.shutdown` 的双重门控、默认关闭与 dry-run，但真实关机未实机验证）；M4 已实现 Goal 只读页签、最终报告与脱敏；M5 已实现可选 Worktree 并行模式（默认 shared）；无 PR/CI/跨机；跨模型外部集成未新增；真实 Pi 模型对严格 verdict 行的遵循度未在真实环境验证（缺失按失败保守）；真实大仓库/Pi 并发未验证。
- **worktree**：M5 已实现可选 worktree 模式（默认 shared 不启用；显式 `worktree.enabled=true` 启用，managed worktree + 任务分支，见 4.9）；所有阶段（实现/verifier/reviewer/rework/显式只读）在任务 worktree cwd 执行；任务级一次性会话隔离；不做 PR/CI/跨机。

### 4.7 审查隔离（M3 已实现；M5 Worktree 任务隔离）

**M3 已实现会话/上下文隔离；M5 已实现 worktree 任务的文件系统隔离与每 job 一次性会话；跨模型外部集成未新增。**

- 自动 reviewer entry 为 `isolated: true`、`accessMode: read-only`；使用一次性随机 UUID sessionId，不读写固定 reviewer state，不占固定锁。
- 使用隔离锁 `reviewer__isolated__<jobId>`，并在 `resolveRunnerTarget`/queue cancel/释放/reconcile 全路径一致；运行中 isolated reviewer 可被取消/终止、锁无残留、固定 state 不变。
- 盲审 brief 只含 Goal objective/原任务描述/验收/允许路径/审查范围/上一轮 verifier/reviewer 失败 reason 摘要；**不含实现者 summary/自我证明/固定会话上下文/完整 evidence**；工具仅只读；T3 final 单层。
- 实现角色在 shared 模式使用固定 Pi 会话；M5 worktree 模式下所有 worktree job 与 isolated reviewer 使用每 job 一次性 UUID sessionId，不读写固定角色 state；shared 普通任务保持固定会话/role state；`append` 复用本 job sessionId；取消/失败/异常一致；worktree 任务不更新固定 role state（结果/历史通过 Goal/job/日志查看）。
- 已声明边界：M3 审查隔离仅会话/上下文隔离；M5 worktree 模式提供 per-task worktree 文件系统隔离（所有阶段在任务 worktree 执行）；shared 模式仍共享 `PI_CODING_AGENT_DIR`/workspace；跨模型外部集成未新增；结构化字段已脱敏，原始 Worker 日志仍保留完整 stdout/stderr（见第 7 节）。
- 审查结论回到 Goal 状态机；审查 FAIL/缺失 verdict 触发回修仍受 tier 回修上限约束；M4 已实现 Goal 只读页签/最终报告/结构化脱敏（无 mutation 按钮）；真实桌面 GUI/Tauri invoke/真实大仓库/Pi 并发未验证。

### 4.8 与现有队列的兼容边界

- **M1 已实现边界**：新增 `goal` 命令只校验/落盘/读取 `projects/goals/<projectKey>.json`，不自动入队/派发/唤醒，不修改 queue/mailbox/jobs/lock/project/AGENTS/CLAUDE；不改变 `single`/`queue` 现有行为。
- **M2 已实现边界**：`goal start/advance/decision` 通过现有队列自动派发/对账；Goal entry 携带 `goalId`/`goalTaskId`、`noWake: true`、`notifyOnDone: false`，不触发普通逐条/批量唤醒，不参与队列自动重试；`queue retry` 对 Goal entry 返回 `GOAL_RETRY_UNSUPPORTED`；`queue cancel` pending Goal entry 后推进 Goal 状态/终态唤醒；`queue list/status` 等 reconcile 路径可恢复/派发已有未过期 pending Goal entry；`dispatchQueue` 对 Goal entry 检查 Goal running 且未过期，普通非 Goal entry 行为不变；Goal 使用独立锁（与队列锁分离），`goal create` 也加锁，busy 返回 `GOAL_LOCK_BUSY`（约 3s 等待），`goal list/status` 保持无锁纯读。
- **M3 已实现边界**：自动 verifier/reviewer/rework 阶段仍复用现有队列并受 Goal 门控；entry 额外携带 `goalPhase`/`goalRound`/`isolated`；isolated reviewer 使用独立锁并在 cancel/释放/reconcile 全路径一致；deadline 到点不派新 verifier/reviewer/rework，运行中阶段不强杀；重启按 phase/round 对账已有 pending verifier/reviewer/rework/isolated entry，不重复派发并补齐 `reworkHistory`；同步 launch 失败路径推进 auto 阶段到 `needs_decision`；结构化字段脱敏，原始 Worker 日志未全文脱敏；普通非 Goal entry 行为保持回归。
- **M4 已实现边界**：`goal report` 为纯读，不写状态/队列/锁；Rust API `get_collab_goals`/`get_collab_goal` 只读且无 mutation API；协作页 Goal 页签只读（无 start/advance/decision/cancel/关机按钮或开关）；可选关机钩子默认关闭，仅在 `stopPolicy.shutdown === true` 且 `goal start --allow-shutdown` 显式授权后执行，支持 dry-run，at-most-once；不新增队列 mutation 语义，普通非 Goal entry 行为保持。
- **M5 已实现边界**：`worktree` 为 Goal 可选模式（默认 shared 不变）；`goal start --parallelism` 仅 start 生效，advance 返回 `GOAL_PARALLELISM_ONLY_FOR_START`，非法值 `INVALID_GOAL_PARALLELISM`，非 worktree `WORKTREE_NOT_ENABLED`；worktree entry 带 worktree/任务范围，使用项目级 shared/worktree exclusive 原子互斥与 per-job 一次性 session；仅 `git add` allowedPaths 文件并校验越界；PASS 后本地合入 integration，保守条件才本地合入 main（不 push）；失败/冲突保留并转 `needs_decision`/`awaiting_merge`；人工 worktree 永不自动删；普通非 Goal 与 shared 行为保持。
- 不改变 `single`/`queue` 现有语义；Goal 模式作为可选上层模式，未启用时行为与现在一致；M4 已实现且默认关机关闭；M5 已实现但默认 shared，不启用 worktree 时保持原行为。
- 复用并保留：`enqueue`、`priority`、`depends-on`、运行中 `append`、批量唤醒、信箱、取消、失败/重试/超时对账、只读并行上限。
- Goal Runner **不直接修改** Worker 角色定义、权限边界、独占锁与只读限制；继续执行领域路由、允许/禁止路径、越界停止与汇报；worktree 模式下越界/forbidden 文件阻断提交/合入并转 `needs_decision`。
- 保留工作区所有现有未提交改动（包括 Windows 侧既有改动）；Goal 任务不得执行破坏性 reset/checkout/clean，不自动 push/release；M5 本地 `main` 合入仅在全部任务 done + 主工作区 clean + 位于 baseRef 时发生（本地 commit，不 push）。
- 与现有“主 Agent 每次完成唤醒后派发下一阶段”的流程并存：Goal 模式下由 Goal Runner 自动推进，普通模式下保持原行为；M2/M3 已实现 Goal entry 不触发普通逐条/批量唤醒、终态单次唤醒；M4 的 Goal 只读页签/报告不新增唤醒；M5 worktree 任务同样不新增普通唤醒（终态单次）。

### 4.9 M5 Worktree 并行模式（已实现）

**状态：M5 已实现并验收通过（代码），4.0.65.6 已发布；4.0.65.7 补丁待发布（桥接器 1.18.1 已部署）；默认仍为 shared，worktree 为显式可选项。**

- **配置（JSON-only Goal Spec `worktree` 可选对象）**：`enabled` 默认 `false`（缺省/false = shared 原行为）；`parallelism` 为 `"auto"` 或 1/2/3（默认 `"auto"`；`effectiveParallelism`：auto→硬上限 3，整数按值，shared→0）；`baseRef` 默认 `main`（安全分支名校验）；`mergeToMain` 默认 `true`；`sharedDirectories` 默认 `["node_modules"]`（相对目录，拒绝绝对/UNC/`..`/通配元字符/`.git`/任意 `target` 段/控制字符）。
- **覆盖与查询**：`goal start --parallelism auto|1|2|3` 可覆盖并持久化（仅 `start`；`advance` 拒绝 `GOAL_PARALLELISM_ONLY_FOR_START`；非法 `INVALID_GOAL_PARALLELISM`；非 worktree `WORKTREE_NOT_ENABLED`）；`goal create` 不建树/不覆盖；`goal status`/`goal report`/`finalReport` 包含 worktree/并行/冲突等待/合并摘要。
- **Preflight 与 managed 目录**：项目必须是 git 仓库根；主工作区 clean（含未跟踪；不 stash/不自动提交用户改动，dirty 返回 `WORKTREE_REQUIRES_CLEAN_TREE`）；本地 `baseRef` 存在。managed 目录 `~/.aiswitch-collab/worktrees/<projectKey>/<goalId>/`；集成分支 `aiswitch/<goalId>/integration` + 任务分支 `aiswitch/<goalId>/task-<taskId>`；每个任务 worktree 从 integration 当前 tip 创建；所有阶段（实现/verifier/reviewer/rework/显式只读）在任务 worktree cwd 执行；清理/保留仅 managed，人工 worktree 永不自动删。
- **共享目录安全**：仅源存在且 realpath 安全时创建 junction/symlink，不复制 `.env`/密钥；排他写入 `.git/info/exclude` 仅成功后写入并在清理时回滚；不自动安装依赖；成功清理前先安全解除共享目录 junction/symlink（realpath/managed root 校验，避免伤及主仓库）；失败/取消/needs_decision/冲突保留 worktree/分支；清理失败报告 `cleanupFailed`/nextSteps。
- **并行调度与互斥**：多个无依赖、无 `allowedPaths` 冲突的任务可并行（受 `effectiveParallelism` 限制；auto=3 硬上限；1 等价串行）；allowedPaths 前缀/通配/大小写/POSIX 保守冲突检测，冲突任务等待不占 lane；shared exclusive 与 worktree exclusive 项目级原子互斥（direct `send` 也走 registry/gate；多 worktree 可并行；只读/isolated 不误阻）；Goal 锁竞争等待 + pending-advance/drain 不丢推进。
- **会话隔离**：所有 worktree job 与 isolated reviewer 使用每 job 一次性 UUID sessionId，不读写固定角色 state；shared 普通任务保持固定会话/role state；`append` 复用本 job sessionId；取消/失败/异常一致；worktree 任务不更新固定 role state（结果/历史通过 Goal/job/日志查看）。
- **任务变更与越界阻断**：仅 `git add` allowedPaths 内文件；提交前 staged/commit diff/rename 校验；越界/forbidden 文件（含任务自行提交）→ 不提交/不合入，转 `needs_decision` 保留 worktree/分支并记录文件，依赖 blocked，独立任务继续；不删除越界未跟踪文件。
- **合并与保守策略**：任务 PASS 后在 Goal 锁下本地 commit + merge 到 integration（固定 git identity 不改全局），冲突 abort→`needs_decision` 保留；Goal 终态仅**全部任务 done 且主工作区 clean 且位于 baseRef** 时自动本地 `git merge --no-ff` 合入 `main`（本地 commit，不 push/不发布），成功后清理 integration/task worktree/branch；有 failed/cancelled/skipped/blocked/needs_decision 或 dirty/非 baseRef/main 冲突时保留 integration 并记 `needs_decision`/`awaiting_merge`（`mergeToMain:false` 保留 integration 等待手动），不破坏 main；deadline 不强杀运行中任务、不新建/不派 pending，完成后按上述策略收尾；重启对账多任务 worktree 不重复建/派发/提交/合并；目标 worktree 任务可能不激活主项目（已声明边界）。
- **测试与验收**：`collabWorker.test.ts` 140 passed（M5 新增 22 项 + 会话隔离/阻塞修复测试）；verifier 首轮发现同角色并行固定会话/role state 竞争已修并复核；reviewer 5 项阻塞（清理安全/`git add -A` 越界/exclusive 互斥/Goal 锁竞争/sharedDirectories 校验）已修并复核；typecheck/cargo fmt/check/Rust collab 29 passed/git diff check 通过；外部副本 1.18.0 CLI 冒烟 worktree 配置/parallelism/非法 sharedDirectories 拒绝/report 纯读通过。后续 4.0.65.7 补丁修复并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`）及 CI 测试，`collabWorker.test.ts` 141 passed ×2、M5 auto 单测 ×10，部署外部副本 1.18.1（389,044 字节，SHA256 `b0cfc1c5effbbd6ba61751038c56fd8c5cb0ecb9d1e032875e6a19e2216c4c5e`）。
- **未验证/不做**：真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实关机未验证；无后台守护/定时器；共享目录不自动装依赖（`node_modules` 链接策略）；Windows junction / POSIX symlink 真实行为需实机确认；不做 PR/CI/跨机；不 push/发布。

## 5. 增量推进路线（一点一点对接）

> 当前状态：M0 设计/术语已定稿（本文档）；M1–M4 已完成并验收通过（已部署 1.15.0→1.17.0）；M5 Worktree 已完成并验收通过，4.0.65.6 已发布；4.0.65.7 补丁（并行锁竞态修复 + CI 测试修复）待发布，桥接器 1.18.1 已部署。每阶段保持可独立验收、可回退；默认 shared 与现有行为保持。

| 里程碑 | 状态 | 范围 | 涉及模块/文档（模块级） | 验收标准 | 明确不做 | 前置依赖 |
| --- | --- | --- | --- | --- | --- | --- |
| **M0 设计/术语定稿** | 已完成（文档） | 定稿 Goal Spec 字段、状态机、截止/决策/唤醒策略、T0–T4 与本路线；确认第 6 节待确认项 | 本文档；协作队列设计文档；必要时最小入口链接 | 文档形成并作为 M1 依据；M1–M3 实际决策已回写本文；未决项保留在第 6 节 | 不改代码、不新增运行行为、不做 UI | 无 |
| **M1 Goal Spec + 状态/查询最小闭环** | 已完成并验收通过（代码）；已随 M2 1.15.0 部署 | JSON-only Goal Spec 校验与存储；`goal create/list/status/--help` 桥接器命令；状态路径 `projects/goals/<projectKey>.json`；同 spec 幂等/冲突不覆盖/损坏不覆盖；纯读无副作用 | 协作桥接器命令与状态存储（`collab_worker.js` / `collab.rs` 版本同步）；项目状态目录；测试夹具与 CLI 冒烟 | 能创建/读取/查询 Goal 与任务状态；幂等/冲突/损坏校验通过；M1 CLI 冒烟 24/24，无 queue/mailbox/jobs/lock/project/AGENTS 副作用；单元测试/`cargo check`/`cargo test`/`git diff --check` 通过；不改变现有队列行为 | M1 不做：自动派发/调度/唤醒、任务状态变更命令、`reconcileQueue`、UI、截止/关机执行、tier 路由/审查隔离、自动入队/写队列/信箱/job/lock/project/AGENTS/CLAUDE、部署外部桥接器 | M0 |
| **M2 Goal Runner 自动派发 + 截止/停止** | 已完成并验收通过（代码）；已部署 1.15.0（M3 1.16.0 沿用） | `goal start/advance/decision`；Goal 状态 active/running/终态；DAG 就绪自动入队派发；队列 Goal entry 门控（noWake/notifyOnDone false/不自动重试/retry 拒绝/取消推进）；deadline 门控（skip/cancel/keep、防 race、不强杀）；终态单次唤醒与占位恢复；Goal 独立锁；重启/队列对账恢复；reviewer 2 个必须修复项 + 建议项修复并复核 | Goal Runner 上层编排；现有队列/信箱/唤醒/锁接口；`collab_worker.js` / `collab.rs` 版本同步；测试夹具与 CLI 冒烟 | 最终 `collabWorker.test.ts` 82 passed / 0 failed（含 6 项修复测试）；`cargo fmt --check`、`cargo check --locked --lib`（63 warnings/0 error）、`cargo test --locked --lib collab`（25 passed）、`git diff --check`、`node --check` 通过；临时 CLI 冒烟外部副本 1.15.0 单任务 Goal start 自动派发→completed、wake 恰好 1 条；真实项目只读 goal list 空且无副作用；仓库源与外部副本一致 | M2 当时不做（后续 M3/M4 已实现）：tier 路由/盲审/隔离/熔断、Goal UI/最终汇总/可选关机钩子；仍不做/仅存储：`waitForRunning=false`/`decisionPolicy`/`optional` 执行；无后台守护/定时器（deadline 依赖后续调用触发）；无 worktree/PR/CI/跨机；不自动 commit/push/release；Skill 文案未更新（1.13.0） | M1 |
| **M3 分层路由 + 审查隔离 + 熔断** | **已完成并验收通过（代码）；已部署 1.16.0** | T0–T4 路由；T2/T3 自动 verifier + isolated blind reviewer；回修上限（T0/T1/T4=0、T2=1、T3=2 硬上限）；严格 `GOAL_VERDICT` 协议；一次性隔离会话/锁/可取消；状态字段与脱敏；deadline/重启对账/launch 失败适配；reviewer 2 项必须修复 + 建议项修复并复核 | Goal Runner 路由/阶段模块；隔离 reviewer 会话/锁；队列 Goal entry 扩展；`collab_worker.js` / `collab.rs` 版本同步；测试夹具与 CLI 冒烟 | 首轮 verifier 94 passed；修复后最终 `collabWorker.test.ts` **103 passed / 0 failed**（新增 9 项：strict final verdict、isolated cancel/lock、T3 reviewer 2 轮触顶、auto stage deadline cancel/keep、decision pending/running、restart reviewer/rework history、敏感脱敏、launch failure 推进、fallback 旧 PASS 忽略）；`cargo fmt --check`、`cargo check --locked --lib`（63 warnings/0 error）、`cargo test --locked --lib collab`（25 passed）、`node --check`、`git diff --check` 通过；部署后外部副本 1.16.0 冒烟 T1 自动派发→completed、T2 自动 coder→verifier→mock PASS isolated reviewer→completed、mock wake 各 1 次；仓库源与外部副本 hash 一致 | 不做：`optional`/`waitForRunning=false`/`shutdown=true`/`decisionPolicy` 执行；M4 UI/最终汇总页面/自动关机；无后台守护/定时器（deadline 仍依赖后续调用触发）；无 worktree/PR/CI/跨机；不自动 commit/push/release；无跨模型外部集成；真实 Pi 模型严格 verdict 遵循度未验证；异步 spawn error 未直接测试；Skill 文案未更新（1.13.0） | M2 |
| **M4 报告/关机/API/UI + 文档验收** | **已完成并验收通过（代码）；已部署 1.17.0** | 共享 `buildGoalReport`/`finalReport`；`goal report`（json/markdown/text，纯读，固定章节）；可选关机钩子（默认关闭、双重门控 `stopPolicy.shutdown` && `goal start --allow-shutdown`、`shutdownAuthorizedAt`、绝对路径 argv、dry-run、at-most-once）；Rust 只读 API `get_collab_goals`/`get_collab_goal`；协作页 Goal 只读页签（五页签序、3s 轮询、旧兼容、无 mutation 按钮）；结构化脱敏；reviewer 修复后 verifier 复核 | 协作桥接器报告/关机模块；Rust Tauri API/`lib.rs` 注册；协作页 Goal 页签与 8 语言 keys；`collab_worker.js` / `collab.rs` 版本同步；验证记录 | 最终 `collabWorker.test.ts` **114 passed**（1 次既有队列优先级 batch wake flake 重跑通过）；Goal UI 测试 67 passed（`CollabAgentPage` + `CollabGoalPanel`）；`pnpm typecheck` 通过；Goal keys 0 缺失/0 多余；`localeParity` 既有 2 项无关失败；`cargo fmt --check`、`cargo check --locked --lib`（63 warnings/0 error）、`cargo test --locked --lib collab`（29 passed）、`git diff --check` 通过；外部副本 1.17.0 dry-run 冒烟 `goal report` json/md/text 纯读、T1/T2 自动派发/report final:true、未真实关机 | 不做：真实关机执行/验证（仅 dry-run/注入 runner，绝不实际关机）；`waitForRunning=false`/`decisionPolicy`/`optional` 执行；真实桌面 GUI/真实 Tauri invoke 实机验证；无后台守护/定时器；无 M5 Worktree/PR/CI/跨机；不自动 commit/push/release；Skill 文案未更新（1.13.0）；未运行前端全量/未构建安装包 | M3 |
| **M5 Worktree 并行模式** | **已完成并验收通过（代码）；4.0.65.6 已发布；4.0.65.7 补丁待发布（桥接器 1.18.1 已部署）** | 见 4.9：默认 shared 不变；`worktree` 可选对象（enabled 默认 false、parallelism auto/1/2/3、baseRef main、mergeToMain true、sharedDirectories 默认 node_modules）；managed worktree/任务分支；任务级会话隔离；并行调度/allowedPaths 冲突；越界 staging 阻断；PASS 合入 integration；仅全 done+clean+baseRef 自动本地合入 main（不 push）；失败/冲突保留并转 `needs_decision`/`awaiting_merge`；共享目录 junction/symlink 安全与清理；reviewer 5 项阻塞修复并复核；4.0.65.7 修并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`）与 CI 测试 | Goal Runner/队列锁/worktree 管理；`collab_worker.js` / `collab.rs` 版本同步；验证记录 | 最终 `collabWorker.test.ts` **140 passed**（M5 新增 22 项 + 会话隔离/阻塞修复测试）；4.0.65.7 补丁后 **141 passed ×2**、M5 auto 单测 ×10、`commands::pi_packages::tests` 10；`pnpm typecheck`、`cargo fmt --check`、`cargo check --locked --lib`、`cargo test --locked --lib collab`（29 passed）、`git diff --check` 通过；外部副本 1.18.0/1.18.1（1.18.1：389,044 字节，SHA256 `b0cfc1c5effbbd6ba61751038c56fd8c5cb0ecb9d1e032875e6a19e2216c4c5e`）CLI 冒烟 worktree 配置/parallelism/非法 sharedDirectories 拒绝/report 纯读通过；CI Run 53022096625 其他 job 已通过，剩余 3 项修复待新 CI 确认 | 不做：真实大型仓库/Pi 并发/GUI/关机实机验证；共享目录不自动装依赖；Windows junction/POSIX symlink 真实行为待实机；无后台守护/定时器；不做 PR/CI/跨机；不 push/发布；Skill 文案未更新（1.13.0）；`optional`/waitForRunning=false/decisionPolicy 仍仅存储 | M4 |

补充原则：

- M1–M5 已按“桥接器/CLI 优先”落地（M1 校验/落盘/只读查询，M2 自动派发/对账/deadline/唤醒，M3 T0–T4 路由/自动 verifier-isolated reviewer/回修/严格 verdict/隔离，M4 报告/只读 Goal 页签/只读 API/可选关机钩子，M5 Worktree 并行/隔离/合并/清理）；默认 shared 不变。
- 各里程碑均应记录“已验证/未验证/待确认”，不把计划或静态检查写成实测结果；M1–M5 实测结果见 1.3（M4 见 [Goal M4 验证记录](./maintenance/goal-m4-validation-zh.md)，M5 见 [Goal M5 验证记录](./maintenance/goal-m5-validation-zh.md)）。
- 后续扩展需先停下定稿兼容方案，不在里程碑中临时改坏现有行为。

### 5.1 后续排期与待办（防忘）

1. **4.0.65.5 已发布**：v4.0.65.5 已发布（commit `4f281c97a`）；4.0.65.5 发布后未关机。
2. **M5 Worktree 并行模式**：已完成并验收通过（代码），已包含在已发布的 4.0.65.6 中；默认 shared 不变；4.0.65.7 补丁修复并行锁竞态后桥接器 1.18.1 已部署。
3. **定价统计 bug 已修复**：provider `tokey`、模型 `group/auto-deepseek-v4.1-flash`（及点号变体）未定价根因为 `auto-` 网关前缀未剥离、无法匹配 canonical `deepseek-v4.1-flash`；已修复（同步 `find_direct_model_pricing_row`，保留显式自定义 alias 优先；`group/auto-kimi-k3-2-flash` → `kimi-k3.2-flash`）；应用启动 `backfill_missing_usage_costs()` 回填最近明细零成本 `group/auto-*` 行（幂等）；`muse-ember-1.1`、`deepseek-v4.1-flash-fast/free/eco`、unknown 仍保持未定价/待价格确认；已超 30 天被 rollup 剪枝旧汇总无法逐条恢复。
4. **CI 修复**：Rust Clippy 13 项、dead Tauri commands 清理、`ci.yml` backend-windows-clippy 对齐、前端测试/格式化修复已完成；CI Run `53022096625` 中 Ubuntu/Windows backend、Frontend Tests 1/2 & 2/2、typecheck/format/knip/build 已通过，剩余 3 项（M5 auto parallelism、M5 parallel deadline、macOS pi_packages）已在 4.0.65.7 修复，**仍需推送后新 CI 确认，不写成 CI 已全绿**。
5. **4.0.65.6 已发布**：v4.0.65.6 已发布（commit `31c75093a`），发布后未关机；其 CI 暴露 M5 并行锁竞态与测试问题。
6. **4.0.65.7 补丁待发布**：内部 `4.0.65+7` / 显示 `4.0.65.7` 尚未打包/发布；修复 Worktree 并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`）、M5 deadline/macOS 测试；桥接器 1.18.1 已部署，Skill 1.13.0 未更新 Goal 文案；发布完成后关机（待发布，不写成已发布/已关机）。

## 6. 待确认事项（按 M1–M5 实际决策标注）

1. **Goal Spec 格式**：M1 已定稿为 JSON-only（Schema version 1，`specVersion` 缺省 1），M2–M4 未改 Schema；M5 新增可选 `worktree` 对象（enabled/parallelism/baseRef/mergeToMain/sharedDirectories，见 4.9）；不做 YAML/Markdown 解析；M4 仅新增 Goal 只读页签（无创建/启动/决策/关机表单）；是否提供创建 UI 表单/自然语言计划书转结构化 Spec 留给后续（待确认）。
2. **入口形态**：M1 已实现 `goal create/list/status/--help`；M2 已新增 `goal start/advance/decision`；M3 未新增命令（`goal --help` 增加 M3 路由/verdict/限制说明）；M4 新增 `goal report` 与协作页 Goal 只读页签（不提供启动/决策/取消/关机按钮或开关）；M5 在 `goal start` 增加 `--parallelism auto|1|2|3` 覆盖（不新增命令）；后续若增加 UI 操作入口待确认。
3. **T0 文档是否允许主 Agent 直办**：仍待确认；M3/M4 未允许主 Agent 直办 T0（仍走 `coder-docs`，只是 T0 不自动衍生阶段）；若允许例外需明确允许路径与记录方式。
4. **截止时 pending 任务处理**：M2 已实现 `stopPolicy.pendingAtDeadline`：`skip` → `skipped` + 取消队列 pending；`cancel` → `cancelled` + 取消队列 pending；`keep` → 保持 pending，队列 entry 标记 blocked/parked（`goalDeadlineKept`，不派发、不影响普通队列批量唤醒）；M3 自动 verifier/reviewer/rework 阶段同样受 deadline 门控，到点不派新阶段、运行中阶段不强杀，完成后 `deadline_reached` 且 final resync 后再次 apply pending 策略；M4 `goal report` 为纯读，不改变 deadline 处理；M5 Worktree 模式下到点不新建/不派 pending、不强杀，完成后按保守合并策略收尾。deadline 处理依赖后续桥接调用触发（无后台定时器）；是否引入后台定时器待后续决定。
5. **自动关机确认**：M1–M3 `stopPolicy.shutdown` 仅校验/存储；M4 **已实现可选关机钩子**：默认关闭，必须同时满足 `stopPolicy.shutdown === true` 与 `goal start --allow-shutdown` 显式授权（`shutdownAuthorizedAt`）；`goal create` 不授权；`goal advance --allow-shutdown` 返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START`；支持 `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1`；固定绝对路径 argv；at-most-once 崩溃恢复标 failed 不重试；**真实关机从未执行**（仅 dry-run/注入 runner），真实 Windows shutdown / Linux systemctl 实机未验证；`waitForRunning=false`/`decisionPolicy` 仍仅存储；是否在真实环境启用关机需用户显式确认。
6. **审查隔离默认行为**：M3 已定稿并实现会话/上下文隔离（自动 reviewer `isolated: true`/`read-only`、一次性随机 UUID sessionId、隔离锁 `reviewer__isolated__<jobId>`、不读写固定 state、可取消/无锁残留、盲审 brief 范围、不含实现者 summary/固定上下文/完整 evidence）；M4 Goal 只读页签展示 verification/review 详情；M5 Worktree 模式下所有 worktree job 与 isolated reviewer 使用每 job 一次性 UUID sessionId，不读写固定角色 state，shared 普通任务保持固定会话/role state；未新增跨模型外部集成，是否引入跨模型 role 配置待后续；shared 模式仍共享 `PI_CODING_AGENT_DIR`/workspace 为已声明边界。
7. **worktree/PR 边界**：M5 已实现（见 4.9）：默认 shared 不变、`worktree` 显式启用、managed worktree/任务分支、任务级会话隔离、allowedPaths 冲突并行、保守本地合入 `main`（不 push/不发布）、失败/冲突保留并转 `needs_decision`/`awaiting_merge`、共享目录安全与清理；不做 PR/CI/跨机；真实大仓库/Pi 并发/GUI/关机未验证，Windows junction / POSIX symlink 真实行为待实机。
8. **时间语义与 race**：M1/M2 已定稿 `deadline` 可选（缺省/null/带时区 ISO-8601；无截止时 `deadlineMode: "all-terminal"`，全部终态且无可派发任务即结束）；M2/M3 已在 `dispatchQueue` 对 Goal entry 检查 Goal running 且未过期，M3 deadline 到点不派新 verifier/reviewer/rework、final resync 后再次 apply pending 策略；M4 无后台守护/定时器变更；M5 Worktree deadline 不新建/不派 pending、不强杀，完成后按保守合并策略处理；deadline 处理仍在后续桥接调用触发；是否引入定时器/更多时区配置待后续确认。
9. **Goal 状态文件位置/命名**：M1 已定稿 `projects/goals/<projectKey>.json`（版本 1，`{version:1, project, goals:[...]}`；单项目多 Goal）；M2/M3 增加阶段字段/历史/脱敏/`finalReport`，M4 增加 `shutdownAuthorizedAt`/`shutdown` 等报告与关机状态字段，M5 增加 worktree/parallelism/冲突/合并摘要字段但未改文件路径；兼容旧状态（缺字段回退）；是否拆分 Goal Spec 与运行状态文件、后续迁移规则待确认。
10. **失败重试/熔断默认值**：M3 已定稿：T0/T1/T4 cap 0、T2 默认 1、T3 默认 2（硬上限 2）；`maxRetries > 0` 取 `min(maxRetries, tierCap)`；原实现/回修队列 failed/cancelled、verifier/reviewer FAIL、缺失 verdict、阶段失败触发回修或触顶；T3 第 3 次失败转 `needs_decision`；不无限重试。M4/M5 未改回修/熔断规则；`optional` 仍仅存储，无特殊 optional 语义；Goal queue entry 不参与队列自动重试，`queue retry` 对 Goal entry 返回 `GOAL_RETRY_UNSUPPORTED`；M5 worktree 越界/合并冲突转 `needs_decision` 保留，不自动重试。
11. **现有唤醒/通知语义**：M2/M3 已定稿；M4 终态唤醒与共享 `finalReport` 一致；Goal 中间任务/阶段不逐条/批量唤醒；Goal entry `noWake:true`、`notifyOnDone:false`；Goal 终态只唤醒一次，最终唤醒含 goalId/状态/任务计数/失败-阻塞-决策摘要/tier/轮次/verdict 摘要/日志路径；占位 `wakeStatus:"pending"`/`finalizePendingStatus` 持久化后发送，重复 start/对账不重发；崩溃在发送中恢复标记 failed 不重发（at-most-once，可能丢失一次通知）；M5 worktree 任务同样不新增普通唤醒，终态报告包含 worktree/并行/合并摘要。是否接受该语义/增加补偿待确认。
12. **Goal 与队列多项目/多 Goal 并发**：M2/M3 已定稿单项目同时仅允许一个 running Goal（冲突 `GOAL_RUNNING_CONFLICT`），多 Goal 可存储但仅一个运行；M4 Rust API/Goal 只读页签可列出多项目多 Goal，但不提供启动/并发操作；M5 已实现单 Goal 内多任务 `effectiveParallelism` 并行（auto=3 硬上限，1 等价串行），不等同多 running Goal；只读并行上限复用现有队列设置；是否允许同一项目并行多个 running Goal 待后续决定。
13. **Skill 文案与真实模型验证**：`SKILL_VERSION` 仍为 1.13.0，Skill 文案未包含 Goal/M3/M4/M5 说明；主 Agent 依赖本文档、`goal --help` 与 Goal 页签。是否更新 Skill 文案待后续；真实 Pi 模型对严格 `GOAL_VERDICT` 行的遵循度未在真实环境验证（缺失按失败保守处理），异步 spawn error 未直接测试；真实大型仓库、真实 Pi 并发、Windows junction/POSIX symlink 真实行为、真实桌面 GUI/真实关机未验证。
14. **M4/M5 未验证项与当前发布排期**：4.0.65.5 已发布（commit `4f281c97a`）；4.0.65.6 已发布（commit `31c75093a`，发布后未关机）；CI Run `53022096625` 暴露 3 项失败（M5 auto parallelism 锁竞态、M5 parallel deadline fixture、macOS pi_packages 测试），已在 4.0.65.7 修复；桥接器 1.18.1 已部署（4.0.65.6 正式 Release 不变）；当前 `4.0.65+7` / 显示 `4.0.65.7` 尚未打包/发布，发布完成后关机（不写成已发布/已关机）；CI 剩余 3 项需推送后新 CI 确认；定价统计 bug 已修复；真实桌面 GUI、真实 Tauri invoke、真实关机、Linux systemctl/Windows shutdown 实机、Worker 原始日志全文脱敏均未验证。

## 7. 风险与边界

- **部署与 Skill 文案不同步**：4.0.65.6 已发布（commit `31c75093a`）；4.0.65.7 补丁已部署外部真实运行副本桥接器 1.18.1（389,044 字节，SHA256 `b0cfc1c5effbbd6ba61751038c56fd8c5cb0ecb9d1e032875e6a19e2216c4c5e`，与仓库源一致，无新备份）；`SKILL_VERSION` 仍为 1.13.0，Skill 文本未包含 Goal/M3/M4/M5 说明；主 Agent 依赖本文档、`goal --help`、Goal 页签与用户手册了解能力；未来部署需独立受控流程。
- **M5 并行锁竞态（4.0.65.6 CI 暴露，4.0.65.7 修复）**：锁文件先创建空文件再写 JSON，并行完成进程可能读到空/不完整锁误判 stale 删除，多个进程并发进入 `advanceGoalLocked` 导致状态更新丢失；4.0.65.7 新增 `PARTIAL_LOCK_GRACE_MS=5000`，对新鲜空/半写锁等待并视为占用、旧空锁可回收，并新增回归测试；默认 shared 模式行为不变；CI 新提交后仍需确认。
- **无后台守护/定时器（重要限制）**：deadline 到点处理/推进只在后续桥接调用（`goal start/advance/decision/report`、队列完成/reconcile、`queue list/status` 等）触发；系统完全空闲且无任何调用时不会在截止瞬间主动处理/唤醒；M3–M5 同依赖这些调用触发；是否引入后台定时器待后续决定。
- **最终唤醒 at-most-once**：终态唤醒先持久化占位再发送；进程恰在发送中崩溃则恢复标记 wake failed 不重发，可能丢失一次最终通知；状态/任务结果/最终报告仍已落盘可查。
- **真实关机风险/未验证**：M4 关机钩子默认关闭且需 `stopPolicy.shutdown === true` **且** `goal start --allow-shutdown` 双重授权；`goal create` 不授权，`goal advance --allow-shutdown` 返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START`；测试全程 dry-run/注入 runner，**真实关机从未执行**；真实 Windows `shutdown.exe` / Linux `systemctl poweroff` 实机未验证，macOS/其他返回 `unsupported`；`shutdown.status` at-most-once，崩溃 pending 恢复标 failed 不重试；绝不得在无用户显式确认时执行真实关机。
- **真实桌面 GUI / 真实 Tauri invoke 未验证**：Goal 页签 67 项 UI 测试通过，但未在真实桌面 GUI 实机操作，也未验证真实 Tauri invoke 链路；3 秒轮询、错误重试、旧 finalReport 回退提示、只读无操作按钮等需后续桌面验收确认。
- **真实大型仓库 / 真实 Pi 并发未验证**：M5 的 worktree 并行、任务隔离、合并/清理经过单测与 mock/CLI 冒烟，但未在真实大型仓库、真实 Pi 并发、真实依赖安装/缓存场景下验证；共享目录不自动装依赖（`node_modules` 链接策略）；Windows junction / POSIX symlink 真实行为待实机确认。
- **Worktree 保守合并与保留行为**：仅当全部任务 done + 主工作区 clean + 位于 `baseRef` 才自动本地 `git merge --no-ff` 合入 `main`（不 push/不发布）；有 failed/cancelled/skipped/blocked/needs_decision 或 dirty/非 baseRef/冲突时保留 integration 并记 `needs_decision`/`awaiting_merge`（`mergeToMain:false` 等待手动），不破坏 main；清理失败报告 `cleanupFailed`/nextSteps；人工 worktree 永不自动删；worktree 任务可能不激活主项目（已声明边界）；失败/取消/冲突保留 worktree/分支，不自动丢弃。
- **真实模型 verdict 遵循度**：严格 `GOAL_VERDICT` 解析已通过单测/CLI 冒烟（含 mock PASS/FAIL），但真实 Pi 模型在复杂输出中的遵循度未在真实环境验证；缺失/非法 verdict 按失败保守处理，可能造成额外回修/触顶 `needs_decision`。
- **异步 spawn error 未直接测试**：同步 launch 失败路径已验证推进 auto 阶段到 `needs_decision`；异步 child error 仅代码审查、未故障注入，仍需后续验证。
- **原始日志未全文脱敏**：`redactGoalSensitive`/`redactGoalText`、`goal status` 输出层、Rust warnings 覆盖结构化字段；原始 Worker 日志文件仍保留完整 stdout/stderr（未全文脱敏）；共享目录不复制 `.env`/密钥但需避免日志/凭据外传。
- **共享 workspace / PI_CODING_AGENT_DIR**：M5 worktree 模式为任务提供 per-task worktree 文件系统隔离与每 job 一次性 sessionId；shared 模式仍共享 `PI_CODING_AGENT_DIR`/workspace（固定会话/role state）；跨模型外部集成未新增；worktree 任务不更新固定 role state（结果/历史通过 Goal/job/日志查看）。
- **Goal/Worktree 锁等待与竞争**：`goal create`/写操作加 Goal 独立锁，busy 返回 `GOAL_LOCK_BUSY`（约 3s 等待）；Goal 锁竞争等待 + pending-advance/drain；worktree 使用 shared/worktree exclusive 项目级原子互斥与 registry/gate；取消/失败异常需一致释放；高频操作可能遇到锁竞争，需重试。
- **仅存储字段风险**：`optional`、`stopPolicy.waitForRunning=false`、`decisionPolicy` 仍仅存储，不执行特殊 optional 语义/不同等待/自动决策跳过；M4 已实现 `stopPolicy.shutdown` 双重门控/默认关闭/dry-run 但真实关机未验证；M3 已实现 tier 路由/回修上限/verdict，M5 已实现 worktree/并行/合并/隔离。
- **审查与复核记录**：M3 首轮 verifier 94 passed，reviewer 2 项必须修复 + 建议修复后复核通过，最终 103 passed；M4 实现后 reviewer 修复后端/前端项，verifier 复核通过；M5 verifier 首轮发现同角色并行固定会话/role state 竞争已修并复核，reviewer 5 项阻塞（清理安全/`git add -A` 越界/exclusive 互斥/Goal 锁竞争/sharedDirectories 校验）已修并复核，最终 140 passed；不应写成“实现后从未发现问题”。
- **测试与验证观察**：4.0.65.6 验收为 `collabWorker.test.ts` 140 passed、前端全量 6478 passed / 0 failed；4.0.65.7 补丁后 `collabWorker.test.ts` 141 passed ×2、M5 auto 单测 ×10、`commands::pi_packages::tests` 10、`collab` 29、clippy 0 error、typecheck/format/check/diff 通过；CI Run `53022096625` 其余 job 已通过，剩余 3 项修复待新 CI 确认（不写成 CI 已全绿）；Rust 全量 lib 本机 6440 passed / 13 failed / 14 ignored 为既有环境/并行 flaky；`terminal_launch` Copilot 顺序敏感风险。
- **兼容性风险**：M2/M3 的 Goal entry 门控、M4 的只读 API/报告/关机钩子、M5 的 worktree registry/锁/会话隔离与合并/清理均不改变普通非 Goal 与默认 shared 行为；worktree 为显式可选，不启用时保持原行为；后续变更仍需回归测试。
- **重启/重复派发**：M2/M3 已实现重启/对账/Goal task 丢失/未入队恢复幂等、不重复派发；M4 finalReport/关机状态先持久化再动作；M5 重启对账多任务 worktree 不重复建/派发/提交/合并；剩余风险主要是唤醒/关机崩溃边界、锁竞争、清理失败与异步 spawn error。
- **失败/阻塞/触顶终态**：T2/T3 失败/触顶由回修或转 `needs_decision`；T3 第 3 次失败转 `needs_decision`、依赖 blocked、独立任务继续，Goal `completed_with_issues`；M5 越界/合并冲突转 `needs_decision` 保留；不自动无限重试/自动返工；`decisionPolicy` 不自动执行，需显式 `goal decision`。
- **上下文膨胀**：固定 Pi 会话长期运行可能导致上下文膨胀；M3 隔离审查会话、M5 worktree 每 job 一次性会话减少固定上下文污染，但 shared 固定会话仍会增长；必要时另设计会话重建/压缩。
- **凭据与敏感信息**：Goal Spec、任务简报、状态文件、日志与最终报告不得写入密钥、SSH 密码、私钥、API Key、token 或真实本地敏感路径；共享目录不复制 `.env`/密钥；结构化字段已脱敏但原始日志未全文脱敏；关机钩子绝不能用于无授权脚本。
- **大计划拆解质量**：M1 校验基础结构；M3 路由/回修/判定、M4 报告/UI、M5 worktree/并行/allowedPaths 冲突已实现，但效果仍依赖计划书任务粒度/语义质量，复杂计划需人工审视。
- **不夸大未实现能力**：本文中 M1–M5 已实现/已验证内容以第 1.3 节与 [Goal M4 验证记录](./maintenance/goal-m4-validation-zh.md)、[Goal M5 验证记录](./maintenance/goal-m5-validation-zh.md) 为准；4.0.65.6 已发布（commit `31c75093a`），4.0.65.7 尚未打包/发布、发布后关机（不写成已发布/已关机）；CI 剩余 3 项修复待新提交确认，不宣称 CI 已全绿；真实关机仅 dry-run/注入验证，不宣称已实机关机；不 push/release、不承诺 PR/CI 收口。

## 8. 相关文档

- [协作代理队列模式（已实施）](./AISWITCH_COLLAB_QUEUE_PLAN_ZH.md)
- [特色功能清单索引](./AISWITCH_PLUS_FEATURES_ZH.md)
- [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)
- [Linux 特色清单与适配说明](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md)
- [Linux 验证记录](./maintenance/linux-validation-zh.md)
- [Linux 今晚 Goal 模式推进计划（执行样例）](./plans/linux-ai-switch-goal-plan-zh.md)
- [Goal M4 验证记录](./maintenance/goal-m4-validation-zh.md)
- [Goal M5 验证记录](./maintenance/goal-m5-validation-zh.md)
- [用户手册](./user-manual/README.md)
