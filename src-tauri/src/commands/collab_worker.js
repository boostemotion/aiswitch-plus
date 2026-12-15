#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = path.join(os.homedir(), '.aiswitch-collab');
const configPath = path.join(root, 'config.json');
const projectDir = path.join(root, 'projects');
const defaultConfig = {
  provider: 'com',
  model: 'deepseek/deepseek-v4.1-flash',
  thinking: 'high',
  role: 'coder',
  piCli: '',
  piAgentDir: '',
  tools: 'read,grep,find,ls,bash,powershell,edit,write',
};

function ensureDirs() {
  fs.mkdirSync(projectDir, { recursive: true });
}

function loadConfig() {
  ensureDirs();
  try {
    return { ...defaultConfig, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };
  } catch {
    return { ...defaultConfig };
  }
}

function saveConfig(config) {
  ensureDirs();
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

function pickArg(args, name, fallback = '') {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

function normalizeProject(value) {
  return path.resolve(value || process.cwd());
}

function projectKey(project) {
  return crypto.createHash('sha1').update(project.toLowerCase()).digest('hex').slice(0, 24);
}

function statePath(project) {
  return path.join(projectDir, projectKey(project) + '.json');
}

function readState(project) {
  try {
    return JSON.parse(fs.readFileSync(statePath(project), 'utf8'));
  } catch {
    return null;
  }
}

function writeState(project, state) {
  ensureDirs();
  fs.writeFileSync(statePath(project), JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function resolvePiCli(config) {
  const candidates = [
    process.env.AISWITCH_PI_CLI,
    config.piCli,
    path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || '';
}

function resolvePiAgentDir(config) {
  const candidates = [
    process.env.PI_CODING_AGENT_DIR,
    config.piAgentDir,
    path.join(os.homedir(), '.pi', 'agent'),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0] || '';
}

function sessionIdFor(project, config) {
  const current = readState(project);
  if (current && current.sessionId) return current;
  const state = {
    version: 1,
    project,
    role: config.role,
    sessionId: crypto.randomUUID(),
    provider: config.provider,
    model: config.model,
    thinking: config.thinking,
    runs: 0,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    lastStatus: 'new',
    lastError: '',
  };
  writeState(project, state);
  return state;
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + '\n');
}

function status(project) {
  const state = readState(project);
  if (!state) {
    printJson({ project, worker: null, message: 'No fixed Pi worker has been created for this project yet.' });
    return 0;
  }
  printJson(state);
  return 0;
}

function send(project, taskFile, prompt) {
  const config = loadConfig();
  const piCli = resolvePiCli(config);
  if (!piCli) {
    console.error('Pi CLI not found. Install Pi or set AISWITCH_PI_CLI.');
    return 2;
  }
  const task = taskFile ? fs.readFileSync(path.resolve(taskFile), 'utf8') : prompt;
  if (!task || !task.trim()) {
    console.error('No task provided. Use --task-file <file> or --prompt <text>.');
    return 2;
  }
  const state = sessionIdFor(project, config);
  const piAgentDir = resolvePiAgentDir(config);
  const args = [
    piCli,
    '--session-id', state.sessionId,
    '--name', 'AIswitch Pi Coder',
    '--provider', config.provider,
    '--model', config.model,
    '--thinking', config.thinking,
    '--no-extensions',
    '--no-mcp',
    '--no-skills',
    '--no-context-files',
    '--no-prompt-templates',
    '--tools', config.tools,
    '--print',
    '--',
    task,
  ];
  if (piAgentDir) args.splice(1, 0, '--agent-dir', piAgentDir);
  state.runs = (state.runs || 0) + 1;
  state.lastUsedAt = new Date().toISOString();
  state.lastStatus = 'running';
  state.lastError = '';
  writeState(project, state);
  const result = spawnSync(process.execPath, args, {
    cwd: project,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PI_CODING_AGENT_DIR: piAgentDir || process.env.PI_CODING_AGENT_DIR || '' },
  });
  state.lastStatus = result.status === 0 ? 'done' : 'failed';
  state.lastError = result.status === 0 ? '' : (result.stderr || result.stdout || 'Pi worker failed');
  writeState(project, state);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.status === 0 ? 0 : (result.status || 1);
}

function reset(project) {
  const old = readState(project);
  if (old && old.sessionId) {
    const archive = path.join(projectDir, 'archive-' + projectKey(project) + '-' + Date.now() + '.json');
    fs.writeFileSync(archive, JSON.stringify(old, null, 2) + '\n', 'utf8');
  }
  fs.rmSync(statePath(project), { force: true });
  printJson({ project, reset: true, message: 'The next send will create a new fixed Pi session.' });
  return 0;
}

function usage() {
  console.log('Usage: node aiswitch-collab.mjs <send|status|reset|config> [options]');
  console.log('  send --project <dir> (--task-file <file> | --prompt <text>)');
  console.log('  status --project <dir>');
  console.log('  reset --project <dir>');
  console.log('  config [--model <provider/model>] [--thinking <level>]');
}

function main() {
  ensureDirs();
  const argv = process.argv.slice(2);
  const command = argv[0] || 'help';
  if (command === 'help' || command === '--help' || command === '-h') {
    usage();
    return 0;
  }
  const config = loadConfig();
  if (command === 'config') {
    const model = pickArg(argv, '--model');
    const thinking = pickArg(argv, '--thinking');
    if (model.includes('/')) {
      const first = model.indexOf('/');
      config.provider = model.slice(0, first);
      config.model = model.slice(first + 1);
    }
    if (thinking) config.thinking = thinking;
    saveConfig(config);
    printJson(config);
    return 0;
  }
  const project = normalizeProject(pickArg(argv, '--project', process.cwd()));
  if (command === 'status') return status(project);
  if (command === 'reset') return reset(project);
  if (command === 'send') return send(project, pickArg(argv, '--task-file'), pickArg(argv, '--prompt'));
  console.error('Unknown command: ' + command);
  usage();
  return 2;
}

process.exitCode = main();
