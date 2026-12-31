# Goal 模式 M4 只读调研：UI、最终汇总与可选关机钩子落地路径

## 1. 结论摘要

1. **M1–M3 已实现 Goal 状态、阶段字段、终态 `finalReport` 与终态单次唤醒，但 M4 仍缺：**
   - 结构化最终汇总不完整：`finalReport` 只有任务明细与计数，缺少顶层 `verification`/`review` 汇总、`blocked`/`needsDecision` 列表、`nextSteps`（次日建议）、`artifacts`、`unverified` 等；
   - 没有 `goal report` 命令或可读文本报告；
   - 没有自动关机钩子，`stopPolicy.shutdown` 仍仅校验/存储（默认 `false`）；`stopPolicy.waitForRunning=false`、`decisionPolicy`、`optional` 也仍仅存储；
   - Rust/Tauri 没有 Goal 查询 API，前端协作页没有 Goal 页签/区块。
2. **桥接器仓库源与外部运行副本当前完全一致，均为 1.16.0**：`src-tauri/src/commands/collab_worker.js` 与 `C:\Users\b1497\.aiswitch-collab\aiswitch-collab.mjs` 均 7642 行、253074 字节，SHA-256 `053395c3d5503da3f33a59bdac7c3af6d0d9cfc5fc75b1d9778b4c8bf9bc1b7e`。M4 若修改桥接器（报告/关机钩子），需同步 `collab.rs::BRIDGE_VERSION` 并升版本（建议 `1.17.0`），且部署前外部运行副本仍是 1.16.0。
3. **当前真实状态目录没有 Goal 数据**：`C:\Users\b1497\.aiswitch-collab\projects\goals` 尚不存在，UI 初始为空；测试中 Goal 状态文件位于 `projects/goals/<projectKey>.json`，不污染 `workers()` 扫描的 `projects/*.json`。
4. **最小可验收 M4 建议拆为四步**：桥接器报告/关机钩子（coder-backend）→ Rust Goal 只读 API（coder-backend）→ 协作页 Goal 页签（coder-frontend，只读展示即可满足“可查询进度/最终汇总”）→ 文档/验收（coder-docs/verifier）。UI 操作按钮（start/advance/decision）可后置；`waitForRunning=false`/`decisionPolicy` 建议先确认语义，不擅自执行。

## 2. 现有 Goal 状态、输出与 finalReport 结论

### 2.1 状态文件与字段

- 状态路径：`projects/goals/<projectKey>.json`（`goalStatePath` `collab_worker.js:4384-4386`），结构 `{version:1, project, goals:[...]}`，单项目多 Goal（`writeGoalState` `:4896-4902`、`readGoalState` `:4834-4894`）。
- Goal 记录字段（`buildGoalRecord` `:4903-4953`）：`goalId/specVersion/title/objective/deadline/stopPolicy/decisionPolicy/specHash/status/createdAt/updatedAt/tasks[]`。
- Task 字段（`:4903-4953`）：`taskId/title/description/role/tier/dependsOn/allowedPaths/forbiddenPaths/acceptance/maxRetries/optional/status/phase/round/reworkCount/queueId/jobId/attempts/evidence/summary/error/decision/skipReason/blockedReason/startedAt/finishedAt/updatedAt/verification/review/lastVerdict/implementation/lastFailure/reworkPending/reworkHistory/verificationHistory/reviewHistory`。
- Goal 状态：`active` → `running` → 终态 `completed` / `completed_with_issues` / `deadline_reached`（`GOAL_TERMINAL_STATUSES` `:4998-5003`）。Task 状态：`pending/running/done/failed/cancelled/blocked/skipped/needs_decision`（`:4365-4378`）；`needs_decision` 即“待确认”。
- `goalSummary`（`:4982-4996`）仅返回 `goalId/title/status/deadline/deadlineMode/specHash/taskCount/taskCounts/createdAt/updatedAt`；`goalTaskSummary`（`:4971-4980`）仅返回 `taskId/title/role/tier/status/dependsOn`。
- 命令输出（`goalCommand` `:7078-7310`）：
  - `goal create`：返回 `ok/created/existing/project/projectKey/goalId/specHash/status/deadline/deadlineMode/taskCount/tasks(摘要)`；
  - `goal list`：返回 `{ok,project,projectKey,goalCount,goals:[goalSummary]}`；
  - `goal status`：返回 `{ok,project,projectKey,goalId,status,deadline,deadlineMode,taskCount,taskCounts,tasks,goal}`，其中 `goal` 是完整记录（含 `finalReport`、历史字段）；
  - `goal start/advance/decision` 返回对应 goal 状态/任务/决策结果（`:6755-7077`）。
  - 当前无 `goal report` 命令；`usage()` `:7336-7356` 明确写“never auto-shutdown”和 stored-only 字段说明。

### 2.2 `finalReport` 实际结构与缺口

