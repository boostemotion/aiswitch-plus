# AIswitch+ Linux 验证记录

本文件只记录实际执行的 Linux 验证结果；未执行或未验证的项目明确列在“未验证/未执行”中，不视为通过。文档不写死应用版本号，应用与产物版本以 `package.json`、Git 标签和实际构建产物为准；不记录本地敏感路径、密钥、SSH 密码或连接凭据。

## 2026-12-31 Debian 12 NAS 首轮验证

### 环境与存储

- 测试环境：用户 NAS 上的 Debian 12（bookworm）x86_64，glibc 2.36，内核 6.12.95。
- 构建方式：Docker 容器内 `debian:12-slim` 构建；容器层仅短暂使用。
- 显示环境：无 `DISPLAY` / `WAYLAND_DISPLAY`（无桌面环境），系统具备 `Xvfb` 和 `Docker`。
- 存储约束：所有源码副本、缓存、Rust target、构建产物与测试数据均放在 NAS 的 **M2-Temp** 可丢弃工作目录 `aiswitch-linux/` 下（现场挂载路径不在仓库记录）；未写入 `rootfs` 系统盘或 `Important` 共享。根分区净增约 9MB / -1.8MB（Docker 层短暂使用），构建产物位于 M2-Temp `artifacts-linux/`（可丢弃）。
- 发布状态：未发布任何 Linux 正式 Release，未更新 `builds-latest`；`latest-linux.json` 仅为 NAS 上的可丢弃产物。
- 相关队列/任务引用：
  - 首轮 L8：`q-myaf1shp-3e1ca1b2`
  - 复验 L8b：`q-myah2r4b-d223d25e`
  - `.hbs` LF 规范与图标/桌面模板修复：`q-myahyfl1-7b9b0e19`

### 前端

| 项目 | 命令/范围 | 结果 |
| --- | --- | --- |
| 依赖安装 | `pnpm install --frozen-lockfile` | 成功 |
| 类型检查 | `pnpm typecheck` | 成功 |
| 定向测试 | 定向 vitest 6 个测试文件（具体文件以队列日志为准） | 通过 |
| 协作桥接器测试 | `tests/collab/collabWorker.test.ts`（Linux 容器） | 失败 4 项/超时；按用户决定 Linux 协作代理暂不做，本轮未修复、未纳入 |
| 全量前端单测 | `pnpm test:unit` | 未运行 |

### Rust（Linux 容器）

- `cargo check --all-targets --locked --manifest-path src-tauri/Cargo.toml`：**成功**，约 4 分 08 秒，69 warnings，0 error。
- 相关 Rust 测试合计：**85 passed / 0 failed**。

| 测试模块/范围 | 通过数 |
| --- | --- |
| `app_update` | 14 |
| `collab` | 24 |
| `pi_packages` | 10 |
| `rtk` | 7 |
| `billion` | 12 |
| `session_manager::terminal` | 12 |
| `terminal_launch::tests::linux_terminal` | 3 |
| `terminal_launch::tests::session_resume` | 3 |

- `cargo clippy --all-targets`：未运行。

### 打包产物

执行方式：在 Debian 12 NAS 的 M2-Temp 工作副本中执行 `bash scripts/build-linux.sh`（`LINUX_BUNDLES=appimage,deb,rpm`）。

| 产物类型 | 大小（字节） | SHA256 |
| --- | --- | --- |
| AppImage | 122,132,984 | `7713d42ff575b1f0285958bb3b276001776d21214dffdb123a565fe18a57d9a4` |
| deb | 26,949,064 | `ae64b31f268932bf9296fbbbb51392b423352a52879bb541c2a5ba397af072e1` |
| rpm | 26,954,029 | `01608acea90dd23f0ad9ae526def2ad3844cbb435542630ec8f30c8abfd62888` |

- 更新清单：`latest-linux.json`，包含 `platform: "linux-x64"` 的 `appimage`、`deb`、`rpm` 三种 `kind`；SHA256 `784bb1f64442ef35720a4ada9685cccdf693b8d0479be36e833f1f6cd0bc5060`。产物文件名包含版本号，具体版本以 `package.json` 与实际产物为准。
- 产物位置：NAS M2-Temp 下 `artifacts-linux/`（可丢弃）；未上传/未发布到 GitHub Release，未更新 `builds-latest`。

