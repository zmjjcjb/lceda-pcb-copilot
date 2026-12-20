import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditProject, formatMarkdownReport } from '../scripts/eprj3-audit.mjs';
import { evaluatePcbCraft } from '../scripts/pcb-craft-score.mjs';
import { ellipseToOvalMaxBloat, expandEdaPath, loadPcbModel, pointsBBox, sdfEllipseLocal, sdfOvalLocal } from '../scripts/pcb-model.mjs';

const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

// 1. Verify exact ellipse SDF & conservative OVAL superset property
assert.ok(sdfEllipseLocal(0, 0, 30, 15) < 0, 'origin inside ellipse');
assert.ok(Math.abs(sdfEllipseLocal(30, 0, 30, 15)) < 1e-6, 'major vertex on boundary');
assert.ok(Math.abs(sdfEllipseLocal(0, 15, 30, 15)) < 1e-6, 'minor vertex on boundary');
assert.ok(Math.abs(sdfEllipseLocal(40, 0, 30, 15) - 10) < 1e-6, 'distance outside major axis');
assert.equal(ellipseToOvalMaxBloat(60, 60), 0, 'circle bloat is 0');
const bloat = ellipseToOvalMaxBloat(60, 30);
assert.ok(bloat > 1 && bloat < 5, `expected realistic bloat for 60x30 ellipse, got ${bloat}`);
const pourRect = pointsBBox(expandEdaPath(['R', 20, 1358, 1685, 1338, 0, 50]));
assert.deepEqual(pourRect, { minX: 20, minY: 20, maxX: 1705, maxY: 1358 }, 'R paths use top-left Y and extend downward in PCB coordinates');
// Every point inside ellipse must also be inside OVAL of same (w,h)
for (let deg = 0; deg <= 90; deg += 5) {
  const rad = (deg * Math.PI) / 180;
  const x = 30 * Math.cos(rad);
  const y = 15 * Math.sin(rad);
  assert.ok(sdfOvalLocal(x, y, 60, 30) <= 1e-4, `OVAL must strictly enclose ellipse at ${deg} deg`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-pcb-audit-'));
try {
  // 2. Clean 4-layer synthetic board with proper GND plane, diff pair, connected nets, no false positives
  const cleanDir = path.join(tmpRoot, 'clean4l');
  fs.mkdirSync(path.join(cleanDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(cleanDir, 'clean4l.eprj3'), '{}');
  const cleanLines = [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_ic' }),
    rec({ type: 'META', id: 'META' }, { title: 'MCU_QFN' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -40, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 40, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p3' }, { num: '3', layerId: 1, centerX: 0, centerY: 40, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p4' }, { num: '4', layerId: 12, centerX: 0, centerY: -40, defaultPad: { padType: 'ELLIPSE', width: 30, height: 30 }, hole: { holeType: 'ROUND', width: 14, height: 14 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_c' }),
    rec({ type: 'META', id: 'META' }, { title: 'C0402' }),
    rec({ type: 'PAD', id: 'c1' }, { num: '1', layerId: 1, centerX: -15, centerY: 0, defaultPad: { padType: 'RECT', width: 16, height: 16 } }),
    rec({ type: 'PAD', id: 'c2' }, { num: '2', layerId: 12, centerX: 15, centerY: 0, defaultPad: { padType: 'ELLIPSE', width: 24, height: 24 }, hole: { holeType: 'ROUND', width: 12, height: 12 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Clean4L' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerType: 'PLANE', layerName: 'Inner1', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",16]' }, { layerType: 'SIGNAL', layerName: 'Inner2', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    // Notice LAYER_PHYS.material is "" on copper layers (real JLCEDA Pro format!)
    rec({ type: 'LAYER_PHYS', id: '["LAYER_PHYS",1]' }, { material: '', thickness: 1.378 }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, width: 6, path: [0, 0, 'L', 1000, 0, 1000, 1000, 0, 1000, 0, 0] }),
    rec({ type: 'LAYER_FILL', id: '["LAYER_FILL",15]' }, { fill: [{ netName: 'GND', layerId: 15, path: [[10, 10, 'L', 990, 10, 990, 990, 10, 990, 10, 10]] }] }),
    rec({ type: 'COMPONENT', id: 'u1' }, { x: 400, y: 500, layerId: 1, angle: 0, locked: true }),
    rec({ type: 'ATTR', id: 'u1d' }, { parentId: 'u1', key: 'Designator', value: 'U1', valueVisible: true, x: 400, y: 600, layerId: 3, fontSize: 30, strokeWidth: 5, origin: 'CENTER_BOTTOM' }),
    rec({ type: 'ATTR', id: 'u1f' }, { parentId: 'u1', key: 'Footprint', value: 'fp_ic' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","1","p1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","4","p4"]' }, { padNet: 'GND' }),
    // Decoupling cap right next to U1.1 (360,500 vs 310,500 -> ~32 mil = 0.8 mm edge-to-edge)
    rec({ type: 'COMPONENT', id: 'cap1' }, { x: 295, y: 500, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c1d' }, { parentId: 'cap1', key: 'Designator', value: 'C1', valueVisible: false }),
    rec({ type: 'ATTR', id: 'c1f' }, { parentId: 'cap1', key: 'Footprint', value: 'fp_c' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","cap1","1","c1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","cap1","2","c2"]' }, { padNet: 'GND' }),
    // Approach C1.1 from below so the 3V3 trace does not pass through C1.2.
    rec({ type: 'LINE', id: 'l1a' }, { netName: '3V3', layerId: 1, startX: 360, startY: 500, endX: 360, endY: 560, width: 16 }),
    rec({ type: 'LINE', id: 'l1b' }, { netName: '3V3', layerId: 1, startX: 360, startY: 560, endX: 280, endY: 560, width: 16 }),
    rec({ type: 'LINE', id: 'l1c' }, { netName: '3V3', layerId: 1, startX: 280, startY: 560, endX: 280, endY: 500, width: 16 }),
    rec({ type: 'VIA', id: 'v1' }, { netName: 'GND', centerX: 310, centerY: 450, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' }),
  ].join('\n');
  fs.writeFileSync(path.join(cleanDir, 'pcb', 'clean.epcb2'), cleanLines);
  fs.writeFileSync(path.join(cleanDir, 'pcb', 'PCB1.epcb2'), rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'empty' }));

  const selected = loadPcbModel(cleanDir);
  assert.equal(selected.file, 'clean.epcb2', 'directory loading must ignore empty historical PCB files');

  const rClean = auditProject(cleanDir);
  assert.equal(rClean.counts.blocker, 0, `expected 0 blockers on clean4l: ${JSON.stringify(rClean.findings.blocker)}`);
  assert.equal(rClean.pcbs[0].copperLayers, 4, 'must detect 4 copper layers from LAYER records');
  assert.equal(rClean.pcbs[0].metrics.unroutedBreaks, 0, '3V3 & GND must be connected');
  assert.equal(rClean.pcbs[0].metrics.oblongEllipsePadCount, 0);

  // 3. Dirty board firing all new deep PCB rules
  const dirtyDir = path.join(tmpRoot, 'dirty');
  fs.mkdirSync(path.join(dirtyDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(dirtyDir, 'dirty.eprj3'), '{}');
  const dirtyLines = [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_ic' }),
    rec({ type: 'META', id: 'META' }, { title: 'MCU_QFN' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: 0, centerY: 0, defaultPad: { padType: 'RECT', width: 40, height: 40 } }),
    rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 60, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p3' }, { num: '3', layerId: 1, centerX: 120, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p4' }, { num: '4', layerId: 1, centerX: 180, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_c' }),
    rec({ type: 'META', id: 'META' }, { title: 'C0603' }),
    rec({ type: 'PAD', id: 'c1' }, { num: '1', layerId: 1, centerX: -15, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'c2' }, { num: '2', layerId: 1, centerX: 15, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_hdr' }),
    rec({ type: 'META', id: 'META' }, { title: 'HDR_1x2' }),
    rec({ type: 'PAD', id: 'h1' }, { num: '1', layerId: 12, centerX: 0, centerY: 0, defaultPad: { padType: 'ELLIPSE', width: 80, height: 50 }, hole: { holeType: 'ROUND', width: 39, height: 39 } }),
    rec({ type: 'PAD', id: 'h2' }, { num: '2', layerId: 12, centerX: 100, centerY: 0, defaultPad: { padType: 'ELLIPSE', width: 80, height: 50 }, hole: { holeType: 'ROUND', width: 39, height: 39 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb2' }),
    rec({ type: 'META', id: 'META' }, { title: 'Dirty' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, width: 6, path: [0, 0, 'L', 1000, 0, 1000, 1000, 0, 1000, 0, 0] }),
    // U1 inside board
    rec({ type: 'COMPONENT', id: 'u1' }, { x: 200, y: 500, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'u1d' }, { parentId: 'u1', key: 'Designator', value: 'U1', valueVisible: true, x: 200, y: 500, layerId: 3, fontSize: 16, strokeWidth: 3, origin: 'CENTER_MIDDLE' }),
    rec({ type: 'ATTR', id: 'u1f' }, { parentId: 'u1', key: 'Footprint', value: 'fp_ic' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","1","p1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","2","p2"]' }, { padNet: 'OSC_IN' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","3","p3"]' }, { padNet: 'USB_DP' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","4","p4"]' }, { padNet: 'USB_DM' }),
    // C1 overlapping U1.1 AND far away C2 for decoupling check
    rec({ type: 'COMPONENT', id: 'c1' }, { x: 215, y: 500, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c1d' }, { parentId: 'c1', key: 'Designator', value: 'C1' }),
    rec({ type: 'ATTR', id: 'c1f' }, { parentId: 'c1', key: 'Footprint', value: 'fp_c' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c1","1","c1"]' }, { padNet: 'SIG_SHORT' }),
    rec({ type: 'COMPONENT', id: 'c2' }, { x: 800, y: 800, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c2d' }, { parentId: 'c2', key: 'Designator', value: 'C2' }),
    rec({ type: 'ATTR', id: 'c2f' }, { parentId: 'c2', key: 'Footprint', value: 'fp_c' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c2","1","c1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c2","2","c2"]' }, { padNet: 'GND' }),
    // Crystal Y1 far from U1 (> 5 mm = 197 mil)
    rec({ type: 'COMPONENT', id: 'y1' }, { x: 700, y: 500, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'y1d' }, { parentId: 'y1', key: 'Designator', value: 'Y1' }),
    rec({ type: 'ATTR', id: 'y1f' }, { parentId: 'y1', key: 'Footprint', value: 'fp_c' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","y1","1","c1"]' }, { padNet: 'OSC_IN' }),
    // Header J2 with oblong ELLIPSE pads (one outside board!)
    rec({ type: 'COMPONENT', id: 'j2' }, { x: 960, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'j2d' }, { parentId: 'j2', key: 'Designator', value: 'J2' }),
    rec({ type: 'ATTR', id: 'j2f' }, { parentId: 'j2', key: 'Footprint', value: 'fp_hdr' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","j2","1","h1"]' }, { padNet: 'USB_DP' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","j2","2","h2"]' }, { padNet: 'USB_DM' }),
    // Thin power trace + acute angle + dangling track + diff-pair skew + copper near edge
    rec({ type: 'LINE', id: 'lp' }, { netName: '3V3', layerId: 1, startX: 200, startY: 500, endX: 300, endY: 500, width: 6 }),
    rec({ type: 'LINE', id: 'la1' }, { netName: 'OSC_IN', layerId: 1, startX: 260, startY: 500, endX: 400, endY: 500, width: 6 }),
    rec({ type: 'LINE', id: 'la2' }, { netName: 'OSC_IN', layerId: 1, startX: 400, startY: 500, endX: 350, endY: 520, width: 6 }), // acute & dangling!
    rec({ type: 'LINE', id: 'ldp' }, { netName: 'USB_DP', layerId: 1, startX: 320, startY: 500, endX: 320, endY: 200, width: 6 }),
    rec({ type: 'LINE', id: 'ldm' }, { netName: 'USB_DM', layerId: 1, startX: 380, startY: 500, endX: 380, endY: 420, width: 6 }),
    rec({ type: 'LINE', id: 'ledge' }, { netName: 'EDGE', layerId: 1, startX: 50, startY: 4, endX: 150, endY: 4, width: 6 }),
    // Via-in-pad on U1.1 + overlapping different-net vias
    rec({ type: 'VIA', id: 'vip' }, { netName: '3V3', centerX: 200, centerY: 500, holeDiameter: 12, viaDiameter: 24 }),
    rec({ type: 'VIA', id: 'vs1' }, { netName: 'NETA', centerX: 500, centerY: 200, holeDiameter: 12, viaDiameter: 24 }),
    rec({ type: 'VIA', id: 'vs2' }, { netName: 'NETB', centerX: 505, centerY: 200, holeDiameter: 12, viaDiameter: 24 }),
  ].join('\n');
  fs.writeFileSync(path.join(dirtyDir, 'pcb', 'dirty.epcb2'), dirtyLines);

  const rDirty = auditProject(dirtyDir);
  const rules = new Set([
    ...rDirty.findings.blocker.map((f) => f.rule),
    ...rDirty.findings.warning.map((f) => f.rule),
    ...rDirty.findings.info.map((f) => f.rule),
  ]);
  for (const expected of [
    'pcb.conn.unrouted',
    'pcb.place.pad-overlap',
    'pcb.place.out-of-bounds',
    'pcb.dfm.copper-to-edge',
    'pcb.dfm.via-in-pad',
    'pcb.dfm.overlapping-via',
    'pcb.dfm.silk-over-pad',
    'pcb.dfm.silk-size',
    'pcb.dfm.acute-angle',
    'pcb.dfm.dangling-track',
    'pcb.dfm.power-width',
    'pcb.conn.copper-clearance',
    'pcb.emc.decoupling-distance',
    'pcb.emc.crystal-distance',
    'pcb.emc.diffpair-skew',
    'pcb.route.oblong-ellipse-pads',
  ]) {
    assert.ok(rules.has(expected), `Expected rule "${expected}" to fire; got: ${[...rules].join(', ')}`);
  }
  assert.equal(rDirty.pcbs[0].metrics.oblongEllipsePadCount, 2);

  // 3b. Verify segmentPadGap bbox margin catches tracks passing 2 mil outside a different-net pad bbox
  const gapDir = path.join(tmpRoot, 'padgap');
  fs.mkdirSync(path.join(gapDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(gapDir, 'padgap.eprj3'), '{}');
  const gapLines = [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_sq' }),
    rec({ type: 'META', id: 'META' }, { title: 'SQ' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: 0, centerY: 0, defaultPad: { padType: 'RECT', width: 40, height: 40 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcbg' }),
    rec({ type: 'META', id: 'META' }, { title: 'PadGap' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec({ type: 'RULE', id: '["RULE","CLEARANCE"]' }, { clearanceMil: 5 }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, width: 6, path: [0, 0, 'L', 500, 0, 500, 500, 0, 500, 0, 0] }),
    rec({ type: 'COMPONENT', id: 'u1' }, { x: 200, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'u1d' }, { parentId: 'u1', key: 'Designator', value: 'U1' }),
    rec({ type: 'ATTR', id: 'u1f' }, { parentId: 'u1', key: 'Footprint', value: 'fp_sq' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1","1","p1"]' }, { padNet: 'NET_A' }),
    // Pad occupies x in [180,220], y in [180,220]; 6 mil track at y=225 leaves edge clearance = 225 - 3 - 220 = 2 mil < 5 mil
    rec({ type: 'LINE', id: 'lg1' }, { netName: 'NET_B', layerId: 1, startX: 100, startY: 225, endX: 300, endY: 225, width: 6 }),
  ].join('\n');
  fs.writeFileSync(path.join(gapDir, 'pcb', 'padgap.epcb2'), gapLines);
  const rGap = auditProject(gapDir);
  assert.ok(
    rGap.findings.blocker.some((f) => f.rule === 'pcb.conn.copper-clearance' && f.message.includes('NET_B') && f.message.includes('NET_A')),
    `expected copper-clearance blocker for 2 mil track-to-pad gap, got: ${JSON.stringify(rGap.findings.blocker)}`,
  );

  // 4. Baseline diff detecting moved locked component
  const movedDir = path.join(tmpRoot, 'moved');
  fs.mkdirSync(path.join(movedDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(movedDir, 'moved.eprj3'), '{}');
  fs.writeFileSync(
    path.join(movedDir, 'pcb', 'clean.epcb2'),
    cleanLines.replace('"id":"u1"}||{"x":400,"y":500', '"id":"u1"}||{"x":450,"y":500'),
  );
  const rDiff = auditProject(movedDir, { baselinePath: cleanDir });
  assert.ok(rDiff.diff.pcb);
  assert.equal(rDiff.diff.pcb.lockedMoved.length, 1);
  assert.ok(rDiff.findings.blocker.some((f) => f.rule === 'pcb.diff.locked-moved'));
  assert.ok(formatMarkdownReport(rDiff).includes('PCB Delta'));

  // 5. Same-net BOM pad overlap + component body overlap + pad crowding + diff-net pad clearance + false-positive guards
  const placeDir = path.join(tmpRoot, 'place-collision');
  fs.mkdirSync(path.join(placeDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(placeDir, 'place-collision.eprj3'), '{}');
  const placeLines = [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_cap' }),
    rec({ type: 'META', id: 'META' }, { title: 'C0603' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -30, centerY: 0, defaultPad: { padType: 'RECT', width: 32, height: 34 } }),
    rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 30, centerY: 0, defaultPad: { padType: 'RECT', width: 32, height: 34 } }),
    rec({ type: 'POLY', id: 'silk1' }, { layerId: 3, width: 5, path: [-50, -24, 'L', 50, -24, 50, 24, -50, 24, -50, -24] }),
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_res' }),
    rec({ type: 'META', id: 'META' }, { title: 'R0603' }),
    rec({ type: 'PAD', id: 'r1' }, { num: '1', layerId: 1, centerX: -20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'r2' }, { num: '2', layerId: 1, centerX: 20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_sock8' }),
    rec({ type: 'META', id: 'META' }, { title: 'DIP8_WIDE' }),
    rec({ type: 'PAD', id: 's1' }, { num: '1', layerId: 12, centerX: -150, centerY: -100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's2' }, { num: '2', layerId: 12, centerX: -50, centerY: -100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's3' }, { num: '3', layerId: 12, centerX: 50, centerY: -100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's4' }, { num: '4', layerId: 12, centerX: 150, centerY: -100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's5' }, { num: '5', layerId: 12, centerX: 150, centerY: 100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's6' }, { num: '6', layerId: 12, centerX: 50, centerY: 100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's7' }, { num: '7', layerId: 12, centerX: -50, centerY: 100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 's8' }, { num: '8', layerId: 12, centerX: -150, centerY: 100, defaultPad: { padType: 'ELLIPSE', width: 40, height: 40 }, hole: { holeType: 'ROUND', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb_place' }),
    rec({ type: 'META', id: 'META' }, { title: 'PlaceCollision' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec({ type: 'RULE', id: '["RULE","CLEARANCE"]' }, { clearanceMil: 5 }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, width: 6, path: [0, 0, 'L', 1400, 0, 1400, 1000, 0, 1000, 0, 0] }),
    // (1) Same-net BOM pad overlap + body overlap: C2 & C3 sharing 3V3 / GND
    rec({ type: 'COMPONENT', id: 'c2' }, { x: 200, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c2d' }, { parentId: 'c2', key: 'Designator', value: 'C2' }),
    rec({ type: 'ATTR', id: 'c2f' }, { parentId: 'c2', key: 'Footprint', value: 'fp_cap' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c2","1","p1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c2","2","p2"]' }, { padNet: 'GND' }),
    rec({ type: 'COMPONENT', id: 'c3' }, { x: 200, y: 224, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c3d' }, { parentId: 'c3', key: 'Designator', value: 'C3' }),
    rec({ type: 'ATTR', id: 'c3f' }, { parentId: 'c3', key: 'Footprint', value: 'fp_cap' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c3","1","p1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c3","2","p2"]' }, { padNet: 'GND' }),
    // (2) Tight same-net BOM pad spacing: U1.2 (3V3) 3 mil below C2.1 (y=200-17=183 -> U1.2 maxY=180, centerY=163)
    rec({ type: 'COMPONENT', id: 'u1c' }, { x: 200, y: 163, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'u1cd' }, { parentId: 'u1c', key: 'Designator', value: 'U1' }),
    rec({ type: 'ATTR', id: 'u1cf' }, { parentId: 'u1c', key: 'Footprint', value: 'fp_cap' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1c","1","p1"]' }, { padNet: '3V3' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","u1c","2","p2"]' }, { padNet: 'GND' }),
    // (3) Tight diff-net pad clearance: R1.2 (x=220..240? centered 600 -> pad2 x=610..630) vs R2.1 (x=632..652, gap = 2 mil < 5 mil)
    rec({ type: 'COMPONENT', id: 'r1c' }, { x: 600, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'r1cd' }, { parentId: 'r1c', key: 'Designator', value: 'R1' }),
    rec({ type: 'ATTR', id: 'r1cf' }, { parentId: 'r1c', key: 'Footprint', value: 'fp_res' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","r1c","1","r1"]' }, { padNet: 'SIG_1' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","r1c","2","r2"]' }, { padNet: 'NET_X' }),
    rec({ type: 'COMPONENT', id: 'r2c' }, { x: 662, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'r2cd' }, { parentId: 'r2c', key: 'Designator', value: 'R2' }),
    rec({ type: 'ATTR', id: 'r2cf' }, { parentId: 'r2c', key: 'Footprint', value: 'fp_res' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","r2c","1","r1"]' }, { padNet: 'NET_Y' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","r2c","2","r2"]' }, { padNet: 'SIG_2' }),
    // (4) False-positive guard 1: DNP alternate footprint (Add into BOM = no) sharing same-net pads with C4
    rec({ type: 'COMPONENT', id: 'c4' }, { x: 1000, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c4d' }, { parentId: 'c4', key: 'Designator', value: 'C4' }),
    rec({ type: 'ATTR', id: 'c4f' }, { parentId: 'c4', key: 'Footprint', value: 'fp_cap' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c4","1","p1"]' }, { padNet: 'VCC' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c4","2","p2"]' }, { padNet: 'VSS' }),
    rec({ type: 'COMPONENT', id: 'c4dnp' }, { x: 1000, y: 200, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c4dnpd' }, { parentId: 'c4dnp', key: 'Designator', value: 'C4_ALT' }),
    rec({ type: 'ATTR', id: 'c4dnpf' }, { parentId: 'c4dnp', key: 'Footprint', value: 'fp_cap' }),
    rec({ type: 'ATTR', id: 'c4dnpb' }, { parentId: 'c4dnp', key: 'Add into BOM', value: 'no' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c4dnp","1","p1"]' }, { padNet: 'VCC' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","c4dnp","2","p2"]' }, { padNet: 'VSS' }),
    // (5) False-positive guard 2: hollow 8-pin TH socket with SMD cap C5 centered inside (pad gap > 40 mil)
    rec({ type: 'COMPONENT', id: 'j1s' }, { x: 500, y: 650, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'j1sd' }, { parentId: 'j1s', key: 'Designator', value: 'J1' }),
    rec({ type: 'ATTR', id: 'j1sf' }, { parentId: 'j1s', key: 'Footprint', value: 'fp_sock8' }),
    rec({ type: 'COMPONENT', id: 'c5in' }, { x: 500, y: 650, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'c5ind' }, { parentId: 'c5in', key: 'Designator', value: 'C5' }),
    rec({ type: 'ATTR', id: 'c5inf' }, { parentId: 'c5in', key: 'Footprint', value: 'fp_res' }),
  ].join('\n');
  fs.writeFileSync(path.join(placeDir, 'pcb', 'place-collision.epcb2'), placeLines);
  const rPlace = auditProject(placeDir);
  assert.ok(
    rPlace.findings.blocker.some((f) => f.rule === 'pcb.place.pad-overlap' && f.message.includes('C2.') && f.message.includes('C3.') && f.message.includes('same-net')),
    `expected same-net BOM pad-overlap blocker for C2/C3: ${JSON.stringify(rPlace.findings.blocker)}`,
  );
  assert.ok(
    rPlace.findings.blocker.some((f) => f.rule === 'pcb.place.comp-overlap' && f.message.includes('C2') && f.message.includes('C3')),
    `expected comp-overlap blocker for C2/C3: ${JSON.stringify(rPlace.findings.blocker)}`,
  );
  assert.ok(
    rPlace.findings.warning.some((f) => f.rule === 'pcb.place.pad-crowding' && f.message.includes('C2.') && f.message.includes('U1.')),
    `expected pad-crowding warning for U1/C2 3 mil gap: ${JSON.stringify(rPlace.findings.warning)}`,
  );
  assert.ok(
    rPlace.findings.blocker.some((f) => f.rule === 'pcb.place.pad-clearance' && f.message.includes('R1.2') && f.message.includes('R2.1')),
    `expected pad-clearance blocker for R1.2/R2.1 2 mil gap: ${JSON.stringify(rPlace.findings.blocker)}`,
  );
  // DNP false-positive guard
  assert.ok(
    !rPlace.findings.blocker.some((f) => (f.rule === 'pcb.place.pad-overlap' || f.rule === 'pcb.place.comp-overlap') && f.message.includes('C4_ALT')),
    `DNP alternate footprint C4_ALT must not trigger overlap blockers: ${JSON.stringify(rPlace.findings.blocker)}`,
  );
  // Hollow socket false-positive guard
  assert.ok(
    !rPlace.findings.blocker.some((f) => f.rule === 'pcb.place.comp-overlap' && f.message.includes('J1') && f.message.includes('C5')),
    `SMD cap C5 cleanly inside hollow DIP8 socket J1 must not trigger comp-overlap: ${JSON.stringify(rPlace.findings.blocker)}`,
  );
  const placeCraft = evaluatePcbCraft(loadPcbModel(placeDir), { profile: 'hand-solder' });
  assert.equal(placeCraft.blocked, true, 'placement collision board must be blocked in craft score');
  assert.equal(placeCraft.effectiveGrade, 'F (BLOCKED)');
  assert.ok(
    placeCraft.dimensions.solderability.deductions.some((d) => d.rule === 'craft.solder.pad-crowding'),
    `expected craft.solder.pad-crowding deduction: ${JSON.stringify(placeCraft.dimensions.solderability.deductions)}`,
  );

  console.log('ALL_PCB_AUDIT_TESTS_PASSED', { dirtyRules: rules.size, bloat60x30: bloat });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
