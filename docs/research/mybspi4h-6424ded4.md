# CI 失败调查：main `4f281c9`（Run 53000962983）

## 1. 运行与 Job 总览

- 失败 Run：**CI #53000962983**，`event=push`，`head_branch=main`，`head_sha=4f281c97a5c7c6e17c9456ac892ceda460b5a80d`，`status=completed`，`conclusion=failure`
  URL: https://github.com/boostemotion/aiswitch-plus/actions/runs/53000962983
- 关联运行：Release `53001649872` 为 skipped（fork 继承的上游工作流本就不发布）；Sync release to R2 `53001657322` 成功。
- 父提交 `1329d9d0a` 的 CI `52689266270` 同样失败；该分支近期 main CI 连续失败，**本次并非首次变红**。
- `gh` 未加入 PATH 且未登录（`gh auth status` 未认证）；已通过本机 git credential helper 调用 GitHub REST API 只读获取 run/job 日志（未输出凭据）。日志已下载到 `/tmp` 分析。

| Job | 状态/结论 | 失败步骤 |
| --- | --- | --- |
| Detect changed areas | success | — |
| Backend Checks (ubuntu-22.04) | failure | Clippy（job 164106840397） |
| Backend Checks (macos-15) | failure | Clippy（job 164106840454） |
| Backend Checks (windows-2025) | failure | Clippy（job 164106840531） |
| Frontend Checks | failure | Run frontend checks & node unit tests（job 164106840455） |
| Frontend Tests (1/2) | **success** | — |
| Frontend Tests (2/2) | failure | Unit tests（job 164106840479） |
| README Parity | skipped | 仅 readme 改动且非 frontend 变更时运行，本次预期跳过 |
| Frontend Contract Tests | skipped | 仅 frontend_contracts 且非 frontend 变更时运行，本次预期跳过 |
| Backend Clippy (windows-2025) | skipped | 仅 PR 运行，push 跳过 |
| CI gate | failure | 因上游 job 失败而汇总失败 |

## 2. 失败明细与根因

### 2.1 后端 Clippy（Ubuntu / macOS / Windows 全部失败）

失败步骤均为 `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings -A dead_code -A unused_imports -A unused_variables -A clippy::needless_return`。

- Ubuntu / macOS：9 个 lib 错误 + 4 个 lib-test 错误 = **13 errors**，exit 101。
- Windows：8 个 lib + 4 个 lib-test = **12 errors**（Linux/macOS 额外多 `pi_packages.rs:507` 的 `unused_mut`，因为该 `mut` 只在 `#[cfg(windows)]` 分支使用），exit 1。
- 具体错误（CI 日志行号）：
  1. `src/opencode_config.rs:469` `empty_line_after_doc_comments`（468-469 的文档注释与 471 的 `///` 之间有空行；删除空行或合并注释）。
  2. `src/commands/pi_packages.rs:507` `unused_mut`（`let mut command = tokio::process::Command::new(program);` 仅 Windows 分支需要 `mut`；加 `#[allow(unused_mut)]` 或按平台条件化）。
  3. `src/commands/mcp_update.rs:676` `redundant_closure`（`move |state| McpService::get_all_servers(state)`）。
  4. `src/commands/mcp_update.rs:704` `redundant_closure`（同上）。
  5. `src/commands/collab.rs:1073/1075` `if_same_then_else`（fallback provider/model 两个分支都返回 `("", "")`，合并条件）。
  6. `src/commands/collab.rs:1082/1084` `if_same_then_else`（fallback thinking 两个分支都返回 `""`，合并条件）。
  7. `src/services/model_fetch.rs:354` `unnecessary_sort_by`（改为 `deduped.sort_by_key(|left| rank(left));`）。
  8. `src/session_manager/providers/codex.rs:270` `let_and_return`（直接返回 `rows.filter_map(...).any(...)`）。
  9. `src/session_manager/providers/opencode.rs:82` `let_and_return`（同上）。
  10. `src/commands/collab.rs:2514` `useless_format`（测试中无插值的 `format!` 改为普通字符串字面量）。
  11. `src/commands/pi_packages.rs:1061` `unnecessary_to_owned`（`&agent_dir.parent().unwrap().to_path_buf()` 直接传 `&Path`）。
  12. `src/commands/pi_packages.rs:1111` 同上。
  13. `src/commands/pi_packages.rs:1156` 同上。

