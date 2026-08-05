# AIswitch+ 上游同步清单

本仓库跟随 `farion1231/cc-switch` 上游，但不是可直接覆盖的镜像。每次同步上游版本时，必须以本清单作为发布阻断条件：任一“必须保留”项不满足，就不能提交到 `main` 或生成对外安装包。

## 使用方式

1. 在独立同步分支合并上游标签，保留三方合并提交。
2. 先处理冲突，再逐项检查下方的“必须保留”行为。
3. 执行自动验证、Windows 人工验收和覆盖安装验证。
4. 仅在全部通过后更新版本、打包、提交并推送。

不要把上游代码直接复制到当前分支，也不要用上游安装包覆盖 AIswitch+ 安装目录。

## 必须保留

### 1. AIswitch+ 品牌和 Windows 身份

| 项目 | 预期 | 主要位置 | 验收方式 |
| --- | --- | --- | --- |
| 应用名称 | 窗口、顶部标题、关于页、托盘提示和本地化文案显示 `AIswitch+` | `src/App.tsx`、`src-tauri/tauri.windows.conf.json`、`src/components/settings/AboutSection.tsx`、`src/i18n/locales/*.json` | 启动后检查窗口标题、顶部和关于页 |
| 图标资源 | 使用 AIswitch+ 图标，不得回退到 CC Switch 图标 | `src-tauri/icons/`、`src/assets/icons/app-icon.png` | 检查 EXE、窗口、托盘和任务栏 |
| 任务栏图标 | Windows 启动时必须设置独立 AppUserModelID，并将默认图标绑定到主窗口 HWND | `src-tauri/src/lib.rs` | 退出旧实例，启动新包；任务栏显示 AIswitch+ 图标 |
| 原生元数据 | `productName` 为 `AIswitch+`，标识符保持 `com.aiswitch.desktop` | `src-tauri/tauri.conf.json` | 检查安装器显示名和安装目录 |

`ccswitch://` 深链和旧 SQL 备份标头属于兼容输入，不是品牌回退理由；必须继续接受旧格式。

### 2. Windows CLI 数据迁移和 Junction

| 项目 | 预期 | 主要位置 | 验收方式 |
| --- | --- | --- | --- |
| 管理工具 | Grok、OpenCode、Codex、agy 均支持迁移 | 工具管理 UI、`src-tauri/src/commands/`、相关 `*_config.rs` | 四个工具均有常驻“迁移”入口 |
| 目标目录 | 默认建议 `D:\AI\<tool>`，同时允许选择其他绝对路径 | 目录选择与迁移命令 | 首次迁移时可选择目录 |
| 重复迁移 | 已迁移工具仍可再次选择新目标，而非只允许一次 | 迁移状态判断与 UI | 连续迁移两次，第二次仍可执行 |
| Junction | Windows 原默认目录保持 Junction，成功后旧真实目录被清理 | `managed_home`、各工具迁移命令 | `Get-Item <原路径>` 显示 Junction；目标数据完整 |
| 运行中保护 | Codex、agy 运行中必须阻止迁移 | 进程检测与迁移命令 | 运行 CLI 后尝试迁移，得到明确阻止提示 |
| Codex 范围 | 不迁移 Store App 本体；只迁移 App 与 CLI 共用的 `.codex` 数据目录 | `codex_home`、`codex_history_migration` | Store App 与 CLI 都能看到同一历史 |
| 升级安全 | npm/pip 包体、缓存和已建立 Junction 不得被安装或升级流程覆盖 | 工具安装、检测、升级逻辑 | 升级工具后复查 Junction 目标未变 |

迁移属于数据安全功能。若上游实现与本条冲突，优先保留本仓库的迁移安全策略。

### 3. 更新策略

| 项目 | 预期 | 主要位置 |
| --- | --- | --- |
| 上游检查 | 仅显示上游版本并打开发布页 | `src/lib/updater.ts`、`src-tauri/src/commands/misc.rs`、关于页 |
| 自动下载 | 不启用上游 R2 或 in-app updater 下载、安装链路 | Tauri updater 插件、构建配置 |
| 安装器 | Windows 同时生成 NSIS EXE 和 MSI；新版本可覆盖旧版本且不删除用户数据和 Junction | `src-tauri/tauri.conf.json`、Windows 打包配置 |

打包日志中上游 updater 的无关警告不能作为启用自动更新的理由；当前产品策略是跳转发布页。

### 4. 首页使用统计

| 项目 | 预期 | 主要位置 | 自动测试 |
| --- | --- | --- | --- |
| 首页入口 | 顶部图表按钮始终显示，不依赖代理或接管状态 | `src/App.tsx` | `tests/integration/App.test.tsx` |
| 页面位置 | 点击入口进入独立 `usage` 视图 | `src/components/usage/UsagePage.tsx` | `tests/integration/App.test.tsx` |
| 设置页 | 不再保留重复的“使用统计”标签 | `src/components/settings/SettingsPage.tsx` | 设置页测试与人工检查 |
| 布局 | 首页嵌入 Dashboard 时隐藏重复标题，保留筛选、刷新频率和统计内容 | `src/components/usage/UsageDashboard.tsx` | `tests/components/UsageDashboard.test.tsx` |

### 5. 上游安全修复

同步时默认接入上游安全修复，尤其是：深链校验、密钥脱敏、压缩包路径校验、SQL 导入限制和崩溃防护。不得为了回填 AIswitch+ 定制而回退这些修复。

## 自动验证

在仓库根目录运行：

```powershell
pnpm.cmd typecheck
pnpm.cmd test:unit
pnpm.cmd format:check
cd src-tauri
cargo fmt --check
cargo clippy
cargo test
```

额外确认本仓库定制没有被覆盖：

```powershell
rg -n 'AIswitch\+|WINDOWS_APP_USER_MODEL_ID|set_windows_main_window_icon' `
  src/App.tsx src-tauri/src/lib.rs src-tauri/tauri.windows.conf.json

rg -n 'UsagePage|showHeader|TabsTrigger value="usage"' `
  src/App.tsx src/components/usage src/components/settings/SettingsPage.tsx
```

第二条命令的期望是：找到 `UsagePage` 和 `showHeader`，但不应找到 `TabsTrigger value="usage"`。

## Windows 发布前人工验收

1. 使用新 EXE 覆盖当前 AIswitch+ 安装，确认卸载项、窗口标题、关于页和图标均为 AIswitch+。
2. 完全退出旧进程后启动新版本，确认任务栏图标正确；若旧固定图标存在，取消固定后重新固定新实例。
3. 确认首页图表按钮始终存在，点击后显示使用统计；设置页不出现重复标签。
4. 对 Grok、OpenCode、Codex、agy 分别检查迁移入口、目录选择和重复迁移。
5. 检查 Codex Store App、Codex CLI 和 `.codex` 历史数据仍正常；不迁移 Store App 本体。
6. 对一个已迁移 CLI 执行升级，确认原默认路径 Junction 和 D 盘目标都保持可用。
7. 确认上游更新只跳转发布页，未下载或安装任何更新。

## 同步记录要求

每次合并上游版本的提交说明或 PR 描述必须包含：

- 上游标签和提交号。
- 本清单中有冲突的条目及最终处理方式。
- 自动验证结果。
- Windows 覆盖安装与 Junction 验收结果。
- 生成的 EXE、MSI 路径和版本。

若本清单新增了 AIswitch+ 定制行为，同一提交必须同时补充对应自动测试或说明无法自动化的人工验收方法。