`finalizeGoalLocked`（`:6483-6547`）当前写入的 `finalReport`：

```
{
  goalId, status, finishedAt, deadline, deadlineMode, taskCounts,
  tasks: [{
    taskId,title,role,tier,status,dependsOn,
    error,summary,blockedReason,skipReason,decision(脱敏),
    logPath,reportPath,phase,round,reworkCount,maxReworkRounds,
    lastVerdict,verification,review,implementation,lastFailure,reworkHistory
  }]
}
```

与 M4 要求“最终汇总包含任务/验证/阻塞/待确认/次日建议”对比，**缺失/不足**：

- 缺少 Goal 级 `title`/`objective`/`startedAt`/`stopPolicy`/`decisionPolicy`（`goal.status` 顶层有完整 goal，但独立报告/`finalReport` 不完整）；
- 缺少顶层 `verification` / `review` 汇总（目前只有每个 task 的 latest `verification`/`review`，且 `finalReport.tasks` 未包含 `verificationHistory`/`reviewHistory`/`evidence`）；
- 缺少显式的 `blocked`、`needsDecision`（待确认）列表；
- 缺少 `nextSteps`（次日建议）字段；
- 缺少 `artifacts`（报告/日志/证据路径汇总）与 `unverified`/`notRun`/`skipped` 汇总；
- 缺少 `wake`（`wakeStatus/wakeError/wakeFinishedAt`）与 `shutdown` 状态；
- 现有 `buildGoalFinalWakePrompt`（`:6403-6440`）按任务逐行列出 status/phase/round/verify/review/decision/blocked/log，但没有独立的验证汇总、阻塞/待确认/次日建议/产物/未验证章节；最终唤醒仍受 at-most-once 保护（`:6441-6481`），占位 `finalizePendingStatus`/`wakeStatus:"pending"` 先落盘再发送（`:6488-6505`）。
- 脱敏：`finalReport` 与 task summary 已对 error/summary/decision/blocked/skip 做 `redactGoalText`（`:6507-6538`、`:5187-5200`）；新增报告字段/文本渲染必须继续使用脱敏后的值，不能输出原始 Worker 日志全文。

### 2.3 建议新增/扩展的字段与命令

**建议在 `collab_worker.js` 抽取共享报告构建函数**（供 `finalizeGoalLocked`、`goal report`、最终 wake 共用，避免三处格式漂移）：

```json
{
  "reportVersion": 1,
  "final": true,
  "goalId": "...",
  "title": "...",
  "objective": "...",
  "status": "completed_with_issues",
  "startedAt": "...",
  "finishedAt": "...",
  "deadline": null,
  "deadlineMode": "all-terminal",
  "stopPolicy": { "pendingAtDeadline": "skip", "waitForRunning": true, "shutdown": false },
  "decisionPolicy": { "onDecisionRequired": "skip-and-record" },
  "taskCounts": { "...": 0 },
  "tasks": [ /* 现有任务明细 + evidence/verificationHistory/reviewHistory 摘要 */ ],
  "verification": [ { "taskId": "...", "status": "...", "verdict": "...", "round": 0, "reason": "..." } ],
  "review": [ { "taskId": "...", "status": "...", "verdict": "...", "round": 0, "isolated": true, "reason": "..." } ],
  "blocked": [ { "taskId": "...", "reason": "..." } ],
  "needsDecision": [ { "taskId": "...", "title": "...", "reason": "...", "decision": { ... } } ],
  "nextSteps": [ "...（由 failed/blocked/needs_decision/skipped/unverified 确定性推导，脱敏）..." ],
  "artifacts": [ { "taskId": "...", "reportPath": "...", "logPath": "...", "evidence": [...] } ],
  "unverified": [ { "taskId": "...", "reason": "..." } ],
  "wake": { "status": "...", "agent": "...", "error": "...", "finishedAt": "..." },
  "shutdown": { "enabled": false, "status": "not_requested", "requestedAt": null, "finishedAt": null, "error": "" }
}
```

- `nextSteps` 只做确定性推导（例如 `needs_decision` 任务列出需人工确认的 taskId/原因，`blocked` 依赖链列出待解除依赖，`failed/cancelled/skipped` 列出需次日检查的任务，`unverified` 列出缺失验证的任务；无问题时返回空数组或“无待办”说明），不要臆造外部事实/命令。
- 建议新增桥接器命令 `goal report --project <dir> --goal-id <id> [--format json|markdown|text]`（纯读，无锁/无写入）：
  - 终态：输出 `final:true` 与完整 `finalReport`；非终态：输出 `final:false` 与当前进度摘要（避免无报告可查），不强制要求终态；
  - `markdown/text` 固定章节：Header/Goal、任务与计数、验证与审查、阻塞、待确认、次日建议、产物/日志、未验证项、唤醒/关机状态；不得包含原始日志正文或密钥；
  - `json` 格式返回稳定字段供 Rust/UI/文档使用。
