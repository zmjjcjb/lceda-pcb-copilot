import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractPcbModelFromBoardDump } from '../scripts/pcb-model.mjs';
import { auditDsnFile, buildPlanInvokeScript, convertSesToPlan, normalizeBoardDump, solveRouting } from '../scripts/pcb-route.mjs';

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
  assert.equal(report.layerMap, '0=1,1=2');
  for (const entry of plan) {
    assert.equal(entry.failed, false);
    assert.ok(entry.lines.length >= 1);
    assert.ok(typeof entry.width === 'number');
    for (const ln of entry.lines) {
      assert.ok(ln.Layer === 0 || ln.Layer === 1);
      assert.ok(Number.isFinite(ln.X1) && Number.isFinite(ln.Y1) && Number.isFinite(ln.X2) && Number.isFinite(ln.Y2));
    }
  }
  // Verify generated invoke fallback JS parses cleanly as async body
  const js = buildPlanInvokeScript(plan, { signalLayerIds: report.signalLayerIds });
  assert.ok(new AsyncFunction('eda', js));

  // 2b. Hybrid-mode safety: nets with locked copper/vias are skipped by default (unless skipLocked: false)
  const lockedBoard = JSON.parse(JSON.stringify(rawBoard));
  lockedBoard.copper.lines.push({ primitiveId: 'lk1', net: 'SIG_A', layer: 1, x1: 100, y1: 200, x2: 180, y2: 200, width: 6, locked: true });
  const lockedModel = extractPcbModelFromBoardDump(lockedBoard, 'locked.json');
  const lkRes = solveRouting(lockedModel, { stepMil: 10, passes: 6, widthMil: 6, clearanceMil: 6 });
  assert.equal(lkRes.report.summary.skippedLockedNets, 1);
  assert.deepEqual(lkRes.report.skippedLockedNets, ['SIG_A']);
  assert.deepEqual(lkRes.plan.map((p) => p.net), ['SIG_B']);
  assert.equal(lkRes.report.summary.routedNets, 1);

  const lkAllow = solveRouting(lockedModel, { stepMil: 10, passes: 6, widthMil: 6, clearanceMil: 6, skipLocked: false });
  assert.equal(lkAllow.report.summary.skippedLockedNets, 0);
  assert.equal(lkAllow.report.summary.targetNets, 2);
  assert.ok(lkAllow.report.limitations.some((l) => l.includes('--allow-locked')));

  // Locked via also protects a net
  lockedBoard.copper.vias.push({ primitiveId: 'lv1', net: 'SIG_B', x: 180, y: 400, holeDiameter: 12, diameter: 24, locked: true });
  const lkViaRes = solveRouting(extractPcbModelFromBoardDump(lockedBoard, 'locked-via.json'), { stepMil: 10 });
  assert.equal(lkViaRes.report.summary.skippedLockedNets, 2);
  assert.equal(lkViaRes.report.summary.targetNets, 0);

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

  console.log('ALL_PCB_ROUTE_TESTS_PASSED', { routed: report.summary.routedNets, newLines: report.summary.newLines, newVias: report.summary.newVias });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
