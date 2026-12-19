#!/usr/bin/env node
/**
 * Reusable schematic beautification spec validator, T-junction wire splitter,
 * and JLCEDA Pro 4.1 `eda.*` invoke script generator.
 *
 * Implements skills/pcb-design-workflow/references/schematic-style-guide.md:
 *   - Slate-blue/gray dashed functional-zone boxes (#5C768D / #64748B)
 *   - Three-tier annotations (bold title, muted 1-line subtitle, bottom PCB/assembly note)
 *   - Automatic splitting of orthogonal wires at interior T-junctions so JLCEDA Pro
 *     renders junction dots reliably (>= 3 wire endpoints meeting at the junction)
 *   - Upright, non-italic Designator/Name styling (#1E3A5F bold / #334155 regular)
 *   - Safe A4 title block update (showValue: false for Company/Version to avoid duplicate
 *     floating text below the bottom border in Drawing-Symbol_A4)
 *   - Optional dangling-pin or explicit NC marker placement
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_THEME = {
  zoneStroke: '#5C768D',
  zoneFill: 'none',
  zoneStrokeWidth: 1,
  zoneStrokeStyle: 1, // SHORT_DASH
  titleColor: '#2C3E50',
  titleSize: 15,
  subtitleColor: '#64748B',
  subtitleSize: 8.5,
  noteColor: '#1E293B',
  noteSize: 8.5,
  fontFamily: 'Microsoft YaHei',
  wireColor: '#008000',
  wireWidth: 1,
  designatorColor: '#1E3A5F',
  valueColor: '#334155',
  designatorSize: 9,
  valueSize: 8.5,
};

const SHEET_SIZES = {
  A4: { width: 1170, height: 825 },
  A3: { width: 1650, height: 1170 },
  A2: { width: 2340, height: 1650 },
};

const ALIGN_MAP = {
  LEFT_TOP: 1,
  LEFT_MIDDLE: 2,
  LEFT_BOTTOM: 3,
  CENTER_TOP: 4,
  CENTER_MIDDLE: 5,
  CENTER_BOTTOM: 6,
  RIGHT_TOP: 7,
  RIGHT_MIDDLE: 8,
  RIGHT_BOTTOM: 9,
};

const EPS = 0.01;

function rectIntersects(a, b) {
  return a.x0 < b.x1 - EPS && a.x1 > b.x0 + EPS && a.y0 < b.y1 - EPS && a.y1 > b.y0 + EPS;
}

function resolveAlign(val, fallback = 3) {
  if (typeof val === 'number' && Number.isInteger(val)) return val;
  if (typeof val === 'string') {
    const key = val.trim().toUpperCase();
    if (Object.prototype.hasOwnProperty.call(ALIGN_MAP, key)) return ALIGN_MAP[key];
  }
  return fallback;
}

export function getTitleBlockKeepout(sheetSize = 'A4', margin = 25, customDimensions = null) {
  const dims =
    customDimensions && customDimensions.width && customDimensions.height
      ? customDimensions
      : SHEET_SIZES[String(sheetSize).toUpperCase()] || SHEET_SIZES.A4;
  // Standard JLCEDA Drawing-Symbol_A4 bottom-right title block (~60% x 23%)
  const tbW = Math.min(700, Math.round(dims.width * 0.598));
  const tbH = Math.min(180, Math.round(dims.height * 0.218));
  const raw = {
    x0: dims.width - 10 - tbW,
    y0: 10,
    x1: dims.width - 10,
    y1: 10 + tbH,
  };
  const padded = {
    x0: raw.x0 - margin,
    y0: raw.y0,
    x1: raw.x1,
    y1: raw.y1 + margin,
  };
  return { dims, raw, padded };
}

/**
 * Expand polyline wires into atomic orthogonal 2-point segments and split any segment
 * wherever another segment's endpoint lands strictly inside its interior.
 */
