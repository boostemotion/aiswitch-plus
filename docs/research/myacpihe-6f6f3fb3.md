# L0 基线核对与只读盘点报告

## 1. 基线状态（只读，未修改任何文件）

- 当前 HEAD：`1329d9d0a docs: refresh AIswitch+ documentation for 4.0.65.4`
- `git status --short`：**53 个已修改文件、12 个未跟踪文件**；`git diff --check` 退出码 `0`（仅有 CRLF 转换提示，无空白错误）。
- **本轮 Linux 相关变更/未跟踪文件**：
  - `src-tauri/src/app_update.rs`：已由前一任务删除非 Windows 无效 `install_update(&Update, ...)` 死代码，并在 `lib.rs` 为 `linux_rpm_update` 加未接线说明与 `#[allow(dead_code)]`。
  - `src-tauri/src/lib.rs`：除上述 Linux 模块注释/属性外，还包含既有用量统计命令注册改动。
  - `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md`：已有未提交的 Linux 文档重写（注意其中“app_update.rs 疑似编译阻断”现已过时，见后文）。
  - `docs/plans/linux-ai-switch-goal-plan-zh.md`：未跟踪的计划书。
  - `docs/research/my9pzj7w-15c6587d.md`、`my9zwn4e-922e7561.md`、`mya77o6f-83ad8050.md`、`myaaxjn4-d646bbf3.md`：未跟踪调研报告；计划引用的 `myaaxjn4-d646bbf3.md` 存在。
- **既有但非 Linux 专属的未提交改动**（后续任务必须保留）：版本/发布资料（`package.json`、`Cargo.toml`、`Cargo.lock`、`tauri.conf.json`、README/文档、`src/whats-new/4.0.65.5.json`、`docs/release-notes/v4.0.65.5-zh.md`）；按会话/项目用量统计与 schema v35（`src-tauri/src/database/**`、`services/session_usage*`、`services/usage_stats*`、`commands/usage.rs`、`commands/session_manager.rs`、`src/components/usage/**`、`src/lib/**/usage.ts`、`src/types/usage.ts`、i18n、相关测试、多个未跟踪 usage 文件）；模型/供应商表单改动（`OpenCodeFormFields.tsx`、`PiProviderForm.tsx`、`modelMetadataFill.ts` 及测试）；`CollabAgentPage.tsx`/`SessionManagerPage.tsx` 的现有 diff 属于会话用量/元数据接入，**Linux 终端门控行未改动**。
- 未跟踪的非忽略文件仅上述 12 个；无敏感文件名。忽略文件中有本地配置/生成文件：`.claude/settings.local.json`、`AGENTS.md`、`CLAUDE.md`、`src-tauri/gen/schemas/*`（仅列文件名，未读取内容）。

## 2. 关键文件与符号核对

