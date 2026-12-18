import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adoptTrial, beginRound, discardTrial, formatTrialsMarkdown, listTrials, recordTrial, rollbackRound } from '../scripts/pcb-trials.mjs';

const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

function writeBoard(dir, routed) {
  fs.mkdirSync(path.join(dir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'demo.eprj3'), '{}');
  const lines = [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp1' }),
    rec({ type: 'META', id: 'META' }, { title: 'P1' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: 0, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Demo' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bot', use: true }),
    rec({ type: 'POLY', id: 'o1' }, { layerId: 11, width: 6, path: [0, 0, 'L', 500, 0, 500, 500, 0, 500, 0, 0] }),
    rec({ type: 'COMPONENT', id: 'a' }, { x: 100, y: 100, layerId: 1 }),
    rec({ type: 'ATTR', id: 'ad' }, { parentId: 'a', key: 'Designator', value: 'J1' }),
    rec({ type: 'ATTR', id: 'af' }, { parentId: 'a', key: 'Footprint', value: 'fp1' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","a","1","p1"]' }, { padNet: 'SIG' }),
    rec({ type: 'COMPONENT', id: 'b' }, { x: 300, y: 100, layerId: 1 }),
    rec({ type: 'ATTR', id: 'bd' }, { parentId: 'b', key: 'Designator', value: 'J2' }),
    rec({ type: 'ATTR', id: 'bf' }, { parentId: 'b', key: 'Footprint', value: 'fp1' }),
    rec({ type: 'PAD_NET', id: '["PAD_NET","b","1","p1"]' }, { padNet: 'SIG' }),
  ];
  if (routed === 'good') {
    lines.push(rec({ type: 'LINE', id: 'l1' }, { netName: 'SIG', layerId: 1, startX: 100, startY: 100, endX: 300, endY: 100, width: 8 }));
  } else if (routed === 'via') {
    lines.push(rec({ type: 'LINE', id: 'l1' }, { netName: 'SIG', layerId: 1, startX: 100, startY: 100, endX: 200, endY: 100, width: 8 }));
    lines.push(rec({ type: 'VIA', id: 'v1' }, { netName: 'SIG', centerX: 200, centerY: 100, holeDiameter: 12, viaDiameter: 24 }));
    lines.push(rec({ type: 'LINE', id: 'l2' }, { netName: 'SIG', layerId: 2, startX: 200, startY: 100, endX: 300, endY: 100, width: 8 }));
  }
  fs.writeFileSync(path.join(dir, 'pcb', 'demo.epcb2'), lines.join('\n'));
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-pcb-trials-'));
try {
  const proj = path.join(tmpRoot, 'demo');
  writeBoard(proj, 'none');

  const r1 = beginRound(proj, { note: 'Route SIG' });
  assert.equal(r1.round.baseline.unroutedBreaks, 1);

  // Trial 1: 0 vias
  writeBoard(proj, 'good');
  const drcPass = path.join(tmpRoot, 'drc-pass.json');
  fs.writeFileSync(drcPass, JSON.stringify({ passed: true, violations: [] }));
  const t1 = recordTrial(proj, { label: 'direct', engine: 'pcb-route', drcPath: drcPass });
  assert.equal(t1.trial.id, 'R1-T1');
  assert.equal(t1.trial.metrics.unroutedBreaks, 0);
  assert.equal(t1.trial.deltaVsBase.breaks, -1);
  assert.equal(t1.trial.metrics.drc.passed, true);

  // Trial 2: 1 via
  writeBoard(proj, 'via');
  const t2 = recordTrial(proj, { label: 'hop', engine: 'easyeda-solve', note: 'uses 1 via' });
  assert.equal(t2.trial.id, 'R1-T2');
  assert.equal(t2.trial.metrics.viaCount, 1);

  // Discard T2
  const disc = discardTrial(proj, 'R1-T2', { reason: 'extra via' });
  assert.equal(disc.trial.status, 'discarded');

  // Dry-run adopt T1 does not mutate
  const dry = adoptTrial(proj, 'R1-T1', { confirm: false });
  assert.equal(dry.dryRun, true);
  assert.ok(fs.readFileSync(path.join(proj, 'pcb', 'demo.epcb2'), 'utf8').includes('"VIA"'));

  // Confirmed adopt T1 restores 0-via file
  const adopted = adoptTrial(proj, 'R1-T1', { confirm: true });
  assert.equal(adopted.adopted, true);
  assert.ok(!fs.readFileSync(path.join(proj, 'pcb', 'demo.epcb2'), 'utf8').includes('"VIA"'));

  const listed = listTrials(proj);
  const md = formatTrialsMarkdown(listed);
  assert.ok(md.includes('R1-T1') && md.includes('**adopted**') && md.includes('DRC PASS'));

  // Round 2 rollback
  const r2 = beginRound(proj, { note: 'Experiment' });
  writeBoard(proj, 'via');
  recordTrial(proj, { label: 'exp', engine: 'manual' });
  const rbDry = rollbackRound(proj, { roundNo: r2.round.round, confirm: false });
  assert.equal(rbDry.dryRun, true);
  const rb = rollbackRound(proj, { roundNo: r2.round.round, confirm: true });
  assert.equal(rb.rolledBack, true);
  assert.ok(!fs.readFileSync(path.join(proj, 'pcb', 'demo.epcb2'), 'utf8').includes('"VIA"'));

  console.log('ALL_PCB_TRIALS_TESTS_PASSED', { rounds: listTrials(proj).rounds.length });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
