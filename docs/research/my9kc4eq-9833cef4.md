# Pi 扩展/包管理调研报告（只读，未修改文件、未执行任何 pi/npm 安装或更新命令）

## 1. 本机 Pi 与扩展包现状

- **Pi**：`D:\AI\PI\program\package.json` → `@earendil-works/pi-coding-agent` **1.12.0**，入口 `dist/bundle/cli.js`；`node cli.js --version` 输出 `1.12.0`。配置目录 `C:\Users\b1497\.pi\agent` 实际是 **符号链接 → `D:\AI\PI`**（`ls -la` 与 `os.path.samefile` 均确认；`settings.json`/`mcp.json`/`npm` 都在 `D:\AI\PI` 下）。
- **settings.json**（`D:\AI\PI\settings.json`，505 字节）关键字段：
  ```json
  "packages": ["npm:pi-subagents", "npm:@narumitw/pi-plan-mode", "npm:pi-web-access"],
  "extensionChangelogVersions": {
    "{\"source\":\"npm:pi-subagents\",\"scope\":\"user\"}": "0.91.0",
    "{\"source\":\"npm:@narumitw/pi-plan-mode\",\"scope\":\"user\"}": "0.68.0",
    "{\"source\":\"npm:pi-web-access\",\"scope\":\"user\"}": "0.49.0"
  }
  ```
  三项均为未锁版本的 `npm:` 源；`extensionChangelogVersions` 只记录已读 changelog 版本，不是更新检测数据。
- **安装位置/版本**（`pi list` 与 `D:\AI\PI\npm` 实测）：
  - 安装根 `D:\AI\PI\npm`（= `~/.pi/agent/npm`），内含 `package.json`（`"name": "pi-extensions"`, dependencies `@narumitw/pi-plan-mode ^0.68.0`、`pi-subagents ^0.91.0`、`pi-web-access ^0.49.0`）、`package-lock.json`（112 KB）、`node_modules/`。
  - 已安装：`@narumitw/pi-plan-mode` **0.68.0**、`pi-subagents` **0.91.0**、`pi-web-access` **0.49.0**。
  - npm registry 最新版（只读查询 `registry.npmjs.org/<pkg>/latest`）：`@narumitw/pi-plan-mode` **0.68.1**（有更新）；`pi-subagents` 0.91.0（已最新）；`pi-web-access` 0.49.0（已最新，`engines.node >=22.19.0`，本机 Node v24.22.3 满足）。因此当前提示 `Packages: @narumitw/pi-plan-mode` 对应 0.68.0 → 0.68.1 的补丁更新。
- **更新提示来源**：Pi 在交互模式启动时调用 `checkForPackageUpdates()`（`D:\AI\PI\program\dist\modes\interactive\interactive-mode.js:959-965,1033-1053`），对 `settings.packages` 中非 pinned、非 local 的包并发（4）执行 `npm view <name> version --json` 比对已安装版本（`dist/core/package-manager.js:1062-1117,1345-1386`），有更新就调用 `showPackageUpdateNotification`（`:4099-4107`，文本 `Package Updates Available` / `Run pi update --extensions`）。`PI_OFFLINE` 开启时跳过检查（`:1034-1036`）。仅启动时检查，不周期轮询。

