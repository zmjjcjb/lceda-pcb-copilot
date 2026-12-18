/**
 * Semantic schematic diff & regression tagging for JLCEDA Pro .eprj3 projects.
 *
 * Extracts schematic net connectivity via Union-Find across:
 *   - touching wire endpoints / interior T-points
 *   - NET ATTR labels on wire groups
 *   - Global Net Name power/GND flags
 *   - direct pin-to-pin contact
 *
 * Reports added/removed/swapped components, changed pin functions on swapped
 * parts, broken/merged/renamed nets, frozen-constraint violations, and
 * unexplained changes (accountability gate).
 */

const EPS = 0.05;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function ptKey(x, y) {
  return `${Math.round(x * 10)},${Math.round(y * 10)}`;
}

function pointOnSeg(px, py, seg) {
  const { x1, y1, x2, y2 } = seg;
  if (px < Math.min(x1, x2) - EPS || px > Math.max(x1, x2) + EPS) return false;
  if (py < Math.min(y1, y2) - EPS || py > Math.max(y1, y2) + EPS) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len <= EPS) return Math.hypot(px - x1, py - y1) <= EPS;
  return Math.abs((px - x1) * dy - (py - y1) * dx) / len <= EPS;
}

function transformPt(px, py, cx, cy, rotDeg, isMirror) {
  let x = Number(px) || 0;
  const y = Number(py) || 0;
  if (isMirror) x = -x;
  const r = (((Number(rotDeg) || 0) % 360) + 360) % 360;
  let rx = x;
  let ry = y;
  if (r === 90) { rx = -y; ry = x; }
  else if (r === 180) { rx = -x; ry = -y; }
  else if (r === 270) { rx = y; ry = -x; }
  else if (r !== 0) {
    const rad = (r * Math.PI) / 180;
    rx = x * Math.cos(rad) - y * Math.sin(rad);
    ry = x * Math.sin(rad) + y * Math.cos(rad);
  }
  return { x: round2((Number(cx) || 0) + rx), y: round2((Number(cy) || 0) + ry) };
}

class UnionFind {
  constructor() {
    this.parent = new Map();
  }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r);
    let cur = x;
    while (cur !== r) {
      const nxt = this.parent.get(cur);
      this.parent.set(cur, r);
      cur = nxt;
    }
    return r;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

function isInterfaceDesignator(des) {
  return /^(J|P|CN|CON|USB|HDR|X)\d+/i.test(String(des || '').trim());
}

/**
 * Extract project-wide schematic components, pin-name maps, and Union-Find nets.
 * `parsedFiles` is an array of `{ file, sections }`.
 */
