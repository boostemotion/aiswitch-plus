# AIswitch+ v4 特色功能清单

本文件不维护固定版本号；实际版本以 `package.json`、Git 标签、Releases 和安装包为准。AIswitch+ 以 CC Switch 官方新版界面与功能为底座，只通过独立模块保留必要增强；官方已有能力直接继承，不重复实现第二套界面或服务。

## 平台清单

| 平台 | 当前状态 | 特色清单 |
| --- | --- | --- |
| Windows | 当前实际构建、维护和发布 | [Windows 特色功能清单](./AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md) |
| Linux | 规划中，尚未构建或发布；基于上游官方 Linux 支持适配 | [Linux 适配清单](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md) |

## 通用原则

- 两个更新通道分开：AIswitch+ 自身更新只读取本仓库 GitHub Release；上游 CC Switch 跟进只提醒人工合并底座，不安装上游软件。
- 官方已有能力直接继承：供应商配置与预设、官方账号中心、Stack 聚合、MCP、Skills、Prompts、用量（含 4.0.58 请求日志逐请求思考强度）、备份、WebDAV/S3 和结构化会话阅读器。
- 聚合继续使用官方 Stack：选哪家发哪家，不自动故障转移，AIswitch+ 需保持运行。
- 独立插件市场不恢复，插件安装、卸载、启停由各 Agent 官方 CLI 负责。
- 旧版账号文件导入/预览/去重、加密目录、列表管理及手动健康检查不恢复；官方 OAuth 账号中心不能代替独立文件账号管理。

## 平台差异

- Windows 保留目录迁移、Junction、首次安装位置选择、Windows 隐藏控制台和安装版应用内更新等平台能力。
- Linux 不移植 Windows 位置迁移、Junction 和安装器逻辑，保留跨平台的会话、模型、通知、协作和工具集成能力。

## 验证与文档入口

- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线、移植与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [协作代理队列模式设计（已实施）](./AISWITCH_COLLAB_QUEUE_PLAN_ZH.md)
- [用户手册](./user-manual/README.md)
