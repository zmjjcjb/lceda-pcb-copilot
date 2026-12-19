#!/usr/bin/env node
/**
 * Core engineering state machine, power-tree roll-up, supply-chain KPI engine,
 * provenance & deferred-items ledger, and import-interpretation coverage checker.
 *
 * Operates on a portable `design-ir.json` (zero external dependencies).
 *
 * Commands:
 *   init <dir> [--name <n>] [--quality balanced|quality] [--draw-mode hybrid|manual] [--pcb-mode standard|master] [--craft-profile balanced|hand-solder|smt-compact|exam] [--pcb-route-mode router|hybrid|manual]
 *   validate <design-ir.json> [--json] [--strict]
 *   power-tree <design-ir.json> [--json]
 *   kpi <design-ir.json> [--qty <N>] [--json]
 *   sync-hashes <design-ir.json> [--write] [--json]
 *   mark-stage <design-ir.json> <stage> <status> [--write]
 *   add-deferred <design-ir.json> --id <id> --category <cat> --summary <txt> [--blocks-release] [--write]
 *   close-deferred <design-ir.json> <id> --evidence <txt> [--write]
 *   check-interpretation <eprj3Path> --notes <file.md> [--json] [--strict]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePcbSpec } from './pcb-plan.mjs';

export const STAGES = ['requirements', 'architecture', 'schematic', 'simulation', 'pcb', 'release'];
export const VALID_STAGE_STATUSES = new Set(['pending', 'in_progress', 'draft', 'done', 'stale', 'blocked']);
export const VALID_PROVENANCE = new Set(['user', 'derived', 'datasheet', 'agent_proposed', 'assumed']);
export const VALID_MODULE_KINDS = new Set(['boardIntegrated', 'offboard', 'boardMating']);
export const VALID_CONVERTER_TYPES = new Set(['buck', 'boost', 'buck-boost', 'ldo', 'direct', 'batt', 'usb', 'external']);
export const VALID_PCB_MODES = new Set(['standard', 'master']);
export const VALID_PCB_ROUTE_MODES = new Set(['router', 'hybrid', 'manual']);
export const VALID_CRAFT_PROFILES = new Set(['balanced', 'hand-solder', 'smt-compact', 'exam']);

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function shortHash(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 16);
}

function round(n, digits = 3) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function createSkeletonIr({
  name = 'my-board',
  qualityTier = 'balanced',
  drawMode = 'hybrid',
  pcbMode = null,
  craftProfile = 'balanced',
  pcbRouteMode = null,
} = {}) {
  return {
    schemaVersion: 1,
    meta: {
      name,
      version: 'V1.0',
      description: '',
      ambientTempC: [0, 50],
      qualityTier,
      drawMode,
      pcbMode, // 'standard' | 'master' | null (quality/craft axis; must ask user)
      craftProfile, // 'balanced' | 'hand-solder' | 'smt-compact' | 'exam'
      pcbRouteMode, // 'router' | 'hybrid' | 'manual' | null (routing execution axis; must ask user)
      lifecycle: 'new', // new | bringup | revision | production
      frozenConstraints: {
        footprints: false,
        interfaces: false,
        boardOutline: false,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    requirements: {
      summary: '',
      items: [], // [{ id, text, category, provenance, verification }]
    },
    workflow: {
      stages: Object.fromEntries(
        STAGES.map((s) => [s, { status: s === 'requirements' ? 'in_progress' : 'pending', updatedAt: null, note: '' }]),
      ),
      hashes: {
        requirements: null,
        architecture: null,
      },
    },
    modules: [],
    connections: [],
    powerTree: {
      rails: [],
    },
    bom: [],
    pcb: {
      stackup: { layers: 2, order: ['TOP', 'BOTTOM'] },
      boardOutlineMm: null,
      rules: {},
      lockedComponents: [],
      criticalNets: [], // routed carefully & locked first in hybrid mode (merged with diffPairs)
      diffPairs: [],
      netClasses: [],
      keepouts: [],
      stitchingVias: null,
      placementHints: [],
    },
    calculations: [],
    deferred: [],
  };
}

export function computeSectionHashes(ir) {
  return {
    requirements: shortHash({
      meta: {
        ambientTempC: ir.meta?.ambientTempC,
        frozenConstraints: ir.meta?.frozenConstraints,
      },
      requirements: ir.requirements || {},
    }),
    architecture: shortHash({
      modules: ir.modules || [],
      connections: ir.connections || [],
      powerTree: ir.powerTree || {},
      bom: (ir.bom || []).map((b) => ({
        refdes: b.refdes,
        mpn: b.mpn,
        lcsc: b.lcsc,
        package: b.package,
        addIntoBom: b.addIntoBom,
      })),
    }),
  };
}

/**
 * Recompute upstream hashes and automatically mark downstream `done`/`draft`
 * stages as `stale` (dirty invalidation) when upstream requirements or
 * architecture/BOM changed.
 */