export function extractSchematicModel(parsedFiles) {
  const uf = new UnionFind();
  const components = new Map(); // des -> { designator, name, deviceUuid, footprintUuid, symbolUuid, pinNames: Map }
  const nodeNetNames = new Map(); // nodeId -> Set<string>
  const pinNodes = []; // { nodeId, ref: "U1.5", des: "U1", pin: "5", pinName: "SWCLK" }
  const namedNetAnchor = new Map(); // global/label net name -> nodeId

  const bindNetName = (nodeId, name) => {
    const n = String(name || '').trim();
    if (!n) return;
    if (!nodeNetNames.has(nodeId)) nodeNetNames.set(nodeId, new Set());
    nodeNetNames.get(nodeId).add(n);
    if (namedNetAnchor.has(n)) uf.union(nodeId, namedNetAnchor.get(n));
    else namedNetAnchor.set(n, nodeId);
  };

  let pageCounter = 0;
  for (const pf of parsedFiles) {
    const symbols = new Map();
    const devices = new Map();
    for (const sec of pf.sections) {
      if (sec.docType === 'SYMBOL') {
        const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
        const pAttrs = new Map();
        for (const r of sec.records) {
          if (r.head.type === 'ATTR' && r.body.parentId) {
            if (!pAttrs.has(r.body.parentId)) pAttrs.set(r.body.parentId, {});
            pAttrs.get(r.body.parentId)[r.body.key] = r.body.value;
          }
        }
        const pins = sec.records
          .filter((r) => r.head.type === 'PIN')
          .map((r) => {
            const pa = pAttrs.get(r.head.id) || {};
            return {
              id: r.head.id,
              partId: r.body.partId || '',
              x: Number(r.body.x) || 0,
              y: Number(r.body.y) || 0,
              number: String(pa['Pin Number'] || pa.Number || r.head.id),
              name: String(pa['Pin Name'] || ''),
            };
          });
        symbols.set(sec.uuid, { title: meta.title || '', docType: meta.docType ?? null, pins });
      } else if (sec.docType === 'DEVICE') {
        const meta = sec.records.find((r) => r.head.type === 'META')?.body || {};
        devices.set(sec.uuid, { title: meta.title || '', attributes: meta.attributes || {} });
      }
    }

    for (const page of pf.sections.filter((s) => s.docType === 'SCH_PAGE')) {
      pageCounter += 1;
      const pTag = `p${pageCounter}`;
      const wireIds = new Set();
      const comps = [];
      const lines = [];
      const attrsByParent = new Map();
      for (const r of page.records) {
        if (r.head.type === 'WIRE') wireIds.add(r.head.id);
        else if (r.head.type === 'COMPONENT') comps.push({ id: r.head.id, ...r.body });
        else if (r.head.type === 'LINE') lines.push({ id: r.head.id, ...r.body });
        else if (r.head.type === 'ATTR' && r.body.parentId) {
          if (!attrsByParent.has(r.body.parentId)) attrsByParent.set(r.body.parentId, {});
          attrsByParent.get(r.body.parentId)[r.body.key] = r.body.value;
        }
      }

      const wires = lines
        .filter((l) => wireIds.has(l.lineGroup))
        .map((l) => ({
          id: l.id,
          lineGroup: l.lineGroup,
          x1: Number(l.startX),
          y1: Number(l.startY),
          x2: Number(l.endX),
          y2: Number(l.endY),
          nodeId: `${pTag}:w:${l.id}`,
        }));

      // Union segments sharing a wire group or endpoint or interior T-point
      const groupFirst = new Map();
      const epMap = new Map();
      for (const w of wires) {
        uf.find(w.nodeId);
        if (groupFirst.has(w.lineGroup)) uf.union(w.nodeId, groupFirst.get(w.lineGroup));
        else groupFirst.set(w.lineGroup, w.nodeId);
        for (const k of [ptKey(w.x1, w.y1), ptKey(w.x2, w.y2)]) {
          if (!epMap.has(k)) epMap.set(k, w.nodeId);
          else uf.union(w.nodeId, epMap.get(k));
        }
      }
      for (let i = 0; i < wires.length; i += 1) {
        const a = wires[i];
        for (let j = 0; j < wires.length; j += 1) {
          if (i === j) continue;
          const b = wires[j];
          if (pointOnSeg(a.x1, a.y1, b) || pointOnSeg(a.x2, a.y2, b)) {
            uf.union(a.nodeId, b.nodeId);
          }
        }
      }

      // Attach NET ATTR labels on wire groups
      for (const [wid, firstNode] of groupFirst.entries()) {
        const wa = attrsByParent.get(wid);
        if (wa && wa.NET) bindNetName(firstNode, wa.NET);
      }

      // Place component pins & power/GND flags
      const pinTipNode = new Map();
      for (const c of comps) {
        const am = attrsByParent.get(c.id) || {};
        const dev = devices.get(am.Device || '');
        const symUuid = am.Symbol || dev?.attributes?.Symbol || '';
        const sym = symbols.get(symUuid);
        if ((am.Width && am.Height) || /Drawing-Symbol_/i.test(sym?.title || '')) continue;
        const isFlag = Boolean(am['Global Net Name']) || sym?.docType === 18;
        const partPins = (sym?.pins || []).filter((p) => !p.partId || p.partId === c.partId);
        const usePins = partPins.length > 0 ? partPins : sym?.pins || [];

        if (isFlag) {
          const netName = am['Global Net Name'] || am.Name || '';
          const anchor = usePins.length > 0
            ? transformPt(usePins[0].x, usePins[0].y, c.x, c.y, c.rotation, c.isMirror)
            : { x: Number(c.x), y: Number(c.y) };
          const fNode = `${pTag}:f:${c.id}`;
          uf.find(fNode);
          bindNetName(fNode, netName);
          for (const w of wires) {
            if (pointOnSeg(anchor.x, anchor.y, w)) uf.union(fNode, w.nodeId);
          }
          const pk = ptKey(anchor.x, anchor.y);
          if (pinTipNode.has(pk)) uf.union(fNode, pinTipNode.get(pk));
          else pinTipNode.set(pk, fNode);
          continue;
        }

        const des = String(am.Designator || '').trim();
        if (!des) continue;
        if (!components.has(des)) {
          components.set(des, {
            designator: des,
            name: String(am.Name || dev?.attributes?.Value || dev?.title || '').trim(),
            deviceUuid: am.Device || '',
            footprintUuid: am.Footprint || dev?.attributes?.Footprint || '',
            symbolUuid: symUuid,
            pinNames: {},
          });
        }
        const entry = components.get(des);
        for (const p of usePins) {
          entry.pinNames[p.number] = p.name;
          const wp = transformPt(p.x, p.y, c.x, c.y, c.rotation, c.isMirror);
          const pNode = `${pTag}:p:${c.id}:${p.id}`;
          uf.find(pNode);
          for (const w of wires) {
            if (pointOnSeg(wp.x, wp.y, w)) uf.union(pNode, w.nodeId);
          }
          const pk = ptKey(wp.x, wp.y);
          if (pinTipNode.has(pk)) uf.union(pNode, pinTipNode.get(pk));
          else pinTipNode.set(pk, pNode);
          pinNodes.push({ nodeId: pNode, ref: `${des}.${p.number}`, des, pin: p.number, pinName: p.name });
        }
      }
    }
  }

  // Collapse into canonical net map: netName -> sorted array of pin refs
  const rootNames = new Map();
  for (const [nid, names] of nodeNetNames.entries()) {
    const r = uf.find(nid);
    if (!rootNames.has(r)) rootNames.set(r, new Set());
    for (const n of names) rootNames.get(r).add(n);
  }
  const rootPins = new Map();
  for (const pn of pinNodes) {
    const r = uf.find(pn.nodeId);
    if (!rootPins.has(r)) rootPins.set(r, new Set());
    rootPins.get(r).add(pn.ref);
  }

  const nets = new Map(); // canonicalName -> Set<pinRef>
  const pinToNet = new Map(); // pinRef -> canonicalName
  for (const [r, pins] of rootPins.entries()) {
    const names = rootNames.has(r) ? [...rootNames.get(r)].sort() : [];
    const sortedPins = [...pins].sort();
    // Skip single-pin unnamed stubs/NCs
    if (names.length === 0 && sortedPins.length < 2) continue;
    const canon = names.length > 0 ? names[0] : `ANON(${sortedPins[0]})`;
    if (!nets.has(canon)) nets.set(canon, new Set());
    for (const p of sortedPins) {
      nets.get(canon).add(p);
      pinToNet.set(p, canon);
    }
  }

  return { components, nets, pinToNet };
}

