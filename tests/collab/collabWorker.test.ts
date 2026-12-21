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
const argsLog = process.env.MOCK_PI_ARGS_LOG;
if (argsLog) fs.appendFileSync(argsLog, JSON.stringify({ args }) + '\\n');
const task = args[args.length - 1] || '';
const sleepMs = Number(process.env.MOCK_PI_SLEEP_MS || 0);
if (sleepMs > 0) await new Promise((resolve) => setTimeout(resolve, sleepMs));
if (task.includes('TASK_FAIL')) {
  console.error('MOCK_PI_FAILURE: boom');
  process.exit(7);
}
console.log('MOCK_PI_COMPLETED');
console.log('TASK_ECHO:' + task.trim().replace(/\\s+/g, ' '));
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
  ]) {
    delete env[key];
  }
  env.AISWITCH_COLLAB_DIR = root;
  env.AISWITCH_PI_CLI = mockPi;
  return { root, project, mockPi, mockWake, env };
}

function projectKey(project: string) {
  return crypto
    .createHash("sha1")
    .update(path.resolve(project).toLowerCase())
    .digest("hex")
    .slice(0, 24);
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
    expect(busy.result.status).not.toBe(0);
    expect(busy.json.ok).toBe(false);
    expect(busy.json.code).toBe("PROJECT_BUSY");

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
  });

  it("enforces one exclusive worker per project while allowing parallel read-only roles", async () => {
    const { root, project, env } = makeWorkspace();
    const argsLog = path.join(root, "pi-args.log");
    env.MOCK_PI_SLEEP_MS = "1200";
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
    expect(duplicateExplore.json.ok).toBe(false);
    expect(duplicateExplore.json.code).toBe("PROJECT_BUSY");

    await Promise.all([
      waitForTerminal(root, project, writer.json.jobId),
      waitForTerminal(root, project, explore.json.jobId),
      waitForTerminal(root, project, reviewer.json.jobId),
    ]);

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
    expect(toolsFor("explore")).toBe("read,grep,find,ls");
    expect(toolsFor("reviewer")).toBe("read,grep,find,ls");
  });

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
    env.MOCK_PI_SLEEP_MS = "700";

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
    expect(busySameRole.result.status).not.toBe(0);
    expect(busySameRole.json.code).toBe("PROJECT_BUSY");

    const builderBusy = send(
      root,
      project,
      ["--role", "builder", "--prompt", "TASK_OK builder", "--no-wake"],
      env,
    );
    expect(builderBusy.result.status).not.toBe(0);
    expect(builderBusy.json.code).toBe("PROJECT_BUSY");

    const coderDone = await waitForTerminal(root, project, coder.json.jobId);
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
    expect(coderDone.state.runs).toBe(3);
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
  });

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
    expect(listed.json.roles).toEqual([
      {
        name: "architect",
        description: "Plan architecture v2.",
        prompt: "ROLE_PROMPT_ARCHITECT_V2",
        access: "read-only",
      },
    ]);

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
    expect(broken.result.status).toBe(0);
    const brokenDone = await waitForTerminal(root, project, broken.json.jobId);
    expect(brokenDone.job.roleSource).toBe("fallback");
    expect(brokenDone.job.accessMode).toBe("read-only");
    expect(brokenDone.job.rolePrompt).toBe("");
    expect(brokenDone.job.tools).toBe("read,grep,find,ls");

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
    expect(toolsForLast(calls[1] ?? [])).toBe("read,grep,find,ls");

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
    expect(rebelWhileCoder.result.status).not.toBe(0);
    expect(rebelWhileCoder.json.code).toBe("PROJECT_BUSY");
    await waitForTerminal(root, project, coder.json.jobId);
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
