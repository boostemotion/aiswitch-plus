# AIswitch+ v4 Windows 构建与目录说明

更新日期：2027-01-01。当前源码基于官方 `4.0.65` 主线，主分支 `main`。AIswitch+ 在已发布的上游同号版本之后使用 build metadata 补丁位（`x.y.z+N`，当前内部版本 `4.0.65+7`），显示版本、Git 标签与安装包资产使用对应四段写法（当前 `4.0.65.7` / `v4.0.65.7` / `AIswitch+_4.0.65.7_x64-setup.exe`）；fork 补丁位独立单调递增。旧 `4.0.58+N` 与四段显示版本（如 `4.0.58.10`）仍保留升级兼容。以下旧版本安装包路径仅记录历史构建，实际产物以 `src-tauri/target/release/bundle` 当前输出为准。

- 当前 `4.0.65.7`（内部 `4.0.65+7`）待构建发布，为 `4.0.65.6` 的补丁版：修复 Goal Worktree 并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`，新鲜空/半写锁等待视为占用、旧空锁可回收，避免并行完成时状态更新丢失/任务卡 `running`；新增回归测试；默认 shared 模式行为不变）、修复 M5 deadline 测试 fixture 与 macOS `pi_packages` canonicalize 测试兼容、CI 测试稳定性修复；上游基线保持 `4.0.65`，桥接器 `1.18.1` / Skill `1.13.0`（Skill 文案未更新 Goal/M5 说明）。
- 本轮 Windows 安装包尚未构建；实际安装包大小/SHA-256 等待构建完成后记录，本文件不预填安装包 hash。
- 上一轮 `4.0.65.6`（内部 `4.0.65+6`）已发布（commit `31c75093a`），包含 Goal Worktree 并行模式（M5）、定价统计修复（`group/auto-*` 网关别名 canonical 匹配与启动回填）、CI 修复（Clippy 13 项、dead Tauri commands 清理、`ci.yml` 对齐、前端测试/格式化/语言包修复）、4.0.65.5 已有的 Linux 独立适配首轮、用量项目/会话统计、模型元数据刷新、Goal M1–M4；桥接器 1.18.0 / Skill 1.13.0。其 CI Run `53022096625` 暴露的 3 项问题已在 4.0.65.7 修复，待推送后新 CI 确认。
- 上一轮 `4.0.65.5`（内部 `4.0.65+5`）已发布（commit `4f281c97a`），包含用量统计按项目/会话细分（schema v35）、Pi/OpenCode 模型元数据按精确 ID 自动刷新、固定会话默认展开修复、Linux 独立适配首轮、Goal M1–M4、桥接器 1.17.0 / Skill 1.13.0。
- 更早的 `4.0.65.4`（内部 `4.0.65+4`）包含协作代理角色细分与确定性路由（桥接器/Skill 1.13.0、角色库 v2 自动迁移）、固定会话交互与模型搜索、设置 → Pi 扩展管理、MCP 批量版本检测与更新、Windows Codex npm 修复和配置复制修复。

## 2026-12-12 多核安装包构建

上一版 Windows 安装包为避免 Rust 链接阶段内存不足，实际使用的是 `CARGO_BUILD_JOBS=1` 和 `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`，因此主 crate 的 Release 编译大头基本落在少量线程上。机器已增加 12.8 GB `H:` 页面文件，当前提交限制约 36 GB，不再需要长期维持单作业配置。

本地 Windows 打包统一使用 `scripts/build-windows.ps1`。默认使用 6 个 Cargo 作业和 8 个 Release codegen units，并设置 `CARGO_INCREMENTAL=0`；两者分别控制依赖 crate 并行编译和主 crate 的 LLVM 并行生成，和只设置 `CARGO_BUILD_JOBS` 不同。脚本还传入 `--no-binary-patching`，避免 Tauri 为每种安装器原地改写已编译 EXE；本项目当前不生成 updater artifacts，未签名本地包不需要该二进制标记。完整构建仍会重新生成前端，而前端资源会嵌入 Rust 主程序，所以无源码变化时优先使用 `build:bundle`，不要再触发主 crate 和 ThinLTO。

```powershell
# 源码或前端有变化：完整编译并生成 NSIS
pnpm build:installer

