# AIswitch+ Linux 版特色清单与适配说明

本文件独立维护 Linux 版目标与适配说明，不再使用“Windows 功能迁移/移植清单”口径；本文件不维护固定版本号，实际版本以 `package.json`、Git 标签、Releases 和安装包为准。

> 平台总览：[特色清单索引](./AISWITCH_PLUS_FEATURES_ZH.md) · [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md) · [Linux 验证记录](./maintenance/linux-validation-zh.md)

## 平台定位与当前状态

- **独立平台**：Linux 按自身平台需求独立设计，不以移植 Windows 专属功能为目标；继承上游 CC Switch 已有的 Linux 基础设施与跨平台核心能力。
- **当前状态**：Linux 独立维护，**尚未发布任何正式 Linux 版本/Release**。已完成 **Debian 12 NAS 首轮编译、打包与 headless 启动冒烟验证（2026-12-31）**：`cargo check --all-targets --locked` 成功，相关 Rust 测试 85 passed，AppImage/deb/rpm 三包与 `latest-linux.json` 构建成功，release 二进制与 AppImage 在 Xvfb 下启动冒烟成功。**图形桌面 GUI 交互、托盘、D-Bus 通知、真实终端窗口、Wayland/X11/NVIDIA 与 Fedora 均未验证**；详见 [Linux 验证记录](./maintenance/linux-validation-zh.md)。
- **测试与目标环境**：
  - 当前测试环境：用户 NAS 上的 **Debian 12（bookworm）x86_64**（Docker `debian:12-slim` 构建，无桌面环境，有 Xvfb）；构建临时文件全部放在 NAS **M2-Temp** 可丢弃目录，未写入系统盘/Important 共享。
  - 后续正式目标环境：**Fedora**，在 Debian 验证基础上单独做适配与回归。
- **通用前提**：上游 Linux 支持面向 x86_64 / ARM64，要求 glibc 2.35+ 与 WebKitGTK 4.1（如 Debian 12+、Ubuntu 22.04+、较新的 Fedora；RHEL / Rocky / Alma 8–9 暂不支持，官方不提供 Flatpak）。AIswitch+ Linux 版目标沿用这些运行前提，具体发行版组合以实机验证结果为准。
- **Linux 协作代理**：按用户决定，Linux 协作代理暂不支持/暂不推进（Worker 工具白名单、POSIX 进程组取消、协作页终端不纳入本轮）；Windows 侧协作代理不受影响。Linux 下 `tests/collab/collabWorker.test.ts` 失败 4 项/超时，未修复。

## 本轮已完成与验证边界

- **仓库已具备**：Linux 构建脚本 `scripts/build-linux.sh`、Linux 更新清单生成脚本 `scripts/generate-linux-manifest.mjs`、手动构建 workflow `.github/workflows/linux-build.yml`（仅本地文件，未 push、未手动触发、未远程运行）；`src-tauri/tauri.linux.conf.json` 已对齐 Linux 品牌（`productName`/desktop `Name` 为 `AIswitch+`，保留 `identifier`、二进制名与数据目录）；新增 Linux 图标资源；`.gitattributes` 增加 `*.hbs text eol=lf` 并规范化桌面模板为 LF。
- **Debian 12 NAS 已验证**：前端 `pnpm install --frozen-lockfile`、`pnpm typecheck`、定向 vitest 6 个文件通过；Linux `cargo check --all-targets --locked` 成功（69 warnings，0 error）；相关 Rust 测试 85 passed / 0 failed；`bash scripts/build-linux.sh`（`LINUX_BUNDLES=appimage,deb,rpm`）三包全部成功；`latest-linux.json` 包含 `linux-x64` 的 `appimage`/`deb`/`rpm` 三种 `kind`；release 二进制与 AppImage 在 Xvfb 下启动并运行到 timeout（exit 124），日志显示 AIswitch+ started、数据库迁移到 v35、主窗口已显示。
- **L10/L11 最终验收与审查（Windows 本机，2026-12-31）**：L10 未发现 Linux 阻塞项（`git diff --check`、`pnpm typecheck`、定向 7 文件 172 项、全量前端 6382/6388 且 6 项既有无关失败、Rust fmt/check、相关 Rust 测试与脚本/YAML/JSON/图标/文档检查均完成或通过）；L11 审查无必须修复阻塞，两项建议（About `assetKind` 提示、Rust 侧 Pi CLI 非 JS/不可解析 wrapper 跳过）已修复并各自通过测试。详见 [Linux 验证记录](./maintenance/linux-validation-zh.md)。
- **未验证/未执行**：桌面 GUI 交互、AppIndicator 托盘、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 真实渲染与窗口行为、Fedora 安装运行；Linux 容器 `cargo clippy --all-targets` 与全量前端单测（Windows 本机 L10 已运行全量前端，见验证记录）；GitHub Actions 远程运行；Pi 扩展实际更新；RTK/Billion-context 实际 Linux 文件检测与插件接入；MCP/会话/用量/供应商等桌面页面交互。
- **发布状态**：尚未发布 Linux 正式 Release/builds-latest；三包与 `latest-linux.json` 仅在 NAS M2-Temp 可丢弃目录 `artifacts-linux/`，未上传 GitHub Release；Linux 产物版本以 `package.json` 与实际产物为准。
- **工作区**：Windows 侧既有未提交改动（版本、用量统计等）仍保留在工作区，未被本轮 Linux 改动覆盖或回退。

