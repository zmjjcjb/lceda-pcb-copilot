import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluatePcbCraft, formatCraftMarkdown } from '../scripts/pcb-craft-score.mjs';
import { loadPcbModel } from '../scripts/pcb-model.mjs';

const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-pcb-craft-'));

try {
  // 1. Master-grade clean 4L board
  const goodPath = path.join(tmpRoot, 'good.epcb2');
  fs.writeFileSync(
    goodPath,
    [
      rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_r0603' }),
      rec({ type: 'META', id: 'META' }, { title: 'R0603' }),
      rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -32, centerY: 0, defaultPad: { padType: 'RECT', width: 32, height: 36 } }),
      rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 32, centerY: 0, defaultPad: { padType: 'RECT', width: 32, height: 36 } }),
      rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_mh' }),
      rec({ type: 'META', id: 'META' }, { title: 'MountingHole_2.2mm_M2' }),
      rec({ type: 'PAD', id: 'm1' }, { num: '', layerId: 12, centerX: 0, centerY: 0, plated: false, defaultPad: { padType: 'ELLIPSE', width: 86.6, height: 86.6 }, hole: { holeType: 'ROUND', width: 86.6, height: 86.6 } }),
      rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb_good' }),
      rec({ type: 'META', id: 'META' }, { title: 'MasterBoard' }),
      rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
      rec({ type: 'LAYER', id: '["LAYER",15]' }, { layerType: 'PLANE', layerName: 'Inner1', use: true }),
      rec({ type: 'LAYER', id: '["LAYER",16]' }, { layerType: 'PLANE', layerName: 'Inner2', use: true }),
      rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bot', use: true }),
      rec({ type: 'RULE', id: '["RULE","COPPER","copperRegion"]' }, { ruleState: 'DEFAULT', ruleContext: { sglPad: { content: [{ connType: 'DIVERGENCE' }] }, mulPad: { content: [{ connType: 'DIVERGENCE' }] } } }),
      rec({ type: 'RULE', id: '["RULE","SOLDER","solderMaskExpansion"]' }, { ruleState: 'DEFAULT', ruleContext: { viaTopExpan: -1000, viaBotExpan: -1000 } }),
      // Rounded-ish 8-vertex chamfered outline
      rec({ type: 'POLY', id: 'out' }, { layerId: 11, width: 6, path: [60, 0, 'L', 940, 0, 1000, 60, 1000, 740, 940, 800, 60, 800, 0, 740, 0, 60, 60, 0] }),
      rec({ type: 'LAYER_FILL', id: '["LAYER_FILL",15]' }, { fill: [{ netName: 'GND', layerId: 15, path: [[10, 10, 'L', 990, 10, 990, 790, 10, 790, 10, 10]] }] }),
      rec({ type: 'COMPONENT', id: 'h1' }, { x: 100, y: 100, layerId: 1, angle: 0, locked: true }),
      rec({ type: 'ATTR', id: 'h1d' }, { parentId: 'h1', key: 'Designator', value: 'H1', valueVisible: false }),
      rec({ type: 'ATTR', id: 'h1f' }, { parentId: 'h1', key: 'Footprint', value: 'fp_mh' }),
      rec({ type: 'COMPONENT', id: 'r1' }, { x: 350, y: 400, layerId: 1, angle: 0 }),
      rec({ type: 'ATTR', id: 'r1d' }, { parentId: 'r1', key: 'Designator', value: 'R1', valueVisible: true, x: 350, y: 450, layerId: 3, fontSize: 34, strokeWidth: 6, angle: 0, origin: 'CENTER_BOTTOM' }),
      rec({ type: 'ATTR', id: 'r1f' }, { parentId: 'r1', key: 'Footprint', value: 'fp_r0603' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r1","1","p1"]' }, { padNet: 'SIG' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r1","2","p2"]' }, { padNet: 'GND' }),
      rec({ type: 'COMPONENT', id: 'r2' }, { x: 650, y: 400, layerId: 1, angle: 0 }),
      rec({ type: 'ATTR', id: 'r2d' }, { parentId: 'r2', key: 'Designator', value: 'R2', valueVisible: true, x: 650, y: 450, layerId: 3, fontSize: 34, strokeWidth: 6, angle: 0, origin: 'CENTER_BOTTOM' }),
      rec({ type: 'ATTR', id: 'r2f' }, { parentId: 'r2', key: 'Footprint', value: 'fp_r0603' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r2","1","p1"]' }, { padNet: 'SIG' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r2","2","p2"]' }, { padNet: 'GND' }),
      // Clean straight pad exit -> 45° -> horizontal -> 45° -> straight pad exit
      rec({ type: 'LINE', id: 'l1' }, { netName: 'SIG', layerId: 1, startX: 318, startY: 400, endX: 290, endY: 400, width: 10 }),
      rec({ type: 'LINE', id: 'l2' }, { netName: 'SIG', layerId: 1, startX: 290, startY: 400, endX: 240, endY: 350, width: 10 }),
      rec({ type: 'LINE', id: 'l3' }, { netName: 'SIG', layerId: 1, startX: 240, startY: 350, endX: 540, endY: 350, width: 10 }),
      rec({ type: 'LINE', id: 'l4' }, { netName: 'SIG', layerId: 1, startX: 540, startY: 350, endX: 590, endY: 400, width: 10 }),
      rec({ type: 'LINE', id: 'l5' }, { netName: 'SIG', layerId: 1, startX: 590, startY: 400, endX: 618, endY: 400, width: 10 }),
      // Matching-width GND stub to stitching vias (no tombstoning asymmetry!)
      rec({ type: 'LINE', id: 'lg1' }, { netName: 'GND', layerId: 1, startX: 382, startY: 400, endX: 430, endY: 400, width: 10 }),
      rec({ type: 'VIA', id: 'vg1' }, { netName: 'GND', centerX: 430, centerY: 400, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' }),
      rec({ type: 'LINE', id: 'lg2' }, { netName: 'GND', layerId: 1, startX: 682, startY: 400, endX: 730, endY: 400, width: 10 }),
      rec({ type: 'VIA', id: 'vg2' }, { netName: 'GND', centerX: 730, centerY: 400, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' }),
      rec({ type: 'STRING', id: 's1' }, { layerId: 3, text: 'MasterBoard v1.0', x: 500, y: 700, fontSize: 40, strokeWidth: 6, angle: 0, origin: 'CENTER_MIDDLE' }),
    ].join('\n'),
  );

  const gModel = loadPcbModel(goodPath);
  const gBal = evaluatePcbCraft(gModel, { profile: 'balanced' });
  assert.equal(gBal.blocked, false, `expected unblocked: ${JSON.stringify(gBal.blocking)}`);
  assert.ok(gBal.score >= 95, `expected MasterBoard >= 95, got ${gBal.score}: ${JSON.stringify(gBal.topFixes)}`);
  assert.equal(gBal.effectiveGrade, 'S');
  const gMd = formatCraftMarkdown(gBal);
  assert.ok(gMd.includes('PCB 大师工艺评分报告'));

  // 2. Poorly crafted 2L board hitting key craft rules across all 6 dimensions
  const badPath = path.join(tmpRoot, 'bad.epcb2');
  fs.writeFileSync(
    badPath,
    [
      rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_r0402' }),
      rec({ type: 'META', id: 'META' }, { title: 'R0402' }),
      rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 22 } }),
      rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 22 } }),
      rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_mh' }),
      rec({ type: 'META', id: 'META' }, { title: 'MountingHole_3.2mm_M3' }),
      rec({ type: 'PAD', id: 'm1' }, { num: '', layerId: 12, centerX: 0, centerY: 0, plated: false, defaultPad: { padType: 'ELLIPSE', width: 126, height: 126 }, hole: { holeType: 'ROUND', width: 126, height: 126 } }),
      rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb_bad' }),
      rec({ type: 'META', id: 'META' }, { title: 'Messy2L' }),
      rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
      rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bot', use: true }),
      rec({ type: 'RULE', id: '["RULE","COPPER","copperRegion"]' }, { ruleState: 'DEFAULT', ruleContext: { sglPad: { content: [{ connType: 'DIRECT' }] } } }),
      rec({ type: 'RULE', id: '["RULE","SOLDER","solderMaskExpansion"]' }, { ruleState: 'DEFAULT', ruleContext: { viaTopExpan: 2 } }),
      // Sharp 90-deg 4-corner rectangle
      rec({ type: 'POLY', id: 'out' }, { layerId: 11, width: 6, path: [0, 0, 'L', 1000, 0, 1000, 800, 0, 800, 0, 0] }),
      rec({ type: 'COMPONENT', id: 'h1' }, { x: 120, y: 120, layerId: 1, angle: 0 }),
      rec({ type: 'ATTR', id: 'h1d' }, { parentId: 'h1', key: 'Designator', value: 'H1', valueVisible: false }),
      rec({ type: 'ATTR', id: 'h1f' }, { parentId: 'h1', key: 'Footprint', value: 'fp_mh' }),
      // R1 (0402) sitting right inside M3 screw-head keepout (122 mil radius), with asymmetric trace widths
      rec({ type: 'COMPONENT', id: 'r1' }, { x: 200, y: 120, layerId: 1, angle: 0 }),
      rec({ type: 'ATTR', id: 'r1d' }, { parentId: 'r1', key: 'Designator', value: 'R1', valueVisible: true, x: 200, y: 180, layerId: 3, fontSize: 22, strokeWidth: 4, angle: 180, origin: 'CENTER_BOTTOM' }),
      rec({ type: 'ATTR', id: 'r1f' }, { parentId: 'r1', key: 'Footprint', value: 'fp_r0402' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r1","1","p1"]' }, { padNet: 'A' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","r1","2","p2"]' }, { padNet: 'B' }),
      // R2 stray on Bottom layer with odd 37-deg rotation
      rec({ type: 'COMPONENT', id: 'r2' }, { x: 500, y: 400, layerId: 2, angle: 37 }),
      rec({ type: 'ATTR', id: 'r2d' }, { parentId: 'r2', key: 'Designator', value: 'R2', valueVisible: false }),
      rec({ type: 'ATTR', id: 'r2f' }, { parentId: 'r2', key: 'Footprint', value: 'fp_r0402' }),
      // C1 MLCC perpendicular to bottom edge (angle=90 -> pads along Y, edge along X)
      rec({ type: 'COMPONENT', id: 'c1' }, { x: 500, y: 50, layerId: 1, angle: 90 }),
      rec({ type: 'ATTR', id: 'c1d' }, { parentId: 'c1', key: 'Designator', value: 'C1', valueVisible: false }),
      rec({ type: 'ATTR', id: 'c1f' }, { parentId: 'c1', key: 'Footprint', value: 'fp_r0402' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","c1","1","p1"]' }, { padNet: 'C' }),
      rec({ type: 'PAD_NET', id: '["PAD_NET","c1","2","p2"]' }, { padNet: 'D' }),
      // Diagonal exit from R1.1 (width 6) vs wide exit from R1.2 (width 24 -> tombstoning + wider-than-pad)
      rec({ type: 'LINE', id: 'ld' }, { netName: 'A', layerId: 1, startX: 180, startY: 120, endX: 140, endY: 160, width: 6 }),
      rec({ type: 'LINE', id: 'lw' }, { netName: 'B', layerId: 1, startX: 220, startY: 120, endX: 300, endY: 120, width: 24 }),
      // Sharp 90-deg corner on B
      rec({ type: 'LINE', id: 'l90' }, { netName: 'B', layerId: 1, startX: 300, startY: 120, endX: 300, endY: 250, width: 8 }),
      // Unrelated trace threading between R1's two pads
      rec({ type: 'LINE', id: 'lthr' }, { netName: 'OTHER', layerId: 1, startX: 200, startY: 60, endX: 200, endY: 180, width: 6 }),
      // Long Bottom-layer signal trace slicing 2L GND plane
      rec({ type: 'LINE', id: 'lbot' }, { netName: 'SPI_CLK', layerId: 2, startX: 100, startY: 600, endX: 900, endY: 600, width: 8 }),
      // High-speed via without companion GND via + 4 distinct via sizes!
      rec({ type: 'VIA', id: 'v1' }, { netName: 'SPI_CLK', centerX: 100, centerY: 600, holeDiameter: 12, viaDiameter: 24 }),
      rec({ type: 'VIA', id: 'v2' }, { netName: 'X1', centerX: 600, centerY: 200, holeDiameter: 10, viaDiameter: 20 }),
      rec({ type: 'VIA', id: 'v3' }, { netName: 'X2', centerX: 700, centerY: 200, holeDiameter: 14, viaDiameter: 26 }),
      rec({ type: 'VIA', id: 'v4' }, { netName: 'X3', centerX: 800, centerY: 200, holeDiameter: 16, viaDiameter: 30 }),
    ].join('\n'),
  );

  const bModel = loadPcbModel(badPath);
  const bHand = evaluatePcbCraft(bModel, { profile: 'hand-solder' });
  const bCompact = evaluatePcbCraft(bModel, { profile: 'smt-compact' });
  assert.ok(bHand.score < 70, `expected Messy2L hand-solder score < 70, got ${bHand.score}`);
  assert.ok(bHand.score < bCompact.score, 'hand-solder profile should penalize messy 0402/double-side/direct-pour harder than smt-compact');

  const hitRules = new Set(Object.values(bHand.dimensions).flatMap((d) => d.deductions.map((x) => x.rule)));
  for (const expected of [
    'craft.routing.diagonal-pad-entry',
    'craft.routing.trace-wider-than-pad',
    'craft.routing.sharp-90-bend',
    'craft.return.2l-bottom-slot',
    'craft.return.missing-companion-gnd-via',
    'craft.solder.double-side-smt',
    'craft.solder.tiny-package',
    'craft.solder.direct-pour-connect',
    'craft.solder.untented-vias',
    'craft.solder.tombstone-width-asymmetry',
    'craft.solder.trace-under-passive',
    'craft.place.odd-rotation',
    'craft.place.screw-head-keepout',
    'craft.place.mlcc-edge-perpendicular',
    'craft.place.sharp-board-corners',
    'craft.via.too-many-specs',
    'craft.silk.upside-down',
    'craft.silk.too-small',
    'craft.silk.missing-board-version',
  ]) {
    assert.ok(hitRules.has(expected), `Expected craft rule "${expected}"; got: ${[...hitRules].join(', ')}`);
  }

  // v2.2.1: low-speed active-low via (BUZZER_N) must NOT falsely trigger missing-companion-gnd-via
  const lowSpdModel = {
    ...bModel,
    vias: [{ id: 'v_bz', net: 'BUZZER_N', x: 500, y: 500, holeDiameter: 12, viaDiameter: 24, viaType: 'NORMAL' }],
  };
  const lowSpdCraft = evaluatePcbCraft(lowSpdModel, { profile: 'hand-solder' });
  assert.ok(
    !lowSpdCraft.dimensions.returnPath.deductions.some((d) => d.rule === 'craft.return.missing-companion-gnd-via'),
    `BUZZER_N via must not falsely trigger missing-companion-gnd-via: ${JSON.stringify(lowSpdCraft.dimensions.returnPath.deductions)}`,
  );

  console.log('ALL_PCB_CRAFT_SCORE_TESTS_PASSED', {
    goodScore: gBal.score,
    goodGrade: gBal.effectiveGrade,
    badHandScore: bHand.score,
    badCompactScore: bCompact.score,
    rulesHit: hitRules.size,
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
