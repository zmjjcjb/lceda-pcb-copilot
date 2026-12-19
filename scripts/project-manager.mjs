#!/usr/bin/env node
/**
 * Workspace-first project manager for JLCEDA Pro PCB Copilot v2.0.
 *
 * Manages self-contained hardware board projects under `projects/<slug>_<layers>l_YYYYMMDD/`,
 * keeping native JLCEDA Pro `.eprj3` folders isolated inside `eda/<slug>/` so JLCEDA Pro's
 * two-way folder sync never ingests non-EDA metadata, checkpoints, trials, or Studio state.
 *
 * Zero external dependencies (Node.js 20+ ESM).
 *
 * Commands:
 *   init <name> [--layers 2|4|6] [--dir <projectsDir>] [--no-date] [--quality ...]
 *               [--draw-mode ...] [--pcb-mode ...] [--craft-profile ...] [--pcb-route-mode ...]
 *               [--description "..."] [--json]
 *   import-sources <project> <path1> [path2 ...] [--move] [--json]
 *   import-eda <project> <eprj3_dir_or_file_or_epro2> [--json]
 *   list [--dir <projectsDir>] [--include-examples] [--json]
 *   info <project> [--json]
 *   validate <project> [--strict] [--json]
 *   log-event <project> --stage <stage> --message <text> [--level info|ok|warn|error] [--json]
 *   render-previews <project> [--watermark "..."] [--theme dark|light] [--json]
 *   check-annotations <project> [--status open|resolved|all] [--json]
 *   resolve-annotation <project> <id> [--note "..."] [--reopen] [--json]
 *   request-confirm <project> --stage <stage> --title <text> [--summary "..."] [--options "a,b"] [--json]
 *   check-confirm <project> [--stage <stage>] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STAGES,
  VALID_CRAFT_PROFILES,
  VALID_PCB_MODES,
  VALID_PCB_ROUTE_MODES,
  computeKpis,
  createSkeletonIr,
  evaluatePowerTree,
  syncWorkflowHashes,
  validateIr,
} from './design-ledger.mjs';
import { parseDocumentSections } from './eprj3-audit.mjs';
import { loadPcbModel } from './pcb-model.mjs';
import { validatePcbSpec } from './pcb-plan.mjs';
import { renderPcbSvg } from './pcb-render-svg.mjs';
import { compileSystemDiagram, renderEsch2ToSvg } from './sch-render-svg.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_PROJECTS_DIR = path.join(REPO_ROOT, 'projects');
export const DEFAULT_EXAMPLES_DIR = path.join(REPO_ROOT, 'examples');

export const PROJECT_SUBDIRS = [
  'sources',
  'eda',
  'sim',
  'preview',
  'audit',
  'docs',
  'exports',
  path.join('exports', 'draft'),
  path.join('exports', 'verified'),
  'studio',
];

const STACKUP_DEFAULTS = {
  1: ['TOP'],
  2: ['TOP', 'BOTTOM'],
  4: ['TOP', 'Inner1(GND)', 'Inner2(PWR)', 'BOTTOM'],
  6: ['TOP', 'Inner1(GND)', 'Inner2(SIG)', 'Inner3(PWR)', 'Inner4(GND)', 'BOTTOM'],
  8: ['TOP', 'Inner1(GND)', 'Inner2(SIG)', 'Inner3(PWR)', 'Inner4(GND)', 'Inner5(SIG)', 'Inner6(GND)', 'BOTTOM'],
};

const VALID_EVENT_LEVELS = new Set(['info', 'ok', 'warn', 'error']);
const VALID_ANN_TARGETS = new Set(['system', 'sch', 'pcb', 'general']);
const VALID_ANN_STATUSES = new Set(['open', 'resolved']);
const IGNORED_COPY_NAMES = new Set(['.git', '.lceda-checkpoints', '.lceda-trials', 'Thumbs.db', '.DS_Store']);

export function readJsonSafe(filePath, fallback = null) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeTextAtomic(filePath, content) {
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

export function resolveInside(rootDir, relPath) {
  if (typeof relPath !== 'string' || relPath.includes('\0')) {
    throw new Error('Invalid path');
  }
  const root = path.resolve(rootDir);
  const candidate = path.resolve(root, relPath);
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes allowed directory: ${relPath}`);
  }
  return candidate;
}

export function sanitizeSlug(name) {
  const raw = String(name || '').trim();
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 64);
  if (ascii && /[a-z0-9]/.test(ascii)) return ascii;
  const suffix = crypto.createHash('sha1').update(raw || 'board').digest('hex').slice(0, 6);
  return `board_${suffix}`;
}

export function formatDateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function normalizeForCompare(p) {
  const full = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

/**
 * Check whether `targetDir` is allowed by JLCEDA Pro V4.1 `APP_PROJECT_DIR`.
 * Never mutates config.json.
 */
export function checkAppProjectDir(targetDir, { configPath } = {}) {
  const isWin = process.platform === 'win32';
  const cfgPath = configPath
    ? path.resolve(configPath)
    : isWin
      ? path.join(os.homedir(), 'Documents', 'LCEDA-Pro', 'config.json')
      : null;

  if (!cfgPath) {
    return { status: 'na', allowed: true, reason: 'Non-Windows host; skipping JLCEDA Pro Windows config check.' };
  }
  if (!fs.existsSync(cfgPath)) {
    return { status: 'info', allowed: null, configPath: cfgPath, reason: 'JLCEDA Pro config.json not found yet.' };
  }
  try {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    const dirs = Array.isArray(cfg.APP_PROJECT_DIR)
      ? cfg.APP_PROJECT_DIR.map((d) => String(d))
      : cfg.APP_PROJECT_DIR
        ? [String(cfg.APP_PROJECT_DIR)]
        : [];
    const targetNorm = path.resolve(targetDir).replace(/[\\/]+$/, '').toLowerCase();
    const allowed = dirs.some((d) => {
      const dn = path.resolve(d).replace(/[\\/]+$/, '').toLowerCase();
      return targetNorm === dn || targetNorm.startsWith(`${dn}${path.sep.toLowerCase()}`) || targetNorm.startsWith(`${dn}\\`) || targetNorm.startsWith(`${dn}/`);
    });
    return {
      status: allowed ? 'ok' : 'warn',
      allowed,
      configPath: cfgPath,
      configuredDirs: dirs,
      reason: allowed
        ? 'Directory is inside JLCEDA Pro APP_PROJECT_DIR.'
        : 'Directory is outside JLCEDA Pro APP_PROJECT_DIR (V4.1 blocks opening .epro2/.epro outside it). Close JLCEDA Pro and run: .\\scripts\\doctor.ps1 -Workspace .\\projects -FixAppProjectDir',
    };
  } catch (err) {
    return { status: 'warn', allowed: null, configPath: cfgPath, reason: `Failed to parse config.json: ${err.message}` };
  }
}