# 同一份已编译产物需要重新打安装包：不编译、不重建前端
pnpm build:bundle
pnpm build:bundle:all

# 完整构建时同时生成 NSIS 和 MSI
pnpm build:installer:all

# 完整构建时只生成 MSI
pnpm build:installer:msi
```

`build:bundle` 使用 `tauri bundle` 读取已有 Release EXE，只生成安装器；源码、前端资源或 Rust 代码变化后必须先运行 `build:installer`，否则安装包仍包含上一份二进制。实测同一份二进制重新生成 NSIS 安装器约 17 秒；同时生成 NSIS 与 MSI 约 26 秒。

所有 `build:installer*` 和 `build:bundle*` 命令在本地打包成功后默认发布两个通道：

- 正式通道使用版本标签 `v<版本>`（例如 `v4.0.65.5`；旧 `+N` 版本按显示版本生成标签，如 `v4.0.58.1`），每个版本保留独立 Release 和安装包；GitHub 的最新正式 Release 同时承载 `latest.json`。
- 兼容通道继续更新 `builds-latest`，但将其标记为预发布兼容镜像，供仍使用旧更新地址的已安装客户端升级迁移。新版更新器读取 `https://github.com/boostemotion/aiswitch-plus/releases/latest/download/latest.json`，再按清单中的版本标签下载正式 Release 资产。

发布脚本会先创建或更新正式 Release 并将其设为 Latest，再更新兼容镜像；安装包、`<文件名>.sha256` 和 `latest.json` 会一起上传。兼容清单里的下载地址必须指向 `builds-latest`，正式清单里的下载地址必须指向当前 `v<显示版本>`；版本或地址不匹配时脚本会在上传前失败。脚本从 `GITHUB_TOKEN` 或本机 git credential helper 获取凭据；认证失败时构建命令返回失败，避免把“本地成功、远程未上传”误报为完成。只做本地验证时向脚本传 `-NoPublish`。
脚本接受 `-Jobs`、`-CodegenUnits` 和 `-VcVars` 覆盖默认值。直接调用时可用：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-windows.ps1 `
  -Bundle all -Jobs 8 -CodegenUnits 8 -Offline
```

实测本机从原配置的 Release 编译 11 分 47 秒降到并行冷构建约 4 分 30 秒；改动后的单次 NSIS 完整构建总耗时约 3 分 48 秒，其中 Release 编译约 3 分 22 秒。峰值提交内存约 25.4 GB，物理内存最低约剩 3.2 GB，页面文件使用率约 5.6%，未接近 OOM。NSIS 和 MSI 本身是两个安装器打包任务，Tauri 会顺序执行，无法通过增加 CPU 线程合并；只需要 NSIS 时不要同时打 MSI。`pnpm build` 与 `pnpm tauri build` 仍保留上游默认行为。

## 2026-12-11 的 4.0.52 构建

上游同步合并提交为 `098d193`，版本号、Cargo 和 Tauri 配置均为 `4.0.52`，产品名继续使用 `AIswitch+`。

