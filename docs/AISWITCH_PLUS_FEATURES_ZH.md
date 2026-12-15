# AIswitch+ v4 特色功能清单

更新日期：2026-12-15；当前源码版本为 `4.0.53.2`（上游底座 `4.0.53` + Plus 修订 2，内部 semver `4.0.53+2`）。以 CC Switch 官方 `v4.0.53` 主线（上游提交 `8f0a0e4d0`）为底座，采用官方新版界面，只通过独立模块接入必要增强。官方已经提供的功能直接继承，不在 Plus 中重复实现第二套界面或服务。

## 本次同步结论

- 2026-12-15：新增独立「协作代理」页面，并升级为异步派发 + 反向唤醒。运行时采用固定 Node CLI + 协作 Skill，而不是可热切换 MCP：AIswitch+ 把桥接器安装到 `~/.aiswitch-collab`，并为 Codex、Claude Code、OpenCode 写入各自的协作 Skill。固定 Pi Worker 默认使用 `com / deepseek/deepseek-v4.1-flash / high`，每个项目保存一个 Pi session-id，后续任务继续同一会话；`send` 只把任务简报写入 job 并启动隐藏后台 `run-job` 后立即返回，Pi 在项目锁内后台执行，完整输出写入 `logs/`，完成后按环境变量识别 Codex / Claude / OpenCode 原会话并投递极短结果简报；Codex 使用 `codex queue --thread <id> --message <text> --resume` 入队，避免场外 `exec resume` 与活跃窗口争抢写入锁。该流程仅由用户当前消息显式调用 Skill 单次触发，不是项目常驻模式；固定 Pi 会话按 (project, role) 持久复用，默认 coder，主 Agent 可按需派发 builder/verifier，但记住的是固定会话而非自动触发模式；不修改 Codex MCP 配置，不重启 Codex app-server。状态检测与安装命令在后台线程执行，Node 版本只探测一次，避免进入页面阻塞应用主线程。页面可选择 Pi 的 provider/model 与思考档位，固定 session-id 保持不变；磁盘上的桥接器和 Agent Skill 会与当前内嵌内容自动比对，过期时显示“需更新”并把主按钮切为“更新全部”。
- 2026-12-13：请求日志在模型名后显示思考程度。代理请求从 `reasoning.effort`、`reasoning_effort`、Claude `output_config.effort`/thinking budget、Gemini thinking level 或 Antigravity `@effort-*` 提取；本地会话同步补齐 Codex `turn_context.effort`、OpenCode `model.variant`、Pi/Oh My Pi `thinkingLevel`，Claude Code 通过 `api-request.params.output_config.effort` 与回复关联。升级后会一次性回填可确认的历史记录，未知档位保持为空。
- 2026-12-13：OpenCode 模型详情新增图形化「思考档位」开关，直接编辑官方 V2 `capabilities.reasoning.effort`。打开已有供应商时会扫描全部模型，依次采用供应商 `/models`、同地址预设/Pi `thinkingLevelMap`、models.dev、历史实际 variant 和 OpenCode SDK 默认档位自动填充，不再要求手写 JSON。额度查询同时兼容 V2 `settings.baseURL/apiKey` 与旧版 `options`，Command Code 等套餐额度可正常读取。
- 2026-12-13：OpenCode V2 原生配置校验按官方 schema 接受可选的 `capabilities.tools/input/output/temperature`，并支持只声明 `capabilities.reasoning.effort` 的模型；不会再因缺少其他 capabilities 子字段而误判整份配置无效。
- 2026-12-13：完成通知升级为独立「通知监控」页面，并按 Agent 分别启用或暂停；新增 OpenCode、Pi、Oh My Pi、Antigravity CLI 的完成与错误跟踪。
- 2026-12-13：上游底座从 `4.0.52` 推进到 `4.0.53`，合并 35 个上游提交。新增每个官方账号独立供应商卡片、按供应商控制上游请求流式/非流式、导入本机未纳管 MCP、Grok Build 官方配置编辑、Codex 0.177 供应商 ID 兼容、Codex 自管 MCP 保留、Codex Fast/长上下文计价、会话只看章节和 Windows Scoop 工具升级。
- 2026-12-12：RTK 设置页改为状态仪表盘，统一展示安装状态、版本、命令数、估算节省量、输出压缩率及各 Agent 接入路径；所有 RTK、版本探测、统计、接入和卸载进程在 Windows 上使用隐藏控制台，不再因刷新或切换弹出黑框。
- 2026-12-12：OpenCode 新安装默认使用 v2 的 `@opencode/cli` 与 `https://opencode.ai/v2/install`，1.x 仅在已有 1.x 安装需要更新时继续沿用自己的 `opencode-ai` 通道；手工一键安装总表与自动安装按钮同步。
- `4.0.48` 至官方 `4.0.53` 已吸收 Qoder CLI、引导教程、Antigravity 应用内账号登录、全应用托盘入口、Codex 归档筛选、全部 19 个应用的配置目录设置、Antigravity Gemini 4 思考等级、Claude Desktop 请求覆盖、Codex 工具模式、用量排序、WorkBuddy AI 和额度时间进度线。
- Plus 继续只保留下列六项长期功能：目录迁移与 Junction、Codex 历史导入导出、会话废纸篓、YOLO、完成通知和 Claude/Codex 插件目录迁移。独立插件市场仍不恢复，插件安装、启停和卸载回到各应用官方 CLI。
- 原有低耦合增强继续保留：可移植会话恢复命令、模型能力自动匹配、RTK、工具日志、OMP 路径检测、品牌与更新保护。OpenCode SQLite 会话现在复用会话页删除按钮，通过官方删除命令清理子会话和关联记录。
- 官方 Stack 聚合、MiniMax Code、Qoder CLI、WorkBuddy AI、账号中心、MCP、Skills、Prompts、账单用量和同步功能完整继承；旧版额外供应商过滤、推广隐藏和旧界面壳层仍不恢复。

