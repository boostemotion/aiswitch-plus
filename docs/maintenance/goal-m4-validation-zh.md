# AIswitch+ Goal M4 验证记录

本文件记录 Goal 模式 M4 阶段（共享报告/`goal report`/可选关机钩子/Rust 只读 API/协作页 Goal 只读页签）的真实实现、审查修复、验收与部署结果。文档不写死应用版本号，当前版本以 `package.json`、Git 标签与 Releases 为准；不记录本地敏感路径、密钥或连接凭据。

## 2027-01-01 Goal M4 验证

### 范围与任务引用

- M4-A：桥接器共享报告/`goal report`/可选关机钩子（`q-mybq02zb-9f6fc6ac`）
- M4-B：Rust Goal 只读 API（`q-mybqhnvt-4a665bf5`）
- M4-C：协作页 Goal 只读页签（`q-mybqvn7w-0398a851`）
- typecheck 修复：`q-mybrar8b-0102c897`
- reviewer 修复后端：`q-mybrjiuv-4b9661f8`；前端：`q-mybrwjv9-78740616`
- verifier 复核：`q-mybrze96-f41e7b38`
- 部署：`q-mybs5d9l-7ecef0dd`

### 已实现内容

- **共享报告**：`buildGoalReport`/`finalReport` 顶层包含 `reportVersion`、`final`、`goalId`、`title`、`objective`、`status`、`startedAt`、`finishedAt`、`deadline`、`deadlineMode`、`stopPolicy`、`decisionPolicy`、`taskCounts`、`tasks`、`verification`、`review`、`blocked`、`needsDecision`、`nextSteps`、`artifacts`、`unverified`、`wake`、`shutdown`；`nextSteps` 确定性生成；脱敏/截断；兼容旧状态；终态唤醒与报告一致。
- **`goal report`**：`goal report --project <dir> --goal-id <id> [--format json|markdown|text]` 纯读（默认 `json`；非终态 `final:false` 进度报告；终态 `final:true` 与 `finalReport` 对齐）；Markdown/Text 固定章节：目标概览/任务与计数/验证与审查/阻塞/待确认/次日建议/产物日志/未验证/唤醒关机；不输出原始日志正文或密钥；错误退出码 2。
- **可选关机钩子**：默认关闭；双重门控 `stopPolicy.shutdown === true` **且** `goal start --allow-shutdown` 显式授权（持久化 `shutdownAuthorizedAt`）；`goal create` 不授权；`goal advance --allow-shutdown` 返回 `GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START`；重复 start/恢复保留授权；终态/`finalReport` 先持久化再调用钩子；`shutdown.status` 包括 `not_requested`/`not_authorized`/`pending`/`requested`/`dry_run`/`failed`/`unsupported`/`skipped`；at-most-once，崩溃 pending 恢复标 failed 不重试；固定绝对路径 argv（Windows `%SystemRoot%\System32\shutdown.exe /s /t 60`；Linux `/usr/bin/systemctl` 或 `/bin/systemctl` `poweroff --no-wall`；macOS/其他 `unsupported`；`shell:false`、`windowsHide`、timeout）；`AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1` 仅记录 `dry_run` 不 spawn。
- **Rust Tauri 只读 API**：`get_collab_goals` 扫描 `projects/goals/*.json`，无 Worker 项目也列出、排序、camelCase、损坏/未知版本 warnings 脱敏、跳过 symlink、不写文件，返回 `{projects, warnings}`；`get_collab_goal(project, goalId)` 调用桥接器 `goal status`，返回完整 goal（合并 wrapper 的 `deadlineMode`，缺失按 deadline 推导；旧桥接器提示更新）；`lib.rs` 已注册；无 mutation API。
- **协作页 Goal 只读页签**：页签顺序：概览、Goal、队列任务、固定会话、角色定义；Goal 列表按项目分组、状态徽标/deadlineMode/计数/updatedAt、warnings/空状态/加载错误重试/手动刷新；仅 Goal 页签激活时查询；有 active/running Goal 时每 3 秒轮询，切走/终态停止；选中 Goal 才加载详情（不并发全部）；详情展示 objective/stopPolicy/decisionPolicy/deadlineMode（缺失回退推导）/任务字段/phase/round/reworkCount/lastVerdict/verification/review/decision/blockedReason/skipReason/summary/error/logPath/reportPath/evidence（折叠）/finalReport 各章节；列表转终态时主动补拉详情；旧 `finalReport` 缺 `shutdown` 时回退 `goal.shutdown`/`stopPolicy` 并提示 fallback 来源；**只读**，无 start/advance/decision/cancel/关机按钮或开关；8 语言新增 121 个 `collab.goal*` keys（Goal 相关共 129 keys，0 miss / 0 extra）。
- **脱敏**：M4-A 状态/报告/队列/job 结构化字段脱敏；`goal status` 输出层深脱敏/截断（不改状态文件）；Rust warnings 脱敏；Worker 原始日志文件仍保留完整 stdout/stderr（未全文脱敏，已声明边界）；盲审 brief 仅带失败 reason 摘要、不含实现者 summary。