function buildProjectReadme({ name, folderName, layers, description }) {
  return `# ${name}

${description ? `${description}\n\n` : ''}- **工程目录**：\`projects/${folderName}\`
- **默认层数**：${layers} 层
- **单一真源**：\`design-ir.json\`（需求、6 阶段状态、模块、供电树、BOM、PCB 约束、延后项）
- **嘉立创 EDA 原生目录**：\`eda/\`（\`.eprj3\` 严格隔离在此目录内，勿放入无关元数据）

## 常用命令（在仓库根目录执行）

\`\`\`powershell
# 启动离线 HTML 监督工作台
node scripts/studio-server.mjs projects/${folderName} --daemon

# 刷新离线预览 SVG（原理图 + PCB）
node scripts/project-manager.mjs render-previews projects/${folderName} --watermark "草稿 · 未通过审核门"

# 查看工程摘要 / 校验 design-ir
node scripts/project-manager.mjs info projects/${folderName}
node scripts/project-manager.mjs validate projects/${folderName}

# 读取你在网页里提交的确认决定与审图批注
node scripts/project-manager.mjs check-confirm projects/${folderName}
node scripts/project-manager.mjs check-annotations projects/${folderName}

# 导出单文件离线 HTML 快照（可直接双击 file:// 分享/归档）
node scripts/studio-server.mjs export-html projects/${folderName} --out projects/${folderName}/preview/dashboard.html
\`\`\`
`;
}

function buildBomSpecStarter(name) {
  return `# BOM 选型与手册取证台账 — ${name}

> 所有有源 IC 与关键器件在 Stage 2 确认前均需补充立创 C 号、库存、封装、贴片支持（Basic/Extended）以及数据手册 \`documentId\` 与物理页码。阻容/LED/排针优先走零配额本地库。

| 位号 | 模块 | 型号 (MPN) | 立创编号 | 封装 | 数量 | 库存 | 贴片档位 | 关键参数 / 替代料 | 手册依据 (\`documentId\` + 页码) |
|---|---|---|---|---|---:|---:|---|---|---|
| *(待 Stage 2 填充)* | | | | | | | | | |
`;
}

/**
 * Initialize a new hardware board workspace under `projectsDir`.
 */
