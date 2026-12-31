# AIswitch+ 官方新版底座重建

## 基线与维护方向

- 官方仓库：<https://github.com/farion1231/cc-switch>
- 更新日期：2026-12-30。
- 当前底座：官方 `v4.0.65` 主线（上游 `c4c6674d5`，含 `v4.0.65` 发布提交 `77f5b1a18`/`ce808d425` 与发布后 1 个提交；自 `v4.0.64` 基线 `0a3490bcb` 起共 27 个提交）；此前底座为 `v4.0.64`（`0a3490bcb`，自 `v4.0.61` 基线 `22b5befb9` 起共 113 个提交）、此前底座依次为 `v4.0.61`（`22b5befb9`，自 `v4.0.58` `0b7e5cba5` 起 84 个提交）、`v4.0.58`（`0b7e5cba5`）、`v4.0.53`（`8f0a0e4d0`）、`v4.0.52`、`v4.0.47`、`v4.0.43`、`v4.0.40`、`v4.0.26`、`v4.0.24`，更早为 `4.0.21`。
- 开发分支：`main`。
- 平台范围：当前实际构建与发布为 Windows 版；Linux 独立维护，尚未发布正式版本，已完成 Debian 12 NAS 首轮编译/打包/headless 启动验证（桌面 GUI 仍待验证，后续适配 Fedora），详见 [Linux 特色清单与适配说明](../AISWITCH_PLUS_FEATURES_LINUX_ZH.md) 与 [Linux 验证记录](./linux-validation-zh.md)。
- 旧实现参考：AIswitch+ `4aa13c6d8cb89f78ca818617090c1d63208f3955`。
- 旧工作目录中的会话恢复规划、WSL CI 等未整体移植；旧分支与源码备份作历史参考，不依赖旧目录继续存在。

新版直接继承官方新版界面、侧栏、导航、账号流程、Stack、会话阅读器和协议实现。旧维护清单里的“保留经典界面”“保留顶部应用切换”“保留旧账号中心布局”等约束，在这条新开发线上由本决策取代。新版不合并旧分支的整个 App、设置页、供应商服务或数据库结构。

## 2026-12-29 跟进 4.0.65

合并官方 `v4.0.65`（`77f5b1a18` 版本提交、`ce808d425` 发布说明）及 `upstream/main` 发布后 1 个提交 `c4c6674d5`，自 `4.0.64` 基线 `0a3490bcb` 起共 27 个上游提交。重点包括 Grok Build Desktop（账号、MCP/插件同步与用量）、用量统计导出 Excel/CSV 与未定价请求快速定价、隐私过滤自定义规则、配额卡一卡多额度行展示、Claude Code 中途系统消息兼容与代理跟随系统代理、Step Code 官方脚本安装识别、Antigravity 直接思考档位与上游流式开关等。

合并阶段 fork 自身版本保持 `4.0.65+3`（显示/tag `4.0.65.3` / `v4.0.65.3`），其数值高于上游 `4.0.65`，且此前 fork 已发布 `4.0.65.3`，合并上游同号基线无需回退或重复加号；随后本轮发布前版本升至 `4.0.65+4`（显示/tag `4.0.65.4` / `v4.0.65.4`）。`src/lib/upstreamUpdate.ts` 上游基线常量更新为 `4.0.65`。上游 `v4.0.65` 的 `docs/release-notes/v4.0.65-*.md` 与 `src/whats-new/4.0.65.json` 原样保留；fork 自身 `4.0.65` 说明另存为 `docs/release-notes/v4.0.65-fork-zh.md`，`4.0.65.1`–`4.0.65.2` fork 发布资料保持原样；后续文档阶段已按当前 fork 行为补齐 `v4.0.65.3-zh.md` 与 `src/whats-new/4.0.65.3.json`（含上游 4.0.65 合并摘要与会话历史重命名等变更），上游 `v4.0.65` 同名资料仍未改动。

冲突处理：版本四文件保留 fork 名称/标识（合并时以 `4.0.65+3` 定版，当前版本为 `4.0.65+5`，显示 `4.0.65.5`）；语言包按三方结构化合并，接收上游新增键并统一 `AIswitch+` 品牌；`tray.rs` 接收上游 `problem_desktop_not_synced` 问题文案并保留 fork 品牌；`AppsPage.tsx` 合并上游检测失败重试按钮与安装触发元素传参，保留 fork Windows 程序位置选择；上游对已移除的插件管理器 `services/plugin_manager/*` 与 `PluginsPage` 的改动继续按 fork 决定保持删除；协作代理（桥接器/Skill 1.13.0、角色细分与确定性路由、主备思考档位、备用模型、版本比较防降级、队列/固定会话/角色、固定会话标题/主页打开主代理且 Worker 行打开自身会话、模型下拉搜索与表单对齐）、设置 → Pi 扩展管理（单包更新/备份恢复）、MCP 批量版本检测与更新、Windows Codex npm 可选依赖修复与修复计划、配置复制名称/图标与默认不选源应用、OpenCode `setCacheKey` 与模型嵌套 reasoning effort 解析修复、会话历史本地自定义标题/重命名及隐藏子代理/协作 Worker 子会话、双通道更新及上游基线显示均完整保留。会话历史重命名只写本地表 `session_title_overrides`（`SCHEMA_VERSION = 34`，按 `provider_id` + `session_id` 唯一，迁移自动建表），不修改原始会话文件。

