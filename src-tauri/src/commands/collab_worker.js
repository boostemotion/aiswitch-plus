#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const root = process.env.AISWITCH_COLLAB_DIR
  ? path.resolve(process.env.AISWITCH_COLLAB_DIR)
  : path.join(os.homedir(), ".aiswitch-collab");
const configPath = path.join(root, "config.json");
const projectDir = path.join(root, "projects");
const jobsDir = path.join(root, "jobs");
const logsDir = path.join(root, "logs");
const locksDir = path.join(root, "locks");
const MAX_SUMMARY_CHARS = 1200;
const MAX_WAKE_SUMMARY_CHARS = 500;
const MAX_ERROR_CHARS = 2000;
const MAX_CAPTURE_CHARS = 256 * 1024;
const DEFAULT_WAKE_TIMEOUT_MS = 120000;
const QUEUED_LOCK_GRACE_MS = 15000;
const DEFAULT_ROLE = "coder";
const defaultConfig = {
  provider: "com",
  model: "deepseek/deepseek-v4.1-flash",
  thinking: "high",
  role: "coder",
  piCli: "",
  piAgentDir: "",
  tools: "read,grep,find,ls,bash,powershell,edit,write",
};

function ensureDirs() {
  for (const dir of [projectDir, jobsDir, logsDir, locksDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadConfig() {
  ensureDirs();
  try {
    return {
      ...defaultConfig,
      ...JSON.parse(fs.readFileSync(configPath, "utf8")),
    };
  } catch {
    return { ...defaultConfig };
  }
}

function saveConfig(config) {
  ensureDirs();
  writeJsonFile(configPath, config);
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(file, { force: true });
    fs.renameSync(tmp, file);
  }
}

function pickArg(args, name, fallback = "") {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined
    ? args[index + 1]
    : fallback;
}

function hasFlag(args, name) {
  return args.includes(name);
}

function normalizeProject(value) {
  return path.resolve(value || process.cwd());
}

function projectKey(project) {
  return crypto
    .createHash("sha1")
    .update(project.toLowerCase())
    .digest("hex")
    .slice(0, 24);
}

function parseRole(value, fallback = DEFAULT_ROLE) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!raw) return { ok: true, role: fallback };
  const valid = raw.length <= 32 && /^[a-z0-9][a-z0-9_-]*$/.test(raw);
  if (!valid) {
    return {
      ok: false,
      error: `Invalid role: ${value}. Use a safe slug like coder, builder, or verifier.`,
    };
  }
  return { ok: true, role: raw };
}

function roleOrDefault(value, fallback = DEFAULT_ROLE) {
  const parsed = parseRole(value, fallback);
  return parsed.ok ? parsed.role : fallback;
}

function projectRoleBase(project, role) {
  const key = projectKey(project);
  return role === DEFAULT_ROLE ? key : `${key}.${role}`;
}

function statePath(project, role = DEFAULT_ROLE) {
  return path.join(projectDir, projectRoleBase(project, role) + ".json");
}

function jobPath(jobId) {
  return path.join(jobsDir, path.basename(String(jobId || "")) + ".json");
}

