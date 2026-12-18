#!/usr/bin/env node
/**
 * Full-source snapshot / checkpoint & rollback tool for JLCEDA Pro projects.
 * Supports .eprj3 folders (or the .eprj3 manifest file inside one) and single
 * archive/database files (.eprj2, .epro2, .epro).
 *
 * Checkpoints are stored OUTSIDE the .eprj3 folder by default so JLCEDA Pro's
 * two-way folder sync never ingests snapshot metadata:
 *   <parent>/.lceda-checkpoints/<project-name>/<timestamp>_<label>/
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IGNORED_NAMES = new Set(['.git', '.lceda-checkpoints', '.checkpoints', 'Thumbs.db', '.DS_Store']);

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function resolveTarget(rawPath) {
  const abs = path.resolve(rawPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Target path does not exist: ${abs}`);
  }
  const st = fs.statSync(abs);
  if (st.isDirectory()) {
    return { targetPath: abs, kind: 'dir', name: path.basename(abs) };
  }
  if (st.isFile() && abs.toLowerCase().endsWith('.eprj3')) {
    const dir = path.dirname(abs);
    return { targetPath: dir, kind: 'dir', name: path.basename(dir), manifestFile: path.basename(abs) };
  }
  if (st.isFile()) {
    return { targetPath: abs, kind: 'file', name: path.basename(abs) };
  }
  throw new Error(`Unsupported target path type: ${abs}`);
}

function defaultStore(target) {
  return path.join(path.dirname(target.targetPath), '.lceda-checkpoints', target.name);
}

function sanitizeLabel(label) {
  const cleaned = String(label || 'manual')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'manual';
}

function makeTimestamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}${pad(d.getUTCMilliseconds(), 3)}Z`
  );
}

function collectFiles(target) {
  const files = {};
  let totalBytes = 0;
  if (target.kind === 'file') {
    const rel = path.basename(target.targetPath);
    const size = fs.statSync(target.targetPath).size;
    files[rel] = { size, sha256: sha256File(target.targetPath) };
    return { files, totalBytes: size };
  }
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (IGNORED_NAMES.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel);
      } else if (ent.isFile()) {
        const size = fs.statSync(full).size;
        files[rel] = { size, sha256: sha256File(full) };
        totalBytes += size;
      }
    }
  };
  walk(target.targetPath, '');
  return { files, totalBytes };
}

function assertSafeId(id) {
  if (!id || typeof id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(id) || id === '.' || id === '..') {
    throw new Error(`Invalid checkpoint id: ${id}`);
  }
}

function ensureStoreOutsideTarget(target, store) {
  if (target.kind !== 'dir') return;
  const rel = path.relative(path.resolve(target.targetPath), path.resolve(store));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(`Checkpoint store must not live inside the project folder (${store})`);
  }
}

export function saveCheckpoint(rawPath, { label = 'manual', store: customStore } = {}) {
  const target = resolveTarget(rawPath);
  const store = customStore ? path.resolve(customStore) : defaultStore(target);
  ensureStoreOutsideTarget(target, store);
  fs.mkdirSync(store, { recursive: true });

  const safeLabel = sanitizeLabel(label);
  let id = `${makeTimestamp()}_${safeLabel}`;
  let suffix = 2;
  while (fs.existsSync(path.join(store, id))) {
    id = `${makeTimestamp()}_${safeLabel}_${suffix}`;
    suffix += 1;
  }

  const cpDir = path.join(store, id);
  const dataDir = path.join(cpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const { files, totalBytes } = collectFiles(target);
  for (const rel of Object.keys(files)) {
    const src = target.kind === 'file' ? target.targetPath : path.join(target.targetPath, ...rel.split('/'));
    const dst = path.join(dataDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  const manifest = {
    schemaVersion: 1,
    id,
    label: safeLabel,
    createdAt: new Date().toISOString(),
    kind: target.kind,
    name: target.name,
    sourcePath: target.targetPath,
    fileCount: Object.keys(files).length,
    totalBytes,
    files,
  };
  fs.writeFileSync(path.join(cpDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { id, store, cpDir, manifest };
}

function loadManifest(store, id) {
  assertSafeId(id);
  const cpDir = path.join(store, id);
  const manifestPath = path.join(cpDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Checkpoint not found: ${id} (in ${store})`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return { cpDir, dataDir: path.join(cpDir, 'data'), manifest };
}

export function listCheckpoints(rawPath, { store: customStore } = {}) {
  const target = resolveTarget(rawPath);
  const store = customStore ? path.resolve(customStore) : defaultStore(target);
  if (!fs.existsSync(store)) return { store, checkpoints: [] };
  const entries = fs.readdirSync(store, { withFileTypes: true }).filter((e) => e.isDirectory());
  const checkpoints = [];
  for (const ent of entries) {
    const mp = path.join(store, ent.name, 'manifest.json');
    if (!fs.existsSync(mp)) continue;
    try {
      const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
      checkpoints.push({
        id: m.id || ent.name,
        label: m.label || '',
        createdAt: m.createdAt || '',
        kind: m.kind || '',
        fileCount: m.fileCount ?? Object.keys(m.files || {}).length,
        totalBytes: m.totalBytes ?? 0,
      });
    } catch {
      checkpoints.push({ id: ent.name, corrupt: true });
    }
  }
  checkpoints.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return { store, checkpoints };
}

function diffFileMaps(baselineFiles, liveFiles) {
  const added = [];
  const removed = [];
  const modified = [];
  const unchanged = [];
  const allKeys = new Set([...Object.keys(baselineFiles), ...Object.keys(liveFiles)]);
  for (const rel of [...allKeys].sort()) {
    const base = baselineFiles[rel];
    const live = liveFiles[rel];
    if (!base && live) added.push(rel);
    else if (base && !live) removed.push(rel);
    else if (base.sha256 !== live.sha256) modified.push(rel);
    else unchanged.push(rel);
  }
  return { added, removed, modified, unchanged };
}

export function verifyCheckpoint(rawPath, id, { store: customStore } = {}) {
  const target = resolveTarget(rawPath);
  const store = customStore ? path.resolve(customStore) : defaultStore(target);
  const { dataDir, manifest } = loadManifest(store, id);

  // Verify snapshot integrity itself
  const snapshotCorrupt = [];
  for (const [rel, meta] of Object.entries(manifest.files || {})) {
    const fp = path.join(dataDir, ...rel.split('/'));
    if (!fs.existsSync(fp) || sha256File(fp) !== meta.sha256) {
      snapshotCorrupt.push(rel);
    }
  }

  const { files: liveFiles } = collectFiles(target);
  const diff = diffFileMaps(manifest.files || {}, liveFiles);
  const matchesLive = diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0;
  return { id, store, snapshotValid: snapshotCorrupt.length === 0, snapshotCorrupt, matchesLive, diff };
}

function removeEmptyDirs(rootDir, currentDir) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const ent of entries) {
    if (IGNORED_NAMES.has(ent.name)) continue;
    if (ent.isDirectory()) {
      removeEmptyDirs(rootDir, path.join(currentDir, ent.name));
    }
  }
  if (currentDir !== rootDir) {
    const remaining = fs.readdirSync(currentDir);
    if (remaining.length === 0) fs.rmdirSync(currentDir);
  }
}

export function restoreCheckpoint(rawPath, id, { confirm = false, store: customStore } = {}) {
  const target = resolveTarget(rawPath);
  const store = customStore ? path.resolve(customStore) : defaultStore(target);
  const { dataDir, manifest } = loadManifest(store, id);

  if (manifest.kind !== target.kind) {
    throw new Error(`Checkpoint kind (${manifest.kind}) does not match target kind (${target.kind})`);
  }

  const check = verifyCheckpoint(rawPath, id, { store });
  if (!check.snapshotValid) {
    throw new Error(`Checkpoint snapshot is corrupt: ${check.snapshotCorrupt.join(', ')}`);
  }

  if (!confirm) {
    return { dryRun: true, restored: false, id, store, diff: check.diff };
  }

  const preRestore = saveCheckpoint(rawPath, { label: `pre-restore-${id.slice(0, 15)}`, store });

  if (target.kind === 'file') {
    const rel = Object.keys(manifest.files)[0];
    const src = path.join(dataDir, rel);
    const tmp = `${target.targetPath}.restore.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, target.targetPath);
  } else {
    // Delete files added after checkpoint
    for (const rel of check.diff.added) {
      const dst = path.join(target.targetPath, ...rel.split('/'));
      if (fs.existsSync(dst)) fs.unlinkSync(dst);
    }
    // Restore removed or modified files
    for (const rel of [...check.diff.removed, ...check.diff.modified]) {
      const src = path.join(dataDir, ...rel.split('/'));
      const dst = path.join(target.targetPath, ...rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const tmp = `${dst}.restore.tmp`;
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
    }
    removeEmptyDirs(target.targetPath, target.targetPath);
  }

  const after = verifyCheckpoint(rawPath, id, { store });
  if (!after.matchesLive) {
    throw new Error(`Post-restore verification mismatch: ${JSON.stringify(after.diff)}`);
  }
  return { dryRun: false, restored: true, id, preRestoreId: preRestore.id, store, diff: check.diff };
}

export function pruneCheckpoints(rawPath, { keep = 10, store: customStore } = {}) {
  const keepN = Number(keep);
  if (!Number.isInteger(keepN) || keepN < 1) {
    throw new Error(`--keep must be a positive integer (got ${keep})`);
  }
  const { store, checkpoints } = listCheckpoints(rawPath, { store: customStore });
  const toDelete = checkpoints.slice(keepN);
  const removed = [];
  for (const cp of toDelete) {
    assertSafeId(cp.id);
    fs.rmSync(path.join(store, cp.id), { recursive: true, force: true });
    removed.push(cp.id);
  }
  return { store, kept: Math.min(checkpoints.length, keepN), removed };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['confirm', 'json', 'help'].includes(key)) {
        flags[key] = true;
      } else {
        flags[key] = argv[i + 1];
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function printUsage() {
  console.log(`Usage:
  node scripts/checkpoint.mjs save <projectPath> [--label <tag>] [--store <dir>] [--json]
  node scripts/checkpoint.mjs list <projectPath> [--store <dir>] [--json]
  node scripts/checkpoint.mjs verify <projectPath> <checkpointId> [--store <dir>] [--json]
  node scripts/checkpoint.mjs restore <projectPath> <checkpointId> [--confirm] [--store <dir>] [--json]
  node scripts/checkpoint.mjs prune <projectPath> --keep <N> [--store <dir>] [--json]`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    const cmd = positional[0];
    if (!cmd || flags.help) {
      printUsage();
      process.exit(0);
    }
    let result;
    if (cmd === 'save') {
      if (!positional[1]) throw new Error('Missing <projectPath>');
      result = saveCheckpoint(positional[1], { label: flags.label, store: flags.store });
    } else if (cmd === 'list') {
      if (!positional[1]) throw new Error('Missing <projectPath>');
      result = listCheckpoints(positional[1], { store: flags.store });
    } else if (cmd === 'verify') {
      if (!positional[1] || !positional[2]) throw new Error('Missing <projectPath> <checkpointId>');
      result = verifyCheckpoint(positional[1], positional[2], { store: flags.store });
    } else if (cmd === 'restore') {
      if (!positional[1] || !positional[2]) throw new Error('Missing <projectPath> <checkpointId>');
      result = restoreCheckpoint(positional[1], positional[2], { confirm: Boolean(flags.confirm), store: flags.store });
    } else if (cmd === 'prune') {
      if (!positional[1]) throw new Error('Missing <projectPath>');
      result = pruneCheckpoints(positional[1], { keep: flags.keep ?? 10, store: flags.store });
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (cmd === 'save') {
      console.log(`Saved checkpoint ${result.id} (${result.manifest.fileCount} files, ${result.manifest.totalBytes} bytes) -> ${result.cpDir}`);
    } else if (cmd === 'list') {
      if (result.checkpoints.length === 0) {
        console.log(`No checkpoints found in ${result.store}`);
      } else {
        for (const cp of result.checkpoints) {
          console.log(`${cp.id}  files=${cp.fileCount}  bytes=${cp.totalBytes}  created=${cp.createdAt}`);
        }
      }
    } else if (cmd === 'verify') {
      console.log(`Checkpoint ${result.id}: snapshotValid=${result.snapshotValid} matchesLive=${result.matchesLive} added=${result.diff.added.length} removed=${result.diff.removed.length} modified=${result.diff.modified.length}`);
    } else if (cmd === 'restore') {
      if (result.dryRun) {
        console.log(`DRY RUN restore ${result.id}: would delete ${result.diff.added.length}, restore ${result.diff.removed.length + result.diff.modified.length}. Pass --confirm to apply.`);
      } else {
        console.log(`Restored ${result.id} (safety snapshot: ${result.preRestoreId}).`);
      }
    } else if (cmd === 'prune') {
      console.log(`Pruned ${result.removed.length} checkpoint(s); kept ${result.kept}.`);
    }
  } catch (err) {
    console.error(`[checkpoint] ${err.message}`);
    process.exit(1);
  }
}
