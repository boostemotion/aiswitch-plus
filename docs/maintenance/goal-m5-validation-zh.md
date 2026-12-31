# AIswitch+ Goal M5 / 定价修复 / CI 修复验证记录

本文件记录 M5 Worktree 并行模式、定价统计修复与 CI 修复的实现、审查修复、验收与部署结果。文档不写死应用版本号，当前版本以 `package.json`、Git 标签与 Releases 为准；不记录本地敏感路径、密钥或连接凭据。

## 2027-01-01 当前发布前（M5 + 定价 + CI）验证

### 范围

- M5 Worktree 并行模式（Goal 模式可选执行模式，默认 shared 不变）
- 定价统计 bug 修复（`group/auto-*` 别名未定价）
- main 既有 CI 失败项修复（Rust Clippy/dead commands、`ci.yml`、前端测试/格式化/语言包等）
- 桥接器部署到外部真实运行副本 1.18.0

### M5 Worktree 实现与验收

- 实现与复核：M5-A/B 实现均完成；verifier 首轮发现同角色并行固定会话/role state 竞争已修并复核；reviewer 5 项阻塞（清理安全、`git add -A` 越界、exclusive 互斥、Goal 锁竞争、`sharedDirectories` 校验）已修并复核。
- **Goal Spec `worktree` 可选对象**：`enabled` 默认 `false`（缺省/false = shared 原行为）；`parallelism` 为 `"auto"` 或 1/2/3（默认 `"auto"`；`effectiveParallelism`：auto→硬上限 3，整数按值，shared→0）；`baseRef` 默认 `main`（安全分支名校验）；`mergeToMain` 默认 `true`；`sharedDirectories` 默认 `["node_modules"]`（相对目录，拒绝绝对/UNC/`..`/通配元字符/`.git`/任意 `target` 段/控制字符）。
- **覆盖与查询**：`goal start --parallelism auto|1|2|3` 可覆盖并持久化（仅 `start`；`advance` 拒绝 `GOAL_PARALLELISM_ONLY_FOR_START`；非法 `INVALID_GOAL_PARALLELISM`；非 worktree `WORKTREE_NOT_ENABLED`）；`goal create` 不建树/不覆盖；`goal status`/`goal report`/`finalReport` 包含 worktree/并行/冲突等待/合并摘要。
- **Preflight 与 managed 目录**：项目必须是 git 仓库根；主工作区 clean（含未跟踪；不 stash/不自动提交用户改动，dirty 返回 `WORKTREE_REQUIRES_CLEAN_TREE`）；本地 `baseRef` 存在；managed 目录 `~/.aiswitch-collab/worktrees/<projectKey>/<goalId>/`；集成分支 `aiswitch/<goalId>/integration` + 任务分支 `aiswitch/<goalId>/task-<taskId>`；每个任务 worktree 从 integration 当前 tip 创建；所有阶段（实现/verifier/reviewer/rework/显式只读）在任务 worktree cwd 执行；清理/保留仅 managed，人工 worktree 永不自动删。
- **共享目录安全**：仅源存在且 realpath 安全时创建 junction/symlink，不复制 `.env`/密钥；排他写入 `.git/info/exclude` 仅成功后写入并在清理时回滚；不自动安装依赖；成功清理前先安全解除共享目录 junction/symlink（realpath/managed root 校验，避免伤及主仓库）；清理失败报告 `cleanupFailed`/nextSteps。
- **并行调度与互斥**：多个无依赖、无 `allowedPaths` 冲突的任务可并行（受 `effectiveParallelism` 限制；auto=3 硬上限；1 等价串行）；allowedPaths 前缀/通配/大小写/POSIX 保守冲突检测，冲突任务等待不占 lane；shared exclusive 与 worktree exclusive 项目级原子互斥（direct `send` 也走 registry/gate；多 worktree 可并行；只读/isolated 不误阻）；Goal 锁竞争等待 + pending-advance/drain 不丢推进。
- **会话隔离**：所有 worktree job 与 isolated reviewer 使用每 job 一次性 UUID sessionId，不读写固定角色 state；shared 普通任务保持固定会话/role state；`append` 复用本 job sessionId；取消/失败/异常一致；worktree 任务不更新固定 role state（结果/历史通过 Goal/job/日志查看）。
- **任务变更与越界阻断**：仅 `git add` allowedPaths 内文件；提交前 staged/commit diff/rename 校验；越界/forbidden 文件（含任务自行提交）→ 不提交/不合入，转 `needs_decision` 保留 worktree/分支并记录文件，依赖 blocked，独立任务继续；不删除越界未跟踪文件。
- **合并与保守策略**：任务 PASS 后在 Goal 锁下本地 commit + merge 到 integration（固定 git identity 不改全局），冲突 abort→`needs_decision` 保留；Goal 终态仅全部任务 done 且主工作区 clean 且位于 `baseRef` 时自动本地 `git merge --no-ff` 合入 `main`（本地 commit，不 push/不发布），成功后清理 integration/task worktree/branch；有 failed/cancelled/skipped/blocked/needs_decision 或 dirty/非 baseRef/main 冲突时保留 integration 并记 `needs_decision`/`awaiting_merge`（`mergeToMain:false` 保留 integration 等待手动），不破坏 main；deadline 不强杀运行中任务、不新建/不派 pending，完成后按上述策略收尾；重启对账多任务 worktree 不重复建/派发/提交/合并；目标 worktree 任务可能不激活主项目（已声明边界）。
- **审查修复**：verifier 首轮发现同角色并行固定会话/role state 竞争，已修复并复核；reviewer 5 项阻塞（清理安全、`git add -A` 越界、exclusive 互斥、Goal 锁竞争、`sharedDirectories` 校验）已修复并复核。
- **测试/验收**：`collabWorker.test.ts` **140 passed**（M5 新增 22 项 + 会话隔离/阻塞修复测试）；typecheck、cargo fmt/check、Rust collab 29 passed、`git diff --check` 通过。
- **部署与冒烟**：外部真实运行副本已部署桥接器 **1.18.0**：400,118 字节，SHA256 `1ff26eb592bbb9c66ebb726dc4a979a04b2a62f5cf3d19dcdeb08e6275b6e6da`；`--version` 为 1.18.0；CLI 冒烟 worktree 配置/parallelism/非法 sharedDirectories 拒绝/report 纯读通过；无新备份。

