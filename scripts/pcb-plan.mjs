#!/usr/bin/env node
/**
 * Declarative PCB constraint validator & command-plan compiler for `design-ir.json`.
 *
 * Reads the optional `pcb` block of `design-ir.json` (or a standalone `{ pcb: ... }` JSON):
 *   - boardOutlineMm: { width, height, cornerRadiusMm? }
 *   - stackup: { layers: 2|4|6|8, preset?: "JLC04161H-7628", order?: ["TOP","GND","PWR","BOTTOM"] }
 *   - rules: { minTraceMil, defTraceMil, clearanceMil, viaDrillMil, viaOdMil, copperToEdgeMil, powerTraceMil }
 *   - lockedComponents: ["J1", "H1", ...]
 *   - diffPairs: [{ name, positive, negative, impedanceOhm?, maxSkewMil? }]
 *     Legacy `pos` / `neg` names are accepted as aliases for positive/negative.
 *   - netClasses: [{ name, widthMil, clearanceMil?, nets: [...] }]
 *   - keepouts: [{ name, layers: [1,2], prohibit: ["COPPER","VIA"], rectMm: [x0, y0, x1, y1] }]
 *   - stitchingVias: { net: "GND", pitchMm: 3, drillMil?: 12, odMil?: 24, marginMm?: 1.5 }
 *   - placementHints: [{ ref, edge?: "top"|"bottom"|"left"|"right", near?: "U1", maxDistMm?: 2, note?: "" }]
 *
 * Never emits `pcb autoroute` or `import-autoroute` without explicit user consent.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mmToMil, round2 } from './pcb-model.mjs';

const VALID_LAYERS = new Set([2, 4, 6, 8]);
const VALID_PROHIBIT = new Set(['COPPER', 'VIA', 'TRACK', 'ALL']);
const VALID_EDGES = new Set(['top', 'bottom', 'left', 'right', 'corner', 'center']);
const VALID_ROUTE_MODES = new Set(['router', 'hybrid', 'manual']);

function diffPairNets(dp) {
  return {
    positive: dp?.positive ?? dp?.pos,
    negative: dp?.negative ?? dp?.neg,
  };
}

export function collectCriticalNets(pcb) {
  const out = new Set();
  for (const n of pcb?.criticalNets || []) {
    if (typeof n === 'string' && n.trim()) out.add(n.trim());
  }
  for (const dp of pcb?.diffPairs || []) {
    const { positive, negative } = diffPairNets(dp);
    if (typeof positive === 'string' && positive.trim()) out.add(positive.trim());
    if (typeof negative === 'string' && negative.trim()) out.add(negative.trim());
  }
  return [...out].sort();
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

export function validatePcbSpec(irOrSpec) {
  const pcb = irOrSpec?.pcb && typeof irOrSpec.pcb === 'object' ? irOrSpec.pcb : irOrSpec;
  const errors = [];
  const warnings = [];

  if (!pcb || typeof pcb !== 'object') {
    return { ok: false, errors: ['Missing "pcb" object in design-ir.json.'], warnings };
  }

  const layers = Number(pcb.stackup?.layers ?? 2);
  if (!VALID_LAYERS.has(layers)) {
    errors.push(`pcb.stackup.layers must be 2, 4, 6, or 8 (got ${pcb.stackup?.layers}).`);
  }
  const order = Array.isArray(pcb.stackup?.order) ? pcb.stackup.order : [];
  if (order.length > 0 && order.length !== layers) {
    errors.push(`pcb.stackup.order has ${order.length} entries, expected ${layers}.`);
  }
  if (layers >= 4 && order.length > 0 && !order.some((l) => /gnd/i.test(String(l)))) {
    warnings.push(`${layers}L stackup.order does not list a dedicated GND reference plane.`);
  }

  const outline = pcb.boardOutlineMm;
  if (outline) {
    const w = Number(outline.width);
    const h = Number(outline.height);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      errors.push('pcb.boardOutlineMm.width and height must be positive numbers.');
    } else if (w > 100 || h > 100) {
      warnings.push(`Board size ${w}x${h} mm exceeds JLCPCB 100x100 mm promotional tier.`);
    }
  } else {
    warnings.push('pcb.boardOutlineMm is not specified; outline & keepout bounds cannot be checked.');
  }

  const rules = pcb.rules || {};
  const minT = Number(rules.minTraceMil ?? (layers >= 4 ? 3.5 : 5));
  const minClr = Number(rules.clearanceMil ?? (layers >= 4 ? 3.5 : 5));
  const viaDrill = Number(rules.viaDrillMil ?? (layers >= 4 ? 8 : 12));
  const viaOd = Number(rules.viaOdMil ?? (layers >= 4 ? 12 : 20));
  const jlcMinTrace = layers >= 4 ? 3.5 : 5;
  const jlcMinVia = layers >= 4 ? 7.8 : 11.5;
  if (minT < jlcMinTrace) warnings.push(`rules.minTraceMil (${minT}) is below JLCPCB standard ${layers}L baseline (${jlcMinTrace} mil).`);
  if (minClr < jlcMinTrace) warnings.push(`rules.clearanceMil (${minClr}) is below JLCPCB standard ${layers}L baseline (${jlcMinTrace} mil).`);
  if (viaDrill < jlcMinVia) warnings.push(`rules.viaDrillMil (${viaDrill}) is below JLCPCB standard ${layers}L baseline (${jlcMinVia} mil).`);
  if (viaOd <= viaDrill) errors.push(`rules.viaOdMil (${viaOd}) must exceed rules.viaDrillMil (${viaDrill}).`);
  else if ((viaOd - viaDrill) / 2 < 2.8) warnings.push(`Via annular ring ${round2((viaOd - viaDrill) / 2)} mil is tighter than 2.8 mil.`);

  const dpNames = new Set();
  const dpNets = new Set();
  for (const dp of pcb.diffPairs || []) {
    const { positive, negative } = diffPairNets(dp);
    if (!dp.name || !positive || !negative) {
      errors.push(`diffPair entry requires name, positive/pos, and negative/neg: ${JSON.stringify(dp)}`);
      continue;
    }
    if (positive === negative) errors.push(`diffPair "${dp.name}" positive and negative nets cannot be identical.`);
    if (dpNames.has(dp.name)) errors.push(`Duplicate diffPair name "${dp.name}".`);
    dpNames.add(dp.name);
    for (const n of [positive, negative]) {
      if (dpNets.has(n)) errors.push(`Net "${n}" appears in more than one diffPair.`);
      dpNets.add(n);
    }
  }

  for (const ko of pcb.keepouts || []) {
    if (!ko.name) errors.push('Keepout entry missing name.');
    if (!Array.isArray(ko.rectMm) || ko.rectMm.length !== 4) {
      errors.push(`Keepout "${ko.name || '?'}" requires rectMm: [x0, y0, x1, y1].`);
    } else {
      const [x0, y0, x1, y1] = ko.rectMm.map(Number);
      if (!(x1 > x0 && y1 > y0)) errors.push(`Keepout "${ko.name}" rectMm must satisfy x1 > x0 and y1 > y0.`);
      if (outline && (x0 < -1 || y0 < -1 || x1 > Number(outline.width) + 1 || y1 > Number(outline.height) + 1)) {
        warnings.push(`Keepout "${ko.name}" extends outside boardOutlineMm (${outline.width}x${outline.height} mm).`);
      }
    }
    for (const p of ko.prohibit || []) {
      if (!VALID_PROHIBIT.has(String(p).toUpperCase())) {
        errors.push(`Keepout "${ko.name}" has unknown prohibit type "${p}".`);
      }
    }
  }

  if (pcb.criticalNets !== undefined) {
    if (!Array.isArray(pcb.criticalNets)) {
      errors.push('pcb.criticalNets must be an array of net name strings.');
    } else {
      const seen = new Set();
      for (const n of pcb.criticalNets) {
        if (typeof n !== 'string' || !n.trim()) {
          errors.push(`pcb.criticalNets entry must be a non-empty string (got ${JSON.stringify(n)}).`);
        } else if (seen.has(n.trim())) {
          warnings.push(`Duplicate net "${n.trim()}" in pcb.criticalNets.`);
        } else {
          seen.add(n.trim());
        }
      }
    }
  }

  for (const ph of pcb.placementHints || []) {
    if (ph.edge && !VALID_EDGES.has(String(ph.edge).toLowerCase())) {
      warnings.push(`placementHint for ${ph.ref || '?'} uses non-standard edge "${ph.edge}".`);
    }
  }

  return {
    ok: errors.length === 0,
    layers,
    errors,
    warnings,
    normalizedRules: {
      minTraceMil: minT,
      defTraceMil: Number(rules.defTraceMil ?? Math.max(minT, 8)),
      clearanceMil: minClr,
      viaDrillMil: viaDrill,
      viaOdMil: viaOd,
      copperToEdgeMil: Number(rules.copperToEdgeMil ?? 11.81),
      powerTraceMil: Number(rules.powerTraceMil ?? 20),
    },
  };
}

/**
 * Compile validated `pcb` constraints into a PowerShell `easyeda` CLI command script
 * and a JLCEDA Pro 4.1 `invoke` JS snippet.
 */