## 共享核心能力（Linux 目标支持，需验证）

状态说明：**继承上游**＝沿用官方 CC Switch 能力；**编译/单测通过**＝在 Linux 容器编译或相关测试通过，但不等于桌面 GUI 已验证；**待桌面验证**＝尚需图形桌面环境验证；**暂不做**＝按用户决定 Linux 暂不支持。

| 能力 | Linux 目标范围 | Linux 当前状态 |
| --- | --- | --- |
| 会话历史与废纸篓 | 文件会话移入产品废纸篓与恢复前校验；OpenCode V1/V2 通过官方命令删除；Codex 历史 ZIP 导入导出与可见性修复 | 继承上游；Linux `cargo check` 与相关测试编译通过；桌面 GUI 与真实文件操作待验证 |
| 会话本地重命名与子会话隐藏 | 本地数据库标题覆盖（不改原始会话文件）、可搜索/可恢复原题；隐藏子代理、子会话与协作 Worker 会话 | 继承上游；编译通过；桌面 GUI 交互待验证 |
| 用量统计（按项目/会话） | 按项目与会话的用量汇总、未定价展示与快速定价、请求日志思考强度 | 继承上游；编译与 headless 启动（数据库迁移到 v35）通过；桌面交互与真实用量数据待验证 |
| MCP 管理与 npm MCP 更新 | MCP 基础管理；npm 安装 MCP 的批量版本检测与显式更新，非 npm 不显示更新入口 | 继承上游；编译通过；实际 Linux PATH/npm 全局前缀与更新流程待验证 |
| 供应商与模型配置 | Claude / Codex / OpenCode / Pi 等供应商、预设、模型与协议配置读写 | 继承上游；编译通过；XDG/配置目录与桌面交互待验证 |
| 模型能力自动匹配 | 自动补齐上下文窗口、最大输出、推理/识图能力与思考档位；OpenCode 嵌套 reasoning effort 解析与 V2 `setCacheKey` 清理 | 继承上游；编译通过；桌面交互待验证 |
| Pi 扩展管理 | 设置 → Pi 扩展读取 `settings.json` packages，单包显式更新、更新前备份与失败恢复 | Rust 侧 Pi CLI Linux 查找已补齐（`collab.rs`/`pi_packages.rs`/`misc.rs`：PATH、`~/.local/bin`、npm 全局前缀、符号链接/wrapper/JS 入口、自定义 node 前缀解析；仅返回可由 `node` 执行的 JS 入口，跳过非 JS/不可解析 wrapper，显式 `AISWITCH_PI_CLI` 无法解析时继续查找真实安装），Rust 单测通过（`collab` 25、`pi_packages` 10）；Linux 协作代理暂不做，`collab_worker.js`/协作 JS 查找未纳入本轮；实际 Linux Pi 扩展更新未实测 |
| 协作代理 | 固定 Pi Worker、角色库、固定会话、single/queue 队列、模型/思考档位、异步派发与唤醒 | **暂不做/暂不支持（Linux，用户决定）**；Worker 工具白名单、POSIX 进程组取消、协作页终端不纳入本轮；`tests/collab/collabWorker.test.ts` Linux 失败 4 项未修复；Windows 侧不变 |
| 完成/错误通知 | Codex、Claude Code、OpenCode、Pi、Oh My Pi、Antigravity CLI 的完成/错误通知、测试通知、增量扫描与去重 | 继承上游；编译通过；D-Bus/桌面通知待验证 |
| YOLO | Claude Code / Codex 开关、状态检查、修改前备份与最近备份保留 | 继承上游；编译通过；备份目录/桌面交互待验证 |
| 统一供应商复用与配置复制 | 多应用共享 API 地址与 Key、独立模型/协议；复制供应商带入名称/图标/颜色，默认不勾选当前应用 | 继承上游；编译通过；桌面交互待验证 |
| 工具安装/更新日志与程序检测 | 工具日志；Oh My Pi 等 CLI 的 PATH/用户目录/受管目录检测 | 继承上游；编译通过；Linux 路径检测部分待实测 |
| RTK 与 Billion-context | 设置页、版本/路径检测、各 Agent 插件接入；Linux 手动安装指引 | Linux 检测补充用户目录（PATH、`~/.local/bin`、`~/.cargo/bin`、`/usr/local/bin`、`/usr/bin`、`~/.npm-global/bin` 等），不走 winget/cmd；`autoInstallSupported`/`manualInstallHint` 与设置页手动指引/禁用自动安装已完成，相关单测/前端测试通过；实际 Linux 文件检测与插件接入未实测 |
| 双更新通道与 Linux 更新策略 | AIswitch+ 自身更新只读本仓库 Release；上游 CC Switch 跟进仅提醒人工合并；Linux 按 AppImage/deb/rpm 给出手动提示 | 后端已完成（不选 NSIS、AppImage/deb/rpm 手动提示、`autoInstallSupported`/`installMode`/`packageKind`/`assetKind` 等字段、`settings.rs` 平台提示），单测与 Linux `cargo check` 通过；About 页优先按 `assetKind` 显示提示（`assetKind=null` 时即使 `packageKind` 为 appimage/deb/rpm 也提示无 Linux 资产；两者不一致按 `assetKind`），相关前端测试通过；真实桌面交互与远端更新未验证（尚未发布 Linux 资产） |
| 官方继承能力 | 侧栏/新版界面、账号中心、Stack 聚合（选哪家发哪家，不自动故障转移）、MCP 基础面板、Skills、Prompts、备份、WebDAV/S3、结构化会话阅读器等 | 继承上游；Linux 编译与 headless 启动冒烟通过；桌面 GUI 交互待验证 |