4.0.65.4 轮次已生成 Windows 本地 NSIS 安装包 `AIswitch+_4.0.65.4_x64-setup.exe`（历史构建）；当前版本为 `4.0.65+5`（显示 `4.0.65.5`），新增用量统计按项目/会话细分（`SCHEMA_VERSION = 35`，新增 `session_usage_meta` 与 `usage_session_daily_rollups`，旧 v34 幂等迁移）、Pi/OpenCode 模型元数据按 `/models` 精确 ID 自动刷新、固定会话运行中/排队项目默认展开与无运行展开首组修复。上游基线保持 CC Switch `4.0.65`；4.0.65.4 发布说明见 `docs/release-notes/v4.0.65.4-zh.md`，当前 fork 发布说明见 `docs/release-notes/v4.0.65.5-zh.md`，whats-new 见 `src/whats-new/4.0.65.5.json`。

## 2026-12-28 跟进 4.0.64

合并官方 `v4.0.62` 至 `v4.0.64` 主线提交至 `0a3490bcb`（上游 `main` 最新），共 113 个上游提交。重点包括：可停用应用与单独关闭 MCP/Skills/路由等功能（首次启动教程可选管理范围）、新增 Step Code 支持、Codex 重启首条请求 401 与多工作区串号修复、中途调整推理强度生效、Windows 应用内更新后工具识别修复、用量统计导出 Excel/CSV、Skills 检查更新提速，以及多项 Codex/agy/账期/预设修复。同轮 fork 自身版本统一为 `4.0.64`（标准三段 SemVer，与上游版本号一致），旧 `+N`/四段版本仅保留比较兼容；`src/lib/upstreamUpdate.ts` 上游基线常量更新为 `4.0.64`。上游 `v4.0.62`–`v4.0.64` 的发布说明与 whats-new 文件原样保留，fork 发布说明另记于 `docs/release-notes/v4.0.64-fork-zh.md`。

冲突处理：版本四文件保留 fork 名称/标识并以 `4.0.64` 定版；`app_update.rs` 保留 fork 的 GitHub 清单更新流程并合入上游「清理临时目录旧安装包」逻辑；`lib.rs` 保留 fork 首次运行提示与工作区初始化，启动导入统一走上游 `run_startup_imports`；`commands/misc.rs` 保留 fork 托管程序目录/解析路径字段并接入上游安装扫描的 `error` 字段；`database/schema.rs` 的 v31→v32 迁移同时保留 Step Code 列与思考强度列；`session_manager/mod.rs` 保留 fork 的会话删除校验与废纸篓流程；`App.tsx` 继续不恢复独立插件市场页；语言包三方合并（fork 品牌与独有键保留、上游新增键合入）；`theme-provider`、协作代理队列/模式与 Magpie/Codex、Pi 过滤等 fork 修复完整保留。Windows 实机验收与安装包构建尚未进行。

## 2026-12-21 跟进 4.0.61

合并官方 `v4.0.59` 至 `v4.0.61` 主线提交至 `22b5befb9`，共 84 个上游提交。重点包括 DeepSeek 峰谷计价与长上下文计价标记、请求日志推理强度列、Codex 工具搜索与会话兼容修复、SOCKS5 远程 DNS、ChatGPT 后端请求压缩、Claude Opus 5.6 自适应思考、agy 多项修复、OpenCode Desktop 识别，以及 Linux RPM 应用内更新绕行（`install_update`）。同轮 fork 自身版本转入标准三段 SemVer：同步后为 `4.0.62`（高于上游 `4.0.61`），旧 `+N`/四段版本仅保留比较兼容；fork 的发布说明与更新摘要改名为 `v4.0.62-zh.md` / `4.0.62.json`，上游 `v4.0.59`–`v4.0.61` 的对应文件原样保留。

