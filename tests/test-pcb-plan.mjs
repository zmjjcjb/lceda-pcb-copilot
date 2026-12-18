import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePcbPlan, validatePcbSpec } from '../scripts/pcb-plan.mjs';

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

console.log('ALL_PCB_PLAN_TESTS_PASSED', { exampleWarnings: vOk.warnings.length, badErrors: vBad.errors.length });
