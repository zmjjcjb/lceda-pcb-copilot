import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addAnnotation,
  appendEvent,
  checkAppProjectDir,
  deleteAnnotation,
  discoverProjects,
  importEda,
  importSources,
  initProject,
  inspectProject,
  readAnnotations,
  readConfirm,
  readEvents,
  renderProjectPreviews,
  resolveEdaDir,
  sanitizeSlug,
  submitConfirmDecision,
  updateAnnotation,
  validateProject,
  writeConfirmRequest,
} from '../scripts/project-manager.mjs';

const rec = (head, body) => `${JSON.stringify(head)}||${JSON.stringify(body)}|`;

// 1. Slug sanitization (ASCII + pure CJK fallback)
assert.equal(sanitizeSlug('STM32 Car v2!'), 'stm32_car_v2');
const cjkA = sanitizeSlug('电赛小车');
const cjkB = sanitizeSlug('无线调试器');
assert.match(cjkA, /^board_[0-9a-f]{6}$/);
assert.notEqual(cjkA, cjkB);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lceda-pm-test-'));
try {
  const projectsDir = path.join(tmp, 'projects');
  const mockCfg = path.join(tmp, 'lceda-config.json');
  fs.writeFileSync(mockCfg, JSON.stringify({ APP_PROJECT_DIR: [path.join(tmp, 'other')] }));

  // 2. initProject creates full isolated layout + 4L stackup + warnings for unset modes & APP_PROJECT_DIR
  const fixedDate = new Date(2026, 11, 19); // 2026-12-19
  const created = initProject('STM32 Car', {
    layers: 4,
    projectsDir,
    description: 'Four-layer motor controller',
    now: fixedDate,
    configPath: mockCfg,
  });
  assert.equal(created.id, 'stm32_car_4l_20261219');
  assert.ok(fs.existsSync(path.join(created.projectDir, 'project.json')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'design-ir.json')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'BOM_SPEC.md')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'eda')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'exports', 'draft')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'exports', 'verified')));
  assert.ok(fs.existsSync(path.join(created.projectDir, 'studio')));
  assert.ok(created.warnings.some((w) => w.includes('pcbMode')));
  assert.ok(created.warnings.some((w) => w.includes('pcbRouteMode')));
  assert.ok(created.warnings.some((w) => w.includes('APP_PROJECT_DIR')));

  const ir = JSON.parse(fs.readFileSync(path.join(created.projectDir, 'design-ir.json'), 'utf8'));
  assert.equal(ir.pcb.stackup.layers, 4);
  assert.equal(ir.pcb.stackup.order.length, 4);

  // Duplicate guard
  assert.throws(() => initProject('STM32 Car', { layers: 4, projectsDir, now: fixedDate }), /already exists/i);
  // Invalid layers/mode
  assert.throws(() => initProject('Bad', { layers: 3, projectsDir, noDate: true }), /Invalid --layers/);
  assert.throws(() => initProject('Bad', { layers: 2, pcbMode: 'turbo', projectsDir, noDate: true }), /Invalid --pcb-mode/);

  // 3. APP_PROJECT_DIR allowed when listed
  fs.writeFileSync(mockCfg, JSON.stringify({ APP_PROJECT_DIR: [projectsDir] }));
  const chk = checkAppProjectDir(created.projectDir, { configPath: mockCfg });
  assert.equal(chk.status, 'ok');
  assert.equal(chk.allowed, true);

  // 4. importSources copy, dedup identical, rename conflicting
  const srcA = path.join(tmp, 'spec.md');
  const srcDir = path.join(tmp, 'alt');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcB = path.join(srcDir, 'spec.md');
  fs.writeFileSync(srcA, '# Spec v1\n');
  fs.writeFileSync(srcB, '# Spec v2 (different)\n');
  const r1 = importSources(created.projectDir, [srcA]);
  assert.equal(r1[0].action, 'copied');
  const r2 = importSources(created.projectDir, [srcA]);
  assert.equal(r2[0].action, 'deduplicated');
  const r3 = importSources(created.projectDir, [srcB]);
  assert.equal(r3[0].action, 'copied');
  assert.equal(path.basename(r3[0].dst), 'spec_1.md');

  // 5. importEda copies .eprj3 folder into eda/ excluding .git
  const edaSrc = path.join(tmp, 'demo_board');
  fs.mkdirSync(path.join(edaSrc, 'schematic'), { recursive: true });
  fs.mkdirSync(path.join(edaSrc, 'pcb'), { recursive: true });
  fs.mkdirSync(path.join(edaSrc, '.git'), { recursive: true });
  fs.writeFileSync(path.join(edaSrc, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(edaSrc, 'demo_board.eprj3'), '{}');
  fs.writeFileSync(path.join(edaSrc, 'schematic', 'Main.esch2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'SCH_PAGE', uuid: 'pg1' }),
    rec({ type: 'META', id: 'META' }, { title: '主控页' }),
    rec({ type: 'COMPONENT', id: 'f1' }, { x: 0, y: 0 }),
    rec({ type: 'ATTR', id: 'fa1' }, { parentId: 'f1', key: 'Width', value: '1170' }),
    rec({ type: 'ATTR', id: 'fa2' }, { parentId: 'f1', key: 'Height', value: '825' }),
  ].join('\n'));
  fs.writeFileSync(path.join(edaSrc, 'pcb', 'Board.epcb2'), [
    rec({ type: 'DOCHEAD' }, { docType: 'FOOTPRINT', uuid: 'fp_r' }),
    rec({ type: 'META', id: 'META' }, { title: 'R0603' }),
    rec({ type: 'PAD', id: 'p1' }, { num: '1', layerId: 1, centerX: -20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'PAD', id: 'p2' }, { num: '2', layerId: 1, centerX: 20, centerY: 0, defaultPad: { padType: 'RECT', width: 20, height: 20 } }),
    rec({ type: 'DOCHEAD' }, { docType: 'PCB', uuid: 'pcb1' }),
    rec({ type: 'META', id: 'META' }, { title: 'DemoPCB' }),
    rec({ type: 'LAYER', id: '["LAYER",1]' }, { layerType: 'TOP', layerName: 'Top', use: true }),
    rec({ type: 'LAYER', id: '["LAYER",2]' }, { layerType: 'BOTTOM', layerName: 'Bottom', use: true }),
    rec({ type: 'POLY', id: 'out1' }, { layerId: 11, path: ['M', 0, 0, 'L', 400, 0, 'L', 400, 300, 'L', 0, 300, 'Z'] }),
    rec({ type: 'COMPONENT', id: 'c1' }, { centerX: 200, centerY: 150, layerId: 1, rotation: 0 }),
    rec({ type: 'ATTR', id: 'ca1' }, { parentId: 'c1', key: 'Footprint', value: 'fp_r' }),
    rec({ type: 'ATTR', id: 'ca2' }, { parentId: 'c1', key: 'Designator', value: 'R1' }),
  ].join('\n'));

  const edaRes = importEda(created.projectDir, path.join(edaSrc, 'demo_board.eprj3'));
  assert.equal(edaRes.edaPath, 'eda/demo_board');
  assert.ok(!fs.existsSync(path.join(edaRes.fullPath, '.git')));
  assert.equal(resolveEdaDir(created.projectDir), edaRes.fullPath);

  // 6. Events, annotations CRUD, confirm request/submit (without mutating design-ir.json)
  const irBefore = fs.readFileSync(path.join(created.projectDir, 'design-ir.json'), 'utf8');
  appendEvent(created.projectDir, { stage: 'architecture', level: 'ok', message: 'BOM done' });
  assert.ok(readEvents(created.projectDir).some((e) => e.message === 'BOM done'));

  const ann = addAnnotation(created.projectDir, {
    target: 'pcb',
    page: 'eda/demo_board/pcb/Board.epcb2',
    xPct: 42.5,
    yPct: 55.25,
    category: '走线',
    text: 'R1 走线改宽到 15mil',
  });
  assert.equal(ann.status, 'open');
  assert.equal(readAnnotations(created.projectDir, { status: 'open' }).length, 1);
  const resolved = updateAnnotation(created.projectDir, ann.id, { status: 'resolved', resolutionNote: '已改' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(readAnnotations(created.projectDir, { status: 'open' }).length, 0);
  deleteAnnotation(created.projectDir, ann.id);
  assert.equal(readAnnotations(created.projectDir).length, 0);

  writeConfirmRequest(created.projectDir, 'requirements', { title: '确认双轴模式', summary: '选一下' });
  assert.equal(readConfirm(created.projectDir).activeStage, 'requirements');
  submitConfirmDecision(created.projectDir, 'requirements', {
    action: 'approve',
    choices: { pcbMode: 'master', craftProfile: 'hand-solder', pcbRouteMode: 'hybrid' },
    note: '手焊为主',
  });
  const conf = readConfirm(created.projectDir);
  assert.equal(conf.activeStage, null);
  assert.equal(conf.stages.requirements.status, 'confirmed');
  assert.equal(conf.stages.requirements.decision.choices.pcbMode, 'master');
  // Source-of-truth contract: design-ir.json untouched by confirm
  assert.equal(fs.readFileSync(path.join(created.projectDir, 'design-ir.json'), 'utf8'), irBefore);

  // Invalid choice rejected
  assert.throws(() => submitConfirmDecision(created.projectDir, 'requirements', { choices: { pcbRouteMode: 'magic' } }), /Invalid pcbRouteMode/);

  // 7. renderProjectPreviews generates system + sch + pcb SVGs
  const prev = renderProjectPreviews(created.projectDir, { watermark: 'DRAFT' });
  assert.equal(prev.errors.length, 0, `unexpected render errors: ${prev.errors.join('; ')}`);
  assert.ok(prev.files.some((f) => f.kind === 'system'));
  assert.ok(prev.files.some((f) => f.kind === 'sch'));
  assert.equal(prev.files.filter((f) => f.kind === 'pcb').length, 3);
  assert.ok(fs.existsSync(path.join(created.projectDir, 'preview', 'page1-system.svg')));

  // 8. inspectProject, validateProject, discoverProjects
  const info = inspectProject(created.projectDir, { configPath: mockCfg });
  assert.equal(info.eda.sheets.length, 1);
  assert.equal(info.eda.sheets[0].title, '主控页');
  assert.equal(info.eda.epcbFiles.length, 1);
  const val = validateProject(created.projectDir, { configPath: mockCfg });
  assert.equal(val.ok, true);
  const disc = discoverProjects({ workspaceDir: tmp, includeExamples: false });
  assert.equal(disc.projects.length, 1);
  assert.equal(disc.projects[0].id, created.id);

  console.log('ALL_PROJECT_MANAGER_TESTS_PASSED', { id: created.id, previews: prev.files.length });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
