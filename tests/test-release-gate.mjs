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
  assert.ok(fs.existsSync(path.join(outDir, 'verified', 'gerber.zip')));
  assert.ok(fs.existsSync(path.join(outDir, 'verified', 'release-manifest.json')));

  console.log('ALL_RELEASE_GATE_TESTS_PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
