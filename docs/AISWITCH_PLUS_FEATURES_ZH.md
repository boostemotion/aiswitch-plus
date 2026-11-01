# AIswitch+ v4 特色功能清单

更新日期：2026-10-30；当前版本：`4.0.21`。以 CC Switch 官方提交 `ddcb111765be66ed9e7e43e240497fd2c9576688` 为底座，采用官方新版界面，通过独立模块接入必要增强。

## 六项保留功能

| 功能 | 入口 | 当前范围 |
| --- | --- | --- |
| 程序与数据目录迁移 | 应用页首次安装程序位置；设置 → 应用增强 → CLI 数据目录迁移 | Windows 下 npm 管理的 Claude Code、Codex、Gemini CLI、OpenCode、OpenClaw、Pi、DeepSeek Harness 首次安装可选程序目录；Oh My Pi 首次安装强制使用官方 Binary 安装器并写入所选目录；安装后原命令入口保留兼容性。Grok/MiniMax/Kimi/Antigravity 等其他官方安装器仍按原生安装器边界处理。数据目录另行支持 Claude Code、Codex、Grok Build、OpenCode、Antigravity、Pi、Oh My Pi、MiniMax Code、Kimi Code、DeepSeek Harness |
| Codex 历史导入导出 | 设置 → 应用增强；会话页导出所选 | ZIP 导出、预览、选择性导入、冲突与哈希校验、mtime 保留、普通及压缩 rollout 兼容；导入成功后刷新会话查询；附带历史可见性修复 |
| 会话废纸篓 | 会话页 → 废纸篓 | 支持的文件会话先移入产品废纸篓；批量恢复、全选/取消全选、二次确认后永久删除；展示供应商、会话 ID、删除时间及原路径 |
| YOLO | 设置 → 应用增强 | Claude/Codex 独立或一键开启、状态检查、聚焦刷新、修改前备份和最近 10 份保留；跨供应商切换及路由接管已有回归覆盖 |
| 完成通知 | 设置 → 应用增强 | Claude/Codex 完成、等待确认和错误通知、测试通知、增量扫描和去重；新配置默认开启，保留已有明确开关值；应用需继续运行 |
| 插件管理 | 设置 → 应用增强 | Claude/Codex 原生 CLI 市场源添加/移除/更新、插件安装/卸载/更新、Claude 插件启停、残留缓存清理、Windows 插件存储迁移 |

### 迁移边界

- 应用页负责官方工具安装、升级与卸载；首次安装 npm 管理工具时可选择程序目录，应用会在安装完成后迁移包并保留原命令入口。应用增强负责数据目录迁移。迁移前退出对应工具，并等待安装/升级/卸载结束；当前没有额外的跨操作互斥锁。
- 程序安装位置、数据位置和 Node/npm 运行时分别管理；程序迁移只托管应用支持的 npm 包，不迁移 Node 本体、npm 本体或其他无关全局包。升级后会重新校验程序目录和 Junction。
- Codex Desktop 根目录、配置、认证和 SQLite 状态保留本地；只迁移允许的会话、归档和附件子目录，不将整个 Codex 根目录 Junction 到目标盘。
- 路径以实际检测结果展示；不存在的目录显示“尚未生成数据目录”，建议目标不冒充当前目录。OpenCode 配置与数据目录分别显示。Pi 外部 `sessionDir` 和项目目录不在迁移范围。
- Skills 存储迁移使用官方功能，插件存储有单独迁移入口。

### 历史与废纸篓边界

- 历史 ZIP 不包含认证、配置、SQLite 或机器状态；导入只追加选定内容，不覆盖冲突文件。索引重建失败单独报告，列表刷新不因此取消。
- 废纸篓保存会话文件本体，伴随目录保留。恢复前重新验证路径，原位置已有内容时拒绝覆盖；永久删除直接从磁盘删除产品废纸篓中的条目，不能恢复。
- SQLite OpenCode/Hermes 会话暂不支持废纸篓；Antigravity、MiniMax Code、Kimi Code、DeepSeek Harness 需在原生工具中删除，以维护其存储一致性。
- Codex 移入废纸篓后，Codex Desktop 的索引和侧栏状态不会自动完整清理；之后打开旧索引仍可能遇到 `failed to resolve rollout path`。永久删除只清理废纸篓，不等同于完整的 Desktop 状态修复。
- 所有条目永久删除成功后关闭弹窗；部分失败时保留失败项和选择状态，可重试或关闭。空列表也有明确关闭入口。

### 插件边界

操作调用 `claude plugin …` / `codex plugin …`，需安装支持相应命令的 CLI。当前没有完整市场浏览列表或批量安装；官方/内置市场源及其插件在此增强界面隐藏。Codex 插件暂不支持启停。

## 其他保留增强

- AIswitch+ 品牌、图标和 Windows 安装身份 `com.aiswitch.desktop`。
- 工具安装/更新日志：保留最近 100 条，支持刷新、打开目录和清空；日志失败不改变工具操作结果。
- 产品更新保护：检查 `boostemotion/aiswitch-plus` 发布页，不在应用内下载安装，避免误装上游产品。

## 直接继承官方

新版侧栏、供应商配置与预设、推广信息、MiniMax Code 完整入口、官方账号中心、模型目录、结构化会话阅读器、MCP、Skills、Prompts、用量、备份及 WebDAV/S3 等继续沿用官方。旧版布局、中文单语言限制和额外供应商过滤不再移植。

聚合模式沿用官方 Stack：将多家模型发布到客户端选择器，以带供应商标识的模型 ID 经本地代理转发；选哪家就发哪家，不自动故障转移。AIswitch+ 需保持运行，Codex 目录变更通常需重启客户端。详见[聚合指南](./guides/aggregation-mode-guide-zh.md)。

## 明确尚未迁回

1. 旧版 Windows Antigravity Google 登录、多账号切换、额度及凭据同步。官方当前 Antigravity 授权界面仅在 macOS 显示，不能视为 Windows 已有等价能力。
2. 旧版账号文件导入/预览/去重、加密目录、列表管理及手动健康检查。新版官方 OAuth 账号中心不能代替这套功能。

这两项保留为功能缺口，不宣称已实现。工具版本探测的旧版防卡顿策略也没有整体移植，性能以实测为准。

## 验证与文档入口

当前前端类型、格式检查通过；废纸篓组件 3 项、Rust 废纸篓 4 项测试通过，2026-10-30 已生成 Windows x64 NSIS/MSI 测试包。此前全量测试结果与本轮定向验证分开记录；编译通过不代表已完成所有真实 CLI、系统通知、数据迁移或覆盖安装验收。

- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线、移植与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [用户手册](./user-manual/README.md)
