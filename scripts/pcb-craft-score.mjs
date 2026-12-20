#!/usr/bin/env node
/**
 * Quantitative PCB Craftsmanship, Aesthetics & Solderability Scorer ("PCB Master").
 *
 * Goes beyond DRC 0 to evaluate whether a board is electrically sound, clean and
 * readable to senior hardware engineers ("5-second test"), and easy to hand-solder,
 * assemble, and debug.
 *
 * Profiles:
 *   - balanced     (default) : prototype / JLCPCB SMT + occasional rework
 *   - hand-solder            : manual iron / hot-plate / contest debugging (prefers >=0603, single-side, wider gaps)
 *   - smt-compact            : dense production PCBA (allows 0402/0201 & double-side SMT)
 *   - exam                   : JLCEDA layout exam / rubric-strict (>=45 mil silkscreen, top-only, zero 90° bends)
 *
 * Hard DRC/audit blockers are NEVER masked by a high craft score: they are reported
 * separately in `blocking[]` and force `effectiveGrade = "F (BLOCKED)"`.
 *
 * Zero external dependencies. Reads `.epcb2`, `.eprj3`, or `board.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPcbModel, computeNetConnectivity } from './pcb-audit.mjs';
import {
  EPS,
  MM_PER_MIL,
  distPointToSegment,
  isGroundNet,
  isPowerNet,
  layersOverlap,
  loadPcbModel,
  milToMm,
  padBBox,
  round2,
  round3,
  sdfPointToPad,
  segmentsIntersect,
} from './pcb-model.mjs';

export const PROFILES = {
  balanced: {
    label: 'Balanced (Prototype / SMT + Rework)',
    weights: { routing: 0.25, returnPath: 0.20, solderability: 0.20, placement: 0.15, viaDiscipline: 0.10, silkscreen: 0.10 },
    minSilkMil: 28,
    minTallToTinyMil: 20, // ~0.5 mm
    penalize0402: false,
    penalizeDoubleSide: 8,
    requireThermalRelief: 'warn',
    maxDetourRatio: 1.9,
    maxBottomRun2LMil: 400, // ~10 mm
  },
  'hand-solder': {
    label: 'Hand-Solder & Easy Rework (DIY / Contest)',
    weights: { routing: 0.20, returnPath: 0.18, solderability: 0.28, placement: 0.14, viaDiscipline: 0.10, silkscreen: 0.10 },
    minSilkMil: 30,
    minTallToTinyMil: 40, // ~1.0 mm (iron tip + tweezers)
    penalize0402: true,
    penalizeDoubleSide: 14,
    requireThermalRelief: 'strict',
    maxDetourRatio: 2.0,
    maxBottomRun2LMil: 450,
  },
  'smt-compact': {
    label: 'SMT Compact (Dense PCBA / Product)',
    weights: { routing: 0.26, returnPath: 0.24, solderability: 0.15, placement: 0.15, viaDiscipline: 0.10, silkscreen: 0.10 },
    minSilkMil: 24,
    minTallToTinyMil: 12, // ~0.3 mm
    penalize0402: false,
    penalizeDoubleSide: 2,
    requireThermalRelief: 'info',
    maxDetourRatio: 1.85,
    maxBottomRun2LMil: 350,
  },
  exam: {
    label: 'JLCEDA Exam / Strict Rubric',
    weights: { routing: 0.28, returnPath: 0.16, solderability: 0.16, placement: 0.12, viaDiscipline: 0.10, silkscreen: 0.18 },
    minSilkMil: 44, // ~45 mil requirement with 1 mil tolerance
    minTallToTinyMil: 20,
    penalize0402: false,
    penalizeDoubleSide: 20,
    requireThermalRelief: 'warn',
    maxDetourRatio: 1.75,
    maxBottomRun2LMil: 350,
  },
};

function normAngle360(deg) {
  return (((Number(deg) || 0) % 360) + 360) % 360;
}

function isNearMultiple(deg, step, tol = 5) {
  const m = normAngle360(deg) % step;
  return m <= tol || step - m <= tol;
}

function isHighSpeedNet(name) {
  const n = String(name || '').trim().toUpperCase();
  return /(_DP|_DM|USB|CLK|SCK|SCLK|MCLK|BCLK|XTAL|OSC|SPI|QSPI|SDIO|HDMI|MIPI|LVDS|RMII|RGMII|ETH|RF|ANT|SWD)/.test(n);
}

function isClockOrRfNet(name) {
  const n = String(name || '').trim().toUpperCase();
  return /^(XTAL|OSC|RF|ANT|RF_IN|RF_OUT)|(_XTAL|_OSC|_RF)$/.test(n);
}

function isPassive(comp) {
  return /^(R|C|L|FB)\d+/i.test(comp.designator) && comp.pads.length === 2;
}

function isSmallPassive(comp) {
  if (!isPassive(comp)) return false;
  const span = Math.hypot(comp.pads[0].x - comp.pads[1].x, comp.pads[0].y - comp.pads[1].y);
  const txt = `${comp.footprintTitle} ${comp.deviceTitle} ${comp.name}`.toUpperCase();
  if (/(0201|0402|0603)/.test(txt)) return true;
  return span <= 85 && comp.pads.every((p) => !p.isThroughHole);
}

function isTiny0402OrSmaller(comp) {
  if (!isPassive(comp)) return false;
  const txt = `${comp.footprintTitle} ${comp.deviceTitle} ${comp.name}`.toUpperCase();
  if (/(0201|0402)/.test(txt)) return true;
  const span = Math.hypot(comp.pads[0].x - comp.pads[1].x, comp.pads[0].y - comp.pads[1].y);
  return span <= 48 && comp.pads.every((p) => !p.isThroughHole);
}

function isTallComponent(comp) {
  if (/^(J|CN|USB|DC|SW|KEY|BTN|BT|BZ|BUZZ|SPK|U)\d*/i.test(comp.designator)) {
    const bw = comp.bbox ? comp.bbox.maxX - comp.bbox.minX : 0;
    const bh = comp.bbox ? comp.bbox.maxY - comp.bbox.minY : 0;
    if (/^(J|CN|USB|DC|SW|KEY|BTN|BT)\d*/i.test(comp.designator)) return true;
    return bw >= 160 || bh >= 160;
  }
  const txt = `${comp.footprintTitle} ${comp.deviceTitle} ${comp.name}`.toUpperCase();
  return /(ELECTROLYTIC|RADIAL|HDR|HEADER|PINHEADER|TYPE-C|USBC|IND_|SHIELD|SW_)/.test(txt);
}

function isMountingHole(comp) {
  if (/^(H|MH|MTG)\d*$/i.test(comp.designator)) return true;
  const txt = `${comp.footprintTitle} ${comp.deviceTitle}`.toUpperCase();
  return /MOUNTING\s*HOLE|NPTH/.test(txt);
}

function inferScrewHeadRadiusMil(comp) {
  const holePad = comp.pads.find((p) => p.hasHole && p.holeWidth > 0);
  let drillMm = holePad ? holePad.holeWidth * MM_PER_MIL : 0;
  if (drillMm <= 0) {
    const txt = `${comp.footprintTitle} ${comp.deviceTitle} ${comp.name}`;
    const mMm = txt.match(/(\d+(?:\.\d+)?)\s*mm/i);
    const mM = txt.match(/\bM(\d(?:\.\d)?)\b/i);
    if (mMm) drillMm = Number(mMm[1]);
    else if (mM) drillMm = Number(mM[1]) + 0.2;
    else drillMm = 2.2;
  }
  // Standard screw head / washer diameter with conservative clearance
  let headMm = drillMm * 1.9;
  if (drillMm <= 2.3) headMm = 4.6; // M2
  else if (drillMm <= 2.8) headMm = 5.5; // M2.5
  else if (drillMm <= 3.4) headMm = 6.2; // M3
  else if (drillMm <= 4.5) headMm = 8.0; // M4
  return round2((headMm / 2) / MM_PER_MIL);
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
  const ang = normAngle360(st.angle);
  if (isNearMultiple(ang - 90, 180, 10)) {
    const cx = (x0 + x0 + w) / 2;
    const cy = (y0 + y0 + h) / 2;
    return { minX: cx - h / 2, minY: cy - w / 2, maxX: cx + h / 2, maxY: cy + w / 2 };
  }
  return { minX: x0, minY: y0, maxX: x0 + w, maxY: y0 + h };
}