function pinPairs(pinSet) {
  const arr = [...pinSet].sort();
  const pairs = [];
  for (let i = 0; i < arr.length; i += 1) {
    for (let j = i + 1; j < arr.length; j += 1) {
      pairs.push(`${arr[i]}<->${arr[j]}`);
    }
  }
  return pairs;
}

export function computeSemanticDiff(baseModel, currModel, { frozen = new Set(), explanations = {}, requireExplanations = false } = {}) {
  const addedComponents = [];
  const removedComponents = [];
  const swappedComponents = [];
  const changedPinFunctions = [];
  const findings = { blocker: [], warning: [], info: [] };

  for (const [des, cc] of currModel.components.entries()) {
    if (!baseModel.components.has(des)) {
      addedComponents.push({ designator: des, name: cc.name });
    }
  }
  for (const [des, bc] of baseModel.components.entries()) {
    if (!currModel.components.has(des)) {
      removedComponents.push({ designator: des, name: bc.name });
      if (frozen.has('interfaces') && isInterfaceDesignator(des)) {
        findings.blocker.push({
          rule: 'diff.frozen-interface',
          file: 'semantic-diff',
          message: `Frozen interface connector ${des} (${bc.name}) was removed.`,
        });
      }
      if (!explanations[des]) {
        const bucket = requireExplanations ? findings.blocker : findings.warning;
        bucket.push({
          rule: 'diff.unexplained-change',
          file: 'semantic-diff',
          message: `Removed component ${des} (${bc.name}) has no explanation entry in --explanations.`,
        });
      }
    } else {
      const cc = currModel.components.get(des);
      const devChanged = bc.deviceUuid && cc.deviceUuid && bc.deviceUuid !== cc.deviceUuid;
      const fpChanged = bc.footprintUuid && cc.footprintUuid && bc.footprintUuid !== cc.footprintUuid;
      const nameChanged = bc.name !== cc.name;
      if (devChanged || fpChanged || nameChanged) {
        swappedComponents.push({
          designator: des,
          before: { name: bc.name, deviceUuid: bc.deviceUuid, footprintUuid: bc.footprintUuid },
          after: { name: cc.name, deviceUuid: cc.deviceUuid, footprintUuid: cc.footprintUuid },
          footprintChanged: Boolean(fpChanged),
        });
        if (fpChanged && frozen.has('footprints')) {
          findings.blocker.push({
            rule: 'diff.frozen-footprint',
            file: 'semantic-diff',
            message: `Frozen footprint constraint violated on ${des}: ${bc.footprintUuid} -> ${cc.footprintUuid}.`,
          });
        }
        // Check pin function changes on swapped parts
        const allPins = new Set([...Object.keys(bc.pinNames), ...Object.keys(cc.pinNames)]);
        for (const pn of [...allPins].sort()) {
          const beforeFn = bc.pinNames[pn] || '';
          const afterFn = cc.pinNames[pn] || '';
          if (beforeFn !== afterFn) {
            changedPinFunctions.push({ designator: des, pin: pn, before: beforeFn, after: afterFn });
            findings.warning.push({
              rule: 'diff.pin-function-changed',
              file: 'semantic-diff',
              message: `Swapped component ${des} pin ${pn} function changed: "${beforeFn}" -> "${afterFn}" (confirm pin-by-pin).`,
            });
          }
        }
        if ((devChanged || fpChanged) && !explanations[des]) {
          const bucket = requireExplanations ? findings.blocker : findings.warning;
          bucket.push({
            rule: 'diff.unexplained-change',
            file: 'semantic-diff',
            message: `Swapped component ${des} ("${bc.name}" -> "${cc.name}") has no explanation entry.`,
          });
        }
      }
    }
  }

  // Compare pin-pair connectivity (detects broken/merged nets regardless of rename)
  const commonPins = new Set([...baseModel.pinToNet.keys()].filter((p) => currModel.pinToNet.has(p) || currModel.components.has(p.split('.')[0])));
  const basePairs = new Map();
  for (const [net, pins] of baseModel.nets.entries()) {
    const kept = [...pins].filter((p) => commonPins.has(p));
    for (const pair of pinPairs(kept)) basePairs.set(pair, net);
  }
  const currPairs = new Map();
  for (const [net, pins] of currModel.nets.entries()) {
    const kept = [...pins].filter((p) => baseModel.components.has(p.split('.')[0]));
    for (const pair of pinPairs(kept)) currPairs.set(pair, net);
  }

  const brokenNets = [];
  const brokenByNet = new Map();
  for (const [pair, bNet] of basePairs.entries()) {
    if (!currPairs.has(pair)) {
      if (!brokenByNet.has(bNet)) brokenByNet.set(bNet, []);
      brokenByNet.get(bNet).push(pair);
    }
  }
  for (const [bNet, pairs] of brokenByNet.entries()) {
    brokenNets.push({ net: bNet, brokenPairs: pairs.slice(0, 12), totalBrokenPairs: pairs.length });
    if (!explanations[`net:${bNet}`]) {
      const bucket = requireExplanations ? findings.blocker : findings.warning;
      bucket.push({
        rule: 'diff.unexplained-change',
        file: 'semantic-diff',
        message: `Net "${bNet}" lost connectivity (${pairs[0]}${pairs.length > 1 ? ` + ${pairs.length - 1} more` : ''}) with no explanation ("net:${bNet}").`,
      });
    }
    if (frozen.has('interfaces')) {
      const touchesIface = pairs.some((pr) => pr.split('<->').some((r) => isInterfaceDesignator(r.split('.')[0])));
      if (touchesIface) {
        findings.blocker.push({
          rule: 'diff.frozen-interface',
          file: 'semantic-diff',
          message: `Frozen interface connectivity changed on net "${bNet}" (${pairs[0]}).`,
        });
      }
    }
  }

  const mergedNets = [];
  for (const [pair, cNet] of currPairs.entries()) {
    if (!basePairs.has(pair)) {
      const [p1, p2] = pair.split('<->');
      const bn1 = baseModel.pinToNet.get(p1);
      const bn2 = baseModel.pinToNet.get(p2);
      if (bn1 && bn2 && bn1 !== bn2) {
        mergedNets.push({ net: cNet, from: [bn1, bn2].sort(), samplePair: pair });
      }
    }
  }

  // Detect renames (exact same sorted pin set under a different net name)
  const baseSigToNet = new Map();
  for (const [n, pins] of baseModel.nets.entries()) {
    baseSigToNet.set([...pins].sort().join('|'), n);
  }
  const renamedNets = [];
  for (const [n, pins] of currModel.nets.entries()) {
    const sig = [...pins].sort().join('|');
    const oldN = baseSigToNet.get(sig);
    if (oldN && oldN !== n && !oldN.startsWith('ANON(') && !n.startsWith('ANON(')) {
      renamedNets.push({ from: oldN, to: n, pinCount: pins.size });
      findings.info.push({
        rule: 'diff.net-renamed',
        file: 'semantic-diff',
        message: `Net renamed: "${oldN}" -> "${n}" (${pins.size} pins; verify cross-sheet & firmware references).`,
      });
    }
  }

  return {
    addedComponents,
    removedComponents,
    swappedComponents,
    changedPinFunctions,
    brokenNets,
    mergedNets: mergedNets.slice(0, 20),
    renamedNets,
    findings,
  };
}
