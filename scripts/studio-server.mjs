#!/usr/bin/env node
/**
 * Zero-dependency, 100% offline local HTML Supervision Workbench ("PCB Copilot Studio")
 * for JLCEDA Pro PCB Copilot v2.0.
 *
 * Combines:
 *   - Multi-project Workspace Hub (scans `projects/` + read-only `examples/`)
 *   - Live 6-stage pipeline & activity timeline (`studio/events.jsonl`, SSE updates)
 *   - Interactive Confirmation Gate (`studio/confirm.json` — never mutates `.eprj3` or `design-ir.json`)
 *   - Offline pan/zoom SVG preview for Page-1 System Diagram, `.esch2` sheets & `.epcb2` layers
 *   - Click-to-pin review annotations (`studio/annotations.jsonl`)
 *   - On-demand deterministic audit (`eprj3-audit.mjs`) & 6-dim PCB Master craft score (`pcb-craft-score.mjs`)
 *   - Standalone single-file offline HTML snapshot export (`file://` ready, zero CDNs)
 *
 * Security:
 *   - Binds strictly to `127.0.0.1`
 *   - Loopback Host/Origin guard on all mutating endpoints (POST/PATCH/DELETE)
 *   - Strict path-traversal containment (`resolveInside`) & 2 MB JSON body cap
 *   - Zero external npm packages and zero external CDN requests
 *
 * Usage:
 *   node scripts/studio-server.mjs [projectPath] [--workspace <dir>] [--port 5180] [--strict-port]
 *                                  [--daemon] [--no-browser] [--timeout 7200]
 *   node scripts/studio-server.mjs [projectPath] --status [--workspace <dir>]
 *   node scripts/studio-server.mjs [projectPath] --shutdown [--workspace <dir>]
 *   node scripts/studio-server.mjs <projectPath> --wait-confirm --stage <stage> [--wait-timeout 590]
 *   node scripts/studio-server.mjs export-html <projectPath> [--out <file.html>]
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditProject, formatMarkdownReport } from './eprj3-audit.mjs';
import { PROFILES, evaluatePcbCraft, formatCraftMarkdown } from './pcb-craft-score.mjs';
import { loadPcbModel } from './pcb-model.mjs';
import { renderPcbSvg } from './pcb-render-svg.mjs';
import {
  REPO_ROOT,
  addAnnotation,
  appendEvent,
  computeProjectFingerprint,
  deleteAnnotation,
  discoverExampleProjects,
  discoverProjects,
  initProject,
  inspectExampleProject,
  inspectProject,
  readConfirm,
  readJsonSafe,
  renderProjectPreviews,
  resolveInside,
  submitConfirmDecision,
  updateAnnotation,
  writeJsonAtomic,
  writeTextAtomic,
} from './project-manager.mjs';
import { compileSystemDiagram, renderEsch2ToSvg } from './sch-render-svg.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const UI_DIR = path.join(__dirname, 'studio-ui');

export const STUDIO_SERVICE = 'pcb-studio';
export const STUDIO_VERSION = '2.2.1';
export const DEFAULT_PORT = 5180;
export const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_IDLE_TIMEOUT_SEC = 7200;
const DEFAULT_WAIT_TIMEOUT_SEC = 590;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.cir': 'text/plain; charset=utf-8',
  '.asc': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.epro2': 'application/zip',
  '.epro': 'application/zip',
};

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

export function findFreePort(preferred = DEFAULT_PORT, host = DEFAULT_HOST, span = 60) {
  const start = Number(preferred);
  if (!Number.isInteger(start) || start < 0 || start > 65535) {
    throw new Error(`Invalid port: ${preferred}`);
  }
  if (start === 0) return Promise.resolve(0);
  const tryPort = (port) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.unref();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, host);
    });
  return (async () => {
    const end = Math.min(65535, start + span - 1);
    for (let p = start; p <= end; p += 1) {
      // eslint-disable-next-line no-await-in-loop
      if (await tryPort(p)) return p;
    }
    throw new Error(`No free TCP port on ${host} in range ${start}..${end}`);
  })();
}

export function getLockFilePath({ projectDir = null, workspaceDir = REPO_ROOT } = {}) {
  if (projectDir) return path.join(path.resolve(projectDir), 'studio', 'lock.json');
  return path.join(path.resolve(workspaceDir), '.studio-hub.lock.json');
}

export function readLiveLock(lockPath) {
  const data = readJsonSafe(lockPath, null);
  if (!data || !isProcessAlive(data.pid)) return null;
  return data;
}

async function probeHealth(port, timeoutMs = 1200) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${DEFAULT_HOST}:${port}/api/health`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.service === STUDIO_SERVICE ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isLoopbackHost(raw) {
  if (!raw) return false;
  const host = String(raw).trim().toLowerCase().replace(/^\[::1\]/, '::1').split(':')[0];
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isAllowedOrigin(req) {
  const host = req.headers.host || '';
  if (!isLoopbackHost(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser CLI/same-origin tool call
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const buf = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(buf);
}

function escapeInlineScriptJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
    }
  } catch {
    // non-fatal on headless hosts
  }
}

function fileMtimeTag(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return 'missing';
  const st = fs.statSync(filePath);
  return `${st.size}:${Math.trunc(st.mtimeMs)}`;
}

function isAllowedDocRel(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..') || norm.includes('\0')) return false;
  if (norm === 'README.md' || norm === 'BOM_SPEC.md') return true;
  if (norm.startsWith('docs/') && /\.(md|txt)$/i.test(norm)) return true;
  if (norm.startsWith('audit/') && /\.(md|txt|json)$/i.test(norm)) return true;
  if (norm.startsWith('sim/') && /\.(log|cir|asc|txt|md)$/i.test(norm)) return true;
  if (norm.startsWith('sources/') && /\.(md|txt|csv|tsv)$/i.test(norm)) return true;
  return false;
}

function isAllowedFileRel(rel) {
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..') || norm.includes('\0')) return false;
  if (norm.startsWith('preview/') || norm.startsWith('exports/') || norm.startsWith('sources/')) return true;
  if (norm.startsWith('sim/') && /\.(png|jpe?g|webp|gif|svg|pdf|log|cir|asc|txt)$/i.test(norm)) return true;
  return false;
}

/**
 * Build a full standalone self-contained HTML snapshot (zero network fetches, file:// safe).
 */
