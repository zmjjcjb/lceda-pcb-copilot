import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stageRelease } from '../scripts/release-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-test-'));

try {
  const artOk = path.join(tmp, 'gerber.zip');
  fs.writeFileSync(artOk, 'PK-mock-gerber-data');
  const artEmpty = path.join(tmp, 'empty.csv');
  fs.writeFileSync(artEmpty, '');
  const outDir = path.join(tmp, 'release');

  // 1. Draft allows staging even with audit blockers (marks watermarked=true)
  const d1 = stageRelease({
    tier: 'draft',
    outDir,
    audit: { counts: { blocker: 2, warning: 1 } },
    artifacts: [artOk],
  });
  assert.equal(d1.staged, true);
  assert.equal(d1.manifest.watermarked, true);
  assert.equal(d1.manifest.files.length, 1);

  // 2. Verified rejects missing audit, blockers, blocking deferred, empty artifact
  const vNoAudit = stageRelease({ tier: 'verified', outDir, artifacts: [artOk] });
  assert.equal(vNoAudit.staged, false);
  assert.ok(fs.existsSync(vNoAudit.reportPath));

  const vBlocked = stageRelease({
    tier: 'verified',
    outDir,
    audit: { counts: { blocker: 1, warning: 0 } },
    ir: { meta: { name: 'x' }, deferred: [{ id: 'D1', status: 'open', blocksRelease: true, summary: 'todo' }], powerTree: { rails: [] } },
    artifacts: [artOk, artEmpty],
  });
  assert.equal(vBlocked.staged, false);
  assert.ok(vBlocked.gate.failures.length >= 3);
  assert.equal(fs.existsSync(path.join(outDir, 'verified')), false, 'verified/ must not be created when blocked');

  // 3. Verified succeeds when all gates pass (non-blocking deferred allowed & logged)
  const vOk = stageRelease({
    tier: 'verified',
    outDir,
    audit: { counts: { blocker: 0, warning: 0 } },
    epro2Verify: { ok: true },
    ir: { meta: { name: 'demo', version: 'V2.0' }, deferred: [{ id: 'D2', status: 'open', blocksRelease: false, summary: 'optional' }], powerTree: { rails: [] } },
    artifacts: [artOk],
  });
  assert.equal(vOk.staged, true);
  assert.equal(vOk.manifest.watermarked, false);
  assert.equal(vOk.manifest.openDeferred.length, 1);
  assert.equal(vOk.manifest.pcbMode, 'standard');
  assert.equal(vOk.manifest.pcbRouteMode, null);
  assert.equal(vOk.manifest.craftSummary, null);
  assert.ok(
    vOk.gate.warnings.some((w) => w.includes('PCB Master craft-score not attached')),
    'standard mode without craft should emit reminder warning',
  );
  assert.ok(fs.existsSync(path.join(outDir, 'verified', 'gerber.zip')));
  assert.ok(fs.existsSync(path.join(outDir, 'verified', 'release-manifest.json')));

  // 4. Master mode without craft warns softly; strictCraft blocks when omitted
  const vMasterMissing = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-master-missing'),
    audit: { counts: { blocker: 0, warning: 0 } },
    ir: { meta: { name: 'demo', pcbMode: 'master', pcbRouteMode: 'hybrid' }, deferred: [], powerTree: { rails: [] } },
    artifacts: [artOk],
  });
  assert.equal(vMasterMissing.staged, true);
  assert.equal(vMasterMissing.manifest.pcbRouteMode, 'hybrid');
  assert.ok(vMasterMissing.gate.warnings.some((w) => w.includes('PCB mode is "master"')));

  const vStrictMissing = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-strict-missing'),
    audit: { counts: { blocker: 0, warning: 0 } },
    strictCraft: true,
    artifacts: [artOk],
  });
  assert.equal(vStrictMissing.staged, false);
  assert.ok(vStrictMissing.gate.failures.some((f) => f.includes('--strict-craft')));

  // 5. Low craft score warns softly by default, blocks under strictCraft
  const lowCraft = { profile: 'balanced', score: 70, rawGrade: 'C', effectiveGrade: 'C', blocked: false };
  const vLowSoft = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-low-soft'),
    audit: { counts: { blocker: 0, warning: 0 } },
    craft: lowCraft,
    artifacts: [artOk],
  });
  assert.equal(vLowSoft.staged, true);
  assert.ok(vLowSoft.gate.warnings.some((w) => w.includes('70/100')));
  assert.equal(vLowSoft.manifest.craftSummary.score, 70);

  const vLowStrict = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-low-strict'),
    audit: { counts: { blocker: 0, warning: 0 } },
    craft: lowCraft,
    strictCraft: true,
    artifacts: [artOk],
  });
  assert.equal(vLowStrict.staged, false);
  assert.ok(vLowStrict.gate.failures.some((f) => f.includes('70/100')));

  // 6. Craft hard blocker blocks verified even with high score
  const vCraftBlocked = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-craft-blocked'),
    audit: { counts: { blocker: 0, warning: 0 } },
    craft: { profile: 'hand-solder', score: 95, rawGrade: 'S', effectiveGrade: 'F (BLOCKED)', blocked: true, blocking: [{ id: 'x' }, { id: 'y' }] },
    artifacts: [artOk],
  });
  assert.equal(vCraftBlocked.staged, false);
  assert.ok(vCraftBlocked.gate.failures.some((f) => f.includes('2 hard blocker(s)')));

  // 7. High craft score passes cleanly with craftSummary and no craft warning
  const vCraftHigh = stageRelease({
    tier: 'verified',
    outDir: path.join(tmp, 'rel-craft-high'),
    audit: { counts: { blocker: 0, warning: 0 } },
    craft: { profile: 'hand-solder', score: 92, rawGrade: 'A', effectiveGrade: 'A', blocked: false },
    artifacts: [artOk],
  });
  assert.equal(vCraftHigh.staged, true);
  assert.equal(vCraftHigh.manifest.pcbMode, 'master');
  assert.deepEqual(vCraftHigh.manifest.craftSummary, {
    profile: 'hand-solder',
    score: 92,
    rawGrade: 'A',
    effectiveGrade: 'A',
    blocked: false,
  });
  assert.ok(!vCraftHigh.gate.warnings.some((w) => /craft/i.test(w)));

  console.log('ALL_RELEASE_GATE_TESTS_PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