## 六项保留功能

| 功能                   | 入口                                                       | 当前范围                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 程序位置与数据目录迁移 | 应用页首次安装程序位置；设置 → 应用增强 → CLI 数据目录迁移 | Windows 下部分工具可选首次安装的程序位置；多种 CLI 支持单独迁移数据目录；Hermes 支持程序、Home、Desktop 状态和其他持久数据的整体迁移。**其他工具仍不保证通用的一键整体安装或整体迁移**，详细范围和限制见下方                                                                                                                        |
| Codex 历史导入导出     | 设置 → 应用增强；会话页导出所选                            | ZIP 导出、预览、选择性导入、冲突与哈希校验、mtime 保留、普通及压缩 rollout 兼容；导入成功后刷新会话查询；附带历史可见性修复。会话列表和阅读器可一键复制完整的“进入项目目录并恢复”命令，Windows 使用 `Set-Location -LiteralPath`，可直接粘贴到任意 PowerShell                                                                        |
| 会话废纸篓             | 会话页 → 废纸篓                                            | 支持的文件会话先移入产品废纸篓；批量恢复、全选/取消全选、二次确认后永久删除；展示供应商、会话 ID、删除时间及原路径。OpenCode V1/V2 SQLite 会话可在同一按钮下通过官方命令永久删除，子会话和关联记录一起清理                                                                                                                          |
| YOLO                   | 设置 → 应用增强                                            | Claude/Codex 独立或一键开启、状态检查、聚焦刷新、修改前备份和最近 10 份保留；跨供应商切换及路由接管已有回归覆盖                                                                                                                                                                                                                     |
| 完成通知               | 设置 → 通知监控                                            | 独立页面按 Agent 控制 Codex、Claude Code、OpenCode、Pi、Oh My Pi 和 Antigravity CLI 的完成跟踪；支持完成/错误通知、测试通知、增量扫描和去重。Pi/Oh My Pi 读取最终 assistant 状态，OpenCode V1/V2 使用 SQLite 增量游标并兼容旧单消息 JSON，Antigravity 读取最终 PLANNER_RESPONSE；Pi 系只跟踪主会话并排除子代理/fork；应用需继续运行 |
| 插件目录迁移           | 设置 → 应用增强                                            | 仅保留 Claude Code / Codex `plugins` 目录的 Junction 迁移与改迁；插件安装、卸载、启停由各应用官方 CLI 负责，应用内不提供独立插件市场                                                                                                                                                                                                |

### 迁移边界

