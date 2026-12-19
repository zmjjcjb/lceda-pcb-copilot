#!/usr/bin/env node
/**
 * Deterministic zero-dependency SVG schematic renderer & Page-1 System Block Diagram
 * compiler for JLCEDA Pro (.esch2 and design-ir.json).
 *
 * Commands:
 *   render <file.esch2> --out <out.svg> [--watermark "草稿 · 未通过审核门"] [--highlight-file <audit.json>]
 *   system-diagram <design-ir.json> --out <page1.svg> [--sheet A4|A3] [--watermark "..."] [--emit-invoke <page1.js>]
 *
 * Renders offline without launching JLCEDA Pro, preserving `data-native-id` and
 * `data-native-page` attributes (A4=1170x825, A3=1650x1170) and flipping Y-up -> SVG Y-down.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocumentSections } from './eprj3-audit.mjs';

const SHEET_DIMS = {
  A4: { width: 1170, height: 825 },
  A3: { width: 1650, height: 1170 },
};

function escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function r2(n) {
  return Math.round(n * 100) / 100;
}

function transformPt(px, py, cx, cy, rotDeg, isMirror) {
  let x = Number(px) || 0;
  const y = Number(py) || 0;
  if (isMirror) x = -x;
  const r = (((Number(rotDeg) || 0) % 360) + 360) % 360;
  let rx = x;
  let ry = y;
  if (r === 90) { rx = -y; ry = x; }
  else if (r === 180) { rx = -x; ry = -y; }
  else if (r === 270) { rx = y; ry = -x; }
  else if (r !== 0) {
    const rad = (r * Math.PI) / 180;
    rx = x * Math.cos(rad) - y * Math.sin(rad);
    ry = x * Math.sin(rad) + y * Math.cos(rad);
  }
  return { x: r2((Number(cx) || 0) + rx), y: r2((Number(cy) || 0) + ry) };
}

function alignToSvg(align) {
  const a = String(align || 'LEFT_BOTTOM').toUpperCase();
  const anchor = a.includes('CENTER') ? 'middle' : a.includes('RIGHT') ? 'end' : 'start';
  const baseline = a.includes('TOP') ? 'hanging' : a.includes('MIDDLE') ? 'central' : 'alphabetic';
  return { anchor, baseline };
}

function renderFrameAndTitleBlock(w, h, tb = {}) {
  const out = [];
  const sy = (y) => r2(-y);
  // Outer & inner A4/A3 border
  out.push(`<g data-native-id="frame:border" stroke="#A00000" fill="none">`);
  out.push(`<rect x="0" y="${sy(h)}" width="${w}" height="${h}" stroke-width="1.2"/>`);
  out.push(`<rect x="10" y="${sy(h - 10)}" width="${w - 20}" height="${h - 20}" stroke-width="1"/>`);
  // Region ticks 1..6 and A..D
  const cols = 6;
  const rows = 4;
  for (let i = 1; i < cols; i += 1) {
    const x = r2((w * i) / cols);
    out.push(`<line x1="${x}" y1="${sy(h)}" x2="${x}" y2="${sy(h - 10)}" stroke-width="0.7"/>`);
    out.push(`<line x1="${x}" y1="${sy(10)}" x2="${x}" y2="0" stroke-width="0.7"/>`);
  }
  for (let i = 0; i < cols; i += 1) {
    const x = r2((w * (i + 0.5)) / cols);
    out.push(`<text data-native-id="frame:region:X:${i}" x="${x}" y="${sy(h - 5)}" font-size="8" fill="#A00000" stroke="none" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`);
    out.push(`<text x="${x}" y="${sy(5)}" font-size="8" fill="#A00000" stroke="none" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`);
  }
  const letters = ['A', 'B', 'C', 'D'];
  for (let i = 1; i < rows; i += 1) {
    const y = r2((h * i) / rows);
    out.push(`<line x1="0" y1="${sy(y)}" x2="10" y2="${sy(y)}" stroke-width="0.7"/>`);
    out.push(`<line x1="${w - 10}" y1="${sy(y)}" x2="${w}" y2="${sy(y)}" stroke-width="0.7"/>`);
  }
  for (let i = 0; i < rows; i += 1) {
    const y = r2(h - (h * (i + 0.5)) / rows);
    out.push(`<text data-native-id="frame:region:Y:${i}" x="5" y="${sy(y)}" font-size="8" fill="#A00000" stroke="none" text-anchor="middle" dominant-baseline="central">${letters[i]}</text>`);
    out.push(`<text x="${w - 5}" y="${sy(y)}" font-size="8" fill="#A00000" stroke="none" text-anchor="middle" dominant-baseline="central">${letters[i]}</text>`);
  }
  // Bottom-right title block (~700 x 180 on A4)
  const tbW = Math.min(700, Math.round(w * 0.598));
  const tbH = Math.min(180, Math.round(h * 0.218));
  const tx = w - 10 - tbW;
  const ty = 10;
  out.push(`<rect data-native-id="frame:titleblock" x="${tx}" y="${sy(ty + tbH)}" width="${tbW}" height="${tbH}" fill="#FFFFFF" stroke="#A00000" stroke-width="1"/>`);
  out.push(`<line x1="${tx}" y1="${sy(ty + tbH - 32)}" x2="${tx + tbW}" y2="${sy(ty + tbH - 32)}" stroke-width="0.8"/>`);
  out.push(`<line x1="${tx}" y1="${sy(ty + tbH - 60)}" x2="${tx + tbW}" y2="${sy(ty + tbH - 60)}" stroke-width="0.8"/>`);
  out.push(`<line x1="${tx}" y1="${sy(ty + 44)}" x2="${tx + tbW}" y2="${sy(ty + 44)}" stroke-width="0.8"/>`);
  out.push(`<line x1="${tx + Math.round(tbW * 0.30)}" y1="${sy(ty + tbH)}" x2="${tx + Math.round(tbW * 0.30)}" y2="${sy(ty)}" stroke-width="0.8"/>`);
  out.push(`<line x1="${tx + Math.round(tbW * 0.65)}" y1="${sy(ty + tbH)}" x2="${tx + Math.round(tbW * 0.65)}" y2="${sy(ty + tbH - 60)}" stroke-width="0.8"/>`);

  const font = 'Microsoft YaHei, Arial, DejaVu Sans, sans-serif';
  const putTxt = (x, y, val, sz, opts = '', fill = '#1E293B') =>
    out.push(`<text x="${x}" y="${sy(y)}" font-family="${font}" font-size="${sz}" fill="${fill}" stroke="none" ${opts}>${escXml(val)}</text>`);

  putTxt(tx + 12, ty + tbH - 16, `原理图: ${tb.schematicName || ''}`, 10, 'dominant-baseline="central"');
  putTxt(tx + Math.round(tbW * 0.65) + 12, ty + tbH - 16, `日期: ${tb.date || ''}`, 9, 'dominant-baseline="central"');
  putTxt(tx + 12, ty + tbH - 46, `板子: ${tb.boardName || ''}`, 10, 'dominant-baseline="central"');
  putTxt(tx + Math.round(tbW * 0.65) + 12, ty + tbH - 46, `图页: ${tb.pageName || ''}`, 9, 'dominant-baseline="central"');
  putTxt(tx + Math.round(tbW * 0.65), ty + 82, tb.projectName || '', 15, 'font-weight="bold" text-anchor="middle" dominant-baseline="central"');
  putTxt(tx + Math.round(tbW * 0.15), ty + 22, tb.brand || 'JLCEDA Pro', 12, 'font-weight="bold" text-anchor="middle" dominant-baseline="central"', '#3B82F6');
  putTxt(tx + Math.round(tbW * 0.30) + 12, ty + 22, `版本: ${tb.version || 'V1.0'}   尺寸: ${tb.size || 'A4'}   页 ${tb.pageNo || 1} 共 ${tb.pageCount || 1}`, 9, 'dominant-baseline="central"');
  putTxt(tx + tbW - 14, ty + 22, tb.company || '', 10, 'text-anchor="end" dominant-baseline="central"');
  out.push('</g>');
  return out.join('\n');
}

function renderWatermark(w, h, text) {
  if (!text) return '';
  const cx = r2(w / 2);
  const cy = r2(-h / 2);
  return `<g data-native-id="overlay:watermark" pointer-events="none" opacity="0.22">
  <text x="${cx}" y="${cy}" transform="rotate(-24 ${cx} ${cy})" font-family="Microsoft YaHei, Arial, sans-serif" font-size="${Math.round(h * 0.095)}" font-weight="bold" fill="#DC2626" text-anchor="middle" dominant-baseline="central" letter-spacing="8">${escXml(text)}</text>
</g>`;
}

function renderHighlights(highlights = []) {
  if (!highlights || highlights.length === 0) return '';
  const sy = (y) => r2(-y);
  const out = ['<g data-native-id="overlay:highlights" pointer-events="none">'];
  for (let i = 0; i < highlights.length; i += 1) {
    const h = highlights[i];
    if (!h.loc) continue;
    const color = h.severity === 'blocker' ? '#DC2626' : '#D97706';
    out.push(`<circle cx="${r2(h.loc.x)}" cy="${sy(h.loc.y)}" r="16" fill="${color}" fill-opacity="0.14" stroke="${color}" stroke-width="1.6" stroke-dasharray="4 2"/>`);
    out.push(`<text x="${r2(h.loc.x + 18)}" y="${sy(h.loc.y + 10)}" font-family="Arial, sans-serif" font-size="7.5" fill="${color}" font-weight="bold">${escXml(h.rule || `#${i + 1}`)}</text>`);
  }
  out.push('</g>');
  return out.join('\n');
}

export function renderEsch2ToSvg(esch2Path, { watermark = '', highlights = [], pageIndex = 0 } = {}) {
  const { sections } = parseDocumentSections(esch2Path);
  const symbols = new Map();
  const devices = new Map();

  for (const sec of sections) {
    if (sec.docType === 'SYMBOL') {
      const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
      const pinAttrs = new Map();
      for (const r of sec.records) {
        if (r.head.type === 'ATTR' && r.body.parentId) {
          if (!pinAttrs.has(r.body.parentId)) pinAttrs.set(r.body.parentId, {});
          pinAttrs.get(r.body.parentId)[r.body.key] = r.body.value;
        }
      }
      symbols.set(sec.uuid, {
        title: meta.title || '',
        docType: meta.docType ?? null,
        rects: sec.records.filter((r) => r.head.type === 'RECT').map((r) => r.body),
        polys: sec.records.filter((r) => r.head.type === 'POLY').map((r) => r.body),
        pins: sec.records.filter((r) => r.head.type === 'PIN').map((r) => ({ id: r.head.id, ...r.body, attrs: pinAttrs.get(r.head.id) || {} })),
      });
    } else if (sec.docType === 'DEVICE') {
      const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
      devices.set(sec.uuid, { title: meta.title || '', attributes: meta.attributes || {} });
    }
  }

  const pages = sections.filter((s) => s.docType === 'SCH_PAGE');
  const page = pages[pageIndex];
  if (!page) throw new Error(`SCH_PAGE index ${pageIndex} not found in ${esch2Path}`);

  const meta = page.records.find((r) => r.head.type === 'META')?.body || {};
  const wireIds = new Set();
  const attrsByParent = new Map();
  const comps = [];
  const lines = [];
  const rects = [];
  const texts = [];
  const ncMarkers = [];

  for (const r of page.records) {
    if (r.head.type === 'WIRE') wireIds.add(r.head.id);
    else if (r.head.type === 'COMPONENT') comps.push({ id: r.head.id, ...r.body });
    else if (r.head.type === 'LINE') lines.push({ id: r.head.id, ...r.body });
    else if (r.head.type === 'RECT') rects.push({ id: r.head.id, ...r.body });
    else if (r.head.type === 'TEXT') texts.push({ id: r.head.id, ...r.body });
    else if (r.head.type === 'ATTR') {
      if (r.body.key === 'NO_CONNECT' && String(r.body.value).toLowerCase() !== 'no') {
        ncMarkers.push(r.body);
      }
      if (r.body.parentId) {
        if (!attrsByParent.has(r.body.parentId)) attrsByParent.set(r.body.parentId, []);
        attrsByParent.get(r.body.parentId).push({ id: r.head.id, ...r.body });
      }
    }
  }

  let width = 1170;
  let height = 825;
  let frameId = null;
  let tbData = { pageName: meta.title || '' };

  for (const c of comps) {
    const am = Object.fromEntries((attrsByParent.get(c.id) || []).map((a) => [a.key, a.value]));
    if (am.Width && am.Height) {
      width = Number(am.Width) || 1170;
      height = Number(am.Height) || 825;
      frameId = c.id;
      tbData = {
        schematicName: am['@Schematic Name'] || '',
        boardName: am['@Board Name'] || '',
        projectName: am['@Project Name'] || '',
        pageName: am['@Page Name'] || meta.title || '',
        version: am.Version || 'V1.0',
        size: am.Size || 'A4',
        pageNo: am['@Page No'] || pageIndex + 1,
        pageCount: pages.length,
        company: am.Company || '',
      };
      break;
    }
  }

  const sy = (y) => r2(-y);
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width + 21}" height="${height + 21}" viewBox="-10.5 ${-(height + 10.5)} ${width + 21} ${height + 21}" data-native-page="${escXml(page.uuid)}" data-native-y="down">`);
  parts.push(`<rect x="-10.5" y="${-(height + 10.5)}" width="${width + 21}" height="${height + 21}" fill="#FFFFFF"/>`);
  parts.push(renderFrameAndTitleBlock(width, height, tbData));

  // Zone dashed rects
  parts.push('<g data-native-id="layer:zones" stroke-linecap="round" stroke-linejoin="round">');
  for (const r of rects) {
    const x0 = Math.min(Number(r.dotX1), Number(r.dotX2));
    const y0 = Math.min(Number(r.dotY1), Number(r.dotY2));
    const x1 = Math.max(Number(r.dotX1), Number(r.dotX2));
    const y1 = Math.max(Number(r.dotY1), Number(r.dotY2));
    const dash = String(r.strokeStyle || '').toUpperCase().includes('DASH') ? ' stroke-dasharray="6 4"' : '';
    const fill = r.fillColor && r.fillColor !== 'none' && r.fillColor !== 0 ? r.fillColor : 'none';
    parts.push(`<rect data-native-id="rect:${escXml(r.id)}" x="${r2(x0)}" y="${sy(y1)}" width="${r2(x1 - x0)}" height="${r2(y1 - y0)}" fill="${escXml(fill)}" stroke="${escXml(r.strokeColor || '#5C768D')}" stroke-width="${r.strokeWidth || 1}"${dash}/>`);
  }
  parts.push('</g>');

  // Wires & derived junction dots (>= 3 endpoints)
  const epCount = new Map();
  parts.push('<g data-native-id="layer:wires" stroke-linecap="round">');
  for (const l of lines) {
    const x1 = Number(l.startX);
    const y1 = Number(l.startY);
    const x2 = Number(l.endX);
    const y2 = Number(l.endY);
    const isWire = wireIds.has(l.lineGroup);
    parts.push(`<line data-native-id="line:${escXml(l.id)}" x1="${r2(x1)}" y1="${sy(y1)}" x2="${r2(x2)}" y2="${sy(y2)}" stroke="${escXml(l.strokeColor || (isWire ? '#008000' : '#334155'))}" stroke-width="${l.strokeWidth || 1}"/>`);
    if (isWire) {
      for (const pt of [[x1, y1], [x2, y2]]) {
        const k = `${Math.round(pt[0] * 10)},${Math.round(pt[1] * 10)}`;
        epCount.set(k, (epCount.get(k) || 0) + 1);
      }
    }
  }
  for (const [k, cnt] of epCount.entries()) {
    if (cnt >= 3) {
      const [kx, ky] = k.split(',').map((v) => Number(v) / 10);
      parts.push(`<circle cx="${r2(kx)}" cy="${sy(ky)}" r="2.6" fill="#B91C1C"/>`);
    }
  }
  parts.push('</g>');

  // Components (symbols + pins)
  parts.push('<g data-native-id="layer:components" stroke-linecap="round" stroke-linejoin="round">');
  for (const c of comps) {
    if (c.id === frameId) continue;
    const aList = attrsByParent.get(c.id) || [];
    const am = Object.fromEntries(aList.map((a) => [a.key, a.value]));
    const dev = devices.get(am.Device || '');
    const sym = symbols.get(am.Symbol || dev?.attributes?.Symbol || '');
    if (!sym) continue;
    const addToBom = String(am['Add into BOM'] ?? dev?.attributes?.['Add into BOM'] ?? 'yes').toLowerCase() !== 'no';
    const isFlag = Boolean(am['Global Net Name']) || sym.docType === 18;
    const opacity = !addToBom && !isFlag ? ' opacity="0.55"' : '';
    const defaultStroke = isFlag ? '#991B1B' : '#8B1A1A';

    parts.push(`<g data-native-id="comp:${escXml(am.Designator || c.id)}"${opacity}>`);
    for (const sr of sym.rects) {
      if (sr.partId && c.partId && sr.partId !== c.partId) continue;
      const p1 = transformPt(sr.dotX1, sr.dotY1, c.x, c.y, c.rotation, c.isMirror);
      const p2 = transformPt(sr.dotX2, sr.dotY2, c.x, c.y, c.rotation, c.isMirror);
      const fill = sr.fillColor && sr.fillColor !== 'none' && sr.fillColor !== 0 ? sr.fillColor : '#FEFCE8';
      parts.push(`<rect x="${r2(Math.min(p1.x, p2.x))}" y="${sy(Math.max(p1.y, p2.y))}" width="${r2(Math.abs(p2.x - p1.x))}" height="${r2(Math.abs(p2.y - p1.y))}" fill="${escXml(fill)}" stroke="${escXml(sr.strokeColor || defaultStroke)}" stroke-width="${sr.strokeWidth || 1.2}"/>`);
    }
    for (const sp of sym.polys) {
      if (sp.partId && c.partId && sp.partId !== c.partId) continue;
      const pts = (sp.points || []).map((pt) => {
        const wpt = transformPt(pt.x, pt.y, c.x, c.y, c.rotation, c.isMirror);
        return `${wpt.x},${sy(wpt.y)}`;
      });
      if (pts.length < 2) continue;
      const tag = sp.closed ? 'polygon' : 'polyline';
      const fill = sp.closed && sp.fillColor && sp.fillColor !== 'none' && sp.fillColor !== 0 ? sp.fillColor : 'none';
      parts.push(`<${tag} points="${pts.join(' ')}" fill="${escXml(fill)}" stroke="${escXml(sp.strokeColor || defaultStroke)}" stroke-width="${sp.strokeWidth || 1}"/>`);
    }
    for (const p of sym.pins) {
      if (p.partId && c.partId && p.partId !== c.partId) continue;
      const tip = transformPt(p.x, p.y, c.x, c.y, c.rotation, c.isMirror);
      const rad = ((Number(p.rotation) || 0) * Math.PI) / 180;
      const baseLocalX = p.x + Math.cos(rad) * (Number(p.length) || 0);
      const baseLocalY = p.y + Math.sin(rad) * (Number(p.length) || 0);
      const base = transformPt(baseLocalX, baseLocalY, c.x, c.y, c.rotation, c.isMirror);
      parts.push(`<line x1="${tip.x}" y1="${sy(tip.y)}" x2="${base.x}" y2="${sy(base.y)}" stroke="${defaultStroke}" stroke-width="1"/>`);
    }
    parts.push('</g>');
  }
  parts.push('</g>');

  // NC green X markers
  parts.push('<g data-native-id="layer:nc" stroke="#16A34A" stroke-width="1.2">');
  for (const nc of ncMarkers) {
    if (nc.x === null || nc.x === undefined || nc.y === null || nc.y === undefined) continue;
    const x = Number(nc.x);
    const y = Number(nc.y);
    parts.push(`<line x1="${r2(x - 4)}" y1="${sy(y - 4)}" x2="${r2(x + 4)}" y2="${sy(y + 4)}"/>`);
    parts.push(`<line x1="${r2(x - 4)}" y1="${sy(y + 4)}" x2="${r2(x + 4)}" y2="${sy(y - 4)}"/>`);
  }
  parts.push('</g>');

  // Visible attributes (Designator, Name, NET, Global Net Name)
  const font = 'Microsoft YaHei, Arial, DejaVu Sans, sans-serif';
  parts.push('<g data-native-id="layer:attrs">');
  for (const r of page.records) {
    if (r.head.type !== 'ATTR') continue;
    const a = r.body;
    if (a.parentId === frameId) continue;
    const valStr = String(a.value || '').trim();
    const isImplicitGndFlag = a.key === 'Global Net Name' && a.valueVisible !== true && /^(GND|AGND|DGND|PGND|VSS)$/i.test(valStr);
    const show = a.valueVisible === true || (a.key === 'Global Net Name' && a.valueVisible !== false && !isImplicitGndFlag);
    if (!show || !valStr) continue;
    if (a.x === null || a.x === undefined || a.y === null || a.y === undefined) continue;
    const { anchor, baseline } = alignToSvg(a.align || (a.key === 'NET' ? 'CENTER_BOTTOM' : 'LEFT_BOTTOM'));
    const color = a.color || (a.key === 'NET' || a.key === '_NETLABEL_' ? '#1D4ED8' : a.key === 'Global Net Name' ? '#991B1B' : '#1E3A5F');
    const sz = a.fontSize || 8.5;
    const weight = a.fontWeight ? ' font-weight="bold"' : '';
    const style = a.italic ? ' font-style="italic"' : '';
    parts.push(`<text x="${r2(a.x)}" y="${sy(a.y)}" font-family="${font}" font-size="${sz}" fill="${escXml(color)}" text-anchor="${anchor}" dominant-baseline="${baseline}"${weight}${style}>${escXml(a.value)}</text>`);
  }
  parts.push('</g>');

  // Free TEXT annotations
  parts.push('<g data-native-id="layer:texts">');
  for (const t of texts) {
    const { anchor, baseline } = alignToSvg(t.align || 'LEFT_TOP');
    const weight = t.fontWeight ? ' font-weight="bold"' : '';
    const style = t.italic ? ' font-style="italic"' : '';
    parts.push(`<text data-native-id="text:${escXml(t.id)}" x="${r2(t.x)}" y="${sy(t.y)}" font-family="${font}" font-size="${t.fontSize || 10}" fill="${escXml(t.color || '#1E293B')}" text-anchor="${anchor}" dominant-baseline="${baseline}"${weight}${style}>${escXml(t.value)}</text>`);
  }
  parts.push('</g>');

  parts.push(renderHighlights(highlights));
  parts.push(renderWatermark(width, height, watermark));
  parts.push('</svg>\n');
  return parts.join('\n');
}

/**
 * Compile a clean Page-1 System Block Diagram (SVG + optional JLCEDA Pro 4.1 invoke JS)
 * from `design-ir.json`. Places board-integrated modules in an upper band and off-board
 * modules in a lower-left band so the bottom-right title block stays 100% clear.
 */