function boxesOverlap(a, b, shrink = 0) {
  return (
    a.minX + shrink < b.maxX - shrink &&
    a.maxX - shrink > b.minX + shrink &&
    a.minY + shrink < b.maxY - shrink &&
    a.maxY - shrink > b.minY + shrink
  );
}

function boxGap(a, b) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

function scoreToGrade(score) {
  if (score >= 95) return 'S';
  if (score >= 88) return 'A';
  if (score >= 78) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

function makeDim(name, weight) {
  return {
    name,
    weight,
    score: 100,
    deductions: [],
    strengths: [],
    skipped: [],
    deduct(rule, points, message, { loc = null, fix = '', severity = 'warn', items = [] } = {}) {
      const p = Math.min(round2(points), this.score);
      if (p <= 0 && points <= 0) return;
      this.score = Math.max(0, round2(this.score - points));
      this.deductions.push({
        dimension: name,
        rule,
        severity,
        points: round2(points),
        message,
        fix,
        loc,
        ...(items.length > 0 ? { items: items.slice(0, 8) } : {}),
      });
    },
    praise(msg) {
      this.strengths.push(msg);
    },
    skip(check, reason) {
      this.skipped.push({ check, reason });
    },
  };
}

/**
 * Evaluate a unified PCB model across all 6 Master Craftsmanship dimensions.
 */
export function evaluatePcbCraft(model, opts = {}) {
  const profileName = String(opts.profile || 'balanced').toLowerCase();
  const profile = PROFILES[profileName];
  if (!profile) {
    throw new Error(`Unknown profile "${profileName}" (expected: ${Object.keys(PROFILES).join(', ')})`);
  }

  // Separate hard audit blockers from craft score
  const auditFindings = { blocker: [], warning: [], info: [], pass: [] };
  const auditRes = auditPcbModel(model, auditFindings, {});
  const blocking = auditFindings.blocker;
  const conn = computeNetConnectivity(model);

  const dims = {
    routing: makeDim('routing', profile.weights.routing),
    returnPath: makeDim('returnPath', profile.weights.returnPath),
    solderability: makeDim('solderability', profile.weights.solderability),
    placement: makeDim('placement', profile.weights.placement),
    viaDiscipline: makeDim('viaDiscipline', profile.weights.viaDiscipline),
    silkscreen: makeDim('silkscreen', profile.weights.silkscreen),
  };

  // =========================================================================
  // 1. ROUTING AESTHETICS & "5-SECOND TEST"
  // =========================================================================
  {
    const d = dims.routing;
    const copperLines = model.copperLines.filter((ln) => Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1) > EPS);
    if (copperLines.length === 0) {
      d.skip('routing-geometry', 'No copper tracks present on PCB yet.');
    } else {
      // Build endpoint adjacency map per layer
      const epMap = new Map();
      const keyOf = (lid, x, y) => `${lid}:${Math.round(x * 2)},${Math.round(y * 2)}`;
      for (const ln of copperLines) {
        for (const [x, y, ox, oy] of [[ln.x1, ln.y1, ln.x2, ln.y2], [ln.x2, ln.y2, ln.x1, ln.y1]]) {
          const k = keyOf(ln.layerId, x, y);
          if (!epMap.has(k)) epMap.set(k, { layerId: ln.layerId, x, y, segs: [] });
          epMap.get(k).segs.push({ ln, dx: ox - x, dy: oy - y, len: Math.hypot(ox - x, oy - y), ang: normAngle360((Math.atan2(oy - y, ox - x) * 180) / Math.PI) });
        }
      }

      // 1a. Pad entry/exit check on rectangular SMD pads (straight along pad axis)
      const diagEntries = [];
      const wideEntries = [];
      const smdRectPads = model.pads.filter(
        (p) => !p.isThroughHole && !p.isNpMountHole && (p.shapeType === 'RECT' || p.shapeType === 'ROUNDRECT') && Math.min(p.width, p.height) >= 12,
      );
      for (const pd of smdRectPads) {
        const minSide = Math.min(pd.width, pd.height);
        for (const ln of copperLines) {
          if (!layersOverlap(ln.layerId, pd.layerId)) continue;
          const d1 = sdfPointToPad(ln.x1, ln.y1, pd);
          const d2 = sdfPointToPad(ln.x2, ln.y2, pd);
          const len = Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1);
          if (len < 6) continue;
          let ox;
          let oy;
          let ix;
          let iy;
          if (d1 <= 1.0 && d2 > 3.0) {
            ix = ln.x1; iy = ln.y1; ox = ln.x2; oy = ln.y2;
          } else if (d2 <= 1.0 && d1 > 3.0) {
            ix = ln.x2; iy = ln.y2; ox = ln.x1; oy = ln.y1;
          } else {
            continue;
          }
          if (ln.width > minSide + 2.0) {
            wideEntries.push({ pad: pd.ref, width: round2(ln.width), padMin: round2(minSide), loc: { x: round2(pd.x), y: round2(pd.y) } });
          }
          const exitAng = normAngle360((Math.atan2(oy - iy, ox - ix) * 180) / Math.PI);
          const relAng = normAngle360(exitAng - (pd.angle || 0));
          if (!isNearMultiple(relAng, 90, 6)) {
            diagEntries.push({ pad: pd.ref, net: ln.net, ang: round2(relAng), loc: { x: round2(pd.x), y: round2(pd.y) } });
          }
        }
      }
      if (diagEntries.length > 0) {
        const pen = Math.min(20, diagEntries.length * 4);
        d.deduct('craft.routing.diagonal-pad-entry', pen, `${diagEntries.length} trace(s) exit rectangular SMD pads diagonally/off-axis (e.g. ${diagEntries[0].pad} at ${diagEntries[0].ang}°).`, {
          loc: diagEntries[0].loc,
          fix: 'Exit SMD pads straight along the pad centerline for >= 6–10 mil before making a 45° bend.',
          items: diagEntries.map((e) => `${e.pad} (${e.ang}°)`),
        });
      } else if (smdRectPads.length > 0) {
        d.praise('All rectangular SMD pad exits are cleanly orthogonal along pad axes.');
      }
      if (wideEntries.length > 0) {
        d.deduct('craft.routing.trace-wider-than-pad', Math.min(16, 4 + wideEntries.length * 4), `${wideEntries.length} trace(s) enter an SMD pad wider than the pad width (e.g. ${wideEntries[0].pad}: ${wideEntries[0].width} > ${wideEntries[0].padMin} mil).`, {
          loc: wideEntries[0].loc,
          fix: 'Run `easyeda pcb neckdown-plan` to narrow the final 6–10 mil entry segment to <= pad width.',
          items: wideEntries.map((e) => `${e.pad} (${e.width}/${e.padMin} mil)`),
        });
      }

      // 1b. Bend angles: sharp 90°, acute < 88°, arbitrary non-45° angles
      let sharp90 = 0;
      let acute = 0;
      let oddAngle = 0;
      let first90Loc = null;
      let firstOddLoc = null;
      let firstAcuteLoc = null;
      for (const ep of epMap.values()) {
        if (ep.segs.length !== 2) continue;
        const [a, b] = ep.segs;
        if (a.ln.net !== b.ln.net) continue;
        const onPad = model.pads.some((p) => !p.isNpMountHole && layersOverlap(p.layerId, ep.layerId) && sdfPointToPad(ep.x, ep.y, p) <= 1.5);
        const onVia = model.vias.some((v) => Math.hypot(v.x - ep.x, v.y - ep.y) <= v.viaDiameter / 2 + 1);
        if (onPad || onVia) continue;
        const cos = Math.max(-1, Math.min(1, (a.dx * b.dx + a.dy * b.dy) / (a.len * b.len)));
        const deg = (Math.acos(cos) * 180) / Math.PI;
        if (deg < 88) {
          acute += 1;
          if (!firstAcuteLoc) firstAcuteLoc = { x: round2(ep.x), y: round2(ep.y) };
        } else if (deg >= 88 && deg <= 92) {
          sharp90 += 1;
          if (!first90Loc) first90Loc = { x: round2(ep.x), y: round2(ep.y) };
        } else if (Math.abs(deg - 135) > 5 && Math.abs(deg - 180) > 5) {
          // Ignore tiny arc-tessellation steps (< 15 mil both)
          if (Math.min(a.len, b.len) >= 15 || deg < 155) {
            oddAngle += 1;
            if (!firstOddLoc) firstOddLoc = { x: round2(ep.x), y: round2(ep.y) };
          }
        }
      }
      if (acute > 0) {
        d.deduct('craft.routing.acute-bend', Math.min(25, acute * 8), `${acute} acute (< 88°) trace bend(s) outside pads/vias (acid-trap & visual defect).`, {
          loc: firstAcuteLoc,
          fix: 'Replace acute bends with two 135° (45° miter) corners.',
        });
      }
      if (sharp90 > 0) {
        const mult = profileName === 'exam' ? 6 : 3;
        d.deduct('craft.routing.sharp-90-bend', Math.min(18, sharp90 * mult), `${sharp90} sharp 90° trace corner(s) detected (prefer 45°/135° miters or arcs).`, {
          loc: first90Loc,
          fix: 'Miter 90° corners into 45° chamfers or run `easyeda pcb beautify`.',
        });
      }
      if (oddAngle > 0) {
        d.deduct('craft.routing.non-45-angle', Math.min(12, oddAngle * 3), `${oddAngle} arbitrary non-45°/90° trace bend(s) (autorouter/freehand artifact).`, {
          loc: firstOddLoc,
          fix: 'Snap trace segments to octilinear 0°/45°/90° directions.',
        });
      }
      if (acute === 0 && sharp90 === 0 && oddAngle === 0) {
        d.praise('Zero sharp 90°, acute, or arbitrary non-45° corners — crisp octilinear routing.');
      }

      // 1c. Anti-staircase / joggy tiny segments
      const shortSegs = copperLines.filter((ln) => Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1) < 12);
      let jogCount = 0;
      let jogLoc = null;
      for (const s of shortSegs) {
        const k1 = epMap.get(keyOf(s.layerId, s.x1, s.y1));
        const k2 = epMap.get(keyOf(s.layerId, s.x2, s.y2));
        if (k1?.segs.length === 2 && k2?.segs.length === 2) {
          const onPad = model.pads.some((p) => layersOverlap(p.layerId, s.layerId) && (sdfPointToPad(s.x1, s.y1, p) <= 2 || sdfPointToPad(s.x2, s.y2, p) <= 2));
          if (!onPad) {
            const other1 = k1.segs.find((x) => x.ln.id !== s.id);
            const other2 = k2.segs.find((x) => x.ln.id !== s.id);
            if (other1 && other2 && Math.min(other1.len, other2.len) < 20) {
              jogCount += 1;
              if (!jogLoc) jogLoc = { x: round2(s.x1), y: round2(s.y1) };
            }
          }
        }
      }
      if (jogCount >= 3) {
        d.deduct('craft.routing.staircase-jogs', Math.min(14, Math.floor(jogCount / 2) * 3), `${jogCount} tiny consecutive staircase/jog segments (< 12 mil) give an autorouter look.`, {
          loc: jogLoc,
          fix: 'Merge redundant short jogs into clean straight + single 45° transitions.',
        });
      }

      // 1d. Excessive vias per net & clock/RF vias
      const heavyViaNets = [];
      const clkRfViaNets = [];
      for (const nc of conn) {
        if (isGroundNet(nc.net) || isPowerNet(nc.net)) continue;
        if (isClockOrRfNet(nc.net) && nc.viaCount > 0) clkRfViaNets.push(`${nc.net}(${nc.viaCount})`);
        else if (nc.padCount <= 4 && nc.viaCount > 2) heavyViaNets.push(`${nc.net}(${nc.viaCount})`);
      }
      if (clkRfViaNets.length > 0) {
        d.deduct('craft.routing.clock-rf-via', Math.min(15, clkRfViaNets.length * 6), `Clock/RF net(s) contain layer-transition via(s): ${clkRfViaNets.join(', ')}.`, {
          fix: 'Keep crystal (XTAL/OSC) and RF feed traces short on a single layer with 0 vias.',
        });
      }
      if (heavyViaNets.length > 0) {
        d.deduct('craft.routing.excess-vias-per-net', Math.min(10, heavyViaNets.length * 3), `Ordinary signal net(s) exceed 2 vias: ${heavyViaNets.join(', ')}.`, {
          fix: 'Re-plan layer assignment to keep ordinary point-to-point signals to <= 2 vias.',
        });
      }

      // 1e. Detour ratio on 2-pin non-diff connected signal nets
      const padByRef = new Map(model.pads.map((p) => [p.ref, p]));
      const detourNets = [];
      for (const nc of conn) {
        if (!nc.connected || nc.padCount !== 2 || isGroundNet(nc.net)) continue;
        if (auditRes.metrics.diffPairs.some((dp) => dp.pos === nc.net || dp.neg === nc.net)) continue;
        const pa = padByRef.get(nc.components[0][0]);
        const pb = padByRef.get(nc.components[0][1]);
        if (!pa || !pb) continue;
        const manh = Math.abs(pa.x - pb.x) + Math.abs(pa.y - pb.y);
        if (manh < 150) continue;
        const ratio = nc.lengthMil / manh;
        if (ratio > profile.maxDetourRatio) {
          detourNets.push(`${nc.net}(${round2(ratio)}x)`);
        }
      }
      if (detourNets.length > 0) {
        d.deduct('craft.routing.detour-ratio', Math.min(10, detourNets.length * 3), `Net(s) have high detour ratio vs Manhattan distance (> ${profile.maxDetourRatio}x): ${detourNets.join(', ')}.`, {
          fix: 'Rotate/reposition components or choose a direct channel to shorten detours.',
        });
      }

      // 1f. Direct adjacent same-net pad bridge (solder-bridge look)
      const directBridges = [];
      for (const comp of model.components) {
        if (comp.pads.length < 3) continue;
        for (let i = 0; i < comp.pads.length; i += 1) {
          for (let j = i + 1; j < comp.pads.length; j += 1) {
            const a = comp.pads[i];
            const b = comp.pads[j];
            if (!a.net || a.net !== b.net || a.isNpMountHole || b.isNpMountHole) continue;
            const cDist = Math.hypot(a.x - b.x, a.y - b.y);
            const gap = cDist - (Math.min(a.width, a.height) + Math.min(b.width, b.height)) / 2;
            if (gap > 25 || gap < 0) continue;
            const bridged = copperLines.some(
              (ln) =>
                ln.net === a.net &&
                layersOverlap(ln.layerId, a.layerId) &&
                Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1) <= cDist + 8 &&
                ((sdfPointToPad(ln.x1, ln.y1, a) <= 1 && sdfPointToPad(ln.x2, ln.y2, b) <= 1) ||
                  (sdfPointToPad(ln.x1, ln.y1, b) <= 1 && sdfPointToPad(ln.x2, ln.y2, a) <= 1)),
            );
            if (bridged) directBridges.push(`${a.ref}<->${b.ref}`);
          }
        }
      }
      if (directBridges.length > 0) {
        d.deduct('craft.routing.adjacent-pad-bridge', Math.min(10, directBridges.length * 4), `Adjacent same-net pad(s) directly bridged across the pad row: ${directBridges.join(', ')}.`, {
          fix: 'Fan each pad out slightly before joining so AOI / manual inspection does not confuse it with a solder bridge.',
          severity: 'info',
        });
      }
    }
  }

  // =========================================================================
  // 2. STACKUP, RETURN PATH & SI/EMC
  // =========================================================================
  {
    const d = dims.returnPath;
    const is2L = model.copperLayers <= 2;
    const gndVias = model.vias.filter((v) => isGroundNet(v.net));

    // 2a. 2L bottom-layer GND plane slicing (long continuous bottom signal traces)
    if (is2L) {
      const longBot = [];
      for (const ln of model.copperLines) {
        if (ln.layerId !== 2 || isGroundNet(ln.net)) continue;
        const len = Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1);
        if (len > profile.maxBottomRun2LMil) {
          longBot.push({ net: ln.net || ln.id, mm: milToMm(len), loc: { x: round2((ln.x1 + ln.x2) / 2), y: round2((ln.y1 + ln.y2) / 2) } });
        }
      }
      if (longBot.length > 0) {
        d.deduct('craft.return.2l-bottom-slot', Math.min(30, 6 + longBot.length * 6), `${longBot.length} long Bottom-layer trace(s) (> ${milToMm(profile.maxBottomRun2LMil)} mm) slice the 2L GND reference plane (longest: ${longBot[0].net} ${longBot[0].mm} mm).`, {
          loc: longBot[0].loc,
          fix: 'Keep long runs on Top; restrict Bottom layer to short perpendicular jumpers and add GND stitching vias beside crossings.',
        });
      } else {
        d.praise('2-layer Bottom GND plane is kept intact without long slicing signal runs.');
      }
    } else {
      const hasGndPlane = model.layerFills.some((lf) => isGroundNet(lf.net)) || model.pours.some((p) => isGroundNet(p.net) && p.layerId >= 15);
      if (!hasGndPlane) {
        d.deduct('craft.return.4l-no-gnd-plane', 25, `${model.copperLayers}-layer board has no dedicated inner GND plane or pour.`, {
          fix: 'Use SIG-GND-GND-SIG (best EMI) or SIG-GND-PWR-SIG with a solid unbroken GND inner plane.',
        });
      } else {
        d.praise(`${model.copperLayers}-layer board includes an inner GND reference plane.`);
      }
      // Check if 4L+ has dual-GND vs GND+PWR stackup
      const planeTypes = model.enabledCopperLayers.filter((l) => l.id >= 15).map((l) => `${l.name}:${l.type}`);
      if (planeTypes.length >= 2) {
        d.praise(`Inner stackup: ${planeTypes.join(', ')}.`);
      }
    }

    // 2b. High-speed signal layer-transition companion GND return via (within 80 mil / 2 mm)
    const diffNetSet = new Set((auditRes.metrics.diffPairs || []).flatMap((dp) => [dp.pos, dp.neg]).filter(Boolean));
    const missingReturnVia = [];
    for (const v of model.vias) {
      if (!v.net || isGroundNet(v.net) || isPowerNet(v.net)) continue;
      if (!isHighSpeedNet(v.net) && !diffNetSet.has(v.net)) continue;
      const hasCompanion = gndVias.some((gv) => Math.hypot(gv.x - v.x, gv.y - v.y) <= 85);
      if (!hasCompanion) missingReturnVia.push({ net: v.net, loc: { x: round2(v.x), y: round2(v.y) } });
    }
    if (missingReturnVia.length > 0) {
      d.deduct('craft.return.missing-companion-gnd-via', Math.min(25, 5 + missingReturnVia.length * 5), `${missingReturnVia.length} high-speed/clock/diff via(s) lack a companion GND return via within 2 mm (e.g. ${missingReturnVia[0].net}).`, {
        loc: missingReturnVia[0].loc,
        fix: 'Place a GND stitching via <= 2 mm beside every high-speed or differential-pair layer-transition via (symmetric pair for diff pairs).',
      });
    }

    // 2c. GND stitching via presence when pours exist
    if (model.pours.length > 0 && gndVias.length === 0) {
      d.deduct('craft.return.no-gnd-stitch', 20, 'Copper pours exist with 0 GND stitching vias connecting top/bottom planes.', {
        fix: 'Add GND stitching vias near GND pads, board perimeter, and switching/RF zones (`easyeda pcb via-stitch`).',
      });
    } else if (model.outline?.widthMm && model.outline?.heightMm && gndVias.length > 0) {
      const areaCm2 = (model.outline.widthMm * model.outline.heightMm) / 100;
      const density = round2(gndVias.length / Math.max(areaCm2, 1));
      if (areaCm2 >= 4 && density >= 0.8) {
        d.praise(`Solid GND via stitching density: ${gndVias.length} GND vias (${density} / cm²).`);
      }
    }

    // 2d. Propagate decoupling / crystal / diff-pair skew warnings into returnPath
    for (const w of auditFindings.warning) {
      if (w.rule === 'pcb.emc.decoupling-distance') {
        d.deduct('craft.return.decoupling-distance', 10, w.message, {
          loc: w.loc,
          fix: is2L ? 'Move decoupling cap <= 150 mil (3.8 mm) on same layer as IC VDD pin.' : 'Keep decoupling cap close with vias right beside its pads (minimize mounting loop inductance).',
        });
      } else if (w.rule === 'pcb.emc.crystal-distance') {
        d.deduct('craft.return.crystal-distance', 12, w.message, {
          loc: w.loc,
          fix: 'Place crystal <= 5 mm from MCU OSC pins (or follow datasheet gap if ESP32) with guard ring & unbroken GND underneath.',
        });
      } else if (w.rule === 'pcb.emc.diffpair-skew') {
        d.deduct('craft.return.diffpair-skew', 12, w.message, {
          fix: 'Tune differential pair skew at the mismatch source using 3W–4W horizontal/vertical meanders.',
        });
      } else if (w.rule === 'pcb.emc.rf-keepout') {
        d.deduct('craft.return.rf-keepout', 18, w.message, {
          fix: 'Add full-layer COPPER + VIA keepout beneath the antenna zone.',
        });
      }
    }
  }

  // =========================================================================
  // 3. SOLDERABILITY & REWORK (DFA)
  // =========================================================================
  {
    const d = dims.solderability;
    const smdComps = model.components.filter((c) => !isMountingHole(c) && c.pads.some((p) => !p.isThroughHole && !p.isNpMountHole));
    const botSmd = smdComps.filter((c) => c.layerId === 2);
    if (botSmd.length > 0 && profile.penalizeDoubleSide > 0) {
      d.deduct('craft.solder.double-side-smt', Math.min(25, botSmd.length * profile.penalizeDoubleSide), `${botSmd.length} SMD component(s) placed on Bottom layer (${botSmd.map((c) => c.designator).join(', ')}).`, {
        loc: { x: round2(botSmd[0].x), y: round2(botSmd[0].y) },
        fix: 'Move stray bottom-side SMT parts to Top layer for single-side reflow / hot-plate soldering and lower PCBA cost.',
      });
    } else if (smdComps.length > 0) {
      d.praise('Single-side SMT assembly (all SMD parts on Top layer).');
    }

    // 3b. Hand-solder 0402/0201 passive check
    if (profile.penalize0402) {
      const tiny = model.components.filter((c) => c.addIntoBom !== false && isTiny0402OrSmaller(c));
      if (tiny.length > 0) {
        d.deduct('craft.solder.tiny-package', Math.min(18, tiny.length * 4), `${tiny.length} populated passive(s) are 0402 or smaller in hand-solder profile (${tiny.map((c) => c.designator).join(', ')}).`, {
          loc: { x: round2(tiny[0].x), y: round2(tiny[0].y) },
          fix: 'Prefer 0603 or 0805 packages for comfortable manual iron soldering and rework (unless RF/space requires 0402).',
          severity: 'info',
        });
      }
    }

    // 3c. Thermal relief & via tenting (from .epcb2 RULE records)
    if (model.rules?.thermalReliefSmd) {
      if (model.rules.thermalReliefSmd === 'DIRECT' && profile.requireThermalRelief !== 'info') {
        const pen = profile.requireThermalRelief === 'strict' ? 16 : 8;
        d.deduct('craft.solder.direct-pour-connect', pen, 'Default copper pour rule uses DIRECT pad connection instead of thermal relief (DIVERGENCE / 十字花).', {
          fix: 'Enable thermal relief spokes for standard SMD/TH pads to prevent cold joints and tombstoning; override to DIRECT only for high-current power pads.',
        });
      } else if (model.rules.thermalReliefSmd === 'DIVERGENCE') {
        d.praise('Copper pour rule enables thermal relief (十字花) on SMD pads.');
      }
    } else {
      d.skip('thermal-relief-rule', 'COPPER thermal relief rule not present in input (use .epcb2 for rule check).');
    }

    if (model.rules?.viaTented === false && model.vias.length > 0) {
      d.deduct('craft.solder.untented-vias', 6, 'Default via solder-mask expansion is untented (open vias increase solder-bridge & oxidation risk).', {
        fix: 'Set default via tenting (过孔盖油) unless vias are explicitly used as test points.',
        severity: 'info',
      });
    } else if (model.rules?.viaTented === true) {
      d.praise('Vias are configured as tented (过孔盖油).');
    } else if (model.vias.length > 0) {
      d.skip('via-tenting-rule', 'SOLDER mask expansion rule not present in input.');
    }

    // 3d. Tombstoning: asymmetric trace widths on 2-pin small SMD passives
    const tombRisks = [];
    for (const c of model.components) {
      if (!isSmallPassive(c) || c.addIntoBom === false) continue;
      const [p0, p1] = c.pads;
      const maxW = (pd) => {
        let best = 0;
        for (const ln of model.copperLines) {
          if (!layersOverlap(ln.layerId, pd.layerId)) continue;
          if (sdfPointToPad(ln.x1, ln.y1, pd) <= 1.5 || sdfPointToPad(ln.x2, ln.y2, pd) <= 1.5) {
            if (ln.width > best) best = ln.width;
          }
        }
        return best;
      };
      const w0 = maxW(p0);
      const w1 = maxW(p1);
      if (w0 > 0 && w1 > 0 && Math.max(w0, w1) / Math.min(w0, w1) > 1.9) {
        tombRisks.push({ ref: c.designator, reason: `${round2(w0)} vs ${round2(w1)} mil`, loc: { x: round2(c.x), y: round2(c.y) } });
      }
    }
    if (tombRisks.length > 0) {
      d.deduct('craft.solder.tombstone-width-asymmetry', Math.min(14, tombRisks.length * 4), `${tombRisks.length} small passive(s) have asymmetric entry trace widths (tombstoning/skew risk): ${tombRisks.map((t) => `${t.ref}(${t.reason})`).join(', ')}.`, {
        loc: tombRisks[0].loc,
        fix: 'Match trace entry widths on both pads of 0402/0603 R/C for >= 8–10 mil before widening.',
      });
    }

    // 3e. Tall-to-tiny clearance (iron tip / nozzle shadow)
    const tall = model.components.filter((c) => !isMountingHole(c) && isTallComponent(c));
    const small = model.components.filter((c) => !isMountingHole(c) && isSmallPassive(c));
    const tightShadow = [];
    for (const sc of small) {
      if (!sc.bbox) continue;
      for (const tc of tall) {
        if (tc.id === sc.id || tc.layerId !== sc.layerId || !tc.bbox) continue;
        // Skip intentionally tucked RF shunt cap between split pads of an RF/ANT coax connector
        if (/^(ANT|RF)\d*/i.test(tc.designator)) continue;
        // Measure closest actual pad-to-pad gap (avoid false positive from hollow 2x12 header bbox interior)
        let minPadGap = Infinity;
        for (const sp of sc.pads) {
          const sb = padBBox(sp);
          for (const tp of tc.pads) {
            const tb = padBBox(tp);
            if (!sb || !tb || !layersOverlap(sp.layerId, tp.layerId)) continue;
            const g = boxGap(sb, tb);
            if (g < minPadGap) minPadGap = g;
          }
        }
        if (minPadGap < profile.minTallToTinyMil) {
          tightShadow.push({ small: sc.designator, tall: tc.designator, gapMm: milToMm(minPadGap), loc: { x: round2(sc.x), y: round2(sc.y) } });
          break;
        }
      }
    }
    if (tightShadow.length > 0) {
      d.deduct('craft.solder.tall-to-tiny-clearance', Math.min(18, tightShadow.length * 5), `${tightShadow.length} small passive(s) sit closer than ${milToMm(profile.minTallToTinyMil)} mm to tall part pads (iron-tip/shadow risk): ${tightShadow.map((x) => `${x.small}<->${x.tall}(${x.gapMm}mm)`).join(', ')}.`, {
        loc: tightShadow[0].loc,
        fix: `Keep small SMD passives >= ${milToMm(profile.minTallToTinyMil)} mm from tall connectors/electrolytics/ICs for soldering & rework access.`,
      });
    }

    // 3f. Trace threading between the two pads of a tiny SMD passive
    const threaded = [];
    for (const sc of small) {
      const [p0, p1] = sc.pads;
      const span = Math.hypot(p0.x - p1.x, p0.y - p1.y);
      if (span > 70) continue;
      for (const ln of model.copperLines) {
        if (ln.layerId !== sc.layerId) continue;
        if (ln.net && (ln.net === p0.net || ln.net === p1.net)) continue;
        if (segmentsIntersect(ln.x1, ln.y1, ln.x2, ln.y2, p0.x, p0.y, p1.x, p1.y)) {
          threaded.push({ ref: sc.designator, net: ln.net || ln.id, loc: { x: round2(sc.x), y: round2(sc.y) } });
          break;
        }
      }
    }
    if (threaded.length > 0) {
      d.deduct('craft.solder.trace-under-passive', Math.min(12, threaded.length * 4), `${threaded.length} unrelated trace(s) route straight between the two pads of a small passive: ${threaded.map((x) => `${x.net} under ${x.ref}`).join(', ')}.`, {
        loc: threaded[0].loc,
        fix: 'Route around tiny 0402/0603 passives instead of threading between pads (easier rework, lower solder-bridge risk).',
        severity: 'info',
      });
    }

    // 3g. Via-in-pad penalty
    const vip = auditFindings.warning.find((w) => w.rule === 'pcb.dfm.via-in-pad');
    if (vip) {
      d.deduct('craft.solder.via-in-pad', model.copperLayers <= 2 ? 18 : 6, vip.message, {
        loc: vip.loc,
        fix: model.copperLayers <= 2 ? 'Pull via outside SMD pad with a short dog-bone trace.' : 'Confirm POFV (epoxy filled & capped) when ordering.',
      });
    }

    // 3h. Crowded same-net pads on distinct BOM components
    const crowdWarnings = auditFindings.warning.filter((w) => w.rule === 'pcb.place.pad-crowding');
    if (crowdWarnings.length > 0) {
      d.deduct('craft.solder.pad-crowding', Math.min(20, crowdWarnings.length * 8), `${crowdWarnings.length} same-net pad pair(s) on distinct BOM components sit closer than 6 mil (0.15 mm): ${crowdWarnings[0].message}`, {
        loc: crowdWarnings[0].loc,
        fix: 'Separate distinct BOM component pads by >= 6 mil (0.15 mm) to preserve solder-mask bridge and prevent tombstoning/bridging.',
      });
    }
  }

  // =========================================================================
  // 4. PLACEMENT ORDER, SYMMETRY & MECHANICS
  // =========================================================================
  {
    const d = dims.placement;
    const realComps = model.components.filter((c) => !isMountingHole(c));

    // 4a. Arbitrary non-90° component rotations
    const oddRot = realComps.filter((c) => !isNearMultiple(c.angle, 90, 1.5));
    if (oddRot.length > 0) {
      d.deduct('craft.place.odd-rotation', Math.min(16, oddRot.length * 5), `${oddRot.length} component(s) have non-90° arbitrary rotation (${oddRot.map((c) => `${c.designator}@${round2(c.angle)}°`).join(', ')}).`, {
        loc: { x: round2(oddRot[0].x), y: round2(oddRot[0].y) },
        fix: 'Keep component rotations to {0°, 90°, 180°, 270°} for assembly yield and clean alignment.',
      });
    }

    // 4b. Same-prefix passive orientation consistency (prefer 0°/90° instead of scattered 0/90/180/270)
    for (const prefix of ['R', 'C']) {
      const grp = realComps.filter((c) => new RegExp(`^${prefix}\\d+`, 'i').test(c.designator) && isPassive(c));
      if (grp.length < 4) continue;
      const buckets = new Set(grp.map((c) => Math.round(normAngle360(c.angle) / 90) * 90));
      if (buckets.size >= 4) {
        d.deduct('craft.place.passive-orientation-scatter', 6, `${prefix}* passives (${grp.length} parts) use all 4 rotations (0/90/180/270°); stick to 0°/90° for tidy layout.`, {
          fix: `Normalize non-polarized ${prefix}* passives to 0° (horizontal) or 90° (vertical).`,
          severity: 'info',
        });
      }
    }

    // 4c. Mounting hole screw-head / washer keepout
    const mholes = model.components.filter(isMountingHole);
    const screwHits = [];
    for (const mh of mholes) {
      const rHead = inferScrewHeadRadiusMil(mh);
      for (const pd of model.pads) {
        if (pd.compId === mh.id || pd.isNpMountHole) continue;
        const dist = Math.hypot(pd.x - mh.x, pd.y - mh.y) - Math.min(pd.width, pd.height) / 2;
        if (dist < rHead - 2) {
          screwHits.push({ mh: mh.designator, ref: pd.ref, gapMm: milToMm(Math.max(0, dist)), needMm: milToMm(rHead), loc: { x: round2(pd.x), y: round2(pd.y) } });
        }
      }
    }
    if (screwHits.length > 0) {
      const h = screwHits[0];
      d.deduct('craft.place.screw-head-keepout', Math.min(30, 6 + screwHits.length * 8), `${screwHits.length} pad(s) intrude into mounting-hole screw-head keepout (e.g. ${h.ref} is ${h.gapMm} mm from ${h.mh} center; need >= ${h.needMm} mm).`, {
        loc: h.loc,
        fix: 'Move components and MLCCs outside the screw-head/washer radius (M2: 2.3 mm, M2.5: 2.75 mm, M3: 3.1 mm) to avoid shorts and flex cracks.',
      });
    } else if (mholes.length > 0) {
      d.praise(`All ${mholes.length} mounting hole(s) have clear screw-head/washer keepout zones.`);
    }

    // 4d. MLCC flex-crack orientation near straight board edges
    if (model.outline?.outer && model.outline.outer.length >= 4) {
      const outer = model.outline.outer;
      const flexRisks = [];
      for (const c of realComps) {
        if (!/^C\d+/i.test(c.designator) || !isPassive(c) || c.addIntoBom === false) continue;
        if (c.pads.some((p) => p.isThroughHole)) continue;
        const [p0, p1] = c.pads;
        const ax = p1.x - p0.x;
        const ay = p1.y - p0.y;
        const alen = Math.hypot(ax, ay);
        if (alen < 15) continue;
        // Find nearest edge segment
        let bestD = Infinity;
        let bestSeg = null;
        for (let i = 0; i < outer.length; i += 1) {
          const a = outer[i];
          const b = outer[(i + 1) % outer.length];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 40) continue; // skip tiny corner fillet segments
          const dist = distPointToSegment(c.x, c.y, a[0], a[1], b[0], b[1]);
          if (dist < bestD) {
            bestD = dist;
            bestSeg = [a, b];
          }
        }
        if (bestSeg && bestD < 95) {
          const ex = bestSeg[1][0] - bestSeg[0][0];
          const ey = bestSeg[1][1] - bestSeg[0][1];
          const elen = Math.hypot(ex, ey);
          const cos = Math.abs((ax * ex + ay * ey) / (alen * elen));
          // cos ~ 0 means cap long axis is perpendicular to edge (high flex-crack risk!)
          if (cos < 0.26) {
            flexRisks.push({ ref: c.designator, distMm: milToMm(bestD), loc: { x: round2(c.x), y: round2(c.y) } });
          }
        }
      }
      if (flexRisks.length > 0) {
        d.deduct('craft.place.mlcc-edge-perpendicular', Math.min(12, flexRisks.length * 4), `${flexRisks.length} MLCC(s) sit within 2.4 mm of board edge with long axis perpendicular to edge (flex-crack risk): ${flexRisks.map((x) => `${x.ref}(${x.distMm}mm)`).join(', ')}.`, {
          loc: flexRisks[0].loc,
          fix: 'Rotate MLCCs near board edges/V-cut so their long axis runs PARALLEL to the edge, or move >= 2.5 mm inward.',
          severity: 'info',
        });
      }

      // 4e. Sharp 90° board corners check (prefer 2–3 mm rounded corners)
      let sharpCorners = 0;
      const n = outer.length;
      const pts = Math.hypot(outer[0][0] - outer[n - 1][0], outer[0][1] - outer[n - 1][1]) < 1 ? outer.slice(0, -1) : outer;
      if (pts.length >= 4 && pts.length <= 8) {
        for (let i = 0; i < pts.length; i += 1) {
          const prev = pts[(i - 1 + pts.length) % pts.length];
          const cur = pts[i];
          const next = pts[(i + 1) % pts.length];
          const l1 = Math.hypot(prev[0] - cur[0], prev[1] - cur[1]);
          const l2 = Math.hypot(next[0] - cur[0], next[1] - cur[1]);
          if (l1 < 80 || l2 < 80) continue;
          const cos = Math.max(-1, Math.min(1, ((prev[0] - cur[0]) * (next[0] - cur[0]) + (prev[1] - cur[1]) * (next[1] - cur[1])) / (l1 * l2)));
          const deg = (Math.acos(cos) * 180) / Math.PI;
          if (deg >= 85 && deg <= 95) sharpCorners += 1;
        }
      }
      if (sharpCorners >= 4) {
        d.deduct('craft.place.sharp-board-corners', 5, `Board outline has ${sharpCorners} sharp 90° corners (no corner fillets/chamfers).`, {
          fix: 'Add 2–3 mm rounded corners (`easyeda pcb outline-round`) before final routing/pours for ergonomic handling (unless enclosure requires square corners).',
          severity: 'info',
        });
      } else {
        d.praise('Board outline uses rounded/chamfered corners.');
      }
    }
  }

  // =========================================================================
  // 5. VIA DISCIPLINE
  // =========================================================================
  {
    const d = dims.viaDiscipline;
    if (model.vias.length === 0) {
      d.skip('via-discipline', 'No vias placed on PCB.');
    } else {
      const specs = new Set(model.vias.map((v) => `${round2(v.holeDiameter)}/${round2(v.viaDiameter)}`));
      if (specs.size > 3) {
        d.deduct('craft.via.too-many-specs', Math.min(15, (specs.size - 3) * 5), `${specs.size} distinct via (drill/OD) sizes used: ${[...specs].join(', ')} (recommended <= 3).`, {
          fix: 'Standardize vias to <= 3 sizes (e.g. 12/20 or 12/24 mil signal/stitch, 16/28 mil power).',
        });
      } else {
        d.praise(`Uniform via spec discipline: ${specs.size} distinct (drill/OD) size(s) across ${model.vias.length} vias.`);
      }

      // Check overly crowded via pairs (< 32 mil center-to-center across non-EPAD vias)
      let crowded = 0;
      let crowdLoc = null;
      for (let i = 0; i < model.vias.length; i += 1) {
        for (let j = i + 1; j < model.vias.length; j += 1) {
          const a = model.vias[i];
          const b = model.vias[j];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist < Math.max(a.viaDiameter, b.viaDiameter) + 5 && dist > 1) {
            crowded += 1;
            if (!crowdLoc) crowdLoc = { x: round2(a.x), y: round2(a.y) };
          }
        }
      }
      if (crowded > 4) {
        d.deduct('craft.via.swiss-cheese-cluster', Math.min(14, Math.floor(crowded / 3) * 3), `${crowded} via pair(s) sit tighter than viaOD + 5 mil (perforates return planes).`, {
          loc: crowdLoc,
          fix: 'Space vias >= 1 mm (40 mil) center-to-center where practical so reference planes remain connected between barrels.',
          severity: 'info',
        });
      }

      // Propagate via-hole / via-annular / overlapping-via warnings
      for (const w of auditFindings.warning) {
        if (w.rule === 'pcb.dfm.via-hole') d.deduct('craft.via.small-drill', 10, w.message, { fix: 'Verify drill size against JLCPCB standard free tier.' });
        if (w.rule === 'pcb.dfm.via-annular') d.deduct('craft.via.tight-annular', 12, w.message, { fix: 'Increase via outer diameter so annular ring >= 3–4 mil.' });
        if (w.rule === 'pcb.dfm.overlapping-via') d.deduct('craft.via.stacked', 12, w.message, { loc: w.loc, fix: 'Remove duplicate stacked same-net vias.' });
      }
    }
  }

  // =========================================================================
  // 6. SILKSCREEN TYPOGRAPHY & HUMAN ERGONOMICS
  // =========================================================================
  {
    const d = dims.silkscreen;
    if (model.silkTexts.length === 0) {
      d.skip('silkscreen', model.sourceType === 'board-dump' ? 'Silkscreen text not exported in board.json (run against .epcb2).' : 'No visible silkscreen text found.');
    } else {
      const visible = model.silkTexts.filter((s) => String(s.text || '').trim().length > 0);
      const desTexts = visible.filter((s) => s.source === 'ATTR' && /\.Designator$/i.test(s.owner || ''));
      const freeTexts = visible.filter((s) => s.source === 'STRING');

      // 6a. 2-orientation rule (0° or 90° only; no 180°/270° upside-down!)
      const upsideDown = visible.filter((s) => {
        const a = normAngle360(s.angle);
        return !(isNearMultiple(a, 360, 10) || isNearMultiple(a - 90, 360, 10));
      });
      if (upsideDown.length > 0) {
        d.deduct('craft.silk.upside-down', Math.min(28, 4 + upsideDown.length * 6), `${upsideDown.length} silkscreen text(s) violate the 2-orientation rule (only 0° bottom-read or 90° right-read allowed): ${upsideDown.slice(0, 5).map((s) => `"${s.text}"@${round2(s.angle)}°`).join(', ')}.`, {
          loc: { x: round2(upsideDown[0].x), y: round2(upsideDown[0].y) },
          fix: 'Rotate all silkscreen to 0° or 90° so engineers never have to flip the board upside-down to read it.',
        });
      } else {
        d.praise(`All ${visible.length} silkscreen label(s) follow the 2-orientation rule (0°/90° only).`);
      }

      // 6b. Uniform designator height & minimum legibility
      const desSizes = new Set(desTexts.map((s) => Math.round(s.fontSize / 2) * 2));
      if (desSizes.size > 2) {
        d.deduct('craft.silk.inconsistent-font-size', Math.min(10, (desSizes.size - 2) * 4), `Designators use ${desSizes.size} distinct font sizes (${[...desSizes].sort((a, b) => a - b).join(', ')} mil); keep to <= 2.`, {
          fix: 'Unify component designators to a single height (e.g. 32–40 mil, or 45 mil in exam profile).',
          severity: 'info',
        });
      }
      const tooSmall = desTexts.filter((s) => s.fontSize < profile.minSilkMil);
      if (tooSmall.length > 0) {
        d.deduct('craft.silk.too-small', Math.min(15, tooSmall.length * 2), `${tooSmall.length} designator(s) smaller than ${profile.minSilkMil} mil (${profileName} profile).`, {
          loc: { x: round2(tooSmall[0].x), y: round2(tooSmall[0].y) },
          fix: `Raise designator height to >= ${profile.minSilkMil} mil (stroke >= 5–6 mil).`,
        });
      }

      // 6c. Silkscreen over pad / over via / overlapping other silkscreen
      const boxes = visible.map((s) => ({ s, box: estimateSilkBox(s) }));
      let overPad = 0;
      let overPadLoc = null;
      let overVia = 0;
      let overViaLoc = null;
      let silkOverlap = 0;
      let silkOverlapLoc = null;

      for (let i = 0; i < boxes.length; i += 1) {
        const { s, box } = boxes[i];
        const targetL = s.layerId === 3 ? 1 : 2;
        if (model.pads.some((p) => !p.isNpMountHole && layersOverlap(p.layerId, targetL) && padBBox(p) && boxesOverlap(box, padBBox(p), 3))) {
          overPad += 1;
          if (!overPadLoc) overPadLoc = { x: round2(s.x), y: round2(s.y) };
        }
        if (model.vias.some((v) => v.x >= box.minX + 2 && v.x <= box.maxX - 2 && v.y >= box.minY + 2 && v.y <= box.maxY - 2)) {
          overVia += 1;
          if (!overViaLoc) overViaLoc = { x: round2(s.x), y: round2(s.y) };
        }
        for (let j = i + 1; j < boxes.length; j += 1) {
          if (boxes[j].s.layerId !== s.layerId) continue;
          if (boxesOverlap(box, boxes[j].box, 4)) {
            silkOverlap += 1;
            if (!silkOverlapLoc) silkOverlapLoc = { x: round2(s.x), y: round2(s.y) };
          }
        }
      }
      if (overPad > 0) {
        d.deduct('craft.silk.over-pad', Math.min(20, overPad * 6), `${overPad} silkscreen text(s) overlap exposed pads (clipped during fab or harms solder wetting).`, {
          loc: overPadLoc,
          fix: 'Run `easyeda pcb silk-plan` and move text off all solder-mask openings.',
        });
      }
      if (overVia > 0 && model.rules?.viaTented !== true) {
        d.deduct('craft.silk.over-via', Math.min(10, overVia * 2), `${overVia} silkscreen text(s) sit over untented/unknown vias (ink breaks up).`, {
          loc: overViaLoc,
          fix: 'Shift silkscreen off vias or enable via tenting (过孔盖油).',
          severity: 'info',
        });
      }
      if (silkOverlap > 0) {
        d.deduct('craft.silk.text-overlap', Math.min(14, silkOverlap * 4), `${silkOverlap} pair(s) of same-side silkscreen texts overlap.`, {
          loc: silkOverlapLoc,
          fix: 'Run `easyeda pcb silk-plan` to separate colliding designators and labels.',
        });
      }

      // 6d. Designator trapped strictly inside component's own large footprint body (hidden after soldering)
      const compByDes = new Map(model.components.map((c) => [c.designator, c]));
      const hidden = [];
      for (const s of desTexts) {
        const c = compByDes.get(s.designator);
        if (!c || !c.bbox) continue;
        const bw = c.bbox.maxX - c.bbox.minX;
        const bh = c.bbox.maxY - c.bbox.minY;
        if (bw < 80 || bh < 80) continue;
        if (s.x > c.bbox.minX + 20 && s.x < c.bbox.maxX - 20 && s.y > c.bbox.minY + 20 && s.y < c.bbox.maxY - 20) {
          hidden.push({ ref: s.designator, loc: { x: round2(s.x), y: round2(s.y) } });
        }
      }
      if (hidden.length > 0) {
        d.deduct('craft.silk.hidden-under-body', Math.min(10, hidden.length * 3), `${hidden.length} designator(s) sit inside their own component body and will be hidden after assembly (${hidden.map((h) => h.ref).join(', ')}).`, {
          loc: hidden[0].loc,
          fix: 'Move designator outside the assembled component outline so it remains readable after soldering.',
          severity: 'info',
        });
      }

      // 6e. Board metadata (name/version/date)
      const hasMeta = freeTexts.some((s) => /(v\d+\.\d+|rev[\s._-]?[a-z0-9]|20\d{2}|v\d+\b)/i.test(s.text));
      if (!hasMeta) {
        d.deduct('craft.silk.missing-board-version', 6, 'No board version/revision silkscreen string detected (e.g. "v1.0", "RevA", or date).', {
          fix: 'Add a free silkscreen string with board name, version, and date (`easyeda pcb silk-add`).',
          severity: 'info',
        });
      } else {
        d.praise('Board-level revision/version silkscreen marking is present.');
      }

      // 6f. Connector / header pin-level functional labels
      if (freeTexts.length >= 4) {
        d.praise(`Rich functional/pin silkscreen labels (${freeTexts.length} free silkscreen strings).`);
      }
    }
  }

  // Weighted aggregate
  let weightedSum = 0;
  let weightTotal = 0;
  const dimSummary = {};
  const allDeductions = [];
  const allStrengths = [];
  for (const [k, d] of Object.entries(dims)) {
    weightedSum += d.score * d.weight;
    weightTotal += d.weight;
    dimSummary[k] = {
      score: round2(d.score),
      grade: scoreToGrade(d.score),
      weight: d.weight,
      deductions: d.deductions,
      strengths: d.strengths,
      skipped: d.skipped,
    };
    for (const ded of d.deductions) {
      allDeductions.push({ ...ded, weightedImpact: round2(ded.points * d.weight) });
    }
    allStrengths.push(...d.strengths);
  }
  const overallScore = weightTotal > 0 ? round2(weightedSum / weightTotal) : 0;
  const rawGrade = scoreToGrade(overallScore);
  const blocked = blocking.length > 0;
  const effectiveGrade = blocked ? 'F (BLOCKED)' : rawGrade;

  allDeductions.sort((a, b) => b.weightedImpact - a.weightedImpact || b.points - a.points);

  const verdict = blocked
    ? `Blocked by ${blocking.length} hard PCB audit error(s) — fix connectivity/overlaps/pours first (craft score without blockers: ${overallScore}/100, ${rawGrade}).`
    : overallScore >= 92
      ? `Master-grade (${rawGrade}, ${overallScore}/100): clean routing, sound return path, solder-friendly, and crisp ergonomics.`
      : overallScore >= 82
        ? `Strong engineer-grade (${rawGrade}, ${overallScore}/100): solid board with a few quick polish opportunities below.`
        : overallScore >= 68
          ? `Functional baseline (${rawGrade}, ${overallScore}/100): fix the top deductions to reach production/hand-solder quality.`
          : `Needs significant craftsmanship work (${rawGrade}, ${overallScore}/100): prioritize top weighted fixes before fabrication.`;

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    file: model.file,
    title: model.title,
    profile: profileName,
    profileLabel: profile.label,
    copperLayers: model.copperLayers,
    boardSizeMm: auditRes.metrics.boardSizeMm,
    blocked,
    blockingCount: blocking.length,
    blocking,
    score: overallScore,
    rawGrade,
    effectiveGrade,
    verdict,
    dimensions: dimSummary,
    topFixes: allDeductions.slice(0, 8),
    strengths: allStrengths,
    // Compatible with `pcb-render-svg.mjs --highlight-file`
    findings: {
      blocker: blocking,
      warning: allDeductions.filter((x) => x.loc).map((x) => ({ rule: `pcb.${x.rule}`, message: x.message, loc: x.loc })),
      info: [],
      pass: [],
    },
  };
}

