# AIswitch+ Linux 适配现状只读调研

## 结论

1. **官方定位仍是 Windows 优先，Linux 尚未构建、测试或发布。** 仓库内 Linux 文档明确说明当前只维护 Windows 版，Linux 只是后续移植计划；README 的 Linux 下载说明实际属于上游 CC Switch，不代表 AIswitch+ 发行渠道。
2. **源码继承了上游大量 Linux 适配代码，但 fork 自身功能只完成了部分路径适配，尚未达到可用状态。** 上游层面的 WebKitGTK 渲染、Wayland/X11 窗口修复、AppImage/xdg-open、Linux 托盘菜单、Linux 终端启动、XDG 自启动等代码都存在；但 fork 的协作代理、Pi CLI 发现、应用内更新、RTK 自动安装、Linux 终端一键启动等仍存在 Windows 假设。
3. **当前源码存在疑似 Linux/macOS 编译阻断。** `app_update.rs` 中非 Windows 分支引用了 `Update` 类型，但当前 `Cargo.toml`/`Cargo.lock` 已无 `tauri-plugin-updater` 依赖且文件内无对应导入；按静态检查 Linux/macOS 目标应编译失败，需实际跑一次 `cargo check` 验证。
4. **CI 有 Linux 编译/测试配置，但不等于具备 Linux 发布能力。** `ci.yml` 的 backend 矩阵包含 `ubuntu-22.04` 并安装 GTK/WebKitGTK 依赖；`release.yml` 保留上游 Linux 打包矩阵，但被仓库条件门控，fork 推 tag 会跳过，且 fork 自己的发布脚本只产出 Windows 资产。
5. **结论：当前可描述为“基于上游 Linux 基础设施、尚未完成 fork 级 Linux 移植与验证”；不能描述为“已支持 Linux”。**

## 证据

### 1. 文档与产品定位

- `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md:1-3`：标题为“Linux 适配清单（规划）”，并明确写明“当前 AIswitch+ 实际只构建、维护和发布 Windows 版……不代表 Linux 版已经实现或发布”。
- `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md:7-14`：列出计划继承的上游 Linux 基础能力与 Linux 兼容性风险。
- `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md:16-30`：列出计划保留的 fork 增强功能，包括协作代理、Pi 扩展、MCP 更新、RTK/Billion-context 等。
- `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md:32-38`：明确不移植 Windows 专属的安装位置迁移、CLI 数据目录迁移、Junction、NSIS/MSI 与 PowerShell 安装流程。
- `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md:40-42`：明确“Linux 版尚未构建、测试或发布”，正式提供前需验证 AppImage/deb/rpm、X11/Wayland、桌面通知、配置路径、后台进程与上游同步回归。
- `docs/AISWITCH_PLUS_FEATURES_ZH.md` 的平台清单表：Windows 为“当前实际构建、维护和发布”，Linux 为“规划中，尚未构建或发布”。
- `README.md:7`：Linux 链接明确标注“Linux 适配清单（规划）”。
- `README.md:13`：AIswitch+ 自身说明为 Windows x64 NSIS/MSI 安装包，且 Windows 安装版才支持应用内更新。
- `README.md:293`、`README.md:327-333`：Linux 依赖要求与 AppImage/deb/rpm 下载说明来自上游 CC Switch；`README.md:16` 附近也说明后续下载/包管理器内容属于上游通用说明，不代表 AIswitch+ 发行渠道。
- `README.md:597-615`：保留了上游 Linux Wayland + NVIDIA、WebKitGTK 软件渲染等已知问题说明。

### 2. 构建、发布脚本与 CI