**与 4f281c9 的关系：属于既有失败，不是本次提交引入。**
- 逐行 `git blame` 显示所有报错行均来自 4f281c9 之前（`df88b9481`、`261e28ccb`、`d3717c71d`、`62b1421a3`、`0227eb13f`、`477803562`、`34f2071b4` 等）；4f281c9 只是改了相关文件其他位置，行号发生位移。
- 父提交 Windows Clippy 日志已包含同样的 12 个错误；父提交 Ubuntu/macOS 因 `src/app_update.rs:350 cannot find type Update`（E0425）先编译失败，另有 `opencode_config.rs:469`、`pi_packages.rs:507` 等错误。4f281c9 删除了 `Update` 死代码，修复了这个编译错误，但同时让 Ubuntu/macOS 继续暴露同一批既有 Clippy 债务。
- `rust-toolchain.toml` 固定 `1.95`；CI 的 `-A dead_code -A unused_imports -A unused_variables -A clippy::needless_return` 不豁免上述 actionable lints。

### 2.2 Frontend Checks（job 164106840455）

结果：`typecheck` PASS、`knip` PASS、`build:renderer` PASS；`format:check` FAIL；`node unit tests` FAIL（Test Files 4 failed / Tests 8 failed）。

1. **`format:check` 失败（本次 4f281c9 引入）**
   - 仅 `tests/collab/collabWorker.test.ts` 格式不符合 Prettier：`[warn] tests/collab/collabWorker.test.ts`。
   - 父提交 `format:check` 为 PASS；4f281c9 修改该测试文件约 6381 行但未运行 Prettier。本地对 commit 文件跑 Prettier 也复现同样告警。
   - 修复：`pnpm exec prettier --write tests/collab/collabWorker.test.ts`（注意当前工作区 M5-A 正在修改该文件，需合并/协调，避免覆盖未提交改动）。

2. **`tests/collab/collabWorker.test.ts` 清理阶段 ENOTEMPTY（既有竞态，本次失败面扩大）**
   - 4 个用例在 `afterEach`（`:504-518`，当前日志指向 `:513`）删除临时目录时报 `ENOTEMPTY: directory not empty, rmdir '/tmp/aiswitch-collab-.../projects'`：
     - `snapshots role prompt and access into the job while library edits affect only new dispatches`
     - `abnormal exit is not auto-retried by default and ends as failed`
     - `manually retries a failed queued task after automatic retry is exhausted`
     - `M3 verdict parser uses the last matching line case-insensitively and trims spaces`
   - 父提交已有同类失败 2 个；4f281c9 新增大量 Goal M4/自动阶段测试，增加后台 detached runner/queue 写入与清理竞争，失败数量增加到 4。清理使用 `fs.rmSync(..., maxRetries:20, retryDelay:100)`，但后台进程仍在写目录，重试窗口不足。
   - 修复方向：让 `afterEach` 异步等待/重试清理（更长退避、捕获 ENOTEMPTY 并可容忍残余临时目录），或在用例结束前等待/终止残留 runner（可读取 job 的 `runnerPid`）；确认没有遗留子进程继续写状态。不要只放弃清理导致测试进程泄漏。

3. **`tests/config/ciWorkflow.test.ts:317`（既有失败）**
   - 期望 `backend-windows-clippy` 的 Clippy 命令等于 `backend` 的命令（含 `-A dead_code -A unused_imports -A unused_variables -A clippy::needless_return`），实际 `.github/workflows/ci.yml:674` 只有 `-D warnings`；`.github/workflows/ci.yml:507` 的 backend 命令带豁免 flags。
   - 父提交同样失败。建议把 `.github/workflows/ci.yml:674` 改成与 `:507` 一致（测试注释也要求两边 cache/env/命令一致；否则修完 Rust lint 后 PR 的 Windows Clippy 仍可能因 dead_code/unused 警告失败）。如产品确实想让 Windows PR job 更严格，则需更新测试期望，但不能两边无声漂移。