function lockPath(project, role = DEFAULT_ROLE) {
  return path.join(locksDir, projectRoleBase(project, role) + ".lock");
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readState(project, role = DEFAULT_ROLE) {
  return readJsonFile(statePath(project, role));
}

function writeState(project, role, state) {
  writeJsonFile(statePath(project, role), state);
}

function updateState(project, role, patch) {
  const current = readState(project, role) || {};
  const next = { ...current, ...patch };
  writeState(project, role, next);
  return next;
}

function readJob(jobId) {
  if (!jobId) return null;
  return readJsonFile(jobPath(jobId));
}

function writeJob(job) {
  writeJsonFile(jobPath(job.id), job);
}

function updateJob(jobId, patch) {
  const current = readJob(jobId);
  if (!current) return null;
  const next = { ...current, ...patch };
  writeJob(next);
  return next;
}

function resolvePiCli(config) {
  const candidates = [
    process.env.AISWITCH_PI_CLI,
    config.piCli,
    path.join(
      process.env.APPDATA || "",
      "npm",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js",
    ),
    path.join(
      os.homedir(),
      "AppData",
      "Roaming",
      "npm",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js",
    ),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || "";
}

function resolvePiAgentDir(config) {
  const candidates = [
    process.env.PI_CODING_AGENT_DIR,
    config.piAgentDir,
    path.join(os.homedir(), ".pi", "agent"),
  ].filter(Boolean);
  return (
    candidates.find((candidate) => fs.existsSync(candidate)) ||
    candidates[0] ||
    ""
  );
}

function normalizeState(project, role, current, config) {
  const source = current || {};
  return {
    version: source.version || 1,
    project: source.project || project,
    role: source.role || role || DEFAULT_ROLE,
    sessionId: source.sessionId || crypto.randomUUID(),
    provider: source.provider || config.provider,
    model: source.model || config.model,
    thinking: source.thinking || config.thinking,
    runs: Number.isFinite(source.runs) ? source.runs : 0,
    createdAt: source.createdAt || new Date().toISOString(),
    lastUsedAt: source.lastUsedAt ?? null,
    lastStatus: source.lastStatus || "new",
    lastError: source.lastError || "",
    lastJobId: source.lastJobId || "",
    lastSummary: source.lastSummary || "",
    lastLogPath: source.lastLogPath || "",
    wakeStatus: source.wakeStatus || "",
    wakeAgent: source.wakeAgent || "",
    wakeError: source.wakeError || "",
    ...source,
  };
}

function sessionIdFor(project, role, config) {
  const current = readState(project, role);
  if (current && current.sessionId) {
    return normalizeState(project, role, current, config);
  }
  const state = normalizeState(project, role, null, config);
  writeState(project, role, state);
  return state;
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function truncateText(value, maxChars) {
  const text = String(value ?? "").trim();
  if (text.length <= maxChars) return text;
  const suffix = "… [truncated]";
  return (
    text.slice(0, Math.max(0, maxChars - suffix.length)).trimEnd() + suffix
  );
}

function capCapture(current, chunk) {
  if (current.length >= MAX_CAPTURE_CHARS) return current;
  return (current + chunk).slice(0, MAX_CAPTURE_CHARS);
}

function makeJobId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

function isProcessAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function readLock(project, role = DEFAULT_ROLE) {
  return readJsonFile(lockPath(project, role));
}

function isLockStale(lock, project, role = DEFAULT_ROLE) {
  if (!lock || typeof lock !== "object") return true;
  if (isProcessAlive(lock.pid)) return false;
  if (lock.jobId) {
    const job = readJob(lock.jobId);
    if (
      job &&
      job.project === project &&
      roleOrDefault(job.role) === role &&
      job.status === "queued"
    ) {
      const createdAt = Date.parse(job.createdAt || lock.acquiredAt || "");
      if (
        Number.isFinite(createdAt) &&
        Date.now() - createdAt < QUEUED_LOCK_GRACE_MS
      ) {
        return false;
      }
    }
  }
  return true;
}

function removeStaleLock(project, role = DEFAULT_ROLE) {
  const file = lockPath(project, role);
  const lock = readLock(project, role);
  if (lock && !isLockStale(lock, project, role)) return false;
  if (!lock) {
    try {
      const stat = fs.statSync(file);
      if (Date.now() - stat.mtimeMs < QUEUED_LOCK_GRACE_MS) return false;
    } catch {
      return true;
    }
  }
  fs.rmSync(file, { force: true });
  return true;
}

function acquireLock(project, role, jobId, options = {}) {
  ensureDirs();
  const file = lockPath(project, role);
  const takeover = Boolean(options.takeover);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx");
      const lock = {
        jobId,
        pid: process.pid,
        project,
        role,
        acquiredAt: new Date().toISOString(),
      };
      fs.writeFileSync(fd, JSON.stringify(lock, null, 2) + "\n", "utf8");
      fs.closeSync(fd);
      return { ok: true, lock };
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      const existing = readLock(project, role);
      if (takeover && existing && existing.jobId === jobId) {
        const lock = {
          ...existing,
          pid: process.pid,
          role,
          acquiredAt: existing.acquiredAt || new Date().toISOString(),
          runnerStartedAt: new Date().toISOString(),
        };
        writeJsonFile(file, lock);
        return { ok: true, lock };
      }
      if (removeStaleLock(project, role)) continue;
      return { ok: false, owner: existing };
    }
  }
  return { ok: false, owner: readLock(project, role) };
}

function releaseLock(project, role, jobId) {
  const file = lockPath(project, role);
  const lock = readLock(project, role);
  if (lock && lock.jobId && lock.jobId !== jobId) return false;
  fs.rmSync(file, { force: true });
  return true;
}

function projectIsBusy(project, role = DEFAULT_ROLE) {
  const lock = readLock(project, role);
  if (!lock) return false;
  if (isLockStale(lock, project, role)) {
    fs.rmSync(lockPath(project, role), { force: true });
    return false;
  }
  return true;
}

function detectMainAgent(env = process.env) {
  const first = (...values) => {
    for (const value of values) {
      const trimmed = typeof value === "string" ? value.trim() : "";
      if (trimmed) return trimmed;
    }
    return "";
  };
  const codex = first(env.CODEX_SESSION_ID, env.CODEX_THREAD_ID);
  if (codex) return { agent: "codex", sessionId: codex };
  const claude = first(env.CLAUDE_CODE_SESSION_ID, env.CLAUDE_SESSION_ID);
  if (claude) return { agent: "claude", sessionId: claude };
  const opencode = first(env.OPENCODE_SESSION_ID);
  if (opencode) return { agent: "opencode", sessionId: opencode };
  return null;
}

function commandExtensions(env) {
  return String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean);
}