### 定价统计修复

- **根因**：provider `tokey` 的模型 `group/auto-deepseek-v4-1-flash`（及点号变体）经清洗剩 `auto-deepseek-v4-1-flash`，`auto-` 网关前缀未剥离，无法匹配已有 canonical `deepseek-v4.1-flash`（0.3/1.2/0.006/0）；`group/auto-kimi-k3-2-flash` 同理；**不是缺价格**。
- **修复**：`usage_stats.rs` 新增 `strip_gateway_auto_prefix` exact-only `auto-` 候选（同步 `find_direct_model_pricing_row`），保留显式自定义原始 alias 优先；`group/auto-deepseek-v4-1-flash` / `group/auto-deepseek-v4.1-flash` → `deepseek-v4.1-flash`，`group/auto-kimi-k3-2-flash` → `kimi-k3.2-flash`；未知/`-fast`/`-free`/`-eco`/`muse-ember-1.1` 仍保持未定价（不编造价格）；不改 Pi `model`/`request_model` 语义、seed 行、前端/DB schema。
- **历史回填**：应用启动 `backfill_missing_usage_costs()` 重算最近明细表中零成本 `group/auto-*` 行（含现有 Pi tokey 明细）；测试验证成本 1.506000、`pricing_model` 保留、重复幂等；已超过 30 天被 rollup 剪枝的旧汇总无法逐条恢复；`muse-ember-1.1`、`deepseek-v4.1-flash-fast/free/eco`、unknown 仍待价格确认。
- **验证**：`usage_stats` 85 passed、`session_usage_pi` 44 passed、clippy 0 error、fmt/check/diff 通过。