### AppImage 修复过程与品牌对齐

- 首次失败后先补 Linux `bundle.icon`（256/512 图标），AppImage 仍失败。
- 真正根因：由 Windows 同步的 `src-tauri/desktop/cc-switch.desktop.hbs` 带 CRLF，生成的 desktop 文件出现 `Icon=cc-switch\r`，导致 linuxdeploy 匹配失败。
- 修复：在仓库 `.gitattributes` 增加 `*.hbs text eol=lf`（保留已有 `*.sh text eol=lf`），并将工作树桌面模板规范为 LF（任务 `q-myahyfl1-7b9b0e19`）；NAS 副本转为 LF 后 AppImage、deb、rpm 三包全部成功。
- Linux 品牌配置：`src-tauri/tauri.linux.conf.json` 的 `productName` 为 `AIswitch+`，desktop 模板 `Name=AIswitch+`；保留 `identifier` `com.aiswitch.desktop`、二进制名 `cc-switch`、数据目录 `~/.cc-switch` 不变；补充 `icons/256x256.png`、`icons/512x512.png`。
- 未对齐项：Flatpak 下上游 CC Switch 品牌资源未对齐，不在本轮范围。

### Headless 启动冒烟

- 条件：NAS 无图形桌面，使用 `Xvfb` 提供虚拟显示。
- release 二进制（L8 首轮）：在 Xvfb 下成功启动并持续运行直到 timeout（exit 124）。
- AppImage（L8b，`APPIMAGE_EXTRACT_AND_RUN=1`）：在 Xvfb 下成功启动并持续运行直到 timeout（exit 124）。
- 日志可见：AIswitch+ started、数据库迁移到 v35、主窗口已显示；仅有非阻塞的 AT-SPI 警告。
- 结论限制：headless 启动成功仅说明进程可启动并显示主窗口，**不等同于图形桌面交互、托盘/通知/终端/Wayland/NVIDIA 验证**。

### 未验证 / 未执行

- 图形桌面 GUI 交互：核心页面（供应商/模型、会话、用量、MCP、Pi 扩展、设置等）未做桌面实机交互验证。
- 桌面集成：AppIndicator 托盘、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 渲染与窗口交互均未验证。
- 发行版：Fedora 未验证；Debian 上构建出的 rpm 未在 Fedora 安装/运行验证。
- 自动化：GitHub Actions `linux-build.yml` 仅为本地文件，未 push、未手动触发、未远程运行；签名与 `.sig`/自动更新策略未落地。
- Linux 协作代理：按用户决定暂不做（L3 跳过；Worker POSIX 工具白名单/进程组取消/协作页终端未纳入）；`tests/collab/collabWorker.test.ts` Linux 失败 4 项未修复；Windows 侧协作代理不受影响。
- 其他：`cargo clippy --all-targets` 未运行；前端全量 `pnpm test:unit` 未运行；Pi 扩展实际更新、RTK/Billion-context 实际 Linux 文件检测、MCP 实际 Linux 安装/更新与插件接入未实测。
- 发布：Linux 尚未发布任何正式 Release/builds-latest；`latest-linux.json` 与三包仅在 NAS M2-Temp 可丢弃目录。

### Debian 首轮结论口径

- **Linux 编译/打包/headless 已验证**：Debian 12 NAS 上 `cargo check --all-targets --locked` 成功、相关 Rust 测试 85 passed、前端 `pnpm install --frozen-lockfile`/`pnpm typecheck` 与 Linux 容器定向 6 文件通过、AppImage/deb/rpm 三包构建成功、`latest-linux.json` 生成成功、release 二进制与 AppImage 在 Xvfb 下启动冒烟成功。
- **桌面 GUI 未验证**：托盘/通知/真实终端/Wayland/X11/NVIDIA/核心页面交互均待图形桌面环境（后续 Fedora 或桌面环境）验证。
- **暂不做/未验证边界**：Linux 协作代理暂不支持；`collabWorker` Linux 失败未修复；Linux 容器 clippy、Linux 容器全量前端测试、GitHub workflow 远程运行、实际 Linux Pi 扩展更新等未执行（Windows 本机最终验收见下文 L10/L11）。
- **尚未发布**：没有 Linux 正式 Release/builds-latest；当前不宣称 Linux 版已发布或可下载。