export function syncWorkflowHashes(ir) {
  const wf = (ir.workflow = ir.workflow || { stages: {}, hashes: {} });
  wf.stages = wf.stages || {};
  wf.hashes = wf.hashes || {};
  for (const s of STAGES) {
    if (!wf.stages[s]) wf.stages[s] = { status: 'pending', updatedAt: null, note: '' };
  }

  const next = computeSectionHashes(ir);
  const invalidated = [];

  const markDownstreamStale = (fromIdx, reason) => {
    for (let i = fromIdx; i < STAGES.length; i += 1) {
      const name = STAGES[i];
      const st = wf.stages[name];
      if (st.status === 'done' || st.status === 'draft') {
        st.status = 'stale';
        st.note = reason;
        st.updatedAt = new Date().toISOString();
        invalidated.push({ stage: name, reason });
      }
    }
  };

  if (wf.hashes.requirements && wf.hashes.requirements !== next.requirements) {
    markDownstreamStale(1, 'Requirements changed since last signoff');
  }
  if (wf.hashes.architecture && wf.hashes.architecture !== next.architecture) {
    markDownstreamStale(2, 'Architecture/BOM/power tree changed since last signoff');
  }

  wf.hashes = next;
  return { hashes: next, invalidated };
}

/**
 * Bottom-up power tree roll-up:
 * computes each rail's direct load, child-reflected input current, total current,
 * dissipation, headroom %, and flags missing converter/voltage metadata as auto-deferred.
 */
