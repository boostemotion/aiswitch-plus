# AIswitch+ Linux 适配清单（规划）

当前 AIswitch+ 实际只构建、维护和发布 Windows 版。本文件记录 Linux 版后续移植时的功能保留范围和明确取舍，不代表 Linux 版已经实现或发布。

> 平台总览：[特色清单索引](./AISWITCH_PLUS_FEATURES_ZH.md) · [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)

## 上游 Linux 基础

后续 Linux 版直接继承 CC Switch 官方 Linux 能力，不重复实现基础功能：

- 官方支持 x86_64 和 ARM64，提供 AppImage、deb、rpm；要求 glibc 2.35+ 和 WebKitGTK 4.1，适用于 Ubuntu 22.04+、Debian 12+ 和较新的 Fedora；RHEL / Rocky / Alma 8–9 暂不支持，官方不提供 Flatpak。
- 供应商配置与预设、官方账号中心、Stack 聚合、MCP 基础面板、Skills、Prompts、用量、备份、WebDAV/S3 和结构化会话阅读器沿用官方。
- 官方 Stack 聚合仍为“选哪家发哪家”，不自动故障转移，AIswitch+ 需保持运行。
- 上游 Linux 版在 Wayland + NVIDIA、较新 WebKitGTK / Mesa 等环境下仍有兼容问题，移植后需要实机验证。

## 计划保留的 AIswitch+ 增强