## 2026-12-31 L10/L11 最终验收与审查（Windows 本机）

### 任务引用

- L10 最终验收：`q-myai1mdr-89757845`（done）
- L11 只读审查：`q-myaiczvz-e6f6fa89`（done）
- L11 建议修复 1（前端 About 更新提示）：`q-myaij2ic-0bd1eeed`（done）
- L11 建议修复 2（后端 Pi CLI 查找）：`q-myaik6ex-1628d815`（done）

### L10 最终验收结果（Windows 本机）

**差异、版本与文件边界**

- `git diff --check`：0。
- 版本四文件保持一致（保留既有版本，本文不写具体版本号）；`scripts/build-windows.ps1`、`scripts/publish-github-release.ps1`、`.github/workflows/release.yml`、`.github/workflows/ci.yml` 未改；既有 Windows 未提交改动保留；未发现密钥。
- 换行与格式：`.gitattributes` 的 `*.sh` / `*.hbs` LF 规则生效；`cc-switch.desktop.hbs`、`scripts/build-linux.sh`、`.github/workflows/linux-build.yml`、`scripts/generate-linux-manifest.mjs` 均为 LF；`src-tauri/tauri.linux.conf.json` 工作副本为 CRLF 仅触发 Git 提示，JSON 解析正常。

**前端（Windows 本机）**

| 项目 | 命令/范围 | 结果 |
| --- | --- | --- |
| 类型检查 | `pnpm typecheck` | 通过 |
| 定向测试 | 7 个 vitest 文件：`SessionManagerPage`、`OpenTerminalDialog`、`RtkSettings`、`BillionContextSettings`、`AboutSection`、`AboutSelfUpdate`、`collabWorker` | 172 项全部通过 |
| 全量单测 | `pnpm test:unit` | 实际运行 6388 项：6382 passed / 6 failed；6 项均为既有且与 Linux 无关的失败 |

- 既有失败文件：`tests/lib/upstreamUpdate.test.ts`、`tests/components/shell/SidebarToday.test.tsx`、`tests/config/ciWorkflow.test.ts`、`tests/config/localeParity.test.ts`、`tests/lib/registeredCommands.test.ts`。
- 环境区别：Windows 本机定向 7 文件（含 `collabWorker` 通过项）与 Linux 容器定向 6 文件（不含 `collabWorker`，后者 Linux 失败 4 项/超时）是不同环境结果，不能互相替代；Linux 容器未运行全量前端单测。

**Rust（Windows 本机）**

- `cargo fmt --check --manifest-path src-tauri/Cargo.toml`：通过。
- `cargo check --manifest-path src-tauri/Cargo.toml --locked --lib`：通过（63 warnings，0 error）。
- 相关测试：`app_update` 14、`collab` 24、`pi_packages` 10、`rtk` 7、`billion` 12、`session_manager::terminal` 12、`terminal_launch::tests::linux_terminal` 3、`terminal_launch::tests::session_resume` 4（Windows 比 Linux 多 1 个 PowerShell 编码用例）。
- `commands::terminal_launch` 全模块：39 passed / 1 failed；失败为既有无关的 Copilot 测试。
- Linux 容器 `cargo clippy --all-targets` 与全量前端 Linux 单测仍未运行。

**脚本、配置、文档检查**

- `bash -n scripts/build-linux.sh` 通过，`--help` 退出码 0。
- `node --check scripts/generate-linux-manifest.mjs` 与 `--self-test` 通过。
- `.github/workflows/linux-build.yml` YAML 解析通过：仅 `workflow_dispatch`、`contents: read`，只构建并上传 artifact，不发布、不签名、不要求 `.sig`。
- JSON 解析通过；`src-tauri/tauri.linux.conf.json` 的 `productName`/desktop `Name` 为 `AIswitch+`，`identifier` 保留 `com.aiswitch.desktop`、二进制名保留 `cc-switch`；256/512 PNG 图标有效。
- 文档相对链接与口径检查通过；新增 Linux 文档无硬编码当前应用版本号。

