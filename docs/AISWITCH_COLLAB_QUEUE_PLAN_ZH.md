# 协作代理队列模式（已实施）

> 状态：三阶段（队列最小闭环、排序与可靠性、页面）均已实施，运行中追加指令亦已实施。当前桥接器版本为 1.18.1（Goal M1：`goal create/list/status/--help`；Goal M2：`goal start/advance/decision`、DAG 自动派发/对账、deadline 门控、终态单次唤醒、队列 Goal entry 门控与独立锁；Goal M3：T0–T4 分层路由、T2/T3 自动 verifier + isolated blind reviewer、回修上限、严格 `GOAL_VERDICT` 协议、一次性隔离会话/锁、阶段字段与脱敏；Goal M4：共享报告/`goal report`、可选关机钩子默认关闭/双重门控/dry-run、Rust 只读 API、协作页 Goal 只读页签、结构化脱敏；Goal M5：可选 Worktree 并行模式、默认 shared、managed worktree/任务分支、auto/1–3 并行、任务级会话隔离、allowedPaths 冲突/越界阻断、保守本地合入 main 不 push、失败/冲突保留、共享目录安全与清理；1.18.1 补丁：Worktree 并行锁竞态修复 `PARTIAL_LOCK_GRACE_MS=5000` 与 CI 测试修复），内置 Skill 版本仍为 1.13.0（Goal/M3/M4/M5 文案未更新）。本文保留设计决策与已知边界，不再维护待办。

## 背景与问题

- 现在的协作模式里，主代理靠完成唤醒逐个接力派发，任务多时主代理必须一直在场，上下文被测试输出和派发记录污染。
- 用户在试用和测试中会持续发现问题并直接报给主代理，这类连续报障适合入队后自动派发，不适合逐个喊「继续」。
- 多个子代理同时完成时，每个完成事件各发一条唤醒消息，消息在同一条主对话线程里交错投递，会打断用户正在说的话，也会让主代理对半成品先做反应。2026-12-21 本轮对话已经实际出现一次这种交错。

## 两种模式

模式按项目保存，仅 `single` 与 `queue` 两种；早期版本曾提供 `multi`（主多子协作），因与队列协作能力重叠已移除，旧状态中的 `multi` 或缺失 `mode` 一律按 `queue` 兼容，不报错、不丢数据。`queue` 是推荐的长期协作模式。

| 模式               | 行为                                                   | 主代理唤醒时机                                         | 适用场景                                             |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------ | ---------------------------------------------------- |
| 单 coder（single） | 桥接器单次派发一个任务，不建固定角色分工               | 一次任务一次唤醒                                       | 小修小改、临时问题                                   |
| 队列协作（queue）  | 任务入队、桥接器自动派发下一个、完成事件进信箱批量唤醒 | 整批排空且需要汇总或决策时、任务失败或阻塞需要人决定时 | 长期维护项目、持续试用报障、用户不在场等待的批量任务 |

## 队列模式设计（第一阶段核心）

### 存储与命令

- 队列与信箱分别保存在桥接器既有的项目状态目录下对应项目键的 `<projectKey>.queue.json` 与 `<projectKey>.mailbox.json`，不新建服务、不引入数据库；已结束条目只在对账时按最近 100 条保留修剪，活跃条目不修剪。
- 每条任务包含：`id`、`role`、`brief`（简报文件或内联文本引用）、`accessMode`、`status`（pending / running / done / failed / cancelled）、关联的 `jobId`、创建时间。
- 新增桥接器命令：`enqueue`、`queue list`、`queue cancel`；`send`/`enqueue` 支持 `--notify-on-done` 按任务 opt-in 立即完成通知。沿用现有 `send` 的参数风格（`--project`、`--role`、`--write` / `--read-only`、`--task-file`）。

### 自动派发

- 派发只发生在两个触发点：任务入队时、子代理完成时。空闲时没有任何轮询和消耗。
- 入队时若当前没有占用独占槽位的任务且没有未满足的依赖，立即派发；否则保持 pending。
- 子代理完成时，桥接器自己检查队列，自动派发下一个可执行任务，不经过主代理。
- 独占写入规则不变：同一项目同时只有一个写入型任务在跑；只读任务可以并行（并发上限放第二阶段配置，初始建议 3）。