### `pi update --extensions` 的实际行为与风险
- 帮助（`node D:\AI\PI\program\dist\bundle\cli.js update --help`）：`pi update [source|self|pi] [--self|--extensions|--models|--all] [--extension <source>] [--approve|--no-approve] [--force]`；**不带参数默认只更新 Pi 自身**；`--extensions` 更新全部已安装扩展；`--all` 两者都更新；`--models` 仅模型目录；`--extension <source>` 只更新一个；`pi update <source>` 也可单包。
- 实现（`dist/core/package-manager.js:877-1056,1647-1690`）：
  - 遍历 user 与 project 两份 `settings.packages`，过滤掉 `pinned`（如 `npm:foo@1.2.3`）的 npm 包；对未 pinned 的包执行 `npm view <name> version --json`，`gt(latest, installed)` 才更新；**registry 查询失败时 `shouldUpdateNpmSource` 返回 `shouldUpdate: true`**（`:1018-1021`），会尝试更新；而更新检查提示 `npmHasAvailableUpdate` 查询失败则返回 false（`:1357-1359`）。
  - 批量更新时所有待更新包拼成一个 `npm install <name@latest...> --prefix <agentDir>/npm --legacy-peer-deps --no-audit --no-fund`（`:1023-1061,1647-1670`；bun/pnpm 有各自参数）；更新只动 `<agentDir>/npm/package.json`、`package-lock.json`、`node_modules`（`ensureNpmProject` 可能补建 `.gitignore`/`package.json`，`:1878-1908`），**不会改 settings.json**（改 settings 的是 `install/remove`）。
  - `--extension <source>` 走 `update(source)`（`:877-908`），按 `getPackageIdentity` 匹配 settings 中同身份条目（user+project 同名都会被匹配更新）。
  - **无备份/无回滚**：没有复制旧版本或旧 lock；npm 失败时 `package-manager-cli.js:1171-1175` 仅打印 `Error: ...` 并设 `exitCode=1`，已改动的 `package.json`/lock/`node_modules` 留在磁盘。扩展更新没有锁（只有 managed Pi 自更新用了 `proper-lockfile`，`package-manager-cli.js:165,183`），并发执行可能互相踩踏。
  - `package-manager-cli.js:1052-1077` 输出 `Updated N package(s): ...` 或 `Packages are already up to date`；`--extensions` 若包版本未变会提示 registry 元数据可能过期（`:1039-1055`）。
  - **风险点**：① 全量更新（`--extensions`）会更新所有未 pinned 包，当前本机只有 plan-mode 一个待更新，但将来多个包同时更新时影响面大；② 无备份/回滚；③ 无并发锁，Pi 正在运行或两个终端同时更新可能 Windows 文件锁失败/半更新；④ 从任意 cwd 运行会带上当前目录 `.pi/settings.json` 的 project 包，可能更新到无关项目；⑤ registry 暂时失败时会尝试更新（可能拉取 stale/失败）；⑥ 依赖 Node/网络/peer 依赖（`--legacy-peer-deps` 已规避 pi peer 冲突）。

## 2. AIswitch 当前对 Pi 的管理能力

- `src/config/appSpecs.ts:173-187` 中 `pi` 支持 `skills: true, mcp: true, prompts: true`，**没有 extensions/packages 能力**；`commands/rtk.rs:282-297` 只为 Pi 写 `extensions/rtk.ts`（RTK 自己的插件），并不管理 Pi npm 包。
- 已有 Pi 集成：`src-tauri/src/pi_config/mod.rs:34-60` `get_pi_agent_dir()`（settings `piConfigDir` → `PI_CODING_AGENT_DIR` → `~/.pi/agent`，本机为默认）；`:76-80` 管理 `models.json`/`settings.json` 的 provider/model；`src-tauri/src/mcp/pi.rs` 管理 `mcp.json`；`commands/pi.rs` 提供 `get_pi_current_state`/`get_pi_model_metadata` 等。**没有任何代码读取 `<agentDir>/npm`、`settings.json` 的 `packages` 或 `pi update`**（全仓 grep 无相关实现）。
- 可复用的更新框架：
  - **`src-tauri/src/commands/mcp_update.rs`**（MCP 的 npm 包更新，最近新增）：
    - `McpUpdateStatus`（`:30-51`）字段：`packageName/installPath/currentVersion/declaredVersion/latestVersion/updateAvailable/status/error`；
    - `fetch_npm_latest_info` 查 `https://registry.npmjs.org/{pkg}/latest`（`:379-433`，8s 超时），`build_update_status` 比较 semver、读 `engines.node` 并检查本机 Node（`:441-501,614-660`）；
    - `update_mcp_package`（`:734-785`）：全局互斥锁 `UPDATE_LOCK`、更新前查版本/Node 要求、执行 `npm install -g <pkg>@latest`（`:503-509,563-600`）、更新后重新读版本并核对是否变化；**不改 MCP 配置**；命令在 `lib.rs:1663-1665` 注册，前端 `src/lib/api/mcp.ts:57-67` 调用，`UnifiedMcpPanel.tsx` 展示更新状态/按钮。
  - **`commands/rtk.rs` + `src/components/settings/RtkSettings.tsx`**：专用设置页，`get_rtk_status` 显示版本/路径/统计 + 每 Agent 开关；`hidden_command`（`rtk.rs:11-21`）隐藏 Windows 控制台、`RTK_LOCK` 互斥，可作为 UI/后台调用参考，但 RTK 是插件注入模式，不适合直接套到 Pi npm 包。
  - `commands/program_locations.rs` 的 `managed-program-dirs.json` 已有 `"pi": "D:\\AI\\PI\\program"`，可用于定位 Pi CLI（`node <piDir>/dist/bundle/cli.js`）；`collab.rs:189` 的 `managed_program_dir("pi")` 是现成范例。