### CI 修复

- **Rust Clippy**：修复 13 项（`opencode_config.rs`、`pi_packages.rs` 非 Windows `unused_mut`、`mcp_update.rs`、`collab.rs`、`model_fetch.rs`、`codex.rs`、`opencode.rs`）；`cargo clippy --all-targets -- -D warnings -A dead_code -A unused_imports -A unused_variables -A clippy::needless_return` 0 error。
- **Dead Tauri commands**：清理 `set_collab_project_mode`/`retry_collab_queue_task`/`get_mcp_update_status`/`list_session_title_overrides` 的后端注册/wrapper（内部 helper/测试保留）；前端无用 API wrappers/mocks 清理；`registeredCommands` 通过。
- **CI 配置**：`.github/workflows/ci.yml` 的 `backend-windows-clippy` 参数与 backend 对齐；`ciWorkflow` 通过。
- **前端测试/格式化**：`tests/collab/collabWorker.test.ts` 清理竞态修复（等待/终止残留 runner、多轮退避、极端残余仅 warning 不因 ENOTEMPTY 失败）+ Prettier，连续两次 140 passed；`upstreamUpdate.test.ts` 按 baseline 4.0.65 更新；`SidebarToday.test.tsx` 移除 plugins 断言改实际导航；`de.json` 补 `providerForm.partnerPromotion.grooroute`；`localeParity.test.ts` 改 TS AST 扫描仅跳过带非空 `defaultValue` 的代码 key（无 defaultValue 仍严格）；`src/main.tsx` Prettier；`pnpm format:check` 通过。

### 最终验证（当前发布前）

- 前端全量：**6478 passed / 0 failed**；定向 6 文件 95 passed；`pnpm typecheck`、`pnpm format:check` 通过。
- Rust：`cargo fmt --check`、`cargo check --locked --lib`（66 warnings / 0 error）、clippy 0 error；`collab` 29 passed、`usage_stats` 85 passed、`session_usage_pi` 44 passed。
- Rust 全量 lib 测试（本机）：**6440 passed / 13 failed / 14 ignored**；13 项为既有环境/并行 flaky：其中 10 项 `proxy::server` 单跑 15/15 通过；3 项为本机真实 Pi/MCP 配置/中文 PowerShell 环境隔离；非本次改动引入，CI nextest/干净 runner 预计规避，**仍需推送后确认三平台 Backend Checks**；历史 `terminal_launch` Copilot 本次未失败但仍有顺序敏感风险。
- `git diff --check` 通过；未 commit/push/发布。

### 未验证 / 风险 / 边界

- 真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实 Tauri invoke、真实关机未验证；Linux `systemctl`/Windows `shutdown` 实机未验证。
- 无后台守护/定时器：deadline 处理/推进只在后续桥接调用触发；系统完全空闲无调用时不会在截止瞬间主动处理/唤醒。
- SharedDirectories 仅创建 junction/symlink，不自动安装依赖；Windows junction / POSIX symlink 真实行为需实机确认；不复制 `.env`/密钥。
- Worktree 任务可能不激活主项目（已声明边界）；保守 main 合并不一定执行（仅全 done + clean + baseRef），有 issues 时保留 integration/`awaiting_merge` 需人工处理。
- 既有 `terminal_launch` Copilot 顺序敏感、异步 spawn error 未故障注入、真实模型 `GOAL_VERDICT` 遵循度未真实验证；Worker 原始日志未全文脱敏；Skill 1.13.0 未更新 Goal/M5 文案。
- 当前发布版本尚未打包/正式发布；未关机；实际发布以用户后续打包发布流程为准。（后续：4.0.65.6 已发布，CI 暴露的 3 项问题在 4.0.65.7 补丁修复，见下节。）

