import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const suite = [
  'test-repo-integrity.mjs',
  'test-micu-bridge.mjs',
  'test-lceda-bridge.mjs',
  'test-checkpoint.mjs',
  'test-epro2-verify.mjs',
  'test-eprj3-audit.mjs',
  'test-sch-beautify.mjs',
  'test-design-ledger.mjs',
  'test-sch-render-svg.mjs',
  'test-generate-reports.mjs',
  'test-release-gate.mjs',
  'test-pcb-audit.mjs',
  'test-pcb-route.mjs',
  'test-pcb-trials.mjs',
  'test-pcb-render-svg.mjs',
  'test-pcb-plan.mjs',
  'test-pcb-craft-score.mjs',
  'test-project-manager.mjs',
  'test-studio-server.mjs',
];

let failed = 0;
for (const file of suite) {
  const full = path.join(testsDir, file);
  const res = spawnSync(process.execPath, [full], { stdio: 'inherit' });
  if (res.status !== 0) {
    console.error(`FAILED: ${file} (exit=${res.status})`);
    failed += 1;
  }
}

if (failed > 0) {
  console.error(`\n${failed}/${suite.length} test file(s) failed.`);
  process.exit(1);
}
console.log(`\nALL ${suite.length}/${suite.length} TEST SUITES PASSED.`);
