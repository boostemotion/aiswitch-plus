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

| 用途          | 保留标识               |
| ------------- | ---------------------- |
| 数据目录      | `.cc-switch`           |
| SQLite 数据库 | `cc-switch.db`         |
| 深链 scheme   | `ccswitch`             |
| 桌面应用标识  | `com.ccswitch.desktop` |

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

## 仓库与工作区布局

这是同一个 Git 项目、两份独立工作副本，并不是共享同一个文件夹：

- Windows 源码工作区：`G:\Download_G\AIswitch+`
- Debian 源码工作区（SSD）：`/home/y/work/AIswitch+`

两份克隆包含相同的受 Git 跟踪源码，并通过私有 GitHub 远端同步。每台机器各自生成被忽略的依赖和构建缓存；不要在两者之间复制 `node_modules/`、`dist/`、`src-tauri/target/`、`.tmp/` 或 `.cargo/`。

```text
AIswitch+/
├── src/                React/Vite 渲染端：组件、hooks、contexts、i18n
├── src-tauri/          Rust/Tauri 后端：命令、服务、数据库、代理
├── tests/              Vitest、Testing Library、MSW 测试
├── docs/               用户手册、Linux CLI/TUI 交接、同步策略
├── assets/             打包图片和其他静态资源
├── scripts/            开发与发布辅助脚本
├── package.json        前端命令与依赖
└── AGENTS.md           贡献者规则
```

Debian 的源码、`node_modules` 和 Cargo target 都放在 `/home/y/work/AIswitch+`。HDD 的 `/srv/data` 只存放本地且不受 Git 跟踪的运行文件：

```text
/srv/data/builds/       完成的安装包
/srv/data/downloads/    下载文件
/srv/data/archives/     压缩备份
```

真实 AI 工具配置和数据库位于仓库外，绝不提交。具体流程与当前 Linux 范围见 [GitHub 同步策略](docs/github-sync-policy.md) 和 [Linux CLI/TUI 交接](docs/linux-tui-handoff.md)。

## 文档

- [English user manual](docs/user-manual/en/README.md)
- [简体中文用户手册](docs/user-manual/zh/README.md)
- [日本語ユーザーマニュアル](docs/user-manual/ja/README.md)
- [分支与兼容性策略](FORK.md)

## 发布状态

私有 GitHub 仓库仅用于开发同步；目前没有公开的 AIswitch+ 仓库、网站、发布渠道、更新源或签名密钥。请勿从本仓库推断存在官方下载安装包、发布版本、赞助或支持渠道。保留的 upstream remote 仅用于记录来源，不是 AIswitch+ 的发布目标。

## 验证安全性

功能验证使用合成测试数据和项目内临时目录；不得读取、修改、迁移或删除真实用户的 AI 工具配置目录或生产 `cc-switch.db`。

## 许可证与致谢

AIswitch+ 保留上游项目的 MIT 许可证。原始版权声明和许可条款见 [LICENSE](LICENSE)。
