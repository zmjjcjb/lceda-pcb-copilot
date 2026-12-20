#!/usr/bin/env node
/**
 * Zero-dependency PCB routing helper, ELLIPSE pad workaround, offline octilinear
 * multi-layer router (A* + PathFinder congestion rip-up-and-reroute), and
 * Specctra DSN/SES bridge for JLCEDA Pro (`easyeda pcb plan-apply`).
 *
 * Subcommands:
 *   normalize-board <board.json> --out <board.normalized.json> [--json]
 *     Non-destructively wraps oblong ELLIPSE pads (width != height) in mathematically
 *     enclosing OVAL stadium envelopes so `easyeda-agent v1.26.2` `pcb route solve`
 *     can run without failing on `exact clearance for ELLIPSE is unsupported`.
 *     Equal-axis ELLIPSE pads (circles) are preserved untouched.
 *
 *   solve <project|.epcb2|board.json> --out <plan.json> [options]
 *     Offline heuristic 45°/90° multi-layer router with native ELLIPSE pad SDF
 *     clearance and congestion rip-up-and-reroute. Emits `easyeda pcb plan-apply` JSON.
 *
 *   dsn-audit <file.dsn> [--json]
 *     Audits a Specctra DSN export before sending to Freerouting/DeepPCB
 *     (catches missing keepouts from raw `getDsnFile`, missing boundary, GND inclusion).
 *
 *   ses-to-plan <file.ses> --out <plan.json> [--layer-map "TopLayer=0,BottomLayer=1"]
 *     Converts a Specctra `.ses` routing result into `easyeda pcb plan-apply` JSON.
 *
 * NOTE: Offline routing & normalization are heuristics and NEVER replace native
 * JLCEDA Pro `pcb drc` after `save -> doc reload -> pour-rebuild`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPcbModel, computeNetConnectivity } from './pcb-audit.mjs';
import {
  MIL_PER_MM,
  MM_PER_MIL,
  distPointToPolyline,
  distPointToSegment,
  ellipseToOvalMaxBloat,
  isGroundNet,
  isPowerNet,
  layersOverlap,
  loadPcbModel,
  padBBox,
  pointInPolygon,
  pointInRingSet,
  round2,
  round3,
  sdfOvalLocal,
  sdfPointToPad,
} from './pcb-model.mjs';

function sha256Text(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * Non-destructively copy an `easyeda pcb dump --include-copper` JSON and convert
 * oblong ELLIPSE pads (|w - h| > 1e-3 mil) into strictly enclosing OVAL capsules.
 */
export function normalizeBoardDump(inputPath, outputPath) {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  if (absIn === absOut) {
    throw new Error('Refusing to overwrite raw board snapshot; pass a different --out path.');
  }
  const rawText = fs.readFileSync(absIn, 'utf8');
  const rawSha = sha256Text(rawText);
  const board = JSON.parse(rawText.replace(/^\uFEFF/, ''));

  const converted = [];
  let equalAxisEllipseKept = 0;
  let totalPads = 0;

  for (const comp of board.components || []) {
    const des = comp.designator || comp.primitiveId || '';
    for (const pad of comp.pads || []) {
      totalPads += 1;
      const sh = pad.shape;
      if (Array.isArray(sh) && sh.length > 0 && String(sh[0]).trim().toUpperCase() === 'ELLIPSE') {
        const w = Number(sh[1] ?? pad.width ?? 0);
        const h = Number(sh[2] ?? pad.height ?? w);
        if (w > 0 && h > 0 && Math.abs(w - h) > 1e-3) {
          const fromShape = sh.slice();
          pad.shape = ['OVAL', w, h, ...sh.slice(3)];
          const bloat = ellipseToOvalMaxBloat(w, h);
          converted.push({
            ref: `${des}.${pad.padNumber ?? ''}`,
            primitiveId: pad.primitiveId || null,
            fromShape,
            toShape: pad.shape.slice(),
            maxOutwardBloatMil: bloat,
          });
        } else {
          equalAxisEllipseKept += 1;
        }
      } else if (typeof sh === 'string' && sh.trim().toUpperCase() === 'ELLIPSE') {
        const w = Number(pad.width ?? 0);
        const h = Number(pad.height ?? w);
        if (w > 0 && h > 0 && Math.abs(w - h) > 1e-3) {
          pad.shape = 'OVAL';
          converted.push({
            ref: `${des}.${pad.padNumber ?? ''}`,
            primitiveId: pad.primitiveId || null,
            fromShape: 'ELLIPSE',
            toShape: 'OVAL',
            maxOutwardBloatMil: ellipseToOvalMaxBloat(w, h),
          });
        } else {
          equalAxisEllipseKept += 1;
        }
      }
    }
  }

  const maxBloatMil = converted.length > 0 ? Math.max(...converted.map((c) => c.maxOutwardBloatMil)) : 0;
  // Store provenance in a sidecar report so strict JSON parsers never trip on unknown keys in board.json
  const metaPath = `${absOut}.normalization.json`;
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceBoard: absIn,
    sourceSha256: rawSha,
    outputBoard: absOut,
    totalPads,
    oblongEllipseConverted: converted.length,
    equalAxisEllipseKept,
    maxOutwardBloatMil: round3(maxBloatMil),
    affectedComponents: [...new Set(converted.map((c) => c.ref.split('.')[0]))].sort(),
    converted,
    caveat:
      'OVAL(w,h) is a mathematically conservative superset of ELLIPSE(w,h) (zero false clearance pass, slightly tighter corner clearance). ' +
      'Do NOT overwrite raw board.json; after applying any routed track, always run native JLCEDA Pro pcb drc after save -> doc reload -> pour-rebuild.',
  };

  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  fs.writeFileSync(absOut, `${JSON.stringify(board, null, 2)}\n`, 'utf8');
  fs.writeFileSync(metaPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  report.reportPath = metaPath;
  return report;
}

class MinHeap {
  constructor() {
    this.nodes = [];
    this.keys = [];
  }
  get size() {
    return this.nodes.length;
  }
  push(node, key) {
    let i = this.nodes.length;
    this.nodes.push(node);
    this.keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.nodes[i] = this.nodes[p];
      this.keys[i] = this.keys[p];
      i = p;
    }
    this.nodes[i] = node;
    this.keys[i] = key;
  }
  pop() {
    const top = this.nodes[0];
    const lastN = this.nodes.pop();
    const lastK = this.keys.pop();
    if (this.nodes.length > 0) {
      let i = 0;
      const n = this.nodes.length;
      while (true) {
        const l = (i << 1) + 1;
        const r = l + 1;
        let s = i;
        if (l < n && this.keys[l] < lastK) s = l;
        if (r < n && this.keys[r] < (s === i ? lastK : this.keys[l])) s = r;
        if (s === i) break;
        this.nodes[i] = this.nodes[s];
        this.keys[i] = this.keys[s];
        i = s;
      }
      this.nodes[i] = lastN;
      this.keys[i] = lastK;
    }
    return top;
  }
}

function buildDiskKernel(radiusMil, stepMil) {
  const rCells = Math.max(0, Math.ceil(radiusMil / stepMil));
  const out = [];
  const rSq = (radiusMil - 1e-4) ** 2;
  for (let dy = -rCells; dy <= rCells; dy += 1) {
    for (let dx = -rCells; dx <= rCells; dx += 1) {
      if ((dx * stepMil) ** 2 + (dy * stepMil) ** 2 < rSq || (dx === 0 && dy === 0)) {
        out.push([dx, dy]);
      }
    }
  }
  return out;
}

function sdfPadForRouter(px, py, pad, conservativeOval) {
  if (conservativeOval && pad.isOblongEllipse) {
    const dx = px - pad.x;
    const dy = py - pad.y;
    const rad = (-(Number(pad.angle) || 0) * Math.PI) / 180;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    return sdfOvalLocal(lx, ly, pad.width, pad.height);
  }
  return sdfPointToPad(px, py, pad);
}