- **Magpie**：本机 `C:\Users\b1497\AppData\Local\magpie\market\pi-packages.json`（500 个 Pi 包目录，字段 `name/version/description/publisher/downloads/repository/homepage/date`，含 `@narumitw/pi-plan-mode` 0.66.2、`pi-subagents` 0.90.0、`pi-web-access` 0.48.0），`market/i18n/zh.json` 有各包中文描述；`~/.cache/magpie/plugin-host/pi-*.js` 通过 `pi-package` 关键字/清单识别 Pi 包。Magpie 是独立应用（`magpie 0.1.7829`，`AppData/Local/magpie/logs/app.log`），其“Pi 包”是市场目录/展示，不是 AIswitch 可复用的代码，也不能替代 Pi 自身的包安装/更新语义。

## 3. 建议：加进 AIswitch，但采用「检测 + 单包显式更新 + 备份」而非默认全量更新

**推荐**：保留 `pi update --extensions` 作为手动/高级入口，同时给 AIswitch 增加 **Pi 扩展/包管理面板**；当前先做最小版（列表 + 版本检测 + 单包显式更新 + 备份/错误输出），**不要**默认自动执行 `pi update --extensions`。理由：
- 当前提示只是 `@narumitw/pi-plan-mode` 0.68.0→0.68.1 的补丁更新，单包 `pi update npm:@narumitw/pi-plan-mode` 风险低；但 `--extensions` 是全量、无备份、无锁、可能受 Windows 文件锁/网络影响，不适合作为后台静默动作。
- AIswitch 已把 Pi 作为受管应用（models/MCP/prompts/skills/RTK），且已有 `mcp_update.rs` 的 npm 版本检测/更新模式和 `RtkSettings` 页面模式可复用；补 Pi 包面板符合架构、维护成本可控。
- 不建议照 RTK 的“插件文件注入”管理 Pi 包：Pi 包是 `<agentDir>/npm` 下的 npm 项目，由 Pi 自己维护 `package.json`/`package-lock.json`/`node_modules` 和 `settings.json.packages`；AIswitch 只应调用 Pi 官方 `pi update <source>`（或 `pi update --extension <source>`）或按 Pi 相同参数更新，避免另造一套安装树。

### 最小/稳妥实现方案
1. **Rust 新模块 `src-tauri/src/commands/pi_packages.rs`**（或在 `commands/pi.rs` 增加；注册 `commands/mod.rs`、`lib.rs`）：
   - `get_pi_packages() -> Vec<PiPackageStatus>`：
     - 用 `pi_config::get_pi_agent_dir()` 取 `agentDir`；读 `settings.json` 的 `packages`（兼容字符串 `"npm:foo"` 与对象 `{source, ...}`；也读 project scope 可选，先只读 user 并标注）；解析 `npm:<name>[@range]`、`git:`/`local`（后者 `supported:false`，只展示）。
     - 从 `agentDir/npm/node_modules/<name>/package.json` 读已安装版本，从 `agentDir/npm/package.json`/`settings` 读声明范围/是否 pinned。
     - 复用 `mcp_update.rs` 的 registry 查询/semver 比较/Node `engines` 检查（`fetch_npm_latest_info`、`latest_is_newer`、`node_requirement_error` 等；并发 4、8s 超时）；输出 `source/name/scope/installedVersion/latestVersion/pinned/updateAvailable/status/installPath/error`。仅检测，不运行 Pi 命令，不写文件。
   - `update_pi_package(source: String) -> PiPackageStatus`：
     - 校验 `source` 必须是当前 `settings.packages` 中未 pinned 的 npm 包（拒绝 git/local/任意注入）；取全局 `UPDATE_LOCK`（或独立锁）防并发；
     - **备份**：把 `agentDir/npm/package.json`、`package-lock.json` 及（可选）`node_modules/<name>` 复制到 AIswitch 备份目录（如 `app_config_dir/backups/pi-packages/<timestamp>/` 或 `agentDir/npm/.aiswitch-backup-*`），记录更新前版本；
     - 调用 Pi 官方命令：定位 Pi CLI（`managed_program_dir("pi")`/`find_pi_cli`，如 `D:\AI\PI\program\dist\bundle\cli.js`），运行 `node <cli> update --extension <source>`（或 `pi update <source>`），env 设 `PI_CODING_AGENT_DIR=<agentDir>`，cwd 设为 `agentDir` 或中性目录（避免带上当前项目 `.pi/settings.json` 的 project 包）；Windows 用隐藏控制台（参考 `rtk.rs:11-21` 的 `hidden_command`），超时、捕获 stdout/stderr、检查退出码；
     - 失败时恢复备份的 `package.json`/`package-lock.json`（并可选恢复/重装 `node_modules/<name>`），返回错误+输出；成功时重新读取版本并返回新状态；不改 `settings.json`。
     - 可选 `update_all_pi_packages()` 仅在前端二次确认后调用 `pi update --extensions`（同样备份+锁），但默认 UI 不自动触发。
   - 若要直接 npm 而非 Pi CLI：可复用 Pi 的 `getNpmInstallArgs` 等价参数（`npm install <name>@latest --prefix <agentDir>/npm --legacy-peer-deps --no-audit --no-fund`）并更新 `package.json`/lock，但推荐优先 `pi update` 以跟随 Pi 的包管理器/锁定/项目信任逻辑。
