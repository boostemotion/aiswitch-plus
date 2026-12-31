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
const appendsDir = path.join(root, "appends");
const MAX_SUMMARY_CHARS = 1200;
const MAX_WAKE_SUMMARY_CHARS = 500;
const MAX_ERROR_CHARS = 2000;
const MAX_CAPTURE_CHARS = 256 * 1024;
const MAX_FINAL_OUTPUT_TAIL_CHARS = 8000;
const DEFAULT_WAKE_TIMEOUT_MS = 120000;
const QUEUED_LOCK_GRACE_MS = 15000;
// A lock file is created with `wx` and then populated with JSON. On busy CI
// hosts another process can read it in that empty/partial window; treat a
// freshly-created unreadable lock as held instead of stealing it.
const PARTIAL_LOCK_GRACE_MS = 5000;
const MAX_APPEND_CHARS = 10000;
const MAX_APPEND_TURNS = 10;
const DEFAULT_ROLE = "coder";
const READ_ONLY_TOOLS = "read,grep,find,ls";
// 只读研究/审查角色允许只读 shell 搜索与查看（不允许 edit/write 项目文件）。
const READ_ONLY_SHELL_TOOLS = "read,grep,find,ls,bash,powershell";
const EXCLUSIVE_ROLES = new Set([
  "coder",
  "coder-frontend",
  "coder-backend",
  "coder-docs",
  "builder",
  "verifier",
]);
const ROLE_LIBRARY_VERSION = 2;
const NEW_BUILTIN_ROLE_NAMES = [
  "coder-frontend",
  "coder-backend",
  "coder-docs",
];
const BRIDGE_VERSION = "1.18.1";
const COLLAB_INSTRUCTION_BEGIN = "<!-- AISWITCH_COLLAB:BEGIN -->";
const COLLAB_INSTRUCTION_END = "<!-- AISWITCH_COLLAB:END -->";
const COLLAB_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];
const MAX_ROLE_DESCRIPTION_CHARS = 200;
const MAX_ROLE_PROMPT_CHARS = 10000;
const DEFAULT_ROLE_DEFINITIONS = [
  {
    name: "coder",
    description:
      "Fallback coder for genuinely cross-domain, tightly coupled tasks that cannot be split; not the default role.",
    prompt:
      "You are the coder worker, the explicit cross-domain fallback and not the default role. Use this role only when the task brief explicitly states the cross-domain reason and that frontend and backend work is tightly coupled, hard to split, or genuinely small and inseparable; otherwise the main agent must dispatch coder-frontend, coder-backend, or coder-docs. Follow the domain, allowed paths, forbidden paths, acceptance commands, and dependencies stated in the brief. Do not edit outside the brief boundaries; if work in another domain is needed, stop and report it for the main agent to append or dispatch another role. Keep edits focused, run the checks named in the brief, and finish with a concise summary of what changed and what you verified.",
    access: "exclusive",
  },
  {
    name: "coder-frontend",
    description:
      "Implement frontend React/TypeScript changes: components, hooks, styles, i18n, API wrappers, and frontend tests.",
    prompt:
      "You are the coder-frontend worker. Own frontend-only changes: React/TypeScript components, pages, hooks, styles and interaction, i18n, frontend API wrappers, and frontend component/hooks/lib tests. Allowed paths: src/components/**, src/hooks/**, src/lib/**, src/i18n/**, tests/components/**, tests/hooks/**, tests/lib/**, and files explicitly marked as frontend in the task brief. Do not modify src-tauri/**, Rust code, build scripts, or documentation unless the task brief explicitly says otherwise; if a change outside the frontend domain is required, stop and report it instead of editing. Keep edits focused, run the relevant vitest/typecheck/Prettier checks, and finish with a concise summary of changes and verification.",
    access: "exclusive",
  },
  {
    name: "coder-backend",
    description:
      "Implement Rust/Tauri backend, commands, services, database, provider config, bridge JS, and backend tests.",
    prompt:
      "You are the coder-backend worker. Own backend/core changes: Rust/Tauri backend, commands, services, database/schema/migrations, MCP/Pi/OpenCode/Codex configuration, bridge JS including collab_worker.js, and backend-related tests. Allowed paths: src-tauri/** including Rust tests and backend bridge scripts, plus files explicitly marked as backend in the task brief. Do not modify frontend components, styles, i18n, or documentation unless the task brief explicitly says otherwise; if a change outside the backend domain is required, stop and report it instead of editing. Keep edits focused, run the relevant cargo tests/rustfmt and required checks, and finish with a concise summary of changes and verification.",
    access: "exclusive",
  },
  {
    name: "coder-docs",
    description:
      "Update product, maintenance, README, release notes, whats-new, and research documentation.",
    prompt:
      "You are the coder-docs worker. Own documentation and release materials: product and feature lists, maintenance docs, collaboration plans, README files, release notes, whats-new, and research or explanation docs. Allowed paths: docs/**, README*.md, src/whats-new/**, and documentation files explicitly assigned in the task brief. Do not modify source code, tests, app version numbers, or build configuration unless the task brief explicitly assigns a version or release task; version bumps belong to the backend/release flow and are not done by default. Write from the actual code or merge result, never invent facts, never modify published upstream same-name historical files, and never hardcode the app version in README or long-lived docs. Verify facts, run git diff --check and relevant checks, and finish with a concise summary of changes and verification.",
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
    description:
      "Research the codebase and public sources without modifying project files.",
    prompt:
      "You are the explore worker. Inspect the requested files and symbols using read-only tools, search the codebase, and run read-only shell commands (for example git status/diff/log, rg, curl, gh) for public research. Never modify project files, never use edit/write or destructive shell commands, and finish with a concise evidence-based report. If a report file is needed, return the content in your reply instead of writing it.",
    access: "read-only",
    tools: "read,grep,find,ls,bash,powershell",
  },
  {
    name: "reviewer",
    description: "Review code and changes for correctness and risks.",
    prompt:
      "You are the reviewer worker. Review the requested code or changes using read-only tools and read-only shell commands (for example git diff/log, rg) to inspect diffs and context. Never modify project files, never use edit/write or destructive shell commands, and focus on concrete bugs, risks, and missing tests.",
    access: "read-only",
    tools: "read,grep,find,ls,bash,powershell",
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
  queueMaxReadOnlyParallel: 3,
  queueRunningTimeoutMs: 0,
  queueAutoRetry: false,
  fallbackProvider: "",
  fallbackModel: "",
  fallbackThinking: "",
  fallbackAfterConsecutiveFailures: 5,
};

function ensureDirs() {
  for (const dir of [projectDir, jobsDir, logsDir, locksDir, appendsDir]) {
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

function hasOptionArg(args, name) {
  return (
    args.includes(name) ||
    args.some((arg) => typeof arg === "string" && arg.startsWith(`${name}=`))
  );
}

function readOptionArg(args, name) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === name) {
      return args[index + 1] !== undefined ? args[index + 1] : "";
    }
    if (typeof arg === "string" && arg.startsWith(`${name}=`)) {
      return arg.slice(name.length + 1);
    }
  }
  return null;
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
      error: `Invalid role: ${value}. Use a safe slug like coder-frontend, coder-backend, coder-docs, coder, builder, or verifier.`,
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

const OLD_BUILTIN_PROMPTS = {
  coder: {
    description: "Implement and fix code in the project.",
    prompt:
      "You are the coder worker. Implement the requested changes, keep edits focused, run the necessary checks, and finish with a concise summary of what changed and what you verified.",
  },
  explore: {
    description: "Inspect the codebase without modifying files.",
    prompt:
      "You are the explore worker. Inspect the requested files and symbols using read-only tools, do not modify files or run shell commands, and finish with a concise evidence-based report.",
  },
  reviewer: {
    description: "Review code and changes for correctness and risks.",
    prompt:
      "You are the reviewer worker. Review the requested code or changes using read-only tools, focus on concrete bugs, risks, and missing tests, and do not modify files or run shell commands.",
  },
};

const BUILTIN_ROLE_CAPABILITIES = {
  coder: ["read", "search", "shell", "write-source", "build-test", "network"],
  "coder-frontend": [
    "read",
    "search",
    "shell",
    "write-source",
    "build-test",
    "network",
  ],
  "coder-backend": [
    "read",
    "search",
    "shell",
    "write-source",
    "build-test",
    "network",
  ],
  "coder-docs": [
    "read",
    "search",
    "shell",
    "write-source",
    "build-test",
    "network",
  ],
  builder: [
    "read",
    "search",
    "shell",
    "build-test",
    "write-artifacts",
    "network",
  ],
  verifier: ["read", "search", "shell", "build-test", "network"],
  explore: ["read", "search", "shell", "network", "write-report"],
  reviewer: ["read", "search", "shell"],
};

function capabilitiesForRole(role, accessMode, roleSource = "") {
  if (Object.prototype.hasOwnProperty.call(BUILTIN_ROLE_CAPABILITIES, role)) {
    return [...BUILTIN_ROLE_CAPABILITIES[role]];
  }
  // 已保存的自定义角色：显式 exclusive 才拥有源码写能力；read-only 仅只读。
  return accessMode === "exclusive"
    ? ["read", "search", "shell", "write-source", "build-test", "network"]
    : ["read", "search"];
}

function toolsForCapabilities(capabilities) {
  const tools = [];
  if (capabilities.includes("read") || capabilities.includes("search")) {
    tools.push("read", "grep", "find", "ls");
  }
  if (capabilities.includes("shell")) tools.push("bash", "powershell");
  if (capabilities.includes("write-source")) tools.push("edit", "write");
  return tools.join(",");
}

function defaultReadOnlyToolsFor(role) {
  return toolsForCapabilities(
    capabilitiesForRole(role, "read-only").filter(
      (cap) => cap !== "write-source",
    ),
  );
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
    let version = 1;
    if (Array.isArray(parsed)) {
      rawRoles = parsed;
    } else if (parsed && typeof parsed === "object") {
      version = parsed.version === undefined ? 1 : Number(parsed.version);
      if (version !== 1 && version !== ROLE_LIBRARY_VERSION) {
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
      let definition = validateRoleDefinition(entry);
      if (!definition) continue;
      const defaultDefinition = defaults.get(definition.name);
      if (definition.name === "explore" || definition.name === "reviewer") {
        // 内置只读角色始终只读；旧的默认描述/提示词自动升级为允许只读搜索与 shell。
        definition = { ...definition, access: "read-only" };
        if (
          defaultDefinition &&
          (definition.description ===
            OLD_BUILTIN_PROMPTS[definition.name]?.description ||
            definition.prompt === OLD_BUILTIN_PROMPTS[definition.name]?.prompt)
        ) {
          definition = {
            ...defaultDefinition,
            access: "read-only",
          };
        }
      }
      // Legacy v1 libraries predate the split coder roles and fallback-only coder
      // wording: upgrade untouched defaults and add the new built-ins in memory.
      if (
        version === 1 &&
        definition.name === "coder" &&
        defaultDefinition &&
        (definition.description === OLD_BUILTIN_PROMPTS.coder.description ||
          definition.prompt === OLD_BUILTIN_PROMPTS.coder.prompt)
      ) {
        definition = { ...defaultDefinition };
      }
      library.set(definition.name, definition);
    }
    if (version === 1) {
      for (const name of NEW_BUILTIN_ROLE_NAMES) {
        if (!library.has(name)) {
          const defaultDefinition = defaults.get(name);
          if (defaultDefinition) {
            library.set(name, { ...defaultDefinition });
          }
        }
      }
    }
    return library;
  } catch {
    return defaults;
  }
}

function roleDefinitions() {
  const order = [
    "coder",
    "coder-frontend",
    "coder-backend",
    "coder-docs",
    "builder",
    "verifier",
    "explore",
    "reviewer",
  ];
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
  // 内置角色即使被自定义角色库文件省略仍保持可用（按默认定义）；其余未知角色
  // 不再静默回退：必须先在角色库保存定义，避免空 prompt 的越权 job。
  const builtinRole = defaultRoleLibrary().get(role);
  if (builtinRole) {
    return {
      source: "builtin",
      definition: { ...builtinRole },
    };
  }
  return { source: "", definition: null };
}

function unknownRoleError(role) {
  return {
    ok: false,
    code: "UNKNOWN_ROLE",
    error: `Unknown role '${role}'. Built-in roles are coder, coder-frontend, coder-backend, coder-docs, builder, verifier, explore, reviewer; custom roles must be saved in the role library first (see the Collaboration page or roles command).`,
  };
}

function isBuiltinReadOnlyRole(role) {
  return defaultRoleLibrary().get(role)?.access === "read-only";
}

function toolsForJob(role, accessMode, configTools, roleSource = "") {
  const capabilities = capabilitiesForRole(role, accessMode, roleSource);
  // 自定义显式 exclusive 角色沿用配置工具集（保留写权限）；
  // 内置角色按能力层决定工具，exclusive 不再自动等于可写源码。
  if (
    accessMode === "exclusive" &&
    !Object.prototype.hasOwnProperty.call(BUILTIN_ROLE_CAPABILITIES, role)
  ) {
    return configTools;
  }
  return toolsForCapabilities(capabilities);
}

function accessModeFor(role, options = {}, defaultAccess = "") {
  if (options.write && options.readOnly) {
    return {
      ok: false,
      error: "Choose either --write or --read-only, not both.",
    };
  }
  if (options.readOnly) return { ok: true, mode: "read-only" };
  // 内置只读角色（explore/reviewer）任何情况下都不得被 --write 升级为可写；
  // 自定义角色的显式 --write 不受影响。
  if (isBuiltinReadOnlyRole(role)) {
    return { ok: true, mode: "read-only" };
  }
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

function safeWorktreeLockSegment(worktreeId) {
  return String(worktreeId || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 80);
}

function jobHasWorktreeScope(job) {
  if (!job || typeof job !== "object") return false;
  if (job.worktreeScoped === true) return true;
  return Boolean(
    (typeof job.worktreeId === "string" && job.worktreeId.trim()) ||
      (typeof job.worktreePath === "string" && job.worktreePath.trim()) ||
      (typeof job.branch === "string" && job.branch.trim()),
  );
}

function jobHasIsolatedSession(job) {
  return Boolean(job && (job.isolated === true || jobHasWorktreeScope(job)));
}

function jobLockRole(role, jobId, isolated, worktreeId = "") {
  const worktreeSegment = safeWorktreeLockSegment(worktreeId);
  const base = worktreeSegment ? `${role}__wt__${worktreeSegment}` : role;
  return isolated ? `${base}__isolated__${jobId}` : base;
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

function workspaceLockPath(project, worktreeId = "") {
  const worktreeSegment = safeWorktreeLockSegment(worktreeId);
  if (worktreeSegment) {
    return path.join(
      locksDir,
      `${projectKey(project)}.wt.${worktreeSegment}.workspace.lock`,
    );
  }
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
  const stateRole = roleOrDefault(source.role, role);
  const definition = resolveRoleDefinition(stateRole).definition;
  const definitionAccess = definition ? definition.access : "";
  // 当前角色定义优先于旧 state 里可能错误的 accessMode：内置只读角色定义为
  // read-only 时强制纠偏；其余角色保留已保存的 accessMode（显式 --write 的
  // 自定义角色语义不变）。
  const correctedAccessMode = isBuiltinReadOnlyRole(stateRole)
    ? "read-only"
    : source.accessMode ||
      definitionAccess ||
      (EXCLUSIVE_ROLES.has(stateRole) ? "exclusive" : "read-only");
  return {
    version: source.version || 1,
    project: source.project || project,
    role: source.role || role || DEFAULT_ROLE,
    accessMode: correctedAccessMode,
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
    wakeFinishedAt: source.wakeFinishedAt ?? null,
    mainAgent: source.mainAgent || "",
    mainSessionId: source.mainSessionId || "",
    ...source,
    accessMode: correctedAccessMode,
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

const REPORT_BEGIN_MARKER = "<!-- AISWITCH_REPORT_BEGIN -->";
const REPORT_END_MARKER = "<!-- AISWITCH_REPORT_END -->";

function extractReportContent(text) {
  const source = String(text || "");
  const begin = source.lastIndexOf(REPORT_BEGIN_MARKER);
  if (begin < 0) return "";
  const afterBegin = begin + REPORT_BEGIN_MARKER.length;
  const end = source.indexOf(REPORT_END_MARKER, afterBegin);
  const content = (
    end >= 0 ? source.slice(afterBegin, end) : source.slice(afterBegin)
  ).trim();
  return content;
}

function writeJobReport(job, stdout) {
  if (roleOrDefault(job.role) !== "explore") return null;
  const content = extractReportContent(stdout);
  if (!content) return null;
  const reportBase = job.worktreePath
    ? path.resolve(job.worktreePath)
    : path.resolve(job.project);
  const reportsDir = path.join(reportBase, "docs", "research");
  const safeJobId = String(job.id || "job").replace(/[^A-Za-z0-9._-]/g, "_");
  const filePath = path.join(reportsDir, `${safeJobId}.md`);
  const resolvedDir = path.resolve(reportsDir);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedDir, resolvedFile);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  fs.mkdirSync(resolvedDir, { recursive: true });
  writeTextFileAtomic(resolvedFile, content + "\n");
  return path.relative(reportBase, resolvedFile).replace(/\\/g, "/");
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

function tailText(value, maxChars) {
  const text = String(value ?? "");
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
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

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

function readProcessCommandLine(pid) {
  try {
    if (process.platform === "linux") {
      const raw = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return raw.split("\0").filter(Boolean).join(" ");
    }
    if (process.platform === "darwin") {
      const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 2000,
      });
      if (!result.error && result.status === 0) {
        return String(result.stdout || "").trim();
      }
      return null;
    }
    if (process.platform === "win32") {
      const result = spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.CommandLine }`,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 4000 },
      );
      if (!result.error && result.status === 0) {
        return String(result.stdout || "").trim();
      }
      return null;
    }
  } catch {}
  return null;
}

function verifyRunnerIdentity(pid, jobId) {
  const cmdLine = readProcessCommandLine(pid);
  if (!cmdLine) {
    // 无法读取命令行时退回 job/lock/PID 三重校验（已在 resolveRunnerTarget 完成）。
    return { ok: true, weak: true };
  }
  const normalized = cmdLine.replace(/\\/g, "/");
  const scriptName = path.basename(SCRIPT_PATH);
  if (
    normalized.includes("run-job") &&
    cmdLine.includes(jobId) &&
    normalized.includes(scriptName)
  ) {
    return { ok: true, weak: false };
  }
  return { ok: false, reason: "cmdline-mismatch" };
}

function resolveRunnerTarget(project, entry, job) {
  if (!job || !entry.jobId || job.id !== entry.jobId) {
    return { ok: false, reason: "job-missing" };
  }
  if (normalizeProject(job.project) !== normalizeProject(project)) {
    return { ok: false, reason: "job-project-mismatch" };
  }
  if (job.queueId && job.queueId !== entry.id) {
    return { ok: false, reason: "queue-id-mismatch" };
  }
  if (job.status !== "running" && job.status !== "queued") {
    return { ok: false, reason: "job-not-running" };
  }
  const role = roleOrDefault(entry.role);
  const worktreeId = job.worktreeId || entry.worktreeId || "";
  const lockRole = jobLockRole(
    role,
    job.id,
    Boolean(job.isolated),
    worktreeId,
  );
  const lock = readLock(project, lockRole);
  if (
    !lock ||
    lock.jobId !== job.id ||
    normalizeProject(lock.project || project) !== normalizeProject(project)
  ) {
    return { ok: false, reason: "lock-mismatch" };
  }
  const jobPid = Number(job.runnerPid);
  const lockPid = Number(lock.pid);
  let pid = Number.isInteger(jobPid) && jobPid > 0 ? jobPid : null;
  if (pid && Number.isInteger(lockPid) && lockPid > 0 && lockPid !== pid) {
    return { ok: false, reason: "pid-lock-mismatch", pid };
  }
  if (!pid) {
    if (!Number.isInteger(lockPid) || lockPid <= 0) {
      return { ok: false, reason: "pid-missing" };
    }
    pid = lockPid;
  }
  if (pid === process.pid) {
    return { ok: false, reason: "self-pid", pid };
  }
  if (!isProcessAlive(pid)) {
    return { ok: false, reason: "process-not-alive", pid };
  }
  const identity = verifyRunnerIdentity(pid, job.id);
  if (!identity.ok) {
    return { ok: false, reason: identity.reason, pid };
  }
  return {
    ok: true,
    pid,
    role,
    lockRole,
    worktreeId,
    job,
    identityWeak: Boolean(identity.weak),
  };
}

function terminateProcessTree(pid, jobId) {
  const alive = () => isProcessAlive(pid);
  let method = "";
  let signal = "";
  let detail = "";
  if (process.platform === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10000,
    });
    if (!result.error && result.status === 0) {
      method = "taskkill";
      signal = "taskkill";
    } else {
      detail =
        result.error?.message ||
        String(result.stderr || "").trim() ||
        `taskkill exit ${result.status}`;
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
      sleepSync(200);
      if (alive()) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
        signal = "SIGTERM+SIGKILL";
      } else {
        signal = "SIGTERM";
      }
      method = "process-kill";
      for (let i = 0; i < 10 && alive(); i += 1) sleepSync(50);
    }
  } else {
    let groupSignaled = false;
    try {
      process.kill(-pid, "SIGTERM");
      groupSignaled = true;
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    method = groupSignaled ? "process-group" : "pid-signal";
    signal = "SIGTERM";
    for (let i = 0; i < 10 && alive(); i += 1) sleepSync(50);
    if (alive()) {
      try {
        if (groupSignaled) process.kill(-pid, "SIGKILL");
        else process.kill(pid, "SIGKILL");
      } catch {}
      signal = "SIGTERM+SIGKILL";
      for (let i = 0; i < 10 && alive(); i += 1) sleepSync(50);
    }
  }
  if (alive()) {
    return {
      ok: false,
      pid,
      method,
      signal,
      error: detail || "Worker process still alive after termination attempt.",
    };
  }
  return { ok: true, pid, method, signal, error: detail };
}

function readLock(project, role = DEFAULT_ROLE) {
  return readJsonFile(lockPath(project, role));
}

function appendJobDir(jobId) {
  return path.join(appendsDir, path.basename(String(jobId || "")));
}

function listAppendRecords(jobId) {
  const dir = appendJobDir(jobId);
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => readJsonFile(path.join(dir, name)))
    .filter((record) => record && typeof record.text === "string");
}

function buildAppendPrompt(texts) {
  const numbered = texts
    .map((text, index) => `${index + 1}. ${text.trim()}`)
    .join("\n");
  return [
    "[aiswitch-collab 运行中追加指令]",
    "主代理在你工作期间新增了以下要求，请在本回合一并处理。这些是运行期间的新增要求，与先前要求冲突时以新要求为准；已完成且与新要求无关的部分不要重做。",
    numbered,
  ].join("\n\n");
}

function isCancelRequestedForJob(job) {
  const fresh = readJob(job.id);
  if (fresh?.cancelRequested) return true;
  if (!job.queueId) return false;
  const entries = readQueueEntries(job.project);
  return entries.some(
    (entry) => entry.id === job.queueId && entry.cancelRequested,
  );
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
    workspaceLockPath(project, options.worktreeId || ""),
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

function releaseWorkspaceLock(project, jobId, options = {}) {
  return releaseLockFile(
    workspaceLockPath(project, options.worktreeId || ""),
    jobId,
  );
}

function releaseJobLocks(
  project,
  role,
  jobId,
  accessMode = "exclusive",
  options = {},
) {
  if (jobId) unregisterExclusiveOwner(project, jobId);
  releaseLock(project, role, jobId);
  if (accessMode === "exclusive") {
    releaseWorkspaceLock(project, jobId, options);
  }
}

function exclusiveGateLockPath(project) {
  return path.join(locksDir, `${projectKey(project)}.exclusive.gate.lock`);
}

function exclusiveRegistryPath(project) {
  return path.join(locksDir, `${projectKey(project)}.exclusive.registry.json`);
}

function readExclusiveRegistry(project) {
  const parsed = readJsonFile(exclusiveRegistryPath(project));
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.owners)) {
    return { version: 1, owners: [] };
  }
  return {
    version: 1,
    owners: parsed.owners.filter(
      (owner) => owner && typeof owner === "object" && typeof owner.jobId === "string",
    ),
  };
}

function writeExclusiveRegistry(project, owners) {
  const file = exclusiveRegistryPath(project);
  if (!Array.isArray(owners) || owners.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeJsonFile(file, { version: 1, owners });
}

function withExclusiveGate(project, callback) {
  const file = exclusiveGateLockPath(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 250; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          project,
          acquiredAt: new Date().toISOString(),
        }) + "\n",
        "utf8",
      );
      fs.closeSync(fd);
      try {
        return callback();
      } finally {
        try {
          fs.rmSync(file, { force: true });
        } catch {}
      }
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      const existing = readJsonFile(file);
      if (!existing) {
        let stat = null;
        try {
          stat = fs.statSync(file);
        } catch {}
        if (!stat) continue;
        if (Date.now() - stat.mtimeMs < PARTIAL_LOCK_GRACE_MS) {
          sleepSync(20);
          continue;
        }
        fs.rmSync(file, { force: true });
        continue;
      }
      if (!isProcessAlive(existing.pid)) {
        fs.rmSync(file, { force: true });
        continue;
      }
      sleepSync(20);
    }
  }
  return { ok: false, gateBusy: true, error: "exclusive gate lock busy" };
}

function exclusiveOwnerIsAlive(project, owner) {
  const nowMs = Date.now();
  const acquiredMs = Date.parse(owner.acquiredAt || "") || 0;
  const age = nowMs - acquiredMs;
  const job = owner.jobId ? readJob(owner.jobId) : null;
  if (!job) return age < QUEUED_LOCK_GRACE_MS;
  if (job.status === "done" || job.status === "failed") return false;
  if (job.status !== "queued" && job.status !== "running") return false;
  const lockFile = workspaceLockPath(
    project,
    owner.scope === "worktree" ? owner.worktreeId || "" : "",
  );
  const lock = readJsonFile(lockFile);
  if (lock && lock.jobId === owner.jobId) {
    if (!isLockStale(lock, project)) return true;
    return age < QUEUED_LOCK_GRACE_MS;
  }
  return job.status === "queued" && age < QUEUED_LOCK_GRACE_MS;
}

function pruneStaleExclusiveOwners(project, owners) {
  return (Array.isArray(owners) ? owners : []).filter((owner) =>
    exclusiveOwnerIsAlive(project, owner),
  );
}

function registerExclusiveOwner(project, owner) {
  const result = withExclusiveGate(project, () => {
    const registry = readExclusiveRegistry(project);
    const owners = pruneStaleExclusiveOwners(project, registry.owners);
    const existing = owners.find((item) => item.jobId === owner.jobId);
    if (existing) {
      writeExclusiveRegistry(project, owners);
      return { ok: true, owner: existing };
    }
    const conflict = owners.find(
      (item) =>
        item.jobId !== owner.jobId &&
        (owner.scope === "shared" ||
          item.scope === "shared" ||
          (owner.scope === "worktree" &&
            item.scope === "worktree" &&
            owner.worktreeId &&
            item.worktreeId === owner.worktreeId)),
    );
    if (conflict) {
      writeExclusiveRegistry(project, owners);
      return { ok: false, conflict };
    }
    const next = {
      ...owner,
      acquiredAt: owner.acquiredAt || new Date().toISOString(),
    };
    owners.push(next);
    writeExclusiveRegistry(project, owners);
    return { ok: true, owner: next };
  });
  return result && typeof result === "object" ? result : { ok: false };
}

function ensureExclusiveOwnerRegistered(project, owner) {
  const registry = readExclusiveRegistry(project);
  const existing = registry.owners.find((item) => item.jobId === owner.jobId);
  if (existing) return { ok: true, owner: existing };
  return registerExclusiveOwner(project, owner);
}

function unregisterExclusiveOwner(project, jobId) {
  if (!jobId) return false;
  const registry = readExclusiveRegistry(project);
  if (!registry.owners.some((owner) => owner.jobId === jobId)) return false;
  try {
    withExclusiveGate(project, () => {
      const current = readExclusiveRegistry(project);
      const owners = pruneStaleExclusiveOwners(project, current.owners).filter(
        (owner) => owner.jobId !== jobId,
      );
      writeExclusiveRegistry(project, owners);
      return { ok: true };
    });
  } catch {}
  return true;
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
      mode: "queue",
      activated: false,
      activatedAt: null,
      updatedAt: null,
    };
  }
  return {
    version: 1,
    project,
    // 旧状态里的 multi（已移除的模式）与缺失 mode 一律兼容为 queue，
    // 不报错、不丢数据；队列与固定会话数据不变。
    mode: ["single", "queue"].includes(stored.mode) ? stored.mode : "queue",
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

const QUEUE_READ_ONLY_LIMIT = 3;
const QUEUE_FINISHED_LIMIT = 100;

function parseQueueConfig(config) {
  const maxRaw = config?.queueMaxReadOnlyParallel ?? QUEUE_READ_ONLY_LIMIT;
  const timeoutRaw = config?.queueRunningTimeoutMs ?? 0;
  const autoRetryRaw = config?.queueAutoRetry ?? false;
  if (!Number.isInteger(maxRaw) || maxRaw < 0) {
    return {
      ok: false,
      error: "queueMaxReadOnlyParallel must be a non-negative integer.",
    };
  }
  if (!Number.isInteger(timeoutRaw) || timeoutRaw < 0) {
    return {
      ok: false,
      error: "queueRunningTimeoutMs must be a non-negative integer.",
    };
  }
  if (typeof autoRetryRaw !== "boolean") {
    return {
      ok: false,
      error: "queueAutoRetry must be a boolean.",
    };
  }
  return {
    ok: true,
    maxReadOnlyParallel: maxRaw,
    runningTimeoutMs: timeoutRaw,
    autoRetry: autoRetryRaw,
  };
}

function queueSettings(config = loadConfig()) {
  const parsed = parseQueueConfig(config);
  if (parsed.ok) return parsed;
  return {
    ok: false,
    error: parsed.error,
    maxReadOnlyParallel: QUEUE_READ_ONLY_LIMIT,
    runningTimeoutMs: 0,
    autoRetry: false,
  };
}

const DEFAULT_FALLBACK_AFTER_CONSECUTIVE_FAILURES = 5;
const FALLBACK_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function resolveThinkingLevel(value, fallbackValue) {
  const candidate =
    typeof value === "string" && FALLBACK_THINKING_LEVELS.includes(value.trim())
      ? value.trim()
      : null;
  if (candidate) return candidate;
  const fallback =
    typeof fallbackValue === "string" &&
    FALLBACK_THINKING_LEVELS.includes(fallbackValue.trim())
      ? fallbackValue.trim()
      : "high";
  return fallback;
}

function fallbackSettings(config = loadConfig()) {
  const provider =
    typeof config?.fallbackProvider === "string"
      ? config.fallbackProvider.trim()
      : "";
  const model =
    typeof config?.fallbackModel === "string"
      ? config.fallbackModel.trim()
      : "";
  const rawThreshold = config?.fallbackAfterConsecutiveFailures;
  const threshold =
    Number.isInteger(rawThreshold) && rawThreshold >= 1 && rawThreshold <= 20
      ? rawThreshold
      : DEFAULT_FALLBACK_AFTER_CONSECUTIVE_FAILURES;
  const primaryProvider =
    typeof config?.provider === "string" ? config.provider.trim() : "";
  const primaryModel =
    typeof config?.model === "string" ? config.model.trim() : "";
  const configured = Boolean(provider && model);
  const sameAsPrimary =
    configured && provider === primaryProvider && model === primaryModel;
  // 备用思考档位独立配置；旧配置缺该字段时回落到主模型思考档位。
  const thinking = resolveThinkingLevel(
    config?.fallbackThinking,
    config?.thinking,
  );
  return {
    provider: configured && !sameAsPrimary ? provider : "",
    model: configured && !sameAsPrimary ? model : "",
    thinking,
    threshold,
    configured: configured && !sameAsPrimary,
    sameAsPrimary,
  };
}

function fallbackRetryDelayMs(attempt) {
  const override = Number(process.env.AISWITCH_COLLAB_FALLBACK_DELAY_MS);
  const base = Number.isFinite(override) && override >= 0 ? override : 250;
  return Math.min(base * Math.max(1, attempt), 2000);
}

function isSpawnFailure(result) {
  return Boolean(result?.error);
}

function isModelFailure(result) {
  if (!result) return false;
  if (result.error) return true;
  if (result.signal) return true;
  if (result.code === 0) return false;
  return true;
}

function queueDependencyState(entry, entries) {
  const byId = new Map(entries.map((item) => [item.id, item]));
  const deps = Array.isArray(entry.dependsOn) ? entry.dependsOn : [];
  const blockedBy = [];
  let satisfied = true;
  for (const depId of deps) {
    const dep = byId.get(depId);
    if (!dep || dep.status === "failed" || dep.status === "cancelled") {
      satisfied = false;
      blockedBy.push(depId);
    } else if (dep.status !== "done") {
      satisfied = false;
    }
  }
  return { satisfied, blocked: blockedBy.length > 0, blockedBy };
}

function setProjectMode(project, mode) {
  const now = new Date().toISOString();
  const next = { ...readProjectState(project), mode, updatedAt: now };
  writeJsonFile(projectStatePath(project), next);
  return next;
}

function queuePath(project) {
  return path.join(projectDir, projectKey(project) + ".queue.json");
}

function mailboxPath(project) {
  return path.join(projectDir, projectKey(project) + ".mailbox.json");
}

function readQueueEntries(project) {
  const parsed = readJsonFile(queuePath(project));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.entries)) return parsed.entries;
  return [];
}

function writeQueueEntries(project, entries) {
  writeJsonFile(queuePath(project), entries);
}

function readMailboxEntries(project) {
  const parsed = readJsonFile(mailboxPath(project));
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.entries)) return parsed.entries;
  return [];
}

function writeMailboxEntries(project, entries) {
  writeJsonFile(mailboxPath(project), entries);
}

function makeQueueId() {
  return `q-${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

function queueBriefHash(role, brief) {
  return crypto.createHash("sha256").update(`${role}\n${brief}`).digest("hex");
}

function mailboxEntryFromJob(jobLike, queueEntry) {
  return {
    id: jobLike.queueId || queueEntry?.id || "",
    queueId: jobLike.queueId || queueEntry?.id || "",
    jobId: jobLike.id || queueEntry?.jobId || "",
    project: jobLike.project || queueEntry?.project || "",
    role: roleOrDefault(jobLike.role || queueEntry?.role),
    status: jobLike.status || queueEntry?.status || "",
    summary: jobLike.summary || "",
    error: jobLike.error || "",
    logPath: jobLike.logPath || queueEntry?.logPath || "",
    reportPath: jobLike.reportPath || queueEntry?.reportPath || "",
    finishedAt: jobLike.finishedAt || new Date().toISOString(),
    notifyOnDone: Boolean(queueEntry?.notifyOnDone ?? jobLike.notifyOnDone),
    cancelRequested: Boolean(queueEntry?.cancelRequested),
    mainAgent: jobLike.mainAgent || queueEntry?.mainAgent || "",
    mainSessionId: jobLike.mainSessionId || queueEntry?.mainSessionId || "",
    noWake: Boolean(jobLike.noWake ?? queueEntry?.noWake),
    ...((queueEntry?.goalId || jobLike.goalId)
      ? {
          goalId: queueEntry?.goalId || jobLike.goalId,
          goalTaskId: queueEntry?.goalTaskId || jobLike.goalTaskId || "",
        }
      : {}),
  };
}

function appendMailboxEntry(project, entry) {
  if (!entry.id && !entry.jobId) return readMailboxEntries(project);
  const entries = readMailboxEntries(project);
  if (
    entries.some((item) => item.id === entry.id && item.jobId === entry.jobId)
  ) {
    return entries;
  }
  entries.push(entry);
  writeMailboxEntries(project, entries);
  return entries;
}

function applyQueueFailure(project, entry, jobLike, message) {
  const now = new Date().toISOString();
  entry.error = message;
  entry.summary = message;
  entry.logPath = jobLike.logPath || entry.logPath || "";
  if (jobLike.reportPath) entry.reportPath = jobLike.reportPath;
  entry.updatedAt = now;
  if (entry.cancelRequested) {
    entry.status = "cancelled";
    entry.cancelledAt = entry.cancelledAt || now;
    entry.finishedAt = now;
    entry.blocked = false;
    entry.blockedReason = "";
    if (!entry.goalId) {
      appendMailboxEntry(
        project,
        mailboxEntryFromJob({ ...jobLike, status: "cancelled" }, entry),
      );
    }
    return "cancelled";
  }
  const attempts = entry.attempts || 1;
  if (!entry.goalId && queueSettings().autoRetry && attempts < 2) {
    entry.status = "pending";
    entry.finishedAt = null;
    entry.blocked = false;
    entry.blockedReason = "";
    return "retry";
  }
  entry.status = "failed";
  entry.finishedAt = now;
  if (!entry.goalId) {
    appendMailboxEntry(project, mailboxEntryFromJob(jobLike, entry));
  }
  return "failed";
}

function applyQueueTerminal(project, entry, finishedJob, message = "") {
  const now = new Date().toISOString();
  const attempts = entry.attempts || finishedJob.attempts || 1;
  const abnormal =
    finishedJob.status === "failed" &&
    (finishedJob.exitCode !== 0 ||
      Boolean(finishedJob.signal) ||
      Boolean(finishedJob.error));
  entry.summary = finishedJob.summary || entry.summary || "";
  entry.error = finishedJob.error || message || "";
  entry.logPath = finishedJob.logPath || entry.logPath || "";
  if (finishedJob.reportPath) entry.reportPath = finishedJob.reportPath;
  if (typeof finishedJob.finalOutputTail === "string") {
    entry.finalOutputTail = finishedJob.finalOutputTail;
  }
  entry.updatedAt = now;
  if (finishedJob.id) entry.jobId = finishedJob.id;
  if (entry.cancelRequested || finishedJob.cancelRequested) {
    entry.cancelRequested = true;
    entry.status = "cancelled";
    entry.cancelledAt = entry.cancelledAt || finishedJob.finishedAt || now;
    entry.finishedAt = finishedJob.finishedAt || now;
    entry.blocked = false;
    entry.blockedReason = "";
    if (!entry.goalId) {
      appendMailboxEntry(
        project,
        mailboxEntryFromJob({ ...finishedJob, status: "cancelled" }, entry),
      );
    }
    return "cancelled";
  }
  if (!entry.goalId && abnormal && queueSettings().autoRetry && attempts < 2) {
    entry.status = "pending";
    entry.finishedAt = null;
    entry.blocked = false;
    entry.blockedReason = "";
    return "retry";
  }
  entry.status = finishedJob.status;
  entry.finishedAt = finishedJob.finishedAt || now;
  if (!entry.goalId) {
    appendMailboxEntry(project, mailboxEntryFromJob(finishedJob, entry));
  }
  return entry.status;
}

function syncQueueEntryFromJob(project, finishedJob) {
  if (!finishedJob) return null;
  const entries = readQueueEntries(project);
  const entry =
    entries.find(
      (item) => finishedJob.queueId && item.id === finishedJob.queueId,
    ) ||
    entries.find((item) => finishedJob.id && item.jobId === finishedJob.id);
  if (!entry) return null;
  applyQueueTerminal(project, entry, finishedJob, finishedJob.error || "");
  writeQueueEntries(project, entries);
  return entry;
}

function pruneFinishedQueueEntries(entries) {
  const finishedStatuses = new Set(["done", "failed", "cancelled"]);
  const finished = entries.filter((entry) =>
    finishedStatuses.has(entry.status),
  );
  if (finished.length <= QUEUE_FINISHED_LIMIT) return entries;
  const keep = new Set();
  for (const entry of entries) {
    if (finishedStatuses.has(entry.status)) continue;
    for (const depId of entry.dependsOn || []) keep.add(depId);
  }
  const timeOf = (entry) =>
    Date.parse(entry.finishedAt || entry.updatedAt || entry.createdAt || "") ||
    0;
  const sorted = [...finished].sort((a, b) => timeOf(b) - timeOf(a));
  for (const entry of sorted.slice(0, QUEUE_FINISHED_LIMIT)) {
    keep.add(entry.id);
  }
  return entries.filter(
    (entry) => !finishedStatuses.has(entry.status) || keep.has(entry.id),
  );
}

function reconcileQueue(project) {
  const entries = readQueueEntries(project);
  const timeoutMs = queueSettings().runningTimeoutMs;
  let changed = false;
  for (const entry of entries) {
    const now = new Date().toISOString();
    if (
      entry.cancelRequested &&
      entry.status !== "running" &&
      entry.status !== "cancelled"
    ) {
      entry.status = "cancelled";
      entry.cancelledAt = entry.cancelledAt || entry.finishedAt || now;
      entry.finishedAt = entry.finishedAt || now;
      entry.blocked = false;
      entry.blockedReason = "";
      entry.updatedAt = now;
      changed = true;
      continue;
    }
    if (entry.status === "pending") {
      if (entry.goalId && entry.goalDeadlineKept) {
        const keepReason =
          entry.blockedReason ||
          "Goal deadline reached; pending task kept by stopPolicy";
        if (entry.blocked !== true || entry.blockedReason !== keepReason) {
          entry.blocked = true;
          entry.blockedReason = keepReason;
          entry.updatedAt = now;
          changed = true;
        }
        continue;
      }
      const depState = queueDependencyState(entry, entries);
      const reason = depState.blocked
        ? `Dependency failed or cancelled: ${depState.blockedBy.join(", ")}`
        : "";
      if (
        entry.blocked !== depState.blocked ||
        (entry.blockedReason || "") !== reason
      ) {
        entry.blocked = depState.blocked;
        entry.blockedReason = reason;
        entry.updatedAt = now;
        changed = true;
      }
      continue;
    }
    if (entry.status !== "running" || !entry.jobId) continue;
    const job = readJob(entry.jobId);
    if (job && (job.status === "done" || job.status === "failed")) {
      applyQueueTerminal(
        project,
        entry,
        job,
        job.status === "failed"
          ? job.error || job.summary || "Job failed."
          : "",
      );
      changed = true;
      continue;
    }
    if (!job) {
      const message = "Queued job disappeared before finishing.";
      applyQueueFailure(
        project,
        entry,
        {
          id: entry.jobId,
          queueId: entry.id,
          project,
          role: entry.role,
          status: "failed",
          summary: message,
          error: message,
          logPath: entry.logPath || "",
          finishedAt: now,
          mainAgent: entry.mainAgent || "",
          mainSessionId: entry.mainSessionId || "",
          noWake: entry.noWake,
        },
        message,
      );
      changed = true;
      continue;
    }
    let timedOut = false;
    if (timeoutMs > 0) {
      const startedRaw =
        entry.startedAt ||
        job.startedAt ||
        entry.updatedAt ||
        job.updatedAt ||
        entry.createdAt;
      const startedMs = Date.parse(startedRaw || "");
      if (Number.isFinite(startedMs) && Date.now() - startedMs > timeoutMs) {
        timedOut = true;
      }
    }
    if (timedOut) {
      const message = `Queued job timed out after ${timeoutMs}ms (reconciled).`;
      const failedJob = {
        ...job,
        status: "failed",
        error: message,
        summary: message,
        finishedAt: now,
        updatedAt: now,
        wakeStatus: job.noWake
          ? "skipped"
          : job.mainAgent
            ? "failed"
            : "unavailable",
        wakeAgent: job.mainAgent || "",
        wakeError: job.noWake ? "" : message,
      };
      writeJob(failedJob);
      applyQueueFailure(project, entry, failedJob, message);
      changed = true;
      continue;
    }
    const lockRole = jobLockRole(
      roleOrDefault(entry.role),
      entry.jobId,
      Boolean(job.isolated ?? entry.isolated),
      job.worktreeId || entry.worktreeId || "",
    );
    const lock = readLock(project, lockRole);
    if (
      lock &&
      lock.jobId === entry.jobId &&
      job.status !== "done" &&
      job.status !== "failed" &&
      isLockStale(lock, project)
    ) {
      const message = "Worker process exited without finishing (reconciled).";
      const failedJob = {
        ...job,
        status: "failed",
        error: message,
        summary: message,
        finishedAt: now,
        updatedAt: now,
        wakeStatus: job.noWake
          ? "skipped"
          : job.mainAgent
            ? "failed"
            : "unavailable",
        wakeAgent: job.mainAgent || "",
        wakeError: job.noWake ? "" : message,
      };
      writeJob(failedJob);
      applyQueueFailure(project, entry, failedJob, message);
      changed = true;
    }
  }
  const pruned = pruneFinishedQueueEntries(entries);
  if (pruned.length !== entries.length) changed = true;
  if (changed) writeQueueEntries(project, pruned);
  return pruned;
}

function buildImmediateDonePrompt(project, entry) {
  const job = entry.jobId ? readJob(entry.jobId) : null;
  const reportPathRaw = entry.reportPath || job?.reportPath || "";
  const reportPath = reportPathRaw
    ? path.isAbsolute(reportPathRaw)
      ? reportPathRaw
      : path.resolve(project, reportPathRaw)
    : "";
  const summary = truncateText(entry.summary || entry.error || "", 500);
  const lines = [
    "[aiswitch-collab] Queue task immediate completion notification (notify-on-done) — this is not a new user task.",
    `Queue task ${entry.id} (${entry.role}) finished with status ${entry.status}.`,
    `queueId: ${entry.id}`,
    `jobId: ${entry.jobId || ""}`,
    `role: ${entry.role || "coder"}`,
    `status: ${entry.status}`,
    `summary: ${summary}`,
  ];
  if (reportPath) lines.push(`reportPath: ${reportPath}`);
  lines.push(`logPath: ${entry.logPath || job?.logPath || ""}`);
  lines.push(
    "The queue keeps running automatically; do not stop or clear pending tasks. Report this result to the user; if reportPath is present, read that report before reporting. Only report the result and summary; do not treat this as a new user request.",
  );
  return lines.join("\n");
}

function notifyImmediateQueueEntry(project, queueId) {
  let lockFile = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    lockFile = acquireBatchWakeLock(project);
    if (lockFile) break;
    sleepSync(50);
  }
  if (!lockFile) return false;
  try {
    const entries = readQueueEntries(project);
    const entry = entries.find((item) => item.id === queueId);
    if (
      !entry ||
      !entry.notifyOnDone ||
      !["done", "failed", "cancelled"].includes(entry.status) ||
      entry.immediateNotifiedAt
    ) {
      return false;
    }
    const job = entry.jobId ? readJob(entry.jobId) : null;
    const mainAgent = entry.mainAgent || job?.mainAgent || "";
    const mainSessionId = entry.mainSessionId || job?.mainSessionId || "";
    const noWake = Boolean(entry.noWake ?? job?.noWake);
    const finishedAt = new Date().toISOString();
    let wakeStatus = "skipped";
    let wakeError = "";
    if (!noWake) {
      if (!mainAgent || !mainSessionId) {
        wakeStatus = "unavailable";
        wakeError =
          "Main agent session not detected for immediate notification.";
      } else {
        let wake;
        try {
          wake = runWakeWithPrompt(
            {
              agent: mainAgent,
              sessionId: mainSessionId,
              prompt: buildImmediateDonePrompt(project, entry),
              cwd: project,
            },
            process.env,
          );
        } catch (error) {
          wake = {
            ok: false,
            error: error?.message || String(error),
            stdout: "",
            stderr: "",
          };
        }
        wakeStatus = wake.ok ? "success" : "failed";
        wakeError = wake.ok
          ? ""
          : truncateText(wake.error || "Wake command failed", 1000);
        if (entry.logPath || job?.logPath) {
          const logPath = entry.logPath || job?.logPath;
          try {
            if (wake.stdout)
              fs.appendFileSync(logPath, `\n[wake stdout]\n${wake.stdout}\n`);
            if (wake.stderr)
              fs.appendFileSync(logPath, `\n[wake stderr]\n${wake.stderr}\n`);
          } catch {}
        }
      }
    }
    entry.immediateNotifiedAt = finishedAt;
    entry.immediateNotifyStatus = wakeStatus;
    entry.immediateNotifyError = wakeError;
    entry.immediateWakeAgent = mainAgent;
    entry.updatedAt = finishedAt;
    writeQueueEntries(project, entries);
    if (job) {
      writeJob({
        ...job,
        wakeStatus,
        wakeAgent: mainAgent,
        wakeError,
        wakeFinishedAt: finishedAt,
      });
    }
    const role = roleOrDefault(entry.role);
    if (readState(project, role)) {
      updateState(project, role, {
        wakeStatus,
        wakeAgent: mainAgent,
        wakeError,
        wakeFinishedAt: finishedAt,
      });
    }
    const mailbox = readMailboxEntries(project);
    let mailboxChanged = false;
    const nextMailbox = mailbox.map((item) => {
      if (item.id === entry.id || (entry.jobId && item.jobId === entry.jobId)) {
        mailboxChanged = true;
        return {
          ...item,
          notifiedImmediately: true,
          immediateNotifyStatus: wakeStatus,
          immediateNotifiedAt: finishedAt,
          wakeStatus,
          wakeAgent: mainAgent,
          wakeError,
          wakeFinishedAt: finishedAt,
        };
      }
      return item;
    });
    if (mailboxChanged) writeMailboxEntries(project, nextMailbox);
    return true;
  } finally {
    releaseBatchWakeLock(lockFile);
  }
}

function flushImmediateNotifications(project) {
  const entries = readQueueEntries(project);
  for (const entry of entries) {
    if (
      entry.notifyOnDone &&
      !entry.immediateNotifiedAt &&
      ["done", "failed", "cancelled"].includes(entry.status)
    ) {
      notifyImmediateQueueEntry(project, entry.id);
    }
  }
}

function buildBatchWakePrompt(project, entries) {
  const lines = entries.map((entry) => {
    const detail = truncateText(entry.summary || entry.error || "", 300);
    return `- ${entry.id} (${entry.role}): ${entry.status}${detail ? ` — ${detail}` : ""} (log: ${entry.logPath || "-"})`;
  });
  return [
    "[aiswitch-collab] Queue batch completion event — this is not a new user task.",
    `Queue for ${project} finished ${entries.length} task(s).`,
    ...lines,
    "Only report done/failed and these worker summaries to the user. Do not read source or diffs, do not review the implementation, do not rerun tests, and do not modify files unless the user explicitly asks later. Do not treat this event as a new user request.",
  ].join("\n");
}

function recordBatchWakeResult(project, mailboxEntries, result) {
  const entries = readQueueEntries(project);
  for (const mailboxEntry of mailboxEntries) {
    const entry =
      entries.find((item) => item.id === mailboxEntry.id) ||
      entries.find(
        (item) => mailboxEntry.jobId && item.jobId === mailboxEntry.jobId,
      );
    if (entry) {
      entry.wakeStatus = result.wakeStatus;
      entry.wakeAgent = result.wakeAgent || "";
      entry.wakeError = result.wakeError || "";
      entry.wakeFinishedAt = result.wakeFinishedAt || null;
      entry.updatedAt = new Date().toISOString();
    }
    if (mailboxEntry.jobId) {
      const job = readJob(mailboxEntry.jobId);
      if (job) {
        writeJob({
          ...job,
          wakeStatus: result.wakeStatus,
          wakeAgent: result.wakeAgent || "",
          wakeError: result.wakeError || "",
          wakeFinishedAt: result.wakeFinishedAt || null,
        });
      }
    }
    const role = roleOrDefault(mailboxEntry.role);
    if (readState(project, role)) {
      updateState(project, role, {
        wakeStatus: result.wakeStatus,
        wakeAgent: result.wakeAgent || "",
        wakeError: result.wakeError || "",
        wakeFinishedAt: result.wakeFinishedAt || null,
      });
    }
  }
  writeQueueEntries(project, entries);
}

function acquireBatchWakeLock(project) {
  ensureDirs();
  const file = mailboxPath(project) + ".wake.lock";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
        }) + "\n",
        "utf8",
      );
      fs.closeSync(fd);
      return file;
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      const existing = readJsonFile(file);
      if (existing && isProcessAlive(existing.pid)) return null;
      fs.rmSync(file, { force: true });
    }
  }
  return null;
}

function releaseBatchWakeLock(file) {
  if (!file) return;
  const lock = readJsonFile(file);
  if (lock && lock.pid && lock.pid !== process.pid) return;
  fs.rmSync(file, { force: true });
}

async function evaluateBatchWake(project, completedJob) {
  // 已通过 notify-on-done 立即通知的任务不再进入批量唤醒，避免重复。
  const mailbox = readMailboxEntries(project).filter(
    (entry) => !entry.notifiedImmediately && !entry.goalId,
  );
  if (!mailbox.length) return { woken: false };
  const entries = readQueueEntries(project);
  const nonGoalEntries = entries.filter((entry) => !entry.goalId);
  const pending = nonGoalEntries.filter((entry) => entry.status === "pending");
  const running = nonGoalEntries.filter((entry) => entry.status === "running");
  const completedEntry =
    entries.find((entry) => entry.id === completedJob?.queueId) ||
    entries.find(
      (entry) => completedJob?.id && entry.jobId === completedJob.id,
    );
  const cancelRequestedCompleted =
    Boolean(completedEntry?.cancelRequested) ||
    mailbox.some(
      (entry) => entry.cancelRequested && entry.jobId === completedJob?.id,
    );
  const blockedPending = pending.filter((entry) => entry.blocked);
  const activePending = pending.filter((entry) => !entry.blocked);
  const drained = running.length === 0 && activePending.length === 0;
  if (!drained && !cancelRequestedCompleted) return { woken: false };

  const lockFile = acquireBatchWakeLock(project);
  if (!lockFile) return { woken: false };
  try {
    const currentMailbox = readMailboxEntries(project).filter(
      (entry) => !entry.notifiedImmediately && !entry.goalId,
    );
    if (!currentMailbox.length) return { woken: false };
    const finishedAt = new Date().toISOString();
    const target = currentMailbox.find(
      (entry) => !entry.noWake && entry.mainAgent && entry.mainSessionId,
    );
    if (!target) {
      const allSkipped = currentMailbox.every((entry) => entry.noWake);
      recordBatchWakeResult(project, currentMailbox, {
        wakeStatus: allSkipped ? "skipped" : "unavailable",
        wakeAgent: "",
        wakeError: allSkipped
          ? ""
          : "Main agent session not detected for queued batch.",
        wakeFinishedAt: finishedAt,
      });
      writeMailboxEntries(project, []);
      return { woken: false };
    }
    const promptEntries = [
      ...currentMailbox,
      ...blockedPending.map((entry) => ({
        id: entry.id,
        role: entry.role,
        status: "blocked",
        summary: entry.blockedReason || "Dependency failed or cancelled.",
        error: "",
        logPath: entry.logPath || "",
      })),
    ];
    const prompt = buildBatchWakePrompt(project, promptEntries);
    const wake = runWakeWithPrompt(
      {
        agent: target.mainAgent,
        sessionId: target.mainSessionId,
        prompt,
        cwd: project,
      },
      process.env,
    );
    const wakeStatus = wake.ok ? "success" : "failed";
    const wakeError = wake.ok
      ? ""
      : truncateText(wake.error || "Wake command failed", 1000);
    if (completedJob?.logPath) {
      try {
        if (wake.stdout)
          fs.appendFileSync(
            completedJob.logPath,
            `\n[wake stdout]\n${wake.stdout}\n`,
          );
        if (wake.stderr)
          fs.appendFileSync(
            completedJob.logPath,
            `\n[wake stderr]\n${wake.stderr}\n`,
          );
      } catch {}
    }
    recordBatchWakeResult(project, currentMailbox, {
      wakeStatus,
      wakeAgent: target.mainAgent,
      wakeError,
      wakeFinishedAt: finishedAt,
    });
    writeMailboxEntries(project, []);
    return { woken: true, wakeStatus, wakeError };
  } finally {
    releaseBatchWakeLock(lockFile);
  }
}

async function dispatchQueue(project, options = {}) {
  reconcileQueue(project);
  const entries = readQueueEntries(project);
  const maxReadOnly = queueSettings().maxReadOnlyParallel;
  const dispatched = [];
  let goalDispatchFailed = false;
  const goalRuntimeCache = new Map();
  const candidates = entries
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        entry.status === "pending" &&
        !entry.cancelRequested &&
        !entry.goalDeadlineKept,
    )
    .sort((left, right) => {
      const priorityDiff =
        Number(right.entry.priority || 0) - Number(left.entry.priority || 0);
      if (priorityDiff !== 0) return priorityDiff;
      const timeDiff = String(left.entry.createdAt || "").localeCompare(
        String(right.entry.createdAt || ""),
      );
      return timeDiff !== 0 ? timeDiff : left.index - right.index;
    })
    .map(({ entry }) => entry);
  for (const entry of candidates) {
    if (entry.status !== "pending") continue;
    const depState = queueDependencyState(entry, entries);
    if (depState.blocked) {
      entry.blocked = true;
      entry.blockedReason = `Dependency failed or cancelled: ${depState.blockedBy.join(", ")}`;
      writeQueueEntries(project, entries);
      continue;
    }
    if (!depState.satisfied) continue;
    if (entry.goalId && entry.goalDeadlineKept) continue;
    if (entry.goalId && !goalEntryDispatchAllowed(project, entry.goalId)) {
      continue;
    }
    const running = entries.filter((item) => item.status === "running");
    const runningExclusive = running.filter(
      (item) => item.accessMode === "exclusive",
    ).length;
    const runningReadOnly = running.filter(
      (item) => item.accessMode !== "exclusive",
    ).length;
    if (entry.worktreeId) {
      if (running.some((item) => item.worktreeId === entry.worktreeId)) {
        continue;
      }
      const sharedExclusiveRunning = running.filter(
        (item) => !item.worktreeId && item.accessMode === "exclusive",
      ).length;
      if (entry.accessMode === "exclusive" && sharedExclusiveRunning > 0) {
        continue;
      }
      if (!goalRuntimeCache.has(entry.goalId || "")) {
        let info = null;
        const stateResult = readGoalState(project);
        if (stateResult.ok) {
          const goal = stateResult.state.goals.find(
            (item) => item.goalId === entry.goalId,
          );
          if (goal && goal.status === "running" && goalWorktreeEnabled(goal)) {
            info = {
              ok: true,
              effectiveParallelism: goalWorktreeEffectiveParallelism(goal),
            };
          }
        }
        goalRuntimeCache.set(entry.goalId || "", info);
      }
      const goalInfo = goalRuntimeCache.get(entry.goalId || "");
      if (!goalInfo || !goalInfo.ok || goalInfo.effectiveParallelism < 1) {
        continue;
      }
      if (entry.accessMode !== "exclusive" && runningReadOnly >= maxReadOnly) {
        continue;
      }
      const runningWorktreeForGoal = running.filter(
        (item) => item.worktreeId && item.goalId === entry.goalId,
      ).length;
      if (runningWorktreeForGoal >= goalInfo.effectiveParallelism) continue;
    } else {
      if (entry.accessMode === "exclusive" && runningExclusive >= 1) continue;
      if (entry.accessMode !== "exclusive" && runningReadOnly >= maxReadOnly) {
        continue;
      }
    }
    const nextAttempts = (entry.attempts || 0) + 1;
    const result = await launchDispatchedJob(project, {
      role: entry.role,
      accessMode: entry.accessMode,
      task: entry.brief,
      roleDefinition: entry.roleDefinition,
      roleSource: entry.roleSource,
      noWake: Boolean(entry.noWake),
      notifyOnDone: Boolean(entry.notifyOnDone),
      queueId: entry.id,
      attempts: nextAttempts,
      mainAgent: entry.mainAgent || "",
      mainSessionId: entry.mainSessionId || "",
      hasMainOverride: true,
      goalId: entry.goalId || "",
      goalTaskId: entry.goalTaskId || "",
      goalPhase: entry.goalPhase || "",
      goalRound: Number.isInteger(entry.goalRound) ? entry.goalRound : 0,
      isolated: Boolean(entry.isolated),
      worktreeId: entry.worktreeId || "",
      worktreePath: entry.worktreePath || "",
      branch: entry.branch || "",
    });
    if (result.ok) {
      entry.status = "running";
      entry.jobId = result.job.id;
      entry.logPath = result.job.logPath || entry.logPath || "";
      entry.attempts = nextAttempts;
      entry.startedAt = new Date().toISOString();
      entry.updatedAt = entry.startedAt;
      entry.blocked = false;
      entry.blockedReason = "";
      dispatched.push(entry);
    } else if (result.code === "PROJECT_BUSY") {
      writeQueueEntries(project, entries);
      continue;
    } else {
      const now = new Date().toISOString();
      entry.status = "failed";
      entry.error = result.error || "Failed to dispatch queued task.";
      entry.summary = entry.error;
      entry.finishedAt = now;
      entry.updatedAt = now;
      if (entry.goalId) goalDispatchFailed = true;
      if (!entry.goalId) {
        appendMailboxEntry(
          project,
          mailboxEntryFromJob(
            {
              id: entry.jobId || "",
              queueId: entry.id,
              project,
              role: entry.role,
              status: "failed",
              summary: entry.summary,
              error: entry.error,
              logPath: entry.logPath || "",
              finishedAt: now,
              mainAgent: entry.mainAgent || "",
              mainSessionId: entry.mainSessionId || "",
              noWake: entry.noWake,
            },
            entry,
          ),
        );
      }
    }
    writeQueueEntries(project, entries);
  }
  writeQueueEntries(project, entries);
  if (goalDispatchFailed && !options.skipGoalAdvance) {
    try {
      await advanceRunningGoals(project);
    } catch {}
  }
  return dispatched;
}

async function handleQueueJobFinished(project, finishedJob) {
  reconcileQueue(project);
  await advanceRunningGoals(project);
  await drainPendingGoalAdvances(project);
  await dispatchQueue(project);
  flushImmediateNotifications(project);
  await evaluateBatchWake(project, finishedJob);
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
    "2. If activated is true, load and follow the `aiswitch-collab` Skill for this turn (read its SKILL.md if the full text is not already in context), check the bridge role library if needed, and dispatch workspace work to the appropriate fixed Pi Worker role. First determine the domain from the goal, affected files, and git status (use explore first when unsure). Routing is deterministic: frontend-only -> coder-frontend; backend/Rust/bridge-only -> coder-backend; docs/README/release materials-only -> coder-docs; frontend+backend -> split into separate dependency-ordered tasks for the matching roles, and use coder only when the brief explicitly states the tightly coupled cross-domain reason. Tests/acceptance -> verifier, build/CI/package -> builder, inspection -> explore, diff review -> reviewer; do not default every task to coder. Every brief must state the domain, allowed paths, forbidden paths, acceptance/verification commands, and dependencies/predecessor tasks; a role that finds it needs another domain must stop and report instead of editing outside its boundary. For multi-phase work, dispatch only the current phase and dispatch the next phase after the wake.",
    "3. The main agent must not implement, fix, test, build, review diffs, investigate CI, commit, or push itself in this project. This includes acceptance checks after a worker completes.",
    "4. This applies even when the Skill was not invoked again, immediately after a worker completion wake, and when the user only says “next step”, “continue”, or “ok”.",
    "5. After dispatch, report the role, job id, and wake status, then end the turn. Do not poll or wait.",
    "6. On a worker completion wake, first run `queue list` to reconcile pending tasks (confirm each was dispatched or is still queued), then report the result and continue the loop in the same turn: if a next phase remains and no user-only decision is needed, dispatch it immediately to the appropriate role; stop only when the whole task is complete, blocked, or needs the user.",
    "7. If a dispatch collides with a busy worker slot it must be queued on disk (the bridge queues `send` automatically on busy and returns a queue id); never leave it only as a conversational todo.",
    '8. If the user adds requirements while a worker job is still running, append them with `append --project "<project>" --job <job-id> --prompt "<text>"` (or --task-file); the worker receives them at the next turn boundary without interrupting the current turn. For queued, completed, or failed jobs use a new `send`/`enqueue` instead.',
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
    "Do not read source or diffs, do not review the implementation yourself, do not rerun tests yourself, and do not modify files yourself; route any such follow-up work to coder-frontend, coder-backend, coder-docs, builder, verifier, explore, or reviewer as appropriate (coder only for an explicitly justified tightly coupled cross-domain task). Do not treat this event as a new user request.",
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
    const reportNote =
      roleName === "explore"
        ? `\nFor an explore research task, put the final report body between ${REPORT_BEGIN_MARKER} and ${REPORT_END_MARKER} in your final reply; the bridge saves it to docs/research/<jobId>.md. Do not write project files directly with shell commands.`
        : "";
    return `${combined}\n\n---\n[aiswitch-collab read-only worker] Inspect/research the task above using only the provided read-only tools. Never modify project files (no edit/write tools). Read-only shell commands for inspection/search are allowed; destructive commands and writing source files are forbidden. Finish with a concise evidence-based report. Do not dump full logs.${reportNote}`;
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

function runWakeWithPrompt({ agent, sessionId, prompt, cwd }, env) {
  const invocation = buildWakeInvocation(agent, sessionId, prompt, env);
  if (!invocation) {
    return {
      ok: false,
      error: sessionId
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
    cwd,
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

function runWake(job, summary, logPath, env) {
  return runWakeWithPrompt(
    {
      agent: job.mainAgent,
      sessionId: job.mainSessionId,
      prompt: buildWakePrompt({ job, summary, logPath }),
      cwd: job.project,
    },
    env,
  );
}

async function executePiJobOnce(job, logStream) {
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
        cwd: job.worktreePath || job.project,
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

async function executePiJob(job, logStream) {
  const fallback = fallbackSettings();
  const hasFallback = fallback.configured;
  const threshold = fallback.threshold;
  let provider = job.provider;
  let model = job.model;
  let thinking = job.thinking;
  let primaryFailures = 0;
  let fallbackFailures = 0;
  let usingFallback = false;
  let lastResult = null;
  const maxAttempts = hasFallback ? threshold * 2 : 1;
  const limit = hasFallback ? maxAttempts : 1;
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    const attemptJob = { ...job, provider, model, thinking };
    lastResult = await executePiJobOnce(attemptJob, logStream);
    if (!lastResult.error && lastResult.code === 0) {
      return {
        ...lastResult,
        modelUsed: { provider, model, thinking },
        fallbackUsed: usingFallback,
        primaryFailureCount: primaryFailures,
      };
    }
    if (isSpawnFailure(lastResult)) {
      // 启动本身失败（例如找不到可执行文件）重试没有意义。
      return {
        ...lastResult,
        modelUsed: { provider, model, thinking },
        fallbackUsed: usingFallback,
        primaryFailureCount: primaryFailures,
      };
    }
    if (!hasFallback) {
      return {
        ...lastResult,
        modelUsed: { provider, model, thinking },
        fallbackUsed: false,
        primaryFailureCount: primaryFailures + 1,
      };
    }
    if (!usingFallback) {
      primaryFailures += 1;
      if (primaryFailures >= threshold) {
        usingFallback = true;
        provider = fallback.provider;
        model = fallback.model;
        thinking = fallback.thinking;
        writeLog(
          logStream,
          `\n[model-fallback] primary ${job.provider}/${job.model} (thinking ${job.thinking}) failed ${primaryFailures} consecutive time(s); switching to fallback ${provider}/${model} (thinking ${thinking})\n`,
        );
        continue;
      }
      writeLog(
        logStream,
        `\n[model-fallback] primary ${provider}/${model} (thinking ${thinking}) failure ${primaryFailures}/${threshold}; retrying primary\n`,
      );
      const delay = fallbackRetryDelayMs(primaryFailures);
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    fallbackFailures += 1;
    writeLog(
      logStream,
      `\n[model-fallback] fallback ${provider}/${model} (thinking ${thinking}) failure ${fallbackFailures}/${threshold}\n`,
    );
    if (fallbackFailures >= threshold) break;
    const delay = fallbackRetryDelayMs(fallbackFailures);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return {
    ...(lastResult || {
      code: null,
      signal: null,
      error: null,
      stdout: "",
      stderr: "",
    }),
    modelUsed: { provider, model, thinking },
    fallbackUsed: usingFallback,
    primaryFailureCount: primaryFailures,
    fallbackFailureCount: fallbackFailures,
  };
}

async function finalizeJob(job, result, logStream) {
  const success = !result.error && result.code === 0;
  const status = success ? "done" : "failed";
  const baseSummary = buildJobSummary({ ...result, success });
  const deliveredAppends = Number.isInteger(job.appendsDelivered)
    ? job.appendsDelivered
    : 0;
  const fallbackNote = result.fallbackUsed
    ? `（主模型连续失败 ${Number(result.primaryFailureCount) || 0} 次后已降级备用模型 ${result.modelUsed?.provider || ""}/${result.modelUsed?.model || ""}（思考档位 ${result.modelUsed?.thinking || ""}））`
    : "";
  const summary = redactGoalText(
    `${baseSummary}${deliveredAppends > 0 ? `（含 ${deliveredAppends} 条运行中追加指令）` : ""}${fallbackNote}`,
    MAX_SUMMARY_CHARS,
  );
  const errorText = redactGoalText(
    buildJobError({ ...result, success }),
    MAX_ERROR_CHARS,
  );
  const finishedAt = new Date().toISOString();
  const wakeAgent = job.mainAgent || "";
  const canWake = !job.noWake && Boolean(job.mainAgent && job.mainSessionId);
  let wakeStatus = job.noWake
    ? "skipped"
    : canWake
      ? job.queueId
        ? "queued"
        : "pending"
      : "unavailable";
  let wakeError = job.noWake
    ? ""
    : canWake
      ? ""
      : "Main agent session not detected at dispatch time.";

  let reportPath = null;
  if (success) {
    try {
      reportPath = writeJobReport(job, result.stdout);
    } catch (error) {
      writeLog(
        logStream,
        `\n[report] failed to save report: ${error?.message || error}\n`,
      );
    }
  }
  const completedJob = {
    ...job,
    status,
    exitCode: result.code ?? null,
    signal: result.signal ?? null,
    error: errorText,
    summary,
    logPath: job.logPath,
    reportPath,
    modelUsed: result.modelUsed || null,
    fallbackUsed: Boolean(result.fallbackUsed),
    primaryFailureCount: Number.isInteger(result.primaryFailureCount)
      ? result.primaryFailureCount
      : 0,
    finishedAt,
    updatedAt: finishedAt,
    finalOutputTail: redactGoalSensitive(
      tailText(result.stdout || "", MAX_FINAL_OUTPUT_TAIL_CHARS),
    ),
    wakeStatus,
    wakeAgent,
    wakeError,
    wakeFinishedAt: null,
  };

  // Persist the Pi result before invoking the main agent. A slow or failed
  // wake command must never hide or roll back a completed worker task.
  const role = roleOrDefault(job.role);
  writeJob(completedJob);
  if (!jobHasIsolatedSession(job)) {
    updateState(job.project, role, {
      lastJobId: job.id,
      lastStatus: status,
      lastError: errorText,
      lastSummary: summary,
      lastLogPath: job.logPath,
      lastReportPath: reportPath || "",
      wakeStatus,
      wakeAgent,
      wakeError,
      wakeFinishedAt: null,
    });
  }

  if (job.queueId) {
    syncQueueEntryFromJob(job.project, completedJob);
    return completedJob;
  }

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
  if (!jobHasIsolatedSession(job)) {
    updateState(job.project, role, {
      wakeStatus,
      wakeAgent,
      wakeError,
      wakeFinishedAt,
    });
  }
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
  const isolated = Boolean(job.isolated);
  const sessionIsolated = jobHasIsolatedSession(job);
  const worktreeId = job.worktreeId || "";
  const lockOptions = worktreeId ? { worktreeId } : {};
  const lockRole = jobLockRole(role, job.id, isolated, worktreeId);
  const sessionLock = acquireLock(project, lockRole, job.id, {
    takeover: true,
  });
  if (!sessionLock.ok) {
    const message = `Role ${role} already has another fixed-session job (${sessionLock.owner?.jobId || "unknown"}).`;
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
    releaseJobLocks(project, lockRole, job.id, accessMode, lockOptions);
    if (failed.queueId) {
      syncQueueEntryFromJob(project, failed);
      await handleQueueJobFinished(project, failed);
    }
    return 1;
  }
  if (accessMode === "exclusive") {
    const workspaceLock = acquireWorkspaceLock(project, role, job.id, {
      takeover: true,
      ...lockOptions,
    });
    if (!workspaceLock.ok) {
      const ownerRole = workspaceLock.owner?.role || "another role";
      const message = `Project already has an exclusive worker (${ownerRole}, job ${workspaceLock.owner?.jobId || "unknown"}).`;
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
      releaseJobLocks(project, lockRole, job.id, accessMode, lockOptions);
      if (failed.queueId) {
        syncQueueEntryFromJob(project, failed);
        await handleQueueJobFinished(project, failed);
      }
      return 1;
    }
    const gate = ensureExclusiveOwnerRegistered(project, {
      jobId: job.id,
      scope: jobHasWorktreeScope(job) || worktreeId ? "worktree" : "shared",
      worktreeId: worktreeId || "",
      role,
      acquiredAt: new Date().toISOString(),
    });
    if (!gate.ok) {
      const conflict = gate.conflict || {};
      const message = `Project exclusive coordination busy${
        conflict.jobId ? ` with job ${conflict.jobId}` : ""
      }${gate.error ? `: ${gate.error}` : ""}.`;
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
      releaseJobLocks(project, lockRole, job.id, accessMode, lockOptions);
      if (failed.queueId) {
        syncQueueEntryFromJob(project, failed);
        await handleQueueJobFinished(project, failed);
      }
      return 1;
    }
  }
  let logStream = null;
  let finishedJob = null;
  let exitCode = 1;
  try {
    const startedAt = new Date().toISOString();
    updateJob(job.id, {
      status: "running",
      startedAt,
      updatedAt: startedAt,
      runnerPid: process.pid,
    });
    if (!sessionIsolated) {
      updateState(project, role, { lastJobId: job.id, lastStatus: "running" });
    }
    fs.mkdirSync(path.dirname(job.logPath), { recursive: true });
    logStream = fs.createWriteStream(job.logPath, { flags: "a" });
    logStream.on("error", () => {});
    writeLog(
      logStream,
      `[${startedAt}] aiswitch-collab job ${job.id}\n[project] ${job.project}\n[role] ${role}\n[session] ${job.sessionId}\n`,
    );

    let result;
    let currentJob = job;
    let turns = Number.isInteger(job.turns) ? job.turns : 0;
    let appendsDelivered = Number.isInteger(job.appendsDelivered)
      ? job.appendsDelivered
      : 0;
    let appendIds = Array.isArray(job.appendIds) ? [...job.appendIds] : [];
    let appendOverflow = false;
    try {
      result = await executePiJob(currentJob, logStream);
      turns += 1;
      updateJob(job.id, {
        turns,
        appendsDelivered,
        appendIds,
        updatedAt: new Date().toISOString(),
      });
      // 回合间投递运行中追加：锁仍在本 runJob 内持有，同一 sessionId/tools 续跑。
      while (!result.error && result.code === 0) {
        if (isCancelRequestedForJob(currentJob)) break;
        const delivered = new Set(appendIds);
        const pending = listAppendRecords(job.id).filter(
          (record) => !delivered.has(record.id),
        );
        if (pending.length === 0) break;
        if (turns >= MAX_APPEND_TURNS) {
          appendOverflow = true;
          writeLog(
            logStream,
            `\n[append] turn limit (${MAX_APPEND_TURNS}) reached; ${pending.length} append(s) not delivered\n`,
          );
          updateJob(job.id, {
            appendOverflow: true,
            pendingAppends: pending.length,
            updatedAt: new Date().toISOString(),
          });
          break;
        }
        const prompt = buildAppendPrompt(pending.map((record) => record.text));
        pending.forEach((record) => appendIds.push(record.id));
        appendsDelivered += pending.length;
        updateJob(job.id, {
          turns,
          appendsDelivered,
          appendIds,
          updatedAt: new Date().toISOString(),
        });
        writeLog(
          logStream,
          `\n[append] delivering ${pending.length} append(s) as turn ${turns + 1}\n`,
        );
        currentJob = {
          ...(readJob(job.id) || currentJob),
          task: prompt,
        };
        result = await executePiJob(currentJob, logStream);
        turns += 1;
        updateJob(job.id, {
          turns,
          appendsDelivered,
          appendIds,
          updatedAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      result = {
        code: null,
        signal: null,
        error,
        stdout: "",
        stderr: "",
      };
    }
    const freshJob = readJob(job.id) || currentJob;
    finishedJob = await finalizeJob(
      {
        ...freshJob,
        turns,
        appendsDelivered,
        appendIds,
        ...(appendOverflow ? { appendOverflow: true } : {}),
      },
      result,
      logStream,
    );
    exitCode = !result.error && result.code === 0 ? 0 : result.code || 1;
  } catch (error) {
    const message = truncateText(
      error?.stack || error?.message || String(error),
      MAX_ERROR_CHARS,
    );
    const failedAt = new Date().toISOString();
    finishedJob = {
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
    writeJob(finishedJob);
    if (!sessionIsolated) {
      updateState(project, role, {
        lastJobId: job.id,
        lastStatus: "failed",
        lastError: message,
        lastSummary: finishedJob.summary,
        lastLogPath: job.logPath,
        wakeStatus: finishedJob.wakeStatus,
        wakeAgent: finishedJob.wakeAgent,
        wakeError: finishedJob.wakeError,
      });
    }
    if (finishedJob.queueId) syncQueueEntryFromJob(project, finishedJob);
    exitCode = 1;
  } finally {
    if (logStream) {
      await new Promise((resolve) => logStream.end(resolve));
    }
    releaseJobLocks(project, lockRole, job.id, accessMode, lockOptions);
  }
  if (finishedJob?.queueId) {
    try {
      await handleQueueJobFinished(project, finishedJob);
    } catch {}
  } else if (finishedJob) {
    try {
      reconcileQueue(project);
      await dispatchQueue(project);
    } catch {}
  }
  return exitCode;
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

function appendToJob(project, params) {
  let text = "";
  try {
    text = params.taskFile
      ? fs.readFileSync(path.resolve(params.taskFile), "utf8")
      : params.prompt || "";
  } catch (error) {
    printJson({
      ok: false,
      project,
      code: "TASK_READ_FAILED",
      error: `Unable to read task file: ${error.message || String(error)}`,
    });
    return 2;
  }
  if (!text.trim()) {
    printJson({
      ok: false,
      project,
      code: "TASK_REQUIRED",
      error:
        "No append text provided. Use --task-file <file> or --prompt <text>.",
    });
    return 2;
  }
  if (text.length > MAX_APPEND_CHARS) {
    printJson({
      ok: false,
      project,
      code: "TASK_TOO_LARGE",
      error: `Append text exceeds ${MAX_APPEND_CHARS} characters.`,
    });
    return 2;
  }
  const jobId = params.jobId || "";
  const job = readJob(jobId);
  if (!job) {
    printJson({
      ok: false,
      project,
      jobId,
      code: "JOB_NOT_FOUND",
      error: `Job not found: ${jobId || "(missing --job)"}`,
    });
    return 2;
  }
  if (normalizeProject(job.project) !== project) {
    printJson({
      ok: false,
      project,
      jobId: job.id,
      code: "JOB_PROJECT_MISMATCH",
      error: "Job does not belong to this project.",
    });
    return 2;
  }
  if (job.status !== "running" && job.status !== "queued") {
    printJson({
      ok: false,
      project,
      jobId: job.id,
      code: "JOB_NOT_RUNNING",
      error: `Job is not running or queued (status: ${job.status || "unknown"}).`,
    });
    return 2;
  }
  const role = roleOrDefault(job.role);
  if (job.status === "running") {
    const lock = readLock(project, role);
    if (!lock || lock.jobId !== job.id || isLockStale(lock, project)) {
      printJson({
        ok: false,
        project,
        jobId: job.id,
        code: "WORKER_EXITED",
        error: "Worker process for this job has exited or its lock was taken.",
      });
      return 2;
    }
  }
  ensureDirs();
  const dir = appendJobDir(job.id);
  fs.mkdirSync(dir, { recursive: true });
  const existing = listAppendRecords(job.id);
  const seq = existing.length + 1;
  const appendId = `${String(seq).padStart(4, "0")}-${crypto.randomBytes(4).toString("hex")}`;
  const record = {
    id: appendId,
    seq,
    jobId: job.id,
    project,
    role,
    text,
    createdAt: new Date().toISOString(),
  };
  writeJsonFile(path.join(dir, `${appendId}.json`), record);
  const delivered = Array.isArray(job.appendIds) ? job.appendIds.length : 0;
  printJson({
    ok: true,
    appended: true,
    jobId: job.id,
    appendId,
    status: job.status,
    pendingAppends: existing.length + 1 - delivered,
    delivery: "next-turn",
    role,
  });
  return 0;
}

function sendError(project, role, message, code = "DISPATCH_FAILED") {
  printJson({ ok: false, project, role, error: message, code });
  return 2;
}

async function launchDispatchedJob(project, params) {
  const role = params.role;
  const accessMode = params.accessMode;
  const config = params.config || loadConfig();
  const piCli = params.piCli || resolvePiCli(config);
  if (!piCli) {
    return {
      ok: false,
      code: "PI_CLI_MISSING",
      error: "Pi CLI not found. Install Pi or set AISWITCH_PI_CLI.",
    };
  }
  const resolvedRole = resolveRoleDefinition(role);
  let roleDefinition = params.roleDefinition;
  // 旧队列条目可能带空 prompt 的 roleDefinition；若角色在当前角色库/内置定义
  // 中有效则用当前定义补齐，未知角色仍拒绝。
  if (!roleDefinition || !String(roleDefinition.prompt || "").trim()) {
    roleDefinition = resolvedRole.definition;
  }
  if (!roleDefinition || !String(roleDefinition.prompt || "").trim()) {
    return {
      ok: false,
      code: "UNKNOWN_ROLE",
      error: `Unknown role '${role}'. Save a role definition before dispatching.`,
    };
  }
  const roleSource = params.roleSource || resolvedRole.source;
  const jobId = makeJobId();
  const isolated = Boolean(params.isolated);
  const worktreeScope = validateGoalWorktreeJobScope(project, params);
  if (!worktreeScope.ok) {
    return {
      ok: false,
      code: "WORKTREE_SCOPE_INVALID",
      error: worktreeScope.error,
    };
  }
  const worktreeId = worktreeScope.worktreeId || "";
  const branch = worktreeScope.branch || "";
  const worktreePath = worktreeScope.worktreePath || "";
  const worktreeScoped = worktreeScope.worktreeScoped === true;
  const sessionIsolated = isolated || worktreeScoped;
  const lockOptions = worktreeId ? { worktreeId } : {};
  const lockRole = jobLockRole(role, jobId, isolated, worktreeId);
  const lock = acquireLock(project, lockRole, jobId);
  if (!lock.ok) {
    return {
      ok: false,
      code: "PROJECT_BUSY",
      error: `Role ${role} is busy with another job (${lock.owner?.jobId || "unknown"}).`,
      busyJobId: lock.owner?.jobId || "",
      busyRole: "",
      workspaceBusy: false,
    };
  }
  if (accessMode === "exclusive") {
    const workspaceLock = acquireWorkspaceLock(project, role, jobId, lockOptions);
    if (!workspaceLock.ok) {
      releaseJobLocks(project, lockRole, jobId, accessMode, lockOptions);
      return {
        ok: false,
        code: "PROJECT_BUSY",
        error: `Project already has an exclusive worker (${workspaceLock.owner?.role || "another role"}, job ${workspaceLock.owner?.jobId || "unknown"}). Only read-only workers may run beside it.`,
        busyJobId: workspaceLock.owner?.jobId || "",
        busyRole: workspaceLock.owner?.role || "",
        workspaceBusy: true,
      };
    }
  }

  if (accessMode === "exclusive") {
    const gate = registerExclusiveOwner(project, {
      jobId,
      scope: worktreeScoped ? "worktree" : "shared",
      worktreeId: worktreeScoped ? worktreeId : "",
      role,
      acquiredAt: new Date().toISOString(),
    });
    if (!gate.ok) {
      releaseJobLocks(project, lockRole, jobId, accessMode, lockOptions);
      const conflict = gate.conflict || {};
      return {
        ok: false,
        code: "PROJECT_BUSY",
        error: `Project exclusive coordination busy${
          conflict.jobId ? ` with job ${conflict.jobId}` : ""
        }${gate.error ? `: ${gate.error}` : ""}.`,
        busyJobId: conflict.jobId || "",
        busyRole: conflict.role || "",
        busyScope: conflict.scope || "",
        busyWorktreeId: conflict.worktreeId || "",
        workspaceBusy: true,
      };
    }
  }
  let job = null;
  try {
    const piAgentDir = resolvePiAgentDir(config);
    const configValue = (value, fallback) =>
      typeof value === "string" && value.trim() ? value.trim() : fallback;
    const provider = configValue(config.provider, defaultConfig.provider);
    const model = configValue(config.model, defaultConfig.model);
    const thinking = configValue(config.thinking, defaultConfig.thinking);
    // Isolated blind reviewers and all worktree-scoped jobs always get a
    // fresh per-job sessionId and never read or write the fixed role state.
    const state = sessionIsolated
      ? {
          sessionId: crypto.randomUUID(),
          role,
          accessMode,
          provider,
          model,
          thinking,
          runs: 0,
        }
      : sessionIdFor(project, role, config);
    const main = params.hasMainOverride
      ? params.mainSessionId
        ? { agent: params.mainAgent || "", sessionId: params.mainSessionId }
        : null
      : detectMainAgent(process.env);
    const mainAgent = main?.agent || params.mainAgent || "";
    const noWake = Boolean(params.noWake);
    const wakeStatus = noWake
      ? "skipped"
      : main
        ? params.queueId
          ? "queued"
          : "pending"
        : "unavailable";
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
      queueId: params.queueId || "",
      attempts: params.attempts || 1,
      roleSource,
      roleDefinition,
      rolePrompt: roleDefinition.prompt,
      roleDescription: roleDefinition.description,
      sessionId: state.sessionId,
      isolated,
      sessionIsolated,
      worktreeScoped,
      status: "queued",
      task: params.task,
      provider,
      model,
      thinking,
      capabilities: capabilitiesForRole(role, accessMode, roleSource),
      fallbackProvider: fallbackSettings(config).provider,
      fallbackModel: fallbackSettings(config).model,
      capabilities: capabilitiesForRole(role, accessMode, roleSource),
      tools: toolsForJob(role, accessMode, config.tools, roleSource),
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
      notifyOnDone: Boolean(params.notifyOnDone),
      noWake,
      mainAgent,
      mainSessionId: main?.sessionId || params.mainSessionId || "",
      wakeStatus,
      wakeAgent: mainAgent,
      wakeError,
      wakeFinishedAt: null,
      ...(params.goalId
        ? {
            goalId: params.goalId,
            goalTaskId: params.goalTaskId || "",
            goalPhase: params.goalPhase || "implementation",
            goalRound: Number.isInteger(params.goalRound)
              ? params.goalRound
              : 0,
          }
        : {}),
      ...(worktreeId || worktreePath || branch
        ? {
            worktreeId,
            worktreePath,
            branch,
          }
        : {}),
    };
    writeJob(job);
    if (!sessionIsolated && state.sessionId) {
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
        mainAgent,
        mainSessionId: main?.sessionId || params.mainSessionId || "",
        wakeStatus,
        wakeAgent: mainAgent,
        wakeError,
        wakeFinishedAt: null,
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
    if (Number.isInteger(child.pid) && child.pid > 0) {
      updateJob(jobId, {
        runnerPid: child.pid,
        updatedAt: new Date().toISOString(),
      });
    }
    child.on("error", async (error) => {
      const failedAt = new Date().toISOString();
      const message = `Failed to launch background worker: ${error.message || String(error)}`;
      const currentJob = readJob(jobId) || job;
      const failedJob = {
        ...currentJob,
        status: "failed",
        error: message,
        summary: message,
        finishedAt: failedAt,
        updatedAt: failedAt,
        wakeStatus: currentJob.noWake ? "skipped" : "failed",
        wakeAgent: currentJob.mainAgent || "",
        wakeError: currentJob.noWake ? "" : message,
      };
      writeJob(failedJob);
      if (!sessionIsolated) {
        updateState(project, role, {
          lastJobId: jobId,
          lastStatus: "failed",
          lastError: message,
          lastSummary: message,
          lastLogPath: logPath,
          wakeStatus: failedJob.wakeStatus,
          wakeAgent: failedJob.wakeAgent,
          wakeError: failedJob.wakeError,
        });
      }
      if (failedJob.queueId) syncQueueEntryFromJob(project, failedJob);
      releaseJobLocks(project, lockRole, jobId, accessMode, lockOptions);
      if (failedJob.queueId) {
        try {
          await handleQueueJobFinished(project, failedJob);
        } catch {}
      }
    });
    child.unref();

    const projectState = worktreePath
      ? readProjectState(project)
      : ensureProjectActivated(project);
    return {
      ok: true,
      job,
      state,
      projectState,
      logPath,
      wakeStatus,
      wakeAgent: mainAgent,
      wakeError,
    };
  } catch (error) {
    const message = error?.message || String(error);
    if (job) {
      const failedAt = new Date().toISOString();
      const failedJob = {
        ...job,
        status: "failed",
        error: message,
        summary: truncateText(message, MAX_SUMMARY_CHARS),
        finishedAt: failedAt,
        updatedAt: failedAt,
      };
      writeJob(failedJob);
      if (!sessionIsolated) {
        updateState(project, role, {
          lastJobId: jobId,
          lastStatus: "failed",
          lastError: message,
          lastSummary: failedJob.summary,
          lastLogPath: job.logPath,
        });
      }
      if (failedJob.queueId) syncQueueEntryFromJob(project, failedJob);
    }
    releaseJobLocks(project, lockRole, jobId, accessMode, lockOptions);
    return { ok: false, code: "DISPATCH_FAILED", error: message };
  }
}

async function send(project, options) {
  const role = roleOrDefault(options.role);
  const roleResolution = resolveRoleDefinition(role);
  const roleDefinition = roleResolution.definition;
  if (!roleDefinition) {
    const unknown = unknownRoleError(role);
    return sendError(project, role, unknown.error, unknown.code);
  }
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

  const launched = await launchDispatchedJob(project, {
    role,
    accessMode,
    task,
    roleDefinition,
    roleSource: roleResolution.source,
    piCli,
    config,
    noWake: Boolean(options.noWake),
    notifyOnDone: Boolean(options.notifyOnDone),
  });
  if (!launched.ok) {
    if (launched.code === "PROJECT_BUSY") {
      const recorded = recordQueuedTask(project, {
        role,
        task,
        taskFile: options.taskFile,
        accessMode,
        priority: 0,
        dependsOn: [],
        roleResolution,
        roleDefinition,
        noWake: Boolean(options.noWake),
        notifyOnDone: Boolean(options.notifyOnDone),
      });
      const queuedEntry = recorded.entry;
      printJson({
        ok: true,
        enqueued: true,
        deduped: recorded.deduped,
        id: queuedEntry.id,
        queueId: queuedEntry.id,
        project,
        role,
        accessMode: queuedEntry.accessMode,
        status: queuedEntry.status,
        jobId: queuedEntry.jobId || "",
        busyJobId: launched.busyJobId,
        busyRole: launched.busyRole || "",
        busyScope: launched.busyScope || "",
        busyWorktreeId: launched.busyWorktreeId || "",
        entry: queuedEntry,
        message:
          "Worker slot is busy; task queued on disk and will be dispatched automatically when a slot frees. Do not leave it only as a conversational todo.",
      });
      return 0;
    }
    return sendError(
      project,
      role,
      launched.error,
      launched.code || "DISPATCH_FAILED",
    );
  }
  const jobId = launched.job.id;

  if (options.wait) {
    const finished = await waitForJob(jobId, options.waitTimeoutMs || 120000);
    printJson(
      finished || { ok: false, error: "Job result unavailable", jobId },
    );
    return finished && finished.status === "done" ? 0 : 1;
  }

  const projectState = launched.projectState;
  printJson({
    ok: true,
    dispatched: true,
    jobId,
    project,
    role,
    accessMode,
    roleSource: roleResolution.source,
    sessionId: launched.state.sessionId,
    status: "queued",
    logPath: launched.logPath,
    wakeStatus: launched.wakeStatus,
    wakeAgent: launched.wakeAgent,
    wakeError: launched.wakeError,
    projectActivated: projectState.activated,
    projectActivatedAt: projectState.activatedAt,
    message:
      "Pi worker dispatched in the background. Do not poll or wait in the main agent.",
  });
  return 0;
}

function recordQueuedTask(project, params) {
  reconcileQueue(project);
  const entries = readQueueEntries(project);
  const hash = queueBriefHash(params.role, params.task);
  const existing = entries.find(
    (entry) =>
      entry.status === "pending" &&
      entry.role === params.role &&
      queueBriefHash(entry.role, entry.brief || "") === hash &&
      (entry.goalId || "") === (params.goalId || "") &&
      (entry.goalTaskId || "") === (params.goalTaskId || "") &&
      (entry.goalPhase || "implementation") ===
        (params.goalPhase || "implementation") &&
      (Number.isInteger(entry.goalRound) ? entry.goalRound : 0) ===
        (Number.isInteger(params.goalRound) ? params.goalRound : 0) &&
      Boolean(entry.isolated) === Boolean(params.isolated) &&
      (entry.worktreeId || "") === (params.worktreeId || ""),
  );
  if (existing) return { entry: existing, deduped: true };
  const main = detectMainAgent(process.env);
  const now = new Date().toISOString();
  const entry = {
    id: makeQueueId(),
    project,
    role: params.role,
    brief: params.task,
    briefFile: params.taskFile ? path.resolve(params.taskFile) : "",
    priority: params.priority ?? 0,
    dependsOn: Array.isArray(params.dependsOn) ? params.dependsOn : [],
    attempts: 0,
    blocked: false,
    blockedReason: "",
    accessMode: params.accessMode,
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
    roleSource: params.roleResolution.source,
    roleDefinition: params.roleDefinition,
    rolePrompt: params.roleDefinition.prompt,
    roleDescription: params.roleDefinition.description,
    notifyOnDone: Boolean(params.notifyOnDone),
    noWake: Boolean(params.noWake),
    mainAgent: main?.agent || "",
    mainSessionId: main?.sessionId || "",
    wakeStatus: params.noWake ? "skipped" : main ? "pending" : "unavailable",
    wakeAgent: main?.agent || "",
    wakeError: params.noWake
      ? ""
      : main
        ? ""
        : "Main agent session not detected at enqueue time.",
    wakeFinishedAt: null,
    ...(params.goalId
      ? {
          goalId: params.goalId,
          goalTaskId: params.goalTaskId || "",
          goalPhase: params.goalPhase || "implementation",
          goalRound: Number.isInteger(params.goalRound)
            ? params.goalRound
            : 0,
          isolated: Boolean(params.isolated),
        }
      : {}),
    ...(params.worktreeId || params.worktreePath || params.branch
      ? {
          worktreeId: params.worktreeId || "",
          worktreePath: params.worktreePath || "",
          branch: params.branch || "",
        }
      : {}),
  };
  entries.push(entry);
  writeQueueEntries(project, entries);
  return { entry, deduped: false };
}

async function enqueueTask(project, options) {
  const role = roleOrDefault(options.role);
  const roleResolution = resolveRoleDefinition(role);
  const roleDefinition = roleResolution.definition;
  if (!roleDefinition) {
    const unknown = unknownRoleError(role);
    return sendError(project, role, unknown.error, unknown.code);
  }
  const access = accessModeFor(role, options, roleDefinition.access);
  if (!access.ok) {
    return sendError(project, role, access.error, "INVALID_ACCESS_MODE");
  }
  const accessMode = access.mode;
  const config = loadConfig();
  const queueCfg = queueSettings(config);
  if (!queueCfg.ok) {
    return sendError(project, role, queueCfg.error, "INVALID_QUEUE_CONFIG");
  }
  const priority = options.priority ?? 0;
  if (!Number.isInteger(priority)) {
    return sendError(
      project,
      role,
      "Priority must be an integer.",
      "INVALID_PRIORITY",
    );
  }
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

  reconcileQueue(project);
  const entries = readQueueEntries(project);
  const dependsOn = Array.isArray(options.dependsOn) ? options.dependsOn : [];
  for (const depId of dependsOn) {
    if (!entries.some((entry) => entry.id === depId)) {
      return sendError(
        project,
        role,
        `Dependency not found: ${depId}`,
        "DEPENDENCY_NOT_FOUND",
      );
    }
  }
  const recorded = recordQueuedTask(project, {
    role,
    task,
    taskFile: options.taskFile,
    accessMode,
    priority,
    dependsOn,
    roleResolution,
    roleDefinition,
    noWake: Boolean(options.noWake),
    notifyOnDone: Boolean(options.notifyOnDone),
  });
  if (recorded.deduped) {
    const existing = recorded.entry;
    printJson({
      ok: true,
      enqueued: false,
      deduped: true,
      id: existing.id,
      queueId: existing.id,
      project,
      role,
      accessMode: existing.accessMode,
      status: existing.status,
      jobId: existing.jobId || "",
      entry: existing,
      message:
        "Identical pending queued task already exists; returning the existing task.",
    });
    return 0;
  }
  const entry = recorded.entry;

  await dispatchQueue(project);
  const updated =
    readQueueEntries(project).find((item) => item.id === entry.id) || entry;
  printJson({
    ok: true,
    enqueued: true,
    deduped: false,
    id: updated.id,
    queueId: updated.id,
    project,
    role,
    accessMode: updated.accessMode,
    priority: updated.priority ?? 0,
    dependsOn: updated.dependsOn ?? [],
    attempts: updated.attempts ?? 0,
    status: updated.status,
    jobId: updated.jobId || "",
    entry: updated,
    message:
      "Queued task recorded. It will be dispatched automatically when a worker slot is available.",
  });
  return 0;
}

async function queueCommand(project, action, options = {}) {
  const beforeStatuses = new Map(
    readQueueEntries(project).map((entry) => [entry.id, entry.status]),
  );
  let entries = reconcileQueue(project);
  if (action === "retry") {
    const id = options.id || "";
    if (!id) {
      printJson({
        ok: false,
        project,
        code: "QUEUE_ID_REQUIRED",
        error: "queue retry requires --id <task-id>.",
      });
      return 2;
    }
    const entry =
      entries.find((item) => item.id === id) ||
      entries.find((item) => item.jobId && item.jobId === id);
    if (!entry) {
      printJson({
        ok: false,
        project,
        code: "QUEUE_NOT_FOUND",
        error: `Queued task not found: ${id}`,
      });
      return 2;
    }
    if (entry.goalId) {
      printJson({
        ok: false,
        project,
        id: entry.id,
        code: "GOAL_RETRY_UNSUPPORTED",
        error:
          "Goal queue entries cannot be retried directly; use goal start, goal advance, or goal decision.",
      });
      return 2;
    }
    if (entry.status !== "failed" && entry.status !== "cancelled") {
      printJson({
        ok: false,
        project,
        id: entry.id,
        code: "NOT_RETRYABLE",
        error: `Queued task ${entry.id} is ${entry.status}; only failed or cancelled tasks can be retried.`,
      });
      return 2;
    }
    const now = new Date().toISOString();
    entry.status = "pending";
    entry.attempts = 0;
    entry.blocked = false;
    entry.blockedReason = "";
    entry.error = "";
    entry.summary = "";
    entry.finishedAt = null;
    entry.cancelledAt = null;
    entry.cancelRequested = false;
    entry.immediateNotifiedAt = null;
    entry.immediateNotifyStatus = "";
    entry.immediateNotifyError = "";
    entry.immediateWakeAgent = "";
    entry.reportPath = "";
    entry.jobId = "";
    entry.startedAt = null;
    entry.updatedAt = now;
    writeQueueEntries(project, entries);
    await dispatchQueue(project);
    const updated =
      readQueueEntries(project).find((item) => item.id === entry.id) || entry;
    printJson({
      ok: true,
      retried: true,
      id: updated.id,
      queueId: updated.id,
      project,
      role: updated.role,
      accessMode: updated.accessMode,
      status: updated.status,
      jobId: updated.jobId || "",
      attempts: updated.attempts ?? 0,
      entry: updated,
      message:
        "Queued task reset for retry; it will be dispatched when a worker slot is available.",
    });
    return 0;
  }
  if (action === "cancel") {
    const id = options.id || "";
    if (!id) {
      printJson({
        ok: false,
        project,
        code: "QUEUE_ID_REQUIRED",
        error: "queue cancel requires --id <task-id>.",
      });
      return 2;
    }
    const entry =
      entries.find((item) => item.id === id) ||
      entries.find((item) => item.jobId && item.jobId === id);
    if (!entry) {
      printJson({
        ok: false,
        project,
        code: "QUEUE_NOT_FOUND",
        error: `Queued task not found: ${id}`,
      });
      return 2;
    }
    const now = new Date().toISOString();
    if (entry.status === "pending") {
      entry.status = "cancelled";
      entry.cancelRequested = true;
      entry.cancelledAt = now;
      entry.finishedAt = now;
      entry.updatedAt = now;
      entry.blocked = false;
      entry.blockedReason = "";
      delete entry.goalDeadlineKept;
      writeQueueEntries(project, entries);
      if (entry.goalId) {
        try {
          await advanceRunningGoals(project);
        } catch {}
      }
      const updated =
        readQueueEntries(project).find((item) => item.id === entry.id) || entry;
      printJson({ ok: true, cancelled: true, id: entry.id, entry: updated });
      return 0;
    }
    if (entry.status === "running") {
      entry.cancelRequested = true;
      entry.updatedAt = now;
      writeQueueEntries(project, entries);
      if (entry.jobId) {
        updateJob(entry.jobId, { cancelRequested: true, updatedAt: now });
      }
      const job = entry.jobId ? readJob(entry.jobId) : null;
      const target = resolveRunnerTarget(project, entry, job);
      let termination = {
        attempted: false,
        ok: false,
        pid: target.pid || 0,
        method: "",
        signal: "",
        error: target.reason || "",
      };
      if (target.ok) {
        termination = {
          attempted: true,
          ...terminateProcessTree(target.pid, job.id),
        };
      }
      if (termination.ok) {
        const finishedAt = new Date().toISOString();
        const message =
          "Queued task cancelled; worker process tree was terminated.";
        const cancelledJob = {
          ...(readJob(entry.jobId) || job),
          status: "failed",
          cancelRequested: true,
          exitCode: null,
          signal: termination.signal || null,
          error: message,
          summary: message,
          finishedAt,
          updatedAt: finishedAt,
          wakeStatus: job?.noWake
            ? "skipped"
            : job?.mainAgent
              ? "failed"
              : "unavailable",
          wakeAgent: job?.mainAgent || "",
          wakeError: job?.noWake ? "" : message,
        };
        if (cancelledJob.logPath) {
          try {
            fs.appendFileSync(
              cancelledJob.logPath,
              `\n[cancel] ${message} (pid=${termination.pid}, method=${termination.method})\n`,
            );
          } catch {}
        }
        writeJob(cancelledJob);
        const cancelSessionIsolated = job
          ? jobHasIsolatedSession(job)
          : Boolean(
              entry.worktreeId || entry.worktreePath || entry.branch,
            );
        if (!cancelSessionIsolated) {
          updateState(project, target.role, {
            lastJobId: entry.jobId,
            lastStatus: "failed",
            lastError: message,
            lastSummary: message,
            lastLogPath: cancelledJob.logPath || entry.logPath || "",
            wakeStatus: cancelledJob.wakeStatus,
            wakeAgent: cancelledJob.wakeAgent,
            wakeError: cancelledJob.wakeError,
            wakeFinishedAt: finishedAt,
          });
        }
        const cancelWorktreeId = job?.worktreeId || entry.worktreeId || "";
        releaseJobLocks(
          project,
          target.lockRole || target.role,
          entry.jobId,
          job?.accessMode || entry.accessMode,
          cancelWorktreeId ? { worktreeId: cancelWorktreeId } : {},
        );
        syncQueueEntryFromJob(project, cancelledJob);
        try {
          await handleQueueJobFinished(project, cancelledJob);
        } catch {}
      } else {
        // 进程已退出或校验不通过：只做安全对账/清理，不向可疑 PID 发信号。
        const reconciled = reconcileQueue(project);
        const current = reconciled.find((item) => item.id === entry.id);
        if (current && current.status === "cancelled") {
          const currentJob = entry.jobId ? readJob(entry.jobId) : null;
          if (currentJob) {
            let terminalJob = currentJob;
            const finishedAt = new Date().toISOString();
            if (
              currentJob.status === "running" ||
              currentJob.status === "queued"
            ) {
              const message =
                "Queued task cancelled; worker process was no longer running.";
              terminalJob = {
                ...currentJob,
                status: "failed",
                cancelRequested: true,
                error: message,
                summary: message,
                finishedAt,
                updatedAt: finishedAt,
              };
              writeJob(terminalJob);
            }
            const fallbackWorktreeId =
              currentJob.worktreeId || entry.worktreeId || "";
            releaseJobLocks(
              project,
              jobLockRole(
                roleOrDefault(entry.role),
                entry.jobId,
                Boolean(currentJob.isolated ?? entry.isolated),
                fallbackWorktreeId,
              ),
              entry.jobId,
              currentJob.accessMode || entry.accessMode,
              fallbackWorktreeId ? { worktreeId: fallbackWorktreeId } : {},
            );
            try {
              await handleQueueJobFinished(project, terminalJob);
            } catch {}
          }
        }
      }
      const updated =
        readQueueEntries(project).find((item) => item.id === entry.id) || entry;
      printJson({
        ok: true,
        cancelRequested: true,
        cancelled: updated.status === "cancelled",
        killed: Boolean(termination.ok),
        pid: termination.pid || 0,
        killMethod: termination.method || "",
        killError: termination.error || "",
        termination,
        id: entry.id,
        entry: updated,
        message: termination.ok
          ? "Queued task cancelled; worker process tree was terminated."
          : "Cancel requested, but the worker process was not terminated safely; it will finish as cancelled.",
      });
      return 0;
    }
    if (entry.status === "cancelled") {
      printJson({ ok: true, cancelled: true, id: entry.id, entry });
      return 0;
    }
    printJson({
      ok: false,
      project,
      id: entry.id,
      code: "NOT_CANCELLABLE",
      error: `Queued task ${entry.id} is already ${entry.status}.`,
    });
    return 2;
  }
  if (action === "list" || !action) {
    const needsRetryDispatch = entries.some(
      (entry) =>
        beforeStatuses.get(entry.id) === "running" &&
        entry.status === "pending",
    );
    if (needsRetryDispatch) {
      await dispatchQueue(project);
      entries = readQueueEntries(project);
    }
    await advanceRunningGoals(project);
    flushImmediateNotifications(project);
    entries = readQueueEntries(project);
    const counts = { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
    for (const entry of entries) {
      if (counts[entry.status] !== undefined) counts[entry.status] += 1;
    }
    const settings = queueSettings();
    printJson({
      project,
      mode: readProjectState(project).mode,
      queueMaxReadOnlyParallel: settings.maxReadOnlyParallel,
      queueRunningTimeoutMs: settings.runningTimeoutMs,
      queueAutoRetry: settings.autoRetry,
      fallbackModel: fallbackSettings().configured
        ? `${fallbackSettings().provider}/${fallbackSettings().model}`
        : "",
      fallbackThinking: fallbackSettings().thinking,
      fallbackAfterConsecutiveFailures: fallbackSettings().threshold,
      entries,
      queue: entries,
      counts,
    });
    return 0;
  }
  printJson({
    ok: false,
    project,
    code: "INVALID_QUEUE_ACTION",
    error: "Queue action must be list, cancel, or retry.",
  });
  return 2;
}

function listRoles() {
  printJson({
    version: ROLE_LIBRARY_VERSION,
    roles: roleDefinitions(),
  });
  return 0;
}

async function status(project, role = DEFAULT_ROLE) {
  try {
    const before = new Map(
      readQueueEntries(project).map((entry) => [entry.id, entry.status]),
    );
    const reconciled = reconcileQueue(project);
    const needsRetryDispatch = reconciled.some(
      (entry) =>
        before.get(entry.id) === "running" && entry.status === "pending",
    );
    if (needsRetryDispatch) await dispatchQueue(project);
    await advanceRunningGoals(project);
    flushImmediateNotifications(project);
  } catch {}
  const projectState = readProjectState(project);
  const state = readState(project, role);
  if (!state) {
    printJson({
      project,
      role,
      bridgeVersion: BRIDGE_VERSION,
      worker: null,
      mode: projectState.mode,
      queueMaxReadOnlyParallel: queueSettings().maxReadOnlyParallel,
      queueRunningTimeoutMs: queueSettings().runningTimeoutMs,
      queueAutoRetry: queueSettings().autoRetry,
      fallbackModel: fallbackSettings().configured
        ? `${fallbackSettings().provider}/${fallbackSettings().model}`
        : "",
      fallbackThinking: fallbackSettings().thinking,
      fallbackAfterConsecutiveFailures: fallbackSettings().threshold,
      projectActivated: projectState.activated,
      projectActivatedAt: projectState.activatedAt,
      message: "No fixed Pi worker has been created for this project yet.",
    });
    return 0;
  }
  printJson({
    ...normalizeState(project, role, state, loadConfig()),
    bridgeVersion: BRIDGE_VERSION,
    role,
    busy: projectIsBusy(project, role, state.accessMode),
    mode: projectState.mode,
    queueMaxReadOnlyParallel: queueSettings().maxReadOnlyParallel,
    queueRunningTimeoutMs: queueSettings().runningTimeoutMs,
    queueAutoRetry: queueSettings().autoRetry,
    fallbackModel: fallbackSettings().configured
      ? `${fallbackSettings().provider}/${fallbackSettings().model}`
      : "",
    fallbackThinking: fallbackSettings().thinking,
    fallbackAfterConsecutiveFailures: fallbackSettings().threshold,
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

function projectCommand(project, action, mode = null) {
  let modeValue = null;
  if (mode !== null && mode !== undefined && String(mode).trim() !== "") {
    modeValue = String(mode).trim().toLowerCase();
    if (!["single", "queue"].includes(modeValue)) {
      printJson({
        ok: false,
        project,
        code: "INVALID_MODE",
        error: "Project mode must be single or queue.",
      });
      return 2;
    }
  }
  if (action === "enable" || action === "disable") {
    let state = setProjectActivated(project, action === "enable");
    if (modeValue) {
      state = {
        ...setProjectMode(project, modeValue),
        instructionFiles: state.instructionFiles,
      };
    }
    printJson({
      ok: true,
      project,
      ...state,
      message:
        action === "enable"
          ? "Project collaboration activated."
          : "Project collaboration deactivated.",
    });
    return 0;
  }
  if (modeValue) {
    const state = setProjectMode(project, modeValue);
    printJson({
      ok: true,
      project,
      ...state,
      message: `Project collaboration mode set to ${modeValue}.`,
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
    error:
      "Project action must be status, enable, or disable (optionally with --mode single|multi|queue).",
  });
  return 2;
}

const GOAL_STATE_VERSION = 1;
const GOAL_SPEC_VERSION = 1;
const MAX_GOAL_ID_CHARS = 64;
const MAX_TASK_ID_CHARS = 64;
const MAX_GOAL_TITLE_CHARS = 200;
const MAX_GOAL_OBJECTIVE_CHARS = 20000;
const MAX_GOAL_TASKS = 500;
const GOAL_TIERS = ["T0", "T1", "T2", "T3", "T4"];
const GOAL_STOP_PENDING_POLICIES = ["skip", "cancel", "keep"];
const DEFAULT_GOAL_STOP_POLICY = {
  pendingAtDeadline: "skip",
  waitForRunning: true,
  shutdown: false,
};
const DEFAULT_GOAL_DECISION_POLICY = {
  onDecisionRequired: "skip-and-record",
};
const DEFAULT_GOAL_WORKTREE_SHARED_DIRECTORIES = ["node_modules"];
const DEFAULT_GOAL_WORKTREE = {
  enabled: false,
  parallelism: "auto",
  baseRef: "main",
  mergeToMain: true,
  sharedDirectories: [...DEFAULT_GOAL_WORKTREE_SHARED_DIRECTORIES],
};
const GOAL_WORKTREE_PARALLELISM_VALUES = ["auto", 1, 2, 3];
const GOAL_TASK_STATUSES = [
  "pending",
  "running",
  "done",
  "failed",
  "cancelled",
  "blocked",
  "skipped",
  "needs_decision",
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function goalFailure(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function goalStatePath(project) {
  return path.join(projectDir, "goals", `${projectKey(project)}.json`);
}

function validateGoalSlug(value, field, code, maxChars = MAX_GOAL_ID_CHARS) {
  if (typeof value !== "string") {
    return goalFailure(code, `${field} must be a safe slug string.`);
  }
  if (
    !value ||
    value !== value.trim() ||
    value.length > maxChars ||
    value.includes("..") ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  ) {
    return goalFailure(
      code,
      `${field} must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,${maxChars - 1}}$ and must not contain "..".`,
    );
  }
  return { ok: true, value };
}

function validateGoalText(value, field, maxChars) {
  if (typeof value !== "string") {
    return goalFailure("INVALID_GOAL_SPEC", `${field} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return goalFailure("INVALID_GOAL_SPEC", `${field} must be a non-empty string.`);
  }
  if (trimmed.length > maxChars) {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      `${field} must be at most ${maxChars} characters.`,
    );
  }
  return { ok: true, value: trimmed };
}

function validateGoalDeadline(value) {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return goalFailure(
      "INVALID_DEADLINE",
      "deadline must be null or an ISO-8601 datetime string with timezone.",
    );
  }
  const raw = value.trim();
  const isoPattern =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
  const match = raw.match(isoPattern);
  if (!match) {
    return goalFailure(
      "INVALID_DEADLINE",
      "deadline must be an ISO-8601 datetime with timezone (e.g. 2026-12-31T07:00:00+08:00 or ...Z).",
    );
  }
  const [, year, month, day, hour, minute, second, zone] = match;
  const yearNum = Number(year);
  const monthNum = Number(month);
  const dayNum = Number(day);
  const hourNum = Number(hour);
  const minuteNum = Number(minute);
  const secondNum = Number(second);
  const dateCheck = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
  if (
    dateCheck.getUTCFullYear() !== yearNum ||
    dateCheck.getUTCMonth() !== monthNum - 1 ||
    dateCheck.getUTCDate() !== dayNum ||
    hourNum > 23 ||
    minuteNum > 59 ||
    secondNum > 59
  ) {
    return goalFailure("INVALID_DEADLINE", `deadline is not a valid calendar datetime: ${raw}`);
  }
  if (zone !== "Z") {
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) {
      return goalFailure("INVALID_DEADLINE", `deadline has an invalid timezone offset: ${raw}`);
    }
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return goalFailure("INVALID_DEADLINE", `deadline is not a valid ISO-8601 datetime: ${raw}`);
  }
  return { ok: true, value: parsed.toISOString() };
}

function isValidGoalWorktreeBaseRef(value) {
  if (typeof value !== "string") return false;
  if (!value || value !== value.trim()) return false;
  if (value.length > 200) return false;
  if (
    value === "@" ||
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.startsWith(".") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock") ||
    value.includes("..") ||
    value.includes("//") ||
    value.includes("@{") ||
    /[\s~^:?*[\\\x00-\x1f\x7f]/.test(value)
  ) {
    return false;
  }
  return value
    .split("/")
    .every(
      (segment) =>
        segment.length > 0 &&
        !segment.startsWith(".") &&
        !segment.endsWith(".lock"),
    );
}

function validateGoalSharedDirectoryEntry(entry) {
  if (typeof entry !== "string") {
    return { ok: false, error: "entries must be strings." };
  }
  if (/[\x00-\x1f\x7f]/.test(entry)) {
    return { ok: false, error: "must not contain control characters." };
  }
  const trimmed = entry.trim();
  if (!trimmed) {
    return { ok: false, error: "entries must be non-empty relative paths." };
  }
  if (/[\*\?\[\]\{\}\!\#]/.test(trimmed)) {
    return {
      ok: false,
      error: "must not contain gitignore/glob metacharacters (* ? [ ] { } ! #).",
    };
  }
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmed) ||
    path.isAbsolute(trimmed)
  ) {
    return { ok: false, error: "must use relative paths only." };
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return {
      ok: false,
      error: "must not contain empty, '.' or '..' segments.",
    };
  }
  const lowerSegments = segments.map((segment) => segment.toLowerCase());
  if (lowerSegments.includes(".git")) {
    return { ok: false, error: "must not reference .git directories." };
  }
  if (lowerSegments.includes("target")) {
    return {
      ok: false,
      error: "must not link target build directories.",
    };
  }
  return { ok: true, value: trimmed };
}

function validateGoalWorktreeConfig(value) {
  if (value === undefined || value === null) {
    return {
      ok: true,
      present: false,
      value: {
        ...DEFAULT_GOAL_WORKTREE,
        sharedDirectories: [...DEFAULT_GOAL_WORKTREE_SHARED_DIRECTORIES],
      },
    };
  }
  if (!isPlainObject(value)) {
    return goalFailure("INVALID_GOAL_SPEC", "worktree must be an object.");
  }
  const enabled = value.enabled === undefined ? false : value.enabled;
  if (typeof enabled !== "boolean") {
    return goalFailure("INVALID_GOAL_SPEC", "worktree.enabled must be a boolean.");
  }
  const parallelism =
    value.parallelism === undefined ? "auto" : value.parallelism;
  if (
    parallelism !== "auto" &&
    !(Number.isInteger(parallelism) && parallelism >= 1 && parallelism <= 3)
  ) {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      'worktree.parallelism must be "auto" or an integer from 1 to 3.',
    );
  }
  const baseRef = value.baseRef === undefined ? "main" : value.baseRef;
  if (!isValidGoalWorktreeBaseRef(baseRef)) {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      "worktree.baseRef must be a safe local git branch name.",
    );
  }
  const mergeToMain =
    value.mergeToMain === undefined ? true : value.mergeToMain;
  if (typeof mergeToMain !== "boolean") {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      "worktree.mergeToMain must be a boolean.",
    );
  }
  let sharedDirectories = [...DEFAULT_GOAL_WORKTREE_SHARED_DIRECTORIES];
  if (value.sharedDirectories !== undefined && value.sharedDirectories !== null) {
    if (!Array.isArray(value.sharedDirectories)) {
      return goalFailure(
        "INVALID_GOAL_SPEC",
        "worktree.sharedDirectories must be an array of relative paths.",
      );
    }
    sharedDirectories = [];
    for (const entry of value.sharedDirectories) {
      const validatedEntry = validateGoalSharedDirectoryEntry(entry);
      if (!validatedEntry.ok) {
        return goalFailure(
          "INVALID_GOAL_SPEC",
          `worktree.sharedDirectories ${validatedEntry.error} (${String(entry)})`,
        );
      }
      sharedDirectories.push(validatedEntry.value);
    }
  }
  return {
    ok: true,
    present: true,
    value: {
      enabled,
      parallelism,
      baseRef,
      mergeToMain,
      sharedDirectories,
    },
  };
}

function normalizedGoalWorktreeConfig(value) {
  const validated = validateGoalWorktreeConfig(value);
  if (validated.ok) return validated.value;
  return {
    ...DEFAULT_GOAL_WORKTREE,
    sharedDirectories: [...DEFAULT_GOAL_WORKTREE_SHARED_DIRECTORIES],
  };
}

function buildGoalWorktreeRecord(config, now = new Date().toISOString()) {
  const normalized = normalizedGoalWorktreeConfig(config);
  const requestedParallelism = normalized.parallelism;
  return {
    ...normalized,
    parallelismOverride: null,
    requestedParallelism,
    effectiveParallelism: normalized.enabled
      ? requestedParallelism === "auto"
        ? 3
        : requestedParallelism
      : 0,
    conflictWaits: [],
    activeTaskCount: 0,
    activeTaskIds: [],
    excludeEntries: [],
    status: normalized.enabled ? "pending" : "disabled",
    integrationBranch: "",
    integrationPath: "",
    integrationWorktreeId: "",
    baseCommit: "",
    mergeStatus: "",
    mergedAt: null,
    mergeCommit: "",
    mainMerged: false,
    mainMergeCommit: "",
    mainMergedAt: null,
    mainBranchAtStart: "",
    cleaned: false,
    cleanedAt: null,
    finalizedAt: null,
    finalGoalStatus: "",
    error: "",
    warnings: [],
    createdAt: now,
    updatedAt: now,
  };
}

function validateGoalStopPolicy(value) {
  if (value === undefined || value === null) {
    return { ok: true, value: { ...DEFAULT_GOAL_STOP_POLICY } };
  }
  if (!isPlainObject(value)) {
    return goalFailure("INVALID_GOAL_SPEC", "stopPolicy must be an object.");
  }
  const pendingAtDeadline =
    value.pendingAtDeadline === undefined
      ? DEFAULT_GOAL_STOP_POLICY.pendingAtDeadline
      : value.pendingAtDeadline;
  if (
    typeof pendingAtDeadline !== "string" ||
    !GOAL_STOP_PENDING_POLICIES.includes(pendingAtDeadline)
  ) {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      "stopPolicy.pendingAtDeadline must be one of: skip, cancel, keep.",
    );
  }
  const waitForRunning =
    value.waitForRunning === undefined
      ? DEFAULT_GOAL_STOP_POLICY.waitForRunning
      : value.waitForRunning;
  if (typeof waitForRunning !== "boolean") {
    return goalFailure("INVALID_GOAL_SPEC", "stopPolicy.waitForRunning must be a boolean.");
  }
  const shutdown =
    value.shutdown === undefined ? DEFAULT_GOAL_STOP_POLICY.shutdown : value.shutdown;
  if (typeof shutdown !== "boolean") {
    return goalFailure("INVALID_GOAL_SPEC", "stopPolicy.shutdown must be a boolean.");
  }
  return {
    ok: true,
    value: { pendingAtDeadline, waitForRunning, shutdown },
  };
}

function validateGoalDecisionPolicy(value) {
  if (value === undefined || value === null) {
    return { ok: true, value: { ...DEFAULT_GOAL_DECISION_POLICY } };
  }
  if (!isPlainObject(value)) {
    return goalFailure("INVALID_GOAL_SPEC", "decisionPolicy must be an object.");
  }
  const onDecisionRequired =
    value.onDecisionRequired === undefined
      ? DEFAULT_GOAL_DECISION_POLICY.onDecisionRequired
      : value.onDecisionRequired;
  if (onDecisionRequired !== "skip-and-record") {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      "decisionPolicy.onDecisionRequired must be 'skip-and-record'.",
    );
  }
  return { ok: true, value: { onDecisionRequired } };
}

function validateGoalPathList(value, field, required) {
  if (value === undefined || value === null) {
    if (required) {
      return goalFailure("INVALID_PATH_PATTERN", `${field} must be a non-empty array.`);
    }
    return { ok: true, value: [] };
  }
  if (!Array.isArray(value)) {
    return goalFailure("INVALID_PATH_PATTERN", `${field} must be an array of path patterns.`);
  }
  if (required && value.length === 0) {
    return goalFailure("INVALID_PATH_PATTERN", `${field} must be a non-empty array.`);
  }
  const patterns = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return goalFailure("INVALID_PATH_PATTERN", `${field} entries must be strings.`);
    }
    if (/[\x00-\x1f\x7f]/.test(entry)) {
      return goalFailure(
        "INVALID_PATH_PATTERN",
        `${field} must not contain empty or control-character paths.`,
      );
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return goalFailure(
        "INVALID_PATH_PATTERN",
        `${field} must not contain empty or control-character paths.`,
      );
    }
    if (
      trimmed.startsWith("/") ||
      trimmed.startsWith("\\") ||
      /^[A-Za-z]:/.test(trimmed)
    ) {
      return goalFailure(
        "INVALID_PATH_PATTERN",
        `${field} must use relative paths/globs only (absolute paths are not allowed): ${entry}`,
      );
    }
    if (trimmed.split(/[\\/]+/).some((segment) => segment === "..")) {
      return goalFailure(
        "INVALID_PATH_PATTERN",
        `${field} must not contain '..' path segments: ${entry}`,
      );
    }
    patterns.push(trimmed);
  }
  return { ok: true, value: patterns };
}

function validateGoalAcceptance(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return goalFailure(
        "INVALID_GOAL_SPEC",
        "acceptance must be a non-empty string or non-empty array of non-empty strings.",
      );
    }
    return { ok: true, value: [trimmed] };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return goalFailure(
        "INVALID_GOAL_SPEC",
        "acceptance must be a non-empty string or non-empty array of non-empty strings.",
      );
    }
    const items = [];
    for (const entry of value) {
      if (typeof entry !== "string" || !entry.trim()) {
        return goalFailure(
          "INVALID_GOAL_SPEC",
          "acceptance must be a non-empty string or non-empty array of non-empty strings.",
        );
      }
      items.push(entry.trim());
    }
    return { ok: true, value: items };
  }
  return goalFailure(
    "INVALID_GOAL_SPEC",
    "acceptance must be a non-empty string or non-empty array of non-empty strings.",
  );
}

function validateGoalDependsOn(value) {
  if (value === undefined || value === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(value)) {
    return goalFailure("INVALID_GOAL_SPEC", "dependsOn must be an array of task ids.");
  }
  const seen = new Set();
  const deps = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !entry.trim()) {
      return goalFailure("INVALID_GOAL_SPEC", "dependsOn must be an array of non-empty task ids.");
    }
    const id = entry.trim();
    if (seen.has(id)) {
      return goalFailure("INVALID_GOAL_SPEC", `dependsOn contains duplicate task id '${id}'.`);
    }
    seen.add(id);
    deps.push(id);
  }
  return { ok: true, value: deps };
}

function validateGoalTask(raw, index) {
  if (!isPlainObject(raw)) {
    return goalFailure("INVALID_GOAL_SPEC", `tasks[${index}] must be an object.`);
  }
  const taskId = validateGoalSlug(raw.taskId, `tasks[${index}].taskId`, "INVALID_TASK_ID", MAX_TASK_ID_CHARS);
  if (!taskId.ok) return taskId;

  let title = taskId.value;
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== "string") {
      return goalFailure("INVALID_GOAL_SPEC", `tasks[${index}].title must be a string.`);
    }
    const trimmed = raw.title.trim();
    if (trimmed) title = trimmed;
  }
  let description = "";
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") {
      return goalFailure("INVALID_GOAL_SPEC", `tasks[${index}].description must be a string.`);
    }
    description = raw.description.trim();
  }

  const rawRole = raw.role;
  if (typeof rawRole !== "string" || !rawRole.trim()) {
    return goalFailure("UNKNOWN_ROLE", `tasks[${index}].role must be a known role.`);
  }
  const parsedRole = parseRole(rawRole, "");
  if (!parsedRole.ok || !parsedRole.role) {
    return goalFailure("UNKNOWN_ROLE", `tasks[${index}].role is not a valid role: ${rawRole}`);
  }
  if (!resolveRoleDefinition(parsedRole.role).definition) {
    return goalFailure("UNKNOWN_ROLE", `tasks[${index}].role is not defined in the role library: ${rawRole}`);
  }

  if (typeof raw.tier !== "string" || !GOAL_TIERS.includes(raw.tier)) {
    return goalFailure(
      "INVALID_GOAL_SPEC",
      `tasks[${index}].tier must be one of: ${GOAL_TIERS.join(", ")}.`,
    );
  }
  const dependsOn = validateGoalDependsOn(raw.dependsOn);
  if (!dependsOn.ok) return dependsOn;
  const allowedPaths = validateGoalPathList(raw.allowedPaths, `tasks[${index}].allowedPaths`, true);
  if (!allowedPaths.ok) return allowedPaths;
  const forbiddenPaths = validateGoalPathList(raw.forbiddenPaths, `tasks[${index}].forbiddenPaths`, false);
  if (!forbiddenPaths.ok) return forbiddenPaths;
  const acceptance = validateGoalAcceptance(raw.acceptance);
  if (!acceptance.ok) return acceptance;

  let maxRetries = 0;
  if (raw.maxRetries !== undefined && raw.maxRetries !== null) {
    if (!Number.isInteger(raw.maxRetries) || raw.maxRetries < 0) {
      return goalFailure("INVALID_GOAL_SPEC", `tasks[${index}].maxRetries must be a non-negative integer.`);
    }
    maxRetries = raw.maxRetries;
  }
  let optional = false;
  if (raw.optional !== undefined && raw.optional !== null) {
    if (typeof raw.optional !== "boolean") {
      return goalFailure("INVALID_GOAL_SPEC", `tasks[${index}].optional must be a boolean.`);
    }
    optional = raw.optional;
  }

  return {
    ok: true,
    value: {
      taskId: taskId.value,
      title,
      description,
      role: parsedRole.role,
      tier: raw.tier,
      dependsOn: dependsOn.value,
      allowedPaths: allowedPaths.value,
      forbiddenPaths: forbiddenPaths.value,
      acceptance: acceptance.value,
      maxRetries,
      optional,
    },
  };
}

function validateGoalSpec(raw) {
  if (!isPlainObject(raw)) {
    return goalFailure("INVALID_GOAL_SPEC", "Goal spec root must be a JSON object.");
  }
  const specVersion = raw.specVersion === undefined ? GOAL_SPEC_VERSION : raw.specVersion;
  if (specVersion !== GOAL_SPEC_VERSION) {
    return goalFailure("INVALID_GOAL_SPEC", `specVersion must be ${GOAL_SPEC_VERSION}.`);
  }
  const goalId = validateGoalSlug(raw.goalId, "goalId", "INVALID_GOAL_ID", MAX_GOAL_ID_CHARS);
  if (!goalId.ok) return goalId;
  const title = validateGoalText(raw.title, "title", MAX_GOAL_TITLE_CHARS);
  if (!title.ok) return title;
  const objective = validateGoalText(raw.objective, "objective", MAX_GOAL_OBJECTIVE_CHARS);
  if (!objective.ok) return objective;
  const deadline = validateGoalDeadline(raw.deadline);
  if (!deadline.ok) return deadline;
  const stopPolicy = validateGoalStopPolicy(raw.stopPolicy);
  if (!stopPolicy.ok) return stopPolicy;
  const decisionPolicy = validateGoalDecisionPolicy(raw.decisionPolicy);
  if (!decisionPolicy.ok) return decisionPolicy;
  const worktree = validateGoalWorktreeConfig(raw.worktree);
  if (!worktree.ok) return worktree;

  if (!Array.isArray(raw.tasks) || raw.tasks.length === 0) {
    return goalFailure("INVALID_GOAL_SPEC", "tasks must be a non-empty array.");
  }
  if (raw.tasks.length > MAX_GOAL_TASKS) {
    return goalFailure("INVALID_GOAL_SPEC", `tasks must contain at most ${MAX_GOAL_TASKS} entries.`);
  }
  const tasks = [];
  const seenIds = new Set();
  for (let index = 0; index < raw.tasks.length; index += 1) {
    const task = validateGoalTask(raw.tasks[index], index);
    if (!task.ok) return task;
    if (seenIds.has(task.value.taskId)) {
      return goalFailure(
        "DUPLICATE_TASK_ID",
        `Duplicate taskId: ${task.value.taskId}`,
      );
    }
    seenIds.add(task.value.taskId);
    tasks.push(task.value);
  }

  const taskById = new Map(tasks.map((task) => [task.taskId, task]));
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.taskId) {
        return goalFailure("DEPENDENCY_CYCLE", `Task '${task.taskId}' depends on itself.`);
      }
      if (!taskById.has(dependency)) {
        return goalFailure(
          "DEPENDENCY_NOT_FOUND",
          `Task '${task.taskId}' depends on missing task '${dependency}'.`,
        );
      }
    }
  }

  const visiting = new Map();
  const visit = (taskId) => {
    const state = visiting.get(taskId);
    if (state === 1) return true;
    if (state === 2) return false;
    visiting.set(taskId, 1);
    for (const dependency of taskById.get(taskId)?.dependsOn || []) {
      if (visit(dependency)) return true;
    }
    visiting.set(taskId, 2);
    return false;
  };
  for (const task of tasks) {
    if (visit(task.taskId)) {
      return goalFailure("DEPENDENCY_CYCLE", "Task dependencies contain a cycle.");
    }
  }

  return {
    ok: true,
    spec: {
      specVersion: GOAL_SPEC_VERSION,
      goalId: goalId.value,
      title: title.value,
      objective: objective.value,
      deadline: deadline.value,
      stopPolicy: stopPolicy.value,
      decisionPolicy: decisionPolicy.value,
      ...(worktree.present ? { worktree: worktree.value } : {}),
      tasks,
    },
  };
}

function canonicalGoalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalGoalJson(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalGoalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function goalSpecHash(spec) {
  return crypto.createHash("sha256").update(canonicalGoalJson(spec)).digest("hex");
}

function readGoalState(project) {
  const file = goalStatePath(project);
  if (!fs.existsSync(file)) {
    return {
      ok: true,
      state: { version: GOAL_STATE_VERSION, project, goals: [] },
    };
  }
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    return goalFailure(
      "GOAL_STATE_CORRUPT",
      `Cannot read goal state file ${file}: ${error?.message || error}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return goalFailure(
      "GOAL_STATE_CORRUPT",
      `Goal state file is not valid JSON: ${error?.message || error}`,
    );
  }
  if (!isPlainObject(parsed)) {
    return goalFailure("GOAL_STATE_CORRUPT", "Goal state root must be a JSON object.");
  }
  if (parsed.version !== GOAL_STATE_VERSION) {
    if (Number.isInteger(parsed.version) && parsed.version !== GOAL_STATE_VERSION) {
      return goalFailure(
        "UNSUPPORTED_GOAL_STATE_VERSION",
        `Unsupported goal state version ${parsed.version}; supported version is ${GOAL_STATE_VERSION}.`,
      );
    }
    return goalFailure("GOAL_STATE_CORRUPT", "Goal state is missing a valid version.");
  }
  if (!Array.isArray(parsed.goals)) {
    return goalFailure("GOAL_STATE_CORRUPT", "Goal state goals must be an array.");
  }
  for (const goal of parsed.goals) {
    if (
      !isPlainObject(goal) ||
      typeof goal.goalId !== "string" ||
      !Array.isArray(goal.tasks)
    ) {
      return goalFailure("GOAL_STATE_CORRUPT", "Goal state contains an invalid goal entry.");
    }
  }
  return {
    ok: true,
    state: {
      version: GOAL_STATE_VERSION,
      project,
      goals: parsed.goals,
    },
  };
}

function writeGoalState(project, state) {
  writeJsonFile(goalStatePath(project), {
    version: GOAL_STATE_VERSION,
    project,
    goals: state.goals,
  });
}

function buildGoalRecord(spec, specHash, now) {
  return {
    goalId: spec.goalId,
    specVersion: spec.specVersion,
    title: spec.title,
    objective: spec.objective,
    deadline: spec.deadline,
    stopPolicy: spec.stopPolicy,
    decisionPolicy: spec.decisionPolicy,
    worktree: buildGoalWorktreeRecord(spec.worktree, now),
    specHash,
    status: "active",
    createdAt: now,
    updatedAt: now,
    tasks: spec.tasks.map((task) => ({
      taskId: task.taskId,
      title: task.title,
      description: task.description,
      role: task.role,
      tier: task.tier,
      dependsOn: [...task.dependsOn],
      allowedPaths: [...task.allowedPaths],
      forbiddenPaths: [...task.forbiddenPaths],
      acceptance: [...task.acceptance],
      maxRetries: task.maxRetries,
      optional: task.optional,
      status: "pending",
      phase: "implementation",
      round: 0,
      reworkCount: 0,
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
      updatedAt: now,
      verification: null,
      review: null,
      lastVerdict: "",
      implementation: null,
      lastFailure: null,
      reworkPending: null,
      reworkHistory: [],
      verificationHistory: [],
      reviewHistory: [],
      worktree: null,
    })),
  };
}

function goalTaskCounts(tasks) {
  const counts = {};
  for (const status of GOAL_TASK_STATUSES) counts[status] = 0;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const status = typeof task?.status === "string" && task.status ? task.status : "pending";
    counts[status] = (counts[status] || 0) + 1;
  }
  return counts;
}

function goalDeadlineMode(goal) {
  return goal && goal.deadline ? "deadline" : "all-terminal";
}

function goalTaskSummary(task) {
  return {
    taskId: task.taskId,
    title: task.title,
    role: task.role,
    tier: task.tier,
    status: task.status,
    dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn : [],
  };
}

function goalSummary(goal) {
  const tasks = Array.isArray(goal.tasks) ? goal.tasks : [];
  return {
    goalId: goal.goalId,
    title: goal.title,
    status: goal.status,
    deadline: goal.deadline ?? null,
    deadlineMode: goalDeadlineMode(goal),
    specHash: goal.specHash,
    taskCount: tasks.length,
    taskCounts: goalTaskCounts(tasks),
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    worktree: goalReportWorktree(goal),
  };
}

const GOAL_TERMINAL_STATUSES = new Set([
  "completed",
  "completed_with_issues",
  "deadline_reached",
]);
const GOAL_TASK_TERMINAL_STATUSES = new Set([
  "done",
  "failed",
  "cancelled",
  "skipped",
  "blocked",
  "needs_decision",
]);
const GOAL_BAD_DEPENDENCY_STATUSES = new Set([
  "failed",
  "cancelled",
  "skipped",
  "blocked",
  "needs_decision",
]);
const GOAL_WORK_ROLES = new Set([
  "coder",
  "coder-frontend",
  "coder-backend",
  "coder-docs",
  "builder",
]);
const GOAL_TIER_REWORK_CAPS = { T0: 0, T1: 0, T2: 1, T3: 2, T4: 0 };
const GOAL_ENTRY_PHASE_BY_TASK_PHASE = {
  implementation: "implementation",
  verifying: "verifier",
  reviewing: "reviewer",
  reworking: "rework",
};
const GOAL_TASK_PHASE_BY_ENTRY_PHASE = {
  implementation: "implementation",
  verifier: "verifying",
  reviewer: "reviewing",
  rework: "reworking",
};

function goalTaskUsesAutoStages(task) {
  if (!task || !GOAL_WORK_ROLES.has(task.role)) return false;
  return task.tier === "T2" || task.tier === "T3";
}

function goalTaskReworkLimit(task) {
  const cap = GOAL_TIER_REWORK_CAPS[task?.tier] ?? 0;
  if (cap <= 0) return 0;
  const requested = Number.isInteger(task?.maxRetries) ? task.maxRetries : 0;
  if (requested > 0) return Math.min(requested, cap);
  return cap;
}

function goalTaskExpectedEntryPhase(task) {
  return GOAL_ENTRY_PHASE_BY_TASK_PHASE[task?.phase || "implementation"] || "";
}

function goalTaskExpectedRound(task) {
  return Number.isInteger(task?.round) ? task.round : 0;
}

function goalEntryPhase(entry) {
  return entry?.goalPhase || "implementation";
}

function goalEntryRound(entry) {
  return Number.isInteger(entry?.goalRound) ? entry.goalRound : 0;
}

function ensureGoalTaskRuntime(task) {
  let changed = false;
  if (!task.phase) {
    task.phase = GOAL_TASK_TERMINAL_STATUSES.has(task.status)
      ? task.status
      : "implementation";
    changed = true;
  }
  if (!Number.isInteger(task.round)) {
    task.round = 0;
    changed = true;
  }
  if (!Number.isInteger(task.reworkCount)) {
    task.reworkCount = task.round;
    changed = true;
  } else if (task.reworkCount !== task.round) {
    task.reworkCount = task.round;
    changed = true;
  }
  for (const key of [
    "reworkHistory",
    "verificationHistory",
    "reviewHistory",
  ]) {
    if (!Array.isArray(task[key])) {
      task[key] = [];
      changed = true;
    }
  }
  if (task.verification === undefined) {
    task.verification = null;
    changed = true;
  }
  if (task.review === undefined) {
    task.review = null;
    changed = true;
  }
  if (task.lastVerdict === undefined) {
    task.lastVerdict = "";
    changed = true;
  }
  if (task.implementation === undefined) {
    task.implementation = null;
    changed = true;
  }
  if (task.lastFailure === undefined) {
    task.lastFailure = null;
    changed = true;
  }
  if (task.reworkPending === undefined) {
    task.reworkPending = null;
    changed = true;
  }
  return changed;
}

function parseGoalVerdictLine(rawLine) {
  const raw = String(rawLine ?? "");
  const trimmedStart = raw.trimStart();
  if (!trimmedStart) return null;
  if (trimmedStart.startsWith(">")) return null;
  const line = trimmedStart.trimEnd();
  if (/^GOAL_VERDICT\s*:\s*PASS\s*$/i.test(line)) {
    return { verdict: "PASS", reason: "" };
  }
  if (/^GOAL_VERDICT\s*:\s*FAIL\s*$/i.test(line)) {
    return { verdict: "FAIL", reason: "" };
  }
  const fail = line.match(
    /^GOAL_VERDICT\s*:\s*FAIL(?:\s*[:：—-]\s*|\s+)(.*)$/i,
  );
  if (fail) {
    return { verdict: "FAIL", reason: String(fail[1] || "").trim() };
  }
  return null;
}

function parseGoalVerdict(text) {
  const lines = String(text || "").split(/\r?\n/);
  let inFence = false;
  let lastNonEmpty = null;
  let lastNonEmptyInFence = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    const fence = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      inFence = !inFence;
      lastNonEmpty = raw;
      lastNonEmptyInFence = true;
      continue;
    }
    if (trimmed !== "") {
      lastNonEmpty = raw;
      lastNonEmptyInFence = inFence;
    }
  }
  if (lastNonEmpty === null || lastNonEmptyInFence) return null;
  return parseGoalVerdictLine(lastNonEmpty);
}

function readGoalStageVerdict(entry, job) {
  // Only inspect the final assistant output captured from the last attempt.
  // Never scan the full job log: earlier fallback/append attempts, prompts,
  // brief templates, or tool output must not be able to satisfy the gate.
  if (job && typeof job.finalOutputTail === "string") {
    return parseGoalVerdict(job.finalOutputTail);
  }
  if (entry && typeof entry.finalOutputTail === "string") {
    return parseGoalVerdict(entry.finalOutputTail);
  }
  if (entry && typeof entry.summary === "string") {
    return parseGoalVerdict(entry.summary);
  }
  if (job && typeof job.summary === "string") {
    return parseGoalVerdict(job.summary);
  }
  return null;
}

function redactGoalSensitive(value) {
  return String(value || "")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(
      /(api[_-]?key|token|password|secret)\s*[:=]\s*\S+/gi,
      "$1=[REDACTED]",
    );
}

function redactGoalText(value, maxChars = 1200) {
  return truncateText(redactGoalSensitive(value), maxChars);
}

function goalTaskStageFailure(
  task,
  source,
  entry,
  { reason, verdict = "", summary = "", evidence = [] },
  now,
) {
  ensureGoalTaskRuntime(task);
  const limit = goalTaskReworkLimit(task);
  const round = goalTaskExpectedRound(task);
  const failure = {
    source,
    round,
    reason: redactGoalText(reason, 800),
    verdict: verdict || "ERROR",
    summary: redactGoalText(summary || entry?.summary || entry?.error || "", 1200),
    evidence: Array.isArray(evidence)
      ? evidence.filter(Boolean).map((item) => redactGoalText(item, 300))
      : [],
    queueId: entry?.id || "",
    jobId: entry?.jobId || "",
    logPath: entry?.logPath || "",
    finishedAt: entry?.finishedAt || now,
  };
  task.lastFailure = failure;
  task.lastVerdict = failure.verdict;
  if (round < limit) {
    task.round = round + 1;
    task.reworkCount = task.round;
    task.phase = "reworking";
    task.status = "pending";
    task.queueId = "";
    task.jobId = "";
    task.finishedAt = null;
    task.reworkPending = {
      round: task.round,
      source,
      reason: failure.reason,
      verdict: failure.verdict,
      summary: failure.summary,
      evidence: failure.evidence,
      createdAt: now,
    };
    task.updatedAt = now;
    return { changed: true, action: "rework" };
  }
  const decisionReason = `Goal task ${task.taskId} needs decision after ${round}/${limit} rework round(s): ${failure.reason}`;
  task.status = "needs_decision";
  task.phase = "needs_decision";
  task.error = failure.reason;
  task.skipReason = decisionReason;
  task.decision = {
    required: true,
    automatic: true,
    reason: decisionReason,
    round,
    maxRounds: limit,
    source,
    verdict: failure.verdict,
    summary: failure.summary,
    evidence: failure.evidence,
    recordedAt: now,
  };
  task.finishedAt = now;
  task.reworkPending = null;
  task.updatedAt = now;
  return { changed: true, action: "needs_decision" };
}

function goalLockPath(project) {
  return path.join(locksDir, "goals", `${projectKey(project)}.lock`);
}

function pendingGoalAdvancePrefix(project) {
  return `${projectKey(project)}.pending.`;
}

function pendingGoalAdvanceFile(project, goalId) {
  return path.join(
    locksDir,
    "goals",
    `${pendingGoalAdvancePrefix(project)}${encodeURIComponent(goalId)}.json`,
  );
}

function markPendingGoalAdvance(project, goalId) {
  if (!goalId) return;
  try {
    const file = pendingGoalAdvanceFile(project, goalId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonFile(file, {
      goalId,
      requestedAtMs: Date.now(),
      requestedAt: new Date().toISOString(),
    });
  } catch {}
}

function readPendingGoalAdvances(project) {
  const dir = path.join(locksDir, "goals");
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const prefix = pendingGoalAdvancePrefix(project);
  const entries = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    const parsed = readJsonFile(path.join(dir, name));
    if (parsed && typeof parsed.goalId === "string" && parsed.goalId) {
      entries.push({
        goalId: parsed.goalId,
        requestedAtMs: Number(parsed.requestedAtMs) || 0,
        file: path.join(dir, name),
      });
    }
  }
  return entries;
}

function clearPendingGoalAdvance(project, goalId, upToMs = Number.MAX_SAFE_INTEGER) {
  const file = pendingGoalAdvanceFile(project, goalId);
  const existing = readJsonFile(file);
  if (!existing) return;
  const requestedAtMs = Number(existing.requestedAtMs) || 0;
  if (requestedAtMs <= upToMs) {
    fs.rmSync(file, { force: true });
  }
}

function acquireGoalLock(project, options = {}) {
  const file = goalLockPath(project);
  const maxAttempts = Math.max(
    1,
    Number.isFinite(Number(options.maxAttempts))
      ? Math.floor(Number(options.maxAttempts))
      : 150,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeFileSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          project,
          acquiredAt: new Date().toISOString(),
        }) + "\n",
        "utf8",
      );
      fs.closeSync(fd);
      return file;
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      const existing = readJsonFile(file);
      if (!existing) {
        let stat = null;
        try {
          stat = fs.statSync(file);
        } catch {}
        if (!stat) continue;
        if (Date.now() - stat.mtimeMs < PARTIAL_LOCK_GRACE_MS) {
          sleepSync(20);
          continue;
        }
        fs.rmSync(file, { force: true });
        continue;
      }
      if (!isProcessAlive(existing.pid)) {
        fs.rmSync(file, { force: true });
        continue;
      }
      sleepSync(20);
    }
  }
  return null;
}

function releaseGoalLock(file) {
  if (!file) return;
  const existing = readJsonFile(file);
  if (existing?.pid && existing.pid !== process.pid) return;
  fs.rmSync(file, { force: true });
  try {
    fs.rmdirSync(path.dirname(file));
  } catch {}
}

function goalTaskById(goal, taskId) {
  return (Array.isArray(goal?.tasks) ? goal.tasks : []).find(
    (task) => task.taskId === taskId,
  );
}

function goalQueueEntryForTask(goal, task, queueEntries) {
  if (!Array.isArray(queueEntries)) return null;
  const expectedPhase = goalTaskExpectedEntryPhase(task);
  const expectedRound = goalTaskExpectedRound(task);
  if (task.queueId) {
    const byId = queueEntries.find((entry) => entry.id === task.queueId);
    if (
      byId &&
      (byId.goalId === goal.goalId || !byId.goalId) &&
      (!byId.goalTaskId || byId.goalTaskId === task.taskId)
    ) {
      if (
        !expectedPhase ||
        (goalEntryPhase(byId) === expectedPhase &&
          goalEntryRound(byId) === expectedRound)
      ) {
        return byId;
      }
    }
  }
  if (!expectedPhase) return null;
  const matches = queueEntries.filter(
    (entry) =>
      entry.goalId === goal.goalId &&
      entry.goalTaskId === task.taskId &&
      goalEntryPhase(entry) === expectedPhase &&
      goalEntryRound(entry) === expectedRound,
  );
  return matches.length ? matches[matches.length - 1] : null;
}

function goalTaskAddEvidence(task, value) {
  if (!value) return false;
  const list = Array.isArray(task.evidence) ? task.evidence : [];
  if (list.includes(value)) return false;
  task.evidence = [...list, value];
  return true;
}

function applyGoalTaskTerminal(
  task,
  status,
  { summary = "", error = "", logPath = "", reportPath = "", finishedAt = "" },
  now,
) {
  let changed = false;
  if (task.status !== status) {
    task.status = status;
    changed = true;
  }
  const nextSummary = summary ? redactGoalText(summary, 1200) : "";
  if (nextSummary && task.summary !== nextSummary) {
    task.summary = nextSummary;
    changed = true;
  }
  const nextError = error ? redactGoalText(error, 1200) : "";
  if (task.error !== nextError) {
    task.error = nextError;
    changed = true;
  }
  if (logPath && task.logPath !== logPath) {
    task.logPath = logPath;
    changed = true;
  }
  if (reportPath && task.reportPath !== reportPath) {
    task.reportPath = reportPath;
    changed = true;
  }
  if (logPath && goalTaskAddEvidence(task, logPath)) changed = true;
  if (reportPath && goalTaskAddEvidence(task, reportPath)) changed = true;
  const finished = finishedAt || now;
  if (task.finishedAt !== finished) {
    task.finishedAt = finished;
    changed = true;
  }
  if (changed) task.updatedAt = now;
  return changed;
}

function goalStageResultFromEntry(entry, now) {
  return {
    summary: redactGoalText(entry.summary || entry.error || "", 1200),
    error: redactGoalText(entry.error || "", 1200),
    logPath: entry.logPath || "",
    queueId: entry.id || "",
    jobId: entry.jobId || "",
    round: goalEntryRound(entry),
    finishedAt: entry.finishedAt || now,
  };
}

function goalVerdictFailureReason(label, verdict, parsedReason) {
  if (verdict === "MISSING") {
    return `${label} did not return a GOAL_VERDICT line.`;
  }
  return `${label} failed${parsedReason ? `: ${parsedReason}` : "."}`;
}

function syncGoalTaskFromQueue(project, goal, task, queueEntries, now) {
  let changed = ensureGoalTaskRuntime(task);
  if (GOAL_TASK_TERMINAL_STATUSES.has(task.status)) return changed;
  const autoManaged = goalTaskUsesAutoStages(task);
  let entry = goalQueueEntryForTask(goal, task, queueEntries);
  if (!entry) {
    const staleQueueRef = Boolean(
      task.queueId &&
        queueEntries.some((candidate) => candidate.id === task.queueId),
    );
    if (autoManaged && staleQueueRef) {
      if (task.queueId) {
        task.queueId = "";
        changed = true;
      }
      if (task.jobId) {
        task.jobId = "";
        changed = true;
      }
      if (changed) task.updatedAt = now;
      return changed;
    }
    const hadQueueOrJob = Boolean(
      task.queueId || task.jobId || task.status === "running",
    );
    if (!hadQueueOrJob) return changed;
    const job = task.jobId ? readJob(task.jobId) : null;
    if (job && (job.status === "done" || job.status === "failed")) {
      if (autoManaged) {
        entry = {
          id: task.queueId || job.queueId || "",
          jobId: job.id,
          status: job.status,
          summary: job.summary || "",
          error: job.error || "",
          logPath: job.logPath || "",
          finishedAt: job.finishedAt || now,
          goalPhase:
            goalTaskExpectedEntryPhase(task) || "implementation",
          goalRound: goalTaskExpectedRound(task),
        };
      } else {
        const status = job.status;
        const terminalChanged = applyGoalTaskTerminal(
          task,
          status,
          {
            summary: job.summary || "",
            error:
              status === "failed"
                ? job.error || job.summary || "Goal task failed."
                : "",
            logPath: job.logPath || "",
            reportPath: job.reportPath || "",
            finishedAt: job.finishedAt || now,
          },
          now,
        );
        if (task.phase !== status) {
          task.phase = status;
          changed = true;
        }
        return changed || terminalChanged;
      }
    } else if (autoManaged) {
      const phase = task.phase || "implementation";
      const reason = `Goal task ${phase} queue/job disappeared before completion.`;
      const failureResult = goalTaskStageFailure(
        task,
        phase,
        null,
        { reason, verdict: "ERROR", summary: reason },
        now,
      );
      return changed || failureResult.changed;
    } else {
      const message = "Goal task queue/job disappeared before completion.";
      const terminalChanged = applyGoalTaskTerminal(
        task,
        "failed",
        { summary: message, error: message, finishedAt: now },
        now,
      );
      if (task.phase !== "failed") {
        task.phase = "failed";
        changed = true;
      }
      return changed || terminalChanged;
    }
  }
  if (task.queueId !== entry.id) {
    task.queueId = entry.id;
    changed = true;
  }
  if (entry.jobId && task.jobId !== entry.jobId) {
    task.jobId = entry.jobId;
    changed = true;
  }
  if (Number.isInteger(entry.attempts) && task.attempts !== entry.attempts) {
    task.attempts = entry.attempts;
    changed = true;
  }
  if (entry.startedAt && task.startedAt !== entry.startedAt) {
    task.startedAt = entry.startedAt;
    changed = true;
  }
  if (
    goalWorktreeEnabled(goal) &&
    !task.worktree &&
    (entry.worktreeId || entry.worktreePath || entry.branch)
  ) {
    task.worktree = buildGoalTaskWorktreeRecord(
      entry.worktreeId || task.taskId,
      entry.worktreePath || goalTaskWorktreePath(project, goal.goalId, task.taskId),
      entry.branch || goalTaskBranch(goal.goalId, task.taskId),
      "",
      now,
    );
    task.updatedAt = now;
    changed = true;
  }

  if (autoManaged) {
    const round = goalTaskExpectedRound(task);
    if (task.phase === "reworking") {
      const history = Array.isArray(task.reworkHistory)
        ? task.reworkHistory
        : [];
      const existingHistory = history.find((item) => item.round === round);
      if (!existingHistory) {
        const failure = task.reworkPending || task.lastFailure || {};
        history.push({
          round,
          source: failure.source || "",
          reason: failure.reason || "",
          verdict: failure.verdict || "",
          summary: failure.summary || "",
          queueId: entry.id,
          jobId: entry.jobId || "",
          createdAt: entry.createdAt || now,
        });
        task.reworkHistory = history;
        changed = true;
      } else if (!existingHistory.queueId) {
        existingHistory.queueId = entry.id;
        existingHistory.jobId = existingHistory.jobId || entry.jobId || "";
        changed = true;
      }
      if (task.reworkPending) {
        task.reworkPending = null;
        changed = true;
      }
    } else if (
      task.phase === "verifying" &&
      (entry.status === "pending" || entry.status === "running")
    ) {
      if (
        !task.verification ||
        task.verification.round !== round ||
        task.verification.queueId !== entry.id
      ) {
        task.verification = {
          status: "pending",
          verdict: "",
          round,
          queueId: entry.id,
          jobId: entry.jobId || "",
          startedAt: entry.startedAt || null,
          finishedAt: null,
        };
        changed = true;
      }
    } else if (
      task.phase === "reviewing" &&
      (entry.status === "pending" || entry.status === "running")
    ) {
      if (
        !task.review ||
        task.review.round !== round ||
        task.review.queueId !== entry.id
      ) {
        task.review = {
          status: "pending",
          verdict: "",
          round,
          queueId: entry.id,
          jobId: entry.jobId || "",
          isolated: Boolean(entry.isolated),
          startedAt: entry.startedAt || null,
          finishedAt: null,
        };
        changed = true;
      }
    }
  }

  if (!autoManaged) {
    if (["done", "failed", "cancelled"].includes(entry.status)) {
      const status = entry.status;
      if (status === "done" && goalWorktreeEnabled(goal)) {
        const worktreeCompletion = finalizeGoalTaskWorktreeCompletion(
          project,
          goal,
          task,
          now,
        );
        changed = changed || worktreeCompletion.changed;
        if (!worktreeCompletion.ok) {
          task.phase = "needs_decision";
          return changed || true;
        }
      }
      const error =
        status === "failed"
          ? entry.error || entry.summary || "Goal task failed."
          : status === "cancelled"
            ? entry.error || entry.summary || "Goal task cancelled."
            : "";
      const terminalChanged = applyGoalTaskTerminal(
        task,
        status,
        {
          summary: entry.summary || "",
          error,
          logPath: entry.logPath || "",
          reportPath: entry.reportPath || "",
          finishedAt: entry.finishedAt || now,
        },
        now,
      );
      if (task.phase !== status) {
        task.phase = status;
        changed = true;
      }
      return changed || terminalChanged;
    }
    if (entry.status === "pending" && !entry.jobId) {
      if (task.status !== "pending") {
        task.status = "pending";
        changed = true;
      }
      if (task.startedAt) {
        task.startedAt = null;
        changed = true;
      }
      if (task.jobId) {
        task.jobId = "";
        changed = true;
      }
      if (changed) task.updatedAt = now;
      return changed;
    }
    if (entry.status === "running" || entry.status === "pending" || entry.jobId) {
      if (task.status !== "running") {
        task.status = "running";
        changed = true;
      }
      if (entry.startedAt && task.startedAt !== entry.startedAt) {
        task.startedAt = entry.startedAt;
        changed = true;
      }
      if (entry.logPath && task.logPath !== entry.logPath) {
        task.logPath = entry.logPath;
        changed = true;
      }
      if (changed) task.updatedAt = now;
      return changed;
    }
    return changed;
  }

  if (entry.status === "pending" && !entry.jobId) {
    if (task.status !== "pending") {
      task.status = "pending";
      changed = true;
    }
    if (task.jobId) {
      task.jobId = "";
      changed = true;
    }
    if (changed) task.updatedAt = now;
    return changed;
  }
  if (entry.status === "running" || entry.status === "pending") {
    if (task.status !== "running") {
      task.status = "running";
      changed = true;
    }
    if (entry.startedAt && task.startedAt !== entry.startedAt) {
      task.startedAt = entry.startedAt;
      changed = true;
    }
    if (entry.logPath && task.logPath !== entry.logPath) {
      task.logPath = entry.logPath;
      changed = true;
    }
    if (changed) task.updatedAt = now;
    return changed;
  }

  const entryPhase = goalEntryPhase(entry);
  const entryRound = goalEntryRound(entry);
  const stage = goalStageResultFromEntry(entry, now);
  const entryJob = entry.jobId ? readJob(entry.jobId) : null;
  const parsed = readGoalStageVerdict(entry, entryJob);

  if (entry.status === "done") {
    if (entryPhase === "implementation" || entryPhase === "rework") {
      task.implementation = {
        summary: stage.summary,
        logPath: stage.logPath,
        queueId: stage.queueId,
        jobId: stage.jobId,
        round: entryRound,
        finishedAt: stage.finishedAt,
      };
      if (entryPhase === "rework") {
        const history = Array.isArray(task.reworkHistory)
          ? task.reworkHistory
          : [];
        const index = history.findIndex(
          (item) => item.round === entryRound && !item.finishedAt,
        );
        if (index >= 0) {
          history[index] = {
            ...history[index],
            finishedAt: stage.finishedAt,
            summary: stage.summary,
            logPath: stage.logPath,
            queueId: stage.queueId,
            jobId: stage.jobId,
          };
          task.reworkHistory = history;
        }
      }
      task.reworkPending = null;
      task.phase = "verifying";
      task.status = "pending";
      task.queueId = "";
      task.jobId = "";
      task.error = "";
      task.updatedAt = now;
      return true;
    }
    if (entryPhase === "verifier") {
      const verification = {
        status: parsed?.verdict === "PASS" ? "passed" : "failed",
        verdict: parsed ? parsed.verdict : "MISSING",
        reason:
          parsed?.verdict === "FAIL"
            ? redactGoalText(parsed.reason || "", 800)
            : parsed
              ? ""
              : "GOAL_VERDICT missing from verifier output",
        ...stage,
      };
      task.verification = verification;
      task.lastVerdict = verification.verdict;
      if (!Array.isArray(task.verificationHistory)) {
        task.verificationHistory = [];
      }
      task.verificationHistory.push(verification);
      if (verification.verdict === "PASS") {
        task.phase = "reviewing";
        task.status = "pending";
        task.queueId = "";
        task.jobId = "";
        task.reworkPending = null;
        task.updatedAt = now;
        return true;
      }
      const reason = goalVerdictFailureReason(
        "Verifier",
        verification.verdict,
        verification.reason,
      );
      const failureResult = goalTaskStageFailure(
        task,
        "verifier",
        entry,
        {
          reason,
          verdict: verification.verdict,
          summary: stage.summary,
          evidence: [stage.logPath].filter(Boolean),
        },
        now,
      );
      return changed || failureResult.changed;
    }
    if (entryPhase === "reviewer") {
      const review = {
        status: parsed?.verdict === "PASS" ? "passed" : "failed",
        verdict: parsed ? parsed.verdict : "MISSING",
        reason:
          parsed?.verdict === "FAIL"
            ? redactGoalText(parsed.reason || "", 800)
            : parsed
              ? ""
              : "GOAL_VERDICT missing from reviewer output",
        isolated: Boolean(entry.isolated),
        ...stage,
      };
      task.review = review;
      task.lastVerdict = review.verdict;
      if (!Array.isArray(task.reviewHistory)) task.reviewHistory = [];
      task.reviewHistory.push(review);
      if (review.verdict === "PASS") {
        if (goalWorktreeEnabled(goal)) {
          const worktreeCompletion = finalizeGoalTaskWorktreeCompletion(
            project,
            goal,
            task,
            now,
          );
          changed = changed || worktreeCompletion.changed;
          if (!worktreeCompletion.ok) {
            task.phase = "needs_decision";
            return changed || true;
          }
        }
        const finalSummary =
          task.implementation?.summary ||
          stage.summary ||
          "Goal task completed after verifier and reviewer PASS.";
        const terminalChanged = applyGoalTaskTerminal(
          task,
          "done",
          {
            summary: finalSummary,
            error: "",
            logPath: stage.logPath,
            finishedAt: stage.finishedAt,
          },
          now,
        );
        task.phase = "done";
        task.queueId = stage.queueId;
        task.jobId = stage.jobId || task.jobId || "";
        task.reworkPending = null;
        task.updatedAt = now;
        return changed || terminalChanged || true;
      }
      const reason = goalVerdictFailureReason(
        "Reviewer",
        review.verdict,
        review.reason,
      );
      const failureResult = goalTaskStageFailure(
        task,
        "reviewer",
        entry,
        {
          reason,
          verdict: review.verdict,
          summary: stage.summary,
          evidence: [stage.logPath].filter(Boolean),
        },
        now,
      );
      return changed || failureResult.changed;
    }
    const reason = `Unknown Goal stage '${entryPhase}' completed.`;
    const failureResult = goalTaskStageFailure(
      task,
      entryPhase || "implementation",
      entry,
      { reason, verdict: "ERROR", summary: stage.summary },
      now,
    );
    return changed || failureResult.changed;
  }

  if (entry.status === "failed" || entry.status === "cancelled") {
    if (entryPhase === "verifier") {
      const verification = {
        status: "failed",
        verdict: "ERROR",
        reason: redactGoalText(
          entry.error || entry.summary || "Verifier job failed.",
          800,
        ),
        ...stage,
      };
      task.verification = verification;
      task.lastVerdict = "ERROR";
      if (!Array.isArray(task.verificationHistory)) {
        task.verificationHistory = [];
      }
      task.verificationHistory.push(verification);
    } else if (entryPhase === "reviewer") {
      const review = {
        status: "failed",
        verdict: "ERROR",
        reason: redactGoalText(
          entry.error || entry.summary || "Reviewer job failed.",
          800,
        ),
        isolated: Boolean(entry.isolated),
        ...stage,
      };
      task.review = review;
      task.lastVerdict = "ERROR";
      if (!Array.isArray(task.reviewHistory)) task.reviewHistory = [];
      task.reviewHistory.push(review);
    }
    const reason = `${entryPhase} ${entry.status}${
      entry.error || entry.summary
        ? `: ${redactGoalText(entry.error || entry.summary, 500)}`
        : "."
    }`;
    const failureResult = goalTaskStageFailure(
      task,
      entryPhase,
      entry,
      {
        reason,
        verdict: "ERROR",
        summary: stage.summary,
        evidence: [stage.logPath].filter(Boolean),
      },
      now,
    );
    return changed || failureResult.changed;
  }
  return changed;
}

function propagateGoalBlocked(goal, now) {
  let anyChanged = false;
  let passChanged = true;
  while (passChanged) {
    passChanged = false;
    for (const task of Array.isArray(goal.tasks) ? goal.tasks : []) {
      if (task.status !== "pending") continue;
      const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
      const badDeps = deps
        .map((depId) => goalTaskById(goal, depId))
        .filter((dep) => dep && GOAL_BAD_DEPENDENCY_STATUSES.has(dep.status));
      if (badDeps.length === 0) continue;
      const reasons = badDeps.map((dep) => {
        if (dep.status === "needs_decision") {
          const reason = dep.decision?.reason ? `: ${dep.decision.reason}` : "";
          return `${dep.taskId} needs decision${reason}`;
        }
        return `${dep.taskId} ${dep.status}`;
      });
      task.status = "blocked";
      task.phase = "blocked";
      task.blockedReason = `Dependency ${reasons.join(", ")}`;
      task.finishedAt = now;
      task.updatedAt = now;
      anyChanged = true;
      passChanged = true;
    }
  }
  return anyChanged;
}

function applyGoalDeadlinePolicy(project, goal, queueEntries, nowMs, now) {
  if (!goal.deadline) {
    return {
      expired: false,
      stillRunning: false,
      queueChanged: false,
      taskChanged: false,
    };
  }
  const deadlineMs = Date.parse(goal.deadline);
  if (!Number.isFinite(deadlineMs) || nowMs < deadlineMs) {
    return {
      expired: false,
      stillRunning: false,
      queueChanged: false,
      taskChanged: false,
    };
  }
  const policy = goal.stopPolicy?.pendingAtDeadline || "skip";
  if (!goal.deadlineReachedAt) goal.deadlineReachedAt = now;
  goal.stopping = true;
  // Re-read queue state and resync tasks so terminal results that arrived just
  // before the deadline are reflected in the final snapshot.
  const latestEntries = readQueueEntries(project);
  let taskChanged = false;
  for (const task of Array.isArray(goal.tasks) ? goal.tasks : []) {
    if (GOAL_TASK_TERMINAL_STATUSES.has(task.status)) continue;
    if (syncGoalTaskFromQueue(project, goal, task, latestEntries, now)) {
      taskChanged = true;
    }
  }
  let queueChanged = false;
  for (const task of Array.isArray(goal.tasks) ? goal.tasks : []) {
    if (GOAL_TASK_TERMINAL_STATUSES.has(task.status)) continue;
    const entry = goalQueueEntryForTask(goal, task, latestEntries);
    const queuedPending = Boolean(entry && entry.status === "pending");
    const unqueuedPending = task.status === "pending" && !entry;
    if (!queuedPending && !unqueuedPending) continue;
    if (policy === "skip" || policy === "cancel") {
      const nextStatus = policy === "skip" ? "skipped" : "cancelled";
      task.status = nextStatus;
      task.phase = nextStatus;
      task.skipReason = "deadline";
      task.finishedAt = now;
      task.updatedAt = now;
      taskChanged = true;
      if (entry) {
        entry.status = "cancelled";
        entry.cancelRequested = true;
        entry.cancelledAt = entry.cancelledAt || now;
        entry.finishedAt = now;
        entry.updatedAt = now;
        entry.blocked = false;
        entry.blockedReason = "";
        delete entry.goalDeadlineKept;
        queueChanged = true;
      }
    } else if (policy === "keep") {
      // Keep pending, mark both Goal task and queue entry blocked so the queue
      // batch-wake drain and dispatch gate ignore this intentionally parked task.
      const keepReason =
        "Goal deadline reached; pending task kept by stopPolicy";
      if (task.status !== "pending") {
        task.status = "pending";
        task.startedAt = null;
        task.jobId = "";
        taskChanged = true;
      }
      if (task.blockedReason !== keepReason) {
        task.blockedReason = keepReason;
        taskChanged = true;
      }
      task.updatedAt = now;
      if (entry) {
        if (
          entry.blocked !== true ||
          entry.blockedReason !== keepReason ||
          entry.goalDeadlineKept !== true
        ) {
          entry.blocked = true;
          entry.blockedReason = keepReason;
          entry.goalDeadlineKept = true;
          entry.updatedAt = now;
          queueChanged = true;
        }
      }
    }
  }
  if (queueChanged) writeQueueEntries(project, latestEntries);
  const stillRunning = (Array.isArray(goal.tasks) ? goal.tasks : []).some(
    (task) => {
      if (task.status !== "running") return false;
      const entry = goalQueueEntryForTask(goal, task, latestEntries);
      return !entry || entry.status === "running";
    },
  );
  return { expired: true, stillRunning, queueChanged, taskChanged };
}

function goalTaskWorktreeContextLines(project, goal, task) {
  const worktree = task?.worktree;
  if (
    !worktree ||
    typeof worktree !== "object" ||
    !worktree.path ||
    worktree.status !== "active"
  ) {
    return [];
  }
  return [
    `Main workspace: ${project}`,
    `Worktree path: ${worktree.path}`,
    `Worktree branch: ${worktree.branch || ""}`,
    `Integration branch: ${goal?.worktree?.integrationBranch || ""}`,
    "Work only inside the isolated task worktree path above; do not modify the main workspace or other worktrees.",
  ];
}

function buildGoalTaskBrief(project, goal, task) {
  const lines = [
    "[aiswitch-collab Goal task]",
    `Goal: ${goal.goalId} — ${goal.title}`,
    `Objective: ${goal.objective}`,
    `Goal task: ${task.taskId} — ${task.title}`,
  ];
  if (task.description) lines.push(`Description:\n${task.description}`);
  lines.push(`Role: ${task.role}`);
  lines.push(
    `Tier: ${task.tier} (M3 routing: work roles at T2/T3 run automatic verifier then isolated reviewer stages)`,
  )
  lines.push(`Allowed paths: ${task.allowedPaths.join(", ")}`);
  lines.push(
    task.forbiddenPaths.length
      ? `Forbidden paths: ${task.forbiddenPaths.join(", ")}`
      : "Forbidden paths: none beyond the role boundaries",
  );
  lines.push(
    `Acceptance:\n${task.acceptance.map((item, index) => `${index + 1}. ${item}`).join("\n")}`,
  );
  lines.push(
    task.dependsOn.length
      ? `Depends on Goal tasks: ${task.dependsOn.join(", ")}`
      : "Depends on Goal tasks: none",
  );
  lines.push(`Goal deadline: ${goal.deadline || "none (complete when all tasks reach terminal state)"}`);
  lines.push(...goalTaskWorktreeContextLines(project, goal, task));
  lines.push(
    "Follow the injected role prompt, stay within the allowed paths and domain boundaries, run the acceptance checks, and finish with a concise summary of what changed and what you verified.",
  );
  return lines.join("\n");
}

function enqueueGoalTask(project, goal, task, queueEntries, now) {
  const existing = goalQueueEntryForTask(goal, task, queueEntries);
  if (existing) {
    task.queueId = existing.id;
    if (existing.jobId) task.jobId = existing.jobId;
    task.status =
      existing.status === "pending" && !existing.jobId ? "pending" : "running";
    if (existing.startedAt) task.startedAt = existing.startedAt;
    task.updatedAt = now;
    return { created: false, entry: existing, changed: true };
  }
  if (task.queueId) {
    // A previous queueId exists but the queue entry disappeared; do not re-dispatch.
    const message = "Goal task queue entry disappeared before completion.";
    applyGoalTaskTerminal(
      task,
      "failed",
      { summary: message, error: message, finishedAt: now },
      now,
    );
    return { created: false, entry: null, changed: true, error: message };
  }
  const role = roleOrDefault(task.role);
  const resolution = resolveRoleDefinition(role);
  if (!resolution.definition) {
    const message = `Unknown role '${task.role}' when dispatching Goal task ${task.taskId}.`;
    applyGoalTaskTerminal(
      task,
      "failed",
      { summary: message, error: message, finishedAt: now },
      now,
    );
    return { created: false, entry: null, changed: true, error: message };
  }
  const access = accessModeFor(role, {}, resolution.definition.access);
  const accessMode = access.ok ? access.mode : "exclusive";
  const taskWorktree =
    task.worktree && task.worktree.status === "active" ? task.worktree : null;
  const recorded = recordQueuedTask(project, {
    role,
    task: buildGoalTaskBrief(project, goal, task),
    taskFile: "",
    accessMode,
    priority: 0,
    dependsOn: [],
    roleResolution: resolution,
    roleDefinition: resolution.definition,
    noWake: true,
    notifyOnDone: false,
    goalId: goal.goalId,
    goalTaskId: task.taskId,
    goalPhase: "implementation",
    goalRound: 0,
    isolated: false,
    ...(taskWorktree
      ? {
          worktreeId: taskWorktree.id || task.taskId,
          worktreePath: taskWorktree.path,
          branch: taskWorktree.branch,
        }
      : {}),
  });
  const entry = recorded.entry;
  task.queueId = entry.id;
  if (entry.jobId) task.jobId = entry.jobId;
  task.status =
    entry.status === "pending" && !entry.jobId ? "pending" : "running";
  if (entry.startedAt) task.startedAt = entry.startedAt;
  task.updatedAt = now;
  return { created: !recorded.deduped, entry, changed: true };
}

function goalTaskReviewContextLines(project, goal, task) {
  const lines = [
    `Goal: ${goal.goalId} — ${goal.title}`,
    `Objective: ${goal.objective}`,
    `Goal task: ${task.taskId} — ${task.title}`,
  ];
  if (task.description) lines.push(`Task description:\n${task.description}`);
  lines.push(`Role: ${task.role}`);
  lines.push(`Tier: ${task.tier}`);
  lines.push(`Allowed paths: ${task.allowedPaths.join(", ")}`);
  lines.push(
    task.forbiddenPaths.length
      ? `Forbidden paths: ${task.forbiddenPaths.join(", ")}`
      : "Forbidden paths: none beyond the role boundaries",
  );
  lines.push(
    `Acceptance:\n${task.acceptance.map((item, index) => `${index + 1}. ${item}`).join("\n")}`,
  );
  lines.push(...goalTaskWorktreeContextLines(project, goal, task));
  return lines;
}

function buildGoalVerifierBrief(project, goal, task, round) {
  const lines = [
    "[aiswitch-collab Goal verifier phase]",
    ...goalTaskReviewContextLines(project, goal, task),
    `Verification round: ${round}`,
  ];
  if (
    task.lastFailure &&
    (task.lastFailure.source === "verifier" ||
      task.lastFailure.source === "reviewer")
  ) {
    lines.push(
      `Previous failure context: ${task.lastFailure.source} — ${redactGoalText(
        task.lastFailure.reason || task.lastFailure.summary || "",
        800,
      )}`,
    );
  }
  lines.push(
    "Verify the implementation against the acceptance criteria, allowed/forbidden paths, and relevant tests/checks. Inspect the workspace and git diff as needed. Do not rewrite unrelated code.",
    "You must end your final summary with exactly one machine-readable verdict line as the final non-empty line (case-insensitive; do not put it in a code block, quote it, or add trailing text):",
    "```",
    "GOAL_VERDICT: PASS",
    "or",
    "GOAL_VERDICT: FAIL: <concise reason>",
    "```",
    "Use PASS only when the acceptance checks pass with concrete evidence; otherwise use FAIL with the reason.",
  );
  return lines.join("\n");
}

function buildGoalReviewerBrief(project, goal, task, round) {
  const lines = [
    "[aiswitch-collab Goal reviewer phase — blind independent review]",
    ...goalTaskReviewContextLines(project, goal, task),
    `Review round: ${round}`,
    "Blind review boundary: you only receive the Goal objective, original task description/acceptance, allowed/forbidden paths, and prior failure summaries. Do not assume or request the implementer's summary, self-claims, or implementation session context.",
    "Review scope: inspect the workspace and git diff/status/log for changes relevant to this task and allowed paths; check acceptance criteria, correctness, regressions, security/risk, and missing tests. Do not modify project files.",
    "This is a single final reviewer layer; do not spawn additional review layers.",
  ];
  if (
    task.lastFailure &&
    ["verifier", "reviewer"].includes(task.lastFailure.source)
  ) {
    const failure = task.lastFailure;
    lines.push(
      `Previous failure summary (for focus only): ${failure.source} — ${redactGoalText(
        failure.reason || failure.summary || "",
        800,
      )}`,
    );
  }
  lines.push(
    "You must end your final summary with exactly one machine-readable verdict line as the final non-empty line (case-insensitive; do not put it in a code block, quote it, or add trailing text):",
    "```",
    "GOAL_VERDICT: PASS",
    "or",
    "GOAL_VERDICT: FAIL: <concise reason>",
    "```",
    "Use PASS only when the changes satisfy the task and acceptance without blocking issues; otherwise use FAIL with concrete reasons.",
  );
  return lines.join("\n");
}

function buildGoalReworkBrief(project, goal, task, round, failure) {
  const lines = [
    "[aiswitch-collab Goal rework phase]",
    ...goalTaskReviewContextLines(project, goal, task),
    `Rework round: ${round} of ${goalTaskReworkLimit(task)}`,
  ];
  const info = failure || task.lastFailure || {};
  if (info.source || info.reason || info.summary) {
    lines.push(`Previous failure source: ${info.source || "unknown"}`);
    if (info.reason) {
      lines.push(`Failure reason: ${redactGoalText(info.reason, 800)}`);
    }
    if (info.summary) {
      lines.push(
        `Failure summary/evidence:\n${redactGoalText(info.summary, 1200)}`,
      );
    }
    if (Array.isArray(info.evidence) && info.evidence.length) {
      lines.push(
        `Evidence paths:\n${info.evidence
          .map((item) => redactGoalText(item, 300))
          .join("\n")}`,
      );
    }
  }
  lines.push(
    "Address the failure above within the original task boundaries and acceptance criteria. Do not modify outside allowed or forbidden paths. Rerun relevant checks and finish with a concise summary of changes and verification.",
  );
  return lines.join("\n");
}

function enqueueGoalGeneratedTask(project, goal, task, queueEntries, now) {
  const phase = task.phase;
  const entryPhase = goalTaskExpectedEntryPhase(task);
  const round = goalTaskExpectedRound(task);
  if (!entryPhase || entryPhase === "implementation") {
    return { changed: false, created: false };
  }
  const existing = (Array.isArray(queueEntries) ? queueEntries : []).find(
    (entry) =>
      entry.goalId === goal.goalId &&
      entry.goalTaskId === task.taskId &&
      goalEntryPhase(entry) === entryPhase &&
      goalEntryRound(entry) === round,
  );
  if (existing) {
    let changed = false;
    if (task.queueId !== existing.id) {
      task.queueId = existing.id;
      changed = true;
    }
    if (existing.jobId && task.jobId !== existing.jobId) {
      task.jobId = existing.jobId;
      changed = true;
    }
    if (changed) task.updatedAt = now;
    return { changed, created: false, entry: existing };
  }
  let role = task.role;
  let brief = "";
  let isolated = false;
  if (phase === "verifying") {
    role = "verifier";
    brief = buildGoalVerifierBrief(project, goal, task, round);
  } else if (phase === "reviewing") {
    role = "reviewer";
    brief = buildGoalReviewerBrief(project, goal, task, round);
    isolated = true;
  } else if (phase === "reworking") {
    role = task.role;
    brief = buildGoalReworkBrief(
      project,
      goal,
      task,
      round,
      task.reworkPending || task.lastFailure,
    );
  } else {
    return { changed: false, created: false };
  }
  const resolution = resolveRoleDefinition(role);
  if (!resolution.definition) {
    const reason = `Unknown role '${role}' while creating Goal ${phase} stage.`;
    const failureResult = goalTaskStageFailure(
      task,
      phase,
      null,
      { reason, verdict: "ERROR", summary: reason },
      now,
    );
    return { changed: failureResult.changed, created: false, error: reason };
  }
  const access = accessModeFor(role, {}, resolution.definition.access);
  const accessMode = access.ok ? access.mode : "exclusive";
  const taskWorktree =
    task.worktree && task.worktree.status === "active" ? task.worktree : null;
  const recorded = recordQueuedTask(project, {
    role,
    task: brief,
    taskFile: "",
    accessMode,
    priority: 0,
    dependsOn: [],
    roleResolution: resolution,
    roleDefinition: resolution.definition,
    noWake: true,
    notifyOnDone: false,
    goalId: goal.goalId,
    goalTaskId: task.taskId,
    goalPhase: entryPhase,
    goalRound: round,
    isolated,
    ...(taskWorktree
      ? {
          worktreeId: taskWorktree.id || task.taskId,
          worktreePath: taskWorktree.path,
          branch: taskWorktree.branch,
        }
      : {}),
  });
  const entry = recorded.entry;
  task.queueId = entry.id;
  if (entry.jobId) task.jobId = entry.jobId;
  task.status =
    entry.status === "pending" && !entry.jobId ? "pending" : "running";
  if (entry.startedAt) task.startedAt = entry.startedAt;
  task.updatedAt = now;
  if (phase === "reworking") {
    const failure = task.reworkPending || task.lastFailure || {};
    const history = Array.isArray(task.reworkHistory)
      ? task.reworkHistory
      : [];
    if (
      !history.some(
        (item) => item.round === round && item.queueId === entry.id,
      )
    ) {
      history.push({
        round,
        source: failure.source || "",
        reason: failure.reason || "",
        verdict: failure.verdict || "",
        summary: failure.summary || "",
        queueId: entry.id,
        jobId: entry.jobId || "",
        createdAt: now,
      });
    }
    task.reworkHistory = history;
    task.reworkPending = null;
  } else if (phase === "verifying") {
    if (
      !task.verification ||
      task.verification.round !== round ||
      task.verification.queueId !== entry.id
    ) {
      task.verification = {
        status: "pending",
        verdict: "",
        round,
        queueId: entry.id,
        jobId: entry.jobId || "",
        startedAt: null,
        finishedAt: null,
      };
    }
  } else if (phase === "reviewing") {
    if (
      !task.review ||
      task.review.round !== round ||
      task.review.queueId !== entry.id
    ) {
      task.review = {
        status: "pending",
        verdict: "",
        round,
        queueId: entry.id,
        jobId: entry.jobId || "",
        isolated: true,
        startedAt: null,
        finishedAt: null,
      };
    }
  }
  return { changed: true, created: !recorded.deduped, entry };
}

const GOAL_REPORT_VERSION = 1;
const GOAL_SHUTDOWN_TIMEOUT_MS = 15000;

function goalReportStopPolicy(goal) {
  const policy =
    goal?.stopPolicy && typeof goal.stopPolicy === "object"
      ? goal.stopPolicy
      : {};
  return {
    pendingAtDeadline:
      typeof policy.pendingAtDeadline === "string"
        ? policy.pendingAtDeadline
        : "skip",
    waitForRunning:
      typeof policy.waitForRunning === "boolean"
        ? policy.waitForRunning
        : true,
    shutdown: policy.shutdown === true,
  };
}

function goalReportDecisionPolicy(goal) {
  const policy =
    goal?.decisionPolicy && typeof goal.decisionPolicy === "object"
      ? goal.decisionPolicy
      : {};
  return {
    onDecisionRequired:
      typeof policy.onDecisionRequired === "string"
        ? policy.onDecisionRequired
        : "skip-and-record",
  };
}

function goalReportEvidenceList(list, maxItems = 20) {
  return (Array.isArray(list) ? list : [])
    .filter(Boolean)
    .slice(0, maxItems)
    .map((item) => redactGoalText(item, 300));
}

function goalReportStage(stage, options = {}) {
  if (!stage || typeof stage !== "object") return null;
  const output = {
    status: redactGoalText(stage.status || "", 80),
    verdict: redactGoalText(stage.verdict || "", 40),
    reason: redactGoalText(stage.reason || "", 800),
    summary: redactGoalText(stage.summary || "", 1200),
    error: redactGoalText(stage.error || "", 800),
    round: Number.isInteger(stage.round) ? stage.round : 0,
    queueId: typeof stage.queueId === "string" ? stage.queueId : "",
    jobId: typeof stage.jobId === "string" ? stage.jobId : "",
    logPath: redactGoalText(stage.logPath || "", 500),
    startedAt: stage.startedAt ?? null,
    finishedAt: stage.finishedAt ?? null,
  };
  if (options.isolated !== undefined) {
    output.isolated = Boolean(options.isolated);
  } else if (stage.isolated !== undefined) {
    output.isolated = Boolean(stage.isolated);
  }
  return output;
}

function goalReportStageList(list, options = {}, maxItems = 20) {
  return (Array.isArray(list) ? list : [])
    .slice(-maxItems)
    .map((item) => goalReportStage(item, options))
    .filter(Boolean);
}

function goalReportDecision(decision) {
  if (!decision || typeof decision !== "object") return null;
  return {
    required: decision.required !== false,
    automatic: Boolean(decision.automatic),
    reason: redactGoalText(decision.reason || "", 1200),
    round: Number.isInteger(decision.round) ? decision.round : null,
    maxRounds: Number.isInteger(decision.maxRounds)
      ? decision.maxRounds
      : null,
    source: redactGoalText(decision.source || "", 80),
    verdict: redactGoalText(decision.verdict || "", 40),
    summary: redactGoalText(decision.summary || "", 1200),
    evidence: goalReportEvidenceList(decision.evidence),
    recordedAt: decision.recordedAt ?? null,
  };
}

function goalReportImplementation(implementation) {
  if (!implementation || typeof implementation !== "object") return null;
  return {
    summary: redactGoalText(implementation.summary || "", 1200),
    logPath: redactGoalText(implementation.logPath || "", 500),
    queueId:
      typeof implementation.queueId === "string" ? implementation.queueId : "",
    jobId: typeof implementation.jobId === "string" ? implementation.jobId : "",
    round: Number.isInteger(implementation.round) ? implementation.round : 0,
    finishedAt: implementation.finishedAt ?? null,
  };
}

function goalReportFailure(failure) {
  if (!failure || typeof failure !== "object") return null;
  return {
    source: redactGoalText(failure.source || "", 80),
    round: Number.isInteger(failure.round) ? failure.round : 0,
    reason: redactGoalText(failure.reason || "", 800),
    verdict: redactGoalText(failure.verdict || "", 40),
    summary: redactGoalText(failure.summary || "", 1200),
    evidence: goalReportEvidenceList(failure.evidence),
    queueId: typeof failure.queueId === "string" ? failure.queueId : "",
    jobId: typeof failure.jobId === "string" ? failure.jobId : "",
    logPath: redactGoalText(failure.logPath || "", 500),
    finishedAt: failure.finishedAt ?? null,
  };
}

function goalReportReworkHistory(list, maxItems = 20) {
  return (Array.isArray(list) ? list : [])
    .slice(-maxItems)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      return {
        round: Number.isInteger(item.round) ? item.round : 0,
        source: redactGoalText(item.source || "", 80),
        reason: redactGoalText(item.reason || "", 800),
        verdict: redactGoalText(item.verdict || "", 40),
        summary: redactGoalText(item.summary || "", 1200),
        queueId: typeof item.queueId === "string" ? item.queueId : "",
        jobId: typeof item.jobId === "string" ? item.jobId : "",
        logPath: redactGoalText(item.logPath || "", 500),
        createdAt: item.createdAt ?? null,
        finishedAt: item.finishedAt ?? null,
      };
    })
    .filter(Boolean);
}

function goalReportTask(task) {
  const source = task && typeof task === "object" ? task : {};
  const round = Number.isInteger(source.round) ? source.round : 0;
  const reworkCount = Number.isInteger(source.reworkCount)
    ? source.reworkCount
    : round;
  return {
    taskId: typeof source.taskId === "string" ? source.taskId : "",
    title: redactGoalText(source.title || "", 500),
    description: redactGoalText(source.description || "", 1200),
    role: typeof source.role === "string" ? source.role : "",
    tier: typeof source.tier === "string" ? source.tier : "",
    status:
      typeof source.status === "string" && source.status
        ? source.status
        : "pending",
    dependsOn: Array.isArray(source.dependsOn)
      ? source.dependsOn.map((item) => String(item))
      : [],
    queueId: typeof source.queueId === "string" ? source.queueId : "",
    jobId: typeof source.jobId === "string" ? source.jobId : "",
    phase:
      typeof source.phase === "string" && source.phase
        ? source.phase
        : "implementation",
    round,
    reworkCount,
    maxReworkRounds: goalTaskReworkLimit(source),
    lastVerdict: redactGoalText(source.lastVerdict || "", 40),
    error: redactGoalText(source.error || "", 1200),
    summary: redactGoalText(source.summary || "", 1200),
    blockedReason: redactGoalText(source.blockedReason || "", 1200),
    skipReason: redactGoalText(source.skipReason || "", 1200),
    decision: goalReportDecision(source.decision),
    verification: goalReportStage(source.verification),
    review: goalReportStage(source.review),
    implementation: goalReportImplementation(source.implementation),
    lastFailure: goalReportFailure(source.lastFailure),
    reworkHistory: goalReportReworkHistory(source.reworkHistory),
    verificationHistory: goalReportStageList(source.verificationHistory),
    reviewHistory: goalReportStageList(source.reviewHistory),
    logPath: redactGoalText(source.logPath || "", 500),
    reportPath: redactGoalText(source.reportPath || "", 500),
    evidence: goalReportEvidenceList(source.evidence),
    worktree: goalReportTaskWorktree(source.worktree),
    startedAt: source.startedAt ?? null,
    finishedAt: source.finishedAt ?? null,
  };
}

function goalReportWake(goal) {
  return {
    status: redactGoalText(
      goal?.wakeStatus || "not_attempted",
      80,
    ),
    agent: redactGoalText(goal?.wakeAgent || "", 80),
    error: redactGoalText(goal?.wakeError || "", 1000),
    finishedAt: goal?.wakeFinishedAt ?? null,
  };
}

function goalReportShutdown(goal, platform = process.platform) {
  const enabled = goal?.stopPolicy?.shutdown === true;
  const authorized = Boolean(goal?.shutdownAuthorizedAt);
  const stored =
    goal?.shutdown && typeof goal.shutdown === "object" ? goal.shutdown : null;
  let status = stored?.status || "";
  if (!status) {
    status = !enabled
      ? "not_requested"
      : !authorized
        ? "not_authorized"
        : "not_started";
  }
  return {
    enabled,
    authorized,
    authorizedAt: goal?.shutdownAuthorizedAt || null,
    status: redactGoalText(status, 80),
    requestedAt: stored?.requestedAt ?? null,
    finishedAt: stored?.finishedAt ?? null,
    error: redactGoalText(stored?.error || "", 1000),
    platform: stored?.platform || platform,
    program: redactGoalText(stored?.program || "", 200),
    args: Array.isArray(stored?.args)
      ? stored.args.map((item) => redactGoalText(item, 200)).slice(0, 10)
      : [],
    dryRun: Boolean(stored?.dryRun),
    recoveredFromPending: Boolean(stored?.recoveredFromPending),
  };
}

function goalReportTaskWorktree(worktree) {
  if (!worktree || typeof worktree !== "object") return null;
  return {
    id: typeof worktree.id === "string" ? worktree.id : "",
    path: redactGoalText(worktree.path || "", 500),
    branch: redactGoalText(worktree.branch || "", 300),
    baseCommit: redactGoalText(worktree.baseCommit || "", 120),
    status: redactGoalText(worktree.status || "", 80),
    mergeStatus: redactGoalText(worktree.mergeStatus || "", 80),
    conflict: Boolean(worktree.conflict),
    mergedAt: worktree.mergedAt ?? null,
    mergeCommit: redactGoalText(worktree.mergeCommit || "", 120),
    cleaned: Boolean(worktree.cleaned),
    cleanedAt: worktree.cleanedAt ?? null,
    cleanupFailed:
      Boolean(worktree.cleanedAt) && worktree.cleaned === false,
    preserved: Boolean(worktree.preserved),
    error: redactGoalText(worktree.error || "", 800),
    warnings: goalReportEvidenceList(worktree.warnings),
    createdAt: worktree.createdAt ?? null,
    updatedAt: worktree.updatedAt ?? null,
  };
}

function goalReportWorktree(goal) {
  const stored =
    goal?.worktree && typeof goal.worktree === "object"
      ? goal.worktree
      : null;
  const config = normalizedGoalWorktreeConfig(stored || undefined);
  const enabled = stored ? stored.enabled === true : config.enabled === true;
  const parallelismOverride =
    stored && isValidGoalParallelismValue(stored.parallelismOverride)
      ? stored.parallelismOverride
      : null;
  const requestedParallelism = enabled
    ? goalWorktreeRequestedParallelism(goal)
    : config.parallelism;
  const effectiveParallelism = enabled
    ? requestedParallelism === "auto"
      ? 3
      : requestedParallelism
    : 0;
  const activeTaskIds = enabled
    ? (Array.isArray(goal?.tasks) ? goal.tasks : [])
        .filter(goalTaskHasActiveWorktree)
        .map((task) => task.taskId)
    : [];
  const conflictWaits = (
    Array.isArray(stored?.conflictWaits) ? stored.conflictWaits : []
  ).map((wait) => ({
    taskId: redactGoalText(wait?.taskId || "", 64),
    waitingForTaskId: redactGoalText(wait?.waitingForTaskId || "", 64),
    reason: redactGoalText(wait?.reason || "", 500),
    pathA: redactGoalText(wait?.pathA || "", 300),
    pathB: redactGoalText(wait?.pathB || "", 300),
    recordedAt: wait?.recordedAt ?? null,
  }));
  return {
    enabled,
    parallelism: config.parallelism,
    parallelismOverride,
    requestedParallelism,
    effectiveParallelism,
    activeTaskCount: activeTaskIds.length,
    activeTaskIds,
    conflictWaits,
    baseRef: config.baseRef,
    mergeToMain: config.mergeToMain,
    sharedDirectories: config.sharedDirectories.map((item) =>
      redactGoalText(item, 200),
    ),
    status: redactGoalText(
      stored?.status || (enabled ? "pending" : "disabled"),
      80,
    ),
    integrationBranch: redactGoalText(stored?.integrationBranch || "", 300),
    integrationPath: redactGoalText(stored?.integrationPath || "", 500),
    integrationWorktreeId: redactGoalText(
      stored?.integrationWorktreeId || "",
      120,
    ),
    baseCommit: redactGoalText(stored?.baseCommit || "", 120),
    mergeStatus: redactGoalText(stored?.mergeStatus || "", 80),
    mergedAt: stored?.mergedAt ?? null,
    mergeCommit: redactGoalText(stored?.mergeCommit || "", 120),
    mainMerged: Boolean(stored?.mainMerged),
    mainMergeCommit: redactGoalText(stored?.mainMergeCommit || "", 120),
    mainMergedAt: stored?.mainMergedAt ?? null,
    mainBranchAtStart: redactGoalText(stored?.mainBranchAtStart || "", 200),
    cleaned: Boolean(stored?.cleaned),
    cleanedAt: stored?.cleanedAt ?? null,
    cleanupFailed:
      Boolean(stored?.cleanedAt) && stored?.cleaned === false,
    finalizedAt: stored?.finalizedAt ?? null,
    finalGoalStatus: redactGoalText(stored?.finalGoalStatus || "", 80),
    error: redactGoalText(stored?.error || "", 1000),
    warnings: goalReportEvidenceList(stored?.warnings),
    createdAt: stored?.createdAt ?? null,
    updatedAt: stored?.updatedAt ?? null,
  };
}

function buildGoalReport(goal, options = {}) {
  const source = goal && typeof goal === "object" ? goal : {};
  const rawTasks = Array.isArray(source.tasks) ? source.tasks : [];
  const final =
    options.final !== undefined
      ? Boolean(options.final)
      : GOAL_TERMINAL_STATUSES.has(source.status);
  const status =
    typeof options.status === "string" && options.status
      ? options.status
      : source.status || "";
  const finishedAt =
    options.finishedAt !== undefined
      ? options.finishedAt
      : source.finishedAt ?? null;
  const reportTasks = rawTasks.map(goalReportTask);
  const verification = [];
  const review = [];
  for (let index = 0; index < rawTasks.length; index += 1) {
    const raw = rawTasks[index];
    const task = reportTasks[index];
    const latestVerification =
      task.verification ||
      (task.verificationHistory.length
        ? task.verificationHistory[task.verificationHistory.length - 1]
        : null);
    if (latestVerification) {
      verification.push({
        taskId: task.taskId,
        title: task.title,
        role: task.role,
        tier: task.tier,
        taskStatus: task.status,
        status: latestVerification.status,
        verdict: latestVerification.verdict,
        round: latestVerification.round,
        reason: latestVerification.reason,
        summary: latestVerification.summary,
        error: latestVerification.error,
        logPath: latestVerification.logPath,
        queueId: latestVerification.queueId,
        jobId: latestVerification.jobId,
        finishedAt: latestVerification.finishedAt,
      });
    }
    const latestReview =
      task.review ||
      (task.reviewHistory.length
        ? task.reviewHistory[task.reviewHistory.length - 1]
        : null);
    if (latestReview) {
      review.push({
        taskId: task.taskId,
        title: task.title,
        role: task.role,
        tier: task.tier,
        taskStatus: task.status,
        status: latestReview.status,
        verdict: latestReview.verdict,
        round: latestReview.round,
        isolated: Boolean(latestReview.isolated),
        reason: latestReview.reason,
        summary: latestReview.summary,
        error: latestReview.error,
        logPath: latestReview.logPath,
        queueId: latestReview.queueId,
        jobId: latestReview.jobId,
        finishedAt: latestReview.finishedAt,
      });
    }
  }
  const blocked = reportTasks
    .filter((task) => task.status === "blocked")
    .map((task) => ({
      taskId: task.taskId,
      title: task.title,
      reason: task.blockedReason || "blocked",
    }));
  const needsDecision = reportTasks
    .filter((task) => task.status === "needs_decision")
    .map((task) => ({
      taskId: task.taskId,
      title: task.title,
      reason:
        task.decision?.reason ||
        task.skipReason ||
        task.error ||
        "needs decision",
      decision: task.decision,
    }));
  const unverified = [];
  for (let index = 0; index < rawTasks.length; index += 1) {
    const raw = rawTasks[index];
    const task = reportTasks[index];
    if (task.status !== "done") {
      let reason = task.error || task.summary || task.status;
      if (task.status === "needs_decision") {
        reason = task.decision?.reason || task.skipReason || reason;
      } else if (task.status === "blocked") {
        reason = task.blockedReason || reason;
      } else if (task.status === "skipped") {
        reason = task.skipReason || reason;
      } else if (task.status === "pending" || task.status === "running") {
        reason = `Task is ${task.status} (${task.phase}).`;
      }
      unverified.push({
        taskId: task.taskId,
        title: task.title,
        status: task.status,
        phase: task.phase,
        reason: redactGoalText(reason, 800),
      });
    } else if (
      goalTaskUsesAutoStages(raw) &&
      !(
        task.verification?.verdict === "PASS" &&
        task.review?.verdict === "PASS"
      )
    ) {
      unverified.push({
        taskId: task.taskId,
        title: task.title,
        status: task.status,
        phase: task.phase,
        reason: "Missing passing verifier/reviewer verdict for this tier.",
      });
    }
  }
  const artifacts = reportTasks
    .filter(
      (task) =>
        task.reportPath ||
        task.logPath ||
        (Array.isArray(task.evidence) && task.evidence.length > 0),
    )
    .map((task) => ({
      taskId: task.taskId,
      title: task.title,
      reportPath: task.reportPath,
      logPath: task.logPath,
      evidence: task.evidence,
    }));
  const nextSteps = [];
  for (const task of reportTasks) {
    if (task.status === "needs_decision") {
      nextSteps.push(
        redactGoalText(
          `Resolve needs_decision for task ${task.taskId} (${task.title}): ${
            task.decision?.reason || task.skipReason || "decision required"
          }`,
          500,
        ),
      );
    } else if (task.status === "blocked") {
      nextSteps.push(
        redactGoalText(
          `Unblock task ${task.taskId} (${task.title}): ${
            task.blockedReason || "blocked"
          }`,
          500,
        ),
      );
    } else if (task.status === "failed") {
      nextSteps.push(
        redactGoalText(
          `Inspect failed task ${task.taskId} (${task.title}): ${
            task.error || task.summary || "failed"
          }`,
          500,
        ),
      );
    } else if (task.status === "cancelled") {
      nextSteps.push(
        redactGoalText(
          `Review cancelled task ${task.taskId} (${task.title}): ${
            task.error || task.summary || "cancelled"
          }`,
          500,
        ),
      );
    } else if (task.status === "skipped") {
      nextSteps.push(
        redactGoalText(
          `Review skipped task ${task.taskId} (${task.title}): ${
            task.skipReason || "skipped"
          }`,
          500,
        ),
      );
    } else if (task.status === "pending" || task.status === "running") {
      nextSteps.push(
        redactGoalText(
          `Wait for task ${task.taskId} (${task.title}) to finish (${task.status}/${task.phase})`,
          500,
        ),
      );
    } else if (task.status === "done") {
      const missing = unverified.find((item) => item.taskId === task.taskId);
      if (missing) {
        nextSteps.push(
          redactGoalText(
            `Verify/review task ${task.taskId} (${task.title}): ${missing.reason}`,
            500,
          ),
        );
      }
    }
    if (task.worktree?.cleanupFailed) {
      nextSteps.push(
        redactGoalText(
          `Task ${task.taskId} worktree cleanup failed: ${
            task.worktree.error || "inspect retained worktree/branch"
          } (branch ${task.worktree.branch || "-"} at ${
            task.worktree.path || "-"
          })`,
          500,
        ),
      );
    }
  }
  const worktree = goalReportWorktree(source);
  for (const wait of worktree.conflictWaits || []) {
    nextSteps.push(
      redactGoalText(
        `Wait for allowedPaths conflict: task ${wait.taskId} waiting for ${wait.waitingForTaskId}: ${wait.reason}`,
        500,
      ),
    );
  }
  if (worktree.mergeStatus === "needs_decision") {
    nextSteps.push(
      redactGoalText(
        `Resolve Goal worktree merge/cleanup: ${
          worktree.error || "integration branch requires manual decision"
        } (integration branch ${worktree.integrationBranch || "-"} at ${
          worktree.integrationPath || "-"
        })`,
        500,
      ),
    );
  } else if (worktree.mergeStatus === "awaiting_merge") {
    nextSteps.push(
      redactGoalText(
        `Manually merge integration branch ${
          worktree.integrationBranch || "aiswitch/<goalId>"
        } into ${worktree.baseRef} when ready (worktree retained at ${
          worktree.integrationPath || "-"
        })`,
        500,
      ),
    );
  }
  if (worktree.cleanupFailed) {
    nextSteps.push(
      redactGoalText(
        `Worktree cleanup failed: ${
          worktree.error || "inspect retained worktree/branch"
        } (main merge status preserved: ${
          worktree.mergeStatus || "-"
        }; integration branch ${worktree.integrationBranch || "-"} at ${
          worktree.integrationPath || "-"
        })`,
        500,
      ),
    );
  }
  return {
    reportVersion: GOAL_REPORT_VERSION,
    final,
    goalId: typeof source.goalId === "string" ? source.goalId : "",
    title: redactGoalText(source.title || "", 500),
    objective: redactGoalText(source.objective || "", 4000),
    status,
    startedAt: source.startedAt ?? null,
    finishedAt,
    deadline: source.deadline ?? null,
    deadlineMode: goalDeadlineMode(source),
    stopPolicy: goalReportStopPolicy(source),
    decisionPolicy: goalReportDecisionPolicy(source),
    taskCounts: goalTaskCounts(rawTasks),
    tasks: reportTasks,
    verification,
    review,
    blocked,
    needsDecision,
    nextSteps,
    artifacts,
    unverified,
    worktree,
    wake: goalReportWake(source),
    shutdown: goalReportShutdown(source),
  };
}

function goalReport(goal, options = {}) {
  return buildGoalReport(goal, options);
}

function sanitizeGoalOutputText(value, maxChars = 4000) {
  const redacted = redactGoalSensitive(value);
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, Math.max(0, maxChars - 1))}…`;
}

function sanitizeGoalOutputValue(value, depth = 0) {
  if (depth > 20) return null;
  if (typeof value === "string") return sanitizeGoalOutputText(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeGoalOutputValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = sanitizeGoalOutputValue(item, depth + 1);
    }
    return output;
  }
  return value;
}

function sanitizeGoalForOutput(goal) {
  const safe = sanitizeGoalOutputValue(goal);
  return safe && typeof safe === "object" && !Array.isArray(safe) ? safe : {};
}

function formatGoalReportMarkdown(report) {
  const r = report || {};
  const lines = [];
  const add = (line = "") => lines.push(line);
  add(`# Goal 报告：${r.goalId || ""}`);
  add();
  add("## 目标概览");
  add(`- 标题：${r.title || ""}`);
  add(`- 状态：${r.status || ""}${r.final ? "（终态）" : "（进行中）"}`);
  add(`- 报告版本：${r.reportVersion ?? 1}`);
  add(`- 目标：${r.objective || ""}`);
  add(`- 开始时间：${r.startedAt || "-"}`);
  add(`- 结束时间：${r.finishedAt || "-"}`);
  add(`- 截止时间：${r.deadline || "无（完成即结束）"}（${r.deadlineMode || "all-terminal"}）`);
  add(`- 停止策略：${JSON.stringify(r.stopPolicy || {})}`);
  add(`- 决策策略：${JSON.stringify(r.decisionPolicy || {})}`);
  add();
  add("## 任务与计数");
  add(
    `计数：${Object.entries(r.taskCounts || {})
      .map(([key, value]) => `${key}=${value}`)
      .join(", ")}`,
  );
  for (const task of r.tasks || []) {
    const bits = [
      `[${task.status}] ${task.taskId} (${task.role}/${task.tier}) ${task.title}`,
      `phase=${task.phase}`,
      `round=${task.round}/${task.maxReworkRounds}`,
    ];
    if (task.lastVerdict) bits.push(`verdict=${task.lastVerdict}`);
    if (task.decision?.reason) bits.push(`decision=${task.decision.reason}`);
    if (task.blockedReason) bits.push(`blocked=${task.blockedReason}`);
    if (task.skipReason) bits.push(`skip=${task.skipReason}`);
    if (task.error) bits.push(`error=${task.error}`);
    add(`- ${bits.join(" | ")}`);
  }
  add();
  add("## 验证与审查");
  if ((r.verification || []).length === 0) add("- 验证：无");
  for (const item of r.verification || []) {
    add(
      `- 验证 ${item.taskId}：${item.status || "-"} / verdict=${item.verdict || "-"} / round=${item.round}${item.reason ? ` / ${item.reason}` : ""}`,
    );
  }
  if ((r.review || []).length === 0) add("- 审查：无");
  for (const item of r.review || []) {
    add(
      `- 审查 ${item.taskId}：${item.status || "-"} / verdict=${item.verdict || "-"} / round=${item.round} / isolated=${Boolean(item.isolated)}${item.reason ? ` / ${item.reason}` : ""}`,
    );
  }
  add();
  add("## 阻塞");
  if ((r.blocked || []).length === 0) add("- 无");
  for (const item of r.blocked || []) {
    add(`- ${item.taskId}（${item.title}）：${item.reason}`);
  }
  add();
  add("## 待确认");
  if ((r.needsDecision || []).length === 0) add("- 无");
  for (const item of r.needsDecision || []) {
    add(`- ${item.taskId}（${item.title}）：${item.reason}`);
  }
  add();
  add("## 次日建议");
  if ((r.nextSteps || []).length === 0) add("- 无待办");
  for (const step of r.nextSteps || []) add(`- ${step}`);
  add();
  add("## 产物/日志");
  if ((r.artifacts || []).length === 0) add("- 无");
  for (const item of r.artifacts || []) {
    add(
      `- ${item.taskId}：report=${item.reportPath || "-"} / log=${item.logPath || "-"}${item.evidence?.length ? ` / evidence=${item.evidence.join(", ")}` : ""}`,
    );
  }
  add();
  add("## 未验证项");
  if ((r.unverified || []).length === 0) add("- 无");
  for (const item of r.unverified || []) {
    add(`- ${item.taskId}（${item.title}）[${item.status}/${item.phase}]：${item.reason}`);
  }
  add();
  add("## Worktree/合并");
  if (!r.worktree?.enabled) {
    add("- 未启用（shared 模式）");
  } else {
    add(
      `- 状态：${r.worktree.status || "-"}；并行度：配置=${r.worktree.parallelism}；覆盖=${r.worktree.parallelismOverride ?? "-"}；请求=${r.worktree.requestedParallelism}；有效=${r.worktree.effectiveParallelism}；活跃=${r.worktree.activeTaskCount}`,
    );
    if ((r.worktree.conflictWaits || []).length > 0) {
      add(
        `- 冲突等待：${r.worktree.conflictWaits
          .map((wait) => `${wait.taskId}->${wait.waitingForTaskId} (${wait.reason})`)
          .join("; ")}`,
      );
    }
    add(
      `- 基础分支：${r.worktree.baseRef || "-"}；集成分支：${r.worktree.integrationBranch || "-"}；集成工作树：${r.worktree.integrationPath || "-"}`,
    );
    add(
      `- 合并状态：${r.worktree.mergeStatus || "-"}；mainMerged=${Boolean(r.worktree.mainMerged)}；mergeCommit=${r.worktree.mergeCommit || "-"}；mergedAt=${r.worktree.mergedAt || "-"}`,
    );
    if (r.worktree.error) add(`- 错误：${r.worktree.error}`);
    for (const task of r.tasks || []) {
      if (!task.worktree) continue;
      add(
        `- 任务 ${task.taskId} worktree：${task.worktree.status || "-"} / branch=${task.worktree.branch || "-"} / mergeStatus=${task.worktree.mergeStatus || "-"} / cleaned=${Boolean(task.worktree.cleaned)} / mergeCommit=${task.worktree.mergeCommit || "-"}`,
      );
    }
  }
  add();
  add("## 唤醒/关机状态");
  add(
    `- 唤醒：status=${r.wake?.status || "-"} agent=${r.wake?.agent || "-"} finishedAt=${r.wake?.finishedAt || "-"}${r.wake?.error ? ` error=${r.wake.error}` : ""}`,
  );
  add(
    `- 关机：enabled=${Boolean(r.shutdown?.enabled)} authorized=${Boolean(r.shutdown?.authorized)} status=${r.shutdown?.status || "-"} requestedAt=${r.shutdown?.requestedAt || "-"} finishedAt=${r.shutdown?.finishedAt || "-"}${r.shutdown?.error ? ` error=${r.shutdown.error}` : ""}`,
  );
  if (r.shutdown?.program || (r.shutdown?.args || []).length) {
    add(
      `- 关机计划：platform=${r.shutdown?.platform || "-"} program=${r.shutdown?.program || "-"} args=${(r.shutdown?.args || []).join(" ")} dryRun=${Boolean(r.shutdown?.dryRun)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderGoalReportText(report) {
  const r = report || {};
  const lines = [];
  const add = (line = "") => lines.push(line);
  add(`Goal 报告：${r.goalId || ""}`);
  add("== 目标概览 ==");
  add(`标题：${r.title || ""}`);
  add(`状态：${r.status || ""}${r.final ? "（终态）" : "（进行中）"}`);
  add(`目标：${r.objective || ""}`);
  add(`开始时间：${r.startedAt || "-"}`);
  add(`结束时间：${r.finishedAt || "-"}`);
  add(`截止时间：${r.deadline || "无（完成即结束）"}（${r.deadlineMode || "all-terminal"}）`);
  add(`停止策略：${JSON.stringify(r.stopPolicy || {})}`);
  add(`决策策略：${JSON.stringify(r.decisionPolicy || {})}`);
  add("== 任务与计数 ==");
  add(
    `计数：${Object.entries(r.taskCounts || {})
      .map(([key, value]) => `${key}=${value}`)
      .join(", ")}`,
  );
  for (const task of r.tasks || []) {
    add(
      `- [${task.status}] ${task.taskId} (${task.role}/${task.tier}) ${task.title} | phase=${task.phase} | round=${task.round}/${task.maxReworkRounds}${task.lastVerdict ? ` | verdict=${task.lastVerdict}` : ""}${task.decision?.reason ? ` | decision=${task.decision.reason}` : ""}${task.blockedReason ? ` | blocked=${task.blockedReason}` : ""}${task.skipReason ? ` | skip=${task.skipReason}` : ""}${task.error ? ` | error=${task.error}` : ""}`,
    );
  }
  add("== 验证与审查 ==");
  if ((r.verification || []).length === 0) add("验证：无");
  for (const item of r.verification || []) {
    add(
      `- 验证 ${item.taskId}：${item.status || "-"} / verdict=${item.verdict || "-"} / round=${item.round}${item.reason ? ` / ${item.reason}` : ""}`,
    );
  }
  if ((r.review || []).length === 0) add("审查：无");
  for (const item of r.review || []) {
    add(
      `- 审查 ${item.taskId}：${item.status || "-"} / verdict=${item.verdict || "-"} / round=${item.round} / isolated=${Boolean(item.isolated)}${item.reason ? ` / ${item.reason}` : ""}`,
    );
  }
  add("== 阻塞 ==");
  if ((r.blocked || []).length === 0) add("无");
  for (const item of r.blocked || []) add(`- ${item.taskId}（${item.title}）：${item.reason}`);
  add("== 待确认 ==");
  if ((r.needsDecision || []).length === 0) add("无");
  for (const item of r.needsDecision || []) add(`- ${item.taskId}（${item.title}）：${item.reason}`);
  add("== 次日建议 ==");
  if ((r.nextSteps || []).length === 0) add("无待办");
  for (const step of r.nextSteps || []) add(`- ${step}`);
  add("== 产物/日志 ==");
  if ((r.artifacts || []).length === 0) add("无");
  for (const item of r.artifacts || []) {
    add(
      `- ${item.taskId}：report=${item.reportPath || "-"} / log=${item.logPath || "-"}${item.evidence?.length ? ` / evidence=${item.evidence.join(", ")}` : ""}`,
    );
  }
  add("== 未验证项 ==");
  if ((r.unverified || []).length === 0) add("无");
  for (const item of r.unverified || []) {
    add(`- ${item.taskId}（${item.title}）[${item.status}/${item.phase}]：${item.reason}`);
  }
  add("== Worktree/合并 ==");
  if (!r.worktree?.enabled) {
    add("未启用（shared 模式）");
  } else {
    add(
      `状态：${r.worktree.status || "-"}；并行度：配置=${r.worktree.parallelism}；覆盖=${r.worktree.parallelismOverride ?? "-"}；请求=${r.worktree.requestedParallelism}；有效=${r.worktree.effectiveParallelism}；活跃=${r.worktree.activeTaskCount}`,
    );
    if ((r.worktree.conflictWaits || []).length > 0) {
      add(
        `冲突等待：${r.worktree.conflictWaits
          .map((wait) => `${wait.taskId}->${wait.waitingForTaskId} (${wait.reason})`)
          .join("; ")}`,
      );
    }
    add(
      `基础分支：${r.worktree.baseRef || "-"}；集成分支：${r.worktree.integrationBranch || "-"}；集成工作树：${r.worktree.integrationPath || "-"}`,
    );
    add(
      `合并状态：${r.worktree.mergeStatus || "-"}；mainMerged=${Boolean(r.worktree.mainMerged)}；mergeCommit=${r.worktree.mergeCommit || "-"}；mergedAt=${r.worktree.mergedAt || "-"}`,
    );
    if (r.worktree.error) add(`错误：${r.worktree.error}`);
    for (const task of r.tasks || []) {
      if (!task.worktree) continue;
      add(
        `任务 ${task.taskId} worktree：${task.worktree.status || "-"} / branch=${task.worktree.branch || "-"} / mergeStatus=${task.worktree.mergeStatus || "-"} / cleaned=${Boolean(task.worktree.cleaned)} / mergeCommit=${task.worktree.mergeCommit || "-"}`,
      );
    }
  }
  add("== 唤醒/关机状态 ==");
  add(
    `唤醒：status=${r.wake?.status || "-"} agent=${r.wake?.agent || "-"} finishedAt=${r.wake?.finishedAt || "-"}${r.wake?.error ? ` error=${r.wake.error}` : ""}`,
  );
  add(
    `关机：enabled=${Boolean(r.shutdown?.enabled)} authorized=${Boolean(r.shutdown?.authorized)} status=${r.shutdown?.status || "-"} requestedAt=${r.shutdown?.requestedAt || "-"} finishedAt=${r.shutdown?.finishedAt || "-"}${r.shutdown?.error ? ` error=${r.shutdown.error}` : ""}`,
  );
  if (r.shutdown?.program || (r.shutdown?.args || []).length) {
    add(
      `关机计划：platform=${r.shutdown?.platform || "-"} program=${r.shutdown?.program || "-"} args=${(r.shutdown?.args || []).join(" ")} dryRun=${Boolean(r.shutdown?.dryRun)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function goalShutdownInvocationProgramIsAbsolute(platform, program) {
  if (typeof program !== "string" || !program.trim()) return false;
  return platform === "win32"
    ? path.win32.isAbsolute(program)
    : path.posix.isAbsolute(program);
}

function isGoalShutdownInvocationSafe(invocation, platform) {
  if (!invocation || invocation.supported !== true) return false;
  if (!Array.isArray(invocation.args)) return false;
  return goalShutdownInvocationProgramIsAbsolute(platform, invocation.program);
}

function buildGoalShutdownInvocation(platform = process.platform, options = {}) {
  const env = options.env || process.env;
  const exists =
    typeof options.existsSync === "function"
      ? options.existsSync
      : (candidate) => fs.existsSync(candidate);
  const unsupported = (reason) => ({
    supported: false,
    platform,
    program: "",
    args: [],
    timeoutMs: 0,
    reason,
  });
  if (platform === "win32") {
    const rawRoot = env.SystemRoot || env.windir || "C:\\Windows";
    const root =
      typeof rawRoot === "string" && rawRoot.trim()
        ? rawRoot.trim()
        : "C:\\Windows";
    if (!path.win32.isAbsolute(root)) {
      return unsupported("Invalid Windows system root for shutdown.exe.");
    }
    const program = path.win32.join(root, "System32", "shutdown.exe");
    if (!path.win32.isAbsolute(program) || !exists(program)) {
      return unsupported("System shutdown.exe was not found under System32.");
    }
    return {
      supported: true,
      platform,
      program,
      args: ["/s", "/t", "60"],
      timeoutMs: GOAL_SHUTDOWN_TIMEOUT_MS,
    };
  }
  if (platform === "linux") {
    for (const candidate of ["/usr/bin/systemctl", "/bin/systemctl"]) {
      if (path.posix.isAbsolute(candidate) && exists(candidate)) {
        return {
          supported: true,
          platform,
          program: candidate,
          args: ["poweroff", "--no-wall"],
          timeoutMs: GOAL_SHUTDOWN_TIMEOUT_MS,
        };
      }
    }
    return unsupported("systemctl was not found at /usr/bin or /bin.");
  }
  return unsupported(`Shutdown is not supported on platform ${platform}.`);
}

function isGoalShutdownDryRun(env = process.env) {
  const raw = String(env?.AISWITCH_COLLAB_SHUTDOWN_DRY_RUN || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function goalShutdownAttempted(goal) {
  const shutdown = goal?.shutdown;
  if (!shutdown || typeof shutdown !== "object") return false;
  if (shutdown.requestedAt || shutdown.finishedAt) return true;
  return [
    "pending",
    "requested",
    "dry_run",
    "failed",
    "unsupported",
    "not_authorized",
    "skipped",
  ].includes(shutdown.status);
}

function shouldRunGoalShutdown(goal, env = process.env) {
  if (!goal || !GOAL_TERMINAL_STATUSES.has(goal.status)) {
    return { ok: false, reason: "not_terminal" };
  }
  if (goal.stopPolicy?.shutdown !== true) {
    return { ok: false, reason: "not_requested" };
  }
  if (!goal.shutdownAuthorizedAt) {
    return { ok: false, reason: "not_authorized" };
  }
  if (goal.shutdown?.status === "pending") {
    return { ok: false, reason: "pending_recovery" };
  }
  if (goalShutdownAttempted(goal)) {
    return { ok: false, reason: "already_attempted" };
  }
  return { ok: true, reason: "allowed" };
}

function recoverPendingGoalShutdown(goal, now = new Date().toISOString()) {
  if (!goal || goal.shutdown?.status !== "pending") return false;
  goal.shutdown = {
    ...goal.shutdown,
    status: "failed",
    finishedAt: now,
    error: redactGoalText(
      "Shutdown attempt was interrupted before completion; not retried.",
      1000,
    ),
    recoveredFromPending: true,
  };
  goal.updatedAt = now;
  if (goal.finalReport) {
    goal.finalReport = buildGoalReport(goal, { final: true });
  }
  return true;
}

function goalShutdownRunnerSucceeded(result) {
  if (!result || typeof result !== "object") return false;
  if (result.ok === true) return true;
  if (result.ok === false) return false;
  if (result.error) return false;
  return result.status === 0;
}

function runGoalShutdownHook(goal, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const now = options.now || new Date().toISOString();
  const invocation = buildGoalShutdownInvocation(platform, {
    env: options.systemEnv || env,
    existsSync: options.existsSync,
  });
  const dryRun =
    options.dryRun !== undefined
      ? Boolean(options.dryRun)
      : isGoalShutdownDryRun(env);
  const base = {
    enabled: true,
    authorized: true,
    authorizedAt: goal?.shutdownAuthorizedAt || null,
    requestedAt: now,
    finishedAt: null,
    error: "",
    platform: invocation.platform,
    program: invocation.program,
    args: [...invocation.args],
    dryRun,
  };
  if (!invocation.supported) {
    goal.shutdown = {
      ...base,
      status: "unsupported",
      finishedAt: now,
      error: redactGoalText(
        invocation.reason || `Shutdown is not supported on platform ${platform}.`,
        1000,
      ),
    };
    return goal.shutdown;
  }
  if (!isGoalShutdownInvocationSafe(invocation, platform)) {
    goal.shutdown = {
      ...base,
      status: "failed",
      finishedAt: now,
      error:
        "Refusing to run shutdown command with a non-absolute program path.",
    };
    return goal.shutdown;
  }
  if (dryRun) {
    goal.shutdown = {
      ...base,
      status: "dry_run",
      finishedAt: now,
      error: "",
    };
    return goal.shutdown;
  }
  let result;
  try {
    if (typeof options.runner === "function") {
      result = options.runner(invocation, {
        platform,
        env,
        timeoutMs: invocation.timeoutMs,
      });
    } else {
      result = spawnSync(invocation.program, invocation.args, {
        shell: false,
        windowsHide: true,
        timeout: invocation.timeoutMs,
        encoding: "utf8",
      });
    }
  } catch (error) {
    goal.shutdown = {
      ...base,
      status: "failed",
      finishedAt: now,
      error: redactGoalText(error?.message || String(error), 1000),
    };
    return goal.shutdown;
  }
  if (goalShutdownRunnerSucceeded(result)) {
    goal.shutdown = {
      ...base,
      status: "requested",
      finishedAt: now,
      error: "",
    };
    return goal.shutdown;
  }
  let errorMessage = "";
  if (result?.error) {
    const code = result.error.code || "";
    const message = result.error.message || String(result.error);
    errorMessage =
      code === "ETIMEDOUT" || /timed out/i.test(String(message))
        ? `Shutdown command timed out after ${invocation.timeoutMs}ms`
        : message;
  } else if (typeof result?.error === "string") {
    errorMessage = result.error;
  } else if (result?.stderr) {
    errorMessage = String(result.stderr).trim();
  } else if (result?.stdout) {
    errorMessage = String(result.stdout).trim();
  } else if (typeof result?.status === "number") {
    errorMessage = `Shutdown command exited with code ${result.status}`;
  } else if (result?.message) {
    errorMessage = String(result.message);
  }
  if (!errorMessage) errorMessage = "Shutdown command failed.";
  goal.shutdown = {
    ...base,
    status: "failed",
    finishedAt: now,
    error: redactGoalText(errorMessage, 1000),
  };
  return goal.shutdown;
}

function maybeRunGoalShutdown(project, state, goal, options = {}) {
  if (!goal || typeof goal !== "object") return false;
  const now = options.now || new Date().toISOString();
  if (goal.shutdown?.status === "pending") {
    if (recoverPendingGoalShutdown(goal, now)) {
      writeGoalState(project, state);
    }
    return false;
  }
  const env = options.env || process.env;
  const decision = shouldRunGoalShutdown(goal, env);
  if (!decision.ok) {
    if (!goal.shutdown || (!goal.shutdown.status && !goal.shutdown.requestedAt)) {
      const enabled = goal.stopPolicy?.shutdown === true;
      const authorized = Boolean(goal.shutdownAuthorizedAt);
      goal.shutdown = {
        enabled,
        authorized,
        authorizedAt: goal.shutdownAuthorizedAt || null,
        status: !enabled
          ? "not_requested"
          : !authorized
            ? "not_authorized"
            : "not_started",
        requestedAt: null,
        finishedAt: null,
        error: "",
        platform: options.platform || process.platform,
        program: "",
        args: [],
        dryRun: false,
      };
      goal.updatedAt = now;
      if (goal.finalReport) {
        goal.finalReport = buildGoalReport(goal, { final: true });
      }
      writeGoalState(project, state);
    }
    return false;
  }
  const platform = options.platform || process.platform;
  const invocation = buildGoalShutdownInvocation(platform, {
    env: options.systemEnv || env,
    existsSync: options.existsSync,
  });
  const dryRun =
    options.dryRun !== undefined
      ? Boolean(options.dryRun)
      : isGoalShutdownDryRun(env);
  goal.shutdown = {
    enabled: true,
    authorized: true,
    authorizedAt: goal.shutdownAuthorizedAt || null,
    status: "pending",
    requestedAt: now,
    finishedAt: null,
    error: "",
    platform: invocation.platform,
    program: invocation.program,
    args: [...invocation.args],
    dryRun,
  };
  goal.updatedAt = now;
  if (goal.finalReport) {
    goal.finalReport = buildGoalReport(goal, { final: true });
  }
  // Persist the pending attempt marker before invoking the fixed command so a
  // crash can never cause a second shutdown attempt on resume.
  writeGoalState(project, state);
  runGoalShutdownHook(goal, {
    ...options,
    platform,
    env,
    now,
    dryRun,
  });
  goal.updatedAt = new Date().toISOString();
  if (goal.finalReport) {
    goal.finalReport = buildGoalReport(goal, { final: true });
  }
  writeGoalState(project, state);
  return (
    goal.shutdown?.status === "requested" ||
    goal.shutdown?.status === "dry_run"
  );
}

function runGitCommand(cwd, args, options = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: options.timeoutMs || 60000,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) {
    return {
      ok: false,
      status: null,
      stdout: "",
      stderr: "",
      error: result.error.message || String(result.error),
      code: result.error.code || "",
    };
  }
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  return {
    ok: result.status === 0,
    status: result.status,
    stdout,
    stderr,
    error:
      result.status === 0
        ? ""
        : stderr.trim() ||
          stdout.trim() ||
          `git exited with code ${result.status ?? "null"}`,
    code: "",
  };
}

function runGitWithIdentity(cwd, args, options = {}) {
  return runGitCommand(
    cwd,
    [
      "-c",
      "user.name=AIswitch Goal",
      "-c",
      "user.email=aiswitch-goal@local",
      ...args,
    ],
    options,
  );
}

function gitResultErrorText(result, maxChars = 800) {
  return redactGoalText(
    result?.error || result?.stderr || result?.stdout || "git command failed",
    maxChars,
  );
}

function normalizeComparePath(value) {
  const resolved = path.resolve(String(value || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathsEqualForCompare(left, right) {
  return normalizeComparePath(left) === normalizeComparePath(right);
}

function isPathInsideDirectory(parent, child) {
  const parentNorm = normalizeComparePath(parent);
  const childNorm = normalizeComparePath(child);
  const relative = path.relative(parentNorm, childNorm);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function goalManagedWorktreeRoot(project, goalId) {
  return path.join(root, "worktrees", projectKey(project), goalId);
}

function goalIntegrationWorktreePath(project, goalId) {
  return path.join(goalManagedWorktreeRoot(project, goalId), "integration");
}

function goalTaskWorktreePath(project, goalId, taskId) {
  return path.join(goalManagedWorktreeRoot(project, goalId), "tasks", taskId);
}

function goalIntegrationBranch(goalId) {
  return `aiswitch/${goalId}/integration`;
}

function goalTaskBranch(goalId, taskId) {
  return `aiswitch/${goalId}/task-${taskId}`;
}

function validateGoalWorktreeJobScope(project, params) {
  const hasScope = Boolean(
    (typeof params?.worktreeId === "string" && params.worktreeId.trim()) ||
      (typeof params?.worktreePath === "string" && params.worktreePath.trim()) ||
      (typeof params?.branch === "string" && params.branch.trim()),
  );
  if (!hasScope) {
    return { ok: true, worktreeScoped: false, worktreeId: "", worktreePath: "", branch: "" };
  }
  const goalId = typeof params.goalId === "string" ? params.goalId.trim() : "";
  const taskId =
    typeof params.goalTaskId === "string" ? params.goalTaskId.trim() : "";
  const worktreeId =
    typeof params.worktreeId === "string" ? params.worktreeId.trim() : "";
  const branch = typeof params.branch === "string" ? params.branch.trim() : "";
  const rawPath =
    typeof params.worktreePath === "string" ? params.worktreePath.trim() : "";
  if (!goalId || !taskId || !worktreeId || !rawPath || !branch) {
    return {
      ok: false,
      error: "worktree job is missing goalId/goalTaskId/worktreeId/worktreePath/branch.",
    };
  }
  if (worktreeId !== taskId) {
    return {
      ok: false,
      error: `worktreeId '${worktreeId}' does not match goalTaskId '${taskId}'.`,
    };
  }
  const expectedPath = path.resolve(goalTaskWorktreePath(project, goalId, taskId));
  const actualPath = path.resolve(rawPath);
  if (!pathsEqualForCompare(expectedPath, actualPath)) {
    return {
      ok: false,
      error: `worktreePath does not match the managed task worktree for ${goalId}/${taskId}.`,
    };
  }
  const expectedBranch = goalTaskBranch(goalId, taskId);
  if (branch !== expectedBranch) {
    return {
      ok: false,
      error: `worktree branch does not match expected branch ${expectedBranch}.`,
    };
  }
  if (!isManagedGoalWorktreePath(project, actualPath)) {
    return { ok: false, error: "worktree path is outside the managed worktree root." };
  }
  let stat;
  try {
    stat = fs.lstatSync(actualPath);
  } catch {
    return { ok: false, error: `worktree path is missing: ${actualPath}` };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return { ok: false, error: "worktree path is not a real managed directory." };
  }
  const managedRoot = path.join(root, "worktrees", projectKey(project));
  let managedReal = "";
  try {
    managedReal = fs.realpathSync(managedRoot);
  } catch {
    managedReal = path.resolve(managedRoot);
  }
  let actualReal = "";
  try {
    actualReal = fs.realpathSync(actualPath);
  } catch {
    return { ok: false, error: "worktree realpath is unavailable." };
  }
  if (!isPathInsideDirectory(managedReal, actualReal)) {
    return { ok: false, error: "worktree realpath escapes the managed root." };
  }
  return {
    ok: true,
    worktreeScoped: true,
    goalId,
    taskId,
    worktreeId,
    worktreePath: actualPath,
    branch,
  };
}

function isManagedGoalWorktreePath(project, worktreePath) {
  if (!worktreePath || typeof worktreePath !== "string") return false;
  const managedRoot = path.join(root, "worktrees", projectKey(project));
  return isPathInsideDirectory(managedRoot, worktreePath);
}

function goalWorktreeEnabled(goal) {
  return Boolean(goal && goal.worktree && goal.worktree.enabled === true);
}

function isValidGoalParallelismValue(value) {
  return (
    value === "auto" ||
    (Number.isInteger(value) && value >= 1 && value <= 3)
  );
}

function goalWorktreeRequestedParallelism(goal) {
  const wt = goal?.worktree;
  if (!wt) return "auto";
  if (isValidGoalParallelismValue(wt.parallelismOverride)) {
    return wt.parallelismOverride;
  }
  if (isValidGoalParallelismValue(wt.parallelism)) return wt.parallelism;
  if (isValidGoalParallelismValue(wt.requestedParallelism)) {
    return wt.requestedParallelism;
  }
  return "auto";
}

function goalWorktreeEffectiveParallelism(goal) {
  if (!goalWorktreeEnabled(goal)) return 0;
  const requested = goalWorktreeRequestedParallelism(goal);
  return requested === "auto" ? 3 : requested;
}

function goalTaskHasActiveWorktree(task) {
  return Boolean(
    task &&
      !GOAL_TASK_TERMINAL_STATUSES.has(task.status) &&
      task.worktree &&
      typeof task.worktree === "object" &&
      task.worktree.status === "active",
  );
}

function syncGoalWorktreeActiveFields(goal, now = new Date().toISOString()) {
  if (!goal || !goal.worktree || typeof goal.worktree !== "object") return false;
  const activeIds = (Array.isArray(goal.tasks) ? goal.tasks : [])
    .filter(goalTaskHasActiveWorktree)
    .map((task) => task.taskId);
  let changed = false;
  if (goal.worktree.activeTaskCount !== activeIds.length) {
    goal.worktree.activeTaskCount = activeIds.length;
    changed = true;
  }
  const previousIds = Array.isArray(goal.worktree.activeTaskIds)
    ? goal.worktree.activeTaskIds
    : [];
  if (
    previousIds.length !== activeIds.length ||
    previousIds.some((id, index) => id !== activeIds[index])
  ) {
    goal.worktree.activeTaskIds = activeIds;
    changed = true;
  }
  if (changed) goal.worktree.updatedAt = now;
  return changed;
}

function updateGoalWorktreeParallelismFields(goal, now = new Date().toISOString()) {
  if (!goal || !goal.worktree || typeof goal.worktree !== "object") return false;
  const wt = goal.worktree;
  let changed = false;
  if (!Object.prototype.hasOwnProperty.call(wt, "parallelismOverride")) {
    wt.parallelismOverride = null;
    changed = true;
  } else if (
    wt.parallelismOverride !== null &&
    !isValidGoalParallelismValue(wt.parallelismOverride)
  ) {
    wt.parallelismOverride = null;
    changed = true;
  }
  const requested = goalWorktreeRequestedParallelism(goal);
  if (wt.requestedParallelism !== requested) {
    wt.requestedParallelism = requested;
    changed = true;
  }
  const effective = goalWorktreeEffectiveParallelism(goal);
  if (wt.effectiveParallelism !== effective) {
    wt.effectiveParallelism = effective;
    changed = true;
  }
  if (!Array.isArray(wt.conflictWaits)) {
    wt.conflictWaits = [];
    changed = true;
  }
  if (changed) wt.updatedAt = now;
  return changed;
}

function normalizeGoalAllowedPathPattern(value) {
  let pattern = String(value || "").trim().replace(/\\/g, "/");
  while (pattern.startsWith("./")) pattern = pattern.slice(2);
  pattern = pattern.replace(/\/{2,}/g, "/");
  return pattern.toLowerCase();
}

function goalAllowedPathStaticPrefix(value) {
  const pattern = normalizeGoalAllowedPathPattern(value);
  if (!pattern) return "";
  const segments = pattern.split("/").filter((segment) => segment.length > 0);
  const prefix = [];
  for (const segment of segments) {
    if (/[*?[\]{}]/.test(segment)) break;
    prefix.push(segment);
  }
  return prefix.join("/");
}

function goalAllowedPathPrefixesOverlap(prefixA, prefixB) {
  if (!prefixA || !prefixB) return true;
  if (prefixA === prefixB) return true;
  const segmentsA = prefixA.split("/");
  const segmentsB = prefixB.split("/");
  const length = Math.min(segmentsA.length, segmentsB.length);
  for (let index = 0; index < length; index += 1) {
    if (segmentsA[index] !== segmentsB[index]) return false;
  }
  return true;
}

function goalAllowedPathsConflictDetail(pathsA, pathsB) {
  const listA = Array.isArray(pathsA) ? pathsA : [];
  const listB = Array.isArray(pathsB) ? pathsB : [];
  if (listA.length === 0 || listB.length === 0) {
    return {
      conflict: true,
      pathA: "",
      pathB: "",
      reason: "empty allowedPaths is treated as a conflict",
    };
  }
  for (const rawA of listA) {
    const normalizedA = normalizeGoalAllowedPathPattern(rawA);
    const prefixA = goalAllowedPathStaticPrefix(rawA);
    for (const rawB of listB) {
      const normalizedB = normalizeGoalAllowedPathPattern(rawB);
      const prefixB = goalAllowedPathStaticPrefix(rawB);
      if (goalAllowedPathPrefixesOverlap(prefixA, prefixB)) {
        return {
          conflict: true,
          pathA: normalizedA,
          pathB: normalizedB,
          reason: `allowedPaths overlap: ${normalizedA} vs ${normalizedB}`,
        };
      }
    }
  }
  return { conflict: false, pathA: "", pathB: "", reason: "" };
}

function goalAllowedPathsConflict(pathsA, pathsB) {
  return goalAllowedPathsConflictDetail(pathsA, pathsB).conflict;
}

function expandGoalGlobBraces(pattern) {
  const start = pattern.indexOf("{");
  if (start < 0) return [pattern];
  const end = pattern.indexOf("}", start + 1);
  if (end < 0) return [pattern];
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  const parts = pattern.slice(start + 1, end).split(",");
  const results = [];
  for (const part of parts) {
    for (const tail of expandGoalGlobBraces(suffix)) {
      results.push(prefix + part + tail);
    }
  }
  return results;
}

function goalGlobPatternToRegExp(pattern) {
  const normalized = normalizeGoalAllowedPathPattern(pattern);
  const hasGlob = /[*?[\]{}]/.test(normalized);
  let source = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        index += 1;
        if (normalized[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else if (char === "[") {
      const end = normalized.indexOf("]", index + 1);
      if (end < 0) {
        source += "\\[";
      } else {
        let cls = normalized.slice(index + 1, end);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        source += `[${cls}]`;
        index = end;
      }
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  if (!hasGlob) source = `${source}(?:/.*)?`;
  return new RegExp(`^${source}$`);
}

function goalPathMatchesAllowedPatterns(relativePath, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const normalized = String(relativePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .toLowerCase();
  if (!normalized) return false;
  for (const rawPattern of patterns) {
    if (typeof rawPattern !== "string") continue;
    for (const expanded of expandGoalGlobBraces(rawPattern)) {
      try {
        if (goalGlobPatternToRegExp(expanded).test(normalized)) return true;
      } catch {}
    }
  }
  return false;
}

function gitChangedFilesInWorktree(worktreePath) {
  const result = runGitCommand(worktreePath, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
    "-z",
  ]);
  if (!result.ok) {
    return { ok: false, error: gitResultErrorText(result) };
  }
  const parts = result.stdout.split("\0").filter((part) => part.length > 0);
  const files = [];
  for (let index = 0; index < parts.length; index += 1) {
    const record = parts[index];
    if (record.length < 4) continue;
    const status = record.slice(0, 2);
    const filePath = record.slice(3).replace(/\\/g, "/");
    if (filePath) files.push(filePath);
    if (status.includes("R") || status.includes("C")) {
      const oldPath = String(parts[index + 1] || "").replace(/\\/g, "/");
      if (oldPath) files.push(oldPath);
      index += 1;
    }
  }
  return { ok: true, files: [...new Set(files)] };
}

function gitStagedFilesInWorktree(worktreePath) {
  const result = runGitCommand(worktreePath, [
    "diff",
    "--cached",
    "--name-only",
    "--no-renames",
    "-z",
  ]);
  if (!result.ok) {
    return { ok: false, error: gitResultErrorText(result) };
  }
  const files = result.stdout
    .split("\0")
    .filter((part) => part.length > 0)
    .map((file) => file.replace(/\\/g, "/"));
  return { ok: true, files: [...new Set(files)] };
}

function classifyTaskWorktreeChanges(task, files) {
  const allowedPaths = Array.isArray(task?.allowedPaths) ? task.allowedPaths : [];
  const forbiddenPaths = Array.isArray(task?.forbiddenPaths)
    ? task.forbiddenPaths
    : [];
  const allowedFiles = [];
  const violations = [];
  for (const file of files) {
    if (goalPathMatchesAllowedPatterns(file, forbiddenPaths)) {
      violations.push({ path: file, reason: "forbiddenPaths" });
    } else if (!goalPathMatchesAllowedPatterns(file, allowedPaths)) {
      violations.push({ path: file, reason: "outside allowedPaths" });
    } else {
      allowedFiles.push(file);
    }
  }
  return { allowedFiles, violations };
}

function ensureGoalWorktreeRuntime(goal, now = new Date().toISOString()) {
  if (!goal || typeof goal !== "object") return false;
  if (!goal.worktree || typeof goal.worktree !== "object") {
    goal.worktree = buildGoalWorktreeRecord(null, now);
    return true;
  }
  const defaults = buildGoalWorktreeRecord(goal.worktree, now);
  let changed = false;
  for (const [key, value] of Object.entries(defaults)) {
    if (goal.worktree[key] === undefined) {
      goal.worktree[key] = value;
      changed = true;
    }
  }
  if (!Array.isArray(goal.worktree.warnings)) {
    goal.worktree.warnings = [];
    changed = true;
  }
  if (!Array.isArray(goal.worktree.excludeEntries)) {
    goal.worktree.excludeEntries = [];
    changed = true;
  }
  if (updateGoalWorktreeParallelismFields(goal, now)) changed = true;
  return changed;
}

function appendUniqueGoalWorktreeWarnings(worktree, warnings) {
  if (!worktree || !Array.isArray(warnings) || warnings.length === 0) {
    return false;
  }
  const existing = Array.isArray(worktree.warnings) ? worktree.warnings : [];
  let changed = false;
  for (const warning of warnings) {
    const text = redactGoalText(warning, 500);
    if (text && !existing.includes(text)) {
      existing.push(text);
      changed = true;
    }
  }
  if (changed) worktree.warnings = existing;
  return changed;
}

function writeWorktreeExcludeEntries(worktreePath, sharedDirectories) {
  const result = { excludePath: "", addedPatterns: [] };
  if (!Array.isArray(sharedDirectories) || sharedDirectories.length === 0) {
    return result;
  }
  const excludeQuery = runGitCommand(worktreePath, [
    "rev-parse",
    "--git-path",
    "info/exclude",
  ]);
  if (!excludeQuery.ok || !excludeQuery.stdout.trim()) return result;
  const raw = excludeQuery.stdout.trim();
  const excludePath = path.isAbsolute(raw)
    ? raw
    : path.resolve(worktreePath, raw);
  let existing = "";
  try {
    existing = fs.readFileSync(excludePath, "utf8");
  } catch {}
  const lines = new Set(existing.split(/\r?\n/));
  const additions = [];
  for (const directory of sharedDirectories) {
    const validated = validateGoalSharedDirectoryEntry(directory);
    if (!validated.ok) continue;
    const normalized = validated.value.replace(/\\/g, "/");
    const alreadyIgnored = runGitCommand(worktreePath, [
      "check-ignore",
      "-q",
      "--",
      normalized,
    ]).ok;
    if (alreadyIgnored) continue;
    const patterns = [`/${normalized}`, `/${normalized}/`];
    for (const pattern of patterns) {
      if (!lines.has(pattern)) {
        lines.add(pattern);
        additions.push(pattern);
      }
    }
  }
  if (additions.length === 0) return result;
  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(excludePath, `${prefix}${additions.join("\n")}\n`, "utf8");
    result.excludePath = excludePath;
    result.addedPatterns = additions;
  } catch {}
  return result;
}

function linkGoalWorktreeSharedDirectories(
  project,
  worktreePath,
  sharedDirectories,
  worktreeRecord = null,
) {
  const warnings = [];
  if (!Array.isArray(sharedDirectories) || sharedDirectories.length === 0) {
    return warnings;
  }
  let projectReal = "";
  let worktreeReal = "";
  try {
    projectReal = fs.realpathSync(project);
    worktreeReal = fs.realpathSync(worktreePath);
  } catch {
    return ["shared directory linking skipped: project or worktree realpath unavailable"];
  }
  const createdDirectories = [];
  for (const relative of sharedDirectories) {
    const validated = validateGoalSharedDirectoryEntry(relative);
    if (!validated.ok) {
      warnings.push(
        `shared directory rejected for ${String(relative)}: ${validated.error}`,
      );
      continue;
    }
    const trimmed = validated.value;
    const source = path.resolve(project, trimmed);
    const destination = path.resolve(worktreePath, trimmed);
    if (!isPathInsideDirectory(project, source)) {
      warnings.push(`shared directory path escapes main workspace: ${trimmed}`);
      continue;
    }
    if (!isPathInsideDirectory(worktreePath, destination)) {
      warnings.push(`shared directory path escapes worktree: ${trimmed}`);
      continue;
    }
    let sourceStat;
    try {
      sourceStat = fs.statSync(source);
    } catch {
      warnings.push(`shared directory not found in main workspace: ${trimmed}`);
      continue;
    }
    if (!sourceStat.isDirectory()) {
      warnings.push(`shared path is not a directory in main workspace: ${trimmed}`);
      continue;
    }
    let sourceReal = "";
    try {
      sourceReal = fs.realpathSync(source);
    } catch {
      warnings.push(`shared directory realpath unavailable: ${trimmed}`);
      continue;
    }
    if (!isPathInsideDirectory(projectReal, sourceReal)) {
      warnings.push(`shared directory resolves outside main workspace: ${trimmed}`);
      continue;
    }
    let destinationExists = false;
    try {
      destinationExists = Boolean(fs.lstatSync(destination));
    } catch {}
    if (destinationExists) continue;
    let ancestor = path.dirname(destination);
    while (!fs.existsSync(ancestor) && ancestor !== worktreePath) {
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    let ancestorReal = "";
    try {
      ancestorReal = fs.realpathSync(ancestor);
    } catch {
      warnings.push(`shared directory parent realpath unavailable: ${trimmed}`);
      continue;
    }
    if (
      ancestorReal !== worktreeReal &&
      !isPathInsideDirectory(worktreeReal, ancestorReal)
    ) {
      warnings.push(`shared directory parent escapes worktree: ${trimmed}`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.symlinkSync(
        source,
        destination,
        process.platform === "win32" ? "junction" : "dir",
      );
      createdDirectories.push(trimmed.replace(/\\/g, "/"));
    } catch (error) {
      warnings.push(
        `shared directory link failed for ${trimmed}: ${redactGoalText(
          error?.message || String(error),
          300,
        )}`,
      );
    }
  }
  if (createdDirectories.length > 0) {
    const excludeResult = writeWorktreeExcludeEntries(
      worktreePath,
      createdDirectories,
    );
    if (
      worktreeRecord &&
      excludeResult.excludePath &&
      excludeResult.addedPatterns.length > 0
    ) {
      const existing = Array.isArray(worktreeRecord.excludeEntries)
        ? worktreeRecord.excludeEntries
        : [];
      existing.push({
        file: excludeResult.excludePath,
        patterns: excludeResult.addedPatterns,
      });
      worktreeRecord.excludeEntries = existing;
    }
  }
  return warnings;
}

function rollbackWorktreeExcludeEntries(project, excludeEntries) {
  if (!Array.isArray(excludeEntries) || excludeEntries.length === 0) return;
  const managedRoot = path.join(root, "worktrees", projectKey(project));
  try {
    if (fs.readdirSync(managedRoot).length > 0) return;
  } catch {}
  for (const entry of excludeEntries) {
    if (!entry || typeof entry.file !== "string" || !Array.isArray(entry.patterns)) {
      continue;
    }
    const patterns = new Set(entry.patterns);
    if (patterns.size === 0) continue;
    let existing = "";
    try {
      existing = fs.readFileSync(entry.file, "utf8");
    } catch {
      continue;
    }
    const lines = existing.split(/\r?\n/);
    const filtered = lines.filter((line) => !patterns.has(line));
    if (filtered.length === lines.length) continue;
    try {
      const next = filtered.join("\n").replace(/\n+$/, "");
      if (next) fs.writeFileSync(entry.file, `${next}\n`, "utf8");
      else fs.rmSync(entry.file, { force: true });
    } catch {}
  }
}

function safeRemoveSharedDirectoryLink(project, worktreePath, relative) {
  const validated = validateGoalSharedDirectoryEntry(relative);
  if (!validated.ok) {
    return { ok: false, warning: `shared directory entry invalid: ${relative}` };
  }
  const trimmed = validated.value;
  const destination = path.resolve(worktreePath, trimmed);
  if (!isPathInsideDirectory(worktreePath, destination)) {
    return { ok: false, warning: `shared directory path escapes worktree: ${trimmed}` };
  }
  let destinationStat;
  try {
    destinationStat = fs.lstatSync(destination);
  } catch {
    return { ok: true };
  }
  const source = path.resolve(project, trimmed);
  let sourceReal = "";
  let destinationReal = "";
  try {
    sourceReal = fs.realpathSync(source);
    destinationReal = fs.realpathSync(destination);
  } catch {
    if (!destinationStat.isSymbolicLink()) {
      // A real tracked directory/file is not one of our links; leave it to git.
      return { ok: true };
    }
    return {
      ok: false,
      warning: `shared directory link target cannot be verified: ${trimmed}`,
    };
  }
  const linkLike = destinationStat.isSymbolicLink();
  const junctionLike =
    !linkLike &&
    destinationStat.isDirectory() &&
    pathsEqualForCompare(sourceReal, destinationReal) &&
    !pathsEqualForCompare(destination, source);
  if (!linkLike && !junctionLike) {
    // A real tracked directory/file is not one of our links; leave it to git.
    return { ok: true };
  }
  if (!pathsEqualForCompare(sourceReal, destinationReal)) {
    return {
      ok: false,
      warning: `shared directory link target mismatch for ${trimmed}`,
    };
  }
  try {
    if (process.platform === "win32") {
      try {
        fs.rmdirSync(destination);
      } catch {
        fs.rmSync(destination, { force: true });
      }
    } else {
      fs.unlinkSync(destination);
    }
  } catch (error) {
    return {
      ok: false,
      warning: `failed to unlink shared directory ${trimmed}: ${redactGoalText(
        error?.message || String(error),
        300,
      )}`,
    };
  }
  try {
    fs.lstatSync(destination);
    return {
      ok: false,
      warning: `shared directory link still exists after unlink: ${trimmed}`,
    };
  } catch {}
  return { ok: true };
}

function isExpectedGoalWorktreeBranch(goalId, branch) {
  if (!goalId || typeof branch !== "string" || !branch) return false;
  if (branch === goalIntegrationBranch(goalId)) return true;
  const prefix = `aiswitch/${goalId}/task-`;
  if (!branch.startsWith(prefix)) return false;
  const suffix = branch.slice(prefix.length);
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(suffix);
}

function isSafeManagedWorktreeForCleanup(project, worktreePath) {
  if (!isManagedGoalWorktreePath(project, worktreePath)) return false;
  let stat;
  try {
    stat = fs.lstatSync(worktreePath);
  } catch {
    return true;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
  let worktreeReal = "";
  try {
    worktreeReal = fs.realpathSync(worktreePath);
  } catch {
    return false;
  }
  const managedRoot = path.join(root, "worktrees", projectKey(project));
  let managedReal = "";
  try {
    managedReal = fs.realpathSync(managedRoot);
  } catch {
    managedReal = path.resolve(managedRoot);
  }
  return isPathInsideDirectory(managedReal, worktreeReal);
}

function validateGoalWorktreeCheckout(worktreePath, branch) {
  if (!worktreePath || !branch) {
    return { ok: false, reason: "worktree path or branch missing" };
  }
  let stat;
  try {
    stat = fs.statSync(worktreePath);
  } catch {
    return { ok: false, reason: `worktree directory is missing: ${worktreePath}` };
  }
  if (!stat.isDirectory()) {
    return { ok: false, reason: `worktree path is not a directory: ${worktreePath}` };
  }
  const inside = runGitCommand(worktreePath, [
    "rev-parse",
    "--is-inside-work-tree",
  ]);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return { ok: false, reason: `path is not a git worktree: ${worktreePath}` };
  }
  const top = runGitCommand(worktreePath, ["rev-parse", "--show-toplevel"]);
  if (
    !top.ok ||
    !top.stdout.trim() ||
    !pathsEqualForCompare(top.stdout.trim(), worktreePath)
  ) {
    return { ok: false, reason: `git worktree top-level mismatch for ${worktreePath}` };
  }
  const currentBranch = runGitCommand(worktreePath, [
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);
  if (!currentBranch.ok || currentBranch.stdout.trim() !== branch) {
    return {
      ok: false,
      reason: `expected branch ${branch}, found ${
        currentBranch.stdout.trim() || "unknown"
      }`,
    };
  }
  return { ok: true };
}

function cleanupManagedGoalWorktree(
  project,
  worktreePath,
  branch,
  options = {},
) {
  const warnings = [];
  const sharedDirectories = Array.isArray(options.sharedDirectories)
    ? options.sharedDirectories
    : [];
  const goalId = typeof options.goalId === "string" ? options.goalId : "";
  const excludeEntries = Array.isArray(options.excludeEntries)
    ? options.excludeEntries
    : [];
  if (
    !isManagedGoalWorktreePath(project, worktreePath) ||
    !isSafeManagedWorktreeForCleanup(project, worktreePath)
  ) {
    return {
      ok: false,
      warning: `refused to remove non-managed or symlinked worktree path: ${worktreePath}`,
    };
  }
  if (fs.existsSync(worktreePath)) {
    let linkFailure = "";
    for (const relative of sharedDirectories) {
      const linkResult = safeRemoveSharedDirectoryLink(
        project,
        worktreePath,
        relative,
      );
      if (!linkResult.ok) {
        linkFailure = linkResult.warning;
        break;
      }
    }
    if (linkFailure) {
      return { ok: false, warning: linkFailure };
    }
    if (!isSafeManagedWorktreeForCleanup(project, worktreePath)) {
      return {
        ok: false,
        warning: `worktree path became unsafe before removal: ${worktreePath}`,
      };
    }
    runGitCommand(project, ["worktree", "remove", "--force", worktreePath]);
    if (fs.existsSync(worktreePath)) {
      if (!isSafeManagedWorktreeForCleanup(project, worktreePath)) {
        return {
          ok: false,
          warning: `worktree path became unsafe before fallback removal: ${worktreePath}`,
        };
      }
      for (const relative of sharedDirectories) {
        const linkResult = safeRemoveSharedDirectoryLink(
          project,
          worktreePath,
          relative,
        );
        if (!linkResult.ok) {
          return { ok: false, warning: linkResult.warning };
        }
      }
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true });
        runGitCommand(project, ["worktree", "prune"]);
      } catch (error) {
        warnings.push(
          `failed to remove managed worktree ${worktreePath}: ${redactGoalText(
            error?.message || String(error),
            300,
          )}`,
        );
      }
    }
  }
  if (branch && fs.existsSync(worktreePath)) {
    warnings.push(
      `worktree path still exists after cleanup; branch '${branch}' preserved for manual inspection`,
    );
  } else if (branch) {
    if (!isExpectedGoalWorktreeBranch(goalId, branch)) {
      warnings.push(
        `refused to delete unexpected worktree branch '${branch}' for Goal '${goalId || "(missing)"}'`,
      );
    } else {
      const deleted = runGitCommand(project, ["branch", "-D", branch]);
      if (!deleted.ok && !/not found/i.test(deleted.stderr || "")) {
        const check = runGitCommand(project, [
          "show-ref",
          "--verify",
          "--quiet",
          `refs/heads/${branch}`,
        ]);
        if (check.ok) {
          warnings.push(
            `failed to delete managed branch ${branch}: ${gitResultErrorText(deleted, 300)}`,
          );
        }
      }
    }
  }
  let current = path.dirname(path.resolve(worktreePath));
  const managedRoot = normalizeComparePath(
    path.join(root, "worktrees", projectKey(project)),
  );
  while (isPathInsideDirectory(managedRoot, current)) {
    try {
      fs.rmdirSync(current);
    } catch {
      break;
    }
    current = path.dirname(current);
  }
  if (!fs.existsSync(worktreePath)) {
    rollbackWorktreeExcludeEntries(project, excludeEntries);
  }
  return { ok: warnings.length === 0, warning: warnings.join("; ") };
}

function ensureGoalWorktreePreflight(project, goal, now = new Date().toISOString()) {
  if (!goalWorktreeEnabled(goal)) {
    return { ok: true, changed: false };
  }
  let changed = ensureGoalWorktreeRuntime(goal, now);
  const wt = goal.worktree;
  const integrationBranch = wt.integrationBranch || goalIntegrationBranch(goal.goalId);
  const integrationPath = wt.integrationPath || goalIntegrationWorktreePath(project, goal.goalId);
  const integrationWorktreeId = wt.integrationWorktreeId || `${goal.goalId}__integration`;
  const baseRef = wt.baseRef || "main";

  if (
    wt.integrationPath &&
    ["active", "running", "merging", "ready"].includes(wt.status)
  ) {
    const validation = validateGoalWorktreeCheckout(
      wt.integrationPath,
      wt.integrationBranch || integrationBranch,
    );
    if (!validation.ok) {
      wt.status = "needs_decision";
      wt.mergeStatus = "needs_decision";
      wt.error = redactGoalText(
        `Integration worktree is missing or corrupt: ${validation.reason}`,
        1000,
      );
      wt.updatedAt = now;
      return {
        ok: false,
        code: "WORKTREE_INTEGRATION_MISSING",
        error: wt.error,
        changed: true,
      };
    }
    if (wt.mergeStatus === "needs_decision") {
      wt.status = "needs_decision";
      wt.error = redactGoalText(
        wt.error ||
          "Integration worktree is marked needs_decision; resolve before resuming.",
        1000,
      );
      wt.updatedAt = now;
      return {
        ok: false,
        code: "WORKTREE_NEEDS_DECISION",
        error: wt.error,
        changed: true,
      };
    }
    return { ok: true, changed };
  }

  const top = runGitCommand(project, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    return {
      ok: false,
      code: "WORKTREE_NOT_GIT_REPO",
      error: "Goal worktree mode requires the project to be a git repository.",
      changed,
    };
  }
  if (!pathsEqualForCompare(top.stdout.trim(), project)) {
    return {
      ok: false,
      code: "WORKTREE_PROJECT_NOT_GIT_ROOT",
      error: `Goal worktree mode requires the project to be the git repository root (found ${redactGoalText(top.stdout.trim(), 300)}).`,
      changed,
    };
  }
  const status = runGitCommand(project, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  if (!status.ok) {
    return {
      ok: false,
      code: "WORKTREE_GIT_FAILED",
      error: `git status failed: ${gitResultErrorText(status)}`,
      changed,
    };
  }
  if (status.stdout.trim()) {
    return {
      ok: false,
      code: "WORKTREE_REQUIRES_CLEAN_TREE",
      error:
        "Main workspace must be clean before starting a worktree Goal (commit, stash, or remove local changes first); nothing was stashed or committed.",
      changed,
    };
  }
  const base = runGitCommand(project, [
    "rev-parse",
    "--verify",
    `refs/heads/${baseRef}`,
  ]);
  if (!base.ok || !base.stdout.trim()) {
    return {
      ok: false,
      code: "WORKTREE_BASE_REF_NOT_FOUND",
      error: `Base branch '${baseRef}' was not found locally.`,
      changed,
    };
  }
  const baseCommit = base.stdout.trim();
  const mainBranch = runGitCommand(project, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (mainBranch.ok && mainBranch.stdout.trim()) {
    if (wt.mainBranchAtStart !== mainBranch.stdout.trim()) {
      wt.mainBranchAtStart = mainBranch.stdout.trim();
      changed = true;
    }
  }
  const branchExists = runGitCommand(project, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/heads/${integrationBranch}`,
  ]).ok;
  const pathExists = fs.existsSync(integrationPath);
  if (branchExists) {
    if (!pathExists) {
      wt.integrationBranch = integrationBranch;
      wt.integrationPath = integrationPath;
      wt.integrationWorktreeId = integrationWorktreeId;
      wt.status = "needs_decision";
      wt.mergeStatus = "needs_decision";
      wt.error = redactGoalText(
        `Integration branch ${integrationBranch} exists but its managed worktree is missing: ${integrationPath}`,
        1000,
      );
      wt.updatedAt = now;
      return {
        ok: false,
        code: "WORKTREE_INTEGRATION_MISSING",
        error: wt.error,
        changed: true,
      };
    }
    const validation = validateGoalWorktreeCheckout(
      integrationPath,
      integrationBranch,
    );
    if (!validation.ok) {
      wt.integrationBranch = integrationBranch;
      wt.integrationPath = integrationPath;
      wt.integrationWorktreeId = integrationWorktreeId;
      wt.status = "needs_decision";
      wt.mergeStatus = "needs_decision";
      wt.error = redactGoalText(
        `Integration worktree is invalid: ${validation.reason}`,
        1000,
      );
      wt.updatedAt = now;
      return {
        ok: false,
        code: "WORKTREE_INTEGRATION_MISSING",
        error: wt.error,
        changed: true,
      };
    }
    wt.integrationBranch = integrationBranch;
    wt.integrationPath = integrationPath;
    wt.integrationWorktreeId = integrationWorktreeId;
    wt.baseCommit = wt.baseCommit || baseCommit;
    if (wt.status === "needs_decision" || wt.mergeStatus === "needs_decision") {
      wt.status = "needs_decision";
      wt.mergeStatus = "needs_decision";
      wt.error = redactGoalText(
        wt.error ||
          "Integration worktree is marked needs_decision; resolve before resuming.",
        1000,
      );
      wt.updatedAt = now;
      return {
        ok: false,
        code: "WORKTREE_NEEDS_DECISION",
        error: wt.error,
        changed: true,
      };
    }
    wt.status = "active";
    wt.error = "";
    wt.updatedAt = now;
    const sharedWarnings = linkGoalWorktreeSharedDirectories(
      project,
      integrationPath,
      wt.sharedDirectories || [],
      wt,
    );
    if (appendUniqueGoalWorktreeWarnings(wt, sharedWarnings)) changed = true;
    return { ok: true, changed: true };
  }
  if (pathExists) {
    wt.status = "needs_decision";
    wt.mergeStatus = "needs_decision";
    wt.error = `Managed integration worktree path already exists without expected branch: ${integrationPath}`;
    wt.updatedAt = now;
    return {
      ok: false,
      code: "WORKTREE_INTEGRATION_CONFLICT",
      error: wt.error,
      changed: true,
    };
  }
  fs.mkdirSync(path.dirname(integrationPath), { recursive: true });
  const create = runGitCommand(project, [
    "worktree",
    "add",
    "-b",
    integrationBranch,
    integrationPath,
    baseRef,
  ]);
  if (!create.ok) {
    wt.status = "failed";
    wt.error = redactGoalText(
      `Failed to create integration worktree: ${gitResultErrorText(create)}`,
      1000,
    );
    wt.updatedAt = now;
    return {
      ok: false,
      code: "WORKTREE_INTEGRATION_CREATE_FAILED",
      error: wt.error,
      changed: true,
    };
  }
  wt.integrationBranch = integrationBranch;
  wt.integrationPath = integrationPath;
  wt.integrationWorktreeId = integrationWorktreeId;
  wt.baseCommit = baseCommit;
  wt.status = "active";
  wt.mergeStatus = "";
  wt.error = "";
  wt.cleaned = false;
  wt.updatedAt = now;
  const sharedWarnings = linkGoalWorktreeSharedDirectories(
    project,
    integrationPath,
    wt.sharedDirectories || [],
    wt,
  );
  appendUniqueGoalWorktreeWarnings(wt, sharedWarnings);
  return { ok: true, changed: true };
}

function buildGoalTaskWorktreeRecord(
  worktreeId,
  worktreePath,
  branch,
  baseCommit,
  now,
) {
  return {
    id: worktreeId,
    path: worktreePath,
    branch,
    baseCommit: baseCommit || "",
    status: "active",
    mergeStatus: "",
    conflict: false,
    mergedAt: null,
    mergeCommit: "",
    cleaned: false,
    cleanedAt: null,
    preserved: false,
    error: "",
    warnings: [],
    excludeEntries: [],
    createdAt: now,
    updatedAt: now,
  };
}

function markGoalTaskWorktreeDecision(task, reason, now, extra = {}) {
  const text = redactGoalText(reason, 1000);
  task.status = "needs_decision";
  task.phase = "needs_decision";
  task.error = text;
  task.skipReason = text;
  task.decision = {
    required: true,
    automatic: true,
    reason: text,
    round: Number.isInteger(task.round) ? task.round : 0,
    maxRounds: goalTaskReworkLimit(task),
    source: extra.source || "worktree",
    verdict: "ERROR",
    summary: text,
    evidence: [],
    recordedAt: now,
  };
  task.finishedAt = now;
  task.updatedAt = now;
  task.reworkPending = null;
  if (task.worktree && typeof task.worktree === "object") {
    task.worktree.status = "needs_decision";
    task.worktree.preserved = true;
    task.worktree.conflict = Boolean(extra.conflict);
    task.worktree.error = text;
    task.worktree.updatedAt = now;
  }
  return true;
}

function ensureGoalTaskWorktree(project, goal, task, now) {
  if (!goalWorktreeEnabled(goal)) {
    return { ok: true, changed: false, worktree: task.worktree || null };
  }
  const gw = goal.worktree;
  const integrationValidation = validateGoalWorktreeCheckout(
    gw.integrationPath,
    gw.integrationBranch,
  );
  if (!integrationValidation.ok) {
    const reason = `Integration worktree is missing or corrupt: ${integrationValidation.reason}`;
    gw.status = "needs_decision";
    gw.mergeStatus = "needs_decision";
    gw.error = reason;
    gw.updatedAt = now;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_INTEGRATION_MISSING", error: reason };
  }
  let changed = false;
  const branch = goalTaskBranch(goal.goalId, task.taskId);
  const taskPath = goalTaskWorktreePath(project, goal.goalId, task.taskId);
  const worktreeId = task.taskId;
  if (task.worktree && task.worktree.path) {
    const validation = validateGoalWorktreeCheckout(
      task.worktree.path,
      task.worktree.branch || branch,
    );
    if (!validation.ok) {
      const reason = `Task worktree is missing or corrupt for task '${task.taskId}': ${validation.reason}`;
      markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
      return { ok: false, changed: true, code: "WORKTREE_TASK_MISSING", error: reason };
    }
    const sharedWarnings = linkGoalWorktreeSharedDirectories(
      project,
      task.worktree.path,
      gw.sharedDirectories || [],
      task.worktree,
    );
    if (appendUniqueGoalWorktreeWarnings(task.worktree, sharedWarnings)) {
      changed = true;
    }
    return { ok: true, changed, worktree: task.worktree };
  }
  if (!task.worktree) {
    const branchExists = runGitCommand(project, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]).ok;
    const pathExists = fs.existsSync(taskPath);
    if (branchExists || pathExists) {
      if (branchExists && pathExists) {
        const validation = validateGoalWorktreeCheckout(taskPath, branch);
        if (validation.ok) {
          const baseRes = runGitCommand(project, ["rev-parse", branch]);
          task.worktree = buildGoalTaskWorktreeRecord(
            worktreeId,
            taskPath,
            branch,
            baseRes.ok ? baseRes.stdout.trim() : "",
            now,
          );
          const sharedWarnings = linkGoalWorktreeSharedDirectories(
            project,
            taskPath,
            gw.sharedDirectories || [],
            task.worktree,
          );
          appendUniqueGoalWorktreeWarnings(task.worktree, sharedWarnings);
          task.updatedAt = now;
          return { ok: true, changed: true, worktree: task.worktree };
        }
      }
      const reason = `Task worktree branch or path already exists for task '${task.taskId}' but is not reusable.`;
      markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
      return { ok: false, changed: true, code: "WORKTREE_TASK_CONFLICT", error: reason };
    }
  }
  const baseRes = runGitCommand(project, [
    "rev-parse",
    `refs/heads/${gw.integrationBranch}`,
  ]);
  if (!baseRes.ok || !baseRes.stdout.trim()) {
    const reason = `Cannot resolve integration branch '${gw.integrationBranch}' tip for task '${task.taskId}'.`;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_GIT_FAILED", error: reason };
  }
  fs.mkdirSync(path.dirname(taskPath), { recursive: true });
  const create = runGitCommand(project, [
    "worktree",
    "add",
    "-b",
    branch,
    taskPath,
    gw.integrationBranch,
  ]);
  if (!create.ok) {
    if (isManagedGoalWorktreePath(project, taskPath) && fs.existsSync(taskPath)) {
      try {
        fs.rmSync(taskPath, { recursive: true, force: true });
      } catch {}
    }
    const reason = `Failed to create task worktree for '${task.taskId}': ${gitResultErrorText(create)}`;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_TASK_CREATE_FAILED", error: reason };
  }
  task.worktree = buildGoalTaskWorktreeRecord(
    worktreeId,
    taskPath,
    branch,
    baseRes.stdout.trim(),
    now,
  );
  const sharedWarnings = linkGoalWorktreeSharedDirectories(
    project,
    taskPath,
    gw.sharedDirectories || [],
    task.worktree,
  );
  appendUniqueGoalWorktreeWarnings(task.worktree, sharedWarnings);
  task.updatedAt = now;
  return { ok: true, changed: true, worktree: task.worktree };
}

function finalizeGoalTaskWorktreeCompletion(project, goal, task, now) {
  if (!goalWorktreeEnabled(goal)) {
    return { ok: true, changed: false, shared: true };
  }
  const gw = goal.worktree;
  const wt = task.worktree;
  if (!wt || typeof wt !== "object" || !wt.path || !wt.branch) {
    const reason = `Task worktree metadata is missing for task '${task.taskId}'.`;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_TASK_MISSING", error: reason };
  }
  if (["merged", "no_changes"].includes(wt.status) && wt.cleaned) {
    return { ok: true, changed: false, already: true, worktree: wt };
  }
  const validation = validateGoalWorktreeCheckout(wt.path, wt.branch);
  if (!validation.ok) {
    const reason = `Task worktree is missing or corrupt for task '${task.taskId}': ${validation.reason}`;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_TASK_MISSING", error: reason };
  }
  const integrationValidation = validateGoalWorktreeCheckout(
    gw.integrationPath,
    gw.integrationBranch,
  );
  if (!integrationValidation.ok) {
    const reason = `Integration worktree is missing or corrupt before merging task '${task.taskId}': ${integrationValidation.reason}`;
    gw.status = "needs_decision";
    gw.mergeStatus = "needs_decision";
    gw.error = reason;
    gw.updatedAt = now;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_INTEGRATION_MISSING", error: reason };
  }
  let changed = false;
  const markScopeDecision = (reason, code) => {
    const text = redactGoalText(reason, 1000);
    wt.status = "needs_decision";
    wt.preserved = true;
    wt.error = text;
    wt.updatedAt = now;
    markGoalTaskWorktreeDecision(task, text, now, {
      source: "worktree-scope",
    });
    task.worktree.error = text;
    task.worktree.updatedAt = now;
    return { ok: false, changed: true, code, error: text };
  };
  const changedResult = gitChangedFilesInWorktree(wt.path);
  if (!changedResult.ok) {
    return markScopeDecision(
      `git status failed in task worktree '${task.taskId}': ${changedResult.error}`,
      "WORKTREE_GIT_FAILED",
    );
  }
  if (changedResult.files.length > 0) {
    const classified = classifyTaskWorktreeChanges(task, changedResult.files);
    if (classified.violations.length > 0) {
      const listed = classified.violations
        .slice(0, 20)
        .map((item) => `${item.path} (${item.reason})`)
        .join(", ");
      const extra =
        classified.violations.length > 20
          ? ` … +${classified.violations.length - 20} more`
          : "";
      return markScopeDecision(
        `Worktree changes outside allowedPaths/forbiddenPaths for task '${task.taskId}': ${listed}${extra}`,
        "WORKTREE_OUT_OF_SCOPE",
      );
    }
    if (classified.allowedFiles.length > 0) {
      const add = runGitCommand(wt.path, [
        "add",
        "--",
        ...classified.allowedFiles,
      ]);
      if (!add.ok) {
        return markScopeDecision(
          `git add failed in task worktree '${task.taskId}': ${gitResultErrorText(add)}`,
          "WORKTREE_COMMIT_FAILED",
        );
      }
      const stagedResult = gitStagedFilesInWorktree(wt.path);
      if (!stagedResult.ok) {
        return markScopeDecision(
          `git diff --cached failed in task worktree '${task.taskId}': ${stagedResult.error}`,
          "WORKTREE_COMMIT_FAILED",
        );
      }
      const stagedClassified = classifyTaskWorktreeChanges(
        task,
        stagedResult.files,
      );
      if (stagedClassified.violations.length > 0) {
        runGitCommand(wt.path, ["reset"]);
        const listed = stagedClassified.violations
          .slice(0, 20)
          .map((item) => `${item.path} (${item.reason})`)
          .join(", ");
        return markScopeDecision(
          `Staged worktree changes outside allowedPaths/forbiddenPaths for task '${task.taskId}': ${listed}`,
          "WORKTREE_OUT_OF_SCOPE",
        );
      }
      if (stagedResult.files.length > 0) {
        const commit = runGitWithIdentity(wt.path, [
          "commit",
          "-m",
          `aiswitch goal ${goal.goalId} task ${task.taskId}`,
        ]);
        if (!commit.ok) {
          return markScopeDecision(
            `git commit failed in task worktree '${task.taskId}': ${gitResultErrorText(commit)}`,
            "WORKTREE_COMMIT_FAILED",
          );
        }
        wt.updatedAt = now;
        changed = true;
      }
    }
  }
  const committedDiff = runGitCommand(wt.path, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    `${gw.integrationBranch}...HEAD`,
  ]);
  if (!committedDiff.ok) {
    return markScopeDecision(
      `git diff against integration failed in task worktree '${task.taskId}': ${gitResultErrorText(committedDiff)}`,
      "WORKTREE_GIT_FAILED",
    );
  }
  const committedFiles = committedDiff.stdout
    .split("\0")
    .filter((part) => part.length > 0)
    .map((file) => file.replace(/\\/g, "/"));
  const committedClassified = classifyTaskWorktreeChanges(
    task,
    [...new Set(committedFiles)],
  );
  if (committedClassified.violations.length > 0) {
    const listed = committedClassified.violations
      .slice(0, 20)
      .map((item) => `${item.path} (${item.reason})`)
      .join(", ");
    return markScopeDecision(
      `Committed worktree changes outside allowedPaths/forbiddenPaths for task '${task.taskId}': ${listed}`,
      "WORKTREE_OUT_OF_SCOPE",
    );
  }
  const aheadRes = runGitCommand(project, [
    "rev-list",
    "--count",
    `${gw.integrationBranch}..${wt.branch}`,
  ]);
  if (!aheadRes.ok) {
    const reason = `Cannot inspect task commits ahead of integration for '${task.taskId}': ${gitResultErrorText(aheadRes)}`;
    markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
    return { ok: false, changed: true, code: "WORKTREE_GIT_FAILED", error: reason };
  }
  const ahead = Number(aheadRes.stdout.trim()) || 0;
  if (ahead > 0) {
    const integrationStatus = runGitCommand(gw.integrationPath, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
    ]);
    if (!integrationStatus.ok || integrationStatus.stdout.trim()) {
      const reason = `Integration worktree is not clean before merging task '${task.taskId}': ${
        integrationStatus.ok
          ? redactGoalText(integrationStatus.stdout.trim(), 500)
          : gitResultErrorText(integrationStatus)
      }`;
      markGoalTaskWorktreeDecision(task, reason, now, { source: "worktree" });
      return { ok: false, changed: true, code: "WORKTREE_INTEGRATION_DIRTY", error: reason };
    }
    const merge = runGitWithIdentity(gw.integrationPath, [
      "merge",
      "--no-ff",
      "--no-edit",
      wt.branch,
    ]);
    if (!merge.ok) {
      runGitCommand(gw.integrationPath, ["merge", "--abort"]);
      const errorText = redactGoalText(
        `Merge conflict merging task branch '${wt.branch}' into integration branch '${gw.integrationBranch}': ${gitResultErrorText(merge)}`,
        1000,
      );
      wt.status = "needs_decision";
      wt.mergeStatus = "needs_decision";
      wt.conflict = true;
      wt.preserved = true;
      wt.error = errorText;
      wt.updatedAt = now;
      gw.status = "needs_decision";
      gw.mergeStatus = "needs_decision";
      gw.error = errorText;
      gw.updatedAt = now;
      markGoalTaskWorktreeDecision(
        task,
        `Merge conflict merging task '${task.taskId}' into integration branch '${gw.integrationBranch}'.`,
        now,
        { source: "worktree-merge", conflict: true },
      );
      task.worktree.error = errorText;
      task.worktree.updatedAt = now;
      return { ok: false, conflict: true, changed: true, code: "WORKTREE_MERGE_CONFLICT", error: errorText };
    }
    const head = runGitCommand(gw.integrationPath, ["rev-parse", "HEAD"]);
    wt.mergedAt = now;
    wt.mergeCommit = head.ok ? head.stdout.trim() : "";
    wt.mergeStatus = "merged";
    wt.conflict = false;
    wt.error = "";
    wt.updatedAt = now;
    changed = true;
  } else {
    wt.mergedAt = now;
    wt.mergeCommit = "";
    wt.mergeStatus = "no_changes";
    wt.conflict = false;
    wt.error = "";
    wt.updatedAt = now;
    changed = true;
  }
  const cleanup = cleanupManagedGoalWorktree(project, wt.path, wt.branch, {
    sharedDirectories: gw.sharedDirectories || [],
    goalId: goal.goalId,
    excludeEntries: wt.excludeEntries || [],
  });
  if (cleanup.ok) {
    wt.cleaned = true;
    wt.cleanedAt = now;
    wt.status = ahead > 0 ? "merged" : "no_changes";
    wt.preserved = false;
  } else {
    const warning = redactGoalText(
      `Worktree cleanup failed for task '${task.taskId}': ${cleanup.warning || "unknown cleanup failure"}; worktree/branch preserved for manual inspection.`,
      1000,
    );
    wt.cleaned = false;
    wt.status = ahead > 0 ? "merged" : "no_changes";
    wt.preserved = true;
    appendUniqueGoalWorktreeWarnings(wt, [warning]);
    wt.error = warning;
  }
  wt.updatedAt = now;
  return { ok: true, merged: ahead > 0, changed: true, worktree: wt };
}

function updateGoalTaskWorktreeLifecycle(task, now) {
  if (!task?.worktree || typeof task.worktree !== "object") return false;
  if (task.worktree.status !== "active") return false;
  if (!GOAL_TASK_TERMINAL_STATUSES.has(task.status)) return false;
  if (task.status === "done") return false;
  task.worktree.status = task.status;
  task.worktree.preserved = true;
  task.worktree.updatedAt = now;
  task.worktree.error = redactGoalText(
    task.worktree.error ||
      task.error ||
      task.blockedReason ||
      task.skipReason ||
      task.decision?.reason ||
      "",
    800,
  );
  return true;
}

function finalizeGoalWorktreeMain(project, goal, status, now) {
  if (!goalWorktreeEnabled(goal)) {
    return { status, changed: false };
  }
  ensureGoalWorktreeRuntime(goal, now);
  const gw = goal.worktree;
  if (gw.finalizedAt) {
    return {
      status: gw.finalGoalStatus || status,
      changed: false,
    };
  }
  let finalStatus = status;
  let changed = false;
  const finish = () => {
    gw.finalizedAt = now;
    gw.finalGoalStatus = finalStatus;
    gw.updatedAt = now;
    return { status: finalStatus, changed: true };
  };
  const setNeedsDecision = (message) => {
    gw.status = "needs_decision";
    gw.mergeStatus = "needs_decision";
    gw.error = redactGoalText(message, 1000);
    gw.updatedAt = now;
    changed = true;
    if (finalStatus === "completed") finalStatus = "completed_with_issues";
  };
  const integrationValidation = validateGoalWorktreeCheckout(
    gw.integrationPath,
    gw.integrationBranch,
  );
  if (!integrationValidation.ok) {
    setNeedsDecision(
      `Integration worktree is missing or corrupt before final merge: ${integrationValidation.reason}`,
    );
    return finish();
  }
  const integrationStatus = runGitCommand(gw.integrationPath, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  if (!integrationStatus.ok || integrationStatus.stdout.trim()) {
    setNeedsDecision(
      `Integration worktree is not clean before final merge: ${
        integrationStatus.ok
          ? redactGoalText(integrationStatus.stdout.trim(), 500)
          : gitResultErrorText(integrationStatus)
      }`,
    );
    return finish();
  }
  const aheadRes = runGitCommand(project, [
    "rev-list",
    "--count",
    `refs/heads/${gw.baseRef}..refs/heads/${gw.integrationBranch}`,
  ]);
  if (!aheadRes.ok) {
    setNeedsDecision(
      `Cannot inspect integration branch commits ahead of '${gw.baseRef}': ${gitResultErrorText(aheadRes)}`,
    );
    return finish();
  }
  const ahead = Number(aheadRes.stdout.trim()) || 0;
  if (ahead === 0) {
    const cleanup = cleanupManagedGoalWorktree(
      project,
      gw.integrationPath,
      gw.integrationBranch,
      {
        sharedDirectories: gw.sharedDirectories || [],
        goalId: goal.goalId,
        excludeEntries: gw.excludeEntries || [],
      },
    );
    gw.status = "no_changes";
    gw.mergeStatus = "no_changes";
    gw.mainMerged = false;
    gw.mergedAt = null;
    gw.mergeCommit = "";
    gw.cleaned = cleanup.ok;
    gw.cleanedAt = now;
    const cleanupWarning = cleanup.ok
      ? ""
      : redactGoalText(
          `Worktree cleanup failed: ${cleanup.warning || "unknown cleanup failure"}; worktree/branch preserved for manual inspection.`,
          1000,
        );
    gw.error = cleanupWarning;
    if (!cleanup.ok) appendUniqueGoalWorktreeWarnings(gw, [cleanupWarning]);
    changed = true;
    return finish();
  }
  if (gw.mergeToMain !== true) {
    gw.status = "awaiting_merge";
    gw.mergeStatus = "awaiting_merge";
    gw.mainMerged = false;
    gw.error = "";
    gw.updatedAt = now;
    changed = true;
    return finish();
  }
  const allTasksDone = (Array.isArray(goal.tasks) ? goal.tasks : []).every(
    (task) => task.status === "done",
  );
  if (!allTasksDone) {
    setNeedsDecision(
      `Integration branch '${gw.integrationBranch}' has commits ahead of '${gw.baseRef}' but the Goal has unresolved tasks; integration worktree/branch preserved and main was not modified.`,
    );
    return finish();
  }
  const mainBranch = runGitCommand(project, [
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);
  if (!mainBranch.ok || mainBranch.stdout.trim() !== gw.baseRef) {
    setNeedsDecision(
      `Main workspace is on branch '${
        mainBranch.stdout.trim() || "unknown"
      }', expected '${gw.baseRef}'; integration branch preserved and main was not modified.`,
    );
    return finish();
  }
  const mainStatus = runGitCommand(project, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  if (!mainStatus.ok || mainStatus.stdout.trim()) {
    setNeedsDecision(
      `Main workspace is not clean; integration branch '${gw.integrationBranch}' preserved and main was not modified.`,
    );
    return finish();
  }
  const merge = runGitWithIdentity(project, [
    "merge",
    "--no-ff",
    "--no-edit",
    gw.integrationBranch,
  ]);
  if (!merge.ok) {
    runGitCommand(project, ["merge", "--abort"]);
    setNeedsDecision(
      `Merge conflict merging integration branch '${gw.integrationBranch}' into '${gw.baseRef}': ${gitResultErrorText(merge)}`,
    );
    return finish();
  }
  const mainHead = runGitCommand(project, ["rev-parse", "HEAD"]);
  gw.mainMerged = true;
  gw.mainMergedAt = now;
  gw.mainMergeCommit = mainHead.ok ? mainHead.stdout.trim() : "";
  gw.mergeCommit = gw.mainMergeCommit;
  gw.mergedAt = now;
  gw.mergeStatus = "merged";
  gw.status = "merged";
  gw.error = "";
  const cleanup = cleanupManagedGoalWorktree(
    project,
    gw.integrationPath,
    gw.integrationBranch,
    {
      sharedDirectories: gw.sharedDirectories || [],
      goalId: goal.goalId,
      excludeEntries: gw.excludeEntries || [],
    },
  );
  gw.cleaned = cleanup.ok;
  gw.cleanedAt = now;
  if (!cleanup.ok) {
    const cleanupWarning = redactGoalText(
      `Worktree cleanup failed after main merge (mainMerged=${Boolean(gw.mainMerged)}, mergeStatus=${gw.mergeStatus}): ${cleanup.warning || "unknown cleanup failure"}; worktree/branch preserved for manual inspection.`,
      1000,
    );
    appendUniqueGoalWorktreeWarnings(gw, [cleanupWarning]);
    gw.error = cleanupWarning;
  }
  changed = true;
  return finish();
}

function buildGoalFinalSummary(goal, status) {
  const counts = goalTaskCounts(goal.tasks);
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${key}=${count}`);
  return `Goal ${goal.goalId} ${status} (${parts.join(", ")})`;
}

function buildGoalFinalWakePrompt(goal, finalStatus = goal.status) {
  const report = buildGoalReport(goal, {
    final: true,
    status: finalStatus,
  });
  const lines = [
    "[aiswitch-collab] Goal final completion event — this is not a new user task.",
    `Goal ${report.goalId} (${report.title}) finished with status: ${report.status}.`,
    `Objective: ${report.objective}`,
    `Deadline: ${report.deadline || "none"}`,
    `Task counts: ${Object.entries(report.taskCounts || {})
      .map(([key, count]) => `${key}=${count}`)
      .join(", ")}`,
    "Tasks:",
  ];
  for (const task of report.tasks || []) {
    const detail = truncateText(task.error || task.summary || "", 200);
    const extra = [];
    if (detail) extra.push(detail);
    if (task.decision?.reason) extra.push(`decision: ${task.decision.reason}`);
    if (task.blockedReason) extra.push(`blocked: ${task.blockedReason}`);
    const stages = [];
    if (task.phase) stages.push(`phase=${task.phase}`);
    if (Number.isInteger(task.round)) stages.push(`round=${task.round}`);
    if (task.verification?.verdict) {
      stages.push(`verify=${task.verification.verdict}`);
    }
    if (task.review?.verdict) stages.push(`review=${task.review.verdict}`);
    lines.push(
      `- ${task.taskId} [${task.role}/${task.tier}] ${task.status}${stages.length ? ` (${stages.join(", ")})` : ""}${extra.length ? ` — ${extra.join("; ")}` : ""}${task.logPath ? ` (log: ${task.logPath})` : ""}`,
    );
  }
  if ((report.verification || []).length > 0) {
    lines.push(
      `Verification: ${report.verification
        .map((item) => `${item.taskId}=${item.verdict || item.status || "-"}`)
        .join(", ")}`,
    );
  }
  if ((report.review || []).length > 0) {
    lines.push(
      `Review: ${report.review
        .map((item) => `${item.taskId}=${item.verdict || item.status || "-"}`)
        .join(", ")}`,
    );
  }
  if ((report.blocked || []).length > 0) {
    lines.push(
      `Blocked: ${report.blocked
        .map((item) => `${item.taskId} (${item.reason})`)
        .join("; ")}`,
    );
  }
  if ((report.needsDecision || []).length > 0) {
    lines.push(
      `Needs decision: ${report.needsDecision
        .map((item) => `${item.taskId} (${item.reason})`)
        .join("; ")}`,
    );
  }
  if ((report.nextSteps || []).length > 0) {
    lines.push("Next steps:");
    for (const step of report.nextSteps) lines.push(`- ${step}`);
  }
  if ((report.unverified || []).length > 0) {
    lines.push(
      `Unverified: ${report.unverified
        .map((item) => `${item.taskId} (${item.reason})`)
        .join("; ")}`,
    );
  }
  lines.push(
    `Worktree: enabled=${Boolean(report.worktree.enabled)} status=${report.worktree.status || "-"} mergeStatus=${report.worktree.mergeStatus || "-"} mainMerged=${Boolean(report.worktree.mainMerged)}`,
  );
  lines.push(
    `Wake: status=${report.wake.status}${report.wake.error ? ` error=${report.wake.error}` : ""}`,
  );
  lines.push(
    `Shutdown: enabled=${Boolean(report.shutdown.enabled)} authorized=${Boolean(report.shutdown.authorized)} status=${report.shutdown.status}`,
  );
  if (goal.summary) lines.push(`Summary: ${goal.summary}`);
  lines.push(
    "Report the final Goal status and task summary to the user. Do not treat this as a new user request and do not start new Goal tasks automatically.",
  );
  return lines.join("\n");
}

function sendGoalFinalWake(project, goal, finalStatus = goal.status) {
  if (
    goal.wakeFinishedAt ||
    ["success", "failed", "unavailable", "skipped"].includes(goal.wakeStatus)
  ) {
    return { woken: false, wakeStatus: goal.wakeStatus || "skipped" };
  }
  const main =
    goal.mainAgent && goal.mainSessionId
      ? { agent: goal.mainAgent, sessionId: goal.mainSessionId }
      : detectMainAgent(process.env);
  const finishedAt = new Date().toISOString();
  if (!main?.agent || !main?.sessionId) {
    goal.wakeStatus = "unavailable";
    goal.wakeAgent = main?.agent || "";
    goal.wakeError = "Main agent session not detected for Goal final wake.";
    goal.wakeFinishedAt = finishedAt;
    goal.updatedAt = finishedAt;
    return { woken: false, wakeStatus: "unavailable" };
  }
  let wake;
  try {
    wake = runWakeWithPrompt(
      {
        agent: main.agent,
        sessionId: main.sessionId,
        prompt: buildGoalFinalWakePrompt(goal, finalStatus),
        cwd: project,
      },
      process.env,
    );
  } catch (error) {
    wake = { ok: false, error: error?.message || String(error) };
  }
  goal.wakeStatus = wake.ok ? "success" : "failed";
  goal.wakeAgent = main.agent;
  goal.wakeError = wake.ok
    ? ""
    : truncateText(wake.error || "Wake command failed", 1000);
  goal.wakeFinishedAt = finishedAt;
  goal.updatedAt = finishedAt;
  return { woken: true, wakeStatus: goal.wakeStatus, wakeError: goal.wakeError };
}

function finalizeGoalLocked(project, state, goal, status, nowMs) {
  const now = new Date().toISOString();
  const worktreeResult = finalizeGoalWorktreeMain(project, goal, status, now);
  const effectiveStatus = worktreeResult.status || status;
  if (
    !goal.shutdown &&
    !(
      goal.stopPolicy?.shutdown === true &&
      Boolean(goal.shutdownAuthorizedAt)
    )
  ) {
    const enabled = goal.stopPolicy?.shutdown === true;
    const authorized = Boolean(goal.shutdownAuthorizedAt);
    goal.shutdown = {
      enabled,
      authorized,
      authorizedAt: goal.shutdownAuthorizedAt || null,
      status: !enabled ? "not_requested" : "not_authorized",
      requestedAt: null,
      finishedAt: null,
      error: "",
      platform: process.platform,
      program: "",
      args: [],
      dryRun: false,
    };
  }
  const wakeAlreadyAttempted =
    Boolean(goal.wakeFinishedAt) ||
    ["success", "failed", "unavailable", "skipped"].includes(goal.wakeStatus);
  if (!wakeAlreadyAttempted) {
    // Persist a finalize intent + wake claim before running the wake command.
    // Keep status "running" until the wake returns so observers never see a
    // terminal Goal before its single final wake has completed; if the process
    // dies mid-wake, resume sees finalizePendingStatus and completes without
    // sending a duplicate wake.
    goal.finalizePendingStatus = effectiveStatus;
    goal.wakeStatus = "pending";
    goal.finalWakeClaimedAt = now;
    goal.updatedAt = now;
    writeGoalState(project, state);
    sendGoalFinalWake(project, goal, effectiveStatus);
  }
  goal.status = effectiveStatus;
  goal.finishedAt = now;
  goal.updatedAt = new Date().toISOString();
  goal.stopping = false;
  delete goal.finalizePendingStatus;
  goal.summary = buildGoalFinalSummary(goal, effectiveStatus);
  goal.finalReport = buildGoalReport(goal, { final: true });
  // Persist terminal state and the complete report before any optional
  // shutdown attempt.
  writeGoalState(project, state);
  try {
    maybeRunGoalShutdown(project, state, goal);
  } catch {}
  return goal;
}

function goalEntryDispatchAllowed(project, goalId, nowMs = Date.now()) {
  if (!goalId) return true;
  const result = readGoalState(project);
  if (!result.ok) return false;
  const goal = result.state.goals.find((item) => item.goalId === goalId);
  if (!goal || goal.status !== "running") return false;
  if (goal.deadline) {
    const deadlineMs = Date.parse(goal.deadline);
    if (Number.isFinite(deadlineMs) && nowMs >= deadlineMs) return false;
  }
  return true;
}

async function advanceGoalLocked(project, state, goal, nowMs = Date.now()) {
  let changed = false;
  if (GOAL_TERMINAL_STATUSES.has(goal.status) || goal.status !== "running") {
    return { changed: false, goal };
  }
  if (goal.finalizePendingStatus) {
    if (!goal.wakeFinishedAt) {
      goal.wakeStatus = "failed";
      goal.wakeError =
        "Final wake was interrupted before completion; not retried to avoid duplicate wake.";
      goal.wakeFinishedAt = new Date().toISOString();
    }
    finalizeGoalLocked(
      project,
      state,
      goal,
      goal.finalizePendingStatus,
      nowMs,
    );
    return { changed: true, goal };
  }
  const worktreeEnabled = goalWorktreeEnabled(goal);
  let worktreeReady = true;
  if (worktreeEnabled) {
    ensureGoalWorktreeRuntime(goal, new Date().toISOString());
    const worktreeValidation = validateGoalWorktreeCheckout(
      goal.worktree.integrationPath,
      goal.worktree.integrationBranch,
    );
    if (!worktreeValidation.ok) {
      worktreeReady = false;
      goal.worktree.status = "needs_decision";
      goal.worktree.mergeStatus = "needs_decision";
      goal.worktree.error = redactGoalText(
        `Integration worktree is missing or corrupt: ${worktreeValidation.reason}`,
        1000,
      );
      goal.worktree.updatedAt = new Date().toISOString();
      changed = true;
    }
  }
  reconcileQueue(project);
  let pendingDispatchTried = false;
  for (let pass = 0; pass < 25; pass += 1) {
    const now = new Date().toISOString();
    const queueEntries = readQueueEntries(project);
    for (const task of goal.tasks) {
      if (syncGoalTaskFromQueue(project, goal, task, queueEntries, now)) {
        changed = true;
      }
    }
    for (const task of goal.tasks) {
      if (updateGoalTaskWorktreeLifecycle(task, now)) changed = true;
    }
    if (worktreeEnabled && syncGoalWorktreeActiveFields(goal, now)) {
      changed = true;
    }
    if (propagateGoalBlocked(goal, now)) changed = true;

    const currentNowMs = Math.max(nowMs, Date.now());
    const deadline = applyGoalDeadlinePolicy(
      project,
      goal,
      readQueueEntries(project),
      currentNowMs,
      now,
    );
    if (deadline.queueChanged || deadline.taskChanged) changed = true;
    if (deadline.expired) {
      if (deadline.stillRunning) {
        goal.updatedAt = now;
        writeGoalState(project, state);
        return { changed: true, goal };
      }
      // Final resync before writing the terminal deadline snapshot.
      const finalNow = new Date().toISOString();
      const latestEntries = readQueueEntries(project);
      for (const task of goal.tasks) {
        if (GOAL_TASK_TERMINAL_STATUSES.has(task.status)) continue;
        if (syncGoalTaskFromQueue(project, goal, task, latestEntries, finalNow)) {
          changed = true;
        }
      }
      // A final resync may advance an auto task to a pending stage (for example
      // verifier PASS -> reviewing pending with no queue entry yet). Re-apply
      // the deadline pending policy so deadline_reached never leaves such a
      // task pending without a decision/block marker.
      const deadlineAfterResync = applyGoalDeadlinePolicy(
        project,
        goal,
        readQueueEntries(project),
        currentNowMs,
        finalNow,
      );
      if (deadlineAfterResync.queueChanged || deadlineAfterResync.taskChanged) {
        changed = true;
      }
      const finalEntries = readQueueEntries(project);
      const stillRunningNow = goal.tasks.some((task) => {
        if (task.status !== "running") return false;
        const entry = goalQueueEntryForTask(goal, task, finalEntries);
        return !entry || entry.status === "running";
      });
      if (stillRunningNow) {
        goal.updatedAt = finalNow;
        writeGoalState(project, state);
        return { changed: true, goal };
      }
      finalizeGoalLocked(project, state, goal, "deadline_reached", currentNowMs);
      return { changed: true, goal };
    }

    const entriesNow = readQueueEntries(project);
    let readyTasks = goal.tasks.filter((task) => {
      if (task.status !== "pending" || task.queueId) return false;
      if ((task.phase || "implementation") !== "implementation") return false;
      if (goalQueueEntryForTask(goal, task, entriesNow)) return false;
      const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
      return deps.every((depId) => goalTaskById(goal, depId)?.status === "done");
    });
    let conflictWaitsNow = [];
    if (worktreeEnabled) {
      if (!worktreeReady) {
        readyTasks = [];
      } else {
        const lanes = goalWorktreeEffectiveParallelism(goal);
        const readyTaskIds = new Set(readyTasks.map((task) => task.taskId));
        const activeTasks = goal.tasks.filter(
          (task) =>
            goalTaskHasActiveWorktree(task) &&
            !readyTaskIds.has(task.taskId),
        );
        const availableSlots = Math.max(0, lanes - activeTasks.length);
        const selected = [];
        for (const task of readyTasks) {
          if (selected.length >= availableSlots) break;
          let conflict = null;
          let conflictingTask = null;
          for (const other of [...activeTasks, ...selected]) {
            if (other.taskId === task.taskId) continue;
            const detail = goalAllowedPathsConflictDetail(
              task.allowedPaths || [],
              other.allowedPaths || [],
            );
            if (detail.conflict) {
              conflict = detail;
              conflictingTask = other;
              break;
            }
          }
          if (conflict) {
            conflictWaitsNow.push({
              taskId: task.taskId,
              waitingForTaskId: conflictingTask.taskId,
              reason: conflict.reason,
              pathA: conflict.pathA,
              pathB: conflict.pathB,
              recordedAt: now,
            });
            continue;
          }
          selected.push(task);
        }
        readyTasks = selected;
      }
      const waitsSignature = (list) =>
        (Array.isArray(list) ? list : [])
          .map((wait) => [
            wait?.taskId || "",
            wait?.waitingForTaskId || "",
            wait?.reason || "",
          ])
          .map((parts) => parts.join("|"))
          .join(";");
      if (
        waitsSignature(goal.worktree.conflictWaits) !==
        waitsSignature(conflictWaitsNow)
      ) {
        goal.worktree.conflictWaits = conflictWaitsNow;
        goal.worktree.updatedAt = now;
        changed = true;
      }
    }
    let enqueuedAny = false;
    for (const task of readyTasks) {
      if (worktreeEnabled) {
        const ensured = ensureGoalTaskWorktree(project, goal, task, now);
        if (ensured.changed) changed = true;
        if (!ensured.ok) {
          if (propagateGoalBlocked(goal, now)) changed = true;
          continue;
        }
      }
      const result = enqueueGoalTask(project, goal, task, entriesNow, now);
      if (result.changed) changed = true;
      if (result.created) enqueuedAny = true;
      if (result.error) changed = true;
    }
    const phaseEntriesNow = readQueueEntries(project);
    for (const task of goal.tasks) {
      if (!goalTaskUsesAutoStages(task)) continue;
      if (GOAL_TASK_TERMINAL_STATUSES.has(task.status)) continue;
      if (task.status !== "pending" || task.blockedReason) continue;
      const expectedPhase = goalTaskExpectedEntryPhase(task);
      if (!expectedPhase || expectedPhase === "implementation") continue;
      if (goalQueueEntryForTask(goal, task, phaseEntriesNow)) continue;
      if (worktreeEnabled) {
        if (!worktreeReady) continue;
        if (!task.worktree || task.worktree.status !== "active") {
          markGoalTaskWorktreeDecision(
            task,
            `Task worktree is missing for task '${task.taskId}' before ${task.phase} stage.`,
            now,
            { source: "worktree" },
          );
          changed = true;
          if (propagateGoalBlocked(goal, now)) changed = true;
          continue;
        }
      }
      const result = enqueueGoalGeneratedTask(
        project,
        goal,
        task,
        phaseEntriesNow,
        now,
      );
      if (result.changed) changed = true;
      if (result.created) enqueuedAny = true;
      if (result.error) changed = true;
    }
    if (propagateGoalBlocked(goal, now)) changed = true;
    if (worktreeEnabled && syncGoalWorktreeActiveFields(goal, now)) {
      changed = true;
    }
    const pendingGoalEntries = readQueueEntries(project).filter(
      (entry) =>
        entry.goalId === goal.goalId &&
        entry.status === "pending" &&
        !entry.cancelRequested &&
        !entry.goalDeadlineKept &&
        !entry.blocked,
    );
    const shouldDispatch =
      enqueuedAny || (pendingGoalEntries.length > 0 && !pendingDispatchTried);
    if (shouldDispatch) {
      if (enqueuedAny) {
        goal.updatedAt = now;
        writeGoalState(project, state);
      }
      await dispatchQueue(project, { skipGoalAdvance: true });
      if (enqueuedAny || pendingGoalEntries.length > 0) {
        pendingDispatchTried = true;
      }
      continue;
    }
    break;
  }

  const finalNow = new Date().toISOString();
  const terminal = goal.tasks.every((task) =>
    GOAL_TASK_TERMINAL_STATUSES.has(task.status),
  );
  if (terminal) {
    const allDone = goal.tasks.every((task) => task.status === "done");
    finalizeGoalLocked(
      project,
      state,
      goal,
      allDone ? "completed" : "completed_with_issues",
      Math.max(nowMs, Date.now()),
    );
    return { changed: true, goal };
  }
  if (changed) {
    goal.updatedAt = finalNow;
    writeGoalState(project, state);
  }
  return { changed, goal };
}

async function drainPendingGoalAdvances(project) {
  for (let pass = 0; pass < 3; pass += 1) {
    const pending = readPendingGoalAdvances(project);
    if (pending.length === 0) return { ok: true, drained: pass };
    const stateResult = readGoalState(project);
    if (stateResult.ok) {
      for (const entry of pending) {
        const goal = stateResult.state.goals.find(
          (item) => item.goalId === entry.goalId,
        );
        if (!goal || goal.status !== "running") {
          clearPendingGoalAdvance(project, entry.goalId);
        }
      }
    }
    if (readPendingGoalAdvances(project).length === 0) {
      return { ok: true, drained: pass };
    }
    const result = await advanceRunningGoals(project, {
      fromDrain: true,
      lockMaxAttempts: 250,
    });
    if (!result.ok) return result;
    if (result.lockFailures > 0) {
      return {
        ok: true,
        pending: readPendingGoalAdvances(project).length,
        lockFailures: result.lockFailures,
      };
    }
  }
  return { ok: true, pending: readPendingGoalAdvances(project).length };
}

async function advanceRunningGoals(project, options = {}) {
  const initial = readGoalState(project);
  if (!initial.ok) return { ok: false, code: initial.code, error: initial.error };
  if (initial.state.goals.some((goal) => goal.shutdown?.status === "pending")) {
    const recoveryLock = acquireGoalLock(project, { maxAttempts: 750 });
    if (recoveryLock) {
      try {
        const loaded = readGoalState(project);
        if (loaded.ok) {
          let recovered = false;
          const recoveryNow = new Date().toISOString();
          for (const goal of loaded.state.goals) {
            if (recoverPendingGoalShutdown(goal, recoveryNow)) {
              recovered = true;
            }
          }
          if (recovered) writeGoalState(project, loaded.state);
        }
      } finally {
        releaseGoalLock(recoveryLock);
      }
    }
  }
  const runningIds = initial.state.goals
    .filter((goal) => goal.status === "running")
    .map((goal) => goal.goalId);
  if (runningIds.length === 0) {
    for (const entry of readPendingGoalAdvances(project)) {
      clearPendingGoalAdvance(project, entry.goalId);
    }
    return { ok: true, advanced: 0, lockFailures: 0, pending: 0 };
  }
  let advanced = 0;
  let lockFailures = 0;
  for (const goalId of runningIds) {
    const lockFile = acquireGoalLock(project, {
      maxAttempts: Number(options.lockMaxAttempts) || 1000,
    });
    if (!lockFile) {
      markPendingGoalAdvance(project, goalId);
      lockFailures += 1;
      continue;
    }
    const lockAcquiredAt = Date.now();
    try {
      const loaded = readGoalState(project);
      if (!loaded.ok) continue;
      const goal = loaded.state.goals.find((item) => item.goalId === goalId);
      if (!goal || goal.status !== "running") {
        clearPendingGoalAdvance(project, goalId, lockAcquiredAt);
        continue;
      }
      await advanceGoalLocked(project, loaded.state, goal, Date.now());
      clearPendingGoalAdvance(project, goalId, lockAcquiredAt);
      advanced += 1;
    } finally {
      releaseGoalLock(lockFile);
    }
  }
  const remaining = readPendingGoalAdvances(project);
  if (!options.fromDrain && lockFailures === 0 && remaining.length > 0) {
    await drainPendingGoalAdvances(project);
  }
  return {
    ok: true,
    advanced,
    lockFailures,
    pending: readPendingGoalAdvances(project).length,
  };
}

async function goalStartCommand(project, key, args, options = {}) {
  const goalId = (
    pickArg(args, "--goal-id", "") ||
    pickArg(args, "--id", "") ||
    pickArg(args, "--goal", "")
  ).trim();
  if (!goalId) {
    printJson(
      goalFailure("GOAL_ID_REQUIRED", "goal start requires --goal-id <goal-id>.", {
        project,
        projectKey: key,
      }),
    );
    return 2;
  }
  if (options.allowStart === false && hasFlag(args, "--allow-shutdown")) {
    printJson(
      goalFailure(
        "GOAL_ALLOW_SHUTDOWN_ONLY_FOR_START",
        "goal advance does not accept --allow-shutdown; use goal start --allow-shutdown to authorize shutdown.",
        { project, projectKey: key, goalId },
      ),
    );
    return 2;
  }
  const parallelismFlagPresent = hasOptionArg(args, "--parallelism");
  if (options.allowStart === false && parallelismFlagPresent) {
    printJson(
      goalFailure(
        "GOAL_PARALLELISM_ONLY_FOR_START",
        "goal advance does not accept --parallelism; use goal start --parallelism auto|1|2|3 to override worktree parallelism.",
        { project, projectKey: key, goalId },
      ),
    );
    return 2;
  }
  let requestedParallelismOverride = null;
  if (parallelismFlagPresent) {
    const rawParallelism = String(readOptionArg(args, "--parallelism") ?? "")
      .trim()
      .toLowerCase();
    if (rawParallelism === "auto") {
      requestedParallelismOverride = "auto";
    } else if (/^[123]$/.test(rawParallelism)) {
      requestedParallelismOverride = Number(rawParallelism);
    } else {
      printJson(
        goalFailure(
          "INVALID_GOAL_PARALLELISM",
          "--parallelism must be auto or an integer from 1 to 3.",
          {
            project,
            projectKey: key,
            goalId,
            parallelism: rawParallelism,
          },
        ),
      );
      return 2;
    }
  }
  const lockFile = acquireGoalLock(project);
  if (!lockFile) {
    if (options.allowStart === false && goalId) {
      markPendingGoalAdvance(project, goalId);
    }
    printJson(
      goalFailure("GOAL_LOCK_BUSY", "Another Goal operation is in progress for this project.", {
        project,
        projectKey: key,
        goalId,
      }),
    );
    return 2;
  }
  try {
    const stateResult = readGoalState(project);
    if (!stateResult.ok) {
      printJson({ ...stateResult, project, projectKey: key, goalId });
      return 2;
    }
    const state = stateResult.state;
    const goal = state.goals.find((item) => item.goalId === goalId);
    if (!goal) {
      printJson(
        goalFailure("GOAL_NOT_FOUND", `Goal not found: ${goalId}`, {
          project,
          projectKey: key,
          goalId,
        }),
      );
      return 2;
    }
    if (recoverPendingGoalShutdown(goal, new Date().toISOString())) {
      writeGoalState(project, state);
    }
    if (GOAL_TERMINAL_STATUSES.has(goal.status)) {
      printJson(
        goalFailure(
          "GOAL_ALREADY_FINISHED",
          `Goal '${goalId}' is already ${goal.status}; it cannot be started again.`,
          {
            project,
            projectKey: key,
            goalId,
            status: goal.status,
          },
        ),
      );
      return 2;
    }
    if (goal.status === "active" && options.allowStart === false) {
      printJson(
        goalFailure(
          "GOAL_NOT_STARTED",
          `Goal '${goalId}' is active; use goal start to start it before goal advance.`,
          {
            project,
            projectKey: key,
            goalId,
            status: goal.status,
          },
        ),
      );
      return 2;
    }
    const otherRunning = state.goals.find(
      (item) => item.goalId !== goalId && item.status === "running",
    );
    if (otherRunning) {
      printJson(
        goalFailure(
          "GOAL_RUNNING_CONFLICT",
          `Another Goal is already running for this project: ${otherRunning.goalId}.`,
          {
            project,
            projectKey: key,
            goalId,
            runningGoalId: otherRunning.goalId,
          },
        ),
      );
      return 2;
    }
    const now = new Date().toISOString();
    let changed = false;
    if (requestedParallelismOverride !== null && !goalWorktreeEnabled(goal)) {
      printJson(
        goalFailure(
          "WORKTREE_NOT_ENABLED",
          "--parallelism requires a worktree-enabled Goal.",
          { project, projectKey: key, goalId },
        ),
      );
      return 2;
    }
    if (goalWorktreeEnabled(goal)) {
      if (ensureGoalWorktreeRuntime(goal, now)) changed = true;
      if (requestedParallelismOverride !== null) {
        goal.worktree.parallelismOverride = requestedParallelismOverride;
        goal.worktree.requestedParallelism = requestedParallelismOverride;
        goal.worktree.effectiveParallelism =
          requestedParallelismOverride === "auto"
            ? 3
            : requestedParallelismOverride;
        goal.worktree.updatedAt = now;
        goal.updatedAt = now;
        changed = true;
      }
      const preflight = ensureGoalWorktreePreflight(project, goal, now);
      if (preflight.changed) changed = true;
      if (!preflight.ok) {
        if (preflight.changed) writeGoalState(project, state);
        printJson(
          goalFailure(
            preflight.code || "WORKTREE_PREFLIGHT_FAILED",
            preflight.error || "Worktree preflight failed.",
            {
              project,
              projectKey: key,
              goalId,
              worktree: goalReportWorktree(goal),
            },
          ),
        );
        return 2;
      }
    }
    if (
      hasFlag(args, "--allow-shutdown") &&
      !goal.shutdownAuthorizedAt
    ) {
      goal.shutdownAuthorizedAt = now;
      goal.updatedAt = now;
      changed = true;
    }
    if (goal.status !== "running") {
      goal.status = "running";
      goal.startedAt = goal.startedAt || now;
      goal.updatedAt = now;
      changed = true;
    }
    const main = detectMainAgent(process.env);
    if (main?.agent && main?.sessionId) {
      if (!goal.mainAgent) {
        goal.mainAgent = main.agent;
        changed = true;
      }
      if (!goal.mainSessionId) {
        goal.mainSessionId = main.sessionId;
        changed = true;
      }
    }
    if (changed) writeGoalState(project, state);
    await advanceGoalLocked(project, state, goal, Date.now());
    writeGoalState(project, state);
    printJson({
      ok: true,
      project,
      projectKey: key,
      goalId: goal.goalId,
      status: goal.status,
      deadline: goal.deadline ?? null,
      deadlineMode: goalDeadlineMode(goal),
      taskCount: goal.tasks.length,
      taskCounts: goalTaskCounts(goal.tasks),
      tasks: goal.tasks.map(goalTaskSummary),
      shutdownAuthorizedAt: goal.shutdownAuthorizedAt || null,
      goal,
      message:
        goal.status === "running"
          ? "Goal is running; ready tasks are queued and dispatched automatically."
          : `Goal reached terminal status: ${goal.status}.`,
    });
    return 0;
  } finally {
    releaseGoalLock(lockFile);
    await drainPendingGoalAdvances(project);
  }
}

async function goalDecisionCommand(project, key, args) {
  const goalId = (
    pickArg(args, "--goal-id", "") ||
    pickArg(args, "--id", "") ||
    pickArg(args, "--goal", "")
  ).trim();
  if (!goalId) {
    printJson(
      goalFailure("GOAL_ID_REQUIRED", "goal decision requires --goal-id <goal-id>.", {
        project,
        projectKey: key,
      }),
    );
    return 2;
  }
  const taskId = (
    pickArg(args, "--task-id", "") ||
    pickArg(args, "--task", "")
  ).trim();
  if (!taskId) {
    printJson(
      goalFailure("GOAL_TASK_ID_REQUIRED", "goal decision requires --task-id <taskId>.", {
        project,
        projectKey: key,
        goalId,
      }),
    );
    return 2;
  }
  const reason = String(pickArg(args, "--reason", "") || "").trim();
  if (!reason) {
    printJson(
      goalFailure("GOAL_DECISION_REASON_REQUIRED", "goal decision requires --reason <text>.", {
        project,
        projectKey: key,
        goalId,
        taskId,
      }),
    );
    return 2;
  }
  const lockFile = acquireGoalLock(project);
  if (!lockFile) {
    printJson(
      goalFailure("GOAL_LOCK_BUSY", "Another Goal operation is in progress for this project.", {
        project,
        projectKey: key,
        goalId,
      }),
    );
    return 2;
  }
  try {
    const stateResult = readGoalState(project);
    if (!stateResult.ok) {
      printJson({ ...stateResult, project, projectKey: key, goalId });
      return 2;
    }
    const state = stateResult.state;
    const goal = state.goals.find((item) => item.goalId === goalId);
    if (!goal) {
      printJson(
        goalFailure("GOAL_NOT_FOUND", `Goal not found: ${goalId}`, {
          project,
          projectKey: key,
          goalId,
        }),
      );
      return 2;
    }
    if (recoverPendingGoalShutdown(goal, new Date().toISOString())) {
      writeGoalState(project, state);
    }
    if (GOAL_TERMINAL_STATUSES.has(goal.status)) {
      printJson(
        goalFailure(
          "GOAL_ALREADY_FINISHED",
          `Goal '${goalId}' is already ${goal.status}; decisions cannot be recorded.`,
          { project, projectKey: key, goalId, status: goal.status },
        ),
      );
      return 2;
    }
    const task = goalTaskById(goal, taskId);
    if (!task) {
      printJson(
        goalFailure("GOAL_TASK_NOT_FOUND", `Goal task not found: ${taskId}`, {
          project,
          projectKey: key,
          goalId,
          taskId,
        }),
      );
      return 2;
    }
    if (task.status !== "pending" && task.status !== "blocked") {
      printJson(
        goalFailure(
          "INVALID_GOAL_TASK_STATE",
          `Goal task '${taskId}' is ${task.status}; only pending or blocked tasks can be marked needs_decision.`,
          {
            project,
            projectKey: key,
            goalId,
            taskId,
            status: task.status,
          },
        ),
      );
      return 2;
    }
    const now = new Date().toISOString();
    let queueEntries = reconcileQueue(project);
    const entry = goalQueueEntryForTask(goal, task, queueEntries);
    if (entry?.status === "running") {
      printJson(
        goalFailure(
          "INVALID_GOAL_TASK_STATE",
          `Goal task '${taskId}' already has a running queue task; wait for it or cancel it first.`,
          {
            project,
            projectKey: key,
            goalId,
            taskId,
            status: "running",
          },
        ),
      );
      return 2;
    }
    if (entry && entry.status === "pending") {
      entry.status = "cancelled";
      entry.cancelRequested = true;
      entry.cancelledAt = entry.cancelledAt || now;
      entry.finishedAt = now;
      entry.updatedAt = now;
      entry.blocked = false;
      entry.blockedReason = "";
      writeQueueEntries(project, queueEntries);
    }
    task.status = "needs_decision";
    task.phase = "needs_decision";
    task.decision = { required: true, reason, recordedAt: now };
    task.skipReason = reason;
    task.finishedAt = now;
    task.updatedAt = now;
    for (const other of goal.tasks) {
      if (
        other.taskId !== taskId &&
        Array.isArray(other.dependsOn) &&
        other.dependsOn.includes(taskId) &&
        (other.status === "pending" || other.status === "blocked")
      ) {
        other.status = "blocked";
        other.phase = "blocked";
        other.blockedReason = `Depends on ${taskId} which needs a decision: ${reason}`;
        other.finishedAt = now;
        other.updatedAt = now;
      }
    }
    goal.updatedAt = now;
    if (goal.status === "running") {
      writeGoalState(project, state);
      await advanceGoalLocked(project, state, goal, Date.now());
      writeGoalState(project, state);
    } else {
      propagateGoalBlocked(goal, now);
      writeGoalState(project, state);
    }
    printJson({
      ok: true,
      project,
      projectKey: key,
      goalId,
      taskId,
      status: task.status,
      decision: task.decision,
      skipReason: task.skipReason,
      goalStatus: goal.status,
      taskCounts: goalTaskCounts(goal.tasks),
      task,
      goal,
    });
    return 0;
  } finally {
    releaseGoalLock(lockFile);
    await drainPendingGoalAdvances(project);
  }
}

function goalReportCommand(project, key, args) {
  const goalId = (
    pickArg(args, "--goal-id", "") ||
    pickArg(args, "--id", "") ||
    pickArg(args, "--goal", "")
  ).trim();
  if (!goalId) {
    printJson(
      goalFailure("GOAL_ID_REQUIRED", "goal report requires --goal-id <goal-id>.", {
        project,
        projectKey: key,
      }),
    );
    return 2;
  }
  const rawFormat = String(pickArg(args, "--format", "json") || "json")
    .trim()
    .toLowerCase();
  const format =
    rawFormat === "md" ? "markdown" : rawFormat;
  if (!["json", "markdown", "text"].includes(format)) {
    printJson(
      goalFailure(
        "INVALID_GOAL_REPORT_FORMAT",
        `Unsupported report format '${rawFormat}'. Use json, markdown, or text.`,
        { project, projectKey: key, goalId, format: rawFormat },
      ),
    );
    return 2;
  }
  // Pure read: no Goal lock, no state/queue/mailbox writes.
  const stateResult = readGoalState(project);
  if (!stateResult.ok) {
    printJson({ ...stateResult, project, projectKey: key, goalId });
    return 2;
  }
  const goal = stateResult.state.goals.find(
    (item) => item.goalId === goalId,
  );
  if (!goal) {
    printJson(
      goalFailure("GOAL_NOT_FOUND", `Goal not found: ${goalId}`, {
        project,
        projectKey: key,
        goalId,
      }),
    );
    return 2;
  }
  const report = buildGoalReport(goal, { final: GOAL_TERMINAL_STATUSES.has(goal.status) });
  if (format === "json") {
    printJson({
      ok: true,
      project,
      projectKey: key,
      goalId,
      format,
      report,
      ...report,
    });
    return 0;
  }
  const text =
    format === "markdown"
      ? formatGoalReportMarkdown(report)
      : renderGoalReportText(report);
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  return 0;
}

async function goalCommand(args) {
  const action = args[0] && !args[0].startsWith("-") ? args[0] : "";
  if (
    !action ||
    action === "help" ||
    args.includes("--help") ||
    args.includes("-h")
  ) {
    usage();
    return 0;
  }
  const project = normalizeProject(pickArg(args, "--project", process.cwd()));
  const key = projectKey(project);
  if (action === "report") {
    return goalReportCommand(project, key, args);
  }
  if (action === "start") {
    return await goalStartCommand(project, key, args, { allowStart: true });
  }
  if (action === "advance") {
    return await goalStartCommand(project, key, args, { allowStart: false });
  }
  if (action === "decision") {
    return await goalDecisionCommand(project, key, args);
  }
  if (action === "create") {
    const fileArg = pickArg(args, "--file", "").trim();
    if (!fileArg) {
      printJson(
        goalFailure("GOAL_FILE_REQUIRED", "goal create requires --file <spec.json>.", {
          project,
          projectKey: key,
        }),
      );
      return 2;
    }
    let rawSpec;
    try {
      rawSpec = fs.readFileSync(path.resolve(fileArg), "utf8");
    } catch (error) {
      printJson(
        goalFailure(
          "GOAL_SPEC_READ_FAILED",
          `Cannot read goal spec file ${fileArg}: ${error?.message || error}`,
          { project, projectKey: key },
        ),
      );
      return 2;
    }
    let parsedSpec;
    try {
      parsedSpec = JSON.parse(rawSpec);
    } catch (error) {
      printJson(
        goalFailure(
          "INVALID_GOAL_SPEC",
          `Goal spec is not valid JSON: ${error?.message || error}`,
          { project, projectKey: key },
        ),
      );
      return 2;
    }
    const validated = validateGoalSpec(parsedSpec);
    if (!validated.ok) {
      printJson({ ...validated, project, projectKey: key });
      return 2;
    }
    const spec = validated.spec;
    const specHash = goalSpecHash(spec);
    const lockFile = acquireGoalLock(project);
    if (!lockFile) {
      printJson(
        goalFailure(
          "GOAL_LOCK_BUSY",
          "Another Goal operation is in progress for this project.",
          { project, projectKey: key, goalId: spec.goalId },
        ),
      );
      return 2;
    }
    try {
      const stateResult = readGoalState(project);
      if (!stateResult.ok) {
        printJson({ ...stateResult, project, projectKey: key });
        return 2;
      }
      const state = stateResult.state;
      const existing = state.goals.find((goal) => goal.goalId === spec.goalId);
      if (existing) {
        if (existing.specHash === specHash) {
          printJson({
            ok: true,
            created: false,
            existing: true,
            project,
            projectKey: key,
            goalId: spec.goalId,
            specHash,
            status: existing.status,
            deadline: existing.deadline ?? null,
            deadlineMode: goalDeadlineMode(existing),
            taskCount: existing.tasks.length,
            tasks: existing.tasks.map(goalTaskSummary),
            worktree: goalReportWorktree(existing),
            message: "Goal already exists with identical spec.",
          });
          return 0;
        }
        printJson(
          goalFailure(
            "GOAL_CONFLICT",
            `Goal '${spec.goalId}' already exists with a different spec.`,
            {
              project,
              projectKey: key,
              goalId: spec.goalId,
              specHash,
              existingSpecHash: existing.specHash,
            },
          ),
        );
        return 2;
      }
      const now = new Date().toISOString();
      const goal = buildGoalRecord(spec, specHash, now);
      state.goals.push(goal);
      try {
        writeGoalState(project, state);
      } catch (error) {
        printJson(
          goalFailure(
            "GOAL_STATE_WRITE_FAILED",
            `Cannot write goal state: ${error?.message || error}`,
            { project, projectKey: key, goalId: spec.goalId },
          ),
        );
        return 2;
      }
      printJson({
        ok: true,
        created: true,
        existing: false,
        project,
        projectKey: key,
        goalId: goal.goalId,
        specHash,
        status: goal.status,
        deadline: goal.deadline,
        deadlineMode: goalDeadlineMode(goal),
        taskCount: goal.tasks.length,
        tasks: goal.tasks.map(goalTaskSummary),
        worktree: goalReportWorktree(goal),
        message:
          "Goal created in goal state only; no tasks were queued or dispatched.",
      });
      return 0;
    } finally {
      releaseGoalLock(lockFile);
      await drainPendingGoalAdvances(project);
    }
  }
  if (action === "list") {
    const stateResult = readGoalState(project);
    if (!stateResult.ok) {
      printJson({ ...stateResult, project, projectKey: key });
      return 2;
    }
    const goals = stateResult.state.goals.map(goalSummary);
    printJson({
      ok: true,
      project,
      projectKey: key,
      goalCount: goals.length,
      goals,
    });
    return 0;
  }
  if (action === "status") {
    const stateResult = readGoalState(project);
    if (!stateResult.ok) {
      printJson({ ...stateResult, project, projectKey: key });
      return 2;
    }
    const goals = stateResult.state.goals;
    const requestedGoalId = (
      pickArg(args, "--goal-id", "") ||
      pickArg(args, "--id", "") ||
      pickArg(args, "--goal", "")
    ).trim();
    let goal = null;
    if (requestedGoalId) {
      goal = goals.find((item) => item.goalId === requestedGoalId) || null;
      if (!goal) {
        printJson(
          goalFailure("GOAL_NOT_FOUND", `Goal not found: ${requestedGoalId}`, {
            project,
            projectKey: key,
            goalId: requestedGoalId,
          }),
        );
        return 2;
      }
    } else if (goals.length === 0) {
      printJson(
        goalFailure("GOAL_NOT_FOUND", "No goals found for this project.", {
          project,
          projectKey: key,
        }),
      );
      return 2;
    } else if (goals.length > 1) {
      printJson(
        goalFailure(
          "GOAL_ID_REQUIRED",
          "Multiple goals exist for this project; specify --goal-id <goal-id>.",
          { project, projectKey: key },
        ),
      );
      return 2;
    } else {
      goal = goals[0];
    }
    const safeGoal = sanitizeGoalForOutput(goal);
    if (!safeGoal.worktree) {
      safeGoal.worktree = goalReportWorktree(goal);
    }
    const tasks = Array.isArray(safeGoal.tasks) ? safeGoal.tasks : [];
    printJson({
      ok: true,
      project,
      projectKey: key,
      goalId: safeGoal.goalId,
      status: safeGoal.status,
      deadline: safeGoal.deadline ?? null,
      deadlineMode: goalDeadlineMode(goal),
      taskCount: tasks.length,
      taskCounts: goalTaskCounts(tasks),
      tasks,
      goal: safeGoal,
    });
    return 0;
  }
  printJson(
    goalFailure(
      "INVALID_GOAL_ACTION",
      `Unknown goal action '${action}'. Use create, list, status, report, start, advance, or decision.`,
      { project, projectKey: key },
    ),
  );
  return 2;
}

function usage() {
  console.log(
    "Usage: node aiswitch-collab.mjs <send|append|enqueue|queue|goal|status|project|jobs|result|reset|config|roles|sync-instructions|run-job> [options]",
  );
  console.log(
    "  send --project <dir> [--role <role>] [--write|--read-only] [--notify-on-done] (--task-file <file> | --prompt <text>) [--no-wake] [--wait]",
  );
  console.log(
    "  enqueue --project <dir> [--role <role>] [--priority <int>] [--depends-on <id[,id]>] [--write|--read-only] [--notify-on-done] (--task-file <file> | --prompt <text>) [--no-wake]",
  );
  console.log(
    "  append --project <dir> --job <job-id> (--task-file <file> | --prompt <text>)",
  );
  console.log("  queue list --project <dir>");
  console.log("  queue cancel --project <dir> --id <task-id>");
  console.log("  queue retry --project <dir> --id <task-id>");
  console.log("  goal create --project <dir> --file <spec.json>");
  console.log("  goal list --project <dir>");
  console.log("  goal status --project <dir> [--goal-id <id>]");
  console.log(
    "  goal report --project <dir> --goal-id <id> [--format json|markdown|text]  (pure read; default json)",
  );
  console.log(
    "  goal start --project <dir> --goal-id <id> [--allow-shutdown]",
  );
  console.log(
    "  goal decision --project <dir> --goal-id <id> --task-id <taskId> --reason <text>",
  );
  console.log(
    "  goal advance --project <dir> --goal-id <id>  (reconcile/resume a running Goal)",
  );
  console.log(
    "  goal create writes projects/goals/<projectKey>.json; goal list/status/report are pure reads; goal start/advance/decision drive ready tasks through the existing queue.",
  );
  console.log(
    "  M3 routing: work tasks (coder, coder-frontend, coder-backend, coder-docs, builder) at T2 run verifier then isolated blind reviewer (default 1 rework round); T3 runs verifier then isolated blind final reviewer (default 2 rework rounds, hard cap 2, needs_decision at limit); T0/T1/T4 and explicit explore/verifier/reviewer tasks have no auto stages or auto rework.",
  );
  console.log(
    "  M3 verdict: generated verifier/reviewer briefs require a final summary line GOAL_VERDICT: PASS or GOAL_VERDICT: FAIL: <reason>; FAIL, missing verdict, failed, or cancelled stages trigger rework or needs_decision.",
  );
  console.log(
    "  M3 limits: effective rework cap = T0/T1/T4 0, T2 default 1, T3 default 2 (hard cap 2); task.maxRetries > 0 is capped by the tier cap. optional, stopPolicy.waitForRunning, and decisionPolicy remain stored-only; no optional special handling, alternate wait semantics, auto decision skipping, or unlimited retries are executed.",
  );
  console.log(
    "  M4 report/shutdown: goal report renders JSON/markdown/text progress or final report (pure read). Optional shutdown is disabled by default and requires BOTH stopPolicy.shutdown=true AND an explicit goal start --allow-shutdown authorization (persisted as shutdownAuthorizedAt); otherwise shutdown status is not_requested/not_authorized and no command runs. Supported platforms: Windows (shutdown.exe /s /t 60) and Linux (systemctl poweroff --no-wall); other platforms record unsupported. Tests/dry-run use AISWITCH_COLLAB_SHUTDOWN_DRY_RUN=1 and never spawn a real shutdown; crash-pending attempts recover as failed without retry.",
  );
  console.log(
    "  M5 worktree (optional, default shared): spec.worktree {enabled:true, parallelism:\"auto\"|1|2|3, baseRef:\"main\", mergeToMain:true, sharedDirectories:[\"node_modules\"]}. Preflight requires a clean git repo root, existing local baseRef, creates managed integration worktree on branch aiswitch/<goalId>/integration and task worktrees on branches aiswitch/<goalId>/task-<taskId>, merges successful task commits locally into the integration branch, and (when all tasks are done, main is clean on baseRef, mergeToMain=true) locally merges into main without push/release. M5-B runs up to the effective lane limit (auto=3 hard cap, or 1-3; goal start --parallelism auto|1|2|3 overrides), gates lanes by dependsOn and conservative allowedPaths overlap, serializes integration merges, and preserves managed worktrees/branches for conflicts/manual decisions while never removing manual worktrees.",
  );
  console.log("  status --project <dir> [--role <role>]");
  console.log("  jobs --project <dir> [--role <role>]");
  console.log("  result [--job <id>] [--project <dir>] [--role <role>]");
  console.log("  reset --project <dir> [--role <role>]");
  console.log(
    "  project --project <dir> [enable|disable|status] [--mode single|queue]",
  );
  console.log("  config [--model <provider/model>] [--thinking <level>]");
  console.log("  roles  List available role definitions");
  console.log("  --version / version  Print the bridge version as JSON");
  console.log(
    "  --role defaults to coder only for legacy compatibility; main agents must choose a role explicitly. Built-ins: coder, coder-frontend, coder-backend, coder-docs, builder, verifier, explore, reviewer. Custom roles must be saved in the role library first.",
  );
  console.log(
    "  coder/coder-frontend/coder-backend/coder-docs/builder/verifier are exclusive; explore/reviewer are read-only with read-only shell search (no edit/write); other saved roles default to read-only unless saved exclusive or --write.",
  );
  console.log(
    "  --wait is for debugging/tests only; the skill must not use it.",
  );
}

function collectArgValues(argv, name) {
  const values = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let value = null;
    if (arg === name) value = argv[i + 1];
    else if (arg.startsWith(`${name}=`)) value = arg.slice(name.length + 1);
    if (value !== undefined && value !== null) {
      values.push(
        ...String(value)
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      );
    }
  }
  return [...new Set(values)];
}

async function main() {
  ensureDirs();
  const argv = process.argv.slice(2);
  const command = argv[0] || "help";
  if (command === "help" || command === "--help" || command === "-h") {
    usage();
    return 0;
  }
  if (command === "--version" || command === "version") {
    printJson({ bridgeVersion: BRIDGE_VERSION });
    return 0;
  }
  if (command === "goal") return await goalCommand(argv.slice(1));
  const config = loadConfig();
  if (command === "config") {
    const model = pickArg(argv, "--model");
    const thinking = pickArg(argv, "--thinking");
    const autoRetryIndex = argv.indexOf("--queue-auto-retry");
    if (model.includes("/")) {
      const first = model.indexOf("/");
      config.provider = model.slice(0, first);
      config.model = model.slice(first + 1);
    }
    if (thinking) config.thinking = thinking;
    // 仅在显式传入 --queue-auto-retry 时才校验/更新；未传时保留旧值（避免空串误报）。
    if (autoRetryIndex >= 0) {
      const autoRetryArg = argv[autoRetryIndex + 1];
      const normalized =
        autoRetryArg === undefined
          ? ""
          : String(autoRetryArg).trim().toLowerCase();
      if (normalized !== "true" && normalized !== "false") {
        printJson({
          ok: false,
          code: "INVALID_QUEUE_CONFIG",
          error: "queueAutoRetry must be true or false.",
        });
        return 2;
      }
      config.queueAutoRetry = normalized === "true";
    }
    const fallbackModelArg = pickArg(argv, "--fallback-model");
    if (fallbackModelArg) {
      const slash = String(fallbackModelArg).indexOf("/");
      if (slash <= 0 || slash === String(fallbackModelArg).length - 1) {
        printJson({
          ok: false,
          code: "INVALID_QUEUE_CONFIG",
          error: "fallback model must be <provider>/<model>.",
        });
        return 2;
      }
      config.fallbackProvider = String(fallbackModelArg).slice(0, slash);
      config.fallbackModel = String(fallbackModelArg).slice(slash + 1);
    }
    const fallbackThinkingArg = pickArg(argv, "--fallback-thinking");
    if (fallbackThinkingArg !== "") {
      const normalizedThinking = String(fallbackThinkingArg).trim();
      if (!FALLBACK_THINKING_LEVELS.includes(normalizedThinking)) {
        printJson({
          ok: false,
          code: "INVALID_QUEUE_CONFIG",
          error: `fallbackThinking must be one of: ${FALLBACK_THINKING_LEVELS.join(", ")}.`,
        });
        return 2;
      }
      config.fallbackThinking = normalizedThinking;
    }
    const thresholdArg = pickArg(argv, "--fallback-after-failures");
    if (thresholdArg !== "") {
      const parsedThreshold = Number(thresholdArg);
      if (
        !Number.isInteger(parsedThreshold) ||
        parsedThreshold < 1 ||
        parsedThreshold > 20
      ) {
        printJson({
          ok: false,
          code: "INVALID_QUEUE_CONFIG",
          error:
            "fallbackAfterConsecutiveFailures must be an integer between 1 and 20.",
        });
        return 2;
      }
      config.fallbackAfterConsecutiveFailures = parsedThreshold;
    }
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
    let action =
      pickArg(argv, "--action") ||
      (projectIndex >= 0 ? argv[projectIndex + 2] || "" : argv[1] || "");
    if (action.startsWith("--")) action = "";
    return projectCommand(project, action, pickArg(argv, "--mode", null));
  }
  if (command === "enqueue") {
    const priorityRaw = pickArg(argv, "--priority", null);
    let priority = 0;
    if (priorityRaw !== null && String(priorityRaw).trim() !== "") {
      if (!/^-?\d+$/.test(String(priorityRaw).trim())) {
        printJson({
          ok: false,
          project,
          role,
          code: "INVALID_PRIORITY",
          error: "Priority must be an integer.",
        });
        return 2;
      }
      priority = Number(String(priorityRaw).trim());
    }
    return await enqueueTask(project, {
      role,
      priority,
      dependsOn: collectArgValues(argv, "--depends-on"),
      taskFile: pickArg(argv, "--task-file"),
      prompt: pickArg(argv, "--prompt"),
      noWake: hasFlag(argv, "--no-wake"),
      notifyOnDone: hasFlag(argv, "--notify-on-done"),
      write: hasFlag(argv, "--write"),
      readOnly: hasFlag(argv, "--read-only"),
    });
  }
  if (command === "queue") {
    const action = pickArg(argv, "--action") || argv[1] || "list";
    const id =
      pickArg(argv, "--id") ||
      pickArg(argv, "--task-id") ||
      pickArg(argv, "--job") ||
      (action === "cancel" && argv[2] && !argv[2].startsWith("--")
        ? argv[2]
        : "") ||
      "";
    return await queueCommand(project, action, { id });
  }
  if (command === "status") return await status(project, role);
  if (command === "jobs") {
    const explicitRole = argv.includes("--role") ? role : null;
    return listJobs(project, explicitRole);
  }
  if (command === "result")
    return result(project, pickArg(argv, "--job"), role);
  if (command === "reset") return reset(project, role);
  if (command === "run-job")
    return await runJob(project, pickArg(argv, "--job"));
  if (command === "append") {
    return appendToJob(project, {
      jobId: pickArg(argv, "--job"),
      taskFile: pickArg(argv, "--task-file"),
      prompt: pickArg(argv, "--prompt"),
    });
  }
  if (command === "send") {
    return await send(project, {
      role,
      taskFile: pickArg(argv, "--task-file"),
      prompt: pickArg(argv, "--prompt"),
      noWake: hasFlag(argv, "--no-wake"),
      notifyOnDone: hasFlag(argv, "--notify-on-done"),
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
  BRIDGE_VERSION,
  DEFAULT_ROLE,
  accessModeFor,
  acquireLock,
  buildJobError,
  buildJobSummary,
  buildPiArgs,
  buildPiTask,
  buildBatchWakePrompt,
  buildWakeInvocation,
  buildWakePrompt,
  dispatchQueue,
  enqueueTask,
  detectMainAgent,
  isLockStale,
  listRoles,
  loadRoleLibrary,
  collectArgValues,
  parseQueueConfig,
  parseRole,
  queueCommand,
  queueSettings,
  readQueueEntries,
  reconcileQueue,
  releaseLock,
  resolveRoleDefinition,
  roleDefinitions,
  readProjectState,
  setProjectActivated,
  ensureProjectActivated,
  normalizeProject,
  goalCommand,
  goalSpecHash,
  goalStatePath,
  goalTaskCounts,
  goalReport,
  buildGoalReport,
  sanitizeGoalForOutput,
  goalAllowedPathStaticPrefix,
  goalAllowedPathsConflict,
  goalAllowedPathsConflictDetail,
  goalPathMatchesAllowedPatterns,
  classifyTaskWorktreeChanges,
  validateGoalSharedDirectoryEntry,
  validateGoalWorktreeJobScope,
  goalWorktreeEffectiveParallelism,
  goalWorktreeRequestedParallelism,
  formatGoalReportMarkdown,
  renderGoalReportText,
  buildGoalShutdownInvocation,
  goalShutdownInvocationProgramIsAbsolute,
  isGoalShutdownInvocationSafe,
  isGoalShutdownDryRun,
  shouldRunGoalShutdown,
  goalReportShutdown,
  recoverPendingGoalShutdown,
  runGoalShutdownHook,
  maybeRunGoalShutdown,
  readGoalState,
  validateGoalSpec,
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