export function compileSystemDiagram(ir, { sheetSize = 'A4', watermark = '' } = {}) {
  const dims = SHEET_DIMS[String(sheetSize).toUpperCase()] || SHEET_DIMS.A4;
  const { width: W, height: H } = dims;
  const tbW = Math.min(700, Math.round(W * 0.598));
  const tbH = Math.min(180, Math.round(H * 0.218));
  const safeLeftW = W - 10 - tbW - 25 - 40; // clear area left of title block

  const modules = Array.isArray(ir.modules) ? ir.modules : [];
  const boardMods = modules.filter((m) => (m.kind || 'boardIntegrated') !== 'offboard');
  const offboardMods = modules.filter((m) => m.kind === 'offboard');
  const connections = Array.isArray(ir.connections) ? ir.connections : [];

  // Layout board modules across 1 or 2 rows above the title block (y in [tbH + 90, H - 70])
  const nodes = new Map();
  const topY = H - 75;
  const bottomSafeY = 10 + tbH + 45; // >= 35 raw above title block
  const availW = W - 80;
  const maxPerRow = Math.max(1, Math.min(4, Math.ceil(boardMods.length / (boardMods.length > 4 ? 2 : 1))));
  const rowCount = Math.max(1, Math.ceil(boardMods.length / maxPerRow));
  const rowGap = 78;
  const boxH = Math.min(165, Math.floor((topY - bottomSafeY - (rowCount - 1) * rowGap) / rowCount));

  const rowMeta = new Map();
  boardMods.forEach((m, idx) => {
    const r = Math.floor(idx / maxPerRow);
    const inRow = Math.min(maxPerRow, boardMods.length - r * maxPerRow);
    const c = idx % maxPerRow;
    const colGap = inRow >= 4 ? 78 : inRow === 3 ? 108 : 130;
    const boxW = Math.min(inRow >= 4 ? 212 : 246, Math.floor((availW - (inRow - 1) * colGap) / inRow));
    const totalRowW = inRow * boxW + (inRow - 1) * colGap;
    const startX = Math.round((W - totalRowW) / 2);
    const x0 = startX + c * (boxW + colGap);
    const y1 = topY - r * (boxH + rowGap);
    const y0 = y1 - boxH;
    nodes.set(m.id, { mod: m, x0, y0, x1: x0 + boxW, y1, cx: r2(x0 + boxW / 2), cy: r2(y0 + boxH / 2), row: r, col: c, offboard: false });
    rowMeta.set(r, { y0, y1, count: inRow });
  });

  // Layout off-board modules cleanly in bottom-left area (left of title block)
  if (offboardMods.length > 0 && safeLeftW >= 140) {
    const obH = Math.min(85, Math.floor((tbH - 20) / Math.max(1, offboardMods.length)) - 10);
    const obW = Math.min(safeLeftW - 10, 340);
    offboardMods.forEach((m, idx) => {
      const x0 = 40;
      const y1 = 10 + tbH - idx * (Math.max(48, obH) + 12);
      const y0 = Math.max(30, y1 - Math.max(44, obH));
      nodes.set(m.id, { mod: m, x0, y0, x1: x0 + obW, y1, cx: r2(x0 + obW / 2), cy: r2((y0 + y1) / 2), offboard: true });
    });
  }

  const sy = (y) => r2(-y);
  const font = 'Microsoft YaHei, Arial, DejaVu Sans, sans-serif';
  const totalPages = Math.max(1, ...boardMods.map((m) => Number(m.pageNumber || 2)));
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 21}" height="${H + 21}" viewBox="-10.5 ${-(H + 10.5)} ${W + 21} ${H + 21}" data-native-page="page1-system-diagram" data-native-y="down">`,
    `<rect x="-10.5" y="${-(H + 10.5)}" width="${W + 21}" height="${H + 21}" fill="#FFFCF8"/>`,
    renderFrameAndTitleBlock(W, H, {
      schematicName: '原理图',
      boardName: ir.meta?.name || '',
      projectName: ir.meta?.name || '',
      pageName: '系统框图',
      version: ir.meta?.version || 'V1.0',
      size: sheetSize,
      pageNo: 1,
      pageCount: totalPages,
      date: new Date().toISOString().slice(0, 10),
    }),
    `<text data-native-id="systemdiagram_title" x="${r2(W / 2)}" y="${sy(H - 36)}" font-family="${font}" font-size="18" font-weight="bold" fill="#1E293B" text-anchor="middle" dominant-baseline="central">${escXml(ir.meta?.name || 'System')} · 系统框图</text>`,
  ];

  // Orthogonal connections between module nodes (pair-grouped, obstacle-aware, crisp pill labels)
  const estTextW = (s, fs = 7.4) => {
    let sum = 0;
    for (const ch of String(s || '')) sum += ch.charCodeAt(0) > 255 ? fs * 1.02 : fs * 0.57;
    return sum;
  };
  const wrapLabel = (raw, maxW, fs = 7.4) => {
    const text = String(raw || '').trim();
    if (!text) return [];
    if (estTextW(text, fs) <= maxW) return [text];
    const tokens = text.split(/\s*(?:\/|·)\s*/).filter(Boolean);
    if (tokens.length <= 1) return [text];
    const linesOut = [];
    let cur = tokens[0];
    for (let i = 1; i < tokens.length; i += 1) {
      const cand = `${cur} / ${tokens[i]}`;
      if (estTextW(cand, fs) <= maxW) cur = cand;
      else {
        linesOut.push(cur);
        cur = tokens[i];
      }
    }
    linesOut.push(cur);
    return linesOut;
  };

  const resolvedEdges = [];
  const pairGroups = new Map();
  connections.forEach((conn, idx) => {
    const srcId = String(conn.from || '').split('.')[0];
    const dstId = String(conn.to || '').split('.')[0];
    const a = nodes.get(srcId);
    const b = nodes.get(dstId);
    if (!a || !b || a === b) return;
    const key = [srcId, dstId].sort().join('::');
    if (!pairGroups.has(key)) pairGroups.set(key, []);
    pairGroups.get(key).push(resolvedEdges.length);
    resolvedEdges.push({ conn, idx, a, b, key });
  });

  const allNodes = [...nodes.values()];
  const bypassCountByRow = new Map();
  let crossLaneIdx = 0;

  svg.push('<g data-native-id="layer:connections" fill="none" stroke="#334155" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">');
  const edaEdges = [];
  const labelItems = [];
  const labelFs = 7.2;
  const labelLineH = 9.2;

  resolvedEdges.forEach((item, rIdx) => {
    const { conn, idx, a, b, key } = item;
    const group = pairGroups.get(key);
    const posInGroup = group.indexOf(rIdx);
    const centered = posInGroup - (group.length - 1) / 2;
    const sameRow = !a.offboard && !b.offboard && a.row === b.row;
    const label = conn.voltageV ? `${conn.signal} · ${conn.voltageV}V` : conn.signal || '';

    let pts;
    let lx;
    let ly;
    let maxLabelW = 140;

    if (sameRow) {
      const left = a.cx < b.cx ? a : b;
      const right = a.cx < b.cx ? b : a;
      const hasBetween = allNodes.some((n) => !n.offboard && n.row === left.row && n.col > left.col && n.col < right.col);
      const gap = right.x0 - left.x1;
      const rawLines = wrapLabel(label, Math.max(36, gap - 14), labelFs);
      const widest = rawLines.length ? Math.max(...rawLines.map((l) => estTextW(l, labelFs))) : 0;
      const fitsInGap = !hasBetween && gap >= widest + 16 && group.length <= 4;

      if (fitsInGap) {
        const usableH = Math.max(40, Math.min(left.y1 - left.y0, right.y1 - right.y0) - 56);
        const stepY = group.length > 1 ? Math.min(36, usableH / (group.length - 1)) : 0;
        const y = r2(left.cy + centered * stepY);
        pts = [[left.x1, y], [right.x0, y]];
        lx = r2((left.x1 + right.x0) / 2);
        ly = y;
        maxLabelW = gap - 14;
      } else {
        // Route cleanly below (or above for bottom row) without cutting across boxes or clipping labels
        const rowB = bypassCountByRow.get(left.row) || 0;
        bypassCountByRow.set(left.row, rowB + 1);
        const laneY = r2(left.y0 - 20 - rowB * 18);
        const x1 = r2(left.cx + centered * 16);
        const x2 = r2(right.cx + centered * 16);
        pts = [[x1, left.y0], [x1, laneY], [x2, laneY], [x2, right.y0]];
        lx = r2((x1 + x2) / 2);
        ly = laneY;
        maxLabelW = Math.max(80, Math.abs(x2 - x1) - 16);
      }
    } else {
      const upper = a.cy > b.cy ? a : b;
      const lower = a.cy > b.cy ? b : a;
      const xOffset = centered * 22;
      const xStart = r2(Math.max(upper.x0 + 18, Math.min(upper.x1 - 18, upper.cx + xOffset)));
      const xEnd = r2(Math.max(lower.x0 + 18, Math.min(lower.x1 - 18, lower.cx + xOffset)));
      const bandMid = (upper.y0 + lower.y1) / 2;
      const laneShift = ((crossLaneIdx % 3) - 1) * 14 + centered * 12;
      crossLaneIdx += 1;
      const midY = r2(Math.max(lower.y1 + 16, Math.min(upper.y0 - 16, bandMid + laneShift)));
      pts = [[xStart, upper.y0], [xStart, midY], [xEnd, midY], [xEnd, lower.y1]];
      lx = r2(Math.abs(xEnd - xStart) >= 70 ? (xStart + xEnd) / 2 : xStart + 42);
      ly = midY;
      maxLabelW = Math.max(88, Math.abs(xEnd - xStart) - 14);
    }

    svg.push(`<polyline data-native-id="systemdiagram_conn_${idx}" points="${pts.map(([x, y]) => `${x},${sy(y)}`).join(' ')}"/>`);
    if (label) {
      const linesOut = wrapLabel(label, maxLabelW, labelFs);
      const textW = Math.max(...linesOut.map((l) => estTextW(l, labelFs)));
      const padX = 4.5;
      const padY = 2.6;
      const pillW = r2(textW + padX * 2);
      const pillH = r2(linesOut.length * labelLineH + padY * 2);
      // Clamp horizontally inside inner sheet margin
      const clampedLx = r2(Math.max(20 + pillW / 2, Math.min(W - 20 - pillW / 2, lx)));
      labelItems.push({ idx, lines: linesOut, lx: clampedLx, ly: r2(ly), pillW, pillH });
      edaEdges.push({ pts, label: linesOut.join(' '), lx: clampedLx, ly: r2(ly + 6) });
    } else {
      edaEdges.push({ pts, label: '', lx, ly });
    }
  });
  svg.push('</g>');

  // Module boxes
  const wrapSummary = (raw, maxW, fs = 7.6, maxLines = 2) => {
    const text = String(raw || '').trim();
    if (!text) return [];
    if (estTextW(text, fs) <= maxW) return [text];
    const linesOut = [];
    let cur = '';
    for (const ch of text) {
      if (estTextW(cur + ch, fs) <= maxW) {
        cur += ch;
      } else {
        if (linesOut.length + 1 >= maxLines) {
          while (cur.length > 1 && estTextW(`${cur}…`, fs) > maxW) cur = cur.slice(0, -1);
          linesOut.push(`${cur.trimEnd()}…`);
          cur = '';
          break;
        }
        // Prefer breaking after a clean delimiter near end of cur
        const splitIdx = Math.max(cur.lastIndexOf(' · '), cur.lastIndexOf(' + '), cur.lastIndexOf(' / '), cur.lastIndexOf('，'), cur.lastIndexOf(' '));
        if (splitIdx >= Math.floor(cur.length * 0.45)) {
          linesOut.push(cur.slice(0, splitIdx + 1).trimEnd());
          cur = (cur.slice(splitIdx + 1) + ch).trimStart();
        } else {
          linesOut.push(cur.trimEnd());
          cur = ch.trimStart();
        }
      }
    }
    if (cur.trim()) linesOut.push(cur.trim());
    return linesOut.slice(0, maxLines);
  };

  svg.push('<g data-native-id="layer:modules">');
  const edaNodes = [];
  for (const n of nodes.values()) {
    const m = n.mod;
    const isOff = n.offboard;
    const boxW = n.x1 - n.x0;
    const stroke = isOff ? '#64748B' : m.status === 'confirmed' ? '#1E3A5F' : '#B45309';
    const fill = isOff ? '#F8FAFC' : '#FFFFFF';
    const dash = isOff ? ' stroke-dasharray="5 3"' : '';
    svg.push(`<rect data-native-id="systemdiagram_node_${escXml(m.id)}" x="${n.x0}" y="${sy(n.y1)}" width="${r2(boxW)}" height="${r2(n.y1 - n.y0)}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.4"${dash}/>`);
    svg.push(`<text x="${n.cx}" y="${sy(n.y1 - 20)}" font-family="${font}" font-size="11" font-weight="bold" fill="#0F172A" text-anchor="middle">${escXml(m.name || m.id)}</text>`);
    const tag = isOff ? '板外模块' : `详图 P${m.pageNumber || 2} · ${m.id}`;
    svg.push(`<text x="${n.cx}" y="${sy(n.y1 - 36)}" font-family="${font}" font-size="8.2" fill="#475569" text-anchor="middle">${escXml(tag)}</text>`);
    const summaryLines = m.summary ? wrapSummary(m.summary, Math.max(80, boxW - 18), 7.6, 2) : [];
    summaryLines.forEach((sl, si) => {
      svg.push(`<text x="${n.cx}" y="${sy(n.y1 - 52 - si * 11)}" font-family="${font}" font-size="7.6" fill="#334155" text-anchor="middle">${escXml(sl)}</text>`);
    });
    const portsStartOffset = summaryLines.length > 1 ? 82 : 72;
    const ports = (m.ports || []).slice(0, 5);
    ports.forEach((pt, pi) => {
      const py = n.y1 - portsStartOffset - pi * 13.5;
      if (py > n.y0 + 10) {
        const pTxt = `${pt.name}${pt.voltageV ? ` · ${pt.voltageV}V` : ''}`;
        svg.push(`<text x="${n.cx}" y="${sy(py)}" font-family="${font}" font-size="7.4" fill="#64748B" text-anchor="middle">${escXml(pTxt)}</text>`);
      }
    });
    edaNodes.push({ x0: n.x0, y0: n.y0, x1: n.x1, y1: n.y1, offboard: isOff, title: m.name || m.id, tag, summary: summaryLines.join(' ') });
  }
  svg.push('</g>');

  // Connection pill labels drawn on top of edges/boxes with guaranteed padding
  svg.push('<g data-native-id="layer:connection-labels">');
  for (const lb of labelItems) {
    const rx = r2(lb.lx - lb.pillW / 2);
    const ry = r2(sy(lb.ly) - lb.pillH / 2);
    svg.push(`<rect data-native-id="systemdiagram_label_bg_${lb.idx}" x="${rx}" y="${ry}" width="${lb.pillW}" height="${lb.pillH}" rx="3" fill="#FFFCF8" stroke="#CBD5E1" stroke-width="0.7"/>`);
    const topTextY = sy(lb.ly) - ((lb.lines.length - 1) * labelLineH) / 2;
    lb.lines.forEach((lineTxt, li) => {
      svg.push(`<text x="${lb.lx}" y="${r2(topTextY + li * labelLineH)}" font-family="${font}" font-size="${labelFs}" fill="#1E3A5F" text-anchor="middle" dominant-baseline="central">${escXml(lineTxt)}</text>`);
    });
  }
  svg.push('</g>');

  svg.push(renderWatermark(W, H, watermark));
  svg.push('</svg>\n');

  const invokeJs = `// Auto-generated Page-1 System Block Diagram by scripts/sch-render-svg.mjs
const NODES = ${JSON.stringify(edaNodes, null, 2)};
const EDGES = ${JSON.stringify(edaEdges, null, 2)};
const TITLE = ${JSON.stringify(`${ir.meta?.name || 'System'} · 系统框图`)};
const W = ${W};
const H = ${H};
await eda.sch_PrimitiveText.create(W / 2, H - 36, TITLE, 0, '#1E293B', 'Microsoft YaHei', 18, true, false, false, 5);
for (const n of NODES) {
  await eda.sch_PrimitiveRectangle.create(n.x0, n.y1, n.x1 - n.x0, n.y1 - n.y0, 0, 0, n.offboard ? '#64748B' : '#1E3A5F', n.offboard ? '#F8FAFC' : '#FFFFFF', 1.4, n.offboard ? 1 : 0, null);
  const cx = (n.x0 + n.x1) / 2;
  await eda.sch_PrimitiveText.create(cx, n.y1 - 20, n.title, 0, '#0F172A', 'Microsoft YaHei', 11, true, false, false, 5);
  await eda.sch_PrimitiveText.create(cx, n.y1 - 38, n.tag, 0, '#475569', 'Microsoft YaHei', 8.5, false, false, false, 5);
  if (n.summary) await eda.sch_PrimitiveText.create(cx, n.y1 - 56, n.summary, 0, '#334155', 'Microsoft YaHei', 8, false, false, false, 5);
}
for (const e of EDGES) {
  for (let i = 0; i < e.pts.length - 1; i += 1) {
    await eda.sch_PrimitiveLine?.create?.(e.pts[i][0], e.pts[i][1], e.pts[i + 1][0], e.pts[i + 1][1], '#334155', 1.2, 0).catch?.(() => {});
  }
  if (e.label) await eda.sch_PrimitiveText.create(e.lx, e.ly, e.label, 0, '#1E3A5F', 'Microsoft YaHei', 8, false, false, false, 6);
}
await eda.sch_Document.save();
return { nodes: NODES.length, edges: EDGES.length };
`;

  return { svg: svg.join('\n'), invokeJs, nodeCount: edaNodes.length, edgeCount: edaEdges.length };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['help'].includes(k)) flags[k] = true;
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
    const cmd = positional[0];
    if (!cmd || flags.help) {
      console.log(`Usage:
  node scripts/sch-render-svg.mjs render <file.esch2> --out <out.svg> [--watermark "..."] [--highlight-file <audit.json>]
  node scripts/sch-render-svg.mjs system-diagram <design-ir.json> --out <page1.svg> [--sheet A4|A3] [--watermark "..."] [--emit-invoke <page1.js>]`);
      process.exit(0);
    }
    if (cmd === 'render') {
      let highlights = [];
      if (flags['highlight-file'] && fs.existsSync(flags['highlight-file'])) {
        const rep = JSON.parse(fs.readFileSync(flags['highlight-file'], 'utf8'));
        highlights = [
          ...(rep.findings?.blocker || []).map((f) => ({ ...f, severity: 'blocker' })),
          ...(rep.findings?.warning || []).map((f) => ({ ...f, severity: 'warning' })),
        ];
      }
      const svg = renderEsch2ToSvg(positional[1], { watermark: flags.watermark || '', highlights });
      if (flags.out) {
        fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
        fs.writeFileSync(path.resolve(flags.out), svg, 'utf8');
        console.log(`Rendered SVG -> ${path.resolve(flags.out)} (${svg.length} bytes)`);
      } else {
        process.stdout.write(svg);
      }
    } else if (cmd === 'system-diagram') {
      const ir = JSON.parse(fs.readFileSync(path.resolve(positional[1]), 'utf8').replace(/^\uFEFF/, ''));
      const res = compileSystemDiagram(ir, { sheetSize: flags.sheet || 'A4', watermark: flags.watermark || '' });
      if (flags.out) {
        fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
        fs.writeFileSync(path.resolve(flags.out), res.svg, 'utf8');
        console.log(`Compiled system diagram SVG -> ${path.resolve(flags.out)} (${res.nodeCount} nodes, ${res.edgeCount} edges)`);
      }
      if (flags['emit-invoke']) {
        fs.mkdirSync(path.dirname(path.resolve(flags['emit-invoke'])), { recursive: true });
        fs.writeFileSync(path.resolve(flags['emit-invoke']), res.invokeJs, 'utf8');
        console.log(`Emitted invoke JS -> ${path.resolve(flags['emit-invoke'])}`);
      }
      if (!flags.out && !flags['emit-invoke']) process.stdout.write(res.svg);
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
  } catch (err) {
    console.error(`[sch-render-svg] ${err.message}`);
    process.exit(1);
  }
}
