# main CI Run `53022096625`（commit `31c75093a`，v4.0.65.6）检查结果

## 1. 结论

- **Run 已完成，结论 `failure`，CI 未全绿。**
  - URL: https://github.com/boostemotion/aiswitch-plus/actions/runs/53022096625
  - `head_sha=31c75093a587c91527c46e201ac1d7aebb4ec702`，`event=push`，`branch=main`，created `19:04:19Z`，completed `19:19:48Z`。
- **已通过的关键检查**：`Detect changed areas`、`Frontend Tests (1/2)`、`Frontend Tests (2/2)`、`Backend Checks (windows-2025)`、`Backend Checks (ubuntu-22.04)`；前端 `typecheck`/`format:check`/`knip`/`build:renderer` 均 PASS；Ubuntu/Windows 的 Rust Clippy 与测试通过。
- **3 个失败 job / 3 类问题**：
  1. `Backend Checks (macos-15)`：仅 `pi_packages` 一个测试因 macOS `/var`→`/private/var` 符号链接路径比较失败（既有测试缺陷，先前被 macOS Clippy 失败遮挡，本次 Clippy 修好后暴露；非运行时 bug）。
  2. `Frontend Checks` 中的 `M5 parallel deadline...` 测试：测试 fixture 漏写 `TASK_SLOW`，任务未按预期跨过 deadline，属于**本次 M5 新增测试的确定性测试 bug**。
  3. `Frontend Checks` 中的 `M5 auto parallelism...` 测试：35s 超时；状态文件显示 t3 已完成并合并，但 t1/t2 长时间停在 running；属于**本次 M5 新增的并行自动模式测试/实现问题**，不能简单当作旧债务，需排查是否 M5 并行调度/屏障死锁。
- **对 v4.0.65.6 的判断**：定价别名修复、Clippy/前端 CI 修复本身已通过对应 job；当前失败均为 macOS/前端 M5 测试问题，不直接说明既有共享模式运行时回归。但 **M5 worktree 并行模式是 4.0.65.6 的新可选功能，其 CI 验证未通过，不能宣称已验证通过**；默认 `worktree.enabled=false` 的共享模式不直接受影响。建议在下次打包/发布前修复并重跑 CI。

## 2. 各 Job 状态

| Job | 结果 | 失败步骤/说明 |
| --- | --- | --- |
| Detect changed areas | success | — |
| Frontend Tests (1/2) | success | — |
| Frontend Tests (2/2) | success | — |
| Frontend Checks | failure | `node unit tests`（typecheck/format/knip/build 全 PASS） |
| Backend Checks (ubuntu-22.04) | success | Rust Clippy + 测试通过 |
| Backend Checks (windows-2025) | success | Rust Clippy + 测试通过 |
| Backend Checks (macos-15) | failure | `Run macOS lib tests`（6542 passed / 1 failed） |
| Backend Clippy (windows-2025) | skipped | push 非 PR 预期跳过 |
| README Parity | skipped | 变更含 frontend，条件预期跳过 |
| Frontend Contract Tests | skipped | 变更含 frontend，条件预期跳过 |
| CI gate | failure | 汇总上游失败 |

## 3. 失败明细与根因

### 3.1 `Backend Checks (macos-15)`：`pi_packages` 路径断言（测试 bug，非运行时）

- 失败测试：`commands::pi_packages::tests::update_runs_single_extension_command_and_backs_up_before_success`
- 日志：
  - `panicked at src/commands/pi_packages.rs:1099:9`
  - `assertion left == right failed`
  - left（mock Pi 的 `process.cwd()`）：`/private/var/folders/.../T/aiswitch-pi-packages-success-.../agent`
  - right（Rust `tempfile` 的 `agent_dir`）：`/var/folders/.../T/aiswitch-pi-packages-success-.../agent`
- 根因：macOS 上 `/var` 是 `/private/var` 符号链接；`run_pi_update` 用 `current_dir(agent_dir)` 启动 Node，Node 的 `process.cwd()` 返回 canonical `/private/var/...`，而测试直接比较原始 `agent_dir`。这是既有测试缺陷（`31c75093a` 仅调整了 `write_mock_pi_cli` 的参数，未改动该断言），不是本次逻辑引入。
- 最小修复：`src-tauri/src/commands/pi_packages.rs:1099-1100` 比较前对两边 `fs::canonicalize()`（或只比较 canonical cwd；`agentDir` 同样处理更稳）：
  ```rust
  assert_eq!(
      fs::canonicalize(PathBuf::from(log["cwd"].as_str().unwrap())).unwrap(),
      fs::canonicalize(&agent_dir).unwrap()
  );
  ```
  Linux/Windows 上 `canonicalize` 两边同样规范，不影响现有断言。单测命令：`cargo test --lib commands::pi_packages::tests::update_runs_single_extension_command_and_backs_up_before_success`。

### 3.2 Frontend Checks：`M5 parallel deadline`（M5 测试 fixture 漏 `TASK_SLOW`）

