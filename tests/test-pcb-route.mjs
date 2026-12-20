import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeNetConnectivity } from '../scripts/pcb-audit.mjs';
import { evaluatePcbCraft } from '../scripts/pcb-craft-score.mjs';
import { extractPcbModelFromBoardDump } from '../scripts/pcb-model.mjs';
import { auditDsnFile, auditRoutingPlan, buildPlanInvokeScript, convertSesToPlan, normalizeBoardDump, solveRouting } from '../scripts/pcb-route.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-pcb-route-'));
try {
  // 1. normalize-board converts oblong ELLIPSE -> OVAL and keeps circular ELLIPSE untouched
  const rawBoard = {
    copperLayers: 2,
    outline: { points: [[0, 0], [800, 0], [800, 600], [0, 600]], bbox: { minX: 0, minY: 0, maxX: 800, maxY: 600 } },
    rules: { source: 'live', clearanceMil: 6, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 12 },
    components: [
      {
        primitiveId: 'J2',
        designator: 'J2',
        layer: 1,
        x: 100,
        y: 300,
        pads: [
          { primitiveId: 'J2-1', padNumber: '1', net: 'SIG_A', layer: 12, x: 100, y: 200, width: 70, height: 45, shape: ['ELLIPSE', 70, 45] },
          { primitiveId: 'J2-2', padNumber: '2', net: 'SIG_B', layer: 12, x: 100, y: 400, width: 60, height: 60, shape: ['ELLIPSE', 60, 60] },
          { primitiveId: 'J2-3', padNumber: '3', net: 'GND', layer: 12, x: 200, y: 300, width: 60, height: 60, shape: ['ELLIPSE', 60, 60] },
        ],
      },
      {
        primitiveId: 'U1',
        designator: 'U1',
        layer: 1,
        x: 650,
        y: 300,
        pads: [
          { primitiveId: 'U1-1', padNumber: '1', net: 'SIG_A', layer: 1, x: 650, y: 400, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
          { primitiveId: 'U1-2', padNumber: '2', net: 'SIG_B', layer: 1, x: 650, y: 200, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
          { primitiveId: 'U1-3', padNumber: '3', net: 'GND', layer: 1, x: 650, y: 300, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
        ],
      },
      // Oblong ELLIPSE obstacle right between J2 and U1
      {
        primitiveId: 'J3',
        designator: 'J3',
        layer: 1,
        x: 380,
        y: 300,
        pads: [
          { primitiveId: 'J3-1', padNumber: '1', net: 'OBS', layer: 12, x: 380, y: 300, width: 120, height: 60, shape: ['ELLIPSE', 120, 60] },
        ],
      },
    ],
    copper: { lines: [], vias: [], regions: [{ primitiveId: 'ko1', layer: 1, rules: ['TRACK', 'VIA'], points: [[320, 80], [440, 80], [440, 220], [320, 220]] }] },
  };
  const rawPath = path.join(tmpRoot, 'board.json');
  const normPath = path.join(tmpRoot, 'board.norm.json');
  fs.writeFileSync(rawPath, JSON.stringify(rawBoard, null, 2));

  assert.throws(() => normalizeBoardDump(rawPath, rawPath), /Refusing to overwrite/);
  const normRep = normalizeBoardDump(rawPath, normPath);
  assert.equal(normRep.oblongEllipseConverted, 2, 'J2.1 and J3.1 converted');
  assert.equal(normRep.equalAxisEllipseKept, 2, 'J2.2 and J2.3 circular ELLIPSE kept');
  assert.ok(normRep.maxOutwardBloatMil > 0);
  assert.ok(fs.existsSync(normRep.reportPath));
  const normData = JSON.parse(fs.readFileSync(normPath, 'utf8'));
  assert.equal(normData.components[0].pads[0].shape[0], 'OVAL');
  assert.equal(normData.components[0].pads[1].shape[0], 'ELLIPSE');
  // Raw file unchanged
  assert.equal(JSON.parse(fs.readFileSync(rawPath, 'utf8')).components[0].pads[0].shape[0], 'ELLIPSE');

  // 2. Offline multi-layer A* + PathFinder router solves crossing SIG_A & SIG_B (ignoring GND by default)
  const model = extractPcbModelFromBoardDump(rawBoard, 'board.json');
  const { plan, report } = solveRouting(model, { stepMil: 10, passes: 6, widthMil: 6, clearanceMil: 6 });
  assert.equal(report.summary.targetNets, 2, 'GND excluded by default; routes SIG_A & SIG_B');
  assert.equal(report.summary.routedNets, 2, `both crossing nets should route cleanly: ${JSON.stringify(report)}`);
  assert.equal(report.summary.failedNets, 0);
  assert.equal(report.applyable, true);
  assert.equal(report.layerMap, '0=1,1=2');
  for (const entry of plan) {
    assert.equal(entry.failed, false);
    assert.ok(entry.lines.length >= 1);
    assert.ok(typeof entry.width === 'number');
    for (const ln of entry.lines) {
      assert.ok(ln.Layer === 0 || ln.Layer === 1);
      assert.ok(Number.isFinite(ln.X1) && Number.isFinite(ln.Y1) && Number.isFinite(ln.X2) && Number.isFinite(ln.Y2));
      const dx = Math.abs(ln.X2 - ln.X1);
      const dy = Math.abs(ln.Y2 - ln.Y1);
      assert.ok(dx < 1e-6 || dy < 1e-6 || Math.abs(dx - dy) < 1e-6, 'router output must stay octilinear');
    }
  }
  const smdEntries = plan.flatMap((entry) => entry.lines.map((ln) => ({ entry, ln })));
  for (const { ln } of smdEntries.filter(({ ln }) => ln.X2 === 650 && (ln.Y2 === 200 || ln.Y2 === 400))) {
    assert.ok(ln.X1 === ln.X2 || ln.Y1 === ln.Y2, 'SMD pad entry must finish orthogonally');
  }
  // Verify generated invoke fallback JS parses cleanly as async body
  const js = buildPlanInvokeScript(plan, { signalLayerIds: report.signalLayerIds });
  assert.ok(new AsyncFunction('eda', js));

  // 2b. Hybrid-mode safety: locked copper is preserved while disconnected
  // bridges are routed. Only --reroute-all skips protected nets by default.
  const lockedBoard = JSON.parse(JSON.stringify(rawBoard));
  lockedBoard.copper.lines.push({ primitiveId: 'lk1', net: 'SIG_A', layer: 1, x1: 100, y1: 200, x2: 180, y2: 200, width: 6, locked: true });
  const lockedModel = extractPcbModelFromBoardDump(lockedBoard, 'locked.json');
  const lkRes = solveRouting(lockedModel, { stepMil: 10, passes: 6, widthMil: 6, clearanceMil: 6 });
  assert.equal(lkRes.report.summary.skippedLockedNets, 0);
  assert.deepEqual(lkRes.report.skippedLockedNets, []);
  assert.deepEqual(lkRes.plan.map((p) => p.net).sort(), ['SIG_A', 'SIG_B']);
  assert.equal(lkRes.report.summary.routedNets, 2);
  const lockedEntry = lkRes.plan.find((p) => p.net === 'SIG_A');
  assert.ok(lockedEntry.lines.some((ln) => ln.Locked === true && ln.Width === 6), 'existing locked line metadata is retained');
  assert.equal(auditRoutingPlan(lockedModel, lkRes.plan, { signalLayerIds: lkRes.report.signalLayerIds, clearanceMil: 6 }).ok, true);

  const lkAllow = solveRouting(lockedModel, { stepMil: 10, passes: 6, widthMil: 6, clearanceMil: 6, skipLocked: false });
  assert.equal(lkAllow.report.summary.skippedLockedNets, 0);
  assert.equal(lkAllow.report.summary.targetNets, 2);
  assert.ok(lkAllow.report.limitations.some((l) => l.includes('--allow-locked')));

  // 预检按网络对归一化源板碰撞，线段遍历顺序改变时不会误报为新问题。
  const crossingModel = extractPcbModelFromBoardDump({
    copperLayers: 2,
    outline: rawBoard.outline,
    rules: rawBoard.rules,
    components: rawBoard.components,
    copper: {
      lines: [
        { primitiveId: 'cross-a', net: 'SIG_A', layer: 1, x1: 300, y1: 300, x2: 500, y2: 300, width: 6 },
        { primitiveId: 'cross-b', net: 'SIG_B', layer: 1, x1: 400, y1: 200, x2: 400, y2: 400, width: 6 },
      ],
      vias: [],
      regions: [],
    },
  }, 'crossing.json');
  const crossingPlan = [
    { net: 'SIG_A', width: 6, lines: [{ Layer: 0, X1: 300, Y1: 300, X2: 500, Y2: 300, Width: 6 }], vias: [], failed: false },
  ];
  const crossingPreflight = auditRoutingPlan(crossingModel, crossingPlan, { signalLayerIds: [1, 2], clearanceMil: 6 });
  assert.equal(crossingPreflight.ok, true, 'pre-existing crossing stays separate from new blockers');
  assert.ok(crossingPreflight.preexistingCopperViolations >= 1);

  // Locked via also protects a net
  lockedBoard.copper.vias.push({ primitiveId: 'lv1', net: 'SIG_B', x: 180, y: 400, holeDiameter: 12, diameter: 24, locked: true });
  const lkViaRes = solveRouting(extractPcbModelFromBoardDump(lockedBoard, 'locked-via.json'), { stepMil: 10 });
  assert.equal(lkViaRes.report.summary.skippedLockedNets, 0);
  assert.equal(lkViaRes.report.summary.targetNets, 2);

  const destructive = solveRouting(lockedModel, { stepMil: 10, rerouteAll: true });
  assert.equal(destructive.report.summary.skippedLockedNets, 1);
  assert.deepEqual(destructive.report.skippedLockedNets, ['SIG_A']);

  // 3. dsn-audit detects missing keepout & boundary & GND
  const dsnBad = path.join(tmpRoot, 'bad.dsn');
  fs.writeFileSync(dsnBad, '(pcb "test" (structure (layer TopLayer)) (network (net GND (pins U1-1))))\n');
  const dBad = auditDsnFile(dsnBad);
  assert.equal(dBad.ok, false);
  assert.equal(dBad.keepoutCount, 0);
  assert.equal(dBad.hasGndNet, true);

  const dsnOk = path.join(tmpRoot, 'ok.dsn');
  fs.writeFileSync(dsnOk, '(pcb "test" (structure (layer TopLayer) (boundary (rect pcb 0 0 100 100)) (keepout "ant" (rect TopLayer 10 10 20 20))) (network (net SDA (pins U1-1 U2-1))))\n');
  const dOk = auditDsnFile(dsnOk);
  assert.equal(dOk.ok, true);
  assert.equal(dOk.keepoutCount, 1);
  assert.equal(dOk.warnings.length, 0);

  // 4. ses-to-plan parses mm/mil resolution and maps layers
  const sesPath = path.join(tmpRoot, 'out.ses');
  fs.writeFileSync(sesPath, '(session "test" (routes (resolution um 10) (network_out (net SDA (wire (path TopLayer 1524 0 0 25400 0 25400 12700)) (via "Via" 25400 12700)))))\n');
  const sesRes = convertSesToPlan(sesPath);
  assert.equal(sesRes.netCount, 1);
  assert.equal(sesRes.totalLines, 2);
  assert.equal(sesRes.totalVias, 1);
  assert.ok(Math.abs(sesRes.plan[0].lines[0].X2 - 100) < 0.05, '25400 * 0.1 um = 2.54 mm = 100 mil');
  assert.ok(Math.abs(sesRes.plan[0].width - 6) < 0.05, '1524 * 0.1 um = 0.1524 mm = 6 mil');

  // 5. Beautify craftsmanship test: off-grid rectangular SMD pads on 2L board
  const beautifyRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [1000, 0], [1000, 700], [0, 700]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 700 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      {
        primitiveId: 'R1', designator: 'R1', layer: 1, x: 183, y: 203,
        pads: [
          { primitiveId: 'R1-1', padNumber: '1', net: 'SIG_1', layer: 1, x: 143, y: 203, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
          { primitiveId: 'R1-2', padNumber: '2', net: 'SIG_2', layer: 1, x: 223, y: 403, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
        ],
      },
      {
        primitiveId: 'R2', designator: 'R2', layer: 1, x: 783, y: 303,
        pads: [
          { primitiveId: 'R2-1', padNumber: '1', net: 'SIG_1', layer: 1, x: 783, y: 403, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
          { primitiveId: 'R2-2', padNumber: '2', net: 'SIG_2', layer: 1, x: 783, y: 203, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
        ],
      },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const bModel = extractPcbModelFromBoardDump(beautifyRaw, 'beautify.json');
  const bRes = solveRouting(bModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5 });
  assert.equal(bRes.report.summary.routedNets, 2, 'both crossing off-grid SMD nets route cleanly');
  assert.equal(bRes.report.applyable, true);
  assert.equal(bRes.report.summary.preflightBlockers, 0);
  const bLines = bRes.plan.flatMap((e) => e.lines.map((ln, idx) => ({ id: `${e.net}:${idx}`, net: e.net, layerId: bRes.report.signalLayerIds[ln.Layer] ?? 1, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: ln.Width || e.width })));
  const bVias = bRes.plan.flatMap((e) => e.vias.map(([x, y], idx) => ({ id: `${e.net}:v${idx}`, net: e.net, x, y, holeDiameter: 12, viaDiameter: 24, viaType: 'NORMAL' })));
  const bCraft = evaluatePcbCraft({ ...bModel, copperLines: bLines, lines: bLines, vias: bVias }, { profile: 'hand-solder' });
  const bRules = new Set([...bCraft.dimensions.routing.deductions, ...bCraft.dimensions.returnPath.deductions].map((d) => d.rule));
  for (const forbidden of ['craft.routing.diagonal-pad-entry', 'craft.routing.acute-bend', 'craft.routing.sharp-90-bend', 'craft.routing.staircase-jogs', 'craft.return.2l-bottom-slot']) {
    assert.ok(!bRules.has(forbidden), `beautify route must not trigger ${forbidden}, got: ${[...bRules].join(', ')}`);
  }

  // 6. Power net + fine-pitch neck-down + small-passive tombstoning balance test
  const pwrRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [1000, 0], [1000, 700], [0, 700]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 700 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      {
        primitiveId: 'U2', designator: 'U2', layer: 1, x: 700, y: 300,
        pads: [
          { primitiveId: 'U2-1', padNumber: '1', net: 'ADJ_A', layer: 1, x: 700, y: 250, width: 68, height: 22, shape: ['OVAL', 68, 22, 0] },
          { primitiveId: 'U2-2', padNumber: '2', net: 'VCC_5V', layer: 1, x: 700, y: 300, width: 68, height: 22, shape: ['OVAL', 68, 22, 0] },
          { primitiveId: 'U2-3', padNumber: '3', net: 'ADJ_B', layer: 1, x: 700, y: 350, width: 68, height: 22, shape: ['OVAL', 68, 22, 0] },
        ],
      },
      {
        primitiveId: 'R7', designator: 'R7', layer: 1, x: 260, y: 300,
        pads: [
          { primitiveId: 'R7-1', padNumber: '1', net: 'SIG_FB', layer: 1, x: 220, y: 300, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
          { primitiveId: 'R7-2', padNumber: '2', net: 'VCC_5V', layer: 1, x: 300, y: 300, width: 44, height: 54, shape: ['RECT', 44, 54, 0] },
        ],
      },
      {
        primitiveId: 'U3', designator: 'U3', layer: 1, x: 120, y: 500,
        pads: [
          { primitiveId: 'U3-1', padNumber: '1', net: 'SIG_FB', layer: 1, x: 120, y: 500, width: 30, height: 30, shape: ['RECT', 30, 30, 0] },
        ],
      },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const pModel = extractPcbModelFromBoardDump(pwrRaw, 'pwr.json');
  const pRes = solveRouting(pModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, powerWidthMil: 16, clearanceMil: 5 });
  assert.equal(pRes.report.summary.routedNets, 2, 'VCC_5V (16 mil) and SIG_FB (6 mil) both route cleanly');
  assert.equal(pRes.report.applyable, true);
  assert.equal(pRes.report.summary.preflightBlockers, 0);
  const pLines = pRes.plan.flatMap((e) => e.lines.map((ln, idx) => ({ id: `${e.net}:${idx}`, net: e.net, layerId: pRes.report.signalLayerIds[ln.Layer] ?? 1, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: ln.Width || e.width })));
  const pCraft = evaluatePcbCraft({ ...pModel, copperLines: pLines, lines: pLines, vias: [] }, { profile: 'hand-solder' });
  assert.ok(
    !pCraft.dimensions.solderability.deductions.some((d) => d.rule === 'craft.solder.tombstone-width-asymmetry'),
    `R7 must not suffer tombstoning width asymmetry: ${JSON.stringify(pCraft.dimensions.solderability.deductions)}`,
  );

  // 7. Steiner multi-pad (4-pad) + crossing trapped nets
  const steinerRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [1000, 0], [1000, 700], [0, 700]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 700 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      { primitiveId: 'P1', designator: 'P1', layer: 1, x: 150, y: 150, pads: [{ primitiveId: 'P1-1', padNumber: '1', net: 'BUS', layer: 12, x: 150, y: 150, width: 50, height: 50, shape: ['ELLIPSE', 50, 50] }] },
      { primitiveId: 'P2', designator: 'P2', layer: 1, x: 500, y: 150, pads: [{ primitiveId: 'P2-1', padNumber: '1', net: 'BUS', layer: 12, x: 500, y: 150, width: 50, height: 50, shape: ['ELLIPSE', 50, 50] }] },
      { primitiveId: 'P3', designator: 'P3', layer: 1, x: 850, y: 150, pads: [{ primitiveId: 'P3-1', padNumber: '1', net: 'BUS', layer: 12, x: 850, y: 150, width: 50, height: 50, shape: ['ELLIPSE', 50, 50] }] },
      { primitiveId: 'P4', designator: 'P4', layer: 1, x: 500, y: 550, pads: [{ primitiveId: 'P4-1', padNumber: '1', net: 'BUS', layer: 12, x: 500, y: 550, width: 50, height: 50, shape: ['ELLIPSE', 50, 50] }] },
      { primitiveId: 'X1', designator: 'X1', layer: 1, x: 200, y: 350, pads: [{ primitiveId: 'X1-1', padNumber: '1', net: 'CROSS', layer: 1, x: 200, y: 350, width: 30, height: 30, shape: ['RECT', 30, 30, 0] }] },
      { primitiveId: 'X2', designator: 'X2', layer: 1, x: 800, y: 350, pads: [{ primitiveId: 'X2-1', padNumber: '1', net: 'CROSS', layer: 1, x: 800, y: 350, width: 30, height: 30, shape: ['RECT', 30, 30, 0] }] },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const sModel = extractPcbModelFromBoardDump(steinerRaw, 'steiner.json');
  const sRes = solveRouting(sModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5 });
  assert.equal(sRes.report.summary.routedNets, 2, '4-pad Steiner BUS and crossing CROSS both route cleanly');
  assert.equal(sRes.report.applyable, true);
  assert.equal(sRes.report.summary.preflightBlockers, 0);

  // 8. Off-grid SMD stub turning opposite perpendicular sign (prevents 45° acute hook like VSUP_5V)
  const oppStubRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [800, 0], [800, 600], [0, 600]], bbox: { minX: 0, minY: 0, maxX: 800, maxY: 600 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      {
        primitiveId: 'U1', designator: 'U1', layer: 1, x: 200, y: 381.9,
        pads: [
          { primitiveId: 'U1-1', padNumber: '1', net: 'VSUP_TEST', layer: 1, x: 200, y: 381.9, width: 44, height: 32, shape: ['RECT', 44, 32, 0] },
          // Block direct +Y exit from pad edge so router exits +X past 200 -> 230/240 and turns +Y (opposite -1.9 Y snap)
          { primitiveId: 'BLK1', padNumber: '2', net: 'BLOCK_A', layer: 1, x: 200, y: 425, width: 40, height: 26, shape: ['RECT', 40, 26, 0] },
        ],
      },
      {
        primitiveId: 'U2', designator: 'U2', layer: 1, x: 260, y: 500,
        pads: [
          { primitiveId: 'U2-1', padNumber: '1', net: 'VSUP_TEST', layer: 1, x: 260, y: 500, width: 44, height: 32, shape: ['RECT', 44, 32, 0] },
        ],
      },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const oppModel = extractPcbModelFromBoardDump(oppStubRaw, 'opp-stub.json');
  const oppRes = solveRouting(oppModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5 });
  assert.equal(oppRes.report.summary.routedNets, 1, 'VSUP_TEST routes cleanly');
  assert.equal(oppRes.report.applyable, true);
  assert.equal(oppRes.report.summary.preflightBlockers, 0);
  const oppLines = oppRes.plan.flatMap((e) => e.lines.map((ln, idx) => ({ id: `${e.net}:${idx}`, net: e.net, layerId: oppRes.report.signalLayerIds[ln.Layer] ?? 1, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: ln.Width || e.width })));
  const oppVias = oppRes.plan.flatMap((e) => e.vias.map(([x, y], idx) => ({ id: `${e.net}:v${idx}`, net: e.net, x, y, holeDiameter: 12, viaDiameter: 24, viaType: 'NORMAL' })));
  const oppCraft = evaluatePcbCraft({ ...oppModel, copperLines: oppLines, lines: oppLines, vias: oppVias }, { profile: 'hand-solder' });
  const oppRules = new Set(oppCraft.dimensions.routing.deductions.map((d) => d.rule));
  assert.ok(!oppRules.has('craft.routing.acute-bend'), `off-grid opposite-sign turn must not produce acute bend: ${JSON.stringify(oppCraft.dimensions.routing.deductions)}`);
  assert.ok(!oppRules.has('craft.routing.diagonal-pad-entry'), `off-grid opposite-sign turn must not produce diagonal pad exit: ${JSON.stringify(oppCraft.dimensions.routing.deductions)}`);

  // 9. Steiner 3-pad T-junction with off-grid bridge trunk (prevents 0° hairpin overshoot like AVDD_4V3)
  const teeRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [800, 0], [800, 600], [0, 600]], bbox: { minX: 0, minY: 0, maxX: 800, maxY: 600 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      { primitiveId: 'T1', designator: 'T1', layer: 1, x: 425.17, y: 150, pads: [{ primitiveId: 'T1-1', padNumber: '1', net: 'TEE_NET', layer: 1, x: 425.17, y: 150, width: 36, height: 36, shape: ['RECT', 36, 36, 0] }] },
      { primitiveId: 'T2', designator: 'T2', layer: 1, x: 425.17, y: 450, pads: [{ primitiveId: 'T2-1', padNumber: '1', net: 'TEE_NET', layer: 1, x: 425.17, y: 450, width: 36, height: 36, shape: ['RECT', 36, 36, 0] }] },
      { primitiveId: 'T3', designator: 'T3', layer: 1, x: 200, y: 300, pads: [{ primitiveId: 'T3-1', padNumber: '1', net: 'TEE_NET', layer: 1, x: 200, y: 300, width: 36, height: 36, shape: ['RECT', 36, 36, 0] }] },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const teeModel = extractPcbModelFromBoardDump(teeRaw, 'tee.json');
  const teeRes = solveRouting(teeModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5 });
  assert.equal(teeRes.report.summary.routedNets, 1, 'TEE_NET routes cleanly');
  assert.equal(teeRes.report.applyable, true);
  assert.equal(teeRes.report.summary.preflightBlockers, 0);
  const teeLines = teeRes.plan.flatMap((e) => e.lines.map((ln, idx) => ({ id: `${e.net}:${idx}`, net: e.net, layerId: teeRes.report.signalLayerIds[ln.Layer] ?? 1, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: ln.Width || e.width })));
  const teeVias = teeRes.plan.flatMap((e) => e.vias.map(([x, y], idx) => ({ id: `${e.net}:v${idx}`, net: e.net, x, y, holeDiameter: 12, viaDiameter: 24, viaType: 'NORMAL' })));
  const teeMerged = { ...teeModel, copperLines: teeLines, lines: teeLines, vias: teeVias };
  const teeConn = computeNetConnectivity(teeMerged).find((c) => c.net === 'TEE_NET');
  assert.equal(teeConn?.breaks ?? -1, 0, `TEE_NET must have 0 connectivity breaks: ${JSON.stringify(teeConn)}`);
  const teeCraft = evaluatePcbCraft(teeMerged, { profile: 'hand-solder' });
  assert.ok(
    !teeCraft.dimensions.routing.deductions.some((d) => d.rule === 'craft.routing.acute-bend'),
    `Steiner off-grid T-junction must not produce acute/0° hairpin bends: ${JSON.stringify(teeCraft.dimensions.routing.deductions)}`,
  );

  // 10. Differential-pair length-matching trombone tuning (USB_DP / USB_DM)
  const dpRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [1000, 0], [1000, 700], [0, 700]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 700 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      { primitiveId: 'C1', designator: 'U1', layer: 1, x: 150, y: 350, pads: [
        { primitiveId: 'U1-1', padNumber: '1', net: 'USB_DP', layer: 1, x: 150, y: 300, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
        { primitiveId: 'U1-2', padNumber: '2', net: 'USB_DM', layer: 1, x: 260, y: 400, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
      ] },
      { primitiveId: 'C2', designator: 'U2', layer: 1, x: 750, y: 350, pads: [
        { primitiveId: 'U2-1', padNumber: '1', net: 'USB_DP', layer: 1, x: 750, y: 300, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
        { primitiveId: 'U2-2', padNumber: '2', net: 'USB_DM', layer: 1, x: 750, y: 400, width: 24, height: 24, shape: ['RECT', 24, 24, 0] },
      ] },
    ],
    copper: { lines: [], vias: [], regions: [] },
  };
  const dpModel = extractPcbModelFromBoardDump(dpRaw, 'dp.json');
  const dpRes = solveRouting(dpModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5 });
  assert.equal(dpRes.report.summary.routedNets, 2, 'USB_DP and USB_DM both route cleanly');
  assert.equal(dpRes.report.applyable, true);
  assert.equal(dpRes.report.summary.preflightBlockers, 0);
  const dpLen = (net) => dpRes.plan.find((e) => e.net === net).lines.reduce((s, l) => s + Math.hypot(l.X2 - l.X1, l.Y2 - l.Y1), 0);
  const dpSkew = Math.abs(dpLen('USB_DP') - dpLen('USB_DM'));
  assert.ok(dpSkew <= 50, `diff-pair skew must be tuned <= 50 mil, got ${dpSkew.toFixed(2)} mil (tune=${JSON.stringify(dpRes.report.diffPairTuning)})`);
  assert.ok(dpRes.report.diffPairTuning.length === 1, 'expected diffPairTuning record for USB pair');

  // 11. Additive companion GND return vias beside forced high-speed layer transition
  const hsRaw = {
    copperLayers: 2,
    outline: { points: [[0, 0], [1000, 0], [1000, 700], [0, 700]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 700 } },
    rules: { source: 'live', clearanceMil: 5, trackWidthMil: 6, trackWidthMinMil: 5, viaDrillMil: 12, viaDiameterMil: 24, copperToEdgeMil: 10 },
    components: [
      { primitiveId: 'A1', designator: 'A1', layer: 1, x: 200, y: 350, pads: [{ primitiveId: 'A1-1', padNumber: '1', net: 'SPI_SCK', layer: 1, x: 200, y: 350, width: 30, height: 30, shape: ['RECT', 30, 30, 0] }] },
      { primitiveId: 'A2', designator: 'A2', layer: 1, x: 800, y: 350, pads: [{ primitiveId: 'A2-1', padNumber: '1', net: 'SPI_SCK', layer: 1, x: 800, y: 350, width: 30, height: 30, shape: ['RECT', 30, 30, 0] }] },
      { primitiveId: 'G1', designator: 'G1', layer: 1, x: 100, y: 100, pads: [{ primitiveId: 'G1-1', padNumber: '1', net: 'GND', layer: 12, x: 100, y: 100, width: 40, height: 40, shape: ['ELLIPSE', 40, 40] }] },
    ],
    copper: {
      lines: [{ primitiveId: 'BLK_WALL', net: 'BLOCKER', layer: 1, x1: 500, y1: 15, x2: 500, y2: 685, width: 12, locked: true }],
      vias: [{ primitiveId: 'GV0', net: 'GND', x: 100, y: 100, holeDiameter: 12, viaDiameter: 24 }],
      regions: [],
    },
  };
  const hsModel = extractPcbModelFromBoardDump(hsRaw, 'hs.json');
  const hsRes = solveRouting(hsModel, { beautify: true, rerouteAll: true, stepMil: 10, passes: 8, widthMil: 6, clearanceMil: 5, nets: ['SPI_SCK'] });
  assert.equal(hsRes.report.summary.routedNets, 1, 'SPI_SCK routes across blocker wall via Bottom');
  assert.equal(hsRes.report.applyable, true);
  assert.equal(hsRes.report.summary.preflightBlockers, 0);
  assert.ok(!hsRes.plan.some((e) => e.net === 'GND'), 'companion GND vias must NEVER emit a net:GND replacement in plan[]');
  assert.ok(hsRes.report.companionGndVias.length >= 1, 'expected additive companion GND return vias beside SPI_SCK vias');
  for (const gv of hsRes.report.companionGndVias) {
    assert.ok(gv.distMil <= 78, `companion GND via too far from signal via: ${gv.distMil} mil`);
  }
  const hsLines = [
    ...hsModel.copperLines,
    ...hsRes.plan.flatMap((e) => e.lines.map((ln, idx) => ({ id: `${e.net}:${idx}`, net: e.net, layerId: hsRes.report.signalLayerIds[ln.Layer] ?? 1, x1: ln.X1, y1: ln.Y1, x2: ln.X2, y2: ln.Y2, width: ln.Width || e.width }))),
  ];
  const hsVias = [
    ...hsModel.vias,
    ...hsRes.plan.flatMap((e) => e.vias.map(([x, y], idx) => ({ id: `${e.net}:v${idx}`, net: e.net, x, y, holeDiameter: 12, viaDiameter: 24, viaType: 'NORMAL' }))),
    ...hsRes.report.companionGndVias.map((v, idx) => ({ id: `CGND:${idx}`, net: 'GND', x: v.x, y: v.y, holeDiameter: 12, viaDiameter: 24, viaType: 'SUTURE' })),
  ];
  const hsCraft = evaluatePcbCraft({ ...hsModel, copperLines: hsLines, lines: hsLines, vias: hsVias }, { profile: 'hand-solder' });
  assert.ok(
    !hsCraft.dimensions.returnPath.deductions.some((d) => d.rule === 'craft.return.missing-companion-gnd-via'),
    `companion GND vias must clear missing-companion-gnd-via: ${JSON.stringify(hsCraft.dimensions.returnPath.deductions)}`,
  );

  // 12. Via minimization: high-speed net with clean single-layer detour avoids > 2 vias
  const hsSigEntry = hsRes.plan.find((e) => e.net === 'SPI_SCK');
  assert.ok(hsSigEntry.vias.length <= 2, `SPI_SCK should use <= 2 vias, got ${hsSigEntry.vias.length}`);
  const hsInvoke = buildPlanInvokeScript(hsRes.plan, { signalLayerIds: hsRes.report.signalLayerIds, companionGndVias: hsRes.report.companionGndVias });
  assert.ok(hsInvoke.includes('COMPANION_GND_VIAS') && hsInvoke.includes("'GND'"), 'buildPlanInvokeScript must emit additive companion GND vias');

  console.log('ALL_PCB_ROUTE_TESTS_PASSED', { routed: report.summary.routedNets, newLines: report.summary.newLines, newVias: report.summary.newVias });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