function unwrapWindowsShim(file) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(file)) return file;
  try {
    const content = fs.readFileSync(file, "utf8");
    const match = content.match(
      /["']?(?:%dp0%|%~dp0)[\\/]+([^"\r\n]+?\.exe)["']?/i,
    );
    if (!match) return file;
    const target = path.resolve(
      path.dirname(file),
      match[1].replace(/[\\/]+/g, path.sep),
    );
    return fs.existsSync(target) && fs.statSync(target).isFile()
      ? target
      : file;
  } catch {
    return file;
  }
}

function resolveCommand(command, env = process.env) {
  const raw = String(command || "").trim();
  if (!raw) return "";
  const hasDirectory =
    path.isAbsolute(raw) || raw.includes("/") || raw.includes("\\");
  const dirs = hasDirectory
    ? [""]
    : String(env.PATH || env.Path || "")
        .split(path.delimiter)
        .filter(Boolean);
  const names = [];
  if (process.platform === "win32" && !path.extname(raw)) {
    for (const extension of commandExtensions(env)) {
      names.push(raw + extension.toLowerCase());
    }
    names.push(raw);
  } else {
    names.push(raw);
  }
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = hasDirectory
        ? name
        : path.join(dir.replace(/^"|"$/g, ""), name);
      try {
        if (fs.statSync(candidate).isFile())
          return unwrapWindowsShim(candidate);
      } catch {
        // Continue searching PATH.
      }
    }
  }
  return raw;
}

function quoteCmdToken(value) {
  const raw = String(value);
  if (!/[\s"&|<>^()%!]/.test(raw)) return raw;
  return '"' + raw.replace(/"/g, '""') + '"';
}

function wrapCommand(command, args, env = process.env, options = {}) {
  const resolved = resolveCommand(command, env);
  if (/\.[cm]?js$/i.test(resolved) && fs.existsSync(resolved)) {
    return { command: process.execPath, args: [resolved, ...args] };
  }
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved)) {
    if (options.allowCmdShell === false) return null;
    const line = [resolved, ...args].map(quoteCmdToken).join(" ");
    return {
      command: env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", '"' + line + '"'],
    };
  }
  return { command: resolved, args };
}

function validSessionId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]+$/.test(value);
}

function buildWakeInvocation(
  agent,
  sessionId,
  promptOrEnv = "",
  maybeEnv = process.env,
) {
  if (!validSessionId(sessionId)) return null;
  const prompt = typeof promptOrEnv === "string" ? promptOrEnv : "";
  const env =
    promptOrEnv && typeof promptOrEnv === "object" ? promptOrEnv : maybeEnv;
  if (agent === "codex") {
    const cli = env.CODEX_CLI_PATH || env.AISWITCH_CODEX_CLI || "codex";
    const wrapped = wrapCommand(
      cli,
      ["queue", "--thread", sessionId, "--message", prompt, "--resume"],
      env,
      { allowCmdShell: false },
    );
    return wrapped ? { ...wrapped, input: null } : null;
  }
  if (agent === "claude") {
    const cli = env.CLAUDE_CLI_PATH || env.AISWITCH_CLAUDE_CLI || "claude";
    const wrapped = wrapCommand(cli, ["--resume", sessionId, "--print"], env);
    return wrapped ? { ...wrapped, input: prompt } : null;
  }
  if (agent === "opencode") {
    const cli =
      env.OPENCODE_CLI_PATH || env.AISWITCH_OPENCODE_CLI || "opencode";
    const wrapped = wrapCommand(cli, ["run", "--session", sessionId], env);
    return wrapped ? { ...wrapped, input: prompt } : null;
  }
  return null;
}