冲突处理：版本四文件取上游基底后统一为 fork `4.0.62`；`app_update.rs` 保留 fork 的 GitHub 清单更新流程并合入上游 `install_update`；设置页非 Windows 分支保留 fork 的“不支持自动安装”错误（fork 自动安装仍只支持 Windows）；`AboutSection` 保留 fork 双通道更新卡（上游的检查更新按钮修复已在 fork 卡片内）；模型预设采用上游 `gpt-6.2-sol` / `gpt-6.3-astra` 新钉值，上下文钉值继续为 272000；语言包三方合并（fork 品牌与独有键保留，上游新增键合入）。上游基线常量更新为 `4.0.61`。

## 2026-12-19 跟进 4.0.58

合并官方 `v4.0.54` 至 `v4.0.58` 主线提交至 `0b7e5cba5`，共 147 个上游提交。重点包括应用安装方式与多份安装管理、DeepSeek Harness 桌面版、OpenKodo / ModelGo 预设、modelinfo.dev 模型目录与定价源切换、Codex 与 Grok Build 的 Gemini Native 上游协议、Codex Fast 与长上下文计价标记，以及请求日志的逐请求思考强度显示（上游 `ae62da59a`）。

Plus 继续保留产品名 `AIswitch+`、`com.aiswitch.desktop`、本仓库发布与自更新通道，以及目录迁移、Codex 历史导入导出、会话废纸篓、YOLO、完成通知、插件目录迁移、RTK、Billion-context、协作代理、统一供应商、可移植恢复命令、模型能力自动匹配和 OpenCode v2 安装分流。插件管理器仍保持删除，只保留 Claude Code / Codex 插件目录 Junction 迁移。

**思考强度已转由官方实现**：此前 `4.0.53` 阶段自建的请求日志思考强度采集、数据库字段与界面展示已全部改用官方 4.0.58 版本，AIswitch+ 不再维护第二套统计逻辑。数据库当前为 `SCHEMA_VERSION = 35`：`v31 → v32` 仍幂等补齐 Step Code 列，`v32 → v33` 再幂等补齐旧 fork v32 库可能缺失的 `enabled_stepcode`（以及思考强度列），`v33 → v34` 幂等创建会话自定义标题覆盖表 `session_title_overrides`，`v34 → v35` 幂等创建会话/项目用量维度表 `session_usage_meta` 与 `usage_session_daily_rollups`，从而同时兼容旧 fork v32/v33/v34、官方 4.0.64 的 v32 与更早的 v31 数据库。OpenCode 历史 thinking variant 读取仅用于模型编辑器的图形化档位自动检测，不属于用量统计。

**Windows OpenCode 2 自动更新保留**：上游 4.0.58 将 Windows 上的 OpenCode 2.x 全部判为手动更新；AIswitch+ 仅对可验证的 npm / pnpm / Bun / Yarn / Vite+ 全局包安装开放自动更新，未知或独立安装仍保持手动。程序位置迁移同时识别 `@opencode/cli`（优先）与旧 `opencode-ai`，首次安装自定义目录使用 OpenCode 2 包，AIswitch+ 执行的升级结束后会重新迁移并保持 C 盘 npm 入口到 D 盘目录的 Junction。

## 2026-12-13 跟进 4.0.53

合并官方 `v4.0.53` 主线提交至 `8f0a0e4d0`，共 35 个上游提交。上游这一轮新增官方账号逐卡管理、按供应商覆盖上游流式模式、未纳管 MCP 发现与选择导入、Grok Build 官方 `config.toml` 编辑、会话章节视图、Claude 套餐名复用、Codex 0.177 供应商 ID/恢复行为兼容、Codex 自管 MCP 保留、Codex Fast 与长上下文计价、Scoop 工具升级和多处代理兼容修复。

Plus 继续保留 `AIswitch+`、`com.aiswitch.desktop` 和本仓库发布身份；目录选择与 Junction、Codex 历史导入导出、会话废纸篓、YOLO、完成通知、插件目录迁移、RTK、工具日志、统一供应商、可移植恢复命令、模型能力自动匹配、Pi MCP 自修复和 OpenCode v2 安装分流保持不变。完成通知同时从应用增强中的单一总开关升级为独立通知页，并按 Codex、Claude Code、OpenCode、Pi、Oh My Pi、Antigravity CLI 分别控制；官方新增功能直接采用，不再复制第二套实现。

冲突只涉及版本与产品身份以及四个语言包中的 Codex 统一历史说明；版本采用 `4.0.53`，品牌继续使用 AIswitch+，语言包采用上游新的供应商跟随语义并保留产品名。上游新增的 `node_repl`、`computer-use` MCP 保护与现有 Pi MCP 自修复并存，路径不会跨 Agent 混用。

## 2026-12-12 OpenCode 安装分流