**L10 结论**

- 未发现 Linux 阻塞项。
- 遗留风险/待决项：既有前端 6 项失败与既有 Copilot 测试失败；`tauri.linux.conf.json` 工作副本 CRLF（提交后按 `.gitattributes` 规范化）；签名/自动更新/发布策略仍待用户决策；Linux 协作代理按用户决定暂不做。

### L11 只读审查与建议修复

- L11 审查结论：无必须今晚修复的阻塞项；提出两项中低风险建议，均已修复并各自通过验证。
- **建议修复 1（前端 About 更新提示，`q-myaij2ic-0bd1eeed`）**：`AboutSection.tsx` Linux 更新提示改为优先按 `assetKind` 判断；`assetKind` 为 null 时即使 `packageKind` 为 `appimage`/`deb`/`rpm` 也显示 `linuxNoAssetHint`；`packageKind` 与 `assetKind` 不一致时按 `assetKind` 提示。`src/lib/updater.ts`、`UpdateContext.tsx` 过时注释已修正。验证：相关 2 个测试文件 19 项通过（含 `packageKind=appimage, assetKind=null` 与 `packageKind=appimage, assetKind=deb` 组合）。
- **建议修复 2（后端 Pi CLI 查找，`q-myaik6ex-1628d815`）**：`find_pi_cli_on_path` 仅返回可确认由 `node` 执行的 JS 入口，非 JS/无法解析的 wrapper 会跳过并继续扫描后续 PATH/候选；显式 `AISWITCH_PI_CLI` 无法解析时也继续查找真实安装，不遮蔽后续有效 Pi。`collab_worker.js` 未改。验证：`collab` 25 tests、`pi_packages` 10 tests 通过。
- 上述两项修复后仅在 Windows 本机各自任务验证通过，未在 Linux 容器重新运行修复后的测试。

**L11 其他低风险/遗留项**

- RTK/Billion-context 的 `manualInstallHint` 直接展示后端中文（非中文界面使用 fallback 覆盖，低优先级未改）。
- Linux 实际 Pi 扩展更新、RTK/Billion-context 实际 Linux 文件检测未实测。
- 桌面 GUI、AppIndicator 托盘、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 渲染、Fedora 均未验证。
- `linux_rpm_update` 未接线；macOS 安装按钮隐藏为可接受行为变化；Windows 便携版 About 提示可能冗余。
- Linux 协作代理按用户决定暂不做（`collab_worker.js`/协作 JS 查找未纳入本轮，不声称 Rust 与 JS 查找一致）；`tests/collab/collabWorker.test.ts` Linux 失败 4 项未修复。
- `.github/workflows/linux-build.yml` 未 push、未远程运行；未发布 Linux Release；签名/更新策略待用户确认。

### L10/L11 最终结论口径

- **已验证**：Windows 本机 `git diff --check`、`pnpm typecheck`、定向 7 文件 172 项通过、全量前端执行结果 6382 passed / 6 failed（6 项既有无关失败）、Rust fmt/check、相关 Rust 测试与脚本/YAML/JSON/图标/文档检查；Debian 12 NAS 编译/打包/headless 结果沿用前文。
- **未验证**：Linux 桌面 GUI 交互、托盘/AppIndicator、D-Bus 通知、真实终端窗口、XDG autostart、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 渲染、Fedora；Linux 实际 Pi 扩展更新/RTK/Billion-context 检测；Linux 容器 clippy 与全量前端单测；GitHub workflow 远程运行。
- **暂不做/未发布**：Linux 协作代理暂不支持；Linux 尚未发布任何正式 Release/builds-latest，三包与 `latest-linux.json` 仅在 NAS M2-Temp 可丢弃目录；签名与自动更新/发布策略待用户决策。