function buildWakePrompt({ job, summary, logPath }) {
  const status = job.status === "done" ? "done" : "failed";
  const shortSummary = truncateText(
    summary ||
      (status === "done" ? "Pi worker completed." : "Pi worker failed."),
    MAX_WAKE_SUMMARY_CHARS,
  );
  return [
    "[aiswitch-collab] Worker completion event — this is not a new user task.",
    `Job ${job.id} for ${job.project} finished: ${status}.`,
    `Worker summary: ${shortSummary}`,
    `Full log: ${logPath}`,
    "Only report done/failed and this worker summary to the user. Do not read source or diffs, do not review the implementation, do not rerun tests, and do not modify files unless the user explicitly asks later. Do not treat this event as a new user request.",
  ].join("\n");
}

function buildPiTask(task) {
  return `${task}\n\n---\n[aiswitch-collab worker] Complete the task above, run the necessary checks, and finish with a concise summary of what changed and what you verified. Do not dump full logs.`;
}

function buildPiArgs(job) {
  const args = [
    job.piCli,
    "--session-id",
    job.sessionId,
    "--name",
    "AIswitch Pi Coder",
    "--provider",
    job.provider,
    "--model",
    job.model,
    "--thinking",
    job.thinking,
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--tools",
    job.tools,
    "--print",
    "--",
    buildPiTask(job.task),
  ];
  if (job.piAgentDir) args.splice(1, 0, "--agent-dir", job.piAgentDir);
  return args;
}

function buildJobSummary({ success, code, signal, stdout, stderr, error }) {
  const primary = success
    ? stdout.trim() || stderr.trim()
    : stderr.trim() ||
      stdout.trim() ||
      (error && (error.message || String(error)));
  if (primary) return truncateText(primary, MAX_SUMMARY_CHARS);
  if (success) return "Pi worker completed.";
  return truncateText(
    `Pi worker failed (exit ${code ?? "null"}${signal ? `, signal ${signal}` : ""}).`,
    MAX_SUMMARY_CHARS,
  );
}

function buildJobError({ success, code, signal, stdout, stderr, error }) {
  if (success) return "";
  const detail = [
    error && (error.message || String(error)),
    stderr.trim(),
    stdout.trim(),
  ]
    .filter(Boolean)
    .join("\n");
  return truncateText(
    detail ||
      `Pi worker exited with code ${code ?? "null"}${signal ? ` (${signal})` : ""}`,
    MAX_ERROR_CHARS,
  );
}

function writeLog(stream, text) {
  if (!stream || !text) return;
  try {
    stream.write(text);
  } catch {
    // Logging failure must not turn a completed job into a crash.
  }
}

function runWake(job, summary, logPath, env) {
  const prompt = buildWakePrompt({ job, summary, logPath });
  const invocation = buildWakeInvocation(
    job.mainAgent,
    job.mainSessionId,
    prompt,
    env,
  );
  if (!invocation) {
    return {
      ok: false,
      error: job.mainSessionId
        ? "Main agent wake command is unavailable or the session id is invalid."
        : "Main agent session id is unavailable.",
      stdout: "",
      stderr: "",
    };
  }
  const rawTimeout = Number(env.AISWITCH_COLLAB_WAKE_TIMEOUT_MS);
  const timeout =
    Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : DEFAULT_WAKE_TIMEOUT_MS;
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: job.project,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout,
    input: invocation.input ?? undefined,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  if (result.error) {
    const timedOut = result.error.code === "ETIMEDOUT";
    return {
      ok: false,
      error: timedOut
        ? "Wake command timed out after " + timeout + "ms"
        : "Wake command failed: " +
          (result.error.message || String(result.error)),
      stdout,
      stderr,
    };
  }
  if (result.status !== 0) {
    const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
    return {
      ok: false,
      error: truncateText(
        detail || "Wake command exited with code " + (result.status ?? "null"),
        1000,
      ),
      stdout,
      stderr,
    };
  }
  return { ok: true, error: "", stdout, stderr };
}