export function evaluatePowerTree(ir) {
  const rails = Array.isArray(ir.powerTree?.rails) ? ir.powerTree.rails : [];
  const byId = new Map();
  const children = new Map();
  const errors = [];
  const warnings = [];
  const autoDeferred = [];

  for (const r of rails) {
    if (!r.id) {
      errors.push('Power rail missing "id"');
      continue;
    }
    if (byId.has(r.id)) errors.push(`Duplicate power rail id "${r.id}"`);
    byId.set(r.id, r);
    children.set(r.id, []);
  }
  for (const r of rails) {
    if (r.parentRailId) {
      if (!byId.has(r.parentRailId)) {
        errors.push(`Rail "${r.id}" references unknown parentRailId "${r.parentRailId}"`);
      } else {
        children.get(r.parentRailId).push(r.id);
      }
    }
  }

  const results = new Map();
  const visiting = new Set();

  function solve(id) {
    if (results.has(id)) return results.get(id);
    if (visiting.has(id)) {
      errors.push(`Cycle detected in powerTree involving rail "${id}"`);
      return null;
    }
    visiting.add(id);

    const r = byId.get(id);
    const vNom = Number(r.voltageV);
    const vValid = Number.isFinite(vNom) && vNom > 0;
    const loads = Array.isArray(r.loads) ? r.loads : [];
    let directTypA = 0;
    let directMaxA = 0;
    for (const ld of loads) {
      const typ = Number(ld.iTypA ?? (ld.iTypMa !== undefined ? ld.iTypMa / 1000 : 0)) || 0;
      const max = Number(ld.iMaxA ?? (ld.iMaxMa !== undefined ? ld.iMaxMa / 1000 : typ)) || 0;
      directTypA += typ;
      directMaxA += max;
    }

    let reflectedTypA = 0;
    let reflectedMaxA = 0;
    let unrolledChildren = 0;
    let subtreeLossTypW = 0;
    let subtreeLossMaxW = 0;

    for (const cid of children.get(id) || []) {
      const childRes = solve(cid);
      if (!childRes) continue;
      if (childRes.reflectedToParent) {
        reflectedTypA += childRes.reflectedToParent.iTypA;
        reflectedMaxA += childRes.reflectedToParent.iMaxA;
        subtreeLossTypW += childRes.reflectedToParent.lossTypW + childRes.subtreeLossTypW;
        subtreeLossMaxW += childRes.reflectedToParent.lossMaxW + childRes.subtreeLossMaxW;
      } else {
        unrolledChildren += 1;
      }
    }

    if (unrolledChildren > 0) {
      const msg = `供电轨「${r.name || r.id}」有 ${unrolledChildren} 条下级轨未折算进来，电流预算仅为下限：请为下级轨补写 voltageV 与 converter 后重算`;
      warnings.push(msg);
      autoDeferred.push({
        id: `auto-pwr-${r.id}`,
        category: '电流预算未核对',
        railId: r.id,
        summary: msg,
        blocksRelease: false,
      });
    }

    const totalTypA = directTypA + reflectedTypA;
    const totalMaxA = directMaxA + reflectedMaxA;
    const powerTypW = vValid ? vNom * totalTypA : null;
    const powerMaxW = vValid ? vNom * totalMaxA : null;

    const conv = r.converter || null;
    const iMaxRatingA = conv?.iMaxA !== undefined ? Number(conv.iMaxA) : r.iMaxA !== undefined ? Number(r.iMaxA) : null;
    const headroomPct =
      iMaxRatingA && iMaxRatingA > 0 ? round(((iMaxRatingA - totalMaxA) / iMaxRatingA) * 100, 1) : null;

    if (iMaxRatingA !== null && totalMaxA > iMaxRatingA) {
      errors.push(
        `Rail "${r.id}" over-current: required ${round(totalMaxA, 3)} A > rated ${round(iMaxRatingA, 3)} A`,
      );
    }

    let reflectedToParent = null;
    if (r.parentRailId) {
      const parent = byId.get(r.parentRailId);
      const vIn = Number(parent?.voltageV);
      const cType = String(conv?.type || '').toLowerCase();
      if (vValid && Number.isFinite(vIn) && vIn > 0 && cType && VALID_CONVERTER_TYPES.has(cType)) {
        const iq = Number(conv?.iQuiescentA ?? (conv?.iQuiescentMa !== undefined ? conv.iQuiescentMa / 1000 : 0)) || 0;
        if (cType === 'ldo') {
          if (vIn < vNom) {
            errors.push(`LDO rail "${r.id}" (${vNom}V) cannot regulate from lower parent "${r.parentRailId}" (${vIn}V)`);
          }
          const inTyp = totalTypA + iq;
          const inMax = totalMaxA + iq;
          reflectedToParent = {
            iTypA: inTyp,
            iMaxA: inMax,
            lossTypW: Math.max(0, (vIn - vNom) * totalTypA + vIn * iq),
            lossMaxW: Math.max(0, (vIn - vNom) * totalMaxA + vIn * iq),
          };
        } else if (cType === 'buck' || cType === 'boost' || cType === 'buck-boost') {
          const eta = Number(conv?.efficiency);
          if (!Number.isFinite(eta) || eta <= 0 || eta > 1) {
            warnings.push(`Rail "${r.id}" converter (${cType}) missing valid efficiency (0..1); excluded from parent roll-up`);
          } else {
            if (cType === 'buck' && vIn < vNom) {
              errors.push(`Buck rail "${r.id}" (${vNom}V) has parent "${r.parentRailId}" (${vIn}V) < Vout`);
            }
            if (cType === 'boost' && vIn > vNom) {
              errors.push(`Boost rail "${r.id}" (${vNom}V) has parent "${r.parentRailId}" (${vIn}V) > Vout`);
            }
            const inTyp = (vNom * totalTypA) / (eta * vIn) + iq;
            const inMax = (vNom * totalMaxA) / (eta * vIn) + iq;
            reflectedToParent = {
              iTypA: inTyp,
              iMaxA: inMax,
              lossTypW: Math.max(0, vIn * inTyp - vNom * totalTypA),
              lossMaxW: Math.max(0, vIn * inMax - vNom * totalMaxA),
            };
          }
        } else {
          // direct / usb / batt / external passthrough
          reflectedToParent = {
            iTypA: totalTypA + iq,
            iMaxA: totalMaxA + iq,
            lossTypW: 0,
            lossMaxW: 0,
          };
        }
      }
    }

    const entry = {
      id: r.id,
      name: r.name || r.id,
      parentRailId: r.parentRailId || null,
      voltageV: vValid ? vNom : null,
      converterType: conv?.type || null,
      efficiency: conv?.efficiency ?? null,
      iMaxRatingA,
      directTypA: round(directTypA, 4),
      directMaxA: round(directMaxA, 4),
      reflectedTypA: round(reflectedTypA, 4),
      reflectedMaxA: round(reflectedMaxA, 4),
      totalTypA: round(totalTypA, 4),
      totalMaxA: round(totalMaxA, 4),
      powerTypW: powerTypW !== null ? round(powerTypW, 3) : null,
      powerMaxW: powerMaxW !== null ? round(powerMaxW, 3) : null,
      lossTypW: reflectedToParent ? round(reflectedToParent.lossTypW, 3) : 0,
      lossMaxW: reflectedToParent ? round(reflectedToParent.lossMaxW, 3) : 0,
      subtreeLossTypW: round(subtreeLossTypW, 3),
      subtreeLossMaxW: round(subtreeLossMaxW, 3),
      headroomPct,
      unrolledChildren,
      reflectedToParent,
    };
    visiting.delete(id);
    results.set(id, entry);
    return entry;
  }

  for (const r of rails) {
    if (r.id) solve(r.id);
  }

  const rootRails = rails.filter((r) => r.id && !r.parentRailId).map((r) => results.get(r.id)).filter(Boolean);
  const totalInputTypW = round(rootRails.reduce((a, r) => a + (r.powerTypW || 0), 0), 3);
  const totalInputMaxW = round(rootRails.reduce((a, r) => a + (r.powerMaxW || 0), 0), 3);
  const totalLossMaxW = round([...results.values()].reduce((a, r) => a + (r.lossMaxW || 0), 0), 3);

  return {
    ok: errors.length === 0,
    rails: [...results.values()].map(({ reflectedToParent: _drop, ...pub }) => pub),
    totalInputTypW,
    totalInputMaxW,
    totalLossMaxW,
    errors,
    warnings,
    autoDeferred,
  };
}