### 信箱与批量唤醒

- 子代理完成事件先写入信箱，不逐条发给主代理；显式带 `--notify-on-done` 的任务例外：终态时立即单独唤醒一次（内容含 queueId/jobId/role/status/summary/reportPath/logPath），并标记已立即通知，后续批量唤醒不再重复该任务。普通任务维持默认批量合并。
- 主代理只在以下情况被唤醒：队列已排空需要汇总、任务失败或阻塞需要用户决策、队列里出现无法自动派发的状态。
- 批量唤醒把这一批的完成项合并成一条消息，包含每个任务的编号、角色、结果摘要和日志路径。
- 子代理不直接联系主代理或用户，只通过桥接器回写结果，从结构上避免互相打断。

### 主代理职责变化

- 主代理只做分流：把用户报的问题整理成简报、去重、判定角色后入队，然后结束当前回合。
- 角色选择按确定性领域路由：仅前端改 `coder-frontend`，仅后端/Rust/桥接器改 `coder-backend`，仅文档/README/发布资料改 `coder-docs`；`coder` 只作为真正跨前端+后端且强耦合难以拆分时的明确兜底（非默认，简报需写明跨领域理由）；构建/验证/调研/审查分别用 `builder`/`verifier`/`explore`/`reviewer`。派发前依据任务目标、影响文件与 `git status` 判断，不确定先用 `explore` 只读确认；前后端同时涉及优先拆成按依赖排序的独立任务；每份简报必须写明领域、允许/禁止修改路径、验证命令与依赖，角色不得越界，发现需要改其他领域文件必须停下汇报。禁止无理由混用多个 coder 角色或默认都丢给 `coder`。
- 队列还有可自动派发的任务时主代理不被唤醒，不需要「盯着」。
- 需要用户决定（改方向、给凭据、处理设备动作）时才升级为唤醒。

### 异常处理

- 任务长时间处于 running 且进程已不存在（或超过 `queueRunningTimeoutMs`）：在下一次桥接器命令时对账并终止该条目（cancelRequested 为 cancelled），否则默认终态 failed、不自动重试；仅当配置 `queueAutoRetry: true`（缺省 false）时按异常失败自动重试一次，之后可用 `queue retry` 手动重置（`attempts` 归零、清除 `cancelRequested`）并重新派发。
- 入队去重：同一项目、同一角色、简报内容完全相同的 pending 任务不重复入队。
- 取消：`queue cancel` 把 pending 直接置为 cancelled；running 任务先写 `cancelRequested`，再在校验 job/queue/PID 对应后终止对应 worker 进程树（Windows `taskkill /PID <pid> /T /F`，POSIX 进程组 SIGTERM/SIGKILL 与安全回退）。任何带 `cancelRequested` 的条目永不重试、永不派发，终态一律为 cancelled；追加投递同样停止。

## 实施记录（已完成）

