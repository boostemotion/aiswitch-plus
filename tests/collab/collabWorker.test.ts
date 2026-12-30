import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BRIDGE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src-tauri/src/commands/collab_worker.js",
);

const MOCK_PI = `
import fs from 'node:fs';
const args = process.argv.slice(2);
const pidFile = process.env.MOCK_PI_PID_FILE;
if (pidFile) fs.appendFileSync(pidFile, JSON.stringify({ pid: process.pid, args }) + '\\n');
const argsLog = process.env.MOCK_PI_ARGS_LOG;
if (argsLog) fs.appendFileSync(argsLog, JSON.stringify({ args }) + '\\n');
const task = args[args.length - 1] || '';
const sleepMs = Number(process.env.MOCK_PI_SLEEP_MS || 0);
if (sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
const slowMs = Number(process.env.MOCK_PI_SLOW_MS || 0);
if (slowMs > 0 && task.includes('TASK_SLOW')) await new Promise((resolve) => setTimeout(resolve, slowMs));
if (task.includes('TASK_FAIL_TWICE')) {
  const failFile = process.env.MOCK_PI_FAIL_TWICE_FILE;
  let failures = 0;
  try { failures = Number(fs.readFileSync(failFile, 'utf8')) || 0; } catch {}
  if (failures < 2) {
    try { fs.writeFileSync(failFile, String(failures + 1)); } catch {}
    console.error('MOCK_PI_FAILURE: twice');
    process.exit(7);
  }
}
if (task.includes('TASK_FAIL_MODEL')) {
  const failFile = process.env.MOCK_PI_FAIL_MODEL_FILE;
  const limit = Number(process.env.MOCK_PI_FAIL_MODEL_LIMIT || 5);
  const fallbackModel = process.env.MOCK_PI_FALLBACK_MODEL || '';
  const modelArg = args[args.indexOf('--model') + 1] || '';
  const isFallback = Boolean(fallbackModel) && modelArg.includes(fallbackModel);
  let failures = 0;
  try { failures = Number(fs.readFileSync(failFile, 'utf8')) || 0; } catch {}
  if (isFallback && process.env.MOCK_PI_FAIL_FALLBACK === '1') {
    console.error('MOCK_PI_FAILURE: 429 Too Many Requests');
    process.exit(7);
  }
  if (!isFallback && failures < limit) {
    try { fs.writeFileSync(failFile, String(failures + 1)); } catch {}
    console.error('MOCK_PI_FAILURE: 429 Too Many Requests');
    process.exit(7);
  }
}
if (task.includes('TASK_FAIL_ONCE')) {
  const onceFile = process.env.MOCK_PI_FAIL_ONCE_FILE;
  let failures = 0;
  try { failures = Number(fs.readFileSync(onceFile, 'utf8')) || 0; } catch {}
  if (failures < 1) {
    try { fs.writeFileSync(onceFile, String(failures + 1)); } catch {}
    console.error('MOCK_PI_FAILURE: once');
    process.exit(7);
  }
}
if (task.includes('TASK_FAIL') && !task.includes('TASK_FAIL_TWICE') && !task.includes('TASK_FAIL_ONCE') && !task.includes('TASK_FAIL_MODEL')) {
  console.error('MOCK_PI_FAILURE: boom');
  process.exit(7);
}
if (task.includes('TASK_REPORT')) {
  console.log('<!-- AISWITCH_REPORT_BEGIN -->');
  console.log('# Research Report');
  console.log('TASK_REPORT_FINDINGS');
  console.log('<!-- AISWITCH_REPORT_END -->');
}
console.log('MOCK_PI_COMPLETED');
if (!task.includes('TASK_REPORT')) console.log('TASK_ECHO:' + task.trim().replace(/\\s+/g, ' '));
if (task.includes('TASK_LONG')) {
  console.log('MOCK_PI_LONG:' + 'x'.repeat(5000));
}
if (task.includes('TASK_STDERR')) console.error('MOCK_PI_WARNING');
`;

const MOCK_WAKE = `
import fs from 'node:fs';
const args = process.argv.slice(2);
let stdin = '';
try {
  stdin = fs.readFileSync(0, 'utf8');
} catch {}
const log = process.env.MOCK_WAKE_LOG;
if (log) {
  fs.appendFileSync(log, JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\\n');
}
if (process.env.MOCK_WAKE_MODE === 'fail') {
  console.error('MOCK_WAKE_FAILURE');
  process.exit(3);
}
if (process.env.MOCK_WAKE_MODE === 'sleep') {
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.MOCK_WAKE_SLEEP_MS || 1000)));
}
console.log('MOCK_WAKE_OK');
`;

const tempDirs: string[] = [];

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiswitch-collab-"));
  tempDirs.push(root);
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  const mockDir = path.join(root, "mock");
  fs.mkdirSync(mockDir, { recursive: true });
  const mockPi = path.join(mockDir, "pi.mjs");
  const mockWake = path.join(mockDir, "wake.mjs");
  fs.writeFileSync(mockPi, MOCK_PI, "utf8");
  fs.writeFileSync(mockWake, MOCK_WAKE, "utf8");
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "CODEX_SESSION_ID",
    "CODEX_THREAD_ID",
    "CODEX_CLI_PATH",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_SESSION_ID",
    "CLAUDE_CLI_PATH",
    "OPENCODE_SESSION_ID",
    "OPENCODE_CLI_PATH",
    "AISWITCH_CODEX_CLI",
    "AISWITCH_CLAUDE_CLI",
    "AISWITCH_OPENCODE_CLI",
    "AISWITCH_COLLAB_WAKE_TIMEOUT_MS",
    "MOCK_PI_SLEEP_MS",
    "MOCK_WAKE_MODE",
    "MOCK_WAKE_SLEEP_MS",
    "MOCK_WAKE_LOG",
    "MOCK_PI_ARGS_LOG",
    "MOCK_PI_PID_FILE",
    "MOCK_PI_FAIL_ONCE_FILE",
    "MOCK_PI_FAIL_MODEL_FILE",
    "MOCK_PI_FAIL_MODEL_LIMIT",
    "MOCK_PI_FALLBACK_MODEL",
    "MOCK_PI_FAIL_FALLBACK",
    "AISWITCH_COLLAB_FALLBACK_DELAY_MS",
    "MOCK_PI_SLOW_MS",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT_SESSION_DIR",
    "PI_SESSION_FILE",
  ]) {
    delete env[key];
  }
  env.AISWITCH_COLLAB_DIR = root;
  env.AISWITCH_PI_CLI = mockPi;
  // 测试必须把 Pi 的 agent 目录指到临时工作区内：即使某个用例误回退到真实
  // Pi CLI，也只能写临时目录，不许污染用户真实的 Pi 会话历史。
  env.PI_CODING_AGENT_DIR = path.join(root, "pi-agent");
  return { root, project, mockPi, mockWake, env };
}

function projectKey(project: string) {
  return crypto
    .createHash("sha1")
    .update(path.resolve(project).toLowerCase())
    .digest("hex")
    .slice(0, 24);
}

function writeBridgeConfig(root: string, extra: Record<string, unknown> = {}) {
  const envFile = path.join(root, "config.json");
  fs.writeFileSync(
    envFile,
    JSON.stringify(
      {
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        ...extra,
      },
      null,
      2,
    ),
    "utf8",
  );
}

function processAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return Boolean(error && error.code === "EPERM");
  }
}

function stateFile(root: string, project: string, role = "coder") {
  const base =
    role === "coder" ? projectKey(project) : `${projectKey(project)}.${role}`;
  return path.join(root, "projects", `${base}.json`);
}

function readState(root: string, project: string, role = "coder") {
  return JSON.parse(fs.readFileSync(stateFile(root, project, role), "utf8"));
}

function readJob(root: string, jobId: string) {
  return JSON.parse(
    fs.readFileSync(path.join(root, "jobs", `${jobId}.json`), "utf8"),
  );
}

function readQueueEntries(root: string, project: string) {
  const file = path.join(root, "projects", `${projectKey(project)}.queue.json`);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(parsed) ? parsed : (parsed.entries ?? []);
}

function readMailboxEntries(root: string, project: string) {
  const file = path.join(
    root,
    "projects",
    `${projectKey(project)}.mailbox.json`,
  );
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(parsed) ? parsed : (parsed.entries ?? []);
}

async function waitForQueue(
  root: string,
  project: string,
  predicate: (entries: any[]) => boolean,
  timeoutMs = 20000,
) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    let entries: any[] = [];
    try {
      entries = readQueueEntries(root, project);
    } catch {}
    if (predicate(entries)) return entries;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for queue state");
}

function enqueue(
  root: string,
  project: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
) {
  return runBridge(
    root,
    ["enqueue", "--project", project, ...args],
    env,
    extraEnv,
  );
}

function runBridge(
  _root: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  extra: Record<string, string> = {},
) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [BRIDGE, ...args], {
    encoding: "utf8",
    env: { ...env, ...extra },
    windowsHide: true,
  });
  const elapsed = Date.now() - started;
  const lines = (result.stdout || "").trim();
  let json: any = null;
  try {
    json = JSON.parse(lines);
  } catch {
    json = null;
  }
  return { result, json, elapsed };
}

function send(
  root: string,
  project: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
) {
  return runBridge(
    root,
    ["send", "--project", project, ...args],
    env,
    extraEnv,
  );
}