AIswitch+ 的应用页安装按钮此前固定安装 1.x 的 `opencode-ai`，与已支持的 OpenCode 2.x 更新/识别逻辑不一致。现在新安装默认安装 `@opencode/cli@latest`，POSIX/WSL 官方安装入口使用 `https://opencode.ai/v2/install`，Windows 与复制的一键安装命令也指向 2.x；已安装 1.x 的更新仍沿 `opencode-ai`，不会因更新被强制切换发行线。

## 2026-12-12 RTK 仪表盘与隐藏控制台

RTK 设置页改为与新版设置界面一致的状态仪表盘，首屏直接显示安装状态和版本，并将已启用 Agent、处理命令数、估算节省和输出压缩率拆成四个指标卡；Agent 列表保留每个工具的接入状态、配置路径和独立开关。未安装、尚可接管和暂未适配状态均有明确样式。

Windows 下 RTK 是控制台程序。此前刷新、查看统计、探测版本、安装和逐 Agent 接入都可能短暂弹出命令行窗口。现在这些调用统一通过 `hidden_command` 设置 `CREATE_NO_WINDOW`，覆盖 PATH 探测、`gain`、`--version`、WinGet 安装、原生插件和 Agent 初始化/卸载；不在 RTK 模块之外做宽泛的全局进程封装。

## 2026-12-11 跟进 4.0.52

合并官方 `v4.0.48` 至 `v4.0.52` 以及主线提交至 `deb12b5c6`。这一轮加入 Qoder CLI、引导教程、Antigravity 应用内 Google 登录、全应用托盘入口、Codex 归档筛选、全部 19 个应用的配置目录设置、Antigravity Gemini 4 思考等级与网关深链接、Claude Desktop 请求覆盖、Codex 每模型工具模式、用量排序、WorkBuddy AI 和额度时间进度线。

合并按“采用上游基础、保留必要特色”处理：版本与产品名采用 `4.0.52`，继续使用 `AIswitch+`、`com.aiswitch.desktop` 和本仓库发布页；目录选择、历史工具、废纸篓、YOLO、完成通知、插件目录迁移、RTK、工具日志、统一供应商、会话恢复命令、模型能力自动匹配和 Pi MCP 自修复保留。上游 4.0.52 重新加入的插件管理器没有随合并恢复；应用仍调用各官方 CLI，并只保留 Claude Code/Codex 插件目录 Junction 迁移。

冲突处理覆盖版本与依赖锁、窗口状态、模型列表解析、8 个语言包、AppsPage、Codex/通用供应商表单、侧栏品牌和插件能力表。语言包采用结构化三路合并，接收上游新增键并把产品名统一为 AIswitch+。锁文件重新解析后包含通知插件，同时保留镜像源的 junction 依赖。

## 2026-12-09 Pi MCP 启动自修复

Pi 1.8.0 实际通过 `C:\Users\b1497\.pi\agent` Junction 读取 `D:\AI\PI\mcp.json`。本机数据库里 `AI_Memory`、`context7`、`rea` 的 Pi 勾选已开启，但该文件在 2026-12-04 被重写成空的 `mcpServers`，所以重启 Pi 也只会得到 0 个服务器。AIswitch+ 现在会在启动时按数据库开关对 Pi MCP 做一次幂等补投影；仅更新已勾选条目，保留 Pi 文件里的其他服务器和 `timeout`、`exposure` 等原生字段，失败只记警告、不阻断启动。

修复后 `pi mcp list --json` 实测为 3 个服务器全部 `connected`，错误数为 0。

## 2026-12-05 移除插件市场

AIswitch+ 的独立「插件」页、设置页插件市场面板、前端查询与安装/卸载/启停操作、Rust `plugin_manager` 和命令行插件市场命令均已删除。官方 Codex CLI 自带的文档、PDF、表格、演示文稿和模板插件目录保持不动；Claude 未安装插件，其旧市场目录缓存已清理。应用增强只保留 Claude Code / Codex `plugins` 目录迁移和 Junction 兼容入口。

## 2026-12-02 跟进 4.0.47

合并官方 `v4.0.44` 至 `v4.0.47` 以及发布后的主线提交至 `62c1fce7f`，共 160 个提交。上游这一轮加入 Claude Desktop、ZCode、Antigravity 账号与路由重构、Antigravity 聚合与故障转移、全局代理注入、Codex Fast/Lite、WebDAV/S3 加密、用量热力图详情、Antigravity 图片输入和 CodeBuddy IDE 用量。

本轮继续按“少修改、功能优先”处理：产品名、`com.aiswitch.desktop`、托盘产品名、发布页更新保护和上游版本提醒保留；官方新界面、账号中心和代理链路整体接收。语言包按三方语义合并，保留 Plus 文案并接收上游新增键；`AppsPage` 同时保留首次安装位置选择和上游 Antigravity Desktop 子行；Hermes 同时保留 Plus 的数据 Home 解析与上游测试规则。

