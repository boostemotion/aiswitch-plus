# AIswitch+ v4 Windows 特色功能清单

本文件不维护固定版本号；实际版本以 `package.json`、Git 标签、Releases 和安装包为准。当前 AIswitch+ 实际构建、维护和发布为 Windows 版；Windows 特色功能以 CC Switch 官方新版界面与功能为底座，只通过独立模块保留必要增强；官方已有能力直接继承，不重复实现第二套界面或服务。

> 平台总览：[特色清单索引](./AISWITCH_PLUS_FEATURES_ZH.md) · [Linux 特色清单与适配说明](./AISWITCH_PLUS_FEATURES_LINUX_ZH.md)

## 版本与更新通道

- **AIswitch+ 自身更新**：只读取本仓库 `boostemotion/aiswitch-plus` 的 GitHub Release 的 `releases/latest/download/latest.json`，每个版本独立发布到 `v<版本>` Release，按“上游三段版本 + Plus 修订位”比较（例如 `x.y.z.2` 高于 `x.y.z.1`）。Windows 安装版支持应用内下载、SHA256 校验和安装并重启，自动下载开关与已下载/下载中状态在“设置 → 关于”显示；便携版打开本产品发布页手动更新。
- **上游 CC Switch 跟进**：只检查 `farion1231/cc-switch` 最新正式版并与当前上游底座版本比较，提供手动检查、最新版本提示和“打开上游发布页”。当前上游底座为 CC Switch `4.0.65`（基线记录见[上游基线与验证记录](./maintenance/upstream-rebuild-zh.md)）。它只用于提醒人工决定是否合并底座，不安装上游 CC Switch，也不影响 AIswitch+ 自身更新。
- 两个通道在“设置 → 关于”中为独立区块，标题、按钮、状态与入口明确区分。

## 会话历史与模型能力

- **模型能力自动匹配**：从供应商 `/models`、同地址预设、Pi `thinkingLevelMap`、OpenCode 历史 variant、models.dev、本地模型目录和 OpenRouter 公开目录补齐上下文窗口、最大输出、推理/图片能力与思考档位；只补空白或把支持项打开，保留手填值与明确关闭状态。解析供应商模型列表时支持嵌套 `capabilities.reasoning.effort`（兼容数组及 `supported` 标记、去重与规范档位顺序），并对 `deepseek-v4.1-flash-*` 数字/`eco` 变体回落到已核实的内置档位 `low/high/max`，避免误用 `low/medium/high`。OpenCode V2 原生配置写入/读取时会把 V1 遗留的 `options.setCacheKey` / V2 `settings.setCacheKey` 自动迁移为 `compatibility.supportsPromptCacheKey` 并摘除请求参数，避免上游以不支持参数返回 400；OpenCode 模型详情可直接编辑 V2 `capabilities.reasoning.effort`；Pi 编辑已有模型时，启用推理或已有合法 `thinkingLevelMap` 都会显示可编辑档位。
- **会话历史本地重命名与子会话隐藏**：会话列表行的「更多操作」菜单与阅读页页头「更多操作」菜单均提供「重命名…」，弹窗支持输入保存、取消与「恢复原始标题」。自定义标题只保存在 AIswitch+ 本地数据库 `session_title_overrides`（v34 迁移创建，当前 `SCHEMA_VERSION = 35`，按 `provider_id + session_id` 唯一），不会修改 OpenCode/Codex/Claude/Pi 等任何应用的原始会话文件或原始标题字段；列表、详情标题、搜索与导出文件名统一显示自定义标题，清除后回退原始自动标题；支持中文/Unicode，限制 200 字符，拒绝空白与控制字符。会话历史列表、分组计数与搜索同时隐藏子代理/子会话与协作 Worker 会话：OpenCode 按 `parent_id` 过滤子会话，Codex 兼容 `session_meta.source.subagent` 与状态库 `thread_spawn_edges`/`agent_role`，Claude 排除 `subagents/` 目录及 `agent-*`/`journal.jsonl`，Pi 排除嵌套子会话并隐藏协作桥接器 `projects`/`jobs` 记录的 Worker 会话；顶层主会话仍正常显示、排序、重命名、搜索与打开。

