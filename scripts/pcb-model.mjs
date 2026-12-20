#!/usr/bin/env node
/**
 * Shared zero-dependency PCB data model & exact 2D geometry helpers for JLCEDA Pro
 * `.epcb2` sections, `.eprj3` project folders, and `easyeda pcb dump --include-copper` JSON.
 *
 * Units: mil, Y-up (JLCEDA Pro native PCB coordinates; 1 mm = 39.37007874 mil,
 * 1 mil = 0.0254 mm).
 */

import fs from 'node:fs';
import path from 'node:path';

export const MIL_PER_MM = 1000 / 25.4; // 39.37007874015748
export const MM_PER_MIL = 0.0254;
export const EPS = 0.05;
// JLCEDA Pro 的 POUR/POURED 实体坐标使用 decimil，普通 PCB 图元使用 mil。
// 在模型入口统一换算，保证铺铜、热焊盘辐条和焊盘处于同一坐标系。
const POURED_COORD_SCALE = 10;

export function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

export function milToMm(mil) {
  return round3((Number(mil) || 0) * MM_PER_MIL);
}

export function mmToMil(mm) {
  return round3((Number(mm) || 0) * MIL_PER_MM);
}

/**
 * Parse a JSON-encoded JLCEDA Pro `.epcb2` record id like `["LAYER",1]` or `["NET","GND"]`.
 */