- Windows 应用页对 Claude Code、Codex、Gemini CLI、OpenCode、OpenClaw、Pi、DeepSeek Harness 和 Oh My Pi 提供首次安装程序位置选择。默认建议根目录为 `D:\AI`，目标为 `<根目录>\<工具名>\program`；Oh My Pi 使用 `oh-my-pi`，DeepSeek 当前使用命令名 `dsh`。Oh My Pi 使用官方 Binary 安装器，其余使用 npm。MiniMax Code、Kimi Code、Grok 和 Antigravity 当前没有该选择入口。
- 应用增强中的数据迁移与程序安装位置通常是两个独立操作，不会自动把程序、会话、附件、缓存和配置一起迁移。普通数据目录迁移覆盖 Claude Code、Codex、Grok Build、OpenCode、Antigravity、Pi 和 Oh My Pi 的对应受管路径；Antigravity 入口主要处理程序目录，不等同于所有会话数据迁移。2026-12-11 起 MiniMax Code、Kimi Code、DeepSeek Harness 不再提供应用增强中的迁移入口，这三个应用的其他官方能力保持不变。
- Hermes 使用独立整体布局：`%LOCALAPPDATA%\hermes` 整体迁往所选根目录的 `home`，`%APPDATA%\Hermes` 整体迁往 `desktop`，默认厂商根目录为 `D:\AI\hermes`。两处原路径分别保留 Junction；程序、会话、配置、认证、Skills、插件、缓存及 Desktop 用户状态均随目录移动。AIswitch+ 的 `hermes_config_dir` 只影响配置读取覆盖，不会被误当作 Hermes 实际 Home。
- Hermes 安装中的内部 Junction 会在新根目录按相对目标安全重建；只接受仍位于 Hermes 管理树内的 Junction。迁移器会在复制前检查 Hermes Desktop、CLI 和 gateway，检测到运行进程时返回错误并停止迁移。
- Hermes 的依赖环境按安装绝对路径哈希。首次从新根目录启动时，官方启动器可能提示 `no dependency environment is committed for this install` 并自动执行依赖修复，或要求运行 `hermes pm repair`；等待修复完成后即可继续使用，会话、配置和 SQLite 数据不会因此被重置。
- 对部分检测到程序入口或会话数据位于待迁移目录内的布局，程序会拒绝单独迁移，避免破坏入口或遗漏程序。该防护依赖可探测的路径，不覆盖所有安装方式，不能替代整体迁移。
- 程序安装位置、数据位置和 Node/npm 运行时分别管理；Node/npm 本体及其他全局包不随工具迁移。升级前记录托管位置、升级后尝试检查和恢复，但各官方安装器与自更新方式尚未逐项端到端验证，不能保证所有工具升级后保持位置。
- 迁移前退出对应工具，并等待安装、升级和卸载结束；当前没有通用跨操作互斥锁。Hermes 已有 Desktop、CLI、gateway 运行检查，其他工具仍不保证自动检测全部运行进程。复制、多个入口切换、回滚和真实数据一致性尚需各工具专项验收。
- Codex Desktop 根目录、配置、认证和 SQLite 状态保留本地；只迁移允许的会话、归档和附件子目录，不将整个 Codex 根目录 Junction 到目标盘。
- 路径以实际检测结果展示；不存在的目录显示“尚未生成数据目录”，建议目标不冒充当前目录。OpenCode 配置与数据目录分别显示。Pi 外部 `sessionDir` 和项目目录不在迁移范围。
- Skills 存储迁移使用官方功能；Claude Code / Codex 插件目录在应用增强中单独迁移。
- 后续目标是以工具自身目录容纳程序及会持续增长的会话、附件、日志和缓存；须逐个适配安装器、数据位置和升级机制。Codex/Claude 本体暂不要求迁移。按 2026-12-11 的决定，MiniMax Code、Kimi Code、DeepSeek Harness 不再纳入应用增强迁移范围。

### 历史与废纸篓边界

- 历史 ZIP 不包含认证、配置、SQLite 或机器状态；导入只追加选定内容，不覆盖冲突文件。索引重建失败单独报告，列表刷新不因此取消。
- 废纸篓保存会话文件本体，伴随目录保留。恢复前重新验证路径，原位置已有内容时拒绝覆盖；永久删除直接从磁盘删除产品废纸篓中的条目，不能恢复。
- OpenCode V1/V2 的 SQLite 会话沿用同一个删除按钮，通过 OpenCode 官方删除命令连同子会话和关联记录永久删除，不进入废纸篓；确认框会明确提示不可恢复。Hermes SQLite 仍不支持废纸篓。Antigravity、MiniMax Code、Kimi Code、DeepSeek Harness 需在原生工具中删除，以维护其存储一致性。
- Codex 移入废纸篓后，Codex Desktop 的索引和侧栏状态不会自动完整清理；之后打开旧索引仍可能遇到 `failed to resolve rollout path`。永久删除只清理废纸篓，不等同于完整的 Desktop 状态修复。
- 所有条目永久删除成功后关闭弹窗；部分失败时保留失败项和选择状态，可重试或关闭。空列表也有明确关闭入口。

### 插件边界

AIswitch+ 不提供插件市场、安装、卸载、启停或市场源管理。请使用 `claude plugin …`、`codex plugin …` 等各应用官方 CLI；应用增强只负责 Claude Code / Codex 的 `plugins` 目录迁移。每次启动都会清除旧插件页缓存，不改动官方 Codex 随运行时提供的插件，也不删除 RTK 接入文件。