- **用量统计与定价**：用量页支持按项目/会话细分；修复 `group/auto-*` 网关模型别名未定价（如 provider `tokey` 的 `group/auto-deepseek-v4-1-flash`、`group/auto-kimi-k3-2-flash` 按 canonical `deepseek-v4.1-flash` / `kimi-k3.2-flash` 匹配，保留显式自定义 alias 优先；不改 Pi model/request_model 语义与 seed）；启动时回填最近明细零成本 `group/auto-*` 行（幂等，超 30 天剪枝旧汇总不可逐条恢复）；`muse-ember-1.1`、`deepseek-v4.1-flash-fast/free/eco`、unknown 仍保持未定价/待价格确认。

## 协作代理

- **项目级激活**：项目初始为未激活（低积极性），仅在用户当前消息显式调用 `aiswitch-collab` 或明确要求协作代理 / 派 Pi 子代理 / 固定 Pi Worker 时启用。首次显式调用或首次成功派发会在 `projects/<key>.project.json` 持久化 `activated: true`；此后同一项目内的普通编码、修复、探索、构建、验证和审查任务由主 Agent 主动派发给固定 Pi Worker，无需再次显式调用。激活只作用于当前项目，不影响其他项目；可通过 `project --project <dir> enable|disable|status` 管理。主 Agent 派发后立即结束回合，不 sleep、不轮询、不等待、不自行实现、不审核 diff、不重复测试。激活时桥接器会在项目根目录的 `AGENTS.md` 与 `CLAUDE.md` 写入托管区块（停用时仅移除该区块），使未再次显式调用 Skill 的普通回合也会先查激活状态并按阶段选择角色派发；Worker 完成唤醒后主代理先汇报结果，再自动派发下一阶段，直到整体完成、阻塞或需要用户决定；桥接器更新安装时也会为已激活项目补齐该区块。
- **主代理接入**：侧栏「协作代理」页面为 Codex、Claude Code、OpenCode 安装、更新或单独卸载 `aiswitch-collab` Skill；桥接器与 Skill 使用独立版本（当前桥接器 1.18.0：Goal M1–M5 的 `goal create/list/status/--help`、`goal start/advance/decision/report`、DAG 自动派发/对账、deadline 门控、T0–T4 分层/自动 verifier + isolated blind reviewer/回修上限/严格 `GOAL_VERDICT`、共享报告与 Goal 只读页签、可选关机钩子默认关闭/双重门控/dry-run、只读 API 与脱敏、可选 Worktree 并行模式；Skill 仍为 1.13.0，Goal/M3/M4/M5 文案未更新）并按三段数字版本比较（兼容 `v` 前缀与预发布后缀，非法值回退内容字节比对）：未安装显示未安装，本地较旧才显示“需更新”且方向为“本地旧版本 -> 应用内置新版本”，本地较新显示“本地较新”且不提示更新，相等显示已就绪。安装/更新桥接器与 Skill 在后端同样校验版本，本地已高于应用内置版本时保持原文件不变，禁止默认降级覆盖。
- **固定 Pi Worker 与硬性权限限制**：主 Agent 按确定性领域路由派发：仅前端（React/TypeScript 组件、页面、hooks、样式交互、i18n、前端 API 封装及前端测试）派 `coder-frontend`，仅后端/Rust/桥接器（Tauri 命令、服务、数据库、MCP/Pi/OpenCode/Codex 配置、`collab_worker.js` 及后端测试）派 `coder-backend`，仅文档/README/发布资料派 `coder-docs`；`coder` 仅作为真正跨前端+后端且强耦合难以拆分时的明确兜底（非默认，任务简报必须写明跨领域理由）。派发前先依据目标、影响文件与 `git status` 判定领域，不确定先派 `explore` 只读确认；前后端同时涉及优先拆成按依赖排序的独立任务分别派对应角色；构建/编译/打包/发布派 `builder`，验收/测试验证派 `verifier`，只读调研派 `explore`，代码/diff 审查派 `reviewer`。每份简报必须写明领域、允许修改路径、明确禁止范围、验收/验证命令及依赖；角色不得越界，执行中发现需要改其他领域文件必须停下汇报，由主 Agent 追加或另派，禁止随手混用多个 coder 角色或默认都派 `coder`。每个 `(project, role)` 拥有独立固定 Pi `sessionId`、state 和日志。协作代理页面维护持久角色定义库（`roles.json`，v2 自动迁移旧 v1 角色库），每个定义仅含安全角色名、一行说明、角色提示词和默认权限（`exclusive` / `read-only`），内置 `coder`、`coder-frontend`、`coder-backend`、`coder-docs`、`builder`、`verifier`、`explore`、`reviewer`；用户可增删改并持久化。派发时桥接器解析角色定义，将提示词与权限快照存入 job，并把角色提示词与任务简报合并发送给 Pi，因此派发后编辑角色库不会影响进行中的任务。`coder`、`coder-frontend`、`coder-backend`、`coder-docs`、`builder`、`verifier` 默认独占，同一项目同时只允许一个独占工作区 Worker；直接派发撞到忙碌独占槽位时桥接器会自动入队兜底（见下方队列条目）；并发层与能力层分离：独占锁不等于源码写权限。`coder`、`coder-frontend`、`coder-backend`、`coder-docs` 拥有读/搜索/shell/源码写/构建测试/网络（各角色按领域路径边界使用）；`builder` 拥有读/搜索/shell/构建测试与产物写，但无 `edit/write`（构建错误交回对应 coder 角色）；`verifier` 拥有读/搜索/shell/测试验证，无 `edit/write`；`explore`/`reviewer` 为并行只读研究角色，获得 `read,grep,find,ls,bash,powershell`，可做只读搜索与只读 shell 调研（如 git diff/log、rg、curl、gh），但始终不含 `edit/write`，不得修改项目文件。`explore` 的调研报告采用受控输出：worker 在最终回复中用 `<!-- AISWITCH_REPORT_BEGIN -->`/`<!-- AISWITCH_REPORT_END -->` 包裹正文，由桥接器保存到项目的 `docs/research/<jobId>.md` 并在 job 记录 `reportPath`（不允许直接写项目文件）；其他只读角色仅获得 `read,grep,find,ls`。内置只读角色即使派发时带 `--write` 也保持只读，角色库中改为独占同样无效，旧固定会话状态中错误的 `exclusive` 会纠偏为只读；保存自定义角色后可用 `--write` 显式赋予独占语义。权限始终由桥接器强制执行，角色定义（含提示词或额外字段）不能绕过独占锁或只读工具限制；未在角色库保存的未知角色（如 `researcher`）返回 `UNKNOWN_ROLE` 且不创建任务，同一固定会话也不能重叠派发。
- **异步派发与唤醒**：`send` 把任务简报存入 job、更新 state 并启动隐藏后台 `run-job` 后立即返回；Pi 后台执行并写入完整 `logs/`，完成或失败后按主 Agent 环境反向唤醒原会话。Codex 使用 `codex queue --thread <id> --message <text> --resume` 安全入队，Claude / OpenCode 使用独立 argv；唤醒只传递短 summary、日志路径和“只汇报 done/failed、不读源码/diff、不审核、不重跑测试”的约束。唤醒失败、超时或未检测到主会话单独记录为失败/不可用，不覆盖任务完成状态。
- **两种项目模式与队列协作**：项目模式通过 `project --project <dir> --mode single|queue` 保存，缺省 `queue`（推荐的长期协作模式）；旧状态中的 `multi`/缺失模式自动兼容为 `queue`，`multi` 作为可选模式已移除（请求会被拒绝）。`single` 为单次派发、一次任务一次唤醒；`queue` 为任务入队、桥接器自动派发与信箱批量唤醒。队列命令为 `enqueue`、`queue list`、`queue cancel`、`queue retry`（沿用 `send` 的 `--project/--role/--write/--read-only/--task-file|--prompt` 参数风格）：入队快照任务简报并按槽位自动派发，重复 pending 简报去重返回已有任务 id；取消 pending 直接置为 cancelled，取消 running 先写 `cancelRequested` 再终止对应 worker 进程树（Windows `taskkill /PID <pid> /T /F`，POSIX 进程组安全回退，校验 job/queue/PID 对应）。派发只发生在入队与 job 完成时（直接 `send` 完成后也会顺带对账队列并拉起 pending），无轮询、无守护进程；独占任务同一项目同时最多一个运行，只读并发上限由配置 `queueMaxReadOnlyParallel` 控制（缺省 3）。完成事件先入信箱，默认仅在队列排空需要汇总、failed 且无可派发项、或 cancelRequested 的 running 任务完成时合并发送一条批量唤醒；单任务可用 `--notify-on-done`（`enqueue`/`send`，忙碌自动入队与 `queue retry` 均保留该标记）opt-in 立即通知：任务终态立即唤醒主代理一次，内容含 queueId/jobId/role/status/summary、`reportPath`（如 explore 报告 `docs/research/<jobId>.md` 的绝对路径）与 logPath，并在条目记录已立即通知且后续批量唤醒不重复该任务；队列继续自动派发后续 pending。支持 `--priority <整数>`（缺省 0，可执行 pending 中高优先者先行、同级按入队顺序）与 `--depends-on <任务id>`（可重复或逗号分隔，依赖未 done 不派发，id 不存在时入队报错；依赖 failed/cancelled 时条目保持 pending 并在队列输出与批量唤醒中标记 blocked，不自动取消、不自动派发）。异常退出（非 0 退出、信号终止）与 `queueRunningTimeoutMs` 超时（缺省 0 表示禁用）默认终态为 failed 且不自动重试；仅当配置 `queueAutoRetry` 显式为 true（缺省 false，旧配置缺字段按 false 兼容）时最多自动重试一次（`attempts` 递增），正常返回的 failed 摘要不重试。取消请求（`cancelRequested`）的条目永不重试/永不派发、终态一律记为 cancelled；手动 `queue retry --id <id>` 不受该开关限制，会清零 attempts 与 `cancelRequested` 后重新派发。协作代理页面顶部有四分类页签（概览、队列任务、固定会话、角色定义，复用 Skills 页 PageTabs 的左对齐风格）：队列页签不再提供项目下拉或模式切换，按项目分组展示全部活跃队列（组头可折叠；默认展开全部有运行中队列任务的项目组，无运行任务或仅 pending 时全部折叠，手动展开优先），组内只显示 pending/running 活跃条目（角色、状态、任务摘要、优先级、尝试次数、阻塞原因、截短 jobId），组头计数只显示待处理/运行中（不显示失败数）；已完成、失败、已取消不在页面显示，但保留在桥接器最近 100 条已结束条目内，可用 `queue list` 查询。活跃行可取消（running 先写 `cancelRequested` 再终止对应 worker 进程树）；页面不提供失败重试，需要时由主代理用桥接器 `queue retry` 重置（`attempts` 归零、清除 `cancelRequested`）并重新派发。直接 `send` 撞到忙碌独占槽位时桥接器会硬兜底自动入队（返回 queue id 并在空位时自动派发，不再只靠对话记忆）。桥接器当前为 **1.18.0**（Goal M1–M5：Goal Spec/CLI、DAG 自动派发与 deadline 门控、T0–T4 分层路由、T2/T3 自动 verifier + isolated blind reviewer、回修上限、严格 `GOAL_VERDICT` 协议、一次性隔离会话/锁、共享报告/`goal report` json/markdown/text、Rust 只读 API、协作页 Goal 只读页签、结构化脱敏、可选 Worktree 并行模式（默认 shared、auto/1–3 并行、managed worktree/任务分支、任务级会话隔离、allowedPaths 冲突/越界阻断、保守本地合入 main 不 push、失败/冲突保留、共享目录安全与清理）；可选关机钩子默认关闭、双重门控 `stopPolicy.shutdown` && `goal start --allow-shutdown`、固定绝对路径 argv、dry-run/at-most-once，真实关机未实机验证；`waitForRunning=false`/`decisionPolicy`/`optional` 仍仅存储；无后台守护/定时器；真实大仓库/Pi 并发/GUI/关机未验证），内置 Skill 当前为 **1.13.0**（Goal/M3/M4/M5 文案未更新），分别用于显示、诊断与过期/防降级判断（按三段数值比较；相等或本地较新不算过期，无法解析时回退内容字节比对；安装与更新不会把较新本地版本覆盖回旧内置版本）。`wakeStatus`/`wakeError` 是单个 job 的唤醒投递结果，不是任务或固定会话健康状态：任务 done 后旧任务的唤醒失败不会长期显示（新任务开始时重置唤醒字段，后续唤醒成功清空旧 `wakeError`，job 内保留投递审计信息可查）。运行中的 job 可用 `append` 在回合间追加指令（下一回合以同一固定会话与工具集投递，不中断当前回合、不 kill 进程；queued/已完成/失败 job 改用 send/enqueue）。
- **Goal 模式（M1–M5 已实现）**：Goal 以 JSON 计划书/Goal Spec 为核心（`goal create/list/status/start/advance/decision/report`），支持依赖 DAG 自动派发、deadline（`all-terminal` 或 skip/cancel/keep，无后台定时器，依赖后续桥接调用触发）、T0–T4 分层路由、T2/T3 自动 verifier + isolated blind reviewer、回修上限（T0/T1/T4=0、T2=1、T3=2 硬上限）、严格 `GOAL_VERDICT` 协议、终态单次唤醒、共享最终报告与只读 Goal 页签（五页签序：概览/Goal/队列任务/固定会话/角色定义，只读查看，不提供启动/决策/取消/关机按钮）；可选关机钩子默认关闭，仅 `stopPolicy.shutdown === true` 且 `goal start --allow-shutdown` 双重授权时触发，固定绝对路径 argv、支持 `AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1`，真实关机未实机验证；结构化字段脱敏（原始 Worker 日志未全文脱敏）；`waitForRunning=false`/`decisionPolicy`/`optional` 仍仅存储；**Worktree 并行模式（M5 已实现）**：默认 shared 不变，`worktree.enabled=true` 显式启用；`parallelism` 默认 auto（硬上限 3）或 1/2/3，`goal start --parallelism` 可覆盖；managed worktree/任务分支、所有阶段在任务 worktree 执行、每 job 一次性会话隔离、allowedPaths 冲突等待/越界阻断、仅全 done+clean+baseRef 自动本地合入 main（不 push）、失败/冲突保留并转 `needs_decision`/`awaiting_merge`；共享目录默认 `node_modules`（junction/symlink 安全校验，不自动装依赖/不复制密钥）；真实大仓库/Pi 并发/GUI/关机未验证；不做 PR/CI/跨机。
- **页面与配置**：页面标题右侧有悬停问号说明（与会话页一致，侧边栏不再放问号）。概览页签的「协作配置」卡合并 Pi 编码代理配置与主代理接入并始终展开：可选择并保存 Pi 的 provider/model 与思考档位（下一任务继续原 session-id 但使用新配置），也可配置备用模型（`--fallback-model`；与主模型各自独立的思考档位 `fallbackThinking`，旧配置缺该字段时回落到主模型思考档位，桥接器命令 `config --thinking` / `--fallback-thinking` 分别设置互不影响）与连续失败切换阈值（`--fallback-after-failures`，默认 5）：主模型连续失败达到阈值后同一回合才降级到备用模型及其思考档位，成功清零计数，未配置备用时保持原单次执行语义。主模型与备用模型下拉均支持打字搜索过滤（大小写不敏感、空格分隔多关键词、匹配 provider/model 及完整 `provider / model` 文本、无匹配时显示「没有匹配的模型」、可用方向键/Enter/Esc，关闭重开清空搜索并恢复完整列表，选中后正确回显与保存）；主模型「思考档位」与「备用模型思考档位」并排同一行，连续失败切换阈值及说明独立放在下方。角色定义页签始终展开，可查看、添加、编辑和删除角色定义，并明确权限由桥接器强制执行。固定会话页签按项目分组、项目内扁平列表（运行中置顶、最近活动倒序；无运行任务时全部收起，有运行任务时展开全部运行中项目），支持搜索与按主代理筛选（chips 只筛选不分类）；项目分组标题/路径与「打开主页」House 图标按钮打开该分组的主代理对话，右侧使用固定四列（打开主页图标/复制/启动/摘要）与整行右边界对齐，缺失主代理时对应按钮禁用并显示原因；折叠箭头独立控制展开/收起；Worker/子代理行（含键盘 Enter/Space）打开该 Worker 自己的固定 Pi 会话，即使该会话在会话历史中被隐藏也通过 `find_session` 按 `appId/sessionId` 直接加载并打开阅读页（目标不存在或读取失败时给出明确提示），行内操作按钮阻止冒泡；从协作页进入后阅读页返回按钮回到协作代理并保留之前页签/项目组展开状态，从会话页直接进入仍返回会话列表。行内显示角色、主代理、“独占可写/执行”或“只读并行”权限、模型/思考档位、状态/上次活动、唤醒结果与摘要，并支持跳转 Pi 会话历史。“更换固定会话”只解除该角色的会话绑定，下次派发创建新 Pi 会话，旧 Pi 历史仍保留。Skill 让主 Agent 按确定性领域路由先查看可用角色定义并写含领域/允许与禁止路径/验证命令/依赖的简洁任务简报，不重复角色提示词（由桥接器注入）。Windows 下后台 Node / Pi / 唤醒子进程均隐藏控制台；AIswitch+ 关闭后 Worker 仍可由主 Agent 的 Shell 调用。

