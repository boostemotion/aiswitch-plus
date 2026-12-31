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
const isGoalVerifierTask = task.includes('[aiswitch-collab Goal verifier phase]');
const isGoalReviewerTask = task.includes('[aiswitch-collab Goal reviewer phase');
const fallbackModelAttempt = Boolean(process.env.MOCK_PI_FALLBACK_MODEL) && (args[args.indexOf('--model') + 1] || '').includes(process.env.MOCK_PI_FALLBACK_MODEL);
if (isGoalVerifierTask && task.includes('MOCK_VERDICT_FALLBACK_PRIMARY_PASS') && !fallbackModelAttempt) {
  console.log('GOAL_VERDICT: PASS');
  console.error('MOCK_PI_FAILURE: primary attempt failed after pass decoy');
  process.exit(7);
}
const sleepMs = Number(process.env.MOCK_PI_SLEEP_MS || 0);
if (sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
const slowMs = Number(process.env.MOCK_PI_SLOW_MS || 0);
if (slowMs > 0 && task.includes('TASK_SLOW')) await new Promise((resolve) => setTimeout(resolve, slowMs));
const verifierSlowMs = Number(process.env.MOCK_VERIFIER_SLOW_MS || 0);
if (verifierSlowMs > 0 && isGoalVerifierTask && task.includes('MOCK_VERIFY_SLOW')) await new Promise((resolve) => setTimeout(resolve, verifierSlowMs));
const reviewerSlowMs = Number(process.env.MOCK_REVIEWER_SLOW_MS || 0);
if (reviewerSlowMs > 0 && isGoalReviewerTask && task.includes('MOCK_REVIEW_SLOW')) {
  let shouldSlow = true;
  const onceFile = process.env.MOCK_PI_REVIEWER_SLOW_ONCE_FILE;
  if (onceFile) {
    let n = 0;
    try { n = Number(fs.readFileSync(onceFile, 'utf8')) || 0; } catch {}
    shouldSlow = n < 1;
    try { fs.writeFileSync(onceFile, String(n + 1)); } catch {}
  }
  if (shouldSlow) await new Promise((resolve) => setTimeout(resolve, reviewerSlowMs));
}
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
const isGoalVerifier = isGoalVerifierTask;
const isGoalReviewer = isGoalReviewerTask;
let goalVerdict = '';
if (isGoalVerifier || isGoalReviewer) {
  const role = isGoalVerifier ? 'verifier' : 'reviewer';
  const upper = role.toUpperCase();
  let fail = task.includes('MOCK_VERDICT_ALWAYS_FAIL') || task.includes('MOCK_VERDICT_' + upper + '_FAIL_ALWAYS');
  const missing = task.includes('MOCK_VERDICT_' + upper + '_MISSING');
  const bump = (file, threshold) => {
    let n = 0;
    try { n = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {}
    try { fs.writeFileSync(file, String(n + 1)); } catch {}
    return n < threshold;
  };
  if (!fail && task.includes('MOCK_VERDICT_' + upper + '_FAIL_ONCE')) {
    const file = process.env['MOCK_PI_' + upper + '_FAIL_ONCE_FILE'];
    if (file) fail = bump(file, 1);
  }
  if (!fail && task.includes('MOCK_VERDICT_' + upper + '_FAIL_TWICE')) {
    const file = process.env['MOCK_PI_' + upper + '_FAIL_TWICE_FILE'];
    if (file) fail = bump(file, 2);
  }
  const forceMissingFallback = isGoalVerifierTask && task.includes('MOCK_VERDICT_FALLBACK_PRIMARY_PASS') && fallbackModelAttempt;
  if (!missing && !forceMissingFallback) {
    goalVerdict = fail ? 'GOAL_VERDICT: FAIL: MOCK_PI_' + upper + '_FAIL' : 'GOAL_VERDICT: PASS';
    if (process.env.MOCK_PI_VERDICT_RAW) goalVerdict = process.env.MOCK_PI_VERDICT_RAW;
  }
}
console.log('MOCK_PI_COMPLETED');
if (process.env.MOCK_PI_IMPL_SECRET && task.includes('[aiswitch-collab Goal task]') && !isGoalVerifier && !isGoalReviewer) {
  console.log(process.env.MOCK_PI_IMPL_SECRET);
}
if (!task.includes('TASK_REPORT')) {
  const echoed = task.trim().replace(/\\s+/g, ' ').replace(/GOAL_VERDICT\\s*:/gi, 'GOAL_VERDICT_EXAMPLE:');
  console.log('TASK_ECHO:' + echoed);
}
if (goalVerdict) console.log(goalVerdict);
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
    "MOCK_PI_VERIFIER_FAIL_ONCE_FILE",
    "MOCK_PI_VERIFIER_FAIL_TWICE_FILE",
    "MOCK_PI_REVIEWER_FAIL_ONCE_FILE",
    "MOCK_PI_REVIEWER_FAIL_TWICE_FILE",
    "MOCK_PI_IMPL_SECRET",
    "MOCK_PI_VERDICT_RAW",
    "MOCK_VERIFIER_SLOW_MS",
    "MOCK_REVIEWER_SLOW_MS",
    "MOCK_PI_REVIEWER_SLOW_ONCE_FILE",
    "AISWITCH_COLLAB_SHUTDOWN_DRY_RUN",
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
  // Never allow any test to invoke a real OS shutdown command.
  env.AISWITCH_COLLAB_SHUTDOWN_DRY_RUN = "1";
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

function goalStateFile(root: string, project: string) {
  return path.join(
    root,
    "projects",
    "goals",
    `${projectKey(project)}.json`,
  );
}

function readGoalStateFile(root: string, project: string) {
  return JSON.parse(fs.readFileSync(goalStateFile(root, project), "utf8"));
}

async function waitForGoal(
  root: string,
  project: string,
  goalId: string,
  predicate: (goal: any) => boolean,
  timeoutMs = 30000,
) {
  const started = Date.now();
  let last: any = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const state = readGoalStateFile(root, project);
      const goal = state.goals.find((item: any) => item.goalId === goalId);
      if (goal) {
        last = goal;
        if (predicate(goal)) return goal;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Timed out waiting for goal ${goalId}; last=${JSON.stringify(last)}`,
  );
}

function writeGoalSpec(root: string, name: string, spec: unknown) {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify(spec, null, 2), "utf8");
  return file;
}

function createGoal(
  root: string,
  project: string,
  env: NodeJS.ProcessEnv,
  spec: any,
) {
  const file = writeGoalSpec(root, `${spec.goalId}.json`, spec);
  return runBridge(
    root,
    ["goal", "create", "--project", project, "--file", file],
    env,
  );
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

function goalBriefPhase(brief: string) {
  const markers: Array<[string, string]> = [
    ["implementation", "[aiswitch-collab Goal task]"],
    ["verifier", "[aiswitch-collab Goal verifier phase]"],
    ["reviewer", "[aiswitch-collab Goal reviewer phase"],
    ["rework", "[aiswitch-collab Goal rework phase]"],
  ];
  let best: { phase: string; index: number } | null = null;
  for (const [phase, marker] of markers) {
    const index = brief.indexOf(marker);
    if (index >= 0 && (!best || index < best.index)) {
      best = { phase, index };
    }
  }
  return best?.phase || "";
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
      expect(versioned.json).toEqual({ bridgeVersion: "1.17.0" });
    }

    const emptyStatus = runBridge(root, ["status", "--project", project], env);
    expect(emptyStatus.result.status).toBe(0);
    expect(emptyStatus.json.bridgeVersion).toBe("1.17.0");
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
    expect(status.json.bridgeVersion).toBe("1.17.0");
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

  it("creates goal specs with optional deadlines, defaults, and no queue/project side effects", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const wakeLog = path.join(root, "goal-wake.log");
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-test-session";
    env.CODEX_CLI_PATH = mockWake;

    const help = runBridge(root, ["goal", "--help"], env);
    expect(help.result.status).toBe(0);
    expect(help.result.stdout).toContain("goal create --project");
    expect(help.result.stdout).toContain("goal list --project");
    expect(help.result.stdout).toContain("goal status --project");

    const specPath = path.join(root, "goal-alpha.json");
    fs.writeFileSync(
      specPath,
      JSON.stringify(
        {
          goalId: "goal-alpha",
          title: "Goal Alpha",
          objective: "Validate and persist a goal without dispatch",
          extraFutureField: { keep: true },
          tasks: [
            {
              taskId: "t1",
              title: "Implement",
              role: "coder-backend",
              tier: "T2",
              allowedPaths: ["src-tauri/**"],
              acceptance: "cargo test --lib",
              maxRetries: 1,
              optional: false,
              futureTaskField: "ignored",
            },
            {
              taskId: "t2",
              role: "verifier",
              tier: "T1",
              dependsOn: ["t1"],
              allowedPaths: ["tests/**"],
              forbiddenPaths: ["src/**"],
              acceptance: ["cargo test", "review diff"],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    const created = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", specPath],
      env,
    );
    expect(created.result.status).toBe(0);
    expect(created.json).toMatchObject({
      ok: true,
      created: true,
      existing: false,
      project,
      projectKey: projectKey(project),
      goalId: "goal-alpha",
      status: "active",
      deadline: null,
      deadlineMode: "all-terminal",
      taskCount: 2,
    });
    expect(created.json.specHash).toMatch(/^[a-f0-9]{64}$/);
    expect(created.json.tasks).toEqual([
      {
        taskId: "t1",
        title: "Implement",
        role: "coder-backend",
        tier: "T2",
        status: "pending",
        dependsOn: [],
      },
      {
        taskId: "t2",
        title: "t2",
        role: "verifier",
        tier: "T1",
        status: "pending",
        dependsOn: ["t1"],
      },
    ]);

    const state = readGoalStateFile(root, project);
    expect(state.version).toBe(1);
    expect(state.project).toBe(project);
    expect(state.goals).toHaveLength(1);
    const goal = state.goals[0];
    expect(goal).toMatchObject({
      goalId: "goal-alpha",
      specVersion: 1,
      title: "Goal Alpha",
      status: "active",
      deadline: null,
      specHash: created.json.specHash,
      stopPolicy: {
        pendingAtDeadline: "skip",
        waitForRunning: true,
        shutdown: false,
      },
      decisionPolicy: { onDecisionRequired: "skip-and-record" },
    });
    expect(goal.tasks[0]).toMatchObject({
      taskId: "t1",
      role: "coder-backend",
      tier: "T2",
      dependsOn: [],
      allowedPaths: ["src-tauri/**"],
      forbiddenPaths: [],
      acceptance: ["cargo test --lib"],
      maxRetries: 1,
      optional: false,
      status: "pending",
      queueId: "",
      jobId: "",
      attempts: 0,
      evidence: [],
      summary: "",
      error: "",
      decision: null,
      skipReason: "",
      blockedReason: "",
      startedAt: null,
      finishedAt: null,
    });
    expect(typeof goal.tasks[0].updatedAt).toBe("string");
    expect(goal.tasks[1].acceptance).toEqual(["cargo test", "review diff"]);

    // Goal commands only write projects/goals/<projectKey>.json.
    expect(fs.readdirSync(path.join(root, "projects"))).toEqual(["goals"]);
    expect(fs.readdirSync(path.join(root, "projects", "goals"))).toEqual([
      `${projectKey(project)}.json`,
    ]);
    expect(fs.readdirSync(path.join(root, "jobs"))).toEqual([]);
    expect(fs.readdirSync(path.join(root, "locks"))).toEqual([]);
    expect(
      fs.existsSync(
        path.join(root, "projects", `${projectKey(project)}.project.json`),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(root, "projects", `${projectKey(project)}.queue.json`),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(root, "projects", `${projectKey(project)}.mailbox.json`),
      ),
    ).toBe(false);
    expect(fs.existsSync(path.join(project, "AGENTS.md"))).toBe(false);
    expect(fs.existsSync(path.join(project, "CLAUDE.md"))).toBe(false);
    expect(fs.existsSync(wakeLog)).toBe(false);

    // Same goalId + same normalized spec is idempotent and leaves state bytes unchanged.
    const beforeRepeat = fs.readFileSync(goalStateFile(root, project), "utf8");
    const repeated = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", specPath],
      env,
    );
    expect(repeated.result.status).toBe(0);
    expect(repeated.json).toMatchObject({
      ok: true,
      created: false,
      existing: true,
      goalId: "goal-alpha",
      status: "active",
      deadline: null,
      taskCount: 2,
    });
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      beforeRepeat,
    );

    // Same goalId with a different spec must conflict without overwriting.
    const conflictPath = path.join(root, "goal-alpha-conflict.json");
    fs.writeFileSync(
      conflictPath,
      JSON.stringify({
        goalId: "goal-alpha",
        title: "Goal Alpha",
        objective: "Changed objective",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "cargo test --lib",
          },
        ],
      }),
      "utf8",
    );
    const conflict = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", conflictPath],
      env,
    );
    expect(conflict.result.status).toBe(2);
    expect(conflict.json.ok).toBe(false);
    expect(conflict.json.code).toBe("GOAL_CONFLICT");
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      beforeRepeat,
    );

    // Explicit null deadline, timezone deadline normalization, custom policies and
    // unknown extension fields are accepted.
    const nullPath = path.join(root, "goal-null.json");
    fs.writeFileSync(
      nullPath,
      JSON.stringify({
        goalId: "goal-null",
        title: "Null deadline",
        objective: "Explicit null deadline",
        deadline: null,
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }),
      "utf8",
    );
    const createdNull = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", nullPath],
      env,
    );
    expect(createdNull.result.status).toBe(0);
    expect(createdNull.json.deadline).toBeNull();

    const tzPath = path.join(root, "goal-tz.json");
    fs.writeFileSync(
      tzPath,
      JSON.stringify({
        goalId: "goal-tz",
        title: "Timezone deadline",
        objective: "Normalize deadline to UTC",
        deadline: "2026-12-31T07:00:00+08:00",
        stopPolicy: {
          pendingAtDeadline: "keep",
          waitForRunning: false,
          shutdown: true,
        },
        decisionPolicy: { onDecisionRequired: "skip-and-record" },
        tasks: [
          {
            taskId: "t1",
            role: "builder",
            tier: "T4",
            allowedPaths: ["dist/**"],
            acceptance: ["build passes"],
            maxRetries: 2,
            optional: true,
          },
        ],
      }),
      "utf8",
    );
    const createdTz = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", tzPath],
      env,
    );
    expect(createdTz.result.status).toBe(0);
    expect(createdTz.json.deadline).toBe("2026-12-30T23:00:00.000Z");
    expect(createdTz.json.deadlineMode).toBe("deadline");
    const tzState = readGoalStateFile(root, project);
    const tzGoal = tzState.goals.find((item: any) => item.goalId === "goal-tz");
    expect(tzGoal.deadline).toBe("2026-12-30T23:00:00.000Z");
    expect(tzGoal.stopPolicy).toEqual({
      pendingAtDeadline: "keep",
      waitForRunning: false,
      shutdown: true,
    });
    expect(tzGoal.tasks[0]).toMatchObject({
      maxRetries: 2,
      optional: true,
      acceptance: ["build passes"],
    });

    const listed = runBridge(root, ["goal", "list", "--project", project], env);
    expect(listed.result.status).toBe(0);
    expect(listed.json.ok).toBe(true);
    expect(listed.json.goalCount).toBe(3);
    expect(
      listed.json.goals.map((item: any) => item.goalId),
    ).toEqual(["goal-alpha", "goal-null", "goal-tz"]);
    const alphaSummary = listed.json.goals.find(
      (item: any) => item.goalId === "goal-alpha",
    );
    expect(alphaSummary).toMatchObject({
      goalId: "goal-alpha",
      title: "Goal Alpha",
      status: "active",
      deadline: null,
      deadlineMode: "all-terminal",
      taskCount: 2,
    });
    expect(alphaSummary.taskCounts).toMatchObject({
      pending: 2,
      running: 0,
      done: 0,
      failed: 0,
    });

    // Multiple goals require explicit goal id for status.
    const ambiguous = runBridge(
      root,
      ["goal", "status", "--project", project],
      env,
    );
    expect(ambiguous.result.status).toBe(2);
    expect(ambiguous.json.code).toBe("GOAL_ID_REQUIRED");

    const status = runBridge(
      root,
      ["goal", "status", "--project", project, "--goal-id", "goal-alpha"],
      env,
    );
    expect(status.result.status).toBe(0);
    expect(status.json).toMatchObject({
      ok: true,
      project,
      projectKey: projectKey(project),
      goalId: "goal-alpha",
      status: "active",
      deadline: null,
      deadlineMode: "all-terminal",
      taskCount: 2,
    });
    expect(status.json.goal.goalId).toBe("goal-alpha");
    expect(status.json.goal.tasks).toHaveLength(2);
    expect(status.json.tasks).toHaveLength(2);
    expect(status.json.taskCounts.pending).toBe(2);

    const missing = runBridge(
      root,
      ["goal", "status", "--project", project, "--goal-id", "missing"],
      env,
    );
    expect(missing.result.status).toBe(2);
    expect(missing.json.code).toBe("GOAL_NOT_FOUND");

    const invalidAction = runBridge(
      root,
      ["goal", "bogus", "--project", project],
      env,
    );
    expect(invalidAction.result.status).toBe(2);
    expect(invalidAction.json.code).toBe("INVALID_GOAL_ACTION");
  });

  it("validates goal specs, roles, dependencies, paths, deadlines and policies", () => {
    const { root, project, env } = makeWorkspace();
    const specFile = (name: string, spec: unknown) => {
      const file = path.join(root, name);
      fs.writeFileSync(
        file,
        typeof spec === "string" ? spec : JSON.stringify(spec, null, 2),
        "utf8",
      );
      return file;
    };
    const runSpec = (name: string, spec: unknown) =>
      runBridge(
        root,
        [
          "goal",
          "create",
          "--project",
          project,
          "--file",
          specFile(name, spec),
        ],
        env,
      );
    const baseSpec = () => ({
      goalId: "goal-valid",
      title: "Valid goal",
      objective: "Validate specs",
      tasks: [
        {
          taskId: "t1",
          role: "coder-backend",
          tier: "T2",
          allowedPaths: ["src-tauri/**"],
          acceptance: "cargo test",
        },
      ],
    });
    const expectFailure = (spec: unknown, code?: string) => {
      const result = runSpec(`bad-${Math.random().toString(16).slice(2)}.json`, spec);
      expect(result.result.status).toBe(2);
      expect(result.json?.ok).toBe(false);
      if (code) expect(result.json.code).toBe(code);
    };

    const missingFileArg = runBridge(
      root,
      ["goal", "create", "--project", project],
      env,
    );
    expect(missingFileArg.result.status).toBe(2);
    expect(missingFileArg.json.code).toBe("GOAL_FILE_REQUIRED");

    const missingFile = runBridge(
      root,
      [
        "goal",
        "create",
        "--project",
        project,
        "--file",
        path.join(root, "does-not-exist.json"),
      ],
      env,
    );
    expect(missingFile.result.status).toBe(2);
    expect(missingFile.json.code).toBe("GOAL_SPEC_READ_FAILED");

    expectFailure("{ broken", "INVALID_GOAL_SPEC");
    expectFailure([], "INVALID_GOAL_SPEC");
    expectFailure({ ...baseSpec(), goalId: "../bad" }, "INVALID_GOAL_ID");
    expectFailure({ ...baseSpec(), title: "  " }, "INVALID_GOAL_SPEC");
    expectFailure({ ...baseSpec(), objective: "" }, "INVALID_GOAL_SPEC");
    expectFailure({ ...baseSpec(), tasks: [] }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], role: "not-a-role" }],
    }, "UNKNOWN_ROLE");
    expectFailure({
      ...baseSpec(),
      tasks: [baseSpec().tasks[0], baseSpec().tasks[0]],
    }, "DUPLICATE_TASK_ID");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], dependsOn: ["missing"] }],
    }, "DEPENDENCY_NOT_FOUND");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], dependsOn: ["t1"] }],
    }, "DEPENDENCY_CYCLE");
    expectFailure({
      ...baseSpec(),
      tasks: [
        { ...baseSpec().tasks[0], taskId: "t1", dependsOn: ["t2"] },
        { ...baseSpec().tasks[0], taskId: "t2", dependsOn: ["t1"] },
      ],
    }, "DEPENDENCY_CYCLE");
    expectFailure({
      ...baseSpec(),
      tasks: [
        { ...baseSpec().tasks[0], taskId: "t1", dependsOn: ["t2"] },
        { ...baseSpec().tasks[0], taskId: "t2", dependsOn: ["t2"] },
      ],
    }, "DEPENDENCY_CYCLE");
    expectFailure({
      ...baseSpec(),
      tasks: [
        {
          ...baseSpec().tasks[0],
          taskId: "t1",
          dependsOn: ["t2", "t2"],
        },
        { ...baseSpec().tasks[0], taskId: "t2" },
      ],
    }, "INVALID_GOAL_SPEC");

    for (const acceptance of ["", "   ", [], ["ok", ""], ["ok", 3]]) {
      expectFailure({
        ...baseSpec(),
        tasks: [{ ...baseSpec().tasks[0], acceptance }],
      }, "INVALID_GOAL_SPEC");
    }
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], tier: "T5" }],
    }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], maxRetries: -1 }],
    }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], maxRetries: 1.5 }],
    }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      tasks: [{ ...baseSpec().tasks[0], optional: "yes" }],
    }, "INVALID_GOAL_SPEC");

    for (const allowedPaths of [
      [],
      ["/etc/passwd"],
      ["C:\\temp\\file"],
      ["\\\\server\\share\\file"],
      ["../outside"],
      ["a/../b"],
      [""],
      ["a\nb"],
    ]) {
      expectFailure({
        ...baseSpec(),
        tasks: [{ ...baseSpec().tasks[0], allowedPaths }],
      }, "INVALID_PATH_PATTERN");
    }
    for (const forbiddenPaths of [["/etc/passwd"], ["../x"], [""]]) {
      expectFailure({
        ...baseSpec(),
        tasks: [{ ...baseSpec().tasks[0], forbiddenPaths }],
      }, "INVALID_PATH_PATTERN");
    }

    for (const deadline of [
      "not-a-date",
      "2026-12-31T07:00:00",
      "2026-13-01T00:00:00Z",
      "2026-12-31T07:00:00+99:00",
    ]) {
      expectFailure({ ...baseSpec(), deadline }, "INVALID_DEADLINE");
    }
    expectFailure({
      ...baseSpec(),
      stopPolicy: { pendingAtDeadline: "bogus" },
    }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      stopPolicy: { waitForRunning: "yes" },
    }, "INVALID_GOAL_SPEC");
    expectFailure({
      ...baseSpec(),
      decisionPolicy: { onDecisionRequired: "ask" },
    }, "INVALID_GOAL_SPEC");

    // No invalid spec may create or overwrite goal state.
    expect(fs.existsSync(goalStateFile(root, project))).toBe(false);

    // Custom roles saved in roles.json are accepted; unknown roles are not.
    fs.writeFileSync(
      path.join(root, "roles.json"),
      JSON.stringify(
        {
          version: 2,
          roles: [
            {
              name: "goal-custom",
              description: "Custom goal role",
              prompt: "Do custom work",
              access: "read-only",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    const customRole = runSpec("goal-custom-role.json", {
      ...baseSpec(),
      goalId: "goal-custom-role",
      tasks: [{ ...baseSpec().tasks[0], role: "goal-custom" }],
    });
    expect(customRole.result.status).toBe(0);
    const customState = readGoalStateFile(root, project);
    expect(customState.goals[0].tasks[0].role).toBe("goal-custom");
  });

  it("reports empty lists and refuses corrupt or unsupported goal state without overwriting", () => {
    const empty = makeWorkspace();
    const emptyList = runBridge(
      empty.root,
      ["goal", "list", "--project", empty.project],
      empty.env,
    );
    expect(emptyList.result.status).toBe(0);
    expect(emptyList.json).toMatchObject({
      ok: true,
      project: empty.project,
      goalCount: 0,
      goals: [],
    });
    expect(fs.existsSync(goalStateFile(empty.root, empty.project))).toBe(false);

    const emptyStatus = runBridge(
      empty.root,
      ["goal", "status", "--project", empty.project],
      empty.env,
    );
    expect(emptyStatus.result.status).toBe(2);
    expect(emptyStatus.json.code).toBe("GOAL_NOT_FOUND");

    const { root, project, env } = makeWorkspace();
    const statePath = goalStateFile(root, project);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    const specPath = path.join(root, "goal-spec.json");
    fs.writeFileSync(
      specPath,
      JSON.stringify({
        goalId: "goal-corrupt",
        title: "Corrupt state",
        objective: "Do not overwrite corrupt state",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "cargo test",
          },
        ],
      }),
      "utf8",
    );

    const corrupt = "{ broken";
    fs.writeFileSync(statePath, corrupt, "utf8");
    for (const args of [
      ["goal", "create", "--project", project, "--file", specPath],
      ["goal", "list", "--project", project],
      ["goal", "status", "--project", project, "--goal-id", "goal-corrupt"],
    ]) {
      const result = runBridge(root, args, env);
      expect(result.result.status).toBe(2);
      expect(result.json.code).toBe("GOAL_STATE_CORRUPT");
      expect(fs.readFileSync(statePath, "utf8")).toBe(corrupt);
    }

    const unsupported = JSON.stringify(
      { version: 99, project, goals: [] },
      null,
      2,
    );
    fs.writeFileSync(statePath, unsupported, "utf8");
    const unsupportedResult = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", specPath],
      env,
    );
    expect(unsupportedResult.result.status).toBe(2);
    expect(unsupportedResult.json.code).toBe(
      "UNSUPPORTED_GOAL_STATE_VERSION",
    );
    expect(fs.readFileSync(statePath, "utf8")).toBe(unsupported);
  });


  it("goal start dispatches a DAG through the queue, sends one final wake, and keeps status/list read-only", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-dag-args.log");
    const wakeLog = path.join(root, "goal-dag-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLEEP_MS = "250";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    const created = createGoal(root, project, env, {
      goalId: "goal-dag",
      title: "Goal DAG",
      objective: "Run dependent and independent tasks automatically",
      tasks: [
        {
          taskId: "t1",
          role: "coder-backend",
          tier: "T1",
          allowedPaths: ["src-tauri/**"],
          acceptance: "cargo test",
        },
        {
          taskId: "t2",
          role: "verifier",
          tier: "T1",
          dependsOn: ["t1"],
          allowedPaths: ["tests/**"],
          acceptance: "verify",
        },
        {
          taskId: "t3",
          role: "explore",
          tier: "T0",
          allowedPaths: ["docs/**"],
          acceptance: "report",
        },
      ],
    });
    expect(created.result.status).toBe(0);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-dag"],
      env,
    );
    expect(start.result.status).toBe(0);
    expect(start.json).toMatchObject({
      ok: true,
      goalId: "goal-dag",
      status: "running",
      taskCount: 3,
    });

    const goal = await waitForGoal(
      root,
      project,
      "goal-dag",
      (item) => item.status === "completed",
    );
    expect(goal.tasks.map((task: any) => task.status)).toEqual([
      "done",
      "done",
      "done",
    ]);
    for (const task of goal.tasks) {
      expect(task.queueId).toBeTruthy();
      expect(task.jobId).toBeTruthy();
      expect(task.startedAt).toBeTruthy();
      expect(task.finishedAt).toBeTruthy();
      expect(task.updatedAt).toBeTruthy();
    }
    expect(goal.finalReport.status).toBe("completed");
    expect(goal.finishedAt).toBeTruthy();
    expect(goal.wakeStatus).toBe("success");
    expect(goal.wakeFinishedAt).toBeTruthy();

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const taskIdOfCall = (call: any) => {
      const task = String(call.args[call.args.length - 1] || "");
      const match = task.match(/Goal task: (t\d+)/);
      return match ? match[1] : "";
    };
    const dispatchedTaskIds = calls.map(taskIdOfCall);
    expect(dispatchedTaskIds).toHaveLength(3);
    expect([...dispatchedTaskIds].sort()).toEqual(["t1", "t2", "t3"]);
    expect(dispatchedTaskIds.indexOf("t1")).toBeLessThan(
      dispatchedTaskIds.indexOf("t2"),
    );

    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(1);
    expect(wakePrompt(wakeEntries[0])).toContain("Goal goal-dag");
    expect(wakePrompt(wakeEntries[0])).toContain("completed");
    expect(wakePrompt(wakeEntries[0])).toContain("done=3");

    // goal status/list remain pure read operations.
    const before = fs.readFileSync(goalStateFile(root, project), "utf8");
    const status = runBridge(
      root,
      ["goal", "status", "--project", project, "--goal-id", "goal-dag"],
      env,
    );
    expect(status.result.status).toBe(0);
    expect(status.json.goal.status).toBe("completed");
    expect(status.json.taskCounts.done).toBe(3);
    const list = runBridge(
      root,
      ["goal", "list", "--project", project],
      env,
    );
    expect(list.result.status).toBe(0);
    expect(list.json.goalCount).toBe(1);
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(before);
    expect(readWakeLog(wakeLog)).toHaveLength(1);

    const restart = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-dag"],
      env,
    );
    expect(restart.result.status).toBe(2);
    expect(restart.json.code).toBe("GOAL_ALREADY_FINISHED");
  });

  it("goal start maps failed tasks to blocked dependents and finishes completed_with_issues", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-fail-args.log");
    const wakeLog = path.join(root, "goal-fail-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-fail",
        title: "Goal failure",
        objective: "Failed dependency blocks dependents, independent task continues",
        tasks: [
          {
            taskId: "f1",
            title: "Fail",
            description: "TASK_FAIL",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "must fail",
          },
          {
            taskId: "f2",
            role: "verifier",
            tier: "T1",
            dependsOn: ["f1"],
            allowedPaths: ["tests/**"],
            acceptance: "blocked",
          },
          {
            taskId: "f3",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-fail"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-fail",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("f1").status).toBe("failed");
    expect(byId("f1").error).toContain("MOCK_PI_FAILURE");
    expect(byId("f2").status).toBe("blocked");
    expect(byId("f2").blockedReason).toContain("f1");
    expect(byId("f3").status).toBe("done");
    expect(goal.finalReport.status).toBe("completed_with_issues");
    expect(goal.finalReport.taskCounts.failed).toBe(1);
    expect(goal.finalReport.taskCounts.blocked).toBe(1);
    expect(goal.finalReport.taskCounts.done).toBe(1);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const briefs = calls.map((call: any) =>
      String(call.args[call.args.length - 1] || ""),
    );
    expect(briefs.some((brief: string) => brief.includes("Goal task: f1"))).toBe(
      true,
    );
    expect(briefs.some((brief: string) => brief.includes("Goal task: f2"))).toBe(
      false,
    );
    expect(briefs.some((brief: string) => brief.includes("Goal task: f3"))).toBe(
      true,
    );

    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(1);
    expect(wakePrompt(wakeEntries[0])).toContain("completed_with_issues");
    expect(wakePrompt(wakeEntries[0])).toContain("failed=1");
    expect(wakePrompt(wakeEntries[0])).toContain("blocked=1");
  });

  it("goal decision records needs_decision, blocks dependents, and lets independent tasks finish", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-decision-args.log");
    const wakeLog = path.join(root, "goal-decision-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLOW_MS = "1500";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-decision",
        title: "Goal decision",
        objective: "Record a decision without blocking independent work",
        tasks: [
          {
            taskId: "t0",
            title: "Slow task",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "slow done",
          },
          {
            taskId: "d1",
            role: "coder-backend",
            tier: "T1",
            dependsOn: ["t0"],
            allowedPaths: ["src-tauri/**"],
            acceptance: "needs decision",
          },
          {
            taskId: "d2",
            role: "verifier",
            tier: "T1",
            dependsOn: ["d1"],
            allowedPaths: ["tests/**"],
            acceptance: "blocked by decision",
          },
          {
            taskId: "i1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "independent report",
          },
        ],
      }).result.status,
    ).toBe(0);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-decision"],
      env,
    );
    expect(start.result.status).toBe(0);

    const decision = runBridge(
      root,
      [
        "goal",
        "decision",
        "--project",
        project,
        "--goal-id",
        "goal-decision",
        "--task-id",
        "d1",
        "--reason",
        "User must choose option A or B",
      ],
      env,
    );
    expect(decision.result.status).toBe(0);
    expect(decision.json).toMatchObject({
      ok: true,
      goalId: "goal-decision",
      taskId: "d1",
      status: "needs_decision",
      decision: {
        required: true,
        reason: "User must choose option A or B",
      },
      skipReason: "User must choose option A or B",
    });

    // A running task cannot be marked needs_decision.
    const invalidDecision = runBridge(
      root,
      [
        "goal",
        "decision",
        "--project",
        project,
        "--goal-id",
        "goal-decision",
        "--task-id",
        "t0",
        "--reason",
        "too late",
      ],
      env,
    );
    expect(invalidDecision.result.status).toBe(2);
    expect(invalidDecision.json.code).toBe("INVALID_GOAL_TASK_STATE");

    const goal = await waitForGoal(
      root,
      project,
      "goal-decision",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("t0").status).toBe("done");
    expect(byId("d1").status).toBe("needs_decision");
    expect(byId("d1").decision.reason).toBe("User must choose option A or B");
    expect(byId("d2").status).toBe("blocked");
    expect(byId("d2").blockedReason).toContain("d1");
    expect(byId("i1").status).toBe("done");
    expect(goal.finalReport.taskCounts.needs_decision).toBe(1);
    expect(goal.finalReport.taskCounts.blocked).toBe(1);

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const briefs = calls.map((call: any) =>
      String(call.args[call.args.length - 1] || ""),
    );
    expect(briefs.some((brief: string) => brief.includes("Goal task: d1"))).toBe(
      false,
    );
    expect(briefs.some((brief: string) => brief.includes("Goal task: d2"))).toBe(
      false,
    );
    expect(readWakeLog(wakeLog)).toHaveLength(1);
    expect(wakePrompt(readWakeLog(wakeLog)[0])).toContain("needs_decision=1");
  });

  it("goal deadline waits for the running task and skips pending and queued-pending tasks", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-deadline-args.log");
    const wakeLog = path.join(root, "goal-deadline-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLOW_MS = "1400";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-deadline",
        title: "Goal deadline",
        objective: "Do not dispatch after deadline and wait for running task",
        deadline: new Date(Date.now() + 400).toISOString(),
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: false,
        },
        tasks: [
          {
            taskId: "t1",
            title: "Running task",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "finish running",
          },
          {
            taskId: "t2",
            role: "verifier",
            tier: "T1",
            dependsOn: ["t1"],
            allowedPaths: ["tests/**"],
            acceptance: "skipped pending",
          },
          {
            taskId: "t3",
            role: "verifier",
            tier: "T1",
            allowedPaths: ["tests/**"],
            acceptance: "queued pending",
          },
        ],
      }).result.status,
    ).toBe(0);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-deadline"],
      env,
    );
    expect(start.result.status).toBe(0);
    expect(start.json.status).toBe("running");

    // While t1 is still running past the deadline, its queue entry stays running and t3 remains queued.
    await new Promise((resolve) => setTimeout(resolve, 550));
    const midGoal = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-deadline",
    );
    expect(midGoal.status).toBe("running");
    const midQueue = readQueueEntries(root, project);
    expect(midQueue.find((entry: any) => entry.goalTaskId === "t1").status).toBe(
      "running",
    );
    expect(midQueue.find((entry: any) => entry.goalTaskId === "t3").status).toBe(
      "pending",
    );
    expect(
      midGoal.tasks.find((task: any) => task.taskId === "t3").status,
    ).toBe("pending");

    const goal = await waitForGoal(
      root,
      project,
      "goal-deadline",
      (item) => item.status === "deadline_reached",
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("t1").status).toBe("done");
    expect(byId("t2").status).toBe("skipped");
    expect(byId("t2").skipReason).toBe("deadline");
    expect(byId("t3").status).toBe("skipped");
    expect(byId("t3").skipReason).toBe("deadline");
    const queueEntries = readQueueEntries(root, project);
    expect(
      queueEntries.find((entry: any) => entry.goalTaskId === "t1").status,
    ).toBe("done");
    expect(
      queueEntries.find((entry: any) => entry.goalTaskId === "t3").status,
    ).toBe("cancelled");
    expect(goal.deadlineReachedAt).toBeTruthy();
    expect(goal.finalReport.status).toBe("deadline_reached");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(String(calls[0].args[calls[0].args.length - 1])).toContain(
      "Goal task: t1",
    );
    expect(readWakeLog(wakeLog)).toHaveLength(1);
    expect(wakePrompt(readWakeLog(wakeLog)[0])).toContain("deadline_reached");
  });

  it("goal deadline supports cancel and keep policies for pending tasks", async () => {
    for (const policy of ["cancel", "keep"]) {
      const { root, project, env } = makeWorkspace();
      expect(
        createGoal(root, project, env, {
          goalId: `goal-${policy}`,
          title: `Goal ${policy}`,
          objective: `Deadline pending policy ${policy}`,
          deadline: new Date(Date.now() - 60000).toISOString(),
          stopPolicy: {
            pendingAtDeadline: policy,
            waitForRunning: true,
            shutdown: false,
          },
          tasks: [
            {
              taskId: "t1",
              role: "explore",
              tier: "T0",
              allowedPaths: ["docs/**"],
              acceptance: "report",
            },
          ],
        }).result.status,
      ).toBe(0);
      const start = runBridge(
        root,
        ["goal", "start", "--project", project, "--goal-id", `goal-${policy}`],
        env,
      );
      expect(start.result.status).toBe(0);
      const goal = await waitForGoal(
        root,
        project,
        `goal-${policy}`,
        (item) => item.status === "deadline_reached",
      );
      const task = goal.tasks[0];
      if (policy === "cancel") {
        expect(task.status).toBe("cancelled");
        expect(task.skipReason).toBe("deadline");
      } else {
        expect(task.status).toBe("pending");
        expect(task.blockedReason).toContain("deadline");
      }
      expect(goal.finalReport.status).toBe("deadline_reached");
    }
  });

  it("goal queue dispatch gate blocks expired goal entries until resume reconciles them", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "goal-gate-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-gate",
        title: "Goal gate",
        objective: "Block expired goal queue entry dispatch",
        deadline: new Date(Date.now() - 60000).toISOString(),
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: false,
        },
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);

    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-gate");
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    goal.tasks[0].status = "running";
    goal.tasks[0].queueId = "q-goal-gate";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueEntry = {
      id: "q-goal-gate",
      project,
      role: "explore",
      brief: "Goal task: t1 expired",
      briefFile: "",
      priority: 0,
      dependsOn: [],
      attempts: 0,
      blocked: false,
      blockedReason: "",
      accessMode: "read-only",
      status: "pending",
      jobId: "",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      cancelledAt: null,
      cancelRequested: false,
      summary: "",
      error: "",
      logPath: "",
      roleSource: "builtin",
      roleDefinition: {
        name: "explore",
        description: "Research",
        prompt: "Read only",
        access: "read-only",
      },
      rolePrompt: "Read only",
      roleDescription: "Research",
      notifyOnDone: false,
      noWake: true,
      mainAgent: "",
      mainSessionId: "",
      wakeStatus: "skipped",
      wakeAgent: "",
      wakeError: "",
      wakeFinishedAt: null,
      goalId: "goal-gate",
      goalTaskId: "t1",
    };
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(queueFile, `${JSON.stringify([queueEntry], null, 2)}\n`, "utf8");

    // A normal queue activity triggers dispatchQueue but must not dispatch the expired Goal entry.
    const enqueued = runBridge(
      root,
      [
        "enqueue",
        "--project",
        project,
        "--role",
        "explore",
        "--prompt",
        "TASK_OK non-goal task",
        "--no-wake",
      ],
      env,
    );
    expect(enqueued.result.status).toBe(0);
    const afterDispatch = readQueueEntries(root, project);
    expect(
      afterDispatch.find((entry: any) => entry.id === "q-goal-gate").status,
    ).toBe("pending");
    const briefs = fs.existsSync(argsLog)
      ? fs
          .readFileSync(argsLog, "utf8")
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => String(JSON.parse(line).args.at(-1) || ""))
      : [];
    expect(briefs.some((brief) => brief.includes("Goal task: t1"))).toBe(false);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-gate"],
      env,
    );
    expect(start.result.status).toBe(0);
    expect(start.json.status).toBe("deadline_reached");
    const finalGoal = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-gate",
    );
    expect(finalGoal.tasks[0].status).toBe("skipped");
    expect(
      readQueueEntries(root, project).find(
        (entry: any) => entry.id === "q-goal-gate",
      ).status,
    ).toBe("cancelled");
  });

  it("goal start resumes persisted state, reconciles missing queue entries, and does not duplicate dispatch", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-resume-args.log");
    const wakeLog = path.join(root, "goal-resume-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-resume",
        title: "Goal resume",
        objective: "Reconcile queue and job state after restart",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "done before restart",
          },
          {
            taskId: "t2",
            role: "verifier",
            tier: "T1",
            allowedPaths: ["tests/**"],
            acceptance: "missing queue entry",
          },
          {
            taskId: "t3",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "new ready task",
          },
          {
            taskId: "t4",
            role: "builder",
            tier: "T3",
            dependsOn: ["t2"],
            allowedPaths: ["dist/**"],
            acceptance: "blocked by missing task",
          },
        ],
      }).result.status,
    ).toBe(0);

    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-resume");
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    const task = (id: string) => goal.tasks.find((item: any) => item.taskId === id);
    task("t1").status = "running";
    task("t1").queueId = "q-done-1";
    task("t1").jobId = "job-done-1";
    task("t2").status = "running";
    task("t2").queueId = "q-missing-2";
    task("t2").jobId = "job-missing-2";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    const now = new Date().toISOString();
    fs.writeFileSync(
      queueFile,
      `${JSON.stringify(
        [
          {
            id: "q-done-1",
            project,
            role: "coder-backend",
            brief: "Goal task: t1 already completed",
            briefFile: "",
            priority: 0,
            dependsOn: [],
            attempts: 1,
            blocked: false,
            blockedReason: "",
            accessMode: "exclusive",
            status: "done",
            jobId: "job-done-1",
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            finishedAt: now,
            cancelledAt: null,
            cancelRequested: false,
            summary: "completed before restart",
            error: "",
            logPath: "",
            notifyOnDone: false,
            noWake: true,
            mainAgent: "",
            mainSessionId: "",
            wakeStatus: "skipped",
            wakeAgent: "",
            wakeError: "",
            wakeFinishedAt: null,
            goalId: "goal-resume",
            goalTaskId: "t1",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-resume"],
      env,
    );
    expect(start.result.status).toBe(0);
    expect(start.json.status).toBe("running");

    const finished = await waitForGoal(
      root,
      project,
      "goal-resume",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      finished.tasks.find((item: any) => item.taskId === id);
    expect(byId("t1").status).toBe("done");
    expect(byId("t1").summary).toBe("completed before restart");
    expect(byId("t2").status).toBe("failed");
    expect(byId("t2").error).toContain("disappeared");
    expect(byId("t3").status).toBe("done");
    expect(byId("t4").status).toBe("blocked");
    expect(byId("t4").blockedReason).toContain("t2");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const briefs = calls.map((call: any) =>
      String(call.args[call.args.length - 1] || ""),
    );
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toContain("Goal task: t3");
    expect(readWakeLog(wakeLog)).toHaveLength(1);
  });

  it("goal start is idempotent while running and rejects a second running Goal in the same project", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-idem-args.log");
    const wakeLog = path.join(root, "goal-idem-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLOW_MS = "700";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-idem-1",
        title: "Goal idem 1",
        objective: "Idempotent start",
        tasks: [
          {
            taskId: "t1",
            title: "Slow",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "slow",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      createGoal(root, project, env, {
        goalId: "goal-idem-2",
        title: "Goal idem 2",
        objective: "Second goal conflict",
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);

    const first = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-idem-1"],
      env,
    );
    expect(first.result.status).toBe(0);
    expect(first.json.status).toBe("running");

    const repeat = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-idem-1"],
      env,
    );
    expect(repeat.result.status).toBe(0);
    expect(repeat.json.status).toBe("running");

    const conflict = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-idem-2"],
      env,
    );
    expect(conflict.result.status).toBe(2);
    expect(conflict.json.code).toBe("GOAL_RUNNING_CONFLICT");

    await waitForGoal(
      root,
      project,
      "goal-idem-1",
      (item) => item.status === "completed",
    );
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(calls).toHaveLength(1);
    expect(String(calls[0].args[calls[0].args.length - 1])).toContain(
      "goal-idem-1",
    );

    const second = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-idem-2"],
      env,
    );
    expect(second.result.status).toBe(0);
    const secondGoal = await waitForGoal(
      root,
      project,
      "goal-idem-2",
      (item) => item.status === "completed",
    );
    expect(secondGoal.tasks[0].status).toBe("done");
  });


  it("goal start maps cancelled queue tasks to cancelled Goal tasks", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-cancel-args.log");
    const wakeLog = path.join(root, "goal-cancel-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-cancel",
        title: "Goal cancel",
        objective: "Map cancelled queue entry to cancelled goal task",
        tasks: [
          {
            taskId: "c1",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "cancelled",
          },
          {
            taskId: "i1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);

    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-cancel");
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    const c1 = goal.tasks.find((task: any) => task.taskId === "c1");
    c1.status = "running";
    c1.queueId = "q-cancel-1";
    c1.jobId = "job-cancel-1";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      `${JSON.stringify(
        [
          {
            id: "q-cancel-1",
            project,
            role: "coder-backend",
            brief: "Goal task: c1 cancelled before restart",
            briefFile: "",
            priority: 0,
            dependsOn: [],
            attempts: 1,
            blocked: false,
            blockedReason: "",
            accessMode: "exclusive",
            status: "cancelled",
            jobId: "job-cancel-1",
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            finishedAt: now,
            cancelledAt: now,
            cancelRequested: true,
            summary: "cancelled before restart",
            error: "cancelled before restart",
            logPath: "",
            notifyOnDone: false,
            noWake: true,
            mainAgent: "",
            mainSessionId: "",
            wakeStatus: "skipped",
            wakeAgent: "",
            wakeError: "",
            wakeFinishedAt: null,
            goalId: "goal-cancel",
            goalTaskId: "c1",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-cancel"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goalDone = await waitForGoal(
      root,
      project,
      "goal-cancel",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      goalDone.tasks.find((task: any) => task.taskId === id);
    expect(byId("c1").status).toBe("cancelled");
    expect(byId("c1").error).toContain("cancelled before restart");
    expect(byId("i1").status).toBe("done");
    expect(goalDone.finalReport.taskCounts.cancelled).toBe(1);
    expect(readWakeLog(wakeLog)).toHaveLength(1);
  });


  it("goal deadline keep parks queued-pending tasks without suppressing normal queue batch wakes", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "goal-keep-args.log");
    const wakeLog = path.join(root, "goal-keep-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_SLOW_MS = "1200";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;

    expect(
      createGoal(root, project, env, {
        goalId: "goal-keep-queue",
        title: "Goal keep queue",
        objective: "Keep pending queued task at deadline without blocking non-goal wake",
        deadline: new Date(Date.now() + 400).toISOString(),
        stopPolicy: {
          pendingAtDeadline: "keep",
          waitForRunning: true,
          shutdown: false,
        },
        tasks: [
          {
            taskId: "t1",
            title: "Slow running",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "finish",
          },
          {
            taskId: "t2",
            role: "verifier",
            tier: "T1",
            allowedPaths: ["tests/**"],
            acceptance: "queued pending",
          },
        ],
      }).result.status,
    ).toBe(0);

    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-keep-queue"],
      env,
    );
    expect(start.result.status).toBe(0);
    const initial = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-keep-queue",
    );
    expect(
      initial.tasks.find((task: any) => task.taskId === "t1").status,
    ).toBe("running");
    expect(
      initial.tasks.find((task: any) => task.taskId === "t2").status,
    ).toBe("pending");
    const initialQueue = readQueueEntries(root, project);
    expect(
      initialQueue.find((entry: any) => entry.goalTaskId === "t2").status,
    ).toBe("pending");

    const goal = await waitForGoal(
      root,
      project,
      "goal-keep-queue",
      (item) => item.status === "deadline_reached",
    );
    const t2 = goal.tasks.find((task: any) => task.taskId === "t2");
    expect(t2.status).toBe("pending");
    expect(t2.blockedReason).toContain("stopPolicy");
    const queueAfterGoal = readQueueEntries(root, project);
    const parkedEntry = queueAfterGoal.find(
      (entry: any) => entry.goalTaskId === "t2",
    );
    expect(parkedEntry.status).toBe("pending");
    expect(parkedEntry.blocked).toBe(true);
    expect(parkedEntry.blockedReason).toContain("stopPolicy");
    expect(parkedEntry.goalDeadlineKept).toBe(true);
    expect(readWakeLog(wakeLog)).toHaveLength(1);

    // A normal non-Goal queued task must still drain and trigger its own batch wake.
    const enqueued = runBridge(
      root,
      [
        "enqueue",
        "--project",
        project,
        "--role",
        "explore",
        "--prompt",
        "TASK_OK normal batch wake after goal keep",
      ],
      env,
    );
    expect(enqueued.result.status).toBe(0);
    const normalQueueId = enqueued.json.id;
    const started = Date.now();
    while (Date.now() - started < 15000) {
      if (fs.existsSync(wakeLog) && readWakeLog(wakeLog).length >= 2) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const wakeEntries = readWakeLog(wakeLog);
    expect(wakeEntries).toHaveLength(2);
    expect(wakePrompt(wakeEntries[1])).toContain("Queue batch completion event");
    expect(wakePrompt(wakeEntries[1])).toContain(normalQueueId);
    expect(wakePrompt(wakeEntries[1])).not.toContain("Goal task: t2");

    // Parked Goal entry is still never dispatched by normal queue activity.
    const finalQueue = readQueueEntries(root, project);
    expect(
      finalQueue.find((entry: any) => entry.goalTaskId === "t2").status,
    ).toBe("pending");
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(
      briefs.some((brief) => brief.includes("Goal task: t2")),
    ).toBe(false);
  });

  it("goal start and queue list dispatch an existing unexpired pending Goal queue entry after restart", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "goal-resume-pending-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;

    const makePendingGoal = (goalId: string, queueId: string) => {
      expect(
        createGoal(root, project, env, {
          goalId,
          title: `Goal ${goalId}`,
          objective: "Resume pending goal queue entry",
          deadline: new Date(Date.now() + 60000).toISOString(),
          tasks: [
            {
              taskId: "t1",
              role: "explore",
              tier: "T0",
              allowedPaths: ["docs/**"],
              acceptance: "report",
            },
          ],
        }).result.status,
      ).toBe(0);
      const state = readGoalStateFile(root, project);
      const goal = state.goals.find((item: any) => item.goalId === goalId);
      goal.status = "running";
      goal.startedAt = new Date().toISOString();
      goal.tasks[0].status = "pending";
      goal.tasks[0].queueId = queueId;
      fs.writeFileSync(
        goalStateFile(root, project),
        `${JSON.stringify(state, null, 2)}\n`,
        "utf8",
      );
      const queueFile = path.join(
        root,
        "projects",
        `${projectKey(project)}.queue.json`,
      );
      const now = new Date().toISOString();
      const existingQueue = fs.existsSync(queueFile)
        ? JSON.parse(fs.readFileSync(queueFile, "utf8"))
        : [];
      existingQueue.push({
        id: queueId,
        project,
        role: "explore",
        brief: `Goal task: t1 for ${goalId}`,
        briefFile: "",
        priority: 0,
        dependsOn: [],
        attempts: 0,
        blocked: false,
        blockedReason: "",
        accessMode: "read-only",
        status: "pending",
        jobId: "",
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        finishedAt: null,
        cancelledAt: null,
        cancelRequested: false,
        summary: "",
        error: "",
        logPath: "",
        roleSource: "builtin",
        roleDefinition: {
          name: "explore",
          description: "Research",
          prompt: "Read only",
          access: "read-only",
        },
        rolePrompt: "Read only",
        roleDescription: "Research",
        notifyOnDone: false,
        noWake: true,
        mainAgent: "",
        mainSessionId: "",
        wakeStatus: "skipped",
        wakeAgent: "",
        wakeError: "",
        wakeFinishedAt: null,
        goalId,
        goalTaskId: "t1",
      });
      fs.writeFileSync(
        queueFile,
        `${JSON.stringify(existingQueue, null, 2)}\n`,
        "utf8",
      );
    };

    makePendingGoal("goal-pending-1", "q-goal-pending-1");
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-pending-1"],
      env,
    );
    expect(start.result.status).toBe(0);
    const first = await waitForGoal(
      root,
      project,
      "goal-pending-1",
      (item) => item.status === "completed",
    );
    expect(first.tasks[0].status).toBe("done");

    makePendingGoal("goal-pending-2", "q-goal-pending-2");
    const listed = runBridge(
      root,
      ["queue", "list", "--project", project],
      env,
    );
    expect(listed.result.status).toBe(0);
    const second = await waitForGoal(
      root,
      project,
      "goal-pending-2",
      (item) => item.status === "completed",
    );
    expect(second.tasks[0].status).toBe("done");

    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(briefs.filter((brief) => brief.includes("goal-pending-1"))).toHaveLength(1);
    expect(briefs.filter((brief) => brief.includes("goal-pending-2"))).toHaveLength(1);
  });

  it("goal deadline final report uses latest terminal queue state", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-race",
        title: "Goal race",
        objective: "Deadline final snapshot sees completed queue entry",
        deadline: new Date(Date.now() - 60000).toISOString(),
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "done before deadline reconcile",
          },
        ],
      }).result.status,
    ).toBe(0);
    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-race");
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    goal.tasks[0].status = "running";
    goal.tasks[0].queueId = "q-race-done";
    goal.tasks[0].jobId = "job-race-done";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      `${JSON.stringify(
        [
          {
            id: "q-race-done",
            project,
            role: "coder-backend",
            brief: "Goal task: t1 finished right at deadline",
            briefFile: "",
            priority: 0,
            dependsOn: [],
            attempts: 1,
            blocked: false,
            blockedReason: "",
            accessMode: "exclusive",
            status: "done",
            jobId: "job-race-done",
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            finishedAt: now,
            cancelledAt: null,
            cancelRequested: false,
            summary: "finished right at deadline",
            error: "",
            logPath: "",
            notifyOnDone: false,
            noWake: true,
            mainAgent: "",
            mainSessionId: "",
            wakeStatus: "skipped",
            wakeAgent: "",
            wakeError: "",
            wakeFinishedAt: null,
            goalId: "goal-race",
            goalTaskId: "t1",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-race"],
      env,
    );
    expect(start.result.status).toBe(0);
    const finished = await waitForGoal(
      root,
      project,
      "goal-race",
      (item) => item.status === "deadline_reached",
    );
    expect(finished.tasks[0].status).toBe("done");
    expect(finished.tasks[0].summary).toBe("finished right at deadline");
    expect(finished.finalReport.tasks[0].status).toBe("done");
  });

  it("goal locks block stale takeover for live pids and goal create waits on the same lock", async () => {
    const { root, project, env } = makeWorkspace();
    const lockFile = path.join(
      root,
      "locks",
      "goals",
      `${projectKey(project)}.lock`,
    );
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        project,
        acquiredAt: "2000-01-01T00:00:00.000Z",
      }),
      "utf8",
    );
    const file = writeGoalSpec(root, "goal-lock.json", {
      goalId: "goal-lock",
      title: "Goal lock",
      objective: "Create must respect live goal lock",
      tasks: [
        {
          taskId: "t1",
          role: "explore",
          tier: "T0",
          allowedPaths: ["docs/**"],
          acceptance: "report",
        },
      ],
    });
    const blockedCreate = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", file],
      env,
    );
    expect(blockedCreate.result.status).toBe(2);
    expect(blockedCreate.json.code).toBe("GOAL_LOCK_BUSY");
    expect(fs.existsSync(goalStateFile(root, project))).toBe(false);

    // A dead-pid lock is stale and can be taken over.
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: -1,
        project,
        acquiredAt: "2000-01-01T00:00:00.000Z",
      }),
      "utf8",
    );
    const created = runBridge(
      root,
      ["goal", "create", "--project", project, "--file", file],
      env,
    );
    expect(created.result.status).toBe(0);
    expect(created.json.created).toBe(true);
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  it("goal advance requires a running Goal and queue retry rejects Goal entries", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-advance",
        title: "Goal advance",
        objective: "Advance active goal must fail",
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);
    const activeAdvance = runBridge(
      root,
      ["goal", "advance", "--project", project, "--goal-id", "goal-advance"],
      env,
    );
    expect(activeAdvance.result.status).toBe(2);
    expect(activeAdvance.json.code).toBe("GOAL_NOT_STARTED");
    const help = runBridge(root, ["goal", "--help"], env);
    expect(help.result.stdout).toContain("M3 routing:");
    expect(help.result.stdout).toContain("GOAL_VERDICT: PASS");
    expect(help.result.stdout).toContain("stored-only");

    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-advance");
    goal.status = "running";
    goal.tasks[0].status = "failed";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      `${JSON.stringify(
        [
          {
            id: "q-goal-failed",
            project,
            role: "explore",
            brief: "Goal task: t1 failed",
            briefFile: "",
            priority: 0,
            dependsOn: [],
            attempts: 1,
            blocked: false,
            blockedReason: "",
            accessMode: "read-only",
            status: "failed",
            jobId: "",
            createdAt: now,
            updatedAt: now,
            startedAt: now,
            finishedAt: now,
            cancelledAt: null,
            cancelRequested: false,
            summary: "failed",
            error: "failed",
            logPath: "",
            notifyOnDone: false,
            noWake: true,
            mainAgent: "",
            mainSessionId: "",
            wakeStatus: "skipped",
            wakeAgent: "",
            wakeError: "",
            wakeFinishedAt: null,
            goalId: "goal-advance",
            goalTaskId: "t1",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );
    const retried = runBridge(
      root,
      ["queue", "retry", "--project", project, "--id", "q-goal-failed"],
      env,
    );
    expect(retried.result.status).toBe(2);
    expect(retried.json.code).toBe("GOAL_RETRY_UNSUPPORTED");
    expect(readQueueEntries(root, project)[0].status).toBe("failed");
  });

  it("queue cancel of a pending Goal entry advances the Goal to terminal state", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-cancel-queue",
        title: "Goal cancel queue",
        objective: "Cancel pending Goal entry advances Goal",
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "report",
          },
        ],
      }).result.status,
    ).toBe(0);
    const state = readGoalStateFile(root, project);
    const goal = state.goals.find(
      (item: any) => item.goalId === "goal-cancel-queue",
    );
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    goal.tasks[0].status = "pending";
    goal.tasks[0].queueId = "q-cancel-goal-pending";
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(
      queueFile,
      `${JSON.stringify(
        [
          {
            id: "q-cancel-goal-pending",
            project,
            role: "explore",
            brief: "Goal task: t1 pending cancel",
            briefFile: "",
            priority: 0,
            dependsOn: [],
            attempts: 0,
            blocked: false,
            blockedReason: "",
            accessMode: "read-only",
            status: "pending",
            jobId: "",
            createdAt: now,
            updatedAt: now,
            startedAt: null,
            finishedAt: null,
            cancelledAt: null,
            cancelRequested: false,
            summary: "",
            error: "",
            logPath: "",
            notifyOnDone: false,
            noWake: true,
            mainAgent: "",
            mainSessionId: "",
            wakeStatus: "skipped",
            wakeAgent: "",
            wakeError: "",
            wakeFinishedAt: null,
            goalId: "goal-cancel-queue",
            goalTaskId: "t1",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );
    const cancelled = runBridge(
      root,
      [
        "queue",
        "cancel",
        "--project",
        project,
        "--id",
        "q-cancel-goal-pending",
      ],
      env,
    );
    expect(cancelled.result.status).toBe(0);
    const finished = await waitForGoal(
      root,
      project,
      "goal-cancel-queue",
      (item) => item.status === "completed_with_issues",
    );
    expect(finished.tasks[0].status).toBe("cancelled");
    expect(finished.wakeFinishedAt).toBeTruthy();
  });


  it("M3 T0/T1/T4 work tasks and explicit read-only roles skip auto verifier and reviewer stages", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-tier-basic-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-basic",
        title: "M3 tier basics",
        objective: "No automatic verifier/reviewer for T0/T1/T4 or explicit read-only roles",
        tasks: [
          {
            taskId: "t0",
            role: "coder-docs",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "docs check",
          },
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T1",
            dependsOn: ["t0"],
            allowedPaths: ["src-tauri/**"],
            acceptance: "targeted check",
          },
          {
            taskId: "t4",
            role: "builder",
            tier: "T4",
            allowedPaths: ["dist/**"],
            acceptance: "inspect only",
          },
          {
            taskId: "ex",
            role: "explore",
            tier: "T2",
            allowedPaths: ["docs/**"],
            acceptance: "research",
          },
          {
            taskId: "rv",
            role: "reviewer",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "review",
          },
          {
            taskId: "vf",
            role: "verifier",
            tier: "T3",
            allowedPaths: ["tests/**"],
            acceptance: "verify",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-basic"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-basic",
      (item) => item.status === "completed",
    );
    expect(goal.tasks.map((task: any) => task.status)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
      "done",
    ]);
    for (const task of goal.tasks) {
      expect(task.phase).toBe("done");
      expect(task.round).toBe(0);
      expect(task.verification).toBeNull();
      expect(task.review).toBeNull();
    }
    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(calls).toHaveLength(6);
    const entries = readQueueEntries(root, project);
    expect(entries).toHaveLength(6);
    expect(entries.every((entry: any) => entry.goalPhase === "implementation")).toBe(
      true,
    );
    expect(
      entries.some((entry: any) =>
        ["verifier", "reviewer", "rework"].includes(entry.goalPhase),
      ),
    ).toBe(false);
  }, 20000);

  it("M3 T2 runs verifier then isolated reviewer, gates dependents, and reports tier/round/verdicts", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "m3-t2-pass-args.log");
    const wakeLog = path.join(root, "m3-t2-pass-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_IMPL_SECRET = "IMPLEMENTATION_SECRET_SUMMARY";
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t2",
        title: "M3 T2 pass",
        objective: "Verify then blind-review before dependents",
        tasks: [
          {
            taskId: "t1",
            title: "Implement T2",
            description: "Implement T2 feature",
            role: "coder-backend",
            tier: "T2",
            maxRetries: 5,
            allowedPaths: ["src-tauri/**"],
            forbiddenPaths: ["docs/**"],
            acceptance: ["check A", "check B"],
          },
          {
            taskId: "t2",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "dependent follow-up",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t2"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t2",
      (item) => item.status === "completed",
    );
    const t1 = goal.tasks.find((task: any) => task.taskId === "t1");
    const t2 = goal.tasks.find((task: any) => task.taskId === "t2");
    expect(t1.status).toBe("done");
    expect(t1.phase).toBe("done");
    expect(t1.round).toBe(0);
    expect(t1.verification).toMatchObject({
      status: "passed",
      verdict: "PASS",
      round: 0,
    });
    expect(t1.review).toMatchObject({
      status: "passed",
      verdict: "PASS",
      round: 0,
      isolated: true,
    });
    expect(t1.lastVerdict).toBe("PASS");
    expect(t1.implementation.summary).toContain(
      "IMPLEMENTATION_SECRET_SUMMARY",
    );
    expect(t2.status).toBe("done");

    const entries = readQueueEntries(root, project).filter(
      (entry: any) => entry.goalTaskId === "t1",
    );
    expect(entries.map((entry: any) => entry.goalPhase)).toEqual([
      "implementation",
      "verifier",
      "reviewer",
    ]);
    const implEntry = entries.find((entry: any) => entry.goalPhase === "implementation");
    const verifierEntry = entries.find((entry: any) => entry.goalPhase === "verifier");
    const reviewerEntry = entries.find((entry: any) => entry.goalPhase === "reviewer");
    expect(implEntry.role).toBe("coder-backend");
    expect(implEntry.accessMode).toBe("exclusive");
    expect(verifierEntry.role).toBe("verifier");
    expect(verifierEntry.accessMode).toBe("exclusive");
    expect(reviewerEntry.role).toBe("reviewer");
    expect(reviewerEntry.accessMode).toBe("read-only");
    expect(reviewerEntry.isolated).toBe(true);
    const reviewerJob = readJob(root, reviewerEntry.jobId);
    expect(reviewerJob.isolated).toBe(true);
    expect(reviewerJob.role).toBe("reviewer");
    expect(reviewerJob.accessMode).toBe("read-only");

    const calls = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const briefs = calls.map((call: any) =>
      String(call.args[call.args.length - 1] || ""),
    );
    expect(briefs).toHaveLength(4);
    const implIndex = briefs.findIndex(
      (brief) =>
        brief.includes("[aiswitch-collab Goal task]") &&
        brief.includes("Goal task: t1"),
    );
    const verifierIndex = briefs.findIndex((brief) =>
      brief.includes("[aiswitch-collab Goal verifier phase]"),
    );
    const reviewerIndex = briefs.findIndex((brief) =>
      brief.includes("[aiswitch-collab Goal reviewer phase"),
    );
    const dependentIndex = briefs.findIndex((brief) =>
      brief.includes("Goal task: t2"),
    );
    expect(implIndex).toBeGreaterThanOrEqual(0);
    expect(verifierIndex).toBeGreaterThan(implIndex);
    expect(reviewerIndex).toBeGreaterThan(verifierIndex);
    expect(dependentIndex).toBeGreaterThan(reviewerIndex);
    expect(briefs[verifierIndex]).toContain("GOAL_VERDICT: PASS");
    expect(briefs[verifierIndex]).toContain("GOAL_VERDICT: FAIL");
    expect(briefs[verifierIndex]).not.toContain("IMPLEMENTATION_SECRET_SUMMARY");
    expect(briefs[reviewerIndex]).toContain("blind independent review");
    expect(briefs[reviewerIndex]).toContain("Blind review boundary");
    expect(briefs[reviewerIndex]).not.toContain("IMPLEMENTATION_SECRET_SUMMARY");

    expect(goal.finalReport.tasks.find((task: any) => task.taskId === "t1")).toMatchObject({
      tier: "T2",
      round: 0,
      maxReworkRounds: 1,
      lastVerdict: "PASS",
    });
    const reportTask = goal.finalReport.tasks.find(
      (task: any) => task.taskId === "t1",
    );
    expect(reportTask.verification.verdict).toBe("PASS");
    expect(reportTask.review.verdict).toBe("PASS");
    expect(readWakeLog(wakeLog)).toHaveLength(1);
    const prompt = wakePrompt(readWakeLog(wakeLog)[0]);
    expect(prompt).toContain("verify=PASS");
    expect(prompt).toContain("review=PASS");
    expect(prompt).toContain("round=0");
  }, 20000);

  it("M3 T2 verifier FAIL triggers one rework round and re-verification", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-t2-verifier-rework-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_VERIFIER_FAIL_ONCE_FILE = path.join(
      root,
      "verifier-fail-once.txt",
    );
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t2-vrework",
        title: "M3 T2 verifier rework",
        objective: "Verifier failure triggers rework then re-verification",
        tasks: [
          {
            taskId: "t1",
            title: "Verifier rework target",
            description: "MOCK_VERDICT_VERIFIER_FAIL_ONCE implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "acceptance after rework",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t2-vrework"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t2-vrework",
      (item) => item.status === "completed",
    );
    const t1 = goal.tasks[0];
    expect(t1.status).toBe("done");
    expect(t1.round).toBe(1);
    expect(t1.reworkHistory).toHaveLength(1);
    expect(t1.reworkHistory[0]).toMatchObject({
      round: 1,
      source: "verifier",
      verdict: "FAIL",
    });
    expect(t1.verificationHistory).toHaveLength(2);
    expect(t1.verificationHistory[0].verdict).toBe("FAIL");
    expect(t1.verificationHistory[1].verdict).toBe("PASS");
    expect(t1.review.verdict).toBe("PASS");
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(briefs).toHaveLength(5);
    const reworkBrief = briefs.find((brief) =>
      brief.includes("[aiswitch-collab Goal rework phase]"),
    );
    expect(reworkBrief).toBeTruthy();
    expect(reworkBrief).toContain("Goal task: t1");
    expect(reworkBrief).toContain("acceptance after rework");
    expect(reworkBrief).toContain("Verifier failed");
  }, 20000);

  it("M3 T2 reviewer FAIL triggers rework and re-review", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-t2-reviewer-rework-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_REVIEWER_FAIL_ONCE_FILE = path.join(
      root,
      "reviewer-fail-once.txt",
    );
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t2-rrework",
        title: "M3 T2 reviewer rework",
        objective: "Reviewer failure triggers rework then re-review",
        tasks: [
          {
            taskId: "t1",
            title: "Reviewer rework target",
            description: "MOCK_VERDICT_REVIEWER_FAIL_ONCE implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "review acceptance",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t2-rrework"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t2-rrework",
      (item) => item.status === "completed",
    );
    const t1 = goal.tasks[0];
    expect(t1.status).toBe("done");
    expect(t1.round).toBe(1);
    expect(t1.reworkHistory).toHaveLength(1);
    expect(t1.reworkHistory[0]).toMatchObject({
      round: 1,
      source: "reviewer",
      verdict: "FAIL",
    });
    expect(t1.reviewHistory).toHaveLength(2);
    expect(t1.reviewHistory[0].verdict).toBe("FAIL");
    expect(t1.reviewHistory[1].verdict).toBe("PASS");
    expect(t1.verificationHistory).toHaveLength(2);
    expect(t1.verificationHistory.every((item: any) => item.verdict === "PASS")).toBe(
      true,
    );
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(briefs).toHaveLength(6);
    const reworkBrief = briefs.find((brief) =>
      brief.includes("[aiswitch-collab Goal rework phase]"),
    );
    expect(reworkBrief).toBeTruthy();
    expect(reworkBrief).toContain("Reviewer failed");
  }, 20000);

  it("M3 T2 missing verdict exhausts one rework round and turns needs_decision while independent work finishes", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "m3-t2-missing-args.log");
    const wakeLog = path.join(root, "m3-t2-missing-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t2-missing",
        title: "M3 T2 missing verdict",
        objective: "Missing verdict fails verification and hits needs_decision",
        tasks: [
          {
            taskId: "t1",
            title: "Missing verdict target",
            description: "MOCK_VERDICT_VERIFIER_MISSING implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "must have verdict",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked",
          },
          {
            taskId: "ind",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "independent",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t2-missing"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t2-missing",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("t1").status).toBe("needs_decision");
    expect(byId("t1").phase).toBe("needs_decision");
    expect(byId("t1").round).toBe(1);
    expect(byId("t1").lastVerdict).toBe("MISSING");
    expect(byId("t1").verification.verdict).toBe("MISSING");
    expect(byId("t1").decision).toMatchObject({
      required: true,
      automatic: true,
      round: 1,
      maxRounds: 1,
      source: "verifier",
      verdict: "MISSING",
    });
    expect(byId("dep").status).toBe("blocked");
    expect(byId("dep").blockedReason).toContain("t1");
    expect(byId("ind").status).toBe("done");
    const allBriefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    const briefs = allBriefs.filter((brief) => brief.includes("Goal task: t1"));
    expect(briefs).toHaveLength(4);
    expect(
      allBriefs.some((brief) => brief.includes("Goal reviewer phase")),
    ).toBe(false);
    expect(allBriefs.some((brief) => brief.includes("Goal task: ind"))).toBe(
      true,
    );
    expect(goal.finalReport.status).toBe("completed_with_issues");
    expect(goal.finalReport.taskCounts.needs_decision).toBe(1);
    expect(goal.finalReport.taskCounts.blocked).toBe(1);
    expect(readWakeLog(wakeLog)).toHaveLength(1);
  }, 20000);

  it("M3 T3 runs verifier plus blind isolated reviewer without touching the fixed reviewer session", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-t3-isolation-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_IMPL_SECRET = "T3_IMPLEMENTATION_SECRET";
    const fixedSend = send(
      root,
      project,
      ["--role", "reviewer", "--prompt", "TASK_OK fixed reviewer baseline", "--no-wake"],
      env,
    );
    expect(fixedSend.result.status).toBe(0);
    expect(fixedSend.json.dispatched).toBe(true);
    await waitForTerminal(root, project, fixedSend.json.jobId);
    const fixedStatePath = stateFile(root, project, "reviewer");
    const fixedStateBefore = fs.readFileSync(fixedStatePath, "utf8");
    const fixedState = JSON.parse(fixedStateBefore);
    expect(fixedState.sessionId).toBeTruthy();

    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t3-blind",
        title: "M3 T3 blind review",
        objective: "T3 verifier then single blind final reviewer",
        tasks: [
          {
            taskId: "t1",
            title: "Core change",
            description: "Implement core change for T3 blind review",
            role: "coder-backend",
            tier: "T3",
            allowedPaths: ["src-tauri/**"],
            forbiddenPaths: ["docs/**"],
            acceptance: ["cargo check", "focused tests"],
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t3-blind"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t3-blind",
      (item) => item.status === "completed",
    );
    const t1 = goal.tasks[0];
    expect(t1.status).toBe("done");
    expect(t1.phase).toBe("done");
    expect(t1.verification.verdict).toBe("PASS");
    expect(t1.review).toMatchObject({
      verdict: "PASS",
      isolated: true,
    });
    expect(t1.implementation.summary).toContain("T3_IMPLEMENTATION_SECRET");

    const entries = readQueueEntries(root, project).filter(
      (entry: any) => entry.goalTaskId === "t1",
    );
    expect(entries.map((entry: any) => entry.goalPhase)).toEqual([
      "implementation",
      "verifier",
      "reviewer",
    ]);
    const reviewerEntry = entries.find((entry: any) => entry.goalPhase === "reviewer");
    expect(reviewerEntry.isolated).toBe(true);
    const reviewerJob = readJob(root, reviewerEntry.jobId);
    expect(reviewerJob.isolated).toBe(true);
    expect(reviewerJob.role).toBe("reviewer");
    expect(reviewerJob.sessionId).not.toBe(fixedState.sessionId);
    expect(reviewerJob.tools).not.toContain("edit");
    expect(reviewerJob.tools).not.toContain("write");
    expect(fs.readFileSync(fixedStatePath, "utf8")).toBe(fixedStateBefore);
    expect(readState(root, project, "reviewer").lastJobId).toBe(
      fixedState.lastJobId,
    );
    expect(readState(root, project, "reviewer").runs).toBe(fixedState.runs);

    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    const reviewerBrief = briefs.find((brief) =>
      brief.includes("[aiswitch-collab Goal reviewer phase"),
    );
    const verifierBrief = briefs.find((brief) =>
      brief.includes("[aiswitch-collab Goal verifier phase]"),
    );
    expect(reviewerBrief).toContain("T3 blind review");
    expect(reviewerBrief).toContain("Core change");
    expect(reviewerBrief).toContain("cargo check");
    expect(reviewerBrief).toContain("src-tauri/**");
    expect(reviewerBrief).toContain("docs/**");
    expect(reviewerBrief).not.toContain("T3_IMPLEMENTATION_SECRET");
    expect(reviewerBrief).not.toContain(fixedState.sessionId);
    expect(verifierBrief).not.toContain("T3_IMPLEMENTATION_SECRET");
    expect(
      briefs.filter((brief) => brief.includes("Goal reviewer phase")),
    ).toHaveLength(1);
  }, 25000);

  it("M3 T3 hard-caps rework at 2 rounds and turns needs_decision on the third verification failure", async () => {
    const { root, project, env, mockWake } = makeWorkspace();
    const argsLog = path.join(root, "m3-t3-cap-args.log");
    const wakeLog = path.join(root, "m3-t3-cap-wake.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_WAKE_LOG = wakeLog;
    env.CODEX_SESSION_ID = "goal-main-session";
    env.CODEX_CLI_PATH = mockWake;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t3-cap",
        title: "M3 T3 cap",
        objective: "T3 stops at 2 rework rounds with needs_decision",
        tasks: [
          {
            taskId: "t1",
            title: "T3 failing target",
            description: "MOCK_VERDICT_VERIFIER_FAIL_ALWAYS implementation",
            role: "coder-backend",
            tier: "T3",
            maxRetries: 5,
            allowedPaths: ["src-tauri/**"],
            acceptance: "must fail verification",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked by t1",
          },
          {
            taskId: "ind",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "independent continues",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t3-cap"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t3-cap",
      (item) => item.status === "completed_with_issues",
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("t1").status).toBe("needs_decision");
    expect(byId("t1").phase).toBe("needs_decision");
    expect(byId("t1").round).toBe(2);
    expect(byId("t1").reworkHistory).toHaveLength(2);
    expect(byId("t1").verificationHistory).toHaveLength(3);
    expect(
      byId("t1").verificationHistory.every(
        (item: any) => item.status === "failed" && item.verdict === "FAIL",
      ),
    ).toBe(true);
    expect(byId("t1").decision).toMatchObject({
      required: true,
      automatic: true,
      round: 2,
      maxRounds: 2,
      source: "verifier",
      verdict: "FAIL",
    });
    expect(byId("dep").status).toBe("blocked");
    expect(byId("ind").status).toBe("done");
    const allBriefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    const briefs = allBriefs.filter((brief) => brief.includes("Goal task: t1"));
    expect(briefs).toHaveLength(6);
    expect(allBriefs.some((brief) => brief.includes("Goal task: ind"))).toBe(
      true,
    );
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "verifier"),
    ).toHaveLength(3);
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "rework"),
    ).toHaveLength(2);
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "reviewer"),
    ).toHaveLength(0);
    expect(goal.finalReport.status).toBe("completed_with_issues");
    expect(goal.finalReport.taskCounts.needs_decision).toBe(1);
    expect(goal.finalReport.taskCounts.blocked).toBe(1);
    expect(goal.finalReport.taskCounts.done).toBe(1);
    const reportTask = goal.finalReport.tasks.find(
      (task: any) => task.taskId === "t1",
    );
    expect(reportTask).toMatchObject({
      tier: "T3",
      round: 2,
      maxReworkRounds: 2,
      lastVerdict: "FAIL",
    });
    expect(readWakeLog(wakeLog)).toHaveLength(1);
    expect(wakePrompt(readWakeLog(wakeLog)[0])).toContain("verify=FAIL");
  }, 30000);

  it("M3 maxRetries overrides tier caps; optional/waitForRunning/decisionPolicy stay stored-only and unauthorized shutdown is skipped", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-retries",
        title: "M3 maxRetries",
        objective: "T3 maxRetries=1 limits rework to one round",
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_VERDICT_VERIFIER_FAIL_ALWAYS implementation",
            role: "coder-backend",
            tier: "T3",
            maxRetries: 1,
            allowedPaths: ["src-tauri/**"],
            acceptance: "fail verification",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-retries"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-retries",
      (item) => item.status === "completed_with_issues",
    );
    expect(goal.tasks[0].status).toBe("needs_decision");
    expect(goal.tasks[0].round).toBe(1);
    expect(goal.tasks[0].reworkHistory).toHaveLength(1);
    expect(goal.tasks[0].verificationHistory).toHaveLength(2);
    expect(goal.tasks[0].decision.maxRounds).toBe(1);

    const second = makeWorkspace();
    expect(
      createGoal(second.root, second.project, second.env, {
        goalId: "goal-m3-stored-only",
        title: "M3 stored-only fields",
        objective: "T1 optional failure still blocks dependent; shutdown policy not executed",
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: false,
          shutdown: true,
        },
        tasks: [
          {
            taskId: "f1",
            description: "TASK_FAIL",
            role: "coder-backend",
            tier: "T1",
            maxRetries: 5,
            optional: true,
            allowedPaths: ["src-tauri/**"],
            acceptance: "fails",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["f1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked",
          },
        ],
      }).result.status,
    ).toBe(0);
    const secondStart = runBridge(
      second.root,
      ["goal", "start", "--project", second.project, "--goal-id", "goal-m3-stored-only"],
      second.env,
    );
    expect(secondStart.result.status).toBe(0);
    const storedGoal = await waitForGoal(
      second.root,
      second.project,
      "goal-m3-stored-only",
      (item) => item.status === "completed_with_issues",
    );
    const failed = storedGoal.tasks.find((task: any) => task.taskId === "f1");
    const dep = storedGoal.tasks.find((task: any) => task.taskId === "dep");
    expect(failed.status).toBe("failed");
    expect(failed.round).toBe(0);
    expect(failed.reworkHistory).toHaveLength(0);
    expect(dep.status).toBe("blocked");
    expect(storedGoal.stopPolicy).toMatchObject({
      waitForRunning: false,
      shutdown: true,
    });
    expect(storedGoal.decisionPolicy).toEqual({
      onDecisionRequired: "skip-and-record",
    });
    expect(storedGoal.shutdown).toMatchObject({
      enabled: true,
      authorized: false,
      status: "not_authorized",
      requestedAt: null,
      finishedAt: null,
    });
    expect(storedGoal.finalReport.shutdown.status).toBe("not_authorized");
    expect(storedGoal.finalReport.tasks.find((task: any) => task.taskId === "f1").maxReworkRounds).toBe(0);
  }, 30000);

  it("M3 deadline blocks new auto stages and waits for a running verifier before deadline_reached", async () => {
    const first = makeWorkspace();
    const firstArgs = path.join(first.root, "m3-deadline-impl-args.log");
    first.env.MOCK_PI_ARGS_LOG = firstArgs;
    first.env.MOCK_PI_SLOW_MS = "1200";
    expect(
      createGoal(first.root, first.project, first.env, {
        goalId: "goal-m3-deadline-impl",
        title: "M3 deadline impl",
        objective: "No verifier after deadline",
        deadline: new Date(Date.now() + 400).toISOString(),
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: false,
        },
        tasks: [
          {
            taskId: "t1",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "slow impl",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        first.root,
        ["goal", "start", "--project", first.project, "--goal-id", "goal-m3-deadline-impl"],
        first.env,
      ).result.status,
    ).toBe(0);
    const firstGoal = await waitForGoal(
      first.root,
      first.project,
      "goal-m3-deadline-impl",
      (item) => item.status === "deadline_reached",
    );
    expect(firstGoal.tasks[0].status).toBe("skipped");
    expect(firstGoal.tasks[0].phase).toBe("skipped");
    expect(firstGoal.tasks[0].skipReason).toBe("deadline");
    const firstBriefs = fs
      .readFileSync(firstArgs, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(firstBriefs).toHaveLength(1);
    expect(firstBriefs[0]).toContain("[aiswitch-collab Goal task]");

    const second = makeWorkspace();
    const secondArgs = path.join(second.root, "m3-deadline-verifier-args.log");
    second.env.MOCK_PI_ARGS_LOG = secondArgs;
    second.env.MOCK_VERIFIER_SLOW_MS = "1000";
    expect(
      createGoal(second.root, second.project, second.env, {
        goalId: "goal-m3-deadline-verifier",
        title: "M3 deadline verifier",
        objective: "Wait for running verifier then deadline_reached without reviewer",
        deadline: new Date(Date.now() + 500).toISOString(),
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: false,
        },
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_VERIFY_SLOW",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "slow verifier",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        second.root,
        ["goal", "start", "--project", second.project, "--goal-id", "goal-m3-deadline-verifier"],
        second.env,
      ).result.status,
    ).toBe(0);
    const secondGoal = await waitForGoal(
      second.root,
      second.project,
      "goal-m3-deadline-verifier",
      (item) => item.status === "deadline_reached",
    );
    expect(secondGoal.tasks[0].status).toBe("skipped");
    expect(secondGoal.tasks[0].phase).toBe("skipped");
    const secondBriefs = fs
      .readFileSync(secondArgs, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(secondBriefs).toHaveLength(2);
    expect(secondBriefs[0]).toContain("[aiswitch-collab Goal task]");
    expect(secondBriefs[1]).toContain("[aiswitch-collab Goal verifier phase]");
    expect(
      secondBriefs.some((brief) => brief.includes("Goal reviewer phase")),
    ).toBe(false);
  }, 30000);

  it("M3 restart reconciles an existing pending verifier phase without duplicating dispatch", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-resume-verifier-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-resume",
        title: "M3 resume verifier",
        objective: "Resume persisted verifying phase",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "resume verifier",
          },
        ],
      }).result.status,
    ).toBe(0);
    const state = readGoalStateFile(root, project);
    const goal = state.goals.find((item: any) => item.goalId === "goal-m3-resume");
    goal.status = "running";
    goal.startedAt = new Date().toISOString();
    const task = goal.tasks[0];
    task.status = "pending";
    task.phase = "verifying";
    task.round = 0;
    task.queueId = "q-verify-resume";
    task.jobId = "";
    task.implementation = {
      summary: "MOCK_PI_COMPLETED",
      logPath: "",
      queueId: "q-impl-done",
      jobId: "job-impl-done",
      round: 0,
      finishedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const queueEntry = {
      id: "q-verify-resume",
      project,
      role: "verifier",
      brief:
        "[aiswitch-collab Goal verifier phase]\nGoal task: t1 — resume verifier\nVerify and end with GOAL_VERDICT: PASS",
      briefFile: "",
      priority: 0,
      dependsOn: [],
      attempts: 0,
      blocked: false,
      blockedReason: "",
      accessMode: "exclusive",
      status: "pending",
      jobId: "",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      cancelledAt: null,
      cancelRequested: false,
      summary: "",
      error: "",
      logPath: "",
      roleSource: "builtin",
      roleDefinition: {
        name: "verifier",
        description: "Verify",
        prompt: "Verify changes and report evidence.",
        access: "exclusive",
      },
      rolePrompt: "Verify changes and report evidence.",
      roleDescription: "Verify",
      notifyOnDone: false,
      noWake: true,
      mainAgent: "",
      mainSessionId: "",
      wakeStatus: "skipped",
      wakeAgent: "",
      wakeError: "",
      wakeFinishedAt: null,
      goalId: "goal-m3-resume",
      goalTaskId: "t1",
      goalPhase: "verifier",
      goalRound: 0,
      isolated: false,
    };
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    fs.writeFileSync(queueFile, `${JSON.stringify([queueEntry], null, 2)}\n`, "utf8");
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-resume"],
      env,
    );
    expect(start.result.status).toBe(0);
    const finished = await waitForGoal(
      root,
      project,
      "goal-m3-resume",
      (item) => item.status === "completed",
    );
    expect(finished.tasks[0].status).toBe("done");
    expect(finished.tasks[0].verification.verdict).toBe("PASS");
    expect(finished.tasks[0].review.verdict).toBe("PASS");
    const entries = readQueueEntries(root, project).filter(
      (entry: any) => entry.goalTaskId === "t1",
    );
    expect(
      entries.filter((entry: any) => entry.goalPhase === "verifier"),
    ).toHaveLength(1);
    expect(
      entries.filter((entry: any) => entry.goalPhase === "reviewer"),
    ).toHaveLength(1);
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(briefs).toHaveLength(2);
    expect(briefs[0]).toContain("Goal verifier phase");
    expect(briefs[1]).toContain("Goal reviewer phase");
  }, 20000);

  it("M3 T2 implementation failure auto-reworks within the limit", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-t2-impl-rework-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    env.MOCK_PI_FAIL_ONCE_FILE = path.join(root, "impl-fail-once.txt");
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t2-impl-rework",
        title: "M3 T2 implementation rework",
        objective: "Failed implementation auto-reworks once then verifies/reviews",
        tasks: [
          {
            taskId: "t1",
            title: "Failing implementation",
            description: "TASK_FAIL_ONCE implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "fix implementation",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-t2-impl-rework"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t2-impl-rework",
      (item) => item.status === "completed",
    );
    const t1 = goal.tasks[0];
    expect(t1.status).toBe("done");
    expect(t1.round).toBe(1);
    expect(t1.reworkHistory).toHaveLength(1);
    expect(t1.reworkHistory[0]).toMatchObject({
      round: 1,
      source: "implementation",
      verdict: "ERROR",
    });
    expect(t1.verification.verdict).toBe("PASS");
    expect(t1.review.verdict).toBe("PASS");
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(briefs.map((brief) => goalBriefPhase(brief))).toEqual([
      "implementation",
      "rework",
      "verifier",
      "reviewer",
    ]);
    const reworkBrief = briefs.find(
      (brief) => goalBriefPhase(brief) === "rework",
    );
    expect(reworkBrief).toContain("Goal task: t1");
    expect(reworkBrief).toContain("TASK_FAIL_ONCE");
  }, 20000);

  it("M3 verdict parser uses the last matching line case-insensitively and trims spaces", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_VERDICT_RAW =
      "GOAL_VERDICT: FAIL: earlier draft\n  goal_verdict : pass  ";
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-verdict-parse",
        title: "M3 verdict parsing",
        objective: "Last verdict line wins and is case-insensitive",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "verdict parser",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-verdict-parse"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-verdict-parse",
      (item) => item.status === "completed",
    );
    expect(goal.tasks[0].verification.verdict).toBe("PASS");
    expect(goal.tasks[0].review.verdict).toBe("PASS");
    expect(goal.tasks[0].status).toBe("done");
  }, 20000);

  it("M3 verdict parser only accepts strict final assistant output from the last attempt", async () => {
    const cases: Array<{
      name: string;
      finalOutputTail?: string;
      summary?: string;
      logText?: string;
      job?: Record<string, unknown>;
      expected: { verdict: string; reason?: string };
    }> = [
      {
        name: "final PASS with trailing blank lines",
        finalOutputTail: "Summary\nGOAL_VERDICT: PASS\n\n  \n",
        expected: { verdict: "PASS", reason: "" },
      },
      {
        name: "case and colon whitespace",
        finalOutputTail: "  goal_verdict : pass  ",
        expected: { verdict: "PASS", reason: "" },
      },
      {
        name: "reject PASS/FAIL template",
        finalOutputTail: "GOAL_VERDICT: PASS/FAIL",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject PASS or FAIL template",
        finalOutputTail: "GOAL_VERDICT: PASS or FAIL",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject PASS when text",
        finalOutputTail: "GOAL_VERDICT: PASS when checks pass",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject fenced example",
        finalOutputTail: "Summary\n```\nGOAL_VERDICT: PASS\n```",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject echoed brief template",
        finalOutputTail:
          "You must end your final summary with exactly one machine-readable verdict line as the final non-empty line:\n```\nGOAL_VERDICT: PASS\nor\nGOAL_VERDICT: FAIL: <concise reason>\n```\nUse PASS only when the acceptance checks pass with concrete evidence; otherwise use FAIL with the reason.",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject blockquote verdict",
        finalOutputTail: "> GOAL_VERDICT: PASS",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject verdict followed by extra text",
        finalOutputTail: "GOAL_VERDICT: PASS\nExtra explanation",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject prefixed verdict",
        finalOutputTail: "Result: GOAL_VERDICT: PASS",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject PASS trailing colon",
        finalOutputTail: "GOAL_VERDICT: PASS:",
        expected: { verdict: "MISSING" },
      },
      {
        name: "reject FAIL/FAIL",
        finalOutputTail: "GOAL_VERDICT: FAIL/FAIL",
        expected: { verdict: "MISSING" },
      },
      {
        name: "valid real verdict after fenced example",
        finalOutputTail: "```\nGOAL_VERDICT: FAIL\n```\nGOAL_VERDICT: PASS",
        expected: { verdict: "PASS", reason: "" },
      },
      {
        name: "FAIL with colon reason",
        finalOutputTail: "GOAL_VERDICT: FAIL: broken check",
        expected: { verdict: "FAIL", reason: "broken check" },
      },
      {
        name: "FAIL with hyphen reason",
        finalOutputTail: "GOAL_VERDICT: FAIL - broken check",
        expected: { verdict: "FAIL", reason: "broken check" },
      },
      {
        name: "FAIL with fullwidth colon reason",
        finalOutputTail: "GOAL_VERDICT: FAIL：中文原因",
        expected: { verdict: "FAIL", reason: "中文原因" },
      },
      {
        name: "FAIL with whitespace reason",
        finalOutputTail: "GOAL_VERDICT: FAIL broken check",
        expected: { verdict: "FAIL", reason: "broken check" },
      },
      {
        name: "FAIL without reason",
        finalOutputTail: "GOAL_VERDICT: FAIL",
        expected: { verdict: "FAIL", reason: "" },
      },
      {
        name: "full log decoy PASS ignored when final output has no verdict",
        logText: "GOAL_VERDICT: PASS\n",
        finalOutputTail: "No verdict here",
        expected: { verdict: "MISSING" },
      },
      {
        name: "full log decoy PASS ignored when final output is FAIL",
        logText: "GOAL_VERDICT: PASS\n",
        finalOutputTail: "GOAL_VERDICT: FAIL: real failure",
        expected: { verdict: "FAIL", reason: "real failure" },
      },
      {
        name: "job final output tail wins over summary and log",
        summary: "GOAL_VERDICT: FAIL: stale summary",
        logText: "GOAL_VERDICT: FAIL: stale log\n",
        job: { finalOutputTail: "GOAL_VERDICT: PASS" },
        expected: { verdict: "PASS", reason: "" },
      },
      {
        name: "job final output tail missing verdict does not fall back to summary",
        summary: "GOAL_VERDICT: PASS",
        job: { finalOutputTail: "No verdict here" },
        expected: { verdict: "MISSING" },
      },
      {
        name: "summary fallback when no final output tail or job exists",
        summary: "GOAL_VERDICT: PASS",
        expected: { verdict: "PASS", reason: "" },
      },
    ];
    for (const testCase of cases) {
      const { root, project, env } = makeWorkspace();
      const goalId = "goal-m3-verdict-case";
      expect(
        createGoal(root, project, env, {
          goalId,
          title: "M3 verdict case",
          objective: "Strict verdict parsing",
          deadline: new Date(Date.now() - 60000).toISOString(),
          stopPolicy: {
            pendingAtDeadline: "skip",
            waitForRunning: true,
            shutdown: false,
          },
          tasks: [
            {
              taskId: "t1",
              role: "coder-backend",
              tier: "T2",
              allowedPaths: ["src-tauri/**"],
              acceptance: "verdict",
            },
          ],
        }).result.status,
      ).toBe(0);
      const state = readGoalStateFile(root, project);
      const goal = state.goals.find((item: any) => item.goalId === goalId);
      goal.status = "running";
      goal.startedAt = new Date().toISOString();
      const task = goal.tasks[0];
      task.status = "pending";
      task.phase = "verifying";
      task.round = 0;
      task.queueId = "q-verdict-case";
      task.jobId = "";
      task.verification = null;
      fs.writeFileSync(
        goalStateFile(root, project),
        `${JSON.stringify(state, null, 2)}\n`,
        "utf8",
      );
      const now = new Date().toISOString();
      const entry: any = {
        id: "q-verdict-case",
        project,
        role: "verifier",
        brief: "verdict parser fixture",
        briefFile: "",
        priority: 0,
        dependsOn: [],
        attempts: 1,
        blocked: false,
        blockedReason: "",
        accessMode: "exclusive",
        status: "done",
        jobId: "",
        createdAt: now,
        updatedAt: now,
        startedAt: now,
        finishedAt: now,
        cancelledAt: null,
        cancelRequested: false,
        summary: "",
        error: "",
        logPath: "",
        roleSource: "builtin",
        roleDefinition: {
          name: "verifier",
          description: "Verify",
          prompt: "Verify",
          access: "exclusive",
        },
        rolePrompt: "Verify",
        roleDescription: "Verify",
        notifyOnDone: false,
        noWake: true,
        mainAgent: "",
        mainSessionId: "",
        wakeStatus: "skipped",
        wakeAgent: "",
        wakeError: "",
        wakeFinishedAt: null,
        goalId,
        goalTaskId: "t1",
        goalPhase: "verifier",
        goalRound: 0,
        isolated: false,
      };
      if (testCase.finalOutputTail !== undefined) {
        entry.finalOutputTail = testCase.finalOutputTail;
      }
      if (testCase.summary !== undefined) entry.summary = testCase.summary;
      if (testCase.logText !== undefined) {
        const logFile = path.join(root, "verdict-decoy.log");
        fs.writeFileSync(logFile, testCase.logText, "utf8");
        entry.logPath = logFile;
      }
      if (testCase.job) {
        const jobFile = path.join(root, "jobs", "job-verdict-case.json");
        fs.writeFileSync(
          jobFile,
          JSON.stringify(
            {
              id: "job-verdict-case",
              project,
              role: "verifier",
              status: "done",
              ...testCase.job,
            },
            null,
            2,
          ),
          "utf8",
        );
        entry.jobId = "job-verdict-case";
      }
      const queueFile = path.join(
        root,
        "projects",
        `${projectKey(project)}.queue.json`,
      );
      fs.writeFileSync(queueFile, `${JSON.stringify([entry], null, 2)}\n`, "utf8");
      const start = runBridge(
        root,
        ["goal", "start", "--project", project, "--goal-id", goalId],
        env,
      );
      expect(start.result.status, testCase.name).toBe(0);
      const finalGoal = readGoalStateFile(root, project).goals.find(
        (item: any) => item.goalId === goalId,
      );
      expect(finalGoal.status, testCase.name).toBe("deadline_reached");
      expect(finalGoal.tasks[0].status, testCase.name).toBe("skipped");
      expect(finalGoal.tasks[0].phase, testCase.name).toBe("skipped");
      const verification = finalGoal.tasks[0].verificationHistory?.[0];
      expect(verification, testCase.name).toBeTruthy();
      expect(verification.verdict, testCase.name).toBe(
        testCase.expected.verdict,
      );
      if (testCase.expected.reason !== undefined) {
        expect(verification.reason, testCase.name).toBe(
          testCase.expected.reason,
        );
      }
    }
  }, 60000);

  it("M3 running isolated reviewer can be cancelled with the isolated lock and advances the Goal", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_REVIEWER_SLOW_MS = "5000";
    env.MOCK_PI_REVIEWER_SLOW_ONCE_FILE = path.join(
      root,
      "reviewer-slow-once.txt",
    );
    const fixedSend = send(
      root,
      project,
      ["--role", "reviewer", "--prompt", "TASK_OK fixed reviewer baseline", "--no-wake"],
      env,
    );
    expect(fixedSend.result.status).toBe(0);
    await waitForTerminal(root, project, fixedSend.json.jobId);
    const fixedStatePath = stateFile(root, project, "reviewer");
    const fixedStateBefore = fs.readFileSync(fixedStatePath, "utf8");
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-cancel-isolated",
        title: "M3 cancel isolated reviewer",
        objective: "Cancel a running isolated reviewer and rework",
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_REVIEW_SLOW implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "review can be cancelled",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        root,
        [
          "goal",
          "start",
          "--project",
          project,
          "--goal-id",
          "goal-m3-cancel-isolated",
        ],
        env,
      ).result.status,
    ).toBe(0);
    const entries = await waitForQueue(
      root,
      project,
      (items) =>
        items.some(
          (entry) =>
            entry.goalTaskId === "t1" &&
            entry.goalPhase === "reviewer" &&
            entry.status === "running" &&
            entry.jobId,
        ),
      20000,
    );
    const reviewerEntry = entries.find(
      (entry) =>
        entry.goalTaskId === "t1" &&
        entry.goalPhase === "reviewer" &&
        entry.status === "running" &&
        entry.jobId,
    );
    const reviewerJob = readJob(root, reviewerEntry.jobId);
    expect(reviewerJob.isolated).toBe(true);
    const isolatedLock = path.join(
      root,
      "locks",
      `${projectKey(project)}.reviewer__isolated__${reviewerEntry.jobId}.lock`,
    );
    const started = Date.now();
    while (
      (!fs.existsSync(isolatedLock) || !fs.existsSync(env.MOCK_PI_REVIEWER_SLOW_ONCE_FILE!)) &&
      Date.now() - started < 10000
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(fs.existsSync(isolatedLock)).toBe(true);
    const cancelled = runBridge(
      root,
      [
        "queue",
        "cancel",
        "--project",
        project,
        "--id",
        reviewerEntry.id,
      ],
      env,
    );
    expect(cancelled.result.status).toBe(0);
    expect(cancelled.json.killed).toBe(true);
    expect(cancelled.json.cancelled).toBe(true);
    expect(fs.existsSync(isolatedLock)).toBe(false);
    expect(fs.readFileSync(fixedStatePath, "utf8")).toBe(fixedStateBefore);
    const finalGoal = await waitForGoal(
      root,
      project,
      "goal-m3-cancel-isolated",
      (item) => item.status === "completed",
      30000,
    );
    expect(finalGoal.tasks[0].status).toBe("done");
    expect(finalGoal.tasks[0].round).toBe(1);
    expect(finalGoal.tasks[0].reworkHistory).toHaveLength(1);
    expect(finalGoal.tasks[0].reworkHistory[0]).toMatchObject({
      round: 1,
      source: "reviewer",
      verdict: "ERROR",
    });
    const reviewerEntries = readQueueEntries(root, project).filter(
      (entry: any) =>
        entry.goalTaskId === "t1" && entry.goalPhase === "reviewer",
    );
    expect(reviewerEntries).toHaveLength(2);
    const sessionIds = reviewerEntries.map((entry: any) => {
      const job = readJob(root, entry.jobId);
      expect(job.isolated).toBe(true);
      return job.sessionId;
    });
    expect(new Set(sessionIds).size).toBe(2);
    expect(sessionIds).not.toContain(JSON.parse(fixedStateBefore).sessionId);
    expect(fs.readFileSync(fixedStatePath, "utf8")).toBe(fixedStateBefore);
  }, 40000);

  it("M3 T3 reviewer failure exhausts two rework rounds and turns needs_decision", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "m3-t3-reviewer-cap-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-t3-reviewer-cap",
        title: "M3 T3 reviewer cap",
        objective: "Reviewer failures hit needs_decision after 2 rework rounds",
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_VERDICT_REVIEWER_FAIL_ALWAYS implementation",
            role: "coder-backend",
            tier: "T3",
            allowedPaths: ["src-tauri/**"],
            acceptance: "reviewer always fails",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked",
          },
          {
            taskId: "ind",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "independent",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m3-t3-reviewer-cap",
      ],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-t3-reviewer-cap",
      (item) => item.status === "completed_with_issues",
      30000,
    );
    const byId = (id: string) =>
      goal.tasks.find((task: any) => task.taskId === id);
    expect(byId("t1").status).toBe("needs_decision");
    expect(byId("t1").phase).toBe("needs_decision");
    expect(byId("t1").round).toBe(2);
    expect(byId("t1").reworkHistory).toHaveLength(2);
    expect(byId("t1").reworkHistory.every((item: any) => item.source === "reviewer")).toBe(
      true,
    );
    expect(byId("t1").verificationHistory).toHaveLength(3);
    expect(
      byId("t1").verificationHistory.every((item: any) => item.verdict === "PASS"),
    ).toBe(true);
    expect(byId("t1").reviewHistory).toHaveLength(3);
    expect(
      byId("t1").reviewHistory.every((item: any) => item.verdict === "FAIL"),
    ).toBe(true);
    expect(byId("t1").decision).toMatchObject({
      required: true,
      automatic: true,
      round: 2,
      maxRounds: 2,
      source: "reviewer",
      verdict: "FAIL",
    });
    expect(byId("dep").status).toBe("blocked");
    expect(byId("ind").status).toBe("done");
    const briefs = fs
      .readFileSync(argsLog, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "verifier"),
    ).toHaveLength(3);
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "reviewer"),
    ).toHaveLength(3);
    expect(
      briefs.filter((brief) => goalBriefPhase(brief) === "rework"),
    ).toHaveLength(2);
  }, 40000);

  it("M3 auto stages honor deadline cancel and keep policies without dispatching", async () => {
    for (const policy of ["cancel", "keep"]) {
      const { root, project, env } = makeWorkspace();
      const argsLog = path.join(root, `m3-auto-deadline-${policy}.log`);
      env.MOCK_PI_ARGS_LOG = argsLog;
      expect(
        createGoal(root, project, env, {
          goalId: `goal-m3-auto-${policy}`,
          title: `M3 auto deadline ${policy}`,
          objective: "Auto task pending at deadline",
          deadline: new Date(Date.now() - 60000).toISOString(),
          stopPolicy: {
            pendingAtDeadline: policy,
            waitForRunning: true,
            shutdown: false,
          },
          tasks: [
            {
              taskId: "t1",
              role: "coder-backend",
              tier: "T2",
              allowedPaths: ["src-tauri/**"],
              acceptance: "not dispatched after deadline",
            },
          ],
        }).result.status,
      ).toBe(0);
      const start = runBridge(
        root,
        ["goal", "start", "--project", project, "--goal-id", `goal-m3-auto-${policy}`],
        env,
      );
      expect(start.result.status).toBe(0);
      const goal = await waitForGoal(
        root,
        project,
        `goal-m3-auto-${policy}`,
        (item) => item.status === "deadline_reached",
      );
      if (policy === "cancel") {
        expect(goal.tasks[0].status).toBe("cancelled");
        expect(goal.tasks[0].phase).toBe("cancelled");
        expect(goal.tasks[0].skipReason).toBe("deadline");
      } else {
        expect(goal.tasks[0].status).toBe("pending");
        expect(goal.tasks[0].blockedReason).toContain("stopPolicy");
      }
      expect(readQueueEntries(root, project)).toEqual([]);
      expect(fs.existsSync(argsLog)).toBe(false);
    }
  }, 20000);

  it("M3 goal decision handles pending auto stages and rejects running auto stages", async () => {
    const pendingWs = makeWorkspace();
    expect(
      createGoal(pendingWs.root, pendingWs.project, pendingWs.env, {
        goalId: "goal-m3-decision-auto",
        title: "M3 decision auto stage",
        objective: "Decision on pending verifier stage",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "pending verifier",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked",
          },
        ],
      }).result.status,
    ).toBe(0);
    const pendingState = readGoalStateFile(pendingWs.root, pendingWs.project);
    const pendingGoal = pendingState.goals.find(
      (item: any) => item.goalId === "goal-m3-decision-auto",
    );
    pendingGoal.status = "running";
    pendingGoal.startedAt = new Date().toISOString();
    const pendingTask = pendingGoal.tasks[0];
    pendingTask.status = "pending";
    pendingTask.phase = "verifying";
    pendingTask.queueId = "q-verify-decision";
    fs.writeFileSync(
      goalStateFile(pendingWs.root, pendingWs.project),
      `${JSON.stringify(pendingState, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const pendingEntry = {
      id: "q-verify-decision",
      project: pendingWs.project,
      role: "verifier",
      brief: "pending verifier stage",
      briefFile: "",
      priority: 0,
      dependsOn: [],
      attempts: 0,
      blocked: false,
      blockedReason: "",
      accessMode: "exclusive",
      status: "pending",
      jobId: "",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      cancelledAt: null,
      cancelRequested: false,
      summary: "",
      error: "",
      logPath: "",
      roleSource: "builtin",
      roleDefinition: {
        name: "verifier",
        description: "Verify",
        prompt: "Verify",
        access: "exclusive",
      },
      rolePrompt: "Verify",
      roleDescription: "Verify",
      notifyOnDone: false,
      noWake: true,
      mainAgent: "",
      mainSessionId: "",
      wakeStatus: "skipped",
      wakeAgent: "",
      wakeError: "",
      wakeFinishedAt: null,
      goalId: "goal-m3-decision-auto",
      goalTaskId: "t1",
      goalPhase: "verifier",
      goalRound: 0,
      isolated: false,
    };
    fs.writeFileSync(
      path.join(pendingWs.root, "projects", `${projectKey(pendingWs.project)}.queue.json`),
      `${JSON.stringify([pendingEntry], null, 2)}\n`,
      "utf8",
    );
    const decided = runBridge(
      pendingWs.root,
      [
        "goal",
        "decision",
        "--project",
        pendingWs.project,
        "--goal-id",
        "goal-m3-decision-auto",
        "--task-id",
        "t1",
        "--reason",
        "Choose approach",
      ],
      pendingWs.env,
    );
    expect(decided.result.status).toBe(0);
    expect(decided.json.status).toBe("needs_decision");
    const pendingAfter = readGoalStateFile(pendingWs.root, pendingWs.project).goals.find(
      (item: any) => item.goalId === "goal-m3-decision-auto",
    );
    expect(pendingAfter.status).toBe("completed_with_issues");
    expect(pendingAfter.tasks[0].phase).toBe("needs_decision");
    expect(pendingAfter.tasks[1].status).toBe("blocked");
    expect(readQueueEntries(pendingWs.root, pendingWs.project)[0].status).toBe(
      "cancelled",
    );

    const runningWs = makeWorkspace();
    expect(
      createGoal(runningWs.root, runningWs.project, runningWs.env, {
        goalId: "goal-m3-decision-running",
        title: "M3 decision running auto stage",
        objective: "Decision on running verifier stage",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "running verifier",
          },
        ],
      }).result.status,
    ).toBe(0);
    const runningState = readGoalStateFile(runningWs.root, runningWs.project);
    const runningGoal = runningState.goals.find(
      (item: any) => item.goalId === "goal-m3-decision-running",
    );
    runningGoal.status = "running";
    runningGoal.startedAt = new Date().toISOString();
    const runningTask = runningGoal.tasks[0];
    runningTask.status = "pending";
    runningTask.phase = "verifying";
    runningTask.queueId = "q-verify-running";
    fs.writeFileSync(
      goalStateFile(runningWs.root, runningWs.project),
      `${JSON.stringify(runningState, null, 2)}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(runningWs.root, "jobs", "job-verify-running.json"),
      JSON.stringify(
        {
          id: "job-verify-running",
          project: runningWs.project,
          role: "verifier",
          status: "running",
          queueId: "q-verify-running",
          createdAt: now,
          updatedAt: now,
        },
        null,
        2,
      ),
      "utf8",
    );
    fs.writeFileSync(
      path.join(runningWs.root, "projects", `${projectKey(runningWs.project)}.queue.json`),
      `${JSON.stringify(
        [
          {
            ...pendingEntry,
            id: "q-verify-running",
            project: runningWs.project,
            status: "running",
            jobId: "job-verify-running",
            goalId: "goal-m3-decision-running",
          },
        ],
        null,
        2,
      )}\n`,
      "utf8",
    );
    const rejected = runBridge(
      runningWs.root,
      [
        "goal",
        "decision",
        "--project",
        runningWs.project,
        "--goal-id",
        "goal-m3-decision-running",
        "--task-id",
        "t1",
        "--reason",
        "Too early",
      ],
      runningWs.env,
    );
    expect(rejected.result.status).toBe(2);
    expect(rejected.json.code).toBe("INVALID_GOAL_TASK_STATE");
    expect(
      readGoalStateFile(runningWs.root, runningWs.project).goals.find(
        (item: any) => item.goalId === "goal-m3-decision-running",
      ).tasks[0].status,
    ).toBe("pending");
  }, 30000);

  it("M3 restart reconciles pending reviewer and rework entries and backfills rework history", async () => {
    const reviewerWs = makeWorkspace();
    expect(
      createGoal(reviewerWs.root, reviewerWs.project, reviewerWs.env, {
        goalId: "goal-m3-resume-reviewer",
        title: "M3 resume reviewer",
        objective: "Resume pending isolated reviewer entry",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "resume reviewer",
          },
        ],
      }).result.status,
    ).toBe(0);
    const reviewerState = readGoalStateFile(reviewerWs.root, reviewerWs.project);
    const reviewerGoal = reviewerState.goals.find(
      (item: any) => item.goalId === "goal-m3-resume-reviewer",
    );
    reviewerGoal.status = "running";
    reviewerGoal.startedAt = new Date().toISOString();
    const reviewerTask = reviewerGoal.tasks[0];
    reviewerTask.status = "pending";
    reviewerTask.phase = "reviewing";
    reviewerTask.round = 0;
    reviewerTask.queueId = "q-review-resume";
    reviewerTask.jobId = "";
    reviewerTask.verification = {
      status: "passed",
      verdict: "PASS",
      round: 0,
    };
    fs.writeFileSync(
      goalStateFile(reviewerWs.root, reviewerWs.project),
      `${JSON.stringify(reviewerState, null, 2)}\n`,
      "utf8",
    );
    const now = new Date().toISOString();
    const reviewerEntry = {
      id: "q-review-resume",
      project: reviewerWs.project,
      role: "reviewer",
      brief:
        "[aiswitch-collab Goal reviewer phase — blind independent review]\nGoal task: t1 — resume reviewer\nGOAL_VERDICT: PASS",
      briefFile: "",
      priority: 0,
      dependsOn: [],
      attempts: 0,
      blocked: false,
      blockedReason: "",
      accessMode: "read-only",
      status: "pending",
      jobId: "",
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      cancelledAt: null,
      cancelRequested: false,
      summary: "",
      error: "",
      logPath: "",
      roleSource: "builtin",
      roleDefinition: {
        name: "reviewer",
        description: "Review",
        prompt: "Review changes",
        access: "read-only",
      },
      rolePrompt: "Review changes",
      roleDescription: "Review",
      notifyOnDone: false,
      noWake: true,
      mainAgent: "",
      mainSessionId: "",
      wakeStatus: "skipped",
      wakeAgent: "",
      wakeError: "",
      wakeFinishedAt: null,
      goalId: "goal-m3-resume-reviewer",
      goalTaskId: "t1",
      goalPhase: "reviewer",
      goalRound: 0,
      isolated: true,
    };
    fs.writeFileSync(
      path.join(reviewerWs.root, "projects", `${projectKey(reviewerWs.project)}.queue.json`),
      `${JSON.stringify([reviewerEntry], null, 2)}\n`,
      "utf8",
    );
    expect(
      runBridge(
        reviewerWs.root,
        [
          "goal",
          "start",
          "--project",
          reviewerWs.project,
          "--goal-id",
          "goal-m3-resume-reviewer",
        ],
        reviewerWs.env,
      ).result.status,
    ).toBe(0);
    const reviewerFinal = await waitForGoal(
      reviewerWs.root,
      reviewerWs.project,
      "goal-m3-resume-reviewer",
      (item) => item.status === "completed",
    );
    expect(reviewerFinal.tasks[0].review).toMatchObject({
      verdict: "PASS",
      isolated: true,
    });
    const reviewerEntries = readQueueEntries(
      reviewerWs.root,
      reviewerWs.project,
    ).filter((entry: any) => entry.goalTaskId === "t1");
    expect(
      reviewerEntries.filter((entry: any) => entry.goalPhase === "reviewer"),
    ).toHaveLength(1);
    expect(
      reviewerEntries.filter((entry: any) =>
        ["verifier", "rework"].includes(entry.goalPhase),
      ),
    ).toHaveLength(0);
    expect(readJob(reviewerWs.root, reviewerEntries[0].jobId).isolated).toBe(
      true,
    );

    const reworkWs = makeWorkspace();
    const reworkArgs = path.join(reworkWs.root, "m3-resume-rework-args.log");
    reworkWs.env.MOCK_PI_ARGS_LOG = reworkArgs;
    expect(
      createGoal(reworkWs.root, reworkWs.project, reworkWs.env, {
        goalId: "goal-m3-resume-rework",
        title: "M3 resume rework",
        objective: "Resume rework entry and backfill history",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "resume rework",
          },
        ],
      }).result.status,
    ).toBe(0);
    const reworkState = readGoalStateFile(reworkWs.root, reworkWs.project);
    const reworkGoal = reworkState.goals.find(
      (item: any) => item.goalId === "goal-m3-resume-rework",
    );
    reworkGoal.status = "running";
    reworkGoal.startedAt = new Date().toISOString();
    const reworkTask = reworkGoal.tasks[0];
    reworkTask.status = "pending";
    reworkTask.phase = "reworking";
    reworkTask.round = 1;
    reworkTask.reworkCount = 1;
    reworkTask.queueId = "q-rework-resume";
    reworkTask.jobId = "";
    reworkTask.lastFailure = {
      source: "verifier",
      reason: "previous verifier failure",
      verdict: "FAIL",
      summary: "previous verifier failure",
    };
    reworkTask.reworkHistory = [];
    fs.writeFileSync(
      goalStateFile(reworkWs.root, reworkWs.project),
      `${JSON.stringify(reworkState, null, 2)}\n`,
      "utf8",
    );
    const reworkEntry = {
      ...reviewerEntry,
      id: "q-rework-resume",
      project: reworkWs.project,
      role: "coder-backend",
      brief:
        "[aiswitch-collab Goal rework phase]\nGoal task: t1 — resume rework",
      accessMode: "exclusive",
      roleDefinition: {
        name: "coder-backend",
        description: "Implement backend",
        prompt: "Implement backend changes",
        access: "exclusive",
      },
      rolePrompt: "Implement backend changes",
      roleDescription: "Implement backend",
      goalId: "goal-m3-resume-rework",
      goalTaskId: "t1",
      goalPhase: "rework",
      goalRound: 1,
      isolated: false,
    };
    fs.writeFileSync(
      path.join(reworkWs.root, "projects", `${projectKey(reworkWs.project)}.queue.json`),
      `${JSON.stringify([reworkEntry], null, 2)}\n`,
      "utf8",
    );
    expect(
      runBridge(
        reworkWs.root,
        [
          "goal",
          "start",
          "--project",
          reworkWs.project,
          "--goal-id",
          "goal-m3-resume-rework",
        ],
        reworkWs.env,
      ).result.status,
    ).toBe(0);
    const reworkFinal = await waitForGoal(
      reworkWs.root,
      reworkWs.project,
      "goal-m3-resume-rework",
      (item) => item.status === "completed",
    );
    expect(reworkFinal.tasks[0].status).toBe("done");
    expect(reworkFinal.tasks[0].round).toBe(1);
    expect(reworkFinal.tasks[0].reworkHistory).toHaveLength(1);
    expect(reworkFinal.tasks[0].reworkHistory[0]).toMatchObject({
      round: 1,
      source: "verifier",
      reason: "previous verifier failure",
      queueId: "q-rework-resume",
    });
    const reworkBriefs = fs
      .readFileSync(reworkArgs, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => String(JSON.parse(line).args.at(-1) || ""));
    expect(reworkBriefs.map((brief) => goalBriefPhase(brief))).toEqual([
      "rework",
      "verifier",
      "reviewer",
    ]);
    const reworkEntries = readQueueEntries(
      reworkWs.root,
      reworkWs.project,
    ).filter((entry: any) => entry.goalTaskId === "t1");
    expect(
      reworkEntries.filter((entry: any) => entry.goalPhase === "rework"),
    ).toHaveLength(1);
  }, 40000);

  it("M3 sensitive verifier/reviewer output is redacted before Goal/job/queue persistence", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_VERDICT_RAW =
      "GOAL_VERDICT: FAIL: token=FAKE_TOKEN_ALPHA_123 api_key=FAKE_APIKEY_BETA_456 Bearer abc.def.ghi sk-abcdefghijk";
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-redact",
        title: "M3 redaction",
        objective: "Secrets are redacted before persistence",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "redaction",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-redact"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-redact",
      (item) => item.status === "completed_with_issues",
    );
    const task = goal.tasks[0];
    expect(task.status).toBe("needs_decision");
    expect(task.verificationHistory[0].reason).toContain("[REDACTED]");
    const goalText = fs.readFileSync(goalStateFile(root, project), "utf8");
    for (const secret of [
      "FAKE_TOKEN_ALPHA_123",
      "FAKE_APIKEY_BETA_456",
      "abc.def.ghi",
      "sk-abcdefghijk",
    ]) {
      expect(goalText).not.toContain(secret);
    }
    const finalReportText = JSON.stringify(goal.finalReport);
    for (const secret of [
      "FAKE_TOKEN_ALPHA_123",
      "FAKE_APIKEY_BETA_456",
      "abc.def.ghi",
      "sk-abcdefghijk",
    ]) {
      expect(finalReportText).not.toContain(secret);
    }
    const persistedFiles: string[] = [];
    const queueFile = path.join(
      root,
      "projects",
      `${projectKey(project)}.queue.json`,
    );
    if (fs.existsSync(queueFile)) persistedFiles.push(queueFile);
    for (const name of fs.readdirSync(path.join(root, "jobs"))) {
      persistedFiles.push(path.join(root, "jobs", name));
    }
    for (const file of persistedFiles) {
      const text = fs.readFileSync(file, "utf8");
      for (const secret of [
        "FAKE_TOKEN_ALPHA_123",
        "FAKE_APIKEY_BETA_456",
        "abc.def.ghi",
        "sk-abcdefghijk",
      ]) {
        expect(text, file).not.toContain(secret);
      }
    }
    const reportJson = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m3-redact",
      ],
      env,
    );
    expect(reportJson.result.status).toBe(0);
    const reportText = JSON.stringify(reportJson.json);
    for (const secret of [
      "FAKE_TOKEN_ALPHA_123",
      "FAKE_APIKEY_BETA_456",
      "abc.def.ghi",
      "sk-abcdefghijk",
    ]) {
      expect(reportText).not.toContain(secret);
    }
    const reportMarkdown = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m3-redact",
        "--format",
        "markdown",
      ],
      env,
    );
    expect(reportMarkdown.result.status).toBe(0);
    for (const secret of [
      "FAKE_TOKEN_ALPHA_123",
      "FAKE_APIKEY_BETA_456",
      "abc.def.ghi",
      "sk-abcdefghijk",
    ]) {
      expect(reportMarkdown.result.stdout).not.toContain(secret);
    }
  }, 30000);

  it("M3 launch failure advances an auto stage to needs_decision instead of sticking", async () => {
    const { root, project, env } = makeWorkspace();
    env.AISWITCH_PI_CLI = path.join(root, "missing-pi.mjs");
    env.APPDATA = path.join(root, "empty-appdata");
    env.USERPROFILE = path.join(root, "empty-home");
    env.HOME = path.join(root, "empty-home");
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-launch-fail",
        title: "M3 launch failure",
        objective: "Launch error advances auto stages",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "launch failure handled",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      ["goal", "start", "--project", project, "--goal-id", "goal-m3-launch-fail"],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-launch-fail",
      (item) => item.status === "completed_with_issues",
      15000,
    );
    expect(goal.tasks[0].status).toBe("needs_decision");
    expect(goal.tasks[0].round).toBe(1);
    expect(goal.tasks[0].reworkHistory).toHaveLength(1);
    expect(goal.tasks[0].reworkHistory[0].source).toBe("implementation");
    expect(goal.tasks[0].verificationHistory).toHaveLength(0);
    expect(goal.tasks[0].decision).toMatchObject({
      required: true,
      automatic: true,
      round: 1,
      maxRounds: 1,
      source: "rework",
    });
    const entries = readQueueEntries(root, project).filter(
      (entry: any) => entry.goalTaskId === "t1",
    );
    expect(entries).toHaveLength(2);
    expect(entries.every((entry: any) => entry.status === "failed")).toBe(true);
    expect(fs.readdirSync(path.join(root, "jobs"))).toEqual([]);
  }, 20000);

  it("M3 verdict ignores earlier fallback attempt PASS when the final attempt lacks verdict", async () => {
    const { root, project, env } = makeWorkspace();
    writeBridgeConfig(root, {
      fallbackProvider: "fb",
      fallbackModel: "fb-model",
      fallbackAfterConsecutiveFailures: 1,
    });
    env.MOCK_PI_FALLBACK_MODEL = "fb-model";
    env.AISWITCH_COLLAB_FALLBACK_DELAY_MS = "0";
    const argsLog = path.join(root, "m3-fallback-args.log");
    env.MOCK_PI_ARGS_LOG = argsLog;
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m3-fallback-verdict",
        title: "M3 fallback verdict",
        objective: "Earlier fallback attempt PASS is ignored",
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_VERDICT_FALLBACK_PRIMARY_PASS implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "final attempt verdict required",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m3-fallback-verdict",
      ],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m3-fallback-verdict",
      (item) => item.status === "completed_with_issues",
      20000,
    );
    const task = goal.tasks[0];
    expect(task.status).toBe("needs_decision");
    expect(task.round).toBe(1);
    expect(task.verificationHistory).toHaveLength(2);
    expect(
      task.verificationHistory.every((item: any) => item.verdict === "MISSING"),
    ).toBe(true);
    const verifierEntries = readQueueEntries(root, project).filter(
      (entry: any) =>
        entry.goalTaskId === "t1" && entry.goalPhase === "verifier",
    );
    expect(verifierEntries).toHaveLength(2);
    for (const entry of verifierEntries) {
      const job = readJob(root, entry.jobId);
      expect(job.fallbackUsed).toBe(true);
      expect(job.finalOutputTail).not.toContain("GOAL_VERDICT: PASS");
      const logText = fs.readFileSync(job.logPath, "utf8");
      expect(logText).toContain("GOAL_VERDICT: PASS");
    }
  }, 30000);

  it("M4 goal report returns a pure-read progress report for non-terminal Goals and validates errors", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-progress",
        title: "M4 progress",
        objective: "Non-terminal progress report",
        tasks: [
          {
            taskId: "t1",
            title: "Pending T2 task",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "pending progress",
          },
        ],
      }).result.status,
    ).toBe(0);
    const stateBefore = fs.readFileSync(goalStateFile(root, project), "utf8");
    const report = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-progress",
      ],
      env,
    );
    expect(report.result.status).toBe(0);
    expect(report.json).toMatchObject({
      ok: true,
      format: "json",
      goalId: "goal-m4-progress",
      reportVersion: 1,
      final: false,
      status: "active",
    });
    const body = report.json.report;
    expect(body).toMatchObject({
      reportVersion: 1,
      final: false,
      goalId: "goal-m4-progress",
      title: "M4 progress",
      objective: "Non-terminal progress report",
      status: "active",
      deadline: null,
      deadlineMode: "all-terminal",
      stopPolicy: {
        pendingAtDeadline: "skip",
        waitForRunning: true,
        shutdown: false,
      },
      decisionPolicy: { onDecisionRequired: "skip-and-record" },
    });
    expect(body.taskCounts.pending).toBe(1);
    expect(body.tasks[0]).toMatchObject({
      taskId: "t1",
      role: "coder-backend",
      tier: "T2",
      status: "pending",
      phase: "implementation",
      round: 0,
      reworkCount: 0,
      maxReworkRounds: 1,
      lastVerdict: "",
    });
    expect(body.verification).toEqual([]);
    expect(body.review).toEqual([]);
    expect(body.blocked).toEqual([]);
    expect(body.needsDecision).toEqual([]);
    expect(body.nextSteps.length).toBeGreaterThan(0);
    expect(body.nextSteps[0]).toContain("t1");
    expect(body.unverified).toHaveLength(1);
    expect(body.unverified[0].taskId).toBe("t1");
    expect(body.wake.status).toBe("not_attempted");
    expect(body.shutdown).toMatchObject({
      enabled: false,
      authorized: false,
      status: "not_requested",
      requestedAt: null,
      finishedAt: null,
    });
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      stateBefore,
    );
    expect(
      fs.existsSync(
        path.join(root, "projects", `${projectKey(project)}.queue.json`),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(root, "projects", `${projectKey(project)}.mailbox.json`),
      ),
    ).toBe(false);
    const lockFiles = fs.existsSync(path.join(root, "locks"))
      ? fs.readdirSync(path.join(root, "locks")).filter((name) => name.endsWith(".lock"))
      : [];
    expect(lockFiles).toEqual([]);

    const missingId = runBridge(
      root,
      ["goal", "report", "--project", project],
      env,
    );
    expect(missingId.result.status).toBe(2);
    expect(missingId.json.code).toBe("GOAL_ID_REQUIRED");
    const notFound = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "missing-goal",
      ],
      env,
    );
    expect(notFound.result.status).toBe(2);
    expect(notFound.json.code).toBe("GOAL_NOT_FOUND");
    const badFormat = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-progress",
        "--format",
        "xml",
      ],
      env,
    );
    expect(badFormat.result.status).toBe(2);
    expect(badFormat.json.code).toBe("INVALID_GOAL_REPORT_FORMAT");
  }, 20000);

  it("M4 terminal goal report aligns with finalReport and includes structured summary fields", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-final-report",
        title: "M4 final report",
        objective: "Terminal structured report",
        tasks: [
          {
            taskId: "t1",
            title: "Implement T2",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "implement",
          },
          {
            taskId: "t2",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "dependent",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-final-report",
      ],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m4-final-report",
      (item) => item.status === "completed",
    );
    const stateBefore = fs.readFileSync(goalStateFile(root, project), "utf8");
    const report = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-final-report",
      ],
      env,
    );
    expect(report.result.status).toBe(0);
    expect(report.json.final).toBe(true);
    expect(report.json.report).toEqual(goal.finalReport);
    const body = report.json.report;
    expect(body).toMatchObject({
      reportVersion: 1,
      final: true,
      goalId: "goal-m4-final-report",
      title: "M4 final report",
      objective: "Terminal structured report",
      status: "completed",
      startedAt: goal.startedAt,
      finishedAt: goal.finishedAt,
      deadline: null,
      deadlineMode: "all-terminal",
    });
    expect(body.taskCounts.done).toBe(2);
    const t1 = body.tasks.find((task: any) => task.taskId === "t1");
    for (const key of [
      "taskId",
      "title",
      "role",
      "tier",
      "status",
      "dependsOn",
      "queueId",
      "jobId",
      "phase",
      "round",
      "reworkCount",
      "maxReworkRounds",
      "lastVerdict",
      "error",
      "summary",
      "blockedReason",
      "skipReason",
      "decision",
      "verification",
      "review",
      "implementation",
      "lastFailure",
      "reworkHistory",
      "verificationHistory",
      "reviewHistory",
      "logPath",
      "reportPath",
      "evidence",
    ]) {
      expect(t1, key).toHaveProperty(key);
    }
    expect(t1.verification).toMatchObject({
      status: "passed",
      verdict: "PASS",
      round: 0,
    });
    expect(t1.review).toMatchObject({
      status: "passed",
      verdict: "PASS",
      isolated: true,
    });
    expect(body.verification).toHaveLength(1);
    expect(body.verification[0]).toMatchObject({
      taskId: "t1",
      verdict: "PASS",
      round: 0,
    });
    expect(body.review).toHaveLength(1);
    expect(body.review[0]).toMatchObject({
      taskId: "t1",
      verdict: "PASS",
      isolated: true,
    });
    expect(body.blocked).toEqual([]);
    expect(body.needsDecision).toEqual([]);
    expect(body.nextSteps).toEqual([]);
    expect(body.artifacts.length).toBeGreaterThanOrEqual(1);
    expect(body.artifacts[0]).toHaveProperty("taskId");
    expect(body.unverified).toEqual([]);
    expect(body.wake).toHaveProperty("status");
    expect(body.shutdown.status).toBe("not_requested");
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      stateBefore,
    );
  }, 25000);

  it("M4 goal report surfaces needs_decision, blocked, skipped, unverified and deterministic nextSteps", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-issues",
        title: "M4 issues report",
        objective: "Report needs_decision, blocked and unverified items",
        tasks: [
          {
            taskId: "t1",
            description: "MOCK_VERDICT_VERIFIER_MISSING implementation",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "needs verdict",
          },
          {
            taskId: "dep",
            role: "explore",
            tier: "T0",
            dependsOn: ["t1"],
            allowedPaths: ["docs/**"],
            acceptance: "blocked",
          },
          {
            taskId: "ind",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "independent",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        root,
        ["goal", "start", "--project", project, "--goal-id", "goal-m4-issues"],
        env,
      ).result.status,
    ).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m4-issues",
      (item) => item.status === "completed_with_issues",
    );
    const report = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-issues",
      ],
      env,
    );
    expect(report.result.status).toBe(0);
    const body = report.json.report;
    expect(body.final).toBe(true);
    expect(body.needsDecision).toHaveLength(1);
    expect(body.needsDecision[0]).toMatchObject({ taskId: "t1" });
    expect(body.needsDecision[0].reason).toContain("needs decision");
    expect(body.blocked).toHaveLength(1);
    expect(body.blocked[0]).toMatchObject({ taskId: "dep" });
    expect(body.nextSteps.length).toBeGreaterThanOrEqual(2);
    expect(body.nextSteps.some((step: string) => step.includes("t1"))).toBe(
      true,
    );
    expect(body.nextSteps.some((step: string) => step.includes("dep"))).toBe(
      true,
    );
    expect(body.unverified.map((item: any) => item.taskId)).toEqual(
      expect.arrayContaining(["t1", "dep"]),
    );
    expect(body.unverified.some((item: any) => item.taskId === "ind")).toBe(
      false,
    );
    expect(body.verification).toHaveLength(1);
    expect(body.verification[0].verdict).toBe("MISSING");
    expect(body.review).toEqual([]);

    const skippedWs = makeWorkspace();
    expect(
      createGoal(skippedWs.root, skippedWs.project, skippedWs.env, {
        goalId: "goal-m4-skipped",
        title: "M4 skipped report",
        objective: "Report skipped deadline task",
        deadline: new Date(Date.now() - 60000).toISOString(),
        tasks: [
          {
            taskId: "s1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "skipped",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        skippedWs.root,
        [
          "goal",
          "start",
          "--project",
          skippedWs.project,
          "--goal-id",
          "goal-m4-skipped",
        ],
        skippedWs.env,
      ).result.status,
    ).toBe(0);
    await waitForGoal(
      skippedWs.root,
      skippedWs.project,
      "goal-m4-skipped",
      (item) => item.status === "deadline_reached",
    );
    const skippedReport = runBridge(
      skippedWs.root,
      [
        "goal",
        "report",
        "--project",
        skippedWs.project,
        "--goal-id",
        "goal-m4-skipped",
      ],
      skippedWs.env,
    );
    expect(skippedReport.result.status).toBe(0);
    const skippedBody = skippedReport.json.report;
    expect(skippedBody.status).toBe("deadline_reached");
    expect(skippedBody.unverified).toHaveLength(1);
    expect(skippedBody.unverified[0]).toMatchObject({
      taskId: "s1",
      status: "skipped",
    });
    expect(skippedBody.unverified[0].reason).toContain("deadline");
    expect(
      skippedBody.nextSteps.some((step: string) => step.includes("s1")),
    ).toBe(true);
    expect(goal.finalReport.tasks.find((task: any) => task.taskId === "ind").status).toBe(
      "done",
    );
  }, 25000);

  it("M4 goal report markdown/text render fixed sections without raw log bodies", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-markdown",
        title: "M4 markdown report",
        objective: "Render readable report",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "render",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        root,
        [
          "goal",
          "start",
          "--project",
          project,
          "--goal-id",
          "goal-m4-markdown",
        ],
        env,
      ).result.status,
    ).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m4-markdown",
      (item) => item.status === "completed",
    );
    const logPath = goal.tasks[0].logPath;
    expect(logPath).toBeTruthy();
    fs.appendFileSync(logPath, "\nRAW_LOG_BODY_SHOULD_NOT_APPEAR_123\n");
    const stateBefore = fs.readFileSync(goalStateFile(root, project), "utf8");
    const markdown = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-markdown",
        "--format",
        "markdown",
      ],
      env,
    );
    expect(markdown.result.status).toBe(0);
    expect(markdown.json).toBeNull();
    const md = markdown.result.stdout;
    for (const heading of [
      "## 目标概览",
      "## 任务与计数",
      "## 验证与审查",
      "## 阻塞",
      "## 待确认",
      "## 次日建议",
      "## 产物/日志",
      "## 未验证项",
      "## 唤醒/关机状态",
    ]) {
      expect(md).toContain(heading);
    }
    expect(md).toContain("goal-m4-markdown");
    expect(md).toContain("completed");
    expect(md).toContain("PASS");
    expect(md).not.toContain("RAW_LOG_BODY_SHOULD_NOT_APPEAR_123");
    const text = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-markdown",
        "--format",
        "text",
      ],
      env,
    );
    expect(text.result.status).toBe(0);
    expect(text.json).toBeNull();
    for (const heading of [
      "== 目标概览 ==",
      "== 任务与计数 ==",
      "== 验证与审查 ==",
      "== 阻塞 ==",
      "== 待确认 ==",
      "== 次日建议 ==",
      "== 产物/日志 ==",
      "== 未验证项 ==",
      "== 唤醒/关机状态 ==",
    ]) {
      expect(text.result.stdout).toContain(heading);
    }
    expect(text.result.stdout).not.toContain("RAW_LOG_BODY_SHOULD_NOT_APPEAR_123");
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      stateBefore,
    );
  }, 20000);

  it("M4 default shutdown is not requested and unauthorized shutdown is skipped without execution", async () => {
    const defaultWs = makeWorkspace();
    expect(
      createGoal(defaultWs.root, defaultWs.project, defaultWs.env, {
        goalId: "goal-m4-shutdown-default",
        title: "M4 default shutdown",
        objective: "Default shutdown false",
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "done",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        defaultWs.root,
        [
          "goal",
          "start",
          "--project",
          defaultWs.project,
          "--goal-id",
          "goal-m4-shutdown-default",
        ],
        defaultWs.env,
      ).result.status,
    ).toBe(0);
    const defaultGoal = await waitForGoal(
      defaultWs.root,
      defaultWs.project,
      "goal-m4-shutdown-default",
      (item) => item.status === "completed",
    );
    expect(defaultGoal.shutdownAuthorizedAt).toBeUndefined();
    expect(defaultGoal.shutdown).toMatchObject({
      enabled: false,
      authorized: false,
      status: "not_requested",
      requestedAt: null,
      finishedAt: null,
    });
    expect(defaultGoal.finalReport.shutdown.status).toBe("not_requested");

    const unauthWs = makeWorkspace();
    expect(
      createGoal(unauthWs.root, unauthWs.project, unauthWs.env, {
        goalId: "goal-m4-shutdown-unauth",
        title: "M4 unauthorized shutdown",
        objective: "Shutdown true without --allow-shutdown",
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: true,
        },
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "done",
          },
        ],
      }).result.status,
    ).toBe(0);
    expect(
      runBridge(
        unauthWs.root,
        [
          "goal",
          "start",
          "--project",
          unauthWs.project,
          "--goal-id",
          "goal-m4-shutdown-unauth",
        ],
        unauthWs.env,
      ).result.status,
    ).toBe(0);
    const unauthGoal = await waitForGoal(
      unauthWs.root,
      unauthWs.project,
      "goal-m4-shutdown-unauth",
      (item) => item.status === "completed",
    );
    expect(unauthGoal.shutdown).toMatchObject({
      enabled: true,
      authorized: false,
      status: "not_authorized",
      requestedAt: null,
      finishedAt: null,
    });
    expect(unauthGoal.finalReport.shutdown.status).toBe("not_authorized");
  }, 20000);

  it("M4 authorized shutdown dry-runs once after terminal, preserves authorization, and skips non-terminal Goals", async () => {
    const { root, project, env } = makeWorkspace();
    env.MOCK_PI_SLOW_MS = "900";
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-shutdown-dry",
        title: "M4 shutdown dry run",
        objective: "Dry-run shutdown once after terminal",
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: true,
        },
        tasks: [
          {
            taskId: "t1",
            description: "TASK_SLOW",
            role: "coder-backend",
            tier: "T1",
            allowedPaths: ["src-tauri/**"],
            acceptance: "slow done",
          },
        ],
      }).result.status,
    ).toBe(0);
    const start = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-shutdown-dry",
        "--allow-shutdown",
      ],
      env,
    );
    expect(start.result.status).toBe(0);
    const runningGoal = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-m4-shutdown-dry",
    );
    expect(runningGoal.status).toBe("running");
    const authorizedAt = runningGoal.shutdownAuthorizedAt;
    expect(typeof authorizedAt).toBe("string");
    expect(runningGoal.shutdown).toBeUndefined();
    const runningReport = runBridge(
      root,
      [
        "goal",
        "report",
        "--project",
        project,
        "--goal-id",
        "goal-m4-shutdown-dry",
      ],
      env,
    );
    expect(runningReport.result.status).toBe(0);
    expect(runningReport.json.final).toBe(false);
    expect(runningReport.json.shutdown).toMatchObject({
      enabled: true,
      authorized: true,
      status: "not_started",
    });
    const repeat = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-shutdown-dry",
      ],
      env,
    );
    expect(repeat.result.status).toBe(0);
    const advance = runBridge(
      root,
      [
        "goal",
        "advance",
        "--project",
        project,
        "--goal-id",
        "goal-m4-shutdown-dry",
      ],
      env,
    );
    expect(advance.result.status).toBe(0);
    expect(
      readGoalStateFile(root, project).goals.find(
        (item: any) => item.goalId === "goal-m4-shutdown-dry",
      ).shutdownAuthorizedAt,
    ).toBe(authorizedAt);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m4-shutdown-dry",
      (item) => item.status === "completed",
      20000,
    );
    expect(goal.shutdownAuthorizedAt).toBe(authorizedAt);
    expect(goal.shutdown).toMatchObject({
      enabled: true,
      authorized: true,
      error: "",
    });
    expect(["dry_run", "unsupported"]).toContain(goal.shutdown.status);
    expect(goal.shutdown.requestedAt).toBeTruthy();
    expect(goal.shutdown.finishedAt).toBeTruthy();
    const expectedWin32Root =
      process.env.SystemRoot || process.env.windir || "C:\\Windows";
    const expectedWin32Program = path.win32.join(
      expectedWin32Root,
      "System32",
      "shutdown.exe",
    );
    const linuxSystemctl = ["/usr/bin/systemctl", "/bin/systemctl"].find(
      (candidate) => fs.existsSync(candidate),
    );
    const expected =
      process.platform === "win32"
        ? { program: expectedWin32Program, args: ["/s", "/t", "60"] }
        : process.platform === "linux"
          ? {
              program: linuxSystemctl || "",
              args: linuxSystemctl ? ["poweroff", "--no-wall"] : [],
            }
          : { program: "", args: [] };
    const shutdownSupported = Boolean(expected.program);
    if (shutdownSupported) {
      expect(goal.shutdown).toMatchObject({
        status: "dry_run",
        dryRun: true,
        program: expected.program,
      });
      expect(goal.shutdown.args).toEqual(expected.args);
    } else {
      expect(goal.shutdown).toMatchObject({
        status: "unsupported",
        program: "",
      });
      expect(goal.shutdown.args).toEqual([]);
    }
    expect(goal.finalReport.shutdown.status).toBe(goal.shutdown.status);
    const requestedAt = goal.shutdown.requestedAt;
    const terminalAgain = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-shutdown-dry",
      ],
      env,
    );
    expect(terminalAgain.result.status).toBe(2);
    expect(terminalAgain.json.code).toBe("GOAL_ALREADY_FINISHED");
    expect(
      runBridge(
        root,
        [
          "goal",
          "advance",
          "--project",
          project,
          "--goal-id",
          "goal-m4-shutdown-dry",
        ],
        env,
      ).result.status,
    ).toBe(2);
    expect(
      runBridge(root, ["queue", "list", "--project", project], env).result
        .status,
    ).toBe(0);
    expect(
      runBridge(
        root,
        [
          "goal",
          "report",
          "--project",
          project,
          "--goal-id",
          "goal-m4-shutdown-dry",
        ],
        env,
      ).result.status,
    ).toBe(0);
    const finalState = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-m4-shutdown-dry",
    );
    expect(finalState.shutdown.requestedAt).toBe(requestedAt);
    expect(finalState.shutdown.status).toBe("dry_run");
  }, 30000);

  it("M4 pending shutdown recovery marks failed without retry and old Goal states report defaults", async () => {
    const { root, project, env } = makeWorkspace();
    const oldSpec = {
      goalId: "goal-m4-pending-recovery",
      title: "M4 pending recovery",
      objective: "Recover stale pending shutdown",
      stopPolicy: {
        pendingAtDeadline: "skip",
        waitForRunning: true,
        shutdown: true,
      },
      tasks: [
        {
          taskId: "t1",
          role: "explore",
          tier: "T0",
          allowedPaths: ["docs/**"],
          acceptance: "done",
        },
      ],
    };
    expect(createGoal(root, project, env, oldSpec).result.status).toBe(0);
    const state = readGoalStateFile(root, project);
    const goal = state.goals.find(
      (item: any) => item.goalId === "goal-m4-pending-recovery",
    );
    goal.status = "completed";
    goal.startedAt = new Date().toISOString();
    goal.finishedAt = new Date().toISOString();
    goal.shutdownAuthorizedAt = new Date().toISOString();
    goal.tasks[0].status = "done";
    goal.tasks[0].finishedAt = new Date().toISOString();
    const oldRequestedAt = "2000-01-01T00:00:00.000Z";
    goal.shutdown = {
      enabled: true,
      authorized: true,
      authorizedAt: goal.shutdownAuthorizedAt,
      status: "pending",
      requestedAt: oldRequestedAt,
      finishedAt: null,
      error: "",
      platform: process.platform,
      program: "shutdown.exe",
      args: ["/s", "/t", "60"],
      dryRun: true,
    };
    goal.finalReport = {
      reportVersion: 1,
      final: true,
      goalId: goal.goalId,
      status: "completed",
      shutdown: { status: "pending" },
    };
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const startAgain = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-pending-recovery",
      ],
      env,
    );
    expect(startAgain.result.status).toBe(2);
    expect(startAgain.json.code).toBe("GOAL_ALREADY_FINISHED");
    const recovered = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-m4-pending-recovery",
    );
    expect(recovered.shutdown.status).toBe("failed");
    expect(recovered.shutdown.recoveredFromPending).toBe(true);
    expect(recovered.shutdown.requestedAt).toBe(oldRequestedAt);
    expect(recovered.shutdown.finishedAt).toBeTruthy();
    expect(recovered.shutdown.error).toContain("not retried");
    expect(recovered.finalReport.shutdown.status).toBe("failed");
    expect(
      runBridge(
        root,
        [
          "goal",
          "advance",
          "--project",
          project,
          "--goal-id",
          "goal-m4-pending-recovery",
        ],
        env,
      ).result.status,
    ).toBe(2);
    expect(
      runBridge(root, ["queue", "list", "--project", project], env).result
        .status,
    ).toBe(0);
    const stillRecovered = readGoalStateFile(root, project).goals.find(
      (item: any) => item.goalId === "goal-m4-pending-recovery",
    );
    expect(stillRecovered.shutdown.status).toBe("failed");
    expect(stillRecovered.shutdown.requestedAt).toBe(oldRequestedAt);

    const legacyWs = makeWorkspace();
    const legacyStatePath = goalStateFile(legacyWs.root, legacyWs.project);
    fs.mkdirSync(path.dirname(legacyStatePath), { recursive: true });
    fs.writeFileSync(
      legacyStatePath,
      `${JSON.stringify(
        {
          version: 1,
          project: legacyWs.project,
          goals: [
            {
              goalId: "goal-legacy",
              title: "Legacy goal",
              objective: "Old state compatibility",
              status: "completed",
              createdAt: "2025-01-01T00:00:00.000Z",
              tasks: [
                {
                  taskId: "old1",
                  title: "Old task",
                  role: "coder-backend",
                  tier: "T2",
                  status: "done",
                  dependsOn: [],
                },
              ],
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const legacyBefore = fs.readFileSync(legacyStatePath, "utf8");
    const legacyReport = runBridge(
      legacyWs.root,
      [
        "goal",
        "report",
        "--project",
        legacyWs.project,
        "--goal-id",
        "goal-legacy",
      ],
      legacyWs.env,
    );
    expect(legacyReport.result.status).toBe(0);
    expect(legacyReport.json.report).toMatchObject({
      reportVersion: 1,
      final: true,
      goalId: "goal-legacy",
      status: "completed",
      deadlineMode: "all-terminal",
      stopPolicy: {
        pendingAtDeadline: "skip",
        waitForRunning: true,
        shutdown: false,
      },
      wake: { status: "not_attempted" },
      shutdown: {
        enabled: false,
        authorized: false,
        status: "not_requested",
      },
    });
    expect(legacyReport.json.report.tasks[0]).toMatchObject({
      taskId: "old1",
      phase: "implementation",
      round: 0,
      reworkCount: 0,
      maxReworkRounds: 1,
    });
    expect(fs.readFileSync(legacyStatePath, "utf8")).toBe(legacyBefore);
  }, 25000);

  it("M4 shutdown invocation uses absolute system paths and runner handles dry-run, success, failure, timeout, and unsupported platforms", async () => {
    const { project, env } = makeWorkspace();
    const bridgeUrl = pathToFileURL(BRIDGE).href;
    const script = `
import { pathToFileURL } from 'node:url';
const bridge = await import(${JSON.stringify(bridgeUrl)});
const out = {};
out.win = bridge.buildGoalShutdownInvocation("win32", { env: { SystemRoot: "C:\\\\Windows" }, existsSync: () => true });
out.winMissing = bridge.buildGoalShutdownInvocation("win32", { env: { SystemRoot: "C:\\\\Windows" }, existsSync: () => false });
out.invalidRoot = bridge.buildGoalShutdownInvocation("win32", { env: { SystemRoot: "relative/root" }, existsSync: () => true });
out.linuxUsr = bridge.buildGoalShutdownInvocation("linux", { existsSync: (candidate) => candidate === "/usr/bin/systemctl" });
out.linuxBin = bridge.buildGoalShutdownInvocation("linux", { existsSync: (candidate) => candidate === "/bin/systemctl" });
out.linuxMissing = bridge.buildGoalShutdownInvocation("linux", { existsSync: () => false });
out.darwin = bridge.buildGoalShutdownInvocation("darwin", { existsSync: () => true });
out.safeBare = bridge.isGoalShutdownInvocationSafe({ supported: true, program: "shutdown.exe", args: [] }, "win32");
out.safeAbs = bridge.isGoalShutdownInvocationSafe({ supported: true, program: "C:\\\\Windows\\\\System32\\\\shutdown.exe", args: [] }, "win32");
out.should = {
  running: bridge.shouldRunGoalShutdown({ status: "running", stopPolicy: { shutdown: true } }, {}),
  notRequested: bridge.shouldRunGoalShutdown({ status: "completed", stopPolicy: { shutdown: false } }, {}),
  notAuthorized: bridge.shouldRunGoalShutdown({ status: "completed", stopPolicy: { shutdown: true } }, {}),
  allowed: bridge.shouldRunGoalShutdown({ status: "completed", stopPolicy: { shutdown: true }, shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {}),
  pending: bridge.shouldRunGoalShutdown({ status: "completed", stopPolicy: { shutdown: true }, shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z", shutdown: { status: "pending" } }, {}),
  attempted: bridge.shouldRunGoalShutdown({ status: "completed", stopPolicy: { shutdown: true }, shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z", shutdown: { status: "dry_run", requestedAt: "x" } }, {}),
};
let dryRunnerCalled = false;
out.dry = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "win32",
  dryRun: true,
  systemEnv: { SystemRoot: "C:\\\\Windows" },
  existsSync: () => true,
  runner: () => { dryRunnerCalled = true; return { ok: true }; },
});
out.dryRunnerCalled = dryRunnerCalled;
const calls = [];
out.success = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "win32",
  dryRun: false,
  systemEnv: { SystemRoot: "C:\\\\Windows", AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  existsSync: () => true,
  runner: (invocation) => { calls.push(invocation); return { status: 0 }; },
});
out.calls = calls;
out.failed = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "linux",
  dryRun: false,
  env: { AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  existsSync: (candidate) => candidate === "/usr/bin/systemctl",
  runner: () => ({ ok: false, error: "boom token=FAKE_SHUTDOWN_TOKEN_123" }),
});
out.timeout = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "win32",
  dryRun: false,
  systemEnv: { SystemRoot: "C:\\\\Windows", AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  existsSync: () => true,
  runner: () => ({ error: { code: "ETIMEDOUT", message: "timed out" } }),
});
let missingRunnerCalled = false;
out.missing = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "linux",
  dryRun: false,
  env: { AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  existsSync: () => false,
  runner: () => { missingRunnerCalled = true; return { ok: true }; },
});
out.missingRunnerCalled = missingRunnerCalled;
let unsupportedRunnerCalled = false;
out.unsupported = bridge.runGoalShutdownHook({ shutdownAuthorizedAt: "2026-01-01T00:00:00.000Z" }, {
  platform: "darwin",
  dryRun: false,
  env: { AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  existsSync: () => true,
  runner: () => { unsupportedRunnerCalled = true; return { ok: true }; },
});
out.unsupportedRunnerCalled = unsupportedRunnerCalled;
console.log(JSON.stringify(out));
`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", cwd: project, env, windowsHide: true },
    );
    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout);
    expect(out.win).toMatchObject({
      supported: true,
      program: "C:\\Windows\\System32\\shutdown.exe",
      args: ["/s", "/t", "60"],
    });
    expect(out.winMissing).toMatchObject({ supported: false, program: "" });
    expect(out.invalidRoot).toMatchObject({ supported: false, program: "" });
    expect(out.linuxUsr).toMatchObject({
      supported: true,
      program: "/usr/bin/systemctl",
      args: ["poweroff", "--no-wall"],
    });
    expect(out.linuxBin).toMatchObject({
      supported: true,
      program: "/bin/systemctl",
      args: ["poweroff", "--no-wall"],
    });
    expect(out.linuxMissing).toMatchObject({ supported: false, program: "" });
    expect(out.darwin).toMatchObject({ supported: false, program: "", args: [] });
    expect(out.safeBare).toBe(false);
    expect(out.safeAbs).toBe(true);
    expect(out.should.running).toMatchObject({ ok: false, reason: "not_terminal" });
    expect(out.should.notRequested).toMatchObject({ ok: false, reason: "not_requested" });
    expect(out.should.notAuthorized).toMatchObject({ ok: false, reason: "not_authorized" });
    expect(out.should.allowed).toMatchObject({ ok: true, reason: "allowed" });
    expect(out.should.pending).toMatchObject({ ok: false, reason: "pending_recovery" });
    expect(out.should.attempted).toMatchObject({ ok: false, reason: "already_attempted" });
    expect(out.dry).toMatchObject({
      status: "dry_run",
      dryRun: true,
      program: "C:\\Windows\\System32\\shutdown.exe",
      args: ["/s", "/t", "60"],
    });
    expect(out.dryRunnerCalled).toBe(false);
    expect(out.success.status).toBe("requested");
    expect(out.calls).toHaveLength(1);
    expect(out.calls[0]).toMatchObject({
      program: "C:\\Windows\\System32\\shutdown.exe",
      args: ["/s", "/t", "60"],
    });
    expect(out.failed.status).toBe("failed");
    expect(out.failed.error).toContain("[REDACTED]");
    expect(out.failed.error).not.toContain("FAKE_SHUTDOWN_TOKEN_123");
    expect(out.timeout.status).toBe("failed");
    expect(out.timeout.error).toContain("timed out");
    expect(out.missing.status).toBe("unsupported");
    expect(out.missingRunnerCalled).toBe(false);
    expect(out.unsupported.status).toBe("unsupported");
    expect(out.unsupportedRunnerCalled).toBe(false);
  }, 20000);

  it("M4 shutdown persists pending marker and finalReport before invoking runner and never retries", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-direct-shutdown",
        title: "M4 direct shutdown",
        objective: "Persistence order and idempotency",
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: true,
        },
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "done",
          },
        ],
      }).result.status,
    ).toBe(0);
    const statePath = goalStateFile(root, project);
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const goal = state.goals.find(
      (item: any) => item.goalId === "goal-m4-direct-shutdown",
    );
    goal.status = "completed";
    goal.startedAt = "2026-01-01T00:00:00.000Z";
    goal.finishedAt = "2026-01-01T00:01:00.000Z";
    goal.shutdownAuthorizedAt = "2026-01-01T00:00:10.000Z";
    goal.tasks[0].status = "done";
    goal.tasks[0].finishedAt = "2026-01-01T00:01:00.000Z";
    goal.finalReport = {
      reportVersion: 1,
      final: true,
      goalId: goal.goalId,
      status: "completed",
      shutdown: { status: "not_started" },
    };
    fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    const bridgeUrl = pathToFileURL(BRIDGE).href;
    const script = `
import fs from 'node:fs';
const bridge = await import(${JSON.stringify(bridgeUrl)});
const project = ${JSON.stringify(project)};
const statePath = bridge.goalStatePath(project);
const loaded = bridge.readGoalState(project);
const state = loaded.state;
const goal = state.goals.find((item) => item.goalId === "goal-m4-direct-shutdown");
let runnerCalls = 0;
let observed = null;
const options = {
  platform: "win32",
  dryRun: false,
  env: { AISWITCH_COLLAB_SHUTDOWN_DRY_RUN: "0" },
  systemEnv: { SystemRoot: "C:\\\\Windows" },
  existsSync: () => true,
  now: "2026-01-01T00:02:00.000Z",
  runner: () => {
    runnerCalls += 1;
    const current = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const currentGoal = current.goals.find((item) => item.goalId === "goal-m4-direct-shutdown");
    observed = {
      shutdownStatus: currentGoal.shutdown && currentGoal.shutdown.status,
      requestedAt: currentGoal.shutdown && currentGoal.shutdown.requestedAt,
      finalReportStatus: currentGoal.finalReport && currentGoal.finalReport.shutdown && currentGoal.finalReport.shutdown.status,
      hasFinalReport: Boolean(currentGoal.finalReport),
    };
    return { status: 0 };
  },
};
const firstReturn = bridge.maybeRunGoalShutdown(project, state, goal, options);
const afterFirst = JSON.parse(fs.readFileSync(statePath, "utf8"));
const goalAfter = afterFirst.goals.find((item) => item.goalId === "goal-m4-direct-shutdown");
const secondReturn = bridge.maybeRunGoalShutdown(project, afterFirst, goalAfter, options);
const afterSecondCalls = runnerCalls;
goalAfter.shutdown = {
  ...goalAfter.shutdown,
  status: "pending",
  requestedAt: "2026-01-01T00:03:00.000Z",
  finishedAt: null,
  error: "",
};
fs.writeFileSync(statePath, JSON.stringify(afterFirst, null, 2) + "\\n");
const recoveryReturn = bridge.maybeRunGoalShutdown(project, afterFirst, goalAfter, options);
const recoveredState = JSON.parse(fs.readFileSync(statePath, "utf8"));
const recoveredGoal = recoveredState.goals.find((item) => item.goalId === "goal-m4-direct-shutdown");
console.log(JSON.stringify({
  runnerCalls,
  afterSecondCalls,
  observed,
  firstReturn,
  secondReturn,
  recoveryReturn,
  afterFirstShutdown: goalAfter.shutdown,
  recoveredShutdown: recoveredGoal.shutdown,
  recoveredFinalStatus: recoveredGoal.finalReport && recoveredGoal.finalReport.shutdown && recoveredGoal.finalReport.shutdown.status,
}));
`;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        encoding: "utf8",
        cwd: project,
        env: { ...env, AISWITCH_COLLAB_DIR: root },
        windowsHide: true,
      },
    );
    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout);
    expect(out.runnerCalls).toBe(1);
    expect(out.afterSecondCalls).toBe(1);
    expect(out.observed).toEqual({
      shutdownStatus: "pending",
      requestedAt: "2026-01-01T00:02:00.000Z",
      finalReportStatus: "pending",
      hasFinalReport: true,
    });
    expect(out.firstReturn).toBe(true);
    expect(out.secondReturn).toBe(false);
    expect(out.recoveryReturn).toBe(false);
    expect(out.afterFirstShutdown.program).toBe(
      "C:\\Windows\\System32\\shutdown.exe",
    );
    expect(out.afterFirstShutdown.args).toEqual(["/s", "/t", "60"]);
    expect(out.recoveredShutdown.status).toBe("failed");
    expect(out.recoveredShutdown.recoveredFromPending).toBe(true);
    expect(out.recoveredFinalStatus).toBe("failed");
  }, 25000);

  it("M4 goal advance rejects --allow-shutdown without writing authorization", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-advance-flag",
        title: "M4 advance flag",
        objective: "Only goal start may authorize shutdown",
        stopPolicy: {
          pendingAtDeadline: "skip",
          waitForRunning: true,
          shutdown: true,
        },
        tasks: [
          {
            taskId: "t1",
            role: "explore",
            tier: "T0",
            allowedPaths: ["docs/**"],
            acceptance: "done",
          },
        ],
      }).result.status,
    ).toBe(0);
    const stateBefore = fs.readFileSync(goalStateFile(root, project), "utf8");
    const rejected = runBridge(
      root,
      [
        "goal",
        "advance",
        "--project",
        project,
        "--goal-id",
        "goal-m4-advance-flag",
        "--allow-shutdown",
      ],
      env,
    );
    expect(rejected.result.status).toBe(2);
    expect(rejected.json.code).toBe("GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START");
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      stateBefore,
    );
    const state = readGoalStateFile(root, project);
    expect(
      state.goals.find((item: any) => item.goalId === "goal-m4-advance-flag")
        .shutdownAuthorizedAt,
    ).toBeUndefined();
    const start = runBridge(
      root,
      [
        "goal",
        "start",
        "--project",
        project,
        "--goal-id",
        "goal-m4-advance-flag",
      ],
      env,
    );
    expect(start.result.status).toBe(0);
    const goal = await waitForGoal(
      root,
      project,
      "goal-m4-advance-flag",
      (item) => item.status === "completed",
    );
    expect(goal.shutdownAuthorizedAt).toBeUndefined();
    expect(goal.shutdown.status).toBe("not_authorized");
    expect(goal.finalReport.shutdown.status).toBe("not_authorized");
  }, 20000);

  it("M4 goal status deep-redacts sensitive task fields without mutating stored state", async () => {
    const { root, project, env } = makeWorkspace();
    expect(
      createGoal(root, project, env, {
        goalId: "goal-m4-status-redact",
        title: "M4 status redaction",
        objective: "Status output redacts sensitive fields",
        tasks: [
          {
            taskId: "t1",
            role: "coder-backend",
            tier: "T2",
            allowedPaths: ["src-tauri/**"],
            acceptance: "redact status",
          },
        ],
      }).result.status,
    ).toBe(0);
    const state = readGoalStateFile(root, project);
    const goal = state.goals.find(
      (item: any) => item.goalId === "goal-m4-status-redact",
    );
    goal.objective =
      "objective token=FAKE_STATUS_OBJ_VALUE_123 Bearer obj.secret.value";
    goal.status = "completed";
    goal.finishedAt = new Date().toISOString();
    const task = goal.tasks[0];
    task.status = "done";
    task.summary =
      "summary token=FAKE_STATUS_SUMMARY_VALUE_456 Bearer bearer.secret sk-abcdefghijk";
    task.error = "error api_key=FAKE_STATUS_ERROR_VALUE_789";
    task.verification = {
      status: "passed",
      verdict: "PASS",
      reason: "reason secret=FAKE_STATUS_VERIFY_VALUE_111",
      summary: "verify sk-abcdefghijk",
      round: 0,
      logPath: "C:/logs/verify.log",
      finishedAt: new Date().toISOString(),
    };
    task.review = {
      status: "passed",
      verdict: "PASS",
      isolated: true,
      reason: "Bearer review.secret.value",
      summary: "review token=FAKE_STATUS_REVIEW_VALUE_222",
      round: 0,
      logPath: "C:/logs/review.log",
      finishedAt: new Date().toISOString(),
    };
    task.decision = {
      required: true,
      automatic: true,
      reason:
        "decision api_key=FAKE_STATUS_DECISION_VALUE_333 token=FAKE_STATUS_DTOKEN_VALUE_444",
      round: 0,
      maxRounds: 1,
      source: "verifier",
      verdict: "PASS",
    };
    fs.writeFileSync(
      goalStateFile(root, project),
      `${JSON.stringify(state, null, 2)}\n`,
      "utf8",
    );
    const stateBefore = fs.readFileSync(goalStateFile(root, project), "utf8");
    const status = runBridge(
      root,
      [
        "goal",
        "status",
        "--project",
        project,
        "--goal-id",
        "goal-m4-status-redact",
      ],
      env,
    );
    expect(status.result.status).toBe(0);
    const output = JSON.stringify(status.json);
    for (const secret of [
      "FAKE_STATUS_RAW_SECRET_123",
      "FAKE_STATUS_OBJ_VALUE_123",
      "obj.secret.value",
      "FAKE_STATUS_SUMMARY_VALUE_456",
      "bearer.secret",
      "sk-abcdefghijk",
      "FAKE_STATUS_ERROR_VALUE_789",
      "FAKE_STATUS_VERIFY_VALUE_111",
      "FAKE_STATUS_REVIEW_VALUE_222",
      "FAKE_STATUS_DECISION_VALUE_333",
      "FAKE_STATUS_DTOKEN_VALUE_444",
      "review.secret.value",
    ]) {
      expect(output).not.toContain(secret);
    }
    const statusTask = status.json.goal.tasks[0];
    expect(statusTask.summary).toContain("[REDACTED]");
    expect(statusTask.error).toContain("[REDACTED]");
    expect(statusTask.verification).toMatchObject({
      status: "passed",
      verdict: "PASS",
      round: 0,
      logPath: "C:/logs/verify.log",
    });
    expect(statusTask.verification.reason).toContain("[REDACTED]");
    expect(statusTask.review).toMatchObject({
      status: "passed",
      verdict: "PASS",
      isolated: true,
      logPath: "C:/logs/review.log",
    });
    expect(statusTask.review.reason).toContain("[REDACTED]");
    expect(statusTask.decision).toMatchObject({
      required: true,
      automatic: true,
      source: "verifier",
      verdict: "PASS",
    });
    expect(statusTask.decision.reason).toContain("[REDACTED]");
    expect(status.json.tasks[0].summary).toContain("[REDACTED]");
    expect(fs.readFileSync(goalStateFile(root, project), "utf8")).toBe(
      stateBefore,
    );
  }, 20000);

});