上游源码里三个被组件引用但未在清单中声明的 Radix 包已经补齐：`@radix-ui/react-accordion`、`@radix-ui/react-scroll-area`、`@radix-ui/react-tabs`。合并基线及恢复 Plus 补丁后，`pnpm typecheck`、`pnpm build:renderer` 和 `cargo check --lib --locked` 均通过；会话与模型元数据 139 项前端定向测试、模型定价 15 项 Rust 测试、模型列表 37 项 Rust 测试全部通过。

## 2026-11-27 跟进 4.0.43

合并官方 `v4.0.41` 至 `v4.0.43`，以及发布后的主线提交至 `b4c35faac`。这一轮新增 CodeBuddy、Copilot CLI 同步到 VS Code、Copilot Auto、授权中心额度手动查询、托盘切换 Antigravity 账号、OpenCode 2 的应用页识别，以及 ZCode 供应商。Pi 托管安装的自更新锚定也来自上游。

冲突按少改动处理：产品名、`com.aiswitch.desktop`、发布页更新保护和上游版本提醒保留；版本提醒基线改为 `4.0.43`。目录迁移字段与上游新增的 Copilot VS Code 同步设置同时保留。工具搜索路径继续对迁移模块可见，并接上上游的终端启动定位。安装包尚未按这一轮重新构建。

## 2026-11-24 跟进 4.0.40

合并官方 `v4.0.27` 至 `v4.0.40` 以及主线后续提交 `3b8e5f3f`。这一轮引入统一插件管理器、Antigravity CLI 插件、隐私过滤、Grok 官方账号卡、缓存命中率统计、SQLite/WAL 与代理热路径优化、会话内容搜索和会话用量扫描优化，并继续完善 DeepSeek Harness、Kimi Code、Oh My Pi、Claude Code 和 Codex 的兼容性。

冲突处理以少维护为原则。2026-12-05 起，插件市场、插件安装、卸载、启停及多应用 `plugin_manager` 已整体移除；AIswitch+ 只保留 Claude Code/Codex 插件目录 Junction 迁移，插件仍由各自官方 CLI 管理。目录迁移、历史导入导出、废纸篓、YOLO、完成通知、RTK、工具生命周期日志和品牌身份继续作为独立模块保留。上游自动更新框架已合并，但由于本仓库尚未发布签名的 Tauri updater 清单，产品更新入口仍只打开 AIswitch+ 发布页，避免误装官方 CC Switch。

本轮前端 `pnpm typecheck` 与 Rust `cargo check --lib --locked` 通过。Cargo 锁文件按合并后的依赖重新解析，新增 `secret-service`、通知和 Windows 依赖；后续仍需运行完整前端/Rust 测试、Windows Release 打包和真实迁移/升级验收。

## 2026-11-07 Hermes 整体迁移

应用增强的 `CLI 数据目录迁移`新增 Hermes。默认目标为 `D:\AI\hermes`，并固定拆为 `home` 与 `desktop`：

- `%LOCALAPPDATA%\hermes` → `<目标>\home`：包含 `hermes-agent` 程序本体、`bin`、会话、`state.db`、配置、认证、Skills、插件、运行时和缓存。
- `%APPDATA%\Hermes` → `<目标>\desktop`：包含 Electron Desktop 的窗口、分区、本地存储和缓存状态。
- 两处原位置分别保留 Junction，Hermes CLI 与 Desktop 继续使用原路径；升级后的文件也会落在目标盘。
- 状态接口同时展示两个实际目录，未迁移时显示真实 C 盘来源，迁移后显示解析后的 D 盘目标。
- 迁移前检查 Hermes Desktop、CLI 和 gateway；检测到运行进程时返回错误并在复制前停止，避免 SQLite、gateway 状态或 Desktop 文件在被写时迁移。
- Hermes 安装内的 5 个 `node_modules` 内部 Junction 会在新根目录按相对目标重建；其他工具的嵌套 Junction 安全拒绝策略保持不变。
- `hermes_config_dir` 与迁移目标分开：前者只覆盖 AIswitch+ 读取 `config.yaml` 的目录，后者记录 Hermes 自己的实际 Home，避免因配置覆盖误迁数据。

本轮验证覆盖 Hermes Local + Roaming 首次迁移、内部 Junction 重建、再次迁移、实际目录状态、设置保存保留和运行进程检查；前端迁移确认流程 8 项、后端 `managed_home` 相关 15 项、TypeScript 类型检查及 Rust 非测试编译通过。真实约 5 GB 数据未在本轮自动搬迁，需从应用增强界面点击迁移后再做 `hermes --version`、`hermes dump`、`state.db` 和会话数据实机验收。

