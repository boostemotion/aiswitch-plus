# AIswitch+ v4 Windows 构建与目录说明

更新日期：2026-10-30。当前版本 `4.0.21`，开发分支 `codex/v4-upstream-rebuild`。

## 项目与工具

- v4 源码：`D:\b1497\Downloads\aiswitch-plus-v4`；编译时进入此目录。
- `origin`：`https://github.com/boostemotion/aiswitch-plus.git`；`upstream`：`https://github.com/farion1231/cc-switch.git`。
- 本机工具位于 `D:\DevTools\aiswitch`；原生工具位于其中的 `vs-build-tools`，不要作为旧版本缓存删除。
- Rust 由 `rust-toolchain.toml` 固定，pnpm 由 `package.json` 固定；前端依赖使用 `pnpm-lock.yaml`，Rust 使用 `src-tauri/Cargo.lock`。
- `node_modules/`、`dist/`、`src-tauri/target/` 是本机构建产物，不进入源码提交；删除缓存后重新构建可能需要重新获取依赖和打包工具。
- 应用托管的程序目录记录在 `~/.cc-switch/managed-program-dirs.json`；它只记录 CLI 包目录，不记录认证或会话数据。

## 为什么普通终端找不到 cl.exe

本机 `cl.exe` 位于 `D:\DevTools\aiswitch\vs-build-tools\VC\Tools\MSVC\14.44.35207\bin\Hostx64\x64\cl.exe`。普通 PowerShell 不一定有 MSVC 的 PATH、INCLUDE、LIB 和 SDK 环境变量，`vswhere` 也未发现此自定义目录。

构建前在同一子进程中调用 `vcvars64.bat`。只把 `cl.exe` 加入 PATH 不足以配置头文件和链接库，无需因此重装工具链。

## 检查与打包

在 v4 根目录执行：

```powershell
pnpm typecheck
pnpm exec vitest run tests/components/SessionTrashButton.test.tsx tests/components/CodexHistorySettings.test.tsx tests/components/ManagedHomeSettings.test.tsx
cmd /d /c "call D:\DevTools\aiswitch\vs-build-tools\VC\Auxiliary\Build\vcvars64.bat >nul && pnpm tauri build --ci --no-sign --bundles nsis msi -- --locked --offline"
```

`--offline` 要求 Cargo 依赖已缓存；Tauri 打包工具也需事先可用。其他机器请使用实际安装位置的 VS 开发者终端或初始化脚本。

在 `src-tauri` 目录运行废纸篓后端测试：

```powershell
cmd /d /c "call D:\DevTools\aiswitch\vs-build-tools\VC\Auxiliary\Build\vcvars64.bat >nul && cargo test session_manager::trash --lib --locked --offline"
```

产物：

- 程序：`src-tauri/target/release/cc-switch.exe`
- NSIS：`src-tauri/target/release/bundle/nsis/AIswitch+_4.0.21_x64-setup.exe`
- MSI：`src-tauri/target/release/bundle/msi/AIswitch+_4.0.21_x64_en-US.msi`

构建与安装分别进行。运行中的构建输出可能被占用；不要为打包随意结束其他安装位置的应用。直接运行程序仍读取现有产品配置。

## 2026-10-30 本轮验证

- TypeScript 与相关组件 Prettier 检查通过。
- 废纸篓组件 3/3、Rust 废纸篓 4/4 测试通过。
- 前端生产构建、Rust release 编译、NSIS/MSI 打包完成；未自动安装，未发布 GitHub Release。
- NSIS：13,175,139 字节，SHA256 `30F8EB00D9F79A011E84DD3BC4679002381197FF2C04BA667A9EC4CBF4DDE944`。
- MSI：18,145,280 字节，SHA256 `580B1A9773B10A6BBE0BC073108B9AF750477C0246D3EBC2B7EF77A9D7121A3E`。
- 哈希仅对应本轮本地产物；同版本重新构建可能产生不同哈希。

## 同步与发布

源码提交推送至 `origin` 当前 v4 分支；上游更新从 `upstream` 获取，保留共同祖先。旧分支保留作历史参考，不把旧壳层整体合入新版。发布 tag、上传安装包或覆盖默认分支作为独立发布操作。

## 程序安装位置流程

首次安装支持自定义位置的 npm CLI 时，在「应用」页选择目标程序目录。程序安装完成后，AIswitch+ 将 npm 包复制到所选位置，并在原 npm 包目录保留 Junction；`pi` 等原有命令入口继续有效。Oh My Pi 首次安装会强制调用官方 Windows Binary 安装器，并通过 `PI_INSTALL_DIR` 写入所选目录，不走 Bun 全局包安装。后续升级仍使用该 CLI 的官方升级命令，完成后重新检查并恢复托管目录。卸载会验证包名或 `omp.exe` 后删除托管程序目录，数据目录和用户配置单独保留。Oh My Pi 的数据目录迁移在「应用增强」中单独管理。

应用列表将默认命令实际可执行文件解析 Junction 后显示；因此显示的 D 盘路径可能与仍保留在 C 盘的命令入口不同。升级和卸载仍以原命令入口及后端安装探测结果为准。

原生 PowerShell/独立安装器只有在安装器本身支持自定义目录时才能整体迁移；当前界面不会把这类工具显示成可选程序位置。程序迁移与「应用增强」里的数据迁移是两个步骤。