async function executePiJob(job, logStream) {
  return await new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let child;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, stdout, stderr });
    };
    try {
      child = spawn(process.execPath, buildPiArgs(job), {
        cwd: job.project,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR:
            job.piAgentDir || process.env.PI_CODING_AGENT_DIR || "",
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish({ code: null, signal: null, error });
      return;
    }
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout = capCapture(stdout, text);
      writeLog(logStream, text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr = capCapture(stderr, text);
      writeLog(logStream, text);
    });
    child.on("error", (error) => finish({ code: null, signal: null, error }));
    child.on("close", (code, signal) => finish({ code, signal, error: null }));
  });
}

async function finalizeJob(job, result, logStream) {
  const success = !result.error && result.code === 0;
  const status = success ? "done" : "failed";
  const summary = buildJobSummary({ ...result, success });
  const errorText = buildJobError({ ...result, success });
  const finishedAt = new Date().toISOString();
  const wakeAgent = job.mainAgent || "";
  const canWake = !job.noWake && Boolean(job.mainAgent && job.mainSessionId);
  let wakeStatus = job.noWake ? "skipped" : canWake ? "pending" : "unavailable";
  let wakeError = job.noWake
    ? ""
    : canWake
      ? ""
      : "Main agent session not detected at dispatch time.";

  const completedJob = {
    ...job,
    status,
    exitCode: result.code ?? null,
    signal: result.signal ?? null,
    error: errorText,
    summary,
    logPath: job.logPath,
    finishedAt,
    updatedAt: finishedAt,
    wakeStatus,
    wakeAgent,
    wakeError,
    wakeFinishedAt: null,
  };

  // Persist the Pi result before invoking the main agent. A slow or failed
  // wake command must never hide or roll back a completed worker task.
  const role = roleOrDefault(job.role);
  writeJob(completedJob);
  updateState(job.project, role, {
    lastJobId: job.id,
    lastStatus: status,
    lastError: errorText,
    lastSummary: summary,
    lastLogPath: job.logPath,
    wakeStatus,
    wakeAgent,
    wakeError,
  });

  if (wakeStatus !== "pending") return completedJob;

  let wake;
  try {
    wake = runWake({ ...job, status }, summary, job.logPath, process.env);
  } catch (error) {
    wake = {
      ok: false,
      error: error?.message || String(error),
      stdout: "",
      stderr: "",
    };
  }
  const wakeFinishedAt = new Date().toISOString();
  wakeError = wake.ok
    ? ""
    : truncateText(wake.error || "Wake command failed", 1000);
  wakeStatus = wake.ok ? "success" : "failed";
  if (wake.stdout)
    writeLog(logStream, "\n[wake stdout]\n" + wake.stdout + "\n");
  if (wake.stderr)
    writeLog(logStream, "\n[wake stderr]\n" + wake.stderr + "\n");
  if (!success) {
    writeLog(
      logStream,
      "\n[wake] job failed; wake reported failure to " + wakeAgent + "\n",
    );
  }

  const finishedJob = {
    ...completedJob,
    wakeStatus,
    wakeError,
    wakeFinishedAt,
    updatedAt: wakeFinishedAt,
  };
  writeJob(finishedJob);
  updateState(job.project, role, {
    wakeStatus,
    wakeAgent,
    wakeError,
  });
  return finishedJob;
}