4. **`localeParity` 2 项（既有失败，失败集合与父提交完全一致）**
   - `de.json` 缺少 `providerForm.partnerPromotion.grooroute`（en/ja/ko/ru/tr/zh-TW/zh 均有，仅 de 缺；父提交即缺）；在 `src/i18n/locales/de.json` 补齐该 key 的非空翻译即可。
   - 代码中字面量 `t()/i18nKey` 有 81 个 key 不在英文/所有语言包中（日志报告 81 项；解析当前/父提交日志得到同一集合），主要来自 `src/components/collab/CollabAgentPage.tsx` 的既有 `t("collab.xxx", { defaultValue: ... })` 调用（如 `fallbackThresholdInvalid`、`queueCancelled`、`resumeCopied`、`titleHelpTitle` 等），另有 `SessionManagerPage.tsx` 的 `sessionManager.backToCollab`。这些 key 从父提交起就不在任何 locale 文件中，组件依赖 `defaultValue` 显示。
   - 最小修法二选一（需主 Agent 确认）：
     - **CI 最小修复**：调整 `tests/config/localeParity.test.ts` 的 code-keys 检查，跳过显式提供 `defaultValue` 的 `t()` 调用（这些 key 不会以原始 key 泄漏到界面），保留无 `defaultValue` 的严格检查；同时保留对真正缺失翻译的告警/后续任务；
     - **完整本地化**：把 81 个 key（及 `sessionManager.backToCollab`）补齐到全部 8 个 locale 文件（工作量较大，涉及 coder-frontend/i18n）。
   - 注意：4f281c9 新增的 Goal M4/CollabGoalPanel 文案已加入全部 8 个 locale，不是本次新增缺失。

5. **`tests/lib/registeredCommands.test.ts`（既有失败）**
   - 注册在 `src-tauri/src/lib.rs` 但前端没有通过“被使用 wrapper”触达的 4 个命令：
     - `set_collab_project_mode`、`retry_collab_queue_task`（`lib.rs:1534`、`:1536`；`collab.rs` 中仍有 Tauri command wrapper，但队列页已经移除模式切换/失败重试 UI，生产前端无调用；仅 `tests/components/CollabAgentPage.test.tsx` mock 中出现）。
     - `get_mcp_update_status`（仅 `src/lib/api/mcp.ts:56-58` 的未使用 `mcpApi.getUpdateStatus`；生产实际使用 `useMcpUpdateStatuses` → `mcpApi.getAllUpdateStatuses()`）。
     - `list_session_title_overrides`（仅 `src/lib/api/sessions.ts:160-162` 的未使用 `sessionsApi.listTitleOverrides`；生产标题覆盖通过 `list_sessions`/其他命令获取）。
   - 父提交同样失败。最小修复：删除对应的未使用前端 API wrapper 与 Tauri command/`lib.rs` 注册；若保留内部 helper/Rust 单测引用，可只移除 `#[tauri::command]` wrapper + handler 注册（`set_collab_project_mode_inner`、`retry_collab_queue_task_inner`、`list_session_title_overrides_inner` 内部/测试仍可用），`get_mcp_update_status` 如确认无其他调用可连同 `mcp_update.rs:721` 命令一起移除；同步清理 `tests/hooks/useMcpUpdate.test.tsx`/MSW 中不再对应的 mock（如需要）。

### 2.3 Frontend Tests (2/2)（job 164106840479）

结果：2 failed / 1881 passed（2/2 只因以下两个既有失败而失败；`Frontend Tests (1/2)` 本次已 PASS）。

