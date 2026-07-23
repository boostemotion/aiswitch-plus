# AIswitch+

AIswitch+ 是基于 [CC Switch](https://github.com/farion1231/cc-switch) 的本地维护、私有兼容分支，用于管理本机 AI 工具配置，包含 Claude Code、Codex 与 Gemini CLI 等集成。

AIswitch+ 源自上游项目，但**不隶属于、未获 CC Switch 或其维护者认可，也并非由其发布**。

[English](README.md) · 简体中文 · [日本語](README_JA.md) · [Deutsch](README_DE.md)

## 本地功能

- 为已支持的 AI 工具集成本地管理提供商与配置。
- 在相应集成启用时，提供 MCP 配置、提示词和技能的管理界面。
- 独立账号目录，仅用于你拥有或被明确授权管理的账号：支持受限 JSON、JSON5、TOML、CSV 文件导入、脱敏预览、明确所有权/授权确认、加密本地保存；仅可手动逐个检测账号与受批准官方端点的连通性，不提供批量检测、定时检测、代理轮换或账号状态推断。
- 使用本地 SQLite 数据，并保留深链兼容性。

## 兼容性策略

为保持已有本地安装可用，以下设备上的标识会被有意保留：

| 用途 | 保留标识 |
| --- | --- |
| 数据目录 | `.cc-switch` |
| SQLite 数据库 | `cc-switch.db` |
| 深链 scheme | `ccswitch` |
| 桌面应用标识 | `com.ccswitch.desktop` |

这些是兼容性细节，**不是** AIswitch+ 的产品名称。请勿为了改名而手动重命名、迁移或删除这些标识。

## 本地开发

```bash
pnpm install
pnpm dev

# 检查
pnpm typecheck
pnpm format:check
pnpm test:unit
```

`pnpm build` 仅创建本地构建，并不代表存在公开发布版本。

## 文档

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [分支与兼容性策略](FORK.md)

## 发布状态

此工作副本尚未配置公开的 AIswitch+ 仓库、网站、发布渠道、更新源或签名密钥。请勿从本仓库推断存在官方下载安装包、发布版本、赞助或支持渠道。保留的 upstream remote 仅用于记录来源，不是 AIswitch+ 的发布目标。

## 验证安全性

功能验证使用合成测试数据和项目内临时目录；不得读取、修改、迁移或删除真实用户的 AI 工具配置目录或生产 `cc-switch.db`。

## 许可证与致谢

AIswitch+ 保留上游项目的 MIT 许可证。原始版权声明和许可条款见 [LICENSE](LICENSE)。