export function computeKpis(ir, { boardQty = 1 } = {}) {
  const bom = Array.isArray(ir.bom) ? ir.bom : [];
  const modules = Array.isArray(ir.modules) ? ir.modules : [];
  const connections = Array.isArray(ir.connections) ? ir.connections : [];
  const deferred = Array.isArray(ir.deferred) ? ir.deferred : [];
  const pt = evaluatePowerTree(ir);

  const criticalModuleIds = new Set(modules.filter((m) => m.critical).map((m) => m.id));
  const populated = bom.filter((b) => b.addIntoBom !== false);
  const extendedUnique = new Set();

  let bomCostPerBoard = 0;
  let missingPriceCount = 0;
  let notInLcscCount = 0;
  let singleChannelCount = 0;
  let singleSourceCriticalCount = 0;
  let eolCount = 0;
  let nrndCount = 0;
  let outOfStockCount = 0;
  let verifiedParams = 0;
  let totalParams = 0;

  for (const item of populated) {
    const qty = Number(item.qty ?? 1) || 1;
    const price = item.unitPrice !== undefined && item.unitPrice !== null ? Number(item.unitPrice) : NaN;
    if (Number.isFinite(price) && price >= 0) bomCostPerBoard += price * qty;
    else missingPriceCount += 1;

    const lcsc = String(item.lcsc || '').trim();
    if (!/^C\d{4,}$/i.test(lcsc)) notInLcscCount += 1;

    const tier = String(item.lcscTier || '').toLowerCase();
    if (tier === 'extended') extendedUnique.add(lcsc || item.mpn || item.refdes);

    const sources = Array.isArray(item.sources) ? item.sources : lcsc ? ['LCSC'] : [];
    const alternates = Array.isArray(item.alternates) ? item.alternates : [];
    if (sources.length <= 1) singleChannelCount += 1;
    if (criticalModuleIds.has(item.module) && alternates.length === 0) singleSourceCriticalCount += 1;

    const lc = String(item.lifecycle || 'active').toLowerCase();
    if (lc === 'eol' || lc === 'obsolete') eolCount += 1;
    if (lc === 'nrnd') nrndCount += 1;

    if (item.stock !== undefined && item.stock !== null && Number(item.stock) < qty * boardQty) {
      outOfStockCount += 1;
    }

    if (item.verifiedParams !== undefined && item.totalParams !== undefined) {
      verifiedParams += Number(item.verifiedParams) || 0;
      totalParams += Number(item.totalParams) || 0;
    }
  }

  // Also count provenance-tagged module params
  for (const m of modules) {
    for (const p of m.params || []) {
      totalParams += 1;
      if (['user', 'datasheet', 'derived'].includes(p.provenance)) verifiedParams += 1;
    }
  }

  const boardModules = modules.filter((m) => (m.kind || 'boardIntegrated') === 'boardIntegrated');
  const confirmedModules = boardModules.filter((m) => m.status === 'confirmed').length;
  const draftAuthorizedModules = boardModules.filter((m) => m.draftAuthorized === true).length;

  const openDeferred = deferred.filter((d) => (d.status || 'open') === 'open');
  const closedDeferred = deferred.filter((d) => d.status === 'closed');
  const openBlockingDeferred = openDeferred.filter((d) => d.blocksRelease === true);

  return {
    boardQty,
    bomLineCount: populated.length,
    dnpOrExcludedCount: bom.length - populated.length,
    bomCostPerBoard: round(bomCostPerBoard, 2),
    bomCostTotal: round(bomCostPerBoard * boardQty, 2),
    missingPriceCount,
    notInLcscCount,
    extendedUniqueCount: extendedUnique.size,
    singleChannelCount,
    singleSourceCriticalCount,
    outOfStockCount,
    eolCount,
    nrndCount,
    verifiedParams,
    unverifiedParams: Math.max(0, totalParams - verifiedParams),
    totalParams,
    moduleCount: boardModules.length,
    offboardModuleCount: modules.filter((m) => m.kind === 'offboard').length,
    confirmedModules,
    draftAuthorizedModules,
    railCount: pt.rails.length,
    interfaceCount: connections.length,
    openDeferredCount: openDeferred.length + pt.autoDeferred.length,
    openManualDeferredCount: openDeferred.length,
    openAutoDeferredCount: pt.autoDeferred.length,
    openBlockingDeferredCount: openBlockingDeferred.length,
    closedDeferredCount: closedDeferred.length,
    totalInputTypW: pt.totalInputTypW,
    totalInputMaxW: pt.totalInputMaxW,
    totalLossMaxW: pt.totalLossMaxW,
    powerTreeErrors: pt.errors.length,
  };
}

