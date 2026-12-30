# Codex 更新后「已安装但无版本/路径」只读排查报告

（只读排查，未修改文件、未构建/测试、未泄露任何密钥）

## 结论

- **根因在本机 npm 全局安装的 Codex CLI 是半损坏状态**：`@openai/codex@0.180.0` 主包已装上（`bin/codex.js` 存在，`codex.cmd` shim 也存在），但它的 Windows 平台可选依赖 **`@openai/codex-win32-x64` 缺失**（全局 `node_modules/@openai` 下只有 `codex`；`@openai/codex/node_modules/@openai` 是空目录）。因此 `codex --version` 直接抛错、退出码 1：
  ```
  Error: Missing optional dependency @openai/codex-win32-x64. Reinstall Codex: npm install -g @openai/codex@latest
  ```
  AIswitch 的安装枚举仍能找到 `C:\Users\b1497\AppData\Roaming\npm\codex.cmd`，所以行状态仍是「已安装」；但版本探测拿到 `FoundButFailed`（`version=None`、`installed_but_broken=true`），**版本列为空**。
- **这不是 AIswitch 的探测候选路径或版本正则问题**：`codex.cmd` 已被定位并实际执行（日志有 `path=...\codex.cmd`），只是子进程以 1 退出。AIswitch 日志明确记录了失败原因（见下）。
- **AIswitch 在 Windows 上没有 Codex 平台包自愈/修复实现**：POSIX 有 `codex_repair_command`（uninstall + install），Windows 版被明确写成 `None`；Windows 的 `selected_tool_update_command` 在 `repair_codex` 为真时也直接 `return None`，所以更新造成半损坏后 AIswitch 无法自动修复，也不会给出修复计划。
- 另外本机还存在健康的 Codex 0.180.0 原生副本（`.codex/packages/app-server-daemon/current/bin/codex.exe`），但 AIswitch 的 Windows 桌面/官方副本探测未启用（`desktop_installation` 非 macOS 恒为 `None`），因此不会用它替代损坏的 npm CLI。

## 1. 本机实际状态（证据）

**命令与路径**
- `where codex` → `C:\Users\b1497\AppData\Roaming\npm\codex`、`C:\Users\b1497\AppData\Roaming\npm\codex.cmd`（`codex.cmd` 指向 `node_modules\@openai\codex\bin\codex.js`）。
- 全局包 `C:\Users\b1497\AppData\Roaming\npm\node_modules\@openai\codex\package.json`：
  - `name: "@openai/codex"`、`version: "0.180.0"`、`bin: {codex: "bin/codex.js"}`，`optionalDependencies` 里含 `"@openai/codex-win32-x64": "npm:@openai/codex@0.180.0-win32-x64"` 等。
  - `codex.cmd --version` / `D:\nodejs\node.exe ...\bin\codex.js --version` → **退出码 1**，输出上面的 `Missing optional dependency @openai/codex-win32-x64`（`bin/codex.js:108`）。
  - `bin/codex.js` 通过 `require.resolve('@openai/codex-win32-x64/package.json')` 找 `vendor\<triple>\bin\codex.exe`；不存在时抛出该错误（`codex.js:80-110`）。
