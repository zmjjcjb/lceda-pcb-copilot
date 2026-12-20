#!/usr/bin/env node
/**
 * Deep deterministic PCB static auditor & metric extractor for JLCEDA Pro `.epcb2`.
 *
 * Complements — never replaces — native JLCEDA Pro PCB DRC (`pcb drc`) and `easyeda pcb check`.
 * Consumed by `eprj3-audit.mjs` and `pcb-trials.mjs`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EPS,
  MM_PER_MIL,
  distPointToPolyline,
  distPointToSegment,
  extractPcbModelFromSections,
  isGroundNet,
  isPowerNet,
  layersOverlap,
  loadPcbModel,
  milToMm,
  padBBox,
  pointInPolygon,
  pointInRingSet,
  round2,
  round3,
  sdfPointToPad,
} from './pcb-model.mjs';

class UnionFind {
  constructor(n) {
    this.p = Array.from({ length: n }, (_, i) => i);
    this.r = new Uint8Array(n);
  }
  find(x) {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]];
      x = this.p[x];
    }
    return x;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.r[ra] < this.r[rb]) this.p[ra] = rb;
    else if (this.r[ra] > this.r[rb]) this.p[rb] = ra;
    else {
      this.p[rb] = ra;
      this.r[ra] += 1;
    }
  }
}

function estimateSilkBox(st) {
  const str = String(st.text || '').trim();
  const h = (Number(st.fontSize) || 30) * 0.92;
  let units = 0;
  for (const ch of str) units += ch.charCodeAt(0) > 127 ? 0.95 : 0.54;
  const w = Math.max(units * (Number(st.fontSize) || 30), h * 0.6);
  const orig = String(st.origin || 'LEFT_BOTTOM').toUpperCase();
  let x0 = st.x;
  let y0 = st.y;
  if (orig.includes('CENTER')) x0 = st.x - w / 2;
  else if (orig.includes('RIGHT')) x0 = st.x - w;
  if (orig.includes('TOP')) y0 = st.y - h;
  else if (orig.includes('MIDDLE')) y0 = st.y - h / 2;
  return { minX: x0, minY: y0, maxX: x0 + w, maxY: y0 + h };
}

function boxesIntersect(a, b, shrink = 0) {
  return (
    a.minX + shrink < b.maxX - shrink &&
    a.maxX - shrink > b.minX + shrink &&
    a.minY + shrink < b.maxY - shrink &&
    a.maxY - shrink > b.minY + shrink
  );
}

function orientation(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsIntersect(a, b) {
  const ab1 = orientation(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const ab2 = orientation(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const cd1 = orientation(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const cd2 = orientation(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const eps = 1e-7;
  return (ab1 > eps && ab2 < -eps || ab1 < -eps && ab2 > eps) &&
    (cd1 > eps && cd2 < -eps || cd1 < -eps && cd2 > eps) ||
    Math.abs(ab1) <= eps && pointOnSegment(b.x1, b.y1, a) ||
    Math.abs(ab2) <= eps && pointOnSegment(b.x2, b.y2, a) ||
    Math.abs(cd1) <= eps && pointOnSegment(a.x1, a.y1, b) ||
    Math.abs(cd2) <= eps && pointOnSegment(a.x2, a.y2, b);
}

function pointOnSegment(px, py, seg) {
  return (
    px >= Math.min(seg.x1, seg.x2) - 1e-7 &&
    px <= Math.max(seg.x1, seg.x2) + 1e-7 &&
    py >= Math.min(seg.y1, seg.y2) - 1e-7 &&
    py <= Math.max(seg.y1, seg.y2) + 1e-7
  );
}

function segmentDistance(a, b) {
  if (segmentsIntersect(a, b)) return 0;
  return Math.min(
    distPointToSegment(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2),
    distPointToSegment(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2),
    distPointToSegment(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2),
    distPointToSegment(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2),
  );
}

function segmentPadGap(line, pad, margin = 0) {
  const pb = padBBox(pad);
  if (!pb) return Infinity;
  const padMargin = Math.max(0, Number(margin) || 0);
  const lb = {
    minX: Math.min(line.x1, line.x2) - line.width / 2 - padMargin,
    minY: Math.min(line.y1, line.y2) - line.width / 2 - padMargin,
    maxX: Math.max(line.x1, line.x2) + line.width / 2 + padMargin,
    maxY: Math.max(line.y1, line.y2) + line.width / 2 + padMargin,
  };
  if (!boxesIntersect(lb, pb, 0)) return Infinity;
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const lenSq = dx * dx + dy * dy;
  const ts = [0, 0.25, 0.5, 0.75, 1];
  if (lenSq > 1e-9) {
    ts.push(((pad.x - line.x1) * dx + (pad.y - line.y1) * dy) / lenSq);
    for (const [x, y] of [[pb.minX, pb.minY], [pb.minX, pb.maxY], [pb.maxX, pb.minY], [pb.maxX, pb.maxY]]) {
      ts.push(((x - line.x1) * dx + (y - line.y1) * dy) / lenSq);
    }
    for (const x of [pb.minX, pb.maxX]) {
      if (Math.abs(dx) > 1e-9) ts.push((x - line.x1) / dx);
    }
    for (const y of [pb.minY, pb.maxY]) {
      if (Math.abs(dy) > 1e-9) ts.push((y - line.y1) / dy);
    }
  }
  let best = Infinity;
  for (const rawT of ts) {
    const t = Math.max(0, Math.min(1, rawT));
    const x = line.x1 + dx * t;
    const y = line.y1 + dy * t;
    best = Math.min(best, sdfPointToPad(x, y, pad));
  }
  return best - line.width / 2;
}

/**
 * Sample two pads conservatively to verify whether their real copper shapes overlap
 * (handles ELLIPSE, OVAL, RECT, ROUNDRECT, POLYGON without naive-bbox false positives).
 */
function padsCopperOverlap(a, b) {
  const ba = padBBox(a);
  const bb = padBBox(b);
  if (!ba || !bb || !boxesIntersect(ba, bb, 0.5)) return false;
  if (sdfPointToPad(a.x, a.y, b) < -0.5 || sdfPointToPad(b.x, b.y, a) < -0.5) return true;
  const ix0 = Math.max(ba.minX, bb.minX);
  const iy0 = Math.max(ba.minY, bb.minY);
  const ix1 = Math.min(ba.maxX, bb.maxX);
  const iy1 = Math.min(ba.maxY, bb.maxY);
  const steps = 5;
  for (let i = 0; i <= steps; i += 1) {
    const x = ix0 + ((ix1 - ix0) * i) / steps;
    for (let j = 0; j <= steps; j += 1) {
      const y = iy0 + ((iy1 - iy0) * j) / steps;
      if (sdfPointToPad(x, y, a) < -0.5 && sdfPointToPad(x, y, b) < -0.5) return true;
    }
  }
  return false;
}

function boxGap(a, b) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

function boxesOverlapDepth(a, b) {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > 0 && oy > 0 ? Math.min(ox, oy) : 0;
}