- 验证：TypeScript、Prettier、rustfmt、`cargo check --locked --offline` 均通过；全量前端测试排除依赖 `bash` 的 CI 工作流夹具后为 383 个测试文件、5230 项全部通过。当前 Windows 环境没有可直接执行的 `bash`，该 33 项 CI 夹具中有 28 项在调用外部 `bash` 时失败，其余 5 项通过；这不是应用功能回归。
- Rust 定向回归：OpenCode 会话删除 18/18、模型列表与模型能力 39/39 通过。
- 构建命令：`vcvars64.bat` + `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`、`CARGO_BUILD_JOBS=1`，执行 `pnpm exec tauri build --ci --no-sign --bundles nsis msi -- --locked --offline`。Release 编译约 11 分 47 秒，NSIS 和 MSI 均完成。
- Release EXE：`src-tauri/target/release/cc-switch.exe`，56,704,512 字节，产品名 `AIswitch+`，文件/产品版本 `4.0.52`，SHA-256 `CA47E7EE5307B641CDF8AB20DFDA907B6AC7B1A056660887B5E17CF53BD08577`。
- NSIS：`src-tauri/target/release/bundle/nsis/AIswitch+_4.0.52_x64-setup.exe`，16,204,800 字节（15.45 MiB），文件/产品版本 `4.0.52`，SHA-256 `455FEC8F29FE99A52107752F8EC65288AF93A1F233A9A3CB8742B29830E61EC2`。
- MSI：`src-tauri/target/release/bundle/msi/AIswitch+_4.0.52_x64_en-US.msi`，21,843,968 字节（20.83 MiB），生成的 WiX 元数据为产品名 `AIswitch+`、版本 `4.0.52`，SHA-256 `272F53DA3C1408288A16382C1D7FC0C3F7D8D6679CA2F490A02C68B995A4E6BE`。
- 构建日志：`src-tauri/target/windows-build-4.0.52.log`。三份产物均未签名、未覆盖安装、未创建 GitHub Release。直接运行 EXE 会读取当前用户配置；本轮未把自动启动结果当作隔离界面验收。

## 项目与工具

