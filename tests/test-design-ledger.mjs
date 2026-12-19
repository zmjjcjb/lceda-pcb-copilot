import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkInterpretationCoverage,
  computeKpis,
  createSkeletonIr,
  evaluatePowerTree,
  syncWorkflowHashes,
  validateIr,
} from '../scripts/design-ledger.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. Example carrier-v2-design-ir.json validates cleanly and rolls up 3V3 -> VBUS
const ex = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples', 'carrier-v2-design-ir.json'), 'utf8'));
const v = validateIr(ex);
assert.equal(v.ok, true, JSON.stringify(v.errors));
assert.equal(v.powerTree.rails.length, 2);
const vbus = v.powerTree.rails.find((r) => r.id === 'VBUS');
assert.ok(vbus.totalMaxA > 0.04, 'VBUS should include LDO output + Iq');
assert.ok(v.kpis.openManualDeferredCount === 1);
assert.ok(v.kpis.offboardModuleCount === 1);

// 2. Buck efficiency roll-up, missing converter auto-deferred, and over-current detection
const ir = createSkeletonIr({ name: 'smart-car', qualityTier: 'quality', drawMode: 'hybrid' });
ir.powerTree.rails = [
  { id: 'VBAT', voltageV: 7.4, converter: { type: 'batt', iMaxA: 3.0 }, loads: [{ name: 'motors', iMaxMa: 1000 }] },
  { id: '5V', parentRailId: 'VBAT', voltageV: 5.0, converter: { type: 'buck', efficiency: 0.85, iMaxA: 1.0 }, loads: [{ name: 'enc', iMaxMa: 200 }] },
  { id: '3V3', parentRailId: '5V', voltageV: 3.3, converter: { type: 'ldo', iMaxA: 0.5 }, loads: [{ name: 'mcu', iMaxMa: 100 }] },
  { id: 'AUX', parentRailId: 'VBAT', voltageV: 12.0 }, // missing converter -> auto-deferred!
];
const pt = evaluatePowerTree(ir);
assert.equal(pt.ok, true);
const r5 = pt.rails.find((r) => r.id === '5V');
assert.ok(Math.abs(r5.totalMaxA - 0.3) < 0.001, '5V = 0.2 direct + 0.1 LDO');
const rBat = pt.rails.find((r) => r.id === 'VBAT');
// expected reflected = 5 * 0.3 / (0.85 * 7.4) = 0.23847 A
assert.ok(Math.abs(rBat.reflectedMaxA - 0.2385) < 0.002);
assert.equal(pt.autoDeferred.length, 1);
assert.match(pt.autoDeferred[0].category, /电流预算未核对/);

// Over-current & impossible LDO (Vin < Vout)
ir.powerTree.rails.push({ id: 'BAD_LDO', parentRailId: '3V3', voltageV: 5.0, converter: { type: 'ldo', iMaxA: 0.1 }, loads: [{ name: 'x', iMaxMa: 200 }] });
const ptBad = evaluatePowerTree(ir);
assert.equal(ptBad.ok, false);
assert.ok(ptBad.errors.some((e) => e.includes('over-current')));
assert.ok(ptBad.errors.some((e) => e.includes('cannot regulate')));

// 3. Dirty invalidation when requirements/architecture change
const stIr = createSkeletonIr({ name: 'dirty-test' });
syncWorkflowHashes(stIr);
for (const s of ['requirements', 'architecture', 'schematic', 'simulation', 'pcb', 'release']) {
  stIr.workflow.stages[s].status = 'done';
}
stIr.requirements.summary = 'Changed voltage to 24V';
const inv1 = syncWorkflowHashes(stIr);
assert.equal(inv1.invalidated.length, 5, 'all stages downstream of requirements marked stale');
assert.equal(stIr.workflow.stages.requirements.status, 'done');
assert.equal(stIr.workflow.stages.schematic.status, 'stale');

// 4. Supply-chain KPIs (EOL, NRND, extended unique count, single-source critical)
ir.modules = [{ id: 'core', name: 'Core', critical: true, kind: 'boardIntegrated', status: 'confirmed', params: [{ name: 'V', value: '3.3', provenance: 'datasheet' }, { name: 'T', value: '25', provenance: 'assumed' }] }];
ir.bom = [
  { refdes: 'U1', module: 'core', mpn: 'MCU', lcsc: 'C10001', qty: 1, unitPrice: 10, stock: 5, lcscTier: 'extended', lifecycle: 'nrnd', alternates: [] },
  { refdes: 'U2', module: 'core', mpn: 'MCU', lcsc: 'C10001', qty: 1, unitPrice: 10, stock: 5, lcscTier: 'extended', lifecycle: 'eol', alternates: ['ALT1'] },
  { refdes: 'R1', module: 'core', mpn: '10k', lcsc: '', qty: 2, stock: 1, lcscTier: 'none', lifecycle: 'active' },
];
const kpi = computeKpis(ir, { boardQty: 5 });
assert.equal(kpi.extendedUniqueCount, 1, 'same LCSC C10001 counted once');
assert.equal(kpi.singleSourceCriticalCount, 2, 'U1 and R1 lack alternates');
assert.equal(kpi.nrndCount, 1);
assert.equal(kpi.eolCount, 1);
assert.equal(kpi.outOfStockCount, 1, 'R1 stock 1 < 2*5');
assert.equal(kpi.unverifiedParams, 1, 'assumed param counted unverified');