## Pi 扩展、MCP 更新与配置复制

- **Pi 扩展管理（设置 → Pi 扩展）**：读取 Pi `settings.json` 的 `packages`（字符串或 `{ source }` 对象，按来源去重），从 Pi `npm/node_modules/<pkg>/package.json` 读取已安装版本并查询 npm registry 最新版本；按状态展示可更新、已是最新、版本固定、非 npm 来源、未安装与无法检测。仅对未固定版本的单个 npm 扩展执行 `pi update --extension <source>`（不执行全量 `--extensions`，不修改 `settings.json`），使用隐藏控制台窗口、显式传入 `PI_CODING_AGENT_DIR` 并以 Pi agent 目录为工作目录；更新前在应用配置目录 `backups/pi-packages/...` 备份 `package.json`、`package-lock.json`、已安装包目录与元数据，命令失败或超时自动恢复并返回错误/输出/备份路径，成功显示新版本与备份路径；本机 Node 不满足扩展 `engines.node` 时拒绝更新。页面提示更新前关闭运行中的 Pi 会话、更新后重启 Pi。
- **MCP npm 版本检测与更新**：识别全局/本地 `node_modules/<pkg>` 路径及 `npx`/`npm exec` 启动的 npm MCP 服务器（如 REA/`rea-agents`），读取本地版本并查询 npm registry 最新版本；非 npm MCP 显示 `—` 不提供更新入口。后端批量查询全部 MCP 更新状态，MCP 页面打开时自动检测，工具栏提供「检查更新」与可更新数量汇总，表格使用独立版本列（版本 + 有更新/已是最新/无法检测/检测中）与操作列更新按钮。仅在用户点击时执行 `npm install -g <pkg>@latest`，带 Windows 隐藏控制台、超时、输出截断与 Node `engines.node` 检查，不修改 MCP 配置。
- **配置复制修复**：复制自定义供应商到其他应用时带入源供应商的 `name`、`icon` 与 `iconColor` 并同步到各目标应用，不覆盖无关供应商条目；复制弹窗初始不勾选任何目标应用（包括当前/源应用），未选择目标时禁用提交并显示未启用提示。
- **Windows Codex npm 修复**：npm 安装/更新/修复命令统一带 `--engine-strict --include=optional`，覆盖普通更新、修复与静态 fallback；仅对 `source == "npm"` 且探测确认退出报错的破损全局安装生成修复计划（先卸载残留，再带安装前缀与可选依赖参数重装），不触碰健康安装或 scoop/volta/bun/standalone 等来源；破损行显示 `package.json` 已安装版本、安装路径、原因与「修复」按钮，修复成功后恢复版本显示。