- v4 源码：`D:\b1497\Downloads\aiswitch-plus`；编译时进入此目录。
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
pnpm exec vitest run tests/components/SessionManagerPage.test.tsx tests/components/SessionReader.test.tsx tests/components/SessionItem.test.tsx
pnpm build:installer:all
```

`--offline` 要求 Cargo 依赖已缓存；Tauri 打包工具也需事先可用。其他机器请使用实际安装位置的 VS 开发者终端或初始化脚本。

在 `src-tauri` 目录运行废纸篓后端测试：

```powershell
cmd /d /c "call D:\DevTools\aiswitch\vs-build-tools\VC\Auxiliary\Build\vcvars64.bat >nul && cargo test session_manager::trash --lib --locked --offline"
```

产物：

- 程序：`src-tauri/target/release/cc-switch.exe`
- NSIS：`src-tauri/target/release/bundle/nsis/AIswitch+_<版本>_x64-setup.exe`
- MSI：`src-tauri/target/release/bundle/msi/AIswitch+_<版本>_x64_en-US.msi`

构建与安装分别进行。运行中的构建输出可能被占用；不要为打包随意结束其他安装位置的应用。直接运行程序仍读取现有产品配置。

## 2026-12-09 的 4.0.47 Pi MCP 启动同步修复

- 根因：数据库中的 Pi MCP 开关有效，但 `D:\AI\PI\mcp.json` 被重写成空对象；Pi 1.8.0 的 `pi mcp list --json` 因而返回 0 个服务器。
- 修复：AIswitch+ 启动时对 Pi 做一次幂等 MCP 补投影，仅处理已勾选服务器，保留 Pi 自有字段与未管理条目；失败只记日志。现场已恢复并验证 `AI_Memory`、`context7`、`rea` 三个服务器全部 `connected`，错误数为 0。
- 校验：`cargo check --manifest-path src-tauri/Cargo.toml --locked` 为 0 错误（54 条仓库既有警告）；MCP Pi 定向测试 4 项通过；`pnpm typecheck`、单文件 rustfmt 与 `git diff --check` 通过。
- Windows x64 NSIS/MSI 构建成功，未签名、未覆盖当前运行版本。Release EXE：57,380,864 字节，版本 `4.0.47`，SHA256 `1A8886BB11A245CAC50C0423E9117C89B91BBF58A8279567B40548C46F2398D4`。
- NSIS：16,151,098 字节，SHA256 `1923899313A9A1035B23A72E493622A20C357BB7B89E8681DCD47417CD2E92B8`。
- MSI：22,167,552 字节，SHA256 `841DC415EB9468CD5EE3BE96613D9A659DE82E2CAC9A22115F1E818BC564464C`。

## 2026-12-05 的 4.0.47 移除插件市场构建

- 独立插件页、设置页插件市场、前端查询与写操作、Rust `plugin_manager`、CLI 市场命令及测试夹具已移除；应用增强保留 Claude Code / Codex 的插件目录 Junction 迁移与改迁。
- 官方 Codex 运行时五个插件目录保留；Claude 未安装插件，旧市场 `cache`、`marketplaces` 目录和两份市场目录缓存已清理；OpenCode、Hermes、Pi、Oh My Pi 的 RTK 文件均保留。
- 校验：`pnpm typecheck`、`pnpm format:check`、语言包/能力表/AGY 定向前端测试 74 项、Rust 应用能力表测试 1 项通过；`cargo check --manifest-path src-tauri/Cargo.toml --locked` 为 0 错误（54 条上游既有警告）；`git diff --check` 通过。
- Windows x64 NSIS/MSI 构建成功，产物未签名、未覆盖安装、未发布 GitHub Release。当前运行中的旧版仍来自 `D:\AIswitch+\cc-switch.exe`。
- Release EXE：57,424,384 字节，版本 `4.0.47`，SHA256 `C7E13660D63C0DF28AE141020D82FE9068ADC3F32C743B3D3DF710AAF0EC88CE`。
- NSIS：16,144,801 字节，SHA256 `2655C5D23091D6E6CAE0A8B56454E50B2500A0E80B54021425EEEFB790FA5F4B`。
- MSI：22,188,032 字节，SHA256 `F7DCFB28DA3AEBC9088EA72FDED9B7F7D9D9CC18FCF43AF2269002290453FCF4`。

## 2026-12-05 的 4.0.47 会话直接打开终端构建

- 会话列表行与阅读页提供“在终端中恢复”：Windows 读取“设置 → 通用 → 首选终端”的 `cmd`、`powershell` 或 `wt`；直接打开终端、进入会话记录的项目目录并执行恢复命令，项目目录或命令失败时窗口保持打开。
- Windows 后端把项目目录和命令编为 UTF-16LE PowerShell 脚本并经 `-EncodedCommand` 启动，避免中文路径、单引号、`&` 和 `;` 被 `cmd.exe` 二次解释。macOS/Linux 分支保持原有行为。
- `pnpm typecheck` 通过；会话页、阅读页和行组件 64 项测试通过；PowerShell 路径转义/编码 2 项 Rust 测试通过；`cargo check --lib --locked -j 1` 通过（0 errors）。新 Release EXE 已实际启动并保持响应。
- 构建使用 `vcvars64.bat` 和 `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`、`CARGO_BUILD_JOBS=1`；前端生产构建、Release 编译、NSIS 与 MSI 全部完成。产物未签名、未覆盖安装现有版本、未发布 GitHub Release。
- Release EXE：55,471,104 字节，版本 `4.0.47`，SHA256 `9EE8AFB4E97B50B93FBE4583456AEB828D9F10F233FFCF3555C26178F84489D4`。
- NSIS：15,870,946 字节，SHA256 `755EA3DB0005D7FC259D0D9E460CB83321DB30931C08E2F3FEE6D48836AEDC31`。
- MSI：21,508,096 字节，SHA256 `C139567B558F9235238B431596B2C683CD620D0FE7F2422A549109232C9BB5F6`。

## 2026-12-05 的 4.0.47 OMP 检测修复

- Oh My Pi 的独立安装位于用户选择目录时，应用启动后可能仍继承过期 PATH。工具搜索路径现在会读取 `managed-program-dirs.json` 的 OMP 记录，仅在保存目录仍有 `omp.exe` 时加入探测候选。
- 本机布局：本体与数据在 `D:\AI\oh-my-pi`，启动器 `D:\AI\oh-my-pi\program\omp.exe`。修复后自动探测、安装列表、升级锚点和会话启动器共用这个候选位置；OMP 自升级子进程也会把同一目录放到 PATH 首位。实际从 `18.16.0` 升级到 `19.4.4` 成功。
- 新增 Windows 回归测试直接调用 `build_tool_search_paths("omp")` 并确认保存目录出现；已通过。前端 64 项测试、TypeScript、Prettier、Rust 库编译均通过。
- NSIS 覆盖安装到 `D:\AIswitch+` 成功；运行中程序为 `4.0.47`。WebView 在此机器的 UI Automation 中读取会卡住，界面目测仍以用户实际打开应用为准。

## 2026-12-02 的 4.0.47 构建

- 使用上方 MSVC 子进程和离线 Tauri 命令构建成功；前端生产构建、Rust Release 编译、NSIS 与 MSI 打包全部完成。默认 16 CGU 首次在本机 LLVM 阶段触发 OOM，随后以 `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`、`CARGO_BUILD_JOBS=1` 降低峰值后构建成功。
- EXE、NSIS 的产品名均为 `AISwitch+`，产品版本和文件版本均为 `4.0.47`；全部产物未签名。
- Release EXE：55,518,720 字节，SHA256 `50870FE81F9448157465BC076C505C5CE70C0612E6497ED0A9C1A8D132C924FF`。
- NSIS：15,916,987 字节，SHA256 `D681F0554ED27C4A71B4F37EEC4E32CBBE29218024BF0FF230D0822BFCE38173`。
- MSI：21,520,384 字节，SHA256 `B8088027E9D6973511E5DE37E890BC106150EA2EA08F11DE5FD4D86E04F0575B`。
- 本轮构建包含官方 `4.0.47` 全部更新、六项 Plus 功能、可移植会话恢复命令、模型能力自动匹配，以及 Claude、Codex、Gemini、Pi、Hermes 的统一供应商共享与现有卡片复制入口。本轮未自动安装、未覆盖现有安装、未发布 GitHub Release。

## 2026-11-07 的 4.0.26 Hermes 迁移构建

- 使用上方 MSVC 子进程和 `pnpm tauri build --ci --no-sign --bundles nsis msi -- --locked --offline` 构建成功；前端生产构建、Rust Release 编译和两种安装器均完成。
- EXE 产品名 `AIswitch+`，产品版本和文件版本均为 `4.0.26`。安装包未签名、未执行安装、未发布 GitHub Release。
- NSIS：14,155,285 字节，SHA256 `676EC927EA966ED6CF7A30CD6C28807E76C7A742C5A2CED9D696ACD3149166BF`。
- MSI：19,550,208 字节，SHA256 `BB1979A38F058DEE1AADDE2A53B0890D927D8CE3F86650B4B4C4479785620EF7`。
- Release EXE：51,574,272 字节，SHA256 `E1AEC641599F45E7C9D225951FB166048E6189C0FACD1C1236D69F72F82723B2`。
- 本轮包含 Hermes Local Home + Roaming Desktop 整体迁移、内部 Junction 重建、运行进程检查和设置持久化修复。

## 2026-11-06 的 4.0.26 构建验证

- 合并官方 `v4.0.25`、`v4.0.26` 及其后续主线后，`pnpm typecheck`、Rust 格式检查和 `git diff --check` 通过；前端完整测试 287 个文件、3,622 项通过，Rust 库测试 4,482 项通过、15 项忽略。
- Windows x64 NSIS/MSI 构建成功，程序产品名 `AIswitch+`、产品版本和文件版本均为 `4.0.26`。安装包未签名、未安装覆盖当前版本、未发布 GitHub Release；真实账号、迁移、升级保持位置和覆盖安装仍需单独验收。
- NSIS：14,161,186 字节，SHA256 `023F929F08F0A3A317089B6BE7AA329580C73607DC34A4E1024C624E05E1C999`。
- MSI：19,566,592 字节，SHA256 `C01D98CD7303918954D44C56E2A52D75C379728313B377C10B3B275AE9F4CFBC`。

## 2026-11-01 的 4.0.23 构建验证

- 官方 `v4.0.23` 合并后，TypeScript 类型与 Rust 格式检查通过；前端完整测试 276 个文件、3,494 项通过；Rust 隔离目录完整库测试 4,316 项通过、12 项忽略，包含 Claude/Codex YOLO、数据迁移和废纸篓回归。
- Windows x64 NSIS/MSI 构建成功，程序产品名 `AIswitch+`、产品版本和文件版本均为 `4.0.23`。安装包未签名，未覆盖安装、未发布 GitHub Release；真实账号、数据迁移、升级与覆盖安装仍需单独验收。
- NSIS：13,431,032 字节，SHA256 `6D6BC2CCB815EAC8F281DEF2D8F43F9C6613B31C970B00A523A7A7975EC96640`。
- MSI：18,509,824 字节，SHA256 `AC59FF4185781F676285473515C6DDD482CBCC0C375E9610AE32072FB80C99D3`。

## 2026-11-01 的 4.0.21 构建验证

- `pnpm typecheck`、Rust 格式检查、`git diff --check` 通过；上游提醒与应用页测试 63 项通过，上游说明界面测试单独重跑通过，Oh My Pi 本机完整查询检测到 `18.14.2`，受管路径兜底测试通过。截图中漏检的具体触发条件未复现。
- 使用上方 MSVC 环境及 `pnpm tauri build --ci --no-sign --bundles nsis msi -- --locked --offline` 构建 Windows x64；NSIS/MSI 均生成且未签名，随后本机已运行新构建；未发布 GitHub Release。测试和构建不代表已完成真实安装器、升级或整体迁移验收。
- NSIS：13,140,986 字节，SHA256 `4933AE3B54AB57CC01CFC59EB6A673E2F78289C6C827514C3F730C9A096FFD5F`。
- MSI：18,173,952 字节，SHA256 `2D03CEC4FEA4C1EE9FE06452FEF3F0D85EDB0EADD64FA0162F42DBB0B13BA309`。

## 2026-10-30 本轮验证

- TypeScript 与相关组件 Prettier 检查通过。
- 废纸篓组件 3/3、Rust 废纸篓 4/4 测试通过。
- 前端生产构建、Rust release 编译、NSIS/MSI 打包完成；未自动安装，未发布 GitHub Release。
- NSIS：13,175,139 字节，SHA256 `30F8EB00D9F79A011E84DD3BC4679002381197FF2C04BA667A9EC4CBF4DDE944`。
- MSI：18,145,280 字节，SHA256 `580B1A9773B10A6BBE0BC073108B9AF750477C0246D3EBC2B7EF77A9D7121A3E`。
- 哈希仅对应本轮本地产物；同版本重新构建可能产生不同哈希。

## 同步与发布

源码提交推送至 `origin/main`；上游更新从 `upstream` 获取，保留共同祖先。`origin` 只保留 `main`，旧实验分支不再发布；历史提交仍保存在本地 refs 中，但不作为新版构建依赖。Windows 构建默认发布独立 `v<显示版本>` Release，并同步更新 `builds-latest` 预发布兼容镜像；签名资产和多平台 GitHub Release workflow 仍是独立发布流程。

## 程序安装位置流程

首次安装支持自定义位置的 npm CLI 时，在「应用」页选择根目录，建议位置为 `D:\AI`，程序目标为 `<根目录>\<工具名>\program`。npm 包安装后复制到目标，原包路径保留 Junction；Oh My Pi 使用官方 Windows Binary 安装器和 `PI_INSTALL_DIR`。数据目录仍需单独处理，DeepSeek 的自动目录名当前为 `dsh`。

应用列表将默认命令实际可执行文件解析 Junction 后显示；因此显示的 D 盘路径可能与仍保留在 C 盘的命令入口不同。升级和卸载仍以原命令入口及后端安装探测结果为准。

升级流程尝试记录和恢复托管程序位置，但各工具官方更新器尚未完成端到端验收；不要假定更新后路径一定保持。MiniMax Code、Kimi Code 目前没有首次安装选址入口。程序选址与数据迁移是两个步骤，不构成整体迁移；详细范围及危险布局防护见[Windows 特色清单](../AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)。
