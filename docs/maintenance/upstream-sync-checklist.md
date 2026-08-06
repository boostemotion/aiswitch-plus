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
| 任务栏图标 | Windows 启动时必须设置 AppUserModelID，并将默认图标绑定到主窗口 HWND | `src-tauri/src/lib.rs`、`src-tauri/tauri.conf.json`、`src-tauri/wix/per-user-main.wxs` | runtime AUMID 必须与 `identifier` 和快捷方式 `System.AppUserModel.ID` 完全一致；退出旧实例后启动新包，任务栏显示 AIswitch+ 图标 |
| 原生元数据 | `productName` 为 `AIswitch+`，标识符保持 `com.aiswitch.desktop` | `src-tauri/tauri.conf.json` | 检查安装器显示名和安装目录 |

`ccswitch://` 深链和旧 SQL 备份标头属于兼容输入，不是品牌回退理由；必须继续接受旧格式。

### 1.1 Antigravity CLI (agy) 品牌兼容

`gemini` 是现有配置、数据目录和协议的内部兼容 ID；它不代表工具管理界面仍应展示 Gemini CLI。同步上游时不得为了替换 CLI 而删除 Gemini 的模型、API 或协议支持。

| 项目 | 预期 | 主要位置 | 验收方式 |
| --- | --- | --- | --- |
| 首页应用切换 | 内部 `gemini` ID 显示为 `Antigravity`，并使用正式 Antigravity 图标 | `src/components/AppSwitcher.tsx`、`src/config/appConfig.tsx` | 启动后检查应用切换器和使用统计页标题，不显示 Gemini 图标或名称 |
| 图标资源 | `antigravity.png` 与 `AntigravityIcon` 必须同时存在；不得退化为字母 fallback | `src/assets/icons/antigravity.png`、`src/components/BrandIcons.tsx` | 打包后检查首页与设置卡片均渲染正式图标 |
| 工具更新卡片 | 后端工具 ID 为 `agy`，卡片使用 `AntigravityIcon`；不得映射到 Hermes 或 `ProviderIcon` fallback | `src/components/settings/AboutSection.tsx` | 设置 - 关于 - 工具管理中检查 agy 卡片图标与名称 |
| 协议兼容 | Gemini provider、模型、API 格式和现有用户配置继续保留 | `src/config/`、`src-tauri/src/`、Gemini 配置组件 | 现有 Gemini 配置可加载、编辑和保存；不因 agy 品牌显示变更而丢失 |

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

### 6. 3.18 功能回归闸门

上游删除文件不代表功能可以删除。每次同步必须为每个删除项提供“上游等价替代”证据；否则按回归处理，先恢复功能再继续发布。

| 项目 | 预期 | 主要位置 | 自动/人工验收 |
| --- | --- | --- | --- |
| 账号目录入口 | 认证设置中仍可导入、预览、确认和删除账号 | src/components/settings/AuthCenterPanel.tsx、AccountCatalogPanel.tsx | 前端目录组件测试；设置页人工检查 |
| 加密凭据 | 原始凭据只在后端短时内存中处理，数据库保存系统凭据库保护的加密内容 | src-tauri/src/accounts/crypto.rs、import.rs | Rust 加密、导入限制和错误路径测试 |
| 账号健康检查 | 仅用户主动触发；禁止重定向、代理、私网地址和响应体读取 | src-tauri/src/accounts/health.rs | Rust endpoint/IP 安全测试 |
| 数据库升级 | 3.18 的 v17 数据库可直接打开；低版本按 v13-v17 顺序迁移 | src-tauri/src/database/schema.rs | 数据库迁移测试 |
| 删除项替代证明 | Prompt、Repo、熔断器等上游删除项必须能指向当前替代组件；无替代证明不得删除 | 对应 src/components/、src-tauri/src/ | 同步审计记录 |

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

rg -n 'AntigravityIcon|antigravity.png|agy|gemini: "Antigravity"' `
  src/components/AppSwitcher.tsx src/components/BrandIcons.tsx `
  src/components/settings/AboutSection.tsx src/config/appConfig.tsx
```

第二条命令的期望是：找到 `UsagePage` 和 `showHeader`，但不应找到 `TabsTrigger value="usage"`。
第三条命令应找到 `AntigravityIcon`、`antigravity.png`、`agy` 和 `gemini: "Antigravity"`，以确认显示品牌、资源与工具管理没有被拆散或回退。

## Windows 发布前人工验收

1. 使用新 EXE 覆盖当前 AIswitch+ 安装，确认卸载项、窗口标题、关于页和图标均为 AIswitch+。
2. 完全退出旧进程后启动新版本，确认任务栏图标正确；若旧固定图标存在，取消固定后重新固定新实例。
3. 确认首页图表按钮始终存在，点击后显示使用统计；设置页不出现重复标签。
4. 确认首页应用切换器显示 Antigravity 正式图标和名称；设置工具更新中的 agy 卡片显示相同图标，且 Gemini 配置仍可用。
5. 对 Grok、OpenCode、Codex、agy 分别检查迁移入口、目录选择和重复迁移。
6. 检查 Codex Store App、Codex CLI 和 `.codex` 历史数据仍正常；不迁移 Store App 本体。
7. 对一个已迁移 CLI 执行升级，确认原默认路径 Junction 和 D 盘目标都保持可用。
8. 确认上游更新只跳转发布页，未下载或安装任何更新。

## 同步记录要求

每次合并上游版本的提交说明或 PR 描述必须包含：

- 上游标签和提交号。
- 本清单中有冲突的条目及最终处理方式。
- 自动验证结果。
- Windows 覆盖安装与 Junction 验收结果。
- 生成的 EXE、MSI 路径和版本。

若本清单新增了 AIswitch+ 定制行为，同一提交必须同时补充对应自动测试或说明无法自动化的人工验收方法。