Windows x64 NSIS/MSI 已重新构建成功，产品与文件版本均为 `4.0.26`，未签名、未安装、未发布。NSIS SHA256 为 `676EC927EA966ED6CF7A30CD6C28807E76C7A742C5A2CED9D696ACD3149166BF`，MSI SHA256 为 `BB1979A38F058DEE1AADDE2A53B0890D927D8CE3F86650B4B4C4479785620EF7`。

2026-11-07 实机迁移验证：两处原路径均成为 Junction，分别为 `%LOCALAPPDATA%\hermes` → `D:\AI\Hermes\home`、`%APPDATA%\Hermes` → `D:\AI\Hermes\desktop`；5 个内部 Junction 全部改指向新根目录，`state.db`、`kanban.db`、`projects.db` 均为 `PRAGMA quick_check = ok`，`hermes dump` 正常，gateway 保持停止。首次启动时官方启动器因安装绝对路径变化判定依赖环境未提交并自动重建，完成后恢复正常；这是 Hermes 按安装路径哈希管理依赖的官方行为。

## 2026-11-06 跟进 4.0.26

合并官方 `v4.0.25`、`v4.0.26` 及其后续主线，共 67 个提交、252 个文件。上游新增账号套餐显示、MCP 连通性检查、Codex 官方额度保护、自动汇率、DeepSeek Harness 主目录设置、Kimi Code 会话删除和多项会话/代理性能修复。

合并时保留 AIswitch+ 品牌和应用标识、目录迁移及 Junction、Codex 历史导入导出、会话废纸篓、YOLO、完成通知、插件目录迁移、RTK、工具生命周期日志和 Windows OMP 更新路径修复。`omp_home_dir` 与上游新增的 `dsh_config_dir` 同时保留；会话删除继续进入产品废纸篓。版本提醒基线更新到 `4.0.26`。

## 特性如何接入

| AIswitch+ 能力                             | 新版位置与实现                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| 品牌、图标和 Windows 安装身份              | 官方壳层、关于页、托盘和 Tauri 元数据；保留 `com.aiswitch.desktop`                                             |
| 官方供应商目录和 MiniMax Code              | 完整沿用官方预设、推广信息和应用入口，撤回额外过滤策略                                                         |
| CLI 目录迁移、重复迁移和 Junction 校验     | 设置 → 应用增强 → CLI 数据目录迁移；独立 `commands/managed_home.rs`                                            |
| Codex Desktop 兼容迁移                     | 独立 `codex_home.rs`；根目录、凭据、SQLite 和临时状态留在本地，静态会话子目录按原安全规则处理                  |
| YOLO                                       | 设置 → 应用增强；沿用官方当前配置目录解析，备份后修改                                                          |
| CLI 完成、确认和错误通知                   | 设置 → 应用增强；默认开启，已有明确关闭保留；独立监控服务，快速关闭/重开时旧任务不会重新生效                   |
| Codex 历史导出、预览、选择导入、可见性修复 | 设置 → 应用增强；会话页批量选择后可导出所选 Codex 会话；导入成功后主动刷新会话查询                             |
| 官方新版压缩会话兼容                       | 导出读取普通 JSONL 和 JSONL.ZST，ZIP 内统一为兼容 v1 的 JSONL；与普通形态并存时优先普通形态                    |
| 会话废纸篓                                 | 官方会话页页头入口，支持恢复和二次确认后永久删除；恢复路径重新解析现有祖先，防止变更后的 Junction 指向根目录外 |
| Claude/Codex 插件目录迁移                  | 设置 → 应用增强；只迁移 `plugins` 目录并保留 Junction，不提供独立插件市场                                      |
| 工具安装/更新诊断                          | 设置 → 应用增强；记录真实子进程结果，最多保留 100 条日志                                                       |
| 只检查版本并打开发布页                     | 前后端均禁用应用内下载安装；检查 AIswitch+ 自己的发布源，避免把官方安装包当作本产品更新                        |

目录迁移曾在历史版本增加 Pi、MiniMax Code、Kimi Code、DeepSeek Harness。**2026-12-11 起，应用增强只保留 Pi；MiniMax Code、Kimi Code、DeepSeek Harness 三个迁移入口和后端工具变体已删除，不再作为当前功能。** Pi 继续使用官方适配器解析的 `.pi/agent` 目录，并沿用 `PI_CODING_AGENT_DIR`；将当前数据目录迁往所选目标，原目录保留 Junction，不修改 CLI 环境变量或程序安装位置。Pi 的外部 `sessionDir` 和项目目录不在迁移范围内。