export function splitWiresAtTJunctions(wires = []) {
  const atomic = [];
  for (const w of wires) {
    const pts = Array.isArray(w.points) ? w.points : Array.isArray(w.coords) ? w.coords : [];
    const net = w.net || '';
    const color = w.color || null;
    if (pts.length < 4 || pts.length % 2 !== 0) {
      throw new Error(`Wire points must contain an even count >= 4 (got ${JSON.stringify(pts)})`);
    }
    for (let i = 0; i < pts.length - 2; i += 2) {
      const x1 = Number(pts[i]);
      const y1 = Number(pts[i + 1]);
      const x2 = Number(pts[i + 2]);
      const y2 = Number(pts[i + 3]);
      if (Math.abs(x1 - x2) <= EPS && Math.abs(y1 - y2) <= EPS) continue;
      if (Math.abs(x1 - x2) > EPS && Math.abs(y1 - y2) > EPS) {
        throw new Error(`Non-orthogonal wire segment (${x1},${y1}) -> (${x2},${y2}); use 90-degree segments only`);
      }
      atomic.push({ x1, y1, x2, y2, net, color });
    }
  }

  // Collect all unique endpoints
  const endpoints = [];
  const epSeen = new Set();
  const addEp = (x, y) => {
    const k = `${Math.round(x * 100)},${Math.round(y * 100)}`;
    if (!epSeen.has(k)) {
      epSeen.add(k);
      endpoints.push({ x, y });
    }
  };
  for (const s of atomic) {
    addEp(s.x1, s.y1);
    addEp(s.x2, s.y2);
  }

  const splitOut = [];
  const segSeen = new Set();
  let splitCount = 0;

  for (const s of atomic) {
    const isHoriz = Math.abs(s.y1 - s.y2) <= EPS;
    const cuts = [];
    if (isHoriz) {
      const lo = Math.min(s.x1, s.x2);
      const hi = Math.max(s.x1, s.x2);
      for (const ep of endpoints) {
        if (Math.abs(ep.y - s.y1) <= EPS && ep.x > lo + EPS && ep.x < hi - EPS) {
          cuts.push(ep.x);
        }
      }
      cuts.sort((a, b) => a - b);
      const xs = [lo, ...cuts, hi];
      if (cuts.length > 0) splitCount += cuts.length;
      for (let i = 0; i < xs.length - 1; i += 1) {
        const ax = xs[i];
        const bx = xs[i + 1];
        if (bx - ax <= EPS) continue;
        const key = `H:${Math.round(ax * 100)},${Math.round(s.y1 * 100)}->${Math.round(bx * 100)}`;
        if (segSeen.has(key)) continue;
        segSeen.add(key);
        // Attach net label only once (on the longest or first sub-segment)
        splitOut.push({ coords: [ax, s.y1, bx, s.y1], net: i === 0 ? s.net : '', color: s.color });
      }
    } else {
      const lo = Math.min(s.y1, s.y2);
      const hi = Math.max(s.y1, s.y2);
      for (const ep of endpoints) {
        if (Math.abs(ep.x - s.x1) <= EPS && ep.y > lo + EPS && ep.y < hi - EPS) {
          cuts.push(ep.y);
        }
      }
      cuts.sort((a, b) => a - b);
      const ys = [lo, ...cuts, hi];
      if (cuts.length > 0) splitCount += cuts.length;
      for (let i = 0; i < ys.length - 1; i += 1) {
        const ay = ys[i];
        const by = ys[i + 1];
        if (by - ay <= EPS) continue;
        const key = `V:${Math.round(s.x1 * 100)},${Math.round(ay * 100)}->${Math.round(by * 100)}`;
        if (segSeen.has(key)) continue;
        segSeen.add(key);
        splitOut.push({ coords: [s.x1, ay, s.x1, by], net: i === 0 ? s.net : '', color: s.color });
      }
    }
  }
  return { segments: splitOut, splitCount, inputSegments: atomic.length };
}