- `goal status` 已返回完整 `goal`（含 `finalReport`），M4 UI 可直接使用；`goal report` 主要服务无头 CLI/最终报告与统一格式。若新增 `goal report`/`shutdown`，需将 `BRIDGE_VERSION` 升至 `1.17.0` 并同步 `collab.rs:20`；现有测试硬编码版本断言在 `tests/collab/collabWorker.test.ts:1744,1749,1763` 需更新。

## 3. 关机钩子方案与安全边界

### 3.1 当前现状

- `stopPolicy.shutdown` 默认 `false`（`DEFAULT_GOAL_STOP_POLICY` `:4357-4361`），校验为 boolean（`:4503-4511`）；目前仅存储，不执行（usage `:7347,7356`、测试 `tests/collab/collabWorker.test.ts:7432-7531` 明确断言 `shutdown: true` 仍 stored-only）。
- `finalizeGoalLocked` 是所有终态路径的汇聚点：`advanceGoalLocked` 的 deadline 终态（`:6646`）、任务全部终态（`:6714`）、恢复 `finalizePendingStatus`（`:6576`）都调用它；`advanceRunningGoals`（`:6730-6753`）被队列完成 `handleQueueJobFinished`（`:2118-2124`）、`dispatchQueue` 失败路径（`:2110-2114`）、`queue cancel`（`:3955-3958`）、`queue list`（`:4126`）、`status`（`:4179`）、`goal start/decision` 调用。**关机钩子放在 `finalizeGoalLocked` 写完终态/finalReport 之后，可覆盖所有终态路径。**
- 仓库内没有现成系统关机/重启封装：全仓搜索 `shutdown/poweroff/halt/reboot/systemctl/Stop-Computer/osascript` 仅命中网络 socket/proxy 的 `shutdown`、`shutdownGraceSeconds` 等，无 OS 关机 helper，需要新增。

### 3.2 推荐执行顺序与状态

建议在 `finalizeGoalLocked` 中保持现有“终态/唤醒 at-most-once”语义，并在终态写入成功后增加关机步骤：

1. 构建并写入终态 `goal.status/finishedAt/summary/finalReport`（先持久化报告，确保关机前数据落盘；保留现有 `finalizePendingStatus` + `wakeStatus:"pending"` 占位流程，避免改变现有终态唤醒语义）。
2. 完成/记录最终唤醒（现有 `sendGoalFinalWake`；若 `shutdown` 开启仍可保留唤醒，使用延迟关机避免立即打断唤醒与写盘；若产品决定关机模式抑制唤醒，需明确为独立决策并更新测试）。
3. 仅在满足全部条件时调用 `maybeRunGoalShutdown(project, state, goal)`：
   - `goal.status` 属于 `completed/completed_with_issues/deadline_reached`；
   - `goal.stopPolicy?.shutdown === true`；
   - 存在完整 `goal.finalReport` 且状态写入成功；
   - 尚未尝试过（`shutdown.status` 不是 `requested/failed/dry_run/not_authorized/skipped` 且无 `shutdownAttemptedAt`）；
   - 运行时授权通过（见 3.3）。
4. 执行前把 `goal.shutdown = { enabled:true, status:"pending", requestedAt, ... }` 写入状态文件；执行后更新为 `requested`/`failed`/`dry_run`/`unsupported`/`not_authorized` 并写入 `finishedAt`/`error`（截断脱敏）；**重复 `goal start/advance/status/reconcile`、重启或 `finalizeGoalLocked` 重入不得再次执行**；若崩溃在 `pending` 中途，恢复时只标记 `failed`/`unknown`，不自动重试，避免二次关机。
5. 关机命令使用固定 argv、不经过 shell、不拼接 Goal title/objective/路径/用户文本；记录失败但不抛出导致状态损坏，Goal 仍保持终态。

### 3.3 显式 opt-in 与安全建议

- 默认 `stopPolicy.shutdown=false`；仅在显式 `true` 时考虑执行。
- **强烈建议双重门控**：`stopPolicy.shutdown === true` **且**运行时显式授权（例如 `goal start --allow-shutdown` 持久化 `shutdownAuthorizedAt`，或环境 `AISWITCH_COLLAB_ALLOW_SHUTDOWN=1` 并由执行进程检查/记录）；没有授权时记录 `shutdown.status="not_authorized"`/`skipped`，不执行任何系统命令。
  - 理由：现有 M3 测试已经包含 `stopPolicy.shutdown: true` 的用例（`tests/collab/collabWorker.test.ts:7475-7529`），若 M4 直接执行会真的关掉测试机；双重门控可保持旧测试/误导入 Spec 安全，M4 新测试显式授权 + dry-run 才覆盖执行路径。
  - 若主 Agent 决定只以 Spec 字段作为 opt-in，则必须同步修改现有测试并确保测试环境强制 `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1`，风险更高。