export function initProject(rawName, opts = {}) {
  const name = String(rawName || '').trim();
  if (!name) throw new Error('Project name is required');

  const layers = Number(opts.layers ?? 2);
  if (!Number.isInteger(layers) || !STACKUP_DEFAULTS[layers]) {
    throw new Error(`Invalid --layers "${opts.layers}" (expected one of: ${Object.keys(STACKUP_DEFAULTS).join(', ')})`);
  }

  const pcbMode = opts.pcbMode || null;
  const craftProfile = opts.craftProfile || 'balanced';
  const pcbRouteMode = opts.pcbRouteMode || null;
  if (pcbMode && !VALID_PCB_MODES.has(pcbMode)) {
    throw new Error(`Invalid --pcb-mode "${pcbMode}" (expected "standard" or "master")`);
  }
  if (!VALID_CRAFT_PROFILES.has(craftProfile)) {
    throw new Error(`Invalid --craft-profile "${craftProfile}" (expected one of: ${[...VALID_CRAFT_PROFILES].join(', ')})`);
  }
  if (pcbRouteMode && !VALID_PCB_ROUTE_MODES.has(pcbRouteMode)) {
    throw new Error(`Invalid --pcb-route-mode "${pcbRouteMode}" (expected "router", "hybrid", or "manual")`);
  }

  const projectsDir = path.resolve(opts.projectsDir || DEFAULT_PROJECTS_DIR);
  fs.mkdirSync(projectsDir, { recursive: true });

  const slug = sanitizeSlug(opts.slug || name);
  const folderName = opts.noDate ? slug : `${slug}_${layers}l_${formatDateStamp(opts.now || new Date())}`;
  const projectDir = resolveInside(projectsDir, folderName);

  if (fs.existsSync(projectDir)) {
    throw new Error(`Project directory already exists: ${projectDir}`);
  }

  for (const sub of PROJECT_SUBDIRS) {
    fs.mkdirSync(path.join(projectDir, sub), { recursive: true });
  }

  const nowIso = new Date().toISOString();
  const description = String(opts.description || '').trim();

  const meta = {
    schemaVersion: 1,
    id: folderName,
    name,
    slug,
    layers,
    description,
    edaPath: null, // relative to projectDir, e.g. "eda/my_board"
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  writeJsonAtomic(path.join(projectDir, 'project.json'), meta);

  const ir = createSkeletonIr({
    name,
    qualityTier: opts.qualityTier || 'balanced',
    drawMode: opts.drawMode || 'hybrid',
    pcbMode,
    craftProfile,
    pcbRouteMode,
  });
  ir.meta.description = description;
  ir.pcb.stackup = { layers, order: [...STACKUP_DEFAULTS[layers]] };
  syncWorkflowHashes(ir);
  writeJsonAtomic(path.join(projectDir, 'design-ir.json'), ir);

  writeTextAtomic(path.join(projectDir, 'README.md'), buildProjectReadme({ name, folderName, layers, description }));
  writeTextAtomic(path.join(projectDir, 'BOM_SPEC.md'), buildBomSpecStarter(name));

  appendEvent(projectDir, {
    stage: 'requirements',
    level: 'ok',
    message: `初始化工程「${name}」（${layers} 层）`,
    detail: { folderName, slug, layers },
  });

  const warnings = [];
  if (!pcbMode) {
    warnings.push('meta.pcbMode 未设置 — 请在 Stage 1 请用户选择 standard（标准模式，快速跑通 DRC 0）或 master（大师模式，6 维工艺分 + 4 档画像）。');
  }
  if (!pcbRouteMode) {
    warnings.push('meta.pcbRouteMode 未设置 — 请在 Stage 1 请用户选择 router（布线器，快省 token）、hybrid（推荐：关键网手绘锁定 + 其余批量）或 manual（AI 手绘，慢且耗 token）。');
  }
  const appDirCheck = checkAppProjectDir(projectsDir, { configPath: opts.configPath });
  if (appDirCheck.status === 'warn') {
    warnings.push(appDirCheck.reason);
  }

  return {
    id: folderName,
    projectDir,
    meta,
    warnings,
    appProjectDir: appDirCheck,
  };
}

function uniqueDestPath(dir, baseName, srcBuf = null) {
  const safe = path.basename(baseName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file';
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(dir, safe);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    if (srcBuf) {
      try {
        const existing = fs.readFileSync(candidate);
        if (existing.equals(srcBuf)) return { path: candidate, reused: true };
      } catch {
        // continue
      }
    }
    candidate = path.join(dir, `${stem}_${idx}${ext}`);
    idx += 1;
  }
  return { path: candidate, reused: false };
}

function copyDirFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (IGNORED_COPY_NAMES.has(ent.name)) continue;
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) copyDirFiltered(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

/**
 * Copy (or move) user reference files/directories into `<project>/sources/`.
 */
export function importSources(projectDir, sourcePaths, { move = false } = {}) {
  const proj = path.resolve(projectDir);
  if (!fs.existsSync(proj)) throw new Error(`Project not found: ${proj}`);
  const sourcesDir = path.join(proj, 'sources');
  fs.mkdirSync(sourcesDir, { recursive: true });

  const imported = [];
  for (const raw of sourcePaths) {
    const src = path.resolve(raw);
    if (!fs.existsSync(src)) throw new Error(`Source not found: ${src}`);
    const st = fs.statSync(src);
    if (st.isFile()) {
      const buf = st.size <= 32 * 1024 * 1024 ? fs.readFileSync(src) : null;
      const { path: dst, reused } = uniqueDestPath(sourcesDir, path.basename(src), buf);
      if (normalizeForCompare(src) === normalizeForCompare(dst)) {
        imported.push({ src, dst, action: 'skipped' });
        continue;
      }
      if (!reused) {
        if (move) {
          try {
            fs.renameSync(src, dst);
          } catch {
            fs.copyFileSync(src, dst);
            fs.unlinkSync(src);
          }
        } else {
          fs.copyFileSync(src, dst);
        }
      }
      imported.push({ src, dst, action: reused ? 'deduplicated' : move ? 'moved' : 'copied' });
    } else if (st.isDirectory()) {
      const { path: dst } = uniqueDestPath(sourcesDir, path.basename(src));
      copyDirFiltered(src, dst);
      if (move) fs.rmSync(src, { recursive: true, force: true });
      imported.push({ src, dst, action: move ? 'moved-dir' : 'copied-dir' });
    }
  }

  if (imported.length > 0) {
    appendEvent(proj, {
      stage: 'requirements',
      level: 'info',
      message: `导入 ${imported.length} 份原始资料到 sources/`,
      detail: imported.map((x) => path.basename(x.dst)),
    });
  }
  return imported;
}

/**
 * Copy an existing JLCEDA Pro project (`.eprj3` folder, `.eprj3` file, `.epro2`, `.eprj2`)
 * into `<project>/eda/` cleanly (never mutating the source).
 */
export function importEda(projectDir, edaSourcePath) {
  const proj = path.resolve(projectDir);
  if (!fs.existsSync(proj)) throw new Error(`Project not found: ${proj}`);
  const src = path.resolve(edaSourcePath);
  if (!fs.existsSync(src)) throw new Error(`EDA source not found: ${src}`);

  const edaRoot = path.join(proj, 'eda');
  fs.mkdirSync(edaRoot, { recursive: true });
  const st = fs.statSync(src);
  let targetDirOrFile;

  if (st.isFile() && src.toLowerCase().endsWith('.eprj3')) {
    const parent = path.dirname(src);
    const { path: dst } = uniqueDestPath(edaRoot, path.basename(parent));
    copyDirFiltered(parent, dst);
    targetDirOrFile = dst;
  } else if (st.isDirectory()) {
    const { path: dst } = uniqueDestPath(edaRoot, path.basename(src));
    copyDirFiltered(src, dst);
    targetDirOrFile = dst;
  } else if (st.isFile() && /\.(epro2?|eprj2|esch2|epcb2)$/i.test(src)) {
    const { path: dst, reused } = uniqueDestPath(edaRoot, path.basename(src));
    if (!reused) fs.copyFileSync(src, dst);
    targetDirOrFile = dst;
  } else {
    throw new Error(`Unsupported EDA source (expected .eprj3 folder/file, .epro2, .epro, .eprj2, .esch2, or .epcb2): ${src}`);
  }

  const rel = path.relative(proj, targetDirOrFile).replace(/\\/g, '/');
  const metaPath = path.join(proj, 'project.json');
  const meta = readJsonSafe(metaPath, { schemaVersion: 1, id: path.basename(proj), name: path.basename(proj) });
  meta.edaPath = rel;
  meta.updatedAt = new Date().toISOString();
  writeJsonAtomic(metaPath, meta);

  appendEvent(proj, {
    stage: 'requirements',
    level: 'ok',
    message: `导入嘉立创 EDA 工程到 ${rel}`,
    detail: { edaPath: rel },
  });

  return { edaPath: rel, fullPath: targetDirOrFile };
}

function walkByExt(dir, exts, maxDepth = 5) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const st = fs.statSync(dir);
  if (st.isFile()) {
    const low = dir.toLowerCase();
    return exts.some((e) => low.endsWith(e)) ? [dir] : [];
  }
  const walk = (d, depth) => {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (IGNORED_COPY_NAMES.has(ent.name) || ent.name === 'node_modules') continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile()) {
        const low = ent.name.toLowerCase();
        if (exts.some((e) => low.endsWith(e))) out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out.sort();
}

export function resolveEdaDir(projectDir, meta = null) {
  const proj = path.resolve(projectDir);
  if (meta?.edaPath) {
    try {
      const candidate = resolveInside(proj, meta.edaPath);
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore invalid path
    }
  }
  const edaDir = path.join(proj, 'eda');
  if (fs.existsSync(edaDir) && fs.statSync(edaDir).isDirectory()) {
    const manifests = walkByExt(edaDir, ['.eprj3'], 3);
    if (manifests.length > 0) return path.dirname(manifests[0]);
    const subFiles = walkByExt(edaDir, ['.esch2', '.epcb2', '.epro2', '.epro', '.eprj2'], 3);
    if (subFiles.length > 0) return edaDir;
  }
  // Fallback for legacy/external project dirs that contain .eprj3 directly
  const rootManifests = walkByExt(proj, ['.eprj3'], 2).filter((p) => {
    const rel = path.relative(proj, p).replace(/\\/g, '/');
    return !rel.startsWith('sources/') && !rel.startsWith('exports/');
  });
  if (rootManifests.length > 0) return path.dirname(rootManifests[0]);
  return null;
}

export function listSchematicSheets(eschFiles, baseDir) {
  const sheets = [];
  for (const ef of eschFiles) {
    const rel = path.relative(baseDir, ef).replace(/\\/g, '/');
    const fileName = path.basename(ef);
    try {
      const { sections } = parseDocumentSections(ef);
      const pages = sections.filter((s) => s.docType === 'SCH_PAGE');
      if (pages.length === 0) {
        sheets.push({ file: rel, fileName, pageIndex: 0, title: fileName, pageCount: 0 });
      } else {
        pages.forEach((pg, idx) => {
          const meta = pg.records.find((r) => r.head.type === 'META')?.body || {};
          const title = String(meta.title || meta.name || `Page ${idx + 1}`);
          sheets.push({
            id: `${rel}::${idx}`,
            file: rel,
            fileName,
            pageIndex: idx,
            title,
            pageCount: pages.length,
          });
        });
      }
    } catch {
      sheets.push({ id: `${rel}::0`, file: rel, fileName, pageIndex: 0, title: fileName, pageCount: 1 });
    }
  }
  return sheets;
}

// ---------- Events (studio/events.jsonl) ----------

export function appendEvent(projectDir, { stage = 'requirements', level = 'info', message = '', detail = null } = {}) {
  const proj = path.resolve(projectDir);
  const studioDir = path.join(proj, 'studio');
  fs.mkdirSync(studioDir, { recursive: true });
  const ev = {
    id: `ev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    ts: new Date().toISOString(),
    stage: STAGES.includes(stage) ? stage : 'general',
    level: VALID_EVENT_LEVELS.has(level) ? level : 'info',
    message: String(message || '').slice(0, 1000),
    ...(detail !== null && detail !== undefined ? { detail } : {}),
  };
  fs.appendFileSync(path.join(studioDir, 'events.jsonl'), `${JSON.stringify(ev)}\n`, 'utf8');
  return ev;
}

export function readEvents(projectDir, { limit = 100 } = {}) {
  const file = path.join(path.resolve(projectDir), 'studio', 'events.jsonl');
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {
      // skip corrupted line
    }
  }
  return limit > 0 && out.length > limit ? out.slice(-limit) : out;
}

// ---------- Annotations (studio/annotations.jsonl) ----------

function annotationsFile(projectDir) {
  return path.join(path.resolve(projectDir), 'studio', 'annotations.jsonl');
}

export function readAnnotations(projectDir, { status = 'all' } = {}) {
  const file = annotationsFile(projectDir);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj && obj.id) out.push(obj);
    } catch {
      // skip malformed line
    }
  }
  if (status === 'all') return out;
  return out.filter((a) => a.status === status);
}

function saveAnnotations(projectDir, list) {
  const body = list.map((a) => JSON.stringify(a)).join('\n') + (list.length ? '\n' : '');
  writeTextAtomic(annotationsFile(projectDir), body);
}

export function addAnnotation(projectDir, data = {}) {
  const text = String(data.text || '').trim();
  if (!text) throw new Error('Annotation text is required');
  if (text.length > 2000) throw new Error('Annotation text exceeds 2000 chars');

  const target = VALID_ANN_TARGETS.has(data.target) ? data.target : 'general';
  const xPct = Number.isFinite(Number(data.xPct)) ? Math.max(0, Math.min(100, Number(data.xPct))) : null;
  const yPct = Number.isFinite(Number(data.yPct)) ? Math.max(0, Math.min(100, Number(data.yPct))) : null;

  const list = readAnnotations(projectDir);
  const item = {
    id: `ann_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    target,
    page: String(data.page || '').slice(0, 200),
    xPct: xPct !== null ? Math.round(xPct * 100) / 100 : null,
    yPct: yPct !== null ? Math.round(yPct * 100) / 100 : null,
    nativeId: String(data.nativeId || '').slice(0, 160),
    net: String(data.net || '').slice(0, 120),
    category: String(data.category || '其他').slice(0, 40),
    text,
    status: 'open',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolutionNote: '',
  };
  list.push(item);
  saveAnnotations(projectDir, list);
  appendEvent(projectDir, {
    stage: target === 'pcb' ? 'pcb' : target === 'sch' || target === 'system' ? 'schematic' : 'requirements',
    level: 'warn',
    message: `新增审图批注 [${item.category}]：${text.slice(0, 80)}`,
    detail: { id: item.id, target, page: item.page },
  });
  return item;
}

export function updateAnnotation(projectDir, id, patch = {}) {
  const list = readAnnotations(projectDir);
  const idx = list.findIndex((a) => a.id === id);
  if (idx === -1) throw new Error(`Annotation not found: ${id}`);
  const item = { ...list[idx] };
  if (patch.status !== undefined) {
    if (!VALID_ANN_STATUSES.has(patch.status)) {
      throw new Error(`Invalid status "${patch.status}" (expected open|resolved)`);
    }
    item.status = patch.status;
    item.resolvedAt = patch.status === 'resolved' ? new Date().toISOString() : null;
  }
  if (patch.resolutionNote !== undefined) {
    item.resolutionNote = String(patch.resolutionNote || '').slice(0, 1000);
  }
  list[idx] = item;
  saveAnnotations(projectDir, list);
  if (patch.status === 'resolved') {
    appendEvent(projectDir, {
      stage: item.target === 'pcb' ? 'pcb' : 'schematic',
      level: 'ok',
      message: `已处理批注 ${item.id}${item.resolutionNote ? `：${item.resolutionNote.slice(0, 80)}` : ''}`,
    });
  }
  return item;
}

export function deleteAnnotation(projectDir, id) {
  const list = readAnnotations(projectDir);
  const next = list.filter((a) => a.id !== id);
  if (next.length === list.length) throw new Error(`Annotation not found: ${id}`);
  saveAnnotations(projectDir, next);
  return { deleted: id, remaining: next.length };
}

// ---------- Confirm Gate (studio/confirm.json) ----------

function confirmFile(projectDir) {
  return path.join(path.resolve(projectDir), 'studio', 'confirm.json');
}

export function readConfirm(projectDir) {
  const data = readJsonSafe(confirmFile(projectDir), null);
  if (!data || typeof data !== 'object') {
    return { schemaVersion: 1, activeStage: null, stages: {} };
  }
  return {
    schemaVersion: 1,
    activeStage: data.activeStage || null,
    stages: data.stages && typeof data.stages === 'object' ? data.stages : {},
  };
}

export function writeConfirmRequest(projectDir, stage, req = {}) {
  if (!STAGES.includes(stage)) {
    throw new Error(`Invalid stage "${stage}" (expected one of: ${STAGES.join(', ')})`);
  }
  const state = readConfirm(projectDir);
  const now = new Date().toISOString();
  const prev = state.stages[stage] || {};
  state.stages[stage] = {
    ...prev,
    request: {
      title: String(req.title || `确认阶段：${stage}`).slice(0, 200),
      summary: String(req.summary || '').slice(0, 4000),
      options: Array.isArray(req.options) ? req.options.map((o) => String(o)).slice(0, 12) : [],
      questions: Array.isArray(req.questions) ? req.questions.map((q) => String(q)).slice(0, 20) : [],
      requestedAt: now,
    },
    status: 'pending',
    updatedAt: now,
  };
  state.activeStage = stage;
  writeJsonAtomic(confirmFile(projectDir), state);
  appendEvent(projectDir, {
    stage,
    level: 'warn',
    message: `等待用户确认：${state.stages[stage].request.title}`,
  });
  return state.stages[stage];
}

export function submitConfirmDecision(projectDir, stage, payload = {}) {
  if (!STAGES.includes(stage)) {
    throw new Error(`Invalid stage "${stage}" (expected one of: ${STAGES.join(', ')})`);
  }
  const state = readConfirm(projectDir);
  const now = new Date().toISOString();
  const prev = state.stages[stage] || {};

  const action = String(payload.action || 'approve').slice(0, 40); // approve | draft | revise | custom
  const choices = payload.choices && typeof payload.choices === 'object' ? payload.choices : {};

  // Validate PCB dual-axis choices if supplied
  if (choices.pcbMode !== undefined && choices.pcbMode !== null && choices.pcbMode !== '' && !VALID_PCB_MODES.has(choices.pcbMode)) {
    throw new Error(`Invalid pcbMode "${choices.pcbMode}"`);
  }
  if (choices.craftProfile !== undefined && choices.craftProfile !== null && choices.craftProfile !== '' && !VALID_CRAFT_PROFILES.has(choices.craftProfile)) {
    throw new Error(`Invalid craftProfile "${choices.craftProfile}"`);
  }
  if (choices.pcbRouteMode !== undefined && choices.pcbRouteMode !== null && choices.pcbRouteMode !== '' && !VALID_PCB_ROUTE_MODES.has(choices.pcbRouteMode)) {
    throw new Error(`Invalid pcbRouteMode "${choices.pcbRouteMode}"`);
  }

  const decision = {
    action,
    choices,
    note: String(payload.note || '').slice(0, 4000),
    submittedAt: now,
  };

  state.stages[stage] = {
    ...prev,
    decision,
    status: action === 'revise' ? 'revise_requested' : 'confirmed',
    updatedAt: now,
  };
  if (state.activeStage === stage && action !== 'revise') {
    state.activeStage = null;
  }
  writeJsonAtomic(confirmFile(projectDir), state);

  const labelMap = { approve: '已批准', draft: '授权先画初版', revise: '要求修改' };
  appendEvent(projectDir, {
    stage,
    level: action === 'revise' ? 'warn' : 'ok',
    message: `用户在网页提交确认（${stage}）：${labelMap[action] || action}`,
    detail: { action, choices },
  });
  return state.stages[stage];
}

// ---------- Discovery & Inspection ----------

function listRelFiles(dir, rootForRel, maxDepth = 3) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (d, depth) => {
    if (depth > maxDepth) return;
    let ents = [];
    try {
      ents = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (ent.name === '.git' || ent.name === 'Thumbs.db' || ent.name === '.DS_Store') continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile()) {
        const st = fs.statSync(full);
        out.push({
          name: ent.name,
          path: path.relative(rootForRel, full).replace(/\\/g, '/'),
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function findTrialsFile(projectDir, edaDir) {
  const candidates = [];
  if (edaDir) {
    const base = fs.existsSync(edaDir) && fs.statSync(edaDir).isFile() ? path.dirname(edaDir) : edaDir;
    candidates.push(path.join(path.dirname(base), '.lceda-trials', path.basename(base), 'trials.json'));
  }
  candidates.push(path.join(projectDir, 'audit', 'trials.json'));
  candidates.push(path.join(path.dirname(projectDir), '.lceda-trials', path.basename(projectDir), 'trials.json'));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // Scan eda/.lceda-trials/*/trials.json
  const trialsRoot = path.join(projectDir, 'eda', '.lceda-trials');
  if (fs.existsSync(trialsRoot)) {
    const found = walkByExt(trialsRoot, ['trials.json'], 2);
    if (found.length > 0) return found[0];
  }
  return null;
}

export function discoverExampleProjects(examplesDir = DEFAULT_EXAMPLES_DIR) {
  const dir = path.resolve(examplesDir);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (ent.isFile() && ent.name.endsWith('-design-ir.json')) {
      const full = path.join(dir, ent.name);
      const ir = readJsonSafe(full, null);
      if (!ir) continue;
      const slug = ent.name.replace(/-design-ir\.json$/, '');
      const kpis = computeKpis(ir);
      out.push({
        id: `example:${slug}`,
        name: ir.meta?.name || slug,
        description: ir.meta?.description || '',
        layers: ir.pcb?.stackup?.layers || 2,
        readOnly: true,
        isExample: true,
        irPath: full,
        stages: ir.workflow?.stages || {},
        pcbMode: ir.meta?.pcbMode || null,
        craftProfile: ir.meta?.craftProfile || 'balanced',
        pcbRouteMode: ir.meta?.pcbRouteMode || null,
        kpis,
        openAnnotations: 0,
        pendingConfirm: false,
        blockers: null,
        craftScore: null,
      });
    }
  }
  return out;
}

export function discoverProjects({ workspaceDir = REPO_ROOT, projectsDir = null, examplesDir = null, includeExamples = false } = {}) {
  const pDir = path.resolve(projectsDir || path.join(workspaceDir, 'projects'));
  const projects = [];
  if (fs.existsSync(pDir)) {
    for (const ent of fs.readdirSync(pDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const full = path.join(pDir, ent.name);
      const hasMarker =
        fs.existsSync(path.join(full, 'project.json')) ||
        fs.existsSync(path.join(full, 'design-ir.json')) ||
        fs.existsSync(path.join(full, 'eda'));
      if (!hasMarker) continue;
      try {
        const info = inspectProjectSummary(full);
        projects.push(info);
      } catch {
        // skip unreadable entry
      }
    }
  }
  // Sort newest updated first
  projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const examples = includeExamples ? discoverExampleProjects(examplesDir || path.join(workspaceDir, 'examples')) : [];
  return { projects, examples, projectsDir: pDir };
}

function inspectProjectSummary(projectDir) {
  const proj = path.resolve(projectDir);
  const meta = readJsonSafe(path.join(proj, 'project.json'), null);
  const ir = readJsonSafe(path.join(proj, 'design-ir.json'), null);
  const audit = readJsonSafe(path.join(proj, 'audit', 'eprj3-audit.json'), null);
  const craft = readJsonSafe(path.join(proj, 'audit', 'craft-score.json'), null);
  const annotations = readAnnotations(proj, { status: 'open' });
  const confirm = readConfirm(proj);
  const events = readEvents(proj, { limit: 1 });
  const kpis = ir ? computeKpis(ir) : null;
  const edaDir = resolveEdaDir(proj, meta);
  const hasPcb = edaDir ? walkByExt(edaDir, ['.epcb2'], 4).length > 0 : false;
  const hasSch = edaDir ? walkByExt(edaDir, ['.esch2'], 4).length > 0 : false;
  const updatedAt = events[0]?.ts || ir?.meta?.updatedAt || meta?.updatedAt || meta?.createdAt || null;

  return {
    id: meta?.id || path.basename(proj),
    name: ir?.meta?.name || meta?.name || path.basename(proj),
    description: ir?.meta?.description || meta?.description || '',
    layers: ir?.pcb?.stackup?.layers || meta?.layers || 2,
    projectDir: proj,
    readOnly: false,
    isExample: false,
    hasSch,
    hasPcb,
    stages: ir?.workflow?.stages || {},
    pcbMode: ir?.meta?.pcbMode || null,
    craftProfile: ir?.meta?.craftProfile || 'balanced',
    pcbRouteMode: ir?.meta?.pcbRouteMode || null,
    kpis,
    openAnnotations: annotations.length,
    pendingConfirm: Boolean(confirm.activeStage),
    activeConfirmStage: confirm.activeStage,
    blockers: audit?.counts?.blocker ?? null,
    warnings: audit?.counts?.warning ?? null,
    craftScore: craft?.score ?? null,
    craftGrade: craft?.effectiveGrade ?? null,
    updatedAt,
  };
}

export function inspectExampleProject(exampleEntry) {
  const ir = readJsonSafe(exampleEntry.irPath, null);
  if (!ir) throw new Error(`Example design-ir not found: ${exampleEntry.irPath}`);
  const powerTree = evaluatePowerTree(ir);
  const kpis = computeKpis(ir);
  const validation = validateIr(ir);
  return {
    id: exampleEntry.id,
    name: ir.meta?.name || exampleEntry.name,
    readOnly: true,
    isExample: true,
    projectDir: path.dirname(exampleEntry.irPath),
    meta: {
      id: exampleEntry.id,
      name: ir.meta?.name || exampleEntry.name,
      description: ir.meta?.description || '',
      layers: ir.pcb?.stackup?.layers || 2,
    },
    ir,
    powerTree,
    kpis,
    validation,
    eda: { dir: null, eschFiles: [], epcbFiles: [], sheets: [], archives: [] },
    audit: null,
    craft: null,
    trials: null,
    confirm: { schemaVersion: 1, activeStage: null, stages: {} },
    annotations: [],
    events: [],
    files: { sources: [], preview: [], docs: [], sim: [], audit: [], exportsDraft: [], exportsVerified: [] },
    releaseManifests: { draft: null, verified: null },
    appProjectDir: { status: 'na', allowed: true },
    studioLock: null,
  };
}

export function inspectProject(projectDir, { configPath } = {}) {
  const proj = path.resolve(projectDir);
  if (!fs.existsSync(proj)) throw new Error(`Project not found: ${proj}`);

  const meta = readJsonSafe(path.join(proj, 'project.json'), {
    schemaVersion: 1,
    id: path.basename(proj),
    name: path.basename(proj),
    layers: 2,
    description: '',
  });
  const irPath = path.join(proj, 'design-ir.json');
  const ir = readJsonSafe(irPath, null);
  const powerTree = ir ? evaluatePowerTree(ir) : null;
  const kpis = ir ? computeKpis(ir) : null;
  const validation = ir ? validateIr(ir) : null;

  const edaDir = resolveEdaDir(proj, meta);
  const eschFiles = edaDir ? walkByExt(edaDir, ['.esch2'], 4) : [];
  const epcbFiles = edaDir ? walkByExt(edaDir, ['.epcb2'], 4) : [];
  const archives = edaDir ? walkByExt(edaDir, ['.epro2', '.epro', '.eprj2'], 3) : [];
  const sheets = listSchematicSheets(eschFiles, proj);

  const audit = readJsonSafe(path.join(proj, 'audit', 'eprj3-audit.json'), null);
  const craft = readJsonSafe(path.join(proj, 'audit', 'craft-score.json'), null);
  const trialsPath = findTrialsFile(proj, edaDir);
  const trials = trialsPath ? readJsonSafe(trialsPath, null) : null;
  const confirm = readConfirm(proj);
  const annotations = readAnnotations(proj);
  const events = readEvents(proj, { limit: 150 });
  const studioLock = readJsonSafe(path.join(proj, 'studio', 'lock.json'), null);

  const rootDocs = [];
  for (const fname of ['README.md', 'BOM_SPEC.md']) {
    const fp = path.join(proj, fname);
    if (fs.existsSync(fp)) {
      const st = fs.statSync(fp);
      rootDocs.push({ name: fname, path: fname, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  const docs = [...rootDocs, ...listRelFiles(path.join(proj, 'docs'), proj, 2), ...listRelFiles(path.join(proj, 'audit'), proj, 2).filter((f) => f.name.endsWith('.md'))];

  return {
    id: meta.id || path.basename(proj),
    name: ir?.meta?.name || meta.name || path.basename(proj),
    readOnly: false,
    isExample: false,
    projectDir: proj,
    meta,
    ir,
    powerTree,
    kpis,
    validation,
    eda: {
      dir: edaDir ? path.relative(proj, edaDir).replace(/\\/g, '/') || '.' : null,
      absDir: edaDir,
      eschFiles: eschFiles.map((f) => path.relative(proj, f).replace(/\\/g, '/')),
      epcbFiles: epcbFiles.map((f) => path.relative(proj, f).replace(/\\/g, '/')),
      archives: archives.map((f) => path.relative(proj, f).replace(/\\/g, '/')),
      sheets,
    },
    audit,
    craft,
    trials,
    confirm,
    annotations,
    events,
    files: {
      sources: listRelFiles(path.join(proj, 'sources'), proj, 3),
      preview: listRelFiles(path.join(proj, 'preview'), proj, 2),
      docs,
      sim: listRelFiles(path.join(proj, 'sim'), proj, 2),
      audit: listRelFiles(path.join(proj, 'audit'), proj, 2),
      exportsDraft: listRelFiles(path.join(proj, 'exports', 'draft'), proj, 3),
      exportsVerified: listRelFiles(path.join(proj, 'exports', 'verified'), proj, 3),
    },
    releaseManifests: {
      draft: readJsonSafe(path.join(proj, 'exports', 'draft', 'release-manifest.json'), null),
      verified: readJsonSafe(path.join(proj, 'exports', 'verified', 'release-manifest.json'), null),
    },
    appProjectDir: checkAppProjectDir(proj, { configPath }),
    studioLock,
  };
}

/**
 * Lightweight fingerprint string for change detection (SSE / polling).
 */
export function computeProjectFingerprint(projectDir) {
  const proj = path.resolve(projectDir);
  const hash = crypto.createHash('sha1');
  const watchRel = ['project.json', 'design-ir.json', 'BOM_SPEC.md', 'README.md', 'studio', 'audit', 'docs', 'preview', 'eda', 'exports', 'sources', 'sim'];
  for (const r of watchRel) {
    const full = path.join(proj, r);
    if (!fs.existsSync(full)) continue;
    const st = fs.statSync(full);
    if (st.isFile()) {
      hash.update(`${r}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
    } else if (st.isDirectory()) {
      const files = listRelFiles(full, proj, 4);
      for (const f of files) {
        if (f.name === 'server.log' || f.name === 'lock.json') continue;
        hash.update(`${f.path}:${f.size}:${Math.trunc(f.mtimeMs)}\n`);
      }
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Validate project folder structure, design-ir.json, pcb spec, and APP_PROJECT_DIR.
 */
export function validateProject(projectDir, { configPath } = {}) {
  const proj = path.resolve(projectDir);
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(proj)) {
    return { ok: false, errors: [`Project directory does not exist: ${proj}`], warnings };
  }
  if (!fs.existsSync(path.join(proj, 'project.json'))) {
    warnings.push('Missing project.json (legacy or uninitialized workspace folder).');
  }
  const irPath = path.join(proj, 'design-ir.json');
  if (!fs.existsSync(irPath)) {
    errors.push('Missing design-ir.json');
  } else {
    const ir = readJsonSafe(irPath, null);
    if (!ir) {
      errors.push('design-ir.json is not valid JSON');
    } else {
      const irRes = validateIr(ir);
      errors.push(...irRes.errors);
      warnings.push(...irRes.warnings);
      const pcbRes = validatePcbSpec(ir);
      errors.push(...pcbRes.errors);
      warnings.push(...pcbRes.warnings);
    }
  }
  const appCheck = checkAppProjectDir(proj, { configPath });
  if (appCheck.status === 'warn') warnings.push(appCheck.reason);

  return { ok: errors.length === 0, projectDir: proj, errors, warnings, appProjectDir: appCheck };
}

/**
 * Offline render of system block diagram, schematic sheets, and PCB views into `preview/`.
 */
export function renderProjectPreviews(projectDir, { watermark = '', theme = 'dark' } = {}) {
  const proj = path.resolve(projectDir);
  const info = inspectProject(proj);
  const previewDir = path.join(proj, 'preview');
  fs.mkdirSync(previewDir, { recursive: true });

  const generated = [];
  const errors = [];

  if (info.ir) {
    try {
      const { svg } = compileSystemDiagram(info.ir, { sheetSize: 'A4', watermark });
      const out = path.join(previewDir, 'page1-system.svg');
      writeTextAtomic(out, svg);
      generated.push({ kind: 'system', file: 'preview/page1-system.svg', title: '系统框图' });
    } catch (err) {
      errors.push(`system-diagram: ${err.message}`);
    }
  }

  for (const sheet of info.eda.sheets) {
    try {
      const absEsch = resolveInside(proj, sheet.file);
      const svg = renderEsch2ToSvg(absEsch, { watermark, pageIndex: sheet.pageIndex });
      const safeBase = sanitizeSlug(path.basename(sheet.file, path.extname(sheet.file)));
      const outName = `sch_${safeBase}_p${sheet.pageIndex + 1}.svg`;
      writeTextAtomic(path.join(previewDir, outName), svg);
      generated.push({ kind: 'sch', file: `preview/${outName}`, title: sheet.title, source: sheet.file, pageIndex: sheet.pageIndex });
    } catch (err) {
      errors.push(`sch(${sheet.file}#${sheet.pageIndex}): ${err.message}`);
    }
  }

  if (info.eda.epcbFiles.length > 0) {
    try {
      const absEpcb = resolveInside(proj, info.eda.epcbFiles[0]);
      const model = loadPcbModel(absEpcb);
      for (const view of ['all', 'top', 'bottom']) {
        const { svg } = renderPcbSvg(model, {
          layers: view,
          theme,
          ratsnest: true,
          audit: info.audit,
          watermark,
        });
        const outName = `pcb_${view}.svg`;
        writeTextAtomic(path.join(previewDir, outName), svg);
        generated.push({ kind: 'pcb', file: `preview/${outName}`, view, source: info.eda.epcbFiles[0] });
      }
    } catch (err) {
      errors.push(`pcb: ${err.message}`);
    }
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    watermark,
    theme,
    files: generated,
    errors,
  };
  writeJsonAtomic(path.join(previewDir, 'manifest.json'), manifest);

  appendEvent(proj, {
    stage: info.eda.epcbFiles.length > 0 ? 'pcb' : 'schematic',
    level: errors.length > 0 ? 'warn' : 'info',
    message: `刷新离线 SVG 预览：成功 ${generated.length} 张${errors.length ? `，失败 ${errors.length} 张` : ''}`,
  });

  return manifest;
}

// ---------- CLI ----------

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const bools = new Set(['json', 'help', 'no-date', 'move', 'copy', 'strict', 'include-examples', 'reopen']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (bools.has(k)) flags[k] = true;
      else {
        flags[k] = argv[i + 1];
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    const cmd = positional[0];
    if (!cmd || flags.help) {
      console.log(`Usage:
  node scripts/project-manager.mjs init <name> [--layers 2|4|6] [--dir <projectsDir>] [--no-date] [--quality balanced|quality] [--draw-mode hybrid|manual] [--pcb-mode standard|master] [--craft-profile balanced|hand-solder|smt-compact|exam] [--pcb-route-mode router|hybrid|manual] [--description "..."] [--json]
  node scripts/project-manager.mjs import-sources <project> <path1> [path2 ...] [--move] [--json]
  node scripts/project-manager.mjs import-eda <project> <eprj3_or_epro2> [--json]
  node scripts/project-manager.mjs list [--dir <projectsDir>] [--include-examples] [--json]
  node scripts/project-manager.mjs info <project> [--json]
  node scripts/project-manager.mjs validate <project> [--strict] [--json]
  node scripts/project-manager.mjs log-event <project> --stage <stage> --message <text> [--level info|ok|warn|error] [--json]
  node scripts/project-manager.mjs render-previews <project> [--watermark "..."] [--theme dark|light] [--json]
  node scripts/project-manager.mjs check-annotations <project> [--status open|resolved|all] [--json]
  node scripts/project-manager.mjs resolve-annotation <project> <id> [--note "..."] [--reopen] [--json]
  node scripts/project-manager.mjs request-confirm <project> --stage <stage> --title <text> [--summary "..."] [--options "a,b"] [--json]
  node scripts/project-manager.mjs check-confirm <project> [--stage <stage>] [--json]`);
      process.exit(0);
    }

    if (cmd === 'init') {
      const res = initProject(positional[1], {
        layers: flags.layers !== undefined ? Number(flags.layers) : 2,
        projectsDir: flags.dir,
        slug: flags.slug,
        noDate: Boolean(flags['no-date']),
        qualityTier: flags.quality,
        drawMode: flags['draw-mode'],
        pcbMode: flags['pcb-mode'],
        craftProfile: flags['craft-profile'],
        pcbRouteMode: flags['pcb-route-mode'],
        description: flags.description,
      });
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`Initialized project -> ${res.projectDir}`);
        for (const w of res.warnings) console.log(`  [WARN] ${w}`);
        console.log(`Next: node scripts/studio-server.mjs "${path.relative(process.cwd(), res.projectDir) || res.projectDir}" --daemon`);
      }
    } else if (cmd === 'import-sources') {
      const res = importSources(positional[1], positional.slice(2), { move: Boolean(flags.move) });
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else for (const r of res) console.log(`  [${r.action}] ${r.src} -> ${r.dst}`);
    } else if (cmd === 'import-eda') {
      const res = importEda(positional[1], positional[2]);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`Imported EDA -> ${res.fullPath}`);
    } else if (cmd === 'list') {
      const res = discoverProjects({ projectsDir: flags.dir, includeExamples: Boolean(flags['include-examples']) });
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        if (res.projects.length === 0) console.log(`No projects in ${res.projectsDir}`);
        for (const p of res.projects) {
          const modes = `${p.pcbMode || '?'}/${p.pcbRouteMode || '?'}`;
          console.log(`  ${p.id.padEnd(32)} ${p.layers}L  modes=${modes.padEnd(14)} ann=${p.openAnnotations}  blockers=${p.blockers ?? '-'}  craft=${p.craftScore ?? '-'}`);
        }
        if (res.examples.length > 0) {
          console.log('Examples:');
          for (const e of res.examples) console.log(`  ${e.id.padEnd(32)} ${e.layers}L  (read-only)`);
        }
      }
    } else if (cmd === 'info') {
      const info = inspectProject(positional[1]);
      if (flags.json) console.log(JSON.stringify(info, null, 2));
      else {
        console.log(`${info.name} (${info.id}) — ${info.meta.layers || 2}L`);
        console.log(`  Dir     : ${info.projectDir}`);
        console.log(`  EDA     : ${info.eda.dir || '(none)'} (sch=${info.eda.eschFiles.length}, pcb=${info.eda.epcbFiles.length})`);
        console.log(`  Modes   : pcbMode=${info.ir?.meta?.pcbMode || 'unset'} (${info.ir?.meta?.craftProfile || 'balanced'}), pcbRouteMode=${info.ir?.meta?.pcbRouteMode || 'unset'}`);
        console.log(`  Audit   : ${info.audit ? `${info.audit.counts.blocker} blocker, ${info.audit.counts.warning} warning` : '(not run)'}`);
        console.log(`  Craft   : ${info.craft ? `${info.craft.score}/100 (${info.craft.effectiveGrade})` : '(not run)'}`);
        console.log(`  Pins    : ${info.annotations.filter((a) => a.status === 'open').length} open / ${info.annotations.length} total`);
        console.log(`  Confirm : active=${info.confirm.activeStage || 'none'}`);
        if (info.appProjectDir.status === 'warn') console.log(`  [WARN]  : ${info.appProjectDir.reason}`);
      }
    } else if (cmd === 'validate') {
      const res = validateProject(positional[1]);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[project-manager] ok=${res.ok} errors=${res.errors.length} warnings=${res.warnings.length}`);
        for (const e of res.errors) console.log(`  [ERROR] ${e}`);
        for (const w of res.warnings) console.log(`  [WARN]  ${w}`);
      }
      if (!res.ok || (flags.strict && res.warnings.length > 0)) process.exit(1);
    } else if (cmd === 'log-event') {
      const ev = appendEvent(positional[1], { stage: flags.stage, level: flags.level, message: flags.message });
      if (flags.json) console.log(JSON.stringify(ev, null, 2));
      else console.log(`[${ev.level}] ${ev.stage}: ${ev.message}`);
    } else if (cmd === 'render-previews') {
      const res = renderProjectPreviews(positional[1], { watermark: flags.watermark || '', theme: flags.theme || 'dark' });
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`Rendered ${res.files.length} preview SVG(s) (${res.errors.length} error(s))`);
    } else if (cmd === 'check-annotations') {
      const list = readAnnotations(positional[1], { status: flags.status || 'open' });
      if (flags.json) console.log(JSON.stringify(list, null, 2));
      else if (list.length === 0) console.log('No matching annotations.');
      else {
        for (const a of list) {
          const loc = a.xPct !== null && a.yPct !== null ? ` @(${a.xPct}%,${a.yPct}%)` : '';
          console.log(`  ${a.id} [${a.status}] ${a.target}/${a.page || '-'}${loc} (${a.category}): ${a.text}`);
        }
      }
    } else if (cmd === 'resolve-annotation') {
      const item = updateAnnotation(positional[1], positional[2], {
        status: flags.reopen ? 'open' : 'resolved',
        resolutionNote: flags.note || '',
      });
      if (flags.json) console.log(JSON.stringify(item, null, 2));
      else console.log(`Updated ${item.id} -> ${item.status}`);
    } else if (cmd === 'request-confirm') {
      const options = flags.options ? String(flags.options).split(',').map((s) => s.trim()).filter(Boolean) : [];
      const res = writeConfirmRequest(positional[1], flags.stage, { title: flags.title, summary: flags.summary, options });
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else console.log(`Requested confirmation for stage "${flags.stage}": ${res.request.title}`);
    } else if (cmd === 'check-confirm') {
      const c = readConfirm(positional[1]);
      const out = flags.stage ? c.stages[flags.stage] || null : c;
      if (flags.json) console.log(JSON.stringify(out, null, 2));
      else console.log(JSON.stringify(out, null, 2));
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
  } catch (err) {
    console.error(`[project-manager] ${err.message}`);
    process.exit(1);
  }
}