async function runJob(project, jobId) {
  const storedJob = readJob(jobId);
  if (!storedJob) {
    console.error("Job not found: " + jobId);
    return 2;
  }
  const role = roleOrDefault(storedJob.role);
  const job = { ...storedJob, role };
  const lock = acquireLock(project, role, job.id, { takeover: true });
  if (!lock.ok) {
    const message = `Project is busy with another job (${lock.owner?.jobId || "unknown"}) for role ${role}.`;
    const failedAt = new Date().toISOString();
    const failed = {
      ...job,
      status: "failed",
      error: message,
      summary: message,
      finishedAt: failedAt,
      updatedAt: failedAt,
      wakeStatus: job.noWake ? "skipped" : "unavailable",
      wakeAgent: job.mainAgent || "",
      wakeError: job.noWake ? "" : message,
    };
    writeJob(failed);
    return 1;
  }

  let logStream = null;
  try {
    const startedAt = new Date().toISOString();
    updateJob(job.id, { status: "running", startedAt, updatedAt: startedAt });
    updateState(project, role, { lastJobId: job.id, lastStatus: "running" });
    fs.mkdirSync(path.dirname(job.logPath), { recursive: true });
    logStream = fs.createWriteStream(job.logPath, { flags: "a" });
    logStream.on("error", () => {});
    writeLog(
      logStream,
      `[${startedAt}] aiswitch-collab job ${job.id}\n[project] ${job.project}\n[role] ${role}\n[session] ${job.sessionId}\n`,
    );

    let result;
    try {
      result = await executePiJob(job, logStream);
    } catch (error) {
      result = {
        code: null,
        signal: null,
        error,
        stdout: "",
        stderr: "",
      };
    }
    await finalizeJob(job, result, logStream);
    if (!result.error && result.code === 0) return 0;
    return result.code || 1;
  } catch (error) {
    const message = truncateText(
      error?.stack || error?.message || String(error),
      MAX_ERROR_CHARS,
    );
    const failedAt = new Date().toISOString();
    const failed = {
      ...job,
      status: "failed",
      error: message,
      summary: truncateText(message, MAX_SUMMARY_CHARS),
      logPath: job.logPath,
      finishedAt: failedAt,
      updatedAt: failedAt,
      wakeStatus: job.noWake
        ? "skipped"
        : job.mainAgent
          ? "failed"
          : "unavailable",
      wakeAgent: job.mainAgent || "",
      wakeError: job.noWake ? "" : message,
    };
    writeJob(failed);
    updateState(project, role, {
      lastJobId: job.id,
      lastStatus: "failed",
      lastError: message,
      lastSummary: failed.summary,
      lastLogPath: job.logPath,
      wakeStatus: failed.wakeStatus,
      wakeAgent: failed.wakeAgent,
      wakeError: failed.wakeError,
    });
    return 1;
  } finally {
    if (logStream) {
      await new Promise((resolve) => logStream.end(resolve));
    }
    releaseLock(project, role, job.id);
  }
}

async function waitForJob(jobId, timeoutMs = 120000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const job = readJob(jobId);
    if (job && (job.status === "done" || job.status === "failed")) return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return readJob(jobId);
}

function sendError(project, role, message, code = "DISPATCH_FAILED") {
  printJson({ ok: false, project, role, error: message, code });
  return 2;
}