function orientation2D(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointOnSeg2D(px, py, x1, y1, x2, y2) {
  return (
    px >= Math.min(x1, x2) - 1e-7 &&
    px <= Math.max(x1, x2) + 1e-7 &&
    py >= Math.min(y1, y2) - 1e-7 &&
    py <= Math.max(y1, y2) + 1e-7
  );
}

function segmentsIntersect2D(x1, y1, x2, y2, ax1, ay1, ax2, ay2) {
  const o1 = orientation2D(x1, y1, x2, y2, ax1, ay1);
  const o2 = orientation2D(x1, y1, x2, y2, ax2, ay2);
  const o3 = orientation2D(ax1, ay1, ax2, ay2, x1, y1);
  const o4 = orientation2D(ax1, ay1, ax2, ay2, x2, y2);
  const eps = 1e-7;
  return (
    (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
      ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) ||
    (Math.abs(o1) <= eps && pointOnSeg2D(ax1, ay1, x1, y1, x2, y2)) ||
    (Math.abs(o2) <= eps && pointOnSeg2D(ax2, ay2, x1, y1, x2, y2)) ||
    (Math.abs(o3) <= eps && pointOnSeg2D(x1, y1, ax1, ay1, ax2, ay2)) ||
    (Math.abs(o4) <= eps && pointOnSeg2D(x2, y2, ax1, ay1, ax2, ay2))
  );
}

function segmentToSegmentDist(x1, y1, x2, y2, ax1, ay1, ax2, ay2) {
  if (segmentsIntersect2D(x1, y1, x2, y2, ax1, ay1, ax2, ay2)) return 0;
  return Math.min(
    distPointToSegment(x1, y1, ax1, ay1, ax2, ay2),
    distPointToSegment(x2, y2, ax1, ay1, ax2, ay2),
    distPointToSegment(ax1, ay1, x1, y1, x2, y2),
    distPointToSegment(ax2, ay2, x1, y1, x2, y2),
  );
}

function getPadExtents(pad) {
  const pb = padBBox(pad);
  if (pb && (!(pad.width > 0) || !(pad.height > 0) || pad.shapeType === 'POLYGON')) {
    const ex = Math.max(0, (pb.maxX - pb.minX) / 2);
    const ey = Math.max(0, (pb.maxY - pb.minY) / 2);
    return { ex, ey, minSide: Math.min(ex, ey) * 2, bbox: pb };
  }
  const hw = (Number(pad.width) || 0) / 2;
  const hh = (Number(pad.height) || 0) / 2;
  const ang = (((Number(pad.angle) || 0) % 360) + 360) % 360;
  let ex = hw;
  let ey = hh;
  if (ang === 90 || ang === 270) {
    ex = hh;
    ey = hw;
  } else if (ang !== 0 && ang !== 180) {
    const rad = (ang * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    ex = hw * c + hh * s;
    ey = hw * s + hh * c;
  }
  return { ex, ey, minSide: Math.min(Number(pad.width) || 0, Number(pad.height) || 0), bbox: pb };
}

function segmentToPadDist(x1, y1, x2, y2, pad, conservativeOval = false) {
  const pb = padBBox(pad);
  if (!pb) return Infinity;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const len = Math.sqrt(lenSq);
  let best = Math.min(
    sdfPadForRouter(x1, y1, pad, conservativeOval),
    sdfPadForRouter(x2, y2, pad, conservativeOval),
  );
  if (lenSq <= 1e-9) return best;
  const checkT = (rawT) => {
    const t = Math.max(0, Math.min(1, rawT));
    const d = sdfPadForRouter(x1 + dx * t, y1 + dy * t, pad, conservativeOval);
    if (d < best) best = d;
  };
  checkT(((pad.x - x1) * dx + (pad.y - y1) * dy) / lenSq);
  checkT(((pb.minX - x1) * dx + (pb.minY - y1) * dy) / lenSq);
  checkT(((pb.minX - x1) * dx + (pb.maxY - y1) * dy) / lenSq);
  checkT(((pb.maxX - x1) * dx + (pb.minY - y1) * dy) / lenSq);
  checkT(((pb.maxX - x1) * dx + (pb.maxY - y1) * dy) / lenSq);
  // 加密采样覆盖旋转焊盘与斜线段，避免只采角点漏掉中间擦边。
  const steps = Math.max(2, Math.ceil(len / 8));
  for (let i = 1; i < steps; i += 1) {
    checkT(i / steps);
  }
  return best;
}

class SpatialIndex {
  constructor(bucketSize = 80) {
    this.bucketSize = bucketSize;
    this.buckets = new Map();
    this.items = new Map(); // id -> { item, keys }
    this._nextId = 1;
  }
  _key(bx, by) {
    return `${bx},${by}`;
  }
  insert(item, minX, minY, maxX, maxY) {
    const id = this._nextId++;
    const x0 = Math.floor(minX / this.bucketSize);
    const x1 = Math.floor(maxX / this.bucketSize);
    const y0 = Math.floor(minY / this.bucketSize);
    const y1 = Math.floor(maxY / this.bucketSize);
    const keys = [];
    for (let by = y0; by <= y1; by += 1) {
      for (let bx = x0; bx <= x1; bx += 1) {
        const k = this._key(bx, by);
        let arr = this.buckets.get(k);
        if (!arr) {
          arr = [];
          this.buckets.set(k, arr);
        }
        arr.push(id);
        keys.push(k);
      }
    }
    this.items.set(id, { item, keys });
    return id;
  }
  remove(id) {
    const rec = this.items.get(id);
    if (!rec) return;
    for (const k of rec.keys) {
      const arr = this.buckets.get(k);
      if (!arr) continue;
      const idx = arr.indexOf(id);
      if (idx !== -1) arr.splice(idx, 1);
      if (arr.length === 0) this.buckets.delete(k);
    }
    this.items.delete(id);
  }
  query(minX, minY, maxX, maxY) {
    const x0 = Math.floor(minX / this.bucketSize);
    const x1 = Math.floor(maxX / this.bucketSize);
    const y0 = Math.floor(minY / this.bucketSize);
    const y1 = Math.floor(maxY / this.bucketSize);
    const seen = new Set();
    const out = [];
    for (let by = y0; by <= y1; by += 1) {
      for (let bx = x0; bx <= x1; bx += 1) {
        const arr = this.buckets.get(this._key(bx, by));
        if (!arr) continue;
        for (const id of arr) {
          if (seen.has(id)) continue;
          seen.add(id);
          const rec = this.items.get(id);
          if (rec) out.push(rec.item);
        }
      }
    }
    return out;
  }
}

/**
 * Collapse collinear consecutive grid waypoints on the same layer and width.
 */
function simplifySegments(rawSegs) {
  const merged = [];
  for (const seg of rawSegs) {
    if (Math.hypot(seg.X2 - seg.X1, seg.Y2 - seg.Y1) < 1e-3) continue;
    const prev = merged[merged.length - 1];
    const segW = seg.Width !== undefined ? round2(seg.Width) : undefined;
    const prevW = prev?.Width !== undefined ? round2(prev.Width) : undefined;
    if (
      prev &&
      prev.Layer === seg.Layer &&
      prevW === segW &&
      Boolean(prev.Locked) === Boolean(seg.Locked) &&
      Math.hypot(prev.X2 - seg.X1, prev.Y2 - seg.Y1) < 1e-2
    ) {
      const dx1 = prev.X2 - prev.X1;
      const dy1 = prev.Y2 - prev.Y1;
      const dx2 = seg.X2 - seg.X1;
      const dy2 = seg.Y2 - seg.Y1;
      const l1 = Math.hypot(dx1, dy1);
      const l2 = Math.hypot(dx2, dy2);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (l1 * l2);
        const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
        if (cross < 1e-4 && dot > 0) {
          prev.X2 = round3(seg.X2);
          prev.Y2 = round3(seg.Y2);
          continue;
        }
      }
    }
    const out = {
      Layer: seg.Layer,
      X1: round3(seg.X1),
      Y1: round3(seg.Y1),
      X2: round3(seg.X2),
      Y2: round3(seg.Y2),
    };
    if (seg.Width !== undefined) out.Width = round2(seg.Width);
    if (seg.Locked !== undefined) out.Locked = Boolean(seg.Locked);
    merged.push(out);
  }
  return merged;
}

/**
 * 在应用前使用静态审查器的几何间距门禁检查路由计划，拦截栅格上看似可行、
 * 坐标恢复后却产生真实异网相交的计划。
 */
export function auditRoutingPlan(model, plan, { signalLayerIds = model.signalLayerIds || [1, 2], clearanceMil = model.rules?.clearanceMil ?? 6, viaDrillMil = 12, viaOdMil = 24, companionGndVias = [] } = {}) {
  const plannedLines = [];
  const plannedVias = [];
  const plannedNets = new Set();
  for (const entry of plan || []) {
    if (entry.failed) continue;
    plannedNets.add(entry.net);
    for (let i = 0; i < (entry.lines || []).length; i += 1) {
      const ln = entry.lines[i];
      plannedLines.push({
        id: `plan:${entry.net}:${i}`,
        net: entry.net,
        layerId: Number(signalLayerIds[ln.Layer] ?? ln.Layer),
        x1: Number(ln.X1),
        y1: Number(ln.Y1),
        x2: Number(ln.X2),
        y2: Number(ln.Y2),
        width: Number(ln.Width ?? entry.width) || 0,
        locked: Boolean(ln.Locked),
      });
    }
    for (let i = 0; i < (entry.vias || []).length; i += 1) {
      const [x, y] = entry.vias[i];
      plannedVias.push({
        id: `plan:${entry.net}:via:${i}`,
        net: entry.net,
        x: Number(x),
        y: Number(y),
        holeDiameter: Number(viaDrillMil) || 12,
        viaDiameter: Number(viaOdMil) || 24,
        viaType: 'NORMAL',
        locked: false,
      });
    }
  }
  for (let i = 0; i < (companionGndVias || []).length; i += 1) {
    const v = companionGndVias[i];
    plannedVias.push({
      id: `plan:companion:gnd:${i}`,
      net: v.net || 'GND',
      x: Number(v.x),
      y: Number(v.y),
      holeDiameter: Number(viaDrillMil) || 12,
      viaDiameter: Number(viaOdMil) || 24,
      viaType: 'SUTURE',
      locked: false,
    });
  }
  const baseFindings = { blocker: [], warning: [], info: [], pass: [] };
  const previewFindings = { blocker: [], warning: [], info: [], pass: [] };
  auditPcbModel(model, baseFindings, { clearanceMil, maxCopperCollisions: 100 });
  const previewModel = {
    ...model,
    // 计划会替换目标网络的全部铜线，同时保留非目标网络。若把旧线和新线
    // 一起放入预览，会人为制造重复碰撞。
    copperLines: [...(model.copperLines || []).filter((ln) => !plannedNets.has(ln.net)), ...plannedLines],
    vias: [...(model.vias || []).filter((v) => !plannedNets.has(v.net)), ...plannedVias],
  };
  auditPcbModel(
    previewModel,
    previewFindings,
    { clearanceMil, maxCopperCollisions: 100 },
  );
  const baseBlockers = baseFindings.blocker.filter((f) => f.rule === 'pcb.conn.copper-clearance');
  const previewBlockers = previewFindings.blocker.filter((f) => f.rule === 'pcb.conn.copper-clearance');
  // 预览会重新生成线段 ID，遍历顺序也可能改变。只用原始消息做签名会把
  // 同一个源板碰撞误报为新碰撞，因此按位置和排序后的异网网络对归一化。
  const signature = (f) => {
    const nets = f.message?.match(/between different nets\s+([^\s]+)\s+and\s+([^\s]+)\s+leaves/);
    const pair = nets ? [nets[1], nets[2]].sort().join('|') : f.message || '';
    return `${f.rule}|${f.loc?.x ?? ''}|${f.loc?.y ?? ''}|${pair}`;
  };
  const baseCounts = new Map();
  for (const f of baseBlockers) baseCounts.set(signature(f), (baseCounts.get(signature(f)) || 0) + 1);
  const blockers = [];
  for (const f of previewBlockers) {
    const key = signature(f);
    const left = baseCounts.get(key) || 0;
    if (left > 0) baseCounts.set(key, left - 1);
    else blockers.push(f);
  }
  return {
    ok: blockers.length === 0,
    blockers,
    preexistingBlockers: baseBlockers.slice(0, 100),
    preexistingCopperViolations: baseBlockers.length,
    plannedLines: plannedLines.length,
    plannedVias: plannedVias.length,
  };
}

/**
 * Offline multi-layer octilinear A* router with PathFinder congestion rip-up-and-reroute,
 * Steiner multi-pad net tapping, dual-width power clearance grids, directional orthogonal
 * pad exits, collision-verified polyline beautification, and per-net exact preflight repair.
 * Emits `easyeda pcb plan-apply` JSON.
 */
export function solveRouting(model, opts = {}) {
  const signalLayerIds = Array.isArray(opts.layers) && opts.layers.length > 0
    ? opts.layers.map(Number).filter(Number.isFinite)
    : model.signalLayerIds.length > 0
      ? model.signalLayerIds.slice()
      : [1, 2];
  const numLayers = signalLayerIds.length;
  const layerMapStr = signalLayerIds.map((lid, idx) => `${idx}=${lid}`).join(',');

  const widthSignal = Number(opts.widthMil) || Math.max(model.rules?.minTraceMil || 5, 6);
  const widthPower = Number(opts.powerWidthMil) || Math.max(widthSignal, 16);
  const clearance = Number(opts.clearanceMil) || Math.max(model.rules?.clearanceMil || 6, 5);
  const viaDrill = Number(opts.viaDrillMil) || model.rules?.defViaHoleMil || 12;
  const viaOd = Number(opts.viaOdMil) || model.rules?.defViaOdMil || 24;
  const viaR = viaOd / 2;
  const viaCost = Number(opts.viaCost) || Math.max(50, 4 * viaOd);
  const copperToEdge = Number(opts.copperToEdgeMil) || Math.max(model.rules?.copperToEdgeMil || 10, 6);
  const maxPasses = Math.max(1, Math.min(12, Number(opts.passes) || 5));
  const maxStates = Math.max(2000, Number(opts.maxStates) || 120000);
  const conservativeOval = Boolean(opts.conservativeOval);
  const beautify = Boolean(opts.beautify);
  const includeGnd = Boolean(opts.includeGnd);
  const copperLayerCount = Number(model.copperLayers || model.copperLayerCount || numLayers) || 2;
  const preferHv = opts.preferHv !== false && numLayers >= 2;
  const protectBottom = opts.protectBottom !== false && copperLayerCount <= 2 && numLayers >= 2;
  // 2L 板保护底层地平面时关闭 H/V 偏置，避免顶层竖线被主动推到底层割裂参考地。
  const effectivePreferHv = preferHv && !(protectBottom && copperLayerCount <= 2);
  const ignoreNets = new Set(Array.isArray(opts.ignoreNets) ? opts.ignoreNets : []);
  const requestedNets = Array.isArray(opts.nets) && opts.nets.length > 0 ? new Set(opts.nets) : null;
  const rerouteAll = Boolean(opts.rerouteAll);
  const skipLocked = opts.skipLocked !== false;

  const limitations = [
    'Heuristic offline grid router; always run native JLCEDA Pro pcb drc after save -> doc reload -> pour-rebuild.',
    conservativeOval
      ? 'Oblong ELLIPSE pads treated as strictly enclosing OVAL stadium envelopes (--conservative-oval).'
      : 'Oblong ELLIPSE pads evaluated with exact rotated-ellipse SDF clearance.',
  ];
  if (beautify) {
    limitations.push('Beautify mode enforces orthogonal SMD exits, bans acute bends, collapses staircases, chamfers 90° corners to 45°, balances small-passive entry widths, and protects 2L Bottom GND reference plane.');
  }

  // Determine bounding box
  let bbox = model.outline?.bbox ? { ...model.outline.bbox } : null;
  if (!bbox) {
    const xs = model.pads.map((p) => p.x);
    const ys = model.pads.map((p) => p.y);
    if (xs.length === 0) throw new Error('PCB has no outline and no pads to route.');
    bbox = {
      minX: Math.min(...xs) - 100,
      minY: Math.min(...ys) - 100,
      maxX: Math.max(...xs) + 100,
      maxY: Math.max(...ys) + 100,
    };
    limitations.push('No board outline found; derived routing bounding box from pads + 100 mil margin.');
  }

  let step = Math.max(2, Number(opts.stepMil) || 10);
  const maxGridCells = Number(opts.maxGridCells) || 260000;
  let nx = Math.max(2, Math.ceil((bbox.maxX - bbox.minX) / step) + 1);
  let ny = Math.max(2, Math.ceil((bbox.maxY - bbox.minY) / step) + 1);
  while (nx * ny * numLayers > maxGridCells) {
    step = round2(step + 2);
    nx = Math.max(2, Math.ceil((bbox.maxX - bbox.minX) / step) + 1);
    ny = Math.max(2, Math.ceil((bbox.maxY - bbox.minY) / step) + 1);
  }
  if (step !== (Number(opts.stepMil) || 10)) {
    limitations.push(`Grid step auto-adjusted from ${Number(opts.stepMil) || 10} mil to ${step} mil to stay within ${maxGridCells} cells.`);
  }
  const planeSize = nx * ny;
  const totalCells = numLayers * planeSize;
  const toWx = (gx) => bbox.minX + gx * step;
  const toWy = (gy) => bbox.minY + gy * step;
  const toGx = (wx) => Math.max(0, Math.min(nx - 1, Math.round((wx - bbox.minX) / step)));
  const toGy = (wy) => Math.max(0, Math.min(ny - 1, Math.round((wy - bbox.minY) / step)));
  const cellIdx = (li, gx, gy) => li * planeSize + gy * nx + gx;

  // Component lookup & small-passive helpers (matching pcb-craft-score.mjs)
  const compById = new Map();
  for (const c of model.components || []) {
    if (c.id) compById.set(c.id, c);
  }
  const padIndexByRef = new Map();
  for (let i = 0; i < model.pads.length; i += 1) {
    padIndexByRef.set(model.pads[i], i);
  }
  const isRectSmdPad = (pad) => !pad.isThroughHole && !pad.isNpMountHole && (pad.shapeType === 'RECT' || pad.shapeType === 'ROUNDRECT');
  const isSmallPassiveComp = (comp) => {
    if (!comp || !/^(R|C|L|FB)\d+/i.test(comp.designator || '') || (comp.pads?.length || 0) !== 2) return false;
    if (comp.pads.some((p) => p.isThroughHole || p.isNpMountHole)) return false;
    const txt = `${comp.footprintTitle || ''} ${comp.deviceTitle || ''} ${comp.name || ''}`.toUpperCase();
    if (/(0201|0402|0603)/.test(txt)) return true;
    const span = Math.hypot(comp.pads[0].x - comp.pads[1].x, comp.pads[0].y - comp.pads[1].y);
    return span <= 85;
  };
  const getOtherPassivePad = (pad) => {
    const comp = compById.get(pad.compId);
    if (!isSmallPassiveComp(comp)) return null;
    return comp.pads.find((p) => p !== pad) || null;
  };

  // Shared high-speed / clock / diff-pair matcher (aligned with pcb-craft-score.mjs)
  const isHighSpeedSignalNet = (net) => /(CLK|SCK|SCLK|MCLK|BCLK|LRCLK|XTAL|OSC|USB|D[PM]|ETH|RMII|MDIO|SDIO|QSPI|SPI|MOSI|MISO|CAN|HDMI|MIPI|PCIE|SWCLK|SWDIO|I2C|SCL|SDA)/i.test(String(net || ''));

  // Detect differential-pair nets from explicit metadata & conservative suffix matching
  const diffPairNetSet = new Set();
  const netNamesAll = new Set([...(model.nets?.keys?.() || []), ...model.pads.map((p) => p.net).filter(Boolean)]);
  for (const [name, info] of model.nets?.entries?.() || []) {
    if (info?.differentialName) diffPairNetSet.add(name);
  }
  const diffPatterns = [
    [/^(.+)_DP$/i, '$1_DM'],
    [/^(.+)_D\+$/i, '$1_D-'],
    [/^(.+)_P$/i, '$1_N'],
    [/^(.+)\+$/, '$1-'],
  ];
  for (const n of netNamesAll) {
    if (isPowerNet(n) || isGroundNet(n)) continue;
    for (const [re, rep] of diffPatterns) {
      if (!re.test(n)) continue;
      const mate = n.replace(re, rep);
      if (netNamesAll.has(mate)) {
        diffPairNetSet.add(n);
        diffPairNetSet.add(mate);
        break;
      }
    }
  }

  // Determine target nets and build Steiner-ordered MST bridges
  const conn = computeNetConnectivity(model);
  const padByRef = new Map(model.pads.map((p) => [p.ref, p]));
  const netPlans = [];
  const targetTasks = [];
  const targetNetSet = new Set();
  const skippedLockedNets = [];

  for (const nc of conn) {
    if (nc.padCount < 2) continue;
    if (ignoreNets.has(nc.net)) continue;
    if (!includeGnd && !requestedNets?.has(nc.net) && isGroundNet(nc.net)) continue;
    if (requestedNets && !requestedNets.has(nc.net)) continue;
    if (!rerouteAll && nc.connected) continue;

    const islands = rerouteAll
      ? model.pads.filter((p) => p.net === nc.net && !p.isNpMountHole).map((p) => [p])
      : nc.components.map((refs) => refs.map((r) => padByRef.get(r)).filter(Boolean)).filter((g) => g.length > 0);
    if (islands.length < 2) continue;

    // Root multi-pad MST at the pad/island closest to the net centroid for shorter Steiner trunks
    let rootIdx = 0;
    if (islands.length >= 3) {
      const allPads = islands.flat();
      const cx = allPads.reduce((s, p) => s + p.x, 0) / allPads.length;
      const cy = allPads.reduce((s, p) => s + p.y, 0) / allPads.length;
      let bestCenterD = Infinity;
      for (let i = 0; i < islands.length; i += 1) {
        for (const p of islands[i]) {
          const d = Math.hypot(p.x - cx, p.y - cy);
          if (d < bestCenterD) {
            bestCenterD = d;
            rootIdx = i;
          }
        }
      }
    }

    const inTree = new Uint8Array(islands.length);
    inTree[rootIdx] = 1;
    const pairs = [];
    for (let k = 1; k < islands.length; k += 1) {
      let bestD = Infinity;
      let bestA = null;
      let bestB = null;
      let bestIdx = -1;
      const fromIslandPads = [];
      for (let i = 0; i < islands.length; i += 1) {
        if (!inTree[i]) continue;
        fromIslandPads.push(...islands[i]);
        for (let j = 0; j < islands.length; j += 1) {
          if (inTree[j]) continue;
          for (const pa of islands[i]) {
            for (const pb of islands[j]) {
              const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
              if (d < bestD) {
                bestD = d;
                bestA = pa;
                bestB = pb;
                bestIdx = j;
              }
            }
          }
        }
      }
      if (bestIdx === -1) break;
      inTree[bestIdx] = 1;
      pairs.push({ from: bestA, to: bestB, fromIslandPads, dist: bestD });
    }

    const isPwr = isPowerNet(nc.net);
    const isDiff = diffPairNetSet.has(nc.net);
    const width = isPwr ? widthPower : widthSignal;
    const existingLocked =
      model.copperLines.some((ln) => ln.net === nc.net && ln.locked) ||
      model.vias.some((v) => v.net === nc.net && v.locked);
    if (existingLocked && skipLocked && rerouteAll) {
      skippedLockedNets.push(nc.net);
      limitations.push(
        `Skipped full reroute of locked net "${nc.net}". Pass --allow-locked to replace its protected copper.`,
      );
      continue;
    }
    if (existingLocked) {
      limitations.push(
        skipLocked
          ? `Net "${nc.net}" contains locked copper/via; protected geometry is preserved while missing bridges are routed.`
          : `Net "${nc.net}" contains locked copper/via and may be replaced because --allow-locked was set.`,
      );
    }
    targetNetSet.add(nc.net);
    const tasks = pairs.map((pair, pi) => ({
      taskId: `${nc.net}#${pi}`,
      net: nc.net,
      bridgeIdx: pi,
      isPower: isPwr,
      isDiffPair: isDiff,
      width,
      from: pair.from,
      to: pair.to,
      fromIslandPads: pair.fromIslandPads,
      dist: pair.dist,
    }));
    const maxDist = tasks.reduce((m, t) => Math.max(m, t.dist), 0);
    const minDist = tasks.reduce((m, t) => Math.min(m, t.dist), Infinity);
    netPlans.push({ net: nc.net, isPower: isPwr, isDiffPair: isDiff, width, tasks, maxDist, minDist });
    targetTasks.push(...tasks);
  }

  // Ordering:
  // - rerouteAll: (1) diff pairs, (2) short local nets (<350 mil), (3) power nets (Steiner hub-outward),
  //               (4) medium/long signals (longest first so bus channels align).
  // - incremental: power first, then shortest first.
  const netOrderRank = (np) => {
    if (np.isDiffPair) return 0;
    if (np.maxDist < 350 && !np.isPower) return 1;
    if (np.isPower) return 2;
    return 3;
  };
  netPlans.sort((a, b) => {
    if (!rerouteAll) {
      if (a.isPower !== b.isPower) return a.isPower ? -1 : 1;
      return a.minDist - b.minDist;
    }
    const ra = netOrderRank(a);
    const rb = netOrderRank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return a.net.localeCompare(b.net);
    if (ra === 1) return a.maxDist - b.maxDist;
    if (ra === 2) return b.tasks.length - a.tasks.length || b.maxDist - a.maxDist;
    return b.maxDist - a.maxDist;
  });

  // Assign integer IDs to every net appearing on the board
  const netIdMap = new Map();
  let nextNetId = 1;
  const getNetId = (name) => {
    if (!name) return -2;
    if (!netIdMap.has(name)) netIdMap.set(name, nextNetId++);
    return netIdMap.get(name);
  };

  const keptCopperLines = model.copperLines.filter((ln) => !(rerouteAll && targetNetSet.has(ln.net)));
  const keptVias = model.vias.filter((v) => !(rerouteAll && targetNetSet.has(v.net)));
  const outer = model.outline?.outer || null;
  const prohibitTrackRegions = (model.regions || []).filter(
    (rg) =>
      rg.regionType === 'PROHIBIT' &&
      rg.rings.length > 0 &&
      (rg.prohibitType.includes('TRACK') || rg.prohibitType.includes('ROUTING') || rg.prohibitType.includes('ALL')),
  );

  // Build exact spatial indices for static obstacles & dynamic finalized geometry
  const staticPadIdx = new SpatialIndex(80);
  const staticLineIdx = new SpatialIndex(80);
  const staticViaIdx = new SpatialIndex(80);
  for (const pad of model.pads) {
    const pb = padBBox(pad);
    if (pb) staticPadIdx.insert(pad, pb.minX, pb.minY, pb.maxX, pb.maxY);
  }
  for (const ln of keptCopperLines) {
    const hw = (Number(ln.width) || 0) / 2;
    staticLineIdx.insert(
      ln,
      Math.min(ln.x1, ln.x2) - hw,
      Math.min(ln.y1, ln.y2) - hw,
      Math.max(ln.x1, ln.x2) + hw,
      Math.max(ln.y1, ln.y2) + hw,
    );
  }
  for (const v of keptVias) {
    const vr = (Number(v.viaDiameter) || 0) / 2;
    staticViaIdx.insert(v, v.x - vr, v.y - vr, v.x + vr, v.y + vr);
  }

  const dynamicLineIdx = new SpatialIndex(80);
  const dynamicViaIdx = new SpatialIndex(80);
  const dynamicHandlesByNet = new Map(); // net -> { lines: number[], vias: number[] }
  const removeNetFromDynamicIndex = (net) => {
    const h = dynamicHandlesByNet.get(net);
    if (!h) return;
    for (const id of h.lines) dynamicLineIdx.remove(id);
    for (const id of h.vias) dynamicViaIdx.remove(id);
    dynamicHandlesByNet.delete(net);
  };
  const addNetToDynamicIndex = (net, lines, vias) => {
    removeNetFromDynamicIndex(net);
    const h = { lines: [], vias: [] };
    for (const ln of lines || []) {
      const layerId = Number(signalLayerIds[ln.Layer] ?? ln.Layer);
      const w = Number(ln.Width) || widthSignal;
      const hw = w / 2;
      const obj = { net, layerId, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: w };
      h.lines.push(
        dynamicLineIdx.insert(
          obj,
          Math.min(ln.X1, ln.X2) - hw,
          Math.min(ln.Y1, ln.Y2) - hw,
          Math.max(ln.X1, ln.X2) + hw,
          Math.max(ln.Y1, ln.Y2) + hw,
        ),
      );
    }
    for (const [vx, vy] of vias || []) {
      const obj = { net, x: vx, y: vy, viaDiameter: viaOd };
      h.vias.push(dynamicViaIdx.insert(obj, vx - viaR, vy - viaR, vx + viaR, vy + viaR));
    }
    dynamicHandlesByNet.set(net, h);
  };

  const isPointInOwnPad = (px, py, pads) => {
    for (const p of pads) {
      if (sdfPadForRouter(px, py, p, conservativeOval) <= 0.5) return true;
    }
    return false;
  };

  const isSegmentClear = (layerId, x1, y1, x2, y2, width, netName, clearMil, options = {}) => {
    const { includeDynamic = false, ignorePadIds = null, ownPads = null } = options;
    const hw = width / 2;
    const tol = clearMil - 0.05;
    const qMinX = Math.min(x1, x2) - hw - clearMil - 1;
    const qMaxX = Math.max(x1, x2) + hw + clearMil + 1;
    const qMinY = Math.min(y1, y2) - hw - clearMil - 1;
    const qMaxY = Math.max(y1, y2) + hw + clearMil + 1;
    const segLen = Math.hypot(x2 - x1, y2 - y1);

    // 1. Board outline & PROHIBIT keepout regions
    if (outer || prohibitTrackRegions.length > 0) {
      const edgeReq = Math.max(0, copperToEdge - hw - 1.0);
      const samples = Math.max(2, Math.ceil(segLen / 8));
      for (let i = 0; i <= samples; i += 1) {
        const t = i / samples;
        const px = x1 + (x2 - x1) * t;
        const py = y1 + (y2 - y1) * t;
        const inOwn = ownPads && ownPads.length > 0 && isPointInOwnPad(px, py, ownPads);
        if (outer && !inOwn) {
          if (!pointInPolygon(px, py, outer)) return false;
          if (edgeReq > 0 && distPointToPolyline(px, py, outer, true) < edgeReq) return false;
        }
        if (!inOwn && prohibitTrackRegions.length > 0) {
          for (const rg of prohibitTrackRegions) {
            if (layersOverlap(rg.layerId, layerId) && pointInRingSet(px, py, rg.rings)) return false;
          }
        }
      }
    }

    // 2. Static pads (other nets & NPTH)
    for (const pd of staticPadIdx.query(qMinX, qMinY, qMaxX, qMaxY)) {
      if (!layersOverlap(layerId, pd.layerId)) continue;
      if (!pd.isNpMountHole && pd.net && pd.net === netName) continue;
      if (ignorePadIds && ignorePadIds.has(pd.id)) continue;
      if (segmentToPadDist(x1, y1, x2, y2, pd, conservativeOval) - hw < tol) return false;
    }

    // 3. Static kept copper lines
    for (const ln of staticLineIdx.query(qMinX, qMinY, qMaxX, qMaxY)) {
      if (ln.layerId !== layerId || !ln.net || ln.net === netName) continue;
      if (segmentToSegmentDist(x1, y1, x2, y2, ln.x1, ln.y1, ln.x2, ln.y2) - hw - (Number(ln.width) || 0) / 2 < tol) {
        return false;
      }
    }

    // 4. Static kept vias
    for (const v of staticViaIdx.query(qMinX, qMinY, qMaxX, qMaxY)) {
      if (!v.net || v.net === netName) continue;
      if (distPointToSegment(v.x, v.y, x1, y1, x2, y2) - hw - (Number(v.viaDiameter) || 0) / 2 < tol) return false;
    }

    if (includeDynamic) {
      for (const ln of dynamicLineIdx.query(qMinX, qMinY, qMaxX, qMaxY)) {
        if (ln.layerId !== layerId || !ln.net || ln.net === netName) continue;
        if (segmentToSegmentDist(x1, y1, x2, y2, ln.x1, ln.y1, ln.x2, ln.y2) - hw - (Number(ln.width) || 0) / 2 < tol) {
          return false;
        }
      }
      for (const v of dynamicViaIdx.query(qMinX, qMinY, qMaxX, qMaxY)) {
        if (!v.net || v.net === netName) continue;
        if (distPointToSegment(v.x, v.y, x1, y1, x2, y2) - hw - (Number(v.viaDiameter) || 0) / 2 < tol) return false;
      }
    }
    return true;
  };
  const isSegmentClearStatic = (layerId, x1, y1, x2, y2, width, netName, clearMil, options = {}) =>
    isSegmentClear(layerId, x1, y1, x2, y2, width, netName, clearMil, { ...options, includeDynamic: false });
  const isSegmentClearAll = (layerId, x1, y1, x2, y2, width, netName, clearMil, options = {}) =>
    isSegmentClear(layerId, x1, y1, x2, y2, width, netName, clearMil, { ...options, includeDynamic: true });

  // Rasterize static obstacles (dual-width grids for signal vs power)
  const staticBlocked = new Uint8Array(totalCells); // outline / keepout
  const viaBlocked = new Uint8Array(planeSize);
  const staticOwner = new Int32Array(totalCells); // signal width owner: 0 = free, >0 = single netId, -2 = hard obstacle/conflict
  const needsPowerGrid = widthPower > widthSignal && targetTasks.some((t) => t.isPower);
  const staticOwnerPower = needsPowerGrid ? new Int32Array(totalCells) : null;
  const padCoreOwner = new Int32Array(totalCells); // strictly inside a pad copper
  const padCorePad = new Int32Array(totalCells); // source pad index + 1 for endpoint-core allowance

  const halfWBase = widthSignal / 2;
  const halfWPower = widthPower / 2;
  const edgeTrackMargin = Math.max(0, copperToEdge - step * 0.25);
  const edgeViaMargin = Math.max(0, copperToEdge + viaR - step * 0.25);

  for (let gy = 0; gy < ny; gy += 1) {
    const wy = toWy(gy);
    for (let gx = 0; gx < nx; gx += 1) {
      const wx = toWx(gx);
      const pIdx = gy * nx + gx;
      if (outer) {
        if (!pointInPolygon(wx, wy, outer)) {
          viaBlocked[pIdx] = 1;
          for (let li = 0; li < numLayers; li += 1) staticBlocked[cellIdx(li, gx, gy)] = 1;
          continue;
        }
        const de = distPointToPolyline(wx, wy, outer, true);
        if (de < edgeTrackMargin) {
          for (let li = 0; li < numLayers; li += 1) staticBlocked[cellIdx(li, gx, gy)] = 1;
        }
        if (de < edgeViaMargin) viaBlocked[pIdx] = 1;
      }
      for (const rg of model.regions) {
        if (rg.regionType !== 'PROHIBIT' || rg.rings.length === 0) continue;
        const blocksTrack = rg.prohibitType.includes('TRACK') || rg.prohibitType.includes('ROUTING') || rg.prohibitType.includes('ALL');
        const blocksVia = rg.prohibitType.includes('VIA') || rg.prohibitType.includes('ALL');
        if (!blocksTrack && !blocksVia) continue;
        if (pointInRingSet(wx, wy, rg.rings)) {
          if (blocksVia) viaBlocked[pIdx] = 1;
          if (blocksTrack) {
            for (let li = 0; li < numLayers; li += 1) {
              if (layersOverlap(rg.layerId, signalLayerIds[li])) staticBlocked[cellIdx(li, gx, gy)] = 1;
            }
          }
        }
      }
    }
  }

  const markOwnerArr = (arr, idx, nid) => {
    const cur = arr[idx];
    if (cur === 0 || cur === nid) arr[idx] = nid;
    else arr[idx] = -2;
  };

  // Rasterize pads (with native exact ELLIPSE SDF and dual signal/power inflation)
  for (let padIndex = 0; padIndex < model.pads.length; padIndex += 1) {
    const pad = model.pads[padIndex];
    const corePadId = padIndex + 1;
    const nid = pad.isNpMountHole ? -2 : getNetId(pad.net);
    const pb = padBBox(pad);
    if (!pb) continue;
    const inflSig = halfWBase + clearance + step * 0.25;
    const inflPwr = staticOwnerPower ? halfWPower + clearance + step * 0.2 : inflSig;
    const maxR = Math.max(inflSig, inflPwr, viaR + clearance);
    const gx0 = toGx(pb.minX - maxR);
    const gx1 = toGx(pb.maxX + maxR);
    const gy0 = toGy(pb.minY - maxR);
    const gy1 = toGy(pb.maxY + maxR);
    const padLayers = [];
    for (let li = 0; li < numLayers; li += 1) {
      if (pad.isNpMountHole || layersOverlap(pad.layerId, signalLayerIds[li])) padLayers.push(li);
    }
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = sdfPadForRouter(wx, wy, pad, conservativeOval);
        if (d <= viaR + clearance) {
          viaBlocked[gy * nx + gx] = 1;
        }
        if (d <= inflSig || (staticOwnerPower && d <= inflPwr)) {
          for (const li of padLayers) {
            const idx = cellIdx(li, gx, gy);
            if (d <= inflSig) markOwnerArr(staticOwner, idx, nid);
            if (staticOwnerPower && d <= inflPwr) markOwnerArr(staticOwnerPower, idx, nid);
            if (d <= 0.5 && nid > 0) {
              padCoreOwner[idx] = nid;
              padCorePad[idx] = corePadId;
            }
          }
        }
      }
    }
  }

  // Rasterize kept copper lines & vias with quantization safety margins
  for (const ln of keptCopperLines) {
    const li = signalLayerIds.indexOf(ln.layerId);
    if (li === -1) continue;
    const nid = getNetId(ln.net);
    const inflSig = ln.width / 2 + halfWBase + clearance + step * 0.2;
    const inflPwr = staticOwnerPower ? ln.width / 2 + halfWPower + clearance + step * 0.2 : inflSig;
    const maxR = Math.max(inflSig, inflPwr, ln.width / 2 + viaR + clearance);
    const gx0 = toGx(Math.min(ln.x1, ln.x2) - maxR);
    const gx1 = toGx(Math.max(ln.x1, ln.x2) + maxR);
    const gy0 = toGy(Math.min(ln.y1, ln.y2) - maxR);
    const gy1 = toGy(Math.max(ln.y1, ln.y2) + maxR);
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = distPointToSegment(wx, wy, ln.x1, ln.y1, ln.x2, ln.y2);
        if (d <= ln.width / 2 + viaR + clearance) viaBlocked[gy * nx + gx] = 1;
        if (d <= inflSig) markOwnerArr(staticOwner, cellIdx(li, gx, gy), nid);
        if (staticOwnerPower && d <= inflPwr) markOwnerArr(staticOwnerPower, cellIdx(li, gx, gy), nid);
      }
    }
  }
  for (const v of keptVias) {
    const nid = getNetId(v.net);
    const vr = v.viaDiameter / 2;
    const inflSig = vr + halfWBase + clearance + step * 0.25;
    const inflPwr = staticOwnerPower ? vr + halfWPower + clearance + step * 0.2 : inflSig;
    const maxR = Math.max(inflSig, inflPwr, vr + viaR + clearance);
    const gx0 = toGx(v.x - maxR);
    const gx1 = toGx(v.x + maxR);
    const gy0 = toGy(v.y - maxR);
    const gy1 = toGy(v.y + maxR);
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = Math.hypot(wx - v.x, wy - v.y);
        if (d <= vr + viaR + clearance) viaBlocked[gy * nx + gx] = 1;
        if (d <= inflSig || (staticOwnerPower && d <= inflPwr)) {
          for (let li = 0; li < numLayers; li += 1) {
            const idx = cellIdx(li, gx, gy);
            if (d <= inflSig) markOwnerArr(staticOwner, idx, nid);
            if (staticOwnerPower && d <= inflPwr) markOwnerArr(staticOwnerPower, idx, nid);
          }
        }
      }
    }
  }

  // Compute preferred stub width for a pad (auto neck-down & small-passive tombstoning balance)
  const estimateKeptPadMaxWidth = (pad, useDynamic = false) => {
    const pb = padBBox(pad);
    if (!pb) return 0;
    let best = 0;
    const checkList = (list) => {
      for (const ln of list) {
        if (!layersOverlap(ln.layerId, pad.layerId)) continue;
        if (sdfPadForRouter(ln.x1, ln.y1, pad, conservativeOval) <= 1.5 || sdfPadForRouter(ln.x2, ln.y2, pad, conservativeOval) <= 1.5) {
          if ((Number(ln.width) || 0) > best) best = Number(ln.width) || 0;
        }
      }
    };
    checkList(staticLineIdx.query(pb.minX - 2, pb.minY - 2, pb.maxX + 2, pb.maxY + 2));
    if (useDynamic) checkList(dynamicLineIdx.query(pb.minX - 2, pb.minY - 2, pb.maxX + 2, pb.maxY + 2));
    return best;
  };

  const getPadStubWidth = (pad, trackWidth, isPwr, useDynamic = false) => {
    const ext = getPadExtents(pad);
    let w = trackWidth;
    if (!pad.isThroughHole && ext.minSide > 0) {
      w = Math.min(w, Math.max(widthSignal, Math.floor(ext.minSide - 1)));
    }
    const sibling = getOtherPassivePad(pad);
    if (sibling && sibling.net) {
      let otherW = estimateKeptPadMaxWidth(sibling, useDynamic);
      if (otherW <= 0) {
        if (isGroundNet(sibling.net)) {
          otherW = 10;
        } else if (targetNetSet.has(sibling.net) && rerouteAll) {
          const sibExt = getPadExtents(sibling);
          if (isPowerNet(sibling.net)) {
            otherW = !isPwr
              ? Math.min(widthPower, Math.max(widthSignal, Math.floor(trackWidth * 1.7)))
              : Math.min(widthPower, Math.max(widthSignal, Math.floor(sibExt.minSide - 1)));
          } else {
            otherW = widthSignal;
          }
        }
      }
      if (isPwr && otherW > 0 && w / otherW > 1.8) {
        w = Math.max(widthSignal, Math.min(w, Math.floor(otherW * 1.7)));
      }
    }
    return round2(Math.max(Math.min(widthSignal, trackWidth), w));
  };

  // Directional cardinal exit helpers (indexes 0..3 match DIRS[0..3])
  const CARDINAL_DIRS = [
    [1, 0, 1], // 0: +X (opp 1)
    [-1, 0, 0], // 1: -X (opp 0)
    [0, 1, 3], // 2: +Y (opp 3)
    [0, -1, 2], // 3: -Y (opp 2)
  ];
  const DIRS = [
    [1, 0, step],
    [-1, 0, step],
    [0, 1, step],
    [0, -1, step],
    [1, 1, step * Math.SQRT2],
    [1, -1, step * Math.SQRT2],
    [-1, 1, step * Math.SQRT2],
    [-1, -1, step * Math.SQRT2],
  ];

  // Multi-direction directional pad entry cell finder
  const padEntryCells = (pad, nid, { ownerGrid = staticOwner, trackWidth = widthSignal, isPower = false, extraBlocked = null } = {}) => {
    const allowedLayers = [];
    for (let li = 0; li < numLayers; li += 1) {
      if (pad.isThroughHole || layersOverlap(pad.layerId, signalLayerIds[li])) allowedLayers.push(li);
    }
    if (allowedLayers.length === 0) allowedLayers.push(0);
    const hasTop = allowedLayers.some((li) => signalLayerIds[li] === 1);
    const ext = getPadExtents(pad);
    const isRectSmd = isRectSmdPad(pad);
    const minPadGap = isRectSmd ? Math.max(clearance, 2) : 1;
    const rawStubW = getPadStubWidth(pad, trackWidth, isPower, false);
    const effectiveNeckW = rawStubW < trackWidth ? rawStubW : widthSignal;
    const cx = toGx(pad.x);
    const cy = toGy(pad.y);
    const maxSteps = Math.max(6, Math.ceil((Math.max(ext.ex, ext.ey) + clearance + step * 2) / step) + 2);
    const candidates = [];

    const checkStubToCell = (li, wx, wy, stubW, dir) => {
      const layerId = signalLayerIds[li];
      const ownPads = [pad];
      const isHoriz = dir <= 1;
      const midX = isHoriz ? wx : pad.x;
      const midY = isHoriz ? pad.y : wy;
      const segs = [];
      if (Math.hypot(midX - pad.x, midY - pad.y) > 0.1) segs.push([pad.x, pad.y, midX, midY]);
      if (Math.hypot(wx - midX, wy - midY) > 0.1) segs.push([midX, midY, wx, wy]);
      for (const [x1, y1, x2, y2] of segs) {
        if (!isSegmentClearStatic(layerId, x1, y1, x2, y2, stubW, pad.net, clearance, { ownPads })) {
          return false;
        }
      }
      return true;
    };

    for (const li of allowedLayers) {
      const layerInitCost = protectBottom && hasTop && signalLayerIds[li] === 2
        ? (beautify ? 130 : 50)
        : 0;
      let foundOnLayer = false;
      for (let d = 0; d < 4; d += 1) {
        const [ddx, ddy, oppDir] = CARDINAL_DIRS[d];
        const isHoriz = d <= 1;
        const halfAxis = isHoriz ? ext.ex : ext.ey;
        const perpVal = isHoriz ? pad.y : pad.x;
        const perpMin = isHoriz ? bbox.minY : bbox.minX;
        const perpMaxIdx = isHoriz ? ny - 1 : nx - 1;
        const perpBase = Math.max(0, Math.min(perpMaxIdx, Math.round((perpVal - perpMin) / step)));
        const perpRows = [perpBase];
        const exactPerp = (perpVal - perpMin) / step;
        const altPerp = exactPerp >= perpBase ? perpBase + 1 : perpBase - 1;
        if (altPerp >= 0 && altPerp <= perpMaxIdx) {
          const altWorld = perpMin + altPerp * step;
          if (Math.abs(altWorld - perpVal) <= step * 0.55) perpRows.push(altPerp);
        }
        const isLongAxis = isHoriz ? ext.ex >= ext.ey - 0.5 : ext.ey >= ext.ex - 0.5;
        const axisPenalty = isRectSmd && !isLongAxis ? step * 1.2 : 0;

        let bestForDir = null;
        for (const perpIdx of perpRows) {
          const perpWorld = perpMin + perpIdx * step;
          const perpOffset = Math.abs(perpWorld - perpVal);
          for (let s = 1; s <= maxSteps; s += 1) {
            const gx = isHoriz ? cx + ddx * s : perpIdx;
            const gy = isHoriz ? perpIdx : cy + ddy * s;
            if (gx < 0 || gx >= nx || gy < 0 || gy >= ny) break;
            const wx = toWx(gx);
            const wy = toWy(gy);
            const axisDist = isHoriz ? (wx - pad.x) * ddx : (wy - pad.y) * ddy;
            if (axisDist <= 0.5) continue;
            if (axisDist > halfAxis + step * 1.5 + minPadGap + 2) break;
            const padSdf = sdfPadForRouter(wx, wy, pad, conservativeOval);
            if (padSdf < minPadGap) continue;
            const idx = cellIdx(li, gx, gy);
            if (staticBlocked[idx]) break;
            if (extraBlocked && extraBlocked.has(idx)) continue;
            if (padCoreOwner[idx] !== 0 && padCoreOwner[idx] !== nid) continue;
            // Try preferred stub width first, then fall back to necked signal width for dense power escapes
            const tryWidths = rawStubW > effectiveNeckW ? [rawStubW, effectiveNeckW] : [rawStubW];
            for (const sw of tryWidths) {
              const gArr = sw <= widthSignal + 0.5 ? staticOwner : ownerGrid;
              const own = gArr[idx];
              if (own !== 0 && own !== nid) continue;
              if (!checkStubToCell(li, wx, wy, sw, d)) continue;
              const initCost = layerInitCost + axisPenalty + perpOffset * 0.25 + (sw < rawStubW ? 2 : 0);
              if (!bestForDir || initCost < bestForDir.initCost) {
                bestForDir = { idx, li, gx, gy, dir: d, enterDir: oppDir, initCost, stubWidth: sw, isFallback: false, pad };
              }
              break;
            }
            if (bestForDir && perpOffset <= step * 0.55) break;
          }
        }
        if (bestForDir) {
          candidates.push(bestForDir);
          foundOnLayer = true;
        }
      }

      if (!foundOnLayer) {
        // Fallback: closest free cell within search radius (never drops P0 routability on tight fine-pitch pads)
        const maxR = Math.max(3, Math.ceil((Math.max(ext.ex, ext.ey) + clearance) / step) + 2);
        let best = null;
        let bestScore = Infinity;
        for (let dy = -maxR; dy <= maxR; dy += 1) {
          const gy = cy + dy;
          if (gy < 0 || gy >= ny) continue;
          for (let dx = -maxR; dx <= maxR; dx += 1) {
            const gx = cx + dx;
            if (gx < 0 || gx >= nx) continue;
            const idx = cellIdx(li, gx, gy);
            if (staticBlocked[idx]) continue;
            if (extraBlocked && extraBlocked.has(idx)) continue;
            const own = staticOwner[idx];
            if (padCoreOwner[idx] !== nid && own !== 0 && own !== nid) continue;
            const wx = toWx(gx);
            const wy = toWy(gy);
            const padSdf = sdfPadForRouter(wx, wy, pad, conservativeOval);
            if (isRectSmd && padSdf < clearance) continue;
            const sc = Math.hypot(wx - pad.x, wy - pad.y) + (padSdf < 0 ? 50 : 0);
            if (sc < bestScore) {
              bestScore = sc;
              best = { idx, li, gx, gy, dir: -1, enterDir: -1, initCost: layerInitCost + 15, stubWidth: effectiveNeckW, isFallback: true, pad };
            }
          }
        }
        if (best) candidates.push(best);
        else candidates.push({ idx: cellIdx(li, cx, cy), li, gx: cx, gy: cy, dir: -1, enterDir: -1, initCost: layerInitCost + 30, stubWidth: effectiveNeckW, isFallback: true, pad });
      }
    }
    return candidates;
  };

  // PathFinder congestion state (track occupancy separated from via-to-via occupancy)
  const historyCost = new Float32Array(totalCells);
  const netCellCounts = new Map(); // cellIdx -> Map(nid -> count)
  const totalOcc = new Int16Array(totalCells);
  const viaOcc = new Map(); // planeIdx -> Map(nid -> count)
  const viaTotalOcc = new Int16Array(planeSize);

  const signalKernel = buildDiskKernel(widthSignal + clearance + step * 0.15, step);
  const powerKernel = buildDiskKernel(widthPower + clearance + step * 0.15, step);
  const viaToTrackKernel = buildDiskKernel(viaR + halfWBase + clearance + step * 0.15, step);
  const viaToViaKernel = buildDiskKernel(viaOd + clearance + step * 0.15, step);
  // 放置过孔时必须同步检查与已有走线中心线的额外半径（viaToTrack - signal），
  // 否则合法的信号走线会被随后放置的过孔反向盖住并触发假冲突。
  const viaPlaceCheckKernel = buildDiskKernel(Math.max(viaR - halfWBase + step * 0.25, step + 0.5), step);
  const viaToPowerKernel = staticOwnerPower ? buildDiskKernel(viaR + halfWPower + clearance + step * 0.15, step) : [];
  const extraPowerCheckKernel = staticOwnerPower ? buildDiskKernel(Math.max(0, (widthPower - widthSignal) / 2) + clearance, step) : [];
  const viaPowerOcc = staticOwnerPower ? new Map() : null; // cellIdx -> Map(nid -> count) for wide power tracks avoiding vias
  const viaPowerTotalOcc = staticOwnerPower ? new Int16Array(totalCells) : null;

  const stampTrackCell = (idx, nid, delta) => {
    totalOcc[idx] += delta;
    if (delta > 0) {
      let m = netCellCounts.get(idx);
      if (!m) {
        m = new Map();
        netCellCounts.set(idx, m);
      }
      m.set(nid, (m.get(nid) || 0) + delta);
    } else {
      const m = netCellCounts.get(idx);
      if (m) {
        const nv = (m.get(nid) || 0) + delta;
        if (nv <= 0) m.delete(nid);
        else m.set(nid, nv);
        if (m.size === 0) netCellCounts.delete(idx);
      }
    }
  };
  const stampViaCell = (pIdx, nid, delta) => {
    viaTotalOcc[pIdx] += delta;
    if (delta > 0) {
      let m = viaOcc.get(pIdx);
      if (!m) {
        m = new Map();
        viaOcc.set(pIdx, m);
      }
      m.set(nid, (m.get(nid) || 0) + delta);
    } else {
      const m = viaOcc.get(pIdx);
      if (m) {
        const nv = (m.get(nid) || 0) + delta;
        if (nv <= 0) m.delete(nid);
        else m.set(nid, nv);
        if (m.size === 0) viaOcc.delete(pIdx);
      }
    }
  };

  const otherNetCountAt = (idx, nid) => {
    if (totalOcc[idx] <= 0) return 0;
    const m = netCellCounts.get(idx);
    if (!m) return 0;
    return totalOcc[idx] - (m.get(nid) || 0);
  };
  const otherNetViaCountAt = (pIdx, nid) => {
    if (viaTotalOcc[pIdx] <= 0) return 0;
    const m = viaOcc.get(pIdx);
    if (!m) return 0;
    return viaTotalOcc[pIdx] - (m.get(nid) || 0);
  };

  const stampViaPowerCell = (idx, nid, delta) => {
    if (!viaPowerTotalOcc) return;
    viaPowerTotalOcc[idx] += delta;
    if (delta > 0) {
      let m = viaPowerOcc.get(idx);
      if (!m) {
        m = new Map();
        viaPowerOcc.set(idx, m);
      }
      m.set(nid, (m.get(nid) || 0) + delta);
    } else {
      const m = viaPowerOcc.get(idx);
      if (m) {
        const nv = (m.get(nid) || 0) + delta;
        if (nv <= 0) m.delete(nid);
        else m.set(nid, nv);
        if (m.size === 0) viaPowerOcc.delete(idx);
      }
    }
  };
  const otherNetViaPowerCountAt = (idx, nid) => {
    if (!viaPowerTotalOcc || viaPowerTotalOcc[idx] <= 0) return 0;
    const m = viaPowerOcc.get(idx);
    if (!m) return 0;
    return viaPowerTotalOcc[idx] - (m.get(nid) || 0);
  };
  const applyRouteStamp = (route, nid, delta) => {
    if (!route || !route.stamped) return;
    for (const idx of route.stamped.trackCells) stampTrackCell(idx, nid, delta);
    for (const pIdx of route.stamped.viaPlaneCells) stampViaCell(pIdx, nid, delta);
    if (viaPowerTotalOcc && route.stamped.viaPowerCells) {
      for (const idx of route.stamped.viaPowerCells) stampViaPowerCell(idx, nid, delta);
    }
  };

  const buildStampedSet = (pathCells, width) => {
    const kern = width >= widthPower && widthPower > widthSignal ? powerKernel : signalKernel;
    const trackCells = new Set();
    const viaPlaneCells = new Set();
    const viaPowerCells = viaPowerTotalOcc ? new Set() : null;
    const viaCenters = new Set();
    for (let i = 0; i < pathCells.length; i += 1) {
      const c = pathCells[i];
      const li = Math.floor(c / planeSize);
      const rem = c - li * planeSize;
      const gy = Math.floor(rem / nx);
      const gx = rem - gy * nx;
      const isVia = i > 0 && Math.floor(pathCells[i - 1] / planeSize) !== li;
      if (isVia) {
        viaCenters.add(gy * nx + gx);
        for (let l = 0; l < numLayers; l += 1) {
          for (const [dx, dy] of viaToTrackKernel) {
            const x = gx + dx;
            const y = gy + dy;
            if (x >= 0 && x < nx && y >= 0 && y < ny) trackCells.add(cellIdx(l, x, y));
          }
          if (viaPowerCells) {
            for (const [dx, dy] of viaToPowerKernel) {
              const x = gx + dx;
              const y = gy + dy;
              if (x >= 0 && x < nx && y >= 0 && y < ny) viaPowerCells.add(cellIdx(l, x, y));
            }
          }
        }
        for (const [dx, dy] of viaToViaKernel) {
          const x = gx + dx;
          const y = gy + dy;
          if (x >= 0 && x < nx && y >= 0 && y < ny) viaPlaneCells.add(y * nx + x);
        }
      } else {
        for (const [dx, dy] of kern) {
          const x = gx + dx;
          const y = gy + dy;
          if (x >= 0 && x < nx && y >= 0 && y < ny) trackCells.add(cellIdx(li, x, y));
        }
        // 对角步进必须占据两个正交角格，彻底禁止 8 邻域栅格出现 X 型异网交叉。
        if (i > 0) {
          const prev = pathCells[i - 1];
          const pLi = Math.floor(prev / planeSize);
          if (pLi === li) {
            const pRem = prev - pLi * planeSize;
            const pGy = Math.floor(pRem / nx);
            const pGx = pRem - pGy * nx;
            if (pGx !== gx && pGy !== gy) {
              trackCells.add(cellIdx(li, gx, pGy));
              trackCells.add(cellIdx(li, pGx, gy));
            }
          }
        }
      }
    }
    return { trackCells, viaPlaneCells, viaPowerCells, viaCenters };
  };

  // Reusable A* buffers
  const gScore = new Float32Array(totalCells);
  const botRun = new Float32Array(totalCells);
  const viaUsed = new Uint8Array(totalCells);
  const parent = new Int32Array(totalCells);
  const parentDir = new Int8Array(totalCells);
  const stamp = new Int32Array(totalCells);
  const closed = new Int32Array(totalCells);
  let stampTick = 1;

  const netForbidden = new Map(); // net -> Set<cellIdx>
  const netSkeleton = new Map(); // nid -> Set<cellIdx>

  const routeTask = (task, presentPenalty, allowCongestion, useAesthetics = true, options = {}) => {
    const nid = getNetId(task.net);
    const extraBlocked = options.extraBlocked || netForbidden.get(task.net) || null;
    const allowAcute = Boolean(options.allowAcute);
    const skelSet = options.skeleton || null;
    const useSteinerSwap = Boolean(skelSet && skelSet.size > 0);
    const startPad = useSteinerSwap ? task.to : task.from;
    const goalPad = useSteinerSwap ? task.from : task.to;
    const isWidePower = task.isPower && task.width > widthSignal && Boolean(staticOwnerPower);
    const ownerGrid = isWidePower ? staticOwnerPower : staticOwner;
    const effectiveViaCost = task.isDiffPair ? viaCost * 2 : (options.viaCostOverride ?? viaCost);

    const startCandidates = padEntryCells(startPad, nid, { ownerGrid, trackWidth: task.width, isPower: task.isPower, extraBlocked });
    const goalPadCandidates = padEntryCells(goalPad, nid, { ownerGrid, trackWidth: task.width, isPower: task.isPower, extraBlocked });

    const startMap = new Map();
    for (const s of startCandidates) {
      const prev = startMap.get(s.idx);
      if (!prev || s.initCost < prev.initCost) startMap.set(s.idx, s);
    }
    const goalInfo = new Map();
    const addGoal = (g) => {
      let arr = goalInfo.get(g.idx);
      if (!arr) {
        arr = [];
        goalInfo.set(g.idx, arr);
      }
      arr.push(g);
    };
    for (const g of goalPadCandidates) addGoal(g);
    const skelAnchors = [];
    if (useSteinerSwap) {
      const skelArr = [];
      for (const sIdx of skelSet) {
        if (startMap.has(sIdx)) continue;
        if (staticBlocked[sIdx] || (extraBlocked && extraBlocked.has(sIdx))) continue;
        const own = ownerGrid[sIdx];
        if (own !== 0 && own !== nid) continue;
        addGoal({ idx: sIdx, dir: -1, enterDir: -1, initCost: 0, stubWidth: task.width, isSkeletonTap: true, pad: null });
        skelArr.push(sIdx);
      }
      if (skelArr.length > 0) {
        const stride = Math.max(1, Math.floor(skelArr.length / 4));
        for (let i = 0; i < skelArr.length && skelAnchors.length < 4; i += stride) {
          const idx = skelArr[i];
          const rem = idx % planeSize;
          const gy = Math.floor(rem / nx);
          const gx = rem - gy * nx;
          skelAnchors.push([gx, gy]);
        }
      }
    }

    const startPadId = (padIndexByRef.get(startPad) ?? -1) + 1;
    const goalPadId = (padIndexByRef.get(goalPad) ?? -1) + 1;
    const isEndpointPadCore = (idx) => {
      const coreId = padCorePad[idx];
      return coreId > 0 && (coreId === startPadId || coreId === goalPadId);
    };
    const startNeck = isWidePower && getPadStubWidth(startPad, task.width, true, false) < task.width;
    const goalNeck = isWidePower && getPadStubWidth(goalPad, task.width, true, false) < task.width;
    const neckR = Math.max(25, step * 2);
    const isInNeckZone = (wx, wy) =>
      (startNeck && Math.hypot(wx - startPad.x, wy - startPad.y) <= neckR) ||
      (goalNeck && Math.hypot(wx - goalPad.x, wy - goalPad.y) <= neckR);

    const goalGx = toGx(goalPad.x);
    const goalGy = toGy(goalPad.y);
    const anchors = [[goalGx, goalGy], ...skelAnchors];
    const calcH = (sx, sy) => {
      let best = Infinity;
      for (const [ax, ay] of anchors) {
        const hdx = Math.abs(sx - ax);
        const hdy = Math.abs(sy - ay);
        const h = (Math.max(hdx, hdy) + (Math.SQRT2 - 1) * Math.min(hdx, hdy)) * step;
        if (h < best) best = h;
      }
      return best;
    };

    stampTick += 1;
    const tick = stampTick;
    const heap = new MinHeap();
    const goalChoice = new Map();

    for (const s of startMap.values()) {
      if (!allowCongestion && otherNetCountAt(s.idx, nid) > 0 && !(padCoreOwner[s.idx] === nid && isEndpointPadCore(s.idx))) {
        continue;
      }
      stamp[s.idx] = tick;
      gScore[s.idx] = s.initCost;
      botRun[s.idx] = signalLayerIds[s.li] === 2 ? step : 0;
      viaUsed[s.idx] = 0;
      parent[s.idx] = -1;
      parentDir[s.idx] = s.dir;
      heap.push(s.idx, s.initCost + calcH(s.gx, s.gy) * 1.05);
    }

    const botScale = options.disableBottomProtect ? 0 : (protectBottom ? (useAesthetics ? (beautify ? 1.0 : 0.45) : 0.25) : 0);
    let expanded = 0;
    let found = -1;

    while (heap.size > 0 && expanded < maxStates) {
      const cur = heap.pop();
      if (closed[cur] === tick) continue;
      closed[cur] = tick;
      if (goalInfo.has(cur)) {
        found = cur;
        break;
      }
      expanded += 1;
      const li = Math.floor(cur / planeSize);
      const rem = cur - li * planeSize;
      const gy = Math.floor(rem / nx);
      const gx = rem - gy * nx;
      const curG = gScore[cur];
      const curBot = botRun[cur];
      const pDir = parentDir[cur];
      const pNode = parent[cur];
      const ppDir = pNode !== -1 ? parentDir[pNode] : -1;
      const ppNode = pNode !== -1 ? parent[pNode] : -1;
      const pppDir = ppNode !== -1 ? parentDir[ppNode] : -1;
      const onBottom = signalLayerIds[li] === 2;

      // 8 planar neighbors
      for (let di = 0; di < 8; di += 1) {
        const [dx, dy, moveCost] = DIRS[di];
        const ngx = gx + dx;
        const ngy = gy + dy;
        if (ngx < 0 || ngx >= nx || ngy < 0 || ngy >= ny) continue;
        const nIdx = cellIdx(li, ngx, ngy);
        const isGoal = goalInfo.has(nIdx);
        const isStart = startMap.has(nIdx);
        if (isStart) continue;

        const ownCoreEndpoint = padCoreOwner[nIdx] === nid && isEndpointPadCore(nIdx);
        if (!isGoal) {
          if (staticBlocked[nIdx]) continue;
          if (extraBlocked && extraBlocked.has(nIdx)) continue;
          if (padCoreOwner[nIdx] !== 0 && !ownCoreEndpoint) continue;
          const useOwner = isWidePower && isInNeckZone(toWx(ngx), toWy(ngy)) ? staticOwner : ownerGrid;
          const own = useOwner[nIdx];
          if (own !== 0 && own !== nid) continue;
          // Prevent clipping corners diagonally between two hard-blocked cardinal neighbors
          if (di >= 4) {
            const c1 = cellIdx(li, gx + dx, gy);
            const c2 = cellIdx(li, gx, gy + dy);
            const b1 = staticBlocked[c1] || (useOwner[c1] !== 0 && useOwner[c1] !== nid);
            const b2 = staticBlocked[c2] || (useOwner[c2] !== 0 && useOwner[c2] !== nid);
            if (b1 && b2) continue;
          }
        }

        // Dynamic occupancy (never bypass on non-pad-core goal cells!)
        let other = ownCoreEndpoint ? 0 : otherNetCountAt(nIdx, nid);
        if (di >= 4 && other === 0 && !ownCoreEndpoint) {
          // 防止斜向步进穿过另一条异网斜线的 X 交叉点
          const c1 = cellIdx(li, gx + dx, gy);
          const c2 = cellIdx(li, gx, gy + dy);
          if (otherNetCountAt(c1, nid) > 0 && otherNetCountAt(c2, nid) > 0) {
            other = Math.max(otherNetCountAt(c1, nid), otherNetCountAt(c2, nid));
          }
        }
        if (isWidePower && other === 0 && !ownCoreEndpoint && !isGoal && !isInNeckZone(toWx(ngx), toWy(ngy))) {
          const vp = otherNetViaPowerCountAt(nIdx, nid);
          if (vp > other) other = vp;
          if (other === 0 && extraPowerCheckKernel.length > 0) {
            for (const [kdx, kdy] of extraPowerCheckKernel) {
              const kx = ngx + kdx;
              const ky = ngy + kdy;
              if (kx < 0 || kx >= nx || ky < 0 || ky >= ny) continue;
              const oc = otherNetCountAt(cellIdx(li, kx, ky), nid);
              if (oc > other) other = oc;
            }
          }
        }
        if (!allowCongestion && other > 0) continue;

        // Angle-safe turn check (forbid acute turns < 85° and hairpins!)
        const isBend = pDir >= 0 && pDir < 8 && pDir !== di;
        let bendCost = 0;
        if (isBend) {
          const pVec = DIRS[pDir];
          const nVec = DIRS[di];
          const dot = (pVec[0] * nVec[0] + pVec[1] * nVec[1]) / (Math.hypot(pVec[0], pVec[1]) * Math.hypot(nVec[0], nVec[1]));
          if (!allowAcute && dot < -0.01) continue;
          if (dot < -0.01) bendCost = beautify ? 60 : 35;
          else if (Math.abs(dot) <= 0.01) bendCost = useAesthetics ? (beautify ? 22 : 10) : 6;
          else bendCost = useAesthetics ? (beautify ? 4.5 : 3.5) : 1.5;
        }

        // Goal arrival alignment check (no acute turn into goal pad stub!)
        let matchedGoal = null;
        let goalExtra = 0;
        if (isGoal) {
          const entries = goalInfo.get(nIdx);
          let bestGoalTotal = Infinity;
          const nVec = DIRS[di];
          const nLen = Math.hypot(nVec[0], nVec[1]);
          for (const ge of entries) {
            let alignCost = ge.initCost;
            if (ge.enterDir >= 0 && ge.enterDir < 4) {
              const eVec = DIRS[ge.enterDir];
              const gDot = (nVec[0] * eVec[0] + nVec[1] * eVec[1]) / (nLen * Math.hypot(eVec[0], eVec[1]));
              if (!allowAcute && gDot < -0.01) continue;
              if (gDot < -0.01) alignCost += 60;
              else if (Math.abs(gDot) <= 0.01) alignCost += useAesthetics ? (beautify ? 20 : 8) : 5;
              else if (gDot < 0.99) alignCost += useAesthetics ? (beautify ? 4 : 2.5) : 1;
            }
            if (alignCost < bestGoalTotal) {
              bestGoalTotal = alignCost;
              matchedGoal = ge;
            }
          }
          if (!matchedGoal) continue;
          goalExtra = bestGoalTotal;
        }

        let jogPenalty = 0;
        if (isBend) {
          if (ppDir === di) jogPenalty = useAesthetics ? (beautify ? 24 : 10) : 3;
          else if (pppDir === di) jogPenalty = useAesthetics ? (beautify ? 10 : 4) : 1;
        }

        let layerBias = 0;
        if (useAesthetics && effectivePreferHv && di < 4) {
          const isHoriz = dx !== 0;
          const prefersHoriz = li % 2 === 0;
          if (isHoriz !== prefersHoriz) layerBias = step * 0.05;
        }

        const nextBot = onBottom ? curBot + moveCost : 0;
        let botPenalty = 0;
        if (onBottom && botScale > 0) {
          if (nextBot <= 250) botPenalty = moveCost * 0.30 * botScale;
          else if (nextBot <= 380) botPenalty = moveCost * 1.25 * botScale;
          else botPenalty = moveCost * 4.0 * botScale;
        }

        // Soft 3W crosstalk preference for high-speed & differential-pair signals (Eric Bogatin)
        let crosstalkCost = 0;
        if (beautify && useAesthetics && (task.isDiffPair || isHighSpeedSignalNet(task.net)) && other === 0 && !isGoal && !ownCoreEndpoint) {
          for (let ci = 0; ci < 4; ci += 1) {
            const [cdx, cdy] = CARDINAL_DIRS[ci];
            const cx = ngx + cdx;
            const cy = ngy + cdy;
            if (cx >= 0 && cx < nx && cy >= 0 && cy < ny && otherNetCountAt(cellIdx(li, cx, cy), nid) > 0) {
              crosstalkCost = step * 0.35;
              break;
            }
          }
        }

        const congCost = other > 0 ? (1 + historyCost[nIdx]) * (1 + presentPenalty * other) * step * 1.4 : 0;
        const candG = curG + moveCost + bendCost + jogPenalty + layerBias + botPenalty + crosstalkCost + congCost + goalExtra;
        if (stamp[nIdx] !== tick || candG < gScore[nIdx]) {
          stamp[nIdx] = tick;
          gScore[nIdx] = candG;
          botRun[nIdx] = nextBot;
          viaUsed[nIdx] = viaUsed[cur];
          parent[nIdx] = cur;
          parentDir[nIdx] = di;
          if (matchedGoal) goalChoice.set(nIdx, matchedGoal);
          heap.push(nIdx, candG + calcH(ngx, ngy) * 1.05);
        }
      }

      // Via transitions to other signal layers (separate via-to-via occupancy!)
      if (numLayers > 1 && !viaBlocked[gy * nx + gx] && !startMap.has(cur) && !goalInfo.has(cur)) {
        const pIdx = gy * nx + gx;
        const vOther = otherNetViaCountAt(pIdx, nid);
        if (!allowCongestion && vOther > 0) continue;
        // Progressive via budget penalty: discourage 3rd+ vias on ordinary/high-speed signal nets
        const stepViaCost = (beautify && !task.isPower && viaUsed[cur] >= 2) ? effectiveViaCost * 2.4 : effectiveViaCost;
        for (let nli = 0; nli < numLayers; nli += 1) {
          if (nli === li) continue;
          const nIdx = cellIdx(nli, gx, gy);
          if (staticBlocked[nIdx]) continue;
          if (extraBlocked && extraBlocked.has(nIdx)) continue;
          const own = ownerGrid[nIdx];
          if (own !== 0 && own !== nid) continue;
          let tOther = otherNetCountAt(nIdx, nid);
          if (tOther === 0 && viaPlaceCheckKernel.length > 0) {
            for (const [kdx, kdy] of viaPlaceCheckKernel) {
              const kx = gx + kdx;
              const ky = gy + kdy;
              if (kx < 0 || kx >= nx || ky < 0 || ky >= ny) continue;
              const oc = otherNetCountAt(cellIdx(nli, kx, ky), nid);
              if (oc > tOther) tOther = oc;
            }
          }
          if (!allowCongestion && tOther > 0) continue;
          const other = Math.max(vOther, tOther);
          const congCost = other > 0 ? (1 + historyCost[nIdx]) * (1 + presentPenalty * other) * stepViaCost : 0;
          const candG = curG + stepViaCost + congCost;
          if (stamp[nIdx] !== tick || candG < gScore[nIdx]) {
            stamp[nIdx] = tick;
            gScore[nIdx] = candG;
            botRun[nIdx] = signalLayerIds[nli] === 2 ? step : 0;
            viaUsed[nIdx] = Math.min(255, viaUsed[cur] + 1);
            parent[nIdx] = cur;
            parentDir[nIdx] = 8;
            heap.push(nIdx, candG + calcH(gx, gy) * 1.05);
          }
        }
      }
    }

    if (found === -1) return null;
    const cells = [];
    let c = found;
    while (c !== -1) {
      cells.push(c);
      c = parent[c];
    }
    cells.reverse();
    const startInfo = startMap.get(cells[0]) || { dir: -1, stubWidth: widthSignal, pad: startPad, isFallback: true };
    const endInfo = goalChoice.get(cells[cells.length - 1]) || { dir: -1, enterDir: -1, stubWidth: widthSignal, pad: goalPad, isSkeletonTap: false, isFallback: true };
    return {
      cells,
      stamped: buildStampedSet(cells, task.width),
      expanded,
      startInfo,
      endInfo,
      swapped: useSteinerSwap,
      startPad,
      goalPad: endInfo.isSkeletonTap ? null : goalPad,
    };
  };

  // Whole-net routing / rip-up helpers (guarantees zero dangling bridges on multi-pad Steiner nets)
  const netPlanByName = new Map(netPlans.map((np) => [np.net, np]));
  const taskRoutes = new Map();

  const ripupNet = (netName) => {
    const np = netPlanByName.get(netName);
    if (!np) return null;
    const nid = getNetId(netName);
    const snapshot = [];
    for (const task of np.tasks) {
      const prev = taskRoutes.get(task.taskId);
      if (prev) {
        snapshot.push([task.taskId, prev]);
        applyRouteStamp(prev, nid, -1);
        taskRoutes.delete(task.taskId);
      }
    }
    const prevSkel = netSkeleton.get(nid) || null;
    netSkeleton.delete(nid);
    return { snapshot, prevSkel };
  };

  const restoreNet = (netName, snap) => {
    if (!snap) return;
    const nid = getNetId(netName);
    for (const [taskId, route] of snap.snapshot) {
      taskRoutes.set(taskId, route);
      applyRouteStamp(route, nid, 1);
    }
    if (snap.prevSkel) netSkeleton.set(nid, snap.prevSkel);
  };

  const isNetFullyRouted = (np) => np.tasks.every((t) => taskRoutes.has(t.taskId));

  const netHasConflict = (np) => {
    const nid = getNetId(np.net);
    for (const task of np.tasks) {
      const r = taskRoutes.get(task.taskId);
      if (!r) continue;
      // 必须检查中心线是否落入异网阻塞半径，不能直接比较两个膨胀集合是否相交，
      // 否则合法相邻走线（间距 12..23 mil）会被误判为冲突并被反复拆除。
      for (const idx of r.cells) {
        if (otherNetCountAt(idx, nid) > 0) return true;
        if (np.isPower && np.width > widthSignal && otherNetViaPowerCountAt(idx, nid) > 0) return true;
      }
      for (const pIdx of r.stamped.viaCenters) {
        if (otherNetViaCountAt(pIdx, nid) > 0) return true;
      }
    }
    return false;
  };

  const routeWholeNet = (np, presentPenalty, allowCong, useAesth, options = {}) => {
    const nid = getNetId(np.net);
    const skel = new Set();
    const routed = [];
    for (let ti = 0; ti < np.tasks.length; ti += 1) {
      const task = np.tasks[ti];
      const res = routeTask(task, presentPenalty, allowCong, useAesth, {
        ...options,
        skeleton: ti > 0 ? skel : null,
      });
      if (!res) {
        for (const [tid, r] of routed) {
          applyRouteStamp(r, nid, -1);
          taskRoutes.delete(tid);
        }
        netSkeleton.delete(nid);
        return false;
      }
      taskRoutes.set(task.taskId, res);
      applyRouteStamp(res, nid, 1);
      routed.push([task.taskId, res]);
      // 跳过首尾贴近焊盘的栅格点，避免多桥分支接入因焊盘偏离栅格而产生断口。
      for (let ci = 1; ci < res.cells.length - 1; ci += 1) skel.add(res.cells[ci]);
    }
    netSkeleton.set(nid, skel);
    return true;
  };

  const probeBlockers = (np) => {
    const nid = getNetId(np.net);
    const skel = new Set();
    const blockerCounts = new Map();
    const overlapCells = [];
    for (let ti = 0; ti < np.tasks.length; ti += 1) {
      const res = routeTask(np.tasks[ti], 0.5, true, false, { skeleton: ti > 0 ? skel : null });
      if (!res) continue;
      for (const idx of res.cells) {
        const m = netCellCounts.get(idx);
        if (!m) continue;
        let hit = false;
        for (const [onid, cnt] of m.entries()) {
          if (onid !== nid && cnt > 0) {
            blockerCounts.set(onid, (blockerCounts.get(onid) || 0) + 1);
            hit = true;
          }
        }
        if (hit) overlapCells.push(idx);
      }
      for (const pIdx of res.stamped.viaCenters) {
        const m = viaOcc.get(pIdx);
        if (!m) continue;
        for (const [onid, cnt] of m.entries()) {
          if (onid !== nid && cnt > 0) {
            blockerCounts.set(onid, (blockerCounts.get(onid) || 0) + 1);
          }
        }
      }
      for (const cell of res.cells) skel.add(cell);
    }
    const nameByNid = new Map();
    for (const [nm, id] of netIdMap.entries()) nameByNid.set(id, nm);
    const blockers = [...blockerCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([onid]) => nameByNid.get(onid))
      .filter((nm) => nm && netPlanByName.has(nm));
    return { blockers, overlapCells };
  };

  // True PathFinder negotiation passes
  let passesUsed = 0;
  let ripupNext = new Set();
  for (let pass = 1; pass <= maxPasses; pass += 1) {
    passesUsed = pass;
    const allowCong = pass < maxPasses;
    const presentPenalty = 0.4 + (pass - 1) * 0.65;
    const useAesth = pass <= Math.max(1, maxPasses - 2);
    const nextRipup = new Set();

    // Order failed/ripped-up nets before the nets that blocked them on the next pass
    const passOrder = pass === 1
      ? netPlans
      : [
          ...netPlans.filter((np) => !isNetFullyRouted(np)),
          ...netPlans.filter((np) => isNetFullyRouted(np) && !ripupNext.has(np.net)),
          ...netPlans.filter((np) => isNetFullyRouted(np) && ripupNext.has(np.net)),
        ];

    for (const np of passOrder) {
      const fullyRouted = isNetFullyRouted(np);
      if (pass > 1 && fullyRouted) {
        if (!ripupNext.has(np.net) && !netHasConflict(np)) continue;
        ripupNet(np.net);
      } else if (fullyRouted) {
        continue;
      }
      let ok = routeWholeNet(np, presentPenalty, allowCong, useAesth);
      if (!ok && useAesth) {
        ok = routeWholeNet(np, presentPenalty, allowCong, false);
      }
      if (!ok && allowCong) {
        // Probe blocking routed nets so PathFinder history pushes them aside next pass
        const { blockers, overlapCells } = probeBlockers(np);
        for (const idx of overlapCells) historyCost[idx] += 3.0;
        for (const bn of blockers.slice(0, 3)) nextRipup.add(bn);
      }
    }

    let conflictsInPass = 0;
    const conflictCells = new Set();
    for (const np of netPlans) {
      const nid = getNetId(np.net);
      for (const task of np.tasks) {
        const r = taskRoutes.get(task.taskId);
        if (!r) continue;
        for (const idx of r.cells) {
          if (otherNetCountAt(idx, nid) > 0) conflictCells.add(idx);
        }
        for (const pIdx of r.stamped.viaCenters) {
          if (otherNetViaCountAt(pIdx, nid) > 0) conflictsInPass += 1;
        }
      }
    }
    conflictsInPass += conflictCells.size;
    for (const idx of conflictCells) historyCost[idx] += 2.0;
    ripupNext = nextRipup;
    const allDone = netPlans.every((np) => isNetFullyRouted(np));
    if (conflictsInPass === 0 && allDone) break;
  }

  // Final strict safety sweep: drop the most-conflicting whole net until zero true centerline overlaps remain
  while (true) {
    const counts = new Map();
    for (const np of netPlans) {
      const nid = getNetId(np.net);
      let hits = 0;
      for (const task of np.tasks) {
        const r = taskRoutes.get(task.taskId);
        if (!r) continue;
        for (const idx of r.cells) {
          if (otherNetCountAt(idx, nid) > 0) hits += 1;
        }
        for (const pIdx of r.stamped.viaCenters) {
          if (otherNetViaCountAt(pIdx, nid) > 0) hits += 1;
        }
      }
      if (hits > 0) counts.set(nid, hits);
    }
    if (counts.size === 0) break;
    const worstNid = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const worstNet = netPlans.find((np) => getNetId(np.net) === worstNid);
    if (!worstNet) break;
    ripupNet(worstNet.net);
  }

  // Transactional Blocker Rip-Up Rescue (RRR) for remaining unrouted nets
  const rescueStart = Date.now();
  let rescueAttempts = 0;
  for (const np of netPlans) {
    if (isNetFullyRouted(np)) continue;
    if (rescueAttempts >= 30 || Date.now() - rescueStart > 12000) break;
    rescueAttempts += 1;
    if (routeWholeNet(np, 0, false, false)) continue;
    // 先用放宽底层保护与更低过孔代价重试（保证密集总线可穿层绕开，消除连带拒绝）
    if (routeWholeNet(np, 0, false, false, { viaCostOverride: Math.max(30, viaCost * 0.45), disableBottomProtect: true })) continue;
    const { blockers } = probeBlockers(np);
    const chosen = blockers.slice(0, 4).filter((bn) => netPlanByName.has(bn) && isNetFullyRouted(netPlanByName.get(bn)));
    if (chosen.length === 0) continue;
    const snaps = new Map();
    for (const bn of chosen) snaps.set(bn, ripupNet(bn));
    let rescued = routeWholeNet(np, 0, false, false, { viaCostOverride: Math.max(25, viaCost * 0.45), disableBottomProtect: true });
    if (rescued) {
      for (const bn of chosen) {
        if (!routeWholeNet(netPlanByName.get(bn), 0, false, false, { viaCostOverride: Math.max(25, viaCost * 0.5), disableBottomProtect: true })) {
          rescued = false;
          break;
        }
      }
    }
    if (!rescued) {
      ripupNet(np.net);
      for (const bn of chosen) ripupNet(bn);
      for (const bn of chosen) restoreNet(bn, snaps.get(bn));
    }
  }

  // Post-route Via Minimization Sweep (Freerouting / Rick Hartley): re-try non-power nets with > 2 vias
  const countNetVias = (np) => {
    const centers = new Set();
    for (const t of np.tasks) {
      const r = taskRoutes.get(t.taskId);
      if (r?.stamped?.viaCenters) {
        for (const c of r.stamped.viaCenters) centers.add(c);
      }
    }
    return centers.size;
  };
  if (beautify && numLayers > 1) {
    for (const np of netPlans) {
      if (np.isPower || !isNetFullyRouted(np) || netHasConflict(np)) continue;
      const oldVias = countNetVias(np);
      if (oldVias <= 2) continue;
      const snap = ripupNet(np.net);
      const ok = routeWholeNet(np, 0, false, true, { viaCostOverride: viaCost * 2.5 });
      const newVias = ok ? countNetVias(np) : Infinity;
      if (!ok || netHasConflict(np) || newVias >= oldVias) {
        ripupNet(np.net);
        restoreNet(np.net, snap);
      }
    }
  }

  const conflictedNets = new Set();
  for (const np of netPlans) {
    if (netHasConflict(np)) conflictedNets.add(getNetId(np.net));
  }

  // Polyline-based geometry post-processing (clean pad stubs, neck-down / passive balance,
  // collision-verified octilinear smoothing, staircase collapse, exact 45° corner chamfering)
  const decodeCell = (idx) => {
    const li = Math.floor(idx / planeSize);
    const rem = idx - li * planeSize;
    const gy = Math.floor(rem / nx);
    const gx = rem - gy * nx;
    return { li, gx, gy, x: toWx(gx), y: toWy(gy) };
  };

  const buildCleanPadStub = (li, pad, gridPt, nextGridPt, stubWidth, dir, ownPads) => {
    const layerId = signalLayerIds[li];
    const ext = getPadExtents(pad);
    const px = pad.x;
    const py = pad.y;
    const dx = gridPt.x - px;
    const dy = gridPt.y - py;
    if (Math.hypot(dx, dy) <= 0.1) return { pts: [{ x: px, y: py }], consumeNext: false };

    let useDir = dir;
    if (useDir < 0 || useDir > 3) {
      const horiz = (pad.angle === 90 || pad.angle === 270) ? pad.height >= pad.width : pad.width >= pad.height;
      if (isRectSmdPad(pad)) useDir = horiz ? (dx >= 0 ? 0 : 1) : (dy >= 0 ? 2 : 3);
      else useDir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 0 : 1) : (dy >= 0 ? 2 : 3);
    }
    const rectSmd = isRectSmdPad(pad);
    const isHoriz = useDir <= 1;
    const axisSign = isHoriz ? (useDir === 0 ? 1 : -1) : (useDir === 2 ? 1 : -1);
    const perpSign = isHoriz ? Math.sign(dy) : Math.sign(dx);
    const deltaAxis = isHoriz ? dx * axisSign : dy * axisSign;
    const deltaPerp = isHoriz ? Math.abs(dy) : Math.abs(dx);
    const halfAxis = isHoriz ? ext.ex : ext.ey;

    const polyClear = (pts) => {
      for (let i = 1; i < pts.length; i += 1) {
        if (!isSegmentClearAll(layerId, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, stubWidth, pad.net, clearance, { ownPads })) {
          return false;
        }
      }
      return true;
    };

    if (deltaPerp <= 0.1) {
      return { pts: [{ x: px, y: py }, { x: gridPt.x, y: gridPt.y }], consumeNext: false };
    }
    const isPerpNext = Boolean(
      nextGridPt && (isHoriz
        ? Math.abs(nextGridPt.x - gridPt.x) < 0.1 && Math.abs(nextGridPt.y - gridPt.y) > 0.5
        : Math.abs(nextGridPt.y - gridPt.y) < 0.1 && Math.abs(nextGridPt.x - gridPt.x) > 0.5)
    );
    const nextPerpDir = isPerpNext
      ? (isHoriz ? Math.sign(nextGridPt.y - gridPt.y) : Math.sign(nextGridPt.x - gridPt.x))
      : 0;
    // Case A1: nextGridPt turns strictly perpendicular at gridPt (prevents 45° acute hooks when opposite perpSign and avoids tiny bevels)
    if (isPerpNext && (nextPerpDir * perpSign < 0 || deltaPerp < 8.5)) {
      const mid = isHoriz ? { x: round3(gridPt.x), y: round3(py) } : { x: round3(px), y: round3(gridPt.y) };
      const remPerp = isHoriz ? (nextGridPt.y - mid.y) : (nextGridPt.x - mid.x);
      if (
        deltaAxis > (rectSmd ? halfAxis + 1.0 : 1.0) &&
        Math.hypot(nextGridPt.x - mid.x, nextGridPt.y - mid.y) >= 1.0 &&
        remPerp * nextPerpDir > 0.5
      ) {
        const cand = [{ x: px, y: py }, mid, { x: nextGridPt.x, y: nextGridPt.y }];
        if (polyClear(cand)) return { pts: cand, consumeNext: true };
      }
    }
    // Case A2: nextGridPt leaves gridPt at 45° forward in opposite perpendicular sign (prevents diagonal-to-diagonal acute hooks)
    if (nextGridPt) {
      const ndx = nextGridPt.x - gridPt.x;
      const ndy = nextGridPt.y - gridPt.y;
      const isDiag45Fwd = Math.abs(Math.abs(ndx) - Math.abs(ndy)) < 0.2 && (isHoriz ? ndx : ndy) * axisSign > 0.5;
      if (isDiag45Fwd) {
        const diagPerpDir = isHoriz ? Math.sign(ndy) : Math.sign(ndx);
        const diagPerpLen = isHoriz ? Math.abs(ndy) : Math.abs(ndx);
        if (diagPerpDir * perpSign < 0 && deltaPerp < diagPerpLen - 0.5) {
          const inter = isHoriz
            ? { x: round3(gridPt.x + axisSign * deltaPerp), y: round3(py) }
            : { x: round3(px), y: round3(gridPt.y + axisSign * deltaPerp) };
          const cand = [{ x: px, y: py }, inter, { x: nextGridPt.x, y: nextGridPt.y }];
          if (polyClear(cand)) return { pts: cand, consumeNext: true };
        }
      }
    }
    const blocksCaseB = Boolean(isPerpNext && nextPerpDir * perpSign < 0);
    const minAxisClear = rectSmd ? halfAxis + deltaPerp + 1.0 : deltaPerp + 2.0;
    // Case B: room to exit straight past pad edge, then crisp 45° diagonal into gridPt
    if (!blocksCaseB && deltaAxis > minAxisClear) {
      const elbow = isHoriz
        ? { x: round3(gridPt.x - axisSign * deltaPerp), y: round3(py) }
        : { x: round3(px), y: round3(gridPt.y - axisSign * deltaPerp) };
      const cand = [{ x: px, y: py }, elbow, { x: gridPt.x, y: gridPt.y }];
      if (polyClear(cand)) return { pts: cand, consumeNext: false };
    }
    // Case C: slide the 45° transition past gridPt when nextGridPt continues along same axis
    if (nextGridPt) {
      const continuesAxis = isHoriz
        ? Math.abs(nextGridPt.y - gridPt.y) < 0.1 && (nextGridPt.x - gridPt.x) * axisSign > deltaPerp + 1.0
        : Math.abs(nextGridPt.x - gridPt.x) < 0.1 && (nextGridPt.y - gridPt.y) * axisSign > deltaPerp + 1.0;
      if (continuesAxis) {
        const e1 = isHoriz ? { x: round3(gridPt.x), y: round3(py) } : { x: round3(px), y: round3(gridPt.y) };
        const e2 = isHoriz
          ? { x: round3(gridPt.x + axisSign * deltaPerp), y: round3(gridPt.y) }
          : { x: round3(gridPt.x), y: round3(gridPt.y + axisSign * deltaPerp) };
        const cand = [{ x: px, y: py }, e1, e2, { x: nextGridPt.x, y: nextGridPt.y }];
        if (polyClear(cand)) return { pts: cand, consumeNext: true };
      }
    }
    // 若 Case B 仅因 pad 中心贴近栅格而产生 90° 小折线，确保折点仍在焊盘铜皮外 (>= halfAxis + 1.5 for rect SMD) 才启用 45°。
    if (!blocksCaseB && deltaPerp > 0.1 && deltaPerp <= 12) {
      const minPullEdge = rectSmd ? halfAxis + 1.5 : 1.5;
      const maxPull = Math.max(0, deltaAxis - minPullEdge);
      if (maxPull >= deltaPerp) {
        const elbow = isHoriz
          ? { x: round3(gridPt.x - axisSign * deltaPerp), y: round3(py) }
          : { x: round3(px), y: round3(gridPt.y - axisSign * deltaPerp) };
        const cand = [{ x: px, y: py }, elbow, { x: gridPt.x, y: gridPt.y }];
        if (polyClear(cand)) return { pts: cand, consumeNext: false };
      }
    }
    // Fallback orthogonal L-stub
    const mid = isHoriz ? { x: round3(gridPt.x), y: round3(py) } : { x: round3(px), y: round3(gridPt.y) };
    return { pts: [{ x: px, y: py }, mid, { x: gridPt.x, y: gridPt.y }], consumeNext: false };
  };

  const isOctilinearPts = (a, b) => {
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    return dx < 0.05 || dy < 0.05 || Math.abs(dx - dy) < 0.15;
  };

  const turnInteriorAngleDeg = (a, b, c) => {
    const ux = a.x - b.x;
    const uy = a.y - b.y;
    const vx = c.x - b.x;
    const vy = c.y - b.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < 1e-4 || lv < 1e-4) return 180;
    const cos = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
    return (Math.acos(cos) * 180) / Math.PI;
  };

  const dedupePoly = (pts) => {
    const out = [];
    for (const p of pts) {
      const prev = out[out.length - 1];
      if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) < 0.05) continue;
      out.push({ x: round3(p.x), y: round3(p.y) });
    }
    let changed = true;
    while (changed && out.length >= 3) {
      changed = false;
      for (let i = 1; i < out.length - 1; i += 1) {
        const a = out[i - 1];
        const b = out[i];
        const c = out[i + 1];
        const ux = b.x - a.x;
        const uy = b.y - a.y;
        const vx = c.x - b.x;
        const vy = c.y - b.y;
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu < 0.05 || lv < 0.05) {
          out.splice(i, 1);
          changed = true;
          break;
        }
        const cross = Math.abs(ux * vy - uy * vx);
        const dot = ux * vx + uy * vy;
        // Merge strictly collinear same-direction consecutive segments (interior angle >= ~179°)
        if (cross / (lu * lv) < 0.01 && dot > 0) {
          out.splice(i, 1);
          changed = true;
          break;
        }
        // Remove pure 180° overshoot hairpins on interior vertices
        const lac = Math.hypot(c.x - a.x, c.y - a.y);
        if (lac + Math.hypot(b.x - c.x, b.y - c.y) <= lu + 0.05 && lac >= 0.05) {
          out.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    return out;
  };

  const isOnAnyPad = (layerId, pt, padTol = 1.5) => {
    const hits = staticPadIdx.query(pt.x - padTol - 2, pt.y - padTol - 2, pt.x + padTol + 2, pt.y + padTol + 2);
    for (const pd of hits) {
      if (pd.isNpMountHole || !layersOverlap(layerId, pd.layerId)) continue;
      if (sdfPadForRouter(pt.x, pt.y, pd, conservativeOval) <= padTol) return true;
    }
    return false;
  };

  // Allow bends/chamfers inside round/ellipse TH ownPads (e.g. J5.2) while strictly protecting rect SMD ownPads & all foreign pads
  const isBlockedByPad = (layerId, pt, ownPads, padTol = 1.5) => {
    const hits = staticPadIdx.query(pt.x - padTol - 2, pt.y - padTol - 2, pt.x + padTol + 2, pt.y + padTol + 2);
    for (const pd of hits) {
      if (pd.isNpMountHole || !layersOverlap(layerId, pd.layerId)) continue;
      if (sdfPadForRouter(pt.x, pt.y, pd, conservativeOval) > padTol) continue;
      if (ownPads && ownPads.includes(pd) && !isRectSmdPad(pd)) continue;
      return true;
    }
    return false;
  };

  const smoothPolyline = (pts, layerId, netName, width, ownPads, pinStart, pinEnd) => {
    if (pts.length < 3) return pts;
    const startIdx = pinStart ? 1 : 0;
    const endIdx = pinEnd ? pts.length - 2 : pts.length - 1;
    if (endIdx - startIdx < 2) return pts;
    const out = pts.slice(0, startIdx + 1);
    let i = startIdx;
    while (i < endIdx) {
      let best = i + 1;
      for (let j = endIdx; j > i + 1; j -= 1) {
        if (!isOctilinearPts(pts[i], pts[j])) continue;
        if (!isSegmentClearAll(layerId, pts[i].x, pts[i].y, pts[j].x, pts[j].y, width, netName, clearance, { ownPads })) continue;
        // Preserve non-acute angles at both ends of shortcut
        if (i > 0 && turnInteriorAngleDeg(out[out.length - 2], pts[i], pts[j]) < 88) continue;
        if (j < pts.length - 1 && turnInteriorAngleDeg(pts[i], pts[j], pts[j + 1]) < 88) continue;
        best = j;
        break;
      }
      out.push(pts[best]);
      i = best;
    }
    for (let k = endIdx + 1; k < pts.length; k += 1) out.push(pts[k]);
    return dedupePoly(out);
  };

  const collapseStaircasesPolyline = (pts, layerId, netName, width, ownPads, pinStart, pinEnd) => {
    if (pts.length < 4) return pts;
    const cur = dedupePoly(pts);
    let changed = true;
    let guard = 0;
    while (changed && guard < 16) {
      changed = false;
      guard += 1;
      const minI = pinStart ? 2 : 1;
      const maxI = pinEnd ? cur.length - 3 : cur.length - 2;
      for (let i = minI; i < maxI; i += 1) {
        const p0 = cur[i - 1];
        const p1 = cur[i];
        const p2 = cur[i + 1];
        const p3 = cur[i + 2];
        const midLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (midLen >= 22) continue;
        if (isOnAnyPad(layerId, p1, 2.0) || isOnAnyPad(layerId, p2, 2.0)) continue;
        const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const l3 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
        if (l1 < 1 || l3 < 1) continue;
        // Candidate A: direct octilinear chord p0 -> p3
        if (isOctilinearPts(p0, p3) && isSegmentClearAll(layerId, p0.x, p0.y, p3.x, p3.y, width, netName, clearance, { ownPads })) {
          const okPrev = i - 1 === 0 || turnInteriorAngleDeg(cur[i - 2], p0, p3) >= 88;
          const okNext = i + 2 === cur.length - 1 || turnInteriorAngleDeg(p0, p3, cur[i + 3]) >= 88;
          if (okPrev && okNext) {
            cur.splice(i, 2);
            changed = true;
            break;
          }
        }
        // Candidate B: replace parallel jog (p0->p1->p2->p3) with a single straight + 45° elbow
        const dx1 = p1.x - p0.x;
        const dy1 = p1.y - p0.y;
        const dx3 = p3.x - p2.x;
        const dy3 = p3.y - p2.y;
        const horiz1 = Math.abs(dy1) < 0.1;
        const horiz3 = Math.abs(dy3) < 0.1;
        const vert1 = Math.abs(dx1) < 0.1;
        const vert3 = Math.abs(dx3) < 0.1;
        if ((horiz1 && horiz3) || (vert1 && vert3)) {
          const totalDx = p3.x - p0.x;
          const totalDy = p3.y - p0.y;
          const perp = horiz1 ? Math.abs(totalDy) : Math.abs(totalDx);
          const axis = horiz1 ? Math.abs(totalDx) : Math.abs(totalDy);
          if (axis >= perp + 1.0 && perp > 0.1) {
            const sA = (horiz1 ? totalDx : totalDy) >= 0 ? 1 : -1;
            const el = horiz1
              ? { x: round3(p3.x - sA * perp), y: round3(p0.y) }
              : { x: round3(p0.x), y: round3(p3.y - sA * perp) };
            const ok1 = isSegmentClearAll(layerId, p0.x, p0.y, el.x, el.y, width, netName, clearance, { ownPads });
            const ok2 = isSegmentClearAll(layerId, el.x, el.y, p3.x, p3.y, width, netName, clearance, { ownPads });
            const okPrev = i - 1 === 0 || turnInteriorAngleDeg(cur[i - 2], p0, el) >= 88;
            const okNext = i + 2 === cur.length - 1 || turnInteriorAngleDeg(el, p3, cur[i + 3]) >= 88;
            if (ok1 && ok2 && okPrev && okNext && !isOnAnyPad(layerId, el, 1.5)) {
              cur.splice(i, 2, el);
              changed = true;
              break;
            }
          }
        }
      }
    }
    return dedupePoly(cur);
  };

  // Collapse 5-point pad-stub jogs: p0[pad] -> p1[H/V] -> p2[45° < 12 mil] -> p3[H/V <= 18 mil, parallel to p0->p1] -> p4[45° or perp H/V >= 12 mil]
  const collapsePadStubJogsPolyline = (pts, layerId, netName, width, ownPads) => {
    if (pts.length < 5) return pts;
    const tryCollapseEnd = (arr) => {
      if (arr.length < 5) return false;
      const [p0, p1, p2, p3, p4] = arr;
      const l01 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (l01 < 1.0) return false;
      const horiz01 = Math.abs(p1.y - p0.y) < 0.1;
      const vert01 = Math.abs(p1.x - p0.x) < 0.1;
      if (!horiz01 && !vert01) return false;

      const d12x = Math.abs(p2.x - p1.x);
      const d12y = Math.abs(p2.y - p1.y);
      const l12 = Math.hypot(d12x, d12y);
      if (l12 >= 12.0 || d12x <= 0.1 || d12y <= 0.1 || Math.abs(d12x - d12y) >= 0.25) return false;

      const l23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
      if (l23 > 18.0) return false;
      const parallel23 = horiz01 ? Math.abs(p3.y - p2.y) < 0.1 : Math.abs(p3.x - p2.x) < 0.1;
      if (!parallel23) return false;

      const d34x = p4.x - p3.x;
      const d34y = p4.y - p3.y;
      const l34 = Math.hypot(d34x, d34y);
      const isDiag45 = Math.abs(d34x) > 0.1 && Math.abs(d34y) > 0.1 && Math.abs(Math.abs(d34x) - Math.abs(d34y)) < 0.25;
      const isPerpHv = (horiz01 ? Math.abs(d34x) < 0.1 && Math.abs(d34y) >= 12.0 : Math.abs(d34y) < 0.1 && Math.abs(d34x) >= 12.0);
      if (!isDiag45 && !isPerpHv) return false;

      let inter = null;
      if (horiz01) {
        if (Math.abs(d34y) <= 0.1) return false;
        const t = (p0.y - p3.y) / d34y;
        inter = { x: round3(p3.x + d34x * t), y: round3(p0.y) };
      } else {
        if (Math.abs(d34x) <= 0.1) return false;
        const t = (p0.x - p3.x) / d34x;
        inter = { x: round3(p0.x), y: round3(p3.y + d34y * t) };
      }

      if ((inter.x - p0.x) * (p1.x - p0.x) + (inter.y - p0.y) * (p1.y - p0.y) <= 0) return false;
      const l0i = Math.hypot(inter.x - p0.x, inter.y - p0.y);
      const li4 = Math.hypot(p4.x - inter.x, p4.y - inter.y);
      if (l0i < 1.0 || li4 < 1.0) return false;
      if (!isOctilinearPts(inter, p4)) return false;
      if (Math.hypot(inter.x - p2.x, inter.y - p2.y) > 26.0) return false;
      if (isOnAnyPad(layerId, inter, 2.0)) return false;

      const ang = turnInteriorAngleDeg(p0, inter, p4);
      if (isDiag45) {
        if (ang < 130) return false;
      } else if (ang < 88 || l0i < 12.0 || li4 < 12.0) {
        return false;
      }
      if (arr.length > 5 && turnInteriorAngleDeg(inter, p4, arr[5]) < 88) return false;
      if (!isSegmentClearAll(layerId, p0.x, p0.y, inter.x, inter.y, width, netName, clearance, { ownPads })) return false;
      if (!isSegmentClearAll(layerId, inter.x, inter.y, p4.x, p4.y, width, netName, clearance, { ownPads })) return false;

      arr.splice(1, 3, inter);
      return true;
    };

    const cur = dedupePoly(pts);
    tryCollapseEnd(cur);
    cur.reverse();
    tryCollapseEnd(cur);
    cur.reverse();
    return dedupePoly(cur);
  };

  const intersectLines = (a, b, c, d) => {
    const d1x = b.x - a.x;
    const d1y = b.y - a.y;
    const d2x = d.x - c.x;
    const d2y = d.y - c.y;
    const det = d1x * d2y - d1y * d2x;
    if (Math.abs(det) <= 1e-3) return null;
    const t = ((c.x - a.x) * d2y - (c.y - a.y) * d2x) / det;
    return { x: round3(a.x + d1x * t), y: round3(a.y + d1y * t) };
  };

  const slideMicroElbowsPolyline = (pts, layerId, netName, width, ownPads) => {
    if (pts.length < 3) return pts;
    const cur = dedupePoly(pts);
    const tryReplaceCorner = (startIdx, delCount, anchorA, anchorB, inter, maxShift, refPt) => {
      if (!inter) return false;
      if (Math.hypot(inter.x - refPt.x, inter.y - refPt.y) > maxShift) return false;
      if (Math.hypot(inter.x - anchorA.x, inter.y - anchorA.y) < 1.0 || Math.hypot(anchorB.x - inter.x, anchorB.y - inter.y) < 1.0) return false;
      if (turnInteriorAngleDeg(anchorA, inter, anchorB) < 130) return false;
      if (isBlockedByPad(layerId, inter, ownPads, 1.5)) return false;
      if (!isSegmentClearAll(layerId, anchorA.x, anchorA.y, inter.x, inter.y, width, netName, clearance, { ownPads })) return false;
      if (!isSegmentClearAll(layerId, inter.x, inter.y, anchorB.x, anchorB.y, width, netName, clearance, { ownPads })) return false;
      cur.splice(startIdx, delCount, inter);
      return true;
    };
    let changed = true;
    let guard = 0;
    while (changed && guard < 24) {
      changed = false;
      guard += 1;
      for (let i = 1; i < cur.length - 1; i += 1) {
        const a = cur[i - 1];
        const b = cur[i];
        const c = cur[i + 1];
        const l1 = Math.hypot(b.x - a.x, b.y - a.y);
        const l2 = Math.hypot(c.x - b.x, c.y - b.y);
        const curDeg = turnInteriorAngleDeg(a, b, c);
        if (Math.min(l1, l2) >= 12 && (curDeg >= 130 || Math.abs(curDeg - 135) <= 2 || curDeg >= 178)) continue;
        if (isBlockedByPad(layerId, b, ownPads, 1.5)) continue;
        if (l1 < 12 && l2 >= 12 && i >= 2) {
          const prev = cur[i - 2];
          if (tryReplaceCorner(i - 1, 2, prev, c, intersectLines(prev, a, b, c), 18, b)) {
            changed = true;
            break;
          }
        } else if (l2 < 12 && l1 >= 12 && i + 2 < cur.length) {
          const next = cur[i + 2];
          if (tryReplaceCorner(i, 2, a, next, intersectLines(a, b, c, next), 18, b)) {
            changed = true;
            break;
          }
        } else if (l2 < 12 && l1 >= 12 && i === cur.length - 2 && Math.abs(curDeg - 45) < 10) {
          const stubEnd = Math.abs(c.y - b.y) < 0.2 ? { x: c.x + 1, y: c.y } : (Math.abs(c.x - b.x) < 0.2 ? { x: c.x, y: c.y + 1 } : null);
          if (stubEnd && tryReplaceCorner(i, 1, a, c, intersectLines(a, b, c, stubEnd), 10, b)) {
            changed = true;
            break;
          }
        } else if (l1 < 12 && l2 >= 12 && i === 1 && Math.abs(curDeg - 45) < 10) {
          const stubEnd = Math.abs(b.y - a.y) < 0.2 ? { x: a.x + 1, y: a.y } : (Math.abs(b.x - a.x) < 0.2 ? { x: a.x, y: a.y + 1 } : null);
          if (stubEnd && tryReplaceCorner(i, 1, a, c, intersectLines(a, stubEnd, b, c), 10, b)) {
            changed = true;
            break;
          }
        }
      }
    }
    return dedupePoly(cur);
  };

  // 合并短于 6 mil 的微段或过孔旁 < 11.8 mil 的连续阶梯抖动，保留焊盘端正交性与真实转角安全间距。
  const collapseTinyStubSegments = (pts, layerId, netName, width, ownPads) => {
    if (pts.length < 4) return pts;
    const cur = dedupePoly(pts);
    let changed = true;
    let guard = 0;
    while (changed && guard < 16) {
      changed = false;
      guard += 1;
      for (let i = 1; i < cur.length - 2; i += 1) {
        const p0 = cur[i - 1];
        const p1 = cur[i];
        const p2 = cur[i + 1];
        const p3 = cur[i + 2];
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const prevLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const nextLen = Math.hypot(p3.x - p2.x, p3.y - p2.y);
        if (!(len < 6.0 || (len < 11.8 && (prevLen < 11.8 || nextLen < 11.8)))) continue;
        if (isOnAnyPad(layerId, p1, 1.5) || isOnAnyPad(layerId, p2, 1.5)) continue;
  // Guard: never collapse a segment that touches an SMD pad into a diagonal pad exit
        if (i === 1 && isOnAnyPad(layerId, p0, 1.5)) continue;
        if (i === cur.length - 3 && isOnAnyPad(layerId, p3, 1.5)) continue;
        // 尝试直接拉直 p0 -> p3（保持 0/45/90 八方向或极短焊盘补偿段）
        if (
          isOctilinearPts(p0, p3) &&
          turnInteriorAngleDeg(p0, p3, cur[i + 3] || p3) >= 120 &&
          (i - 1 === 0 || turnInteriorAngleDeg(cur[i - 2], p0, p3) >= 120) &&
          isSegmentClearAll(layerId, p0.x, p0.y, p3.x, p3.y, width, netName, clearance, { ownPads })
        ) {
          cur.splice(i, 2);
          changed = true;
          break;
        }
        // 尝试延伸 p0->p1 与 p2->p3 的交点，彻底消掉中间 < 6 mil 的小斜边/微台阶
        const d1x = p1.x - p0.x;
        const d1y = p1.y - p0.y;
        const d2x = p3.x - p2.x;
        const d2y = p3.y - p2.y;
        const det = d1x * d2y - d1y * d2x;
        if (Math.abs(det) > 1e-3) {
          const t = ((p2.x - p0.x) * d2y - (p2.y - p0.y) * d2x) / det;
          const ix = round3(p0.x + d1x * t);
          const iy = round3(p0.y + d1y * t);
          if (Math.hypot(ix - p1.x, iy - p1.y) <= 12 && Math.hypot(ix - p2.x, iy - p2.y) <= 12) {
            const inter = { x: ix, y: iy };
            if (
              turnInteriorAngleDeg(p0, inter, p3) >= 125 &&
              !isOnAnyPad(layerId, inter, 1.5) &&
              isSegmentClearAll(layerId, p0.x, p0.y, inter.x, inter.y, width, netName, clearance, { ownPads }) &&
              isSegmentClearAll(layerId, inter.x, inter.y, p3.x, p3.y, width, netName, clearance, { ownPads })
            ) {
              cur.splice(i, 2, inter);
              changed = true;
              break;
            }
          }
        }
      }
    }
    return dedupePoly(cur);
  };

  const chamferPolylineExact = (pts, layerId, netName, width, ownPads) => {
    if (pts.length < 3) return pts;
    const cur = dedupePoly(pts);
    // Prefer d >= 9 mil so diagonal sqrt(2)*9 = 12.73 mil >= 12 mil staircase threshold
    const preferredD = [12, 9, 6, 4, 2.5];
    let i = 1;
    while (i < cur.length - 1) {
      const a = cur[i - 1];
      const b = cur[i];
      const c = cur[i + 1];
      const deg = turnInteriorAngleDeg(a, b, c);
      if (deg >= 92.5) {
        i += 1;
        continue;
      }
      if (isOnAnyPad(layerId, b, 1.5)) {
        i += 1;
        continue;
      }
      const lenA = Math.hypot(a.x - b.x, a.y - b.y);
      const lenB = Math.hypot(c.x - b.x, c.y - b.y);
      // 跳过过短的微折线，交给 slideMicroElbowsPolyline 直接消除，避免产生 112.5° 非 45° 斜角。
      if (Math.min(lenA, lenB) < 6) {
        i += 1;
        continue;
      }
      const maxD = Math.min(lenA * 0.45, lenB * 0.45);
      const ux = (a.x - b.x) / lenA;
      const uy = (a.y - b.y) / lenA;
      const vx = (c.x - b.x) / lenB;
      const vy = (c.y - b.y) / lenB;
      let applied = false;
      for (const rawD of preferredD) {
        const d = Math.min(rawD, maxD);
        if (d < 2.0) continue;
        const q1 = { x: round3(b.x + ux * d), y: round3(b.y + uy * d) };
        const q2 = { x: round3(b.x + vx * d), y: round3(b.y + vy * d) };
        if (isBlockedByPad(layerId, q1, ownPads, 1.5) || isBlockedByPad(layerId, q2, ownPads, 1.5)) continue;
        // 只接受标准的八方向倒角（两头夹角 >= 130°），禁止引入 112.5° 之类非 45° 转角。
        if (turnInteriorAngleDeg(a, q1, q2) < 130 || turnInteriorAngleDeg(q1, q2, c) < 130) continue;
        if (!isOctilinearPts(q1, q2)) continue;
        if (!isSegmentClearAll(layerId, q1.x, q1.y, q2.x, q2.y, width, netName, clearance, { ownPads })) continue;
        cur.splice(i, 1, q1, q2);
        applied = true;
        i += 2;
        break;
      }
      if (!applied) i += 1;
    }
    return dedupePoly(cur);
  };

  const buildEntryForNet = (np, forbiddenOverride = null) => {
    const nid = getNetId(np.net);
    const entry = {
      net: np.net,
      width: round2(np.width),
      lines: [],
      vias: [],
      failed: false,
    };
    const viaSet = new Set();
    for (const task of np.tasks) {
      const route = taskRoutes.get(task.taskId);
      if (!route || conflictedNets.has(nid)) {
        entry.failed = true;
        return entry;
      }
      const ownPads = [route.startPad, route.goalPad].filter(Boolean);
      // Split route.cells into contiguous same-layer polylines (splitting at vias)
      const layerRuns = [];
      let curRun = [decodeCell(route.cells[0])];
      for (let i = 1; i < route.cells.length; i += 1) {
        const pt = decodeCell(route.cells[i]);
        if (pt.li !== curRun[curRun.length - 1].li) {
          const prev = curRun[curRun.length - 1];
          const vk = `${round2(prev.x)},${round2(prev.y)}`;
          if (!viaSet.has(vk)) {
            viaSet.add(vk);
            entry.vias.push([round3(prev.x), round3(prev.y)]);
          }
          layerRuns.push(curRun);
          curRun = [pt];
        } else {
          curRun.push(pt);
        }
      }
      layerRuns.push(curRun);

      const segs = [];
      for (let ri = 0; ri < layerRuns.length; ri += 1) {
        const run = layerRuns[ri];
        const li = run[0].li;
        const layerId = signalLayerIds[li];
        const isFirstRun = ri === 0;
        const isLastRun = ri === layerRuns.length - 1;
        const hasStartPad = isFirstRun && Boolean(route.startPad);
        const hasEndPad = isLastRun && Boolean(route.goalPad);

        let pts = run.map((p) => ({ x: p.x, y: p.y }));
        let startStubW = task.width;
        let endStubW = task.width;
        let startStubPts = null;
        let endStubPts = null;
        let consumeStartNext = false;
        let consumeEndPrev = false;

        if (hasStartPad) {
          startStubW = getPadStubWidth(route.startPad, task.width, task.isPower, true);
          const startNext = (pts.length > 2 || (pts.length === 2 && !hasEndPad)) ? pts[1] : null;
          const stub = buildCleanPadStub(
            li,
            route.startPad,
            pts[0],
            startNext,
            startStubW,
            route.startInfo?.dir ?? -1,
            ownPads,
          );
          startStubPts = stub.pts;
          consumeStartNext = stub.consumeNext;
        }
        if (hasEndPad) {
          endStubW = getPadStubWidth(route.goalPad, task.width, task.isPower, true);
          const endNext = (pts.length > 2 || (pts.length === 2 && !hasStartPad)) ? pts[pts.length - 2] : null;
          const stub = buildCleanPadStub(
            li,
            route.goalPad,
            pts[pts.length - 1],
            endNext,
            endStubW,
            route.endInfo?.dir ?? -1,
            ownPads,
          );
          endStubPts = stub.pts.slice().reverse();
          consumeEndPrev = stub.consumeNext;
        }

        // Compose inner trunk points
        let trunkStart = 0;
        let trunkEnd = pts.length;
        if (startStubPts) {
          trunkStart = consumeStartNext ? 2 : 1;
        }
        if (endStubPts) {
          trunkEnd = consumeEndPrev ? pts.length - 2 : pts.length - 1;
        }
        let combined = [];
        if (startStubPts) combined.push(...startStubPts);
        if (trunkStart < trunkEnd) combined.push(...pts.slice(trunkStart, trunkEnd));
        if (endStubPts) combined.push(...endStubPts);
        combined = dedupePoly(combined);

        // Collision-verified smoothing, staircase collapse, micro-elbow sliding & 45° chamfering (never corrupts pad stubs)
        const needSeparateStartW = hasStartPad && Math.abs(startStubW - task.width) > 0.5;
        const needSeparateEndW = hasEndPad && Math.abs(endStubW - task.width) > 0.5;
        const smoothW = Math.max(task.width, startStubW, endStubW);
        if (!forbiddenOverride) {
          combined = smoothPolyline(combined, layerId, task.net, smoothW, ownPads, hasStartPad, hasEndPad);
          if (beautify || combined.length >= 4) {
            combined = collapseStaircasesPolyline(combined, layerId, task.net, smoothW, ownPads, hasStartPad, hasEndPad);
          }
        }
        combined = collapsePadStubJogsPolyline(combined, layerId, task.net, smoothW, ownPads);
        combined = slideMicroElbowsPolyline(combined, layerId, task.net, smoothW, ownPads);
        combined = collapseTinyStubSegments(combined, layerId, task.net, smoothW, ownPads);
        combined = chamferPolylineExact(combined, layerId, task.net, smoothW, ownPads);

        // Steiner 多桥分支若终点落在前序桥的栅格点，补一段 <= 10 mil 的短线贴合真实铜线，避免过冲产生 0° 回头线或锐角。
        if (isLastRun && route.endInfo?.isSkeletonTap && entry.lines.length > 0 && combined.length > 0) {
          const tip = combined[combined.length - 1];
          let bestDist = Infinity;
          let bestPt = null;
          for (const prevLn of entry.lines) {
            if (prevLn.Layer !== li) continue;
            const d = distPointToSegment(tip.x, tip.y, prevLn.X1, prevLn.Y1, prevLn.X2, prevLn.Y2);
            if (d < bestDist) {
              bestDist = d;
              const dx = prevLn.X2 - prevLn.X1;
              const dy = prevLn.Y2 - prevLn.Y1;
              const lSq = dx * dx + dy * dy;
              const t = lSq > 1e-9 ? Math.max(0, Math.min(1, ((tip.x - prevLn.X1) * dx + (tip.y - prevLn.Y1) * dy) / lSq)) : 0;
              bestPt = { x: round3(prevLn.X1 + dx * t), y: round3(prevLn.Y1 + dy * t) };
            }
          }
          if (bestPt && bestDist > 0.2 && bestDist <= 10.0) {
            if (combined.length >= 2) {
              const prev = combined[combined.length - 2];
              const lPrevTip = Math.hypot(tip.x - prev.x, tip.y - prev.y);
              const lPrevBest = Math.hypot(bestPt.x - prev.x, bestPt.y - prev.y);
              const lBestTip = Math.hypot(tip.x - bestPt.x, tip.y - bestPt.y);
              if (lPrevBest + lBestTip <= lPrevTip + 0.5 && lPrevBest >= 0.5) {
                combined[combined.length - 1] = bestPt;
              } else if (turnInteriorAngleDeg(prev, tip, bestPt) < 88) {
                const vx = tip.x - prev.x;
                const vy = tip.y - prev.y;
                const lSq = vx * vx + vy * vy;
                const tProj = lSq > 1e-9 ? Math.max(0, Math.min(1, ((bestPt.x - prev.x) * vx + (bestPt.y - prev.y) * vy) / lSq)) : 0;
                const elbow = { x: round3(prev.x + vx * tProj), y: round3(prev.y + vy * tProj) };
                if (
                  Math.hypot(elbow.x - prev.x, elbow.y - prev.y) >= 0.5 &&
                  Math.hypot(bestPt.x - elbow.x, bestPt.y - elbow.y) <= 10.0 &&
                  isSegmentClearAll(layerId, elbow.x, elbow.y, bestPt.x, bestPt.y, task.width, task.net, clearance, { ownPads })
                ) {
                  combined[combined.length - 1] = elbow;
                  combined.push(bestPt);
                } else {
                  combined.push(bestPt);
                }
              } else {
                combined.push(bestPt);
              }
            } else {
              combined.push(bestPt);
            }
            combined = dedupePoly(combined);
          }
        }

        // Emit segments with per-pad neck-down width where needed (splits a short 12 mil stub when segment > 24 mil)
        for (let i = 1; i < combined.length; i += 1) {
          const p0 = combined[i - 1];
          const p1 = combined[i];
          const sLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          if (sLen < 1e-3) continue;
          if (needSeparateStartW && i === 1) {
            if (sLen <= 24) {
              segs.push({ Layer: li, X1: p0.x, Y1: p0.y, X2: p1.x, Y2: p1.y, Width: round2(startStubW), Locked: false });
            } else {
              const splitLen = 12;
              const mx = round3(p0.x + ((p1.x - p0.x) / sLen) * splitLen);
              const my = round3(p0.y + ((p1.y - p0.y) / sLen) * splitLen);
              segs.push({ Layer: li, X1: p0.x, Y1: p0.y, X2: mx, Y2: my, Width: round2(startStubW), Locked: false });
              segs.push({ Layer: li, X1: mx, Y1: my, X2: p1.x, Y2: p1.y, Width: round2(task.width), Locked: false });
            }
          } else if (needSeparateEndW && i === combined.length - 1) {
            if (sLen <= 24) {
              segs.push({ Layer: li, X1: p0.x, Y1: p0.y, X2: p1.x, Y2: p1.y, Width: round2(endStubW), Locked: false });
            } else {
              const splitLen = 12;
              const mx = round3(p1.x - ((p1.x - p0.x) / sLen) * splitLen);
              const my = round3(p1.y - ((p1.y - p0.y) / sLen) * splitLen);
              segs.push({ Layer: li, X1: p0.x, Y1: p0.y, X2: mx, Y2: my, Width: round2(task.width), Locked: false });
              segs.push({ Layer: li, X1: mx, Y1: my, X2: p1.x, Y2: p1.y, Width: round2(endStubW), Locked: false });
            }
          } else {
            segs.push({ Layer: li, X1: p0.x, Y1: p0.y, X2: p1.x, Y2: p1.y, Width: round2(task.width), Locked: false });
          }
        }
      }

      entry.lines.push(...simplifySegments(segs));
    }
    return entry;
  };

  // Build finalized plan entries sequentially, registering each clean net in dynamicIndex
  const planByNet = new Map();
  for (const np of netPlans) {
    const entry = buildEntryForNet(np);
    planByNet.set(np.net, entry);
    if (!entry.failed) {
      addNetToDynamicIndex(np.net, entry.lines, entry.vias);
    }
  }

  // 所有网络最终落盘后再统一做一次小封装电阻/电容两端线宽均衡（避免信号网早于电源网完成导致看不到对端 16 mil 线宽）
  const passiveBalanceSeen = new Set();
  for (const comp of model.components || []) {
    if (!isSmallPassiveComp(comp) || comp.addIntoBom === false) continue;
    const [p0, p1] = comp.pads;
    if (!p0?.net || !p1?.net || p0.net === p1.net) continue;
    for (const [sigPad, pwrPad] of [[p0, p1], [p1, p0]]) {
      if (isPowerNet(sigPad.net) || !isPowerNet(pwrPad.net)) continue;
      const entry = planByNet.get(sigPad.net);
      if (!entry || entry.failed || passiveBalanceSeen.has(`${sigPad.ref}`)) continue;
      passiveBalanceSeen.add(`${sigPad.ref}`);
      const pwrW = estimateKeptPadMaxWidth(pwrPad, true);
      const sigW = estimateKeptPadMaxWidth(sigPad, true);
      if (pwrW <= 0 || sigW <= 0 || pwrW / sigW <= 1.85) continue;
      const ext = getPadExtents(sigPad);
      const targetW = round2(Math.min(Math.floor(ext.minSide - 1), Math.max(sigW, Math.ceil(pwrW / 1.75))));
      if (targetW <= sigW || pwrW / targetW > 1.85) continue;
      const idx = entry.lines.findIndex((ln) => {
        const lid = Number(signalLayerIds[ln.Layer] ?? ln.Layer);
        if (!layersOverlap(lid, sigPad.layerId)) return false;
        return sdfPadForRouter(ln.X1, ln.Y1, sigPad, conservativeOval) <= 1.5 || sdfPadForRouter(ln.X2, ln.Y2, sigPad, conservativeOval) <= 1.5;
      });
      if (idx < 0) continue;
      const seg = entry.lines[idx];
      const lid = Number(signalLayerIds[seg.Layer] ?? seg.Layer);
      if (!isSegmentClearAll(lid, seg.X1, seg.Y1, seg.X2, seg.Y2, targetW, sigPad.net, clearance, { ownPads: [sigPad] })) continue;
      const len = Math.hypot(seg.X2 - seg.X1, seg.Y2 - seg.Y1);
      if (len <= 18) {
        seg.Width = targetW;
      } else {
        const d1 = sdfPadForRouter(seg.X1, seg.Y1, sigPad, conservativeOval);
        const startAtPad = d1 <= 1.5;
        const splitLen = 12;
        const ux = (seg.X2 - seg.X1) / len;
        const uy = (seg.Y2 - seg.Y1) / len;
        if (startAtPad) {
          const mx = round3(seg.X1 + ux * splitLen);
          const my = round3(seg.Y1 + uy * splitLen);
          entry.lines.splice(idx, 1, { ...seg, X2: mx, Y2: my, Width: targetW }, { ...seg, X1: mx, Y1: my });
        } else {
          const mx = round3(seg.X2 - ux * splitLen);
          const my = round3(seg.Y2 - uy * splitLen);
          entry.lines.splice(idx, 1, { ...seg, X2: mx, Y2: my }, { ...seg, X1: mx, Y1: my, Width: targetW });
        }
      }
      addNetToDynamicIndex(entry.net, entry.lines, entry.vias);
    }
  }

  // If incremental (not rerouteAll), retain existing copper lines/vias for routed nets so `plan-apply` keeps them
  const prependExistingCopper = (entry) => {
    if (rerouteAll || entry.failed) return;
    for (const oldLn of model.copperLines) {
      if (oldLn.net !== entry.net) continue;
      const li = signalLayerIds.indexOf(oldLn.layerId);
      if (li === -1) continue;
      entry.lines.unshift({
        Layer: li,
        X1: round3(oldLn.x1),
        Y1: round3(oldLn.y1),
        X2: round3(oldLn.x2),
        Y2: round3(oldLn.y2),
        Width: round3(oldLn.width || entry.width),
        Locked: Boolean(oldLn.locked),
      });
    }
    for (const oldV of model.vias) {
      if (oldV.net !== entry.net) continue;
      entry.vias.unshift([round3(oldV.x), round3(oldV.y)]);
    }
  };
  for (const entry of planByNet.values()) prependExistingCopper(entry);

  // Per-net exact preflight repair loop before rejection
  const preflightOptions = {
    signalLayerIds,
    clearanceMil: clearance,
    viaDrillMil: viaDrill,
    viaOdMil: viaOd,
  };
  let plan = netPlans.map((np) => planByNet.get(np.net));
  let preflight = auditRoutingPlan(model, plan, preflightOptions);
  const repairAttempts = new Map();
  const rejectedForPreflight = new Set();

  const blockCellsAround = (set, wx, wy, radiusMil) => {
    const gx0 = toGx(wx - radiusMil);
    const gx1 = toGx(wx + radiusMil);
    const gy0 = toGy(wy - radiusMil);
    const gy1 = toGy(wy + radiusMil);
    for (let li = 0; li < numLayers; li += 1) {
      for (let gy = gy0; gy <= gy1; gy += 1) {
        for (let gx = gx0; gx <= gx1; gx += 1) {
          if (Math.hypot(toWx(gx) - wx, toWy(gy) - wy) <= radiusMil) set.add(cellIdx(li, gx, gy));
        }
      }
    }
  };

  for (let round = 0; round < 80 && !preflight.ok; round += 1) {
    const candidateEntries = [];
    for (const finding of preflight.blockers) {
      const match = finding.message?.match(/between different nets\s+([^\s]+)\s+and\s+([^\s]+)\s+leaves/);
      if (!match) continue;
      for (const net of [match[1], match[2]]) {
        const entry = planByNet.get(net);
        if (entry && !entry.failed) candidateEntries.push({ entry, loc: finding.loc });
      }
    }
    if (candidateEntries.length === 0) break;

    // Pick first colliding routed net to repair (up to 2 strict reroute attempts), else reject
    let acted = false;
    const seen = new Set();
    for (const { entry, loc } of candidateEntries) {
      if (seen.has(entry.net)) continue;
      seen.add(entry.net);
      const tries = repairAttempts.get(entry.net) || 0;
      const np = netPlanByName.get(entry.net);
      if (tries < 2 && np && loc && Number.isFinite(loc.x) && Number.isFinite(loc.y)) {
        repairAttempts.set(entry.net, tries + 1);
        let forb = netForbidden.get(entry.net);
        if (!forb) {
          forb = new Set();
          netForbidden.set(entry.net, forb);
        }
        blockCellsAround(forb, loc.x, loc.y, step * 1.5);
        removeNetFromDynamicIndex(entry.net);
        const snap = ripupNet(entry.net);
        const repaired = routeWholeNet(np, 0, false, false, { extraBlocked: forb });
        if (repaired) {
          const nextEntry = buildEntryForNet(np, true);
          prependExistingCopper(nextEntry);
          planByNet.set(entry.net, nextEntry);
          if (!nextEntry.failed) addNetToDynamicIndex(entry.net, nextEntry.lines, nextEntry.vias);
          acted = true;
          break;
        }
        // Failed to reroute cleanly around forbidden cell -> reject this net
        restoreNet(entry.net, snap);
      }
      removeNetFromDynamicIndex(entry.net);
      entry.failed = true;
      entry.lines = [];
      entry.vias = [];
      rejectedForPreflight.add(entry.net);
      acted = true;
      break;
    }
    if (!acted) break;
    plan = netPlans.map((np) => planByNet.get(np.net));
    preflight = auditRoutingPlan(model, plan, preflightOptions);
  }
  if (rejectedForPreflight.size > 0) {
    limitations.push(`Rejected ${rejectedForPreflight.size} net(s) after exact copper preflight: ${[...rejectedForPreflight].join(', ')}.`);
  }

  // Post-route Differential Pair Length-Matching Trombone/Meander Tuning (Phil's Lab / KiCad)
  const diffPairTuning = [];
  if (beautify) {
    const pairMap = new Map();
    for (const [name, info] of model.nets?.entries?.() || []) {
      if (!info?.differentialName) continue;
      if (!pairMap.has(info.differentialName)) pairMap.set(info.differentialName, { name: info.differentialName, pos: null, neg: null });
      const p = pairMap.get(info.differentialName);
      if (info.isPositiveNet || /(_DP|_P|\+)$/i.test(name)) p.pos = name;
      else p.neg = name;
    }
    const suffixPairs = [
      [/^(.+)_DP$/i, '$1_DM'],
      [/^(.+)_P$/i, '$1_N'],
    ];
    for (const n of planByNet.keys()) {
      if (isPowerNet(n) || isGroundNet(n)) continue;
      for (const [re, repl] of suffixPairs) {
        if (!re.test(n)) continue;
        const mate = [...planByNet.keys()].find((m) => m.toUpperCase() === n.replace(re, repl).toUpperCase());
        if (!mate) continue;
        const base = n.replace(re, '$1').toUpperCase();
        if (!pairMap.has(base)) pairMap.set(base, { name: base, pos: n, neg: mate });
      }
    }
    const entryLen = (e) => (e?.lines || []).reduce((s, l) => s + Math.hypot(l.X2 - l.X1, l.Y2 - l.Y1), 0);
    const nearPadOrVia = (entry, netName, x, y, tol) => {
      for (const [vx, vy] of entry.vias || []) {
        if (Math.hypot(x - vx, y - vy) < tol) return true;
      }
      for (const pd of model.pads) {
        if (pd.net === netName && sdfPadForRouter(x, y, pd, conservativeOval) < Math.min(tol, 6)) return true;
      }
      return false;
    };
    const selfSegClear = (entry, skipIdx, layerIdx, x1, y1, x2, y2, w) => {
      for (let k = 0; k < entry.lines.length; k += 1) {
        if (k === skipIdx || entry.lines[k].Layer !== layerIdx) continue;
        const o = entry.lines[k];
        // Adjacent segments sharing an endpoint with the candidate segment are checked separately at corners
        if (Math.hypot(x1 - o.X1, y1 - o.Y1) < 0.2 || Math.hypot(x1 - o.X2, y1 - o.Y2) < 0.2 || Math.hypot(x2 - o.X1, y2 - o.Y1) < 0.2 || Math.hypot(x2 - o.X2, y2 - o.Y2) < 0.2) continue;
        const d = segmentToSegmentDist(x1, y1, x2, y2, o.X1, o.Y1, o.X2, o.Y2) - w / 2 - (Number(o.Width) || entry.width) / 2;
        if (d < clearance - 0.05) return false;
      }
      return true;
    };
    for (const dp of pairMap.values()) {
      if (!dp.pos || !dp.neg) continue;
      const ep = planByNet.get(dp.pos);
      const en = planByNet.get(dp.neg);
      if (!ep || !en || ep.failed || en.failed) continue;
      const lp = entryLen(ep);
      const ln = entryLen(en);
      const beforeSkew = Math.abs(lp - ln);
      if (beforeSkew <= 40.0) continue;
      const shortEntry = lp < ln ? ep : en;
      let needAdd = beforeSkew - 15.0;
      let totalAdded = 0;
      for (let bumpPass = 0; bumpPass < 3 && needAdd > 20; bumpPass += 1) {
        // Prefer longest straight H/V interior segments first
        const cands = shortEntry.lines
          .map((seg, idx) => ({ seg, idx, len: Math.hypot(seg.X2 - seg.X1, seg.Y2 - seg.Y1), horiz: Math.abs(seg.Y2 - seg.Y1) < 0.1, vert: Math.abs(seg.X2 - seg.X1) < 0.1 }))
          .filter((c) => (c.horiz || c.vert) && c.len >= 44)
          .sort((a, b) => b.len - a.len);
        let placed = false;
        for (const c of cands) {
          const { seg, idx, horiz } = c;
          const layerId = Number(signalLayerIds[seg.Layer] ?? seg.Layer);
          const w = Number(seg.Width) || shortEntry.width;
          const bumpW = Math.max(18, round2(3 * w)); // 3W flat top
          const dirSign = horiz ? (seg.X2 >= seg.X1 ? 1 : -1) : (seg.Y2 >= seg.Y1 ? 1 : -1);
          const startC = horiz ? seg.X1 : seg.Y1;
          const baseC = horiz ? seg.Y1 : seg.X1;
          const centerOffset = c.len / 2;
          const midC = startC + dirSign * centerOffset;
          const mx = horiz ? midC : baseC;
          const my = horiz ? baseC : midC;
          if (nearPadOrVia(shortEntry, shortEntry.net, mx, my, 14)) continue;

          // Try 8-point all-135° U-trombone bump (largest chamfer first to avoid staircases)
          for (const ch of [9, 6, 4]) {
            const halfSpan = bumpW / 2 + 2 * ch;
            if (c.len < 2 * halfSpan + 12) continue;
            const chAmpTarget = Math.min(72, Math.max(2 * ch + 4, (needAdd + 2.343 * ch) / 2));
            const ampList = [...new Set([chAmpTarget, 58, 52, 46, 40, 34, 28, 22].map((a) => round2(Math.min(72, Math.max(2 * ch + 4, a)))))];
            const sOffStart = midC - dirSign * halfSpan;
            const sOffEnd = midC + dirSign * halfSpan;
            const p0 = { x: round3(seg.X1), y: round3(seg.Y1) };
            const pEnd = { x: round3(seg.X2), y: round3(seg.Y2) };
            if (nearPadOrVia(shortEntry, shortEntry.net, horiz ? sOffStart : baseC, horiz ? baseC : sOffStart, 10)) continue;
            if (nearPadOrVia(shortEntry, shortEntry.net, horiz ? sOffEnd : baseC, horiz ? baseC : sOffEnd, 10)) continue;
            for (const amp of ampList) {
              for (const side of [1, -1]) {
                const pt = (along, perp) => (horiz ? { x: round3(along), y: round3(baseC + perp) } : { x: round3(baseC + perp), y: round3(along) });
                const b0 = pt(sOffStart, 0);
                const b1 = pt(sOffStart + dirSign * ch, side * ch);
                const b2 = pt(sOffStart + dirSign * ch, side * (amp - ch));
                const b3 = pt(sOffStart + dirSign * 2 * ch, side * amp);
                const b4 = pt(sOffEnd - dirSign * 2 * ch, side * amp);
                const b5 = pt(sOffEnd - dirSign * ch, side * (amp - ch));
                const b6 = pt(sOffEnd - dirSign * ch, side * ch);
                const b7 = pt(sOffEnd, 0);
                const poly = [p0, b0, b1, b2, b3, b4, b5, b6, b7, pEnd];
                let ok = true;
                for (let s = 1; s < poly.length; s += 1) {
                  const a = poly[s - 1];
                  const b = poly[s];
                  const segL = Math.hypot(b.x - a.x, b.y - a.y);
                  if (segL < 1.0) { ok = false; break; }
                  if (s >= 2 && turnInteriorAngleDeg(poly[s - 2], a, b) < 130) { ok = false; break; }
                  if (!isSegmentClearAll(layerId, a.x, a.y, b.x, b.y, w, shortEntry.net, clearance, { ownPads: [] })) { ok = false; break; }
                  if (!selfSegClear(shortEntry, idx, seg.Layer, a.x, a.y, b.x, b.y, w)) { ok = false; break; }
                }
                if (ok && Math.hypot(b4.x - b3.x, b4.y - b3.y) < bumpW - 0.1) ok = false;
                if (!ok) continue;
                const newSegs = [];
                for (let s = 1; s < poly.length; s += 1) {
                  newSegs.push({ Layer: seg.Layer, X1: poly[s - 1].x, Y1: poly[s - 1].y, X2: poly[s].x, Y2: poly[s].y, Width: w, Locked: false });
                }
                const addedLen = round2(newSegs.reduce((acc, ns) => acc + Math.hypot(ns.X2 - ns.X1, ns.Y2 - ns.Y1), 0) - c.len);
                if (addedLen <= 5) continue;
                shortEntry.lines.splice(idx, 1, ...newSegs);
                addNetToDynamicIndex(shortEntry.net, shortEntry.lines, shortEntry.vias);
                totalAdded = round2(totalAdded + addedLen);
                needAdd -= addedLen;
                placed = true;
                break;
              }
              if (placed) break;
            }
            if (placed) break;
          }
          if (placed) break;
        }
        if (!placed) break;
      }
      if (totalAdded > 0) {
        diffPairTuning.push({
          pair: dp.name,
          tunedNet: shortEntry.net,
          beforeSkewMil: round2(beforeSkew),
          afterSkewMil: round2(Math.abs(entryLen(ep) - entryLen(en))),
          addedMil: totalAdded,
        });
      }
    }
  }

  // Additive Companion GND Return Vias (Rick Hartley / Phil's Lab) — never emitted as net:'GND' replacement in plan[]
  const companionGndVias = [];
  const hasGndReturnPlane = Boolean(model.pours?.length > 0 || model.layerFills?.length > 0 || model.vias.some((v) => isGroundNet(v.net)));
  if (beautify && numLayers >= 2 && model.nets?.has?.('GND') && hasGndReturnPlane) {
    const gndViaPts = model.vias.filter((v) => isGroundNet(v.net)).map((v) => [v.x, v.y]);
    const radii = [38, 46, 54, 62, 70];
    const isCompanionClear = (cx, cy) => {
      if (outer) {
        if (!pointInPolygon(cx, cy, outer)) return false;
        if (distPointToPolyline(cx, cy, outer, true) < copperToEdge + viaR) return false;
      }
      for (const rg of model.regions || []) {
        if (rg.regionType === 'PROHIBIT' && rg.rings.length > 0 && (rg.prohibitType.includes('VIA') || rg.prohibitType.includes('ALL'))) {
          if (pointInRingSet(cx, cy, rg.rings)) return false;
        }
      }
      for (const pd of staticPadIdx.query(cx - viaR - clearance - 2, cy - viaR - clearance - 2, cx + viaR + clearance + 2, cy + viaR + clearance + 2)) {
        if (isGroundNet(pd.net)) continue;
        if (sdfPadForRouter(cx, cy, pd, conservativeOval) < viaR + clearance) return false;
      }
      for (const ln of staticLineIdx.query(cx - viaR - clearance - 4, cy - viaR - clearance - 4, cx + viaR + clearance + 4, cy + viaR + clearance + 4)) {
        if (!ln.net || isGroundNet(ln.net)) continue;
        if (distPointToSegment(cx, cy, ln.x1, ln.y1, ln.x2, ln.y2) < viaR + (Number(ln.width) || 0) / 2 + clearance) return false;
      }
      for (const ln of dynamicLineIdx.query(cx - viaR - clearance - 4, cy - viaR - clearance - 4, cx + viaR + clearance + 4, cy + viaR + clearance + 4)) {
        if (!ln.net || isGroundNet(ln.net)) continue;
        if (distPointToSegment(cx, cy, ln.x1, ln.y1, ln.x2, ln.y2) < viaR + (Number(ln.width) || 0) / 2 + clearance) return false;
      }
      for (const v of staticViaIdx.query(cx - viaOd - clearance - 2, cy - viaOd - clearance - 2, cx + viaOd + clearance + 2, cy + viaOd + clearance + 2)) {
        if (Math.hypot(cx - v.x, cy - v.y) < viaOd + clearance) return false;
      }
      for (const v of dynamicViaIdx.query(cx - viaOd - clearance - 2, cy - viaOd - clearance - 2, cx + viaOd + clearance + 2, cy + viaOd + clearance + 2)) {
        if (Math.hypot(cx - v.x, cy - v.y) < viaOd + clearance) return false;
      }
      for (const gv of companionGndVias) {
        if (Math.hypot(cx - gv.x, cy - gv.y) < viaOd + clearance) return false;
      }
      return true;
    };
    for (const entry of plan) {
      if (entry.failed || !(isHighSpeedSignalNet(entry.net) || diffPairNetSet.has(entry.net))) continue;
      for (const [vx, vy] of entry.vias || []) {
        if (gndViaPts.some(([gx, gy]) => Math.hypot(vx - gx, vy - gy) <= 72)) continue;
        let placed = null;
        for (const r of radii) {
          for (let ai = 0; ai < 8; ai += 1) {
            const ang = (Math.PI * 2 * ai) / 8;
            const cx = round2(vx + r * Math.cos(ang));
            const cy = round2(vy + r * Math.sin(ang));
            if (!isCompanionClear(cx, cy)) continue;
            placed = { net: 'GND', x: cx, y: cy, nearNet: entry.net, signalVia: [vx, vy], distMil: round2(Math.hypot(cx - vx, cy - vy)) };
            break;
          }
          if (placed) break;
        }
        if (placed) {
          companionGndVias.push(placed);
          gndViaPts.push([placed.x, placed.y]);
        }
      }
    }
  }

  // Re-run final exact preflight check when diff-pair tuning or companion GND vias modified geometry
  if (diffPairTuning.length > 0 || companionGndVias.length > 0) {
    preflight = auditRoutingPlan(model, plan, { ...preflightOptions, companionGndVias });
  }

  let routedNets = 0;
  let failedNets = 0;
  let totalNewLines = 0;
  let totalNewVias = 0;
  let totalLengthMil = 0;
  for (const entry of plan) {
    if (entry.failed) {
      failedNets += 1;
      continue;
    }
    routedNets += 1;
    totalNewLines += entry.lines.length;
    totalNewVias += entry.vias.length;
    for (const ln of entry.lines) totalLengthMil += Math.hypot(ln.X2 - ln.X1, ln.Y2 - ln.Y1);
  }

  const report = {
    schemaVersion: 1,
    engine: 'pcb-route-octilinear-astar',
    generatedAt: new Date().toISOString(),
    source: model.file,
    layerMap: layerMapStr,
    signalLayerIds,
    parameters: { stepMil: step, widthSignal, widthPower, clearanceMil: clearance, viaDrillMil: viaDrill, viaOdMil: viaOd, viaCost, passesUsed, maxPasses, conservativeOval, beautify, preferHv: effectivePreferHv, protectBottom, skipLocked },
    grid: { nx, ny, numLayers, totalCells },
    summary: {
      targetNets: plan.length,
      targetBridges: targetTasks.length,
      routedNets,
      failedNets,
      skippedLockedNets: skippedLockedNets.length,
      newLines: totalNewLines,
      newVias: totalNewVias,
      newLengthMm: round3(totalLengthMil * MM_PER_MIL),
      oblongEllipsePads: model.pads.filter((p) => p.isOblongEllipse).length,
    },
    failedNetNames: plan.filter((p) => p.failed).map((p) => p.net),
    skippedLockedNets,
    limitations,
  };
  report.preflight = preflight;
  report.companionGndVias = companionGndVias;
  report.diffPairTuning = diffPairTuning;
  report.summary.companionGndVias = companionGndVias.length;
  report.summary.preflightBlockers = preflight.blockers.length;
  report.summary.preexistingCopperViolations = preflight.preexistingCopperViolations;
  report.applyable = preflight.ok;
  if (!preflight.ok) {
    limitations.push(`Preflight found ${preflight.blockers.length} newly introduced different-net copper clearance violation(s); do not apply this plan until rerouted.`);
  }
  if (preflight.preexistingCopperViolations > 0) {
    limitations.push(`Source board already contains ${preflight.preexistingCopperViolations} different-net copper clearance violation(s); they are reported separately from this plan.`);
  }
  return { plan, report };
}