## 其他保留增强

- AIswitch+ 品牌、图标和 Windows 安装身份 `com.aiswitch.desktop`。
- 工具安装/更新日志：保留最近 100 条，支持刷新、打开目录和清空；日志失败不改变工具操作结果。
- 统一供应商复用：Claude、Codex、Gemini、Pi 和 Hermes 可共享同一组 API 地址与 Key，并分别保存模型和协议。自定义供应商卡片的“复制到其他应用”会预先填入现有卡片中的公共配置，选择目标应用后生成各自供应商。
- AIswitch+ 自有更新：启动时和后台每 6 小时读取 `boostemotion/aiswitch-plus` 的 `builds-latest/latest.json`；设置 → 关于同时显示 AIswitch+ 自身更新与上游 CC Switch 跟进状态。更新清单按“上游三段版本 + Plus 修订位”比较，例如 `4.0.53.1` 高于 `4.0.52.9`；下载 Windows NSIS 安装包后校验清单中的 SHA256，再通过隐藏安装助手静默更新并重启。自动下载开关、后台缓存和安装前代理清理沿用现有流程；便携版及非 Windows 平台继续打开 Release 页手动更新。上游 CC Switch 仍只提醒，不自动安装。
- 上游跟进提醒：启动后检查官方 CC Switch 最新正式版，与本项目记录的上游底座版本比较；设置和关于页提示，并在关于页展示该版本的官方发布说明（最多 20,000 字符），可手动刷新或打开官方发布页。它独立于 AIswitch+ 自身更新，不下载或安装上游软件；合并新版底座后需同步更新 `src/lib/upstreamUpdate.ts` 的基线。仅显示最新正式版，不汇总中间版本。
- 模型能力自动匹配：从供应商 `/models` 读取上下文窗口、最大输入和输出、扩展思考、图片输入和思考档位；直报值优先，再用同地址预设、同地址 Pi 模型、OpenCode 历史 variant、models.dev 的供应商/原厂资料、本地精确模型目录及 OpenRouter 公开目录补缺。`codex-auto-review` 使用 Codex 内置目录的 272K 窗口与推理档位，DeepSeek V4.1 Flash、Qoder、WorkBuddy 等已核对模型可从本地目录补齐，并兼容上游新增的 Gemini 协议无前缀模型 ID。打开表单或重新拉取列表时，已有模型行会静默补全一次。OpenCode 的自定义聚合模型可复用 Pi 已核对的 `thinkingLevelMap` 和该供应商历史中已经跑通的 variant，即使中转站 `/models` 只返回模型 ID 也能显示思考开关。OpenRouter 只读取 `context_length`，要求完整 ID 或去掉命名空间后的 ID 唯一匹配；`max_completion_tokens` 等输出上限不会被当成上下文。写回只补空白能力、把支持项从关闭改为开启，并仅修复旧版 GPT 自动写入的精确 `272000` 标记；手填值和已有明确开关保持不动。Pi 编辑已有模型时，启用推理或已有合法 `thinkingLevelMap` 都会显示可编辑的思考档位。
- Oh My Pi 检测：Windows 下除 PATH 和默认原生安装目录外，还检查已配置数据根目录的 `program` 子目录及已记录的受管程序目录；安装记录已识别但独立版本探测缺失时，应用页可使用安装记录显示版本。
- RTK：设置 → RTK 采用状态仪表盘展示安装版本、本机命令输出节省统计和各 Agent 接入状态，并可管理 Claude Code、Codex、OpenCode、Antigravity、Pi 和 Oh My Pi 的 RTK 接入；Windows 后台调用统一隐藏控制台。Windows 可通过 WinGet 安装 RTK，要求 RTK 1.1.0 或更新版本；接入配置后不需要 AIswitch+ 在后台运行，修改后应重启对应 Agent。统计是 RTK 对命令输出的估算，不代表总 token 或费用节省。
- 协作代理：侧栏「协作代理」页面安装 `~/.aiswitch-collab/aiswitch-collab.mjs` 和 Codex / Claude Code / OpenCode 的 `aiswitch-collab` Skill，并支持单独卸载或自动检测过期后更新。固定 Pi Worker 只加载 `read/grep/find/ls/bash/powershell/edit/write` 基础工具，关闭扩展、MCP、Skills 和项目上下文文件的自动扫描；模型、思考档位、角色、session-id、最近任务与唤醒状态保存在 `~/.aiswitch-collab/`（`config.json`、`projects/`、`jobs/`、`logs/`、`locks/`）。Skill 显式限定为一次性流程，记住的是固定会话而非自动触发模式：主 Agent 决定角色和派发数量，默认一个 `coder`；耗时编译/验证可在 coder 完成后交给固定 `builder`/`verifier` 后台会话，避免与写代码 Worker 并发。主 Agent 写自包含简报并异步 `send` 后立即结束回合，不等待、不轮询、不自行审核或重跑测试；Pi 后台完成并复用同一 (project, role) 会话，完成后唤醒原主会话，只汇报 done/failed、短 summary 与日志路径；Codex 通过 `codex queue --resume` 投递到队列，活跃窗口不再发生 thread-store active writer 冲突。唤醒失败、超时或未检测到主会话会单独记录，不覆盖完成状态。页面支持从固定会话直接跳到 Pi 会话历史、按角色重置和打开目录，Windows 下后台 Node / Pi / 唤醒子进程均隐藏控制台；页面可读取 Pi 可用模型并保存全局 provider/model/思考档位，下一任务继续原 session-id 但改用新配置；旧无角色 state 按 coder 兼容；AIswitch+ 关闭后 Worker 仍可由主 Agent 的 Shell 调用。
- OpenCode 和 Antigravity 使用 RTK 官方插件；关闭时重命名其插件入口以保留内容，重新开启时恢复。已存在不明文件或 OpenCode 配置位置与 RTK 安装位置不一致时拒绝覆盖。Codex Hook 还取决于所用 Codex 版本及其 Hook 功能配置。DeepSeek Harness、Kimi Code 和 Grok Build 暂无自动接入开关。