export function formatCraftMarkdown(report) {
  const dimLabels = {
    routing: '走线美学 (5秒法则)',
    returnPath: '叠层 / 回流 / SI',
    solderability: '焊接友好 / DFA',
    placement: '布局秩序 / 机械',
    viaDiscipline: '过孔与工艺规范',
    silkscreen: '丝印与人机工程',
  };
  const sz = report.boardSizeMm ? `${report.boardSizeMm.width}×${report.boardSizeMm.height} mm` : '—';
  const lines = [
    `# PCB 大师工艺评分报告 · ${report.title}`,
    '',
    `- **画像**: \`${report.profile}\` (${report.profileLabel})`,
    `- **规格**: ${report.copperLayers}L · ${sz}`,
    `- **综合评分**: **${report.score} / 100** · **等级: ${report.effectiveGrade}**${report.blocked ? `（硬阻断 ${report.blockingCount} 项，纯工艺分 ${report.rawGrade}）` : ''}`,
    `- **总评**: ${report.verdict}`,
    '',
  ];
  if (report.blocked) {
    lines.push('## 硬阻断项（必须先清零）', '');
    for (const b of report.blocking) lines.push(`- \`[${b.rule}]\` ${b.message}`);
    lines.push('');
  }
  lines.push('## 六维评分明细', '', '| 维度 | 权重 | 得分 | 等级 | 扣分项数 |', '|---|---|---|---|---|');
  for (const [k, v] of Object.entries(report.dimensions)) {
    lines.push(`| ${dimLabels[k] || k} | ${Math.round(v.weight * 100)}% | **${v.score}** | ${v.grade} | ${v.deductions.length} |`);
  }
  lines.push('');
  lines.push('## 优先改进建议（按总分权重排序）', '');
  if (report.topFixes.length === 0) {
    lines.push('_无扣分项！请仍结合原生 `pcb drc` 与「20 秒大师视觉终检卡」目视复核。_');
  } else {
    for (let i = 0; i < report.topFixes.length; i += 1) {
      const f = report.topFixes[i];
      lines.push(`${i + 1}. **-${f.points} 分**（总分影响 ${f.weightedImpact}）\`[${f.rule}]\` ${f.message}`);
      if (f.fix) lines.push(`   - **改法**：${f.fix}`);
    }
  }
  lines.push('');
  if (report.strengths.length > 0) {
    lines.push('## 做得好的地方', '');
    for (const s of report.strengths) lines.push(`- ${s}`);
    lines.push('');
  }
  const skipped = Object.values(report.dimensions).flatMap((v) => v.skipped);
  if (skipped.length > 0) {
    lines.push('## 未检测项（数据缺失，不计入扣分）', '');
    for (const sk of skipped) lines.push(`- \`${sk.check}\`: ${sk.reason}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'help'].includes(k)) flags[k] = true;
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

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/pcb-craft-score.mjs <project|.epcb2|board.json> [options]

Options:
  --profile <name>   balanced | hand-solder | smt-compact | exam (default balanced)
  --min-score <N>    Exit 1 if blocked or overall score < N
  --json             Output JSON instead of Markdown
  --out <file>       Write report to UTF-8 file`);
      process.exit(0);
    }
    const model = loadPcbModel(positional[0]);
    const report = evaluatePcbCraft(model, { profile: flags.profile || 'balanced' });
    const rendered = flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatCraftMarkdown(report);
    if (flags.out) {
      const abs = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, rendered, 'utf8');
      console.log(`Wrote craft score report -> ${abs} (${report.score}/100, ${report.effectiveGrade})`);
    } else {
      process.stdout.write(rendered);
    }
    if (flags['min-score'] !== undefined && (report.blocked || report.score < Number(flags['min-score']))) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`[pcb-craft-score] ${err.message}`);
    process.exit(1);
  }
}