- `scripts/` 下没有 Linux 构建或发布脚本；`package.json` 的构建入口全部指向 `scripts/build-windows.ps1`。
- `scripts/build-windows.ps1:1-3`：参数限制为 `nsis`、`msi`、`all`。
- `scripts/build-windows.ps1:45-49`：要求 MSVC `vcvars` 环境。
- `scripts/build-windows.ps1:143-159`：生成的 `latest.json` 资产固定为 `platform = "windows-x64"`、`kind = nsis/msi`。
- `scripts/publish-github-release.ps1`：发布校验与清理规则围绕 Windows 安装包和 `.msi` 内容类型；`scripts/generate-download-manifest.mjs:36-41` 虽保留上游 Linux 资产匹配规则，但 fork 的 Windows 发布脚本并不使用它。
- `docs/maintenance/windows-build-zh.md:12`：仓库当前文档明确说明本地打包统一走 Windows 脚本，且“当前不生成 updater artifacts”。
- `src-tauri/tauri.conf.json`：`bundle.targets = "all"`、`createUpdaterArtifacts = false`；Linux 本地执行 `pnpm tauri build` 理论上可触发 Linux bundle，但没有 fork 构建脚本、文档或验证流程。
- `src-tauri/Cargo.toml:104-107`：存在 Linux 依赖 `webkit2gtk`、`gtk`、`secret-service`，说明上游 Linux 编译基础仍在。
- `.github/workflows/ci.yml:383-391`：backend 矩阵包含 `ubuntu-22.04`；Linux 分支设置 clippy 与测试（`ci.yml:398-403`）。
- `.github/workflows/ci.yml:455-465`：Ubuntu job 会安装 `libwebkit2gtk-4.1-dev`、GTK、appindicator 等 Linux 系统依赖。
- `.github/workflows/ci.yml:215-241`、`:293-319` 等：前端检查与单测运行在 Ubuntu runner，但这些不是 Linux GUI/安装包运行测试。
- `.github/workflows/release.yml:27`：`whats-new-check` 条件为 `github.repository == 'farion1231/cc-switch' || github.event_name == 'workflow_dispatch'`，且注释说明 AIswitch+ 使用自己的 Windows 发布脚本，保留上游多平台流水线仅用于上游仓库或手动运行。
- `.github/workflows/release.yml:72-78`：发布矩阵包含 `ubuntu-22.04`、`ubuntu-22.04-arm`。
- `.github/workflows/release.yml:189-193`：Linux 构建命令为 `pnpm tauri build --bundles appimage,deb,rpm`。
- `.github/workflows/release.yml:291-331`：Linux 资产准备要求存在 `*.AppImage.sig`、`*.rpm.sig`；而 fork 的 `tauri.conf.json` 设置 `createUpdaterArtifacts: false`，且 `windows-build-zh.md:12` 明确当前不生成 updater artifacts，存在执行失败风险。
- `.github/workflows/release.yml:809-815`：`publish-release` 仅在 push tag 时运行；结合上述仓库门控，fork 推 tag 会跳过发布流水线，手动 `workflow_dispatch` 只做构建、不发布 Release。

### 3. 源码中的 Linux 适配基础

- `src-tauri/src/lib.rs:46-53`：条件编译引入 `linux_fix`、`linux_rendering`、`linux_rpm_update`、`linux_window_geometry`。
- `src-tauri/src/lib.rs:502-520`：Linux 下初始化 WebKit 渲染配置与窗口几何插件。
- `src-tauri/src/linux_fix.rs:1-30`：处理 Linux/Wayland 焦点、输入区域和 CSD 标题栏点击问题。
- `src-tauri/src/linux_rendering.rs:1-25`：处理 WebKitGTK 加速渲染、DMABUF/compositing 与 NVIDIA 兼容策略。
- `src-tauri/src/linux_window_geometry.rs:1-10`：恢复 Linux 主窗口内容几何并跟踪尺寸。
- `src-tauri/src/tray.rs:3484-3494`：Linux 托盘只能出原生菜单，特别插入“打开托盘面板”项。
- `src/components/settings/sections/GeneralSection.tsx:324-365`：Linux 隐藏托盘样式选择，改为显示应用窗口控制选项。
- `src/lib/platform.ts`：Linux 禁用 drag region（`DRAG_REGION_ENABLED = !isLinux()`），规避 Wayland 拖拽异常。
- `src-tauri/src/host_open.rs:1-38`、`:65-76`：Linux 使用宿主 `xdg-open` 并清理 AppImage 环境变量。
- `src-tauri/src/auto_launch.rs:20-35`：Windows/Linux 分别使用注册表/XDG autostart。
- `src-tauri/src/config.rs:403`、`:438`：存在 Linux 文件权限与 `O_PATH` 特殊处理。
- `src-tauri/src/commands/terminal_launch.rs:1065-1105`：Linux 终端启动分支存在；`src-tauri/src/settings.rs:895` 列出 Linux 支持终端；`src/components/settings/TerminalSettings.tsx:59-82` 也提供 Linux 终端选项与默认 `gnome-terminal`。
- `src-tauri/src/commands/program_locations.rs:11-12`：程序自定义位置仅 Windows 支持，与 Linux 文档“不移植位置迁移”一致。

### 4. fork 功能跨平台核对

