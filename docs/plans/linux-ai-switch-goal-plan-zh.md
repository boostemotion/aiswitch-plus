# AIswitch+ Linux 版今晚 Goal 模式推进计划书

- 计划日期：2026-12-31
- 执行窗口：2026-12-31 00:15–07:00（Asia/Shanghai）
- 测试环境：用户 NAS 上的 Debian 12（x86_64）；后续正式目标为 Fedora
- 工作区：`D:\b1497\Downloads\aiswitch-plus`
- 生成依据：`docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md` 与现有静态调研。**本计划为初始计划快照（计划形成时任务尚未执行，不宣称任何 Linux 构建、启动或功能已经验证通过）；执行结果与最终验证状态见 [Linux 验证记录](../maintenance/linux-validation-zh.md)**
- 约束：本文件仅为计划；不改源码、测试、版本四文件、构建脚本或工作流；不构建、不 commit/push/发布；不写入任何密钥、SSH 密码、私钥、API Key 或连接信息

## 1. 目标与非目标

### 1.1 总目标

把 AIswitch+ Linux 版（Debian 12 先行验证、Fedora 后续适配）推进到以下阶段目标：

1. **可编译**：修复已知的非 Windows 编译阻断，在 Linux 环境实际执行 `cargo check` 并记录结果。
2. **可打包**：具备独立的 Linux 构建/发布脚本与本地/CI 工作流准备，支持 AppImage、deb、rpm 产物和 Linux 更新清单字段方案。
3. **可启动**：在 Debian NAS 条件允许时完成 headless/Xvfb 启动冒烟；无法进行的图形桌面验证明确标注边界。
4. **共享核心功能可用**：会话、用量、MCP/Pi 扩展、供应商/模型、协作代理等跨平台功能在 Linux 上具备代码路径与测试验证计划；已有缺口（CLI 查找、终端一键启动、Worker 工具白名单、RTK/Billion-context 安装 UX、更新策略）完成代码修复或明确阻塞。
5. **Linux 专属项有明确结果**：每项要么有代码/脚本产出和验证记录，要么明确标为需 NAS、需图形桌面/Fedora、需用户授权或次日继续，不留下含糊结论。

> 注意：以上是“阶段目标”，不要求今晚全部完成，也不把“代码改完”写成“Linux 已验证”。

### 1.2 非目标

- **不迁移 Windows 专属项**：不实现安装位置迁移、CLI 数据目录迁移、Junction、NSIS/MSI/PowerShell 构建发布脚本、Windows 注册表自启动、Windows 托盘/任务栏/窗口修复、Windows PowerShell/CMD 终端与 `taskkill`/`CREATE_NO_WINDOW`、`APPDATA`/盘符/`.exe`/`.cmd`/`where.exe`、Codex Windows npm 平台包/EPERM 修复、Magpie/回环网关修复、Defender/UAC/签名、RTK winget 自动安装、Billion-context Windows 候选路径、Windows 沙箱等。完整清单见 [`AISWITCH_PLUS_FEATURES_LINUX_ZH.md`](../AISWITCH_PLUS_FEATURES_LINUX_ZH.md)。
- **不追求一晚完成全部 Fedora 适配**：Fedora 的 rpm/dnf、Wayland/NVIDIA、AppIndicator、D-Bus、SELinux、桌面终端等列在后续 backlog。
- **不主动发布正式 Release**：不推 tag、不发布 GitHub Release、不发布安装包；除非用户后续明确要求并授权。
- **不破坏现有 Windows 功能与未提交改动**：工作区已有大量未提交 Windows 侧改动（包括按项目/会话用量统计、模型限制刷新等；版本号以 `package.json` 为准，不修改版本四文件）。Linux 工作必须保留无关改动，禁止 `git reset --hard`、`git checkout -- .`、`git clean` 等破坏性操作。
- **不把 NAS 当重要存储**：NAS 只做可丢弃测试环境；源码与最终成果仍以 Windows 工作区和 GitHub 为准。
- **不把凭据写入任何位置**：密钥、SSH 密码、私钥、API Key、token、连接信息不得写入仓库、计划书、任务简报、构建产物或日志。

## 2. 今晚 Goal 模式运行规则（必须可照着执行）

### 2.1 时间窗与截止语义

- 开始时间：**2026-12-31 00:15（Asia/Shanghai）**，以主 Agent 实际开始执行为准。
- 派发截止线：**07:00（Asia/Shanghai）**。07:00 是“不再派发新任务”的截止线，不是强杀线。
- **07:00 前**：主 Agent 可继续按依赖选择并派发当前任务；建议在临近截止时只启动短任务或当前最后一个任务。
- **到达或超过 07:00**：
  - 不再派发任何新任务（不 `enqueue`、不 `send`、不 `queue retry`、不追加新任务）。
  - 若仍有正在运行的子代理：不取消、不强杀，等其完成唤醒后只做结果汇总并停止。
  - 若此刻没有运行中的子代理或队列为空：直接汇总并停止，不为了“跑到 07:00”而虚构额外任务。
- **防止 07:00 后自动派发**：默认采用“一次只入队当前一个任务”的串行方式，不预先入队后续 pending 任务。这样当前任务完成后不会触发队列自动派发下一项，主 Agent 可在唤醒回合先检查时间，再决定是否派发下一项。若因任何原因队列中仍有 pending 且临近/超过 07:00，应在 07:00 前只取消 pending 条目（`queue cancel --id <pendingQueueId>`），不取消正在运行的条目。
- **需要用户选择/决策的事项**：遇到需要用户做选择/决策的地方**直接跳过并记录为待确认**，不等待用户实时回复、不猜测用户决定、不反复重试；继续推进不依赖该决策的其他可执行任务，并在最终汇报中列出“待确认事项”。

### 2.2 每轮执行流程

1. **对账**：运行协作桥接器的 `queue list`（命令按当前协作配置，如 `node "<bridge>" queue list --project "<repo>"`），确认项目已激活且为 `queue` 模式；核对前序状态、当前运行项与时间。
2. **选择任务**：按第 4 节依赖顺序只选择当前一个可执行任务（默认独占串行；只读 `explore`/`reviewer` 可并行，但今晚为控制截止线默认串行）。
3. **写任务简报**：在项目根写入 `.aiswitch-collab-task.md`，必须包含：领域、角色、前置依赖、目标、允许路径、禁止路径、关键文件/模块、验收命令及通过标准、是否需要 NAS/桌面/GitHub、预计耗时、保留未提交改动与不 commit/push 约束。
4. **入队/派发**：使用 `enqueue`（及已有的 `--role`、`--write`/`--read-only`、`--task-file` 参数；具体以桥接器帮助为准）派发当前任务；如当前队列不适用则用 `send`。入队后删除简报文件（桥接器已保存快照）。**不要一次性把 L0–L12 全部入队。**
5. **结束回合**：汇报 task ID、job ID、queue ID、预计耗时后立即结束回合；主 Agent 不 sleep、不轮询、不等待、不自行改代码、不自行跑验收、不审查 diff。
6. **完成唤醒后**：
   - 先 `queue list` 对账；
   - 记录任务 ID、queue ID、job ID、状态、结果摘要、验收输出/日志路径；
   - 检查时间与剩余窗口；
   - 若未到 07:00 且下一步可执行，回到步骤 2；否则按 2.1 停止或汇总。
7. **不修改本计划书作为进度文件**：进度以协作队列、job 日志和主 Agent 运行记录为准；避免多个 Worker 并发修改同一份计划/状态文件。需要回写仓库状态时由 `coder-docs` 任务在独立文件中完成。

### 2.3 失败与异常处理

- 单任务失败：记录失败原因、错误输出与日志路径；按任务说明判断是否属于可重试的环境抖动：
  - 允许**手动重试一次**（`queue retry --id <queueId>`），同一任务最多重试一次；
  - 重试仍失败，或属于代码/设计问题，则标记 `failed`，不再无限重试；
  - 依赖该任务的后续任务标为阻塞/跳过（不自动派发）。
- 失败修复：主 Agent 不直接改代码；若在 07:00 前并有时间，可按领域另派修复任务（写出失败证据和范围），否则记录为次日任务。
- 阻塞：遇 NAS 无法连接、未授权传输/SSH、M2-Temp 不可用、缺少桌面环境、GitHub 推送权限/签名缺失等，立即记录具体阻塞原因并跳到下一个互不依赖的可执行任务；不得反复尝试登录、猜测凭据或把临时目录改到 NAS 系统盘。
- 需要用户选择/决策：直接跳过该事项并记录为“待确认”，说明需要用户决定的具体选项/影响；不中止其余可执行任务，不反复询问/等待，也不自行替用户做决定。若整项任务必须依赖该决策，则将任务标记为 `blocked`（待确认）并继续下一个独立任务。
- 超时/长时间任务：为 NAS 构建命令设置合理超时（如命令级 `timeout`），并在任务简报中写明时间盒；仍以 07:00 派发截止线和“最后一个子代理完成后停止”为准。
- 工作区保护：任何 Worker 开始前先查看 `git status --short` 与相关文件 diff，只改允许路径；发现冲突或需要改禁止路径时停止并报告，由主 Agent 另派对应角色。