- 平台命令建议（纯函数 `buildGoalShutdownInvocation(platform)` 返回固定 argv）：
  - Windows：`shutdown.exe /s /t 60`（或固定短延迟如 `/t 30`，给状态/日志落盘和唤醒留时间；不使用 `/c` 拼接用户文本）；
  - Linux：优先 `systemctl poweroff --no-wall`（若可用），否则 `shutdown -h +1`；不调用 `sudo`/不弹密码框，权限不足时记录 `failed`；
  - macOS：可标记 `unsupported` 或固定 `osascript` 命令，不作为今晚必需；不支持平台记录 `unsupported`；
  - 使用 `spawnSync(program, args, { shell:false, windowsHide:true, timeout:... })`，禁止 `exec`/`cmd /c`/字符串拼接；stdout/stderr 仅截断脱敏后记录错误。
- 测试策略：
  - `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1`：不实际 spawn，记录计划命令与 `shutdown.status="dry_run"`；所有 Goal 关机测试默认在 `makeWorkspace()`/测试 env 中开启 dry-run；
  - 导出纯函数 `buildGoalShutdownInvocation`/`shouldRunGoalShutdown` 做单元测试；对 `runGoalShutdownHook` 使用可注入 runner/mock 测试成功/失败/超时；
  - 测试必须覆盖：默认 false 不执行；`shutdown:true` 但未授权跳过；已授权 + dry-run 只记录一次；重复 `goal start/advance`/重启不重复；关机命令失败记录 `failed` 不崩；非终态不执行；`finalReport` 已落盘；现有 stored-only 测试按新语义更新；**禁止测试实际调用 `shutdown.exe`/`systemctl poweroff`/`shutdown`**。
- UI：只读展示 `stopPolicy.shutdown` 与 `goal.shutdown.status`（默认关闭；若开启显示明确警示）；不要在 UI 增加一键关机按钮/自动执行开关；若未来要提供开关，需默认关闭且仅写入 Spec/授权状态，由用户显式操作。

## 4. Rust/Tauri 协作 API 现状与最小方案

### 4.1 现状

- `src-tauri/src/commands/collab.rs` 现有 Tauri 命令（`#[tauri::command]`）：
  - 状态/配置/角色：`get_collab_status`（:1945）、`list_collab_pi_models`（:1699）、`save_collab_config`（:1706）、`save_collab_role`（:1731）、`delete_collab_role`（:1745）；
  - 桥接器/Skill：`install_collab_bridge`（:1952）、`install_collab_skill`（:1959）、`uninstall_collab_skill`（:1966）、`install_collab_all`（:1973）；
  - 队列/项目/会话：`reset_collab_worker`（:1980）、`get_collab_queue`（:1987）、`set_collab_project_mode`（:1994）、`cancel_collab_queue_task`（:2004）、`retry_collab_queue_task`（:2014）、`open_collab_folder`（:2024）。
  - 注册位置：`src-tauri/src/lib.rs:1521-1535`。
- 通用桥接器 runner：`run_bridge_json(project, args)`（`collab.rs:1771-1806`）检查桥接器安装后通过 `node_command().arg(bridge_path()).args(args).arg("--project").arg(&project)` 执行并解析 stdout JSON；非 0 时只提取 `error` 字符串返回 `Err(String)`（丢失 `code`/额外字段）。`get_collab_queue_inner`（:1866）复用该 helper；`normalize_project_path`（:1758）处理引号/空白。
- `get_collab_status_inner`（:1525）返回 `CollabStatus`，其中 `workers()`（:1232）扫描 `projects/*.json` 顶层，要求 JSON 同时有 `project` 与 `sessionId`；`projects/goals/` 是子目录，不带 `.json` 扩展，不会被 `workers()` 扫描；`CollabStatus.stateDir` 暴露根目录。
- **没有 Goal 相关 Rust 结构/命令**：`collab.rs`/`lib.rs` 无 `goal` 命令；`BRIDGE_VERSION = "1.16.0"`、`SKILL_VERSION = "1.13.0"`（`collab.rs:20-21`）。
- **没有系统关机/重启封装**：`src-tauri/src` 中 `shutdown` 仅为 socket/proxy/网络用途；若将关机放在桥接器，Rust 无需新增 OS 关机命令。

### 4.2 最小 Rust API 方案

建议新增只读 API（满足 M4 “可查询 Goal 进度/最终汇总”）：

1. `get_collab_goals() -> Result<Vec<CollabGoalProject>, String>`（或返回含 `warnings` 的对象）
   - 直接扫描 `collab_root_dir()/projects/goals/*.json`，解析 `{version:1, project, goals:[...]}`；
   - 返回每个项目 `{ project, goals: [CollabGoalSummary] }`，摘要字段与 `goalSummary` 对齐：`goalId/title/status/deadline/deadlineMode/specHash/taskCount/taskCounts/createdAt/updatedAt`；
   - 不依赖 `workers()`，因此**即使项目尚无 Worker 也能列出 Goal**（当前前端 `queueProjects` 仅从 `workers` 收集，不能复用）；损坏/不支持版本的 Goal 文件应记录 warning 或返回明确错误，不静默覆盖；
   - 排序稳定（按 project/updatedAt）。