| 范围 | 存在/现状 |
| --- | --- |
| `src-tauri/src/app_update.rs` | 存在；`install_update` 已删除，无 `tauri_plugin_updater`/`Update` 代码引用（仅注释提及）。`auto_install_supported`（:102）仍仅 Windows 非便携版返回 true；`platform_key`（:251）返回 `linux-x64`，但 `select_installer_asset`（:261-267）仍只匹配 `kind == "nsis"`；`latest_update`（:269-287）在版本更新但无当前平台资产时返回错误；`check_for_app_update`（:388+）不要求资产，Linux 可显示版本信息；`download_latest`/安装入口仍按 Windows 自动安装设计。`AutoUpdateStatus`/`AppUpdateInfo` 无 Linux 包类型字段。测试 `chooses_the_windows_nsis_asset` 仅 Windows 断言，Linux 下不验证选择结果。 |
| `src-tauri/src/linux_rpm_update.rs` | 存在；已 `#[allow(dead_code)]`；无 `Update` 类型引用，只有文档注释提到 `tauri-plugin-updater`；包含 RPM 更新函数及测试，但当前无生产调用（未接线）。 |
| `src-tauri/src/commands/settings.rs` | 存在；`install_update_and_restart`（:761）、非 Windows `install_and_restart`（:838-861）仍直接返回“当前平台暂不支持应用内自动安装”；无平台合适的 Linux 更新提示/kind 区分。 |
| `src-tauri/src/commands/collab.rs` | 存在；`find_pi_cli`（:181-215）候选仅有 `AISWITCH_PI_CLI`、`managed_program_dir("pi")`、`APPDATA/npm/...`、`~/.pi/agent`；无 PATH、`~/.local/bin`、npm 全局前缀/`/usr/bin` 等 Linux 候选。工具白名单硬编码含 `powershell`（:255），Skill 文本也硬编码（:892 附近，测试 :1839 断言该字符串）。Windows `CREATE_NO_WINDOW` 仅在 `#[cfg(windows)]`（:224-229）。 |
| `src-tauri/src/commands/collab_worker.js` | 存在；`resolvePiCli`（:578-604）仅查 `AISWITCH_PI_CLI`、`config.piCli`、`APPDATA` npm、`~/AppData/Roaming/npm`，无 Linux 候选；`resolvePiAgentDir`（:608-620）支持 `PI_CODING_AGENT_DIR`/配置/`~/.pi/agent`。工具列表在 :31、:106、:114、:124、:331 硬编码 `powershell`。已有 Linux/POSIX 支持：`readProcessCommandLine` 读 `/proc/<pid>/cmdline`（:744-747）、`terminateProcessTree` 的 POSIX `process.kill(-pid, SIGTERM/SIGKILL)` 回退（:844-900）、spawn `detached: true`（:3289）。 |
| `src-tauri/src/commands/pi_packages.rs` | 存在；`update_pi_package`（:706-711）复用 `super::collab::find_pi_cli()`；`run_pi_update`（:526-537）通过 `hidden_tokio_command("node")` 调 `pi update --extension`，设置 `PI_CODING_AGENT_DIR`；Windows 仅用于 `hidden_tokio_command` 的 creation flags（:506-513）。Linux 下除 Pi CLI 查找外，还依赖 `node` 在 PATH 中可解析。 |
| `src-tauri/src/commands/rtk.rs` | 存在；`rtk_binary`（:43-66）支持 PATH 下的 `rtk`（非 Windows），但仍含 `LOCALAPPDATA ... winget` 候选；`install_rtk`（:352-359）在非 Windows 直接报 `"Automatic installation is currently supported on Windows only"`；Windows 安装走 `winget`。 |
| `src-tauri/src/commands/billion_context.rs` | 存在；`package_script_candidates`（:201-216）已有 Linux 候选 `~/.npm-global/lib/node_modules`、`~/.local/lib/node_modules`、`/usr/local/lib/node_modules`、`/usr/lib/node_modules`；`shim_candidates_in_path`（:220-236）非 Windows 查 PATH 下 `bili`；`install_inner`（:718-750）非 Windows 也直接报 `"Automatic installation is currently supported on Windows only"`，Windows 才执行 `cmd /D /S /C npm install -g ...`。 |
| `src-tauri/src/commands/terminal_launch.rs` | 存在；`linux_terminal_candidates`（:1769-1812）列出 gnome-terminal、konsole、xfce4-terminal、mate-terminal、lxterminal、alacritty、kitty、ghostty、ptyxis、kgx、terminator、wezterm、foot、x-terminal-emulator、xdg-terminal-exec；`launch_linux_terminal`（:1814-1848）有 Linux 启动分支；`launch_session_resume_terminal` 在 `commands/session_manager.rs:458-475+` 有非 Windows 分支。 |
| 前端终端门控 | `SessionManagerPage.tsx:556-569` 与 `CollabAgentPage.tsx:226-239` 均 `if (!isMac() && !isWindows()) return null;`，Linux 下 `terminalName=null`，点击启动退化为复制命令（`SessionManagerPage.tsx:594-608`、`CollabAgentPage.tsx:945-960`）。`TerminalSettings.tsx:59-82` 已有 Linux 终端列表，默认 `gnome-terminal`；但 Linux 值与 i18n key 不完全同名（`gnome-terminal` → `gnomeTerminal`，`xfce4-terminal` → `xfce4Terminal`，`kgx` → `gnomeConsole`），L4 不能简单拼接 `options.linux.${value}`。`CollabAgentPage.tsx:2273` 只读角色说明硬编码 `（bash/powershell）`。 |
| 设置页顺序/路径 | 实际文件为 `src/components/settings/RtkSettings.tsx`、`src/components/settings/BillionContextSettings.tsx`、`src/components/settings/AboutSection.tsx`（**不存在** `src/components/settings/sections/AboutSection.tsx`）。`RtkSettings`/`BillionContextSettings` 目前未导入 Linux 平台判断，未安装时显示安装按钮（`RtkSettings.tsx:187-195`、`BillionContextSettings.tsx:199-207`）。`AboutSection.tsx` 以 `autoUpdateSupported` 禁用自动更新开关（:506-522），`canInstallHere=autoUpdateSupported && !isPortable`（:172、:237），不支持时按钮走 `openPortableUpdateDownload`；当前 `autoUpdate.unsupported` 文案笼统写“便携版和 Linux 的 deb / rpm 安装包不支持自动更新”，无 AppImage/deb/rpm 区分，也缺少后端包类型字段。 |
| 测试文件 | 全部 8 个计划测试文件存在：`tests/collab/collabWorker.test.ts`、`tests/components/SessionManagerPage.test.tsx`、`tests/components/CollabAgentPage.test.tsx`、`tests/components/OpenTerminalDialog.test.tsx`、`tests/components/RtkSettings.test.tsx`、`tests/components/BillionContextSettings.test.tsx`、`tests/components/AboutSection.test.tsx`、`tests/components/AboutSelfUpdate.test.tsx`。 |
| `scripts/` | 仅有 `build-windows.ps1`、`generate-download-manifest.mjs`、`publish-github-release.ps1`、`rewrite-updater-manifest.mjs`；**无 Linux 构建脚本**。`generate-download-manifest.mjs` 输出的是网站 `manifest.json`，字段为 `files[]`、`platform: "linux"`（非 `linux-x64`）、含 `arch`；`rewrite-updater-manifest.mjs` 只处理 Tauri `platforms` 结构，均与 fork 更新器的 `latest.json`（`assets[]`、`platform: "windows-x64"`）不同。 |
| `.github/workflows/release.yml` / `ci.yml` | `release.yml:27` 的 `whats-new-check` 仅在 `farion1231/cc-switch` 或 `workflow_dispatch` 运行；matrix 含 `ubuntu-22.04`/`ubuntu-22.04-arm`（`release.yml:72-78`），Linux 构建为 `pnpm tauri build --bundles appimage,deb,rpm`（:193）；Linux 资产步骤对 AppImage、**deb**、rpm 都强制要求 `.sig`（:297、:311、:325），与 `tauri.conf.json:42` `createUpdaterArtifacts: false` 有冲突风险；`publish-release` 仅 `push` tag 运行（:815）。`ci.yml:383-391` Linux backend 矩阵含 `ubuntu-22.04`，`ci.yml:455-465` 安装 GTK/WebKitGTK/AppIndicator 等依赖；尚无 Linux GUI/安装包运行验证。 |
| 平台配置 | `src-tauri/tauri.linux.conf.json` **存在**，内容将 Linux `productName` 覆盖为 `"cc-switch"`，并使用 `src-tauri/desktop/cc-switch.desktop.hbs`（`Name=CC Switch`；模板注释说明需与 Linux 应用 id 同步）；计划 L7 规定不改该文件，但 Linux 文档要求保留 AIswitch+ 名称/图标，存在品牌与打包命名冲突，需要后续任务/用户决策。 |

