import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  listCheckpoints,
  pruneCheckpoints,
  restoreCheckpoint,
  saveCheckpoint,
  verifyCheckpoint,
} from '../scripts/checkpoint.mjs';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-test-'));

try {
  // 1. .eprj3 folder (passing the manifest file resolves to parent folder)
  const projDir = path.join(tmpRoot, 'board_a');
  fs.mkdirSync(path.join(projDir, 'sch'), { recursive: true });
  const manifestFile = path.join(projDir, 'board_a.eprj3');
  const schFile = path.join(projDir, 'sch', 'main.esch2');
  fs.writeFileSync(manifestFile, '{"name":"board_a"}\n', 'utf8');
  fs.writeFileSync(schFile, 'original-v1\n', 'utf8');

  const cp1 = saveCheckpoint(manifestFile, { label: 'pre stage3' });
  assert.ok(cp1.id.endsWith('_pre-stage3'));
  assert.equal(cp1.manifest.fileCount, 2);
  // Store sits OUTSIDE the .eprj3 folder
  assert.ok(!cp1.store.startsWith(projDir + path.sep));

  // Mutate live project: edit sch, add extra file, delete manifest
  fs.writeFileSync(schFile, 'modified-v2\n', 'utf8');
  const extraFile = path.join(projDir, 'sch', 'junk.tmp');
  fs.writeFileSync(extraFile, 'junk', 'utf8');
  fs.unlinkSync(manifestFile);

  const v1 = verifyCheckpoint(projDir, cp1.id);
  assert.equal(v1.snapshotValid, true);
  assert.equal(v1.matchesLive, false);
  assert.deepEqual(v1.diff.added, ['sch/junk.tmp']);
  assert.deepEqual(v1.diff.removed, ['board_a.eprj3']);
  assert.deepEqual(v1.diff.modified, ['sch/main.esch2']);

  // Dry-run restore does not touch files
  const dry = restoreCheckpoint(projDir, cp1.id, { confirm: false });
  assert.equal(dry.dryRun, true);
  assert.equal(fs.readFileSync(schFile, 'utf8'), 'modified-v2\n');

  // Confirmed restore reverts all changes and creates a pre-restore safety snapshot
  const res = restoreCheckpoint(projDir, cp1.id, { confirm: true });
  assert.equal(res.restored, true);
  assert.ok(res.preRestoreId);
  assert.equal(fs.readFileSync(schFile, 'utf8'), 'original-v1\n');
  assert.equal(fs.existsSync(manifestFile), true);
  assert.equal(fs.existsSync(extraFile), false);

  const listed = listCheckpoints(projDir);
  assert.equal(listed.checkpoints.length, 2);

  // Prune keeps newest 1
  const pruned = pruneCheckpoints(projDir, { keep: 1 });
  assert.equal(pruned.kept, 1);
  assert.equal(pruned.removed.length, 1);

  // Corrupt snapshot must refuse to restore
  const remainingId = listCheckpoints(projDir).checkpoints[0].id;
  const corruptTarget = path.join(cp1.store, remainingId, 'data', 'sch', 'main.esch2');
  fs.writeFileSync(corruptTarget, 'tampered', 'utf8');
  assert.throws(() => restoreCheckpoint(projDir, remainingId, { confirm: true }), /corrupt/);

  // Store inside project folder rejected
  assert.throws(() => saveCheckpoint(projDir, { store: path.join(projDir, 'inside') }), /must not live inside/);

  // 2. Single file checkpoint (.epro2)
  const singleFile = path.join(tmpRoot, 'demo.epro2');
  fs.writeFileSync(singleFile, Buffer.from([1, 2, 3, 4]));
  const cpSingle = saveCheckpoint(singleFile, { label: 'v1' });
  fs.writeFileSync(singleFile, Buffer.from([9, 9, 9, 9]));
  restoreCheckpoint(singleFile, cpSingle.id, { confirm: true });
  assert.deepEqual(fs.readFileSync(singleFile), Buffer.from([1, 2, 3, 4]));

  console.log('ALL_CHECKPOINT_TESTS_PASSED');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