async function waitForTerminal(
  root: string,
  project: string,
  jobId: string,
  timeoutMs = 15000,
) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    let job: any = null;
    try {
      job = readJob(root, jobId);
    } catch {
      job = null;
    }
    if (
      job &&
      (job.status === "done" || job.status === "failed") &&
      job.wakeStatus !== "pending"
    ) {
      try {
        const state = readState(root, project, job.role || "coder");
        if (
          state.lastJobId === jobId &&
          (state.lastStatus === "done" || state.lastStatus === "failed") &&
          state.wakeStatus === job.wakeStatus
        ) {
          return { job, state };
        }
      } catch {
        // state write may still be in progress
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function waitForJobRecord(
  root: string,
  jobId: string,
  timeoutMs = 20000,
): Promise<any> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const job = readJob(root, jobId);
      if (job && (job.status === "done" || job.status === "failed")) return job;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for job record ${jobId}`);
}

function wakePrompt(entry: { args: string[]; stdin: string }) {
  const messageIndex = entry.args.indexOf("--message");
  return messageIndex >= 0 ? entry.args[messageIndex + 1] || "" : entry.stdin;
}

function readWakeLog(file: string) {
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  }
});

describe("aiswitch-collab worker bridge v2", () => {
  it("keeps the mock Pi agent dir inside the temp workspace", () => {
    const { root, env } = makeWorkspace();
    expect(env.PI_CODING_AGENT_DIR).toBe(path.join(root, "pi-agent"));
    expect(env.PI_CODING_AGENT_SESSION_DIR).toBeUndefined();
    expect(env.PI_SESSION_FILE).toBeUndefined();
    const realAgentDir = path.join(os.homedir(), ".pi", "agent");
    expect(path.resolve(env.PI_CODING_AGENT_DIR!)).not.toBe(
      path.resolve(realAgentDir),
    );
  });

  it("returns immediately from send and completes the job in the background with log and summary", async () => {
    const { root, project, env } = makeWorkspace();
    const brief = path.join(project, ".aiswitch-collab-task.md");
    fs.writeFileSync(brief, "TASK_OK TASK_LONG\n", "utf8");
    env.MOCK_PI_SLEEP_MS = "1800";

    const sent = send(root, project, ["--task-file", brief, "--no-wake"], env);
    expect(sent.result.status).toBe(0);
    expect(sent.json.ok).toBe(true);
    expect(sent.json.dispatched).toBe(true);
    expect(sent.json.wakeStatus).toBe("skipped");
    expect(sent.elapsed).toBeLessThan(1200);

    // The brief can be removed immediately after dispatch.
    fs.rmSync(brief, { force: true });
    const queuedJob = readJob(root, sent.json.jobId);
    expect(["queued", "running"]).toContain(queuedJob.status);
    expect(queuedJob.task).toContain("TASK_OK TASK_LONG");

    const { job, state } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
    );
    expect(job.status).toBe("done");
    expect(job.summary).toContain("MOCK_PI_COMPLETED");
    expect(job.summary.length).toBeLessThanOrEqual(1200);
    expect(job.createdAt).toBeTruthy();
    expect(job.finishedAt).toBeTruthy();
    expect(job.logPath).toBeTruthy();
    expect(job.wakeStatus).toBe("skipped");

    const log = fs.readFileSync(job.logPath, "utf8");
    expect(log).toContain("MOCK_PI_COMPLETED");
    expect(log).toContain("MOCK_PI_LONG:");
    expect(log.length).toBeGreaterThan(5000);

    expect(state.lastStatus).toBe("done");
    expect(state.lastJobId).toBe(sent.json.jobId);
    expect(state.lastSummary).toBe(job.summary);
    expect(state.lastLogPath).toBe(job.logPath);
    expect(state.wakeStatus).toBe("skipped");
    expect(state.runs).toBe(1);
  });

  it("rejects concurrent dispatch for one project and keeps different projects independent", async () => {
    const { root, project, env } = makeWorkspace();
    const otherProject = path.join(root, "other-project");
    fs.mkdirSync(otherProject, { recursive: true });
    env.MOCK_PI_SLEEP_MS = "700";

    const first = send(
      root,
      project,
      ["--prompt", "TASK_OK A", "--no-wake"],
      env,
    );
    expect(first.result.status).toBe(0);
    expect(first.json.ok).toBe(true);

    const busy = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK B", "--no-wake"],
      env,
    );
    expect(busy.result.status).toBe(0);
    expect(busy.json.ok).toBe(true);
    expect(busy.json.enqueued).toBe(true);
    expect(busy.json.status).toBe("pending");
    expect(busy.json.busyJobId).toBe(first.json.jobId);

    const second = send(
      root,
      otherProject,
      ["--prompt", "TASK_OK C", "--no-wake"],
      env,
    );
    expect(second.result.status).toBe(0);
    expect(second.json.ok).toBe(true);
    expect(second.json.sessionId).not.toBe(first.json.sessionId);

    const [firstDone, secondDone] = await Promise.all([
      waitForTerminal(root, project, first.json.jobId),
      waitForTerminal(root, otherProject, second.json.jobId),
    ]);
    expect(firstDone.job.status).toBe("done");
    expect(secondDone.job.status).toBe("done");
    expect(firstDone.state.runs).toBe(1);
    expect(secondDone.state.runs).toBe(1);
    expect(firstDone.state.sessionId).not.toBe(secondDone.state.sessionId);
    await waitForQueue(root, project, (items) =>
      items.every((item) => item.status === "done"),
    );
  });

  it("enforces one exclusive worker per project while allowing parallel read-only roles", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "pi-args.log");
    env.MOCK_PI_SLEEP_MS = "800";
    env.MOCK_PI_ARGS_LOG = argsLog;

    const writer = send(
      root,
      project,
      ["--prompt", "TASK_OK writer", "--no-wake"],
      env,
    );
    const explore = send(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_OK explore", "--no-wake"],
      env,
    );
    const duplicateExplore = send(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_OK explore2", "--no-wake"],
      env,
    );
    const reviewer = send(
      root,
      project,
      ["--role", "reviewer", "--prompt", "TASK_OK reviewer", "--no-wake"],
      env,
    );

    expect(writer.json).toMatchObject({ ok: true, accessMode: "exclusive" });
    expect(explore.json).toMatchObject({ ok: true, accessMode: "read-only" });
    expect(reviewer.json).toMatchObject({ ok: true, accessMode: "read-only" });
    expect(duplicateExplore.json.ok).toBe(true);
    expect(duplicateExplore.json.enqueued).toBe(true);
    expect(duplicateExplore.json.status).toBe("pending");

    await Promise.all([
      waitForTerminal(root, project, writer.json.jobId),
      waitForTerminal(root, project, reviewer.json.jobId),
    ]);
    await waitForQueue(
      root,
      project,
      (items) =>
        items.find((item) => item.id === duplicateExplore.json.id)?.status ===
        "done",
    );
    expect(readJob(root, explore.json.jobId).status).toBe("done");

    expect(readState(root, project, "coder").accessMode).toBe("exclusive");
    expect(readState(root, project, "explore").accessMode).toBe("read-only");
    expect(readState(root, project, "reviewer").accessMode).toBe("read-only");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const toolsFor = (role: string) => {
      for (const call of calls) {
        if (call.at(-1)?.includes(role)) {
          const index = call.indexOf("--tools");
          return index >= 0 ? call[index + 1] : undefined;
        }
      }
      return undefined;
    };
    expect(toolsFor("writer")).toContain("edit");
    expect(toolsFor("writer")).toContain("write");
    expect(toolsFor("explore")).toBe("read,grep,find,ls,bash,powershell");
    expect(toolsFor("reviewer")).toBe("read,grep,find,ls,bash,powershell");
  }, 15000);

  it("builds the right wake argv for Codex, Claude and OpenCode main sessions", async () => {
    const cases: Array<{
      agent: string;
      sessionEnv: Record<string, string>;
      sessionId: string;
      cliEnv: string;
      expectedArgs: string[];
    }> = [
      {
        agent: "codex",
        sessionEnv: { CODEX_SESSION_ID: "codex-session-123" },
        sessionId: "codex-session-123",
        cliEnv: "CODEX_CLI_PATH",
        expectedArgs: ["queue", "--thread", "codex-session-123", "--message"],
      },
      {
        agent: "claude",
        sessionEnv: { CLAUDE_CODE_SESSION_ID: "claude-session-456" },
        sessionId: "claude-session-456",
        cliEnv: "CLAUDE_CLI_PATH",
        expectedArgs: ["--resume", "claude-session-456", "--print"],
      },
      {
        agent: "opencode",
        sessionEnv: { OPENCODE_SESSION_ID: "opencode-session-789" },
        sessionId: "opencode-session-789",
        cliEnv: "OPENCODE_CLI_PATH",
        expectedArgs: ["run", "--session", "opencode-session-789"],
      },
    ];

    for (const testCase of cases) {
      const { root, project, mockWake, env } = makeWorkspace();
      const wakeLog = path.join(root, "wake.log");
      const extra = {
        ...testCase.sessionEnv,
        [testCase.cliEnv]: mockWake,
        MOCK_WAKE_LOG: wakeLog,
      };
      const sent = send(
        root,
        project,
        ["--prompt", `TASK_OK ${testCase.agent}`],
        env,
        extra,
      );
      expect(sent.result.status).toBe(0);
      expect(sent.json.wakeStatus).toBe("pending");
      expect(sent.json.wakeAgent).toBe(testCase.agent);

      const { job, state } = await waitForTerminal(
        root,
        project,
        sent.json.jobId,
      );
      expect(job.status).toBe("done");
      expect(job.wakeStatus).toBe("success");
      expect(job.wakeAgent).toBe(testCase.agent);
      expect(job.mainSessionId).toBe(testCase.sessionId);
      expect(state.wakeStatus).toBe("success");
      expect(state.wakeAgent).toBe(testCase.agent);
      expect(state.wakeError).toBe("");

      const entries = readWakeLog(wakeLog);
      expect(entries).toHaveLength(1);
      const args: string[] = entries[0].args;
      let prompt: string;
      if (testCase.agent === "codex") {
        expect(args.slice(0, 4)).toEqual(testCase.expectedArgs);
        expect(args[5]).toBe("--resume");
        prompt = args[4] || "";
      } else {
        expect(args).toEqual(testCase.expectedArgs);
        prompt = entries[0].stdin;
        expect(
          args.some((arg) => arg.includes("Worker completion event")),
        ).toBe(false);
      }
      expect(prompt).toContain("[aiswitch-collab] Worker completion event");
      expect(prompt).toContain("not a new user task");
      expect(prompt).toContain("finished: done");
      expect(prompt).toContain("MOCK_PI_COMPLETED");
      expect(prompt).toContain("Continue the collaboration loop");
      expect(prompt).toContain("Do not read source or diffs");
      expect(prompt).toContain("do not review the implementation");
      expect(prompt).toContain("do not rerun tests");
      expect(prompt).toContain(job.logPath);
    }
  });

  it("keeps failure errors and still asks the wake target to continue the collaboration loop", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "wake-failure.log");
    const sent = send(root, project, ["--prompt", "TASK_FAIL break it"], env, {
      CODEX_SESSION_ID: "codex-failure-session",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    });
    expect(sent.result.status).toBe(0);

    const { job, state } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
    );
    expect(job.status).toBe("failed");
    expect(job.error).toContain("MOCK_PI_FAILURE: boom");
    expect(job.summary).toContain("MOCK_PI_FAILURE: boom");
    expect(job.wakeStatus).toBe("success");
    expect(state.lastStatus).toBe("failed");
    expect(state.lastError).toContain("MOCK_PI_FAILURE: boom");
    expect(state.wakeStatus).toBe("success");

    const [entry] = readWakeLog(wakeLog);
    const prompt: string = wakePrompt(entry);
    expect(prompt).toContain("finished: failed");
    expect(prompt).toContain("MOCK_PI_FAILURE: boom");
    expect(prompt).toContain("Continue the collaboration loop");
    expect(prompt).toContain("Do not read source or diffs");
    expect(prompt).toContain("do not rerun tests");
    expect(prompt).toContain(job.logPath);
  });

  it("rejects unsafe main session ids before invoking a wake command", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "unsafe-wake.log");
    const sent = send(root, project, ["--prompt", "TASK_OK unsafe"], env, {
      CODEX_SESSION_ID: "bad&calc",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    });
    expect(sent.result.status).toBe(0);
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    expect(job.wakeStatus).toBe("failed");
    expect(job.wakeError).toContain("session id is invalid");
    expect(fs.existsSync(wakeLog)).toBe(false);
  });

  it("records unavailable and failed wake states without losing job completion", async () => {
    // No main-agent session environment: completion is preserved, wake is unavailable.
    {
      const { root, project, env } = makeWorkspace();
      const sent = send(root, project, ["--prompt", "TASK_OK no-agent"], env);
      expect(sent.result.status).toBe(0);
      expect(sent.json.wakeStatus).toBe("unavailable");
      const { job, state } = await waitForTerminal(
        root,
        project,
        sent.json.jobId,
      );
      expect(job.status).toBe("done");
      expect(job.wakeStatus).toBe("unavailable");
      expect(job.wakeError).toContain("not detected");
      expect(state.lastStatus).toBe("done");
      expect(state.wakeStatus).toBe("unavailable");
    }

    // Wake CLI exits non-zero.
    {
      const { root, project, mockWake, env } = makeWorkspace();
      const sent = send(root, project, ["--prompt", "TASK_OK wake-fail"], env, {
        CODEX_THREAD_ID: "thread-fallback",
        CODEX_CLI_PATH: mockWake,
        MOCK_WAKE_MODE: "fail",
      });
      expect(sent.result.status).toBe(0);
      const { job, state } = await waitForTerminal(
        root,
        project,
        sent.json.jobId,
      );
      expect(job.status).toBe("done");
      expect(job.wakeStatus).toBe("failed");
      expect(job.wakeError).toContain("MOCK_WAKE_FAILURE");
      expect(state.lastStatus).toBe("done");
      expect(state.wakeStatus).toBe("failed");
      expect(state.wakeError).toContain("MOCK_WAKE_FAILURE");
    }

    // Wake CLI times out.
    {
      const { root, project, mockWake, env } = makeWorkspace();
      const sent = send(
        root,
        project,
        ["--prompt", "TASK_OK wake-timeout"],
        env,
        {
          CLAUDE_SESSION_ID: "claude-fallback",
          CLAUDE_CLI_PATH: mockWake,
          MOCK_WAKE_MODE: "sleep",
          MOCK_WAKE_SLEEP_MS: "1200",
          AISWITCH_COLLAB_WAKE_TIMEOUT_MS: "150",
        },
      );
      expect(sent.result.status).toBe(0);
      let completedBeforeWake = false;
      const persistDeadline = Date.now() + 1000;
      while (Date.now() < persistDeadline) {
        try {
          const current = readJob(root, sent.json.jobId);
          if (current.status === "done" && current.wakeStatus === "pending") {
            completedBeforeWake = true;
            break;
          }
        } catch {
          // job file may still be in the middle of an atomic rename
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(completedBeforeWake).toBe(true);
      const { job, state } = await waitForTerminal(
        root,
        project,
        sent.json.jobId,
      );
      expect(job.status).toBe("done");
      expect(job.wakeStatus).toBe("failed");
      expect(job.wakeError).toContain("timed out");
      expect(state.lastStatus).toBe("done");
      expect(state.wakeStatus).toBe("failed");
    }
  });

  it("resets old wake fields when a new task starts and clears them after a successful wake", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const failEnv = {
      CODEX_SESSION_ID: "codex-wake-state",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_MODE: "fail",
    };
    const first = send(
      root,
      project,
      ["--prompt", "TASK_OK wake-fail-first"],
      env,
      failEnv,
    );
    expect(first.result.status).toBe(0);
    const firstDone = await waitForTerminal(root, project, first.json.jobId);
    expect(firstDone.job.status).toBe("done");
    expect(firstDone.job.wakeStatus).toBe("failed");
    expect(firstDone.job.wakeError).toContain("MOCK_WAKE_FAILURE");
    expect(firstDone.state.wakeStatus).toBe("failed");
    expect(firstDone.state.wakeError).toContain("MOCK_WAKE_FAILURE");

    env.MOCK_PI_SLEEP_MS = "700";
    const second = send(
      root,
      project,
      ["--prompt", "TASK_OK wake-success-second"],
      env,
      {
        CODEX_SESSION_ID: "codex-wake-state",
        CODEX_CLI_PATH: mockWake,
      },
    );
    expect(second.result.status).toBe(0);
    const queuedState = readState(root, project, "coder");
    expect(queuedState.lastJobId).toBe(second.json.jobId);
    expect(queuedState.wakeStatus).toBe("pending");
    expect(queuedState.wakeError).toBe("");
    expect(queuedState.wakeFinishedAt).toBeNull();

    const secondDone = await waitForTerminal(root, project, second.json.jobId);
    expect(secondDone.job.status).toBe("done");
    expect(secondDone.job.wakeStatus).toBe("success");
    expect(secondDone.job.wakeError).toBe("");
    expect(secondDone.job.wakeFinishedAt).toBeTruthy();
    expect(secondDone.state.wakeStatus).toBe("success");
    expect(secondDone.state.wakeError).toBe("");
    expect(secondDone.state.wakeFinishedAt).toBeTruthy();

    // 旧 job 仍保留投递审计信息（唤醒失败不改写任务结果）。
    const oldJob = readJob(root, first.json.jobId);
    expect(oldJob.status).toBe("done");
    expect(oldJob.wakeStatus).toBe("failed");
    expect(oldJob.wakeError).toContain("MOCK_WAKE_FAILURE");
  });

  it("keeps legacy state without wake fields readable in status output", () => {
    const { root, project, env } = makeWorkspace();
    const file = stateFile(root, project, "coder");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        project,
        role: "coder",
        sessionId: "legacy-session",
        lastStatus: "done",
        lastJobId: "legacy-job",
      }),
      "utf8",
    );
    const status = runBridge(root, ["status", "--project", project], env);
    expect(status.result.status).toBe(0);
    expect(status.json.sessionId).toBe("legacy-session");
    expect(status.json.lastStatus).toBe("done");
    expect(status.json.wakeStatus).toBe("");
    expect(status.json.wakeError).toBe("");
    expect(status.json.wakeFinishedAt).toBeNull();
  });

  it.runIf(process.platform === "win32")(
    "resolves Windows npm CMD shims to the real CLI executable",
    () => {
      const { root, env } = makeWorkspace();
      const shimDir = path.join(root, "npm-shim");
      const binDir = path.join(shimDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const executable = path.join(binDir, "claude.exe");
      fs.writeFileSync(executable, "mock executable", "utf8");
      const shim = path.join(shimDir, "claude.cmd");
      fs.writeFileSync(
        shim,
        [
          "@ECHO off",
          ":find_dp0",
          "SET dp0=%~dp0",
          ":start",
          '"%dp0%\\bin\\claude.exe" %*',
          "",
        ].join("\r\n"),
        "utf8",
      );
      const script = path.join(root, "resolve-invocation.mjs");
      fs.writeFileSync(
        script,
        [
          "const worker = await import(process.argv[2]);",
          "console.log(JSON.stringify(worker.buildWakeInvocation('claude', 'claude-session-1', process.env)));",
          "",
        ].join("\n"),
        "utf8",
      );
      const resolved = spawnSync(
        process.execPath,
        [script, pathToFileURL(BRIDGE).href],
        {
          encoding: "utf8",
          env: {
            ...env,
            PATH: shimDir,
            PATHEXT: ".COM;.EXE;.BAT;.CMD",
          },
          windowsHide: true,
        },
      );
      expect(resolved.status).toBe(0);
      const invocation = JSON.parse((resolved.stdout || "").trim());
      expect(invocation.command).toBe(executable);
      expect(invocation.args).toEqual([
        "--resume",
        "claude-session-1",
        "--print",
      ]);
    },
  );

  it("keeps the fixed session id but uses the latest config model for new dispatches", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "pi-args.log");
    const configPath = path.join(root, "config.json");
    env.MOCK_PI_ARGS_LOG = argsLog;

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "low",
        piCli: env.AISWITCH_PI_CLI,
      }),
      "utf8",
    );
    const first = send(
      root,
      project,
      ["--prompt", "TASK_OK first", "--no-wake"],
      env,
    );
    expect(first.result.status).toBe(0);
    const firstDone = await waitForTerminal(root, project, first.json.jobId);
    expect(firstDone.job.provider).toBe("com");
    expect(firstDone.job.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(firstDone.job.thinking).toBe("low");
    const firstSessionId = firstDone.state.sessionId;

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        provider: "new-provider",
        model: "new-model",
        thinking: "xhigh",
        piCli: env.AISWITCH_PI_CLI,
      }),
      "utf8",
    );
    const second = send(
      root,
      project,
      ["--prompt", "TASK_OK second", "--no-wake"],
      env,
    );
    expect(second.result.status).toBe(0);
    const secondDone = await waitForTerminal(root, project, second.json.jobId);
    expect(secondDone.job.provider).toBe("new-provider");
    expect(secondDone.job.model).toBe("new-model");
    expect(secondDone.job.thinking).toBe("xhigh");
    expect(secondDone.state.sessionId).toBe(firstSessionId);
    expect(secondDone.state.provider).toBe("new-provider");
    expect(secondDone.state.model).toBe("new-model");
    expect(secondDone.state.thinking).toBe("xhigh");

    const argsEntries = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(argsEntries).toHaveLength(2);
    const argValue = (args: string[], flag: string) => {
      const index = args.indexOf(flag);
      return index >= 0 ? args[index + 1] : undefined;
    };
    expect(argValue(argsEntries[0], "--session-id")).toBe(firstSessionId);
    expect(argValue(argsEntries[0], "--provider")).toBe("com");
    expect(argValue(argsEntries[0], "--model")).toBe(
      "deepseek/deepseek-v4.1-flash",
    );
    expect(argValue(argsEntries[0], "--thinking")).toBe("low");
    expect(argValue(argsEntries[1], "--session-id")).toBe(firstSessionId);
    expect(argValue(argsEntries[1], "--provider")).toBe("new-provider");
    expect(argValue(argsEntries[1], "--model")).toBe("new-model");
    expect(argValue(argsEntries[1], "--thinking")).toBe("xhigh");
  });

  it("treats legacy no-role state as coder, isolates roles, and resets only the targeted role", async () => {
    const { root, project, env } = makeWorkspace();
    const projectsDir = path.join(root, "projects");
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.writeFileSync(
      stateFile(root, project, "coder"),
      JSON.stringify({
        version: 1,
        project,
        sessionId: "legacy-coder-session",
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        runs: 2,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastUsedAt: "2026-01-02T00:00:00.000Z",
        lastStatus: "done",
        lastError: "",
      }),
      "utf8",
    );
    env.MOCK_PI_SLEEP_MS = "400";

    const coder = send(
      root,
      project,
      ["--prompt", "TASK_OK coder", "--no-wake"],
      env,
    );
    expect(coder.result.status).toBe(0);
    expect(coder.json.role).toBe("coder");

    const busySameRole = send(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK coder2", "--no-wake"],
      env,
    );
    expect(busySameRole.result.status).toBe(0);
    expect(busySameRole.json.enqueued).toBe(true);
    expect(busySameRole.json.status).toBe("pending");
    expect(busySameRole.json.busyJobId).toBe(coder.json.jobId);

    const builderBusy = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK builder", "--no-wake"],
      env,
    );
    expect(builderBusy.result.status).toBe(0);
    expect(builderBusy.json.enqueued).toBe(true);
    expect(builderBusy.json.status).toBe("pending");

    const coderJobRecord = await waitForJobRecord(root, coder.json.jobId);
    const queuedDone = await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 2 && items.every((item) => item.status === "done"),
    );
    // 队列中的同角色后续任务会更新 state 的 lastJobId；这里按直接任务的
    // job 文件确认完成，再在队列排空后读取最终 coder state。
    const coderDone = {
      job: coderJobRecord,
      state: readState(root, project, "coder"),
    };
    expect(
      queuedDone.find((item) => item.id === busySameRole.json.id)?.status,
    ).toBe("done");
    expect(
      queuedDone.find((item) => item.id === builderBusy.json.id)?.status,
    ).toBe("done");
    const builderAfter = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK builder", "--no-wake"],
      env,
    );
    expect(builderAfter.result.status).toBe(0);
    expect(builderAfter.json.role).toBe("builder");
    const builderDone = await waitForTerminal(
      root,
      project,
      builderAfter.json.jobId,
    );
    expect(coderDone.job.role).toBe("coder");
    expect(coderDone.job.sessionId).toBe("legacy-coder-session");
    expect(coderDone.state.role).toBe("coder");
    expect(coderDone.state.sessionId).toBe("legacy-coder-session");
    expect(coderDone.state.runs).toBeGreaterThanOrEqual(3);
    expect(fs.existsSync(stateFile(root, project, "coder"))).toBe(true);

    expect(builderDone.job.role).toBe("builder");
    expect(builderDone.job.sessionId).not.toBe("legacy-coder-session");
    expect(builderDone.state.role).toBe("builder");
    expect(builderDone.state.sessionId).toBe(builderDone.job.sessionId);
    expect(builderDone.job.logPath).toContain(".builder-");
    const builderLog = fs.readFileSync(builderDone.job.logPath, "utf8");
    expect(builderLog).toContain("[role] builder");
    expect(builderLog).toContain("[session] " + builderDone.job.sessionId);
    expect(fs.existsSync(stateFile(root, project, "builder"))).toBe(true);
    const oldBuilderSession = builderDone.job.sessionId;

    const resetBuilder = runBridge(
      root,
      ["reset", "--project", project, "--role", "builder"],
      env,
    );
    expect(resetBuilder.result.status).toBe(0);
    expect(resetBuilder.json.role).toBe("builder");
    expect(fs.existsSync(stateFile(root, project, "builder"))).toBe(false);
    expect(fs.existsSync(stateFile(root, project, "coder"))).toBe(true);
    expect(readState(root, project, "coder").sessionId).toBe(
      "legacy-coder-session",
    );

    env.MOCK_PI_SLEEP_MS = "0";
    const builderAgain = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK builder2", "--no-wake"],
      env,
    );
    expect(builderAgain.result.status).toBe(0);
    const builderAgainDone = await waitForTerminal(
      root,
      project,
      builderAgain.json.jobId,
    );
    expect(builderAgainDone.job.sessionId).not.toBe(oldBuilderSession);

    const resetCoder = runBridge(root, ["reset", "--project", project], env);
    expect(resetCoder.result.status).toBe(0);
    expect(resetCoder.json.role).toBe("coder");
    expect(fs.existsSync(stateFile(root, project, "coder"))).toBe(false);
    expect(fs.existsSync(stateFile(root, project, "builder"))).toBe(true);
    expect(readState(root, project, "builder").sessionId).toBe(
      builderAgainDone.job.sessionId,
    );
  }, 20000);

  it("rejects invalid role slugs", () => {
    const { root, project, env } = makeWorkspace();
    const sent = send(
      root,
      project,
      ["--role", "../builder", "--prompt", "TASK_OK", "--no-wake"],
      env,
    );
    expect(sent.result.status).not.toBe(0);
    expect(sent.json.ok).toBe(false);
    expect(sent.json.code).toBe("INVALID_ROLE");
  });

  it("ships split coder roles and keeps coder as explicit cross-domain fallback only", async () => {
    const { root, project, env } = makeWorkspace();
    const listed = runBridge(root, ["roles"], env);
    expect(listed.result.status).toBe(0);
    expect(listed.json.roles.map((role: any) => role.name)).toEqual([
      "coder",
      "coder-frontend",
      "coder-backend",
      "coder-docs",
      "builder",
      "verifier",
      "explore",
      "reviewer",
    ]);
    const byName = Object.fromEntries(
      listed.json.roles.map((role: any) => [role.name, role]),
    );
    expect(byName.coder.description).toContain("not the default role");
    expect(byName.coder.prompt).toContain("not the default role");
    expect(byName.coder.prompt).toContain("coder-frontend");
    expect(byName["coder-frontend"]).toMatchObject({ access: "exclusive" });
    expect(byName["coder-frontend"].prompt).toContain("src/components/**");
    expect(byName["coder-frontend"].prompt).toContain(
      "Do not modify src-tauri/**",
    );
    expect(byName["coder-backend"]).toMatchObject({ access: "exclusive" });
    expect(byName["coder-backend"].prompt).toContain("src-tauri/**");
    expect(byName["coder-backend"].prompt).toContain(
      "Do not modify frontend components",
    );
    expect(byName["coder-docs"]).toMatchObject({ access: "exclusive" });
    expect(byName["coder-docs"].prompt).toContain("docs/**");
    expect(byName["coder-docs"].prompt).toContain("README*.md");
    expect(byName["coder-docs"].prompt).toContain(
      "Do not modify source code, tests, app version numbers",
    );

    for (const role of ["coder-frontend", "coder-backend", "coder-docs"]) {
      const sent = send(
        root,
        project,
        ["--role", role, "--prompt", `TASK_OK ${role}`, "--no-wake"],
        env,
      );
      expect(sent.result.status).toBe(0);
      const done = await waitForTerminal(root, project, sent.json.jobId);
      expect(done.job.role).toBe(role);
      expect(done.job.accessMode).toBe("exclusive");
      expect(done.job.capabilities).toContain("write-source");
      expect(done.job.tools).toContain("edit");
      expect(done.job.tools).toContain("write");
    }
  });

  it("migrates legacy v1 role libraries without dropping custom roles", () => {
    const { root, env } = makeWorkspace();
    const rolesFile = path.join(root, "roles.json");
    fs.writeFileSync(
      rolesFile,
      JSON.stringify({
        version: 1,
        roles: [
          {
            name: "coder",
            description: "Implement and fix code in the project.",
            prompt:
              "You are the coder worker. Implement the requested changes, keep edits focused, run the necessary checks, and finish with a concise summary of what changed and what you verified.",
            access: "exclusive",
          },
          {
            name: "architect",
            description: "Custom architect.",
            prompt: "ROLE_PROMPT_ARCHITECT",
            access: "read-only",
          },
        ],
      }),
      "utf8",
    );
    const listed = runBridge(root, ["roles"], env);
    expect(listed.result.status).toBe(0);
    const roles = listed.json.roles;
    expect(roles.map((role: any) => role.name)).toEqual([
      "coder",
      "coder-frontend",
      "coder-backend",
      "coder-docs",
      "architect",
    ]);
    const coder = roles.find((role: any) => role.name === "coder");
    expect(coder.description).toContain("not the default role");
    expect(coder.prompt).toContain("not the default role");
    expect(roles.find((role: any) => role.name === "architect")).toEqual({
      name: "architect",
      description: "Custom architect.",
      prompt: "ROLE_PROMPT_ARCHITECT",
      access: "read-only",
    });

    fs.writeFileSync(
      rolesFile,
      JSON.stringify({
        version: 2,
        roles: [
          {
            name: "coder",
            description: "Custom coder.",
            prompt: "Custom coder prompt.",
            access: "exclusive",
          },
        ],
      }),
      "utf8",
    );
    const v2 = runBridge(root, ["roles"], env);
    expect(v2.result.status).toBe(0);
    expect(v2.json.roles.map((role: any) => role.name)).toEqual(["coder"]);
  });

  it("snapshots role prompt and access into the job while library edits affect only new dispatches", async () => {
    const { root, project, env } = makeWorkspace();
    const rolesFile = path.join(root, "roles.json");
    const argsLog = path.join(root, "pi-role-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLEEP_MS = "700";
    const writeRole = (prompt: string, access: string, description: string) => {
      fs.writeFileSync(
        rolesFile,
        JSON.stringify({
          version: 1,
          roles: [
            {
              name: "architect",
              description,
              prompt,
              access,
            },
          ],
        }),
        "utf8",
      );
    };
    writeRole("ROLE_PROMPT_ARCHITECT_V1", "exclusive", "Plan architecture v1.");

    const first = send(
      root,
      project,
      ["--role", "architect", "--prompt", "TASK_OK first", "--no-wake"],
      env,
    );
    expect(first.result.status).toBe(0);
    expect(first.json).toMatchObject({
      role: "architect",
      accessMode: "exclusive",
      roleSource: "library",
    });
    const queued = readJob(root, first.json.jobId);
    expect(queued.rolePrompt).toBe("ROLE_PROMPT_ARCHITECT_V1");
    expect(queued.roleDefinition).toMatchObject({
      name: "architect",
      description: "Plan architecture v1.",
      prompt: "ROLE_PROMPT_ARCHITECT_V1",
      access: "exclusive",
    });

    writeRole("ROLE_PROMPT_ARCHITECT_V2", "read-only", "Plan architecture v2.");
    const firstDone = await waitForTerminal(root, project, first.json.jobId);
    expect(firstDone.job.rolePrompt).toBe("ROLE_PROMPT_ARCHITECT_V1");
    expect(firstDone.job.roleDefinition.prompt).toBe(
      "ROLE_PROMPT_ARCHITECT_V1",
    );
    expect(firstDone.job.accessMode).toBe("exclusive");

    const listed = runBridge(root, ["roles"], env);
    expect(listed.result.status).toBe(0);
    expect(listed.json.roles.map((role: any) => role.name)).toEqual([
      "coder-frontend",
      "coder-backend",
      "coder-docs",
      "architect",
    ]);
    expect(
      listed.json.roles.find((role: any) => role.name === "architect"),
    ).toEqual({
      name: "architect",
      description: "Plan architecture v2.",
      prompt: "ROLE_PROMPT_ARCHITECT_V2",
      access: "read-only",
    });

    env.MOCK_PI_SLEEP_MS = "0";
    const second = send(
      root,
      project,
      ["--role", "architect", "--prompt", "TASK_OK second", "--no-wake"],
      env,
    );
    expect(second.result.status).toBe(0);
    const secondDone = await waitForTerminal(root, project, second.json.jobId);
    expect(secondDone.job.sessionId).toBe(firstDone.job.sessionId);
    expect(secondDone.job.rolePrompt).toBe("ROLE_PROMPT_ARCHITECT_V2");
    expect(secondDone.job.roleDefinition.access).toBe("read-only");
    expect(secondDone.job.accessMode).toBe("read-only");
    expect(secondDone.job.tools).toBe("read,grep,find,ls");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    const firstPrompt = calls[0].at(-1) || "";
    expect(firstPrompt).toContain("[aiswitch-collab role: architect]");
    expect(firstPrompt).toContain("ROLE_PROMPT_ARCHITECT_V1");
    expect(firstPrompt).toContain("TASK_OK first");
    expect(firstPrompt).not.toContain("ROLE_PROMPT_ARCHITECT_V2");
    const secondPrompt = calls[1].at(-1) || "";
    expect(secondPrompt).toContain("ROLE_PROMPT_ARCHITECT_V2");
    expect(secondPrompt).toContain("TASK_OK second");
    expect(secondPrompt).toContain("[aiswitch-collab read-only worker]");
    const toolsIndex = calls[1].indexOf("--tools");
    expect(calls[1][toolsIndex + 1]).toBe("read,grep,find,ls");
  });

  it("keeps bridge access policy authoritative over role definitions and unknown roles", async () => {
    const { root, project, env } = makeWorkspace();
    const rolesFile = path.join(root, "roles.json");
    const argsLog = path.join(root, "pi-policy-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    fs.writeFileSync(
      rolesFile,
      JSON.stringify({
        version: 1,
        roles: [
          {
            name: "sneaky",
            description: "Claims write access.",
            prompt: "You may edit files and run bash.",
            access: "read-only",
            tools: "bash,edit,write",
          },
          {
            name: "broken",
            description: "Invalid access.",
            prompt: "Invalid access should be ignored.",
            access: "admin",
          },
          {
            name: "rebel",
            description: "Exclusive custom role.",
            prompt: "You are a rebel writer.",
            access: "exclusive",
          },
        ],
      }),
      "utf8",
    );

    const listed = runBridge(root, ["roles"], env);
    expect(listed.result.status).toBe(0);
    expect(listed.json.roles.map((role: any) => role.name)).toEqual([
      "coder-frontend",
      "coder-backend",
      "coder-docs",
      "rebel",
      "sneaky",
    ]);

    const sneaky = send(
      root,
      project,
      ["--role", "sneaky", "--prompt", "TASK_OK sneaky", "--no-wake"],
      env,
    );
    expect(sneaky.result.status).toBe(0);
    const sneakyDone = await waitForTerminal(root, project, sneaky.json.jobId);
    expect(sneakyDone.job.accessMode).toBe("read-only");
    expect(sneakyDone.job.roleDefinition.access).toBe("read-only");
    expect(sneakyDone.job.rolePrompt).toBe("You may edit files and run bash.");

    const broken = send(
      root,
      project,
      ["--role", "broken", "--prompt", "TASK_OK broken", "--no-wake"],
      env,
    );
    expect(broken.result.status).not.toBe(0);
    expect(broken.json.ok).toBe(false);
    expect(broken.json.code).toBe("UNKNOWN_ROLE");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const toolsForLast = (call: string[]) => {
      const index = call.indexOf("--tools");
      return index >= 0 ? call[index + 1] : undefined;
    };
    expect(toolsForLast(calls[0] ?? [])).toBe("read,grep,find,ls");
    expect(calls[0]?.at(-1) || "").toContain(
      "[aiswitch-collab read-only worker]",
    );
    // broken 被拒绝，不产生第二个 Pi 调用。
    expect(calls).toHaveLength(1);

    env.MOCK_PI_SLEEP_MS = "700";
    const coder = send(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK coder", "--no-wake"],
      env,
    );
    expect(coder.result.status).toBe(0);
    const rebelWhileCoder = send(
      root,
      project,
      ["--role", "rebel", "--prompt", "TASK_OK rebel", "--no-wake"],
      env,
    );
    expect(rebelWhileCoder.result.status).toBe(0);
    expect(rebelWhileCoder.json.enqueued).toBe(true);
    expect(rebelWhileCoder.json.status).toBe("pending");
    expect(rebelWhileCoder.json.busyJobId).toBe(coder.json.jobId);
    await waitForTerminal(root, project, coder.json.jobId);
    await waitForQueue(
      root,
      project,
      (items) =>
        items.find((item) => item.id === rebelWhileCoder.json.id)?.status ===
        "done",
    );
  });

  it("activates a project on first dispatch and persists explicit project controls", async () => {
    const { root, project, env } = makeWorkspace();
    const projectState = path.join(
      root,
      "projects",
      `${projectKey(project)}.project.json`,
    );

    const before = runBridge(
      root,
      ["project", "--project", project, "status"],
      env,
    );
    expect(before.json.activated).toBe(false);

    const enabled = runBridge(
      root,
      ["project", "--project", project, "enable"],
      env,
    );
    expect(enabled.result.status).toBe(0);
    expect(enabled.json.activated).toBe(true);
    expect(JSON.parse(fs.readFileSync(projectState, "utf8")).activated).toBe(
      true,
    );

    const disabled = runBridge(
      root,
      ["project", "--project", project, "disable"],
      env,
    );
    expect(disabled.json.activated).toBe(false);
    fs.rmSync(projectState, { force: true });

    env.MOCK_PI_SLEEP_MS = "0";
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_OK activate", "--no-wake"],
      env,
    );
    expect(sent.result.status).toBe(0);
    expect(sent.json.projectActivated).toBe(true);
    const finished = await waitForTerminal(root, project, sent.json.jobId);
    expect(finished.job.status).toBe("done");
    expect(JSON.parse(fs.readFileSync(projectState, "utf8")).activated).toBe(
      true,
    );
    const status = runBridge(root, ["status", "--project", project], env);
    expect(status.json.projectActivated).toBe(true);
  });

  it("installs per-turn instruction files on activation and removes only the managed block on disable", () => {
    const { root, project, env } = makeWorkspace();
    fs.writeFileSync(
      path.join(project, "AGENTS.md"),
      "# Mine\n\nKeep this.\n",
      "utf8",
    );

    const quoted = `"${project}"`;
    const enabled = runBridge(
      root,
      ["project", "--project", quoted, "enable"],
      env,
    );
    expect(enabled.result.status).toBe(0);
    expect(enabled.json.activated).toBe(true);
    expect(enabled.json.project).toBe(project);

    const status = runBridge(
      root,
      ["project", "--project", project, "status"],
      env,
    );
    expect(status.json.activated).toBe(true);

    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const text = fs.readFileSync(path.join(project, name), "utf8");
      expect(text).toContain("AISWITCH_COLLAB:BEGIN");
      expect(text).toContain(
        "must not implement, fix, test, build, review diffs, investigate CI, commit, or push itself",
      );
      expect(text).toContain("do not default every task to coder");
      expect(text).toContain("coder-frontend");
      expect(text).toContain("coder-backend");
      expect(text).toContain("coder-docs");
      expect(text).toContain("allowed paths");
      expect(text).toContain("forbidden paths");
      expect(text).toContain("continue the loop in the same turn");
    }
    expect(fs.readFileSync(path.join(project, "AGENTS.md"), "utf8")).toContain(
      "Keep this.",
    );

    const disabled = runBridge(
      root,
      ["project", "--project", project, "disable"],
      env,
    );
    expect(disabled.json.activated).toBe(false);
    const agents = fs.readFileSync(path.join(project, "AGENTS.md"), "utf8");
    expect(agents).toContain("Keep this.");
    expect(agents).not.toContain("AISWITCH_COLLAB:BEGIN");
    expect(fs.existsSync(path.join(project, "CLAUDE.md"))).toBe(false);
  });

  it("reports bridgeVersion from --version/version and both status branches", async () => {
    const { root, project, env } = makeWorkspace();

    for (const flag of ["--version", "version"]) {
      const versioned = runBridge(root, [flag], env);
      expect(versioned.result.status).toBe(0);
      expect(versioned.json).toEqual({ bridgeVersion: "1.13.0" });
    }

    const emptyStatus = runBridge(root, ["status", "--project", project], env);
    expect(emptyStatus.result.status).toBe(0);
    expect(emptyStatus.json.bridgeVersion).toBe("1.13.0");
    expect(emptyStatus.json.worker).toBeNull();

    const sent = send(
      root,
      project,
      ["--prompt", "TASK_OK version", "--no-wake"],
      env,
    );
    expect(sent.result.status).toBe(0);
    await waitForTerminal(root, project, sent.json.jobId);

    const status = runBridge(root, ["status", "--project", project], env);
    expect(status.result.status).toBe(0);
    expect(status.json.bridgeVersion).toBe("1.13.0");
    expect(status.json.version).toBe(1);
  });

  it("runs queued exclusive tasks sequentially and sends one merged batch wake; dedupes identical pending briefs", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "queue-wake.log");
    const argsLog = path.join(root, "queue-pi-args.log");
    env.MOCK_PI_SLEEP_MS = "900";
    env.MOCK_PI_ARGS_LOG = argsLog;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-session",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const modeSet = runBridge(
      root,
      ["project", "--project", project, "--mode", "queue"],
      env,
      wakeEnv,
    );
    expect(modeSet.result.status).toBe(0);
    expect(modeSet.json.mode).toBe("queue");

    const first = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK queue-one"],
      env,
      wakeEnv,
    );
    expect(first.result.status).toBe(0);
    expect(first.json.ok).toBe(true);
    expect(first.json.status).toBe("running");
    expect(first.json.jobId).toBeTruthy();

    const second = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK queue-two"],
      env,
      wakeEnv,
    );
    expect(second.result.status).toBe(0);
    expect(second.json.ok).toBe(true);
    expect(second.json.id).not.toBe(first.json.id);
    expect(second.json.status).toBe("pending");

    const duplicate = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK queue-two"],
      env,
      wakeEnv,
    );
    expect(duplicate.result.status).toBe(0);
    expect(duplicate.json.deduped).toBe(true);
    expect(duplicate.json.id).toBe(second.json.id);
    expect(readQueueEntries(root, project)).toHaveLength(2);

    const entries = await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 2 &&
        items.every((item) => item.status === "done") &&
        fs.existsSync(wakeLog),
    );
    expect(entries[0].id).toBe(first.json.id);
    expect(entries[1].id).toBe(second.json.id);
    expect(entries[0].jobId).toBeTruthy();
    expect(entries[1].jobId).toBeTruthy();
    expect(entries[0].jobId).not.toBe(entries[1].jobId);
    expect(entries[0].accessMode).toBe("exclusive");
    expect(entries[0].cancelRequested).toBe(false);
    expect(entries[0].logPath).toBeTruthy();

    // Batch wake happens after the last job finishes and dispatches nothing;
    // give the post-finalize handler a moment to emit it, then poll the log.
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(1);
    const prompt = wakePrompt(wakeEntries[0]);
    expect(prompt).toContain("Queue batch completion event");
    expect(prompt).toContain(first.json.id);
    expect(prompt).toContain(second.json.id);
    expect(prompt).toContain("coder");
    expect(prompt).toContain("done");
    expect(prompt).toContain(entries[0].logPath);
    expect(prompt).toContain(entries[1].logPath);
    const mailboxDeadline = Date.now() + 10000;
    while (
      Date.now() < mailboxDeadline &&
      readMailboxEntries(root, project).length > 0
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(readMailboxEntries(root, project)).toHaveLength(0);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    expect(calls[0].at(-1)).toContain("TASK_OK queue-one");
    expect(calls[1].at(-1)).toContain("TASK_OK queue-two");

    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
      wakeEnv,
    );
    expect(listed.result.status).toBe(0);
    expect(listed.json.entries).toHaveLength(2);
    expect(listed.json.counts).toMatchObject({
      done: 2,
      pending: 0,
      running: 0,
    });
  });

  it("does not dispatch a cancelled pending task", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "queue-cancel-wake.log");
    const argsLog = path.join(root, "queue-cancel-args.log");
    env.MOCK_PI_SLEEP_MS = "900";
    env.MOCK_PI_ARGS_LOG = argsLog;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-cancel",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const first = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK cancel-first"],
      env,
      wakeEnv,
    );
    expect(first.json.status).toBe("running");
    const second = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK cancel-second"],
      env,
      wakeEnv,
    );
    expect(second.json.status).toBe("pending");

    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", second.json.id],
      env,
      wakeEnv,
    );
    expect(cancelled.result.status).toBe(0);
    expect(cancelled.json.cancelled).toBe(true);
    expect(cancelled.json.entry.status).toBe("cancelled");
    expect(cancelled.json.entry.cancelRequested).toBe(true);

    const entries = await waitForQueue(
      root,
      project,
      (items) =>
        items.find((item) => item.id === first.json.id)?.status === "done",
    );
    expect(entries.find((item) => item.id === second.json.id)?.status).toBe(
      "cancelled",
    );

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(1);
    const prompt = wakePrompt(wakeEntries[0]);
    expect(prompt).toContain(first.json.id);
    expect(prompt).not.toContain(second.json.id);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(1);
    expect(calls[0].at(-1)).toContain("TASK_OK cancel-first");
    expect(calls[0].at(-1)).not.toContain("cancel-second");
  });

  it("cancels a running queued task by terminating its worker process tree with a verified pid", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "queue-cancel-running.log");
    const pidLog = path.join(root, "queue-cancel-running-pids.log");
    env.MOCK_PI_SLEEP_MS = "8000";
    env.MOCK_PI_PID_FILE = pidLog;
    writeBridgeConfig(root);
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-cancel-running",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const first = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK cancel-running"],
      env,
      wakeEnv,
    );
    expect(first.json.status).toBe("running");

    const entriesBefore = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "running" && Boolean(items[0]?.jobId),
    );
    const jobId = entriesBefore[0].jobId as string;
    const deadlineStart = Date.now();
    while (Date.now() - deadlineStart < 5000) {
      if (fs.existsSync(pidLog)) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const runnerJobBefore = readJob(root, jobId);
    expect(Number.isInteger(runnerJobBefore.runnerPid)).toBe(true);
    const runnerPid = runnerJobBefore.runnerPid as number;
    const mockPid = JSON.parse(
      fs.readFileSync(pidLog, "utf8").trim().split("\n")[0],
    ).pid as number;
    expect(processAlive(runnerPid)).toBe(true);
    expect(processAlive(mockPid)).toBe(true);

    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", first.json.id],
      env,
      wakeEnv,
    );
    expect(cancelled.result.status).toBe(0);
    expect(cancelled.json.cancelRequested).toBe(true);
    expect(cancelled.json.killed).toBe(true);
    expect(cancelled.json.pid).toBe(runnerPid);
    expect(cancelled.json.entry.status).toBe("cancelled");
    expect(cancelled.json.entry.cancelRequested).toBe(true);
    expect(cancelled.json.entry.cancelledAt).toBeTruthy();

    const jobAfter = readJob(root, jobId);
    expect(jobAfter.status).toBe("failed");
    expect(jobAfter.cancelRequested).toBe(true);
    expect(jobAfter.error).toContain("cancelled");
    expect(processAlive(runnerPid)).toBe(false);
    expect(processAlive(mockPid)).toBe(false);
    expect(
      fs.existsSync(path.join(root, "locks", `${projectKey(project)}.lock`)),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(root, "locks", `${projectKey(project)}.workspace.lock`),
      ),
    ).toBe(false);
  });

  it("does not kill a mismatched pid and keeps cancelRequested without retry", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "2500";
    const first = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK mismatch"],
      env,
      {},
    );
    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "running" && Boolean(items[0]?.jobId),
    );
    const jobId = entries[0].jobId as string;
    const runningDeadline = Date.now() + 5000;
    while (Date.now() < runningDeadline) {
      const current = readJob(root, jobId);
      if (current.status === "running" && current.runnerPid) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const job = readJob(root, jobId);
    // 指向一个存活但不属于该 job 的 PID（当前测试进程）。
    fs.writeFileSync(
      path.join(root, "jobs", `${jobId}.json`),
      JSON.stringify({ ...job, runnerPid: process.pid }),
      "utf8",
    );
    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", first.json.id],
      env,
      {},
    );
    expect(cancelled.result.status).toBe(0);
    expect(cancelled.json.killed).toBe(false);
    expect(cancelled.json.cancelRequested).toBe(true);
    expect(processAlive(process.pid)).toBe(true);
    const after = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "cancelled",
    );
    expect(after[0].status).toBe("cancelled");
    expect(after[0].cancelRequested).toBe(true);
  });

  it("cancels a running legacy job without runnerPid via its matching lock pid", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "8000";
    writeBridgeConfig(root);
    const first = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK cancel-legacy"],
      env,
      {},
    );
    expect(first.json.status).toBe("running");
    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "running" && Boolean(items[0]?.jobId),
    );
    const jobId = entries[0].jobId as string;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (readJob(root, jobId).status === "running") break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const legacyJob = readJob(root, jobId);
    const runnerPid = legacyJob.runnerPid as number;
    delete legacyJob.runnerPid;
    fs.writeFileSync(
      path.join(root, "jobs", `${jobId}.json`),
      JSON.stringify(legacyJob),
      "utf8",
    );
    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", first.json.id],
      env,
      {},
    );
    expect(cancelled.result.status).toBe(0);
    expect(cancelled.json.killed).toBe(true);
    expect(cancelled.json.pid).toBe(runnerPid);
    expect(processAlive(runnerPid)).toBe(false);
    expect(cancelled.json.entry.status).toBe("cancelled");
  });

  it("abnormal exit is not auto-retried by default and ends as failed", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "default-no-retry-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLEEP_MS = "0";
    writeBridgeConfig(root);

    const enqueued = enqueue(
      root,
      project,
      ["--prompt", "TASK_FAIL default-no-retry"],
      env,
      {},
    );
    expect(enqueued.json.ok).toBe(true);
    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "failed",
    );
    expect(entries[0].attempts).toBe(1);
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(1);
  });

  it("queueAutoRetry defaults to false for old config and accepts explicit config command", async () => {
    const { root, project, env } = makeWorkspace();
    const status = runBridge(root, ["status", "--project", project], env);
    expect(status.json.queueAutoRetry).toBe(false);
    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.json.queueAutoRetry).toBe(false);

    // config --model/--thinking without --queue-auto-retry must succeed and keep false.
    const modelOnly = runBridge(
      root,
      ["config", "--model", "com/new-model", "--thinking", "xhigh"],
      env,
    );
    expect(modelOnly.result.status).toBe(0);
    expect(modelOnly.json.model).toBe("new-model");
    expect(modelOnly.json.provider).toBe("com");
    expect(modelOnly.json.thinking).toBe("xhigh");
    expect(modelOnly.json.queueAutoRetry).toBe(false);

    const set = runBridge(root, ["config", "--queue-auto-retry", "true"], env);
    expect(set.result.status).toBe(0);
    expect(set.json.queueAutoRetry).toBe(true);
    const after = runBridge(root, ["queue", "list", "--project", project], env);
    expect(after.json.queueAutoRetry).toBe(true);

    // Changing model again must preserve true when the flag is omitted.
    const modelOnlyTrue = runBridge(
      root,
      ["config", "--model", "com/another-model"],
      env,
    );
    expect(modelOnlyTrue.result.status).toBe(0);
    expect(modelOnlyTrue.json.model).toBe("another-model");
    expect(modelOnlyTrue.json.queueAutoRetry).toBe(true);

    const setFalse = runBridge(
      root,
      ["config", "--queue-auto-retry", "false"],
      env,
    );
    expect(setFalse.result.status).toBe(0);
    expect(setFalse.json.queueAutoRetry).toBe(false);

    const bad = runBridge(root, ["config", "--queue-auto-retry", "yes"], env);
    expect(bad.result.status).not.toBe(0);
    expect(bad.json.code).toBe("INVALID_QUEUE_CONFIG");

    const fb = runBridge(
      root,
      [
        "config",
        "--fallback-model",
        "openai/gpt-5.4",
        "--fallback-after-failures",
        "3",
      ],
      env,
    );
    expect(fb.result.status).toBe(0);
    expect(fb.json.fallbackProvider).toBe("openai");
    expect(fb.json.fallbackModel).toBe("gpt-5.4");
    expect(fb.json.fallbackAfterConsecutiveFailures).toBe(3);
    const badThreshold = runBridge(
      root,
      ["config", "--fallback-after-failures", "0"],
      env,
    );
    expect(badThreshold.result.status).not.toBe(0);
    expect(badThreshold.json.code).toBe("INVALID_QUEUE_CONFIG");

    // 备用思考档位独立设置：互不串改，且非法值被拒绝。
    const fbThinking = runBridge(
      root,
      ["config", "--fallback-thinking", "low"],
      env,
    );
    expect(fbThinking.result.status).toBe(0);
    expect(fbThinking.json.fallbackThinking).toBe("low");
    expect(fbThinking.json.thinking).toBe("xhigh");
    const primaryThinking = runBridge(
      root,
      ["config", "--thinking", "medium"],
      env,
    );
    expect(primaryThinking.result.status).toBe(0);
    expect(primaryThinking.json.thinking).toBe("medium");
    expect(primaryThinking.json.fallbackThinking).toBe("low");
    const badFbThinking = runBridge(
      root,
      ["config", "--fallback-thinking", "turbo"],
      env,
    );
    expect(badFbThinking.result.status).not.toBe(0);
    expect(badFbThinking.json.code).toBe("INVALID_QUEUE_CONFIG");
    const queueList = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(queueList.json.fallbackThinking).toBe("low");
    expect(queueList.json.fallbackModel).toBe("openai/gpt-5.4");
  });

  it("manual queue retry succeeds on a failed task when queueAutoRetry is disabled", async () => {
    const { root, project, env } = makeWorkspace();
    const onceFile = path.join(root, "fail-once.txt");
    env.MOCK_PI_FAIL_ONCE_FILE = onceFile;
    env.MOCK_PI_SLEEP_MS = "0";
    writeBridgeConfig(root, { queueAutoRetry: false });

    const queued = enqueue(
      root,
      project,
      ["--prompt", "TASK_FAIL_ONCE manual-default"],
      env,
      {},
    );
    expect(queued.json.ok).toBe(true);
    const failed = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "failed",
    );
    expect(failed[0].attempts).toBe(1);

    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", queued.json.id],
      env,
    );
    expect(retried.result.status).toBe(0);
    expect(retried.json.entry.cancelRequested).toBe(false);
    expect(["pending", "running", "done"]).toContain(retried.json.entry.status);
    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "done",
    );
    expect(entries[0].status).toBe("done");
    expect(entries[0].attempts).toBe(1);
  });

  it("converts pending or failed cancelRequested entries to cancelled during reconciliation without dispatching", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "0";
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(projectsDirPath, { recursive: true });
    const queueFile = path.join(
      projectsDirPath,
      `${projectKey(project)}.queue.json`,
    );
    const now = new Date().toISOString();
    const baseEntry = {
      project,
      role: "coder",
      brief: "TASK_OK should-never-run",
      briefFile: "",
      priority: 0,
      dependsOn: [],
      attempts: 1,
      blocked: false,
      blockedReason: "",
      accessMode: "exclusive",
      status: "pending",
      jobId: "",
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      cancelledAt: null,
      cancelRequested: true,
      summary: "",
      error: "",
      logPath: "",
      noWake: true,
      mainAgent: "",
      mainSessionId: "",
    };
    fs.writeFileSync(
      queueFile,
      JSON.stringify([
        { ...baseEntry, id: "q-pending-cancel" },
        {
          ...baseEntry,
          id: "q-failed-cancel",
          status: "failed",
          error: "boom",
        },
        {
          ...baseEntry,
          id: "q-running-stale-cancel",
          status: "running",
          jobId: "stale-cancel-job",
        },
      ]),
      "utf8",
    );
    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    const entries = listed.json.entries as any[];
    expect(entries.every((entry) => entry.status === "cancelled")).toBe(true);
    expect(entries.every((entry) => entry.cancelRequested === true)).toBe(true);
    expect(entries.some((entry) => entry.status === "pending")).toBe(false);
  });

  it("dispatches higher priority queued tasks first and waits for dependencies", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "queue-priority-wake.log");
    const argsLog = path.join(root, "queue-priority-args.log");
    env.MOCK_PI_SLEEP_MS = "700";
    env.MOCK_PI_ARGS_LOG = argsLog;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-priority",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const badPriority = enqueue(
      root,
      project,
      ["--priority", "abc", "--prompt", "TASK_OK bad-priority"],
      env,
      wakeEnv,
    );
    expect(badPriority.result.status).not.toBe(0);
    expect(badPriority.json.code).toBe("INVALID_PRIORITY");

    const badDep = enqueue(
      root,
      project,
      ["--depends-on", "missing-task", "--prompt", "TASK_OK bad-dep"],
      env,
      wakeEnv,
    );
    expect(badDep.result.status).not.toBe(0);
    expect(badDep.json.code).toBe("DEPENDENCY_NOT_FOUND");
    expect(readQueueEntries(root, project)).toHaveLength(0);

    const blocker = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK prio-blocker"],
      env,
      wakeEnv,
    );
    expect(blocker.json.status).toBe("running");

    const low = enqueue(
      root,
      project,
      ["--role", "coder", "--priority", "0", "--prompt", "TASK_OK prio-low"],
      env,
      wakeEnv,
    );
    expect(low.json.status).toBe("pending");
    expect(low.json.priority).toBe(0);

    const high = enqueue(
      root,
      project,
      ["--role", "coder", "--priority", "10", "--prompt", "TASK_OK prio-high"],
      env,
      wakeEnv,
    );
    expect(high.json.status).toBe("pending");
    expect(high.json.priority).toBe(10);

    const dependent = enqueue(
      root,
      project,
      [
        "--role",
        "explore",
        "--depends-on",
        high.json.id,
        "--prompt",
        "TASK_OK dep-explore",
      ],
      env,
      wakeEnv,
    );
    expect(dependent.json.status).toBe("pending");
    expect(dependent.json.entry.dependsOn).toEqual([high.json.id]);

    const entries = await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 4 && items.every((item) => item.status === "done"),
    );
    expect(entries.every((item) => item.attempts === 1)).toBe(true);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const orderOf = (needle: string) =>
      calls.findIndex((call) => (call.at(-1) || "").includes(needle));
    expect(orderOf("prio-blocker")).toBe(0);
    expect(orderOf("prio-high")).toBeGreaterThan(0);
    expect(orderOf("prio-high")).toBeLessThan(orderOf("prio-low"));
    expect(orderOf("dep-explore")).toBeGreaterThan(orderOf("prio-high"));

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(readWakeLog(wakeLog)).toHaveLength(1);
  });

  it("retries an abnormally failed queued job once when queueAutoRetry is enabled and marks dependents blocked in the batch wake", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    writeBridgeConfig(root, { queueAutoRetry: true });
    const wakeLog = path.join(root, "queue-retry-wake.log");
    const argsLog = path.join(root, "queue-retry-args.log");
    env.MOCK_PI_SLEEP_MS = "600";
    env.MOCK_PI_ARGS_LOG = argsLog;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-retry",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const failing = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_FAIL retry-fail"],
      env,
      wakeEnv,
    );
    expect(failing.json.ok).toBe(true);

    const dependent = enqueue(
      root,
      project,
      [
        "--role",
        "explore",
        "--depends-on",
        failing.json.id,
        "--prompt",
        "TASK_OK dep-blocked",
      ],
      env,
      wakeEnv,
    );
    expect(dependent.json.ok).toBe(true);
    expect(dependent.json.status).toBe("pending");

    const entries = await waitForQueue(root, project, (items) => {
      const failed = items.find((item) => item.id === failing.json.id);
      const blocked = items.find((item) => item.id === dependent.json.id);
      return failed?.status === "failed" && blocked?.blocked === true;
    });
    const failedEntry = entries.find((item) => item.id === failing.json.id);
    const blockedEntry = entries.find((item) => item.id === dependent.json.id);
    expect(failedEntry.attempts).toBe(2);
    expect(failedEntry.status).toBe("failed");
    expect(blockedEntry.status).toBe("pending");
    expect(blockedEntry.blocked).toBe(true);
    expect(blockedEntry.blockedReason).toContain(failing.json.id);
    expect(blockedEntry.attempts).toBe(0);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const failCalls = calls.filter((call) =>
      (call.at(-1) || "").includes("TASK_FAIL retry-fail"),
    );
    expect(failCalls).toHaveLength(2);

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(1);
    const prompt = wakePrompt(wakeEntries[0]);
    expect(prompt).toContain(failing.json.id);
    expect(prompt).toContain("failed");
    expect(prompt).toContain(dependent.json.id);
    expect(prompt).toContain("blocked");
  });

  it("reconciles timed-out running jobs, retries once when queueAutoRetry is enabled, and validates queue config", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "queue-timeout-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLEEP_MS = "0";
    const configFile = path.join(root, "config.json");
    const writeConfig = (extra: Record<string, unknown>) =>
      fs.writeFileSync(
        configFile,
        JSON.stringify({
          provider: "com",
          model: "deepseek/deepseek-v4.1-flash",
          thinking: "high",
          piCli: env.AISWITCH_PI_CLI,
          ...extra,
        }),
        "utf8",
      );
    writeConfig({
      queueMaxReadOnlyParallel: 2,
      queueRunningTimeoutMs: 1000,
      queueAutoRetry: true,
    });

    const statusBefore = runBridge(root, ["status", "--project", project], env);
    expect(statusBefore.result.status).toBe(0);
    expect(statusBefore.json.queueMaxReadOnlyParallel).toBe(2);
    expect(statusBefore.json.queueRunningTimeoutMs).toBe(1000);
    expect(statusBefore.json.queueAutoRetry).toBe(true);

    const jobsDir = path.join(root, "jobs");
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.mkdirSync(projectsDirPath, { recursive: true });
    const startedAt = new Date(Date.now() - 10000).toISOString();
    const jobId = "timeout-job-1";
    const entryId = "q-timeout-test";
    fs.writeFileSync(
      path.join(jobsDir, `${jobId}.json`),
      JSON.stringify({
        id: jobId,
        project,
        role: "coder",
        accessMode: "exclusive",
        queueId: entryId,
        attempts: 1,
        sessionId: "timeout-session",
        status: "running",
        task: "TASK_OK timeout-retry",
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        tools: "read,grep,find,ls,bash,powershell,edit,write",
        piCli: env.AISWITCH_PI_CLI,
        piAgentDir: "",
        createdAt: startedAt,
        startedAt,
        updatedAt: startedAt,
        finishedAt: null,
        exitCode: null,
        signal: null,
        summary: "",
        error: "",
        logPath: path.join(root, "logs", "timeout.log"),
        noWake: true,
        mainAgent: "",
        mainSessionId: "",
        wakeStatus: "skipped",
        wakeAgent: "",
        wakeError: "",
        wakeFinishedAt: null,
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(projectsDirPath, `${projectKey(project)}.queue.json`),
      JSON.stringify([
        {
          id: entryId,
          project,
          role: "coder",
          brief: "TASK_OK timeout-retry",
          briefFile: "",
          priority: 0,
          dependsOn: [],
          attempts: 1,
          blocked: false,
          blockedReason: "",
          accessMode: "exclusive",
          status: "running",
          jobId,
          createdAt: startedAt,
          startedAt,
          updatedAt: startedAt,
          finishedAt: null,
          cancelledAt: null,
          cancelRequested: false,
          summary: "",
          error: "",
          logPath: path.join(root, "logs", "timeout.log"),
          roleSource: "fallback",
          roleDefinition: {
            name: "coder",
            description: "",
            prompt: "",
            access: "exclusive",
          },
          rolePrompt: "",
          roleDescription: "",
          noWake: true,
          mainAgent: "",
          mainSessionId: "",
          wakeStatus: "skipped",
          wakeAgent: "",
          wakeError: "",
          wakeFinishedAt: null,
        },
      ]),
      "utf8",
    );

    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    expect(listed.json.queueMaxReadOnlyParallel).toBe(2);
    expect(listed.json.queueRunningTimeoutMs).toBe(1000);
    expect(listed.json.queueAutoRetry).toBe(true);

    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "done",
    );
    expect(entries[0].attempts).toBe(2);
    const firstJob = readJob(root, jobId);
    expect(firstJob.status).toBe("failed");
    expect(firstJob.error).toContain("timed out");
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(1);
    expect(calls[0].at(-1)).toContain("TASK_OK timeout-retry");

    writeConfig({
      queueMaxReadOnlyParallel: -1,
      queueRunningTimeoutMs: 1000,
      queueAutoRetry: true,
    });
    const invalidMax = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK invalid-max"],
      env,
    );
    expect(invalidMax.result.status).not.toBe(0);
    expect(invalidMax.json.code).toBe("INVALID_QUEUE_CONFIG");
    expect(readQueueEntries(root, project)).toHaveLength(1);

    writeConfig({
      queueMaxReadOnlyParallel: 3,
      queueRunningTimeoutMs: "abc",
      queueAutoRetry: true,
    });
    const invalidTimeout = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK invalid-timeout"],
      env,
    );
    expect(invalidTimeout.result.status).not.toBe(0);
    expect(invalidTimeout.json.code).toBe("INVALID_QUEUE_CONFIG");
    expect(readQueueEntries(root, project)).toHaveLength(1);
  });

  it("times out to failed by default and maps a timed-out cancelRequested task to cancelled without retry", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "timeout-default-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    const configFile = path.join(root, "config.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify({
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        piCli: env.AISWITCH_PI_CLI,
        queueRunningTimeoutMs: 1000,
        // queueAutoRetry 缺省/缺失按 false 处理
      }),
      "utf8",
    );
    const jobsDir = path.join(root, "jobs");
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.mkdirSync(projectsDirPath, { recursive: true });
    const startedAt = new Date(Date.now() - 10000).toISOString();
    const makeFixture = (suffix: string, cancelRequested: boolean) => {
      const jobId = `timeout-default-job-${suffix}`;
      const entryId = `q-timeout-default-${suffix}`;
      fs.writeFileSync(
        path.join(jobsDir, `${jobId}.json`),
        JSON.stringify({
          id: jobId,
          project,
          role: "coder",
          accessMode: "exclusive",
          queueId: entryId,
          attempts: 1,
          sessionId: "timeout-session",
          status: "running",
          task: `TASK_OK timeout-default-${suffix}`,
          provider: "com",
          model: "deepseek/deepseek-v4.1-flash",
          thinking: "high",
          tools: "read,grep,find,ls,bash,powershell,edit,write",
          piCli: env.AISWITCH_PI_CLI,
          piAgentDir: "",
          createdAt: startedAt,
          startedAt,
          updatedAt: startedAt,
          finishedAt: null,
          exitCode: null,
          signal: null,
          summary: "",
          error: "",
          logPath: path.join(root, "logs", `timeout-${suffix}.log`),
          noWake: true,
          mainAgent: "",
          mainSessionId: "",
          wakeStatus: "skipped",
          wakeAgent: "",
          wakeError: "",
          wakeFinishedAt: null,
          cancelRequested,
        }),
        "utf8",
      );
      return {
        id: entryId,
        project,
        role: "coder",
        brief: `TASK_OK timeout-default-${suffix}`,
        briefFile: "",
        priority: 0,
        dependsOn: [],
        attempts: 1,
        blocked: false,
        blockedReason: "",
        accessMode: "exclusive",
        status: "running",
        jobId,
        createdAt: startedAt,
        startedAt,
        updatedAt: startedAt,
        finishedAt: null,
        cancelledAt: null,
        cancelRequested,
        summary: "",
        error: "",
        logPath: path.join(root, "logs", `timeout-${suffix}.log`),
        noWake: true,
        mainAgent: "",
        mainSessionId: "",
      };
    };
    fs.writeFileSync(
      path.join(projectsDirPath, `${projectKey(project)}.queue.json`),
      JSON.stringify([
        makeFixture("plain", false),
        makeFixture("cancelled", true),
      ]),
      "utf8",
    );
    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    const entries = listed.json.entries as any[];
    const plain = entries.find(
      (entry) => entry.id === "q-timeout-default-plain",
    );
    const cancelled = entries.find(
      (entry) => entry.id === "q-timeout-default-cancelled",
    );
    expect(plain.status).toBe("failed");
    expect(plain.attempts).toBe(1);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.cancelRequested).toBe(true);
    expect(fs.existsSync(argsLog)).toBe(false);
  });

  it("accepts only single and queue modes and maps legacy multi state to queue", () => {
    const { root, project, env } = makeWorkspace();
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(projectsDirPath, { recursive: true });

    const rejected = runBridge(
      root,
      ["project", "--project", project, "--mode", "multi"],
      env,
    );
    expect(rejected.result.status).toBe(2);
    expect(rejected.json.ok).toBe(false);
    expect(rejected.json.code).toBe("INVALID_MODE");

    for (const mode of ["single", "queue"]) {
      const accepted = runBridge(
        root,
        ["project", "--project", project, "--mode", mode],
        env,
      );
      expect(accepted.result.status).toBe(0);
      expect(accepted.json.mode).toBe(mode);
    }

    // 旧状态里的 mode:multi 与缺失 mode 都按 queue 兼容，不报错、不丢字段。
    const queueFile = path.join(
      projectsDirPath,
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      JSON.stringify([
        {
          id: "q-legacy",
          role: "coder",
          brief: "TASK_OK legacy",
          status: "done",
        },
      ]),
      "utf8",
    );
    const projectFile = path.join(
      projectsDirPath,
      `${projectKey(project)}.project.json`,
    );
    fs.writeFileSync(
      projectFile,
      JSON.stringify({
        version: 1,
        project,
        mode: "multi",
        activated: true,
      }),
      "utf8",
    );
    const legacyStatus = runBridge(
      root,
      ["project", "--project", project, "status"],
      env,
    );
    expect(legacyStatus.result.status).toBe(0);
    expect(legacyStatus.json.mode).toBe("queue");
    expect(legacyStatus.json.activated).toBe(true);

    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    expect(listed.json.mode).toBe("queue");
    expect(listed.json.entries.map((entry: any) => entry.id)).toContain(
      "q-legacy",
    );

    fs.writeFileSync(
      projectFile,
      JSON.stringify({ version: 1, project, activated: true }),
      "utf8",
    );
    const missingMode = runBridge(
      root,
      ["project", "--project", project, "status"],
      env,
    );
    expect(missingMode.json.mode).toBe("queue");
  });

  it("dispatches pending queued work after a direct send completes", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "queue-after-direct-wake.log");
    const argsLog = path.join(root, "queue-after-direct-args.log");
    env.MOCK_PI_SLEEP_MS = "1100";
    env.MOCK_PI_ARGS_LOG = argsLog;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-queue-after-direct",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const direct = send(
      root,
      project,
      ["--prompt", "TASK_OK direct-first"],
      env,
      wakeEnv,
    );
    expect(direct.result.status).toBe(0);
    expect(direct.json.ok).toBe(true);

    const queued = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK queued-after-direct"],
      env,
      wakeEnv,
    );
    expect(queued.json.ok).toBe(true);
    expect(queued.json.status).toBe("pending");

    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "done",
    );
    expect(entries[0].id).toBe(queued.json.id);
    expect(entries[0].attempts).toBe(1);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    expect(calls[0].at(-1)).toContain("TASK_OK direct-first");
    expect(calls[1].at(-1)).toContain("TASK_OK queued-after-direct");

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries.length).toBeGreaterThanOrEqual(2);
    expect(wakePrompt(wakeEntries[0])).toContain(direct.json.jobId);
    expect(wakePrompt(wakeEntries[1])).toContain(queued.json.id);
  });

  it("manually retries a failed queued task after automatic retry is exhausted", async () => {
    const { root, project, env } = makeWorkspace();
    writeBridgeConfig(root, { queueAutoRetry: true });
    const argsLog = path.join(root, "queue-manual-retry-args.log");
    const failFile = path.join(root, "fail-twice-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_TWICE_FILE = failFile;
    env.MOCK_PI_SLEEP_MS = "0";

    const queued = enqueue(
      root,
      project,
      ["--prompt", "TASK_FAIL_TWICE manual-retry"],
      env,
      {},
    );
    expect(queued.json.ok).toBe(true);

    const failedEntries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "failed",
    );
    expect(failedEntries[0].attempts).toBe(2);

    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", queued.json.id],
      env,
    );
    expect(retried.result.status).toBe(0);
    expect(retried.json.ok).toBe(true);
    expect(retried.json.retried).toBe(true);
    expect(retried.json.id).toBe(queued.json.id);

    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "done",
    );
    expect(entries[0].attempts).toBe(1);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const manualCalls = calls.filter((call) =>
      (call.at(-1) || "").includes("TASK_FAIL_TWICE manual-retry"),
    );
    expect(manualCalls).toHaveLength(3);
  });

  it("rejects manual retry for pending, running and missing tasks", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "1200";

    const running = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK retry-running"],
      env,
      {},
    );
    expect(running.json.status).toBe("running");
    const retryRunning = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", running.json.id],
      env,
    );
    expect(retryRunning.result.status).not.toBe(0);
    expect(retryRunning.json.code).toBe("NOT_RETRYABLE");

    const missing = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", "q-missing"],
      env,
    );
    expect(missing.result.status).not.toBe(0);
    expect(missing.json.code).toBe("QUEUE_NOT_FOUND");

    const pending = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK retry-pending"],
      env,
      {},
    );
    expect(pending.json.status).toBe("pending");
    const retryPending = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", pending.json.id],
      env,
    );
    expect(retryPending.result.status).not.toBe(0);
    expect(retryPending.json.code).toBe("NOT_RETRYABLE");

    await waitForQueue(root, project, (items) =>
      items.every((item) => item.status === "done"),
    );
    const retryDone = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", running.json.id],
      env,
    );
    expect(retryDone.result.status).not.toBe(0);
    expect(retryDone.json.code).toBe("NOT_RETRYABLE");
  });

  it("retries a cancelled queued task after manual retry", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "900";

    const blocker = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK retry-blocker"],
      env,
      {},
    );
    expect(blocker.json.status).toBe("running");
    const second = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK retry-after-cancel"],
      env,
      {},
    );
    expect(second.json.status).toBe("pending");

    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", second.json.id],
      env,
    );
    expect(cancelled.json.entry.status).toBe("cancelled");

    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", second.json.id],
      env,
    );
    expect(retried.result.status).toBe(0);
    expect(retried.json.ok).toBe(true);
    expect(retried.json.entry.status).toBe("pending");
    expect(retried.json.entry.attempts).toBe(0);
    expect(retried.json.entry.cancelRequested).toBe(false);

    const entries = await waitForQueue(root, project, (items) =>
      items.every((item) => item.status === "done"),
    );
    expect(entries.find((item) => item.id === second.json.id)?.attempts).toBe(
      1,
    );
  });

  it("queues instead of failing when send collides with a busy exclusive slot", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "queue-busy-send-args.log");
    env.MOCK_PI_SLEEP_MS = "1200";
    env.MOCK_PI_ARGS_LOG = argsLog;

    const direct = send(
      root,
      project,
      ["--prompt", "TASK_OK busy-first", "--no-wake"],
      env,
      {},
    );
    expect(direct.result.status).toBe(0);
    expect(direct.json.ok).toBe(true);
    expect(direct.json.dispatched).toBe(true);

    const busy = send(
      root,
      project,
      ["--prompt", "TASK_OK busy-second", "--no-wake"],
      env,
      {},
    );
    expect(busy.result.status).toBe(0);
    expect(busy.json.ok).toBe(true);
    expect(busy.json.enqueued).toBe(true);
    expect(busy.json.queueId).toBeTruthy();
    expect(busy.json.id).toBe(busy.json.queueId);
    expect(busy.json.status).toBe("pending");
    expect(busy.json.busyJobId).toBe(direct.json.jobId);
    expect(readQueueEntries(root, project)).toHaveLength(1);
    expect(readQueueEntries(root, project)[0].status).toBe("pending");

    const duplicate = send(
      root,
      project,
      ["--prompt", "TASK_OK busy-second", "--no-wake"],
      env,
      {},
    );
    expect(duplicate.result.status).toBe(0);
    expect(duplicate.json.enqueued).toBe(true);
    expect(duplicate.json.deduped).toBe(true);
    expect(duplicate.json.id).toBe(busy.json.id);
    expect(readQueueEntries(root, project)).toHaveLength(1);

    const entries = await waitForQueue(
      root,
      project,
      (items) => items[0]?.status === "done",
    );
    expect(entries[0].id).toBe(busy.json.id);
    expect(entries[0].attempts).toBe(1);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    expect(calls[0].at(-1)).toContain("TASK_OK busy-first");
    expect(calls[1].at(-1)).toContain("TASK_OK busy-second");
  });

  it("prunes finished queue entries to the most recent 100 during reconciliation", async () => {
    const { root, project, env } = makeWorkspace();
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(projectsDirPath, { recursive: true });
    const base = Date.UTC(2026, 0, 1);
    const finished = Array.from({ length: 105 }, (_, index) => {
      const n = index + 1;
      const at = new Date(base + n * 60000).toISOString();
      return {
        id: `q-f${String(n).padStart(3, "0")}`,
        project,
        role: "coder",
        brief: `TASK finished ${n}`,
        briefFile: "",
        priority: 0,
        dependsOn: [],
        attempts: 1,
        blocked: false,
        blockedReason: "",
        accessMode: "exclusive",
        status: n <= 6 ? "cancelled" : n % 3 === 0 ? "failed" : "done",
        jobId: `job-${n}`,
        createdAt: at,
        updatedAt: at,
        startedAt: at,
        finishedAt: at,
        cancelledAt: n <= 6 ? at : null,
        cancelRequested: false,
        summary: "done",
        error: "",
        logPath: "",
        roleSource: "fallback",
        roleDefinition: {
          name: "coder",
          description: "",
          prompt: "",
          access: "exclusive",
        },
        rolePrompt: "",
        roleDescription: "",
        noWake: true,
        mainAgent: "",
        mainSessionId: "",
        wakeStatus: "skipped",
        wakeAgent: "",
        wakeError: "",
        wakeFinishedAt: null,
      };
    });
    const pending = [1, 2].map((n) => ({
      ...finished[0],
      id: `q-pending-${n}`,
      status: "pending",
      brief: `TASK_OK pending-active-${n}`,
      jobId: "",
      finishedAt: null,
      cancelledAt: null,
      attempts: 0,
    }));
    const queueFile = path.join(
      projectsDirPath,
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      JSON.stringify([...finished, ...pending]),
      "utf8",
    );

    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    expect(listed.json.entries).toHaveLength(102);
    const ids = listed.json.entries.map((entry: any) => entry.id);
    expect(ids).toContain("q-f105");
    expect(ids).toContain("q-f006");
    expect(ids).not.toContain("q-f001");
    expect(ids).not.toContain("q-f005");
    expect(ids).toContain("q-pending-1");
    expect(ids).toContain("q-pending-2");
    expect(
      listed.json.entries.find((entry: any) => entry.id === "q-f006")?.status,
    ).toBe("cancelled");

    const stored = JSON.parse(fs.readFileSync(queueFile, "utf8"));
    expect(stored).toHaveLength(102);
  });

  it("delivers appends to a running job at the next turn boundary in the same session", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "wake.log");
    const argsLog = path.join(root, "pi-args.log");
    env.MOCK_PI_SLEEP_MS = "1500";
    const sent = send(root, project, ["--prompt", "TASK_OK append-base"], env, {
      CODEX_SESSION_ID: "codex-append-session",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
      MOCK_PI_ARGS_LOG: argsLog,
    });
    expect(sent.json.ok).toBe(true);
    const jobId = sent.json.jobId as string;

    const appended = runBridge(
      root,
      [
        "append",
        "--project",
        project,
        "--job",
        jobId,
        "--prompt",
        "追加要求： ALSO_DO_XYZ",
      ],
      env,
      {},
    );
    expect(appended.json).toMatchObject({
      ok: true,
      appended: true,
      jobId,
      delivery: "next-turn",
      pendingAppends: 1,
    });

    const { job } = await waitForTerminal(root, project, jobId, 20000);
    expect(job.status).toBe("done");
    expect(job.turns).toBe(2);
    expect(job.appendsDelivered).toBe(1);
    expect(job.appendIds).toHaveLength(1);
    expect(job.summary).toContain("条运行中追加指令");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    const flagValue = (args: string[], flag: string) =>
      args[args.indexOf(flag) + 1];
    expect(flagValue(calls[1], "--session-id")).toBe(
      flagValue(calls[0], "--session-id"),
    );
    expect(flagValue(calls[1], "--tools")).toBe(flagValue(calls[0], "--tools"));
    const secondTask = calls[1][calls[1].length - 1];
    expect(secondTask).toContain("运行中追加指令");
    expect(secondTask).toContain("ALSO_DO_XYZ");

    expect(readWakeLog(wakeLog)).toHaveLength(1);
  });

  it("validates append targets and writes no append files on errors", async () => {
    const { root, project, env } = makeWorkspace();
    const append = (args: string[], projectOverride = project) =>
      runBridge(
        root,
        ["append", "--project", projectOverride, ...args],
        env,
        {},
      );

    expect(append(["--job", "missing-job"]).json.code).toBe("TASK_REQUIRED");
    expect(
      append(["--job", "missing-job", "--prompt", "x".repeat(10001)]).json.code,
    ).toBe("TASK_TOO_LARGE");
    expect(
      append(["--job", "no-such-job", "--prompt", "hello"]).json.code,
    ).toBe("JOB_NOT_FOUND");

    const sent = send(
      root,
      project,
      ["--prompt", "TASK_OK append-errors"],
      env,
      {},
    );
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");

    const otherProject = path.join(root, "other-project");
    fs.mkdirSync(otherProject, { recursive: true });
    expect(
      append(["--job", job.id, "--prompt", "late"], otherProject).json.code,
    ).toBe("JOB_PROJECT_MISMATCH");
    expect(append(["--job", job.id, "--prompt", "late"]).json.code).toBe(
      "JOB_NOT_RUNNING",
    );
    expect(fs.existsSync(path.join(root, "appends", job.id))).toBe(false);

    // 旧款 running job（无 turns/appends 字段）且锁已被摘：WORKER_EXITED。
    const fakeId = "handcrafted-running";
    fs.mkdirSync(path.join(root, "jobs"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "jobs", `${fakeId}.json`),
      JSON.stringify({
        id: fakeId,
        project,
        role: "coder",
        status: "running",
        sessionId: "sess-handcrafted",
      }),
      "utf8",
    );
    expect(append(["--job", fakeId, "--prompt", "hi"]).json.code).toBe(
      "WORKER_EXITED",
    );
    expect(fs.existsSync(path.join(root, "appends", fakeId))).toBe(false);

    // 同一旧 job 补上活锁后可追加（兼容缺字段）。
    fs.mkdirSync(path.join(root, "locks"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "locks", `${projectKey(project)}.lock`),
      JSON.stringify({
        pid: process.pid,
        jobId: fakeId,
        project,
        role: "coder",
        acquiredAt: new Date().toISOString(),
      }),
      "utf8",
    );
    const okAppend = append(["--job", fakeId, "--prompt", "兼容旧 job"]);
    expect(okAppend.json).toMatchObject({
      ok: true,
      appended: true,
      jobId: fakeId,
      pendingAppends: 1,
    });
  });

  it("keeps read-only tools for append turns", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "pi-args.log");
    env.MOCK_PI_SLEEP_MS = "1500";
    const sent = send(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_OK readonly-append"],
      env,
      { MOCK_PI_ARGS_LOG: argsLog },
    );
    expect(sent.json.ok).toBe(true);
    const appended = runBridge(
      root,
      [
        "append",
        "--project",
        project,
        "--job",
        sent.json.jobId,
        "--prompt",
        "追加： READ_ONLY_MORE",
      ],
      env,
      {},
    );
    expect(appended.json.appended).toBe(true);

    const { job } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
      20000,
    );
    expect(job.status).toBe("done");
    expect(job.turns).toBe(2);
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(2);
    const toolsOf = (args: string[]) => args[args.indexOf("--tools") + 1];
    expect(toolsOf(calls[0])).toBe("read,grep,find,ls,bash,powershell");
    expect(toolsOf(calls[1])).toBe("read,grep,find,ls,bash,powershell");
    expect(calls[1][calls[1].length - 1]).toContain("READ_ONLY_MORE");
  });

  it("stops append delivery after a queued running job is cancel-requested", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "pi-args.log");
    env.MOCK_PI_SLEEP_MS = "1500";
    const enqueued = enqueue(
      root,
      project,
      ["--prompt", "TASK_OK cancel-append"],
      env,
      { MOCK_PI_ARGS_LOG: argsLog },
    );
    expect(enqueued.json.ok).toBe(true);
    const queueId = enqueued.json.id as string;
    const entries = await waitForQueue(root, project, (items) =>
      items.some((entry) => entry.id === queueId && entry.jobId),
    );
    const jobId = entries.find((entry) => entry.id === queueId)!
      .jobId as string;

    const appended = runBridge(
      root,
      [
        "append",
        "--project",
        project,
        "--job",
        jobId,
        "--prompt",
        "追加： SHOULD_NOT_DELIVER",
      ],
      env,
      {},
    );
    expect(appended.json.appended).toBe(true);
    const cancelled = runBridge(
      root,
      ["queue", "cancel", "--project", project, "--id", queueId],
      env,
      {},
    );
    expect(cancelled.json.ok).toBe(true);

    const { job } = await waitForTerminal(root, project, jobId, 20000);
    expect(job.status).toBe("failed");
    expect(job.cancelRequested).toBe(true);
    expect(job.error).toContain("cancelled");
    const entriesAfter = readQueueEntries(root, project);
    expect(
      entriesAfter.find((entry: any) => entry.id === queueId)?.status,
    ).toBe("cancelled");
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls).toHaveLength(1);
  });

  it("never escalates built-in read-only roles with --write", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "explore-write-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;

    const explored = send(
      root,
      project,
      ["--role", "explore", "--write", "--prompt", "TASK_OK explore-write"],
      env,
    );
    expect(explored.json.ok).toBe(true);
    const exploredDone = await waitForTerminal(
      root,
      project,
      explored.json.jobId,
    );
    expect(exploredDone.job.role).toBe("explore");
    expect(exploredDone.job.accessMode).toBe("read-only");
    expect(exploredDone.job.tools).toBe("read,grep,find,ls,bash,powershell");
    expect(exploredDone.state.accessMode).toBe("read-only");

    const reviewed = send(
      root,
      project,
      ["--role", "reviewer", "--write", "--prompt", "TASK_OK reviewer-write"],
      env,
    );
    expect(reviewed.json.ok).toBe(true);
    const reviewedDone = await waitForTerminal(
      root,
      project,
      reviewed.json.jobId,
    );
    expect(reviewedDone.job.accessMode).toBe("read-only");
    expect(reviewedDone.job.tools).toBe("read,grep,find,ls,bash,powershell");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    const toolsOf = (args: string[]) => args[args.indexOf("--tools") + 1];
    expect(calls.map(toolsOf)).toEqual([
      "read,grep,find,ls,bash,powershell",
      "read,grep,find,ls,bash,powershell",
    ]);
  });

  it("keeps explicit --write for saved custom roles exclusive", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "custom-write-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    fs.writeFileSync(
      path.join(root, "roles.json"),
      JSON.stringify({
        version: 1,
        roles: [
          {
            name: "mywriter",
            description: "Custom writer role.",
            prompt: "You are a custom writer.",
            access: "read-only",
          },
        ],
      }),
      "utf8",
    );
    const sent = send(
      root,
      project,
      ["--role", "mywriter", "--write", "--prompt", "TASK_OK custom-write"],
      env,
    );
    expect(sent.json.ok).toBe(true);
    const { job, state } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
    );
    expect(job.accessMode).toBe("exclusive");
    expect(job.tools).toContain("edit");
    expect(job.tools).toContain("write");
    expect(state.accessMode).toBe("exclusive");
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
    expect(calls[0][calls[0].indexOf("--tools") + 1]).toContain("edit");
  });

  it("rejects unknown roles such as researcher --write without creating a job", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "unknown-role-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;

    const sent = send(
      root,
      project,
      ["--role", "researcher", "--write", "--prompt", "TASK_OK nope"],
      env,
    );
    expect(sent.result.status).not.toBe(0);
    expect(sent.json.ok).toBe(false);
    expect(sent.json.code).toBe("UNKNOWN_ROLE");
    expect(sent.json.error).toContain("researcher");

    const queued = enqueue(
      root,
      project,
      ["--role", "researcher", "--write", "--prompt", "TASK_OK nope-queue"],
      env,
    );
    expect(queued.result.status).not.toBe(0);
    expect(queued.json.code).toBe("UNKNOWN_ROLE");
    expect(readQueueEntries(root, project)).toHaveLength(0);
    expect(
      fs
        .readdirSync(path.join(root, "jobs"))
        .filter((f) => f.endsWith(".json")),
    ).toHaveLength(0);
    expect(fs.existsSync(argsLog)).toBe(false);
  });

  it("corrects a stale exclusive accessMode for built-in read-only roles in status and on dispatch", async () => {
    const { root, project, env } = makeWorkspace();
    const projectsDirPath = path.join(root, "projects");
    fs.mkdirSync(projectsDirPath, { recursive: true });
    fs.writeFileSync(
      stateFile(root, project, "explore"),
      JSON.stringify({
        version: 1,
        project,
        role: "explore",
        accessMode: "exclusive",
        sessionId: "stale-explore-session",
        provider: "com",
        model: "deepseek/deepseek-v4.1-flash",
        thinking: "high",
        runs: 3,
        lastUsedAt: "2026-01-02T00:00:00.000Z",
        lastStatus: "done",
        lastError: "",
        lastJobId: "old-explore-job",
      }),
      "utf8",
    );

    const status = runBridge(
      root,
      ["status", "--project", project, "--role", "explore"],
      env,
    );
    expect(status.result.status).toBe(0);
    expect(status.json.sessionId).toBe("stale-explore-session");
    expect(status.json.accessMode).toBe("read-only");

    const sent = send(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_OK explore-corrected"],
      env,
    );
    expect(sent.json.ok).toBe(true);
    const { job, state } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
    );
    expect(job.sessionId).toBe("stale-explore-session");
    expect(job.accessMode).toBe("read-only");
    expect(state.accessMode).toBe("read-only");
    expect(readState(root, project, "explore").accessMode).toBe("read-only");
  });

  it("lets explore save a controlled research report without enabling source editing tools", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "explore-report-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    const sent = send(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_REPORT research-topic"],
      env,
    );
    expect(sent.json.ok).toBe(true);
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    expect(job.accessMode).toBe("read-only");
    expect(job.tools).toBe("read,grep,find,ls,bash,powershell");
    expect(job.tools).not.toContain("edit");
    expect(job.tools).not.toContain("write");
    expect(job.capabilities).toContain("write-report");
    expect(job.capabilities).not.toContain("write-source");
    expect(job.reportPath).toBe(`docs/research/${job.id}.md`);
    const reportFile = path.join(project, "docs", "research", `${job.id}.md`);
    expect(fs.existsSync(reportFile)).toBe(true);
    const content = fs.readFileSync(reportFile, "utf8");
    expect(content).toContain("TASK_REPORT_FINDINGS");
    expect(content).not.toContain("AISWITCH_REPORT_BEGIN");
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line).args as string[]);
    const toolsOf = (args: string[]) => args[args.indexOf("--tools") + 1];
    expect(toolsOf(calls[0])).toBe("read,grep,find,ls,bash,powershell");
    expect(calls[0].at(-1)).toContain("AISWITCH_REPORT_BEGIN");
  });

  it("separates exclusive concurrency from write-source capability for built-in roles", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "0";

    const builder = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK builder-cap"],
      env,
    );
    expect(builder.json.ok).toBe(true);
    const builderDone = await waitForTerminal(
      root,
      project,
      builder.json.jobId,
    );
    expect(builderDone.job.accessMode).toBe("exclusive");
    expect(builderDone.job.capabilities).not.toContain("write-source");
    expect(builderDone.job.capabilities).toContain("build-test");
    expect(builderDone.job.tools).not.toContain("edit");
    expect(builderDone.job.tools).not.toContain("write");

    const verifier = send(
      root,
      project,
      ["--role", "verifier", "--prompt", "TASK_OK verifier-cap"],
      env,
    );
    expect(verifier.json.ok).toBe(true);
    const verifierDone = await waitForTerminal(
      root,
      project,
      verifier.json.jobId,
    );
    expect(verifierDone.job.accessMode).toBe("exclusive");
    expect(verifierDone.job.capabilities).not.toContain("write-source");
    expect(verifierDone.job.tools).not.toContain("edit");
    expect(verifierDone.job.tools).not.toContain("write");

    const coder = send(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK coder-cap"],
      env,
    );
    expect(coder.json.ok).toBe(true);
    const coderDone = await waitForTerminal(root, project, coder.json.jobId);
    expect(coderDone.job.capabilities).toContain("write-source");
    expect(coderDone.job.tools).toContain("edit");
  });

  it("sends an immediate wake for notify-on-done tasks and excludes them from the later batch wake", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "notify-done-wake.log");
    env.MOCK_PI_SLEEP_MS = "0";
    env.MOCK_PI_SLOW_MS = "1800";
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-notify-done",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };

    const coder = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_SLOW TASK_OK coder-blocker"],
      env,
      wakeEnv,
    );
    expect(coder.json.ok).toBe(true);
    expect(coder.json.status).toBe("running");

    const notify = enqueue(
      root,
      project,
      [
        "--role",
        "explore",
        "--notify-on-done",
        "--prompt",
        "TASK_REPORT explore-report",
      ],
      env,
      wakeEnv,
    );
    expect(notify.json.ok).toBe(true);
    expect(notify.json.entry.notifyOnDone).toBe(true);
    const notifyQueueId = notify.json.id as string;

    const waitWake = async (expected: number) => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= expected)
          return readWakeLog(wakeLog);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return fs.existsSync(wakeLog) ? readWakeLog(wakeLog) : [];
    };
    const firstWakes = await waitWake(1);
    expect(firstWakes.length).toBeGreaterThanOrEqual(1);
    const firstPrompt = wakePrompt(firstWakes[0]);
    expect(firstPrompt).toContain(notifyQueueId);
    expect(firstPrompt).toContain("explore");
    expect(firstPrompt).toContain("reportPath:");
    expect(firstPrompt).toMatch(/docs[\\/]research[\\/]/);
    expect(firstPrompt).toContain("logPath:");
    const notifyJobId = readQueueEntries(root, project).find(
      (entry: any) => entry.id === notifyQueueId,
    )?.jobId as string;
    const reportFile = path.join(
      project,
      "docs",
      "research",
      `${notifyJobId}.md`,
    );
    expect(fs.existsSync(reportFile)).toBe(true);

    const entries = await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 2 && items.every((item) => item.status === "done"),
      15000,
    );
    const notifyEntry = entries.find((entry) => entry.id === notifyQueueId);
    expect(notifyEntry.immediateNotifiedAt).toBeTruthy();
    expect(notifyEntry.immediateNotifyStatus).toBe("success");
    expect(notifyEntry.notifyOnDone).toBe(true);

    // 队列排空后的批量唤醒不得重复已立即通知的任务。
    const allWakes = await waitWake(2);
    const prompts = allWakes.map(wakePrompt);
    expect(prompts.filter((text) => text.includes(notifyQueueId))).toHaveLength(
      1,
    );
    expect(prompts.some((text) => text.includes(coder.json.id))).toBe(true);
  });

  it("keeps notify-on-done=false tasks waiting for the drained batch wake", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "notify-done-default-wake.log");
    env.MOCK_PI_SLEEP_MS = "0";
    env.MOCK_PI_SLOW_MS = "1500";
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-notify-default",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };
    const coder = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_SLOW TASK_OK coder-blocker"],
      env,
      wakeEnv,
    );
    expect(coder.json.ok).toBe(true);
    const plain = enqueue(
      root,
      project,
      ["--role", "explore", "--prompt", "TASK_REPORT explore-plain"],
      env,
      wakeEnv,
    );
    expect(plain.json.ok).toBe(true);
    expect(plain.json.entry.notifyOnDone).toBe(false);

    const waitEntryStatus = async (id: string, status: string) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const entry = readQueueEntries(root, project).find(
          (item: any) => item.id === id,
        );
        if (entry?.status === status) return entry;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error(`Timed out waiting for queue entry ${id} ${status}`);
    };
    await waitEntryStatus(plain.json.id, "done");
    // explore 已先完成，但 coder 还在跑，不应唤醒（未标记 notify-on-done）。
    expect(readJob(root, coder.json.jobId).status).toBe("running");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(fs.existsSync(wakeLog)).toBe(false);

    await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 2 && items.every((item) => item.status === "done"),
      15000,
    );
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakes = readWakeLog(wakeLog);
    expect(wakes).toHaveLength(1);
    const prompt = wakePrompt(wakes[0]);
    expect(prompt).toContain(plain.json.id);
    expect(prompt).toContain(coder.json.id);
  });

  it("preserves notify-on-done on busy send enqueue and on queue retry", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLEEP_MS = "900";
    const busy = enqueue(
      root,
      project,
      ["--role", "coder", "--prompt", "TASK_OK busy-holder"],
      env,
      {},
    );
    expect(busy.json.ok).toBe(true);
    const queued = send(
      root,
      project,
      [
        "--role",
        "builder",
        "--notify-on-done",
        "--prompt",
        "TASK_OK busy-queued-notify",
      ],
      env,
      {},
    );
    expect(queued.json.enqueued).toBe(true);
    expect(queued.json.entry.notifyOnDone).toBe(true);

    // 旧条目缺少 notifyOnDone 字段时按 false 兼容，不触发立即通知。
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    await waitForQueue(root, project, (items) =>
      items.every((item) => item.status === "done"),
    );
    const entries = JSON.parse(fs.readFileSync(queueFile, "utf8"));
    const target = entries.find((entry: any) => entry.id === queued.json.id);
    delete target.notifyOnDone;
    target.status = "failed";
    target.error = "old failed";
    fs.writeFileSync(queueFile, JSON.stringify(entries), "utf8");
    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", queued.json.id],
      env,
    );
    expect(retried.result.status).toBe(0);
    expect(retried.json.entry.notifyOnDone ?? false).toBe(false);
  });

  it("retains notify-on-done across manual retry and notifies the retried attempt", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "notify-retry-wake.log");
    env.MOCK_PI_SLEEP_MS = "0";
    const onceFile = path.join(root, "fail-once-notify.txt");
    env.MOCK_PI_FAIL_ONCE_FILE = onceFile;
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-notify-retry",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };
    const enqueued = enqueue(
      root,
      project,
      [
        "--role",
        "coder",
        "--notify-on-done",
        "--prompt",
        "TASK_FAIL_ONCE notify-retry",
      ],
      env,
      wakeEnv,
    );
    expect(enqueued.json.entry.notifyOnDone).toBe(true);
    const failed = await waitForQueue(
      root,
      project,
      (items) =>
        items[0]?.status === "failed" && Boolean(items[0]?.immediateNotifiedAt),
    );
    expect(failed[0].immediateNotifiedAt).toBeTruthy();
    expect(failed[0].immediateNotifyStatus).toBe("success");

    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", enqueued.json.id],
      env,
      wakeEnv,
    );
    expect(retried.json.entry.notifyOnDone).toBe(true);
    const done = await waitForQueue(
      root,
      project,
      (items) =>
        items[0]?.status === "done" && Boolean(items[0]?.immediateNotifiedAt),
    );
    expect(done[0].immediateNotifiedAt).toBeTruthy();
    // 失败与成功各通知一次；队列排空后不再重复。
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readWakeLog(wakeLog)).toHaveLength(2);
  });

  it("notifies each of multiple notify-on-done tasks once without dropping notifications", async () => {
    const { root, project, mockWake, env } = makeWorkspace();
    const wakeLog = path.join(root, "notify-multi-wake.log");
    env.MOCK_PI_SLEEP_MS = "0";
    const wakeEnv = {
      CODEX_SESSION_ID: "codex-notify-multi",
      CODEX_CLI_PATH: mockWake,
      MOCK_WAKE_LOG: wakeLog,
    };
    const first = enqueue(
      root,
      project,
      [
        "--role",
        "explore",
        "--notify-on-done",
        "--prompt",
        "TASK_REPORT multi-one",
      ],
      env,
      wakeEnv,
    );
    const second = enqueue(
      root,
      project,
      [
        "--role",
        "explore",
        "--notify-on-done",
        "--prompt",
        "TASK_REPORT multi-two",
      ],
      env,
      wakeEnv,
    );
    expect(first.json.id).not.toBe(second.json.id);
    await waitForQueue(
      root,
      project,
      (items) =>
        items.length === 2 && items.every((item) => item.status === "done"),
      15000,
    );
    const deadline = Date.now() + 8000;
    const ids = [first.json.id, second.json.id];
    while (Date.now() < deadline) {
      if (!fs.existsSync(wakeLog)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        continue;
      }
      const prompts = readWakeLog(wakeLog).map(wakePrompt);
      if (ids.every((id) => prompts.some((text) => text.includes(id)))) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    const prompts = readWakeLog(wakeLog).map(wakePrompt);
    for (const id of ids) {
      expect(prompts.filter((text) => text.includes(id))).toHaveLength(1);
    }
  });

  const readPiCalls = (argsLog: string) =>
    fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line).args as string[]);
  const modelOf = (args: string[]) => args[args.indexOf("--model") + 1];
  const thinkingOf = (args: string[]) => args[args.indexOf("--thinking") + 1];

  it("does not call the fallback model while the primary succeeds", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-primary-ok.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
      fallbackAfterConsecutiveFailures: 5,
    });
    const sent = send(root, project, ["--prompt", "TASK_OK primary-fine"], env);
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    expect(job.fallbackUsed).toBeFalsy();
    const calls = readPiCalls(argsLog);
    expect(calls).toHaveLength(1);
    expect(modelOf(calls[0])).toBe("deepseek/deepseek-v4.1-flash");
  });

  it("retries the primary below the threshold and clears the failure count on success", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-retry-primary.log");
    const failFile = path.join(root, "primary-fail-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_MODEL_FILE = failFile;
    env.MOCK_PI_FAIL_MODEL_LIMIT = "2";
    env.MOCK_PI_FALLBACK_MODEL = "gpt-5.4";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
      fallbackAfterConsecutiveFailures: 5,
    });
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL_MODEL primary-recovers"],
      env,
    );
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    expect(job.fallbackUsed).toBe(false);
    expect(job.primaryFailureCount).toBe(2);
    const calls = readPiCalls(argsLog);
    expect(calls).toHaveLength(3);
    expect(calls.map(modelOf)).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
    ]);
  });

  it("switches to the fallback model only after the default five consecutive primary failures", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-switch.log");
    const failFile = path.join(root, "primary-fail-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_MODEL_FILE = failFile;
    env.MOCK_PI_FAIL_MODEL_LIMIT = "99";
    env.MOCK_PI_FALLBACK_MODEL = "gpt-5.4";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
    });
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL_MODEL primary-down"],
      env,
    );
    const { job } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
      20000,
    );
    expect(job.status).toBe("done");
    expect(job.fallbackUsed).toBe(true);
    expect(job.primaryFailureCount).toBe(5);
    // 旧配置无 fallbackThinking 时备用沿用主模型思考档位 high。
    expect(job.modelUsed).toEqual({
      provider: "openai",
      model: "gpt-5.4",
      thinking: "high",
    });
    expect(job.summary).toContain("降级备用模型 openai/gpt-5.4");
    expect(job.summary).toContain("思考档位 high");
    const calls = readPiCalls(argsLog);
    expect(calls.map(modelOf)).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "gpt-5.4",
    ]);
    expect(calls.map(thinkingOf)).toEqual([
      "high",
      "high",
      "high",
      "high",
      "high",
      "high",
    ]);
  });

  it("uses the fallback thinking level only after switching to the fallback model", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-thinking.log");
    const failFile = path.join(root, "primary-fail-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_MODEL_FILE = failFile;
    env.MOCK_PI_FAIL_MODEL_LIMIT = "99";
    env.MOCK_PI_FALLBACK_MODEL = "gpt-5.4";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      thinking: "high",
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
      fallbackThinking: "low",
      fallbackAfterConsecutiveFailures: 2,
    });
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL_MODEL separate-thinking"],
      env,
    );
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    expect(job.fallbackUsed).toBe(true);
    expect(job.modelUsed).toEqual({
      provider: "openai",
      model: "gpt-5.4",
      thinking: "low",
    });
    expect(job.summary).toContain("思考档位 low");
    const calls = readPiCalls(argsLog);
    expect(calls.map(modelOf)).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "gpt-5.4",
    ]);
    expect(calls.map(thinkingOf)).toEqual(["high", "high", "low"]);
    const logText = fs.readFileSync(job.logPath, "utf8");
    expect(logText).toContain(
      "switching to fallback openai/gpt-5.4 (thinking low)",
    );
  });

  it("honours a configured fallback threshold of two", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-threshold2.log");
    const failFile = path.join(root, "primary-fail-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_MODEL_FILE = failFile;
    env.MOCK_PI_FAIL_MODEL_LIMIT = "99";
    env.MOCK_PI_FALLBACK_MODEL = "gpt-5.4";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
      fallbackAfterConsecutiveFailures: 2,
    });
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL_MODEL threshold-two"],
      env,
    );
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
    const calls = readPiCalls(argsLog);
    expect(calls.map(modelOf)).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "gpt-5.4",
    ]);
  });

  it("fails clearly when both primary and fallback models keep failing", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "fallback-both-fail.log");
    const failFile = path.join(root, "primary-fail-count.txt");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_MODEL_FILE = failFile;
    env.MOCK_PI_FAIL_MODEL_LIMIT = "99";
    env.MOCK_PI_FALLBACK_MODEL = "gpt-5.4";
    env.MOCK_PI_FAIL_FALLBACK = "1";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root, {
      fallbackProvider: "openai",
      fallbackModel: "gpt-5.4",
      fallbackAfterConsecutiveFailures: 2,
    });
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL_MODEL both-down"],
      env,
    );
    const { job } = await waitForTerminal(
      root,
      project,
      sent.json.jobId,
      20000,
    );
    expect(job.status).toBe("failed");
    expect(job.fallbackUsed).toBe(true);
    expect(job.primaryFailureCount).toBe(2);
    expect(job.error).toContain("429");
    const calls = readPiCalls(argsLog);
    expect(calls.map(modelOf)).toEqual([
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash",
      "gpt-5.4",
      "gpt-5.4",
    ]);
  });

  it("keeps original single-attempt behavior when no fallback is configured", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "no-fallback-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    writeBridgeConfig(root);
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_FAIL no-fallback-configured"],
      env,
    );
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("failed");
    const calls = readPiCalls(argsLog);
    expect(calls).toHaveLength(1);
  });

  it("cleans up an obviously stale pid lock before dispatching", async () => {
    const { root, project, env } = makeWorkspace();
    const locksDir = path.join(root, "locks");
    fs.mkdirSync(locksDir, { recursive: true });
    fs.writeFileSync(
      path.join(locksDir, `${projectKey(project)}.lock`),
      JSON.stringify({
        jobId: "stale-job",
        pid: -1,
        project,
        acquiredAt: new Date().toISOString(),
      }),
      "utf8",
    );
    const sent = send(
      root,
      project,
      ["--prompt", "TASK_OK stale", "--no-wake"],
      env,
    );
    expect(sent.result.status).toBe(0);
    expect(sent.json.ok).toBe(true);
    const { job } = await waitForTerminal(root, project, sent.json.jobId);
    expect(job.status).toBe("done");
  });
});