async function send(project, options) {
  const role = roleOrDefault(options.role);
  const config = loadConfig();
  const piCli = resolvePiCli(config);
  if (!piCli) {
    return sendError(
      project,
      role,
      "Pi CLI not found. Install Pi or set AISWITCH_PI_CLI.",
      "PI_CLI_MISSING",
    );
  }
  let task = "";
  try {
    task = options.taskFile
      ? fs.readFileSync(path.resolve(options.taskFile), "utf8")
      : options.prompt;
  } catch (error) {
    return sendError(
      project,
      role,
      `Unable to read task file: ${error.message || String(error)}`,
      "TASK_READ_FAILED",
    );
  }
  if (!task || !task.trim()) {
    return sendError(
      project,
      role,
      "No task provided. Use --task-file <file> or --prompt <text>.",
      "TASK_REQUIRED",
    );
  }

  const jobId = makeJobId();
  const lock = acquireLock(project, role, jobId);
  if (!lock.ok) {
    printJson({
      ok: false,
      project,
      role,
      code: "PROJECT_BUSY",
      error: `Project is busy with another job (${lock.owner?.jobId || "unknown"}) for role ${role}.`,
      busyJobId: lock.owner?.jobId || "",
    });
    return 1;
  }

  let job = null;
  try {
    const state = sessionIdFor(project, role, config);
    const piAgentDir = resolvePiAgentDir(config);
    const configValue = (value, fallback) =>
      typeof value === "string" && value.trim() ? value.trim() : fallback;
    const provider = configValue(config.provider, defaultConfig.provider);
    const model = configValue(config.model, defaultConfig.model);
    const thinking = configValue(config.thinking, defaultConfig.thinking);
    const main = detectMainAgent(process.env);
    const noWake = Boolean(options.noWake);
    const wakeStatus = noWake ? "skipped" : main ? "pending" : "unavailable";
    const wakeError = noWake
      ? ""
      : main
        ? ""
        : "Main agent session not detected at dispatch time.";
    const now = new Date().toISOString();
    const logPath = path.join(
      logsDir,
      `${projectRoleBase(project, role)}-${jobId}.log`,
    );
    job = {
      id: jobId,
      project,
      role,
      sessionId: state.sessionId,
      status: "queued",
      task,
      provider,
      model,
      thinking,
      tools: config.tools,
      piCli,
      piAgentDir,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      signal: null,
      summary: "",
      error: "",
      logPath,
      noWake,
      mainAgent: main?.agent || "",
      mainSessionId: main?.sessionId || "",
      wakeStatus,
      wakeAgent: main?.agent || "",
      wakeError,
      wakeFinishedAt: null,
    };
    writeJob(job);
    if (state.sessionId) {
      // State may have been created by sessionIdFor just above.
      const current = readState(project, role) || state;
      writeState(project, role, {
        ...normalizeState(project, role, current, config),
        role,
        provider,
        model,
        thinking,
        runs: (Number.isFinite(current.runs) ? current.runs : 0) + 1,
        lastUsedAt: now,
        lastJobId: jobId,
        lastStatus: "queued",
        lastError: "",
        lastSummary: "",
        lastLogPath: logPath,
        wakeStatus,
        wakeAgent: main?.agent || "",
        wakeError,
      });
    }

    const child = spawn(
      process.execPath,
      [SCRIPT_PATH, "run-job", "--project", project, "--job", jobId],
      {
        cwd: project,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR:
            piAgentDir || process.env.PI_CODING_AGENT_DIR || "",
        },
        detached: true,
        windowsHide: true,
        stdio: "ignore",
      },
    );
    child.on("error", (error) => {
      const failedAt = new Date().toISOString();
      const message = `Failed to launch background worker: ${error.message || String(error)}`;
      const currentJob = readJob(jobId) || job;
      writeJob({
        ...currentJob,
        status: "failed",
        error: message,
        summary: message,
        finishedAt: failedAt,
        updatedAt: failedAt,
        wakeStatus: currentJob.noWake ? "skipped" : "failed",
        wakeAgent: currentJob.mainAgent || "",
        wakeError: currentJob.noWake ? "" : message,
      });
      updateState(project, role, {
        lastJobId: jobId,
        lastStatus: "failed",
        lastError: message,
        lastSummary: message,
        lastLogPath: logPath,
        wakeStatus: currentJob.noWake ? "skipped" : "failed",
        wakeAgent: currentJob.mainAgent || "",
        wakeError: currentJob.noWake ? "" : message,
      });
      releaseLock(project, role, jobId);
    });
    child.unref();

    if (options.wait) {
      const finished = await waitForJob(jobId, options.waitTimeoutMs || 120000);
      printJson(
        finished || { ok: false, error: "Job result unavailable", jobId },
      );
      return finished && finished.status === "done" ? 0 : 1;
    }

    printJson({
      ok: true,
      dispatched: true,
      jobId,
      project,
      role,
      sessionId: state.sessionId,
      status: "queued",
      logPath,
      wakeStatus,
      wakeAgent: main?.agent || "",
      wakeError,
      message:
        "Pi worker dispatched in the background. Do not poll or wait in the main agent.",
    });
    return 0;
  } catch (error) {
    const message = error?.message || String(error);
    if (job) {
      const failedAt = new Date().toISOString();
      writeJob({
        ...job,
        status: "failed",
        error: message,
        summary: truncateText(message, MAX_SUMMARY_CHARS),
        finishedAt: failedAt,
        updatedAt: failedAt,
      });
      updateState(project, role, {
        lastJobId: jobId,
        lastStatus: "failed",
        lastError: message,
        lastSummary: truncateText(message, MAX_SUMMARY_CHARS),
        lastLogPath: job.logPath,
      });
    }
    releaseLock(project, role, jobId);
    return sendError(project, role, message, "DISPATCH_FAILED");
  }
}

function status(project, role = DEFAULT_ROLE) {
  const state = readState(project, role);
  if (!state) {
    printJson({
      project,
      role,
      worker: null,
      message: "No fixed Pi worker has been created for this project yet.",
    });
    return 0;
  }
  printJson({
    ...normalizeState(project, role, state, loadConfig()),
    role,
    busy: projectIsBusy(project, role),
  });
  return 0;
}

function listJobs(project, roleFilter = null) {
  const jobs = [];
  try {
    for (const entry of fs.readdirSync(jobsDir)) {
      if (!entry.endsWith(".json")) continue;
      const job = readJsonFile(path.join(jobsDir, entry));
      if (!job || (project && job.project !== project)) continue;
      if (roleFilter && roleOrDefault(job.role) !== roleFilter) continue;
      jobs.push({ ...job, role: roleOrDefault(job.role) });
    }
  } catch {
    // jobs dir missing means no jobs yet
  }
  jobs.sort((left, right) =>
    String(right.createdAt || "").localeCompare(String(left.createdAt || "")),
  );
  printJson({ project, jobs });
  return 0;
}