function samplePadPerimeter(pad) {
  if (pad.shapeType === 'POLYGON' && Array.isArray(pad.polygon) && pad.polygon.length >= 3) {
    const pts = [];
    for (let i = 0; i < pad.polygon.length; i += 1) {
      const p0 = pad.polygon[i];
      const p1 = pad.polygon[(i + 1) % pad.polygon.length];
      pts.push([p0[0], p0[1]]);
      pts.push([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2]);
    }
    return pts;
  }
  const hw = (Number(pad.width) || 0) / 2;
  const hh = (Number(pad.height) || 0) / 2;
  const rad = ((Number(pad.angle) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toWorld = (lx, ly) => [pad.x + lx * cos - ly * sin, pad.y + lx * sin + ly * cos];
  const pts = [];
  if (pad.shapeType === 'ELLIPSE' || pad.shapeType === 'OVAL') {
    for (let k = 0; k < 16; k += 1) {
      const th = (Math.PI * 2 * k) / 16;
      pts.push(toWorld(hw * Math.cos(th), hh * Math.sin(th)));
    }
    return pts;
  }
  // RECT / ROUNDRECT / default: 4 corners + 4 midpoints + 8 quarter-edge points (16 total)
  const fracs = [-1, -0.5, 0, 0.5];
  for (const f of fracs) pts.push(toWorld(hw * f, -hh));
  for (const f of fracs) pts.push(toWorld(hw, hh * f));
  for (const f of fracs) pts.push(toWorld(hw * -f, hh));
  for (const f of fracs) pts.push(toWorld(-hw, hh * -f));
  return pts;
}

function padsCopperGap(a, b) {
  const ba = padBBox(a);
  const bb = padBBox(b);
  if (!ba || !bb) return Infinity;
  if (padsCopperOverlap(a, b)) return 0;
  const isAxisRect = (p) => p.shapeType === 'RECT' && Math.abs(((Number(p.angle) || 0) % 90)) < 0.5;
  if (isAxisRect(a) && isAxisRect(b)) return boxGap(ba, bb);
  let best = Infinity;
  for (const [x, y] of samplePadPerimeter(a)) {
    const d = sdfPointToPad(x, y, b);
    if (d < best) best = d;
  }
  for (const [x, y] of samplePadPerimeter(b)) {
    const d = sdfPointToPad(x, y, a);
    if (d < best) best = d;
  }
  return Math.max(0, best);
}

function compBodyBBox(comp) {
  let minX = comp.bbox ? comp.bbox.minX : Infinity;
  let minY = comp.bbox ? comp.bbox.minY : Infinity;
  let maxX = comp.bbox ? comp.bbox.maxX : -Infinity;
  let maxY = comp.bbox ? comp.bbox.maxY : -Infinity;
  for (const sp of comp.silkPolys || []) {
    for (const [x, y] of sp.points || []) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function padDistanceEdge(a, b) {
  const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
  const ra = Math.min(a.width, a.height) / 2;
  const rb = Math.min(b.width, b.height) / 2;
  return Math.max(0, centerDist - ra - rb);
}

function isDecouplingCap(comp) {
  if (!/^C\d+/i.test(comp.designator)) return false;
  if (comp.pads.length !== 2) return false;
  if (comp.addIntoBom === false) return false;
  const n0 = comp.pads[0].net;
  const n1 = comp.pads[1].net;
  if (!n0 || !n1) return false;
  const isPwrGnd = (isPowerNet(n0) && isGroundNet(n1)) || (isPowerNet(n1) && isGroundNet(n0));
  if (!isPwrGnd) return false;
  const text = `${comp.value} ${comp.name} ${comp.deviceTitle} ${comp.footprintTitle}`.toUpperCase();
  // Exclude bulk reservoir/electrolytic/tantalum caps (sit near power entry/switches/LDOs, not 3 mm IC bypass)
  if (/(10UF|22UF|47UF|100UF|220UF|470UF|1000UF|ELECTROLYTIC|RADIAL)/.test(text)) return false;
  return true;
}

function isActiveIc(comp) {
  if (/^(U|IC)\d+/i.test(comp.designator) && comp.pads.length >= 4) return true;
  // Also recognize plug-in MCU modules on headers (e.g. ProMicro/ESP32) only when >= 12 pads and labeled module/MCU
  const text = `${comp.deviceTitle} ${comp.footprintTitle} ${comp.name}`.toUpperCase();
  if (comp.pads.length >= 12 && /(MCU|NRF52|ESP32|STM32|RP2040|PROMICRO|ATMEGA|AT32|MODULE)/.test(text)) return true;
  return false;
}

function inferDiffPairs(model) {
  const pairs = new Map();
  // 1. Explicit JLCEDA NET.differentialName
  for (const [name, info] of model.nets.entries()) {
    if (info.differentialName) {
      if (!pairs.has(info.differentialName)) pairs.set(info.differentialName, { name: info.differentialName, pos: null, neg: null, explicit: true });
      const entry = pairs.get(info.differentialName);
      if (info.isPositiveNet || /(_DP|_P|\+)$/i.test(name)) entry.pos = name;
      else entry.neg = name;
    }
  }
  // 2. Conservative suffix match (X_DP/X_DM, X_P/X_N, X+/X-)
  const netNames = new Set(model.nets.keys());
  for (const p of model.pads) if (p.net) netNames.add(p.net);
  const used = new Set([...pairs.values()].flatMap((x) => [x.pos, x.neg]).filter(Boolean));
  const patterns = [
    [/^(.+)_DP$/i, '$1_DM'],
    [/^(.+)_D\+$/i, '$1_D-'],
    [/^(.+)_P$/i, '$1_N'],
    [/^(.+)\+$/, '$1-'],
  ];
  for (const n of [...netNames].sort()) {
    if (used.has(n) || isPowerNet(n) || isGroundNet(n)) continue;
    for (const [re, rep] of patterns) {
      const m = n.match(re);
      if (!m) continue;
      const mate = n.replace(re, rep);
      if (netNames.has(mate) && !used.has(mate)) {
        const key = m[1];
        if (!pairs.has(key)) pairs.set(key, { name: key, pos: n, neg: mate, explicit: false });
        used.add(n);
        used.add(mate);
        break;
      }
    }
  }
  return [...pairs.values()].filter((p) => p.pos && p.neg);
}

/**
 * Compute per-net pad connectivity via Union-Find across PADs, LINEs, VIAs, POURED/POUR fills, and LAYER_FILL planes.
 */
export function computeNetConnectivity(model) {
  const byNet = new Map();
  const ensure = (net) => {
    if (!byNet.has(net)) byNet.set(net, { pads: [], lines: [], vias: [], planes: [] });
    return byNet.get(net);
  };
  for (const p of model.pads) {
    if (p.net && !p.isNpMountHole) ensure(p.net).pads.push(p);
  }
  const copperSegments = [...(model.copperLines || []), ...(model.pouredStrokes || [])];
  for (const ln of copperSegments) {
    if (ln.net) ensure(ln.net).lines.push(ln);
  }
  for (const v of model.vias) {
    if (v.net) ensure(v.net).vias.push(v);
  }
  const pouredIds = new Set(model.poured.map((pd) => pd.pourId));
  for (const pd of model.poured) {
    if (pd.net && pd.rings.length > 0 && pd.layerId !== null) {
      ensure(pd.net).planes.push({ layerId: pd.layerId, rings: pd.rings, kind: 'POURED' });
    }
  }
  // When a POUR has been materialized (POURED exists), also use its parent boundary rings
  // (excluding COPPER keepouts) for pad-to-pour thermal-relief membership, because POURED
  // strips out the clearance gap around the pad center and splits into multiple fragments.
  for (const pr of model.pours) {
    if (pr.net && pr.rings.length > 0 && pouredIds.has(pr.id)) {
      ensure(pr.net).planes.push({ layerId: pr.layerId, rings: pr.rings, kind: 'POUR_FILLED' });
    }
  }
  for (const lf of model.layerFills) {
    if (lf.net && lf.rings.length > 0) {
      ensure(lf.net).planes.push({ layerId: lf.layerId, rings: lf.rings, kind: 'PLANE' });
    }
  }

  const results = [];
  const tol = 1.5; // mil endpoint tolerance

  for (const [net, data] of [...byNet.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const { pads, lines, vias, planes } = data;
    let totalLenMil = 0;
    for (const ln of lines) totalLenMil += Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1);
    const lenMm = round3(totalLenMil * MM_PER_MIL);

    if (pads.length < 2) {
      results.push({
        net,
        padCount: pads.length,
        lineCount: lines.length,
        viaCount: vias.length,
        lengthMil: round2(totalLenMil),
        lengthMm: lenMm,
        components: pads.length === 1 ? [[pads[0].ref]] : [],
        breaks: 0,
        connected: true,
        hasPlaneOrPour: planes.length > 0,
      });
      continue;
    }

    // Node indices: [0..P-1] pads, [P..P+L-1] lines, [P+L..P+L+V-1] vias, [P+L+V..P+L+V+F-1] planes
    const P = pads.length;
    const L = lines.length;
    const V = vias.length;
    const F = planes.length;
    const uf = new UnionFind(P + L + V + F);

    const padIdx = (i) => i;
    const lineIdx = (i) => P + i;
    const viaIdx = (i) => P + L + i;
    const planeIdx = (i) => P + L + V + i;

    // Pad <-> Pad (touching same net)
    for (let i = 0; i < P; i += 1) {
      for (let j = i + 1; j < P; j += 1) {
        if (layersOverlap(pads[i].layerId, pads[j].layerId)) {
          if (sdfPointToPad(pads[i].x, pads[i].y, pads[j]) <= tol || sdfPointToPad(pads[j].x, pads[j].y, pads[i]) <= tol) {
            uf.union(padIdx(i), padIdx(j));
          }
        }
      }
    }

    // Line <-> Pad
    for (let li = 0; li < L; li += 1) {
      const ln = lines[li];
      for (let pi = 0; pi < P; pi += 1) {
        const pd = pads[pi];
        if (!layersOverlap(ln.layerId, pd.layerId)) continue;
        const padTol = tol + ln.width * 0.25;
        if (sdfPointToPad(ln.x1, ln.y1, pd) <= padTol || sdfPointToPad(ln.x2, ln.y2, pd) <= padTol) {
          uf.union(lineIdx(li), padIdx(pi));
        } else if (distPointToSegment(pd.x, pd.y, ln.x1, ln.y1, ln.x2, ln.y2) <= Math.min(pd.width, pd.height) / 2 + tol) {
          uf.union(lineIdx(li), padIdx(pi));
        }
      }
    }

    // Line <-> Line (same layer)
    for (let i = 0; i < L; i += 1) {
      const a = lines[i];
      for (let j = i + 1; j < L; j += 1) {
        const b = lines[j];
        if (a.layerId !== b.layerId) continue;
        const t = tol + Math.min(a.width, b.width) * 0.15;
        if (
          distPointToSegment(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2) <= t ||
          distPointToSegment(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2) <= t ||
          distPointToSegment(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2) <= t ||
          distPointToSegment(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2) <= t
        ) {
          uf.union(lineIdx(i), lineIdx(j));
        }
      }
    }

    // Via <-> Pad, Line, Via, Plane (through-hole vias bridge all copper layers)
    for (let vi = 0; vi < V; vi += 1) {
      const v = vias[vi];
      const vr = v.viaDiameter / 2 + tol;
      for (let pi = 0; pi < P; pi += 1) {
        if (sdfPointToPad(v.x, v.y, pads[pi]) <= vr) uf.union(viaIdx(vi), padIdx(pi));
      }
      for (let li = 0; li < L; li += 1) {
        const ln = lines[li];
        if (distPointToSegment(v.x, v.y, ln.x1, ln.y1, ln.x2, ln.y2) <= vr + ln.width * 0.25) {
          uf.union(viaIdx(vi), lineIdx(li));
        }
      }
      for (let vj = vi + 1; vj < V; vj += 1) {
        if (Math.hypot(v.x - vias[vj].x, v.y - vias[vj].y) <= v.viaDiameter / 2 + vias[vj].viaDiameter / 2 + tol) {
          uf.union(viaIdx(vi), viaIdx(vj));
        }
      }
      for (let fi = 0; fi < F; fi += 1) {
        if (pointInRingSet(v.x, v.y, planes[fi].rings) || planes[fi].rings.some((rg) => distPointToPolyline(v.x, v.y, rg, true) <= vr)) {
          uf.union(viaIdx(vi), planeIdx(fi));
        }
      }
    }

    // Pad & Line <-> Plane/Poured (also link same-layer POUR_FILLED fragments that share the same pour)
    const inCopperKeepout = (lid, x, y) =>
      model.regions.some(
        (rg) =>
          rg.regionType === 'PROHIBIT' &&
          rg.prohibitType.includes('COPPER') &&
          layersOverlap(rg.layerId, lid) &&
          pointInRingSet(x, y, rg.rings),
      );
    for (let fi = 0; fi < F; fi += 1) {
      const pl = planes[fi];
      for (let pi = 0; pi < P; pi += 1) {
        const pd = pads[pi];
        if (!layersOverlap(pd.layerId, pl.layerId)) continue;
        if (pl.kind === 'POUR_FILLED') {
          if (!inCopperKeepout(pl.layerId, pd.x, pd.y) && pointInRingSet(pd.x, pd.y, pl.rings)) {
            uf.union(padIdx(pi), planeIdx(fi));
          }
          continue;
        }
        const hit = pl.rings.some(
          (ring) =>
            ring.length >= 3 &&
            (pointInPolygon(pd.x, pd.y, ring) || distPointToPolyline(pd.x, pd.y, ring, true) <= Math.max(pd.width, pd.height) / 2 + 2),
        );
        if (hit && !inCopperKeepout(pl.layerId, pd.x, pd.y)) {
          uf.union(padIdx(pi), planeIdx(fi));
        }
      }
      for (let li = 0; li < L; li += 1) {
        const ln = lines[li];
        if (ln.layerId !== pl.layerId) continue;
        if (pointInRingSet(ln.x1, ln.y1, pl.rings) || pointInRingSet(ln.x2, ln.y2, pl.rings)) {
          uf.union(lineIdx(li), planeIdx(fi));
        }
      }
    }

    // Group pads by connected component
    const groups = new Map();
    for (let pi = 0; pi < P; pi += 1) {
      const root = uf.find(padIdx(pi));
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(pads[pi].ref);
    }
    const compLists = [...groups.values()].map((g) => g.sort()).sort((a, b) => a[0].localeCompare(b[0]));
    const breaks = Math.max(0, compLists.length - 1);
    results.push({
      net,
      padCount: P,
      lineCount: L,
      viaCount: V,
      lengthMil: round2(totalLenMil),
      lengthMm: lenMm,
      components: compLists,
      breaks,
      connected: breaks === 0,
      hasPlaneOrPour: F > 0,
    });
  }
  return results;
}

/**
 * Audit a unified PCB model (or parsed `.epcb2` sections) and append findings.
 */
export function auditPcbModel(model, findings, opts = {}) {
  const relName = model.file || 'board.epcb2';
  const copperLayers = model.copperLayers || 2;
  const minTraceMil = opts.minTraceMil ?? (copperLayers >= 4 ? 3.5 : 5.0);
  const minViaHoleMil = opts.minViaHoleMil ?? (copperLayers >= 4 ? 7.8 : 11.5);
  const minAnnularMil = opts.minAnnularMil ?? 2.8;
  const minPowerTraceMil = opts.minPowerTraceMil ?? 12.0;
  const copperToEdgeMil = opts.copperToEdgeMil ?? Math.min(model.rules?.copperToEdgeMil || 11.5, 11.5);
  const maxDecouplingMm = opts.maxDecouplingMm ?? 3.0;
  const maxCrystalMm = opts.maxCrystalMm ?? 5.0;
  const maxSkewMil = opts.maxSkewMil ?? 50.0;

  // 1. Min trace width & power trace width
  const thinTraces = [];
  const thinPowerTraces = [];
  let totalTraceLengthMil = 0;
  for (const ln of model.copperLines) {
    const len = Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1);
    totalTraceLengthMil += len;
    if (ln.width > 0 && ln.width < minTraceMil) {
      thinTraces.push({ id: ln.id, net: ln.net, widthMil: round2(ln.width), x: round2((ln.x1 + ln.x2) / 2), y: round2((ln.y1 + ln.y2) / 2) });
    }
    if (isPowerNet(ln.net) && ln.width > 0 && ln.width < minPowerTraceMil && len >= 30) {
      thinPowerTraces.push({ id: ln.id, net: ln.net, widthMil: round2(ln.width), lenMil: round2(len), x: round2(ln.x1), y: round2(ln.y1) });
    }
  }
  if (thinTraces.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.min-trace',
      file: relName,
      loc: { x: thinTraces[0].x, y: thinTraces[0].y },
      message: `${thinTraces.length} copper trace(s) narrower than ${minTraceMil} mil (e.g. ${thinTraces[0].net || thinTraces[0].id}: ${thinTraces[0].widthMil} mil). Verify JLCPCB capability tier.`,
    });
  }
  if (thinPowerTraces.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.power-width',
      file: relName,
      loc: { x: thinPowerTraces[0].x, y: thinPowerTraces[0].y },
      message: `${thinPowerTraces.length} power trace(s) >= 30 mil long are narrower than ${minPowerTraceMil} mil (e.g. ${thinPowerTraces[0].net}: ${thinPowerTraces[0].widthMil} mil).`,
    });
  }

  // 2. Via drill, annular ring, overlapping vias, via-in-pad, plane crossing
  const smallVias = [];
  const tightAnnular = [];
  let sutureVias = 0;
  let gndVias = 0;
  let nonPlaneVias = 0;
  const planeNets = new Set(model.layerFills.map((lf) => lf.net).filter(Boolean));
  for (const v of model.vias) {
    if (v.viaType === 'SUTURE') sutureVias += 1;
    if (isGroundNet(v.net)) gndVias += 1;
    if (planeNets.size > 0 && v.net && !planeNets.has(v.net)) nonPlaneVias += 1;
    const annular = (v.viaDiameter - v.holeDiameter) / 2;
    if (v.holeDiameter > 0 && v.holeDiameter < minViaHoleMil) smallVias.push(round2(v.holeDiameter));
    if (v.holeDiameter > 0 && v.viaDiameter > 0 && annular < minAnnularMil) tightAnnular.push(round2(annular));
  }
  if (smallVias.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.via-hole',
      file: relName,
      message: `${smallVias.length} via(s) with drill < ${minViaHoleMil} mil (min ${Math.min(...smallVias)} mil); verify JLCPCB free vs paid drill tier.`,
    });
  }
  if (tightAnnular.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.via-annular',
      file: relName,
      message: `${tightAnnular.length} via(s) with annular ring < ${minAnnularMil} mil (min ${Math.min(...tightAnnular)} mil).`,
    });
  }
  // Overlapping vias
  for (let i = 0; i < model.vias.length; i += 1) {
    for (let j = i + 1; j < model.vias.length; j += 1) {
      const a = model.vias[i];
      const b = model.vias[j];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const minSep = (a.viaDiameter + b.viaDiameter) / 2;
      if (a.net && b.net && a.net !== b.net && d < minSep - 0.5) {
        findings.blocker.push({
          rule: 'pcb.dfm.overlapping-via',
          file: relName,
          loc: { x: round2(a.x), y: round2(a.y) },
          message: `Shorted/overlapping vias ${a.id} (${a.net}) and ${b.id} (${b.net}) at (${round2(a.x)}, ${round2(a.y)}), dist=${round2(d)} mil.`,
        });
      } else if (d < Math.max(a.viaDiameter, b.viaDiameter) * 0.45 && minSep > 0) {
        findings.warning.push({
          rule: 'pcb.dfm.overlapping-via',
          file: relName,
          loc: { x: round2(a.x), y: round2(a.y) },
          message: `Stacked same-net vias ${a.id} and ${b.id} near (${round2(a.x)}, ${round2(a.y)}), dist=${round2(d)} mil.`,
        });
      }
    }
  }
  // Via-in-pad (SMD pads only)
  const smdPads = model.pads.filter((p) => !p.isThroughHole && !p.isNpMountHole && (p.layerId === 1 || p.layerId === 2));
  const viaInPads = [];
  for (const v of model.vias) {
    for (const pd of smdPads) {
      if (sdfPointToPad(v.x, v.y, pd) < -1.0) {
        viaInPads.push({ via: v, pad: pd });
        break;
      }
    }
  }
  if (viaInPads.length > 0) {
    const first = viaInPads[0];
    findings.warning.push({
      rule: 'pcb.dfm.via-in-pad',
      file: relName,
      loc: { x: round2(first.via.x), y: round2(first.via.y) },
      message: `${viaInPads.length} via-in-pad instance(s) detected on SMD pads (e.g. ${first.via.id} inside ${first.pad.ref}). ${copperLayers <= 2 ? 'Avoid on 2L due to solder wicking.' : 'Confirm POFV (epoxy filled & capped) at checkout.'}`,
    });
  }
  if (nonPlaneVias > 0) {
    findings.info.push({
      rule: 'pcb.dfm.via-crosses-plane',
      file: relName,
      message: `${nonPlaneVias} non-plane via(s) pass through inner PLANE net(s) (${[...planeNets].join(', ')}); verify anti-pads after doc reload + pour-rebuild.`,
    });
  }

  // 3. Unpoured POUR regions
  if (model.pours.length > model.poured.length) {
    findings.blocker.push({
      rule: 'pcb.pour.unpoured',
      file: relName,
      message: `PCB has ${model.pours.length} POUR region(s) but only ${model.poured.length} POURED fill(s). Run save -> doc reload -> pour-rebuild.`,
    });
  }

  const copperClearanceMil = Math.max(0, Number(opts.clearanceMil ?? model.rules?.clearanceMil ?? 0));
  const compById = new Map(model.components.map((c) => [c.id, c]));

  // 4a. Pad-to-pad overlap & clearance across distinct components (including same-net BOM collisions!)
  const diffPadReq = Math.max(copperClearanceMil, 4.5);
  const samePadReq = 6.0;
  const maxPadCheckGap = Math.max(diffPadReq, samePadReq);
  const padOverlaps = [];
  const padClearanceErrors = [];
  const padCrowdingWarnings = [];
  for (let i = 0; i < model.pads.length; i += 1) {
    const a = model.pads[i];
    if (a.isNpMountHole) continue;
    const ba = padBBox(a);
    const compA = compById.get(a.compId);
    for (let j = i + 1; j < model.pads.length; j += 1) {
      const b = model.pads[j];
      if (b.isNpMountHole || a.compId === b.compId) continue;
      if (!layersOverlap(a.layerId, b.layerId)) continue;
      const bb = padBBox(b);
      if (!ba || !bb) continue;
      const compB = compById.get(b.compId);
      const bothBom = compA?.addIntoBom !== false && compB?.addIntoBom !== false;
      const sameNet = Boolean(a.net && b.net && a.net === b.net);
      if (!(sameNet && !bothBom) && padsCopperOverlap(a, b)) {
        padOverlaps.push({ a, b, sameNet });
        continue;
      }
      const bg = boxGap(ba, bb);
      if (bg >= maxPadCheckGap) continue;
      if (!sameNet && a.net && b.net) {
        const gap = padsCopperGap(a, b);
        if (gap < diffPadReq - 0.1) {
          padClearanceErrors.push({ a, b, gap });
        }
      } else if (sameNet && bothBom) {
        const gap = padsCopperGap(a, b);
        if (gap < samePadReq - 0.1) {
          padCrowdingWarnings.push({ a, b, gap });
        }
      }
    }
  }
  for (const { a, b, sameNet } of padOverlaps.slice(0, 10)) {
    findings.blocker.push({
      rule: 'pcb.place.pad-overlap',
      file: relName,
      loc: { x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) },
      message: `Overlapping pads ${a.ref} (${a.net || 'no-net'}) and ${b.ref} (${b.net || 'no-net'}) on layer ${a.layerId}/${b.layerId}${sameNet ? ' (same-net distinct BOM components collide physically)' : ''}.`,
    });
  }
  if (padOverlaps.length > 10) {
    findings.blocker.push({
      rule: 'pcb.place.pad-overlap',
      file: relName,
      message: `...and ${padOverlaps.length - 10} additional overlapping pad pair(s).`,
    });
  }
  for (const { a, b, gap } of padClearanceErrors.slice(0, 10)) {
    findings.blocker.push({
      rule: 'pcb.place.pad-clearance',
      file: relName,
      loc: { x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) },
      message: `Pad clearance violation between ${a.ref} (${a.net}) and ${b.ref} (${b.net}): ${round2(gap)} mil < ${round2(diffPadReq)} mil.`,
    });
  }
  if (padClearanceErrors.length > 10) {
    findings.blocker.push({
      rule: 'pcb.place.pad-clearance',
      file: relName,
      message: `...and ${padClearanceErrors.length - 10} additional pad clearance violation(s).`,
    });
  }
  for (const { a, b, gap } of padCrowdingWarnings.slice(0, 10)) {
    findings.warning.push({
      rule: 'pcb.place.pad-crowding',
      file: relName,
      loc: { x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) },
      message: `Tight same-net pad spacing (${round2(gap)} mil < ${samePadReq} mil) between distinct BOM components ${a.ref} and ${b.ref} (${a.net}) — solder-bridge / assembly collision risk.`,
    });
  }
  if (padCrowdingWarnings.length > 10) {
    findings.warning.push({
      rule: 'pcb.place.pad-crowding',
      file: relName,
      message: `...and ${padCrowdingWarnings.length - 10} additional crowded same-net pad pair(s).`,
    });
  }

  // 4b. Same-side component body / courtyard overlap across BOM parts
  const realComps = model.components.filter((c) => c.addIntoBom !== false && c.pads.some((pd) => !pd.isNpMountHole));
  const bodyBoxes = realComps.map(compBodyBBox);
  const compOverlaps = [];
  for (let i = 0; i < realComps.length; i += 1) {
    const a = realComps[i];
    const ba = bodyBoxes[i];
    if (!ba) continue;
    const aThCount = a.pads.filter((p) => p.isThroughHole).length;
    for (let j = i + 1; j < realComps.length; j += 1) {
      const b = realComps[j];
      const bb = bodyBoxes[j];
      if (!bb || a.layerId !== b.layerId) continue;
      const depth = boxesOverlapDepth(ba, bb);
      if (depth < 4.0) continue;
      const bThCount = b.pads.filter((p) => p.isThroughHole).length;
      // Allow SMD parts cleanly tucked inside a hollow multi-row TH socket interior
      if ((aThCount >= 8 && bThCount === 0) || (bThCount >= 8 && aThCount === 0)) {
        let minPadGap = Infinity;
        for (const pa of a.pads) {
          if (pa.isNpMountHole) continue;
          const pba = padBBox(pa);
          if (!pba) continue;
          for (const pb of b.pads) {
            if (pb.isNpMountHole) continue;
            const pbb = padBBox(pb);
            if (!pbb) continue;
            const g = boxGap(pba, pbb);
            if (g < minPadGap) minPadGap = g;
          }
        }
        if (minPadGap >= 12.0) continue;
      }
      compOverlaps.push({ a, b, depth });
    }
  }
  for (const { a, b, depth } of compOverlaps.slice(0, 10)) {
    findings.blocker.push({
      rule: 'pcb.place.comp-overlap',
      file: relName,
      loc: { x: round2((a.x + b.x) / 2), y: round2((a.y + b.y) / 2) },
      message: `Component bodies/courtyards overlap: ${a.designator} and ${b.designator} on layer ${a.layerId} (overlap depth ${round2(depth)} mil / ${milToMm(depth)} mm).`,
    });
  }
  if (compOverlaps.length > 10) {
    findings.blocker.push({
      rule: 'pcb.place.comp-overlap',
      file: relName,
      message: `...and ${compOverlaps.length - 10} additional overlapping component body pair(s).`,
    });
  }

  // 5. 检查异网铜线之间的真实几何间距。离线路由器不能只依赖栅格占用，必须在落盘前拦截实际相交。
  const collisionLimit = Math.max(1, Number(opts.maxCopperCollisions) || 40);
  let collisionCount = 0;
  const addCopperCollision = (a, b, gapMil, kind, x, y) => {
    if (collisionCount >= collisionLimit) return;
    collisionCount += 1;
    findings.blocker.push({
      rule: 'pcb.conn.copper-clearance',
      file: relName,
      loc: { x: round2(x), y: round2(y) },
      message: `${kind} between different nets ${a.net || a.id} and ${b.net || b.id} leaves ${round2(gapMil)} mil edge clearance, below ${round2(copperClearanceMil)} mil.`,
    });
  };
  const lineBox = (ln, margin = 0) => ({
    minX: Math.min(ln.x1, ln.x2) - ln.width / 2 - margin,
    minY: Math.min(ln.y1, ln.y2) - ln.width / 2 - margin,
    maxX: Math.max(ln.x1, ln.x2) + ln.width / 2 + margin,
    maxY: Math.max(ln.y1, ln.y2) + ln.width / 2 + margin,
  });
  const copperLines = model.copperLines || [];
  for (let i = 0; i < copperLines.length && collisionCount < collisionLimit; i += 1) {
    const a = copperLines[i];
    if (!a.net) continue;
    for (let j = i + 1; j < copperLines.length && collisionCount < collisionLimit; j += 1) {
      const b = copperLines[j];
      if (!b.net || a.net === b.net || a.layerId !== b.layerId) continue;
      if (!boxesIntersect(lineBox(a, copperClearanceMil), lineBox(b, 0))) continue;
      const gap = segmentDistance(a, b) - (Number(a.width) || 0) / 2 - (Number(b.width) || 0) / 2;
      if (gap < copperClearanceMil - 0.05) {
        addCopperCollision(a, b, gap, `Layer ${a.layerId} tracks`, (a.x1 + a.x2 + b.x1 + b.x2) / 4, (a.y1 + a.y2 + b.y1 + b.y2) / 4);
      }
    }
  }
  for (const ln of copperLines) {
    if (collisionCount >= collisionLimit || !ln.net) continue;
    for (const pd of model.pads) {
      if (collisionCount >= collisionLimit || pd.isNpMountHole || !pd.net || pd.net === ln.net || !layersOverlap(ln.layerId, pd.layerId)) continue;
      const gap = segmentPadGap(ln, pd, copperClearanceMil);
      if (gap < copperClearanceMil - 0.05) {
        addCopperCollision(ln, pd, gap, `Track ${ln.id} to pad ${pd.ref}`, pd.x, pd.y);
      }
    }
  }
  for (const v of model.vias) {
    if (collisionCount >= collisionLimit || !v.net) continue;
    for (const ln of copperLines) {
      if (collisionCount >= collisionLimit || !ln.net || ln.net === v.net) continue;
      const gap = distPointToSegment(v.x, v.y, ln.x1, ln.y1, ln.x2, ln.y2) - (Number(v.viaDiameter) || 0) / 2 - (Number(ln.width) || 0) / 2;
      if (gap < copperClearanceMil - 0.05) {
        addCopperCollision(v, ln, gap, `Via ${v.id} to track ${ln.id}`, v.x, v.y);
      }
    }
    for (const pd of model.pads) {
      if (collisionCount >= collisionLimit || pd.isNpMountHole || !pd.net || pd.net === v.net) continue;
      const gap = sdfPointToPad(v.x, v.y, pd) - (Number(v.viaDiameter) || 0) / 2;
      if (gap < copperClearanceMil - 0.05) {
        addCopperCollision(v, pd, gap, `Via ${v.id} to pad ${pd.ref}`, v.x, v.y);
      }
    }
  }
  if (collisionCount >= collisionLimit) {
    findings.blocker.push({
      rule: 'pcb.conn.copper-clearance',
      file: relName,
      message: `Additional different-net copper clearance violations were truncated at ${collisionLimit}.`,
    });
  }

  // 6. 检查板框范围与铜到板边的间距
  if (model.outline?.outer) {
    const outer = model.outline.outer;
    const oobPads = [];
    const edgeViolations = [];
    for (const p of model.pads) {
      if (p.isNpMountHole) continue;
      if (!pointInPolygon(p.x, p.y, outer)) {
        oobPads.push(p);
        continue;
      }
      const dEdge = distPointToPolyline(p.x, p.y, outer, true);
      const rApprox = Math.min(p.width, p.height) / 2;
      if (dEdge - rApprox < copperToEdgeMil - 1.5 && dEdge > 1.0) {
        edgeViolations.push({ ref: p.ref, gapMil: round2(Math.max(0, dEdge - rApprox)), x: round2(p.x), y: round2(p.y) });
      }
    }
    for (const ln of model.copperLines) {
      for (const [px, py] of [[ln.x1, ln.y1], [ln.x2, ln.y2]]) {
        const dEdge = distPointToPolyline(px, py, outer, true) - ln.width / 2;
        if (dEdge < copperToEdgeMil - 1.5) {
          edgeViolations.push({ ref: `track ${ln.net || ln.id}`, gapMil: round2(Math.max(0, dEdge)), x: round2(px), y: round2(py) });
          break;
        }
      }
    }
    for (const v of model.vias) {
      const dEdge = distPointToPolyline(v.x, v.y, outer, true) - v.viaDiameter / 2;
      if (dEdge < copperToEdgeMil - 1.5) {
        edgeViolations.push({ ref: `via ${v.net || v.id}`, gapMil: round2(Math.max(0, dEdge)), x: round2(v.x), y: round2(v.y) });
      }
    }
    if (oobPads.length > 0) {
      findings.blocker.push({
        rule: 'pcb.place.out-of-bounds',
        file: relName,
        loc: { x: round2(oobPads[0].x), y: round2(oobPads[0].y) },
        message: `${oobPads.length} pad(s) lie outside the board outline (e.g. ${oobPads[0].ref} at ${round2(oobPads[0].x)}, ${round2(oobPads[0].y)}).`,
      });
    }
    if (edgeViolations.length > 0) {
      const worst = edgeViolations.sort((a, b) => a.gapMil - b.gapMil)[0];
      findings.warning.push({
        rule: 'pcb.dfm.copper-to-edge',
        file: relName,
        loc: { x: worst.x, y: worst.y },
        message: `${edgeViolations.length} copper item(s) closer than ${round2(copperToEdgeMil)} mil to board outline (tightest: ${worst.ref} at ${worst.gapMil} mil).`,
      });
    }
  }

  // 7. 检查锐角（< 89°）与悬空线端点
  const endpointMap = new Map();
  const ptKey = (lid, x, y) => `${lid}:${Math.round(x * 2)},${Math.round(y * 2)}`;
  for (const ln of model.copperLines) {
    if (Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1) <= EPS) continue;
    for (const [x, y, ox, oy] of [[ln.x1, ln.y1, ln.x2, ln.y2], [ln.x2, ln.y2, ln.x1, ln.y1]]) {
      const k = ptKey(ln.layerId, x, y);
      if (!endpointMap.has(k)) endpointMap.set(k, { layerId: ln.layerId, x, y, items: [] });
      endpointMap.get(k).items.push({ ln, dx: ox - x, dy: oy - y });
    }
  }
  const acuteHits = [];
  const danglingHits = [];
  const insideSameNetPour = (lid, net, x, y) => {
    if (!net) return false;
    for (const pd of model.poured) {
      if (pd.net === net && pd.layerId === lid && pointInRingSet(x, y, pd.rings)) return true;
    }
    for (const lf of model.layerFills) {
      if (lf.net === net && lf.layerId === lid && pointInRingSet(x, y, lf.rings)) return true;
    }
    return false;
  };
  for (const ep of endpointMap.values()) {
    const net = ep.items[0].ln.net;
    const onPad = model.pads.some((p) => !p.isNpMountHole && layersOverlap(p.layerId, ep.layerId) && sdfPointToPad(ep.x, ep.y, p) <= 2.0);
    const onVia = model.vias.some((v) => Math.hypot(v.x - ep.x, v.y - ep.y) <= v.viaDiameter / 2 + 1.5);
    if (ep.items.length >= 2 && !onPad && !onVia) {
      for (let i = 0; i < ep.items.length; i += 1) {
        for (let j = i + 1; j < ep.items.length; j += 1) {
          const a = ep.items[i];
          const b = ep.items[j];
          if (a.ln.net !== b.ln.net) continue;
          const la = Math.hypot(a.dx, a.dy);
          const lb = Math.hypot(b.dx, b.dy);
          if (la < EPS || lb < EPS) continue;
          const cos = Math.max(-1, Math.min(1, (a.dx * b.dx + a.dy * b.dy) / (la * lb)));
          const deg = (Math.acos(cos) * 180) / Math.PI;
          if (deg > 1 && deg < 88.5) {
            acuteHits.push({ deg: round2(deg), net: a.ln.net, x: round2(ep.x), y: round2(ep.y) });
          }
        }
      }
    } else if (ep.items.length === 1 && !onPad && !onVia) {
      // Check if endpoint touches interior of another same-layer line (T-junction)
      const me = ep.items[0].ln;
      const onOtherLine = model.copperLines.some(
        (o) => o.id !== me.id && o.layerId === ep.layerId && o.net === me.net && distPointToSegment(ep.x, ep.y, o.x1, o.y1, o.x2, o.y2) <= 1.5,
      );
      if (!onOtherLine && !insideSameNetPour(ep.layerId, net, ep.x, ep.y)) {
        danglingHits.push({ id: me.id, net, x: round2(ep.x), y: round2(ep.y) });
      }
    }
  }
  if (acuteHits.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.acute-angle',
      file: relName,
      loc: { x: acuteHits[0].x, y: acuteHits[0].y },
      message: `${acuteHits.length} acute copper trace bend(s) (< 89°, acid trap risk; e.g. ${acuteHits[0].net || 'net'} ${acuteHits[0].deg}° at ${acuteHits[0].x}, ${acuteHits[0].y}).`,
    });
  }
  if (danglingHits.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.dangling-track',
      file: relName,
      loc: { x: danglingHits[0].x, y: danglingHits[0].y },
      message: `${danglingHits.length} dangling copper track endpoint(s) anchored to no pad/via/pour (e.g. ${danglingHits[0].net || danglingHits[0].id} at ${danglingHits[0].x}, ${danglingHits[0].y}).`,
    });
  }

  // 8. 检查丝印压焊盘与过小丝印
  const silkOverPad = [];
  const tinySilk = [];
  for (const st of model.silkTexts) {
    if (!st.text.trim()) continue;
    if (st.fontSize < 20 || st.strokeWidth < 4) {
      tinySilk.push({ text: st.text, fontSize: st.fontSize, strokeWidth: st.strokeWidth, x: round2(st.x), y: round2(st.y) });
    }
    const targetCopper = st.layerId === 3 ? 1 : 2;
    const sbox = estimateSilkBox(st);
    for (const pd of model.pads) {
      if (pd.isNpMountHole) continue;
      if (!layersOverlap(pd.layerId, targetCopper)) continue;
      const pb = padBBox(pd);
      if (pb && boxesIntersect(sbox, pb, 3.0)) {
        silkOverPad.push({ text: st.text, owner: st.owner || st.id, pad: pd.ref, x: round2(st.x), y: round2(st.y) });
        break;
      }
    }
  }
  if (silkOverPad.length > 0) {
    findings.warning.push({
      rule: 'pcb.dfm.silk-over-pad',
      file: relName,
      loc: { x: silkOverPad[0].x, y: silkOverPad[0].y },
      message: `${silkOverPad.length} silkscreen text(s) may overlap exposed pad(s) (e.g. "${silkOverPad[0].text}" over ${silkOverPad[0].pad}).`,
    });
  }
  if (tinySilk.length > 0) {
    findings.info.push({
      rule: 'pcb.dfm.silk-size',
      file: relName,
      message: `${tinySilk.length} silkscreen text(s) below recommended legibility (height < 20 mil or stroke < 4 mil; e.g. "${tinySilk[0].text}").`,
    });
  }

  // 9. 检查焊盘连通性与未布通断点
  const netConn = computeNetConnectivity(model);
  const unroutedNets = netConn.filter((n) => !n.connected);
  const unroutedBreaks = unroutedNets.reduce((acc, n) => acc + n.breaks, 0);
  if (unroutedNets.length > 0) {
    const sample = unroutedNets.slice(0, 5).map((n) => `${n.net}(${n.breaks})`).join(', ');
    findings.blocker.push({
      rule: 'pcb.conn.unrouted',
      file: relName,
      message: `${unroutedNets.length} net(s) have ${unroutedBreaks} unrouted break(s): ${sample}${unroutedNets.length > 5 ? ', ...' : ''}.`,
    });
  }

  // 10. 检查去耦距离、晶振距离、差分对偏差、射频禁布与四层 GND 参考
  const activeIcs = model.components.filter(isActiveIc);
  const stageParts = model.components.filter((c) => /^(J|SW|D|Q|F|FB)\d*/i.test(c.designator));
  const farDecoupling = [];
  if (activeIcs.length > 0) {
    for (const c of model.components) {
      if (!isDecouplingCap(c)) continue;
      const pwrPad = c.pads.find((p) => isPowerNet(p.net));
      if (!pwrPad) continue;
      let bestMm = Infinity;
      let bestIc = '';
      for (const ic of activeIcs) {
        for (const ip of ic.pads) {
          if (ip.net === pwrPad.net) {
            const dMm = padDistanceEdge(pwrPad, ip) * MM_PER_MIL;
            if (dMm < bestMm) {
              bestMm = dMm;
              bestIc = ic.designator;
            }
          }
        }
      }
      if (Number.isFinite(bestMm) && bestMm > maxDecouplingMm) {
        // Skip local bypass caps sitting <= 6 mm from a same-net power pin on a connector/switch/power stage
        let nearStage = false;
        for (const sp of stageParts) {
          for (const pp of sp.pads) {
            if (pp.net === pwrPad.net && padDistanceEdge(pwrPad, pp) * MM_PER_MIL <= 6.0) {
              nearStage = true;
              break;
            }
          }
          if (nearStage) break;
        }
        if (!nearStage) {
          farDecoupling.push({ cap: c.designator, net: pwrPad.net, ic: bestIc, distMm: round2(bestMm), x: round2(c.x), y: round2(c.y) });
        }
      }
    }
  }
  if (farDecoupling.length > 0) {
    const f = farDecoupling.sort((a, b) => b.distMm - a.distMm)[0];
    findings.warning.push({
      rule: 'pcb.emc.decoupling-distance',
      file: relName,
      loc: { x: f.x, y: f.y },
      message: `${farDecoupling.length} decoupling cap(s) exceed ${maxDecouplingMm} mm from target IC power pin (farthest: ${f.cap} on ${f.net} -> ${f.ic} = ${f.distMm} mm).`,
    });
  }

  const crystals = model.components.filter((c) => /^(Y|X|XTAL)\d+/i.test(c.designator));
  for (const xt of crystals) {
    let bestMm = Infinity;
    let bestIc = '';
    for (const xp of xt.pads) {
      if (!xp.net || isGroundNet(xp.net) || isPowerNet(xp.net)) continue;
      for (const ic of activeIcs) {
        for (const ip of ic.pads) {
          if (ip.net === xp.net) {
            const dMm = padDistanceEdge(xp, ip) * MM_PER_MIL;
            if (dMm < bestMm) {
              bestMm = dMm;
              bestIc = ic.designator;
            }
          }
        }
      }
    }
    if (Number.isFinite(bestMm) && bestMm > maxCrystalMm) {
      findings.warning.push({
        rule: 'pcb.emc.crystal-distance',
        file: relName,
        loc: { x: round2(xt.x), y: round2(xt.y) },
        message: `Crystal ${xt.designator} is ${round2(bestMm)} mm from ${bestIc} OSC pin (recommended <= ${maxCrystalMm} mm).`,
      });
    } else {
      findings.info.push({
        rule: 'pcb.emc.crystal-check',
        file: relName,
        message: `Crystal ${xt.designator} detected${Number.isFinite(bestMm) ? ` (${round2(bestMm)} mm to ${bestIc})` : ''} — verify load caps close and guard ring/no stray routing underneath.`,
      });
    }
  }

  // Differential pair skew & via mismatch
  const netByName = new Map(netConn.map((n) => [n.net, n]));
  const diffPairs = inferDiffPairs(model).map((dp) => {
    const pInfo = netByName.get(dp.pos);
    const nInfo = netByName.get(dp.neg);
    const pLen = pInfo?.lengthMil || 0;
    const nLen = nInfo?.lengthMil || 0;
    const skewMil = round2(Math.abs(pLen - nLen));
    const pVias = pInfo?.viaCount || 0;
    const nVias = nInfo?.viaCount || 0;
    return { ...dp, posLenMil: pLen, negLenMil: nLen, skewMil, posVias: pVias, negVias: nVias };
  });
  for (const dp of diffPairs) {
    if (dp.posLenMil > 0 && dp.negLenMil > 0 && dp.skewMil > maxSkewMil) {
      findings.warning.push({
        rule: 'pcb.emc.diffpair-skew',
        file: relName,
        message: `Differential pair ${dp.name} (${dp.pos}/${dp.neg}) length skew is ${dp.skewMil} mil (${milToMm(dp.skewMil)} mm) > ${maxSkewMil} mil budget.`,
      });
    } else if (dp.posLenMil > 0 && dp.negLenMil > 0 && dp.posVias !== dp.negVias) {
      findings.info.push({
        rule: 'pcb.emc.diffpair-skew',
        file: relName,
        message: `Differential pair ${dp.name} (${dp.pos}/${dp.neg}) has asymmetric via count (${dp.posVias} vs ${dp.negVias}).`,
      });
    }
  }

  // RF keepout presence & multi-layer coverage
  const hasRf = model.components.some((c) => /^(ANT|RF)\d*/i.test(c.designator));
  const copperKeepouts = model.regions.filter((rg) => rg.prohibitType.includes('COPPER'));
  if (hasRf && copperKeepouts.length === 0) {
    findings.warning.push({
      rule: 'pcb.emc.rf-keepout',
      file: relName,
      message: 'RF/antenna component detected (ANT*/RF*) without any COPPER keepout REGION — verify antenna clearance manually.',
    });
  } else if (hasRf && copperLayers >= 4) {
    const keepoutLayers = new Set(copperKeepouts.map((rg) => rg.layerId));
    const hasInnerKeepout = model.enabledCopperLayers.some((l) => l.id >= 15 && keepoutLayers.has(l.id));
    if (!hasInnerKeepout && !keepoutLayers.has(12)) {
      findings.info.push({
        rule: 'pcb.emc.rf-keepout-all-layers',
        file: relName,
        message: `RF/antenna keepout REGION exists on layer(s) [${[...keepoutLayers].join(', ')}] of this ${copperLayers}L board, with no explicit inner-layer keepout (verify if inner GND plane is intentional for a coaxial launch or must be cleared for an antenna).`,
      });
    }
  }

  // GND stitching vias
  if (model.pours.length > 0 && gndVias === 0 && sutureVias === 0) {
    findings.warning.push({
      rule: 'pcb.emc.no-gnd-vias',
      file: relName,
      message: 'Copper pours exist but 0 GND/stitching vias were found.',
    });
  }
  if (copperLayers >= 4 && !model.layerFills.some((lf) => isGroundNet(lf.net)) && !model.pours.some((p) => isGroundNet(p.net))) {
    findings.warning.push({
      rule: 'pcb.stackup.missing-gnd-plane',
      file: relName,
      message: `${copperLayers}-layer board has no GND inner plane or copper pour.`,
    });
  }

  // 10. Oblong ELLIPSE pad advisory (triggers easyeda-agent v1.26.2 route solve failure)
  const oblongEllipses = model.pads.filter((p) => p.isOblongEllipse);
  const oblongEllipseRefs = [...new Set(oblongEllipses.map((p) => p.designator))].sort();
  if (oblongEllipses.length > 0) {
    findings.info.push({
      rule: 'pcb.route.oblong-ellipse-pads',
      file: relName,
      message: `${oblongEllipses.length} oblong ELLIPSE pad(s) on [${oblongEllipseRefs.join(', ')}] (width != height). easyeda-agent v1.26.2 'pcb route solve' rejects these with 'exact clearance for ELLIPSE is unsupported'; use 'pcb-route.mjs normalize-board' or 'pcb-route.mjs solve' (ELLIPSE-native).`,
    });
  }

  const metrics = {
    copperLayers,
    stackupSummary: model.enabledCopperLayers.map((l) => `${l.name}(${l.type})`).join(' / '),
    boardSizeMm: model.outline?.widthMm !== null ? { width: model.outline.widthMm, height: model.outline.heightMm } : null,
    componentCount: model.components.length,
    padCount: model.pads.length,
    netCount: netConn.length,
    unroutedNetCount: unroutedNets.length,
    unroutedBreaks,
    unroutedNets: unroutedNets.map((n) => ({ net: n.net, breaks: n.breaks, components: n.components })),
    viaCount: model.vias.length,
    stitchViaCount: sutureVias,
    gndViaCount: gndVias,
    copperLineCount: model.copperLines.length,
    totalTraceLengthMil: round2(totalTraceLengthMil),
    totalTraceLengthMm: milToMm(totalTraceLengthMil),
    oblongEllipsePadCount: oblongEllipses.length,
    oblongEllipseComponents: oblongEllipseRefs,
    diffPairs,
    netLengthsMm: Object.fromEntries(netConn.map((n) => [n.net, n.lengthMm])),
  };

  return {
    file: relName,
    counts: {
      COMPONENT: model.components.length,
      LINE: model.lines.length,
      VIA: model.vias.length,
      SUTURE_VIA: sutureVias,
      POUR: model.pours.length,
      POURED: model.poured.length,
      REGION: model.regions.length,
      NET: model.nets.size,
      PAD: model.pads.length,
    },
    copperLayers,
    metrics,
    components: model.components.map((c) => ({
      id: c.id,
      designator: c.designator,
      deviceUuid: c.deviceUuid,
      footprintUuid: c.footprintUuid,
      deviceTitle: c.deviceTitle,
      channelId: c.channelId,
      uniqueId: c.uniqueId,
      x: c.x,
      y: c.y,
      angle: c.angle,
      layerId: c.layerId,
      locked: c.locked,
    })),
  };
}