### 2.4 角色与协作规范

- 领域路由：前端改动 `coder-frontend`；Rust/后端/桥接 JS `coder-backend`；文档/README/发布资料 `coder-docs`；构建执行/产物验证 `builder`；验收/测试 `verifier`；只读调研 `explore`；代码/diff 审查 `reviewer`。
- 注意当前协作能力：`builder` 负责构建测试与产物验证，不编辑源码/脚本；需要编写 Linux 构建脚本或 workflow 时，由 `coder-backend` 在明确允许 `scripts/**`、`.github/workflows/**` 的任务内完成，再由 `builder` 执行构建。
- 混合领域（如前后端同改）必须优先拆成依赖有序的独立任务；只有简报明确写明“真正跨领域强耦合、难以拆分”时才使用 `coder` 兜底。
- 所有任务默认**不 commit、不 push、不发布**，仅在 Windows 工作区留下修改；主 Agent 汇总时列出未提交文件清单。

### 2.5 主 Agent 进度记录模板

主 Agent 运行记录至少包含以下字段（可放在会话内记录，不强制写入仓库）：

| 时间 | 任务 ID | 角色 | queue ID | job ID | 状态 | 结果摘要 | 验收/日志路径 | 后续动作 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 00:15 | L0 | explore | 待填 | 待填 | 待开始 | — | — | — |

状态取值：`pending` / `running` / `done` / `failed` / `blocked` / `skipped`（与桥接器队列状态对齐；`blocked` 用于等待外部条件的任务说明；`待确认` 用于需要用户选择/决策、按规则跳过并留待后续确认的事项）。

## 3. 平台范围与架构决策

### 3.1 平台边界

- **共享核心能力**：会话历史与废纸篓、本地重命名与子代理/协作 Worker 隐藏、按项目/会话用量统计、MCP 管理与 npm MCP 更新、Claude/Codex/OpenCode/Pi 等供应商与模型配置、模型能力自动匹配、Pi 扩展管理、协作代理（固定 Pi Worker/角色库/队列/路由/固定会话/主备模型与思考档位）、完成通知、YOLO、统一供应商复用与配置复制、工具日志、官方继承能力等。Linux 目标支持，但今晚完成代码修改后仍须区分“代码完成未验证”和“Linux 实机已验证”。
- **Linux 专属设计**：AppImage/deb/rpm 打包与发布、XDG 路径/权限、XDG autostart、AppIndicator 托盘、D-Bus 通知、`xdg-open`、Wayland/X11/NVIDIA/WebKitGTK 渲染、Linux 终端列表与一键启动、POSIX 进程组/信号终止、POSIX Shell 工具白名单、Pi/Codex/Claude/OpenCode CLI 查找、Linux 更新策略、文件系统废纸篓/恢复。
- **明确不做 Windows 专属项**：见 [`AISWITCH_PLUS_FEATURES_LINUX_ZH.md`](../AISWITCH_PLUS_FEATURES_LINUX_ZH.md) “不迁移、不做的 Windows 专属项”，本计划不重复实现。
- 静态事实（供任务参考，不代表已验证）：上游 Linux 基础代码存在；无 Linux 构建/发布脚本；`app_update.rs` 非 Windows 分支存在疑似 `Update` 类型缺失；`release.yml` 被仓库条件门控且有 `.sig` 与 `createUpdaterArtifacts: false` 冲突风险。

### 3.2 构建/编译环境策略

- **不建议在 Windows 上交叉编译 Tauri GTK/WebKit 应用**：Linux 目标依赖 `libwebkit2gtk-4.1-dev`、GTK3、AppIndicator、`libsoup-3.0-dev`、`librsvg2-dev` 等系统库，Windows 本地 `cargo check` 也不会编译 `cfg(target_os = "linux")` 分支，无法验证 L1 的编译阻断。
- **优先 Linux 环境编译**，按可用性与授权选择：
  1. **Debian NAS（首选今晚实机验证）**：若用户提供/确认可用访问方式与源码传输通道，在 NAS 上以可丢弃工作副本构建验证；需先探测系统依赖、容器工具、Xvfb、磁盘与挂载。
  2. **GitHub Actions Ubuntu runner（备选/次日）**：仓库已有 Ubuntu CI 配置可复用，但需要推送/触发授权与 GitHub 权限；默认今晚不 push，标记为“阻塞/次日”。
  3. **Windows 本地**：只适合静态代码修改、前端 typecheck/单测、Windows 侧 Rust 编译与单测；不替代 Linux 编译验证。
- **NAS 存储硬约束**：见第 6 节。所有源码副本、缓存、Rust target、构建产物、测试数据尽量放在 `M2-Temp` 对应的 Linux 挂载路径；先发现并确认路径，禁止硬编码猜测，禁止写入 `rootfs` 系统盘或 `Important` 共享。
- **源码同步原则**：NAS 构建必须基于包含当前未提交改动和未跟踪但非忽略文件的完整工作树，不能只导出 `HEAD`；排除 `src-tauri/target`、`node_modules`、`dist` 等重目录；同步前检查未跟踪文件不含本地凭据/密钥；具体传输通道需用户授权确认（共享目录、rsync/归档等），本计划不假设具体地址/账号/密钥。
- **产物位置**：把可丢弃工作副本放在 `M2_TEMP` 下的工作目录，使 Tauri 默认 `src-tauri/target` 也落在 M2-Temp；同时显式设置 `CARGO_HOME`、`CARGO_TARGET_DIR`、`TMPDIR`、`XDG_CACHE_HOME`、npm/pnpm store/cache 指向 M2-Temp；构建后用 `find "$M2_WORK" ...` 核对 AppImage/deb/rpm 实际输出位置，避免漏写到系统盘。只保留 release/必要产物，避免 debug target 撑爆磁盘。

### 3.3 发布与更新策略

- **产物与分发**：Linux 目标产物为 AppImage、deb、rpm；deb 主要面向 Debian/Ubuntu，rpm 主要面向 Fedora 后续适配。
- **更新策略**：
  - AppImage：可考虑“提示下载/打开 Releases”，只有在签名与更新清单策略明确后才考虑原地自更新；
  - deb/rpm：只做版本提示并交给系统包管理器（apt/dnf）或打开 Releases 页面，不做应用内覆盖安装；
  - 非 Windows 不得选中 Windows NSIS 资产，也不得把“当前平台不支持自动安装”误当作只读提示阻塞版本检查；
  - 今晚默认 `auto_install_supported()` 在 Linux 仍为 false，除非任务明确实现并验证 AppImage 自更新。
- **`latest.json` 方案**：保留现有字段 `version`、`assets[]`（`platform`、`kind`、`name`、`url`、`sha256`）。Linux 资产建议写入 `platform: "linux-x64"`（ARM64 后续再议）、`kind: "appimage" | "deb" | "rpm"`，并计算 sha256；不得覆盖或破坏 `windows-x64` 的 `nsis`/`msi` 条目。生成脚本/更新选择逻辑需有单元测试。
- **签名与 `createUpdaterArtifacts` 冲突**：当前 `tauri.conf.json` 为 `createUpdaterArtifacts: false`，而上游 `release.yml` 的 Linux 资产步骤要求 `.sig`。今晚原则：
  - 不擅自开启 updater artifacts 或写入签名密钥；
  - 改造 workflow 时让“无签名/手动构建”路径跳过 `.sig` 强制检查，或明确分离发布签名步骤；
  - 未来若启用自动更新，再单独设计签名密钥（只能放 GitHub Secrets，不得进仓库/日志）与 `createUpdaterArtifacts` 配置；
  - 默认不自动发布 Linux 正式版，不推 tag，不改 Windows 发布脚本行为。

## 4. 完整任务分解

### 4.1 任务总览