export function buildPlanInvokeScript(plan, { signalLayerIds = [1, 2], viaDrillMil = 12, viaOdMil = 24, companionGndVias = [] } = {}) {
  return `// Auto-generated by scripts/pcb-route.mjs (JLCEDA Pro 4.1 fallback writer)
// Prefer: easyeda pcb plan-apply --plan <plan.json> --layer-map "${signalLayerIds.map((l, i) => `${i}=${l}`).join(',')}" --project-uuid <uuid>
// After applying, ALWAYS run save -> doc reload -> pour-rebuild -> doc reload -> pcb drc.
const PLAN = ${JSON.stringify(plan, null, 2)};
const COMPANION_GND_VIAS = ${JSON.stringify(companionGndVias, null, 2)};
const LAYER_MAP = ${JSON.stringify(signalLayerIds)};
let createdLines = 0;
let createdVias = 0;
for (const entry of PLAN) {
  if (entry.failed) continue;
  for (const ln of entry.lines || []) {
    const layerId = LAYER_MAP[ln.Layer] ?? 1;
    await eda.pcb_PrimitiveLine.create(entry.net, layerId, ln.X1, ln.Y1, ln.X2, ln.Y2, ln.Width ?? entry.width);
    createdLines += 1;
  }
  for (const [vx, vy] of entry.vias || []) {
    await eda.pcb_PrimitiveVia.create(entry.net, vx, vy, ${viaDrillMil}, ${viaOdMil});
    createdVias += 1;
  }
}
for (const gv of COMPANION_GND_VIAS) {
  await eda.pcb_PrimitiveVia.create(gv.net || 'GND', gv.x, gv.y, ${viaDrillMil}, ${viaOdMil});
  createdVias += 1;
}
await eda.pcb_Document.save();
return { createdLines, createdVias, saved: true };
`;
}