- 第一阶段队列最小闭环：桥接器 `enqueue` / `queue list` / `queue cancel`、完成时自动派发与信箱批量唤醒落地；重复 pending 简报去重；取消 running 先标记 `cancelRequested`（后续资源安全迭代中改为同时终止进程树，终态 cancelled）。
- 第二阶段排序与可靠性：`--priority` 与 `--depends-on`（依赖未完成不派发、依赖 failed/cancelled 标记 blocked）、只读并行上限 `queueMaxReadOnlyParallel`（缺省 3）、运行超时对账 `queueRunningTimeoutMs`（缺省 0 表示禁用）落地；异常退出与超时默认终态为 failed，`queueAutoRetry`（缺省 false）显式开启时才自动重试一次。
- 第三阶段页面：协作代理页面增加模式切换与队列视图。最终形态为顶部四分类页签（概览、队列任务、固定会话、角色定义，复用 Skills 页 PageTabs 的左对齐风格）：队列页签不再提供项目下拉或模式切换，按项目分组展示全部活跃队列（组头可折叠，运行中项目默认展开并高亮），组内只显示 pending/running 活跃条目且不显示失败计数，已完成/失败/已取消不显示但保留在桥接器中可查，页面不提供失败重试按钮（`queue retry` 供主代理调用）；各页签面板保持挂载隐藏，切页签不丢失未保存输入与展开状态。固定会话与队列页项目组默认展开规则一致：无运行任务时全部收起，有运行任务时展开全部运行中项目（仅 pending 的项目不自动展开），手动展开/收起优先。固定会话分组标题/路径与「打开主页」图标按钮打开主 Agent 对话，Worker 行（含 Enter/Space）打开该 Worker 自己的固定 Pi 会话（会话历史隐藏的 Worker 会话通过 `find_session` 按 appId/sessionId 直接加载阅读页），右侧使用固定四列对齐且折叠箭头独立；协作配置的主/备模型下拉支持打字搜索，主/备思考档位并排同一行、连续失败阈值在下方独立一行。
- 直接 `send` 撞到忙碌独占槽位时桥接器自动入队兜底（返回 queue id 并在空位时自动派发）；唤醒后主代理先查 `queue list` 对账再汇报。
- 版本：桥接器与 Skill 独立 semver，当前桥接器 1.18.1 / Skill 1.13.0，用于显示、诊断与更新判断；过期与防降级按三段数值比较（兼容 `v` 前缀与预发布后缀，本地较新或相等不算过期，无法解析时回退文件内容字节比对），安装/更新不会把较新本地版本覆盖回旧内置版本。1.5.0 落地运行中追加指令（回合间投递，不中断当前回合）；1.6.0 落地队列资源安全行为（queueAutoRetry 默认 false、cancelRequested 终态 cancelled、running 取消终止进程树）；1.8.0 明确 `wakeStatus`/`wakeError` 仅为单 job 唤醒投递结果（新任务重置、成功清空旧错误，页面在任务结束后不持续显示历史唤醒失败）；1.9.0 `explore`/`reviewer` 获得只读 shell 搜索能力（bash/powershell，不含 edit/write），`explore` 报告由桥接器按受控路径 `docs/research/<jobId>.md` 保存，未知角色派发返回 `UNKNOWN_ROLE`；能力层与并发层分离（builder/verifier 无源码写工具）。1.10.0 新增按任务 opt-in 的 `--notify-on-done`：仅显式标记的队列任务终态立即通知主代理一次（含 reportPath 绝对路径与 logPath），条目记录立即通知且后续批量唤醒不重复通知；未标记任务、忙碌自动入队保留标记、手动重试保留标记，旧条目缺字段按 false 兼容。1.11.0 增加备用模型：配置 `fallbackProvider`/`fallbackModel` 与 `fallbackAfterConsecutiveFailures`（默认 5，可用 `config --fallback-model` / `--fallback-after-failures` 设置），主模型连续失败达到阈值才切换，未配置备用保持原执行语义；1.12.0 将主/备思考档位拆分：主模型用 `thinking`、备用用独立的 `fallbackThinking`（缺失/非法时回落主模型档位兼容旧配置），页面与 `config --thinking`/`--fallback-thinking` 分别设置，降级日志/job 摘要记录实际使用的思考档位；1.13.0 细分 `coder-frontend`/`coder-backend`/`coder-docs` 并将 `coder` 收敛为跨领域强耦合兜底（非默认），角色库升级为 v2 并自动迁移 v1，Skill/项目托管指令写入确定性路由、路径边界与简报字段规范；1.14.0 桥接器新增 Goal M1（`goal create/list/status`，JSON-only 校验与 `projects/goals/<projectKey>.json` 落盘，不自动入队/派发/唤醒；Skill 文案未改，仍为 1.13.0）；1.15.0 桥接器新增 Goal M2（`goal start/advance/decision`：DAG 自动派发/对账、deadline skip/cancel/keep 门控、决策记录 `needs_decision`、Goal 终态单次唤醒、队列 Goal entry 门控/禁用重试、Goal 独立锁；Skill 仍为 1.13.0；无后台守护/定时器，deadline 依赖后续调用触发）；1.16.0 桥接器新增 Goal M3（T0–T4 分层路由：T2/T3 自动 verifier + isolated blind reviewer、T0/T1/T4 不衍生、回修上限 T0/T1/T4=0/T2=1/T3=2 硬上限、严格 `GOAL_VERDICT` 协议、一次性隔离会话/锁/可取消、阶段字段与结构化脱敏；Skill 仍为 1.13.0；无 M4 UI/自动关机）；1.17.0 桥接器新增 Goal M4（共享报告/`goal report` json/markdown/text 纯读、可选关机钩子默认关闭+双重门控+绝对路径 argv+dry-run/at-most-once、Rust 只读 API `get_collab_goals`/`get_collab_goal`、协作页 Goal 只读页签/五页签序/3s 轮询、结构化脱敏；Skill 仍为 1.13.0；真实关机/GUI/Tauri invoke 未验证）；1.18.0 桥接器新增 Goal M5（可选 Worktree 并行模式：默认 shared、`worktree` 配置 enabled 默认 false/parallelism auto 或 1–3/baseRef main/mergeToMain true/sharedDirectories 默认 node_modules；`goal start --parallelism` 覆盖；managed worktree/任务分支；任务级会话隔离；allowedPaths 冲突并行与越界阻断；保守本地合入 main 不 push；失败/冲突保留；共享目录安全与清理；Skill 仍 1.13.0；真实大仓库/Pi 并发/GUI/关机未验证）；1.18.1 补丁修复 Worktree 并行锁竞态（`PARTIAL_LOCK_GRACE_MS=5000`：空/半写锁等待视为占用、旧空锁可回收；新增回归测试；默认 shared 行为不变）与 M5 deadline/macOS 测试问题（141 passed ×2、M5 auto 单测 ×10，已部署外部副本 1.18.1；CI 待新提交确认）。