- 失败测试：`tests/collab/collabWorker.test.ts:13927` `M5 parallel deadline lets running tasks finish, skips pending tasks, and honors cancel/keep pending policies`
- 实际状态：goal 最终 `status: "completed"`，t1/t2/t3 全部 done、all merged to main；deadline 为 `19:08:00.982Z`，但 t1/t2/t3 在 `19:07:59.5~59.9` 约 0.5s 内全部完成。测试期待 `deadline_reached`、t3 skipped，因此 `waitForGoal` 30s 超时。
- 根因：测试设置 `env.MOCK_PI_SLOW_MS = "2200"`，但 mock Pi 的延迟条件是 `if (slowMs > 0 && task.includes('TASK_SLOW')) ...`（`tests/collab/collabWorker.test.ts:75`）；该测试的 t1/t2 description 是 `MOCK_WRITE_FILE:...` + `MOCK_BARRIER:...`，**漏掉了 `TASK_SLOW`**，所以任务根本没有 2200ms 延迟，deadline 前就完成。
- 最小修复：给 `tests/collab/collabWorker.test.ts` 中该测试的 t1/t2 description 前面加 `TASK_SLOW `（保留 `MOCK_WRITE_FILE` 与 `MOCK_BARRIER`）；并考虑把 deadline 余量从 1600ms 放到更稳妥的值（例如 3000ms，同时保持 `MOCK_PI_SLOW_MS` 大于 deadline 余量），避免 CI 慢机在 `createGoal`/worktree 预检期间就超过 deadline。该测试失败不代表 M5 deadline 逻辑已证明有 bug，但需修复测试后重新验证。

### 3.3 Frontend Checks：`M5 auto parallelism`（M5 并行自动测试超时，需重点排查）

- 失败测试：`tests/collab/collabWorker.test.ts:13317` `M5 auto parallelism runs three barrier jobs concurrently, reuses state on restart, and merges all into main`
- 失败状态（超时 35s 时）：
  - `goal-m5-auto-three` 仍 `status: "running"`；
  - `worktree.effectiveParallelism: 3`，`activeTaskIds: ["t1","t2"]`；
  - `t3` 已 `done` 且 `worktree.status: "merged"`（19:07:19.298 完成并合并）；
  - `t1`/`t2` 仍 `running`，`startedAt` 约 19:07:18.5，超过 35s 无进展。
- 背景：mock Pi 设置 `MOCK_PI_BARRIER_DIR`、`MOCK_BARRIER:all::3`、`MOCK_PI_SLOW_MS=650`；三个任务本应在 barrier 同步后约 650ms 全部结束。其他 M5 测试（含 `M5 worktree parallelism 2`）在同次 CI 中通过。
- 根因判断：不是旧 4.0.65.5 债务，是 `31c75093a` 新增 M5 并行自动测试/实现暴露的问题。可能是：
  - M5 并行自动调度/工作树合并/独占协调（`ensureExclusiveOwnerRegistered` / goal lock / integration merge）在 3 任务同角色并行时出现竞争或死锁；
  - 或 mock barrier/测试环境在该场景下 t1/t2 停滞（但 t1/t2 状态为 running 超过 35s，需查 job 日志/本地复现确认）。
  - 由于最终状态 `activeTaskIds` 不含 t3，说明桥接器已处理 t3 完成并合并，但 t1/t2 未推进；建议不要仅放大超时了事，需复现并确认是否是真实 M5 bug。
- 最小排查/修复建议：
  1. 在 Linux/macOS 复核单测：`pnpm test:unit -- tests/collab/collabWorker.test.ts -t "M5 auto parallelism"`（按实际 vitest 过滤语法调整）；
  2. 保留该测试临时 workspace 的 `logs/<projectKey>.coder-backend-<jobId>.log`（或测试失败时打印 t1/t2 job 的 `status`/`logPath`/log 尾部），确认 t1/t2 是仍在 mock `MOCK_BARRIER` 内、还是离开 mock 后卡在 worktree commit/merge/Goal lock；
  3. 若是 mock 进程仍停在 barrier：核对 `MOCK_PI_BARRIER_DIR`/marker 计数与三任务 worker env，考虑为 barrier 增加失败诊断输出（`MOCK_PI_BARRIER_TIMEOUT`）；
  4. 若是 t1/t2 的 job 已结束但 Goal 未推进：重点检查 `advanceRunningGoals`/`drainPendingGoalAdvances`、`acquireGoalLock` 与 worktree 合并串行化逻辑，修复后再跑全量 collab 测试与 CI；
  5. 若确认为测试自身竞态/超时设计问题，再调整稳定性，但需保留 t1/t2/t3 并发断言（`maxActiveTasks=3`、`maxRunningWorktreeEntries=3`）不能削弱验证。

## 4. 其他说明

- 本次 CI 中原 4.0.65.5 的既有失败（Rust Clippy 13 项、i18n `de`/localeParity、`ciWorkflow`、`registeredCommands`、`upstreamUpdate`、`SidebarToday`、`format:check`、ENOTEMPTY 清理）均已修复：当前 run 的 `Frontend Checks` 除上述 2 个 M5 测试外全部通过，Ubuntu/Windows 后端全绿，说明 CI 修复任务目标基本达成。
- macOS `pi_packages` 失败是路径 canonicalize 测试断言；M5 deadline 是测试 fixture 错误；M5 auto 是需要重点确认的 M5 并行行为/测试稳定性问题。建议按优先级：**M5 auto 排查/修复 > M5 deadline 测试修复 > macOS pi_packages 测试 canonicalize**，修复后重推/重跑 CI，再视结果更新 4.0.65.6 验证记录。
- 本调查全程只读，未修改仓库/工作区/CI，未 rerun/cancel workflow，未输出任何凭据。
