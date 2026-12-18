import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileSystemDiagram, renderEsch2ToSvg } from '../scripts/sch-render-svg.mjs';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sch-svg-test-'));

try {
  // 1. Render synthetic .esch2 with T-junction dot, NC marker, watermark & highlight callout
  const esch = path.join(tmp, 'demo.esch2');
  fs.writeFileSync(esch, [
    '{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym_ic"}|',
    '{"type":"META","id":"META"}||{"title":"U_TEST","docType":2}|',
    '{"type":"RECT","id":"r0"}||{"partId":"U.1","dotX1":-20,"dotY1":20,"dotX2":20,"dotY2":-20,"strokeColor":"#8B1A1A"}|',
    '{"type":"POLY","id":"po0"}||{"partId":"U.1","points":[{"x":-5,"y":0},{"x":5,"y":0}],"closed":false}|',
    '{"type":"PIN","id":"p1"}||{"partId":"U.1","x":-30,"y":0,"length":10,"rotation":0}|',
    '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"pg1"}|',
    '{"type":"META","id":"META"}||{"title":"Main"}|',
    '{"type":"COMPONENT","id":"f1"}||{"x":0,"y":0}|',
    '{"type":"ATTR","id":"fa1"}||{"parentId":"f1","key":"Width","value":"1170"}|',
    '{"type":"ATTR","id":"fa2"}||{"parentId":"f1","key":"Height","value":"825"}|',
    '{"type":"ATTR","id":"fa3"}||{"parentId":"f1","key":"@Project Name","value":"Demo"}|',
    '{"type":"COMPONENT","id":"u1"}||{"x":200,"y":400,"partId":"U.1"}|',
    '{"type":"ATTR","id":"ua1"}||{"parentId":"u1","key":"Symbol","value":"sym_ic"}|',
    '{"type":"ATTR","id":"ua2"}||{"parentId":"u1","key":"Designator","value":"U1","valueVisible":true,"x":200,"y":425}|',
    '{"type":"ATTR","id":"nc1"}||{"parentId":"u1-p1","key":"NO_CONNECT","value":"yes","x":170,"y":400}|',
    '{"type":"WIRE","id":"w1"}||{}|',
    '{"type":"LINE","id":"l1"}||{"lineGroup":"w1","startX":100,"startY":400,"endX":140,"endY":400}|',
    '{"type":"WIRE","id":"w2"}||{}|',
    '{"type":"LINE","id":"l2"}||{"lineGroup":"w2","startX":140,"startY":400,"endX":170,"endY":400}|',
    '{"type":"WIRE","id":"w3"}||{}|',
    '{"type":"LINE","id":"l3"}||{"lineGroup":"w3","startX":140,"startY":400,"endX":140,"endY":360}|',
  ].join('\n'));

  const svg = renderEsch2ToSvg(esch, {
    watermark: '草稿 · 未通过审核门',
    highlights: [{ rule: 'sch.pin.dangling', severity: 'warning', loc: { x: 170, y: 400 } }],
  });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('data-native-page="pg1"'));
  assert.ok(svg.includes('data-native-id="comp:U1"'));
  assert.ok(svg.includes('<circle cx="140" cy="-400" r="2.6"'), 'derived junction dot at 3-way T-junction');
  assert.ok(svg.includes('草稿 · 未通过审核门'));
  assert.ok(svg.includes('sch.pin.dangling'));

  // Verify no XML tag has duplicate attributes (strict SVG/XML compliance)
  for (const tag of svg.match(/<[a-zA-Z][^>]*>/g) || []) {
    const names = [...tag.matchAll(/\s([a-zA-Z_:][a-zA-Z0-9_.:-]*)=/g)].map((m) => m[1]);
    assert.equal(new Set(names).size, names.length, `Duplicate XML attribute in: ${tag}`);
  }

  // 2. Compile Page-1 system diagram from example IR
  const ir = JSON.parse(fs.readFileSync(path.join(repoRoot, 'examples', 'carrier-v2-design-ir.json'), 'utf8'));
  const diag = compileSystemDiagram(ir, { sheetSize: 'A4', watermark: 'DRAFT' });
  assert.equal(diag.nodeCount, 5);
  assert.equal(diag.edgeCount, 4);
  assert.ok(diag.svg.includes('systemdiagram_node_mcu'));
  assert.ok(diag.svg.includes('板外模块'));
  assert.ok(diag.svg.includes('DRAFT'));
  new AsyncFunction('eda', diag.invokeJs);

  console.log('ALL_SCH_RENDER_SVG_TESTS_PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