| 任务 ID | 标题 | 负责角色 | 前置依赖 | 优先级 | 预计耗时 | 外部依赖 |
| --- | --- | --- | --- | --- | --- | --- |
| L0 | 基线核对与只读盘点 | explore | 无 | P0（先做） | 10–15 分钟 | 无 |
| L1 | 非 Windows 编译阻断、RPM 门控与 Linux 更新策略（后端） | coder-backend | L0 | P0 | 75–90 分钟 | Linux 实际编译验证依赖 L8；无桌面 |
| L2 | Linux CLI 查找统一（Pi/Codex/Claude/OpenCode，Rust + 桥接 JS） | coder-backend | L0 | P0 | 60–75 分钟 | Linux 实机查找验证依赖 L8 |
| L3 | Worker POSIX 工具白名单、进程组终止与取消/唤醒 | coder-backend | L0、L2 | P0 | 60 分钟 | POSIX 运行时验证依赖 L8 |
| L4 | Linux 终端一键启动前端解禁（含协作页 shell 文案） | coder-frontend | L0、L3 | P0 | 35–45 分钟 | 真实终端启动需桌面环境（后续） |
| L5 | RTK/Billion-context Linux 检测与手动指引（后端） | coder-backend | L0 | P0 | 30 分钟 | 无 |
| L6 | 设置页 Linux UX：RTK/Billion 手动指引与 About 更新提示 | coder-frontend | L1、L5 | P0 | 45–50 分钟 | 无 |
| L7 | Linux 构建/发布脚本、workflow 与 latest.json 字段 | coder-backend | L1 | P0 | 60–75 分钟 | 仅本地静态修改/语法检查；不 push |
| L8 | Debian NAS 首轮验证（编译/测试/headless 冒烟） | builder | L1–L7 | P1（尽力） | 90–120 分钟（时间盒） | 需 NAS 访问授权、M2-Temp 路径确认；headless 无需桌面，完整桌面验证后续 |
| L9 | 文档状态回写与验证记录 | coder-docs | L1–L7（可纳入 L8 结果） | P1/次日 | 30–40 分钟 | 无；不编造 L8 结果 |
| L10 | 最终验收与差异检查 | verifier | L1–L7、L9 | P1/次日前置 | 45–60 分钟 | Windows 可运行的检查；Linux 检查引用 L8 结果 |
| L11 | 代码审查与遗留风险 | reviewer | L10 | P1/次日 | 25–30 分钟 | 只读；不修改仓库 |
| L12 | 后续 Fedora 适配 backlog | 后续拆分（builder 验证 + coder-backend/coder-docs 按需） | L8/L10 之后 | 后续阶段，不要求今晚 | 评估为主 | 需 Fedora 环境/桌面，不排入今晚派发 |

**时间建议**：00:15 先派发 L0，之后按 L1→L2→L3→L4→L5→L6→L7 串行推进；若提前完成或 L8 条件具备，07:00 前按顺序继续。L8 开始前确认 NAS 授权、M2-Temp 路径与时间盒；若 L8 不可用或快速阻塞，可跳过并推进 L9/L10。L9–L12 在 07:00 前未完成则作为次日首项，不超时硬撑。

### 4.2 任务详情

#### L0 基线核对与只读盘点

- **角色**：explore（只读）
- **前置依赖**：无
- **目标**：读取当前工作区状态与关键代码，确认本计划中的文件/符号假设仍成立；列出已有未提交文件和本次可改边界；不修改任何仓库文件。
- **允许路径**：无写入；explore 报告由桥接器按受控路径 `docs/research/<jobId>.md` 保存。
- **禁止路径**：全部仓库文件写入。
- **关键文件/模块**：`git status --short`、`docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md`、`src-tauri/src/app_update.rs`、`linux_rpm_update.rs`、`commands/collab.rs`、`collab_worker.js`、`pi_packages.rs`、`commands/rtk.rs`、`billion_context.rs`、`commands/terminal_launch.rs`、`src/components/sessions/SessionManagerPage.tsx`、`src/components/collab/CollabAgentPage.tsx`、`src/components/settings/RtkSettings.tsx`、`BillionContextSettings.tsx`、`AboutSection.tsx`、`scripts/`、`.github/workflows/`、`package.json`。
- **验收命令与通过标准**：报告包含 `git status --short` 摘要、预存修改/未跟踪文件列表、L1–L7 目标文件存在性与关键符号核对结果、已发现的额外风险；确认未修改任何仓库文件（`git status` 与开始前一致）。
- **外部依赖**：无 NAS/GitHub/桌面。
- **预计耗时**：10–15 分钟。
- **产出物**：只读探索报告（reportPath）。

#### L1 非 Windows 编译阻断、RPM 门控与 Linux 更新策略（后端）

- **角色**：coder-backend
- **前置依赖**：L0
- **目标**：
  - 修复 `src-tauri/src/app_update.rs` 中非 Windows 分支对 `Update` 类型的无效引用（当前依赖/导入无来源，疑似 Linux/macOS 编译阻断）；采用最小安全方案（删除/条件化无接线代码或按实际依赖修复），不改变 Windows 更新行为；
  - 审查 `src-tauri/src/linux_rpm_update.rs`：确保其编译安全并明确是否接线；在 Linux 自动安装未实现前，不把 Windows NSIS 逻辑用于 Linux；
  - 处理 Linux 更新选择：`platform_key()` 返回 `linux-x64` 时不得选中 `kind == "nsis"`；按 `kind` 区分 `appimage`/`deb`/`rpm` 的能力/提示策略（AppImage 可提示下载/打开 Releases；deb/rpm 走系统包管理器或打开 Releases）；非 Windows `auto_install_supported()` 保持 `false`（除非任务明确实现并验证自更新）；
  - 尽量把平台判定/资产选择提取为不依赖真实目标平台的纯函数并补充单元测试，覆盖 Windows NSIS 原有行为和 Linux 各 kind；
  - `commands/settings.rs` 的 Linux 安装/重启提示给出平台合适文案，不声称支持 Windows 式安装。