function result(project, jobId, role = DEFAULT_ROLE) {
  const state = project ? readState(project, role) : null;
  const id = jobId || state?.lastJobId || "";
  const job = readJob(id);
  if (!job) {
    printJson({
      ok: false,
      error: id ? `Job not found: ${id}` : "No job found.",
    });
    return 1;
  }
  printJson({ ...job, role: roleOrDefault(job.role) });
  return 0;
}

function reset(project, role = DEFAULT_ROLE) {
  const lock = readLock(project, role);
  if (lock && !isLockStale(lock, project, role)) {
    printJson({
      project,
      role,
      reset: false,
      error: `Project is busy with job ${lock.jobId || "unknown"} for role ${role}; reset after it finishes.`,
    });
    return 1;
  }
  fs.rmSync(lockPath(project, role), { force: true });
  const old = readState(project, role);
  if (old && old.sessionId) {
    const archive = path.join(
      projectDir,
      "archive-" + projectRoleBase(project, role) + "-" + Date.now() + ".json",
    );
    fs.writeFileSync(archive, JSON.stringify(old, null, 2) + "\n", "utf8");
  }
  fs.rmSync(statePath(project, role), { force: true });
  printJson({
    project,
    role,
    reset: true,
    message: "The next send will create a new fixed Pi session for this role.",
  });
  return 0;
}

function usage() {
  console.log(
    "Usage: node aiswitch-collab.mjs <send|status|jobs|result|reset|config|run-job> [options]",
  );
  console.log(
    "  send --project <dir> [--role <role>] (--task-file <file> | --prompt <text>) [--no-wake] [--wait]",
  );
  console.log("  status --project <dir> [--role <role>]");
  console.log("  jobs --project <dir> [--role <role>]");
  console.log("  result [--job <id>] [--project <dir>] [--role <role>]");
  console.log("  reset --project <dir> [--role <role>]");
  console.log("  config [--model <provider/model>] [--thinking <level>]");
  console.log(
    "  --role defaults to coder (safe slugs: coder, builder, verifier, ...).",
  );
  console.log(
    "  --wait is for debugging/tests only; the skill must not use it.",
  );
}

async function main() {
  ensureDirs();
  const argv = process.argv.slice(2);
  const command = argv[0] || "help";
  if (command === "help" || command === "--help" || command === "-h") {
    usage();
    return 0;
  }
  const config = loadConfig();
  if (command === "config") {
    const model = pickArg(argv, "--model");
    const thinking = pickArg(argv, "--thinking");
    if (model.includes("/")) {
      const first = model.indexOf("/");
      config.provider = model.slice(0, first);
      config.model = model.slice(first + 1);
    }
    if (thinking) config.thinking = thinking;
    saveConfig(config);
    printJson(config);
    return 0;
  }
  const project = normalizeProject(pickArg(argv, "--project", process.cwd()));
  const parsedRole = parseRole(pickArg(argv, "--role", DEFAULT_ROLE));
  if (!parsedRole.ok) {
    printJson({
      ok: false,
      project,
      code: "INVALID_ROLE",
      error: parsedRole.error,
    });
    return 2;
  }
  const role = parsedRole.role;
  if (command === "status") return status(project, role);
  if (command === "jobs") {
    const explicitRole = argv.includes("--role") ? role : null;
    return listJobs(project, explicitRole);
  }
  if (command === "result")
    return result(project, pickArg(argv, "--job"), role);
  if (command === "reset") return reset(project, role);
  if (command === "run-job")
    return await runJob(project, pickArg(argv, "--job"));
  if (command === "send") {
    return await send(project, {
      role,
      taskFile: pickArg(argv, "--task-file"),
      prompt: pickArg(argv, "--prompt"),
      noWake: hasFlag(argv, "--no-wake"),
      wait: hasFlag(argv, "--wait"),
    });
  }
  console.error("Unknown command: " + command);
  usage();
  return 2;
}

export {
  DEFAULT_ROLE,
  acquireLock,
  buildJobError,
  buildJobSummary,
  buildPiArgs,
  buildPiTask,
  buildWakeInvocation,
  buildWakePrompt,
  detectMainAgent,
  isLockStale,
  parseRole,
  releaseLock,
  runWake,
  truncateText,
  wrapCommand,
};

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH;
if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = typeof code === "number" ? code : 0;
    })
    .catch((error) => {
      console.error(error?.stack || String(error));
      process.exitCode = 1;
    });
}