export function buildStandaloneHtml(projectDir, { watermark = '' } = {}) {
  const info = inspectProject(projectDir);
  const embeddedSvgs = {
    system: null,
    sch: {},
    pcb: {},
  };
  let nets = [];
  let craft = info.craft;

  if (info.ir) {
    try {
      embeddedSvgs.system = compileSystemDiagram(info.ir, { sheetSize: 'A4', watermark }).svg;
    } catch {
      // skip
    }
  }
  for (const sheet of info.eda.sheets) {
    try {
      const abs = resolveInside(info.projectDir, sheet.file);
      embeddedSvgs.sch[sheet.id] = renderEsch2ToSvg(abs, { watermark, pageIndex: sheet.pageIndex });
    } catch {
      // skip
    }
  }
  if (info.eda.epcbFiles.length > 0) {
    try {
      const abs = resolveInside(info.projectDir, info.eda.epcbFiles[0]);
      const model = loadPcbModel(abs);
      nets = model.nets instanceof Map ? [...model.nets.keys()].filter(Boolean).sort() : [];
      for (const view of ['all', 'top', 'bottom', 'silk']) {
        embeddedSvgs.pcb[view] = renderPcbSvg(model, {
          layers: view,
          theme: 'dark',
          ratsnest: true,
          audit: info.audit,
          watermark,
        }).svg;
      }
      if (!craft) {
        craft = evaluatePcbCraft(model, { profile: info.ir?.meta?.craftProfile || 'balanced' });
      }
    } catch {
      // skip
    }
  }

  const embeddedDocs = {};
  for (const d of info.files.docs.slice(0, 12)) {
    try {
      const abs = resolveInside(info.projectDir, d.path);
      if (fs.statSync(abs).size <= 256 * 1024) {
        embeddedDocs[d.path] = fs.readFileSync(abs, 'utf8');
      }
    } catch {
      // skip
    }
  }

  const state = {
    ...info,
    eda: { ...info.eda, absDir: undefined },
    projectDir: path.basename(info.projectDir),
    craft,
    nets,
    readOnly: true,
    isSnapshot: true,
    snapshotGeneratedAt: new Date().toISOString(),
  };

  const snapshotPayload = {
    version: STUDIO_VERSION,
    state,
    svgs: embeddedSvgs,
    docs: embeddedDocs,
  };

  const htmlTpl = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8');
  const cssText = fs.readFileSync(path.join(UI_DIR, 'style.css'), 'utf8').replace(/<\/style/gi, '<\\/style');
  const jsText = fs.readFileSync(path.join(UI_DIR, 'app.js'), 'utf8').replace(/<\/script/gi, '<\\/script');

  return htmlTpl
    .replace('<link rel="stylesheet" href="/assets/style.css" />', () => `<style>\n${cssText}\n</style>`)
    .replace(
      '<script src="/assets/app.js"></script>',
      () => `<script>window.__STUDIO_SNAPSHOT__ = ${escapeInlineScriptJson(snapshotPayload)};</script>\n<script>\n${jsText}\n</script>`,
    );
}

export function exportStandaloneHtml(projectDir, outPath = null, opts = {}) {
  const proj = path.resolve(projectDir);
  const dest = path.resolve(outPath || path.join(proj, 'preview', 'dashboard.html'));
  const html = buildStandaloneHtml(proj, opts);
  writeTextAtomic(dest, html);
  return { outPath: dest, bytes: Buffer.byteLength(html, 'utf8') };
}

/**
 * Start the HTTP supervision server in-process (returns handle with `url`, `port`, `close()`).
 */