- 目录现状（mtime 2026-12-29 22:49~22:52，对应 AIswitch 的更新动作）：
  - `C:\Users\b1497\AppData\Roaming\npm\node_modules\@openai\` 只有 `codex`，**没有 `codex-win32-x64`**；
  - `...\@openai\codex\node_modules\@openai\` 是**空目录**（残骸）；
  - `npm ls -g @openai/codex --depth=1` 只列出 `@openai/codex@0.180.0`（无平台子包）。
  - npm registry 上 `@openai/codex@0.180.0-win32-x64` 存在（`npm view` 返回 `0.180.0-win32-x64`），所以不是上游缺包，而是本机安装/更新漏装。
- 其他 Codex 副本（健康但当前不被 AIswitch 用于该行）：
  - `C:\Users\b1497\.codex\packages\app-server-daemon\current\bin\codex.exe --version` → `codex-cli 0.180.0`（`current/codex-package.json` version 0.180.0；`releases\0.180.0-x86_64-pc-windows-msvc`、`0.179.0-...` 各有一份）。
  - `C:\Users\b1497\AppData\Local\OpenAI\Codex\bin\b99306303521e97e\codex.exe --version` → `codex-cli 0.151.0-alpha.7.2`（桌面/旧版 CLI 包）。
- 本机 npm 环境：`D:\nodejs\node.exe` v24.22.3、npm 11.19.1、`prefix=C:\Users\b1497\AppData\Roaming\npm`、`cache=D:\DevTools\npm-cache`、无 `omit=optional` 配置（`~/.npmrc` 仅 `cache=...`）；`D:\DevTools\npm-cache\_logs` 的最新日志已被后续探测覆盖，没有 22:49 更新的 npm 日志，但文件 mtime 与 AIswitch 日志时间吻合。

**AIswitch 日志**（`C:\Users\b1497\.cc-switch\logs\cc-switch.log`）：
- `16226: [2026-12-29][22:49:10] [tool-lifecycle] ["codex"] 开始执行`（更新在该时刻启动，约 3 分钟完成）
- `16229/16230: [2026-12-29][22:52:43] [WARN] [tool-probe] Windows version probe failed: tool=codex, path=C:\Users\b1497\AppData\Roaming\npm\codex.cmd, exit_code=Some(1), node_on_path=true, redirection_guard=false, detail=Error: Missing optional dependency @openai/codex-win32-x64. Reinstall Codex: npm install -g @openai/codex@latest`
- `16273/16274: [2026-12-29][23:17:51/53]` 同样的失败再次出现（说明目前每次刷新/探测都失败）。

## 2. AIswitch 检测逻辑与为何显示“已安装但无版本”

- **安装枚举（不运行 `--version`）**：`src-tauri/src/commands/tool_discovery.rs:364-402` `tool_executable_candidates("codex", dir)` 会列出 `dir\codex.cmd`；`locate_tool_installations`（`:3189-3305`）按 PATH/扩展目录定位并 `infer_install_source_for_install`（`:2521-2600`）通过 `npm_global_package` 判定为 `source: "npm"`。因此即使 CLI 跑不起来，`list_tool_installations`/`probe_tool_installations` 仍能给出安装项（路径存在）→ 前端判定已安装。
- **版本探测**：`tool_discovery.rs:1378-1480` `scan_cli_version_in` 对每个候选 `codex.cmd` 执行 `--version`（Windows 用 `run_windows_tool_version_command`），退出非 0 时记录 `exec_diagnostic` 并返回 `ShellProbe::FoundButFailed(detail)`（`:1460-1477`）；`enumerate_tool_installations` 中同样执行并记为 `version: None, runnable: false, error: Some(...)`（`:3560-3600`）。
- **映射到 ToolVersion**：`src-tauri/src/commands/tool_version.rs:178-190` 把 `FoundButFailed` 映射为 `(local_version=None, local_error=Some(detail), installed_but_broken=true)`；最终 `ToolVersion`（`:326-346`）里 `version: None`、`installed_but_broken: true`、`error` 为 `Missing optional dependency ...`。`tool_version.rs:243-250` 在非 macOS 上把 `desktop_installation` 恒设为 `None`，所以 Windows 上不会展示桌面/官方副本的版本或路径。
- **前端显示**：`src/components/apps/AppsPage.tsx:1425-1520` 用 `root` 的 `installed = isToolPresent(info, nativeReport)`；`:1442` `broken = installed_but_broken && (!desktopManaged || tool==="dsh")`；在版本单元格 `:1775-1810` 中若 `primaryBroken`/`displayVersion` 为空则回到「已安装 / 不可运行」提示而不显示数字版本；`ToolInstallRow.tsx:60-85` 对 `runnable=false` 显示「不可运行」而不是版本。故截图表现为「已安装」但版本号为空。路径是否存在取决于行内是否展示了安装副本：枚举结果里其实有 `C:\Users\b1497\AppData\Roaming\npm\codex.cmd`（`tool_installation_reports`/`list_tool_installations` 均会带上），若界面显示的是「Official/桌面」副本或只读版本成功后的路径，则会因 `desktop_installation=None`/探测失败而看不到路径；可在「应用 → Codex → 安装详情/诊断」核对。
- **为什么 AIswitch 修不了**：
  - `src-tauri/src/commands/misc.rs:257`：`ToolSpec::npm("codex", "Codex", "@openai/codex").official_update("update")`；对比 claude/grok/opencode 都带 `npm_install_args(" --ignore-scripts=false --include=optional --allow-scripts=...")`，**codex 没有配置 `npm_install_args`**（`misc.rs:234-240` 的 `npm_install_command()` 因此只生成裸 `npm i -g @openai/codex@latest`，静态/兜底路径不会带 `--include=optional`）。
  - `src-tauri/src/commands/tool_lifecycle_command.rs:2210-2234` 注释说明 `codex update` 会假成功，因此 codex 不走官方 self-update；正常更新走 `:3110-3175` 的 npm 分支：Windows 命令为 `npm install -g --prefix <prefix> --engine-strict --include=optional @openai/codex@latest`（`:3170-3175`）——本次更新应走了此类命令，但结果仍漏装平台包（npm 对 optional 依赖的 reify/残留缺陷，与代码注释提到的 Windows 文件锁/版本残留问题一致）。
  - 自愈缺口：`tool_lifecycle_command.rs:2238-2290` 的 `codex_repair_command` 在 POSIX 上做 `npm uninstall -g @openai/codex || true; npm i -g @openai/codex@latest`（会清空残骸再装）；**`#[cfg(target_os = "windows")]` 版本直接 `return None`**，注释写明 Windows 暂不做平台分发自愈（EPERM 文件锁 / 版本 bump 残留，openai/codex#21872、#19824）。并且 `:3173-3176` 在 Windows npm 分支里 `if repair_codex { return None; }`，`:2726-2735` 对坏安装调用 `codex_repair_command` 拿不到命令就回退普通锚定；因此坏掉的 Windows Codex 没有「修复」计划/按钮可执行。
  - `src-tauri/src/commands/tool_node_requirement.rs:136-160` `check_codex_platform_package` 只检查 registry 是否有平台包（升级前预检），注释明确「A broken installation has no probed version and uses the existing repair flow」——但 Windows 上该 repair flow 正好是 `None`。
