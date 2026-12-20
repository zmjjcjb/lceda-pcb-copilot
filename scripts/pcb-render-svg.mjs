#!/usr/bin/env node
/**
 * Zero-dependency offline deterministic 2D PCB SVG renderer for JLCEDA Pro
 * (`.epcb2`, `.eprj3`, or `easyeda pcb dump --include-copper` JSON).
 *
 * Features:
 *   - Per-layer coloring & filtering (--layers all|top|bottom|inner|silk|1,2,3,11,12,15,16)
 *   - Optional ratsnest airwires for unrouted nets (--ratsnest)
 *   - Optional proposed routing plan overlay (--plan plan.json --layer-map "0=1,1=2")
 *   - Net spotlight / follow-net (--highlight-net <NET>)
 *   - Audit finding callout markers (--highlight-file eprj3-audit.json)
 *   - Optional draft watermark (--watermark "草稿 · 未通过审核门")
 *   - Preserves `data-native-id` / `data-net` and flips Y-up -> SVG Y-down.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeNetConnectivity } from './pcb-audit.mjs';
import { MM_PER_MIL, loadPcbModel, padBBox, round2 } from './pcb-model.mjs';

const LAYER_COLORS_DARK = {
  1: '#ef4444', // Top copper
  2: '#3b82f6', // Bottom copper
  3: '#facc15', // Top silkscreen
  4: '#4ade80', // Bottom silkscreen
  11: '#e879f9', // Board outline
  12: '#cbd5e1', // Multi-layer TH
  15: '#f59e0b', // Inner1
  16: '#10b981', // Inner2
  17: '#06b6d4', // Inner3
  18: '#a78bfa', // Inner4
};

const LAYER_COLORS_LIGHT = {
  1: '#dc2626',
  2: '#2563eb',
  3: '#475569',
  4: '#15803d',
  11: '#9333ea',
  12: '#64748b',
  15: '#d97706',
  16: '#059669',
  17: '#0891b2',
  18: '#7c3aed',
};

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseLayerFilter(spec, model) {
  const all = new Set([1, 2, 3, 4, 11, 12, ...model.enabledCopperLayers.map((l) => l.id)]);
  if (!spec || spec === 'all') return all;
  const low = String(spec).trim().toLowerCase();
  if (low === 'top') return new Set([1, 3, 11, 12]);
  if (low === 'bottom') return new Set([2, 4, 11, 12]);
  if (low === 'inner') return new Set([11, 12, ...model.enabledCopperLayers.filter((l) => l.id >= 15).map((l) => l.id)]);
  if (low === 'silk') return new Set([3, 4, 11]);
  const out = new Set();
  for (const tok of low.split(',').map((s) => s.trim()).filter(Boolean)) {
    const n = Number(tok);
    if (Number.isFinite(n)) out.add(n);
    else if (tok === 'top') out.add(1);
    else if (tok === 'bottom') out.add(2);
    else if (tok === 'topsilk') out.add(3);
    else if (tok === 'botsilk') out.add(4);
    else if (tok === 'outline') out.add(11);
    else if (tok === 'multi') out.add(12);
  }
  return out.size > 0 ? out : all;
}

function ringToSvgPath(ring, sy) {
  if (!ring || ring.length < 2) return '';
  let d = `M ${round2(ring[0][0])} ${round2(sy(ring[0][1]))}`;
  for (let i = 1; i < ring.length; i += 1) {
    d += ` L ${round2(ring[i][0])} ${round2(sy(ring[i][1]))}`;
  }
  return `${d} Z`;
}

function polylineToSvgPath(pts, sy) {
  if (!pts || pts.length < 2) return '';
  let d = `M ${round2(pts[0][0])} ${round2(sy(pts[0][1]))}`;
  for (let i = 1; i < pts.length; i += 1) {
    d += ` L ${round2(pts[i][0])} ${round2(sy(pts[i][1]))}`;
  }
  return d;
}

function originToSvg(origin) {
  const o = String(origin || 'LEFT_BOTTOM').toUpperCase();
  const anchor = o.includes('CENTER') ? 'middle' : o.includes('RIGHT') ? 'end' : 'start';
  const baseline = o.includes('TOP') ? 'hanging' : o.includes('MIDDLE') ? 'central' : 'alphabetic';
  return { anchor, baseline };
}

function computeViewBox(model) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  if (model.outline?.bbox) {
    expand(model.outline.bbox.minX, model.outline.bbox.minY);
    expand(model.outline.bbox.maxX, model.outline.bbox.maxY);
  }
  for (const p of model.pads) {
    const b = padBBox(p);
    if (b) {
      expand(b.minX, b.minY);
      expand(b.maxX, b.maxY);
    }
  }
  for (const ln of model.copperLines) {
    expand(ln.x1, ln.y1);
    expand(ln.x2, ln.y2);
  }
  for (const v of model.vias) {
    expand(v.x - v.viaDiameter / 2, v.y - v.viaDiameter / 2);
    expand(v.x + v.viaDiameter / 2, v.y + v.viaDiameter / 2);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  const span = Math.max(maxX - minX, maxY - minY, 200);
  const pad = Math.max(80, round2(span * 0.1));
  return { minX: minX - pad, minY: minY - pad * 1.4, maxX: maxX + pad, maxY: maxY + pad * 1.2 };
}

/**
 * Render a unified PCB model to an SVG string.
 */