export function parseIdTuple(id) {
  if (Array.isArray(id)) return id;
  if (typeof id === 'string' && id.startsWith('[')) {
    try {
      const parsed = JSON.parse(id);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Parse `.epcb2` / `.esch2` multi-section lines (`HEADER_JSON||BODY_JSON|`).
 */
export function parseEdaDocument(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const sections = [];
  const parseErrors = [];
  let cur = null;
  let curDeleted = new Set();
  const flushDeleted = () => {
    if (cur && curDeleted.size > 0) {
      cur.records = cur.records.filter((r) => !curDeleted.has(r.head?.id));
    }
    curDeleted = new Set();
  };
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    // JLCEDA Pro 会在删除图元后写入独立的 `|||` 墓碑行，它是元数据而不是坏记录。
    if (line === '|||') continue;
    const sep = line.indexOf('||');
    if (sep === -1) continue;
    try {
      const head = JSON.parse(line.slice(0, sep));
      const bodyRaw = line.slice(sep + 2).replace(/\|+$/, '');
      if (!bodyRaw) {
        if (cur && head.id) curDeleted.add(head.id);
        continue;
      }
      const body = JSON.parse(bodyRaw);
      if (head.type === 'DOCHEAD') {
        flushDeleted();
        cur = {
          docType: body.docType || 'UNKNOWN',
          uuid: body.uuid || '',
          editVersion: body.editVersion || '',
          line: i + 1,
          records: [],
        };
        sections.push(cur);
      } else if (cur) {
        if (head.id) curDeleted.delete(head.id);
        cur.records.push({ line: i + 1, head, body });
      }
    } catch (err) {
      parseErrors.push({ file: path.basename(filePath), line: i + 1, error: err.message });
    }
  }
  flushDeleted();
  return { sections, parseErrors };
}

/**
 * Flip a footprint-local layerId when the parent component is placed on Bottom (layer 2).
 */
export function mirrorLayerId(layerId, isBottom) {
  const lid = Number(layerId);
  if (!isBottom) return lid;
  const swaps = { 1: 2, 2: 1, 3: 4, 4: 3, 5: 6, 6: 5, 7: 8, 8: 7, 9: 10, 10: 9 };
  return swaps[lid] ?? lid;
}

/**
 * Transform a footprint-local point (mil, Y-up) to world PCB coordinates.
 * Bottom-mounted components mirror across local X before CCW rotation.
 */
export function transformPcbPoint(px, py, cx, cy, angleDeg = 0, isBottom = false) {
  let x = Number(px) || 0;
  const y = Number(py) || 0;
  if (isBottom) x = -x;
  const r = (((Number(angleDeg) || 0) % 360) + 360) % 360;
  let rx = x;
  let ry = y;
  if (r === 90) {
    rx = -y;
    ry = x;
  } else if (r === 180) {
    rx = -x;
    ry = -y;
  } else if (r === 270) {
    rx = y;
    ry = -x;
  } else if (r !== 0) {
    const rad = (r * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    rx = x * c - y * s;
    ry = x * s + y * c;
  }
  return { x: round3((Number(cx) || 0) + rx), y: round3((Number(cy) || 0) + ry) };
}

/**
 * Expand a single JLCEDA Pro `.epcb2` path array (`[x0, y0, "L", x1, y1, ..., "ARC", sweepDeg, ex, ey, ...]`)
 * into an array of `[x, y]` vertices.
 */
export function expandEdaPath(tokens, arcStepDeg = 15) {
  if (!Array.isArray(tokens) || tokens.length < 2) return [];
  const buildRect = (x, topY, width, height, angleDeg = 0, cornerRadius = 0) => {
    const x0 = Number(x);
    const y1 = Number(topY);
    const w = Number(width);
    const h = Number(height);
    if (![x0, y1, w, h].every(Number.isFinite) || Math.abs(w) < EPS || Math.abs(h) < EPS) return [];
    const x1 = x0 + w;
    const y0 = y1 - h;
    const r = Math.max(0, Math.min(Math.abs(Number(cornerRadius) || 0), Math.abs(w) / 2, Math.abs(h) / 2));
    const raw = r > EPS
      ? [
          [x0 + r, y0], [x1 - r, y0], [x1, y0 + r], [x1, y1 - r],
          [x1 - r, y1], [x0 + r, y1], [x0, y1 - r], [x0, y0 + r], [x0 + r, y0],
        ]
      : [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    const rot = (((Number(angleDeg) || 0) % 360) + 360) % 360;
    if (rot === 0) return raw;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rad = (rot * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return raw.map(([px, py]) => [cx + (px - cx) * c - (py - cy) * s, cy + (px - cx) * s + (py - cy) * c]);
  };
  if (tokens[0] === 'R') {
    return buildRect(tokens[1], tokens[2], tokens[3], tokens[4], tokens[5], tokens[6]);
  }
  if (typeof tokens[0] !== 'number' || typeof tokens[1] !== 'number') return [];
  const pts = [[tokens[0], tokens[1]]];
  let i = 2;
  let mode = 'L';
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'L' || tok === 'ARC' || tok === 'CARC' || tok === 'CIRCLE' || tok === 'R') {
      mode = tok;
      i += 1;
      continue;
    }
    if (mode === 'L') {
      if (i + 1 >= tokens.length || typeof tokens[i] !== 'number' || typeof tokens[i + 1] !== 'number') break;
      pts.push([tokens[i], tokens[i + 1]]);
      i += 2;
    } else if (mode === 'ARC' || mode === 'CARC') {
      if (i + 2 >= tokens.length) break;
      const sweepDeg = Number(tokens[i]) || 0;
      const ex = Number(tokens[i + 1]);
      const ey = Number(tokens[i + 2]);
      i += 3;
      const [sx, sy] = pts[pts.length - 1];
      if (!Number.isFinite(ex) || !Number.isFinite(ey)) continue;
      if (Math.abs(sweepDeg) < 0.5 || Math.abs(sweepDeg) >= 359.9 || Math.hypot(ex - sx, ey - sy) < 1e-4) {
        pts.push([ex, ey]);
        continue;
      }
      const dx = ex - sx;
      const dy = ey - sy;
      const chord = Math.hypot(dx, dy);
      const rad = (sweepDeg * Math.PI) / 180;
      const half = rad / 2;
      const sinHalf = Math.sin(Math.abs(half));
      if (sinHalf < 1e-6) {
        pts.push([ex, ey]);
        continue;
      }
      const radius = chord / (2 * sinHalf);
      const h = (chord / 2) / Math.tan(Math.abs(half));
      const mx = (sx + ex) / 2;
      const my = (sy + ey) / 2;
      // Left normal for positive sweep (CCW in Y-up)
      const sign = sweepDeg > 0 ? 1 : -1;
      const nx = (-dy / chord) * sign;
      const ny = (dx / chord) * sign;
      const cx = mx + nx * h;
      const cy = my + ny * h;
      const startAng = Math.atan2(sy - cy, sx - cx);
      const steps = Math.max(2, Math.min(36, Math.ceil(Math.abs(sweepDeg) / arcStepDeg)));
      for (let s = 1; s <= steps; s += 1) {
        const a = startAng + (rad * s) / steps;
        pts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
      }
    } else if (mode === 'CIRCLE') {
      if (i + 2 >= tokens.length) break;
      const cx = Number(tokens[i]);
      const cy = Number(tokens[i + 1]);
      const r = Math.abs(Number(tokens[i + 2]));
      i += 3;
      if (r > 0) {
        pts.length = 0;
        const steps = Math.max(16, Math.ceil(360 / arcStepDeg));
        for (let s = 0; s <= steps; s += 1) {
          const a = (2 * Math.PI * s) / steps;
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      }
    } else if (mode === 'R') {
      if (i + 3 >= tokens.length) break;
      const x = Number(tokens[i]);
      const y = Number(tokens[i + 1]);
      const w = Number(tokens[i + 2]);
      const h = Number(tokens[i + 3]);
      const rot = Number(tokens[i + 4]) || 0;
      const cornerRadius = Number(tokens[i + 5]) || 0;
      i += Math.min(6, tokens.length - i);
      pts.length = 0;
      pts.push(...buildRect(x, y, w, h, rot, cornerRadius));
    } else {
      i += 1;
    }
  }
  return pts;
}

/**
 * Expand a nested `.epcb2` path field (`path: [[...], [...]]` or `[...]`) into a list of rings/polylines.
 */
export function expandEdaPathList(pathField, arcStepDeg = 15) {
  if (!Array.isArray(pathField) || pathField.length === 0) return [];
  if (Array.isArray(pathField[0])) {
    return pathField.map((ring) => expandEdaPath(ring, arcStepDeg)).filter((r) => r.length >= 2);
  }
  const single = expandEdaPath(pathField, arcStepDeg);
  return single.length >= 2 ? [single] : [];
}

export function polygonAreaSigned(pts) {
  if (!pts || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export function pointsBBox(pts) {
  if (!pts || pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

export function pointInPolygon(px, py, pts) {
  if (!pts || pts.length < 3) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInRingSet(px, py, rings) {
  if (!rings || rings.length === 0) return false;
  // Use even-odd rule across rings (outer contour + anti-pad/void cutouts)
  let parity = false;
  for (const ring of rings) {
    if (ring.length >= 3 && pointInPolygon(px, py, ring)) parity = !parity;
  }
  return parity;
}

export function distPointToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function distPointToPolyline(px, py, pts, closed = false) {
  if (!pts || pts.length < 2) return Infinity;
  let best = Infinity;
  const end = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < end; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = distPointToSegment(px, py, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

export function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const cross = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSeg = (px, py, qx, qy, rx, ry) =>
    Math.min(px, qx) - 1e-9 <= rx && rx <= Math.max(px, qx) + 1e-9 &&
    Math.min(py, qy) - 1e-9 <= ry && ry <= Math.max(py, qy) + 1e-9;
  if (Math.abs(d1) < 1e-9 && onSeg(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d2) < 1e-9 && onSeg(cx, cy, dx, dy, bx, by)) return true;
  if (Math.abs(d3) < 1e-9 && onSeg(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d4) < 1e-9 && onSeg(ax, ay, bx, by, dx, dy)) return true;
  return false;
}

export function distSegmentToSegment(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    distPointToSegment(ax, ay, cx, cy, dx, dy),
    distPointToSegment(bx, by, cx, cy, dx, dy),
    distPointToSegment(cx, cy, ax, ay, bx, by),
    distPointToSegment(dx, dy, ax, ay, bx, by),
  );
}

/**
 * Exact signed distance from (px, py) to an axis-aligned ellipse centered at origin
 * with semi-axes (a, b) > 0. Negative inside, 0 on boundary, positive outside.
 * Uses Eberly's robust quadrant bisection/Newton iteration.
 */
export function sdfEllipseLocal(px, py, a, b) {
  const x = Math.abs(px);
  const y = Math.abs(py);
  if (a <= 1e-9 || b <= 1e-9) return Math.hypot(x, y);
  if (Math.abs(a - b) <= 1e-6) return Math.hypot(x, y) - a;

  const inside = (x * x) / (a * a) + (y * y) / (b * b) <= 1;
  // Normalize so a >= b
  let u = x;
  let v = y;
  let ea = a;
  let eb = b;
  if (b > a) {
    u = y;
    v = x;
    ea = b;
    eb = a;
  }
  const ea2 = ea * ea;
  const eb2 = eb * eb;
  let cx = 0;
  let cy = 0;
  if (v === 0) {
    const numer = ea * u;
    const denom = ea2 - eb2;
    if (numer < denom) {
      const xde = numer / denom;
      cx = ea * xde;
      cy = eb * Math.sqrt(Math.max(0, 1 - xde * xde));
    } else {
      cx = ea;
      cy = 0;
    }
  } else if (u === 0) {
    cx = 0;
    cy = eb;
  } else {
    // Solve g(t) = (ea*u/(t+ea^2))^2 + (eb*v/(t+eb^2))^2 - 1 = 0 for t > -eb^2
    let t0 = -eb2 + eb * v;
    let t1 = -eb2 + Math.hypot(ea * u, eb * v);
    if (inside) {
      const g0 = (ea * u) ** 2 / (t0 + ea2) ** 2 + (eb * v) ** 2 / (t0 + eb2) ** 2 - 1;
      if (g0 < 0) {
        t1 = t0;
        t0 = -eb2 + 1e-12;
      }
    }
    let t = (t0 + t1) * 0.5;
    for (let iter = 0; iter < 40; iter += 1) {
      const r0 = (ea * u) / (t + ea2);
      const r1 = (eb * v) / (t + eb2);
      const g = r0 * r0 + r1 * r1 - 1;
      if (Math.abs(g) < 1e-11) break;
      if (g > 0) t0 = t;
      else t1 = t;
      t = (t0 + t1) * 0.5;
    }
    cx = (ea2 * u) / (t + ea2);
    cy = (eb2 * v) / (t + eb2);
  }
  const dist = Math.hypot(u - cx, v - cy);
  return inside ? -dist : dist;
}

/**
 * Exact signed distance from (px, py) to an axis-aligned stadium/OVAL centered at origin
 * with total width w and height h.
 */
export function sdfOvalLocal(px, py, w, h) {
  const hw = w / 2;
  const hh = h / 2;
  if (Math.abs(hw - hh) <= 1e-6) return Math.hypot(px, py) - hw;
  if (hw > hh) {
    const r = hh;
    const dx = Math.max(0, Math.abs(px) - (hw - r));
    return Math.hypot(dx, py) - r;
  }
  const r = hw;
  const dy = Math.max(0, Math.abs(py) - (hh - r));
  return Math.hypot(px, dy) - r;
}

/**
 * Exact signed distance from (px, py) to an axis-aligned (optionally rounded) RECT centered at origin.
 */
export function sdfRectLocal(px, py, w, h, radius = 0) {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.min(Math.max(0, radius || 0), hw, hh);
  const qx = Math.abs(px) - (hw - r);
  const qy = Math.abs(py) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Maximum outward Hausdorff bloat when conservatively replacing an ELLIPSE(w, h)
 * with its enclosing stadium OVAL(w, h). Returns 0 for equal-axis circles.
 */
export function ellipseToOvalMaxBloat(w, h) {
  const a = Math.max(Number(w) || 0, Number(h) || 0) / 2;
  const b = Math.min(Number(w) || 0, Number(h) || 0) / 2;
  if (b <= 1e-6 || Math.abs(a - b) <= 1e-4) return 0;
  let maxDist = 0;
  // Sample points on the stadium boundary in the first quadrant
  const flat = a - b;
  for (let i = 0; i <= 24; i += 1) {
    const x = (flat * i) / 24;
    const d = sdfEllipseLocal(x, b, a, b);
    if (d > maxDist) maxDist = d;
  }
  for (let i = 0; i <= 24; i += 1) {
    const ang = (Math.PI * 0.5 * i) / 24;
    const x = flat + b * Math.sin(ang);
    const y = b * Math.cos(ang);
    const d = sdfEllipseLocal(x, y, a, b);
    if (d > maxDist) maxDist = d;
  }
  return round3(maxDist);
}

/**
 * Signed distance from world point (px, py) to a pad's copper geometry.
 * Negative inside copper, 0 on edge, positive outside.
 */
export function sdfPointToPad(px, py, pad) {
  if (pad.shapeType === 'POLYGON' && Array.isArray(pad.polygon) && pad.polygon.length >= 3) {
    const d = distPointToPolyline(px, py, pad.polygon, true);
    return pointInPolygon(px, py, pad.polygon) ? -d : d;
  }
  const dx = px - pad.x;
  const dy = py - pad.y;
  const ang = (((Number(pad.angle) || 0) % 360) + 360) % 360;
  let lx = dx;
  let ly = dy;
  if (ang === 90) {
    lx = dy;
    ly = -dx;
  } else if (ang === 180) {
    lx = -dx;
    ly = -dy;
  } else if (ang === 270) {
    lx = -dy;
    ly = dx;
  } else if (ang !== 0) {
    const rad = (-ang * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    lx = dx * c - dy * s;
    ly = dx * s + dy * c;
  }
  const st = pad.shapeType || 'RECT';
  if (st === 'CIRCLE') return Math.hypot(lx, ly) - Math.max(pad.width, pad.height) / 2;
  if (st === 'ELLIPSE') return sdfEllipseLocal(lx, ly, pad.width / 2, pad.height / 2);
  if (st === 'OVAL') return sdfOvalLocal(lx, ly, pad.width, pad.height);
  if (st === 'ROUNDRECT' || pad.cornerRadius > 0) {
    return sdfRectLocal(lx, ly, pad.width, pad.height, pad.cornerRadius || Math.min(pad.width, pad.height) * 0.15);
  }
  return sdfRectLocal(lx, ly, pad.width, pad.height, 0);
}

export function padBBox(pad) {
  if (pad.shapeType === 'POLYGON' && Array.isArray(pad.polygon) && pad.polygon.length >= 3) {
    return pointsBBox(pad.polygon);
  }
  const hw = (pad.width || 0) / 2;
  const hh = (pad.height || 0) / 2;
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
  return { minX: pad.x - ex, minY: pad.y - ey, maxX: pad.x + ex, maxY: pad.y + ey };
}

export function layersOverlap(l1, l2) {
  const a = Number(l1);
  const b = Number(l2);
  if (a === b) return true;
  if (a === 12 || b === 12) return true; // Multi-layer (through-hole) intersects every copper layer
  return false;
}

export function isCopperLayer(layerId) {
  const lid = Number(layerId);
  return lid === 1 || lid === 2 || (lid >= 15 && lid <= 46);
}

export function isGroundNet(name) {
  const n = String(name || '').trim().toUpperCase();
  return /^(GND|AGND|DGND|PGND|VSS|AVSS|DVSS|EARTH|CHASSIS|SGND|GNDA|GNDD)(\d|_|$)/.test(n);
}

export function isPowerNet(name) {
  const n = String(name || '').trim().toUpperCase();
  if (!n || isGroundNet(n)) return false;
  return /^(\+?\d+V\d*|VCC|VDD|VDDA|VDDD|VBUS|VBAT|VSYS|VIN|VOUT|VREF|AVDD|DVDD|3V3|5V|1V8|2V5|12V|24V|VM|VRAW|PWR)/.test(n);
}

/**
 * Stitch multiple open outline polylines into closed loops (when outline is drawn as separate segments).
 */
function buildOutlineRings(rawPolylines) {
  const rings = [];
  const open = [];
  for (const pl of rawPolylines) {
    if (pl.length < 2) continue;
    const first = pl[0];
    const last = pl[pl.length - 1];
    if (pl.length >= 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1.0) {
      rings.push(pl);
    } else {
      open.push(pl.slice());
    }
  }
  while (open.length > 0) {
    const chain = open.shift();
    let changed = true;
    while (changed) {
      changed = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (chain.length >= 3 && Math.hypot(head[0] - tail[0], head[1] - tail[1]) <= 1.0) break;
      for (let i = 0; i < open.length; i += 1) {
        const seg = open[i];
        const s0 = seg[0];
        const s1 = seg[seg.length - 1];
        if (Math.hypot(tail[0] - s0[0], tail[1] - s0[1]) <= 1.0) {
          chain.push(...seg.slice(1));
          open.splice(i, 1);
          changed = true;
          break;
        }
        if (Math.hypot(tail[0] - s1[0], tail[1] - s1[1]) <= 1.0) {
          chain.push(...seg.slice(0, -1).reverse());
          open.splice(i, 1);
          changed = true;
          break;
        }
        if (Math.hypot(head[0] - s1[0], head[1] - s1[1]) <= 1.0) {
          chain.unshift(...seg.slice(0, -1));
          open.splice(i, 1);
          changed = true;
          break;
        }
        if (Math.hypot(head[0] - s0[0], head[1] - s0[1]) <= 1.0) {
          chain.unshift(...seg.slice(1).reverse());
          open.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    if (chain.length >= 3) rings.push(chain);
  }
  rings.sort((a, b) => Math.abs(polygonAreaSigned(b)) - Math.abs(polygonAreaSigned(a)));
  return rings;
}

function normalizePadShapeType(rawType) {
  const s = String(rawType || 'RECT').trim().toUpperCase();
  if (s === 'ELLIPSE') return 'ELLIPSE';
  if (s === 'OVAL') return 'OVAL';
  if (s === 'CIRCLE' || s === 'ROUND') return 'CIRCLE';
  if (s === 'ROUNDRECT' || s === 'ROUND_RECT' || s === 'ROUNDED_RECT') return 'ROUNDRECT';
  if (s === 'POLYGON' || s === 'POLY') return 'POLYGON';
  return 'RECT';
}

/**
 * Extract a full unified PCB model from parsed `.epcb2` sections.
 */
export function extractPcbModelFromSections(sections, fileName = 'board.epcb2') {
  const footprints = new Map();
  const devices = new Map();

  for (const sec of sections) {
    if (sec.docType === 'DEVICE') {
      const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
      devices.set(sec.uuid, { uuid: sec.uuid, title: meta.title || '', attributes: meta.attributes || {} });
    } else if (sec.docType === 'FOOTPRINT') {
      const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
      const pads = [];
      const polys = [];
      for (const r of sec.records) {
        if (r.head.type === 'PAD') {
          pads.push({ id: r.head.id, ...r.body });
        } else if (r.head.type === 'POLY') {
          polys.push({ id: r.head.id, ...r.body });
        }
      }
      footprints.set(sec.uuid, { uuid: sec.uuid, title: meta.title || '', pads, polys });
    }
  }

  const pcbSec = sections.find((s) => s.docType === 'PCB');
  if (!pcbSec) return null;

  const meta = pcbSec.records.find((r) => r.head.type === 'META')?.body || {};
  const layers = new Map();
  const layerPhys = [];
  const rawComps = [];
  const attrsByParent = new Map();
  const padNetMap = new Map(); // compId -> Map(padNum -> netName) & by padId
  const lines = [];
  const vias = [];
  const pours = [];
  const poured = [];
  const layerFills = [];
  const regions = [];
  const outlineRaw = [];
  const strings = [];
  const nets = new Map();
  const rules = {
    clearanceMil: 6,
    copperToEdgeMil: 11.81,
    minTraceMil: 5,
    defTraceMil: 10,
    minViaHoleMil: 11.81,
    defViaHoleMil: 12,
    minViaOdMil: 19.68,
    defViaOdMil: 24,
    thermalReliefSmd: null,
    thermalReliefTh: null,
    viaTented: null,
  };

  for (const r of pcbSec.records) {
    const { head, body } = r;
    const t = head.type;
    if (t === 'LAYER') {
      const tup = parseIdTuple(head.id);
      const lid = tup ? Number(tup[1]) : Number(body.layerId);
      if (Number.isFinite(lid)) {
        layers.set(lid, {
          id: lid,
          type: String(body.layerType || '').toUpperCase(),
          name: body.layerName || `L${lid}`,
          use: Boolean(body.use),
          show: Boolean(body.show),
          color: body.activeColor || '',
        });
      }
    } else if (t === 'LAYER_PHYS') {
      const tup = parseIdTuple(head.id);
      const lid = tup ? Number(tup[1]) : null;
      layerPhys.push({ id: lid, ...body });
    } else if (t === 'COMPONENT') {
      rawComps.push({ id: head.id, ...body });
    } else if (t === 'ATTR' && body.parentId) {
      if (!attrsByParent.has(body.parentId)) attrsByParent.set(body.parentId, []);
      attrsByParent.get(body.parentId).push({ id: head.id, ...body });
    } else if (t === 'PAD_NET') {
      const tup = parseIdTuple(head.id);
      if (tup && tup.length >= 3) {
        const compId = String(tup[1]);
        const padNum = String(tup[2]);
        const padId = tup[3] ? String(tup[3]) : '';
        if (!padNetMap.has(compId)) padNetMap.set(compId, { byNum: new Map(), byId: new Map() });
        const entry = padNetMap.get(compId);
        if (padNum) entry.byNum.set(padNum, body.padNet || '');
        if (padId) entry.byId.set(padId, body.padNet || '');
      }
    } else if (t === 'LINE') {
      lines.push({
        id: head.id,
        net: String(body.netName || '').trim(),
        layerId: Number(body.layerId),
        x1: Number(body.startX),
        y1: Number(body.startY),
        x2: Number(body.endX),
        y2: Number(body.endY),
        width: Number(body.width) || 0,
        locked: Boolean(body.locked),
      });
    } else if (t === 'VIA') {
      vias.push({
        id: head.id,
        net: String(body.netName || '').trim(),
        x: Number(body.centerX),
        y: Number(body.centerY),
        holeDiameter: Number(body.holeDiameter) || 0,
        viaDiameter: Number(body.viaDiameter) || 0,
        viaType: String(body.viaType || 'NORMAL').toUpperCase(),
        locked: Boolean(body.locked),
      });
    } else if (t === 'POUR') {
      pours.push({
        id: head.id,
        net: String(body.netName || '').trim(),
        layerId: Number(body.layerId),
        name: body.name || head.id,
        rings: expandEdaPathList(body.path),
        keepIsland: Boolean(body.keepIsland),
        locked: Boolean(body.locked),
      });
    } else if (t === 'POURED') {
      const tup = parseIdTuple(head.id);
      const pourId = tup ? String(tup[1]) : head.id;
      const rings = [];
      for (const pf of body.pourFill || []) {
        if (pf.fill === false) continue;
        rings.push(
          ...expandEdaPathList(pf.path).map((ring) => ring.map(([x, y]) => [x * POURED_COORD_SCALE, y * POURED_COORD_SCALE])),
        );
      }
      poured.push({ id: head.id, pourId, rings });
    } else if (t === 'LAYER_FILL') {
      const tup = parseIdTuple(head.id);
      const lid = tup ? Number(tup[1]) : null;
      for (const lf of body.fill || []) {
        const rings = expandEdaPathList(lf.path);
        if (rings.length === 0) continue;
        layerFills.push({
          layerId: Number(lf.layerId ?? lid),
          net: String(lf.netName || '').trim(),
          rings,
        });
      }
    } else if (t === 'REGION') {
      regions.push({
        id: head.id,
        layerId: Number(body.layerId),
        name: body.name || head.id,
        regionType: String(body.regionType || '').toUpperCase(),
        prohibitType: Array.isArray(body.prohibitType) ? body.prohibitType.map((s) => String(s).toUpperCase()) : [],
        rings: expandEdaPathList(body.path),
        locked: Boolean(body.locked),
      });
    } else if (t === 'POLY') {
      const lid = Number(body.layerId);
      if (lid === 11) {
        outlineRaw.push(...expandEdaPathList(body.path));
      }
    } else if (t === 'STRING') {
      strings.push({
        id: head.id,
        layerId: Number(body.layerId),
        text: String(body.text || ''),
        x: Number(body.x),
        y: Number(body.y),
        fontSize: Number(body.fontSize) || 30,
        strokeWidth: Number(body.strokeWidth) || 5,
        angle: Number(body.angle) || 0,
        origin: String(body.origin || 'LEFT_BOTTOM').toUpperCase(),
        mirror: Boolean(body.mirror),
        source: 'STRING',
      });
    } else if (t === 'NET') {
      const tup = parseIdTuple(head.id);
      const name = tup ? String(tup[1] || '').trim() : String(body.name || '').trim();
      if (name) {
        nets.set(name, {
          name,
          netType: body.netType || null,
          differentialName: body.differentialName || null,
          isPositiveNet: Boolean(body.isPositiveNet),
          equalLengthGroupName: body.equalLengthGroupName || null,
        });
      }
    } else if (t === 'RULE' && body.ruleState === 'DEFAULT') {
      const tup = parseIdTuple(head.id);
      const kind = tup ? String(tup[1]) : '';
      const ctx = body.ruleContext || {};
      if (kind === 'TRACK') {
        const c0 = ctx.track?.content?.[0];
        if (c0?.stroMin > 0) rules.minTraceMil = round2(c0.stroMin);
        if (c0?.stroDef > 0) rules.defTraceMil = round2(c0.stroDef);
      } else if (kind === 'RADIUS') {
        if (ctx.minInner > 0) rules.minViaHoleMil = round2(ctx.minInner * 2);
        if (ctx.defInner > 0) rules.defViaHoleMil = round2(ctx.defInner * 2);
        if (ctx.minRadius > 0) rules.minViaOdMil = round2(ctx.minRadius * 2);
        if (ctx.defRadius > 0) rules.defViaOdMil = round2(ctx.defRadius * 2);
      } else if (kind === 'COPPER') {
        const sgl = ctx.sglPad?.content?.[0]?.connType;
        const mul = ctx.mulPad?.content?.[0]?.connType;
        if (sgl) rules.thermalReliefSmd = String(sgl).toUpperCase();
        if (mul) rules.thermalReliefTh = String(mul).toUpperCase();
      } else if (kind === 'SOLDER') {
        if (ctx.viaTopExpan !== undefined && ctx.viaTopExpan !== null) {
          rules.viaTented = Number(ctx.viaTopExpan) <= -500;
        }
      } else if (kind === 'SAFE') {
        const mat = ctx.safeSpacing?.[0]?.content;
        if (Array.isArray(mat)) {
          // Track-to-track is typically row 1 col 1 or row 0 col 0
          const vals = mat.flat().filter((v) => typeof v === 'number' && v > 0);
          if (vals.length > 0) rules.clearanceMil = round2(Math.min(...vals));
          // Last row often contains board-outline spacing (~11.81 mil)
          if (mat.length >= 6 && Array.isArray(mat[6]) && typeof mat[6][0] === 'number' && mat[6][0] > 0) {
            rules.copperToEdgeMil = round2(mat[6][0]);
          }
        }
      }
    }
  }

  // Also include LINE segments drawn directly on layer 11 (board outline)
  const copperLines = [];
  for (const ln of lines) {
    if (ln.layerId === 11) {
      outlineRaw.push([[ln.x1, ln.y1], [ln.x2, ln.y2]]);
    } else if (isCopperLayer(ln.layerId)) {
      copperLines.push(ln);
    }
  }

  // Determine enabled copper layers (fixes v1.5 bug where LAYER_PHYS.material was "")
  const enabledCopperLayers = [...layers.values()]
    .filter((l) => l.use && ['TOP', 'BOTTOM', 'SIGNAL', 'PLANE'].includes(l.type))
    .sort((a, b) => {
      const ord = (x) => (x.id === 1 ? 0 : x.id === 2 ? 999 : x.id);
      return ord(a) - ord(b);
    });
  const copperLayers = enabledCopperLayers.length >= 2 ? enabledCopperLayers.length : 2;
  const signalLayerIds = enabledCopperLayers.filter((l) => l.type !== 'PLANE').map((l) => l.id);
  if (signalLayerIds.length === 0) signalLayerIds.push(1, 2);
  const planeLayerIds = enabledCopperLayers.filter((l) => l.type === 'PLANE').map((l) => l.id);

  // Build world components & pads
  const components = [];
  const allPads = [];
  const silkTexts = [...strings.filter((s) => s.layerId === 3 || s.layerId === 4)];

  for (const c of rawComps) {
    const aList = attrsByParent.get(c.id) || [];
    const aMap = Object.fromEntries(aList.map((a) => [a.key, a.value]));
    const dev = devices.get(aMap.Device || '');
    const fpUuid = aMap.Footprint || dev?.attributes?.Footprint || '';
    const fp = footprints.get(fpUuid);
    const des = String(aMap.Designator || '').trim();
    const isBottom = Number(c.layerId) === 2;
    const compAngle = Number(c.angle) || 0;
    const pnEntry = padNetMap.get(c.id);

    const compPads = [];
    for (const rp of fp?.pads || []) {
      const dp = rp.defaultPad || {};
      const hl = rp.hole || null;
      const wp = transformPcbPoint(rp.centerX, rp.centerY, c.x, c.y, compAngle, isBottom);
      const padNum = String(rp.num ?? '').trim();
      const net = String(pnEntry?.byId.get(rp.id) ?? pnEntry?.byNum.get(padNum) ?? rp.netName ?? '').trim();
      const shapeType = normalizePadShapeType(dp.padType);
      const width = Number(dp.width) || 0;
      const height = Number(dp.height) || width;
      const padLayer = mirrorLayerId(rp.layerId, isBottom);
      const angle = (((compAngle + (Number(rp.padAngle) || 0)) % 360) + 360) % 360;
      const holeWidth = hl ? Number(hl.width) || 0 : 0;
      const holeHeight = hl ? Number(hl.height) || holeWidth : 0;
      const hasHole = holeWidth > 0;
      const plated = rp.plated !== false;
      const isOblongEllipse = shapeType === 'ELLIPSE' && Math.abs(width - height) > 1e-3;
      const pad = {
        id: `${c.id}:${rp.id}`,
        compId: c.id,
        designator: des || c.id,
        padNumber: padNum || rp.id,
        ref: `${des || c.id}.${padNum || rp.id}`,
        net,
        layerId: padLayer,
        x: wp.x,
        y: wp.y,
        width: round3(width),
        height: round3(height),
        angle,
        shapeType,
        cornerRadius: Number(dp.radius) || 0,
        isOblongEllipse,
        hasHole,
        plated,
        holeWidth: round3(holeWidth),
        holeHeight: round3(holeHeight),
        padKind: String(rp.padType || 'NORMAL').toUpperCase(),
        isThroughHole: padLayer === 12 || (hasHole && plated),
        isNpMountHole: hasHole && !plated && width <= holeWidth + 1,
      };
      if (shapeType === 'POLYGON' && Array.isArray(dp.path)) {
        const rings = expandEdaPathList(dp.path);
        if (rings[0]) {
          // POLYGON pad paths are already expressed in footprint-local
          // coordinates. Adding centerX/centerY a second time moves the pad
          // far away from its component and corrupts all clearance checks.
          pad.polygon = rings[0].map(([lx, ly]) => {
            const p = transformPcbPoint(lx, ly, c.x, c.y, compAngle, isBottom);
            return [p.x, p.y];
          });
        }
      }
      compPads.push(pad);
      allPads.push(pad);
    }

    // Transform footprint silkscreen polys for rendering
    const silkPolys = [];
    for (const pl of fp?.polys || []) {
      const lid = mirrorLayerId(pl.layerId, isBottom);
      if (lid !== 3 && lid !== 4) continue;
      for (const ring of expandEdaPathList(pl.path)) {
        silkPolys.push({
          layerId: lid,
          width: Number(pl.width) || 5,
          points: ring.map(([lx, ly]) => {
            const p = transformPcbPoint(lx, ly, c.x, c.y, compAngle, isBottom);
            return [p.x, p.y];
          }),
        });
      }
    }

    // Visible Designator/Name silkscreen attributes
    for (const a of aList) {
      if ((a.key === 'Designator' || a.key === 'Name') && a.valueVisible === true && a.x !== null && a.y !== null) {
        const lid = Number(a.layerId) || (isBottom ? 4 : 3);
        if (lid === 3 || lid === 4) {
          silkTexts.push({
            id: a.id,
            owner: `${des || c.id}.${a.key}`,
            designator: des || c.id,
            layerId: lid,
            text: String(a.value || ''),
            x: Number(a.x),
            y: Number(a.y),
            fontSize: Number(a.fontSize) || 30,
            strokeWidth: Number(a.strokeWidth) || 5,
            angle: Number(a.angle) || 0,
            origin: String(a.origin || 'LEFT_BOTTOM').toUpperCase(),
            mirror: Boolean(a.mirror),
            source: 'ATTR',
          });
        }
      }
    }

    // Component bbox from pads (fallback to small anchor box)
    const padBoxes = compPads.map(padBBox).filter(Boolean);
    const bbox = padBoxes.length > 0
      ? {
          minX: Math.min(...padBoxes.map((b) => b.minX)),
          minY: Math.min(...padBoxes.map((b) => b.minY)),
          maxX: Math.max(...padBoxes.map((b) => b.maxX)),
          maxY: Math.max(...padBoxes.map((b) => b.maxY)),
        }
      : { minX: c.x - 10, minY: c.y - 10, maxX: c.x + 10, maxY: c.y + 10 };

    components.push({
      id: c.id,
      designator: des,
      name: String(aMap.Name || dev?.attributes?.Value || dev?.title || '').trim(),
      value: String(dev?.attributes?.Value || aMap.Name || '').trim(),
      deviceUuid: aMap.Device || '',
      deviceTitle: dev?.title || '',
      footprintUuid: fpUuid,
      footprintTitle: fp?.title || '',
      layerId: Number(c.layerId) || 1,
      x: round3(c.x),
      y: round3(c.y),
      angle: compAngle,
      locked: Boolean(c.locked),
      channelId: c.attrs?.['Channel ID'] || '',
      uniqueId: c.attrs?.['Unique ID'] || '',
      addIntoBom: String(aMap['Add into BOM'] ?? dev?.attributes?.['Add into BOM'] ?? 'yes').toLowerCase() !== 'no',
      bbox,
      pads: compPads,
      silkPolys,
    });
  }

  // Link POURED fills to parent POUR net/layer
  const pourById = new Map(pours.map((p) => [p.id, p]));
  const pouredEnriched = poured.map((pd) => {
    const parent = pourById.get(pd.pourId);
    return {
      ...pd,
      net: parent?.net || '',
      layerId: parent?.layerId ?? null,
    };
  });

  // 保留热焊盘辐条作为连通性分析用的显式铜段。它们不放入 copperLines，
  // 避免 plan-apply 重建辐条，也避免把它们计入人工布线长度。
  const pouredStrokes = [];
  for (const r of pcbSec.records) {
    if (r.head.type !== 'POURED') continue;
    const tup = parseIdTuple(r.head.id);
    const pourId = tup ? String(tup[1]) : r.head.id;
    const parent = pourById.get(pourId);
    if (!parent?.net || !Number.isFinite(parent.layerId)) continue;
    for (const pf of r.body.pourFill || []) {
      if (pf.fill !== false) continue;
      const rings = expandEdaPathList(pf.path).map((ring) => ring.map(([x, y]) => [x * POURED_COORD_SCALE, y * POURED_COORD_SCALE]));
      for (let ri = 0; ri < rings.length; ri += 1) {
        const ring = rings[ri];
        for (let i = 1; i < ring.length; i += 1) {
          const [x1, y1] = ring[i - 1];
          const [x2, y2] = ring[i];
          if (Math.hypot(x2 - x1, y2 - y1) <= EPS) continue;
          pouredStrokes.push({
            id: `${r.head.id}:stroke:${ri}:${i}`,
            net: parent.net,
            layerId: parent.layerId,
            x1: Number(x1),
            y1: Number(y1),
            x2: Number(x2),
            y2: Number(y2),
            width: Number(pf.strokeWidth) || 0,
            locked: false,
            source: 'POURED',
          });
        }
      }
    }
  }

  const outlineRings = buildOutlineRings(outlineRaw);
  const outlineBBox = outlineRings.length > 0 ? pointsBBox(outlineRings[0]) : null;

  return {
    sourceType: 'epcb2',
    file: fileName,
    title: meta.title || path.basename(fileName, path.extname(fileName)),
    copperLayers,
    enabledCopperLayers,
    signalLayerIds,
    planeLayerIds,
    layers: Object.fromEntries([...layers.entries()]),
    stackup: layerPhys.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0)),
    rules,
    outline: {
      rings: outlineRings,
      outer: outlineRings[0] || null,
      bbox: outlineBBox,
      widthMm: outlineBBox ? milToMm(outlineBBox.maxX - outlineBBox.minX) : null,
      heightMm: outlineBBox ? milToMm(outlineBBox.maxY - outlineBBox.minY) : null,
    },
    components,
    pads: allPads,
    lines,
    copperLines,
    vias,
    pours,
    poured: pouredEnriched,
    pouredStrokes,
    layerFills,
    regions,
    silkTexts,
    nets,
  };
}

/**
 * Extract a unified PCB model from an `easyeda pcb dump --include-copper` JSON file.
 */
export function extractPcbModelFromBoardDump(dump, fileName = 'board.json') {
  const copper = dump.copper || {};
  const rulesRaw = dump.rules || {};
  const copperLayers = Number(dump.copperLayers) || 2;
  const signalLayerIds = copperLayers >= 4 ? [1, 15, 2] : [1, 2];
  const planeLayerIds = copperLayers >= 4 ? [16] : [];
  const enabledCopperLayers = [
    { id: 1, type: 'TOP', name: 'Top Layer', use: true },
    ...(copperLayers >= 4
      ? [
          { id: 15, type: 'SIGNAL', name: 'Inner1', use: true },
          { id: 16, type: 'PLANE', name: 'Inner2', use: true },
        ]
      : []),
    { id: 2, type: 'BOTTOM', name: 'Bottom Layer', use: true },
  ];

  const rules = {
    clearanceMil: Number(rulesRaw.clearanceMil ?? rulesRaw.clearanceTrackTrackMil ?? 6),
    copperToEdgeMil: Number(rulesRaw.copperToEdgeMil ?? 11.81),
    minTraceMil: Number(rulesRaw.trackWidthMinMil ?? 5),
    defTraceMil: Number(rulesRaw.trackWidthMil ?? 10),
    minViaHoleMil: Number(rulesRaw.viaDrillMil ?? 12),
    defViaHoleMil: Number(rulesRaw.viaDrillMil ?? 12),
    minViaOdMil: Number(rulesRaw.viaDiameterMil ?? 24),
    defViaOdMil: Number(rulesRaw.viaDiameterMil ?? 24),
  };

  const components = [];
  const allPads = [];
  const nets = new Map();

  for (const c of dump.components || []) {
    const des = String(c.designator || c.primitiveId || '').trim();
    const compPads = [];
    for (const rp of c.pads || []) {
      const sh = rp.shape;
      let shapeType = 'RECT';
      let w = Number(rp.width) || 0;
      let h = Number(rp.height) || w;
      let cornerRadius = 0;
      let polygon = null;
      if (Array.isArray(sh) && sh.length > 0) {
        shapeType = normalizePadShapeType(sh[0]);
        if (shapeType === 'CIRCLE') {
          w = Number(sh[1]) || w;
          h = w;
        } else if (shapeType === 'POLYGON') {
          if (Array.isArray(sh[1])) {
            const rings = expandEdaPathList(sh[1]);
            if (rings[0]) polygon = rings[0];
          }
        } else {
          if (Number(sh[1]) > 0) w = Number(sh[1]);
          if (Number(sh[2]) > 0) h = Number(sh[2]);
          if (Number(sh[3]) > 0) cornerRadius = Number(sh[3]);
        }
      } else if (typeof sh === 'string') {
        shapeType = normalizePadShapeType(sh);
      }
      const padLayer = Number(rp.layer ?? rp.layerId ?? 1);
      const net = String(rp.net || rp.netName || '').trim();
      if (net && !nets.has(net)) nets.set(net, { name: net, differentialName: null, isPositiveNet: false, equalLengthGroupName: null });
      const hole = rp.holeGeometry || rp.hole || null;
      const holeWidth = Number(hole?.diameterMil ?? hole?.widthMil ?? hole?.width ?? 0) || 0;
      const holeHeight = Number(hole?.lengthMil ?? hole?.heightMil ?? hole?.height ?? holeWidth) || 0;
      const isOblongEllipse = shapeType === 'ELLIPSE' && Math.abs(w - h) > 1e-3;
      const pad = {
        id: rp.primitiveId || `${des}.${rp.padNumber}`,
        compId: c.primitiveId || des,
        designator: des,
        padNumber: String(rp.padNumber ?? '').trim(),
        ref: `${des}.${rp.padNumber ?? ''}`,
        net,
        layerId: padLayer,
        x: round3(rp.x),
        y: round3(rp.y),
        width: round3(w),
        height: round3(h),
        angle: Number(rp.rotation ?? rp.angle ?? 0),
        shapeType,
        cornerRadius,
        polygon,
        isOblongEllipse,
        hasHole: holeWidth > 0,
        plated: rp.plated !== false,
        holeWidth: round3(holeWidth),
        holeHeight: round3(holeHeight),
        padKind: 'NORMAL',
        isThroughHole: padLayer === 12 || (holeWidth > 0 && rp.plated !== false),
        isNpMountHole: holeWidth > 0 && rp.plated === false,
      };
      compPads.push(pad);
      allPads.push(pad);
    }
    const compPadBoxes = compPads.map(padBBox).filter(Boolean);
    const compBBox = c.bbox || (compPadBoxes.length > 0
      ? {
          minX: Math.min(...compPadBoxes.map((b) => b.minX)),
          minY: Math.min(...compPadBoxes.map((b) => b.minY)),
          maxX: Math.max(...compPadBoxes.map((b) => b.maxX)),
          maxY: Math.max(...compPadBoxes.map((b) => b.maxY)),
        }
      : { minX: round3(c.x) - 10, minY: round3(c.y) - 10, maxX: round3(c.x) + 10, maxY: round3(c.y) + 10 });
    components.push({
      id: c.primitiveId || des,
      designator: des,
      name: String(c.value || c.name || '').trim(),
      value: String(c.value || c.device || '').trim(),
      deviceTitle: String(c.device || '').trim(),
      footprintTitle: String(c.footprint || '').trim(),
      layerId: Number(c.layer ?? 1),
      x: round3(c.x),
      y: round3(c.y),
      angle: Number(c.rotation ?? 0),
      locked: Boolean(c.locked),
      addIntoBom: c.addIntoBom !== false,
      bbox: compBBox,
      pads: compPads,
      silkPolys: [],
    });
  }

  const rawLines = copper.lines || dump.routedLines || [];
  const copperLines = rawLines.map((ln, idx) => ({
    id: ln.primitiveId || `ln_${idx}`,
    net: String(ln.net || ln.netName || '').trim(),
    layerId: Number(ln.layer ?? ln.layerId ?? 1),
    x1: Number(ln.x1 ?? ln.startX),
    y1: Number(ln.y1 ?? ln.startY),
    x2: Number(ln.x2 ?? ln.endX),
    y2: Number(ln.y2 ?? ln.endY),
    width: Number(ln.width ?? ln.widthMil ?? 0),
    locked: Boolean(ln.locked),
  }));

  const vias = (copper.vias || []).map((v, idx) => ({
    id: v.primitiveId || `via_${idx}`,
    net: String(v.net || v.netName || '').trim(),
    x: Number(v.x ?? v.centerX),
    y: Number(v.y ?? v.centerY),
    holeDiameter: Number(v.drillMil ?? v.holeDiameter ?? v.hole ?? 0),
    viaDiameter: Number(v.diameterMil ?? v.viaDiameter ?? v.diameter ?? 0),
    viaType: String(v.viaType || 'NORMAL').toUpperCase(),
    locked: Boolean(v.locked),
  }));

  const regions = (copper.regions || []).map((rg, idx) => ({
    id: rg.primitiveId || `rg_${idx}`,
    layerId: Number(rg.layer ?? rg.layerId ?? 1),
    name: rg.name || `rg_${idx}`,
    regionType: 'PROHIBIT',
    prohibitType: Array.isArray(rg.rules || rg.prohibitType) ? (rg.rules || rg.prohibitType).map((s) => String(s).toUpperCase()) : ['TRACK', 'VIA', 'COPPER'],
    rings: Array.isArray(rg.points) ? [rg.points] : expandEdaPathList(rg.path),
    locked: Boolean(rg.locked),
  }));

  const outlinePts = Array.isArray(dump.outline?.points) ? dump.outline.points : null;
  const outlineBBox = dump.outline?.bbox || (outlinePts ? pointsBBox(outlinePts) : null);

  return {
    sourceType: 'board-dump',
    file: fileName,
    title: dump.project?.name || path.basename(fileName, '.json'),
    copperLayers,
    enabledCopperLayers,
    signalLayerIds,
    planeLayerIds,
    layers: {},
    stackup: [],
    rules,
    outline: {
      rings: outlinePts ? [outlinePts] : [],
      outer: outlinePts,
      bbox: outlineBBox,
      widthMm: outlineBBox ? milToMm(outlineBBox.maxX - outlineBBox.minX) : null,
      heightMm: outlineBBox ? milToMm(outlineBBox.maxY - outlineBBox.minY) : null,
    },
    components,
    pads: allPads,
    lines: copperLines,
    copperLines,
    vias,
    pours: [],
    poured: [],
    pouredStrokes: [],
    layerFills: [],
    regions,
    silkTexts: [],
    nets,
  };
}

/**
 * Load a unified PCB model from `.epcb2`, `.eprj3` (file or folder), or `board.json`.
 */
export function loadPcbModel(targetPath) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) throw new Error(`PCB input not found: ${abs}`);
  const st = fs.statSync(abs);
  let epcbFile = null;
  if (st.isFile() && abs.toLowerCase().endsWith('.json')) {
    const dump = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
    return extractPcbModelFromBoardDump(dump, path.basename(abs));
  }
  if (st.isFile() && abs.toLowerCase().endsWith('.epcb2')) {
    epcbFile = abs;
  } else {
    const dir = st.isDirectory() ? abs : path.dirname(abs);
    const found = [];
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === '.git' || ent.name === '.lceda-checkpoints' || ent.name === '.lceda-trials') continue;
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name.toLowerCase().endsWith('.epcb2')) found.push(full);
      }
    };
    walk(dir);
    found.sort();
    if (found.length === 0) throw new Error(`No .epcb2 file found under ${dir}`);
    // 工程可能同时保留空的历史 PCB1 和当前实际板。直接取第一个文件会把
    // 空板送进路由器并产生虚假的完美结果，因此探测全部候选并选择几何最完整的板。
    const candidates = [];
    for (const file of found) {
      const parsed = parseEdaDocument(file);
      const candidate = extractPcbModelFromSections(parsed.sections, path.basename(file));
      if (!candidate) continue;
      const score =
        candidate.components.length * 1000 +
        candidate.pads.length * 10 +
        candidate.copperLines.length * 2 +
        candidate.vias.length * 2 +
        candidate.pours.length +
        (candidate.outline?.outer ? 100 : 0);
      candidates.push({ file, candidate, score, parseErrors: parsed.parseErrors });
    }
    if (candidates.length === 0) throw new Error(`No PCB section found under ${dir}`);
    candidates.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    if (candidates[0].score <= 0) {
      throw new Error(`No usable PCB geometry found under ${dir}`);
    }
    epcbFile = candidates[0].file;
  }
  const { sections, parseErrors } = parseEdaDocument(epcbFile);
  const model = extractPcbModelFromSections(sections, path.basename(epcbFile));
  if (!model) throw new Error(`No PCB section found inside ${epcbFile}`);
  model.parseErrors = parseErrors;
  model.sourcePath = epcbFile;
  return model;
}
