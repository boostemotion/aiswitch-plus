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
const rolesPath = path.join(root, "roles.json");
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
const READ_ONLY_TOOLS = "read,grep,find,ls";
const EXCLUSIVE_ROLES = new Set(["coder", "builder", "verifier"]);
const ROLE_LIBRARY_VERSION = 1;
const COLLAB_INSTRUCTION_BEGIN = "<!-- AISWITCH_COLLAB:BEGIN -->";
const COLLAB_INSTRUCTION_END = "<!-- AISWITCH_COLLAB:END -->";
const COLLAB_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_ROLE_DESCRIPTION_CHARS = 200;
const MAX_ROLE_PROMPT_CHARS = 10000;
const DEFAULT_ROLE_DEFINITIONS = [
  {
    name: "coder",
    description: "Implement and fix code in the project.",
    prompt:
      "You are the coder worker. Implement the requested changes, keep edits focused, run the necessary checks, and finish with a concise summary of what changed and what you verified.",
    access: "exclusive",
  },
  {
    name: "builder",
    description: "Build and compile the project or package.",
    prompt:
      "You are the builder worker. Focus on building, compiling, packaging, and resolving build failures. Avoid unrelated feature work and finish with a concise summary of commands and results.",
    access: "exclusive",
  },
  {
    name: "verifier",
    description: "Run tests and verification checks.",
    prompt:
      "You are the verifier worker. Run the requested tests and verification commands, report failures and evidence concisely, and do not rewrite unrelated code.",
    access: "exclusive",
  },
  {
    name: "explore",
    description: "Inspect the codebase without modifying files.",
    prompt:
      "You are the explore worker. Inspect the requested files and symbols using read-only tools, do not modify files or run shell commands, and finish with a concise evidence-based report.",
    access: "read-only",
  },
  {
    name: "reviewer",
    description: "Review code and changes for correctness and risks.",
    prompt:
      "You are the reviewer worker. Review the requested code or changes using read-only tools, focus on concrete bugs, risks, and missing tests, and do not modify files or run shell commands.",
    access: "read-only",
  },
];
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

function writeTextFileAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, value, "utf8");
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
  let raw = typeof value === "string" ? value.trim() : "";
  raw = raw.replace(/\\"/g, '"').trim();
  while (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    raw = raw.slice(1, -1).trim();
  }
  const resolved = path.resolve(raw || process.cwd());
  return resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved;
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

function validateRoleDefinition(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const name = parseRole(entry.name, "");
  if (!name.ok || !name.role) return null;
  const description =
    typeof entry.description === "string" ? entry.description.trim() : "";
  if (
    !description ||
    /[\r\n]/.test(description) ||
    description.length > MAX_ROLE_DESCRIPTION_CHARS
  ) {
    return null;
  }
  const prompt = typeof entry.prompt === "string" ? entry.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_ROLE_PROMPT_CHARS) return null;
  const rawAccess =
    typeof entry.access === "string"
      ? entry.access
      : typeof entry.accessMode === "string"
        ? entry.accessMode
        : "";
  const access = rawAccess.trim().toLowerCase();
  if (access !== "exclusive" && access !== "read-only") return null;
  return {
    name: name.role,
    description,
    prompt,
    access,
  };
}

function defaultRoleLibrary() {
  return new Map(
    DEFAULT_ROLE_DEFINITIONS.map((definition) => [
      definition.name,
      { ...definition },
    ]),
  );
}

function loadRoleLibrary() {
  const defaults = defaultRoleLibrary();
  if (!fs.existsSync(rolesPath)) return defaults;
  try {
    const parsed = JSON.parse(fs.readFileSync(rolesPath, "utf8"));
    let rawRoles;
    if (Array.isArray(parsed)) {
      rawRoles = parsed;
    } else if (parsed && typeof parsed === "object") {
      if (
        parsed.version !== undefined &&
        Number(parsed.version) !== ROLE_LIBRARY_VERSION
      ) {
        return defaults;
      }
      if (Array.isArray(parsed.roles)) {
        rawRoles = parsed.roles;
      } else if (parsed.roles && typeof parsed.roles === "object") {
        rawRoles = Object.entries(parsed.roles).map(([name, entry]) => ({
          ...(entry && typeof entry === "object" ? entry : {}),
          name: entry && entry.name !== undefined ? entry.name : name,
        }));
      } else {
        return defaults;
      }
    } else {
      return defaults;
    }
    const library = new Map();
    for (const entry of rawRoles) {
      const definition = validateRoleDefinition(entry);
      if (definition) library.set(definition.name, definition);
    }
    return library;
  } catch {
    return defaults;
  }
}