- **允许路径**：`src-tauri/src/app_update.rs`、`src-tauri/src/linux_rpm_update.rs`、`src-tauri/src/commands/settings.rs`、`src-tauri/src/lib.rs`（仅模块 `cfg` 门控所必需时）；这些文件内的 `#[cfg(test)]` 测试。
- **禁止路径**：`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、版本四文件、`scripts/**`、`.github/workflows/**`、前端与 i18n、其他无关模块。若确实必须改依赖声明，停止并报告，由主 Agent 决定，不得擅自修改。
- **关键文件/模块**：`app_update.rs`（`auto_install_supported`、`platform_key`、`select_installer_asset`、`install_update`、更新事件与测试）、`linux_rpm_update.rs`、`commands/settings.rs`（`install_and_restart` 等）、`lib.rs`（Linux 模块声明）。
- **验收命令与通过标准**：
  - `git diff --check` 通过；
  - `cargo fmt --check --manifest-path src-tauri/Cargo.toml` 通过（若仅局部格式化问题，至少保证改动文件格式正确）；
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib app_update`（按实际测试名调整过滤器）通过，新增/修改测试验证 Windows NSIS 选择不变、Linux 不选 NSIS、Linux kind/提示纯函数行为；
  - `cargo check --manifest-path src-tauri/Cargo.toml --locked` 在 Windows 主机通过（明确：Windows host 不会编译非 Windows 分支，真实 Linux 编译需 L8）；
  - 通过标准：无 `Update` 类型缺失残留；Windows 行为不回归；Linux 更新策略有可测试实现；若需要改 Cargo 依赖，已停止报告而非擅自改。
- **外部依赖**：Linux 实际 `cargo check` 依赖 L8；无桌面。
- **预计耗时**：75–90 分钟。
- **产出物**：后端代码与测试修改、备注（Linux 编译验证仍待 L8）。

#### L2 Linux CLI 查找统一（Pi/Codex/Claude/OpenCode，Rust + 桥接 JS）

- **角色**：coder-backend
- **前置依赖**：L0
- **目标**：
  - 统一 Pi CLI 查找：Rust `commands/collab.rs::find_pi_cli` 与 `commands/collab_worker.js::resolvePiCli` 同时支持显式环境变量（如 `AISWITCH_PI_CLI`）、`PATH`、`~/.local/bin`、npm 全局前缀（可通过 `npm prefix -g` 或常见候选如 `/usr/local/bin`、`/usr/bin`、`~/.npm-global` 等，按实际环境探测）、`~/.pi/agent` 等；Rust 与 JS 候选顺序和语义保持一致；保留 Windows `APPDATA`/现有路径行为；
  - 检查 Codex/Claude/OpenCode 的 CLI 查找路径：优先复用/扩展现有 `tool_discovery` 或通用查找逻辑（不要重复造一套），只修复确认存在的 Linux 缺口并补测试；如果实际已有完整 Linux 支持，记录证据而不是无谓重构；
  - 覆盖 `pi_packages.rs` 对 `find_pi_cli` 的复用，确保 Pi 扩展更新在 Linux 标准安装位置可找到 CLI；
  - 增加纯函数/临时目录测试覆盖 Linux 候选优先级与显式覆盖；不在生产代码硬编码用户目录。
- **允许路径**：`src-tauri/src/commands/collab.rs`、`collab_worker.js`、`pi_packages.rs`、`src-tauri/src/commands/tool_discovery/**`、`src-tauri/src/commands/misc.rs`（仅在确实需要复用/扩展通用查找工具时）；`tests/collab/collabWorker.test.ts` 以及上述文件内的 Rust 测试。
- **禁止路径**：前端、i18n、版本四文件、构建脚本、workflow、Cargo 依赖文件；不得修改无关命令。
- **关键文件/模块**：`find_pi_cli`、`resolvePiCli`、`resolvePiAgentDir`、`pi_packages` 更新入口、`tool_discovery` 现有 Linux/PATH 逻辑与测试。
- **验收命令与通过标准**：
  - `pnpm test:unit -- tests/collab/collabWorker.test.ts` 通过；
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib collab` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib pi_packages`（按实际测试名调整过滤器）通过；
  - `cargo check --manifest-path src-tauri/Cargo.toml --locked`、`pnpm typecheck` 通过；
  - `git diff --check` 通过；
  - 通过标准：Linux 候选（PATH/`~/.local/bin`/npm 全局前缀/显式变量）有测试覆盖；Rust/JS 行为一致；Windows 查找不回归；实际 Linux 文件系统查找留待 L8 记录。
- **外部依赖**：Linux 实机验证 L8；无桌面。
- **预计耗时**：60–75 分钟。
- **产出物**：Rust/JS 查找逻辑与测试修改、复用情况说明。

#### L3 Worker POSIX 工具白名单、进程组终止与取消/唤醒

- **角色**：coder-backend
- **前置依赖**：L0、L2（避免与 L2 并发修改同一批文件）
- **目标**：
  - 将协作 Worker/只读角色的工具白名单改为按平台生成：Linux 使用 `bash`/`sh` 等 POSIX shell，不暴露无效 `powershell`；Windows 保持现状；只读角色（`explore`/`reviewer`）仍保持只读工具集且禁止 `edit`/`write`；
  - 同步调整生成给 Worker/角色的工具说明与 Skill 文案中的平台差异（Rust 侧生成文本/JS 侧工具列表，避免在 Linux 文案中错误宣称 powershell 可用）；
  - 检查并补强 POSIX 进程组终止/取消逻辑：校验 job/queue/PID 关联，TERM/KILL 安全回退；核对取消、超时、重启对账与 `--notify-on-done`/批量唤醒逻辑不回归；
  - 为平台工具列表/角色权限纯函数补测试；POSIX 真实杀进程验证留给 L8（headless 可在 Linux 用 mock/子进程测试，若条件允许）。
- **允许路径**：`src-tauri/src/commands/collab.rs`、`collab_worker.js`、`tests/collab/collabWorker.test.ts`；`src-tauri/src/commands/collab.rs` 内的测试。
- **禁止路径**：前端/组件、i18n、版本四文件、Cargo 依赖、脚本、workflow、其他后端命令。
- **关键文件/模块**：`collab.rs` 中角色/工具白名单与 Skill 文本、`collab_worker.js` 中工具列表/进程终止/取消与唤醒、`tests/collab/collabWorker.test.ts`。
- **验收命令与通过标准**：
  - `git diff --check` 通过；
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib collab` 通过；
  - `pnpm test:unit -- tests/collab/collabWorker.test.ts` 通过；
  - `cargo check --manifest-path src-tauri/Cargo.toml --locked`、`pnpm typecheck` 通过；
  - 通过标准：Linux 工具列表不含 `powershell` 且包含 POSIX shell；Windows 行为不变；只读角色无法获得写/编辑工具；POSIX 进程组终止分支逻辑经测试覆盖或明确标注需 L8 实机验证。
- **外部依赖**：POSIX 运行时/真实取消与唤醒验证 L8；无桌面。
- **预计耗时**：60 分钟。
- **产出物**：后端/桥接 JS 修改、测试与 POSIX 验证说明。

#### L4 Linux 终端一键启动前端解禁（含协作页 shell 文案）

- **角色**：coder-frontend
- **前置依赖**：L0、L3
- **目标**：
  - 解除 `SessionManagerPage.tsx` 与 `CollabAgentPage.tsx` 中 `terminalName` 对 Linux 返回 `null` 的限制；Linux 下读取设置中的首选终端（与 `TerminalSettings.tsx` 列表及后端默认候选一致，未配置时使用合理默认/降级显示），保留“复制恢复/唤醒命令”作为终端不可用或启动失败时降级并给出清晰提示；
  - 不得引入 Windows 终端逻辑到 Linux；不修改后端终端启动实现（若确需后端修复，停止并报告另派后端任务）；
  - 顺带把协作页只读工具说明中的 “bash/powershell” 按平台显示（Linux 不显示 powershell），与 L3 的语义一致；
  - 补充/更新前端测试，mock `@/lib/platform` 与设置查询，覆盖 Linux 下按钮可用、终端名解析、复制降级提示。
- **允许路径**：`src/components/sessions/SessionManagerPage.tsx`、`src/components/sessions/utils.ts`（仅在需要共享标签/命令辅助时）、`src/components/collab/CollabAgentPage.tsx`、`src/components/settings/TerminalSettings.tsx`（仅若需共享 Linux 默认终端常量；否则不改）、`tests/components/SessionManagerPage.test.tsx`、`tests/components/CollabAgentPage.test.tsx`、`tests/components/OpenTerminalDialog.test.tsx`、`src/i18n/**`（仅当必须新增/调整文案时，需同步相关语言包并遵循现有格式）。
- **禁止路径**：`src-tauri/**`、后端 `terminal_launch.rs`、版本四文件、构建脚本、workflow、文档。
- **关键文件/模块**：两页面 `terminalName`/启动按钮逻辑、`TerminalSettings` Linux 终端列表与默认项、`lib/platform.ts` 的 `isLinux`、相关组件测试。
- **验收命令与通过标准**：
  - `pnpm typecheck` 通过；
  - `pnpm test:unit -- tests/components/SessionManagerPage.test.tsx tests/components/CollabAgentPage.test.tsx tests/components/OpenTerminalDialog.test.tsx` 通过；
  - 对改动文件执行 `pnpm exec prettier --check <files>`（或 `pnpm format:check`，如既有文件格式正常）通过；
  - `git diff --check` 通过；
  - 通过标准：Linux 下不再强制返回 `null`；终端名称/默认值与原设置一致；缺失终端时仍可复制命令并有提示；测试覆盖 Linux 分支；实际终端窗口启动需桌面环境，记录为后续验证。
- **外部依赖**：真实终端启动需要图形桌面；headless 无终端验证在 L8 标注。
- **预计耗时**：35–45 分钟。
- **产出物**：前端组件与测试修改、桌面验证待办说明。

#### L5 RTK/Billion-context Linux 检测与手动指引（后端）

- **角色**：coder-backend
- **前置依赖**：L0
- **目标**：
  - 检查 `commands/rtk.rs` 与 `commands/billion_context.rs` 的检测逻辑，保持 Linux 下 PATH/已有 Linux 候选检测；不得使用 winget、`cmd.exe` 或 Windows 候选路径；
  - 非 Windows 的自动安装当前仅支持 Windows：Linux 下返回明确的“不支持自动安装 + 手动指引/官方安装方式”结构化结果或错误，不执行命令、不伪装成功；
  - Windows 行为保持现状；补充平台判定纯函数测试（Linux 返回手动指引、不触发 Windows 安装器）；能确认的 Linux 手动安装提示必须来自实际仓库/上游文档或通用可靠指引，不编造具体外部命令；不确定时仅提示“请按官方文档手动安装并重试检测”。
- **允许路径**：`src-tauri/src/commands/rtk.rs`、`src-tauri/src/commands/billion_context.rs` 及其内测试。
- **禁止路径**：前端、i18n、版本四文件、Cargo 依赖、脚本、workflow、其他后端模块。
- **关键文件/模块**：`rtk.rs` 的 `install_rtk`/检测候选、`billion_context.rs` 的 `install_inner`/`resolve_bili`/候选路径与插件状态查询。
- **验收命令与通过标准**：
  - `git diff --check` 通过；
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib rtk` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib billion`（按实际测试名调整过滤器）通过；
  - `cargo check --manifest-path src-tauri/Cargo.toml --locked` 通过；
  - 通过标准：Linux 分支不调用 winget/cmd；Windows 原行为不变；手动指引/错误信息明确；测试覆盖平台分支。
- **外部依赖**：无 NAS/桌面；实际 Linux 检测在 L8 可补充验证。
- **预计耗时**：30 分钟。
- **产出物**：后端检测/安装提示修改与测试。

#### L6 设置页 Linux UX：RTK/Billion 手动指引与 About 更新提示

- **角色**：coder-frontend
- **前置依赖**：L1、L5（需要后端状态/错误语义）
- **目标**：
  - `RtkSettings.tsx` 与 `BillionContextSettings.tsx`：Linux 下检测不到程序时隐藏/禁用自动安装按钮，展示后端返回的手动指引/通用安装提示，不出现 winget/Windows 文案；已安装/检测状态继续正常显示；
  - `AboutSection.tsx`：Linux 更新界面按平台展示正确提示：AppImage 提示下载/打开 Releases（或按后端能力提示），deb/rpm 提示交由系统包管理器/打开 Releases；Windows 专属“应用内安装并重启”在 Linux 不显示为可用；自动更新开关在 `autoUpdateSupported=false` 时禁用/隐藏并给出平台说明；保留现有双更新通道（本产品/上游）与 Windows 行为；
  - 复用现有 i18n 文案优先；如必须新增 key，同步项目支持的语言文件，避免只加中文导致测试/格式失败；
  - 更新/新增相关组件测试（mock `isLinux` 与 API 返回）。
- **允许路径**：`src/components/settings/RtkSettings.tsx`、`BillionContextSettings.tsx`、`AboutSection.tsx`、`src/lib/api/settings.ts`（仅当后端返回类型/字段需同步时）、`src/types/**`（仅相关类型）、`src/i18n/**`（仅必要文案）、`tests/components/RtkSettings.test.tsx`、`BillionContextSettings.test.tsx`、`AboutSection.test.tsx`、`AboutSelfUpdate.test.tsx`（以及必要时新增的 About Linux 测试）。
- **禁止路径**：`src-tauri/**`、版本四文件、构建脚本、workflow、文档、无关组件。
- **关键文件/模块**：上述三个设置组件、`useAutoUpdate`/`settingsApi`（如涉及）、现有测试与 i18n 结构。
- **验收命令与通过标准**：
  - `pnpm typecheck` 通过；
  - `pnpm test:unit -- tests/components/RtkSettings.test.tsx tests/components/BillionContextSettings.test.tsx tests/components/AboutSection.test.tsx tests/components/AboutSelfUpdate.test.tsx` 通过；
  - 改动文件 prettier 检查通过（或 `pnpm format:check`）；
  - `git diff --check` 通过；
  - 通过标准：Linux 下不展示/不触发 Windows 自动安装；RTK/Billion 手动指引可见；About 按 AppImage 与 deb/rpm 区分提示；Windows 测试不回归。
- **外部依赖**：无 NAS/桌面；真实 GUI 页面外观与交互在桌面环境后续验证。
- **预计耗时**：45–50 分钟。
- **产出物**：设置页组件/API/类型/i18n 与测试修改。

#### L7 Linux 构建/发布脚本、workflow 与 latest.json 字段

- **角色**：coder-backend（明确授权 `scripts/**`、`.github/workflows/**`；`builder` 不编辑源码/脚本，只负责 L8 执行构建）
- **前置依赖**：L1（更新清单/更新策略语义）
- **目标**：
  - 新增独立 Linux 构建脚本（如 `scripts/build-linux.sh`，名称/实现按现有 `scripts/` 风格），封装 AppImage/deb/rpm 构建（`pnpm tauri build --bundles appimage,deb,rpm` 或分步），输出目录支持外部指定/遵循当前工作目录与 `CARGO_TARGET_DIR`；不修改 `scripts/build-windows.ps1`、`scripts/publish-github-release.ps1` 的 Windows 行为；
  - 复用/扩展 `scripts/generate-download-manifest.mjs`、`scripts/rewrite-updater-manifest.mjs`（仅必要时）生成/校验 Linux 清单条目：`platform: "linux-x64"`、`kind: "appimage" | "deb" | "rpm"`、`name`、`url`、`sha256`；保留 Windows 条目结构；补充与现有脚本风格一致的校验（如需要可新增 Node 测试/自检）；
  - 改造 `.github/workflows/` 中 Linux 相关构建路径：保留上游多平台结构，但明确手动 `workflow_dispatch` 可在 fork 触发 Linux 构建（只构建不发布）、避免 07:00 今晚自动推送/发布；当 `createUpdaterArtifacts: false` 时，Linux 资产准备步骤不得强制要求 `.sig`；不得写入签名密钥/更改发布仓库权限；默认不修改 `publish-release` 为自动发布 Linux；
  - 不修改 `package.json`（避免与当前未提交改动及版本字段冲突）；脚本用法写在脚本头部注释，供 L8 使用；
  - 若 workflow 语法/动作需要外部验证工具，先检查本机可用工具，不可用则在验收中注明“未执行对该工具的验证”，不要编造通过。
- **允许路径**：`scripts/**`（新增 Linux 脚本及 manifest 辅助脚本的最小兼容修改；**不得改** `scripts/build-windows.ps1`、`scripts/publish-github-release.ps1` 的 Windows 发布逻辑，除非为共享辅助函数且不改 Windows 行为并明确报告）、`.github/workflows/**`（仅 Linux/手动构建与门控相关修改）。
- **禁止路径**：源码（`src/**`、`src-tauri/src/**`）、测试、版本四文件、`package.json`、`src-tauri/tauri.conf.json`、`tauri.linux.conf.json`、`Cargo.toml`/`Cargo.lock`、文档。若必须改 `tauri.conf.json`（如 updater artifacts），停止并报告，不在本任务擅改。
- **关键文件/模块**：`scripts/` 现有脚本、`.github/workflows/release.yml`（`whats-new-check` 门控、Linux matrix `pnpm tauri build --bundles appimage,deb,rpm`、Linux 资产 `.sig` 检查）、`.github/workflows/ci.yml`（Linux 依赖参考，不强制改）、`src-tauri/tauri.linux.conf.json`（只读参考，不改）。
- **验收命令与通过标准**：
  - `bash -n scripts/build-linux.sh` 通过；
  - 对修改/新增 JS 执行 `node --check <file>` 通过；
  - `git diff --check` 通过；
  - 人工核对（由 Worker 自检）：Windows 构建/发布脚本未改；workflow 在 `workflow_dispatch` 下手动 Linux 构建不依赖 `.sig`；不自动发布 Linux Release；`latest.json` Linux 字段与 L1 后端选择逻辑一致；
  - 不在本任务 push/触发 GitHub Actions；
  - 通过标准：脚本语法与 manifest 生成逻辑自检通过；未改禁止文件；构建实际执行结果留待 L8。
- **外部依赖**：实际构建和产物验证依赖 L8；GitHub 推送/运行 workflow 需用户授权，默认阻塞/次日。
- **预计耗时**：60–75 分钟。
- **产出物**：Linux 构建脚本、manifest 辅助修改、workflow 修改与使用说明。

#### L8 Debian NAS 首轮验证（编译/测试/headless 冒烟）

- **角色**：builder（只执行命令与记录产物，不编辑 Windows 工作区源码；若需修复则停下报告，由主 Agent 另派对应 coder）
- **前置依赖**：L1–L7（逻辑依赖；队列中设置 `--depends-on` 需先全部完成；若 L8 条件不具备直接标记阻塞/跳过，不反复尝试）
- **目标**：
  1. **环境探测**：确认 Debian 版本/架构（x86_64）、glibc、WebKitGTK 4.1、GTK/AppIndicator、Node/pnpm/Rust、Docker/Podman/已有构建环境、Xvfb、磁盘空间；确认 NAS 是否无头（无显示服务时记录，不假设有桌面）。
  2. **M2-Temp 路径确认**：按第 6 节命令发现并确认 M2-Temp 对应 Linux 挂载路径与写权限、可用空间；记录到当前 shell 环境变量，不写入仓库/日志中的凭据；禁止使用 `rootfs`/`Important`/`/` 系统盘存放构建文件。
  3. **源码同步**：在授权传输方式下，将当前工作树（**包含未提交改动和必要未跟踪非忽略文件**，排除 `src-tauri/target`、`node_modules`、`dist` 等）复制到 `$M2_TEMP` 下可丢弃工作目录；不行 `git archive HEAD` 导致未提交改动丢失；检查复制内容无本地密钥/凭据文件。
  4. **构建/测试**（全部在 M2-Temp 工作目录并以重定向缓存环境执行）：
     - 先按环境探测结果选择 Docker（若可用且数据/构建目录可指向 M2-Temp）或原生构建；原生 `apt` 安装系统依赖会写入系统盘，需先确认/授权；不可擅自安装或把缓存写系统盘；
     - `pnpm install --frozen-lockfile`（按仓库实际 lockfile/包管理器；store/cache 指向 M2-Temp）；
     - `pnpm typecheck`；
     - 前端测试：优先运行本计划改动相关测试；时间允许再跑 `pnpm test:unit` 全量；
     - Rust：`cargo check --manifest-path src-tauri/Cargo.toml --all-targets --locked`（首次真实验证 L1 非 Windows 编译）、`cargo test --manifest-path src-tauri/Cargo.toml --lib`（按时间选择过滤/全量）、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked`（时间允许）；
     - 构建：通过 L7 脚本或 `pnpm tauri build --bundles appimage,deb,rpm` 产出（先确认依赖与磁盘/内存；如时间或磁盘不足，至少尝试 `deb` 并明确记录未完成的包形态；产物必须在 M2-Temp 下，检查 `find "$M2_WORK" ...` 并记录 `sha256sum`）。
  5. **headless 启动冒烟（若可行）**：检查是否有 Xvfb 与构建出的可执行/AppImage；在 Xvfb 下以 `timeout` 运行并观察启动日志/进程存活（具体可执行参数先查看程序帮助/实际约定，不假设不存在的 `--version`）；若 NAS 无 Xvfb/显示服务，记录“无法 headless 冒烟/需桌面环境”，不阻塞为失败也可转后续桌面验证。
  6. **核心功能验证边界**：无桌面时只能做编译、单测、CLI/桥接器静态/无头可测项（如 CLI 查找、桥接器 JS 测试）；GUI 核心页面、托盘、D-Bus 通知、终端一键启动、Wayland/X11/NVIDIA 渲染、完整会话/协作 UI 等记录为“需图形桌面/Fedora 后续”，不得声称已验证。
- **允许路径**：NAS 上 `$M2_TEMP` 下可丢弃工作副本与构建产物；对 Windows 仓库无写权限（除主 Agent/桥接器记录日志外不改源码）。
- **禁止路径**：Windows 工作区源码、仓库文档/脚本/CI、NAS 系统盘/`rootfs`/`Important` 共享上的构建临时文件、任何密钥/凭据文件。
- **关键模块/命令**：`package.json` scripts（`typecheck`、`test:unit`、`tauri`、`build:renderer` 等，先读取实际脚本；不要编造 `build:linux` 等未创建入口）、`src-tauri` Cargo、`.github/workflows/ci.yml` 中的 Linux 依赖清单（`build-essential clang lld pkg-config libssl-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev libwebkit2gtk-4.1-dev libsoup-3.0-dev`，按实际系统包可用性核实）。
- **验收命令与通过标准**（在 NAS/M2-Temp 工作目录执行；记录每条命令结果）：
  - 环境/挂载探测：`cat /etc/os-release`、`uname -m`、`ldd --version | head -1`、`lsblk -o NAME,SIZE,FSTYPE,LABEL,UUID,MOUNTPOINTS`、`df -hT`、`findmnt -rno TARGET,SOURCE,FSTYPE,OPTIONS`、`command -v docker podman Xvfb pnpm cargo` 等（命令按实际可用性）；
  - 构建/检查：`pnpm typecheck`、`pnpm test:unit`（或相关测试子集）、`cargo check --manifest-path src-tauri/Cargo.toml --all-targets --locked`、`cargo test --manifest-path src-tauri/Cargo.toml --lib`（或相关过滤器）、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked`（如时间允许）；
  - 打包：L7 脚本或 `pnpm tauri build --bundles appimage,deb,rpm`；产物检查 `find "$M2_WORK" -type f \( -name '*.AppImage' -o -name '*.deb' -o -name '*.rpm' \) -print`、`sha256sum <artifact>`；
  - 冒烟（如条件具备）：`timeout 15s xvfb-run -a <实际可执行路径>`（先确认路径/参数存在，记录 stdout/stderr 与进程退出码）；
  - 通过标准：环境与 M2-Temp 确认记录完整；编译阻断有真实结果（成功或明确错误输出）；测试/构建结果逐条记录，失败不掩盖；无系统盘/Important 写入；无密钥写入日志；无桌面项明确标为后续。若环境/授权/依赖任一阻塞，快速记录并结束任务，不无限安装或重试。
- **外部依赖**：需用户提供/确认的 NAS 访问与源码传输授权；需 M2-Temp 可用；headless 依赖 Xvfb（待确认）；GitHub 推送不在此任务；桌面/Fedora 验证留后续。
- **预计耗时**：90–120 分钟（建议命令级时间盒与总时长控制；若 07:00 前开始，完成后按停止规则汇总）。
- **产出物**：NAS 验证记录（环境、M2-Temp 路径、命令与结果、阻塞项）、产物路径/大小/SHA256（如生成）及未验证项清单。

#### L9 文档状态回写与验证记录

- **角色**：coder-docs
- **前置依赖**：L1–L7（L8 若完成则纳入其真实结果；若 L8 未执行/失败，仅记录代码完成与未验证状态，不编造 Linux 验证）
- **目标**：
  - 按实际完成结果更新 `docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md`：将相关条目从“待实现/待验证”精确改为“代码已修改，待 Linux 实机验证”或保持“待验证/待实现”，只有 L8 有真实输出才写“已验证”；
  - 新增或更新验证记录文档 `docs/maintenance/linux-validation-zh.md`（若此前不存在则新建；否则追加本轮记录），记录日期、环境、命令、结果、阻塞项、产物/哈希（如有）；只在有真实输出时填写；
  - 复核 `README.md`、`README_ZH.md`、`docs/AISWITCH_PLUS_FEATURES_ZH.md` 的 Linux 平台说明：保持“独立维护、先 Debian NAS 验证、后续 Fedora、尚未发布”的准确表述，必要时链接验证记录；不写死应用版本号；
  - 如需更新维护文档只做最小必要补充（如 `docs/maintenance/upstream-rebuild-zh.md` 链接验证记录），不大改无关内容；不修改上游历史同名发布资料。
- **允许路径**：`docs/AISWITCH_PLUS_FEATURES_LINUX_ZH.md`、`docs/maintenance/linux-validation-zh.md`（新建/更新）、`docs/maintenance/upstream-rebuild-zh.md`（最小入口）、`docs/AISWITCH_PLUS_FEATURES_ZH.md`、`README.md`、`README_ZH.md`（仅 Linux 状态/验证入口最小改动）。
- **禁止路径**：`src/**`、`src-tauri/**`、`tests/**`、版本四文件、`scripts/**`、`.github/workflows/**`、上游同名历史发布文件、无关文档；不得编造命令输出或验证结论。
- **关键文件/模块**：Linux 清单“共享核心能力/专属设计/已知缺口/验证计划”状态表、验证记录新文件、README 的 Linux 说明与导航链接。
- **验收命令与通过标准**：
  - `git diff --check` 通过；
  - 核对修改文档内相对链接目标存在（可用简单脚本或 `test -e` 检查，不要求额外工具）；
  - 全文检索新增内容不含硬编码应用版本号（按任务规则）；
  - 通过标准：状态与 L1–L8 实际结果一致；未验证项明确写“未验证/阻塞”；无凭据/敏感信息；未改禁止路径。
- **外部依赖**：无；若 L8 无结果则记录为阻塞/待验证。
- **预计耗时**：30–40 分钟；若 07:00 前未轮到则次日首项。
- **产出物**：Linux 清单状态更新、`linux-validation-zh.md` 验证记录、必要入口更新。

#### L10 最终验收与差异检查

- **角色**：verifier（只读/执行检查，不修改源码）
- **前置依赖**：L1–L7、L9（L8 已完成则纳入其记录；不因 L8 阻塞而阻塞代码验收）
- **目标**：
  - 汇总并复跑可执行的 Windows/静态验收：`git diff --check`、前端 `pnpm typecheck`、相关/全量 `pnpm test:unit`（按时间）、后端 `cargo check --manifest-path src-tauri/Cargo.toml --locked` 与相关 `cargo test`（可按时间/模块过滤）；
  - 对照 L0 的基线 `git status`/未提交文件清单，检查本轮是否只改动允许路径、是否保留所有既有未提交改动、是否未改版本四文件/Windows 构建发布逻辑；确认无新增密钥/凭据；
  - 核对 L7 脚本/workflow 修改与 L9 文档描述是否与代码一致，记录未验证项和遗留风险；
  - 不自行修正问题：发现问题按角色/路径写清证据交给主 Agent 决定是否另派修复（若已过 07:00 则只记录）。
- **允许路径**：无仓库写入（只运行检查并汇报）。
- **禁止路径**：全部仓库文件写入。
- **验收命令与通过标准**：
  - `git diff --check`；
  - `git status --short`、`git diff --name-only`（对照各任务允许路径与 L0 基线，区分预存修改与新增修改）；
  - `pnpm typecheck`；
  - `pnpm test:unit -- <相关测试文件>`；时间允许时 `pnpm test:unit`；
  - `cargo check --manifest-path src-tauri/Cargo.toml --locked`；`cargo fmt --check --manifest-path src-tauri/Cargo.toml`（若可行）；相关 `cargo test --manifest-path src-tauri/Cargo.toml --lib <filter>`；
  - 通过标准：检查结果逐条记录，既有未提交改动未被破坏，无禁止路径修改、无版本/Windows 行为回归证据；未执行的 Linux 验证明确引用 L8 状态；剩余风险列表完整。
- **外部依赖**：Linux 专属验证只能引用 L8 记录；无新增授权需求。
- **预计耗时**：45–60 分钟；若今晚时间不足，作为次日首项。
- **产出物**：验收报告（命令/结果/文件清单/风险）。

#### L11 代码审查与遗留风险

- **角色**：reviewer（只读）
- **前置依赖**：L10
- **目标**：只读审查本轮 diffs，检查逻辑正确性、跨平台回归风险（Windows 未提交改动与行为）、Linux 专属路径边界、脚本/workflow 安全（无凭据、无自动发布、`.sig` 冲突处理合理）、文档与实现一致性、是否编造未验证结果；输出审查结论与阻塞/风险清单，不修改文件。
- **允许路径**：无写入；reviewer 报告通过协作机制回写。
- **禁止路径**：全部仓库文件写入。
- **验收命令与通过标准**：逐文件审查 `git diff`（重点 L1–L9 允许路径），核对无密钥/私有路径/凭据、无破坏性变更；列出必须修复项与可接受遗留风险；报告可定位到文件/符号。无写入。
- **外部依赖**：可基于 L10 结果；无 NAS/GitHub/桌面。
- **预计耗时**：25–30 分钟；若时间不足则次日。
- **产出物**：审查报告与遗留风险清单。

#### L12 后续 Fedora 适配 backlog（不要求今晚完成）

- **角色**：后续阶段按项拆分（Fedora 验证由 `builder`/`verifier`，代码修复由 `coder-backend`/`coder-frontend`，文档由 `coder-docs`）；**今晚不入队**。
- **前置依赖**：L8/L10 之后（需先有 Debian 验证基础）
- **目标**：在 Debian 验证基础上适配 Fedora（rpm/dnf 为正式目标）；不要求今晚完成，仅作为后续 backlog，避免今晚把时间消耗在无环境验证上。
- **backlog 列表**：
  1. Fedora rpm 打包、安装与 `dnf` 升级路径；rpm 内应用内更新策略（`linux_rpm_update` 是否保留、如何接线）；
  2. Fedora WebKitGTK 4.1 运行时、glibc 版本、SELinux/文件权限行为；
  3. 默认 Wayland 会话（含 NVIDIA）渲染、AppIndicator 扩展/托盘、D-Bus 通知；
  4. `ptyxis`、`kgx`、`gnome-terminal` 等终端一键启动与恢复命令回归；
  5. XDG 路径/autostart、`xdg-open`、CLI 查找（`~/.local/bin`、npm 全局前缀）与共享核心功能回归；
  6. 图形桌面/真实安装包验证记录、Linux 发布/更新策略与签名方案落地；更新 Linux 清单与验证记录，仍不写死版本号。
- **允许路径**：后续阶段按任务另行分配；今晚不执行。
- **禁止路径**：今晚不派发、不修改任何文件。
- **验收标准**：后续阶段每项需有 Fedora 环境真实输出/验证记录，未验证前保持“待验证/待实现”状态。
- **外部依赖**：需 Fedora 实机/桌面环境与用户授权。
- **预计耗时**：后续阶段评估。

## 5. 验收与测试矩阵

### 5.1 可执行命令汇总（需先核对仓库实际脚本/文件；不存在的命令不得编造）

| 阶段/范围 | 命令（在仓库根目录或对应目录） | 通过标准 | 当前状态口径 |
| --- | --- | --- | --- |
| 差异/格式 | `git diff --check`、`git status --short`、`git diff --name-only` | 无空白错误；变更路径在允许范围内；保留既有未提交改动 | 每任务完成时执行；未执行前为“待执行” |
| 前端类型 | `pnpm typecheck` | 0 error（现有未提交改动导致的既有错误需与基线对比） | 待执行 |
| 前端单测（相关） | `pnpm test:unit -- tests/collab/collabWorker.test.ts tests/components/SessionManagerPage.test.tsx tests/components/CollabAgentPage.test.tsx tests/components/OpenTerminalDialog.test.tsx tests/components/RtkSettings.test.tsx tests/components/BillionContextSettings.test.tsx tests/components/AboutSection.test.tsx tests/components/AboutSelfUpdate.test.tsx` | 相关测试全部通过；失败项记录 | 待执行 |
| 前端单测（全量） | `pnpm test:unit` | 全量通过（若时间/环境允许；否则记录未执行） | 待执行；受时间限制 |
| 前端格式 | 对改动文件 `pnpm exec prettier --check <files>`（或 `pnpm format:check`） | 格式检查通过 | 待执行 |
| Rust 检查（Windows 可跑） | `cargo check --manifest-path src-tauri/Cargo.toml --locked` | 0 error；**不能验证 Linux cfg 分支** | 待执行 |
| Rust 单测（按模块） | `cargo test --manifest-path src-tauri/Cargo.toml --lib <app_update/collab/pi_packages/rtk/billion 等过滤器>` | 对应测试通过 | 待执行；过滤名按实际测试命名确认 |
| Rust 格式 | `cargo fmt --check --manifest-path src-tauri/Cargo.toml` | 通过；若仓库既有格式差异需报告 | 待执行；以实际结果为准 |
| Linux 编译（NAS/Ubuntu） | `cargo check --manifest-path src-tauri/Cargo.toml --all-targets --locked` | 真实编译 Linux 目标（首次验证 L1）；输出错误/通过均记录 | 需 Debian NAS（L8）或 GitHub Actions（需授权/推送，次日） |
| Linux Rust 测试/静态检查 | `cargo test --manifest-path src-tauri/Cargo.toml --lib`、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked` | 按时间执行；记录结果 | 需 Debian NAS（L8） |
| Linux 打包 | `bash scripts/build-linux.sh`（L7 创建后先读脚本用法）或 `pnpm tauri build --bundles appimage,deb,rpm` | 产出 AppImage/deb/rpm（或记录部分完成原因）在 M2-Temp 下，记录 SHA256 | 需 Debian NAS（L8）；依赖 L7 |
| Linux headless 冒烟 | 在 Xvfb 可用时 `timeout 15s xvfb-run -a <实际可执行路径>`（先确认路径/参数） | 进程可启动/日志可观察；无 Xvfb 记录阻塞 | 需 Debian NAS（L8）；Xvfb 待确认 |
| 桌面/托盘/通知/终端/Wayland/Fedora | 图形桌面环境手动或后续验证 | 真实桌面输出 | 需图形桌面/Fedora（后续，不编造） |
| 文档检查 | `git diff --check`、相对链接存在性检查、无版本硬编码核对 | 文档链接有效、状态真实、无版本写死 | L9 待执行 |

### 5.2 状态分类定义

- **已完成**：有实际命令输出/代码变更与验收证据（仅执行后使用）。
- **代码完成未验证**：代码/单测在 Windows 或静态检查通过，但 Linux 实机未验证。
- **需 Debian NAS**：必须在 L8 执行环境/构建验证。
- **需图形桌面/Fedora**：无头 NAS 无法覆盖，留 L12/后续。
- **阻塞**：缺用户授权、NAS 连接/传输、M2-Temp 不可用、GitHub 权限/签名等，需记录具体原因并停止尝试。

## 6. 存储与安全规范

### 6.1 NAS 存储约束（必须遵守）

- Windows 侧可见共享与用途：
  - `Important`（`P:`）：重要文件，**不得**作为 Linux 构建/临时/缓存目录。
  - `rootfs`（`R:`）：NAS 系统盘（约 162GB 可用），**不得**写入 Linux 测试/构建临时文件、缓存、Rust target、构建产物或测试数据。
  - `M2-Temp`（`T:`）：无健康度、仅发挥余热，**只用于可丢弃的 Linux 测试/构建临时文件、缓存、Rust target、构建产物与测试数据**；随时可能损坏，**不得放重要文件或唯一副本**。
- **M2-Temp Linux 挂载路径发现（禁止硬编码猜测）**：在 NAS 上执行并记录：
  - `lsblk -o NAME,SIZE,FSTYPE,LABEL,UUID,MOUNTPOINTS`
  - `df -hT`
  - `findmnt -rno TARGET,SOURCE,FSTYPE,OPTIONS`
  - `mount | grep -Ei 'm2|temp|smb|cifs|nfs'`
  - 结合 `/mnt`、`/media`、`/srv`、用户目录与共享映射结果，和用户确认哪个路径对应 `M2-Temp`；确认前不要写入任何大文件。
  - 确认后设置临时环境变量（只存在 shell 环境，不写入仓库）：`M2_TEMP=/实际路径`；执行 `test -w "$M2_TEMP"` 与 `df -h "$M2_TEMP"`，并确认该路径不是 `/`、不是 rootfs 系统盘、不是 `Important` 共享。
- 若 `M2-Temp` 未挂载/不可写/已损坏：**不降级到系统盘或 Important**；标记 L8 阻塞，等待用户处理或改走 GitHub Actions（需授权/次日）。
- 缓存重定向示例（在 NAS 构建 shell 中，按实际工具支持调整；pnpm store 路径先按 `pnpm store path`/`pnpm config get store-dir` 核对）：
  ```bash
  export M2_TEMP=/path/to/m2-temp          # 以实际发现并确认的路径为准
  export M2_WORK="$M2_TEMP/aiswitch-linux"
  export CARGO_HOME="$M2_TEMP/cargo-home"
  export CARGO_TARGET_DIR="$M2_WORK/src-tauri/target"
  export TMPDIR="$M2_TEMP/tmp"
  export XDG_CACHE_HOME="$M2_TEMP/cache"
  export npm_config_cache="$M2_TEMP/npm-cache"
  export PNPM_HOME="$M2_TEMP/pnpm"
  # pnpm store：确认后使用 `--store-dir "$M2_TEMP/pnpm-store"` 或等价配置
  mkdir -p "$M2_WORK" "$CARGO_HOME" "$CARGO_TARGET_DIR" "$TMPDIR" "$XDG_CACHE_HOME" "$npm_config_cache" "$PNPM_HOME"
  ```
- 建议将完整构建工作副本放在 `$M2_WORK`，使 `src-tauri/target` 与 Tauri bundle 输出自然位于 `M2-Temp`；构建后检查产物确实在 M2-Temp，不落到仓库/系统盘。
- 只保留 release/必要产物；避免 debug target 与重复缓存占满 M2-Temp。必要时清理 M2-Temp 上的中间文件（仅限可丢弃目录，不删除 Windows 工作区/GitHub 来源）。

### 6.2 源码、重要文件与传输

- 重要文件、源码与最终成果仍以 **Windows 工作区 `D:\b1497\Downloads\aiswitch-plus` 和 GitHub** 为准；NAS 仅保存可丢弃副本，不把 NAS 作为唯一备份/唯一成果位置。
- 同步到 NAS 的工作树必须包含当前未提交改动与必要未跟踪非忽略文件（避免只导 `HEAD`）；排除 `src-tauri/target`、`node_modules`、`dist` 等重目录；打包前检查未跟踪文件，排除任何本地凭据/密钥/连接信息文件。
- 访问 NAS 的连接方式/授权由用户提供；不得在仓库、计划书、任务简报、构建产物或日志写入 SSH 密码、私钥、API Key、token 或其他密钥；不得在仓库内创建密钥文件或备份；若日志意外包含敏感信息，应脱敏并报告，不复制扩散。
- 产物（AppImage/deb/rpm）如果只是测试构建，保留在 M2-Temp 或记录路径/SHA256 即可；如需长期保留，由用户决定复制到 Windows 工作区/其他正式位置，不默认放 Important/系统盘。

### 6.3 NAS 无头环境注意事项

- NAS 可能没有显示服务/桌面环境；计划 L8 前先探测 `Xvfb`、`DISPLAY`/`WAYLAND_DISPLAY`、D-Bus 会话等。
- 无桌面时可做：环境/挂载确认、编译、单测、typecheck、CLI/桥接器可无头测试、若 Xvfb 可用做启动冒烟。
- 无桌面无法验证：窗口渲染/拖拽、AppIndicator 托盘、桌面通知、图形终端一键启动、Wayland/NVIDIA、完整核心页面交互等；必须明确标为“需图形桌面/Fedora 后续”，不得写成通过。
- 不在 NAS 上为了验证桌面功能擅自安装完整桌面环境/重型依赖到系统盘；需要时先征询用户并在后续 Fedora/桌面环境验证。

## 7. 风险与回退

| 风险 | 影响 | 应对/回退 |
| --- | --- | --- |
| Linux 编译依赖缺失（WebKitGTK/GTK/AppIndicator/clang/lld/libsoup/libssl） | L8 无法编译/打包 | 先用探测命令确认；优先使用已有环境/容器或 GitHub Actions（需授权）；原生安装系统依赖前需用户确认，不写入系统盘临时文件；阻塞则记录并跳过 |
| Rust target/缓存撑爆磁盘或误写系统盘 | 违反存储约束、拖慢 NAS | 强制 `M2_WORK`/`CARGO_HOME`/`CARGO_TARGET_DIR`/`TMPDIR`/缓存指向 M2-Temp；只构建必要形态；监控 `df -h`；发现误写立即停止并清理 M2-Temp 可丢弃文件，不删除工作区重要文件 |
| M2-Temp 随时损坏/失效 | 构建产物/副本丢失 | 只放可丢弃文件；源码/成果在 Windows/GitHub；损坏即标记阻塞并停止，不把副本转存到 rootfs/Important 作为替代 |
| 无桌面环境/Xvfb 不可用 | 无法完成 GUI/托盘/通知/终端/Wayland 验证 | 仅做 headless 可测项；明确列为“需图形桌面/Fedora 后续”，不伪装通过 |
| WebKitGTK/AppIndicator/Wayland/NVIDIA/不同桌面兼容问题 | 后续运行异常 | 记录环境和现象，归入 Fedora/桌面验证 backlog；参考 Linux 清单已知风险，不在无环境时臆断 |
| GitHub Actions 权限/推送/签名缺失 | 无法用 CI 构建、无法产出 `.sig`/签名 | 默认不 push/不发布；workflow 仅本地改；签名密钥只能后续通过 GitHub Secrets 配置；无授权项标记阻塞/次日；不擅自开启 updater artifacts |
| 与现有未提交 Windows 改动冲突 | 破坏用户工作或丢改动 | 每个 Worker 先看 `git status`/diff；只改允许路径；禁止 `git reset --hard`/`git checkout -- .`/`git clean`；冲突时停止报告，不做整文件覆盖；L10 对照 L0 基线检查 |
| 任务失败/超时/07:00 截止后仍在运行 | 计划失控或超时拖长 | 单任务最多手动重试一次；不做无限重试；一次只入队当前任务；07:00 后不派发新任务，等最后一个子代理完成即汇总停止；L8 命令设时间盒 |
| 凭据泄露 | 安全风险 | 不写凭据到任何仓库/计划/简报/产物/日志；传输与访问由用户授权；发现泄漏立即停止、脱敏并报告 |
| 测试/验证结果被夸大 | 错误决策 | 只有 L8 真实输出才算 Linux 已验证；文档回写区分“代码完成未验证/需 NAS/需桌面/Fedora/阻塞”；verifier/reviewer 核对证据 |

**回退原则**：不执行工作区级破坏性 Git 回退（避免丢失其他人未提交改动）；若某任务改动引入问题，由主 Agent 在时间允许时另派对应角色做最小修复，否则记录并在次日处理。NAS 可丢弃工作副本/构建产物可直接删除重建；Windows 工作区源码与未提交改动不得删除。

## 8. 交付物与完成定义

### 8.1 今晚结束必交内容

1. 主 Agent 最终汇报（见固定模板）。
2. 各任务实际修改的允许路径文件（未 commit/push）。
3. 可执行的检查结果汇总（`git diff --check`、typecheck、相关单测、Rust 检查等）。
4. L8 若执行：NAS 环境/挂载确认、构建/测试结果、产物路径与 SHA256（如有）、阻塞项。
5. L9 若执行：更新后的 Linux 清单状态与 `docs/maintenance/linux-validation-zh.md` 验证记录。
6. 未完成/阻塞项与次日建议（L10–L12 等）。

### 8.2 完成定义

- **运行合规**：00:15 左右开始，07:00 后未派发任何新任务；若有运行中子代理，等其完成唤醒后汇总并停止，未重试/未自动派下一项；需要用户选择/决策的事项直接跳过并记录为待确认；未破坏 Windows 现有未提交改动；未写凭据。
- **阶段产出**：至少完成 L0–L7 可执行范围内尽可能多的任务（若因时间/环境阻塞，明确记录）；L8 尽力执行并如实记录；L9–L12 若未完成列入次日。
- **结果可信**：所有“已验证”均有真实 Linux 命令输出；否则统一标注“代码完成未验证/需 Debian NAS/需桌面/Fedora/阻塞”。

### 8.3 主 Agent 最终汇报固定模板

```markdown
# AIswitch+ Linux Goal 模式阶段汇报（2026-12-31 00:15–07:00）

1. 时间与停止状态
   - 是否在 07:00 后停止派发：是/否（说明）
   - 最后一个子代理完成时间：
   - 是否有运行中/未完成子代理：

2. 任务与队列记录
   | 任务 ID | 角色 | queue ID | job ID | 状态 | 结果摘要 | 日志/报告路径 |
   | --- | --- | --- | --- | --- | --- | --- |
   | ... | ... | ... | ... | ... | ... | ... |

3. 已完成任务与文件变更
   - 按任务/角色列出修改文件路径（说明未 commit/push）
   - 明确保留的既有未提交改动

4. 构建与验证结果
   - 已执行命令/环境/结果（typecheck、单测、cargo check/test、git diff --check 等）
   - 未执行或阻塞项及原因（不编造结果）

5. 产物与校验（如有）
   - 类型（AppImage/deb/rpm）、路径、大小、SHA256；标注是否在 M2-Temp 可丢弃

6. 阻塞、待确认与未完成项
   - 需要用户做选择/决策的待确认事项（说明具体选项与影响）
   - 需要用户授权/凭据/桌面环境/GitHub 推送/Fedora 的具体事项

7. 次日建议（按优先级）
   - 1) ...；2) ...；3) ...

8. 未提交文件清单与工作区状态
   - git status --short 摘要（不含任何密钥/凭据）
```

## 9. 参考文档

- [AIswitch+ Linux 版特色清单与适配说明](../AISWITCH_PLUS_FEATURES_LINUX_ZH.md)
- [AIswitch+ 特色功能清单（平台总览）](../AISWITCH_PLUS_FEATURES_ZH.md)
- [Windows 特色功能清单](../AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md)
- [上游基线、移植与验证记录](../maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](../maintenance/windows-build-zh.md)
- [协作代理队列模式设计（已实施）](../AISWITCH_COLLAB_QUEUE_PLAN_ZH.md)
- [Linux 静态调研记录（现有调研报告）](../research/myaaxjn4-d646bbf3.md)
- [仓库 README](../../README.md) / [中文 README](../../README_ZH.md)