### 部署

- 仓库规范源 `collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.17.0"`；`SKILL_VERSION = "1.13.0"`（Skill 文案仍无 Goal 说明，未改）。
- 外部真实运行副本已部署 1.17.0：293,819 字节，SHA256 `677fa007b0fbc4ca26834053262bb1364663a10c139ca6bc666056c4f4978d86`；`--version` 为 1.17.0；与仓库源一致；无新备份。

### 验证结果

- `collabWorker.test.ts`：**114 passed**（一次既有队列优先级 batch wake flake 重跑通过，观察项）。
- Goal UI 测试：**67 passed**（`CollabAgentPage` + `CollabGoalPanel`）。
- `pnpm typecheck`：通过。
- `tests/config/localeParity.test.ts`：仍有既有 2 项无关失败（德语 grooroute / 既有缺失键）；本轮 Goal keys 0 缺失 / 0 多余。
- Rust：`cargo fmt --check` 通过；`cargo check --locked --lib`（63 warnings / 0 error）；`cargo test --locked --lib collab`（29 passed）。
- `git diff --check`：通过。
- 外部副本 1.17.0 冒烟（dry-run）：`goal report` json/md/text 纯读；T1/T2 Goal 自动派发完成、`report final:true`；**未真实关机**。
- 未运行前端全量（历史 6388 项中 6 项既有失败）；未构建安装包；当前本地版本尚未发布（以后续打包发布流程为准）；未真实桌面 GUI / 真实 Tauri invoke / 真实关机验证。

### 未验证 / 未执行（重要边界）

- **真实关机从未执行**：全部测试使用 dry-run / 注入 runner；Linux `systemctl` 与 Windows `shutdown` 实机未验证；macOS/其他为 `unsupported`；不得在无用户显式确认时执行真实关机。
- **真实桌面 GUI / 真实 Tauri invoke 未验证**：Goal 页签 67 项测试通过，但未在真实桌面操作；3 秒轮询、错误重试、旧 finalReport 回退提示、只读边界等需桌面实机验收。
- **真实模型 `GOAL_VERDICT` 遵循度**：严格最后一行协议已通过单测/mock；真实 Pi 模型在复杂输出中的遵循度未在真实环境验证（缺失按失败保守）。
- **异步 spawn error**：同步 launch 失败路径已验证推进 auto 阶段到 `needs_decision`；异步 child error 未做故障注入，仅代码审查。
- **Worker 原始日志未全文脱敏**：结构化字段已脱敏；原始日志文件仍保留完整 stdout/stderr，需按敏感材料处理。
- **无后台守护/定时器**：deadline 处理/推进仍只在后续桥接调用触发；系统完全空闲无调用时不会在截止瞬间主动处理/唤醒。
- **M5 Worktree 未做**：默认 shared 单工作区；M5 规划见 Goal 模式文档。
- **Skill 1.13.0 未更新**：未包含 Goal/M3/M4 说明；主 Agent 通过文档、`goal --help`、Goal 页签了解。
- **其他**：`localeParity` 2 项既有失败、前端全量未跑（历史 6 项既有失败）、`collabWorker` 一次既有 batch wake flake 观察；`waitForRunning=false`/`decisionPolicy`/`optional` 仍仅存储。

### 结论口径

- **已验证**：Goal M4 报告/`goal report`/Rust 只读 API/Goal 只读页签/可选关机钩子（dry-run）/脱敏通过定向单测、Goal UI 测试、typecheck、Rust 检查与外部副本 1.17.0 dry-run 冒烟。
- **未验证**：真实桌面 GUI、真实 Tauri invoke、真实关机（含 Linux/Windows 实机命令）、真实模型 verdict 遵循度、异步 spawn error、Worker 原始日志全文脱敏、M5 Worktree、Skill 文案更新。
- **发布状态**：当前本地版本尚未打包/正式发布；本轮仅完成代码/文档与部署外部运行副本，实际发布以用户后续打包发布流程为准。