export async function startStudioServer({
  projectDir = null,
  workspaceDir = REPO_ROOT,
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  strictPort = false,
  idleTimeoutSec = DEFAULT_IDLE_TIMEOUT_SEC,
  writeLock = true,
  configPath = undefined,
} = {}) {
  const wsDir = path.resolve(workspaceDir);
  const projectsDir = path.join(wsDir, 'projects');
  const examplesDir = path.join(wsDir, 'examples');
  const pinnedDir = projectDir ? path.resolve(projectDir) : null;
  if (pinnedDir && !fs.existsSync(pinnedDir)) {
    throw new Error(`Project directory not found: ${pinnedDir}`);
  }

  let defaultProjectId = null;
  const externalProjects = new Map();
  if (pinnedDir) {
    const pinnedMeta = readJsonSafe(path.join(pinnedDir, 'project.json'), null);
    defaultProjectId = pinnedMeta?.id || path.basename(pinnedDir);
    const rel = path.relative(projectsDir, pinnedDir);
    const isInsideProjects = !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
    if (!isInsideProjects) {
      externalProjects.set(defaultProjectId, pinnedDir);
    }
  }

  const chosenPort = strictPort || port === 0 ? port : await findFreePort(port, host);
  const lockPath = writeLock ? getLockFilePath({ projectDir: pinnedDir, workspaceDir: wsDir }) : null;

  // Bounded LRU-like mtime caches for SVG renders and parsed PCB models
  const svgCache = new Map();
  const modelCache = new Map();
  const craftCache = new Map();
  const cacheSet = (map, key, val, limit = 40) => {
    map.delete(key);
    map.set(key, val);
    if (map.size > limit) map.delete(map.keys().next().value);
  };

  function getCachedPcbModel(absEpcb) {
    const tag = fileMtimeTag(absEpcb);
    const hit = modelCache.get(absEpcb);
    if (hit && hit.tag === tag) return hit.model;
    const model = loadPcbModel(absEpcb);
    cacheSet(modelCache, absEpcb, { tag, model }, 8);
    return model;
  }

  function resolveProjectTarget(rawId) {
    const id = decodeURIComponent(String(rawId || '').trim());
    if (!id) return null;
    if (id.startsWith('example:')) {
      const examples = discoverExampleProjects(examplesDir);
      const hit = examples.find((e) => e.id === id);
      return hit ? { kind: 'example', entry: hit } : null;
    }
    if (externalProjects.has(id)) {
      const dir = externalProjects.get(id);
      return fs.existsSync(dir) ? { kind: 'project', id, dir } : null;
    }
    if (id.includes('/') || id.includes('\\') || id.includes('..') || id === '.') return null;
    const candidate = path.join(projectsDir, id);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return { kind: 'project', id, dir: candidate };
    }
    return null;
  }

  function getProjectStatePayload(target) {
    if (target.kind === 'example') {
      const state = inspectExampleProject(target.entry);
      return { ...state, projectDir: path.basename(state.projectDir), nets: [] };
    }
    const info = inspectProject(target.dir, { configPath });
    let nets = [];
    if (info.eda.epcbFiles.length > 0) {
      try {
        const abs = resolveInside(target.dir, info.eda.epcbFiles[0]);
        const model = getCachedPcbModel(abs);
        nets = model.nets instanceof Map ? [...model.nets.keys()].filter(Boolean).sort() : [];
      } catch {
        nets = [];
      }
    }
    return { ...info, eda: { ...info.eda, absDir: undefined }, nets };
  }

  // SSE clients & change polling
  const sseClients = new Set(); // { res, projectId, lastFp }
  let lastActivity = Date.now();
  const touch = () => {
    lastActivity = Date.now();
  };

  function broadcastUpdate(projectId, reason = 'changed') {
    const payload = `event: update\ndata: ${JSON.stringify({ projectId, reason, ts: new Date().toISOString() })}\n\n`;
    for (const client of sseClients) {
      if (!client.projectId || !projectId || client.projectId === projectId) {
        try {
          client.res.write(payload);
        } catch {
          sseClients.delete(client);
        }
      }
    }
  }

  const pollTimer = setInterval(() => {
    if (sseClients.size === 0) return;
    const fpById = new Map();
    for (const client of sseClients) {
      const pid = client.projectId;
      if (!pid || pid.startsWith('example:')) continue;
      if (!fpById.has(pid)) {
        const target = resolveProjectTarget(pid);
        fpById.set(pid, target && target.kind === 'project' ? computeProjectFingerprint(target.dir) : null);
      }
      const fp = fpById.get(pid);
      if (fp && client.lastFp && fp !== client.lastFp) {
        try {
          client.res.write(`event: update\ndata: ${JSON.stringify({ projectId: pid, reason: 'fs', ts: new Date().toISOString() })}\n\n`);
        } catch {
          sseClients.delete(client);
        }
      }
      if (fp) client.lastFp = fp;
    }
  }, 2200);
  pollTimer.unref();

  let closing = false;
  let actualPort = chosenPort;

  const server = http.createServer(async (req, res) => {
    touch();
    const url = new URL(req.url || '/', `http://${DEFAULT_HOST}:${actualPort}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      if ((method === 'POST' || method === 'PATCH' || method === 'DELETE' || method === 'PUT') && !isAllowedOrigin(req)) {
        sendJson(res, 403, { error: 'Forbidden origin/host (loopback only)' });
        return;
      }

      // Static UI shell
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(path.join(UI_DIR, 'index.html'), 'utf8');
        sendText(res, 200, html, 'text/html; charset=utf-8');
        return;
      }
      if (method === 'GET' && pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length);
        const abs = resolveInside(UI_DIR, rel);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          sendJson(res, 404, { error: 'Asset not found' });
          return;
        }
        const ext = path.extname(abs).toLowerCase();
        const buf = fs.readFileSync(abs);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buf);
        return;
      }

      // Health
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          service: STUDIO_SERVICE,
          version: STUDIO_VERSION,
          pid: process.pid,
          port: actualPort,
          mode: pinnedDir ? 'project' : 'hub',
          workspace: wsDir,
          project: pinnedDir,
          defaultProject: defaultProjectId,
        });
        return;
      }

      // Shutdown
      if (method === 'POST' && pathname === '/api/shutdown') {
        sendJson(res, 200, { ok: true, message: 'Shutting down Studio server...' });
        setTimeout(() => close(), 80);
        return;
      }

      // SSE stream
      if (method === 'GET' && pathname === '/api/events') {
        const projectId = url.searchParams.get('project') || defaultProjectId || '';
        const target = projectId ? resolveProjectTarget(projectId) : null;
        const lastFp = target && target.kind === 'project' ? computeProjectFingerprint(target.dir) : null;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ projectId, version: STUDIO_VERSION })}\n\n`);
        const client = { res, projectId, lastFp };
        sseClients.add(client);
        const hb = setInterval(() => {
          touch();
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(hb);
            sseClients.delete(client);
          }
        }, 25000);
        hb.unref();
        req.on('close', () => {
          clearInterval(hb);
          sseClients.delete(client);
        });
        return;
      }

      // Projects list / create
      if (method === 'GET' && pathname === '/api/projects') {
        const discovered = discoverProjects({ workspaceDir: wsDir, projectsDir, examplesDir, includeExamples: true });
        const list = [...discovered.projects];
        for (const [extId, extDir] of externalProjects.entries()) {
          if (!list.some((p) => p.id === extId) && fs.existsSync(extDir)) {
            const info = inspectProject(extDir, { configPath });
            list.unshift({
              id: extId,
              name: info.name,
              description: info.meta?.description || '',
              layers: info.ir?.pcb?.stackup?.layers || info.meta?.layers || 2,
              projectDir: extDir,
              readOnly: false,
              isExample: false,
              external: true,
              hasSch: info.eda.eschFiles.length > 0,
              hasPcb: info.eda.epcbFiles.length > 0,
              stages: info.ir?.workflow?.stages || {},
              pcbMode: info.ir?.meta?.pcbMode || null,
              craftProfile: info.ir?.meta?.craftProfile || 'balanced',
              pcbRouteMode: info.ir?.meta?.pcbRouteMode || null,
              kpis: info.kpis,
              openAnnotations: info.annotations.filter((a) => a.status === 'open').length,
              pendingConfirm: Boolean(info.confirm.activeStage),
              blockers: info.audit?.counts?.blocker ?? null,
              craftScore: info.craft?.score ?? null,
              craftGrade: info.craft?.effectiveGrade ?? null,
              updatedAt: info.events.at(-1)?.ts || info.ir?.meta?.updatedAt || null,
            });
          }
        }
        sendJson(res, 200, {
          workspace: wsDir,
          projectsDir,
          defaultProject: defaultProjectId,
          projects: list,
          examples: discovered.examples.map(({ irPath: _drop, ...pub }) => pub),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const created = initProject(body.name, {
          layers: body.layers !== undefined ? Number(body.layers) : 2,
          projectsDir,
          description: body.description || '',
          pcbMode: body.pcbMode || null,
          craftProfile: body.craftProfile || 'balanced',
          pcbRouteMode: body.pcbRouteMode || null,
          qualityTier: body.qualityTier || 'balanced',
          drawMode: body.drawMode || 'hybrid',
          configPath,
        });
        broadcastUpdate(null, 'project-created');
        sendJson(res, 201, {
          id: created.id,
          meta: created.meta,
          warnings: created.warnings,
          appProjectDir: created.appProjectDir,
        });
        return;
      }

      // Per-project routes: /api/project/:id/...
      const m = pathname.match(/^\/api\/project\/([^/]+)\/(.+)$/);
      if (m) {
        const [, rawId, sub] = m;
        const target = resolveProjectTarget(rawId);
        if (!target) {
          sendJson(res, 404, { error: 'Project not found' });
          return;
        }
        const isExample = target.kind === 'example';
        const projId = isExample ? target.entry.id : target.id;

        if (method === 'GET' && sub === 'state') {
          sendJson(res, 200, getProjectStatePayload(target));
          return;
        }

        if (method === 'GET' && sub === 'svg/system') {
          const watermark = url.searchParams.get('watermark') || '';
          const irPath = isExample ? target.entry.irPath : path.join(target.dir, 'design-ir.json');
          const ir = readJsonSafe(irPath, null);
          if (!ir) {
            sendJson(res, 404, { error: 'design-ir.json not found' });
            return;
          }
          const key = `sys:${irPath}:${fileMtimeTag(irPath)}:${watermark}`;
          let svg = svgCache.get(key);
          if (!svg) {
            svg = compileSystemDiagram(ir, { sheetSize: 'A4', watermark }).svg;
            cacheSet(svgCache, key, svg);
          }
          sendText(res, 200, svg, 'image/svg+xml; charset=utf-8');
          return;
        }

        if (method === 'GET' && sub === 'svg/sch') {
          if (isExample) {
            sendJson(res, 404, { error: 'Example has no native .esch2 schematic file' });
            return;
          }
          const fileRel = url.searchParams.get('file') || '';
          const pageIndex = Math.max(0, Number(url.searchParams.get('page') || 0));
          const watermark = url.searchParams.get('watermark') || '';
          const abs = resolveInside(target.dir, fileRel);
          if (!abs.toLowerCase().endsWith('.esch2') || !fs.existsSync(abs)) {
            sendJson(res, 404, { error: 'Schematic file not found' });
            return;
          }
          const auditPath = path.join(target.dir, 'audit', 'eprj3-audit.json');
          const showHl = url.searchParams.get('highlights') === '1';
          const key = `sch:${abs}:${fileMtimeTag(abs)}:${pageIndex}:${watermark}:${showHl ? fileMtimeTag(auditPath) : '0'}`;
          let svg = svgCache.get(key);
          if (!svg) {
            let highlights = [];
            if (showHl) {
              const audit = readJsonSafe(auditPath, null);
              if (audit?.findings) {
                highlights = [...(audit.findings.blocker || []), ...(audit.findings.warning || [])]
                  .filter((f) => f.loc)
                  .map((f) => ({ ...f.loc, severity: audit.findings.blocker?.includes(f) ? 'blocker' : 'warning', label: f.rule }));
              }
            }
            svg = renderEsch2ToSvg(abs, { watermark, highlights, pageIndex });
            cacheSet(svgCache, key, svg);
          }
          sendText(res, 200, svg, 'image/svg+xml; charset=utf-8');
          return;
        }

        if (method === 'GET' && sub === 'svg/pcb') {
          if (isExample) {
            sendJson(res, 404, { error: 'Example has no native .epcb2 PCB file' });
            return;
          }
          const info = inspectProject(target.dir, { configPath });
          if (info.eda.epcbFiles.length === 0) {
            sendJson(res, 404, { error: 'No .epcb2 PCB file found' });
            return;
          }
          const fileRel = url.searchParams.get('file') || info.eda.epcbFiles[0];
          const abs = resolveInside(target.dir, fileRel);
          if (!abs.toLowerCase().endsWith('.epcb2') || !fs.existsSync(abs)) {
            sendJson(res, 404, { error: 'PCB file not found' });
            return;
          }
          const layers = url.searchParams.get('layers') || 'all';
          const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
          const ratsnest = url.searchParams.get('ratsnest') !== '0';
          const highlightNet = url.searchParams.get('highlightNet') || '';
          const showAudit = url.searchParams.get('audit') !== '0';
          const showCraft = url.searchParams.get('craft') === '1';
          const profile = url.searchParams.get('profile') || info.ir?.meta?.craftProfile || 'balanced';
          const watermark = url.searchParams.get('watermark') || '';
          const auditPath = path.join(target.dir, 'audit', 'eprj3-audit.json');
          const key = `pcb:${abs}:${fileMtimeTag(abs)}:${layers}:${theme}:${ratsnest}:${highlightNet}:${showAudit ? fileMtimeTag(auditPath) : '0'}:${showCraft ? profile : '0'}:${watermark}`;
          let svg = svgCache.get(key);
          if (!svg) {
            const model = getCachedPcbModel(abs);
            let overlay = null;
            if (showCraft && PROFILES[profile]) {
              const cKey = `${abs}:${fileMtimeTag(abs)}:${profile}`;
              let cRep = craftCache.get(cKey);
              if (!cRep) {
                cRep = evaluatePcbCraft(model, { profile });
                cacheSet(craftCache, cKey, cRep, 12);
              }
              overlay = cRep;
            } else if (showAudit) {
              overlay = readJsonSafe(auditPath, null);
            }
            svg = renderPcbSvg(model, { layers, theme, ratsnest, highlightNet, audit: overlay, watermark }).svg;
            cacheSet(svgCache, key, svg);
          }
          sendText(res, 200, svg, 'image/svg+xml; charset=utf-8');
          return;
        }

        if (method === 'GET' && sub === 'craft') {
          if (isExample) {
            sendJson(res, 404, { error: 'Example has no PCB file' });
            return;
          }
          const info = inspectProject(target.dir, { configPath });
          if (info.eda.epcbFiles.length === 0) {
            sendJson(res, 404, { error: 'No .epcb2 PCB file found' });
            return;
          }
          const profile = url.searchParams.get('profile') || info.ir?.meta?.craftProfile || 'balanced';
          if (!PROFILES[profile]) {
            sendJson(res, 400, { error: `Unknown profile: ${profile}` });
            return;
          }
          const abs = resolveInside(target.dir, info.eda.epcbFiles[0]);
          const key = `${abs}:${fileMtimeTag(abs)}:${profile}`;
          let report = craftCache.get(key);
          if (!report) {
            const model = getCachedPcbModel(abs);
            report = evaluatePcbCraft(model, { profile });
            cacheSet(craftCache, key, report, 12);
          }
          sendJson(res, 200, report);
          return;
        }

        if (method === 'GET' && sub === 'doc') {
          if (isExample) {
            sendJson(res, 404, { error: 'Example has no attached docs' });
            return;
          }
          const rel = url.searchParams.get('path') || '';
          if (!isAllowedDocRel(rel)) {
            sendJson(res, 403, { error: 'Document path not allowed' });
            return;
          }
          const abs = resolveInside(target.dir, rel);
          if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
            sendJson(res, 404, { error: 'Document not found' });
            return;
          }
          const st = fs.statSync(abs);
          if (st.size > 4 * 1024 * 1024) {
            sendJson(res, 413, { error: 'Document too large to preview inline' });
            return;
          }
          sendJson(res, 200, { path: rel, name: path.basename(abs), size: st.size, content: fs.readFileSync(abs, 'utf8') });
          return;
        }

        if (method === 'GET' && sub === 'file') {
          if (isExample) {
            sendJson(res, 404, { error: 'Example has no downloadable files' });
            return;
          }
          const rel = url.searchParams.get('path') || '';
          if (!isAllowedFileRel(rel)) {
            sendJson(res, 403, { error: 'File path not allowed' });
            return;
          }
          const abs = resolveInside(target.dir, rel);
          if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
            sendJson(res, 404, { error: 'File not found' });
            return;
          }
          const ext = path.extname(abs).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const inlineOk = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.pdf'].includes(ext) && url.searchParams.get('download') !== '1';
          const buf = fs.readFileSync(abs);
          const safeName = encodeURIComponent(path.basename(abs));
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': buf.length,
            'Content-Disposition': `${inlineOk ? 'inline' : 'attachment'}; filename*=UTF-8''${safeName}`,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(buf);
          return;
        }

        if (method === 'GET' && sub === 'export-html') {
          if (isExample) {
            sendJson(res, 403, { error: 'Standalone export is available for workspace projects' });
            return;
          }
          const watermark = url.searchParams.get('watermark') || '';
          const html = buildStandaloneHtml(target.dir, { watermark });
          const safeName = encodeURIComponent(`${projId}-studio-snapshot.html`);
          sendText(res, 200, html, 'text/html; charset=utf-8', {
            'Content-Disposition': `attachment; filename*=UTF-8''${safeName}`,
          });
          return;
        }

        // Mutating endpoints below reject read-only examples
        if (isExample && ['POST', 'PATCH', 'DELETE'].includes(method)) {
          sendJson(res, 403, { error: 'Example projects are read-only' });
          return;
        }

        if (method === 'POST' && sub === 'confirm') {
          const body = await readJsonBody(req);
          const stage = String(body.stage || '');
          const saved = submitConfirmDecision(target.dir, stage, body);
          broadcastUpdate(projId, 'confirm');
          sendJson(res, 200, { ok: true, stage, entry: saved });
          return;
        }

        if (method === 'POST' && sub === 'annotations') {
          const body = await readJsonBody(req);
          const item = addAnnotation(target.dir, body);
          broadcastUpdate(projId, 'annotation-add');
          sendJson(res, 201, item);
          return;
        }

        const annMatch = sub.match(/^annotations\/([^/]+)$/);
        if (annMatch) {
          const annId = decodeURIComponent(annMatch[1]);
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const item = updateAnnotation(target.dir, annId, body);
            broadcastUpdate(projId, 'annotation-update');
            sendJson(res, 200, item);
            return;
          }
          if (method === 'DELETE') {
            const out = deleteAnnotation(target.dir, annId);
            broadcastUpdate(projId, 'annotation-delete');
            sendJson(res, 200, out);
            return;
          }
        }

        if (method === 'POST' && sub === 'audit') {
          const info = inspectProject(target.dir, { configPath });
          if (!info.eda.absDir || (info.eda.eschFiles.length === 0 && info.eda.epcbFiles.length === 0)) {
            sendJson(res, 400, { error: 'No .esch2 or .epcb2 files found under eda/ yet' });
            return;
          }
          const report = auditProject(info.eda.absDir);
          const auditDir = path.join(target.dir, 'audit');
          fs.mkdirSync(auditDir, { recursive: true });
          writeJsonAtomic(path.join(auditDir, 'eprj3-audit.json'), report);
          writeTextAtomic(path.join(auditDir, 'eprj3-audit.md'), formatMarkdownReport(report));
          let craftReport = null;
          if (info.eda.epcbFiles.length > 0) {
            const profile = info.ir?.meta?.craftProfile || 'balanced';
            const model = getCachedPcbModel(resolveInside(target.dir, info.eda.epcbFiles[0]));
            craftReport = evaluatePcbCraft(model, { profile });
            writeJsonAtomic(path.join(auditDir, 'craft-score.json'), craftReport);
            writeTextAtomic(path.join(auditDir, 'craft-score.md'), formatCraftMarkdown(craftReport));
          }
          appendEvent(target.dir, {
            stage: 'release',
            level: report.counts.blocker > 0 ? 'error' : report.counts.warning > 0 ? 'warn' : 'ok',
            message: `在网页触发静态审查：${report.counts.blocker} Blocker, ${report.counts.warning} Warning${craftReport ? ` · 工艺分 ${craftReport.score}/100 (${craftReport.effectiveGrade})` : ''}`,
          });
          broadcastUpdate(projId, 'audit');
          sendJson(res, 200, { ok: report.ok, audit: report, craft: craftReport });
          return;
        }

        if (method === 'POST' && sub === 'render-previews') {
          const body = await readJsonBody(req);
          const manifest = renderProjectPreviews(target.dir, {
            watermark: body.watermark || '',
            theme: body.theme === 'light' ? 'light' : 'dark',
          });
          broadcastUpdate(projId, 'previews');
          sendJson(res, 200, manifest);
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      const code = Number(err.statusCode) || (/not found/i.test(err.message) ? 404 : /escapes|forbidden|invalid/i.test(err.message) ? 400 : 500);
      sendJson(res, code, { error: err.message || 'Internal server error' });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(chosenPort, host, () => {
      server.off('error', reject);
      const addr = server.address();
      actualPort = typeof addr === 'object' && addr ? addr.port : chosenPort;
      resolve();
    });
  });

  if (lockPath) {
    writeJsonAtomic(lockPath, {
      service: STUDIO_SERVICE,
      version: STUDIO_VERSION,
      pid: process.pid,
      port: actualPort,
      host,
      workspace: wsDir,
      project: pinnedDir,
      defaultProject: defaultProjectId,
      startedAt: new Date().toISOString(),
    });
  }

  let idleTimer = null;
  if (Number(idleTimeoutSec) > 0) {
    idleTimer = setInterval(() => {
      if (sseClients.size === 0 && Date.now() - lastActivity > Number(idleTimeoutSec) * 1000) {
        close();
      }
    }, Math.min(30000, Math.max(2000, Number(idleTimeoutSec) * 500)));
    idleTimer.unref();
  }

  function releaseLockIfOwned() {
    if (!lockPath) return;
    try {
      const cur = readJsonSafe(lockPath, null);
      if (cur && cur.pid === process.pid) fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }

  function close() {
    if (closing) return Promise.resolve();
    closing = true;
    clearInterval(pollTimer);
    if (idleTimer) clearInterval(idleTimer);
    for (const c of sseClients) {
      try {
        c.res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    releaseLockIfOwned();
    return new Promise((resolve) => server.close(() => resolve()));
  }

  const baseUrl = `http://${host}:${actualPort}`;
  const entryUrl = defaultProjectId ? `${baseUrl}/?project=${encodeURIComponent(defaultProjectId)}` : baseUrl;

  return { server, port: actualPort, host, url: entryUrl, baseUrl, lockPath, close, releaseLockIfOwned };
}

async function waitForConfirm(projectDir, stage, timeoutSec = DEFAULT_WAIT_TIMEOUT_SEC) {
  const startedAt = Date.now();
  const deadline = timeoutSec > 0 ? startedAt + timeoutSec * 1000 : Infinity;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const confirm = readConfirm(projectDir);
    const entry = confirm.stages?.[stage];
    const submittedMs = entry?.decision?.submittedAt ? Date.parse(entry.decision.submittedAt) : 0;
    if (entry?.decision && submittedMs >= startedAt - 500) {
      return entry;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for confirmation on stage "${stage}" after ${timeoutSec}s`);
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 600));
  }
}

// ---------- CLI ----------

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const bools = new Set(['daemon', 'no-browser', 'strict-port', 'status', 'shutdown', 'wait-confirm', 'help', 'json']);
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

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(`Usage:
  node scripts/studio-server.mjs [projectPath] [--workspace <dir>] [--port 5180] [--strict-port] [--daemon] [--no-browser] [--timeout 7200]
  node scripts/studio-server.mjs [projectPath] --status [--workspace <dir>]
  node scripts/studio-server.mjs [projectPath] --shutdown [--workspace <dir>]
  node scripts/studio-server.mjs <projectPath> --wait-confirm --stage <stage> [--wait-timeout 590]
  node scripts/studio-server.mjs export-html <projectPath> [--out <file.html>] [--watermark "..."]`);
    return;
  }

  if (positional[0] === 'export-html') {
    if (!positional[1]) throw new Error('export-html requires <projectPath>');
    const res = exportStandaloneHtml(positional[1], flags.out, { watermark: flags.watermark || '' });
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`Exported standalone HTML snapshot -> ${res.outPath} (${res.bytes} bytes)`);
    return;
  }

  const workspaceDir = path.resolve(flags.workspace || REPO_ROOT);
  const projectDir = positional[0] ? path.resolve(positional[0]) : null;
  const lockPath = getLockFilePath({ projectDir, workspaceDir });

  if (flags['wait-confirm']) {
    if (!projectDir) throw new Error('--wait-confirm requires <projectPath>');
    if (!flags.stage) throw new Error('--wait-confirm requires --stage <stage>');
    const entry = await waitForConfirm(projectDir, flags.stage, Number(flags['wait-timeout'] ?? DEFAULT_WAIT_TIMEOUT_SEC));
    console.log(JSON.stringify({ ok: true, stage: flags.stage, entry }, null, 2));
    return;
  }

  if (flags.status) {
    const lock = readLiveLock(lockPath);
    const health = lock ? await probeHealth(lock.port) : null;
    const out = health
      ? { running: true, pid: lock.pid, port: lock.port, url: health.defaultProject ? `http://${DEFAULT_HOST}:${lock.port}/?project=${encodeURIComponent(health.defaultProject)}` : `http://${DEFAULT_HOST}:${lock.port}`, lockPath }
      : { running: false, lockPath };
    if (flags.json) console.log(JSON.stringify(out, null, 2));
    else if (out.running) console.log(`Studio running: ${out.url} (pid=${out.pid})`);
    else console.log('Studio is not running.');
    return;
  }

  if (flags.shutdown) {
    const lock = readLiveLock(lockPath);
    if (!lock) {
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      console.log('Studio is not running (cleaned stale lock if any).');
      return;
    }
    try {
      await fetch(`http://${DEFAULT_HOST}:${lock.port}/api/shutdown`, { method: 'POST' });
    } catch {
      try {
        process.kill(lock.pid, 'SIGTERM');
      } catch {
        // ignore
      }
    }
    for (let i = 0; i < 20; i += 1) {
      if (!isProcessAlive(lock.pid)) break;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 100));
    }
    if (fs.existsSync(lockPath) && !isProcessAlive(lock.pid)) fs.unlinkSync(lockPath);
    console.log(`Stopped Studio (pid=${lock.pid}, port=${lock.port}).`);
    return;
  }

  const preferredPort = flags.port !== undefined ? Number(flags.port) : DEFAULT_PORT;
  const strictPort = Boolean(flags['strict-port']);
  const idleTimeoutSec = flags.timeout !== undefined ? Number(flags.timeout) : DEFAULT_IDLE_TIMEOUT_SEC;

  // Reuse live instance unless user explicitly requested a different strict port
  const existing = readLiveLock(lockPath);
  if (existing) {
    const health = await probeHealth(existing.port);
    if (health) {
      if (strictPort && flags.port !== undefined && existing.port !== preferredPort) {
        throw new Error(`Studio already running on port ${existing.port}; run with --shutdown before switching to port ${preferredPort}.`);
      }
      const url = health.defaultProject
        ? `http://${DEFAULT_HOST}:${existing.port}/?project=${encodeURIComponent(health.defaultProject)}`
        : `http://${DEFAULT_HOST}:${existing.port}`;
      if (!flags['no-browser']) openBrowser(url);
      if (flags.json) console.log(JSON.stringify({ reused: true, pid: existing.pid, port: existing.port, url }));
      else console.log(`Studio already running -> ${url} (pid=${existing.pid})`);
      return;
    }
    // Stale lock
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }

  if (flags.daemon) {
    const logPath = projectDir
      ? path.join(projectDir, 'studio', 'server.log')
      : path.join(workspaceDir, '.studio-hub.log');
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const logFd = fs.openSync(logPath, 'a');
    const childArgs = [__filename];
    if (projectDir) childArgs.push(projectDir);
    childArgs.push('--workspace', workspaceDir, '--port', String(preferredPort), '--timeout', String(idleTimeoutSec), '--no-browser');
    if (strictPort) childArgs.push('--strict-port');

    const child = spawn(process.execPath, childArgs, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });
    fs.closeSync(logFd);
    child.unref();

    const deadline = Date.now() + 10000;
    let readyLock = null;
    while (Date.now() < deadline) {
      const l = readJsonSafe(lockPath, null);
      if (l && l.pid === child.pid && l.port) {
        // eslint-disable-next-line no-await-in-loop
        const h = await probeHealth(l.port, 800);
        if (h && h.pid === child.pid) {
          readyLock = { lock: l, health: h };
          break;
        }
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!readyLock) {
      throw new Error(`Studio daemon failed to start within 10s (see ${logPath})`);
    }
    const url = readyLock.health.defaultProject
      ? `http://${DEFAULT_HOST}:${readyLock.lock.port}/?project=${encodeURIComponent(readyLock.health.defaultProject)}`
      : `http://${DEFAULT_HOST}:${readyLock.lock.port}`;
    if (!flags['no-browser']) openBrowser(url);
    if (flags.json) console.log(JSON.stringify({ started: true, pid: child.pid, port: readyLock.lock.port, url, logPath }));
    else console.log(`Studio started -> ${url} (pid=${child.pid}, log=${logPath})`);
    return;
  }

  // Foreground server
  const handle = await startStudioServer({
    projectDir,
    workspaceDir,
    port: preferredPort,
    strictPort,
    idleTimeoutSec,
    writeLock: true,
  });
  const cleanup = () => {
    handle.releaseLockIfOwned();
  };
  process.on('SIGINT', async () => {
    await handle.close();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await handle.close();
    process.exit(0);
  });
  process.on('exit', cleanup);

  console.log(`Studio listening -> ${handle.url} (pid=${process.pid})`);
  if (!flags['no-browser']) openBrowser(handle.url);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch((err) => {
    console.error(`[studio-server] ${err.message}`);
    process.exit(1);
  });
}