迁移前须退出对应工具，并等待安装、升级或卸载结束；本轮按用户决定未增加跨操作互斥锁，也未扩展到运行进程自动检测。

2026-10-30 修正目录展示：状态接口独立返回实际存在的 `currentDirs`，解析 Junction 后显示真实目标；未迁移时显示当前数据目录，不存在时显示“尚未生成数据目录”。`targetDir` 仅作为目录选择器的建议目标，不再当作当前目录展示。OpenCode 分别展示实际配置和数据库所在目录，Codex 保留真实本地根目录显示。Codex 专属迁移说明仅在选择 Codex 时出现。

2026-10-30 的 DeepSeek 空数据目录检查仅代表当时状态，不代表当前数据为空，也不代表已验证实际会话读写或服务调用。

本轮目录展示修复验证：TypeScript 类型检查通过，6 项迁移界面测试、3 项后端目录检测与迁移测试通过，格式检查和差异检查通过；完整测试数量见下方上一轮记录，本轮未重复全量测试。

MiniMax Code 已恢复官方入口、默认显示和完整行为。按最新维护方向，不再裁剪供应商目录或隐藏推广；官方已提供的账号、模型、MCP、Skills、Prompts 等能力直接沿用，仅保留必要的特色模块和集成点。

## 会话操作边界

会话废纸篓保存会话记录本体，附属目录保留。OpenCode V1/V2 的 SQLite 会话改用同一个删除按钮调用官方命令删除子会话和关联记录，确认框明确提示不可恢复且不进入废纸篓；Hermes SQLite 仍因缺少可恢复快照格式而拒绝删除。Antigravity 等官方原本禁止直接删除的原生存储继续保持该限制。Codex 同一会话的压缩/普通文件同时存在时，提示压缩完成后重试。

历史 ZIP 不包含凭据、配置和 SQLite 数据库。导入只追加选定会话，并保留现有内容及冲突校验；导入后的官方 app-server 索引重建失败会单独报告。

## 后续同步方式

1. 保留上游提交作为共同祖先，拉取并合并官方新版本。
2. 优先检查少量集成点：命令注册、设置侧栏、会话页入口和发布页更新策略。
3. 独立模块逐项回归，验证配置路径、ZIP 安全、恢复和迁移规则。
4. Windows 人工验收通过后再发布安装包。编译和单元测试不能代替真实 CLI、系统通知及 Junction 的完整实机验收。

## 验证记录

2026-10-29 验证结果：

- 官方原版：TypeScript 类型检查、前端生产构建通过。
- 新分支：TypeScript 类型检查、前端生产构建通过。
- 最新前端完整单元与集成测试：268 个测试文件、3,414 项测试全部通过，包含四项新工具迁移确认流程、两项历史导入刷新回归和官方 MiniMax Code 集成测试。首次高并发运行两项原有 App 集成测试超时，单独重跑及限制为 4 个 worker 的全量重跑均通过。
- 最新 Rust 完整库测试：4,181 项通过，11 项按原有条件忽略，0 失败；隔离目录中执行，未操作用户真实 CLI 配置。新增用例覆盖四工具首次迁移、再次迁移、设置重载、通过原路径读写和五项环境变量路径；普通设置保存保留四工具迁移目标的回归通过。
- Claude/Codex YOLO 专项回归通过：开启后正常切换供应商、进入接管、切换路由及退出接管均保持 YOLO；直接沿用官方配置投影，无需新增供应商切换补丁。
- 通知默认值回归通过：新配置、缺字段配置默认开启，显式 true/false 均保留。
- Rust `cargo check --lib --locked --offline`、`cargo fmt --all` 和 `git diff --check` 通过。
- 8 项历史导入导出测试包含压缩会话往返、已有压缩会话去重、选择性导入导出和凭据排除。
- 浏览器预览使用模拟的 Tauri IPC 数据验证新版侧栏和应用增强页，0 页面运行错误；未调用用户实际 CLI 或修改真实配置。截图：`src-tauri/target/v4-enhancements.png`。
- 上游预设选择器、API Key 推广组件和对应测试恢复官方版本，删除 `aiswitchPolicy.ts` 及其策略测试；MiniMax Code 两项集成测试恢复原始覆盖。
- 构建仍有包体积提示及保留的官方直接删除函数未使用警告，不影响编译和测试结果。

以上是当轮验证记录。Windows 真实 CLI 登录、原生通知、实际数据迁移、覆盖安装仍需实机验收；本轮源码整理及推送与安装包发布分开处理。

## Windows 测试包