/**
 * Minimal S-expression parser for Specctra DSN / SES files.
 */
function parseSexp(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch <= ' ') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < n && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i += 1;
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) i += 1;
        s += text[i];
        i += 1;
      }
      i += 1;
      tokens.push(s);
      continue;
    }
    let s = '';
    while (i < n && text[i] > ' ' && text[i] !== '(' && text[i] !== ')') {
      s += text[i];
      i += 1;
    }
    tokens.push(s);
  }
  let pos = 0;
  const read = () => {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos++];
    if (tok === '(') {
      const list = [];
      while (pos < tokens.length && tokens[pos] !== ')') {
        const el = read();
        if (el !== null) list.push(el);
      }
      pos += 1; // ')'
      return list;
    }
    if (tok === ')') return null;
    return tok;
  };
  return read();
}

function findChildren(node, head) {
  if (!Array.isArray(node)) return [];
  return node.filter((c) => Array.isArray(c) && String(c[0]).toLowerCase() === head.toLowerCase());
}

function unitToMilFactor(unit, divisor) {
  const u = String(unit || 'mil').toLowerCase();
  const d = Number(divisor) || 1;
  if (u === 'mil') return 1 / d;
  if (u === 'mm') return MIL_PER_MM / d;
  if (u === 'um') return (MIL_PER_MM / 1000) / d;
  if (u === 'inch' || u === 'in') return 1000 / d;
  return 1 / d;
}