export function validateSpec(spec) {
  const errors = [];
  const warnings = [];
  if (!spec || typeof spec !== 'object') {
    return { valid: false, errors: ['Spec must be a JSON object'], warnings };
  }

  const mode = spec.mode || 'polish';
  if (!['polish', 'layout'].includes(mode)) {
    errors.push(`Invalid mode "${mode}" (expected "polish" or "layout")`);
  }

  const sheetSize = spec.sheetSize || 'A4';
  const margin = spec.titleBlockMargin ?? 25;
  const { dims, raw: tbRaw, padded: tbPadded } = getTitleBlockKeepout(sheetSize, margin, spec.sheetDimensions);

  const zones = Array.isArray(spec.zones) ? spec.zones : [];
  const normZones = [];
  for (let i = 0; i < zones.length; i += 1) {
    const z = zones[i];
    const b = z.bounds;
    if (!Array.isArray(b) || b.length !== 4 || b.some((v) => typeof v !== 'number')) {
      errors.push(`Zone #${i} (${z.title || 'untitled'}) needs numeric bounds [x0, y0, x1, y1]`);
      continue;
    }
    const [x0, y0, x1, y1] = b;
    if (x1 <= x0 || y1 <= y0) {
      errors.push(`Zone #${i} (${z.title || 'untitled'}) has non-positive area: [${b.join(', ')}]`);
      continue;
    }
    if (x0 < 20 || y0 < 20 || x1 > dims.width - 20 || y1 > dims.height - 20) {
      warnings.push(`Zone "${z.title || i}" extends close to or outside ${sheetSize} inner border.`);
    }
    if (b.some((v) => Math.abs(v % 5) > EPS)) {
      warnings.push(`Zone "${z.title || i}" coordinates [${b.join(', ')}] are not aligned to the 5-raw-unit grid.`);
    }
    const rect = { x0, y0, x1, y1, title: z.title || `zone-${i}` };
    if (spec.checkTitleBlock !== false) {
      if (rectIntersects(rect, tbRaw)) {
        errors.push(`Zone "${rect.title}" [${b.join(', ')}] overlaps the ${sheetSize} title block.`);
      } else if (rectIntersects(rect, tbPadded)) {
        warnings.push(`Zone "${rect.title}" [${b.join(', ')}] is closer than ${margin} raw units to the title block.`);
      }
    }
    if (!z.title) warnings.push(`Zone #${i} is missing Tier-1 "title".`);
    normZones.push(rect);
  }

  for (let i = 0; i < normZones.length; i += 1) {
    for (let j = i + 1; j < normZones.length; j += 1) {
      const a = normZones[i];
      const b = normZones[j];
      if (rectIntersects(a, b)) {
        errors.push(`Zones "${a.title}" and "${b.title}" overlap.`);
      } else {
        const dx = Math.max(0, Math.max(a.x0 - b.x1, b.x0 - a.x1));
        const dy = Math.max(0, Math.max(a.y0 - b.y1, b.y0 - a.y1));
        const gap = Math.max(dx, dy);
        if (gap < 20 && (dx === 0 || dy === 0)) {
          warnings.push(`Zones "${a.title}" and "${b.title}" gap is ${gap} raw (recommended 25-40).`);
        }
      }
    }
  }

  // Validate wires
  if (Array.isArray(spec.wires) && spec.wires.length > 0) {
    try {
      splitWiresAtTJunctions(spec.wires);
    } catch (err) {
      errors.push(err.message);
    }
  }

  // Validate power/GND flags orientation
  if (Array.isArray(spec.flags)) {
    for (const f of spec.flags) {
      if (!['Power', 'Ground'].includes(f.type)) {
        errors.push(`Flag "${f.net}" has invalid type "${f.type}" (expected "Power" or "Ground")`);
      }
      if (Number(f.rotation || 0) === 180) {
        warnings.push(`Flag ${f.type} "${f.net}" at (${f.x},${f.y}) is rotated 180° (PWR should point UP, GND DOWN).`);
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings, sheetDimensions: dims, titleBlock: tbRaw };
}

/**
 * Expand declarative repeated schematic patterns (2D matrices & decoupling banks)
 * into orthogonal wires, native power/GND flags, and component placement targets.
 * Inspired by hybrid layout engines that lay out regular grids deterministically.
 */
export function expandRepeatedPatterns(spec) {
  const wires = [];
  const flags = [];
  const components = {};

  for (const bank of spec.decouplingBanks || []) {
    const [ox, oy] = bank.origin || [0, 0];
    const pitchX = Number(bank.pitchX || 40);
    const count = Number(bank.count || (bank.designators ? bank.designators.length : 0));
    const railY = Number(bank.railY ?? oy + 25);
    const gndY = Number(bank.gndY ?? oy - 25);
    const pinHalf = Number(bank.pinHalf ?? 15);
    const railNet = bank.railNet || '3V3';
    if (count < 1) continue;

    // Shared horizontal power rail & shared bottom GND bus (split later at T-junctions)
    if (count > 1) {
      wires.push({ points: [ox, railY, ox + (count - 1) * pitchX, railY], net: railNet });
      wires.push({ points: [ox, gndY, ox + (count - 1) * pitchX, gndY] });
    }
    flags.push({ type: 'Power', net: railNet, x: ox, y: railY, rotation: 0 });
    flags.push({ type: 'Ground', net: bank.gndNet || 'GND', x: ox, y: gndY, rotation: 0 });

    for (let i = 0; i < count; i += 1) {
      const x = ox + i * pitchX;
      wires.push({ points: [x, oy + pinHalf, x, railY] });
      wires.push({ points: [x, oy - pinHalf, x, gndY] });
      const des = bank.designators?.[i];
      if (des) components[des] = { x, y: oy, rotation: bank.rotation ?? 90 };
    }
  }

  for (const arr of spec.arrays || []) {
    const [ox, oy] = arr.origin || [0, 0];
    const rows = Number(arr.rows || 0);
    const cols = Number(arr.cols || 0);
    const pitchX = Number(arr.pitchX || 60);
    const pitchY = Number(arr.pitchY || 50);
    const rowPrefix = arr.rowNetPrefix || 'ROW';
    const colPrefix = arr.colNetPrefix || 'COL';
    const stubLen = Number(arr.stubLen || 30);
    const pinOffsetX = Number(arr.pinOffsetX || 15);
    const pinOffsetY = Number(arr.pinOffsetY || 15);
    if (rows < 1 || cols < 1) continue;

    for (let r = 0; r < rows; r += 1) {
      const y = oy - r * pitchY;
      wires.push({
        points: [ox - stubLen, y, ox + (cols - 1) * pitchX, y],
        net: `${rowPrefix}${r}`,
      });
    }
    for (let c = 0; c < cols; c += 1) {
      const x = ox + c * pitchX;
      wires.push({
        points: [x, oy + stubLen, x, oy - (rows - 1) * pitchY],
        net: `${colPrefix}${c}`,
      });
    }
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const des = arr.designators?.[r]?.[c] || arr.designators?.[r * cols + c];
        if (des) {
          components[des] = { x: ox + c * pitchX + pinOffsetX, y: oy - r * pitchY - pinOffsetY, rotation: arr.rotation ?? 0 };
        }
      }
    }
  }

  return { wires, flags, components };
}