## 六项保留功能

| 功能                   | 入口                                                       | 当前范围                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 程序位置与数据目录迁移 | 应用页首次安装程序位置；设置 → 应用增强 → CLI 数据目录迁移 | Windows 下部分工具可选首次安装程序位置；多种 CLI 支持单独迁移数据目录；Hermes 支持程序、Home、Desktop 状态等整体迁移。**不保证所有工具的一键整体安装或迁移**。 |
| Codex 历史导入导出     | 设置 → 应用增强；会话页导出所选                            | ZIP 导出、预览、选择性导入、冲突与哈希校验、mtime 保留、普通及压缩 rollout 兼容；附带历史可见性修复与可移植恢复命令。                                          |
| 会话废纸篓             | 会话页 → 废纸篓                                            | 文件会话先移入产品废纸篓，恢复前再次校验；OpenCode V1/V2 SQLite 会话通过官方命令永久删除并清理关联记录。                                                       |
| YOLO                   | 设置 → 应用增强                                            | Claude / Codex 独立或一键开启、状态检查、聚焦刷新、修改前备份和最近 10 份保留。                                                                                |
| 完成通知               | 设置 → 通知监控                                            | 按 Agent 追踪 Codex、Claude Code、OpenCode、Pi、Oh My Pi、Antigravity CLI 的完成/错误通知、测试通知、增量扫描和去重；Pi 系只跟踪主会话。                       |
| 插件目录迁移           | 设置 → 应用增强                                            | 仅保留 Claude Code / Codex `plugins` 目录 Junction 迁移与改迁；插件安装、卸载、启停由官方 CLI 负责，不提供独立插件市场。                                       |