- **版本与更新**：保留 AIswitch+ 自身版本检查和上游 CC Switch 跟进提醒，并在“设置 → 关于”中分开显示。Linux 发布后，AppImage 可做原地自更新；deb/rpm 只做版本提示并交给系统包管理器或打开 Releases 页面。
- **模型能力自动匹配**：从供应商接口、预设、Pi、OpenCode、models.dev、本地模型目录和 OpenRouter 等来源自动补齐上下文窗口、最大输出、推理/识图能力和思考档位，保留手填值与明确关闭状态；支持解析供应商 `/models` 的嵌套 `capabilities.reasoning.effort` 与 deepseek 变体档位兜底，OpenCode V2 配置会把遗留 `setCacheKey` 迁移为 `compatibility.supportsPromptCacheKey` 并避免作为请求参数发送。请求日志思考强度使用官方 4.0.58 原生能力。
- **会话历史与废纸篓**：保留 Codex 历史 ZIP 导入导出及可见性修复、文件会话废纸篓和 OpenCode V1/V2 官方命令删除；支持会话历史本地自定义标题/重命名（仅保存 AIswitch+ 本地数据库标记，不改原文件，可搜索、可恢复原题），并在列表/计数/搜索中隐藏子代理、子会话与协作 Worker 会话；路径改用 Linux 的 XDG / 默认配置目录，其他原生存储按各自能力处理。
- **可移植恢复命令**：从会话列表和阅读器复制或直接打开“进入项目目录并恢复会话”的命令；Linux 使用 POSIX shell 语法，不使用 Windows 的 `Set-Location` 和 PowerShell 环境变量写法。
- **YOLO**：保留 Claude Code / Codex 的单独或一键开关、状态检查、自动备份和最近备份保留，备份位置按 Linux 配置目录调整。
- **完成通知**：保留 Codex、Claude Code、OpenCode、Pi、Oh My Pi、Antigravity CLI 的完成/错误通知、测试通知、增量扫描和去重；通知方式改用 Linux 桌面通知。
- **协作代理**：保留项目级激活、为 Codex / Claude Code / OpenCode 安装更新或卸载 Skill、固定 Pi Worker（`coder-frontend` / `coder-backend` / `coder-docs` 细分角色与确定性领域路由，`coder` 仅跨领域强耦合兜底，`builder` / `verifier` 分工，`explore` / `reviewer` 只读研究角色可运行只读 shell 搜索且禁止 edit/write）、角色定义库（v2 自动迁移旧 v1，未知角色派发会被拒绝）、同一项目单写者硬锁、只读角色并行、异步派发与安全唤醒，以及两种项目模式（single/queue：队列自动派发与信箱批量唤醒，支持 `--notify-on-done` 按任务立即通知且不重复计入批量唤醒，页面按项目分组只显示队列活跃条目（无失败计数））、页面四分类页签（概览/队列任务/固定会话/角色定义；固定会话标题/主页打开主代理对话，Worker 行打开自身固定会话并支持直接读取历史隐藏会话，右侧固定四列对齐、折叠箭头独立，从协作页进入时返回协作代理；分组标题行提供主代理复制恢复命令/一键启动按钮）、主/备模型及独立思考档位（备用模型连续失败默认 5 次后降级，`fallbackThinking` 独立设置；主/备模型下拉支持打字搜索，两个思考档位并排、阈值独立一行）、桥接器/Skill 版本比较与防降级更新（1.13.0）、模型/思考档位配置与会话联动；路径和唤醒命令改用 Linux / POSIX 形式，不再使用 Windows 隐藏控制台参数。
- **Pi 扩展管理**：保留设置 → Pi 扩展页读取 Pi `settings.json` packages、检测已安装/最新版本、单包显式 `pi update --extension <source>` 更新、更新前备份与失败恢复（不执行全量 `--extensions`、不改 `settings.json`，备份目录按 Linux 配置目录调整）；仅对未固定版本的 npm 扩展生效并校验 Node `engines.node`。
- **MCP npm 版本检测与更新**：保留 npm 安装 MCP 服务器的批量版本检测（页面打开自动查询、工具栏检查更新/可更新数量、独立版本列与操作列更新按钮，非 npm 显示 `—`）和显式点击更新 `npm install -g <pkg>@latest`（带超时/输出截断/Node 检查，不改 MCP 配置）；后台调用按 Linux 环境适配。
- **RTK 与 Billion-context**：保留设置页、版本/路径检测、安装和各 Agent 开关；配置目录、命令参数和后台调用按 Linux 环境适配，行为仍以实际检测结果为准。
- **统一供应商复用与配置复制**：保留 Claude、Codex、Gemini、Pi、OpenCode、Hermes 共用 API 地址和 Key、各应用独立保存模型和协议；自定义供应商复制到其他应用时带入源名称、图标与图标颜色，复制弹窗默认不勾选当前/源应用，未选目标时禁用提交。
- **工具日志与检测**：保留工具安装/更新日志，以及 Oh My Pi 等程序的 PATH、用户目录和受管程序目录检测，路径规则改为 Linux 约定（如 `~/.local/bin`、`$XDG_DATA_HOME`）。
- **品牌与安装形式**：保留 AIswitch+ 名称和图标，使用 Linux 的 `.desktop`、AppImage、deb、rpm 和 Linux 应用标识。

## Linux 不移植的 Windows 专属部分

- **首次安装程序位置选择、程序整体迁移及升级后位置保持**：deb/rpm 由系统包管理器决定安装位置，AppImage 放在哪里由用户决定；把 `/home` 单独挂到其他磁盘即可解决数据位置问题。
- **CLI 数据目录迁移（含 Hermes Local/Roaming 整体迁移）**：普通用户不需要；高级用户如需外置盘，可使用挂载、`XDG_CONFIG_HOME` / `XDG_DATA_HOME`、bind mount 或符号链接。
- **插件目录 Junction 迁移**：Linux 使用默认配置目录或普通符号链接即可，不提供 Junction 式迁移功能。
- **Windows 隐藏控制台和 `CREATE_NO_WINDOW`**：Linux 子进程默认不弹控制台，后台调用直接写日志并管理标准输入输出即可。
- **Windows 安装器与安装身份**：不移植 NSIS/MSI、`com.aiswitch.desktop` 安装身份、Windows 安装版应用内安装并重启流程，以及 PowerShell 专属命令写法。

## 实现前边界

Linux 版尚未构建、测试或发布；正式提供前需要分别验证 AppImage/deb/rpm、X11/Wayland、桌面通知、各 Agent 配置路径、后台进程管理以及从上游同步后的回归测试。