## 3. 其他非 Windows 编译阻断/明显 `#[cfg]` 风险

静态搜索未发现第二个与 `app_update.rs` 同等的明确类型/依赖缺失阻断：

- 全仓库搜索 `tauri_plugin_updater`、`: &Update`、`update.install(` 仅剩注释，无代码引用；`Cargo.toml`/`Cargo.lock` 无 `tauri-plugin-updater` 但当前代码已不需要它。
- `linux_rpm_update.rs` 已由 `#[allow(dead_code)]` 覆盖未使用警告，模块内未引用已删除的 `Update` 类型；测试使用 `BundleType` 等现有依赖。
- `commands/settings.rs` 非 Windows 分支只返回 `Err`，无未解析符号；其余 `#[cfg(not(target_os = "windows"))]` 代码主要是上游已有 Unix/Linux 分支（`tool_discovery`、`terminal_launch`、`config`、`host_open` 等），未发现新的明显缺失 crate/类型。
- **仍需 L8 真实 `cargo check --all-targets --locked`**：本次按要求未编译，不能静态保证 Linux cfg 分支全部通过；上述结论仅为“未发现其他明确阻断”。

## 4. 计划书假设错误 / 文件缺失 / 风险修正

1. **路径修正**：`AboutSection.tsx` 实际位于 `src/components/settings/AboutSection.tsx`，不存在 `src/components/settings/sections/AboutSection.tsx`；`OpenTerminalDialog` 组件位于 `src/components/providers/OpenTerminalDialog.tsx`，测试文件存在。
2. **L1 现状已变化**：`app_update.rs` 的 `Update` 死代码已删除；`linux_rpm_update` 仅加了未接线注释与 `allow(dead_code)`，**尚未完成 Linux 选择策略、提示文案、纯函数测试**。`commands/settings.rs` 非 Windows 仍只有通用“不支持”错误；`AutoUpdateStatus`/`AppUpdateInfo` 没有包类型（AppImage/deb/rpm）字段，L6 若需区分需 L1 协调 API。
3. **L1 测试现状**：`chooses_the_windows_nsis_asset` 仅在 `cfg!(windows)` 内断言，Linux 仅调用不校验；`manifest()` fixture 只有 `windows-x64` NSIS 资产；需抽取接受平台/包类型参数的纯函数并覆盖 Linux/NSIS 不互选。
4. **L5/L6 后端范围修正**：不仅 `rtk.rs`，`billion_context.rs::install_inner`（:727-728）在非 Windows 同样返回“Automatic installation is currently supported on Windows only”；两者需要一并提供 Linux 手动指引/前端处理。Linux 检测候选 `billion_context` 已有较完整 Linux 路径，`rtk_binary` 仅有 PATH（GUI 启动 PATH 可能不含 `~/.local/bin`，可在 L5 考虑补充）。
5. **L7 manifest 格式不匹配**：fork 的 `latest.json` 由 `build-windows.ps1` 生成，结构是 `{version, packageVersion, notes, publishedAt, assets:[{platform, kind, name, url, sha256}]}`；`generate-download-manifest.mjs` 是网站 `manifest.json`（`files[]`、`platform: "linux"` + `arch`），`rewrite-updater-manifest.mjs` 处理 Tauri `platforms` 对象，均不能直接当作 fork 更新清单复用；L7 需新增/扩展针对 `assets[]` 的 Linux manifest 生成或适配器，并保持 Windows 条目不变。
6. **L7 `.sig` 范围**：`release.yml` 强制 `.sig` 的不仅是 AppImage/rpm，还包括 `.deb.sig`（:311-317）；需在无签名/manual 路径跳过全部三者检查，不要只改 AppImage/rpm。
7. **L7 品牌配置冲突**：`tauri.linux.conf.json` 的 `productName: cc-switch` 和 `desktop/cc-switch.desktop.hbs` 的 `Name=CC Switch` 会覆盖主配置 `AIswitch+`；若 L7 不允许改该配置，Linux 构建产物/桌面文件将使用 `cc-switch` 命名，需要在 L7 产物命名、L9 文档或用户确认中明确，不能声称已保留 AIswitch+ 名称。
8. **L4 终端标签映射**：前端 `TerminalSettings` 中 Linux 值到 i18n key 不是同名映射（`gnome-terminal`/`gnomeTerminal`、`xfce4-terminal`/`xfce4Terminal`、`kgx`/`gnomeConsole`），L4 应复用/导出同一映射，避免直接拼接 key 导致显示原始值。
9. **L2 额外 CLI 依赖**：`pi_packages.rs` 更新实际执行 `node <pi_cli.js> update --extension ...`，Linux 下除 `find_pi_cli` 外还需保证 `node` 可解析（当前 `hidden_tokio_command("node")` 直接查 PATH）；`tool_discovery` 已有 Linux/PATH 逻辑应优先复用。
10. **脚本/命令核对**：`package.json` 实际具备 `typecheck`、`test:unit`、`tauri`、`build:renderer`、`format:check` 等，无 `build:linux`；`pnpm test:unit -- <files>` 与 `pnpm exec prettier --check` 可用；计划中的 `bash -n scripts/build-linux.sh` 需 L7 先创建脚本；`docs/maintenance/linux-validation-zh.md` 目前不存在（L9 新建）。
11. **文档状态已过时**：未提交的 `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md` 仍将 `app_update.rs` 列为疑似编译阻断；L9 需按 L1/L8 实际结果更新，不能直接沿用旧描述。
12. **L8 工作树同步注意**：当前有 53 个未提交修改 + 12 个未跟踪文件，且 `.claude/settings.local.json` 等忽略本地文件存在；同步到 NAS 时应包含未跟踪的计划/源码/测试文件，但排除 `.claude/`、`node_modules/`、`dist/`、`src-tauri/target/` 等，避免带入本地配置。

