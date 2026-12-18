import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildExampleSpec,
  generateInvokeScript,
  splitWiresAtTJunctions,
  validateSpec,
} from '../scripts/sch-beautify.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. T-junction splitting (single + multi-T + polyline + deduplication)
const split = splitWiresAtTJunctions([
  { points: [100, 100, 400, 100], net: 'BUS' },
  { points: [200, 100, 200, 50] },
  { points: [300, 100, 300, 150, 350, 150] },
  { points: [100, 100, 200, 100] }, // duplicate after split
]);
assert.equal(split.splitCount, 2);
// 3 horizontal segments + 200 vertical + 300 vertical + 300->350 horizontal = 6
assert.equal(split.segments.length, 6);
assert.equal(split.segments.filter((s) => s.net === 'BUS').length, 1);

// Diagonal wire rejected
assert.throws(() => splitWiresAtTJunctions([{ points: [0, 0, 10, 15] }]), /Non-orthogonal/);

// 2. Validation catches overlap, title block, margin, grid, upside-down flag
const badCheck = validateSpec({
  mode: 'layout',
  zones: [
    { bounds: [35, 400, 200, 500], title: 'A' },
    { bounds: [180, 420, 300, 520], title: 'B' }, // overlaps A
    { bounds: [500, 50, 650, 180], title: 'C' }, // overlaps A4 title block
    { bounds: [37, 250, 150, 350], title: 'D' }, // off 5-raw grid
  ],
  flags: [{ type: 'Ground', net: 'GND', x: 100, y: 100, rotation: 180 }],
});
assert.equal(badCheck.valid, false);
assert.ok(badCheck.errors.some((e) => e.includes('overlap')));
assert.ok(badCheck.errors.some((e) => e.includes('title block')));
assert.ok(badCheck.warnings.some((w) => w.includes('5-raw-unit grid')));
assert.ok(badCheck.warnings.some((w) => w.includes('180')));

// 3. Example template & carrier-v2 example spec are clean and generate syntactically valid async JS
for (const spec of [
  buildExampleSpec(),
  JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples', 'carrier-v2-beautify.json'), 'utf8')),
]) {
  const v = validateSpec(spec);
  assert.equal(v.valid, true, JSON.stringify(v.errors));
  assert.equal(v.warnings.length, 0, JSON.stringify(v.warnings));
  const gen = generateInvokeScript(spec, { dryRun: true });
  new AsyncFunction('eda', gen.script);
  assert.ok(gen.script.includes('hideExternal'));
  assert.ok(gen.script.includes('"dryRun": true'));
}

// 4. Layout mode embeds split wires and align-resolved attrs
const layoutGen = generateInvokeScript({
  mode: 'layout',
  zones: [{ bounds: [35, 400, 400, 700], title: 'Test', subtitle: 'Sub', notes: ['L1', 'L2'] }],
  attrs: { R1: { des: [100, 520, 'CENTER_BOTTOM', 9], val: [100, 480, 'CENTER_TOP', 8] } },
  wires: [
    { points: [100, 500, 300, 500], net: 'SIG' },
    { points: [200, 500, 200, 450] },
  ],
  flags: [{ type: 'Ground', net: 'GND', x: 200, y: 450 }],
  nc: { U1: [1, 2] },
});
new AsyncFunction('eda', layoutGen.script);
assert.equal(layoutGen.splitCount, 1);
assert.equal(layoutGen.wireSegments, 3);
const specMatch = layoutGen.script.match(/const SPEC = (\{[\s\S]*?\n\});/);
assert.ok(specMatch, 'SPEC block found');
const embeddedSpec = JSON.parse(specMatch[1]);
assert.deepEqual(embeddedSpec.attrs.R1.des, [100, 520, 6, 9]); // CENTER_BOTTOM = 6
assert.deepEqual(embeddedSpec.attrs.R1.val, [100, 480, 4, 8]); // CENTER_TOP = 4

// 5. Hybrid repeated-pattern expansion (decouplingBanks + 2D arrays)
const hybridGen = generateInvokeScript({
  mode: 'layout',
  zones: [{ bounds: [35, 350, 900, 780], title: 'Hybrid' }],
  decouplingBanks: [
    { origin: [100, 600], pitchX: 40, count: 3, railNet: '3V3', designators: ['C1', 'C2', 'C3'] },
  ],
  arrays: [
    { origin: [400, 650], rows: 2, cols: 2, pitchX: 50, pitchY: 50, rowNetPrefix: 'R', colNetPrefix: 'C', designators: [['D1', 'D2'], ['D3', 'D4']] },
  ],
});
new AsyncFunction('eda', hybridGen.script);
const hSpec = JSON.parse(hybridGen.script.match(/const SPEC = (\{[\s\S]*?\n\});/)[1]);
assert.equal(hSpec.flags.length, 2, 'shared 3V3 + GND flags');
assert.deepEqual(hSpec.components.C2, { x: 140, y: 600, rotation: 90 });
assert.ok(hSpec.components.D4, '2x2 matrix designators placed');
assert.ok(hybridGen.splitCount >= 2, 'shared rails split at T-junctions');

console.log('ALL_SCH_BEAUTIFY_TESTS_PASSED');
