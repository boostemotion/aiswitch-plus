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
const DEFAULT_WAKE_TIMEOUT_MS = 120000;
const QUEUED_LOCK_GRACE_MS = 15000;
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
const BRIDGE_VERSION = "1.13.0";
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
  const reportsDir = path.join(job.project, "docs", "research");
  const safeJobId = String(job.id || "job").replace(/[^A-Za-z0-9._-]/g, "_");
  const filePath = path.join(reportsDir, `${safeJobId}.md`);
  const resolvedDir = path.resolve(reportsDir);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedDir, resolvedFile);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  fs.mkdirSync(resolvedDir, { recursive: true });
  writeTextFileAtomic(resolvedFile, content + "\n");
  return path.relative(job.project, resolvedFile).replace(/\\/g, "/");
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
  const lock = readLock(project, role);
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
  return { ok: true, pid, role, job, identityWeak: Boolean(identity.weak) };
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
    appendMailboxEntry(
      project,
      mailboxEntryFromJob({ ...jobLike, status: "cancelled" }, entry),
    );
    return "cancelled";
  }
  const attempts = entry.attempts || 1;
  if (queueSettings().autoRetry && attempts < 2) {
    entry.status = "pending";
    entry.finishedAt = null;
    entry.blocked = false;
    entry.blockedReason = "";
    return "retry";
  }
  entry.status = "failed";
  entry.finishedAt = now;
  appendMailboxEntry(project, mailboxEntryFromJob(jobLike, entry));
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
  entry.updatedAt = now;
  if (finishedJob.id) entry.jobId = finishedJob.id;
  if (entry.cancelRequested || finishedJob.cancelRequested) {
    entry.cancelRequested = true;
    entry.status = "cancelled";
    entry.cancelledAt = entry.cancelledAt || finishedJob.finishedAt || now;
    entry.finishedAt = finishedJob.finishedAt || now;
    entry.blocked = false;
    entry.blockedReason = "";
    appendMailboxEntry(
      project,
      mailboxEntryFromJob({ ...finishedJob, status: "cancelled" }, entry),
    );
    return "cancelled";
  }
  if (abnormal && queueSettings().autoRetry && attempts < 2) {
    entry.status = "pending";
    entry.finishedAt = null;
    entry.blocked = false;
    entry.blockedReason = "";
    return "retry";
  }
  entry.status = finishedJob.status;
  entry.finishedAt = finishedJob.finishedAt || now;
  appendMailboxEntry(project, mailboxEntryFromJob(finishedJob, entry));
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
    const lock = readLock(project, entry.role);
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
    (entry) => !entry.notifiedImmediately,
  );
  if (!mailbox.length) return { woken: false };
  const entries = readQueueEntries(project);
  const pending = entries.filter((entry) => entry.status === "pending");
  const running = entries.filter((entry) => entry.status === "running");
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
      (entry) => !entry.notifiedImmediately,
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

async function dispatchQueue(project) {
  reconcileQueue(project);
  const entries = readQueueEntries(project);
  const maxReadOnly = queueSettings().maxReadOnlyParallel;
  const dispatched = [];
  const candidates = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.status === "pending" && !entry.cancelRequested)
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
    const running = entries.filter((item) => item.status === "running");
    const runningExclusive = running.filter(
      (item) => item.accessMode === "exclusive",
    ).length;
    const runningReadOnly = running.filter(
      (item) => item.accessMode !== "exclusive",
    ).length;
    if (entry.accessMode === "exclusive" && runningExclusive >= 1) continue;
    if (entry.accessMode !== "exclusive" && runningReadOnly >= maxReadOnly) {
      continue;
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
    writeQueueEntries(project, entries);
  }
  writeQueueEntries(project, entries);
  return dispatched;
}

async function handleQueueJobFinished(project, finishedJob) {
  reconcileQueue(project);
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
  const summary = truncateText(
    `${baseSummary}${deliveredAppends > 0 ? `（含 ${deliveredAppends} 条运行中追加指令）` : ""}${fallbackNote}`,
    MAX_SUMMARY_CHARS,
  );
  const errorText = buildJobError({ ...result, success });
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
    lastReportPath: reportPath || "",
    wakeStatus,
    wakeAgent,
    wakeError,
    wakeFinishedAt: null,
  });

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
  updateState(job.project, role, {
    wakeStatus,
    wakeAgent,
    wakeError,
    wakeFinishedAt,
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
    if (failed.queueId) {
      syncQueueEntryFromJob(project, failed);
      await handleQueueJobFinished(project, failed);
    }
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
      releaseJobLocks(project, role, job.id, accessMode);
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
    updateState(project, role, { lastJobId: job.id, lastStatus: "running" });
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
    if (finishedJob.queueId) syncQueueEntryFromJob(project, finishedJob);
    exitCode = 1;
  } finally {
    if (logStream) {
      await new Promise((resolve) => logStream.end(resolve));
    }
    releaseJobLocks(project, role, job.id, accessMode);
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
  const lock = acquireLock(project, role, jobId);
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
    const workspaceLock = acquireWorkspaceLock(project, role, jobId);
    if (!workspaceLock.ok) {
      releaseJobLocks(project, role, jobId, accessMode);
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

  let job = null;
  try {
    const state = sessionIdFor(project, role, config);
    const piAgentDir = resolvePiAgentDir(config);
    const configValue = (value, fallback) =>
      typeof value === "string" && value.trim() ? value.trim() : fallback;
    const provider = configValue(config.provider, defaultConfig.provider);
    const model = configValue(config.model, defaultConfig.model);
    const thinking = configValue(config.thinking, defaultConfig.thinking);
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
    };
    writeJob(job);
    if (state.sessionId) {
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
    child.on("error", (error) => {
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
      if (failedJob.queueId) syncQueueEntryFromJob(project, failedJob);
      releaseJobLocks(project, role, jobId, accessMode);
    });
    child.unref();

    const projectState = ensureProjectActivated(project);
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
      updateState(project, role, {
        lastJobId: jobId,
        lastStatus: "failed",
        lastError: message,
        lastSummary: failedJob.summary,
        lastLogPath: job.logPath,
      });
      if (failedJob.queueId) syncQueueEntryFromJob(project, failedJob);
    }
    releaseJobLocks(project, role, jobId, accessMode);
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
      queueBriefHash(entry.role, entry.brief || "") === hash,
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
      writeQueueEntries(project, entries);
      printJson({ ok: true, cancelled: true, id: entry.id, entry });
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
        releaseJobLocks(
          project,
          target.role,
          entry.jobId,
          job?.accessMode || entry.accessMode,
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
            releaseJobLocks(
              project,
              roleOrDefault(entry.role),
              entry.jobId,
              currentJob.accessMode || entry.accessMode,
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

function usage() {
  console.log(
    "Usage: node aiswitch-collab.mjs <send|append|enqueue|queue|status|project|jobs|result|reset|config|roles|sync-instructions|run-job> [options]",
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
