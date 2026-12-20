import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initProject } from '../scripts/project-manager.mjs';
import { exportStandaloneHtml, startStudioServer } from '../scripts/studio-server.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-studio-test-'));
let handle = null;
try {
  // Prepare isolated temp workspace with 1 project and 1 copied example
  const wsDir = path.join(tmp, 'ws');
  const projectsDir = path.join(wsDir, 'projects');
  const examplesDir = path.join(wsDir, 'examples');
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(examplesDir, { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, 'examples', 'carrier-v2-design-ir.json'),
    path.join(examplesDir, 'carrier-v2-design-ir.json'),
  );
  const mockCfg = path.join(tmp, 'lceda-config.json');
  fs.writeFileSync(mockCfg, JSON.stringify({ APP_PROJECT_DIR: [projectsDir] }));

  const proj = initProject('Demo Board', { layers: 2, projectsDir, noDate: true, configPath: mockCfg });
  const edaDir = path.join(proj.projectDir, 'eda', 'demo_board');
  fs.mkdirSync(path.join(edaDir, 'schematic'), { recursive: true });
  fs.mkdirSync(path.join(edaDir, 'pcb'), { recursive: true });
  fs.writeFileSync(path.join(edaDir, 'demo_board.eprj3'), '{}');
  fs.writeFileSync(path.join(edaDir, 'schematic', 'Sheet1.esch2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: 'Power' }),
    rec({ type: 'COMPONENT', id: 'f1' }, { x: 0, y: 0 }),
    rec({ type: 'ATTR', id: 'fa1' }, { parentId: 'f1', key: 'Width', value: '1170' }),
    rec({ type: 'ATTR', id: 'fa2' }, { parentId: 'f1', key: 'Height', value: '825' }),
  ].join('\n'));
  fs.writeFileSync(path.join(edaDir, 'pcb', 'Main.epcb2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_r' }),
    rec({ type: 'META', id: 'META' }, { title: 'R0603' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'META', id: 'META' }, { title: 'MainPCB' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, path: ['M', 0, 0, 'L', 500, 0, 'L', 500, 400, 'L', 0, 400, 'Z'] }),
    rec({ type: 'COMPONENT', id: 'c1' }, { centerX: 200, centerY: 200, layerId: 1, rotation: 0 }),
    rec({ type: 'ATTR', id: 'ca1' }, { parentId: 'c1', key: 'Footprint', value: 'fp_r' }),
    rec({ type: 'ATTR', id: 'ca2' }, { parentId: 'c1', key: 'Designator', value: 'R1' }),
  ].join('\n'));
  fs.writeFileSync(path.join(proj.projectDir, 'docs', '04-design-report.md'), '# Report\n\nAll good.\n');
  fs.writeFileSync(path.join(proj.projectDir, 'exports', 'draft', 'readme.txt'), 'draft artifact\n');

  handle = await startStudioServer({
    workspaceDir: wsDir,
    port: 0,
    idleTimeoutSec: 0,
    writeLock: true,
    configPath: mockCfg,
  });
  const base = handle.baseUrl;
  assert.ok(fs.existsSync(handle.lockPath));

  // 1. Shell & static assets (verify zero external http(s) script/link tags)
  const html = await (await fetch(`${base}/`)).text();
  assert.ok(html.includes('PCB Copilot Studio'));
  assert.doesNotMatch(html, /<(script|link)[^>]+https?:\/\//i);
  const css = await (await fetch(`${base}/assets/style.css`)).text();
  assert.ok(css.includes('--accent'));
  const js = await (await fetch(`${base}/assets/app.js`)).text();
  assert.ok(js.includes('renderMarkdown'));

  // 2. Health & projects discovery
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.service, 'pcb-studio');
  assert.equal(health.version, '2.2.1');
  assert.equal(health.mode, 'hub');

  const list = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(list.projects.length, 1);
  assert.equal(list.examples.length, 1);
  assert.equal(list.examples[0].id, 'example:carrier-v2');

  // 3. Create project via POST
  const createdRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Second Board', layers: 4, description: 'From UI' }),
  });
  assert.equal(createdRes.status, 201);
  const created = await createdRes.json();
  assert.match(created.id, /^second_board_4l_/);

  // 4. CSRF / cross-origin guard on mutating endpoint
  const evilRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ name: 'Bad' }),
  });
  assert.equal(evilRes.status, 403);

  // 5. Read-only example state + mutation rejected
  const exState = await (await fetch(`${base}/api/project/example:carrier-v2/state`)).json();
  assert.equal(exState.readOnly, true);
  assert.ok(exState.ir.modules.length > 0);
  const exSys = await (await fetch(`${base}/api/project/example:carrier-v2/svg/system`)).text();
  assert.ok(exSys.startsWith('<svg '));
  const exMut = await fetch(`${base}/api/project/example:carrier-v2/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stage: 'requirements', action: 'approve' }),
  });
  assert.equal(exMut.status, 403);

  // 6. Project state + SVG renders (system / sch / pcb) + live craft score
  const state = await (await fetch(`${base}/api/project/demo_board/state`)).json();
  assert.equal(state.eda.sheets.length, 1);
  assert.equal(state.eda.epcbFiles.length, 1);

  const schSvg = await (await fetch(`${base}/api/project/demo_board/svg/sch?file=${encodeURIComponent(state.eda.sheets[0].file)}&page=0`)).text();
  assert.ok(schSvg.startsWith('<svg '));
  const pcbSvg = await (await fetch(`${base}/api/project/demo_board/svg/pcb?layers=top&theme=light`)).text();
  assert.ok(pcbSvg.startsWith('<svg '));
  assert.ok(pcbSvg.includes('#f8fafc'));
  const craft = await (await fetch(`${base}/api/project/demo_board/craft?profile=hand-solder`)).json();
  assert.equal(craft.profile, 'hand-solder');
  assert.equal(typeof craft.score, 'number');

  // 7. On-demand audit writes audit/eprj3-audit.json + craft-score.json
  const auditRes = await (await fetch(`${base}/api/project/demo_board/audit`, { method: 'POST' })).json();
  assert.ok(auditRes.audit && typeof auditRes.audit.counts.blocker === 'number');
  assert.ok(fs.existsSync(path.join(proj.projectDir, 'audit', 'eprj3-audit.json')));
  assert.ok(fs.existsSync(path.join(proj.projectDir, 'audit', 'craft-score.json')));

  // 8. Confirm gate POST (must NOT touch design-ir.json)
  const irBefore = fs.readFileSync(path.join(proj.projectDir, 'design-ir.json'), 'utf8');
  const cfRes = await fetch(`${base}/api/project/demo_board/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stage: 'requirements',
      action: 'approve',
      choices: { pcbMode: 'master', craftProfile: 'balanced', pcbRouteMode: 'hybrid' },
      note: 'contains </script> safely',
    }),
  });
  assert.equal(cfRes.status, 200);
  assert.equal(fs.readFileSync(path.join(proj.projectDir, 'design-ir.json'), 'utf8'), irBefore);

  // 9. Annotations POST / PATCH / DELETE
  const ann = await (await fetch(`${base}/api/project/demo_board/annotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: 'pcb', page: state.eda.epcbFiles[0], xPct: 30, yPct: 40, category: '丝印', text: '移动 R1 丝印' }),
  })).json();
  assert.ok(ann.id);
  const patched = await (await fetch(`${base}/api/project/demo_board/annotations/${encodeURIComponent(ann.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'resolved', resolutionNote: 'OK' }),
  })).json();
  assert.equal(patched.status, 'resolved');
  const delRes = await fetch(`${base}/api/project/demo_board/annotations/${encodeURIComponent(ann.id)}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);

  // 10. Docs, file download, and path-traversal / allowlist rejection
  const doc = await (await fetch(`${base}/api/project/demo_board/doc?path=docs/04-design-report.md`)).json();
  assert.ok(doc.content.includes('All good.'));
  assert.equal((await fetch(`${base}/api/project/demo_board/doc?path=../../secret.txt`)).status, 403);
  assert.equal((await fetch(`${base}/api/project/demo_board/doc?path=project.json`)).status, 403);
  assert.equal((await fetch(`${base}/api/project/demo_board/file?path=design-ir.json`)).status, 403);
  const dl = await (await fetch(`${base}/api/project/demo_board/file?path=exports/draft/readme.txt`)).text();
  assert.equal(dl, 'draft artifact\n');
  // Inline PDF & sim image preview serving (for BOM #page=N modal and LTspice waveform viewer)
  fs.mkdirSync(path.join(proj.projectDir, 'sources'), { recursive: true });
  fs.mkdirSync(path.join(proj.projectDir, 'sim'), { recursive: true });
  fs.writeFileSync(path.join(proj.projectDir, 'sources', 'demo_ds.pdf'), '%PDF-1.4\n%%EOF\n');
  fs.writeFileSync(path.join(proj.projectDir, 'sim', 'wave.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const pdfRes = await fetch(`${base}/api/project/demo_board/file?path=sources/demo_ds.pdf`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  assert.match(pdfRes.headers.get('content-disposition') || '', /^inline;/);
  const simImgRes = await fetch(`${base}/api/project/demo_board/file?path=sim/wave.svg`);
  assert.equal(simImgRes.status, 200);
  assert.equal((await fetch(`${base}/api/project/demo_board/file?path=sim/evil.exe`)).status, 403);

  // 11. SSE endpoint sends hello event
  const sseCtrl = new AbortController();
  const sseRes = await fetch(`${base}/api/events?project=demo_board`, { signal: sseCtrl.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const firstChunk = await reader.read();
  const chunkText = new TextDecoder().decode(firstChunk.value);
  assert.ok(chunkText.includes('event: hello'));
  sseCtrl.abort();

  // 12. Standalone offline HTML export (zero external CDN, escapes </script>, embeds snapshot JSON)
  const snapPath = path.join(proj.projectDir, 'preview', 'dashboard.html');
  const snap = exportStandaloneHtml(proj.projectDir, snapPath);
  assert.ok(snap.bytes > 10000);
  const snapHtml = fs.readFileSync(snapPath, 'utf8');
  assert.doesNotMatch(snapHtml, /<(script|link)[^>]+https?:\/\//i);
  assert.ok(snapHtml.includes('window.__STUDIO_SNAPSHOT__ = '));
  // Ensure literal </script> inside note was escaped to \u003c/script\u003e
  const snapLine = snapHtml.split('\n').find((l) => l.includes('window.__STUDIO_SNAPSHOT__ = '));
  assert.ok(snapLine && !snapLine.includes('contains </script>'));
  assert.ok(snapLine.includes('contains \\u003c/script\\u003e'));

  // 13. Shutdown closes cleanly and removes lock
  await handle.close();
  assert.ok(!fs.existsSync(handle.lockPath));
  handle = null;

  // 14. CLI stale-lock cleanup & --status when not running
  const staleLock = path.join(proj.projectDir, 'studio', 'lock.json');
  fs.writeFileSync(staleLock, JSON.stringify({ pid: 999999, port: 59999 }));
  const sd = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'studio-server.mjs'), proj.projectDir, '--shutdown'], { encoding: 'utf8' });
  assert.equal(sd.status, 0);
  assert.ok(!fs.existsSync(staleLock));

  console.log('ALL_STUDIO_SERVER_TESTS_PASSED', { snapshotBytes: snap.bytes });
} finally {
  if (handle) await handle.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