## Linux 专属设计（实现/验证状态）

| 专项 | 设计要点 | 当前状态 |
| --- | --- | --- |
| 打包与发布 | AppImage、deb、rpm 打包；独立 Linux 构建脚本/清单生成/手动 workflow；资产命名、`latest.json` Linux 字段与签名策略 | 已具备构建产物（未发布）：`scripts/build-linux.sh`、`scripts/generate-linux-manifest.mjs`、`.github/workflows/linux-build.yml`（手动 `workflow_dispatch`，只构建不发布、不强制 `.sig`，仅本地文件未 push/未触发）；Debian 12 NAS 上 AppImage/deb/rpm 三包与 `latest-linux.json` 成功，产物仅在 M2-Temp 可丢弃目录；未发布 Release/builds-latest；workflow 远程运行待验证 |
| 品牌与安装包资源 | Linux 产品名/desktop 名称、图标、desktop 模板 LF、二进制/标识/数据目录约定 | 已完成：`tauri.linux.conf.json` `productName` 与 desktop `Name` 对齐 `AIswitch+`，保留 `com.aiswitch.desktop`、二进制 `cc-switch`、数据目录 `~/.cc-switch`；新增 256/512 图标；`.gitattributes` 增加 `*.hbs text eol=lf` 并规范化模板（修复 `Icon=cc-switch\r` 导致 AppImage 失败）；Flatpak 下上游 CC Switch 品牌资源未对齐，不在本轮范围 |
| XDG 路径与权限 | 配置/数据/缓存使用 `XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`XDG_CACHE_HOME` 及默认 `~/.config`、`~/.local/share`、`~/.cache`；配置文件权限与系统调用按 Linux 行为校验 | 继承上游；编译与 headless 启动通过；XDG 定制路径/权限与桌面行为待验证 |
| XDG autostart | 自启动写入 `~/.config/autostart/*.desktop`，支持启用/禁用与清理 | 继承上游代码路径，待桌面验证 |
| AppIndicator 托盘 | StatusNotifier/AppIndicator 托盘与原生菜单（含“打开托盘面板”入口）；GNOME 需 AppIndicator 扩展等桌面环境差异 | 继承上游代码路径，待桌面验证 |
| D-Bus 通知 | 通过桌面通知服务发送完成/错误/测试通知，并验证去重与点击行为 | 依赖上游通知实现，待图形桌面/D-Bus 验证 |
| xdg-open 系统打开 | 使用宿主 `xdg-open` 打开链接/目录，AppImage 环境下清理相关环境变量 | 继承上游代码路径，待桌面验证 |
| Wayland/X11 渲染与窗口 | WebKitGTK 4.1 渲染、DMABUF/compositing、NVIDIA 兼容策略、软件渲染回退、窗口几何/焦点/点击与拖拽区域处理 | 仅 Xvfb headless 启动冒烟通过（主窗口显示，exit 124）；真实 X11/Wayland/NVIDIA/WebKitGTK 交互与渲染待验证 |
| Linux 终端列表与一键启动 | `gnome-terminal`、`konsole`、`xfce4-terminal`、`alacritty`、`kitty`、`ghostty`、`ptyxis`、`kgx`、`terminator`、`wezterm`、`foot` 等；会话页一键启动并进入项目目录执行恢复命令 | 会话页代码完成：前端 `SessionManagerPage.tsx`/`TerminalSettings.tsx` 放开 Linux 并修正 i18n 映射；后端 `session_manager/terminal/mod.rs`/`terminal_launch.rs` 接入已有 Linux 终端候选；单测/typecheck 通过；真实桌面终端窗口未验证；协作页/Worker 终端暂不做（Linux 协作代理暂不支持） |
| POSIX 进程组与信号终止 | 取消运行中 Worker/任务时以进程组终止并安全回退 | **暂不做/暂不支持**（Linux 协作代理不推进，L3 跳过）；上游 POSIX 基础代码未验证 |
| Shell 工具白名单 | 协作 Worker/只读角色工具按 Linux 使用 POSIX shell，去掉/条件化 `powershell` | **暂不做/暂不支持**（Linux 协作代理不推进） |
| Linux CLI 查找 | 解析 Pi、Codex、Claude、OpenCode 等 CLI：PATH、`~/.local/bin`、npm 全局前缀与显式变量覆盖 | Rust 侧 Pi CLI Linux 查找已实现（`collab.rs`/`pi_packages.rs`/`misc.rs`，含符号链接/wrapper/JS 入口与自定义 node 前缀解析，跳过非 JS/不可解析 wrapper）；Rust 单测通过（`collab` 25、`pi_packages` 10）；Codex/Claude/OpenCode 沿用上游/已有发现能力，编译通过；Linux 协作代理暂不做，`collab_worker.js`/协作 JS 查找未纳入本轮，不声称 Rust 与 JS 查找一致；实际 Linux Pi 扩展更新/查找未实测 |
| Linux 更新策略 | AppImage 提示下载/打开 Releases；deb/rpm 交系统包管理器或打开 Releases；不选 Windows NSIS；无 Linux 资产时明确提示 | 后端代码完成并通过单测/Linux `cargo check`；设置页 About 优先按 `assetKind` 提示（`assetKind=null` 即使 `packageKind` 存在也显示无 Linux 资产提示；不一致按 `assetKind`），前端测试通过（含 19 项相关修复验证）；真实桌面交互与远端更新未验证；尚未发布 Linux 资产，无 `.sig` 强制要求 |
| 文件系统废纸篓/恢复 | 以普通文件系统移动实现产品废纸篓，覆盖跨文件系统回退、权限与恢复校验 | 继承上游；编译通过；真实操作待桌面验证 |

## 不迁移、不做的 Windows 专属项

以下内容明确不属于 Linux 目标，后续不要在 Linux 上重复实现：

- **安装位置与程序迁移**：首次安装程序位置选择、程序整体迁移、升级后位置保持、程序自定义安装位置。deb/rpm 由系统包管理器决定位置，AppImage 由用户放置；数据放其他磁盘可用挂载解决。
- **CLI 数据目录迁移**：含 Hermes Local/Roaming、ManagedHome 等整体迁移。普通用户不需要；高级用户使用挂载、`XDG_CONFIG_HOME` / `XDG_DATA_HOME`、bind mount 或符号链接。
- **Junction 与插件目录迁移**：Linux 使用默认配置目录或普通符号链接，不提供 Junction 式迁移。
- **Windows 安装器与安装身份**：NSIS/MSI、`com.aiswitch.desktop` 安装身份、Windows 安装版应用内安装并重启流程、`build-windows.ps1` / `publish-github-release.ps1` 等 PowerShell 构建安装发布脚本，以及只写 `windows-x64` 的更新清单。
- **Windows 自启动与桌面集成**：Windows 注册表自启动、Windows 托盘/任务栏适配、Windows 窗口背景色修复。
- **Windows 终端与进程管理**：`cmd` / `powershell` / `wt` 终端启动、PowerShell UTF-16 `-EncodedCommand` 写法、`taskkill /PID <pid> /T /F` 进程树终止、`CREATE_NO_WINDOW` 隐藏控制台。
- **Windows 路径与 CLI 解析**：`APPDATA`、盘符路径、`.exe` / `.cmd` 解析、`where.exe`、Windows `winget` / `cmd` 调用与 PowerShell 白名单写法。
- **Windows Codex npm 专属修复**：Windows npm 平台包、`EPERM`、`--engine-strict --include=optional` 与破损全局安装修复计划等 Windows 专属问题；Linux 仅保留通用 npm 安装/检测能力并另行验证。
- **Magpie / Codex 回环网关修复**：与 Windows 本地回环网关残留相关的 Codex 修复逻辑不迁移。
- **Windows 安全与安装权限**：Defender、UAC、Windows 安装包签名及相关提示不迁移；Linux 按自身包管理与权限策略处理。
- **Windows 专属自动安装方式**：RTK 的 winget 自动安装、Billion-context 的 Windows 候选路径与 `cmd` npm 调用不迁移；Linux 使用自身检测与手动指引。
- **Windows 沙箱**：Windows 专属沙箱/提权配置适配不迁移，Linux 按自身权限模型验证。

## 已知缺口、风险与验证结果

### 已修复 / 已缓解

1. **非 Windows 编译阻断已修复**：`src-tauri/src/app_update.rs` 已删除非 Windows 分支无效的 `Update` 死代码，`linux_rpm_update` 已做门控注释；Debian 12 Linux 容器实际执行 `cargo check --all-targets --locked` **成功**（0 error，69 warnings）。
2. **Linux 构建与更新清单链路已建立**：新增 `scripts/build-linux.sh`、`scripts/generate-linux-manifest.mjs`、`.github/workflows/linux-build.yml`；Debian 12 NAS 上 `LINUX_BUNDLES=appimage,deb,rpm` 三包全部成功，`latest-linux.json` 三种 `kind`（`platform: linux-x64`）生成成功；Windows 构建/发布脚本与上游 `release.yml`/`ci.yml` 未改。尚未发布、workflow 尚未远程运行。
3. **Pi CLI Linux 查找缺口已补（Rust 侧）**：`collab.rs`/`pi_packages.rs`/`misc.rs` 支持 PATH、`~/.local/bin`、npm 全局前缀、符号链接/wrapper/JS 入口与自定义 node 前缀解析；仅返回可由 `node` 执行的 JS 入口，非 JS/无法解析 wrapper 会跳过继续扫描，显式 `AISWITCH_PI_CLI` 无法解析时也继续查找真实安装；`collab` 25 tests、`pi_packages` 10 tests 通过；`collab_worker.js` 未改，Linux 协作代理暂不做；实际 Linux Pi 扩展更新未实测。
4. **会话页 Linux 一键终端已接通**：前端会话页/终端设置放开 Linux 并修正 i18n 映射，后端接入已有 Linux 终端候选；单测/typecheck 通过；真实桌面终端窗口未验证；协作页/Worker 终端按用户决定暂不做。
5. **RTK / Billion-context Linux 检测与手动指引已完成**：补充用户目录检测，增加 `autoInstallSupported`/`manualInstallHint`，设置页隐藏自动安装并展示手动指引，不走 winget/cmd；后端/前端相关测试通过；实际 Linux 文件检测与插件接入未实测。
6. **Linux 更新策略代码完成**：不选 NSIS，区分 AppImage/deb/rpm 手动提示，更新信息返回平台/包形态/安装模式等字段，`settings.rs` 与 About 页显示对应提示；About 优先按 `assetKind` 判断（`assetKind=null` 即使 `packageKind` 为 appimage/deb/rpm 也提示无 Linux 资产；不一致按 `assetKind`），相关 2 文件 19 项前端测试通过；单测/Linux `cargo check` 通过；真实桌面交互与远端更新未验证（Linux 尚未发布）。
7. **AppImage 构建与 CRLF 防护已完成**：补充 Linux 图标与品牌配置；`.gitattributes` 增加 `*.hbs text eol=lf` 并规范化桌面模板为 LF，解决 `Icon=cc-switch\r` 匹配失败；三包构建成功；Flatpak 品牌未对齐不在本轮范围。

### 剩余风险与缺口

1. **桌面 GUI 与集成未验证**：托盘/AppIndicator、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 渲染与窗口交互、核心页面交互均待图形桌面验证；Xvfb headless 启动成功不能替代桌面 GUI 验证。
2. **Fedora 未验证**：rpm 仅在 Debian 12 上构建成功，尚未在 Fedora 安装运行或验证 dnf 升级/SELinux/默认 Wayland/AppIndicator 扩展/终端差异。
3. **发布与 CI 未落地**：`.github/workflows/linux-build.yml` 仅本地文件，未 push、未手动触发、未远程运行；尚未发布 Linux 正式 Release/builds-latest；`latest-linux.json` 与三包仅在 NAS M2-Temp 可丢弃目录；签名/`createUpdaterArtifacts` 与自动更新策略仍未落地，当前仅手动提示。
4. **Linux 协作代理暂不支持**：按用户决定不推进；Worker 工具白名单/POSIX 进程组终止/协作页终端未纳入；`tests/collab/collabWorker.test.ts` 在 Linux 失败 4 项/超时未修复；Windows 侧协作代理不受影响。
5. **未执行/未实测项**：Linux 容器 `cargo clippy --all-targets` 未跑；Linux 容器全量前端单测未跑（Windows 本机 L10 已运行，6382/6388 且 6 项既有无关失败）；Pi 扩展实际更新、RTK/Billion-context 实际 Linux 文件检测/插件接入、MCP 实际 Linux 更新、会话/用量/供应商/模型等桌面页面与真实数据未实测。
6. **品牌/发行版差异**：Flatpak 下上游 CC Switch 品牌资源未对齐（不在本轮范围）；不同桌面环境与发行版的托盘/通知/终端差异待后续验证。
7. **文档与渠道区分**：README 中 Linux 下载说明属于上游 CC Switch，不代表 AIswitch+ 已发布 Linux 版。

### Debian NAS 首轮验证结果摘要（2026-12-31）

详细命令、环境、产物哈希与限制见 [Linux 验证记录](./maintenance/linux-validation-zh.md)。

| 项目 | 结果 |
| --- | --- |
| 环境与存储 | Debian 12（bookworm）x86_64，glibc 2.36，内核 6.12.95；Docker `debian:12-slim` 构建；无 `DISPLAY`/`WAYLAND_DISPLAY`，有 Xvfb；所有工作/缓存/target/产物位于 NAS M2-Temp 可丢弃目录，根分区净增约 9MB / -1.8MB；未发布 |
| 前端 | `pnpm install --frozen-lockfile`、`pnpm typecheck` 成功；定向 vitest 6 文件通过（Linux 容器，不含 `collabWorker`）；`tests/collab/collabWorker.test.ts` Linux 失败 4 项/超时（协作代理暂不做，未修复）；Linux 容器全量 `pnpm test:unit` 未跑（Windows 本机 L10 已运行，见下） |
| Rust Linux | `cargo check --all-targets --locked --manifest-path src-tauri/Cargo.toml` 成功（约 4m08s，69 warnings，0 error）；相关测试 85 passed / 0 failed（app_update 14、collab 24、pi_packages 10、rtk 7、billion 12、session_manager::terminal 12、terminal_launch::tests::linux_terminal 3、terminal_launch::tests::session_resume 3）；`cargo clippy --all-targets` 未跑 |
| 打包 | `bash scripts/build-linux.sh`（`LINUX_BUNDLES=appimage,deb,rpm`）三包全部成功：AppImage 122,132,984 字节、deb 26,949,064 字节、rpm 26,954,029 字节；`latest-linux.json` 三 kind（appimage/deb/rpm，`platform: linux-x64`）；产物仅在 NAS M2-Temp `artifacts-linux/` 可丢弃，未发布 |
| Headless 冒烟 | Xvfb 下 release 二进制与 AppImage（`APPIMAGE_EXTRACT_AND_RUN=1`）均成功启动并持续运行到 timeout（exit 124）；日志显示 AIswitch+ started、数据库迁移到 v35、主窗口已显示；仅有非阻塞 AT-SPI 警告 |
| 桌面 GUI / 桌面集成 | 未验证：托盘/AppIndicator、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA 渲染与窗口交互、核心页面交互 |
| Fedora | 未验证；后续适配重点 |

### L10/L11 最终验收与审查摘要（Windows 本机，2026-12-31）

详细结果见 [Linux 验证记录](./maintenance/linux-validation-zh.md) “L10/L11 最终验收与审查（Windows 本机）”。

| 项目 | 结果摘要 |
| --- | --- |
| L10 最终验收 | `q-myai1mdr-89757845`（done）：`git diff --check` 0；版本四文件保持一致（不写具体版本号）；Windows 构建/发布脚本与 `release.yml`/`ci.yml` 未改；既有 Windows 未提交改动保留；未发现密钥；`.gitattributes` 的 `*.sh`/`*.hbs` LF 生效；`tauri.linux.conf.json` 工作副本 CRLF 仅 Git 提示、JSON 正常 |
| Windows 前端 | `pnpm typecheck` 通过；定向 7 个 vitest 文件 172 项全部通过（与 Linux 容器定向 6 文件为不同环境，不能互相替代）；全量 `pnpm test:unit` 实际运行 6388 项：6382 passed / 6 failed，6 项均为既有且与 Linux 无关的失败（`tests/lib/upstreamUpdate.test.ts`、`tests/components/shell/SidebarToday.test.tsx`、`tests/config/ciWorkflow.test.ts`、`tests/config/localeParity.test.ts`、`tests/lib/registeredCommands.test.ts`） |
| Windows Rust | `cargo fmt --check` 通过；`cargo check --locked --lib` 通过（63 warnings，0 error）；相关测试：`app_update` 14、`collab` 24、`pi_packages` 10、`rtk` 7、`billion` 12、`session_manager::terminal` 12、`terminal_launch::tests::linux_terminal` 3、`terminal_launch::tests::session_resume` 4（Windows 比 Linux 多 1 个 PowerShell 编码用例）；`commands::terminal_launch` 全模块 39 passed / 1 failed（既有无关 Copilot 测试） |
| 脚本/配置/文档 | `bash -n scripts/build-linux.sh` 通过、`--help` 退出码 0；`node --check` 与 `--self-test` 通过；`linux-build.yml` YAML 解析通过（仅 `workflow_dispatch`、`contents: read`，只构建上传 artifact，不发布/不签名/不要求 `.sig`）；JSON 解析通过；`productName`/desktop `Name` 为 `AIswitch+`、`identifier` 保留 `com.aiswitch.desktop`、二进制 `cc-switch` 保留；256/512 PNG 有效；文档链接与口径检查通过；新增 Linux 文档无硬编码当前版本号 |
| L11 审查 | `q-myaiczvz-e6f6fa89`（done）：无必须今晚修复的阻塞；两项中低风险建议已修复：① `q-myaij2ic-0bd1eeed`（前端，done）About 更新提示优先按 `assetKind`，`assetKind=null` 即使 `packageKind` 存在也显示 `linuxNoAssetHint`，不一致按 `assetKind`，过时注释已修正，相关 2 文件 19 项测试通过；② `q-myaik6ex-1628d815`（后端，done）`find_pi_cli_on_path` 仅返回可由 `node` 执行的 JS 入口，跳过非 JS/不可解析 wrapper，显式 `AISWITCH_PI_CLI` 无法解析时继续查找真实安装，`collab` 25 tests、`pi_packages` 10 tests 通过，`collab_worker.js` 未改；两项仅在 Windows 本机各自任务验证，未在 Linux 容器重跑修复后测试 |
| 结论与遗留 | 未发现 Linux 阻塞项；Linux 桌面 GUI/托盘/AppIndicator/D-Bus 通知/真实终端/XDG autostart/`xdg-open`/Wayland/X11/NVIDIA/WebKitGTK 渲染/Fedora 仍未验证；Linux 实际 Pi 扩展更新/RTK-Billion 检测未实测；Linux 容器 clippy/全量前端单测未跑；Linux 协作代理暂不做；`linux_rpm_update` 未接线；`linux-build.yml` 未 push/未远程运行；未发布 Release；签名/更新策略待用户确认；RTK/Billion `manualInstallHint` 中文 fallback、macOS 安装按钮隐藏、Windows 便携版 About 提示冗余等低风险项保留 |

### 后续 Fedora 适配清单

- rpm 打包、安装与 dnf 系统包升级路径；在 Fedora 上验证 Debian 构建的 rpm 与本地重新构建结果；RPM 应用内更新策略（`linux_rpm_update`）是否保留及如何接线。
- WebKitGTK 4.1 运行时、glibc 版本、SELinux 与文件权限行为。
- 默认 Wayland 会话（含 NVIDIA 环境）、AppIndicator 扩展、`ptyxis` / `kgx` / `gnome-terminal` 等终端启动与真实终端窗口验证。
- D-Bus 通知、XDG 路径/autostart/`xdg-open`、核心页面 GUI 交互、会话/用量/MCP/Pi 扩展/供应商等共享核心的桌面实机验证。
- Linux 更新提示/发布链路与签名策略；GitHub Actions 手动 workflow 的远程运行验证（需用户授权/推送）。
- 在 Debian 验证结果基础上记录 Fedora 差异与回归结论，再更新平台状态与发布说明；不写死版本号。

## 相关文档

- [特色功能清单索引](./AISWITCH_PLUS_FEATURES_ZH.md)
- [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)
- [Linux 验证记录（Debian 12 NAS 首轮）](./maintenance/linux-validation-zh.md)
- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [用户手册](./user-manual/README.md)
- [Linux 今晚 Goal 模式推进计划](./plans/linux-ai-switch-goal-plan-zh.md)
