import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectCriticalNets, compilePcbPlan, validatePcbSpec } from '../scripts/pcb-plan.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. Real carrier-v2 design-ir example
const example = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples', 'carrier-v2-design-ir.json'), 'utf8'));
const vOk = validatePcbSpec(example);
assert.equal(vOk.ok, true, `carrier-v2 pcb spec should be valid: ${JSON.stringify(vOk.errors)}`);
assert.equal(vOk.layers, 4);

const compiled = compilePcbPlan(example);
assert.ok(compiled.cliScript.includes('easyeda pcb pour-rebuild'));
assert.ok(compiled.cliScript.includes('easyeda pcb lock'));
assert.ok(!/easyeda pcb autoroute\b/.test(compiled.cliScript), 'must never emit official autoroute');
assert.ok(new AsyncFunction('eda', compiled.invokeScript), 'invoke JS must parse cleanly');

// 2. Invalid spec triggers deterministic errors & warnings
const bad = {
  pcb: {
    boardOutlineMm: { width: 120, height: 80 },
    stackup: { layers: 3, order: ['TOP', 'BOT'] },
    rules: { minTraceMil: 2, viaDrillMil: 20, viaOdMil: 18 },
    diffPairs: [
      { name: 'USB', positive: 'DP', negative: 'DP' },
      { name: 'USB', positive: 'A', negative: 'B' },
    ],
    keepouts: [
      { name: 'K1', layers: [1], prohibit: ['BOGUS'], rectMm: [10, 10, 5, 5] },
    ],
  },
};
const vBad = validatePcbSpec(bad);
assert.equal(vBad.ok, false);
assert.ok(vBad.errors.some((e) => e.includes('layers must be')));
assert.ok(vBad.errors.some((e) => e.includes('viaOdMil')));
assert.ok(vBad.errors.some((e) => e.includes('identical')));
assert.ok(vBad.errors.some((e) => e.includes('BOGUS')));
assert.ok(vBad.warnings.some((w) => w.includes('100x100')));
assert.throws(() => compilePcbPlan(bad), /Invalid PCB spec/);

// 3. collectCriticalNets & routeMode-specific CLI plan comments
const critIr = {
  meta: { name: 'dual-axis', pcbMode: 'master', craftProfile: 'hand-solder', pcbRouteMode: 'hybrid' },
  pcb: {
    stackup: { layers: 2 },
    boardOutlineMm: { width: 40, height: 30 },
    criticalNets: ['VBUS', 'SW_NODE', 'USB_DP'],
    diffPairs: [{ name: 'USB', positive: 'USB_DP', negative: 'USB_DM' }],
  },
};
assert.deepEqual(collectCriticalNets(critIr.pcb), ['SW_NODE', 'USB_DM', 'USB_DP', 'VBUS']);
const cHybrid = compilePcbPlan(critIr);
assert.ok(cHybrid.cliScript.includes('pcbMode=master (hand-solder) | pcbRouteMode=hybrid'));
assert.ok(cHybrid.cliScript.includes('--skip-critical-from'));
assert.ok(cHybrid.cliScript.includes('SW_NODE, USB_DM, USB_DP, VBUS'));
assert.ok(!/easyeda pcb autoroute\b/.test(cHybrid.cliScript));

const cRouter = compilePcbPlan({ ...critIr, meta: { ...critIr.meta, pcbRouteMode: 'router' } });
assert.ok(cRouter.cliScript.includes('[router] Fast, low-token'));
assert.ok(!cRouter.cliScript.includes('--skip-critical-from'));

const cManual = compilePcbPlan({ ...critIr, meta: { ...critIr.meta, pcbRouteMode: 'manual' } });
assert.ok(cManual.cliScript.includes('[manual] AI hand-routing'));
assert.ok(cManual.cliScript.includes('2-3 failed'));
assert.ok(cManual.cliScript.includes('route check'));

assert.throws(
  () => compilePcbPlan({ ...critIr, meta: { ...critIr.meta, pcbRouteMode: 'bogus' } }),
  /Invalid meta.pcbRouteMode/,
);
const legacyPairIr = {
  pcb: {
    stackup: { layers: 2 },
    diffPairs: [{ name: 'USB', pos: 'USB_DP', neg: 'USB_DM' }],
  },
};
assert.equal(validatePcbSpec(legacyPairIr).ok, true, 'legacy pos/neg diff-pair aliases should validate');
assert.deepEqual(collectCriticalNets(legacyPairIr.pcb), ['USB_DM', 'USB_DP']);
assert.ok(compilePcbPlan(legacyPairIr).cliScript.includes('--positive \'USB_DP\' --negative \'USB_DM\''));
const vBadCrit = validatePcbSpec({ pcb: { stackup: { layers: 2 }, criticalNets: ['VBUS', '', 'VBUS'] } });
assert.equal(vBadCrit.ok, false);
assert.ok(vBadCrit.warnings.some((w) => w.includes('Duplicate net "VBUS"')));
const vBadCritType = validatePcbSpec({ pcb: { stackup: { layers: 2 }, criticalNets: 'VBUS' } });
assert.equal(vBadCritType.ok, false);

console.log('ALL_PCB_PLAN_TESTS_PASSED', { exampleWarnings: vOk.warnings.length, badErrors: vBad.errors.length });