### 边界摘要

- 迁移与程序安装位置是两个独立操作，不会自动迁移程序、会话、附件和缓存；迁移前退出对应工具。
- Codex Desktop 索引不由废纸篓完整清理；Antigravity、MiniMax Code、Kimi Code、DeepSeek Harness 等需在原生工具删除的记录不支持产品废纸篓。
- 所有条目永久删除成功后关闭弹窗；部分失败保留失败项和选择状态以便重试。

## 其他保留增强

- AIswitch+ 品牌、图标和 Windows 安装身份 `com.aiswitch.desktop`。
- 工具安装/更新日志：保留最近 100 条，支持刷新、打开目录和清空；日志失败不改变操作结果。
- 统一供应商复用：Claude、Codex、Gemini、Pi、OpenCode、Hermes 可共享 API 地址与 Key，并分别保存模型和协议；自定义供应商可复制到其他应用。
- Oh My Pi 检测：Windows 下检查 PATH、默认原生目录、配置数据根的 `program` 子目录及受管程序目录。
- RTK：设置 → RTK 状态仪表盘展示安装版本、命令输出节省统计和各 Agent 接入状态；支持 Claude Code、Codex、OpenCode、Antigravity、Pi、Oh My Pi，Windows 后台调用隐藏控制台，统计为估算值。OpenCode / Antigravity 使用 RTK 官方插件，关闭时重命名入口保留内容、重新开启时恢复；已存在不明文件或配置位置不一致时拒绝覆盖。
- Billion-context：设置 → Billion-context 通过官方 `bili` CLI 检测版本与路径、Windows 隐藏控制台 npm 全局安装，并按 Agent 调用 `bili plugin install/remove` 管理 Claude Code、Codex、OpenCode、Pi、Oh My Pi、DeepSeek Harness、Kimi Code、Hermes Agent、ZCode 和 WorkBuddy 的原生插件；状态通过 `bili plugin list` 结合各 Agent 配置目录环境变量读取，操作互斥并在变更后校验实际状态。该页面只安装原生插件，不修改模型供应商配置；Codex 与 WorkBuddy 的模型流量路由仍需 bili 代理/启动器，Antigravity 暂不支持。
- 可移植会话恢复命令、工具日志、YOLO、完成通知等增强均不修改官方核心协议；官方 Stack 聚合、供应商预设、Qoder CLI、WorkBuddy AI、Claude Desktop、ZCode、Antigravity、MiniMax Code、账号中心、MCP 基础面板、Skills、Prompts、账单用量、同步和结构化会话阅读器继续沿用官方。

## 直接继承官方

新版侧栏、供应商配置与预设、官方账号中心、MCP 基础面板、Skills、Prompts、用量（含 4.0.58 请求日志逐请求思考强度）、备份、WebDAV/S3 等沿用官方。聚合模式沿用官方 Stack：选哪家发哪家，不自动故障转移，AIswitch+ 需保持运行。详见[聚合指南](./guides/aggregation-mode-guide-zh.md)。

## 明确尚未迁回

1. Windows Antigravity 官方账号能力已由上游补齐应用内 Google 登录，但真实 Windows 账号、额度与切换仍需实机验收。
2. 旧版账号文件导入/预览/去重、加密目录、列表管理及手动健康检查不恢复；官方 OAuth 账号中心不能代替独立文件账号管理。

## 验证与文档入口

- [功能对照审计及待办](./maintenance/feature-parity-audit-zh.md)
- [上游基线、移植与验证记录](./maintenance/upstream-rebuild-zh.md)
- [Windows 构建与项目目录](./maintenance/windows-build-zh.md)
- [用户手册](./user-manual/README.md)