2026-10-29 使用本机 MSVC 执行 `pnpm tauri build --ci --no-sign --bundles nsis msi -- --locked --offline`，退出码 0，Release 编译和两种安装器打包通过。最新测试包已包含四项新增数据目录迁移、导入刷新、通知默认开启、MiniMax Code 恢复及撤回目录过滤后的改动。EXE 的产品名、产品版本和文件版本分别为 `AIswitch+`、`4.0.21`、`4.0.21`。

- 直接运行：`src-tauri/target/release/cc-switch.exe`。
- NSIS：`src-tauri/target/release/bundle/nsis/AIswitch+_4.0.21_x64-setup.exe`。
- MSI：`src-tauri/target/release/bundle/msi/AIswitch+_4.0.21_x64_en-US.msi`。
- 构建日志：`src-tauri/target/windows-build.log`。

本次未执行安装。重新打包时只关闭了占用构建输出的 `aiswitch-plus/src-tauri/target/release/cc-switch.exe` 测试进程，未关闭其他安装目录中的旧版。先退出其他实例，再直接运行最新测试 EXE，检查侧栏、账号中心与设置中的应用增强入口。直接运行仍会读取现有产品配置，不是隔离环境；迁移、历史恢复和删除等写入操作单独验收。

## 2026-10-30 废纸篓界面与本轮构建

重新整理废纸篓弹窗的标题、数量、空/加载/错误状态、列表、删除时间与固定操作区。全部永久删除成功后关闭弹窗，部分失败保留失败项。组件测试 3/3、Rust 废纸篓测试 4/4、TypeScript 和相关组件 Prettier 检查通过。

移入废纸篓仅移动 rollout；永久删除仅删除产品废纸篓条目。两者均不构成完整 Codex Desktop 状态清理，不能保证旧索引点击恢复不会再报 `failed to resolve rollout path`。

MSVC 工具实际存在，先前找不到 `cl.exe` 是新终端未加载开发环境；加载 `vcvars64.bat` 后后端测试和 release 编译成功。2026-10-30 19:27（Asia/Shanghai）NSIS/MSI 已重新生成，版本仍为 4.0.21。本轮未自动安装或创建 GitHub Release。产物大小、哈希及可复用构建命令见 [Windows 构建说明](./windows-build-zh.md)。

本轮文档同步覆盖各语言 README 的产品边界、特色清单、功能审计、手册入口与会话删除说明、构建、贡献、支持和安全策略。旧版发布说明保留为历史，不改写成当前行为。

## 2026-11-01 程序位置与迁移边界

- 应用页默认建议 `D:\AI`，程序目标为 `<根目录>\<工具名>\program`；Oh My Pi 使用官方 Binary 安装器，补充其 Windows 默认原生入口检测。
- 检测到 Pi、Oh My Pi、OpenCode 或 Antigravity 的部分目录嵌套会导致程序或数据入口失效时，拒绝对应的单独迁移。该检查只覆盖仍保留迁移入口的已识别路径，不是通用整体迁移或进程锁。
- 本机手动整理 Pi、DeepSeek 的 npm Junction，使其直接指向各自 D 盘程序目录；npm 共享缓存调整到 `D:\DevTools\npm-cache`。这些是本机操作，不能作为产品功能或其他机器状态的证明。
- 整体安装、整体迁移、失败回滚和升级位置保持仍需按工具适配并验收。2026-12-11 起 MiniMax Code、Kimi Code、DeepSeek Harness 不再包含应用增强迁移目标。目录功能现状统一维护在[Windows 特色清单](../AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)。

## 2026-11-01 跟进 4.0.23

以官方 `v4.0.23`（`8be84055`）为上游基线合并 `4.0.22` 和 `4.0.23` 更新。主要包括 DeepSeek Harness 账号、桌面/网页配置及会话用量导入，Kimi Code、MiniMax Code 和 Oh My Pi 原生供应商配置编辑，Claude 路由思考参数、授权中心批量刷新，以及会话用量和 Windows 界面修复。完整上游变更见 [4.0.22](../release-notes/v4.0.22-zh.md) 和 [4.0.23](../release-notes/v4.0.23-zh.md) 发布说明。

保持 `com.aiswitch.desktop`、产品更新保护、六项特色入口和独立的上游更新提醒；上游版本提示的基线随之更新至 `4.0.23`。自动化回归不能替代真实账号、迁移与覆盖安装验收。

## 2026-11-02 跟进 4.0.24 和主线

合并官方 `v4.0.24` 及其后的主线提交至 `69b41cdb`，包括 MCP 连通性检查、Pi 子代理用量、代理环境下的模型同步、Windows 终端和供应商表单修复。版本提醒基线更新至 `4.0.24`；应用标识和现有增强模块保留。未完成的 RTK 功能仍是独立的未提交改动。
