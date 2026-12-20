#!/usr/bin/env node
/**
 * Zero-dependency deterministic static auditor for JLCEDA Pro .eprj3 projects
 * (folder projects or individual .esch2 / .epcb2 source files).
 *
 * Produces structured JSON or Markdown evidence for pcb-auditor.
 * NOTE: Deterministic heuristics complement — never replace — native JLCEDA Pro
 * SCH/PCB DRC and `lceda-pro format validate`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeSemanticDiff, extractSchematicModel } from './eprj3-diff.mjs';
import { auditPcbSections, computePcbDiff } from './pcb-audit.mjs';

const EPS = 0.05;

export function parseDocumentSections(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const sections = [];
  let cur = null;
  let curDeleted = new Set();
  const flushSection = () => {
    if (cur && curDeleted.size > 0) {
      cur.records = cur.records.filter((r) => !curDeleted.has(r.head?.id));
    }
    curDeleted = new Set();
  };
  const parseErrors = [];
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const sep = line.indexOf('||');
    if (sep === -1) continue;
    try {
      const head = JSON.parse(line.slice(0, sep));
      const bodyRaw = line.slice(sep + 2).replace(/\|+$/, '');
      if (!bodyRaw) {
        // JLCEDA Pro V4.1 tombstone record (<head>|||) for a deleted primitive
        if (cur && head.id) curDeleted.add(head.id);
        continue;
      }
      const body = JSON.parse(bodyRaw);
      if (head.type === 'DOCHEAD') {
        flushSection();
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
  flushSection();
  return { sections, parseErrors };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function ptKey(x, y) {
  return `${Math.round(x * 10)},${Math.round(y * 10)}`;
}

function transformPoint(px, py, cx, cy, rotDeg, isMirror) {
  let x = Number(px) || 0;
  const y = Number(py) || 0;
  if (isMirror) x = -x;
  const r = (((Number(rotDeg) || 0) % 360) + 360) % 360;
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
    rx = x * Math.cos(rad) - y * Math.sin(rad);
    ry = x * Math.sin(rad) + y * Math.cos(rad);
  }
  return { x: round2((Number(cx) || 0) + rx), y: round2((Number(cy) || 0) + ry) };
}

function isPinkColor(hex) {
  if (!hex || typeof hex !== 'string') return false;
  const m = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return false;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return r >= 200 && g <= 160 && b >= 140;
}

function pointStrictlyOnOrthSegment(px, py, seg) {
  const { x1, y1, x2, y2 } = seg;
  if (Math.abs(y1 - y2) <= EPS) {
    if (Math.abs(py - y1) > EPS) return false;
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    return px > lo + EPS && px < hi - EPS;
  }
  if (Math.abs(x1 - x2) <= EPS) {
    if (Math.abs(px - x1) > EPS) return false;
    const lo = Math.min(y1, y2);
    const hi = Math.max(y1, y2);
    return py > lo + EPS && py < hi - EPS;
  }
  return false;
}

function pointOnSegment(px, py, seg) {
  const { x1, y1, x2, y2 } = seg;
  const minX = Math.min(x1, x2) - EPS;
  const maxX = Math.max(x1, x2) + EPS;
  const minY = Math.min(y1, y2) - EPS;
  const maxY = Math.max(y1, y2) + EPS;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= EPS * EPS) return Math.hypot(px - x1, py - y1) <= EPS;
  const cross = Math.abs((px - x1) * dy - (py - y1) * dx);
  return cross / Math.sqrt(lenSq) <= EPS;
}

function estimateTextBox(x, y, text, fontSize, align) {
  const str = String(text || '');
  const h = (Number(fontSize) || 9) * 1.1;
  let units = 0;
  for (const ch of str) {
    units += ch.charCodeAt(0) > 127 ? 0.95 : 0.56;
  }
  const w = Math.max(units * (Number(fontSize) || 9), 4);
  const a = String(align || 'LEFT_BOTTOM').toUpperCase();
  let x0 = x;
  let y0 = y;
  if (a.includes('CENTER')) x0 = x - w / 2;
  else if (a.includes('RIGHT')) x0 = x - w;
  if (a.includes('TOP')) y0 = y - h;
  else if (a.includes('MIDDLE')) y0 = y - h / 2;
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

function boxesOverlap(a, b, shrink = 1.5) {
  return (
    a.x0 + shrink < b.x1 - shrink &&
    a.x1 - shrink > b.x0 + shrink &&
    a.y0 + shrink < b.y1 - shrink &&
    a.y1 - shrink > b.y0 + shrink
  );
}

function pointInBox(x, y, box, pad = 0) {
  return x >= box.x0 - pad && x <= box.x1 + pad && y >= box.y0 - pad && y <= box.y1 + pad;
}

function rectIntersects(a, b) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function isDnpOrMechanical(des, name, value) {
  const d = String(des || '').trim();
  const combined = `${name || ''} ${value || ''}`.toUpperCase();
  if (/^(H|MH|FID|TP|LOGO|MECH)\d*$/i.test(d)) return true;
  if (/\b(DNP|DNI|NC|NM|NPTH|NO[_\s-]?POP|DO[_\s-]?NOT[_\s-]?POPULATE)\b/.test(combined)) return true;
  if (/^DNP[_-]/i.test(String(name || ''))) return true;
  return false;
}

function isGroundNet(name) {
  const n = String(name || '').trim().toUpperCase();
  return /^(GND|AGND|DGND|PGND|VSS|AVSS|DVSS|EARTH|CHASSIS|SGND|GNDA|GNDD)/.test(n);
}

function isPowerNet(name) {
  const n = String(name || '').trim().toUpperCase();
  return /^(\+?\d+V\d*|VCC|VDD|VDDA|VDDD|VBUS|VBAT|VSYS|VIN|VOUT|VREF|AVDD|DVDD|3V3|5V|1V8|12V|24V)/.test(n);
}

function indexLibraries(sections) {
  const symbols = new Map();
  const devices = new Map();
  const footprints = new Map();

  for (const sec of sections) {
    if (sec.docType === 'SYMBOL') {
      const metaRec = sec.records.find((r) => r.head.type === 'META');
      const pinAttrMap = new Map();
      for (const r of sec.records) {
        if (r.head.type === 'ATTR' && r.body.parentId) {
          if (!pinAttrMap.has(r.body.parentId)) pinAttrMap.set(r.body.parentId, {});
          pinAttrMap.get(r.body.parentId)[r.body.key] = r.body.value;
        }
      }
      const pins = [];
      for (const r of sec.records) {
        if (r.head.type === 'PIN') {
          const pa = pinAttrMap.get(r.head.id) || {};
          pins.push({
            id: r.head.id,
            partId: r.body.partId || '',
            x: Number(r.body.x) || 0,
            y: Number(r.body.y) || 0,
            length: Number(r.body.length) || 0,
            rotation: Number(r.body.rotation) || 0,
            name: pa['Pin Name'] || '',
            number: pa['Pin Number'] || pa.Number || '',
            type: pa['Pin Type'] || '',
          });
        }
      }
      const bodyRects = [];
      for (const r of sec.records) {
        if (r.head.type === 'RECT') {
          bodyRects.push({
            partId: r.body.partId || '',
            x0: Math.min(Number(r.body.dotX1), Number(r.body.dotX2)),
            y0: Math.min(Number(r.body.dotY1), Number(r.body.dotY2)),
            x1: Math.max(Number(r.body.dotX1), Number(r.body.dotX2)),
            y1: Math.max(Number(r.body.dotY1), Number(r.body.dotY2)),
          });
        }
      }
      symbols.set(sec.uuid, {
        uuid: sec.uuid,
        title: metaRec?.body?.title || '',
        docType: metaRec?.body?.docType ?? null,
        pins,
        bodyRects,
      });
    } else if (sec.docType === 'DEVICE') {
      const metaRec = sec.records.find((r) => r.head.type === 'META');
      devices.set(sec.uuid, {
        uuid: sec.uuid,
        title: metaRec?.body?.title || '',
        attributes: metaRec?.body?.attributes || {},
      });
    } else if (sec.docType === 'FOOTPRINT') {
      const metaRec = sec.records.find((r) => r.head.type === 'META');
      footprints.set(sec.uuid, {
        uuid: sec.uuid,
        title: metaRec?.body?.title || '',
      });
    }
  }
  return { symbols, devices, footprints };
}

function segmentCrossesBoxInterior(seg, box, inset = 1.5) {
  const minX = box.x0 + inset;
  const maxX = box.x1 - inset;
  const minY = box.y0 + inset;
  const maxY = box.y1 - inset;
  if (maxX <= minX || maxY <= minY) return null;
  let t0 = 0;
  let t1 = 1;
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const checks = [
    [-dx, seg.x1 - minX],
    [dx, maxX - seg.x1],
    [-dy, seg.y1 - minY],
    [dy, maxY - seg.y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) <= EPS) {
      if (q <= 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  if (t1 - t0 <= 1e-4) return null;
  const tm = (t0 + t1) / 2;
  return { x: round2(seg.x1 + dx * tm), y: round2(seg.y1 + dy * tm) };
}

function worldRectsForComponent(sym, comp) {
  const out = [];
  for (const br of sym?.bodyRects || []) {
    if (br.partId && comp.partId && br.partId !== comp.partId) continue;
    const c1 = transformPoint(br.x0, br.y0, comp.x, comp.y, comp.rotation, comp.isMirror);
    const c2 = transformPoint(br.x1, br.y1, comp.x, comp.y, comp.rotation, comp.isMirror);
    const x0 = Math.min(c1.x, c2.x);
    const y0 = Math.min(c1.y, c2.y);
    const x1 = Math.max(c1.x, c2.x);
    const y1 = Math.max(c1.y, c2.y);
    if (x1 - x0 >= 14 && y1 - y0 >= 14) {
      out.push({ x0, y0, x1, y1 });
    }
  }
  return out;
}

function auditSchematicFile(filePath, findings, opts) {
  const { sections, parseErrors } = parseDocumentSections(filePath);
  const relName = path.basename(filePath);
  for (const pe of parseErrors) {
    findings.blocker.push({
      rule: 'esch2.parse',
      file: relName,
      message: `JSON parse error at line ${pe.line}: ${pe.error}`,
    });
  }

  const libs = indexLibraries(sections);
  const pages = sections.filter((s) => s.docType === 'SCH_PAGE');
  const schComponents = [];
  let totalNc = 0;
  let totalPinsChecked = 0;
  let totalZoneBoxes = 0;

  for (const page of pages) {
    const meta = page.records.find((r) => r.head.type === 'META')?.body || {};
    const pageLabel = `${relName} (${meta.title || page.uuid})`;

    const attrsByParent = new Map();
    const ncPinKeys = new Set();
    const ncCoords = [];
    const wireSegments = [];
    const wireIds = new Set();
    const rects = [];
    const texts = [];
    const comps = [];
    const visibleLabels = [];

    for (const r of page.records) {
      const { head, body } = r;
      if (head.type === 'COMPONENT') {
        comps.push({ id: head.id, ...body });
      } else if (head.type === 'WIRE') {
        wireIds.add(head.id);
      } else if (head.type === 'LINE') {
        wireSegments.push({
          id: head.id,
          lineGroup: body.lineGroup || '',
          x1: Number(body.startX),
          y1: Number(body.startY),
          x2: Number(body.endX),
          y2: Number(body.endY),
          isWire: wireIds.has(body.lineGroup) || body.strokeStyle === 'SOLID',
        });
      } else if (head.type === 'RECT') {
        rects.push({ id: head.id, ...body });
      } else if (head.type === 'TEXT') {
        texts.push({ id: head.id, ...body });
      } else if (head.type === 'ATTR') {
        if (body.key === 'NO_CONNECT' && String(body.value).toLowerCase() !== 'no') {
          if (body.parentId) ncPinKeys.add(body.parentId);
          if (body.x !== null && body.x !== undefined && body.y !== null && body.y !== undefined) {
            ncCoords.push({ x: Number(body.x), y: Number(body.y) });
          }
          totalNc += 1;
        }
        if (body.parentId) {
          if (!attrsByParent.has(body.parentId)) attrsByParent.set(body.parentId, []);
          attrsByParent.get(body.parentId).push({ id: head.id, ...body });
        }
      }
    }

    // Re-evaluate wire flag now that all WIRE records are loaded
    for (const seg of wireSegments) {
      seg.isWire = wireIds.has(seg.lineGroup);
    }
    const wires = wireSegments.filter((s) => s.isWire);

    // Build wire endpoint frequency map
    const wireEndpointCounts = new Map();
    for (const w of wires) {
      const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
      if (len <= EPS) {
        findings.warning.push({
          rule: 'sch.wire.zero-length',
          file: pageLabel,
          message: `Zero-length wire ${w.id} at (${w.x1}, ${w.y1})`,
        });
        continue;
      }
      if (Math.abs(w.x1 - w.x2) > EPS && Math.abs(w.y1 - w.y2) > EPS) {
        findings.warning.push({
          rule: 'sch.wire.diagonal',
          file: pageLabel,
          message: `Non-orthogonal wire ${w.id}: (${w.x1},${w.y1}) -> (${w.x2},${w.y2})`,
        });
      }
      for (const k of [ptKey(w.x1, w.y1), ptKey(w.x2, w.y2)]) {
        wireEndpointCounts.set(k, (wireEndpointCounts.get(k) || 0) + 1);
      }
    }

    // Detect unsplit T-junctions (wire endpoint touching interior of another wire)
    const reportedTJunc = new Set();
    for (const w of wires) {
      for (const pt of [{ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }]) {
        const key = ptKey(pt.x, pt.y);
        if (reportedTJunc.has(key)) continue;
        const hits = wires.filter((other) => other.id !== w.id && pointStrictlyOnOrthSegment(pt.x, pt.y, other));
        if (hits.length > 0) {
          reportedTJunc.add(key);
          findings.warning.push({
            rule: 'sch.wire.unsplit-tjunction',
            file: pageLabel,
            loc: { x: pt.x, y: pt.y },
            message: `Unsplit T-junction at (${pt.x}, ${pt.y}): JLCEDA Pro only renders a junction dot when >= 3 wire endpoints meet (split ${hits[0].id}).`,
          });
        }
      }
    }

    // Inspect frame & title block
    let frame = null;
    let frameAttrs = {};
    const zoneBoxes = [];
    for (const r of rects) {
      const style = String(r.strokeStyle || '').toUpperCase();
      if (style.includes('DASH')) {
        const box = {
          id: r.id,
          x0: Math.min(Number(r.dotX1), Number(r.dotX2)),
          y0: Math.min(Number(r.dotY1), Number(r.dotY2)),
          x1: Math.max(Number(r.dotX1), Number(r.dotX2)),
          y1: Math.max(Number(r.dotY1), Number(r.dotY2)),
          strokeColor: r.strokeColor || '',
        };
        zoneBoxes.push(box);
        totalZoneBoxes += 1;
        if (isPinkColor(r.strokeColor)) {
          findings.warning.push({
            rule: 'sch.zone.pink-color',
            file: pageLabel,
            message: `Zone box ${r.id} uses pinkish stroke ${r.strokeColor}; schematic-style-guide prefers slate-blue/gray (#5C768D / #64748B).`,
          });
        }
      }
    }

    for (const c of comps) {
      const aList = attrsByParent.get(c.id) || [];
      const aMap = Object.fromEntries(aList.map((a) => [a.key, a.value]));
      const dev = libs.devices.get(aMap.Device || '');
      const sym = libs.symbols.get(aMap.Symbol || dev?.attributes?.Symbol || '');
      if (
        (!aMap.Designator && Number(aMap.Width) >= 400 && Number(aMap.Height) >= 300) ||
        /Drawing-Symbol_/i.test(sym?.title || '') ||
        /Drawing-Symbol_/i.test(dev?.title || '')
      ) {
        frame = { comp: c, width: Number(aMap.Width) || 1170, height: Number(aMap.Height) || 825 };
        frameAttrs = aMap;
      }
    }

    let titleBlockKeepout = null;
    if (!frame) {
      findings.warning.push({
        rule: 'sch.frame.missing',
        file: pageLabel,
        message: 'No standard drawing frame (Drawing-Symbol_A4/A3) detected on sheet.',
      });
    } else {
      const missingFields = ['@Project Name', '@Board Name', '@Page Name', 'Version', 'Company'].filter(
        (k) => !String(frameAttrs[k] || '').trim(),
      );
      if (missingFields.length > 0) {
        findings.warning.push({
          rule: 'sch.titleblock.incomplete',
          file: pageLabel,
          message: `Title block missing field(s): ${missingFields.join(', ')}`,
        });
      }
      // Check bottom-right title block keepout (JLCEDA A4 default ~ x:[460,1160], y:[10,190] + 25 margin)
      const margin = opts.titleBlockMargin ?? 25;
      const tbX0 = frame.comp.x + Math.round(frame.width * 0.393);
      const tbX1 = frame.comp.x + frame.width - 10;
      const tbY0 = frame.comp.y + 10;
      const tbY1 = frame.comp.y + Math.round(frame.height * 0.23);
      titleBlockKeepout = {
        raw: { x0: tbX0, y0: tbY0, x1: tbX1, y1: tbY1 },
        padded: { x0: tbX0 - margin, y0: tbY0, x1: tbX1, y1: tbY1 + margin },
      };

      for (const z of zoneBoxes) {
        if (rectIntersects(z, titleBlockKeepout.raw)) {
          findings.blocker.push({
            rule: 'sch.titleblock.overlap',
            file: pageLabel,
            message: `Zone box ${z.id} (${z.x0},${z.y0})-(${z.x1},${z.y1}) overlaps the A4 title block.`,
          });
        } else if (rectIntersects(z, titleBlockKeepout.padded)) {
          findings.warning.push({
            rule: 'sch.titleblock.margin',
            file: pageLabel,
            message: `Zone box ${z.id} (${z.x0},${z.y0})-(${z.x1},${z.y1}) violates the ${margin}-raw-unit title block keepout margin.`,
          });
        }
      }
      // Check Company/Version duplicate floating text outside bottom border
      const frameAttrList = attrsByParent.get(frame.comp.id) || [];
      for (const fa of frameAttrList) {
        if ((fa.key === 'Company' || fa.key === 'Version') && fa.valueVisible === true) {
          findings.warning.push({
            rule: 'sch.titleblock.duplicate-text',
            file: pageLabel,
            message: `Title block attribute "${fa.key}" has valueVisible=true; in JLCEDA Pro V4 Drawing-Symbol_A4 this renders duplicate floating text below the bottom border (set showValue: false).`,
          });
        }
      }
    }

    // Check zone boxes have a title TEXT inside
    for (const z of zoneBoxes) {
      const hasTitle = texts.some((t) => pointInBox(Number(t.x), Number(t.y), z, 2) && (t.fontWeight === true || Number(t.fontSize) >= 12));
      if (!hasTitle) {
        findings.warning.push({
          rule: 'sch.zone.missing-title',
          file: pageLabel,
          message: `Dashed zone box ${z.id} has no bold/large Tier-1 title TEXT inside.`,
        });
      }
      for (const other of zoneBoxes) {
        if (z.id < other.id && rectIntersects(z, other)) {
          findings.warning.push({
            rule: 'sch.zone.overlap',
            file: pageLabel,
            message: `Zone boxes ${z.id} and ${other.id} overlap.`,
          });
        }
      }
    }

    // Collect all pin positions across page first (for direct pin-to-pin contact check)
    const allPinTips = new Map();
    const realComps = [];

    for (const c of comps) {
      if (frame && c.id === frame.comp.id) continue;
      const aList = attrsByParent.get(c.id) || [];
      const aMap = Object.fromEntries(aList.map((a) => [a.key, a.value]));
      const dev = libs.devices.get(aMap.Device || '');
      const sym = libs.symbols.get(aMap.Symbol || dev?.attributes?.Symbol || '');
      const isPowerFlag = Boolean(aMap['Global Net Name']) || sym?.docType === 18;
      const partPins = (sym?.pins || []).filter((p) => !p.partId || p.partId === c.partId);
      const pinsToUse = partPins.length > 0 ? partPins : sym?.pins || [];
      const worldPins = pinsToUse.map((p) => {
        const wp = transformPoint(p.x, p.y, c.x, c.y, c.rotation, c.isMirror);
        const k = ptKey(wp.x, wp.y);
        if (!allPinTips.has(k)) allPinTips.set(k, []);
        allPinTips.get(k).push({ compId: c.id, pinId: p.id });
        return { ...p, wx: wp.x, wy: wp.y };
      });
      realComps.push({ comp: c, aList, aMap, dev, sym, isPowerFlag, worldPins });
    }

    // Check components, power flags, pins, attributes, BOM consistency
    const designatorsSeen = new Map();
    for (const rc of realComps) {
      const { comp: c, aList, aMap, dev, sym, isPowerFlag, worldPins } = rc;
      if (isPowerFlag) {
        const net = aMap['Global Net Name'] || aMap.Name || '';
        const rot = (((Number(c.rotation) || 0) % 360) + 360) % 360;
        if (isGroundNet(net) && rot === 180) {
          findings.warning.push({
            rule: 'sch.power.gnd-upside-down',
            file: pageLabel,
            message: `GND flag "${net}" (${c.id}) at (${c.x},${c.y}) is rotated 180° (GND must point DOWN).`,
          });
        } else if (isPowerNet(net) && rot === 180) {
          findings.warning.push({
            rule: 'sch.power.pwr-upside-down',
            file: pageLabel,
            message: `Power flag "${net}" (${c.id}) at (${c.x},${c.y}) is rotated 180° (PWR must point UP).`,
          });
        }
        continue;
      }

      const des = String(aMap.Designator || '').trim();
      const name = String(aMap.Name || dev?.attributes?.Value || dev?.title || '').trim();
      const addToBomRaw = aMap['Add into BOM'] ?? dev?.attributes?.['Add into BOM'] ?? 'yes';
      const addToBom = String(addToBomRaw).trim().toLowerCase() !== 'no';
      const convertToPcbRaw = aMap['Convert to PCB'] ?? dev?.attributes?.['Convert to PCB'] ?? 'yes';
      const convertToPcb = String(convertToPcbRaw).trim().toLowerCase() !== 'no';
      const deviceUuid = aMap.Device || '';
      const footprintUuid = aMap.Footprint || dev?.attributes?.Footprint || '';
      const lcsc = String(aMap['Supplier Part'] || dev?.attributes?.['Supplier Part'] || dev?.attributes?.LCSC || '').trim();

      if (!des) {
        findings.blocker.push({
          rule: 'sch.comp.missing-designator',
          file: pageLabel,
          message: `Component ${c.id} (${name || sym?.title || 'unknown'}) has no Designator.`,
        });
      } else {
        if (/\?/.test(des)) {
          findings.blocker.push({
            rule: 'sch.comp.unannotated',
            file: pageLabel,
            message: `Component ${des} (${c.id}) is unannotated (contains "?").`,
          });
        }
        if (designatorsSeen.has(des)) {
          // Multi-part symbols share designator across different partIds
          const prev = designatorsSeen.get(des);
          if (prev.partId === c.partId) {
            findings.blocker.push({
              rule: 'sch.comp.duplicate-designator',
              file: pageLabel,
              message: `Duplicate Designator "${des}" (${prev.id} and ${c.id}).`,
            });
          }
        } else {
          designatorsSeen.set(des, { id: c.id, partId: c.partId });
        }
      }

      // Check component sits inside a dashed zone box
      if (zoneBoxes.length > 0 && !zoneBoxes.some((z) => pointInBox(Number(c.x), Number(c.y), z, 2))) {
        findings.warning.push({
          rule: 'sch.zone.floating-component',
          file: pageLabel,
          message: `Component ${des || c.id} at (${c.x},${c.y}) sits outside every dashed zone box.`,
        });
      }

      if (titleBlockKeepout && pointInBox(Number(c.x), Number(c.y), titleBlockKeepout.raw, 0)) {
        findings.blocker.push({
          rule: 'sch.titleblock.comp-overlap',
          file: pageLabel,
          message: `Component ${des || c.id} at (${c.x},${c.y}) overlaps the title block.`,
        });
      }

      // Check BOM / DNP / mounting hole consistency
      const dnpMech = isDnpOrMechanical(des, name, dev?.attributes?.Value);
      if (dnpMech && addToBom) {
        findings.warning.push({
          rule: 'sch.bom.dnp-included',
          file: pageLabel,
          message: `DNP/mechanical part ${des} (${name}) has "Add into BOM = yes" (expected "no").`,
        });
      }
      if (addToBom && !dnpMech && !/^C\d{4,}$/i.test(lcsc)) {
        findings.info.push({
          rule: 'sch.bom.no-lcsc',
          file: pageLabel,
          message: `${des} (${name}) has no LCSC "Supplier Part" C-number embedded (verify in BOM_SPEC.md before PCBA).`,
        });
      }

      // Check visible Designator/Name styling (italic + overlap)
      for (const a of aList) {
        if ((a.key === 'Designator' || a.key === 'Name') && a.valueVisible === true) {
          if (a.italic === true) {
            findings.warning.push({
              rule: 'sch.text.italic',
              file: pageLabel,
              message: `${des || c.id} ${a.key} ("${a.value}") is italic (schematic-style-guide requires upright text).`,
            });
          }
          if (a.x !== null && a.x !== undefined && a.y !== null && a.y !== undefined && String(a.value || '').trim()) {
            visibleLabels.push({
              owner: `${des || c.id}.${a.key}`,
              value: String(a.value).trim(),
              kind: 'comp-attr',
              parentId: c.id,
              x: Number(a.x),
              y: Number(a.y),
              box: estimateTextBox(Number(a.x), Number(a.y), a.value, a.fontSize || 9, a.align),
            });
          }
        }
      }

      // Pin connectivity / NC coverage
      for (const p of worldPins) {
        totalPinsChecked += 1;
        const ncKey = `${c.id}-${p.id}`;
        const hasNc =
          ncPinKeys.has(ncKey) ||
          ncCoords.some((nc) => Math.hypot(nc.x - p.wx, nc.y - p.wy) <= EPS);
        const onWire = wires.some((w) => pointOnSegment(p.wx, p.wy, w));
        const tipPeers = (allPinTips.get(ptKey(p.wx, p.wy)) || []).filter(
          (peer) => !(peer.compId === c.id && peer.pinId === p.id),
        );
        if (!hasNc && !onWire && tipPeers.length === 0) {
          findings.warning.push({
            rule: 'sch.pin.dangling',
            file: pageLabel,
            loc: { x: p.wx, y: p.wy },
            message: `Unconnected pin ${des || c.id}.${p.number || p.id} (${p.name || 'unnamed'}) at (${p.wx},${p.wy}) has no wire and no NC marker.`,
          });
        }
        if (hasNc && (onWire || tipPeers.length > 0)) {
          findings.blocker.push({
            rule: 'sch.pin.nc-wired',
            file: pageLabel,
            loc: { x: p.wx, y: p.wy },
            message: `Pin ${des || c.id}.${p.number || p.id} (${p.name || ''}) has both an NC marker and a wire/pin connection.`,
          });
        }
      }

      if (des && convertToPcb) {
        schComponents.push({
          id: c.id,
          designator: des,
          name,
          addToBom,
          deviceUuid,
          footprintUuid,
          lcsc,
          page: pageLabel,
        });
      }
    }

    // Collect visible wire NET, standalone _NETLABEL_, Global Net Name, and free TEXT labels
    const netLabelItems = [];
    for (const r of page.records) {
      if (r.head.type === 'ATTR') {
        const a = r.body;
        if (frame && a.parentId === frame.comp.id) continue;
        const val = String(a.value || '').trim();
        if (!val || a.x === null || a.x === undefined || a.y === null || a.y === undefined) continue;
        if (a.key === 'NET' && a.valueVisible === true) {
          const item = {
            owner: `NET(${a.parentId || r.head.id})`,
            value: val,
            kind: 'wire-net',
            parentId: a.parentId || null,
            x: Number(a.x),
            y: Number(a.y),
            box: estimateTextBox(Number(a.x), Number(a.y), val, a.fontSize || 8.5, a.align || 'CENTER_BOTTOM'),
          };
          visibleLabels.push(item);
          netLabelItems.push(item);
        } else if (a.key === '_NETLABEL_' && a.valueVisible === true) {
          const item = {
            owner: `_NETLABEL_(${r.head.id})`,
            value: val,
            kind: 'netlabel',
            parentId: a.parentId || null,
            x: Number(a.x),
            y: Number(a.y),
            box: estimateTextBox(Number(a.x), Number(a.y), val, a.fontSize || 7.5, a.align || 'LEFT_BOTTOM'),
          };
          visibleLabels.push(item);
          netLabelItems.push(item);
        } else if (
          a.key === 'Global Net Name' &&
          (a.valueVisible === true || (a.valueVisible !== false && !isGroundNet(val)))
        ) {
          visibleLabels.push({
            owner: `FLAG(${a.parentId || r.head.id})`,
            value: val,
            kind: 'power-flag',
            parentId: a.parentId || null,
            x: Number(a.x),
            y: Number(a.y),
            box: estimateTextBox(Number(a.x), Number(a.y), val, a.fontSize || 8.5, a.align || 'CENTER_BOTTOM'),
          });
        }
      } else if (r.head.type === 'TEXT') {
        const t = r.body;
        const val = String(t.value || '').trim();
        if (!val || t.x === null || t.x === undefined || t.y === null || t.y === undefined) continue;
        visibleLabels.push({
          owner: `TEXT(${r.head.id})`,
          value: val,
          kind: 'text',
          parentId: null,
          x: Number(t.x),
          y: Number(t.y),
          box: estimateTextBox(Number(t.x), Number(t.y), val, t.fontSize || 10, t.align || 'LEFT_TOP'),
        });
      }
    }

    // Detect duplicate/stacked net labels (_NETLABEL_ + wire NET or duplicate _NETLABEL_ at same spot)
    const dupClusterVisited = new Set();
    const dupNetIndexSet = new Set();
    for (let i = 0; i < netLabelItems.length; i += 1) {
      if (dupClusterVisited.has(i)) continue;
      const a = netLabelItems[i];
      const cluster = [i];
      for (let j = i + 1; j < netLabelItems.length; j += 1) {
        if (dupClusterVisited.has(j)) continue;
        const b = netLabelItems[j];
        if (a.value === b.value && Math.hypot(a.x - b.x, a.y - b.y) <= 12) {
          cluster.push(j);
        }
      }
      if (cluster.length > 1) {
        for (const ci of cluster) {
          dupClusterVisited.add(ci);
          dupNetIndexSet.add(netLabelItems[ci]);
        }
        const kinds = [...new Set(cluster.map((ci) => (netLabelItems[ci].kind === 'netlabel' ? '_NETLABEL_' : 'NET')))].join('+');
        findings.blocker.push({
          rule: 'sch.netlabel.duplicate',
          file: pageLabel,
          loc: { x: round2(a.x), y: round2(a.y) },
          message: `Duplicate/stacked net label "${a.value}" (${cluster.length}× ${kinds}) near (${round2(a.x)}, ${round2(a.y)}) causes double-vision ghost text. Keep only one wire NET label and delete orphaned _NETLABEL_ records.`,
        });
      }
    }

    // Check visible label overlaps (Designator, Name, NET, _NETLABEL_, Global Net Name, free TEXT)
    const reportedOverlapKeys = new Set();
    for (let i = 0; i < visibleLabels.length; i += 1) {
      for (let j = i + 1; j < visibleLabels.length; j += 1) {
        const la = visibleLabels[i];
        const lb = visibleLabels[j];
        // Skip duplicate same-net clusters already promoted to sch.netlabel.duplicate Blocker
        if (
          (la.kind === 'wire-net' || la.kind === 'netlabel') &&
          (lb.kind === 'wire-net' || lb.kind === 'netlabel') &&
          la.value === lb.value &&
          Math.hypot(la.x - lb.x, la.y - lb.y) <= 12
        ) {
          continue;
        }
        // Only test one representative per duplicate netlabel cluster to avoid flooding
        if (dupNetIndexSet.has(la) && la.kind === 'netlabel') continue;
        if (dupNetIndexSet.has(lb) && lb.kind === 'netlabel') continue;
        const shrink = (la.kind === 'comp-attr' && lb.kind === 'comp-attr') ? 2.5 : 2.0;
        if (boxesOverlap(la.box, lb.box, shrink)) {
          const rk = `${la.owner}|${lb.owner}`;
          if (reportedOverlapKeys.has(rk)) continue;
          reportedOverlapKeys.add(rk);
          findings.warning.push({
            rule: 'sch.text.overlap',
            file: pageLabel,
            loc: { x: round2((la.box.x0 + la.box.x1) / 2), y: round2((la.box.y0 + la.box.y1) / 2) },
            message: `Possible text overlap: ${la.owner} ("${la.value}") and ${lb.owner} ("${lb.value}").`,
          });
        }
      }
    }

    // Check wires crossing component body interiors (Blocker) & text overlapping wires/bodies/zone borders (Warning)
    const compBodies = [];
    for (const rc of realComps) {
      if (rc.isPowerFlag) continue;
      const des = String(rc.aMap.Designator || rc.comp.id).trim();
      for (const br of worldRectsForComponent(rc.sym, rc.comp)) {
        compBodies.push({ compId: rc.comp.id, des, box: br });
      }
    }
    const reportedBodyCross = new Set();
    for (const w of wires) {
      for (const cb of compBodies) {
        const key = `${w.id}:${cb.des}`;
        if (reportedBodyCross.has(key)) continue;
        const hit = segmentCrossesBoxInterior(w, cb.box, 1.5);
        if (hit) {
          reportedBodyCross.add(key);
          findings.blocker.push({
            rule: 'sch.wire.crosses-body',
            file: pageLabel,
            loc: hit,
            message: `Wire ${w.id} crosses component body ${cb.des} near (${hit.x}, ${hit.y}).`,
          });
        }
      }
    }
    for (const lb of visibleLabels) {
      if (dupNetIndexSet.has(lb) && lb.kind === 'netlabel') continue;
      for (const w of wires) {
        if (lb.kind === 'wire-net' && w.lineGroup === lb.parentId) continue;
        if (lb.kind === 'power-flag') continue;
        const hit = segmentCrossesBoxInterior(w, lb.box, 2.5);
        if (hit) {
          // Allow a net label resting directly on/above its own horizontal wire baseline
          if ((lb.kind === 'wire-net' || lb.kind === 'netlabel') && Math.abs(w.y1 - w.y2) <= EPS && Math.abs(w.y1 - lb.y) <= 3.0) {
            continue;
          }
          findings.warning.push({
            rule: 'sch.text.overlaps-wire',
            file: pageLabel,
            loc: hit,
            message: `Label ${lb.owner} ("${lb.value}") overlaps wire ${w.id} near (${hit.x}, ${hit.y}).`,
          });
          break;
        }
      }
      if (lb.kind === 'comp-attr' || lb.kind === 'text') {
        for (const cb of compBodies) {
          const wBox = cb.box.x1 - cb.box.x0;
          const hBox = cb.box.y1 - cb.box.y0;
          const isOwnComp = lb.parentId && cb.compId === lb.parentId;
          const bigEnough = isOwnComp ? (wBox >= 25 && hBox >= 25) : (wBox >= 6 && hBox >= 6);
          if (bigEnough && boxesOverlap(lb.box, cb.box, 2.0)) {
            findings.warning.push({
              rule: 'sch.text.overlaps-body',
              file: pageLabel,
              loc: { x: round2((lb.box.x0 + lb.box.x1) / 2), y: round2((lb.box.y0 + lb.box.y1) / 2) },
              message: `Label ${lb.owner} ("${lb.value}") overlaps component body ${cb.des}.`,
            });
            break;
          }
        }
      }
      // Check if any label crosses a dashed functional-zone box border
      for (const z of zoneBoxes) {
        const edges = [
          { x1: z.x0, y1: z.y0, x2: z.x1, y2: z.y0 },
          { x1: z.x0, y1: z.y1, x2: z.x1, y2: z.y1 },
          { x1: z.x0, y1: z.y0, x2: z.x0, y2: z.y1 },
          { x1: z.x1, y1: z.y0, x2: z.x1, y2: z.y1 },
        ];
        let crossed = null;
        for (const e of edges) {
          const hit = segmentCrossesBoxInterior(e, lb.box, 1.5);
          if (hit) {
            crossed = hit;
            break;
          }
        }
        if (crossed) {
          findings.warning.push({
            rule: 'sch.text.overlaps-zone-border',
            file: pageLabel,
            loc: crossed,
            message: `Label ${lb.owner} ("${lb.value}") crosses zone box ${z.id} border near (${crossed.x}, ${crossed.y}).`,
          });
          break;
        }
      }
    }
  }

  return {
    pages: pages.length,
    pageTitles: pages.map((p) => p.records.find((r) => r.head.type === 'META')?.body?.title || ''),
    zoneBoxes: totalZoneBoxes,
    pinsChecked: totalPinsChecked,
    ncCount: totalNc,
    components: schComponents,
    sections,
  };
}

function auditPcbFile(filePath, findings, opts) {
  const { sections, parseErrors } = parseDocumentSections(filePath);
  const relName = path.basename(filePath);
  for (const pe of parseErrors) {
    findings.blocker.push({
      rule: 'epcb2.parse',
      file: relName,
      message: `JSON parse error at line ${pe.line}: ${pe.error}`,
    });
  }
  return auditPcbSections(sections, relName, findings, opts);
}

function auditGerberDir(gerberDir, findings) {
  const abs = path.resolve(gerberDir);
  if (!fs.existsSync(abs)) {
    findings.blocker.push({ rule: 'fab.gerber.missing', file: abs, message: `Gerber path does not exist: ${abs}` });
    return null;
  }
  const files = fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile());
  const nonEmpty = files.filter((f) => fs.statSync(path.join(abs, f)).size > 0);
  const empty = files.filter((f) => fs.statSync(path.join(abs, f)).size === 0);
  for (const ef of empty) {
    findings.blocker.push({ rule: 'fab.gerber.empty', file: ef, message: `Empty Gerber file (0 bytes): ${ef}` });
  }
  const lower = nonEmpty.map((f) => f.toLowerCase());
  const hasZip = lower.some((f) => f.endsWith('.zip'));
  const requiredExts = [
    { label: 'Top Copper', re: /\.(gtl)$|f_cu\.gtl|toplayer/ },
    { label: 'Bottom Copper', re: /\.(gbl)$|b_cu\.gbl|bottomlayer/ },
    { label: 'Top Soldermask', re: /\.(gts)$|f_mask\.gts|topsoldermask/ },
    { label: 'Bottom Soldermask', re: /\.(gbs)$|b_mask\.gbs|bottomsoldermask/ },
    { label: 'Board Outline', re: /\.(gko|gm1|gm13|gbr)$|edge_cuts|outline/ },
    { label: 'Drill', re: /\.(drl|xln|txt)$|drill/ },
  ];
  const missingLayers = [];
  for (const req of requiredExts) {
    if (!lower.some((f) => req.re.test(f))) missingLayers.push(req.label);
  }
  if (missingLayers.length > 0 && !hasZip) {
    findings.warning.push({
      rule: 'fab.gerber.layers',
      file: path.basename(abs),
      message: `Missing expected Gerber file(s): ${missingLayers.join(', ')}`,
    });
  } else {
    findings.pass.push({
      rule: 'fab.gerber.present',
      file: path.basename(abs),
      message: `Gerber directory contains ${nonEmpty.length} non-empty file(s)${hasZip ? ' (including ZIP)' : ''}.`,
    });
  }
  return { fileCount: files.length, nonEmptyCount: nonEmpty.length, hasZip, missingLayers };
}

function walkFiles(dir, ext) {
  const out = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === '.lceda-checkpoints' || ent.name === '.lceda-trials') continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.toLowerCase().endsWith(ext)) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

export function auditProject(targetPath, opts = {}) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) throw new Error(`Target not found: ${abs}`);
  const st = fs.statSync(abs);

  let projectDir = abs;
  let eschFiles = [];
  let epcbFiles = [];

  if (st.isFile() && abs.toLowerCase().endsWith('.eprj3')) {
    projectDir = path.dirname(abs);
    eschFiles = walkFiles(projectDir, '.esch2');
    epcbFiles = walkFiles(projectDir, '.epcb2');
  } else if (st.isFile() && abs.toLowerCase().endsWith('.esch2')) {
    eschFiles = [abs];
  } else if (st.isFile() && abs.toLowerCase().endsWith('.epcb2')) {
    epcbFiles = [abs];
  } else if (st.isDirectory()) {
    eschFiles = walkFiles(abs, '.esch2');
    epcbFiles = walkFiles(abs, '.epcb2');
  } else {
    throw new Error(`Unsupported target (expected .eprj3 folder, .eprj3, .esch2, or .epcb2): ${abs}`);
  }

  // JLCEDA 项目常在重建 PCB2 后保留空的 PCB1.epcb2。有实际几何时忽略
  // 历史空文档，避免审查和路由工具选错板子。
  if (epcbFiles.length > 1) {
    const usable = epcbFiles.filter((file) => {
      try {
        const parsed = parseDocumentSections(file);
        const pcb = parsed.sections.find((s) => s.docType === 'PCB');
        return Boolean(
          pcb && pcb.records.some((r) => ['COMPONENT', 'PAD_NET', 'LINE', 'VIA', 'POUR', 'POURED', 'POLY'].includes(r.head?.type)),
        );
      } catch {
        return true;
      }
    });
    if (usable.length > 0) epcbFiles = usable;
  }

  const findings = { blocker: [], warning: [], info: [], pass: [] };
  const allSchComps = new Map();
  const parsedSchFiles = [];
  const allPageTitles = [];
  const schSummary = { files: eschFiles.length, pages: 0, zoneBoxes: 0, pinsChecked: 0, ncCount: 0, components: 0 };

  for (const ef of eschFiles) {
    const res = auditSchematicFile(ef, findings, opts);
    parsedSchFiles.push({ file: ef, sections: res.sections });
    allPageTitles.push(...(res.pageTitles || []));
    schSummary.pages += res.pages;
    schSummary.zoneBoxes += res.zoneBoxes;
    schSummary.pinsChecked += res.pinsChecked;
    schSummary.ncCount += res.ncCount;
    for (const c of res.components) {
      if (!allSchComps.has(c.designator)) allSchComps.set(c.designator, c);
    }
  }
  schSummary.components = allSchComps.size;
  if (schSummary.pages >= 3 && !allPageTitles.some((t) => /系统框图|框图|block\s*diagram|overview|index|top/i.test(String(t)))) {
    findings.warning.push({
      rule: 'sch.multipage.missing-block-diagram',
      file: path.basename(projectDir),
      message: `Multi-page schematic has ${schSummary.pages} pages without a dedicated Page-1 System Block Diagram (系统框图).`,
    });
  }

  const pcbResults = [];
  for (const pf of epcbFiles) {
    const res = auditPcbFile(pf, findings, opts);
    if (res) pcbResults.push(res);
  }

  // Schematic <-> PCB cross-check (when both exist)
  if (eschFiles.length > 0 && pcbResults.length > 0) {
    const pcbMap = new Map();
    for (const pr of pcbResults) {
      for (const pc of pr.components) {
        if (pc.designator) pcbMap.set(pc.designator, { ...pc, file: pr.file });
      }
    }
    let syncedCount = 0;
    for (const [des, sc] of allSchComps.entries()) {
      const pc = pcbMap.get(des);
      if (!pc) {
        findings.blocker.push({
          rule: 'sync.missing-on-pcb',
          file: sc.page,
          message: `Schematic component ${des} (${sc.name}) is missing from PCB.`,
        });
        continue;
      }
      if (sc.deviceUuid && pc.deviceUuid && sc.deviceUuid !== pc.deviceUuid) {
        findings.warning.push({
          rule: 'sync.device-mismatch',
          file: pc.file,
          message: `Device UUID mismatch for ${des}: SCH=${sc.deviceUuid} vs PCB=${pc.deviceUuid}.`,
        });
      }
      if (sc.footprintUuid && pc.footprintUuid && sc.footprintUuid !== pc.footprintUuid) {
        findings.blocker.push({
          rule: 'sync.footprint-mismatch',
          file: pc.file,
          message: `Footprint UUID mismatch for ${des}: SCH=${sc.footprintUuid} vs PCB=${pc.footprintUuid}.`,
        });
      }
      syncedCount += 1;
    }
    for (const [des, pc] of pcbMap.entries()) {
      if (!allSchComps.has(des)) {
        findings.warning.push({
          rule: 'sync.orphan-on-pcb',
          file: pc.file,
          message: `PCB component ${des} has no matching schematic component.`,
        });
      }
    }
    if (syncedCount === allSchComps.size && pcbMap.size === allSchComps.size) {
      findings.pass.push({
        rule: 'sync.components-matched',
        file: path.basename(projectDir),
        message: `All ${syncedCount} schematic and PCB components match by Designator.`,
      });
    }
  }

  let gerberSummary = null;
  if (opts.gerberDir) {
    gerberSummary = auditGerberDir(opts.gerberDir, findings);
  }

  if (opts.bomPath && fs.existsSync(opts.bomPath)) {
    const bomText = fs.readFileSync(opts.bomPath, 'utf8');
    const cNums = new Set(bomText.match(/\bC\d{4,}\b/g) || []);
    const missingInBom = [...allSchComps.values()]
      .filter((c) => c.addToBom && !bomText.includes(c.designator))
      .map((c) => c.designator);
    if (missingInBom.length > 0) {
      findings.warning.push({
        rule: 'bom.missing-designators',
        file: path.basename(opts.bomPath),
        message: `BOM_SPEC/BOM does not mention populated designator(s): ${missingInBom.join(', ')}`,
      });
    } else {
      findings.pass.push({
        rule: 'bom.designators-covered',
        file: path.basename(opts.bomPath),
        message: `All populated schematic designators appear in ${path.basename(opts.bomPath)} (${cNums.size} unique LCSC C-number(s) cited).`,
      });
    }
  }

  // Optional baseline semantic diff & regression tagging
  let diffSummary = null;
  if (opts.baselinePath && !opts._isBaselineRun) {
    const baseReport = auditProject(opts.baselinePath, { ...opts, baselinePath: null, _isBaselineRun: true, gerberDir: null });
    const baseKeys = new Set();
    for (const b of [...baseReport.findings.blocker, ...baseReport.findings.warning, ...baseReport.findings.info]) {
      baseKeys.add(`${b.rule}|${b.message}`);
    }
    for (const list of [findings.blocker, findings.warning, findings.info]) {
      for (const item of list) {
        item.regression = baseKeys.has(`${item.rule}|${item.message}`) ? 'preexisting' : 'new';
      }
    }
    const baseModel = extractSchematicModel(baseReport._parsedSchFiles || []);
    const currModel = extractSchematicModel(parsedSchFiles);
    const frozen = new Set(Array.isArray(opts.frozen) ? opts.frozen : String(opts.frozen || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
    let explanations = {};
    if (opts.explanations && typeof opts.explanations === 'object') explanations = opts.explanations;
    else if (opts.explanationsPath && fs.existsSync(opts.explanationsPath)) {
      explanations = JSON.parse(fs.readFileSync(opts.explanationsPath, 'utf8').replace(/^\uFEFF/, ''));
    }
    const sem = computeSemanticDiff(baseModel, currModel, {
      frozen,
      explanations,
      requireExplanations: Boolean(opts.requireExplanations),
    });
    for (const f of sem.findings.blocker) findings.blocker.push({ ...f, regression: 'new' });
    for (const f of sem.findings.warning) findings.warning.push({ ...f, regression: 'new' });
    for (const f of sem.findings.info) findings.info.push({ ...f, regression: 'new' });
    const basePcb = (baseReport._pcbResults || [])[0] || null;
    const currPcb = pcbResults[0] || null;
    const pcbDiff = computePcbDiff(basePcb, currPcb);
    if (pcbDiff && pcbDiff.lockedMoved.length > 0) {
      findings.blocker.push({
        rule: 'pcb.diff.locked-moved',
        file: currPcb.file,
        regression: 'new',
        message: `${pcbDiff.lockedMoved.length} locked PCB component(s) moved relative to baseline: ${pcbDiff.lockedMoved.map((m) => m.designator).join(', ')}.`,
      });
    }
    diffSummary = {
      baseline: path.resolve(opts.baselinePath),
      addedComponents: sem.addedComponents,
      removedComponents: sem.removedComponents,
      swappedComponents: sem.swappedComponents,
      changedPinFunctions: sem.changedPinFunctions,
      brokenNets: sem.brokenNets,
      mergedNets: sem.mergedNets,
      renamedNets: sem.renamedNets,
      pcb: pcbDiff,
      newIssues: findings.blocker.filter((f) => f.regression === 'new').length + findings.warning.filter((f) => f.regression === 'new').length,
      preexistingIssues: findings.blocker.filter((f) => f.regression === 'preexisting').length + findings.warning.filter((f) => f.regression === 'preexisting').length,
    };
  }

  if (findings.blocker.length === 0) {
    findings.pass.push({
      rule: 'audit.no-blockers',
      file: path.basename(abs),
      message: 'Zero deterministic blockers detected (still verify native SCH/PCB DRC and visual PNG renders).',
    });
  }

  const reportObj = {
    ok: findings.blocker.length === 0,
    target: abs,
    generatedAt: new Date().toISOString(),
    schematic: schSummary,
    pcbs: pcbResults.map((p) => ({ file: p.file, copperLayers: p.copperLayers, counts: p.counts, metrics: p.metrics })),
    gerber: gerberSummary,
    diff: diffSummary,
    counts: {
      blocker: findings.blocker.length,
      warning: findings.warning.length,
      info: findings.info.length,
      pass: findings.pass.length,
    },
    findings,
  };
  if (opts._isBaselineRun) {
    reportObj._parsedSchFiles = parsedSchFiles;
    reportObj._pcbResults = pcbResults;
  }
  return reportObj;
}

export function formatMarkdownReport(report) {
  const lines = [
    `# Deterministic \`.eprj3\` Audit Report`,
    '',
    `- **Target**: \`${report.target}\``,
    `- **Generated**: ${report.generatedAt}`,
    `- **Summary**: **${report.counts.blocker} Blocker(s)**, **${report.counts.warning} Warning(s)**, ${report.counts.info} Info, ${report.counts.pass} Pass`,
    `- **Schematic**: ${report.schematic.files} file(s), ${report.schematic.pages} page(s), ${report.schematic.components} component(s), ${report.schematic.zoneBoxes} zone box(es), ${report.schematic.pinsChecked} pin(s) checked, ${report.schematic.ncCount} \`NC\` marker(s)`,
  ];
  for (const p of report.pcbs) {
    const m = p.metrics || {};
    const sz = m.boardSizeMm ? `${round2(m.boardSizeMm.width)}×${round2(m.boardSizeMm.height)} mm | ` : '';
    const extra = m.totalTraceLengthMm !== undefined ? ` | breaks=${m.unroutedBreaks ?? 0}, len=${round2(m.totalTraceLengthMm)} mm` : '';
    lines.push(
      `- **PCB (\`${p.file}\`)**: ${p.copperLayers}L | ${sz}` +
        `COMPONENT=${p.counts.COMPONENT}, LINE=${p.counts.LINE}, VIA=${p.counts.VIA} (stitching=${p.counts.SUTURE_VIA}), ` +
        `POUR=${p.counts.POUR}/${p.counts.POURED}, REGION=${p.counts.REGION}${extra}`,
    );
  }
  lines.push('');

  const sections = [
    ['Blocker (Must Fix Before Fab)', report.findings.blocker],
    ['Warning (Recommended Fix)', report.findings.warning],
    ['Verified / Pass', report.findings.pass],
    ['Info / Notes', report.findings.info],
  ];
  for (const [title, items] of sections) {
    lines.push(`## ${title} (${items.length})`);
    if (items.length === 0) {
      lines.push('_None._');
    } else {
      for (const it of items) {
        const regTag = it.regression === 'new' ? ' _(NEW)_' : it.regression === 'preexisting' ? ' _(pre-existing)_' : '';
        lines.push(`- \`[${it.rule}]\`${regTag} **${it.file}**: ${it.message}`);
      }
    }
    lines.push('');
  }
  if (report.diff) {
    const d = report.diff;
    lines.push(`## Semantic Diff vs Baseline`);
    lines.push(`- **Baseline**: \`${d.baseline}\``);
    lines.push(`- **Regressions**: **${d.newIssues} new**, ${d.preexistingIssues} pre-existing`);
    lines.push(`- **Components**: +${d.addedComponents.length} added, -${d.removedComponents.length} removed, ~${d.swappedComponents.length} swapped (${d.changedPinFunctions.length} pin function change(s))`);
    lines.push(`- **Nets**: ${d.brokenNets.length} broken, ${d.mergedNets.length} merged, ${d.renamedNets.length} renamed`);
    if (d.pcb) {
      lines.push(`- **PCB Delta**: breaks ${d.pcb.deltaBreaks >= 0 ? '+' : ''}${d.pcb.deltaBreaks}, vias ${d.pcb.deltaVias >= 0 ? '+' : ''}${d.pcb.deltaVias}, length ${d.pcb.deltaLengthMm >= 0 ? '+' : ''}${d.pcb.deltaLengthMm} mm, moved=${d.pcb.movedComponents.length} (locked=${d.pcb.lockedMoved.length})`);
    }
    lines.push('');
  }
  lines.push('> _Note: Deterministic heuristics complement — never replace — native JLCEDA Pro SCH/PCB DRC, `lceda-pro format validate`, SPICE simulation, and visual PNG inspection._');
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['json', 'strict', 'require-explanations', 'help'].includes(key)) {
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
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/eprj3-audit.mjs <projectDir|.eprj3|.esch2|.epcb2> [options]

Options:
  --bom <BOM_SPEC.md>       Cross-check populated designators & LCSC C-numbers
  --gerber <dir>            Check Gerber directory completeness & non-empty files
  --min-trace-mil <num>     Override min trace width heuristic (default 5.0 2L / 3.5 4L)
  --min-via-hole-mil <num>  Override min via drill heuristic (default 11.5 2L / 7.8 4L)
  --min-power-trace-mil <n> Override min power track width heuristic (default 12)
  --max-decoupling-mm <n>   Override max decoupling cap distance to IC power pin (default 3.0)
  --max-crystal-mm <n>      Override max crystal distance to IC OSC pin (default 5.0)
  --max-skew-mil <n>        Override max differential pair length skew (default 50)
  --margin <num>            Title block keepout margin in raw units (default 25)
  --baseline <oldDir>       Compare against baseline .eprj3 for semantic diff & regression tags
  --frozen <list>           Comma-separated frozen constraints: footprints,interfaces
  --explanations <json>     JSON map of intentional changes ({"R1":"...","net:SIG":"..."})
  --require-explanations    Promote unexplained removals/swaps/broken nets to Blockers
  --json                    Output JSON instead of Markdown
  --out <file>              Write report to file
  --strict                  Exit 1 if any blocker is found`);
      process.exit(0);
    }
    const report = auditProject(positional[0], {
      bomPath: flags.bom,
      gerberDir: flags.gerber,
      minTraceMil: flags['min-trace-mil'] ? Number(flags['min-trace-mil']) : undefined,
      minViaHoleMil: flags['min-via-hole-mil'] ? Number(flags['min-via-hole-mil']) : undefined,
      minPowerTraceMil: flags['min-power-trace-mil'] ? Number(flags['min-power-trace-mil']) : undefined,
      maxDecouplingMm: flags['max-decoupling-mm'] ? Number(flags['max-decoupling-mm']) : undefined,
      maxCrystalMm: flags['max-crystal-mm'] ? Number(flags['max-crystal-mm']) : undefined,
      maxSkewMil: flags['max-skew-mil'] ? Number(flags['max-skew-mil']) : undefined,
      titleBlockMargin: flags.margin ? Number(flags.margin) : 25,
      baselinePath: flags.baseline,
      frozen: flags.frozen,
      explanationsPath: flags.explanations,
      requireExplanations: Boolean(flags['require-explanations']),
    });
    const output = flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatMarkdownReport(report);
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(path.resolve(flags.out), output, 'utf8');
      console.log(`Wrote audit report -> ${path.resolve(flags.out)} (${report.counts.blocker} blocker, ${report.counts.warning} warning)`);
    } else {
      process.stdout.write(output);
    }
    if (flags.strict && !report.ok) {
      process.exit(1);
    }
  } catch (err) {
    console.error(`[eprj3-audit] ${err.message}`);
    process.exit(1);
  }
}
