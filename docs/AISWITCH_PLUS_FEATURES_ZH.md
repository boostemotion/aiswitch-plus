# AIswitch+ v4 特色功能清单

本文件不维护固定版本号；实际版本以 `package.json`、Git 标签、Releases 和安装包为准。AIswitch+ 以 CC Switch 官方新版界面与功能为底座，只通过独立模块保留必要增强；官方已有能力直接继承，不重复实现第二套界面或服务。

## 平台清单

| 平台 | 当前状态 | 特色清单 |
| --- | --- | --- |
| Windows | 当前实际构建、维护和发布 | [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md) |
| Linux | 独立维护；Debian NAS 首轮编译/打包/headless 验证通过，尚未发布；后续 Fedora（桌面 GUI 待验证） | [Linux 特色清单与适配说明](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md) · [验证记录](./maintenance/linux-validation-zh.md) |

## 通用原则

- 两个更新通道分开：AIswitch+ 自身更新只读取本仓库 GitHub Release；上游 CC Switch 跟进只提醒人工合并底座，不安装上游软件。
- 官方已有能力直接继承：供应商配置与预设、官方账号中心、Stack 聚合、MCP 基础面板、Skills、Prompts、用量（含 4.0.58 请求日志逐请求思考强度）、备份、WebDAV/S3 和结构化会话阅读器。
- 聚合继续使用官方 Stack：选哪家发哪家，不自动故障转移，AIswitch+ 需保持运行。
- 独立插件市场不恢复，插件安装、卸载、启停由各 Agent 官方 CLI 负责。
- 旧版账号文件导入/预览/去重、加密目录、列表管理及手动健康检查不恢复；官方 OAuth 账号中心不能代替独立文件账号管理。
- 协作代理固定 Pi Worker 支持角色定义库（v2 自动迁移旧 v1）与能力分层、确定性领域路由（`coder-frontend` / `coder-backend` / `coder-docs`，`coder` 仅跨领域强耦合兜底）、single/queue 模式队列、主/备模型及独立思考档位（连续失败达阈值才降级）、主/备模型下拉打字搜索与桥接器/Skill 版本比较防降级；固定会话的标题/主页打开主 Agent 对话，Worker 行打开该 Worker 自己的固定会话（历史中隐藏的 Worker 会话可直接读取打开）。协作代理另提供 Goal 模式（夜间自动推进，M1–M5 已实现）：JSON Goal Spec/CLI、依赖 DAG 自动派发、T0–T4 分层与自动 verifier/隔离盲审/回修上限/严格 verdict、终态单次唤醒、共享最终报告与只读 Goal 页签、结构化脱敏、可选关机钩子默认关闭（双重门控/dry-run，真实关机未验证）；可选 Worktree 并行模式（默认 shared、auto/1–3 并行、managed worktree/任务分支、任务级会话隔离、本地合入 main 不 push、失败/冲突保留，真实大仓库/Pi 并发未验证）。用量定价支持 `group/auto-*` 网关别名 canonical 匹配与启动回填（缺价模型仍保持未定价）。
- 设置 → Pi 扩展管理读取 Pi `settings.json` 的 packages，检测已安装/最新版本并支持单包显式更新（更新前备份、失败恢复，不执行全量更新、不改 `settings.json`）；MCP 管理页支持 npm 安装服务器的批量版本检测与显式更新（非 npm 不显示更新入口）；自定义供应商复制到其他应用时带入名称/图标/图标颜色，复制弹窗默认不勾选当前/源应用。
- 会话历史支持本地自定义标题/重命名（只写 AIswitch+ 本地数据库，不改原文件），并隐藏子代理/子会话与协作 Worker 会话；OpenCode 模型拉取可识别嵌套 reasoning effort（含 deepseek 档位兜底）并清理 V2 遗留 `setCacheKey`。
- 当前上游底座为 CC Switch `4.0.65`，基线、移植与验证记录见[上游基线与验证记录](./maintenance/upstream-rebuild-zh.md)。

## 平台差异

- Windows 保留目录迁移、Junction、首次安装位置选择、Windows 隐藏控制台和安装版应用内更新等平台能力；Windows Codex 的 npm 安装/修复统一带 `--engine-strict --include=optional`，并支持破损 npm 全局安装的修复计划。
- Linux 按独立平台维护，不再沿用“Windows 功能迁移”口径：已完成 Debian 12 NAS 首轮编译/打包/headless 启动验证（桌面 GUI 与托盘/通知/真实终端/Wayland 等仍待验证），尚未发布正式 Linux 版本，后续适配 Fedora；仅继承上游 Linux 基础设施与跨平台核心能力，不移植 Windows 位置迁移、Junction 和安装器逻辑，详见 [Linux 特色清单与适配说明](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md) 与 [Linux 验证记录](./maintenance/linux-validation-zh.md)。

## 验证与文档入口

- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线、移植与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [Linux 特色清单与适配说明](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md)
- [Linux 验证记录（Debian 12 NAS 首轮）](./maintenance/linux-validation-zh.md)
- [协作代理队列模式设计（已实施）](./AISWITCH_COLLAB_QUEUE_PLAN_ZH.md)
- [Goal 模式设计与增量路线](./AISWITCH_GOAL_MODE_PLAN_ZH.md)
- [Goal M4 验证记录](./maintenance/goal-m4-validation-zh.md)
- [Goal M5 / 定价修复 / CI 修复验证记录](./maintenance/goal-m5-validation-zh.md)
- [用户手册](./user-manual/README.md)