export function generateInvokeScript(spec, { dryRun = false } = {}) {
  const check = validateSpec(spec);
  if (!check.valid) {
    throw new Error(`Invalid beautify spec:\n  - ${check.errors.join('\n  - ')}`);
  }
  const theme = { ...DEFAULT_THEME, ...(spec.theme || {}) };
  const mode = spec.mode || 'polish';
  const expanded = mode === 'layout' ? expandRepeatedPatterns(spec) : { wires: [], flags: [], components: {} };
  const combinedWires = [...expanded.wires, ...(Array.isArray(spec.wires) ? spec.wires : [])];
  const combinedFlags = [...expanded.flags, ...(Array.isArray(spec.flags) ? spec.flags : [])];
  const combinedComponents = { ...expanded.components, ...(spec.components || {}) };
  const split = combinedWires.length > 0 ? splitWiresAtTJunctions(combinedWires) : { segments: [], splitCount: 0, inputSegments: 0 };

  const normalizedAttrs = {};
  if (spec.attrs && typeof spec.attrs === 'object') {
    for (const [des, cfg] of Object.entries(spec.attrs)) {
      normalizedAttrs[des] = {};
      if (Array.isArray(cfg.des) && cfg.des.length >= 2) {
        normalizedAttrs[des].des = [cfg.des[0], cfg.des[1], resolveAlign(cfg.des[2], 3), cfg.des[3] ?? theme.designatorSize];
      }
      if (Array.isArray(cfg.val) && cfg.val.length >= 2) {
        normalizedAttrs[des].val = [cfg.val[0], cfg.val[1], resolveAlign(cfg.val[2], 3), cfg.val[3] ?? theme.valueSize];
      }
    }
  }

  const payload = {
    mode,
    dryRun: Boolean(dryRun),
    theme,
    pageIndex: Number(spec.pageIndex || 0),
    schematicName: spec.schematicName || null,
    pageName: spec.pageName || null,
    titleBlock: spec.titleBlock || null,
    replaceExistingZones: Boolean(spec.replaceExistingZones),
    cleanOrphanNetLabels: spec.cleanOrphanNetLabels !== undefined ? Boolean(spec.cleanOrphanNetLabels) : mode === 'layout',
    normalizeAllAttributes: spec.normalizeAllAttributes !== false,
    markDanglingNc: Boolean(spec.markDanglingNc),
    save: spec.save !== false,
    zones: (spec.zones || []).map((z) => ({
      bounds: z.bounds,
      title: z.title || '',
      subtitle: z.subtitle || '',
      notes: Array.isArray(z.notes) ? z.notes : z.note ? [z.note] : [],
      strokeColor: z.strokeColor || theme.zoneStroke,
      fillColor: z.fillColor || theme.zoneFill,
    })),
    components: mode === 'layout' ? combinedComponents : {},
    attrs: normalizedAttrs,
    wires: mode === 'layout' ? split.segments : [],
    flags: mode === 'layout' ? combinedFlags : [],
    nc: spec.nc || {},
  };

  const script = `// Auto-generated by scripts/sch-beautify.mjs (mode=${mode}, tJunctionSplits=${split.splitCount})
// Run via: lceda-pro invoke --session <id> --code-file <this-file>
// TIP: Save a snapshot first with: node scripts/checkpoint.mjs save <projectPath> --label pre-beautify
const SPEC = ${JSON.stringify(payload, null, 2)};
const T = SPEC.theme;

const schs = await eda.dmt_Schematic.getAllSchematicsInfo();
if (!schs || schs.length === 0) throw new Error('No schematic found in active project');
const schInfo = schs[0];
const pageInfo = (schInfo.page || [])[SPEC.pageIndex];
if (!pageInfo) throw new Error(\`Schematic page index \${SPEC.pageIndex} not found\`);

const tabId = await eda.dmt_EditorControl.openDocument(pageInfo.uuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId);
await eda.dmt_EditorControl.activateDocument(tabId);

const summary = {
  mode: SPEC.mode,
  dryRun: SPEC.dryRun,
  removedZones: 0,
  removedDuplicateNetLabels: 0,
  createdZones: 0,
  createdTexts: 0,
  movedComponents: 0,
  styledAttributes: 0,
  createdWires: 0,
  createdFlags: 0,
  markedNc: 0,
  titleBlockUpdated: false,
  errors: [],
};

// Map component primitiveId -> Designator
const comps = await eda.sch_PrimitiveComponent.getAll();
const allAttrs = await eda.sch_PrimitiveAttribute.getAll();
const idToDes = {};
const desToComp = {};
for (const a of allAttrs) {
  if (a.getState_Key() === 'Designator') {
    const pid = a.getState_ParentPrimitiveId();
    const val = String(a.getState_Value() || '').trim();
    if (pid && val) idToDes[pid] = val;
  }
}
for (const c of comps) {
  const pid = c.getState_PrimitiveId();
  const des = idToDes[pid];
  if (des) desToComp[des] = c;
}

// 1. Optional removal of existing dashed zone rectangles
if (SPEC.replaceExistingZones && SPEC.zones.length > 0 && eda.sch_PrimitiveRectangle?.getAll) {
  const rects = await eda.sch_PrimitiveRectangle.getAll();
  for (const r of rects) {
    const st = r.getState_LineType?.() ?? r.getState_StrokeStyle?.();
    if (st === 1 || String(st || '').toUpperCase().includes('DASH')) {
      summary.removedZones += 1;
      if (!SPEC.dryRun) {
        await eda.sch_PrimitiveRectangle.delete(r.getState_PrimitiveId()).catch((e) => {
          summary.errors.push(\`delete rect: \${e.message}\`);
        });
      }
    }
  }
}

// 2. Draw slate-blue/gray dashed zone boxes + 3-tier annotations
async function drawText(x, y, content, size, color, bold, alignMode) {
  if (!content) return;
  summary.createdTexts += 1;
  if (SPEC.dryRun) return;
  const t = await eda.sch_PrimitiveText.create(
    x, y, content, 0, color, T.fontFamily, size, Boolean(bold), false, false, alignMode,
  );
  if (!t) summary.errors.push(\`text failed: \${content}\`);
}

for (const z of SPEC.zones) {
  const [x0, y0, x1, y1] = z.bounds;
  summary.createdZones += 1;
  if (!SPEC.dryRun) {
    // JLCEDA Pro y-axis points UP; create(topLeftX, topLeftY, width, height, ...)
    const r = await eda.sch_PrimitiveRectangle.create(
      x0, y1, x1 - x0, y1 - y0, 0, 0, z.strokeColor, z.fillColor, T.zoneStrokeWidth, T.zoneStrokeStyle, null,
    );
    if (!r) summary.errors.push(\`zone box failed: \${z.title}\`);
  }
  await drawText(x0 + 15, y1 - 12, z.title, T.titleSize, T.titleColor, true, 1); // LEFT_TOP
  if (z.subtitle) {
    await drawText(x0 + 15, y1 - 35, z.subtitle, T.subtitleSize, T.subtitleColor, false, 1);
  }
  // Bottom notes stacked upward from y0 + 12 (LEFT_BOTTOM = 3)
  const noteLines = [...z.notes].reverse();
  for (let i = 0; i < noteLines.length; i += 1) {
    await drawText(x0 + 15, y0 + 12 + i * 14, noteLines[i], T.noteSize, T.noteColor, false, 3);
  }
}

// 3. Optional component repositioning (layout mode)
for (const [des, pos] of Object.entries(SPEC.components)) {
  const c = desToComp[des];
  if (!c) {
    summary.errors.push(\`component not found: \${des}\`);
    continue;
  }
  summary.movedComponents += 1;
  if (!SPEC.dryRun) {
    if (typeof pos.x === 'number') c.setState_X(pos.x);
    if (typeof pos.y === 'number') c.setState_Y(pos.y);
    if (typeof pos.rotation === 'number') c.setState_Rotation(pos.rotation);
    await c.done();
  }
}

// 4. Normalize upright Designator/Name attributes (and apply explicit coordinates if provided)
for (const a of allAttrs) {
  const key = a.getState_Key();
  if (key !== 'Designator' && key !== 'Name') continue;
  const des = idToDes[a.getState_ParentPrimitiveId()];
  if (!des) continue;
  const override = SPEC.attrs[des];
  const isDes = key === 'Designator';
  const entry = override ? (isDes ? override.des : override.val) : null;
  if (!entry && (!SPEC.normalizeAllAttributes || !a.getState_ValueVisible())) continue;

  summary.styledAttributes += 1;
  if (!SPEC.dryRun) {
    if (entry) {
      a.setState_X(entry[0]);
      a.setState_Y(entry[1]);
      a.setState_AlignMode(entry[2]);
      a.setState_FontSize(entry[3]);
      a.setState_ValueVisible(true);
    }
    a.setState_Bold(isDes);
    a.setState_Italic(false);
    a.setState_Color(isDes ? T.designatorColor : T.valueColor);
    await a.done();
  }
}

// 4b. Clean orphaned/duplicate standalone _NETLABEL_ records (prevents double-vision ghosting with wire NET labels)
if (SPEC.cleanOrphanNetLabels) {
  const wireNetPts = [];
  for (const a of allAttrs) {
    if (a.getState_Key?.() === 'NET' && a.getState_ValueVisible?.()) {
      wireNetPts.push({ val: String(a.getState_Value?.() || '').trim(), x: Number(a.getState_X?.()), y: Number(a.getState_Y?.()) });
    }
  }
  const seenStandalone = [];
  for (const a of allAttrs) {
    if (a.getState_Key?.() !== '_NETLABEL_') continue;
    const pid = a.getState_ParentPrimitiveId?.();
    const val = String(a.getState_Value?.() || '').trim();
    const ax = Number(a.getState_X?.());
    const ay = Number(a.getState_Y?.());
    const isDupOfWire = wireNetPts.some((w) => w.val === val && Math.hypot(w.x - ax, w.y - ay) <= 12);
    const isDupOfPrev = seenStandalone.some((s) => s.val === val && Math.hypot(s.x - ax, s.y - ay) <= 12);
    const isOrphanRoot = pid === '$$root' && SPEC.wires.length > 0;
    if (isDupOfWire || isDupOfPrev || isOrphanRoot) {
      summary.removedDuplicateNetLabels += 1;
      if (!SPEC.dryRun) {
        const id = a.getState_PrimitiveId?.();
        if (id && eda.sch_PrimitiveAttribute?.delete) {
          await eda.sch_PrimitiveAttribute.delete(id).catch((e) => {
            summary.errors.push(\`delete _NETLABEL_: \${e.message}\`);
          });
        }
      }
    } else {
      seenStandalone.push({ val, x: ax, y: ay });
    }
  }
}

// 5. Optional auto-split orthogonal wires (layout mode)
for (const w of SPEC.wires) {
  summary.createdWires += 1;
  if (!SPEC.dryRun) {
    const res = await eda.sch_PrimitiveWire.create(w.coords, w.net || undefined, w.color || T.wireColor, T.wireWidth, 0);
    if (!res) summary.errors.push(\`wire failed: \${JSON.stringify(w.coords)}\`);
  }
}

// 6. Optional native Power/Ground net flags (layout mode)
for (const f of SPEC.flags) {
  summary.createdFlags += 1;
  if (!SPEC.dryRun) {
    const nf = await eda.sch_PrimitiveComponent.createNetFlag(f.type, f.net, f.x, f.y, f.rotation || 0, Boolean(f.mirror));
    if (!nf) summary.errors.push(\`net flag failed: \${f.type} \${f.net}\`);
  }
}

// 7. Explicit NC markers (and optional dangling-pin NC scan)
if (Object.keys(SPEC.nc).length > 0 || SPEC.markDanglingNc) {
  const wires = await eda.sch_PrimitiveWire.getAll().catch(() => []);
  const wirePts = [];
  for (const w of wires) {
    const line = w.getState_Line?.();
    if (Array.isArray(line)) wirePts.push(line);
  }
  const touchesWire = (px, py) => {
    for (const seg of wirePts) {
      const subLines = Array.isArray(seg[0]) ? seg : [seg];
      for (const flat of subLines) {
        for (let i = 0; i < flat.length - 2; i += 2) {
          const [x1, y1, x2, y2] = [flat[i], flat[i + 1], flat[i + 2], flat[i + 3]];
          if (px < Math.min(x1, x2) - 0.1 || px > Math.max(x1, x2) + 0.1) continue;
          if (py < Math.min(y1, y2) - 0.1 || py > Math.max(y1, y2) + 0.1) continue;
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len = Math.hypot(dx, dy);
          if (len > 0 && Math.abs((px - x1) * dy - (py - y1) * dx) / len <= 0.1) return true;
        }
      }
    }
    return false;
  };
  for (const [des, c] of Object.entries(desToComp)) {
    const wantList = Array.isArray(SPEC.nc[des]) ? new Set(SPEC.nc[des].map(String)) : null;
    const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(c.getState_PrimitiveId()).catch(() => []);
    for (const p of pins) {
      const pNum = String(p.getState_PinNumber?.() ?? '');
      const shouldMark =
        (wantList && wantList.has(pNum)) ||
        (SPEC.markDanglingNc && !p.getState_NoConnected?.() && !touchesWire(p.getState_X(), p.getState_Y()));
      if (!shouldMark) continue;
      summary.markedNc += 1;
      if (!SPEC.dryRun) {
        try {
          p.setState_NoConnected(true);
          await p.done();
        } catch (e) {
          summary.errors.push(\`NC \${des}.\${pNum}: \${e.message}\`);
        }
      }
    }
  }
}

// 8. Safe schematic/page rename & title block update (Company/Version showValue: false)
if (!SPEC.dryRun) {
  if (SPEC.schematicName) {
    await eda.dmt_Schematic.modifySchematicName(schInfo.uuid, SPEC.schematicName).catch(() => {});
  }
  if (SPEC.pageName) {
    await eda.dmt_Schematic.modifySchematicPageName(pageInfo.uuid, SPEC.pageName).catch(() => {});
  }
  if (SPEC.titleBlock && typeof SPEC.titleBlock === 'object') {
    const tbPayload = {};
    for (const [k, v] of Object.entries(SPEC.titleBlock)) {
      if (v && typeof v === 'object') {
        tbPayload[k] = v;
      } else {
        // JLCEDA Pro Drawing-Symbol_A4 renders duplicate floating text below the frame
        // when Company/Version have showValue: true.
        const hideExternal = k === 'Company' || k === 'Version' || k.startsWith('@');
        tbPayload[k] = { showTitle: false, showValue: !hideExternal, value: String(v) };
      }
    }
    await eda.dmt_Schematic.modifySchematicPageTitleBlock(true, tbPayload).catch((e) => {
      summary.errors.push(\`titleBlock: \${e.message}\`);
    });
    summary.titleBlockUpdated = true;
  }
  if (SPEC.save) {
    await eda.sch_Document.save();
    await eda.sch_Document.waitForAllDocsConsistent().catch(() => {});
  }
}

return summary;
`;

  return { script, warnings: check.warnings, splitCount: split.splitCount, wireSegments: split.segments.length };
}