1. **`tests/lib/upstreamUpdate.test.ts`（既有失败）**
   - `src/lib/upstreamUpdate.ts:4` 的 `UPSTREAM_BASELINE_VERSION = "4.0.65"`；测试 mock latest 为 `v4.0.62`，`isUpdateAvailable("4.0.65","4.0.62")` 返回 `available: false`，但测试期望 `true`（`tests/lib/upstreamUpdate.test.ts:13`）。
   - 父提交同样失败。修复：更新测试用例，明确当前 baseline 下 `v4.0.62` 应 `available:false`，并增加一个高于 baseline 的版本（如 `v4.0.66`）验证 `available:true`；不要为了测试改生产 baseline。
2. **`tests/components/shell/SidebarToday.test.tsx:133`（既有失败）**
   - 测试禁用 mcp/sessions/usage 后断言包含 `nav.skills`、`nav.plugins`、`nav.prompts`，但当前侧栏 `allGlobals`（`src/components/shell/Sidebar.tsx:288-307`）已无 `plugins` 项（fork 移除了插件市场），实际渲染为 `MCP?` 被禁后剩 `collab/skills/prompts/auth/usage?` 及应用/设置按钮。
   - 父提交同样失败。修复：更新测试期望为当前应保留的导航项（例如包含 `nav.skills`、`nav.prompts`、`nav.collab`，移除 `nav.plugins` 断言），保留 disabled 项不可见断言。

### 2.4 非失败但需注意

- `Frontend Tests (1/2)` 本次 PASS；父提交该分片有 4 个 AboutSection 失败，4f281c9 的改动已使其通过，不是回归。
- `README Parity`、`Frontend Contract Tests`、`Backend Clippy (windows-2025)` 为 skipped（触发条件不满足），未执行验证；修复失败 job 后 CI gate 只要求 success 或 skipped。后续若改变本次变更路径/触发 PR，仍需关注这些 job 的既有测试。
- 当前工作区有 M5-A 未提交改动（`src-tauri/src/commands/collab.rs`、`collab_worker.js`、`tests/collab/collabWorker.test.ts`），本报告基于 commit 4f281c9 与 CI 日志；后续修复任务不得覆盖这些未提交改动，尤其 `collab.rs` 与 `tests/collab/collabWorker.test.ts` 需在 M5-A 之后协调合并/格式化。

## 3. 是否属于 v4.0.65.5 功能回归

- **未发现 4f281c9 引入用户可见运行时功能回归的证据**：本次失败主要是既有 Clippy/i18n/死命令/旧测试失败，加上 4f281c9 造成的测试文件格式失败与协作测试清理竞态加剧。
- 4f281c9 实际修复了一个父提交的编译阻断（`app_update.rs:350` 的 `Update` 类型缺失，导致 Ubuntu/macOS 后端 Clippy 在父提交失败），并把父提交失败的 AboutSection 测试修好；但 CI 仍被既有债务阻塞。
- 严重级别：**CI/合并质量严重（P0）**，因为当前 main 无法通过 CI；**已发布 v4.0.65.5 运行时回归风险低**（无证据表明安装包功能因这些检查失败而不可用）。但 2 个既有失败（`registeredCommands` 中的死命令、locale 缺 key）属于产品质量/可维护性债务；`collabWorker.test.ts` 清理竞态可能隐藏后台进程未回收问题，建议一并修复。

## 4. 最小修复方案与验证

### Backend（建议 coder-backend，P0）
- 修复上述 13 处 Clippy lint（文件：`src-tauri/src/opencode_config.rs`、`src-tauri/src/commands/pi_packages.rs`、`src-tauri/src/commands/mcp_update.rs`、`src-tauri/src/commands/collab.rs`、`src-tauri/src/services/model_fetch.rs`、`src-tauri/src/session_manager/providers/codex.rs`、`src-tauri/src/session_manager/providers/opencode.rs`）。
  - 注意 `pi_packages.rs:507` 是 **非 Windows cfg** 才报的 `unused_mut`；Windows 本地 Clippy 不会触发，需显式加 `#[allow(unused_mut)]` 或按平台条件化，不能只依赖 Windows 本地验证。
