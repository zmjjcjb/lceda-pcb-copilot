import assert from 'node:assert/strict';
import { extractPcbModelFromBoardDump } from '../scripts/pcb-model.mjs';
import { renderPcbSvg } from '../scripts/pcb-render-svg.mjs';

function assertNoDuplicateXmlAttrs(svg) {
  const tagRe = /<([a-zA-Z0-9:_-]+)([^>]*?)\/?>/g;
  const attrRe = /([a-zA-Z0-9:_-]+)\s*=\s*"[^"]*"/g;
  let m;
  while ((m = tagRe.exec(svg)) !== null) {
    const seen = new Set();
    let am;
    while ((am = attrRe.exec(m[2])) !== null) {
      const name = am[1];
      assert.ok(!seen.has(name), `Duplicate XML attribute "${name}" on <${m[1]}>`);
      seen.add(name);
    }
  }
}

const model = extractPcbModelFromBoardDump({
  copperLayers: 4,
  outline: { points: [[0, 0], [1000, 0], [1000, 600], [0, 600]], bbox: { minX: 0, minY: 0, maxX: 1000, maxY: 600 } },
  components: [
    {
      designator: 'J1',
      layer: 1,
      x: 150,
      y: 300,
      pads: [
        { primitiveId: 'p1', padNumber: '1', net: 'SDA', layer: 12, x: 150, y: 250, width: 65, height: 45, shape: ['ELLIPSE', 65, 45] },
        { primitiveId: 'p2', padNumber: '2', net: 'SCL', layer: 1, x: 150, y: 350, width: 40, height: 40, shape: ['OVAL', 40, 40] },
      ],
    },
    {
      designator: 'U1',
      layer: 1,
      x: 800,
      y: 300,
      pads: [
        { primitiveId: 'p3', padNumber: '1', net: 'SDA', layer: 1, x: 800, y: 250, width: 25, height: 25, shape: ['RECT', 25, 25, 0] },
        { primitiveId: 'p4', padNumber: '2', net: 'SCL', layer: 1, x: 800, y: 350, width: 25, height: 25, shape: ['RECT', 25, 25, 0] },
      ],
    },
  ],
  copper: {
    lines: [{ net: 'SCL', layer: 1, x1: 150, y1: 350, x2: 800, y2: 350, width: 8 }],
    vias: [{ net: 'SCL', x: 400, y: 350, drillMil: 12, diameterMil: 24 }],
    regions: [{ layer: 1, rules: ['COPPER'], points: [[450, 100], [550, 100], [550, 200], [450, 200]] }],
  },
});

const plan = [{ net: 'SDA', width: 6, lines: [{ Layer: 0, X1: 150, Y1: 250, X2: 800, Y2: 250 }], vias: [[500, 250]], failed: false }];
const audit = { findings: { blocker: [{ rule: 'pcb.conn.unrouted', loc: { x: 475, y: 250 } }], warning: [] } };

const res = renderPcbSvg(model, {
  theme: 'dark',
  ratsnest: true,
  plan,
  highlightNet: 'SDA',
  audit,
  watermark: '草稿 · 未通过审核门',
});

assert.ok(res.svg.startsWith('<svg '));
assert.ok(res.svg.trim().endsWith('</svg>'));
assert.ok(res.svg.includes('<ellipse '));
assert.ok(res.svg.includes('overlay:ratsnest'));
assert.ok(res.svg.includes('overlay:plan'));
assert.ok(res.svg.includes('overlay:audit'));
assert.ok(res.svg.includes('草稿 · 未通过审核门'));
assert.equal(res.stats.ratsnestCount, 1);
assert.equal(res.stats.planLineCount, 1);
assert.equal(res.stats.planViaCount, 1);
assert.equal(res.stats.markerCount, 1);
assertNoDuplicateXmlAttrs(res.svg);

const light = renderPcbSvg(model, { theme: 'light', layers: 'top' });
assertNoDuplicateXmlAttrs(light.svg);
assert.ok(light.svg.includes('#f8fafc'));

console.log('ALL_PCB_RENDER_SVG_TESTS_PASSED', res.stats);