export function buildExampleSpec() {
  return {
    mode: 'polish',
    sheetSize: 'A4',
    titleBlockMargin: 25,
    replaceExistingZones: false,
    normalizeAllAttributes: true,
    markDanglingNc: false,
    schematicName: 'Main Board',
    pageName: 'Schematic',
    titleBlock: {
      Company: 'My Hardware Project',
      Version: 'V1.0',
    },
    zones: [
      {
        bounds: [35, 400, 575, 785],
        title: '核心模块',
        subtitle: '主控最小系统 + 本地 100nF 去耦；未用引脚显式标 NC',
        notes: ['PCB: 去耦电容紧贴电源引脚 ≤ 2 mm'],
      },
      {
        bounds: [600, 400, 1130, 785],
        title: '调试与通信接口',
        subtitle: 'SWD / UART 2.54mm 排针',
        notes: ['引脚序: GND / SWCLK / SWDIO / 3V3'],
      },
      {
        bounds: [35, 35, 435, 365],
        title: '电源与外设',
        subtitle: '5V → LDO 3.3V',
        notes: ['输入/输出电容同层就近接地'],
      },
      {
        bounds: [460, 220, 1130, 365],
        title: '机械安装孔',
        subtitle: '四角 M2.2 NPTH 定位孔',
        notes: ['仅作结构定位，不入 SMT BOM'],
      },
    ],
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['dry-run', 'validate-only', 'init-example', 'json', 'help'].includes(key)) {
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

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    if (flags['init-example']) {
      const ex = `${JSON.stringify(buildExampleSpec(), null, 2)}\n`;
      if (flags.out) {
        fs.writeFileSync(path.resolve(flags.out), ex, 'utf8');
        console.log(`Wrote example spec -> ${path.resolve(flags.out)}`);
      } else {
        process.stdout.write(ex);
      }
      process.exit(0);
    }
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/sch-beautify.mjs <spec.json> [options]
  node scripts/sch-beautify.mjs --init-example [--out template.json]

Options:
  --out <apply.js>     Write generated JLCEDA Pro invoke script to file
  --dry-run            Emit script that counts changes without mutating the sheet
  --validate-only      Validate spec only without emitting JS
  --json               Print JSON summary`);
      process.exit(0);
    }
    const spec = JSON.parse(fs.readFileSync(path.resolve(positional[0]), 'utf8').replace(/^\uFEFF/, ''));
    const check = validateSpec(spec);
    if (flags['validate-only']) {
      console.log(flags.json ? JSON.stringify(check, null, 2) : `valid=${check.valid} errors=${check.errors.length} warnings=${check.warnings.length}`);
      process.exit(check.valid ? 0 : 1);
    }
    const gen = generateInvokeScript(spec, { dryRun: Boolean(flags['dry-run']) });
    if (flags.out) {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, gen.script, 'utf8');
      if (flags.json) {
        console.log(JSON.stringify({ out: outPath, warnings: gen.warnings, splitCount: gen.splitCount, wireSegments: gen.wireSegments }, null, 2));
      } else {
        console.log(`Generated ${outPath} (wireSegments=${gen.wireSegments}, tJunctionSplits=${gen.splitCount}, warnings=${gen.warnings.length})`);
        for (const w of gen.warnings) console.log(`  [WARN] ${w}`);
      }
    } else {
      process.stdout.write(gen.script);
    }
  } catch (err) {
    console.error(`[sch-beautify] ${err.message}`);
    process.exit(1);
  }
}