/**
 * Audit a Specctra `.dsn` file before sending to Freerouting or DeepPCB.
 */
export function auditDsnFile(filePath) {
  const abs = path.resolve(filePath);
  const text = fs.readFileSync(abs, 'utf8');
  const root = parseSexp(text);
  if (!Array.isArray(root) || String(root[0]).toLowerCase() !== 'pcb') {
    throw new Error(`Not a valid Specctra DSN file (expected top-level (pcb ...)): ${abs}`);
  }
  const structure = findChildren(root, 'structure')[0] || [];
  const network = findChildren(root, 'network')[0] || [];
  const wiring = findChildren(root, 'wiring')[0] || [];
  const layers = findChildren(structure, 'layer').map((l) => String(l[1] || ''));
  const boundaries = findChildren(structure, 'boundary');
  const keepouts = [
    ...findChildren(structure, 'keepout'),
    ...findChildren(structure, 'via_keepout'),
    ...findChildren(structure, 'wire_keepout'),
    ...findChildren(structure, 'place_keepout'),
  ];
  const nets = findChildren(network, 'net').map((n) => String(n[1] || ''));
  const classes = findChildren(network, 'class');
  const wires = findChildren(wiring, 'wire');
  const protectedWires = wires.filter((w) => findChildren(w, 'type').some((t) => /protect|fix/i.test(String(t[1] || ''))));
  const hasGnd = nets.some((n) => isGroundNet(n));

  const warnings = [];
  const blockers = [];
  if (boundaries.length === 0) blockers.push('DSN is missing (structure (boundary ...)); external routers cannot enforce board outline.');
  if (keepouts.length === 0) {
    warnings.push('DSN has 0 keepout regions. Note: EasyEDA raw getDsnFile drops pcb_PrimitiveRegion; use `easyeda pcb export-dsn` (without --raw) to re-inject antenna/copper keepouts.');
  }
  if (hasGnd) {
    warnings.push('DSN contains GND-like net(s); consider excluding or pouring GND with stitching vias rather than letting an autorouter draw long GND tracks.');
  }
  return {
    ok: blockers.length === 0,
    file: abs,
    designName: String(root[1] || ''),
    layers,
    boundaryCount: boundaries.length,
    keepoutCount: keepouts.length,
    netCount: nets.length,
    classCount: classes.length,
    preRoutedWireCount: wires.length,
    protectedWireCount: protectedWires.length,
    hasGndNet: hasGnd,
    blockers,
    warnings,
  };
}