2. **前端**：
   - 新增 `src/components/settings/PiPackagesSettings.tsx`（或放 Pi 应用页/“应用”页），仿 `RtkSettings.tsx`/`UnifiedMcpPanel` 更新徽章：每行显示 `name`、来源、已安装版本、最新版本、状态（可更新/已最新/pinned/不支持）、`更新` 按钮、`全部更新`（确认框，可选）、刷新、错误/命令输出区；页面打开只检测版本，不自动更新；更新前提示“关闭正在运行的 Pi 会话后再更新，更新后重启 Pi 生效”。
   - 挂载：`SettingsPage.tsx`/`Sidebar.tsx`/`lib/navigation.ts`（类似 RTK 的 `section: "rtk"` 模式，加 `piPackages`），或放在 Pi 设置区域；API 放 `src/lib/api/pi.ts` 或新建 `piPackages.ts`；补 i18n（`zh/en/...`）。
3. **复用/不改动**：复用 `mcp_update.rs` 的 registry/版本/Node 检查逻辑（可抽公共 helper 或直接 `pub(crate)` 复用）；复用 `rtk.rs` 的隐藏控制台/锁模式；不新增 DB 表（状态由 Pi 文件+registry 派生，前端 React Query 缓存）；不动 `managed_program_dirs`（Pi CLI 已有）；不复制 RTK 的插件注入。
4. **兼容旧配置**：只读解析现有 `settings.json` 字符串/对象两种 packages 形式，不迁移/不改写；pinned 包（`npm:foo@1.2.3`）显示“已固定，不自动更新”，`git:`/`local:` 显示不支持（可提示手动 `pi update`/`pi install`）；无 `npm` 目录或包未安装时显示缺失状态；更新备份失败则中止更新。
5. **测试点**：
   - Rust 单测：解析 settings packages（字符串/对象/pinned/git/local）、读取 `npm/node_modules/<pkg>/package.json` 版本、registry 查询/版本比较/`engines.node` 检查、`update_pi_package` 拒绝非 npm/pinned/非 settings 包、命令构造（用 mock `pi` 脚本验证 `update --extension <source>` 参数、`PI_CODING_AGENT_DIR`、cwd、退出码 0/1）、备份与失败恢复（tempdir 模拟 package.json/lock 被改后还原）、并发锁；不实际访问网络/不执行真实 `pi update`（用本地 mock）。
   - 前端测试：列表渲染版本/状态/按钮、点击更新调用 invoke 并展示成功/失败输出、无更新不显示按钮、pinned/unsupported 禁用。
   - 手工验证（可选，本次未做）：对 `@narumitw/pi-plan-mode` 0.68.0→0.68.1 执行更新，确认 `D:\AI\PI\npm\package.json`/`package-lock.json`/`node_modules/@narumitw/pi-plan-mode/package.json` 变为 0.68.1、`settings.json` 不变、重启 Pi 不再提示；模拟失败后备份恢复原版本。

### 若暂不改代码（保留简单命令）
- 建议用户只执行单包更新而非全量：先退出正在运行的 Pi，再运行 `pi update npm:@narumitw/pi-plan-mode`（或 `pi update --extension npm:@narumitw/pi-plan-mode`）；当前只有这一个包有更新，效果等同 `--extensions` 但不会影响其他包；更新后确认 `D:\AI\PI\npm\node_modules\@narumitw\pi-plan-mode\package.json` 为 0.68.1；如失败，检查 `D:\AI\PI\npm\package.json`/`package-lock.json` 是否被改动、可重跑 `pi update` 或从备份恢复；不要在不了解 cwd 的情况下从项目目录跑 `pi update --extensions`（会带上项目 `.pi/settings.json` 的包）。

（全程只读，未修改任何文件、未执行 `pi update`/`pi install`/`npm install`，未泄露密钥。）