- 请求日志思考程度：`proxy_request_logs.reasoning_effort` 同时覆盖代理请求和本地会话导入；总 token、费用和模型聚合口径不变。未知档位不猜测、不显示。

## 直接继承官方

新版侧栏、供应商配置与预设、推广信息、MiniMax Code 完整入口、官方账号中心、模型目录、结构化会话阅读器、MCP、Skills、Prompts、用量、备份及 WebDAV/S3 等继续沿用官方。旧版布局、中文单语言限制和额外供应商过滤不再移植。

聚合模式沿用官方 Stack：将多家模型发布到客户端选择器，以带供应商标识的模型 ID 经本地代理转发；选哪家就发哪家，不自动故障转移。AIswitch+ 需保持运行，Codex 目录变更通常需重启客户端。详见[聚合指南](./guides/aggregation-mode-guide-zh.md)。

## 明确尚未迁回

1. Windows Antigravity 官方账号能力已由上游 4.0.48 补齐应用内 Google 登录；这里不再把它列为缺失，但真实 Windows 账号、额度与切换仍需实机验收。
2. 旧版账号文件导入/预览/去重、加密目录、列表管理及手动健康检查。官方 OAuth 账号中心不能代替这套独立的文件账号管理功能。

这两项保留为功能缺口，不宣称已实现。工具版本探测的旧版防卡顿策略也没有整体移植，性能以实测为准。

## 验证与文档入口

2026-12-15 的协作代理与 2026-12-13 的 OpenCode 思考档位、V2 凭据改动通过 TypeScript、Prettier、rustfmt、生产前端构建和全量前端测试（排除本机缺少 `bash` 的 CI 工作流夹具）5314/5314；协作代理桥接器两次实机派发复用同一 Pi session，Rust 协作代理测试 9/9、应用更新器测试 6/6 通过；OpenCode 图形化档位、全模型自动补全、SDK 默认 variant、Pi 映射、历史 variant 合并、V1/V2 原生配置写入及 Command Code V2 凭据均有定向前端与 Rust 测试。设置/导航/语言/命令注册重点测试以及 17 项监控后端测试继续通过；覆盖 Codex、Claude、OpenCode SQLite 与旧 JSON、Pi、Oh My Pi、Antigravity 的解析、游标、去抖和历史跳过。请求日志思考程度代理链路另通过 53 项 Rust 协议/日志/迁移测试和 110 项前端用量测试；同一官方 `4.0.53` 版本内进一步通过会话导入回归测试，覆盖 Codex、Claude、OpenCode、Pi、Oh My Pi 及其历史游标回填。真实 CLI 运行效果需安装本轮重构建包后验收。

2026-12-11 的 `4.0.52` 历史验证为：全量前端测试排除仅依赖 POSIX `bash` 的 CI 工作流夹具后 5230/5230 通过，OpenCode 删除和模型能力 Rust 定向测试 57/57 通过。

- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线、移植与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [用户手册](./user-manual/README.md)