## 5. 凭据/敏感文件检查

- 未发现未跟踪的敏感文件名（无 `.env`、私钥、`.pem`、credentials 等）；计划书与新调研文档未匹配到真实 API Key、GitHub token、私钥或 Basic Auth URL（`CLEAN`；仅有“密钥/密码/凭据”等安全约束文字）。
- 修改文件中匹配到的 `sk-...` 为既有测试 fixture/i18n 占位字符串（`src-tauri/src/lib.rs:2926` 附近、`src/i18n/locales/*.json:4528` 占位示例），不是新计划/文档中的真实凭据；IPv4 命中均为版本号/路由占位地址（如 `4.0.65.5`、`127.0.0.1` 文档说明），未发现真实服务器 IP/SSH 地址。
- `.claude/settings.local.json` 为被忽略的本地设置文件名（仅列名，未读取）；同步前建议排除。

## 6. L1 剩余工作建议（在已有编译修复基础上）

1. 在 `app_update.rs` 抽出可接受平台/包类型参数的纯函数：`platform_key`/资产选择/策略（Windows 仍仅选 `nsis`；Linux 不选 `nsis`，按 `appimage`/`deb`/`rpm` 返回对应能力/提示）；保留现有 Windows 行为。
2. 调整 `latest_update`/`download_latest`/`check_for_app_update` 语义：Linux 版本提示不应因无 Linux 资产或仅有 Windows NSIS 而阻塞；`auto_install_supported` 在 Linux 保持 `false`；不要构造 Windows 式安装，`install_update_and_restart` 给出平台合适的提示（`commands/settings.rs`）。
3. 明确 `linux_rpm_update` 处置：保持未接线并注释清楚，或按需设计后续接线；不要擅自加 `tauri-plugin-updater` 依赖（L1 禁止改 Cargo 依赖）；若必须改依赖则停止报告。
4. 补充/更新单元测试：Windows NSIS 选择不变、Linux 各 kind 策略、无资产时的版本检查行为、避免现有测试因 `platform_key()` 平台耦合而缺少 Linux 覆盖。
5. 若 L6 要区分 AppImage/deb/rpm，L1 需在 `AutoUpdateStatus`/`AppUpdateInfo` 或专用命令增加包类型/能力字段，并同步前端 API/类型（由 L6 允许路径承接）。
6. 完成后在 Windows 跑 `cargo fmt --check`、`cargo test --lib app_update`、`cargo check --locked`；真实 Linux 编译和 `linux_rpm_update` 行为留 L8。