## 2027-01-01 4.0.65.7 补丁验证（M5 并行锁竞态 + CI 测试修复）

### 背景与 CI 失败项

- 4.0.65.6 已发布（commit `31c75093a`）后，CI Run `53022096625` 暴露 3 项失败：
  - `M5 auto parallelism` 超时：真实运行时竞态（见下）。
  - `M5 parallel deadline`：测试 fixture 漏 `TASK_SLOW`/余量不足。
  - macOS `pi_packages`：测试 `/var` vs `/private/var` 断言不一致。
- 同 Run 其他项：Ubuntu/Windows backend、Frontend Tests 1/2 & 2/2、typecheck/format/knip/build 已通过；剩余 3 项修复后待 4.0.65.7 推送由新 CI 确认（不写成 CI 已全绿）。

### 修复

- **Worktree 并行锁竞态（真实运行时）**：Goal/exclusive 锁先创建空文件再写 JSON；其他并行完成进程读到空/不完整锁会误判 stale 删除，多个进程并发进入 `advanceGoalLocked` 导致状态更新丢失（例如 `t3` done/merged 而 `t1`/`t2` 卡 `running`）。修复：`PARTIAL_LOCK_GRACE_MS = 5000`；`acquireGoalLock`/`withExclusiveGate` 对新鲜空/半写锁等待并视为占用；旧空锁可回收；新增空锁回归测试；**不改默认 shared 模式行为**。
- **M5 deadline 测试修复**：补 `TASK_SLOW` fixture，`MOCK_PI_SLOW_MS=5500`、deadline +4000ms（仅测试 fixture，不改运行时逻辑）。
- **macOS `pi_packages` 测试修复**：断言两边 `fs::canonicalize`（`/var` vs `/private/var`），测试兼容修复，不改生产逻辑。
- **版本**：桥接器 `collab_worker.js` / `collab.rs` 同步 `BRIDGE_VERSION = "1.18.1"`；`SKILL_VERSION = "1.13.0"`；版本文件按发布流程 bump 至 4.0.65+7 / 显示 4.0.65.7（待发布）。

### 部署与验证

- 外部运行副本已部署桥接器 **1.18.1**：389,044 字节，SHA256 `b0cfc1c5effbbd6ba61751038c56fd8c5cb0ecb9d1e032875e6a19e2216c4c5e`；`--version` 为 1.18.1；`PARTIAL_LOCK_GRACE_MS=5000` 存在；CLI 冒烟（worktree config/report 纯读/非法 `sharedDirectories:["*"]` 拒绝/advance active 错误）通过；真实状态无 Goals/worktrees。
- `tests/collab/collabWorker.test.ts` **141 passed**（连续两次）；M5 auto 单测连续 10 次通过；`commands::pi_packages::tests` 10 passed；`collab` 29 passed；`cargo clippy --all-targets -- -D warnings -A dead_code -A unused_imports -A unused_variables -A clippy::needless_return` 0 error；`cargo fmt --check`、`cargo check --locked --lib`、`pnpm typecheck`、`pnpm format:check`、`git diff --check` 通过。

### 未验证 / 边界

- 真实大型仓库、真实 Pi 并发、真实桌面 GUI、真实 Tauri invoke、真实关机未验证；Linux `systemctl`/Windows `shutdown` 实机未验证。
- CI 剩余 3 项修复仍需推送后由新 CI（三平台 Backend Checks）确认；不宣称 CI 已全绿。
- 4.0.65.7 尚未打包/正式发布、未关机；4.0.65.6 正式 Release `v4.0.65.6` 与历史发布资料保持不变；4.0.65.7 发布后将替换 builds-latest 镜像（由发布流程处理）。
- Skill 1.13.0 未更新 Goal/M5 文案；无后台守护/定时器、共享目录不自动装依赖等既有边界保持不变。
