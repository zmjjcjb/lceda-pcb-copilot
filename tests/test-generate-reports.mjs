import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateReports, scanSimLogs } from '../scripts/generate-reports.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-reports-test-'));

try {
  const ir = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples', 'carrier-v2-design-ir.json'), 'utf8'));
  const simDir = path.join(tmp, 'sim');
  fs.mkdirSync(simDir);
  fs.writeFileSync(path.join(simDir, 'buck.log'), 'vout_avg: avg(v(out))=3.302 FROM 0 TO 5m\npm_deg: ph(v(fb))=58.4\n');
  fs.writeFileSync(path.join(simDir, 'bad.log'), 'Fatal error: Singular matrix at node 3\n');

  const logs = scanSimLogs(simDir);
  assert.equal(logs.length, 2);
  assert.equal(logs.find((l) => l.file === 'buck.log').status, 'OK');
  assert.equal(logs.find((l) => l.file === 'bad.log').status, 'FAIL');

  const outDir = path.join(tmp, 'docs');
  const r1 = generateReports(ir, {
    outDir,
    audit: { counts: { blocker: 0, warning: 0, info: 1, pass: 2 }, findings: { blocker: [], warning: [], info: [], pass: [] } },
    simLogs: logs,
    boardQty: 10,
  });
  assert.equal(Object.keys(r1.files).length, 4);
  const calc = fs.readFileSync(path.join(outDir, '02-calculations.md'), 'utf8');
  assert.ok(calc.includes('vout_avg=3.302'));
  assert.ok(calc.includes('Singular matrix'));
  const rep = fs.readFileSync(path.join(outDir, '04-design-report.md'), 'utf8');
  assert.ok(rep.includes('AUDIT GATE PASSED'));
  assert.ok(rep.includes('DEF-01'));

  // Edit an AI_NARRATIVE slot and verify regeneration preserves it while refreshing numbers
  const selPath = path.join(outDir, '01-selection-rationale.md');
  const edited = fs.readFileSync(selPath, 'utf8').replace(
    /<!-- AI_NARRATIVE:start:selection-rationale -->[\s\S]*?<!-- AI_NARRATIVE:end:selection-rationale -->/,
    '<!-- AI_NARRATIVE:start:selection-rationale -->\nCUSTOM_PROSE_KEEP_ME_12345\n<!-- AI_NARRATIVE:end:selection-rationale -->',
  );
  fs.writeFileSync(selPath, edited, 'utf8');

  ir.bom[0].unitPrice = 99.0;
  generateReports(ir, { outDir, audit: null, simLogs: [] });
  const selAfter = fs.readFileSync(selPath, 'utf8');
  assert.ok(selAfter.includes('CUSTOM_PROSE_KEEP_ME_12345'), 'AI_NARRATIVE slot must be preserved across regeneration');
  assert.ok(selAfter.includes('99'), 'numeric BOM table must refresh deterministically');
  assert.ok(selAfter.includes('DRAFT — NOT PASSED AUDIT GATE'), 'missing audit triggers draft warning banner');

  console.log('ALL_GENERATE_REPORTS_TESTS_PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