## 7. L2–L7 可执行性/风险摘要

- **L2（CLI 查找）**：可执行；确认 Rust `find_pi_cli`、JS `resolvePiCli` 缺少 Linux 候选，`pi_packages` 复用该函数；需同时覆盖 `node` 解析、Rust/JS 候选一致与测试；风险是 `find_pi_cli` 还用于 Pi 模型列表和扩展更新，改动需保持 Windows 行为。
- **L3（工具白名单/POSIX 终止）**：可执行；POSIX `/proc` 读取、detached spawn、进程组 TERM/KILL 已存在（需补强验证）；主要改动是 Rust/JS 工具白名单与 Skill 文案按平台裁剪 `powershell`，并同步现有测试断言（`collab.rs:1839` 等）；Windows 行为不变。
- **L4（终端解禁）**：可执行；后端 Linux 终端列表/启动已存在，前端两页面门控与协作页只读说明需改；测试文件齐全；注意 Linux 终端值/标签 key 映射不一致；真实终端启动需桌面环境，只能留待后续/桌面验证。
- **L5（RTK/Billion Linux 指引）**：可执行；两者非 Windows 自动安装均明确返回 Windows-only 错误，检测逻辑已有 Linux 基础；需统一手动指引/结构化错误并补平台测试；不得在 Linux 分支调用 `cmd`/winget。
- **L6（设置页 Linux UX）**：依赖 L1/L5；可执行；组件测试文件存在但较小，需 mock `isLinux` 与 API；About 需按 AppImage/deb/rpm 区分提示并复用现有双更新通道；需先定 L1 返回字段；注意实际 `AboutSection.tsx` 路径在 `src/components/settings/`。
- **L7（构建/发布脚本与 workflow）**：本地静态修改可执行；无 Linux 脚本、需新增 `scripts/build-linux.sh`；manifest 需解决与现有 `generate-download-manifest.mjs`/`rewrite-updater-manifest.mjs` 格式不一致问题；workflow 需处理 `.sig` 三扩展名检查、manual 构建不发布、上游门控；品牌 `cc-switch` 配置冲突需用户/L9 决策；不要在今晚 push 或实际发布；语法检查可用 `bash -n`、`node --check`，实际打包留 L8。

## 8. 建议的下一任务

**L1（coder-backend）立即执行**：在已删除 `install_update` 死代码的基础上，完成 `app_update.rs` 平台纯函数化的 Linux 资产选择/版本检查策略、`commands/settings.rs` Linux 提示、`linux_rpm_update` 未接线说明/测试，并明确是否向 L6 提供包类型字段；不改 Cargo 依赖、不改 Windows 行为。随后按计划进入 **L2**（Pi CLI 查找统一）——其影响协作代理和 Pi 扩展管理，是 L3/L4 的前置。
