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
import { computeNetConnectivity } from './pcb-audit.mjs';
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

/**
 * Collapse collinear consecutive grid waypoints on the same layer.
 */
function simplifySegments(rawSegs) {
  const merged = [];
  for (const seg of rawSegs) {
    if (Math.hypot(seg.X2 - seg.X1, seg.Y2 - seg.Y1) < 1e-3) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.Layer === seg.Layer && Math.hypot(prev.X2 - seg.X1, prev.Y2 - seg.Y1) < 1e-3) {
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
          prev.X2 = seg.X2;
          prev.Y2 = seg.Y2;
          continue;
        }
      }
    }
    merged.push({ Layer: seg.Layer, X1: round3(seg.X1), Y1: round3(seg.Y1), X2: round3(seg.X2), Y2: round3(seg.Y2) });
  }
  return merged;
}

/**
 * Offline multi-layer octilinear A* router with PathFinder congestion rip-up-and-reroute.
 * Supports native ELLIPSE pads (or `--conservative-oval`), keepout regions, board outline,
 * existing/locked copper, and outputs `easyeda pcb plan-apply` JSON.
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
  const includeGnd = Boolean(opts.includeGnd);
  const preferHv = opts.preferHv !== false && numLayers >= 2;
  const protectBottom = opts.protectBottom !== false && model.copperLayers <= 2 && numLayers >= 2;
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

  // Determine target nets and missing connections (MST bridges between disconnected pad components)
  const conn = computeNetConnectivity(model);
  const padByRef = new Map(model.pads.map((p) => [p.ref, p]));
  const targetTasks = [];
  const targetNetSet = new Set();
  const skippedLockedNets = [];

  for (const nc of conn) {
    if (nc.padCount < 2) continue;
    if (ignoreNets.has(nc.net)) continue;
    if (!includeGnd && !requestedNets?.has(nc.net) && isGroundNet(nc.net)) continue;
    if (requestedNets && !requestedNets.has(nc.net)) continue;
    if (!rerouteAll && nc.connected) continue;

    // Build Prim MST across pad islands (or all individual pads if rerouteAll)
    const islands = rerouteAll
      ? model.pads.filter((p) => p.net === nc.net && !p.isNpMountHole).map((p) => [p])
      : nc.components.map((refs) => refs.map((r) => padByRef.get(r)).filter(Boolean)).filter((g) => g.length > 0);
    if (islands.length < 2) continue;

    const inTree = new Uint8Array(islands.length);
    inTree[0] = 1;
    const pairs = [];
    for (let k = 1; k < islands.length; k += 1) {
      let bestD = Infinity;
      let bestA = null;
      let bestB = null;
      let bestIdx = -1;
      for (let i = 0; i < islands.length; i += 1) {
        if (!inTree[i]) continue;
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
      pairs.push({ from: bestA, to: bestB, dist: bestD });
    }
    const isPwr = isPowerNet(nc.net);
    const width = isPwr ? widthPower : widthSignal;
    const existingLocked =
      model.copperLines.some((ln) => ln.net === nc.net && ln.locked) ||
      model.vias.some((v) => v.net === nc.net && v.locked);
    if (existingLocked && skipLocked) {
      skippedLockedNets.push(nc.net);
      limitations.push(
        `Skipped locked net "${nc.net}" (contains locked copper/via; preserves hand-routed/critical net — unlock or pass --allow-locked to include).`,
      );
      continue;
    }
    if (existingLocked) {
      limitations.push(
        `Net "${nc.net}" contains locked copper/via (--allow-locked); unlock before running easyeda pcb plan-apply.`,
      );
    }
    targetNetSet.add(nc.net);
    for (let pi = 0; pi < pairs.length; pi += 1) {
      targetTasks.push({
        taskId: `${nc.net}#${pi}`,
        net: nc.net,
        isPower: isPwr,
        width,
        from: pairs[pi].from,
        to: pairs[pi].to,
        dist: pairs[pi].dist,
      });
    }
  }

  // Sort: power first, then shortest-first for better routability
  targetTasks.sort((a, b) => {
    if (a.isPower !== b.isPower) return a.isPower ? -1 : 1;
    return a.dist - b.dist;
  });

  // Assign integer IDs to every net appearing on the board
  const netIdMap = new Map();
  let nextNetId = 1;
  const getNetId = (name) => {
    if (!name) return -2;
    if (!netIdMap.has(name)) netIdMap.set(name, nextNetId++);
    return netIdMap.get(name);
  };

  // Rasterize static obstacles
  const staticBlocked = new Uint8Array(totalCells); // outline / keepout
  const viaBlocked = new Uint8Array(planeSize);
  const staticOwner = new Int32Array(totalCells); // 0 = free, >0 = single netId, -2 = hard obstacle/conflict
  const padCoreOwner = new Int32Array(totalCells); // strictly inside a pad copper

  const halfWBase = widthSignal / 2;
  const outer = model.outline?.outer || null;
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

  const markOwner = (idx, nid) => {
    const cur = staticOwner[idx];
    if (cur === 0 || cur === nid) staticOwner[idx] = nid;
    else staticOwner[idx] = -2;
  };

  // Rasterize pads (with native exact ELLIPSE SDF!)
  for (const pad of model.pads) {
    const nid = pad.isNpMountHole ? -2 : getNetId(pad.net);
    const pb = padBBox(pad);
    if (!pb) continue;
    const infl = halfWBase + clearance + step * 0.25;
    const gx0 = toGx(pb.minX - Math.max(infl, viaR + clearance));
    const gx1 = toGx(pb.maxX + Math.max(infl, viaR + clearance));
    const gy0 = toGy(pb.minY - Math.max(infl, viaR + clearance));
    const gy1 = toGy(pb.maxY + Math.max(infl, viaR + clearance));
    const padLayers = [];
    for (let li = 0; li < numLayers; li += 1) {
      if (pad.isNpMountHole || layersOverlap(pad.layerId, signalLayerIds[li])) padLayers.push(li);
    }
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = sdfPadForRouter(wx, wy, pad, conservativeOval);
        if (d <= viaR + clearance * 0.75) {
          viaBlocked[gy * nx + gx] = 1;
        }
        if (d <= infl) {
          for (const li of padLayers) {
            const idx = cellIdx(li, gx, gy);
            markOwner(idx, nid);
            if (d <= 0.5 && nid > 0) padCoreOwner[idx] = nid;
          }
        }
      }
    }
  }

  // Rasterize existing copper lines & vias (kept as obstacles unless rerouteAll replaces that net)
  for (const ln of model.copperLines) {
    if (rerouteAll && targetNetSet.has(ln.net)) continue;
    const li = signalLayerIds.indexOf(ln.layerId);
    if (li === -1) continue;
    const nid = getNetId(ln.net);
    const infl = ln.width / 2 + halfWBase + clearance;
    const gx0 = toGx(Math.min(ln.x1, ln.x2) - Math.max(infl, viaR + clearance));
    const gx1 = toGx(Math.max(ln.x1, ln.x2) + Math.max(infl, viaR + clearance));
    const gy0 = toGy(Math.min(ln.y1, ln.y2) - Math.max(infl, viaR + clearance));
    const gy1 = toGy(Math.max(ln.y1, ln.y2) + Math.max(infl, viaR + clearance));
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = distPointToSegment(wx, wy, ln.x1, ln.y1, ln.x2, ln.y2);
        if (d <= ln.width / 2 + viaR + clearance * 0.75) viaBlocked[gy * nx + gx] = 1;
        if (d <= infl) markOwner(cellIdx(li, gx, gy), nid);
      }
    }
  }
  for (const v of model.vias) {
    if (rerouteAll && targetNetSet.has(v.net)) continue;
    const nid = getNetId(v.net);
    const infl = v.viaDiameter / 2 + halfWBase + clearance;
    const rMax = Math.max(infl, v.viaDiameter / 2 + viaR + clearance);
    const gx0 = toGx(v.x - rMax);
    const gx1 = toGx(v.x + rMax);
    const gy0 = toGy(v.y - rMax);
    const gy1 = toGy(v.y + rMax);
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const wy = toWy(gy);
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const wx = toWx(gx);
        const d = Math.hypot(wx - v.x, wy - v.y);
        if (d <= v.viaDiameter / 2 + viaR + clearance) viaBlocked[gy * nx + gx] = 1;
        if (d <= infl) {
          for (let li = 0; li < numLayers; li += 1) markOwner(cellIdx(li, gx, gy), nid);
        }
      }
    }
  }

  // Helper: pick best valid starting/ending grid cells for a pad
  const padEntryCells = (pad, nid) => {
    const allowedLayers = [];
    for (let li = 0; li < numLayers; li += 1) {
      if (pad.isThroughHole || layersOverlap(pad.layerId, signalLayerIds[li])) allowedLayers.push(li);
    }
    if (allowedLayers.length === 0) allowedLayers.push(0);
    const cx = toGx(pad.x);
    const cy = toGy(pad.y);
    const out = [];
    for (const li of allowedLayers) {
      let best = null;
      let bestD = Infinity;
      for (let dy = -3; dy <= 3; dy += 1) {
        const gy = cy + dy;
        if (gy < 0 || gy >= ny) continue;
        for (let dx = -3; dx <= 3; dx += 1) {
          const gx = cx + dx;
          if (gx < 0 || gx >= nx) continue;
          const idx = cellIdx(li, gx, gy);
          if (staticBlocked[idx]) continue;
          const own = staticOwner[idx];
          const core = padCoreOwner[idx];
          if (core === nid || own === 0 || own === nid) {
            const d = Math.hypot(toWx(gx) - pad.x, toWy(gy) - pad.y);
            if (d < bestD) {
              bestD = d;
              best = idx;
            }
          }
        }
      }
      if (best !== null) out.push(best);
      else out.push(cellIdx(li, cx, cy)); // allow stepping directly out of pad center
    }
    return out;
  };

  // PathFinder congestion state
  const historyCost = new Float32Array(totalCells);
  const netCellCounts = new Map(); // cellIdx -> Map(nid -> count)
  const totalOcc = new Int16Array(totalCells);
  const signalKernel = buildDiskKernel(widthSignal + clearance, step);
  const powerKernel = buildDiskKernel(widthPower + clearance, step);
  const viaKernel = buildDiskKernel(viaOd + clearance, step);

  const stampCell = (idx, nid, delta) => {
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

  const otherNetCountAt = (idx, nid) => {
    if (totalOcc[idx] <= 0) return 0;
    const m = netCellCounts.get(idx);
    if (!m) return 0;
    return totalOcc[idx] - (m.get(nid) || 0);
  };

  const applyRouteStamp = (route, nid, delta) => {
    if (!route || !route.stamped) return;
    for (const idx of route.stamped) stampCell(idx, nid, delta);
  };

  const buildStampedSet = (pathCells, width) => {
    const kern = width >= widthPower ? powerKernel : signalKernel;
    const s = new Set();
    for (let i = 0; i < pathCells.length; i += 1) {
      const c = pathCells[i];
      const li = Math.floor(c / planeSize);
      const rem = c - li * planeSize;
      const gy = Math.floor(rem / nx);
      const gx = rem - gy * nx;
      const isVia = i > 0 && Math.floor(pathCells[i - 1] / planeSize) !== li;
      const useK = isVia ? viaKernel : kern;
      if (isVia) {
        for (let l = 0; l < numLayers; l += 1) {
          for (const [dx, dy] of useK) {
            const x = gx + dx;
            const y = gy + dy;
            if (x >= 0 && x < nx && y >= 0 && y < ny) s.add(cellIdx(l, x, y));
          }
        }
      } else {
        for (const [dx, dy] of useK) {
          const x = gx + dx;
          const y = gy + dy;
          if (x >= 0 && x < nx && y >= 0 && y < ny) s.add(cellIdx(li, x, y));
        }
      }
    }
    return s;
  };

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

  // Reusable A* buffers
  const gScore = new Float32Array(totalCells);
  const parent = new Int32Array(totalCells);
  const parentDir = new Int8Array(totalCells);
  const stamp = new Int32Array(totalCells);
  const closed = new Int32Array(totalCells);
  let stampTick = 1;

  const routeTask = (task, presentPenalty, allowCongestion, useAesthetics = true) => {
    const nid = getNetId(task.net);
    const starts = padEntryCells(task.from, nid);
    const goals = new Set(padEntryCells(task.to, nid));
    const startSet = new Set(starts);
    const goalGx = toGx(task.to.x);
    const goalGy = toGy(task.to.y);

    stampTick += 1;
    const tick = stampTick;
    const heap = new MinHeap();
    for (const s of starts) {
      stamp[s] = tick;
      gScore[s] = 0;
      parent[s] = -1;
      parentDir[s] = -1;
      const rem = s % planeSize;
      const sy = Math.floor(rem / nx);
      const sx = rem - sy * nx;
      const dx = Math.abs(sx - goalGx);
      const dy = Math.abs(sy - goalGy);
      const h = (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * step;
      heap.push(s, h);
    }

    let expanded = 0;
    let found = -1;
    const extraWidthPad = task.isPower && task.width > widthSignal ? Math.max(0, (task.width - widthSignal) / 2) : 0;

    while (heap.size > 0 && expanded < maxStates) {
      const cur = heap.pop();
      if (closed[cur] === tick) continue;
      closed[cur] = tick;
      if (goals.has(cur)) {
        found = cur;
        break;
      }
      expanded += 1;
      const li = Math.floor(cur / planeSize);
      const rem = cur - li * planeSize;
      const gy = Math.floor(rem / nx);
      const gx = rem - gy * nx;
      const curG = gScore[cur];
      const pDir = parentDir[cur];

      // 8 planar neighbors
      for (let di = 0; di < 8; di += 1) {
        const [dx, dy, moveCost] = DIRS[di];
        const ngx = gx + dx;
        const ngy = gy + dy;
        if (ngx < 0 || ngx >= nx || ngy < 0 || ngy >= ny) continue;
        const nIdx = cellIdx(li, ngx, ngy);
        const isEndpoint = goals.has(nIdx) || startSet.has(nIdx);
        if (!isEndpoint) {
          if (staticBlocked[nIdx]) continue;
          const own = staticOwner[nIdx];
          if (own !== 0 && own !== nid && padCoreOwner[nIdx] !== nid) continue;
          // Prevent clipping corners diagonally between two hard-blocked cardinal neighbors
          if (di >= 4) {
            const c1 = cellIdx(li, gx + dx, gy);
            const c2 = cellIdx(li, gx, gy + dy);
            const b1 = staticBlocked[c1] || (staticOwner[c1] !== 0 && staticOwner[c1] !== nid);
            const b2 = staticBlocked[c2] || (staticOwner[c2] !== 0 && staticOwner[c2] !== nid);
            if (b1 && b2) continue;
          }
          // Extra clearance check for wider power traces
          if (extraWidthPad >= step * 0.6) {
            const perp = cellIdx(li, Math.max(0, Math.min(nx - 1, ngx - dy)), Math.max(0, Math.min(ny - 1, ngy + dx)));
            if (staticOwner[perp] !== 0 && staticOwner[perp] !== nid && padCoreOwner[nIdx] !== nid) continue;
          }
        }
        const other = isEndpoint ? 0 : otherNetCountAt(nIdx, nid);
        if (!allowCongestion && other > 0) continue;
        // Master aesthetic costs (gentle tie-breakers so P0 routability always beats P7 aesthetics):
        // penalize bends, penalize rapid reversing jogs (staircases), gently prefer H/V layers,
        // and gently protect 2L Bottom GND plane from long cuts.
        const isBend = pDir !== -1 && pDir !== di && pDir < 8;
        const bendCost = isBend ? (useAesthetics ? 5.0 : 2.0) : 0;
        let jogPenalty = 0;
        if (useAesthetics && isBend && parent[cur] !== -1) {
          const ppDir = parentDir[parent[cur]];
          if (ppDir === di) jogPenalty = 6.0; // rapid 1-step staircase back to same heading
        }
        let layerBias = 0;
        if (useAesthetics && preferHv && di < 4) {
          const isHoriz = dx !== 0;
          const prefersHoriz = li % 2 === 0; // Top favors H, Bottom/In1 favors V
          if (isHoriz !== prefersHoriz) layerBias = step * 0.05;
        }
        const botPenalty = useAesthetics && protectBottom && signalLayerIds[li] === 2 ? moveCost * 0.06 : 0;
        const congCost = other > 0 ? (1 + historyCost[nIdx]) * (1 + presentPenalty * other) * step * 3 : 0;
        const candG = curG + moveCost + bendCost + jogPenalty + layerBias + botPenalty + congCost;
        if (stamp[nIdx] !== tick || candG < gScore[nIdx]) {
          stamp[nIdx] = tick;
          gScore[nIdx] = candG;
          parent[nIdx] = cur;
          parentDir[nIdx] = di;
          const hdx = Math.abs(ngx - goalGx);
          const hdy = Math.abs(ngy - goalGy);
          const h = (Math.max(hdx, hdy) + (Math.SQRT2 - 1) * Math.min(hdx, hdy)) * step;
          heap.push(nIdx, candG + h * 1.05);
        }
      }

      // Via transitions to other signal layers
      if (numLayers > 1 && !viaBlocked[gy * nx + gx] && !startSet.has(cur) && !goals.has(cur)) {
        for (let nli = 0; nli < numLayers; nli += 1) {
          if (nli === li) continue;
          const nIdx = cellIdx(nli, gx, gy);
          if (staticBlocked[nIdx]) continue;
          const own = staticOwner[nIdx];
          if (own !== 0 && own !== nid) continue;
          const other = otherNetCountAt(nIdx, nid);
          if (!allowCongestion && other > 0) continue;
          const congCost = other > 0 ? (1 + historyCost[nIdx]) * (1 + presentPenalty * other) * viaCost : 0;
          const candG = curG + viaCost + congCost;
          if (stamp[nIdx] !== tick || candG < gScore[nIdx]) {
            stamp[nIdx] = tick;
            gScore[nIdx] = candG;
            parent[nIdx] = cur;
            parentDir[nIdx] = 8;
            const hdx = Math.abs(gx - goalGx);
            const hdy = Math.abs(gy - goalGy);
            const h = (Math.max(hdx, hdy) + (Math.SQRT2 - 1) * Math.min(hdx, hdy)) * step;
            heap.push(nIdx, candG + h * 1.05);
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
    return { cells, stamped: buildStampedSet(cells, task.width), expanded };
  };

  const taskRoutes = new Map();
  let passesUsed = 0;

  for (let pass = 1; pass <= maxPasses; pass += 1) {
    passesUsed = pass;
    const allowCong = pass < maxPasses;
    const presentPenalty = pass * 1.5;
    let conflictsInPass = 0;

    for (const task of targetTasks) {
      const nid = getNetId(task.net);
      const prev = taskRoutes.get(task.taskId);
      if (pass > 1 && prev) {
        // Keep clean routes on later passes; only rip up conflicted or failed routes
        let hasConflict = false;
        for (const idx of prev.stamped) {
          if (otherNetCountAt(idx, nid) > 0) {
            hasConflict = true;
            break;
          }
        }
        if (!hasConflict) continue;
        applyRouteStamp(prev, nid, -1);
        taskRoutes.delete(task.taskId);
      }
      const useAesth = pass <= Math.max(1, maxPasses - 2);
      let res = routeTask(task, presentPenalty, allowCong, useAesth);
      if (!res && useAesth) {
        // P0 routability > P7 aesthetics: relax layer/bottom bias if a task cannot route
        res = routeTask(task, presentPenalty, allowCong, false);
      }
      if (res) {
        taskRoutes.set(task.taskId, res);
        applyRouteStamp(res, nid, 1);
      }
    }

    // Update PathFinder history on congested cells
    for (const [idx, m] of netCellCounts.entries()) {
      if (m.size > 1) {
        conflictsInPass += 1;
        historyCost[idx] += 5.0;
      }
    }
    if (conflictsInPass === 0 && taskRoutes.size === targetTasks.length) break;
  }

  // Final strict safety sweep: if any net pair still shares a cell, greedily drop only the
  // most-conflicting net until zero conflicts remain (and retry cleanly once without bias).
  while (true) {
    const counts = new Map();
    for (const m of netCellCounts.values()) {
      if (m.size <= 1) continue;
      for (const nid of m.keys()) counts.set(nid, (counts.get(nid) || 0) + 1);
    }
    if (counts.size === 0) break;
    const worstNid = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    for (const task of targetTasks) {
      if (getNetId(task.net) === worstNid) {
        const prev = taskRoutes.get(task.taskId);
        if (prev) {
          applyRouteStamp(prev, worstNid, -1);
          taskRoutes.delete(task.taskId);
        }
      }
    }
  }
  // Retry any currently-unrouted task strictly collision-free (no aesthetic bias)
  for (const task of targetTasks) {
    if (taskRoutes.has(task.taskId)) continue;
    const nid = getNetId(task.net);
    const res = routeTask(task, 0, false, false);
    if (res) {
      taskRoutes.set(task.taskId, res);
      applyRouteStamp(res, nid, 1);
    }
  }
  const conflictedNets = new Set();
  for (const m of netCellCounts.values()) {
    if (m.size > 1) {
      for (const nid of m.keys()) conflictedNets.add(nid);
    }
  }

  // Assemble `easyeda pcb plan-apply` JSON grouped by net
  const planByNet = new Map();
  for (const task of targetTasks) {
    if (!planByNet.has(task.net)) {
      planByNet.set(task.net, {
        net: task.net,
        width: round2(task.width),
        lines: [],
        vias: [],
        failed: false,
        _viaSet: new Set(),
      });
    }
    const entry = planByNet.get(task.net);
    const nid = getNetId(task.net);
    const route = taskRoutes.get(task.taskId);
    if (!route || conflictedNets.has(nid)) {
      entry.failed = true;
      continue;
    }
    const rawSegs = [];
    const decode = (idx) => {
      const li = Math.floor(idx / planeSize);
      const rem = idx - li * planeSize;
      const gy = Math.floor(rem / nx);
      const gx = rem - gy * nx;
      return { li, x: toWx(gx), y: toWy(gy) };
    };
    const first = decode(route.cells[0]);
    const pushOrthStub = (li, pad, gxPt, padFirst) => {
      const dx = Math.abs(gxPt.x - pad.x);
      const dy = Math.abs(gxPt.y - pad.y);
      if (dx <= 0.1 && dy <= 0.1) return;
      // Exit rectangular SMD pads straight along their longer axis instead of diagonally
      const isRectSmd = !pad.isThroughHole && (pad.shapeType === 'RECT' || pad.shapeType === 'ROUNDRECT');
      if (isRectSmd && dx > 0.5 && dy > 0.5) {
        const horizPad = (pad.angle === 90 || pad.angle === 270) ? pad.height >= pad.width : pad.width >= pad.height;
        const midX = horizPad ? gxPt.x : pad.x;
        const midY = horizPad ? pad.y : gxPt.y;
        if (padFirst) {
          rawSegs.push({ Layer: li, X1: pad.x, Y1: pad.y, X2: midX, Y2: midY });
          rawSegs.push({ Layer: li, X1: midX, Y1: midY, X2: gxPt.x, Y2: gxPt.y });
        } else {
          rawSegs.push({ Layer: li, X1: gxPt.x, Y1: gxPt.y, X2: midX, Y2: midY });
          rawSegs.push({ Layer: li, X1: midX, Y1: midY, X2: pad.x, Y2: pad.y });
        }
      } else if (padFirst) {
        rawSegs.push({ Layer: li, X1: pad.x, Y1: pad.y, X2: gxPt.x, Y2: gxPt.y });
      } else {
        rawSegs.push({ Layer: li, X1: gxPt.x, Y1: gxPt.y, X2: pad.x, Y2: pad.y });
      }
    };
    pushOrthStub(first.li, task.from, first, true);
    for (let i = 1; i < route.cells.length; i += 1) {
      const a = decode(route.cells[i - 1]);
      const b = decode(route.cells[i]);
      if (a.li !== b.li) {
        const vk = `${round2(a.x)},${round2(a.y)}`;
        if (!entry._viaSet.has(vk)) {
          entry._viaSet.add(vk);
          entry.vias.push([round3(a.x), round3(a.y)]);
        }
      } else {
        rawSegs.push({ Layer: a.li, X1: a.x, Y1: a.y, X2: b.x, Y2: b.y });
      }
    }
    const last = decode(route.cells[route.cells.length - 1]);
    pushOrthStub(last.li, task.to, last, false);
    entry.lines.push(...simplifySegments(rawSegs));
  }

  // If incremental (not rerouteAll), retain existing copper lines/vias for routed nets so `plan-apply` keeps them
  const plan = [];
  let routedNets = 0;
  let failedNets = 0;
  let totalNewLines = 0;
  let totalNewVias = 0;
  let totalLengthMil = 0;

  for (const entry of planByNet.values()) {
    delete entry._viaSet;
    if (entry.failed) {
      entry.lines = [];
      entry.vias = [];
      failedNets += 1;
    } else {
      routedNets += 1;
      totalNewLines += entry.lines.length;
      totalNewVias += entry.vias.length;
      for (const ln of entry.lines) totalLengthMil += Math.hypot(ln.X2 - ln.X1, ln.Y2 - ln.Y1);
      if (!rerouteAll) {
        // Prepend existing segments on this net so plan-apply replacement does not erase them
        for (const oldLn of model.copperLines) {
          if (oldLn.net !== entry.net) continue;
          const li = signalLayerIds.indexOf(oldLn.layerId);
          if (li === -1) continue;
          entry.lines.unshift({ Layer: li, X1: round3(oldLn.x1), Y1: round3(oldLn.y1), X2: round3(oldLn.x2), Y2: round3(oldLn.y2) });
        }
        for (const oldV of model.vias) {
          if (oldV.net !== entry.net) continue;
          entry.vias.unshift([round3(oldV.x), round3(oldV.y)]);
        }
      }
    }
    plan.push(entry);
  }

  const report = {
    schemaVersion: 1,
    engine: 'pcb-route-octilinear-astar',
    generatedAt: new Date().toISOString(),
    source: model.file,
    layerMap: layerMapStr,
    signalLayerIds,
    parameters: { stepMil: step, widthSignal, widthPower, clearanceMil: clearance, viaDrillMil: viaDrill, viaOdMil: viaOd, viaCost, passesUsed, maxPasses, conservativeOval, preferHv, protectBottom, skipLocked },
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
  return { plan, report };
}

export function buildPlanInvokeScript(plan, { signalLayerIds = [1, 2], viaDrillMil = 12, viaOdMil = 24 } = {}) {
  return `// Auto-generated by scripts/pcb-route.mjs (JLCEDA Pro 4.1 fallback writer)
// Prefer: easyeda pcb plan-apply --plan <plan.json> --layer-map "${signalLayerIds.map((l, i) => `${i}=${l}`).join(',')}" --project-uuid <uuid>
// After applying, ALWAYS run save -> doc reload -> pour-rebuild -> doc reload -> pcb drc.
const PLAN = ${JSON.stringify(plan, null, 2)};
const LAYER_MAP = ${JSON.stringify(signalLayerIds)};
let createdLines = 0;
let createdVias = 0;
for (const entry of PLAN) {
  if (entry.failed) continue;
  for (const ln of entry.lines || []) {
    const layerId = LAYER_MAP[ln.Layer] ?? 1;
    await eda.pcb_PrimitiveLine.create(entry.net, layerId, ln.X1, ln.Y1, ln.X2, ln.Y2, entry.width);
    createdLines += 1;
  }
  for (const [vx, vy] of entry.vias || []) {
    await eda.pcb_PrimitiveVia.create(entry.net, vx, vy, ${viaDrillMil}, ${viaOdMil});
    createdVias += 1;
  }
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
  const boolFlags = new Set(['json', 'help', 'include-gnd', 'reroute-all', 'allow-locked', 'conservative-oval', 'strict', 'no-prefer-hv', 'no-protect-bottom']);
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
  --allow-locked                   Include nets with locked copper/vias (skipped by default so plan-apply stays safe)
  --include-gnd                    Include GND-like nets (excluded by default; prefer pour + stitch vias)
  --reroute-all           Reroute target nets from scratch (default: bridge unrouted islands only)
  --layers 1,2            Comma-separated EasyEDA copper layer IDs (default: all enabled non-plane layers)
  --step-mil <N>          Grid step in mil (default 10; auto-widens if grid exceeds budget)
  --width-mil <N>         Signal track width in mil (default max(rule, 6))
  --power-width-mil <N>   Power track width in mil (default max(signal, 16))
  --clearance-mil <N>     Minimum track-to-copper clearance in mil (default max(rule, 6))
  --via-cost <N>          Via penalty in equivalent mil (default max(50, 4*viaOd))
  --passes <N>            Max PathFinder rip-up-and-reroute passes (default 5)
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
          if (typeof dp?.positive === 'string' && dp.positive.trim()) ignoredCriticalNets.push(dp.positive.trim());
          if (typeof dp?.negative === 'string' && dp.negative.trim()) ignoredCriticalNets.push(dp.negative.trim());
        }
      }
      const mergedIgnore = [...new Set([...ignoreList, ...ignoredCriticalNets])];
      const model = loadPcbModel(positional[1]);
      const { plan, report } = solveRouting(model, {
        nets: flags.nets ? flags.nets.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        ignoreNets: mergedIgnore.length > 0 ? mergedIgnore : undefined,
        includeGnd: Boolean(flags['include-gnd']),
        rerouteAll: Boolean(flags['reroute-all']),
        skipLocked: !flags['allow-locked'],
        layers: flags.layers ? flags.layers.split(',').map((s) => Number(s.trim())).filter(Number.isFinite) : undefined,
        stepMil: flags['step-mil'] ? Number(flags['step-mil']) : undefined,
        widthMil: flags['width-mil'] ? Number(flags['width-mil']) : undefined,
        powerWidthMil: flags['power-width-mil'] ? Number(flags['power-width-mil']) : undefined,
        clearanceMil: flags['clearance-mil'] ? Number(flags['clearance-mil']) : undefined,
        viaCost: flags['via-cost'] ? Number(flags['via-cost']) : undefined,
        passes: flags.passes ? Number(flags.passes) : undefined,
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
      fs.writeFileSync(absOut, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
      const repPath = path.resolve(flags.report || `${absOut}.report.json`);
      fs.writeFileSync(repPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      if (flags['emit-invoke']) {
        const js = buildPlanInvokeScript(plan, {
          signalLayerIds: report.signalLayerIds,
          viaDrillMil: report.parameters.viaDrillMil,
          viaOdMil: report.parameters.viaOdMil,
        });
        fs.writeFileSync(path.resolve(flags['emit-invoke']), js, 'utf8');
      }
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`Routed ${report.summary.routedNets}/${report.summary.targetNets} net(s) (failed=${report.summary.failedNets}, newLines=${report.summary.newLines}, newVias=${report.summary.newVias}, newLen=${report.summary.newLengthMm} mm, step=${report.parameters.stepMil} mil, passes=${report.parameters.passesUsed})`);
        console.log(`  Plan:      ${absOut}`);
        console.log(`  Layer map: --layer-map "${report.layerMap}"`);
        if (report.skippedLockedNets?.length > 0) console.log(`  Locked:    skipped ${report.skippedLockedNets.join(', ')}`);
        if (report.ignoredCriticalNets?.length > 0) console.log(`  Critical:  ignored ${report.ignoredCriticalNets.join(', ')}`);
        if (report.failedNetNames.length > 0) console.log(`  Failed:    ${report.failedNetNames.join(', ')}`);
      }
      if (report.summary.failedNets > 0) process.exitCode = 2;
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