## 验收标准（实施口径）

- 第一阶段：连续入队 3 个独占任务，桥接器自动依次完成，全程主代理最多被唤醒 1 次（整批汇总）；中途取消第 2 个任务后它不再启动。
- 两个只读任务并行完成时，主代理只收到 1 条合并唤醒，用户消息插入期间不出现任务回复交错。
- 队列模式之外（single）的现有行为和测试不回归。

## 明确不做的事

- 不起守护进程、不做轮询、不依赖主代理在线盯守。
- 队列不自动构建安装包、不自动提交代码、不自动推送；构建和发布仍是显式阶段。
- 不改变已有激活项目的默认模式。

## 已定结论

- 只读并发上限：配置项 `queueMaxReadOnlyParallel`，缺省 3。
- 运行超时：配置项 `queueRunningTimeoutMs`，缺省 0 表示禁用；启用后对账把超时 running 标记 failed（cancelRequested 为 cancelled）；仅 `queueAutoRetry: true` 时走自动重试一次逻辑。不按角色区分阈值。
- 页面形态：不新增独立子页面，而是在协作代理页面内用顶部四分类页签（概览、队列任务、固定会话、角色定义）。协作配置与角色定义区块不再折叠，始终展开显示。

## 与当前工作的衔接

- 桥接器与 Skill 版本号先行落地（初始 1.0.0），此后随队列三阶段、运行中追加、队列资源安全与备用模型/思考档位迭代到 1.13.0；后续桥接器升至 1.14.0 加入 Goal M1、1.15.0 加入 Goal M2、1.16.0 加入 Goal M3、1.17.0 加入 Goal M4、1.18.0 加入 Goal M5、1.18.1 修复 Worktree 并行锁竞态与 CI 测试（已部署外部真实运行副本 1.18.1），Skill 仍保持 1.13.0；`docs/AISWITCH_PLUS_FEATURES_WINDOWS_ZH.md` 的协作代理章节已按最终行为同步。同期 fork 的会话历史本地重命名/自定义标题与子代理、协作 Worker 子会话隐藏见特色清单，与队列状态机相互独立。
- 已知边界：页面只显示队列活跃条目，历史条目通过桥接器 `queue list` 与 job 日志查询；队列不自动构建安装包、不自动提交代码、不自动推送，构建与发布仍是显式阶段。
- Goal 模式（夜间自动推进，计划书作为 Goal 的上层编排）设计与增量路线见 [AIswitch+ Goal 模式（夜间自动推进）设计与增量路线](./AISWITCH_GOAL_MODE_PLAN_ZH.md)（设计已完成；M1–M5 已实施并验收通过（代码），已部署 1.18.1；4.0.65.6 已发布，4.0.65.7 补丁待发布）。