| 功能 | 结论 | 关键证据与缺口 |
| --- | --- | --- |
| 协作代理 | 部分适配，Linux 仍有关键缺口 | 桥接 JS 已有 Linux `/proc/<pid>/cmdline` 读取与 POSIX 进程终止分支（`collab_worker.js:744-747`、`:849+`），隐藏控制台使用 `#[cfg(windows)]`（`collab.rs:224-229`）。但 Pi CLI 查找在 Rust 侧只查 `AISWITCH_PI_CLI`、受管目录、`APPDATA`、`~/.pi/agent`（`collab.rs:181-207`），JS 侧 `resolvePiCli` 只查 `AISWITCH_PI_CLI`、`config.piCli`、`APPDATA` npm、`~/AppData/Roaming/npm`（`collab_worker.js:578-604`），缺少 Linux PATH、`~/.local/bin`、npm 全局前缀等；工具白名单硬编码包含 `powershell`（`collab.rs:255`、`collab_worker.js:31,106,114,124,331`），Linux 下是否可用未验证；前端“一键启动主代理会话”在非 Mac/Windows 返回 `null`（`CollabAgentPage.tsx:226-239`），Linux 只能降级复制命令。 |
| Pi 扩展管理 | 路径基本跨平台，受 Pi CLI 查找阻塞 | `pi_packages.rs:699-711` 使用 `pi_config::get_pi_agent_dir()`、`get_app_config_dir()` 备份，`run_pi_update` 传入 `PI_CODING_AGENT_DIR` 并调用 `pi update --extension`（`pi_packages.rs:526-537`）；Windows 仅用于隐藏控制台。但 `update_pi_package` 调用 `super::collab::find_pi_cli()`（`pi_packages.rs:706-708`），Linux 标准 npm 全局安装的 Pi CLI 可能无法被发现。 |
| MCP npm 检测与更新 | 静态看可跨平台，未实机验证 | `mcp_update.rs:511-541` 在 Windows 选择 `npm.cmd`/`npm.exe`，非 Windows 使用 `npm`；`mcp_update.rs:614-640` 同样区分 `node.exe` 与 `node`；`#[cfg(windows)]` 主要用于隐藏控制台与 `.cmd` 解析。Linux 下 `npm install -g`、Node 版本检查与 registry 查询逻辑无 Windows API 依赖。 |
| 会话历史与废纸篓 | 主体跨平台，Linux 一键启动被前端禁用 | 会话废纸篓通过普通文件系统 `rename` 与失败后复制/删除实现（`session_manager/trash.rs`）；恢复命令按平台生成，`src/components/sessions/utils.ts:367` 使用 `isWindows()` 分支；后端非 Windows 启动路径存在（`commands/session_manager.rs:458-475+`）。但 `SessionManagerPage.tsx:556-569` 在 Linux 返回 `terminalName = null`，导致“直接打开终端”降级为复制命令（`SessionManagerPage.tsx:594-608`）。 |
| 用量统计 / 会话项目维度 | 无明显平台专属分支，未验证 | 当前工作区新增的用量统计与按会话/项目统计代码未见 Windows/Linux 条件分支（`services/usage_stats.rs`、`database/dao/usage_rollup.rs`、用量前端组件）；依赖现有会话扫描器的路径解析。当前 `SCHEMA_VERSION = 35`（`database/mod.rs:72`），但没有 Linux 运行数据验证。 |
| 模型能力自动匹配 | 静态看跨平台 | `model_fetch.rs`、`services/provider/model_fetch.rs`、`model_capabilities.rs` 未检索到 `APPDATA`/`powershell`/`.exe` 等平台专属调用，主要是 HTTP 与 JSON 解析；配置目录写入依赖通用配置层。未在 Linux 实机验证。 |
| 完成通知 | 依赖跨平台通知插件，Linux 桌面环境未验证 | `cli_monitor.rs:232-235`、`:1018-1029` 使用 `tauri_plugin_notification`；仅少量 Windows 分支用于平台差异。Linux 需要可用的 D-Bus 通知服务，且桌面环境行为未测试。 |
| RTK / Billion-context | Billion-context 有 Linux 路径；RTK 自动安装仅 Windows | `billion_context.rs:199-215` 包含 Linux npm 全局目录与 `/usr/local/lib/node_modules` 等候选路径；但 `rtk.rs:352-359` 在非 Windows 直接返回 `"Automatic installation is currently supported on Windows only"`，与 Linux 规划文档“保留版本/路径检测、安装”不一致。RTK 的二进制检测本身支持 PATH 下的 `rtk`。 |
| 目录迁移 / Junction | 按设计不移植 | `program_locations.rs:11-12` 仅 Windows 支持自定义位置；`ManagedHomeSettings.tsx:76-88`、`PluginStorageSettings.tsx:29-33` 在非 Windows 直接隐藏入口；与 Linux 文档明确排除项一致。 |

### 5. 应用内更新现状

- `app_update.rs:249-267`：`platform_key()` 虽然返回 `"linux-x64"`，但 `select_installer_asset()` 只匹配 `asset.kind == "nsis"`。
- `app_update.rs:102-104`：`auto_install_supported()` 仅在 Windows 非便携版返回 true。
- `commands/settings.rs:857-861`：非 Windows 的 `install_and_restart` 直接返回“当前平台暂不支持应用内自动安装，请从 GitHub Release 下载安装包”。
- `scripts/build-windows.ps1:143-159`：fork 更新清单只写 `windows-x64` 的 `nsis`/`msi` 资产，没有 Linux 资产。
- `linux_rpm_update.rs:1-35` 虽保留上游 RPM 更新实现，但当前仅被 `app_update.rs:349-357` 的非 Windows `install_update` 调用；该函数引用了不存在的 `Update` 类型，且 fork 的自定义安装流程 `install_and_restart` 并未调用它，属于未接线状态。