2. `get_collab_goal(project: String, goal_id: String) -> Result<Value, String>`（或 typed `CollabGoalDetail`）
   - 复用 `run_bridge_json(&project, &["goal","status","--goal-id", &goal_id])`，返回 `value["goal"]`（完整 goal 含 `tasks`、`finalReport`、`wakeStatus`、`shutdown` 等）；
   - 走桥接器 CLI 保持状态校验/输出格式一致；若外部桥接器尚未升级到含 M4 的版本，返回错误，前端可结合 `get_collab_status().bridgeOutdated` 提示更新；
   - 若需要离线/少进程，也可 Rust 直接按 `projectKey` 读状态文件，但需重复 hash/校验逻辑；推荐先复用 bridge。
3. 可选操作命令（仅当 UI 需要 start/advance/decision 按钮时）：
   - `start_collab_goal(project, goal_id)` → `run_bridge_json(&project, &["goal","start","--goal-id", &goal_id])`；
   - `advance_collab_goal(project, goal_id)` → `["goal","advance",...]`；
   - `decide_collab_goal(project, goal_id, task_id, reason)` → `["goal","decision","--goal-id",..., "--task-id",..., "--reason",...]`；
   - 若增加这些命令，建议扩展 `run_bridge_json` 返回结构化错误 code（如 `GOAL_LOCK_BUSY`/`INVALID_GOAL_TASK_STATE`）供前端提示；M4 最小只读 UI 可先不加，CLI 操作即可。
4. 若 M4 新增 `goal report` 文本/Markdown，可再加 `get_collab_goal_report(project, goal_id, format)` 或直接让前端用 `finalReport` 渲染；最小方案无需额外命令。
5. 测试：在 `collab.rs` 的 `#[cfg(test)]` 中新增 `TestHome` 临时目录测试，覆盖 goals 目录扫描（含无 worker 项目）、摘要字段、损坏/不支持版本、`get_collab_goal` 参数/错误；更新 `BRIDGE_VERSION` 常量（若桥接器升级到 1.17.0）及现有版本测试；`lib.rs` 注册新命令；`cargo test --lib collab`、`cargo check --locked` 通过。

## 5. 前端协作页现状与最小 Goal UI 方案

### 5.1 现状

- `src/components/collab/CollabAgentPage.tsx`：
  - 类型：`CollabStatus/CollabWorkerSummary/CollabQueueStatus` 等全部内联（:32-160）；`export type CollabCategory = "overview" | "queue" | "workers" | "roles"`（:162）。
  - 页签：`PageTabs` 4 项：概览、队列任务、固定会话、角色定义（:1083-1120）；面板 overview/queue/workers/roles（:1126、:1584、:1865、:2411）。
  - 数据：直接 `invoke`（`get_collab_status` :243；`list_collab_pi_models` :251；队列 `useQueries` :428-440）；队列项目列表来自 `data.workers` 的 project（:419-426）；队列轮询 3s 仅在 queue 页签（:437）；无独立 `src/lib/api/collab.ts` 或 `src/types/collab.ts`。
  - 操作：安装桥接器/Skill、配置、角色 CRUD、取消队列任务、reset worker 等（:298-414、:509）。
- `src/App.tsx:293-297` 的 `collabViewState.category` 联合类型同样写死为 4 项，需要同步加 `"goals"`。
- i18n：`src/i18n/locales/{zh,en,ja,ko,ru,tr,zh-TW,de}.json` 均有 `collab` 对象（均从第 2413 行开始）；`tests/config/localeParity.test.ts` 要求所有 locale 键与英文完全对齐（缺/多/空均失败），因此新增 Goal 文案必须同步 8 个语言包。
- 测试：`tests/components/CollabAgentPage.test.tsx`（约 2745 行，约 50+ 用例）mock `@tauri-apps/api/core` 的 `invoke`，`mockApi()` 用 `baseStatus`、`defaultQueue`、按命令返回；未知命令默认返回 `current`（`CollabStatus`），新增 Goal 查询必须在 mock 中显式处理。现有测试明确断言 4 个页签及顺序（:488-575）和面板 DOM 顺序，新增页签需同步更新。

### 5.2 最小可验收 UI 建议

按 M4 验收“可查询 Goal 进度；最终汇总包含任务/验证/阻塞/待确认/次日建议；关机仅显式开启且汇总完成后执行；关闭开关回到原行为”，**只读展示即可作为 M4 UI 最小范围**，操作仍可由主 Agent/CLI `goal start/advance/decision` 完成：

