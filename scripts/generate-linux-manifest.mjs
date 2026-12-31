#!/usr/bin/env node
// Generate or merge the AIswitch+ fork latest.json Linux assets.
//
// Fork latest.json shape:
//   { version, packageVersion, notes, publishedAt,
//     assets: [{ platform, kind, name, url, sha256 }] }
//
// Linux entries use platform "linux-x64" and kind "appimage" | "deb" | "rpm".
// Existing Windows/macOS entries (e.g. from build-windows.ps1) can be preserved
// with --merge. This script only reads local files and writes the output JSON;
// it never uploads, publishes, or signs anything.
//
// Usage:
//   node scripts/generate-linux-manifest.mjs \
//     --assets-dir <dir> --tag <v4.0.65.5> --base-url <url> \
//     [--output latest.json] [--merge existing-latest.json] \
//     [--kinds appimage,deb,rpm] [--version 4.0.65.5] \
//     [--package-version 4.0.65+5] [--notes "..."] [--published-at <iso>]
//   node scripts/generate-linux-manifest.mjs --self-test
//   node scripts/generate-linux-manifest.mjs --help

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ALL_KINDS = ['appimage', 'deb', 'rpm'];

function usage() {
  return `Usage:
  node scripts/generate-linux-manifest.mjs \\
    --assets-dir <dir> --tag <tag> --base-url <url> \\
    [--output latest.json] [--merge existing-latest.json] \\
    [--kinds appimage,deb,rpm] [--version <version>] \\
    [--package-version <packageVersion>] [--notes <text>] [--published-at <iso>]
  node scripts/generate-linux-manifest.mjs --self-test
  node scripts/generate-linux-manifest.mjs --help

Options:
  --assets-dir <dir>     Directory containing AppImage/deb/rpm files (searched recursively).
  --tag <tag>            Release tag used in download URLs, e.g. v4.0.65.5.
  --base-url <url>       Base URL for downloads, e.g. https://github.com/owner/repo/releases/download
  --output <file>        Output manifest path (default: latest.json).
  --merge <file>         Existing latest.json whose non-regenerated entries (e.g. Windows) are preserved.
  --kinds <list>         Required Linux kinds (default: appimage,deb,rpm). Missing kinds fail.
  --version <version>    Manifest version (default: --tag without leading v; must match --merge version).
  --package-version <v>  Fork package version (default: preserved from --merge or manifest version).
  --notes <text>         Release notes (default: preserved from --merge or "Linux build <version>").
  --published-at <iso>   Publish timestamp (default: preserved from --merge or now, UTC ISO).
  --self-test            Run built-in fixture checks (three kinds, sha256, merge, missing kind).
`;
}

function parseKinds(input) {
  const raw = String(input ?? ALL_KINDS.join(','));
  const requested = new Set();
  for (const part of raw.split(',')) {
    const kind = part.trim().toLowerCase();
    if (!kind) continue;
    if (!ALL_KINDS.includes(kind)) {
      throw new Error(`Unsupported Linux kind "${part}". Allowed: ${ALL_KINDS.join(', ')}`);
    }
    requested.add(kind);
  }
  if (requested.size === 0) {
    throw new Error('Linux kinds list is empty');
  }
  return ALL_KINDS.filter((kind) => requested.has(kind));
}

function kindOfFile(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.appimage')) return 'appimage';
  if (lower.endsWith('.deb')) return 'deb';
  if (lower.endsWith('.rpm')) return 'rpm';
  return null;
}

function walkFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFiles(path));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

function collectLinuxFiles(assetsDir, kinds) {
  const root = resolve(assetsDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Assets directory not found: ${assetsDir}`);
  }
  const byKind = new Map();
  for (const path of walkFiles(root)) {
    const kind = kindOfFile(path.split(/[\\/]/).pop());
    if (!kind) continue;
    if (!kinds.includes(kind)) continue;
    const list = byKind.get(kind) ?? [];
    list.push(path);
    byKind.set(kind, list);
  }
  const missing = [];
  const selected = new Map();
  for (const kind of kinds) {
    const files = (byKind.get(kind) ?? []).sort();
    if (files.length === 0) {
      missing.push(kind);
      continue;
    }
    if (files.length > 1) {
      throw new Error(
        `Multiple ${kind} artifacts found; keep only one per kind:\n  ${files.join('\n  ')}`,
      );
    }
    selected.set(kind, files[0]);
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required Linux artifact(s): ${missing.join(', ')} (searched ${assetsDir})`,
    );
  }
  return selected;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function normalizeTag(tag) {
  const trimmed = String(tag ?? '').trim();
  if (!trimmed) throw new Error('--tag is required');
  if (/[\s/]/.test(trimmed)) {
    throw new Error(`Invalid tag "${tag}": must not contain whitespace or "/"`);
  }
  return trimmed;
}