- **对照正常安装**：若平台包存在，`codex.js` 会解析到 `@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe` 并正常输出 `codex-cli 0.180.0`；`.codex/packages/app-server-daemon/current/bin/codex.exe` 实测正是 `codex-cli 0.180.0`，说明 0.180.0 二进制本身可用，只是 npm 全局包装缺平台子包。

## 3. 修复方案

### A. 用户侧立即修复（可选，只读报告不改）
1. 关闭占用 Codex 的终端/IDE（Windows 文件锁常导致 npm 更新漏装/残留）。
2. 重新完整安装（先卸载再装，避免 npm 认为主包已最新而跳过 optional）：
   ```
   npm uninstall -g @openai/codex
   npm install -g @openai/codex@latest --include=optional --engine-strict
   codex --version   # 应输出 codex-cli 0.180.0
   ```
   若仍缺包，可清理 `C:\Users\b1497\AppData\Roaming\npm\node_modules\@openai\codex\node_modules` 残留后重试；不要依赖 `codex update`（代码注释：可能假成功）。
3. 或直接使用已存在的健康 0.180.0 副本 `C:\Users\b1497\.codex\packages\app-server-daemon\current\bin\codex.exe`（非 npm 安装路径，AIswitch 会识别为桌面/独立来源；`desktop_managed_codex_cli` 只识别 `%LOCALAPPDATA%\OpenAI\Codex\bin\<ver>\codex.exe`，该路径的 0.151.0-alpha 较旧）。