/**
 * Convert a Specctra `.ses` routing file into `easyeda pcb plan-apply` JSON.
 */
export function convertSesToPlan(sesPath, { layerNameToIndex = {} } = {}) {
  const abs = path.resolve(sesPath);
  const text = fs.readFileSync(abs, 'utf8');
  const root = parseSexp(text);
  if (!Array.isArray(root) || String(root[0]).toLowerCase() !== 'session') {
    throw new Error(`Not a valid Specctra SES file (expected top-level (session ...)): ${abs}`);
  }
  const routes = findChildren(root, 'routes')[0] || [];
  const resNode = findChildren(routes, 'resolution')[0];
  const scale = resNode ? unitToMilFactor(resNode[1], resNode[2]) : 1;
  const netOut = findChildren(routes, 'network_out')[0] || [];
  const mapLayer = (name) => {
    const s = String(name || '');
    if (Object.prototype.hasOwnProperty.call(layerNameToIndex, s)) return Number(layerNameToIndex[s]);
    const low = s.toLowerCase();
    if (/^(top|toplayer|f\.cu|l1|1)$/.test(low)) return 0;
    if (/^(bottom|bottomlayer|b\.cu|l2|2)$/.test(low)) return 1;
    if (/^(inner1|in1\.cu|l15|15)$/.test(low)) return 2;
    if (/^(inner2|in2\.cu|l16|16)$/.test(low)) return 3;
    return 0;
  };

  const plan = [];
  let totalLines = 0;
  let totalVias = 0;
  for (const netNode of findChildren(netOut, 'net')) {
    const netName = String(netNode[1] || '');
    const lines = [];
    const vias = [];
    let defaultW = 6;
    for (const wire of findChildren(netNode, 'wire')) {
      for (const p of findChildren(wire, 'path')) {
        const layerIdx = mapLayer(p[1]);
        const wMil = round2((Number(p[2]) || 6) * scale);
        if (wMil > 0) defaultW = wMil;
        const coords = p.slice(3).map((v) => Number(v) * scale);
        for (let i = 2; i + 1 < coords.length; i += 2) {
          lines.push({
            Layer: layerIdx,
            X1: round3(coords[i - 2]),
            Y1: round3(coords[i - 1]),
            X2: round3(coords[i]),
            Y2: round3(coords[i + 1]),
          });
          totalLines += 1;
        }
      }
    }
    for (const via of findChildren(netNode, 'via')) {
      const vx = Number(via[2]) * scale;
      const vy = Number(via[3]) * scale;
      if (Number.isFinite(vx) && Number.isFinite(vy)) {
        vias.push([round3(vx), round3(vy)]);
        totalVias += 1;
      }
    }
    if (lines.length > 0 || vias.length > 0) {
      plan.push({ net: netName, width: defaultW, lines, vias, failed: false });
    }
  }
  return {
    file: abs,
    scaleToMil: scale,
    netCount: plan.length,
    totalLines,
    totalVias,
    plan,
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const boolFlags = new Set(['json', 'help', 'include-gnd', 'reroute-all', 'allow-locked', 'beautify', 'conservative-oval', 'strict', 'no-prefer-hv', 'no-protect-bottom']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (boolFlags.has(k)) flags[k] = true;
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

function printUsage() {
  console.log(`Usage:
  node scripts/pcb-route.mjs normalize-board <board.json> --out <board.norm.json> [--json]
  node scripts/pcb-route.mjs solve <project|.epcb2|board.json> --out <plan.json> [options]
  node scripts/pcb-route.mjs dsn-audit <file.dsn> [--strict] [--json]
  node scripts/pcb-route.mjs ses-to-plan <file.ses> --out <plan.json> [--layer-map "F.Cu=0,B.Cu=1"] [--json]

Solve options:
  --nets A,B,C                     Only route listed nets (default: all unrouted non-GND nets)
  --ignore-nets X,Y                Skip listed nets
  --skip-critical-from <ir.json>   Skip pcb.criticalNets & pcb.diffPairs from design-ir.json (for hybrid mode)
  --allow-locked                   Allow --reroute-all to replace locked copper/vias (incremental routing preserves them)
  --beautify                       Full-board style mode with 45° chamfers and stronger Top-layer preference
  --include-gnd                    Include GND-like nets (excluded by default; prefer pour + stitch vias)
  --reroute-all           Reroute target nets from scratch (default: bridge unrouted islands only)
  --layers 1,2            Comma-separated EasyEDA copper layer IDs (default: all enabled non-plane layers)
  --step-mil <N>          Grid step in mil (default 10; auto-widens if grid exceeds budget)
  --width-mil <N>         Signal track width in mil (default max(rule, 6))
  --power-width-mil <N>   Power track width in mil (default max(signal, 16))
  --clearance-mil <N>     Minimum track-to-copper clearance in mil (default max(rule, 6))
  --via-cost <N>          Via penalty in equivalent mil (default max(50, 4*viaOd))
  --passes <N>            Max PathFinder rip-up-and-reroute passes (default 5, beautify 12)
  --max-states <N>        Max A* expansions per bridge (default 120000)
  --conservative-oval     Wrap oblong ELLIPSE pads in OVAL envelope instead of exact ellipse SDF
  --no-prefer-hv          Disable gentle H/V orthogonal layer bias on multi-layer boards
  --no-protect-bottom     Disable 2L Bottom-layer GND-plane protection cost multiplier
  --emit-invoke <file.js> Emit JLCEDA Pro 4.1 JS writer fallback
  --report <file.json>    Write solver report JSON (default: <out>.report.json)`);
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
    if (cmd === 'normalize-board') {
      if (!positional[1] || !flags.out) throw new Error('Usage: normalize-board <board.json> --out <out.json>');
      const res = normalizeBoardDump(positional[1], flags.out);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`Normalized ${res.oblongEllipseConverted}/${res.totalPads} pad(s) (oblong ELLIPSE -> OVAL, kept ${res.equalAxisEllipseKept} circular ELLIPSE; max bloat ${res.maxOutwardBloatMil} mil) -> ${res.outputBoard}`);
        if (res.affectedComponents.length > 0) console.log(`  Affected: ${res.affectedComponents.join(', ')}`);
        console.log(`  Report:   ${res.reportPath}`);
      }
    } else if (cmd === 'solve') {
      if (!positional[1] || !flags.out) throw new Error('Usage: solve <input> --out <plan.json>');
      const ignoreList = flags['ignore-nets'] ? flags['ignore-nets'].split(',').map((s) => s.trim()).filter(Boolean) : [];
      const ignoredCriticalNets = [];
      if (flags['skip-critical-from']) {
        const irPath = path.resolve(flags['skip-critical-from']);
        if (!fs.existsSync(irPath)) throw new Error(`IR file not found: ${irPath}`);
        const ir = JSON.parse(fs.readFileSync(irPath, 'utf8').replace(/^\uFEFF/, ''));
        const pcb = ir?.pcb || {};
        for (const n of pcb.criticalNets || []) {
          if (typeof n === 'string' && n.trim()) ignoredCriticalNets.push(n.trim());
        }
        for (const dp of pcb.diffPairs || []) {
          const positive = dp?.positive ?? dp?.pos;
          const negative = dp?.negative ?? dp?.neg;
          if (typeof positive === 'string' && positive.trim()) ignoredCriticalNets.push(positive.trim());
          if (typeof negative === 'string' && negative.trim()) ignoredCriticalNets.push(negative.trim());
        }
      }
      const mergedIgnore = [...new Set([...ignoreList, ...ignoredCriticalNets])];
      const model = loadPcbModel(positional[1]);
      const { plan, report } = solveRouting(model, {
        nets: flags.nets ? flags.nets.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        ignoreNets: mergedIgnore.length > 0 ? mergedIgnore : undefined,
        includeGnd: Boolean(flags['include-gnd']),
        beautify: Boolean(flags.beautify),
        rerouteAll: Boolean(flags['reroute-all'] || flags.beautify),
        skipLocked: !flags['allow-locked'],
        layers: flags.layers ? flags.layers.split(',').map((s) => Number(s.trim())).filter(Number.isFinite) : undefined,
        stepMil: flags['step-mil'] ? Number(flags['step-mil']) : undefined,
        widthMil: flags['width-mil'] ? Number(flags['width-mil']) : undefined,
        powerWidthMil: flags['power-width-mil'] ? Number(flags['power-width-mil']) : undefined,
        clearanceMil: flags['clearance-mil'] ? Number(flags['clearance-mil']) : undefined,
        viaCost: flags['via-cost'] ? Number(flags['via-cost']) : undefined,
        passes: flags.passes ? Number(flags.passes) : (flags.beautify ? 12 : undefined),
        maxStates: flags['max-states'] ? Number(flags['max-states']) : undefined,
        conservativeOval: Boolean(flags['conservative-oval']),
        preferHv: !flags['no-prefer-hv'],
        protectBottom: !flags['no-protect-bottom'],
      });
      if (ignoredCriticalNets.length > 0) {
        report.ignoredCriticalNets = [...new Set(ignoredCriticalNets)].sort();
      }
      const absOut = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      // 预检阻断时只写报告，不生成可被误用的 plan-apply 输入文件。
      // 已存在的输出文件也保持不动，避免失败试跑覆盖可用计划。
      report.planPath = absOut;
      report.planWritten = report.applyable;
      if (report.applyable) fs.writeFileSync(absOut, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      const repPath = path.resolve(flags.report || `${absOut}.report.json`);
      fs.writeFileSync(repPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      if (flags['emit-invoke'] && report.applyable) {
        const js = buildPlanInvokeScript(plan, {
          signalLayerIds: report.signalLayerIds,
          viaDrillMil: report.parameters.viaDrillMil,
          viaOdMil: report.parameters.viaOdMil,
          companionGndVias: report.companionGndVias || [],
        });
        fs.writeFileSync(path.resolve(flags['emit-invoke']), js, 'utf8');
      }
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`Routed ${report.summary.routedNets}/${report.summary.targetNets} net(s) (failed=${report.summary.failedNets}, newLines=${report.summary.newLines}, newVias=${report.summary.newVias}, newLen=${report.summary.newLengthMm} mm, step=${report.parameters.stepMil} mil, passes=${report.parameters.passesUsed})`);
        if (report.diffPairTuning?.length > 0) console.log(`  DiffTune:  ${report.diffPairTuning.map((t) => `${t.pair}(${t.tunedNet} +${t.addedMil} mil: ${t.beforeSkewMil}->${t.afterSkewMil} mil)`).join(', ')}`);
        if (report.companionGndVias?.length > 0) console.log(`  GND Vias:  +${report.companionGndVias.length} additive companion return via(s) (see report.companionGndVias)`);
        console.log(report.planWritten ? `  Plan:      ${absOut}` : '  Plan:      not written because preflight blocked new geometry');
        console.log(`  Layer map: --layer-map "${report.layerMap}"`);
        if (report.summary.preflightBlockers > 0) console.log(`  Preflight: blocked by ${report.summary.preflightBlockers} newly introduced copper-clearance violation(s)`);
        if (report.summary.preexistingCopperViolations > 0) console.log(`  Existing:  ${report.summary.preexistingCopperViolations} copper-clearance violation(s) already present on source board`);
        if (report.skippedLockedNets?.length > 0) console.log(`  Locked:    skipped ${report.skippedLockedNets.join(', ')}`);
        if (report.ignoredCriticalNets?.length > 0) console.log(`  Critical:  ignored ${report.ignoredCriticalNets.join(', ')}`);
        if (report.failedNetNames.length > 0) console.log(`  Failed:    ${report.failedNetNames.join(', ')}`);
      }
      if (report.summary.failedNets > 0 || report.summary.preflightBlockers > 0) process.exitCode = 2;
    } else if (cmd === 'dsn-audit') {
      if (!positional[1]) throw new Error('Usage: dsn-audit <file.dsn>');
      const res = auditDsnFile(positional[1]);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[dsn-audit] ${res.designName || path.basename(res.file)}: layers=${res.layers.length}, nets=${res.netCount}, keepouts=${res.keepoutCount}, boundaries=${res.boundaryCount}, preRouted=${res.preRoutedWireCount} (protected=${res.protectedWireCount})`);
        for (const b of res.blockers) console.log(`  [BLOCKER] ${b}`);
        for (const w of res.warnings) console.log(`  [WARN]    ${w}`);
      }
      if (!res.ok || (flags.strict && res.warnings.length > 0)) process.exitCode = 1;
    } else if (cmd === 'ses-to-plan') {
      if (!positional[1] || !flags.out) throw new Error('Usage: ses-to-plan <file.ses> --out <plan.json>');
      const layerNameToIndex = {};
      if (flags['layer-map']) {
        for (const pair of flags['layer-map'].split(',')) {
          const [k, v] = pair.split('=').map((s) => s.trim());
          if (k && v !== undefined) layerNameToIndex[k] = Number(v);
        }
      }
      const res = convertSesToPlan(positional[1], { layerNameToIndex });
      const absOut = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, `${JSON.stringify(res.plan, null, 2)}\n`, 'utf8');
      if (flags.json) console.log(JSON.stringify({ ...res, plan: undefined, out: absOut }, null, 2));
      else console.log(`Converted SES -> ${absOut} (${res.netCount} nets, ${res.totalLines} lines, ${res.totalVias} vias)`);
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
  } catch (err) {
    console.error(`[pcb-route] ${err.message}`);
    process.exit(1);
  }
}