// 5. Interpretation coverage check catches omitted designators
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-interp-'));
try {
  const esch = path.join(tmp, 's.esch2');
  fs.writeFileSync(esch, [
    '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p1"}|',
    '{"type":"COMPONENT","id":"c1"}||{"x":0,"y":0}|',
    '{"type":"ATTR","id":"a1"}||{"parentId":"c1","key":"Designator","value":"U1"}|',
    '{"type":"COMPONENT","id":"c2"}||{"x":10,"y":0}|',
    '{"type":"ATTR","id":"a2"}||{"parentId":"c2","key":"Designator","value":"R1"}|',
    '{"type":"COMPONENT","id":"c3"}||{"x":20,"y":0}|',
    '{"type":"ATTR","id":"a3"}||{"parentId":"c3","key":"Designator","value":"R10"}|',
  ].join('\n'));
  const notes = path.join(tmp, 'notes.md');
  fs.writeFileSync(notes, 'Board uses U1 and R10 only.\n');
  const cov = checkInterpretationCoverage(esch, notes);
  assert.equal(cov.ok, false);
  assert.deepEqual(cov.omitted.map((o) => o.designator), ['R1'], 'word boundary must not confuse R10 with R1');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 6. PCB dual-axis mode (pcbMode x pcbRouteMode) & craftProfile validation + reminder warnings
const mUnset = createSkeletonIr({ name: 'mode-unset' });
assert.equal(mUnset.meta.pcbMode, null);
assert.equal(mUnset.meta.craftProfile, 'balanced');
assert.equal(mUnset.meta.pcbRouteMode, null);
assert.deepEqual(mUnset.pcb.criticalNets, []);
const vUnset = validateIr(mUnset);
assert.equal(vUnset.ok, true);
assert.ok(vUnset.warnings.some((w) => w.includes('meta.pcbMode is not set')), 'unset pcbMode should emit reminder warning');
assert.ok(vUnset.warnings.some((w) => w.includes('meta.pcbRouteMode is not set')), 'unset pcbRouteMode should emit reminder warning');
assert.ok(v.warnings.some((w) => w.includes('meta.pcbMode is not set')), 'legacy IR without pcbMode should emit reminder warning');
assert.ok(v.warnings.some((w) => w.includes('meta.pcbRouteMode is not set')), 'legacy IR without pcbRouteMode should emit reminder warning');

for (const [pcbMode, craftProfile, pcbRouteMode] of [
  ['standard', 'balanced', 'router'],
  ['standard', 'hand-solder', 'hybrid'],
  ['master', 'smt-compact', 'router'],
  ['master', 'exam', 'hybrid'],
]) {
  const mOk = createSkeletonIr({ name: `mode-${pcbMode}-${pcbRouteMode}`, pcbMode, craftProfile, pcbRouteMode });
  const vOk = validateIr(mOk);
  assert.equal(vOk.ok, true, JSON.stringify(vOk.errors));
  assert.ok(!vOk.warnings.some((w) => w.includes('meta.pcbMode is not set')));
  assert.ok(!vOk.warnings.some((w) => w.includes('meta.pcbRouteMode is not set')));
}

const mManual = createSkeletonIr({ name: 'mode-manual', pcbMode: 'master', pcbRouteMode: 'manual' });
const vManual = validateIr(mManual);
assert.equal(vManual.ok, true, JSON.stringify(vManual.errors));
assert.ok(!vManual.warnings.some((w) => w.includes('meta.pcbRouteMode is not set')));
assert.ok(vManual.warnings.some((w) => w.includes('stop-loss')), 'manual pcbRouteMode should warn on cost and stop-loss');

const mBad = createSkeletonIr({ name: 'mode-bad', pcbMode: 'turbo', craftProfile: 'ultra', pcbRouteMode: 'magic' });
const vBad = validateIr(mBad);
assert.equal(vBad.ok, false);
assert.ok(vBad.errors.some((e) => e.includes('Invalid meta.pcbMode')));
assert.ok(vBad.errors.some((e) => e.includes('Invalid meta.craftProfile')));
assert.ok(vBad.errors.some((e) => e.includes('Invalid meta.pcbRouteMode')));

console.log('ALL_DESIGN_LEDGER_TESTS_PASSED');