### B. AIswitch 代码侧最小修复（若希望以后更新自动恢复）
1. `src-tauri/src/commands/misc.rs:257`：给 codex 增加与 claude/grok 一致的稳健参数，例如 `.npm_install_args(" --ignore-scripts=false --include=optional")`（或至少 ` --include=optional --engine-strict`），使 `npm_install_command()`/静态 fallback 不再生成裸 `npm i -g @openai/codex@latest`。
2. `src-tauri/src/commands/tool_lifecycle_command.rs:2285-2290`：实现 Windows 版 `codex_repair_command`（对齐 POSIX `:2265-2283`）：定位同目录 npm/prefix，先 `uninstall -g @openai/codex` 清掉半损坏树和空的 `node_modules/@openai`，再 `install -g --prefix <prefix> --engine-strict --include=optional @openai/codex@latest`；Windows `.cmd/.bat` 用 `call`/批处理包装（参考 `windows_wrap_batch_command`），并保留 POSIX 的 staging 验证思路（可选：先装到临时 prefix 验证 `codex --version` 再卸载旧包，避免装失败丢旧版）；只对 `source=="npm"` 且 `exited_with_error` 且 `runnable=false` 的安装生效，避免误伤 standalone/brew/volta/bun。
3. `src-tauri/src/commands/tool_lifecycle_command.rs:3173-3176`：移除 Windows 分支 `if repair_codex { return None; }`，让破损 codex 能生成修复计划；同步检查 `:2726-2735` 的 `installs_anchored_command` 与 `plan_selected_tool_update_for_version`（`:2805-2870`）返回可执行的 `ToolUpdatePlan`，这样 `probe_tool_installations` / `get_tool_installation_reports` 才会给出 `update_plan`，前端「修复/重新安装」按钮才会出现（当前 Windows 破损时无 repair plan）。
4. 版本/路径显示：`ToolInstallationReport.package_version`（`misc.rs:3115-3118`）已能从 `package.json` 读到 `0.180.0`，只需要让破损安装仍有 `update_plan`/detail，前端 `AppsPage.tsx:1775-1810` 会在「不可运行」旁显示 `package_version`；`ToolInstallRow.tsx:60-85` 已显示安装路径（`codex.cmd`）。
5. 可选（若用户截图中的「Codex（Official）」指桌面/官方副本）：`src-tauri/src/commands/tool_version.rs:243-250` 在非 macOS 返回 `desktop_installation=None`；如需展示 Windows Codex 桌面自带 CLI，可在 `get_single_tool_version_impl` 为 Windows 补 `codex_config::codex_desktop_cli()`（`%LOCALAPPDATA%\OpenAI\Codex\bin\<ver>\codex.exe` 或 MSIX `app\resources\codex.exe`）的路径/版本元数据，并复用 `desktop_managed_codex_cli`（`tool_discovery.rs:1759`）标记 `desktop_managed`；注意该副本当前是 0.151.0-alpha，与 npm 0.180.0 不同，需按实际选择展示。
6. 测试点：
   - `tool_lifecycle_command.rs` 单测：Windows 损坏 codex（`runnable=false, exited_with_error=true, source="npm"`）的 `selected_tool_update_command`/`codex_repair_command` 生成先卸载后带 `--include=optional` 安装的命令；健康 codex 仍走普通锚定升级；非 npm 来源不触发修复。
   - `misc.rs`/`tool_discovery.rs`：`npm_install_command` 含 `--include=optional`；`probe_tool_installations` 对破损安装返回 `package_version="0.180.0"`、`update_plan` 非空、`installs[0].path` 为 `codex.cmd`。
   - 前端 `AppsPage`/`ToolInstallRow`：破损工具显示「不可运行」+ 修复/重装按钮（有 plan 时），路径与 package 版本可见；修复完成刷新后恢复版本号。
   - 手工：模拟删除 `@openai/codex-win32-x64` 后执行修复，验证 `codex --version` 恢复。

### 兼容性
- 健康安装：走原 `npm install -g --prefix ... --engine-strict --include=optional @openai/codex@latest` 逻辑不变。
- 损坏安装修复仅针对 `source=="npm"`（或经 `npm_global_package` 验证的全局 npm 树）；Homebrew/Volta/Bun/独立安装器（`codex_standalone_install`）继续返回 `None`/走各自渠道，不会误装第二份。
- 旧版/旧配置无 schema 变更；不需要迁移。

（全程只读，未修改任何文件、未执行安装/更新命令、未泄露任何 key/token。）
