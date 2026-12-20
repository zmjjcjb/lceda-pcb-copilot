import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditProject, formatMarkdownReport } from '../scripts/eprj3-audit.mjs';

const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

function buildBaseSymbols() {
  return [
    rec({ type: 'DOCHEAD' }, { docType: 'SYMBOL', uuid: 'sym_frame' }),
    rec({ type: 'META', id: 'META' }, { title: 'Drawing-Symbol_A4', docType: 20 }),
    rec({ type: 'DOCHEAD' }, { docType: 'SYMBOL', uuid: 'sym_r' }),
    rec({ type: 'META', id: 'META' }, { title: 'R_0603', docType: 2 }),
    rec({ type: 'PIN', id: 'p1' }, { partId: 'R.1', x: -10, y: 0, length: 5, rotation: 0 }),
    rec({ type: 'ATTR', id: 'p1n' }, { parentId: 'p1', key: 'Pin Number', value: '1' }),
    rec({ type: 'PIN', id: 'p2' }, { partId: 'R.1', x: 10, y: 0, length: 5, rotation: 180 }),
    rec({ type: 'ATTR', id: 'p2n' }, { parentId: 'p2', key: 'Pin Number', value: '2' }),
    rec({ type: 'DOCHEAD' }, { docType: 'SYMBOL', uuid: 'sym_gnd' }),
    rec({ type: 'META', id: 'META' }, { title: 'Ground-GND', docType: 18 }),
    rec({ type: 'PIN', id: 'gp1' }, { partId: 'G.1', x: 0, y: 0, length: 10, rotation: 270 }),
    rec({ type: 'DOCHEAD' }, { docType: 'DEVICE', uuid: 'dev_r' }),
    rec({ type: 'META', id: 'META' }, { title: 'R_10K', attributes: { Symbol: 'sym_r', Footprint: 'fp_0603', 'Add into BOM': 'yes', 'Supplier Part': 'C25804' } }),
    rec({ type: 'DOCHEAD' }, { docType: 'DEVICE', uuid: 'dev_ant' }),
    rec({ type: 'META', id: 'META' }, { title: 'ANT', attributes: { Symbol: 'sym_r', Footprint: 'fp_0603', 'Add into BOM': 'yes' } }),
  ];
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eprj3-audit-test-'));

try {
  // 1. Clean synthetic project -> 0 blockers, 0 warnings
  const cleanDir = path.join(tmpRoot, 'clean');
  fs.mkdirSync(path.join(cleanDir, 'sch'), { recursive: true });
  fs.mkdirSync(path.join(cleanDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(cleanDir, 'clean.eprj3'), '{}');

  const cleanSch = [
    ...buildBaseSymbols(),
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Main' }),
    rec({ type: 'COMPONENT', id: 'e1' }, { x: 0, y: 0, rotation: 0, partId: 'F.1' }),
    rec({ type: 'ATTR', id: 'fa1' }, { parentId: 'e1', key: 'Symbol', value: 'sym_frame' }),
    rec({ type: 'ATTR', id: 'fa2' }, { parentId: 'e1', key: 'Width', value: '1170' }),
    rec({ type: 'ATTR', id: 'fa3' }, { parentId: 'e1', key: 'Height', value: '825' }),
    rec({ type: 'ATTR', id: 'fa4' }, { parentId: 'e1', key: '@Project Name', value: 'Demo' }),
    rec({ type: 'ATTR', id: 'fa5' }, { parentId: 'e1', key: '@Board Name', value: 'RevA' }),
    rec({ type: 'ATTR', id: 'fa6' }, { parentId: 'e1', key: '@Page Name', value: 'Main' }),
    rec({ type: 'ATTR', id: 'fa7' }, { parentId: 'e1', key: 'Version', value: 'V1.0', valueVisible: false }),
    rec({ type: 'ATTR', id: 'fa8' }, { parentId: 'e1', key: 'Company', value: 'Acme', valueVisible: false }),
    rec({ type: 'RECT', id: 'z1' }, { dotX1: 35, dotY1: 785, dotX2: 400, dotY2: 400, strokeStyle: 'SHORT_DASH', strokeColor: '#5C768D' }),
    rec({ type: 'TEXT', id: 't1' }, { x: 50, y: 770, value: 'Power', fontSize: 15, fontWeight: true }),
    rec({ type: 'COMPONENT', id: 'r1' }, { x: 200, y: 600, rotation: 0, partId: 'R.1' }),
    rec({ type: 'ATTR', id: 'r1d' }, { parentId: 'r1', key: 'Designator', value: 'R1', valueVisible: true, italic: false, x: 200, y: 615, align: 'CENTER_BOTTOM' }),
    rec({ type: 'ATTR', id: 'r1n' }, { parentId: 'r1', key: 'Name', value: '10k', valueVisible: true, italic: false, x: 200, y: 585, align: 'CENTER_TOP' }),
    rec({ type: 'ATTR', id: 'r1v' }, { parentId: 'r1', key: 'Device', value: 'dev_r' }),
    rec({ type: 'COMPONENT', id: 'g1' }, { x: 240, y: 600, rotation: 0, partId: 'G.1' }),
    rec({ type: 'ATTR', id: 'g1s' }, { parentId: 'g1', key: 'Symbol', value: 'sym_gnd' }),
    rec({ type: 'ATTR', id: 'g1g' }, { parentId: 'g1', key: 'Global Net Name', value: 'GND' }),
    rec({ type: 'WIRE', id: 'w1' }, {}),
    rec({ type: 'LINE', id: 'l1' }, { lineGroup: 'w1', startX: 210, startY: 600, endX: 240, endY: 600 }),
    rec({ type: 'ATTR', id: 'nc1' }, { parentId: 'r1-p1', key: 'NO_CONNECT', value: 'yes', x: 190, y: 600 }),
  ].join('\n');
  fs.writeFileSync(path.join(cleanDir, 'sch', 'main.esch2'), cleanSch);

  const cleanPcb = [
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'COMPONENT', id: 'c0' }, { x: 100, y: 100 }),
    rec({ type: 'ATTR', id: 'ca1' }, { parentId: 'c0', key: 'Designator', value: 'R1' }),
    rec({ type: 'ATTR', id: 'ca2' }, { parentId: 'c0', key: 'Device', value: 'dev_r' }),
    rec({ type: 'ATTR', id: 'ca3' }, { parentId: 'c0', key: 'Footprint', value: 'fp_0603' }),
    rec({ type: 'LINE', id: 'pl1' }, { layerId: 1, netName: 'GND', width: 10, startX: 0, startY: 0, endX: 50, endY: 0 }),
    rec({ type: 'VIA', id: 'v1' }, { netName: 'GND', centerX: 0, centerY: 0, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' }),
    rec({ type: 'VIA', id: 'v2' }, { netName: 'GND', centerX: 50, centerY: 0, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' }),
    rec({ type: 'POUR', id: 'po1' }, { netName: 'GND', layerId: 1, path: [[-20, -20, 'L', 70, -20, 70, 20, -20, 20, -20, -20]] }),
    rec({ type: 'POURED', id: '["POURED","po1"]' }, { pourFill: [{ fill: true, path: [[-20, -20, 'L', 70, -20, 70, 20, -20, 20, -20, -20]] }] }),
  ].join('\n');
  fs.writeFileSync(path.join(cleanDir, 'pcb', 'board.epcb2'), cleanPcb);

  const rClean = auditProject(cleanDir);
  assert.equal(rClean.counts.blocker, 0, JSON.stringify(rClean.findings.blocker));
  assert.equal(rClean.counts.warning, 0, JSON.stringify(rClean.findings.warning));

  // 2. Defective project triggers all major rules
  const badDir = path.join(tmpRoot, 'bad');
  fs.mkdirSync(path.join(badDir, 'sch'), { recursive: true });
  fs.mkdirSync(path.join(badDir, 'pcb'), { recursive: true });
  fs.mkdirSync(path.join(badDir, 'gerber'), { recursive: true });
  fs.writeFileSync(path.join(badDir, 'bad.eprj3'), '{}');
  fs.writeFileSync(path.join(badDir, 'gerber', 'empty.gtl'), '');

  const badSch = [
    ...buildBaseSymbols(),
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Bad' }),
    rec({ type: 'COMPONENT', id: 'e1' }, { x: 0, y: 0, rotation: 0, partId: 'F.1' }),
    rec({ type: 'ATTR', id: 'fa1' }, { parentId: 'e1', key: 'Symbol', value: 'sym_frame' }),
    rec({ type: 'ATTR', id: 'fa2' }, { parentId: 'e1', key: 'Width', value: '1170' }),
    rec({ type: 'ATTR', id: 'fa3' }, { parentId: 'e1', key: 'Height', value: '825' }),
    rec({ type: 'ATTR', id: 'fa7' }, { parentId: 'e1', key: 'Version', value: 'V1.0', valueVisible: true }),
    // Pink zone overlapping title block + missing title
    rec({ type: 'RECT', id: 'z_bad' }, { dotX1: 500, dotY1: 250, dotX2: 700, dotY2: 100, strokeStyle: 'DASH', strokeColor: '#FF44AA' }),
    // Left-of-title-block zone violating 25-raw margin (tbX0=460, x1=445)
    rec({ type: 'RECT', id: 'z_margin' }, { dotX1: 40, dotY1: 150, dotX2: 445, dotY2: 40, strokeStyle: 'SHORT_DASH', strokeColor: '#5C768D' }),
    // Floating R1 with italic designator, dangling pin p1, and wired+NC pin p2
    rec({ type: 'COMPONENT', id: 'r1' }, { x: 200, y: 600, rotation: 0, partId: 'R.1' }),
    rec({ type: 'ATTR', id: 'r1d' }, { parentId: 'r1', key: 'Designator', value: 'R1', valueVisible: true, italic: true, x: 200, y: 615 }),
    rec({ type: 'ATTR', id: 'r1n' }, { parentId: 'r1', key: 'Name', value: 'DNP_0402', valueVisible: false }),
    rec({ type: 'ATTR', id: 'r1v' }, { parentId: 'r1', key: 'Device', value: 'dev_r' }),
    rec({ type: 'ATTR', id: 'nc_wired' }, { parentId: 'r1-p2', key: 'NO_CONNECT', value: 'yes', x: 210, y: 600 }),
    // ANT1 missing on PCB
    rec({ type: 'COMPONENT', id: 'a1' }, { x: 260, y: 600, rotation: 0, partId: 'R.1' }),
    rec({ type: 'ATTR', id: 'a1d' }, { parentId: 'a1', key: 'Designator', value: 'ANT1', valueVisible: false }),
    rec({ type: 'ATTR', id: 'a1v' }, { parentId: 'a1', key: 'Device', value: 'dev_ant' }),
    // Upside-down GND flag
    rec({ type: 'COMPONENT', id: 'g1' }, { x: 300, y: 600, rotation: 180, partId: 'G.1' }),
    rec({ type: 'ATTR', id: 'g1s' }, { parentId: 'g1', key: 'Symbol', value: 'sym_gnd' }),
    rec({ type: 'ATTR', id: 'g1g' }, { parentId: 'g1', key: 'Global Net Name', value: 'GND' }),
    // Unsplit T-junction + diagonal wire + zero-length wire
    rec({ type: 'WIRE', id: 'w1' }, {}),
    rec({ type: 'LINE', id: 'l_main' }, { lineGroup: 'w1', startX: 210, startY: 600, endX: 250, endY: 600 }),
    rec({ type: 'WIRE', id: 'w2' }, {}),
    rec({ type: 'LINE', id: 'l_tap' }, { lineGroup: 'w2', startX: 230, startY: 600, endX: 230, endY: 560 }),
    rec({ type: 'WIRE', id: 'w3' }, {}),
    rec({ type: 'LINE', id: 'l_diag' }, { lineGroup: 'w3', startX: 100, startY: 500, endX: 115, endY: 515 }),
    rec({ type: 'WIRE', id: 'w4' }, {}),
    rec({ type: 'LINE', id: 'l_zero' }, { lineGroup: 'w4', startX: 120, startY: 500, endX: 120, endY: 500 }),
  ].join('\n');
  fs.writeFileSync(path.join(badDir, 'sch', 'bad.esch2'), badSch);

  const badPcb = [
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'COMPONENT', id: 'c0' }, { x: 10, y: 10 }),
    rec({ type: 'ATTR', id: 'ca1' }, { parentId: 'c0', key: 'Designator', value: 'R1' }),
    rec({ type: 'ATTR', id: 'ca2' }, { parentId: 'c0', key: 'Footprint', value: 'fp_0603' }),
    rec({ type: 'COMPONENT', id: 'c1' }, { x: 20, y: 20 }),
    rec({ type: 'ATTR', id: 'cb1' }, { parentId: 'c1', key: 'Designator', value: 'RF1' }),
    rec({ type: 'LINE', id: 'thin' }, { layerId: 1, netName: 'SIG', width: 3.0, startX: 0, startY: 0, endX: 10, endY: 0 }),
    rec({ type: 'VIA', id: 'tiny' }, { netName: 'SIG', holeDiameter: 6.0, viaDiameter: 10.0 }),
    rec({ type: 'POUR', id: 'po1' }, { netName: 'GND', layerId: 1 }),
  ].join('\n');
  fs.writeFileSync(path.join(badDir, 'pcb', 'bad.epcb2'), badPcb);

  const rBad = auditProject(badDir, { gerberDir: path.join(badDir, 'gerber') });
  const rules = new Set([
    ...rBad.findings.blocker.map((f) => f.rule),
    ...rBad.findings.warning.map((f) => f.rule),
  ]);
  for (const expected of [
    'sch.wire.zero-length',
    'sch.wire.diagonal',
    'sch.wire.unsplit-tjunction',
    'sch.zone.pink-color',
    'sch.zone.missing-title',
    'sch.zone.floating-component',
    'sch.titleblock.incomplete',
    'sch.titleblock.overlap',
    'sch.titleblock.margin',
    'sch.titleblock.duplicate-text',
    'sch.power.gnd-upside-down',
    'sch.text.italic',
    'sch.bom.dnp-included',
    'sch.pin.dangling',
    'sch.pin.nc-wired',
    'sync.missing-on-pcb',
    'sync.orphan-on-pcb',
    'pcb.pour.unpoured',
    'pcb.dfm.min-trace',
    'pcb.dfm.via-hole',
    'pcb.dfm.via-annular',
    'pcb.emc.rf-keepout',
    'pcb.emc.no-gnd-vias',
    'fab.gerber.empty',
  ]) {
    assert.ok(rules.has(expected), `Expected rule "${expected}" to fire; got: ${[...rules].join(', ')}`);
  }

  const md = formatMarkdownReport(rBad);
  assert.ok(md.includes('Blocker (Must Fix Before Fab)'));

  // 3. v1.5.0: wire-through-body, text-overlaps-wire, text-overlaps-body & --baseline semantic diff
  const geomDir = path.join(tmpRoot, 'geom');
  fs.mkdirSync(path.join(geomDir, 'sch'), { recursive: true });
  fs.writeFileSync(path.join(geomDir, 'geom.eprj3'), '{}');
  fs.writeFileSync(path.join(geomDir, 'sch', 'g.esch2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'SYMBOL', uuid: 'sym_u' }),
    rec({ type: 'META', id: 'META' }, { title: 'U_IC', docType: 2 }),
    rec({ type: 'RECT', id: 'ub' }, { partId: 'U.1', dotX1: -30, dotY1: 40, dotX2: 30, dotY2: -40 }),
    rec({ type: 'PIN', id: 'up1' }, { partId: 'U.1', x: -50, y: 0, length: 20, rotation: 0 }),
    rec({ type: 'ATTR', id: 'up1n' }, { parentId: 'up1', key: 'Pin Number', value: '1' }),
    rec({ type: 'ATTR', id: 'up1nm' }, { parentId: 'up1', key: 'Pin Name', value: 'SDA' }),
    rec({ type: 'DOCHEAD' }, { docType: 'SYMBOL', uuid: 'sym_u2' }),
    rec({ type: 'META', id: 'META' }, { title: 'U_IC2', docType: 2 }),
    rec({ type: 'RECT', id: 'ub2' }, { partId: 'U.1', dotX1: -30, dotY1: 40, dotX2: 30, dotY2: -40 }),
    rec({ type: 'PIN', id: 'up2' }, { partId: 'U.1', x: -50, y: 0, length: 20, rotation: 0 }),
    rec({ type: 'ATTR', id: 'up2n' }, { parentId: 'up2', key: 'Pin Number', value: '1' }),
    rec({ type: 'ATTR', id: 'up2nm' }, { parentId: 'up2', key: 'Pin Name', value: 'TXD' }),
    rec({ type: 'DOCHEAD' }, { docType: 'DEVICE', uuid: 'dev_u1' }),
    rec({ type: 'META', id: 'META' }, { title: 'U1', attributes: { Symbol: 'sym_u', Footprint: 'fp_qfn' } }),
    rec({ type: 'DOCHEAD' }, { docType: 'DEVICE', uuid: 'dev_u2' }),
    rec({ type: 'META', id: 'META' }, { title: 'U2', attributes: { Symbol: 'sym_u2', Footprint: 'fp_soic' } }),
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Main' }),
    rec({ type: 'COMPONENT', id: 'u1' }, { x: 300, y: 400, partId: 'U.1' }),
    rec({ type: 'ATTR', id: 'ud' }, { parentId: 'u1', key: 'Device', value: 'dev_u1' }),
    // Label placed directly inside U1 body
    rec({ type: 'ATTR', id: 'udes' }, { parentId: 'u1', key: 'Designator', value: 'U1', valueVisible: true, x: 295, y: 400, align: 'LEFT_MIDDLE' }),
    // Label placed right on wire y=500
    rec({ type: 'ATTR', id: 'uname' }, { parentId: 'u1', key: 'Name', value: 'LONG_LABEL', valueVisible: true, x: 120, y: 500, align: 'LEFT_MIDDLE' }),
    rec({ type: 'WIRE', id: 'wcross' }, {}),
    rec({ type: 'LINE', id: 'lcross' }, { lineGroup: 'wcross', startX: 200, startY: 410, endX: 400, endY: 410 }),
    rec({ type: 'WIRE', id: 'wtxt' }, {}),
    rec({ type: 'LINE', id: 'ltxt' }, { lineGroup: 'wtxt', startX: 100, startY: 500, endX: 250, endY: 500 }),
    rec({ type: 'COMPONENT', id: 'j1' }, { x: 100, y: 400, partId: 'U.1' }),
    rec({ type: 'ATTR', id: 'jd' }, { parentId: 'j1', key: 'Device', value: 'dev_u1' }),
    rec({ type: 'ATTR', id: 'jdes' }, { parentId: 'j1', key: 'Designator', value: 'J1', valueVisible: false }),
    rec({ type: 'WIRE', id: 'wsig' }, {}),
    rec({ type: 'LINE', id: 'lsig' }, { lineGroup: 'wsig', startX: 50, startY: 400, endX: 250, endY: 400 }),
    rec({ type: 'ATTR', id: 'wsn' }, { parentId: 'wsig', key: 'NET', value: 'BUS_A' }),
  ].join('\n'));
  const rGeom = auditProject(geomDir);
  const gRules = new Set([...rGeom.findings.blocker.map((f) => f.rule), ...rGeom.findings.warning.map((f) => f.rule)]);
  assert.ok(gRules.has('sch.wire.crosses-body'), 'wire crossing U1 body must trigger blocker');
  assert.ok(gRules.has('sch.text.overlaps-wire'), 'label on wire must trigger warning');
  assert.ok(gRules.has('sch.text.overlaps-body'), 'label inside U1 body must trigger warning');

  // Create edited copy swapping U1 to dev_u2 (footprint change + pin 1 SDA->TXD) and breaking BUS_A
  const geom2Dir = path.join(tmpRoot, 'geom2');
  fs.mkdirSync(path.join(geom2Dir, 'sch'), { recursive: true });
  fs.writeFileSync(path.join(geom2Dir, 'geom2.eprj3'), '{}');
  let g2 = fs.readFileSync(path.join(geomDir, 'sch', 'g.esch2'), 'utf8');
  g2 = g2.replace('"id":"ud"}||{"parentId":"u1","key":"Device","value":"dev_u1"', '"id":"ud"}||{"parentId":"u1","key":"Device","value":"dev_u2"');
  g2 = g2.replace('"startX":50,"startY":400,"endX":250,"endY":400', '"startX":50,"startY":400,"endX":60,"endY":400');
  fs.writeFileSync(path.join(geom2Dir, 'sch', 'g.esch2'), g2);

  const rDiff = auditProject(geom2Dir, { baselinePath: geomDir, frozen: 'footprints,interfaces', requireExplanations: true });
  assert.ok(rDiff.diff);
  assert.equal(rDiff.diff.swappedComponents.length, 1);
  assert.equal(rDiff.diff.changedPinFunctions.length, 1);
  assert.equal(rDiff.diff.brokenNets.length, 1);

  // 4. v2.0.1: duplicate/stacked _NETLABEL_ + NET blocker, NET vs Name overlap, and zone-border crossing
  const dupDir = path.join(tmpRoot, 'dup_net');
  fs.mkdirSync(path.join(dupDir, 'sch'), { recursive: true });
  fs.writeFileSync(path.join(dupDir, 'dup_net.eprj3'), '{}');
  fs.writeFileSync(path.join(dupDir, 'sch', 'd.esch2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: 'DupSheet' }),
    rec({ type: 'RECT', id: 'z1' }, { dotX1: 20, dotY1: 100, dotX2: 300, dotY2: 400, strokeStyle: 'DASH', strokeColor: '#5C768D' }),
    rec({ type: 'WIRE', id: 'w1' }, {}),
    rec({ type: 'LINE', id: 'l1' }, { lineGroup: 'w1', startX: 100, startY: 200, endX: 180, endY: 200 }),
    rec({ type: 'ATTR', id: 'wn1' }, { parentId: 'w1', key: 'NET', value: 'ESP_EN', valueVisible: true, x: 130, y: 200 }),
    rec({ type: 'ATTR', id: 'nl1' }, { parentId: '$$root', key: '_NETLABEL_', value: 'ESP_EN', valueVisible: true, x: 130, y: 201, fontSize: 6.5 }),
    rec({ type: 'ATTR', id: 'nl2' }, { parentId: '$$root', key: '_NETLABEL_', value: 'ESP_EN', valueVisible: true, x: 130, y: 201, fontSize: 6.5 }),
    rec({ type: 'COMPONENT', id: 'r1' }, { x: 295, y: 250 }),
    rec({ type: 'ATTR', id: 'r1d' }, { parentId: 'r1', key: 'Designator', value: 'R1', valueVisible: true, x: 292, y: 255 }),
    rec({ type: 'ATTR', id: 'r1v' }, { parentId: 'r1', key: 'Name', value: '10k', valueVisible: true, x: 120, y: 200 }),
  ].join('\n'));
  const rDup = auditProject(dupDir);
  const dupBlockerRules = new Set(rDup.findings.blocker.map((f) => f.rule));
  const dupWarnRules = new Set(rDup.findings.warning.map((f) => f.rule));
  assert.ok(dupBlockerRules.has('sch.netlabel.duplicate'), 'stacked _NETLABEL_ + NET must trigger Blocker');
  assert.ok(dupWarnRules.has('sch.text.overlap'), 'Name overlapping NET label must trigger Warning');
  assert.ok(dupWarnRules.has('sch.text.overlaps-zone-border'), 'label crossing zone dashed border must trigger Warning');
  const dRules = new Set([...rDiff.findings.blocker.map((f) => f.rule), ...rDiff.findings.warning.map((f) => f.rule)]);
  assert.ok(dRules.has('diff.frozen-footprint'));
  assert.ok(dRules.has('diff.frozen-interface'));
  assert.ok(dRules.has('diff.pin-function-changed'));
  assert.ok(dRules.has('diff.unexplained-change'));
  assert.ok(rDiff.diff.preexistingIssues >= 1, 'pre-existing issues tagged');
  assert.ok(formatMarkdownReport(rDiff).includes('Semantic Diff vs Baseline'));

  // 5. v2.2.1: LCSC part carrying mechanical Width/Height attributes (e.g. BZ1) must NOT hijack frame detection or trigger sync.orphan-on-pcb
  const bzDir = path.join(tmpRoot, 'bz_frame');
  fs.mkdirSync(path.join(bzDir, 'sch'), { recursive: true });
  fs.mkdirSync(path.join(bzDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(bzDir, 'bz_frame.eprj3'), '{}');
  fs.writeFileSync(path.join(bzDir, 'sch', 'bz.esch2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_bz' }),
    rec({ type: 'META', id: 'META' }, { title: 'BUZ_TH' }),
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg_bz' }),
    rec({ type: 'META', id: 'META' }, { title: 'BZSheet' }),
    rec({ type: 'COMPONENT', id: 'bz1_sch' }, { x: 200, y: 200 }),
    rec({ type: 'ATTR', id: 'bz1d' }, { parentId: 'bz1_sch', key: 'Designator', value: 'BZ1' }),
    rec({ type: 'ATTR', id: 'bz1f' }, { parentId: 'bz1_sch', key: 'Footprint', value: 'fp_bz' }),
    rec({ type: 'ATTR', id: 'bz1w' }, { parentId: 'bz1_sch', key: 'Width', value: '-' }),
    rec({ type: 'ATTR', id: 'bz1h' }, { parentId: 'bz1_sch', key: 'Height', value: '9.5mm' }),
  ].join('\n'));
  fs.writeFileSync(path.join(bzDir, 'pcb', 'bz.epcb2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_bz' }),
    rec({ type: 'META', id: 'META' }, { title: 'BUZ_TH' }),
    rec({ type: 'PAD', id: 'bp1' }, { num: '1', layerId: 12, centerX: -100, centerY: 0, defaultPad: { padType: 'ELLIPSE', width: 50, height: 50 }, hole: { holeType: 'ROUND', width: 25, height: 25 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb_bz' }),
    rec({ type: 'META', id: 'META' }, { title: 'BZPCB' }),
    rec({ type: 'COMPONENT', id: 'bz1_pcb' }, { x: 300, y: 300, layerId: 1, angle: 0 }),
    rec({ type: 'ATTR', id: 'bz1pd' }, { parentId: 'bz1_pcb', key: 'Designator', value: 'BZ1' }),
    rec({ type: 'ATTR', id: 'bz1pf' }, { parentId: 'bz1_pcb', key: 'Footprint', value: 'fp_bz' }),
  ].join('\n'));
  const rBz = auditProject(bzDir);
  assert.ok(!rBz.findings.warning.some((f) => f.rule === 'sync.orphan-on-pcb' && f.message.includes('BZ1')), `BZ1 must not be flagged as orphan-on-pcb: ${JSON.stringify(rBz.findings.warning)}`);
  assert.ok(!rBz.findings.warning.some((f) => f.rule === 'sch.titleblock.incomplete'), `BZ1 Width/Height must not be mistaken for a drawing frame: ${JSON.stringify(rBz.findings.warning)}`);

  console.log('ALL_EPRJ3_AUDIT_TESTS_PASSED', { rulesVerified: rules.size + gRules.size + dRules.size });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