function roleDefinitions() {
  const order = ["coder", "builder", "verifier", "explore", "reviewer"];
  return Array.from(loadRoleLibrary().values()).sort((left, right) => {
    const leftIndex = order.indexOf(left.name);
    const rightIndex = order.indexOf(right.name);
    const a = leftIndex === -1 ? order.length : leftIndex;
    const b = rightIndex === -1 ? order.length : rightIndex;
    return a - b || left.name.localeCompare(right.name);
  });
}

function resolveRoleDefinition(role) {
  const libraryRole = loadRoleLibrary().get(role);
  if (libraryRole) {
    return {
      source: "library",
      definition: { ...libraryRole },
    };
  }
  const access = EXCLUSIVE_ROLES.has(role) ? "exclusive" : "read-only";
  return {
    source: "fallback",
    definition: {
      name: role,
      description: "",
      prompt: "",
      access,
    },
  };
}

function accessModeFor(role, options = {}, defaultAccess = "") {
  if (options.write && options.readOnly) {
    return {
      ok: false,
      error: "Choose either --write or --read-only, not both.",
    };
  }
  if (options.readOnly) return { ok: true, mode: "read-only" };
  if (options.write) return { ok: true, mode: "exclusive" };
  if (defaultAccess === "exclusive" || defaultAccess === "read-only") {
    return { ok: true, mode: defaultAccess };
  }
  return {
    ok: true,
    mode: EXCLUSIVE_ROLES.has(role) ? "exclusive" : "read-only",
  };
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

function workspaceLockPath(project) {
  return path.join(locksDir, projectKey(project) + ".workspace.lock");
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
    accessMode:
      source.accessMode ||
      (EXCLUSIVE_ROLES.has(roleOrDefault(source.role, role))
        ? "exclusive"
        : "read-only"),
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

function isLockStale(lock, project) {
  if (!lock || typeof lock !== "object") return true;
  if (isProcessAlive(lock.pid)) return false;
  if (lock.jobId) {
    const job = readJob(lock.jobId);
    if (job && job.project === project && job.status === "queued") {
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

function removeStaleLockFile(file, project) {
  const lock = readJsonFile(file);
  if (lock && !isLockStale(lock, project)) return false;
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

function acquireLockAt(file, project, role, jobId, options = {}) {
  ensureDirs();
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
      const existing = readJsonFile(file);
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
      if (removeStaleLockFile(file, project)) continue;
      return { ok: false, owner: readJsonFile(file) };
    }
  }
  return { ok: false, owner: readJsonFile(file) };
}

function acquireLock(project, role, jobId, options = {}) {
  return acquireLockAt(lockPath(project, role), project, role, jobId, options);
}

function acquireWorkspaceLock(project, role, jobId, options = {}) {
  return acquireLockAt(
    workspaceLockPath(project),
    project,
    role,
    jobId,
    options,
  );
}

function releaseLockFile(file, jobId) {
  const lock = readJsonFile(file);
  if (lock && lock.jobId && lock.jobId !== jobId) return false;
  fs.rmSync(file, { force: true });
  return true;
}

function releaseLock(project, role, jobId) {
  return releaseLockFile(lockPath(project, role), jobId);
}

function releaseWorkspaceLock(project, jobId) {
  return releaseLockFile(workspaceLockPath(project), jobId);
}

function releaseJobLocks(project, role, jobId, accessMode = "exclusive") {
  releaseLock(project, role, jobId);
  if (accessMode === "exclusive") {
    releaseWorkspaceLock(project, jobId);
  }
}

function projectStatePath(project) {
  return path.join(projectDir, projectKey(project) + ".project.json");
}

function readProjectState(project) {
  const stored = readJsonFile(projectStatePath(project));
  if (!stored || typeof stored !== "object") {
    return {
      version: 1,
      project,
      activated: false,
      activatedAt: null,
      updatedAt: null,
    };
  }
  return {
    version: 1,
    project,
    activated: Boolean(stored.activated),
    activatedAt:
      typeof stored.activatedAt === "string" ? stored.activatedAt : null,
    updatedAt: typeof stored.updatedAt === "string" ? stored.updatedAt : null,
  };
}

function setProjectActivated(project, activated) {
  const now = new Date().toISOString();
  const current = readProjectState(project);
  const next = {
    ...current,
    activated: Boolean(activated),
    activatedAt: activated ? current.activatedAt || now : null,
    updatedAt: now,
  };
  writeJsonFile(projectStatePath(project), next);
  let instructionFiles = [];
  try {
    instructionFiles = syncCollabInstructionFiles(project, Boolean(activated));
  } catch (error) {
    instructionFiles = [
      { status: "error", error: String(error?.message || error) },
    ];
  }
  return { ...next, instructionFiles };
}

function ensureProjectActivated(project) {
  const current = readProjectState(project);
  if (!current.activated) return setProjectActivated(project, true);
  let instructionFiles = [];
  try {
    instructionFiles = syncCollabInstructionFiles(project, true);
  } catch (error) {
    instructionFiles = [
      { status: "error", error: String(error?.message || error) },
    ];
  }
  return { ...current, instructionFiles };
}

function collabInstructionBlock(project) {
  const statusCommand = `node ${JSON.stringify(SCRIPT_PATH)} project --project ${JSON.stringify(project)} status`;
  return [
    COLLAB_INSTRUCTION_BEGIN,
    "## AIswitch Collaboration — activated project",
    "",
    "This project is activated for AIswitch Collaboration. Before planning or acting on any task that may inspect or modify workspace files, run code/tests/builds, review diffs, follow up CI, prepare commits/pushes, or decide implementation follow-ups:",
    "",
    `1. Run \`${statusCommand}\`. If \`activated\` is false, ignore this managed block.`,
    "2. If activated is true, load and follow the `aiswitch-collab` Skill for this turn (read its SKILL.md if the full text is not already in context), check the bridge role library if needed, and dispatch workspace work to the appropriate fixed Pi Worker role. Choose the role by immediate phase and domain (implementation/fixes to a matching domain role or coder, tests/acceptance to verifier, build/CI/package to builder, inspection to explore, diff review to reviewer); do not default every task to coder. For multi-phase work, dispatch only the current phase and dispatch the next phase after the wake.",
    "3. The main agent must not implement, fix, test, build, review diffs, investigate CI, commit, or push itself in this project. This includes acceptance checks after a worker completes.",
    "4. This applies even when the Skill was not invoked again, immediately after a worker completion wake, and when the user only says “next step”, “continue”, or “ok”.",
    "5. After dispatch, report the role, job id, and wake status, then end the turn. Do not poll or wait.",
    "6. On a worker completion wake, report the result first, then continue the loop in the same turn: if a next phase remains and no user-only decision is needed, dispatch it immediately to the appropriate role; stop only when the whole task is complete, blocked, or needs the user.",
    "",
    "Handle directly only pure conversation that needs no workspace inspection or action.",
    COLLAB_INSTRUCTION_END,
  ].join("\n");
}

function managedCollabBlockRange(content) {
  const begin = content.indexOf(COLLAB_INSTRUCTION_BEGIN);
  if (begin < 0) return null;
  const endMarker = content.indexOf(
    COLLAB_INSTRUCTION_END,
    begin + COLLAB_INSTRUCTION_BEGIN.length,
  );
  if (endMarker < 0) return { begin, end: content.length };
  return { begin, end: endMarker + COLLAB_INSTRUCTION_END.length };
}

function upsertCollabInstructionBlock(content, block) {
  const range = managedCollabBlockRange(content);
  if (range)
    return content.slice(0, range.begin) + block + content.slice(range.end);
  const separator =
    content.length === 0
      ? ""
      : content.endsWith("\n\n")
        ? ""
        : content.endsWith("\n")
          ? "\n"
          : "\n\n";
  return content + separator + block + "\n";
}

function removeCollabInstructionBlock(content) {
  const range = managedCollabBlockRange(content);
  if (!range) return content;
  const cleaned = (content.slice(0, range.begin) + content.slice(range.end))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return cleaned.trim() ? cleaned.replace(/\s+$/, "\n") : "";
}

function syncCollabInstructionFiles(project, enabled) {
  const results = [];
  let isProjectDir = false;
  try {
    isProjectDir = fs.statSync(project).isDirectory();
  } catch {}
  if (!isProjectDir) {
    for (const file of COLLAB_INSTRUCTION_FILES) {
      results.push({
        file,
        path: path.join(project, file),
        status: "skipped",
        reason: "project directory not found",
      });
    }
    return results;
  }
  const block = enabled ? collabInstructionBlock(project) : "";
  for (const file of COLLAB_INSTRUCTION_FILES) {
    const target = path.join(project, file);
    try {
      let original = "";
      try {
        original = fs.readFileSync(target, "utf8");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      const next = enabled
        ? upsertCollabInstructionBlock(original, block)
        : removeCollabInstructionBlock(original);
      if (next === original) {
        results.push({ file, path: target, status: "unchanged" });
        continue;
      }
      if (next.trim() === "") {
        fs.rmSync(target, { force: true });
        results.push({ file, path: target, status: "removed" });
        continue;
      }
      writeTextFileAtomic(target, next);
      results.push({
        file,
        path: target,
        status: enabled ? "installed" : "updated",
      });
    } catch (error) {
      results.push({
        file,
        path: target,
        status: "error",
        error: String(error?.message || error),
      });
    }
  }
  return results;
}

function syncAllCollabInstructionFiles() {
  ensureDirs();
  const projects = [];
  let entries = [];
  try {
    entries = fs.readdirSync(projectDir);
  } catch {}
  for (const name of entries.sort()) {
    if (!name.endsWith(".project.json")) continue;
    const stored = readJsonFile(path.join(projectDir, name));
    if (
      !stored?.activated ||
      typeof stored.project !== "string" ||
      !stored.project.trim()
    ) {
      continue;
    }
    const project = normalizeProject(stored.project);
    projects.push({
      project,
      files: syncCollabInstructionFiles(project, true),
    });
  }
  printJson({ ok: true, projects });
  return 0;
}

function projectIsBusy(project, role = DEFAULT_ROLE, accessMode = null) {
  const sessionLock = readJsonFile(lockPath(project, role));
  if (sessionLock && !isLockStale(sessionLock, project)) return true;
  const mode =
    accessMode || (EXCLUSIVE_ROLES.has(role) ? "exclusive" : "read-only");
  if (mode !== "exclusive") return false;
  const workspaceLock = readJsonFile(workspaceLockPath(project));
  return Boolean(workspaceLock && !isLockStale(workspaceLock, project));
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
    `Role: ${job.role || "coder"}${job.accessMode ? ` (${job.accessMode})` : ""}`,
    `Worker summary: ${shortSummary}`,
    `Full log: ${logPath}`,
    "Continue the collaboration loop in this same turn: first report done/failed, the role, and this short summary to the user.",
    "Then check the original user request and this job scope: if a next phase remains (for example acceptance/tests after implementation, build/CI/package after verification, or a fix for an actionable failure) and no user-only decision, credential, or device/human action is required, immediately dispatch that next phase to the appropriate fixed Pi Worker role using the bridge, then end the turn after reporting the dispatch. Do not ask the user to say continue or next step.",
    "If the whole task is complete, blocked, or needs a user decision, give the final report and stop.",
    "Do not read source or diffs, do not review the implementation yourself, do not rerun tests yourself, and do not modify files yourself; route any such follow-up work to coder, builder, verifier, explore, or reviewer as appropriate. Do not treat this event as a new user request.",
  ].join("\n");
}

function buildPiTask(
  task,
  accessMode = "exclusive",
  rolePrompt = "",
  roleName = "",
) {
  const prompt = typeof rolePrompt === "string" ? rolePrompt.trim() : "";
  const roleSection = prompt
    ? `[aiswitch-collab role: ${roleName || "custom"}]\n${prompt}\n\n---\n`
    : "";
  const combined = `${roleSection}${task}`;
  if (accessMode === "read-only") {
    return `${combined}\n\n---\n[aiswitch-collab read-only worker] Inspect the task above using only read-only tools. Do not modify files or run shell commands. Finish with a concise evidence-based report. Do not dump full logs.`;
  }
  return `${combined}\n\n---\n[aiswitch-collab exclusive worker] Complete the task above, run the necessary checks, and finish with a concise summary of what changed and what you verified. Do not dump full logs.`;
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
    buildPiTask(
      job.task,
      job.accessMode,
      typeof job.rolePrompt === "string"
        ? job.rolePrompt
        : job.roleDefinition?.prompt || "",
      job.role,
    ),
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
  const accessMode =
    storedJob.accessMode ||
    (EXCLUSIVE_ROLES.has(role) ? "exclusive" : "read-only");
  const job = { ...storedJob, role, accessMode };
  const sessionLock = acquireLock(project, role, job.id, { takeover: true });
  if (!sessionLock.ok) {
    const message = `Role ${role} already has another fixed-session job (${sessionLock.owner?.jobId || "unknown"}).`;
    const failedAt = new Date().toISOString();
    writeJob({
      ...job,
      status: "failed",
      error: message,
      summary: message,
      finishedAt: failedAt,
      updatedAt: failedAt,
      wakeStatus: job.noWake ? "skipped" : "unavailable",
      wakeAgent: job.mainAgent || "",
      wakeError: job.noWake ? "" : message,
    });
    return 1;
  }
  if (accessMode === "exclusive") {
    const workspaceLock = acquireWorkspaceLock(project, role, job.id, {
      takeover: true,
    });
    if (!workspaceLock.ok) {
      const ownerRole = workspaceLock.owner?.role || "another role";
      const message = `Project already has an exclusive worker (${ownerRole}, job ${workspaceLock.owner?.jobId || "unknown"}).`;
      const failedAt = new Date().toISOString();
      writeJob({
        ...job,
        status: "failed",
        error: message,
        summary: message,
        finishedAt: failedAt,
        updatedAt: failedAt,
        wakeStatus: job.noWake ? "skipped" : "unavailable",
        wakeAgent: job.mainAgent || "",
        wakeError: job.noWake ? "" : message,
      });
      releaseJobLocks(project, role, job.id, accessMode);
      return 1;
    }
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
    releaseJobLocks(project, role, job.id, accessMode);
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
  const roleResolution = resolveRoleDefinition(role);
  const roleDefinition = roleResolution.definition;
  const access = accessModeFor(role, options, roleDefinition.access);
  if (!access.ok) {
    return sendError(project, role, access.error, "INVALID_ACCESS_MODE");
  }
  const accessMode = access.mode;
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
      error: `Role ${role} is busy with another job (${lock.owner?.jobId || "unknown"}).`,
      busyJobId: lock.owner?.jobId || "",
    });
    return 1;
  }
  if (accessMode === "exclusive") {
    const workspaceLock = acquireWorkspaceLock(project, role, jobId);
    if (!workspaceLock.ok) {
      releaseJobLocks(project, role, jobId, accessMode);
      printJson({
        ok: false,
        project,
        role,
        accessMode,
        code: "PROJECT_BUSY",
        error: `Project already has an exclusive worker (${workspaceLock.owner?.role || "another role"}, job ${workspaceLock.owner?.jobId || "unknown"}). Only read-only workers may run beside it.`,
        busyJobId: workspaceLock.owner?.jobId || "",
        busyRole: workspaceLock.owner?.role || "",
      });
      return 1;
    }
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
      accessMode,
      roleSource: roleResolution.source,
      roleDefinition,
      rolePrompt: roleDefinition.prompt,
      roleDescription: roleDefinition.description,
      sessionId: state.sessionId,
      status: "queued",
      task,
      provider,
      model,
      thinking,
      tools: accessMode === "read-only" ? READ_ONLY_TOOLS : config.tools,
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
        accessMode,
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
      releaseJobLocks(project, role, jobId, accessMode);
    });
    child.unref();

    if (options.wait) {
      const finished = await waitForJob(jobId, options.waitTimeoutMs || 120000);
      printJson(
        finished || { ok: false, error: "Job result unavailable", jobId },
      );
      return finished && finished.status === "done" ? 0 : 1;
    }

    const projectState = ensureProjectActivated(project);
    printJson({
      ok: true,
      dispatched: true,
      jobId,
      project,
      role,
      accessMode,
      roleSource: roleResolution.source,
      sessionId: state.sessionId,
      status: "queued",
      logPath,
      wakeStatus,
      wakeAgent: main?.agent || "",
      wakeError,
      projectActivated: projectState.activated,
      projectActivatedAt: projectState.activatedAt,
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
    releaseJobLocks(project, role, jobId, accessMode);
    return sendError(project, role, message, "DISPATCH_FAILED");
  }
}

function listRoles() {
  printJson({
    version: ROLE_LIBRARY_VERSION,
    roles: roleDefinitions(),
  });
  return 0;
}

function status(project, role = DEFAULT_ROLE) {
  const projectState = readProjectState(project);
  const state = readState(project, role);
  if (!state) {
    printJson({
      project,
      role,
      worker: null,
      projectActivated: projectState.activated,
      projectActivatedAt: projectState.activatedAt,
      message: "No fixed Pi worker has been created for this project yet.",
    });
    return 0;
  }
  printJson({
    ...normalizeState(project, role, state, loadConfig()),
    role,
    busy: projectIsBusy(project, role, state.accessMode),
    projectActivated: projectState.activated,
    projectActivatedAt: projectState.activatedAt,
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

function projectCommand(project, action) {
  if (action === "enable") {
    const state = setProjectActivated(project, true);
    printJson({
      ok: true,
      project,
      ...state,
      message: "Project collaboration activated.",
    });
    return 0;
  }
  if (action === "disable") {
    const state = setProjectActivated(project, false);
    printJson({
      ok: true,
      project,
      ...state,
      message: "Project collaboration deactivated.",
    });
    return 0;
  }
  if (action === "status" || !action) {
    const state = readProjectState(project);
    printJson({ ok: true, project, ...state });
    return 0;
  }
  printJson({
    ok: false,
    project,
    code: "INVALID_PROJECT_ACTION",
    error: "Project action must be status, enable, or disable.",
  });
  return 2;
}

function usage() {
  console.log(
    "Usage: node aiswitch-collab.mjs <send|status|project|jobs|result|reset|config|roles|sync-instructions|run-job> [options]",
  );
  console.log(
    "  send --project <dir> [--role <role>] [--write|--read-only] (--task-file <file> | --prompt <text>) [--no-wake] [--wait]",
  );
  console.log("  status --project <dir> [--role <role>]");
  console.log("  jobs --project <dir> [--role <role>]");
  console.log("  result [--job <id>] [--project <dir>] [--role <role>]");
  console.log("  reset --project <dir> [--role <role>]");
  console.log("  config [--model <provider/model>] [--thinking <level>]");
  console.log("  roles  List available role definitions");
  console.log(
    "  --role defaults to coder (safe slugs: coder, builder, verifier, ...).",
  );
  console.log(
    "  coder/builder/verifier are exclusive; other roles are read-only by default.",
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
  if (command === "roles") return listRoles();
  if (command === "sync-instructions") return syncAllCollabInstructionFiles();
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
  if (command === "project") {
    const projectIndex = argv.indexOf("--project");
    const action =
      pickArg(argv, "--action") ||
      (projectIndex >= 0 ? argv[projectIndex + 2] || "" : argv[1] || "");
    return projectCommand(project, action);
  }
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
      write: hasFlag(argv, "--write"),
      readOnly: hasFlag(argv, "--read-only"),
    });
  }
  console.error("Unknown command: " + command);
  usage();
  return 2;
}

export {
  DEFAULT_ROLE,
  accessModeFor,
  acquireLock,
  buildJobError,
  buildJobSummary,
  buildPiArgs,
  buildPiTask,
  buildWakeInvocation,
  buildWakePrompt,
  detectMainAgent,
  isLockStale,
  listRoles,
  loadRoleLibrary,
  parseRole,
  releaseLock,
  resolveRoleDefinition,
  roleDefinitions,
  readProjectState,
  setProjectActivated,
  ensureProjectActivated,
  normalizeProject,
  collabInstructionBlock,
  syncCollabInstructionFiles,
  syncAllCollabInstructionFiles,
  runWake,
  truncateText,
  validateRoleDefinition,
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