- 新增 `goals` 页签（建议顺序：概览、Goal、队列任务、固定会话、角色定义；或队列后插入 Goal，需在任务简报固定并更新测试）：
  - 新增 `CollabGoalPanel`（建议 `src/components/collab/CollabGoalPanel.tsx`，保持页面文件可控）或页面内区块；
  - 数据查询：
    - `invoke<CollabGoalProject[]>("get_collab_goals")`（页签激活时加载；仅 `category === "goals"` 时启用；有 `running`/`active` Goal 时每 3s 轮询，切走停止，TanStack 默认窗口隐藏暂停；`staleTime:0`、`retry:false`）；
    - 选中/展开 Goal 时 `invoke<{goal: CollabGoal}>("get_collab_goal", { project, goalId })` 或 `goal status` 返回结构；加载/错误态；
    - 刷新按钮（同队列风格）。
  - 列表展示：按项目分组，项目组可折叠；Goal 行显示 `title`/`goalId`、状态徽标（`active`/`running`/`completed`/`completed_with_issues`/`deadline_reached`）、`deadline` 或“无截止（完成即结束）”（`deadlineMode: "all-terminal"` vs `"deadline"`）、`taskCounts`（pending/running/done/failed/cancelled/blocked/skipped/needs_decision）、`updatedAt`；默认展开运行中/首个 Goal；空状态说明需通过 CLI/Spec 创建 Goal。
  - 详情展示：`objective`、`stopPolicy`（含 `shutdown` 开关状态，默认关闭，明确显示“自动关机：关闭/已开启（需授权）”）、`decisionPolicy`、deadline、任务列表（`taskId/title/role/tier/status/phase/round/reworkCount/lastVerdict`；`verification`/`review` 的 status/verdict/round；`decision`/`blockedReason`/`skipReason`/`summary`/`error`/`logPath`/`reportPath`；可选折叠历史/evidence）。
  - 最终报告区：当 `goal.finalReport` 存在时按章节渲染：
    1. 概览/状态/起止时间/deadline；
    2. 任务计数与任务明细；
    3. 验证/审查汇总；
    4. 阻塞（blocked）；
    5. 待确认（`needsDecision`/`needs_decision`，显示原因与影响）；
    6. 次日建议（`nextSteps`）；
    7. 产物/报告/日志路径；
    8. 未验证项（`unverified`/`skipped`）；
    9. 最终唤醒状态（`wakeStatus/wakeError`）与关机状态（`shutdown.status`）。
    非终态 Goal 显示进度摘要并标注“进行中，尚未生成最终报告”。
  - 操作按钮：M4 最小只读即可；可选显示 CLI 提示/复制命令（`goal start/advance/decision`）但不直接执行。若需要 UI start/advance/decision 按钮，作为独立前端/后端子任务，需新增 Rust mutation commands、reason 输入框、错误提示和测试；不建议与只读面板同任务混做。
  - 关机开关：UI 不提供全局/一键关机开关；`shutdown` 由 Goal Spec 显式 opt-in 且需授权（见 3.3）；关闭/未启用 Goal 或 `shutdown:false` 时完全不影响现有 single/queue 行为，满足“关闭开关回到原行为”。若产品要求 UI 开关，需另定默认 false、写入 Spec/授权状态的交互与后端 API。

### 5.3 前端文件清单

- `src/components/collab/CollabAgentPage.tsx`：`CollabCategory` 增加 `"goals"`、`PageTabs` 增加 Goal 项、挂载 `CollabGoalPanel`/面板、复用现有样式/项目路径标签；或仅引入新组件。
- `src/components/collab/CollabGoalPanel.tsx`（新增，推荐）：Goal 列表/详情/finalReport 渲染与查询；类型可放在同文件或 `src/types/collab.ts`；若新增 `src/lib/api/collab.ts` 可封装 invoke，但当前页面直接 invoke，最小可保持内联以少改文件。
- `src/App.tsx:293-297`：`collabViewState.category` 联合类型增加 `"goals"`（若类型导出复用 `CollabCategory` 可改为导入，但避免无关重构）。
- `src/i18n/locales/zh.json`、`en.json`、`ja.json`、`ko.json`、`ru.json`、`tr.json`、`zh-TW.json`、`de.json`：新增 `collab.goal*` 文案（Goal 标题/说明/状态/无截止/任务/验证/阻塞/待确认/次日建议/产物/未验证/关机状态/空状态/刷新等），8 个语言包同步，满足 `localeParity`。
- `tests/components/CollabAgentPage.test.tsx`：更新 `mockApi` 处理 `get_collab_goals`/`get_collab_goal`（默认空列表），更新页签顺序/数量断言；新增测试：Goal 空状态、按项目分组、状态/计数/deadlineMode、展开详情字段（phase/round/verdict/needs_decision/blocked）、finalReport 各章节（含 nextSteps/blocked/needsDecision/artifacts/unverified/shutdown/wake）、仅 Goal 页签轮询、错误态、只读不调用 mutation；可新增 `tests/components/CollabGoalPanel.test.tsx` 但需确认 `vitest.workspace.ts` 默认归 jsdom 项目（无需显式加入，因 tests/components 通常由 jsdom 默认 include；若纯 Node 才需改 workspace，建议组件测试留在 jsdom）。
- 验收：`pnpm typecheck`、`pnpm test:unit -- tests/components/CollabAgentPage.test.tsx tests/config/localeParity.test.ts`（及新测试）、改动文件 `pnpm exec prettier --check`、`git diff --check`；真实 GUI 外观/点击仍需桌面环境验证（不编造）。

