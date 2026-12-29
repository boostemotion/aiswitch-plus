# 桥接器版本排查报告：没有被刷回 1.10，但运行中的应用内嵌仍是 1.10

## 结论
当前三层版本不一致，问题出在**已构建的 release 应用内嵌副本（1.10.0）落后于工作区与已安装桥接器（1.11.0）**：
- 已安装桥接器 `C:\Users\b1497\.aiswitch-collab\aiswitch-collab.mjs`：`BRIDGE_VERSION = "1.11.0"`（`:34`，`--version`/`status` 输出均引用该常量，`:3878/:3896/:4097`）——**没有被刷回 1.10**。
- 仓库工作区：`src-tauri/src/commands/collab_worker.js:34` = `1.11.0`；`src-tauri/src/commands/collab.rs:18-19` 的 `BRIDGE_VERSION`/`SKILL_VERSION` 均为 `1.11.0`。
- 但 HEAD 已提交版本（`3c78332d6 chore: release 4.0.65.3`）三处均为 **1.10.0**；`git diff` 显示工作区未提交改动把 JS 与 Rust 三处常量由 `1.10.0` 升至 `1.11.0`（`collab.rs` diff 第 9-12 行、`collab_worker.js` 第 207-208 行）；`git log -S '1.11.0'` 无任何提交记录——**1.11.0 只存在于未提交工作区**，与任务 q-my8cn4q3「桥接器升至 1.11.0」的摘要一致。
- 今日构建的 `src-tauri/target/release/cc-switch.exe`（mtime 2026-12-29 12:56）内嵌字符串实测为 `const BRIDGE_VERSION = "1.10.0"`——即当前运行的 release 应用内嵌的是 1.10.0。UI 若显示 1.10，来自这一层（应用的 `bridgeVersion` 内嵌值）。

## 逐项核对
1. **已安装桥接器**：`aiswitch-collab.mjs:34` = `1.11.0`，mtime 2026-12-29 14:57:38，142038 字节（CRLF）。其旁 `aiswitch-collab.mjs.bak-20261228-cpu-fix:32` = `1.5.0`（12-28 旧备份，与本次无关）。已安装的三个 Skill 副本（`.codex/.claude/.config/opencode` 下 `SKILL.md:8`）仍为 `Skill version: 1.10.0`——Skill 层未同步到 1.11。
2. **仓库**：工作区 JS/Rust 均为 1.11.0（见上）；测试 `tests/collab/collabWorker.test.ts:1470,1475,1489` 期望 `1.11.0`；`tests/components/CollabAgentPage.test.tsx:44-45,100-119,403-404,610-613` 中的 `1.10.0` 只是 mock 夹具字面量，非当前常量。
3. **git 状态**：工作区脏，12 个文件已修改（`git diff --stat`：collab.rs +99、collab_worker.js +203、opencode_config.rs +109、测试与文档等），未提交；HEAD 为 `3c78332d6`（4.0.65.3）。无已提交的 1.11.0。
4. **同步状态**：已安装桥接器与当前仓库 JS **不完全一致**（sha256 不同；忽略 CR 后仍差 24 行、5 处，行号约 1083/1109/2505/4152/4160）——仓库 JS mtime 15:09:23 晚于安装副本 14:57:38，说明安装副本是 14:57 时刻工作区的快照，之后仓库又被 q-my8c5w3x（OpenCode setCacheKey 修复）改过，未再次同步。

## 原因判断
不一致发生在**构建产物层**：1.11.0 的升级只落在未提交工作区和 14:57 同步到 `~/.aiswitch-collab` 的安装副本里，而 12:56 构建的 release exe 内嵌的仍是 HEAD 的 1.10.0。由此产生两个可观察现象：① UI 显示内嵌 1.10.0 且把已安装 1.11.0 判为「需更新」；② 若在该 release 应用里点「安装/更新桥接器」，`install_collab_bridge_inner` 会用旧二进制内嵌的 `BRIDGE_JS`（1.10.0）覆盖已安装文件——这正是「被主代理刷回 1.10」可能的机制路径（点击时点无法从现有文件确证，且 14:57 的再次同步已把安装副本恢复为 1.11.0）。Skill 副本停留在 1.10.0 同理：它们只能被运行中旧应用的内嵌文本重新写入，工作区 1.11 版从未同步过去。

## 未采取任何修复动作
本轮仅只读核查（读取常量、`git status/diff/log`、哈希与内嵌字符串检查），未修改文件、未运行安装/同步命令。后续如需对齐，方向是：基于当前工作区重新构建 release exe，并用新应用同步桥接器与三个 Skill 副本（同时把 1.11.0 随工作区改动一并提交，避免再次出现「工作区 1.11 / 已发布二进制 1.10」的分叉）。