export function validateIr(ir) {
  const errors = [];
  const warnings = [];

  if (!ir || typeof ir !== 'object') {
    return { ok: false, errors: ['design-ir.json must be a JSON object'], warnings };
  }
  if (!ir.meta?.name) errors.push('meta.name is required');
  if (ir.meta?.qualityTier && !['balanced', 'quality'].includes(ir.meta.qualityTier)) {
    errors.push(`Invalid meta.qualityTier "${ir.meta.qualityTier}"`);
  }
  if (ir.meta?.drawMode && !['hybrid', 'manual'].includes(ir.meta.drawMode)) {
    errors.push(`Invalid meta.drawMode "${ir.meta.drawMode}"`);
  }
  if (ir.meta?.pcbMode !== undefined && ir.meta?.pcbMode !== null && ir.meta?.pcbMode !== '') {
    if (!VALID_PCB_MODES.has(ir.meta.pcbMode)) {
      errors.push(`Invalid meta.pcbMode "${ir.meta.pcbMode}" (expected "standard" or "master")`);
    }
  } else {
    warnings.push(
      'meta.pcbMode is not set — proactively inform the user about PCB modes: standard (fast to DRC 0) vs master (6-dim craft/solderability/aesthetics score + 4 profiles) and ask them to choose.',
    );
  }
  if (ir.meta?.craftProfile !== undefined && ir.meta?.craftProfile !== null && ir.meta?.craftProfile !== '') {
    if (!VALID_CRAFT_PROFILES.has(ir.meta.craftProfile)) {
      errors.push(
        `Invalid meta.craftProfile "${ir.meta.craftProfile}" (expected one of: ${[...VALID_CRAFT_PROFILES].join(', ')})`,
      );
    }
  }
  if (ir.meta?.pcbRouteMode !== undefined && ir.meta?.pcbRouteMode !== null && ir.meta?.pcbRouteMode !== '') {
    if (!VALID_PCB_ROUTE_MODES.has(ir.meta.pcbRouteMode)) {
      errors.push(`Invalid meta.pcbRouteMode "${ir.meta.pcbRouteMode}" (expected "router", "hybrid", or "manual")`);
    } else if (ir.meta.pcbRouteMode === 'manual') {
      warnings.push(
        'meta.pcbRouteMode is "manual" — AI hand-routing has a higher ceiling but is slower and uses more tokens; enforce 2-3 attempt per-net stop-loss and offline pcb route check before writing.',
      );
    }
  } else {
    warnings.push(
      'meta.pcbRouteMode is not set — proactively inform the user about PCB routing methods: router (fast, low-token, high floor), hybrid (recommended: hand-route/lock critical nets + batch-route remaining), vs manual (AI hand-routing: higher ceiling, slower & higher token cost) and ask them to choose.',
    );
  }

  const modIds = new Set();
  const refBases = new Map();
  for (const m of ir.modules || []) {
    if (!m.id) {
      errors.push('Module missing "id"');
      continue;
    }
    if (modIds.has(m.id)) errors.push(`Duplicate module id "${m.id}"`);
    modIds.add(m.id);
    if (m.kind && !VALID_MODULE_KINDS.has(m.kind)) {
      errors.push(`Module "${m.id}" has invalid kind "${m.kind}"`);
    }
    if (m.drawModeOverride && !['hybrid', 'manual'].includes(m.drawModeOverride)) {
      errors.push(`Module "${m.id}" has invalid drawModeOverride "${m.drawModeOverride}"`);
    }
    if (m.refdesBase !== undefined && m.refdesBase !== null) {
      if (refBases.has(m.refdesBase)) {
        warnings.push(`Modules "${refBases.get(m.refdesBase)}" and "${m.id}" share refdesBase ${m.refdesBase}`);
      } else {
        refBases.set(m.refdesBase, m.id);
      }
    }
    for (const p of m.params || []) {
      if (!p.provenance || !VALID_PROVENANCE.has(p.provenance)) {
        warnings.push(`Module "${m.id}" param "${p.name}" has missing/invalid provenance "${p.provenance || ''}"`);
      }
    }
  }

  for (const c of ir.connections || []) {
    if (c.from && !modIds.has(String(c.from).split('.')[0])) {
      warnings.push(`Connection references unknown source module "${c.from}"`);
    }
    if (c.to && !modIds.has(String(c.to).split('.')[0])) {
      warnings.push(`Connection references unknown target module "${c.to}"`);
    }
  }

  const pt = evaluatePowerTree(ir);
  errors.push(...pt.errors);
  warnings.push(...pt.warnings);

  if (ir.pcb && typeof ir.pcb === 'object') {
    const pcbCheck = validatePcbSpec(ir);
    errors.push(...pcbCheck.errors);
    for (const w of pcbCheck.warnings) {
      if (w.includes('boardOutlineMm is not specified') && ir.pcb.boardOutlineMm === null) continue;
      warnings.push(w);
    }
  }

  const kpis = computeKpis(ir);
  const stages = ir.workflow?.stages || {};
  const staleStages = Object.entries(stages)
    .filter(([, v]) => v?.status === 'stale')
    .map(([k]) => k);
  if (staleStages.length > 0) {
    warnings.push(`Stale stage(s) due to upstream edits: ${staleStages.join(', ')}`);
  }
  if (kpis.eolCount > 0) warnings.push(`${kpis.eolCount} populated BOM item(s) marked EOL/obsolete`);
  if (kpis.nrndCount > 0) warnings.push(`${kpis.nrndCount} populated BOM item(s) marked NRND`);
  if (kpis.outOfStockCount > 0) warnings.push(`${kpis.outOfStockCount} populated BOM item(s) have insufficient stock`);

  return { ok: errors.length === 0, errors, warnings, staleStages, powerTree: pt, kpis };
}