- 清理未使用 Tauri command/wrapper：`set_collab_project_mode`、`retry_collab_queue_task`、`get_mcp_update_status`、`list_session_title_overrides`（对应 `src-tauri/src/lib.rs`、`commands/collab.rs`、`commands/mcp_update.rs`、`commands/session_manager.rs`，以及前端 `src/lib/api/mcp.ts`、`src/lib/api/sessions.ts`；前后端需约定同一提交/任务边界，避免中间态注册缺失/多余）。
- 对齐 `.github/workflows/ci.yml:674` 与 `:507` 的 Clippy 参数（或由主 Agent 明确决定更新 `ciWorkflow.test.ts` 期望）。
- 修复 `tests/collab/collabWorker.test.ts` 的清理竞态与 Prettier 格式（该文件属于协作/后端测试；需与 M5-A 当前未提交改动合并后处理）。
- 本地验证（Windows）：
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings -A dead_code -A unused_imports -A unused_variables -A clippy::needless_return`
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`（验证 `backend-windows-clippy` 对齐后的命令）
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib collab`（及受影响模块测试）
  - Linux/macOS 的 `unused_mut` 与 `#[cfg]` 分支需由 CI 或对应平台验证；Windows 本地不能覆盖。

### Frontend（建议 coder-frontend，P0/P1）
- `tests/collab/collabWorker.test.ts` 的 `format:check` 修复实际与后端测试归属重叠，需在任务拆解中明确唯一 owner，避免两人并发改同一文件；至少保证最终 `pnpm format:check` 通过。
- 修复 `tests/lib/upstreamUpdate.test.ts` 与 `tests/components/shell/SidebarToday.test.tsx`（更新过期期望，不改生产行为）。
- `src/i18n/locales/de.json` 补 `providerForm.partnerPromotion.grooroute`。
- 处理 `localeParity` 的 81 个代码 key：推荐先与主 Agent 确认是“补齐 8 语言翻译（更正确但工作量大）”还是“修改 `tests/config/localeParity.test.ts` 跳过带 `defaultValue` 的 `t()` 调用（最小 CI 修复，但中文/其他语言仍依赖 defaultValue）”。若选择改测试，需确保剩余无 `defaultValue` 的 key 仍被严格检查，并补 `sessionManager.backToCollab`（若其调用带 defaultValue 也由规则处理）。
- 删除 `src/lib/api/mcp.ts::getUpdateStatus`、`src/lib/api/sessions.ts::listTitleOverrides`（与后端命令清理配套），检查 `tests/hooks/useMcpUpdate.test.tsx` / MSW mocks 是否需要同步。
- 本地验证（Windows）：
  - `pnpm exec prettier --check tests/collab/collabWorker.test.ts`（或直接 `pnpm format:check`）
  - `pnpm test:unit --project=node-unisolated tests/config/ciWorkflow.test.ts tests/config/localeParity.test.ts tests/lib/registeredCommands.test.ts`
  - `pnpm test:unit -- tests/collab/collabWorker.test.ts`（重点确认 ENOTEMPTY 消失）
  - `pnpm test:unit -- tests/lib/upstreamUpdate.test.ts tests/components/shell/SidebarToday.test.tsx`
  - `pnpm typecheck`

### 优先级与任务拆分
1. **P0 Backend（coder-backend）**：13 处 Clippy 修复、死命令/注册清理、`.github/workflows/ci.yml:674` 对齐、`collabWorker.test.ts` 清理竞态/格式化（协调 M5-A）；注意 `collab.rs`/`collabWorker.test.ts` 当前有 M5-A 未提交改动，需先/后合并，禁止覆盖。
2. **P0 Frontend（coder-frontend）**：i18n `de` key、81 key 决策、unused API wrappers 清理、`upstreamUpdate.test.ts`/`SidebarToday.test.tsx` 修复。
3. **P0/P1 Verifier（verifier/builder）**：合并后跑前端定向+全量/相关检查、Prettier、`cargo clippy`/`cargo test`（Windows）；Linux/macOS 依赖推送后 CI 验证，不能只凭 Windows 本地 `cargo clippy`（会漏 `#[cfg(not(windows))]` 的 `unused_mut`）。
4. 推送/触发 workflow 需用户/主 Agent 授权；本只读任务未 commit/push/rerun，未修改任何文件。