## 6. 文档与验收更新

- `docs/AISWITCH_GOAL_MODE_PLAN_ZH.md`：M4 实施完成后更新状态/已实现范围/决策结论（`shutdown` 授权与平台行为、`waitForRunning=false`/`decisionPolicy`/`optional` 是否仍 stored-only、`goal report` 字段、UI 只读范围），保留未验证项，不把代码完成写成实机验证；更新第 6 节待确认事项（关机 opt-in/开关位置、平台支持、是否允许 UI 操作）。
- `docs/AISWITCH_COLLAB_QUEUE_PLAN_ZH.md`：版本记录加 1.17.0（若升级）、协作页从四页签更新为五页签/Goal 页签、Goal 报告/关机默认关闭/无自动调度变化；当前文档已写 1.16.0/四页签，需同步。
- `docs/AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md` 协作代理章节：更新桥接器版本、Goal M4 UI/报告/可选关机说明，明确默认关闭/不做 PR/worktree/自动 commit。
- `docs/AISWITCH_PLUS_FEATURES_ZH.md`、`README.md`/`README_ZH.md`（若功能摘要/协作能力提及 Goal 则最小补充）、`docs/user-manual/README.md`（当前无协作/Goal 章节，建议新增简要 Goal CLI/UI 使用说明：创建 Spec、start/advance/decision、报告查看、关机 opt-in 默认关闭）。
- 验收记录：新增 `docs/maintenance/goal-m4-validation-zh.md` 或更新现有验证记录，记录实际执行的测试命令/结果（桥接器测试、Rust 测试、typecheck、前端测试、locale parity、CLI 临时环境冒烟），明确未验证项（真实桌面 UI、真实关机绝不测试、真实 Pi verdict 遵循度、无后台定时器限制）。
- Skill 1.13.0：目前 `collab.rs::skill_markdown()` 完全不含 Goal 说明（搜索 `goal` 无命中）；是否在 M4 同步 Skill 建议单独决策：若更新，需修改 `collab.rs` 文本、`SKILL_VERSION`（如升 1.14.0）、版本测试、三个安装 Skill 副本更新流程，并更新文档；最小 M4 可先保持 1.13.0，通过 `goal --help`/文档/UI 告知，明确不宣称 Skill 已更新。

## 7. 建议 M4 任务拆分与验收顺序

1. **M4-A（coder-backend，桥接器报告 + 关机钩子）**
   - 文件：`src-tauri/src/commands/collab_worker.js`、`src-tauri/src/commands/collab.rs`（`BRIDGE_VERSION` 1.17.0 同步；若同时改 Skill 则含 `SKILL_VERSION`/文本）、`tests/collab/collabWorker.test.ts`。
   - 内容：共享报告构建/脱敏/`nextSteps`；`goal report` 命令（JSON/Markdown/Text）；更新 `finalizeGoalLocked`/wake prompt 使用报告结构；关机钩子状态/授权/dry-run/固定平台命令/失败保护/只执行一次；保持 `single/queue` 与非 Goal 行为不变；更新 stored-only 测试并新增关机安全测试；更新 `goal --help`。
   - 验收：`node --check src-tauri/src/commands/collab_worker.js`；`pnpm test:unit -- tests/collab/collabWorker.test.ts`（现有 103 项 + 新增，全部通过；现有 M3 `shutdown:true` 用例按新安全语义调整）；`cargo test --manifest-path src-tauri/Cargo.toml --lib collab`；`git diff --check`；测试中不得真实关机（dry-run/mock）。
2. **M4-B（coder-backend，Rust Goal API）**
   - 文件：`src-tauri/src/commands/collab.rs`、`src-tauri/src/lib.rs`（注册命令），`collab.rs` 内测试。
   - 内容：`get_collab_goals`（扫描 `projects/goals/*.json`，含无 worker 项目）、`get_collab_goal`（调用 bridge `goal status` 或读取状态）；可选 start/advance/decision 命令（若 UI 需要）；更新 `BRIDGE_VERSION` 若未在 A 同步；测试扫描/损坏/版本/排序。
   - 验收：`cargo check --manifest-path src-tauri/Cargo.toml --locked`、`cargo test --manifest-path src-tauri/Cargo.toml --lib collab`、`cargo fmt --check`、`git diff --check`。