export function auditPcbSections(sections, relName, findings, opts = {}) {
  const model = extractPcbModelFromSections(sections, relName);
  if (!model) return null;
  return auditPcbModel(model, findings, opts);
}

/**
 * Compute quantitative PCB diff between a baseline PCB audit result and a current one.
 */
export function computePcbDiff(basePcb, currPcb) {
  if (!basePcb || !currPcb) return null;
  const bm = basePcb.metrics || {};
  const cm = currPcb.metrics || {};
  const baseByDes = new Map((basePcb.components || []).filter((c) => c.designator).map((c) => [c.designator, c]));
  const movedComponents = [];
  const lockedMoved = [];
  for (const c of currPcb.components || []) {
    if (!c.designator) continue;
    const prev = baseByDes.get(c.designator);
    if (!prev) continue;
    const dx = Math.abs((c.x || 0) - (prev.x || 0));
    const dy = Math.abs((c.y || 0) - (prev.y || 0));
    const da = Math.abs((c.angle || 0) - (prev.angle || 0));
    if (dx > 0.5 || dy > 0.5 || da > 0.1 || c.layerId !== prev.layerId) {
      const entry = {
        designator: c.designator,
        dxMil: round2((c.x || 0) - (prev.x || 0)),
        dyMil: round2((c.y || 0) - (prev.y || 0)),
        fromAngle: prev.angle,
        toAngle: c.angle,
        fromLayer: prev.layerId,
        toLayer: c.layerId,
      };
      movedComponents.push(entry);
      if (prev.locked) lockedMoved.push(entry);
    }
  }
  return {
    deltaBreaks: (cm.unroutedBreaks ?? 0) - (bm.unroutedBreaks ?? 0),
    deltaVias: (cm.viaCount ?? 0) - (bm.viaCount ?? 0),
    deltaLengthMm: round3((cm.totalTraceLengthMm ?? 0) - (bm.totalTraceLengthMm ?? 0)),
    deltaCopperLines: (cm.copperLineCount ?? 0) - (bm.copperLineCount ?? 0),
    movedComponents,
    lockedMoved,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const args = process.argv.slice(2);
    const jsonFlag = args.includes('--json');
    const target = args.find((a) => !a.startsWith('--'));
    if (!target || args.includes('--help')) {
      console.log('Usage: node scripts/pcb-audit.mjs <project|.epcb2|board.json> [--json]');
      process.exit(0);
    }
    const model = loadPcbModel(target);
    const findings = { blocker: [], warning: [], info: [], pass: [] };
    const res = auditPcbModel(model, findings, {});
    const out = { ok: findings.blocker.length === 0, counts: { blocker: findings.blocker.length, warning: findings.warning.length, info: findings.info.length }, metrics: res.metrics, findings };
    console.log(JSON.stringify(out, null, 2));
    if (!jsonFlag && findings.blocker.length > 0) process.exitCode = 1;
  } catch (err) {
    console.error(`[pcb-audit] ${err.message}`);
    process.exit(1);
  }
}