function normalizeBaseUrl(baseUrl) {
  const trimmed = String(baseUrl ?? '').trim();
  if (!trimmed) throw new Error('--base-url is required');
  return trimmed.replace(/\/+$/, '');
}

function generateManifest(options) {
  const assetsDir = options.assetsDir;
  if (!assetsDir) throw new Error('--assets-dir is required');
  const tag = normalizeTag(options.tag);
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const kinds = parseKinds(options.kinds);

  let existing = null;
  if (options.mergePath) {
    if (!existsSync(options.mergePath)) {
      throw new Error(`Merge manifest not found: ${options.mergePath}`);
    }
    existing = JSON.parse(readFileSync(options.mergePath, 'utf8'));
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      throw new Error(`Merge manifest must be a JSON object: ${options.mergePath}`);
    }
    if (existing.assets !== undefined && !Array.isArray(existing.assets)) {
      throw new Error(`Merge manifest assets must be an array: ${options.mergePath}`);
    }
  }

  const derivedVersion = options.version || tag.replace(/^v/, '');
  if (existing?.version && String(existing.version) !== String(derivedVersion)) {
    throw new Error(
      `Merge manifest version (${existing.version}) does not match target version (${derivedVersion})`,
    );
  }

  const files = collectLinuxFiles(assetsDir, kinds);
  const linuxAssets = kinds.map((kind) => {
    const filePath = files.get(kind);
    const name = filePath.split(/[\\/]/).pop();
    return {
      platform: 'linux-x64',
      kind,
      name,
      url: `${baseUrl}/${tag}/${encodeURIComponent(name)}`,
      sha256: sha256File(filePath),
    };
  });

  const regenerated = new Set(kinds);
  const existingAssets = Array.isArray(existing?.assets) ? existing.assets : [];
  const preservedAssets = existingAssets.filter((asset) => {
    if (!asset || typeof asset !== 'object') return false;
    if (asset.platform !== 'linux-x64') return true;
    const kind = typeof asset.kind === 'string' ? asset.kind.toLowerCase() : '';
    return !regenerated.has(kind);
  });

  const manifest = {
    version: derivedVersion,
    packageVersion: options.packageVersion ?? existing?.packageVersion ?? derivedVersion,
    notes: options.notes ?? existing?.notes ?? `Linux build ${derivedVersion}`,
    publishedAt: options.publishedAt ?? existing?.publishedAt ?? new Date().toISOString(),
    assets: [...preservedAssets, ...linuxAssets],
  };

  if (options.output) {
    const outputPath = resolve(options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Wrote ${outputPath} with ${linuxAssets.length} Linux asset(s)`);
  }
  return manifest;
}

function parseArgs(argv) {
  const options = {
    assetsDir: null,
    tag: null,
    baseUrl: null,
    output: 'latest.json',
    mergePath: null,
    kinds: undefined,
    version: undefined,
    packageVersion: undefined,
    notes: undefined,
    publishedAt: undefined,
  };
  const keys = {
    '--assets-dir': 'assetsDir',
    '--tag': 'tag',
    '--base-url': 'baseUrl',
    '--output': 'output',
    '--merge': 'mergePath',
    '--kinds': 'kinds',
    '--version': 'version',
    '--package-version': 'packageVersion',
    '--notes': 'notes',
    '--published-at': 'publishedAt',
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let value;
    if (arg.includes('=')) {
      const index = arg.indexOf('=');
      value = arg.slice(index + 1);
      arg = arg.slice(0, index);
    }
    const key = keys[arg];
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    if (value === undefined) {
      value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
    }
    options[key] = value;
  }
  return options;
}

function assertSelfTest(condition, message) {
  if (!condition) throw new Error(`self-test failed: ${message}`);
}

function runSelfTest() {
  const root = mkdtempSync(join(tmpdir(), 'aiswitch-linux-manifest-'));
  try {
    const bundle = join(root, 'bundle');
    mkdirSync(join(bundle, 'appimage'), { recursive: true });
    mkdirSync(join(bundle, 'deb'), { recursive: true });
    mkdirSync(join(bundle, 'rpm'), { recursive: true });
    const fixtures = {
      appimage: {
        path: join(bundle, 'appimage', 'AIswitch+_4.0.65.5_amd64.AppImage'),
        content: 'appimage-content',
      },
      deb: {
        path: join(bundle, 'deb', 'cc-switch_4.0.65.5_amd64.deb'),
        content: 'deb-content',
      },
      rpm: {
        path: join(bundle, 'rpm', 'cc-switch-4.0.65.5-1.x86_64.rpm'),
        content: 'rpm-content',
      },
    };
    for (const fixture of Object.values(fixtures)) {
      writeFileSync(fixture.path, fixture.content);
    }
    writeFileSync(`${fixtures.appimage.path}.sig`, 'ignored-sig');

    const windowsAsset = {
      platform: 'windows-x64',
      kind: 'nsis',
      name: 'AIswitch+_4.0.65.5_x64-setup.exe',
      url: 'https://github.com/boostemotion/aiswitch-plus/releases/download/v4.0.65.5/AIswitch%2B_4.0.65.5_x64-setup.exe',
      sha256: 'ab'.repeat(32),
    };
    const oldLinuxAsset = {
      platform: 'linux-x64',
      kind: 'appimage',
      name: 'old.AppImage',
      url: 'https://old.example/old.AppImage',
      sha256: '00'.repeat(32),
    };
    const mergePath = join(root, 'windows-latest.json');
    writeFileSync(
      mergePath,
      `${JSON.stringify(
        {
          version: '4.0.65.5',
          packageVersion: '4.0.65+5',
          notes: 'Windows build',
          publishedAt: '2026-12-20T00:00:00Z',
          assets: [windowsAsset, oldLinuxAsset],
        },
        null,
        2,
      )}\n`,
    );

    const output = join(root, 'latest.json');
    const baseUrl = 'https://example.test/releases/download/';
    generateManifest({
      assetsDir: bundle,
      tag: 'v4.0.65.5',
      baseUrl,
      mergePath,
      output,
      kinds: 'appimage,deb,rpm',
    });
    const manifest = JSON.parse(readFileSync(output, 'utf8'));
    assertSelfTest(manifest.version === '4.0.65.5', 'version');
    assertSelfTest(manifest.packageVersion === '4.0.65+5', 'packageVersion preserved');
    assertSelfTest(manifest.notes === 'Windows build', 'notes preserved');
    assertSelfTest(manifest.publishedAt === '2026-12-20T00:00:00Z', 'publishedAt preserved');
    assertSelfTest(manifest.assets.length === 4, '4 assets (windows + 3 linux)');

    const preservedWindows = manifest.assets.find(
      (asset) => asset.platform === 'windows-x64' && asset.kind === 'nsis',
    );
    assertSelfTest(
      JSON.stringify(preservedWindows) === JSON.stringify(windowsAsset),
      'Windows asset preserved unchanged',
    );
    const linux = manifest.assets.filter((asset) => asset.platform === 'linux-x64');
    assertSelfTest(
      JSON.stringify(linux.map((asset) => asset.kind)) ===
        JSON.stringify(['appimage', 'deb', 'rpm']),
      'Linux kinds appimage/deb/rpm',
    );
    for (const asset of linux) {
      const fixture = fixtures[asset.kind];
      const expectedSha = createHash('sha256').update(fixture.content).digest('hex');
      assertSelfTest(asset.name === fixture.path.split(/[\\/]/).pop(), `${asset.kind} name`);
      assertSelfTest(asset.sha256 === expectedSha, `${asset.kind} sha256`);
      assertSelfTest(
        asset.url === `${baseUrl.replace(/\/+$/, '')}/v4.0.65.5/${encodeURIComponent(asset.name)}`,
        `${asset.kind} url`,
      );
    }
    assertSelfTest(
      !manifest.assets.some((asset) => asset.name === 'old.AppImage'),
      'stale Linux appimage entry replaced',
    );

    // Missing required kind must fail loudly.
    const missingDir = join(root, 'missing');
    mkdirSync(missingDir, { recursive: true });
    writeFileSync(join(missingDir, 'only.AppImage'), 'appimage-only');
    let missingError = null;
    try {
      generateManifest({
        assetsDir: missingDir,
        tag: 'v4.0.65.5',
        baseUrl,
        kinds: 'appimage,deb,rpm',
      });
    } catch (error) {
      missingError = error;
    }
    assertSelfTest(
      missingError && /Missing required Linux artifact/.test(missingError.message) &&
        /deb/.test(missingError.message) && /rpm/.test(missingError.message),
      'missing kinds error',
    );

    // Mismatched merge version must fail rather than silently mixing releases.
    let mismatchError = null;
    try {
      generateManifest({
        assetsDir: bundle,
        tag: 'v9.9.9',
        baseUrl,
        mergePath,
        kinds: 'appimage,deb,rpm',
      });
    } catch (error) {
      mismatchError = error;
    }
    assertSelfTest(
      mismatchError && /does not match/.test(mismatchError.message),
      'merge version mismatch error',
    );

    console.log('generate-linux-manifest self-test passed (3 kinds, sha256, merge Windows, missing kind, version mismatch)');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage());
    process.exit(0);
  }
  if (args.includes('--self-test')) {
    runSelfTest();
    process.exit(0);
  }
  if (args.length === 0) {
    console.error(usage());
    process.exit(1);
  }
  generateManifest(parseArgs(args));
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