3. **M4-C（coder-frontend，协作页 Goal 页签/只读 UI）**
   - 文件：`src/components/collab/CollabAgentPage.tsx`、`src/components/collab/CollabGoalPanel.tsx`（新增）、`src/App.tsx`、8 个 `src/i18n/locales/*.json`、`tests/components/CollabAgentPage.test.tsx`（+可选新测试）。
   - 内容：Goal 页签、查询/轮询、列表/详情/finalReport 章节（任务/验证/阻塞/待确认/次日建议/产物/未验证/关机状态）；只读不触发调度/关机；更新页签顺序测试、mock API、i18n parity。
   - 验收：`pnpm typecheck`、`pnpm test:unit -- tests/components/CollabAgentPage.test.tsx tests/config/localeParity.test.ts`、`pnpm exec prettier --check`、`git diff --check`。
4. **M4-D（coder-docs / verifier / reviewer）**
   - 更新计划书/队列计划/Windows 特性清单/用户手册/验证记录；verifier 复跑 M4 相关检查并核对未夸大；reviewer 审查 diff（重点关机安全、默认关闭、无队列回归、无凭据/无自动发布）；可选 Skill 文案单独任务。
   - 不修改版本四文件/不 commit/push/release；保留当前大量未提交改动。

## 8. 风险与待主 Agent 决策点

1. **关机测试安全（高）**：现有测试已包含 `stopPolicy.shutdown: true` 且预期 stored-only；M4 若直接执行会真实关机。必须选择双重授权门控或强制 dry-run，并更新现有测试；测试/验收环境不得调用真实 `shutdown.exe`/`systemctl poweroff`/`shutdown`。建议 `stopPolicy.shutdown === true` + 运行时显式授权（`--allow-shutdown`/持久化授权或环境开关），默认 `not_authorized`/`dry_run`。
2. **`waitForRunning=false` / `decisionPolicy` / `optional` 语义未定**：当前均仅存储；`waitForRunning=false` 若在截止时不等运行中任务直接终态，会与“运行中不强杀/任务可能继续写工作区”冲突，需明确是否标记 blocked/等待/取消或继续 stored-only；`decisionPolicy` 目前由 M2/M3 自动触顶转 `needs_decision` + 显式 `goal decision` 实现，尚无通用“需要用户决策”触发器，建议 M4 不擅自实现自动跳过，文档标注 stored-only 或单独确认；`optional` 也不在 M4 验收核心，建议保持仅存储并文档说明。
3. **最终报告字段/格式**：`finalReport` 是现有 M1–M3 状态 schema 的一部分；新增字段应保持向后兼容（旧状态缺字段时 UI/报告用默认值），不要把 `finalReport` 改名为破坏性结构；`goal report` 非终态行为（允许进度报告 vs 返回错误）需定稿；报告内容不得泄露原始 Worker 日志/密钥（已有 M3 脱敏测试需扩展覆盖新字段）。
4. **UI 操作范围**：最小 M4 只读 Goal 页签即可满足“可查询进度/最终汇总”，start/advance/decision 是否必须 UI 按钮需确认；若增加操作按钮需 Rust mutation API、错误码透传（当前 `run_bridge_json` 丢失 `code`）、并发锁/确认交互与更多测试；建议先只读 UI + CLI 操作，必要时后续补按钮。
5. **Rust 读取方式**：`get_collab_goals` 直接扫描 `projects/goals/*.json` 可覆盖无 Worker 项目且无 Node 子进程开销，但需处理损坏文件/版本；`get_collab_goal` 走 bridge CLI 可复用校验但依赖外部桥接器已更新到 1.17.0。需注意 UI 的 Goal 页签查询若只做直接读取，不会触发桥接器 deadline 推进（M2/M3 无后台定时器，deadline 只在后续桥接调用/队列完成时处理）；不要把查询做成隐式 mutating `goal advance`，需在文档说明该限制，或另设显式“刷新推进”操作（需用户决策）。
6. **部署版本漂移**：当前外部运行副本 1.16.0 与仓库一致；M4 改桥接器后必须升 `BRIDGE_VERSION` 并通过应用安装/受控部署同步外部副本，否则 Rust `run_bridge_json` 调用新命令/新字段会遇到旧桥接器；`SKILL_VERSION` 仍 1.13.0 且 Skill 无 Goal 文案，是否 M4 同步 Skill 需决策（更新会改 `collab.rs` 文本/版本及三个 Skill 副本）。
7. **前端测试/国际化影响**：新增页签会破坏现有页签顺序/DOM 测试与 `App.tsx` 类型联合；新增 i18n key 必须同步 8 个语言包否则 `localeParity` 失败；`CollabAgentPage.test.tsx` 的 `mockApi` 默认对未知命令返回 `CollabStatus`，必须显式 mock Goal 查询。
8. **现有工作区**：当前有大量未提交改动（含 Linux/用量/M4 计划等）；所有 M4 任务必须保留既有改动，不执行 reset/checkout/clean，不自动 commit/push/release，不真实关机。