export function renderPcbSvg(model, opts = {}) {
  const theme = opts.theme === 'light' ? 'light' : 'dark';
  const palette = theme === 'light' ? LAYER_COLORS_LIGHT : LAYER_COLORS_DARK;
  const bg = theme === 'light' ? '#f8fafc' : '#0b1120';
  const substrate = theme === 'light' ? '#e2e8f0' : '#0f291e';
  const holeFill = theme === 'light' ? '#ffffff' : '#020617';
  const textFg = theme === 'light' ? '#0f172a' : '#e2e8f0';
  const visible = parseLayerFilter(opts.layers, model);
  const highlightNet = opts.highlightNet ? String(opts.highlightNet).trim() : null;
  const showRatsnest = Boolean(opts.ratsnest);
  const plan = Array.isArray(opts.plan) ? opts.plan : null;
  const planLayerMap = opts.planLayerMap || { 0: 1, 1: 2, 2: 15, 3: 16 };
  const audit = opts.audit || null;
  const watermark = opts.watermark ? String(opts.watermark) : '';

  const vb = computeViewBox(model);
  const sy = (y) => -y;
  const vx = round2(vb.minX);
  const vy = round2(sy(vb.maxY));
  const vw = round2(vb.maxX - vb.minX);
  const vh = round2(vb.maxY - vb.minY);
  const font = 'Consolas, Menlo, Microsoft YaHei, sans-serif';
  const uiScale = Math.max(12, round2(Math.min(vw, vh) * 0.022));

  const opacityForNet = (net, base = 1) => {
    if (!highlightNet) return base;
    return net === highlightNet ? 1 : round2(base * 0.16);
  };
  const colorForLayer = (lid) => palette[Number(lid)] || '#94a3b8';

  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="1200" height="${Math.max(400, Math.round((1200 * vh) / vw))}">`);
  out.push(`<defs>`);
  out.push(`<pattern id="keepout-hatch" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`);
  out.push(`<line x1="0" y1="0" x2="0" y2="24" stroke="#f43f5e" stroke-width="5" stroke-opacity="0.55"/>`);
  out.push(`</pattern>`);
  out.push(`</defs>`);
  out.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bg}"/>`);

  // 1. Board substrate
  if (model.outline?.outer) {
    const d = model.outline.rings.map((r) => ringToSvgPath(r, sy)).join(' ');
    out.push(`<path data-native-id="board:substrate" d="${d}" fill="${substrate}" fill-rule="evenodd" stroke="none"/>`);
  }

  // 2. Inner plane fills (semi-transparent)
  if (model.layerFills.length > 0) {
    out.push(`<g data-native-id="layer:planes">`);
    for (const lf of model.layerFills) {
      if (!visible.has(lf.layerId)) continue;
      const d = lf.rings.map((r) => ringToSvgPath(r, sy)).join(' ');
      if (!d) continue;
      out.push(`<path data-net="${escXml(lf.net)}" d="${d}" fill="${colorForLayer(lf.layerId)}" fill-opacity="${opacityForNet(lf.net, 0.12)}" fill-rule="evenodd" stroke="none"/>`);
    }
    out.push(`</g>`);
  }

  // 3. Copper pours (outer contours or materialized poured fills)
  if (model.pours.length > 0 || model.poured.length > 0) {
    out.push(`<g data-native-id="layer:pours">`);
    const renderPourList = model.pours;
    for (const pr of renderPourList) {
      if (!visible.has(pr.layerId)) continue;
      const d = pr.rings.map((r) => ringToSvgPath(r, sy)).join(' ');
      if (!d) continue;
      const isFilled = model.poured.some((pd) => pd.pourId === pr.id);
      out.push(
        `<path data-native-id="${escXml(pr.id)}" data-net="${escXml(pr.net)}" d="${d}" fill="${colorForLayer(pr.layerId)}" fill-opacity="${isFilled ? opacityForNet(pr.net, 0.14) : 0}" stroke="${colorForLayer(pr.layerId)}" stroke-width="4" stroke-dasharray="${isFilled ? 'none' : '16 10'}" stroke-opacity="${opacityForNet(pr.net, 0.5)}"/>`,
      );
    }
    out.push(`</g>`);
  }

  // 4. Keepout / prohibit regions
  if (model.regions.length > 0) {
    out.push(`<g data-native-id="layer:regions">`);
    for (const rg of model.regions) {
      const d = rg.rings.map((r) => ringToSvgPath(r, sy)).join(' ');
      if (!d) continue;
      out.push(`<path data-native-id="${escXml(rg.id)}" d="${d}" fill="url(#keepout-hatch)" stroke="#f43f5e" stroke-width="4" stroke-dasharray="14 8" stroke-opacity="0.85"/>`);
    }
    out.push(`</g>`);
  }

  // 5. Copper tracks ordered: bottom -> inner -> top
  const layerOrder = [2, ...model.enabledCopperLayers.filter((l) => l.id >= 15).map((l) => l.id), 1];
  for (const lid of layerOrder) {
    if (!visible.has(lid)) continue;
    const segs = model.copperLines.filter((ln) => ln.layerId === lid);
    if (segs.length === 0) continue;
    const col = colorForLayer(lid);
    out.push(`<g data-native-id="layer:copper:${lid}" stroke="${col}" stroke-linecap="round" fill="none">`);
    for (const ln of segs) {
      const op = opacityForNet(ln.net, 0.92);
      const sw = Math.max(2, round2(ln.width || 6));
      out.push(`<line data-native-id="${escXml(ln.id)}" data-net="${escXml(ln.net)}" x1="${round2(ln.x1)}" y1="${round2(sy(ln.y1))}" x2="${round2(ln.x2)}" y2="${round2(sy(ln.y2))}" stroke-width="${sw}" stroke-opacity="${op}"/>`);
    }
    out.push(`</g>`);
  }

  // 6. Pads (bottom -> top -> multi-layer)
  const sortedPads = [...model.pads].sort((a, b) => {
    const rank = (l) => (l === 2 ? 0 : l === 1 ? 1 : 2);
    return rank(a.layerId) - rank(b.layerId);
  });
  out.push(`<g data-native-id="layer:pads">`);
  for (const p of sortedPads) {
    if (!visible.has(p.layerId) && !(p.layerId === 12 && visible.has(12))) continue;
    const px = round2(p.x);
    const py = round2(sy(p.y));
    const op = opacityForNet(p.net, 0.95);
    if (!p.isNpMountHole && p.width > 0 && p.height > 0) {
      const col = colorForLayer(p.layerId);
      const rot = p.angle ? ` transform="rotate(${round2(-p.angle)} ${px} ${py})"` : '';
      if (p.shapeType === 'POLYGON' && Array.isArray(p.polygon) && p.polygon.length >= 3) {
        out.push(`<path data-native-id="${escXml(p.id)}" data-net="${escXml(p.net)}" d="${ringToSvgPath(p.polygon, sy)}" fill="${col}" fill-opacity="${op}"/>`);
      } else if (p.shapeType === 'CIRCLE') {
        out.push(`<circle data-native-id="${escXml(p.id)}" data-net="${escXml(p.net)}" cx="${px}" cy="${py}" r="${round2(p.width / 2)}" fill="${col}" fill-opacity="${op}"/>`);
      } else if (p.shapeType === 'ELLIPSE') {
        out.push(`<ellipse data-native-id="${escXml(p.id)}" data-net="${escXml(p.net)}" cx="${px}" cy="${py}" rx="${round2(p.width / 2)}" ry="${round2(p.height / 2)}" fill="${col}" fill-opacity="${op}"${rot}/>`);
      } else {
        const rx = p.shapeType === 'OVAL' ? round2(Math.min(p.width, p.height) / 2) : round2(p.cornerRadius || 0);
        out.push(`<rect data-native-id="${escXml(p.id)}" data-net="${escXml(p.net)}" x="${round2(px - p.width / 2)}" y="${round2(py - p.height / 2)}" width="${round2(p.width)}" height="${round2(p.height)}" rx="${rx}" fill="${col}" fill-opacity="${op}"${rot}/>`);
      }
    }
    if (p.hasHole && p.holeWidth > 0) {
      const hr = round2(p.holeWidth / 2);
      const hStroke = p.isNpMountHole ? '#94a3b8' : 'none';
      out.push(`<circle cx="${px}" cy="${py}" r="${hr}" fill="${holeFill}" stroke="${hStroke}" stroke-width="${p.isNpMountHole ? 5 : 0}"/>`);
    }
  }
  out.push(`</g>`);

  // 7. Vias
  if (model.vias.length > 0 && visible.has(12)) {
    out.push(`<g data-native-id="layer:vias">`);
    for (const v of model.vias) {
      const vx0 = round2(v.x);
      const vy0 = round2(sy(v.y));
      const op = opacityForNet(v.net, 0.95);
      out.push(`<circle data-native-id="${escXml(v.id)}" data-net="${escXml(v.net)}" cx="${vx0}" cy="${vy0}" r="${round2(Math.max(4, v.viaDiameter / 2))}" fill="#e2e8f0" fill-opacity="${op}" stroke="#475569" stroke-width="1.5"/>`);
      if (v.holeDiameter > 0) {
        out.push(`<circle cx="${vx0}" cy="${vy0}" r="${round2(v.holeDiameter / 2)}" fill="${holeFill}"/>`);
      }
    }
    out.push(`</g>`);
  }

  // 8. Silkscreen footprint outlines & texts
  out.push(`<g data-native-id="layer:silkscreen">`);
  for (const c of model.components) {
    for (const sp of c.silkPolys || []) {
      if (!visible.has(sp.layerId)) continue;
      const d = polylineToSvgPath(sp.points, sy);
      if (!d) continue;
      out.push(`<path d="${d}" fill="none" stroke="${colorForLayer(sp.layerId)}" stroke-width="${Math.max(2, round2(sp.width))}" stroke-opacity="0.72"/>`);
    }
  }
  for (const st of model.silkTexts || []) {
    if (!visible.has(st.layerId) || !st.text.trim()) continue;
    const { anchor, baseline } = originToSvg(st.origin);
    const tx = round2(st.x);
    const ty = round2(sy(st.y));
    const rot = st.angle ? ` transform="rotate(${round2(-st.angle)} ${tx} ${ty})"` : '';
    const op = highlightNet ? 0.35 : 0.85;
    out.push(`<text data-native-id="${escXml(st.id)}" x="${tx}" y="${ty}" font-family="${font}" font-size="${round2(Math.max(12, st.fontSize))}" fill="${colorForLayer(st.layerId)}" fill-opacity="${op}" text-anchor="${anchor}" dominant-baseline="${baseline}"${rot}>${escXml(st.text)}</text>`);
  }
  out.push(`</g>`);

  // 9. Board outline stroke
  if (model.outline?.rings?.length > 0 && visible.has(11)) {
    const d = model.outline.rings.map((r) => ringToSvgPath(r, sy)).join(' ');
    out.push(`<path data-native-id="board:outline" d="${d}" fill="none" stroke="${colorForLayer(11)}" stroke-width="6"/>`);
  }

  // 10. Optional ratsnest airwires for unrouted nets
  let ratsnestCount = 0;
  if (showRatsnest) {
    const conn = computeNetConnectivity(model);
    const padByRef = new Map(model.pads.map((p) => [p.ref, p]));
    out.push(`<g data-native-id="overlay:ratsnest" stroke="#fbbf24" stroke-width="3.5" stroke-dasharray="12 8" stroke-opacity="0.88" fill="none">`);
    for (const nc of conn) {
      if (nc.connected || nc.components.length < 2) continue;
      for (let i = 1; i < nc.components.length; i += 1) {
        const pa = padByRef.get(nc.components[i - 1][0]);
        const pb = padByRef.get(nc.components[i][0]);
        if (!pa || !pb) continue;
        out.push(`<line data-net="${escXml(nc.net)}" x1="${round2(pa.x)}" y1="${round2(sy(pa.y))}" x2="${round2(pb.x)}" y2="${round2(sy(pb.y))}"/>`);
        ratsnestCount += 1;
      }
    }
    out.push(`</g>`);
  }

  // 11. Optional proposed routing plan overlay (`plan.json`)
  let planLineCount = 0;
  let planViaCount = 0;
  if (plan) {
    out.push(`<g data-native-id="overlay:plan" stroke-linecap="round" fill="none">`);
    for (const entry of plan) {
      if (entry.failed) continue;
      for (const ln of entry.lines || []) {
        const lid = planLayerMap[ln.Layer] ?? 1;
        const col = lid === 1 ? '#22d3ee' : lid === 2 ? '#c084fc' : '#34d399';
        out.push(`<line data-net="${escXml(entry.net)}" x1="${round2(ln.X1)}" y1="${round2(sy(ln.Y1))}" x2="${round2(ln.X2)}" y2="${round2(sy(ln.Y2))}" stroke="${col}" stroke-width="${round2(Math.max(4, entry.width || 6))}" stroke-opacity="0.85" stroke-dasharray="18 6"/>`);
        planLineCount += 1;
      }
      for (const [pvx, pvy] of entry.vias || []) {
        out.push(`<circle cx="${round2(pvx)}" cy="${round2(sy(pvy))}" r="14" fill="#22d3ee" fill-opacity="0.8" stroke="#0f172a" stroke-width="2"/>`);
        planViaCount += 1;
      }
    }
    out.push(`</g>`);
  }

  // 12. Optional audit finding callout markers
  let markerCount = 0;
  if (audit?.findings) {
    out.push(`<g data-native-id="overlay:audit">`);
    const items = [
      ...(audit.findings.blocker || []).map((f) => ({ ...f, sev: 'blocker', col: '#ef4444' })),
      ...(audit.findings.warning || []).map((f) => ({ ...f, sev: 'warning', col: '#f59e0b' })),
    ];
    const rMark = Math.max(22, round2(uiScale * 0.95));
    for (const it of items) {
      if (!it.loc || !Number.isFinite(it.loc.x) || !Number.isFinite(it.loc.y)) continue;
      if (!String(it.rule || '').startsWith('pcb.')) continue;
      const mx = round2(it.loc.x);
      const my = round2(sy(it.loc.y));
      const alignLeft = mx > vx + vw * 0.68;
      const lx = alignLeft ? mx - rMark - 8 : mx + rMark + 8;
      const anchor = alignLeft ? 'end' : 'start';
      out.push(`<circle cx="${mx}" cy="${my}" r="${rMark}" fill="none" stroke="${it.col}" stroke-width="6"/>`);
      out.push(`<text x="${round2(lx)}" y="${my}" font-family="${font}" font-size="${round2(uiScale * 0.72)}" fill="${it.col}" text-anchor="${anchor}" dominant-baseline="central">${escXml(it.rule.replace(/^pcb\./, ''))}</text>`);
      markerCount += 1;
    }
    out.push(`</g>`);
  }

  // 13. Header & scale bar (10 mm or 5 mm)
  const sizeStr = model.outline?.widthMm !== null ? `${round2(model.outline.widthMm)}×${round2(model.outline.heightMm)} mm` : 'size N/A';
  const hdr = `${model.title} | ${model.copperLayers}L | ${sizeStr} | PAD:${model.pads.length} LINE:${model.copperLines.length} VIA:${model.vias.length}${highlightNet ? ` | NET:${highlightNet}` : ''}${plan ? ` | PLAN:+${planLineCount}L/+${planViaCount}V` : ''}`;
  out.push(`<text data-native-id="ui:header" x="${round2(vx + uiScale)}" y="${round2(vy + uiScale * 1.4)}" font-family="${font}" font-size="${uiScale}" fill="${textFg}" font-weight="bold">${escXml(hdr)}</text>`);

  const scaleMm = vw * MM_PER_MIL > 120 ? 20 : vw * MM_PER_MIL > 40 ? 10 : 5;
  const scaleMil = round2(scaleMm / MM_PER_MIL);
  const sbx = round2(vx + uiScale);
  const sby = round2(vy + vh - uiScale * 1.2);
  out.push(`<g data-native-id="ui:scalebar">`);
  out.push(`<line x1="${sbx}" y1="${sby}" x2="${round2(sbx + scaleMil)}" y2="${sby}" stroke="${textFg}" stroke-width="5"/>`);
  out.push(`<line x1="${sbx}" y1="${round2(sby - 10)}" x2="${sbx}" y2="${round2(sby + 10)}" stroke="${textFg}" stroke-width="4"/>`);
  out.push(`<line x1="${round2(sbx + scaleMil)}" y1="${round2(sby - 10)}" x2="${round2(sbx + scaleMil)}" y2="${round2(sby + 10)}" stroke="${textFg}" stroke-width="4"/>`);
  out.push(`<text x="${round2(sbx + scaleMil / 2)}" y="${round2(sby - 16)}" font-family="${font}" font-size="${round2(uiScale * 0.78)}" fill="${textFg}" text-anchor="middle">${scaleMm} mm</text>`);
  out.push(`</g>`);

  // Compact legend
  const legendItems = [
    ['Top', palette[1]],
    ['Bot', palette[2]],
    ...(model.copperLayers >= 4 ? [['In1', palette[15]], ['In2', palette[16]]] : []),
    ['Silk', palette[3]],
    ...(ratsnestCount > 0 ? [[`Unrouted(${ratsnestCount})`, '#fbbf24']] : []),
    ...(plan ? [['Plan', '#22d3ee']] : []),
  ];
  let lx = round2(sbx + scaleMil + uiScale * 2.5);
  out.push(`<g data-native-id="ui:legend">`);
  for (const [label, col] of legendItems) {
    out.push(`<rect x="${lx}" y="${round2(sby - uiScale * 0.45)}" width="${round2(uiScale * 0.75)}" height="${round2(uiScale * 0.75)}" fill="${col}"/>`);
    out.push(`<text x="${round2(lx + uiScale)}" y="${round2(sby - uiScale * 0.05)}" font-family="${font}" font-size="${round2(uiScale * 0.72)}" fill="${textFg}" dominant-baseline="central">${escXml(label)}</text>`);
    lx = round2(lx + uiScale * (1.8 + label.length * 0.52));
  }
  out.push(`</g>`);

  // 14. Optional draft watermark
  if (watermark) {
    const cx = round2(vx + vw / 2);
    const cy = round2(vy + vh / 2);
    const wmSize = round2(Math.min(vw, vh) * 0.08);
    out.push(`<text data-native-id="ui:watermark" x="${cx}" y="${cy}" font-family="${font}" font-size="${wmSize}" fill="#ef4444" fill-opacity="0.18" font-weight="bold" text-anchor="middle" dominant-baseline="central" transform="rotate(-24 ${cx} ${cy})">${escXml(watermark)}</text>`);
  }

  out.push(`</svg>\n`);
  return {
    svg: out.join('\n'),
    stats: {
      copperLayers: model.copperLayers,
      boardSizeMm: model.outline?.widthMm !== null ? `${round2(model.outline.widthMm)}x${round2(model.outline.heightMm)}` : null,
      pads: model.pads.length,
      copperLines: model.copperLines.length,
      vias: model.vias.length,
      ratsnestCount,
      planLineCount,
      planViaCount,
      markerCount,
    },
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const bools = new Set(['ratsnest', 'json', 'help']);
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

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/pcb-render-svg.mjs <project|.epcb2|board.json> --out <out.svg> [options]

Options:
  --layers <spec>           all | top | bottom | inner | silk | comma list of layer IDs
  --theme dark|light        Background theme (default dark)
  --ratsnest                Draw dashed amber airwires for unrouted nets
  --plan <plan.json>        Overlay proposed pcb-route / plan-apply routes
  --layer-map <map>         Plan layer index -> EasyEDA layer ID (default "0=1,1=2,2=15,3=16")
  --highlight-net <NET>     Spotlight a single net and dim others
  --highlight-file <json>   Overlay eprj3-audit.json PCB blocker/warning callouts
  --watermark <text>        Stamp diagonal draft watermark (e.g. "草稿 · 未通过审核门")
  --json                    Print JSON render summary`);
      process.exit(0);
    }
    const model = loadPcbModel(positional[0]);
    const plan = flags.plan && fs.existsSync(flags.plan) ? JSON.parse(fs.readFileSync(flags.plan, 'utf8')) : null;
    const audit = flags['highlight-file'] && fs.existsSync(flags['highlight-file']) ? JSON.parse(fs.readFileSync(flags['highlight-file'], 'utf8')) : null;
    const planLayerMap = { 0: 1, 1: 2, 2: 15, 3: 16 };
    if (flags['layer-map']) {
      for (const pair of flags['layer-map'].split(',')) {
        const [k, v] = pair.split('=').map((s) => Number(s.trim()));
        if (Number.isFinite(k) && Number.isFinite(v)) planLayerMap[k] = v;
      }
    }
    const { svg, stats } = renderPcbSvg(model, {
      layers: flags.layers || 'all',
      theme: flags.theme || 'dark',
      ratsnest: Boolean(flags.ratsnest),
      plan,
      planLayerMap,
      highlightNet: flags['highlight-net'],
      audit,
      watermark: flags.watermark || '',
    });
    const outPath = path.resolve(flags.out || 'pcb-preview.svg');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, svg, 'utf8');
    if (flags.json) console.log(JSON.stringify({ out: outPath, ...stats }, null, 2));
    else console.log(`Rendered PCB SVG -> ${outPath} (${stats.copperLayers}L, ${stats.boardSizeMm || 'N/A'} mm, pads=${stats.pads}, lines=${stats.copperLines}, vias=${stats.vias}, ratsnest=${stats.ratsnestCount}, markers=${stats.markerCount})`);
  } catch (err) {
    console.error(`[pcb-render-svg] ${err.message}`);
    process.exit(1);
  }
}