## 未覆盖项

- 未执行任何构建、`cargo check`、`cargo clippy`、单测或 `pnpm` 测试；上述编译阻断是静态代码检查结论，需在 Ubuntu runner 或 Linux 环境实际验证。
- 未在真实 Linux、X11/Wayland、NVIDIA、AppImage/deb/rpm 环境中运行应用，未验证托盘、窗口拖拽、字体/缩放、GPU 渲染、桌面通知、xdg-open、文件权限与自动启动。
- 未逐条审查全部 `target_os = "linux"` 代码（约 199 处），未完整审计所有 Agent 配置路径、deep-link 注册、全局快捷键、备份目录与 XDG 行为。
- 未核查 GitHub Actions 实际运行结果与 fork 仓库是否启用/允许这些 workflow；仅依据 workflow 文件静态判断。
- 未对 YOLO、模型能力匹配、通知等模块做逐行完整验证，上述结论为代表性代码路径结论。
- 未验证继承的 `release.yml` 在当前 `createUpdaterArtifacts: false` 配置下执行 Linux 任务时的实际失败点；仅指出 `.sig` 缺失风险。

## 风险

1. **Linux/macOS 编译风险（高）**：`app_update.rs:349-357` 的非 Windows 分支缺少 `Update` 类型与 `tauri-plugin-updater` 依赖，可能导致 Linux CI/本地构建直接失败。
2. **Linux 发布链路不可用（高）**：fork 没有 Linux 构建/发布脚本；上游 workflow 被仓库门控，且可能与当前 updater 配置不兼容，无法据现有流程产出或发布 Linux 包。
3. **fork 核心功能在 Linux 上降级或失败（中高）**：
   - 协作代理可能因找不到 Pi CLI 无法派发 Worker；
   - Pi 扩展更新复用同一 Pi CLI 查找逻辑，可能报“未找到 Pi CLI”；
   - 会话/协作页一键启动终端被前端禁用；
   - RTK 自动安装明确不支持 Linux。
4. **继承上游 Linux 兼容风险（中）**：Wayland + NVIDIA、WebKitGTK/Mesa 新旧版本、AppIndicator 托盘、桌面通知在不同发行版上存在已知问题；Linux 文档本身将其列为待实机验证事项。
5. **误导性文档/发布认知风险（中）**：README 中上游 CC Switch 的 Linux 下载段与 AIswitch+ 的 Windows-only 定位容易混淆，需要继续明确区分。

## 下一步建议

1. **先解决编译阻断**：确认 `app_update.rs` 中非 Windows `install_update` 应删除、加 `#[cfg]` 排除，还是恢复 `tauri-plugin-updater` 依赖；在 Ubuntu 22.04 执行 `cargo check --all-targets`、`cargo clippy` 与测试，确保 Linux 至少达到可编译状态。
2. **明确 Linux 发布策略**：若近期不发布 Linux，保持文档“规划”状态并修正任何容易被理解为已支持的文案；若计划发布，新增独立 Linux 构建脚本/文档，明确 AppImage 自更新、deb/rpm 交给系统包管理器或提示下载的策略，同时处理 `latest.json` 平台/kind 字段与发布 workflow 门控及 `.sig` 配置。
3. **修复 fork 功能 Linux 缺口**：
   - 统一扩展 Pi CLI 解析：补充 PATH、`~/.local/bin`、npm 全局前缀、`~/.pi/agent` 等候选，并让 Rust 与 `collab_worker.js` 保持一致；
   - 放开 `CollabAgentPage` / `SessionManagerPage` 对 Linux 的 `terminalName` 限制，复用已有 `TerminalSettings` Linux 终端列表与后端 Linux 终端启动能力；
   - 为 RTK 增加 Linux 安装路径或隐藏/禁用不支持的安装按钮并给出明确提示；
   - 验证协作 Worker 工具列表中 `powershell` 在 Linux 的行为，必要时按平台裁剪工具集。
4. **建立 Linux 验证矩阵**：至少覆盖 Ubuntu 22.04/24.04、Debian 12+、Fedora，X11 与 Wayland，AppImage/deb/rpm 三种包，测试会话扫描/恢复、废纸篓、用量统计、Pi 扩展更新、MCP 更新、协作代理、RTK/Billion-context、通知与托盘。
5. **同步更新文档与测试**：Linux 文档在实现并验证前继续保持“规划/未发布”标注；待补齐后再更新平台表、README 与发布说明，避免把上游 CC Switch 的 Linux 发行说明归到 AIswitch+。