export function compilePcbPlan(irOrSpec, { projectName = '' } = {}) {
  const check = validatePcbSpec(irOrSpec);
  if (!check.ok) {
    throw new Error(`Invalid PCB spec:\n  - ${check.errors.join('\n  - ')}`);
  }
  const pcb = irOrSpec?.pcb && typeof irOrSpec.pcb === 'object' ? irOrSpec.pcb : irOrSpec;
  const name = projectName || irOrSpec?.meta?.name || 'board';
  const pcbMode = irOrSpec?.meta?.pcbMode || null;
  const craftProfile = irOrSpec?.meta?.craftProfile || 'balanced';
  const routeMode = irOrSpec?.meta?.pcbRouteMode || null;
  if (routeMode && !VALID_ROUTE_MODES.has(routeMode)) {
    throw new Error(`Invalid meta.pcbRouteMode "${routeMode}" (expected "router", "hybrid", or "manual")`);
  }
  const criticalNets = collectCriticalNets(pcb);
  const r = check.normalizedRules;
  const layers = check.layers;

  const cli = [
    `# Auto-generated PCB constraint & Stage-5 plan for ${name} (${layers}L)`,
    `# Modes: pcbMode=${pcbMode || 'unset'}${pcbMode === 'master' ? ` (${craftProfile})` : ''} | pcbRouteMode=${routeMode || 'unset'}`,
    `# Generated by scripts/pcb-plan.mjs — review before executing.`,
    `# NOTE: Does NOT invoke official autorouting. Save a checkpoint first!`,
    `$ErrorActionPreference = 'Stop'`,
    '',
    `# 1. Inspect stackup & color power nets`,
    `easyeda pcb layers`,
    `easyeda pcb config net-color --role power`,
    '',
  ];

  if (layers >= 4) {
    cli.push(`# Confirm ${layers}-layer stackup (adjust only with user approval if currently 2L)`);
    cli.push(`# Stackup order: ${(pcb.stackup?.order || ['TOP', 'GND', 'PWR', 'BOTTOM']).join(' / ')}`);
    cli.push(`easyeda pcb stackup`);
    cli.push('');
  }

  cli.push(`# 2. Verify/apply DRC rules (minTrace=${r.minTraceMil} mil, clearance=${r.clearanceMil} mil, via=${r.viaDrillMil}/${r.viaOdMil} mil)`);
  cli.push(`easyeda pcb drc-rules`);
  cli.push(`# After updating rules, ALWAYS run: easyeda pcb save; easyeda doc reload`);
  cli.push('');

  if (Array.isArray(pcb.diffPairs) && pcb.diffPairs.length > 0) {
    cli.push(`# 3. Declare differential pairs BEFORE routing`);
    for (const dp of pcb.diffPairs) {
      const { positive, negative } = diffPairNets(dp);
      cli.push(`easyeda pcb diff-pair create --name ${psQuote(dp.name)} --positive ${psQuote(positive)} --negative ${psQuote(negative)}`);
    }
    cli.push('');
  }

  if (Array.isArray(pcb.lockedComponents) && pcb.lockedComponents.length > 0) {
    cli.push(`# 4. Lock mechanical/connector anchor components`);
    for (const ref of pcb.lockedComponents) {
      cli.push(`easyeda pcb lock --component ${psQuote(ref)}`);
    }
    cli.push('');
  }

  if (Array.isArray(pcb.keepouts) && pcb.keepouts.length > 0) {
    cli.push(`# 5. Create keepout regions (coords converted mm -> mil, verify Y-origin)`);
    for (const ko of pcb.keepouts) {
      const [x0, y0, x1, y1] = ko.rectMm.map(mmToMil);
      const lyrList = (ko.layers || [1, 2]).join(',');
      cli.push(`# Keepout "${ko.name}": layers=[${lyrList}] prohibit=[${(ko.prohibit || ['COPPER', 'VIA']).join(',')}] rectMil=[${x0}, ${y0}, ${x1}, ${y1}]`);
    }
    cli.push(`# Use the companion --out-invoke JS or 'easyeda pcb region' / 'antenna-keepout' to apply exact polygons.`);
    cli.push('');
  }

  if (pcb.placementHints?.length > 0) {
    cli.push(`# 6. Placement constraints (check with 'easyeda pcb layout-lint' and 'pcb tidy')`);
    for (const ph of pcb.placementHints) {
      cli.push(`# - ${ph.ref}: ${[ph.edge ? `edge=${ph.edge}` : '', ph.near ? `near=${ph.near}${ph.maxDistMm ? ` <= ${ph.maxDistMm}mm` : ''}` : '', ph.note || ''].filter(Boolean).join(', ')}`);
    }
    cli.push(`easyeda pcb tidy`);
    cli.push(`easyeda pcb layout-lint`);
    cli.push('');
  }

  cli.push(`# 6b. Routing execution plan (pcbRouteMode=${routeMode || 'unset -> confirm with user; hybrid recommended'})`);
  if (routeMode === 'router') {
    cli.push(`# [router] Fast, low-token, high-floor: batch-route unrouted non-GND nets, preview SVG, then plan-apply.`);
    cli.push(`# node <PLUGIN_DIR>/scripts/pcb-route.mjs solve <projectDir> --out <projectDir>/review/plan.json --step-mil 10`);
    cli.push(`# node <PLUGIN_DIR>/scripts/pcb-render-svg.mjs <projectDir> --plan <projectDir>/review/plan.json --out <projectDir>/review/pcb-plan-preview.svg`);
    cli.push(`# easyeda pcb plan-apply --plan <projectDir>/review/plan.json --layer-map "0=1,1=2" --project-uuid <uuid> --dry-run`);
  } else if (routeMode === 'manual') {
    cli.push(`# [manual] AI hand-routing: higher ceiling, slower & higher token cost.`);
    cli.push(`# GUARDRAIL: max 2-3 failed/DRC-conflict attempts per net -> backtrack to placement or delegate to pcb-route.mjs solve / easyeda pcb route solve.`);
    cli.push(`# Run offline 'easyeda pcb route check' (or pcb-render-svg.mjs) before writing long track/via edits to minimize slow save->reload->DRC loops.`);
  } else {
    cli.push(`# [hybrid] Recommended: hand-route/precision-route critical nets FIRST & lock them, then batch-route remaining non-GND nets.`);
    if (criticalNets.length > 0) {
      cli.push(`# Step A — critical nets to route first & lock: ${criticalNets.join(', ')}`);
      cli.push(`# (Use easyeda pcb route-critical / pcb route solve / pcb track+via, then lock tracks on those nets.)`);
    } else {
      cli.push(`# Step A — route power trunks, Buck hot-loops, decoupling, crystal & diff-pairs first, then lock their copper.`);
    }
    cli.push(`# Step B — batch-route remaining nets (existing locked copper is preserved; --skip-critical-from also protects declared criticalNets/diffPairs):`);
    cli.push(`# node <PLUGIN_DIR>/scripts/pcb-route.mjs solve <projectDir> --skip-critical-from <projectDir>/design-ir.json --out <projectDir>/review/plan.json --step-mil 10`);
    cli.push(`# easyeda pcb plan-apply --plan <projectDir>/review/plan.json --layer-map "0=1,1=2" --project-uuid <uuid> --dry-run`);
  }
  cli.push('');

  if (pcb.stitchingVias && pcb.boardOutlineMm) {
    const sv = pcb.stitchingVias;
    const pitchMil = round2(mmToMil(sv.pitchMm || 3));
    const margin = Number(sv.marginMm ?? 1.5);
    const x0 = round2(mmToMil(margin));
    const y0 = round2(mmToMil(margin));
    const x1 = round2(mmToMil(Number(pcb.boardOutlineMm.width) - margin));
    const y1 = round2(mmToMil(Number(pcb.boardOutlineMm.height) - margin));
    cli.push(`# 7. GND stitching vias (run after routing & before final pour-rebuild)`);
    cli.push(`# easyeda pcb via-stitch --net ${psQuote(sv.net || 'GND')} --x0 ${x0} --y0 ${y0} --x1 ${x1} --y1 ${y1} --pitch ${pitchMil} --hole ${sv.drillMil ?? r.viaDrillMil} --diameter ${sv.odMil ?? r.viaOdMil}`);
    cli.push('');
  }

  cli.push(`# 8. Mandatory save -> doc reload -> pour-rebuild -> doc reload -> DRC gate`);
  cli.push(`easyeda pcb save`);
  cli.push(`easyeda doc reload`);
  cli.push(`easyeda pcb pour-rebuild`);
  cli.push(`easyeda doc reload`);
  cli.push(`easyeda pcb drc --json`);
  cli.push('');

  const keepoutPayload = (pcb.keepouts || []).map((ko) => {
    const [x0, y0, x1, y1] = ko.rectMm.map(mmToMil);
    return {
      name: ko.name,
      layers: ko.layers || [1, 2],
      prohibit: ko.prohibit || ['COPPER', 'VIA'],
      polygon: [x0, y0, 'L', x1, y0, x1, y1, x0, y1, x0, y0],
    };
  });

  const invokeJs = `// Auto-generated PCB constraint helper for ${name} (${layers}L)
// Run via: lceda-pro invoke --session <id> --code-file <this-file>
// NOTE: Inspect coordinates & Y-axis origin before applying to an existing board.
const SPEC = ${JSON.stringify({ name, layers, rules: r, keepouts: keepoutPayload, lockedComponents: pcb.lockedComponents || [], diffPairs: pcb.diffPairs || [] }, null, 2)};
const summary = { project: SPEC.name, layers: SPEC.layers, keepoutsPlanned: SPEC.keepouts.length, diffPairsPlanned: SPEC.diffPairs.length, lockedPlanned: SPEC.lockedComponents.length, lockedApplied: 0, regionsCreated: 0 };

// Lock specified components (readback-safe)
if (SPEC.lockedComponents.length > 0 && eda.pcb_PrimitiveComponent?.getAll) {
  const wanted = new Set(SPEC.lockedComponents);
  const all = await eda.pcb_PrimitiveComponent.getAll();
  for (const c of all || []) {
    const des = c.getState_Designator ? c.getState_Designator() : c.designator;
    if (wanted.has(des) && eda.pcb_PrimitiveComponent.modify) {
      await eda.pcb_PrimitiveComponent.modify(c.getState_PrimitiveId(), { primitiveLock: true });
      summary.lockedApplied += 1;
    }
  }
}

// Create prohibit/keepout regions if API supports pcb_PrimitiveRegion.create
if (SPEC.keepouts.length > 0 && eda.pcb_PrimitiveRegion?.create) {
  for (const ko of SPEC.keepouts) {
    for (const lid of ko.layers) {
      await eda.pcb_PrimitiveRegion.create(lid, ko.polygon, 'PROHIBIT', ko.prohibit, ko.name);
      summary.regionsCreated += 1;
    }
  }
}

return summary;
`;

  return {
    check,
    cliScript: cli.join('\n'),
    invokeScript: invokeJs,
  };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'strict', 'help'].includes(k)) flags[k] = true;
      else {
        flags[k] = argv[i + 1];
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    const cmd = positional[0];
    if (!cmd || !positional[1] || flags.help) {
      console.log(`Usage:
  node scripts/pcb-plan.mjs validate <design-ir.json> [--strict] [--json]
  node scripts/pcb-plan.mjs emit <design-ir.json> [--out-cli plan.ps1] [--out-invoke plan.js] [--project <name>] [--json]`);
      process.exit(0);
    }
    const raw = JSON.parse(fs.readFileSync(path.resolve(positional[1]), 'utf8').replace(/^\uFEFF/, ''));
    if (cmd === 'validate') {
      const res = validatePcbSpec(raw);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[pcb-plan] ok=${res.ok} layers=${res.layers || '?'} errors=${res.errors.length} warnings=${res.warnings.length}`);
        for (const e of res.errors) console.log(`  [ERROR] ${e}`);
        for (const w of res.warnings) console.log(`  [WARN]  ${w}`);
      }
      if (!res.ok || (flags.strict && res.warnings.length > 0)) process.exitCode = 1;
    } else if (cmd === 'emit') {
      const compiled = compilePcbPlan(raw, { projectName: flags.project || '' });
      const written = {};
      if (flags['out-cli']) {
        const p = path.resolve(flags['out-cli']);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, compiled.cliScript, 'utf8');
        written.cli = p;
      }
      if (flags['out-invoke']) {
        const p = path.resolve(flags['out-invoke']);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, compiled.invokeScript, 'utf8');
        written.invoke = p;
      }
      if (flags.json) console.log(JSON.stringify({ ok: true, check: compiled.check, written }, null, 2));
      else console.log(`Compiled PCB plan (${compiled.check.layers}L, warnings=${compiled.check.warnings.length}) -> ${JSON.stringify(written)}`);
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
  } catch (err) {
    console.error(`[pcb-plan] ${err.message}`);
    process.exit(1);
  }
}