/**
 * Scan an .eprj3 folder (or .esch2) and verify every real component Designator
 * is explicitly referenced in an AI interpretation document before editing.
 */
export function checkInterpretationCoverage(projectPath, notesPath) {
  const absProj = path.resolve(projectPath);
  const absNotes = path.resolve(notesPath);
  if (!fs.existsSync(absProj)) throw new Error(`Project path not found: ${absProj}`);
  if (!fs.existsSync(absNotes)) throw new Error(`Notes file not found: ${absNotes}`);

  const notesText = fs.readFileSync(absNotes, 'utf8');
  const eschFiles = [];
  const st = fs.statSync(absProj);
  if (st.isFile() && absProj.toLowerCase().endsWith('.esch2')) {
    eschFiles.push(absProj);
  } else {
    const root = st.isFile() ? path.dirname(absProj) : absProj;
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === '.git' || ent.name === '.lceda-checkpoints' || ent.name === '.lceda-trials') continue;
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name.toLowerCase().endsWith('.esch2')) eschFiles.push(full);
      }
    };
    walk(root);
  }

  const designators = new Map();
  for (const ef of eschFiles) {
    let inPage = false;
    const comps = new Set();
    const attrs = [];
    for (const raw of fs.readFileSync(ef, 'utf8').split(/\r?\n/)) {
      const s = raw.trim();
      if (!s || !s.includes('||')) continue;
      const sep = s.indexOf('||');
      const h = JSON.parse(s.slice(0, sep));
      const b = JSON.parse(s.slice(sep + 2).replace(/\|+$/, ''));
      if (h.type === 'DOCHEAD') {
        inPage = b.docType === 'SCH_PAGE';
      } else if (inPage && h.type === 'COMPONENT') {
        comps.add(h.id);
      } else if (inPage && h.type === 'ATTR' && b.parentId) {
        attrs.push(b);
      }
    }
    const byParent = new Map();
    for (const a of attrs) {
      if (!byParent.has(a.parentId)) byParent.set(a.parentId, {});
      byParent.get(a.parentId)[a.key] = a.value;
    }
    for (const cid of comps) {
      const am = byParent.get(cid) || {};
      if (am.Width && am.Height) continue; // frame
      if (am['Global Net Name']) continue; // power/GND flag
      const des = String(am.Designator || '').trim();
      if (des) designators.set(des, String(am.Name || '').trim());
    }
  }

  const mentioned = [];
  const omitted = [];
  for (const [des, name] of [...designators.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const escaped = des.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`);
    if (re.test(notesText)) mentioned.push({ designator: des, name });
    else omitted.push({ designator: des, name });
  }

  return {
    ok: omitted.length === 0,
    totalComponents: designators.size,
    mentionedCount: mentioned.length,
    omittedCount: omitted.length,
    mentioned,
    omitted,
  };
}

function loadIr(irPath) {
  const abs = path.resolve(irPath);
  if (!fs.existsSync(abs)) throw new Error(`IR file not found: ${abs}`);
  return { abs, ir: JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')) };
}

function saveIr(abs, ir) {
  ir.meta = ir.meta || {};
  ir.meta.updatedAt = new Date().toISOString();
  const tmp = `${abs}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ir, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, abs);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'strict', 'write', 'blocks-release', 'help'].includes(k)) flags[k] = true;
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
    if (!cmd || flags.help) {
      console.log(`Usage:
  node scripts/design-ledger.mjs init <dir> [--name <n>] [--quality balanced|quality] [--draw-mode hybrid|manual] [--pcb-mode standard|master] [--craft-profile balanced|hand-solder|smt-compact|exam] [--pcb-route-mode router|hybrid|manual]
  node scripts/design-ledger.mjs validate <design-ir.json> [--json] [--strict]
  node scripts/design-ledger.mjs power-tree <design-ir.json> [--json]
  node scripts/design-ledger.mjs kpi <design-ir.json> [--qty <N>] [--json]
  node scripts/design-ledger.mjs sync-hashes <design-ir.json> [--write] [--json]
  node scripts/design-ledger.mjs mark-stage <design-ir.json> <stage> <status> [--write]
  node scripts/design-ledger.mjs add-deferred <design-ir.json> --id <id> --category <cat> --summary <txt> [--blocks-release] [--write]
  node scripts/design-ledger.mjs close-deferred <design-ir.json> <id> --evidence <txt> [--write]
  node scripts/design-ledger.mjs check-interpretation <eprj3Path> --notes <file.md> [--json] [--strict]`);
      process.exit(0);
    }

    if (cmd === 'init') {
      const dir = path.resolve(positional[1] || '.');
      fs.mkdirSync(dir, { recursive: true });
      const out = path.join(dir, 'design-ir.json');
      if (fs.existsSync(out)) throw new Error(`Already exists: ${out}`);
      const pcbMode = flags['pcb-mode'] || null;
      const craftProfile = flags['craft-profile'] || 'balanced';
      const pcbRouteMode = flags['pcb-route-mode'] || null;
      if (pcbMode && !VALID_PCB_MODES.has(pcbMode)) {
        throw new Error(`Invalid --pcb-mode "${pcbMode}" (expected "standard" or "master")`);
      }
      if (!VALID_CRAFT_PROFILES.has(craftProfile)) {
        throw new Error(`Invalid --craft-profile "${craftProfile}" (expected one of: ${[...VALID_CRAFT_PROFILES].join(', ')})`);
      }
      if (pcbRouteMode && !VALID_PCB_ROUTE_MODES.has(pcbRouteMode)) {
        throw new Error(`Invalid --pcb-route-mode "${pcbRouteMode}" (expected "router", "hybrid", or "manual")`);
      }
      const ir = createSkeletonIr({
        name: flags.name || path.basename(dir),
        qualityTier: flags.quality || 'balanced',
        drawMode: flags['draw-mode'] || 'hybrid',
        pcbMode,
        craftProfile,
        pcbRouteMode,
      });
      syncWorkflowHashes(ir);
      saveIr(out, ir);
      console.log(`Initialized ${out}`);
      if (!pcbMode) {
        console.log('  [WARN] meta.pcbMode is unset — ask the user to choose standard (fast to DRC 0) vs master (6-dim craft/solderability/aesthetics score + 4 profiles).');
      }
      if (!pcbRouteMode) {
        console.log('  [WARN] meta.pcbRouteMode is unset — ask the user to choose router (fast, low-token, high floor), hybrid (recommended: critical nets manual + remaining router), or manual (AI hand-routing, slower/higher token cost).');
      }
    } else if (cmd === 'validate') {
      const { ir } = loadIr(positional[1]);
      const res = validateIr(ir);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`[design-ledger] ${ir.meta?.name}: ok=${res.ok} errors=${res.errors.length} warnings=${res.warnings.length}`);
        for (const e of res.errors) console.log(`  [ERROR] ${e}`);
        for (const w of res.warnings) console.log(`  [WARN]  ${w}`);
      }
      if (!res.ok || (flags.strict && res.warnings.length > 0)) process.exit(1);
    } else if (cmd === 'power-tree') {
      const { ir } = loadIr(positional[1]);
      const pt = evaluatePowerTree(ir);
      if (flags.json) console.log(JSON.stringify(pt, null, 2));
      else {
        for (const r of pt.rails) {
          console.log(`  ${r.id.padEnd(14)} ${String(r.voltageV ?? '?').padStart(5)}V  direct=${r.directMaxA}A  child=${r.reflectedMaxA}A  total=${r.totalMaxA}A  loss=${r.lossMaxW}W  headroom=${r.headroomPct ?? '?'}%`);
        }
        console.log(`Total Input: typ=${pt.totalInputTypW}W  max=${pt.totalInputMaxW}W  loss=${pt.totalLossMaxW}W`);
      }
      if (!pt.ok) process.exit(1);
    } else if (cmd === 'kpi') {
      const { ir } = loadIr(positional[1]);
      const k = computeKpis(ir, { boardQty: Number(flags.qty || 1) });
      console.log(JSON.stringify(k, null, 2));
    } else if (cmd === 'sync-hashes') {
      const { abs, ir } = loadIr(positional[1]);
      const res = syncWorkflowHashes(ir);
      if (flags.write) saveIr(abs, ir);
      console.log(JSON.stringify(res, null, 2));
    } else if (cmd === 'mark-stage') {
      const { abs, ir } = loadIr(positional[1]);
      const stage = positional[2];
      const status = positional[3];
      if (!STAGES.includes(stage)) throw new Error(`Unknown stage "${stage}" (expected: ${STAGES.join(', ')})`);
      if (!VALID_STAGE_STATUSES.has(status)) throw new Error(`Unknown status "${status}"`);
      syncWorkflowHashes(ir);
      ir.workflow.stages[stage] = { status, updatedAt: new Date().toISOString(), note: flags.note || '' };
      if (flags.write) saveIr(abs, ir);
      console.log(`Stage ${stage} -> ${status}${flags.write ? ' (saved)' : ' (dry-run, pass --write)'}`);
    } else if (cmd === 'add-deferred') {
      const { abs, ir } = loadIr(positional[1]);
      if (!flags.id || !flags.summary) throw new Error('Require --id and --summary');
      ir.deferred = ir.deferred || [];
      if (ir.deferred.some((d) => d.id === flags.id)) throw new Error(`Deferred item "${flags.id}" already exists`);
      ir.deferred.push({
        id: flags.id,
        category: flags.category || '待核对',
        summary: flags.summary,
        status: 'open',
        blocksRelease: Boolean(flags['blocks-release']),
        createdAt: new Date().toISOString(),
        closeEvidence: '',
      });
      if (flags.write) saveIr(abs, ir);
      console.log(`Added deferred item ${flags.id}`);
    } else if (cmd === 'close-deferred') {
      const { abs, ir } = loadIr(positional[1]);
      const id = positional[2];
      if (!flags.evidence) throw new Error('Require --evidence to close a deferred item');
      const item = (ir.deferred || []).find((d) => d.id === id);
      if (!item) throw new Error(`Deferred item "${id}" not found`);
      item.status = 'closed';
      item.closeEvidence = flags.evidence;
      item.closedAt = new Date().toISOString();
      if (flags.write) saveIr(abs, ir);
      console.log(`Closed deferred item ${id}`);
    } else if (cmd === 'check-interpretation') {
      const res = checkInterpretationCoverage(positional[1], flags.notes);
      if (flags.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`Interpretation coverage: ${res.mentionedCount}/${res.totalComponents} mentioned, ${res.omittedCount} omitted`);
        for (const o of res.omitted) console.log(`  [OMITTED] ${o.designator} (${o.name})`);
      }
      if (flags.strict && !res.ok) process.exit(1);
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
  } catch (err) {
    console.error(`[design-ledger] ${err.message}`);
    process.exit(1);
  }
}
