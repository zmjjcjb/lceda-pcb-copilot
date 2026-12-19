#!/usr/bin/env node
/**
 * MICU-inspired PCB optimization trial & round ledger (`本轮记录`).
 *
 * Tracks iterative placement/routing trials on top of `checkpoint.mjs` and `pcb-audit.mjs`:
 *   - begin-round    : snapshot baseline before an optimization round (`round-N-base`)
 *   - record         : snapshot & measure a tentative/candidate trial (`暂存试布`)
 *   - list           : display comparison table (breaks, vias, length, DRC, adopted)
 *   - adopt          : restore & adopt a winning trial (dry-run default; --confirm writes)
 *   - discard        : mark a trial discarded while keeping audit history (`放弃暂存`)
 *   - rollback-round : restore the round's baseline checkpoint (`撤销本轮`)
 *   - export-md      : write Markdown comparison report (also accepted by generate-reports.mjs)
 *
 * Ledger is stored OUTSIDE `.eprj3` in sibling `.lceda-trials/<project-name>/trials.json`
 * so JLCEDA Pro never ingests metadata.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { restoreCheckpoint, saveCheckpoint } from './checkpoint.mjs';
import { auditPcbModel } from './pcb-audit.mjs';
import { evaluatePcbCraft } from './pcb-craft-score.mjs';
import { loadPcbModel, round2, round3 } from './pcb-model.mjs';

const VALID_STATUSES = new Set(['tentative', 'candidate', 'adopted', 'superseded', 'discarded']);
const VALID_MODES = new Set(['standard', 'master']);
const VALID_ROUTE_MODES = new Set(['router', 'hybrid', 'manual']);

function normalizeRouteMode(routeMode, fallback = null) {
  if (routeMode === null || routeMode === undefined || routeMode === '') return fallback;
  if (!VALID_ROUTE_MODES.has(routeMode)) {
    throw new Error(`Invalid routeMode "${routeMode}" (expected "router", "hybrid", or "manual")`);
  }
  return routeMode;
}

function resolveModeAndProfile({ mode = null, profile = null, noCraft = false, fallbackMode = 'standard', fallbackProfile = null } = {}) {
  if (mode !== null && mode !== undefined && mode !== '' && !VALID_MODES.has(mode)) {
    throw new Error(`Invalid mode "${mode}" (expected "standard" or "master")`);
  }
  const hasMode = mode !== null && mode !== undefined && mode !== '';
  const hasProfile = profile !== null && profile !== undefined && profile !== '';
  if (noCraft) {
    return { effMode: hasMode ? mode : fallbackMode || 'standard', effProfile: null };
  }
  const effMode = hasMode ? mode : hasProfile ? 'master' : fallbackMode || 'standard';
  const effProfile = effMode === 'master' ? (hasProfile ? profile : fallbackProfile || 'balanced') : null;
  return { effMode, effProfile };
}

function resolveProject(rawPath) {
  const abs = path.resolve(rawPath);
  if (!fs.existsSync(abs)) throw new Error(`Project path not found: ${abs}`);
  const st = fs.statSync(abs);
  const projectDir = st.isDirectory() ? abs : path.dirname(abs);
  const name = path.basename(projectDir);
  return { input: abs, projectDir, name };
}

function defaultLedgerPath(proj, customStore) {
  const dir = customStore
    ? path.resolve(customStore)
    : path.join(path.dirname(proj.projectDir), '.lceda-trials', proj.name);
  return path.join(dir, 'trials.json');
}

function loadLedger(ledgerPath, proj) {
  if (!fs.existsSync(ledgerPath)) {
    return {
      schemaVersion: 1,
      project: proj.name,
      projectDir: proj.projectDir,
      updatedAt: new Date().toISOString(),
      rounds: [],
    };
  }
  return JSON.parse(fs.readFileSync(ledgerPath, 'utf8').replace(/^\uFEFF/, ''));
}

function saveLedger(ledgerPath, ledger) {
  ledger.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const tmp = `${ledgerPath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, ledgerPath);
}

function parseDrcSummary(drcPath) {
  if (!drcPath || !fs.existsSync(drcPath)) return null;
  const raw = JSON.parse(fs.readFileSync(path.resolve(drcPath), 'utf8').replace(/^\uFEFF/, ''));
  const rows = Array.isArray(raw.violations)
    ? raw.violations
    : Array.isArray(raw.errors)
      ? raw.errors
      : Array.isArray(raw.items)
        ? raw.items
        : [];
  const countRule = (re) => rows.filter((r) => re.test(String(r.rule || r.type || r.name || ''))).length;
  return {
    passed: raw.passed === true || (rows.length === 0 && raw.ok === true),
    total: rows.length || Number(raw.errorCount ?? raw.count ?? 0),
    connectionErrors: countRule(/connection|unrouted|ratsnest/i),
    clearanceErrors: countRule(/clearance|spacing|short/i),
    source: path.basename(drcPath),
  };
}

function measurePcb(rawPath, drcPath, profile = null) {
  const model = loadPcbModel(rawPath);
  const findings = { blocker: [], warning: [], info: [], pass: [] };
  const audited = auditPcbModel(model, findings, {});
  const drc = parseDrcSummary(drcPath);
  let craft = null;
  if (profile) {
    const cr = evaluatePcbCraft(model, { profile });
    craft = { profile: cr.profile, score: cr.score, rawGrade: cr.rawGrade, effectiveGrade: cr.effectiveGrade };
  }
  return {
    copperLayers: audited.copperLayers,
    unroutedBreaks: audited.metrics.unroutedBreaks,
    unroutedNetCount: audited.metrics.unroutedNetCount,
    viaCount: audited.metrics.viaCount,
    stitchViaCount: audited.metrics.stitchViaCount,
    copperLineCount: audited.metrics.copperLineCount,
    totalTraceLengthMm: audited.metrics.totalTraceLengthMm,
    auditBlockers: findings.blocker.length,
    auditWarnings: findings.warning.length,
    drc,
    craft,
  };
}

function computeDelta(base, curr) {
  if (!base || !curr) return null;
  return {
    breaks: (curr.unroutedBreaks ?? 0) - (base.unroutedBreaks ?? 0),
    vias: (curr.viaCount ?? 0) - (base.viaCount ?? 0),
    lengthMm: round3((curr.totalTraceLengthMm ?? 0) - (base.totalTraceLengthMm ?? 0)),
    blockers: (curr.auditBlockers ?? 0) - (base.auditBlockers ?? 0),
  };
}

function fmtDelta(n, suffix = '') {
  if (n === null || n === undefined || n === 0) return `0${suffix}`;
  return `${n > 0 ? '+' : ''}${n}${suffix}`;
}

export function beginRound(rawPath, { note = '', mode = null, routeMode = null, profile = null, noCraft = false, store, cpStore, drcPath } = {}) {
  const { effMode, effProfile } = resolveModeAndProfile({ mode, profile, noCraft });
  const effRouteMode = normalizeRouteMode(routeMode, null);
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  const roundNo = ledger.rounds.length > 0 ? Math.max(...ledger.rounds.map((r) => r.round)) + 1 : 1;
  const cp = saveCheckpoint(proj.input, { label: `pcb-r${roundNo}-base`, store: cpStore });
  const baseline = measurePcb(proj.input, drcPath, effProfile);
  const round = {
    round: roundNo,
    startedAt: new Date().toISOString(),
    status: 'active',
    note,
    mode: effMode,
    routeMode: effRouteMode,
    profile: effProfile,
    baseCheckpointId: cp.id,
    baseline,
    adoptedTrialId: null,
    trials: [],
  };
  ledger.rounds.push(round);
  saveLedger(ledgerPath, ledger);
  return { ledgerPath, round };
}

function getTargetRound(ledger, roundNo) {
  if (ledger.rounds.length === 0) return null;
  if (roundNo !== undefined && roundNo !== null) {
    const found = ledger.rounds.find((r) => r.round === Number(roundNo));
    if (!found) throw new Error(`Round ${roundNo} not found.`);
    return found;
  }
  const active = [...ledger.rounds].reverse().find((r) => r.status === 'active');
  return active || ledger.rounds[ledger.rounds.length - 1];
}

export function recordTrial(
  rawPath,
  { label = 'trial', engine = 'manual', status = 'tentative', note = '', mode = null, routeMode = null, profile = null, noCraft = false, roundNo, store, cpStore, drcPath } = {},
) {
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`Invalid status "${status}" (expected one of: ${[...VALID_STATUSES].join(', ')})`);
  }
  const parsedRouteMode = normalizeRouteMode(routeMode, null);
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  let round = getTargetRound(ledger, roundNo);
  if (!round) {
    // Auto-start round 1 with current state as baseline only if user called record directly
    const init = resolveModeAndProfile({ mode, profile, noCraft });
    const baseCp = saveCheckpoint(proj.input, { label: 'pcb-r1-base', store: cpStore });
    round = {
      round: 1,
      startedAt: new Date().toISOString(),
      status: 'active',
      note: 'Auto-created round on first trial record',
      mode: init.effMode,
      routeMode: parsedRouteMode,
      profile: init.effProfile,
      baseCheckpointId: baseCp.id,
      baseline: measurePcb(proj.input, drcPath, init.effProfile),
      adoptedTrialId: null,
      trials: [],
    };
    ledger.rounds.push(round);
  }
  const seq = round.trials.length + 1;
  const trialId = `R${round.round}-T${seq}`;
  const cp = saveCheckpoint(proj.input, { label: `pcb-${trialId.toLowerCase()}-${label}`, store: cpStore });
  const roundFallbackMode = round.mode || (round.profile ? 'master' : 'standard');
  const { effProfile } = resolveModeAndProfile({
    mode,
    profile,
    noCraft,
    fallbackMode: roundFallbackMode,
    fallbackProfile: round.profile || null,
  });
  const metrics = measurePcb(proj.input, drcPath, effProfile);
  const prevMetrics = round.trials.length > 0 ? round.trials[round.trials.length - 1].metrics : round.baseline;
  const trial = {
    id: trialId,
    round: round.round,
    seq,
    label,
    engine,
    routeMode: parsedRouteMode || round.routeMode || null,
    status,
    note,
    createdAt: new Date().toISOString(),
    checkpointId: cp.id,
    metrics,
    deltaVsBase: computeDelta(round.baseline, metrics),
    deltaVsPrev: computeDelta(prevMetrics, metrics),
  };
  round.trials.push(trial);
  saveLedger(ledgerPath, ledger);
  return { ledgerPath, round: round.round, trial };
}

export function listTrials(rawPath, { roundNo, store } = {}) {
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  const rounds = roundNo !== undefined && roundNo !== null
    ? ledger.rounds.filter((r) => r.round === Number(roundNo))
    : ledger.rounds;
  return { ledgerPath, project: ledger.project, rounds };
}

export function adoptTrial(rawPath, trialId, { confirm = false, store, cpStore } = {}) {
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  let targetRound = null;
  let targetTrial = null;
  for (const r of ledger.rounds) {
    const found = r.trials.find((t) => t.id === trialId);
    if (found) {
      targetRound = r;
      targetTrial = found;
      break;
    }
  }
  if (!targetTrial) throw new Error(`Trial "${trialId}" not found.`);
  const restoreRes = restoreCheckpoint(proj.input, targetTrial.checkpointId, { confirm, store: cpStore });
  if (!confirm) {
    return { dryRun: true, adopted: false, trialId, checkpointId: targetTrial.checkpointId, restore: restoreRes };
  }
  for (const t of targetRound.trials) {
    if (t.id === trialId) t.status = 'adopted';
    else if (t.status === 'adopted' || t.status === 'tentative') t.status = 'superseded';
  }
  targetRound.adoptedTrialId = trialId;
  targetRound.status = 'completed';
  targetRound.completedAt = new Date().toISOString();
  saveLedger(ledgerPath, ledger);
  return { dryRun: false, adopted: true, trialId, round: targetRound.round, checkpointId: targetTrial.checkpointId, restore: restoreRes };
}

export function discardTrial(rawPath, trialId, { reason = '', store } = {}) {
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  for (const r of ledger.rounds) {
    const found = r.trials.find((t) => t.id === trialId);
    if (found) {
      found.status = 'discarded';
      if (reason) found.note = found.note ? `${found.note} | discarded: ${reason}` : `discarded: ${reason}`;
      saveLedger(ledgerPath, ledger);
      return { ledgerPath, trial: found };
    }
  }
  throw new Error(`Trial "${trialId}" not found.`);
}

export function rollbackRound(rawPath, { roundNo, confirm = false, store, cpStore } = {}) {
  const proj = resolveProject(rawPath);
  const ledgerPath = defaultLedgerPath(proj, store);
  const ledger = loadLedger(ledgerPath, proj);
  const round = getTargetRound(ledger, roundNo);
  if (!round) throw new Error('No optimization rounds recorded.');
  const restoreRes = restoreCheckpoint(proj.input, round.baseCheckpointId, { confirm, store: cpStore });
  if (!confirm) {
    return { dryRun: true, rolledBack: false, round: round.round, baseCheckpointId: round.baseCheckpointId, restore: restoreRes };
  }
  round.status = 'rolled_back';
  round.rolledBackAt = new Date().toISOString();
  round.adoptedTrialId = null;
  for (const t of round.trials) {
    if (t.status === 'tentative' || t.status === 'adopted') t.status = 'discarded';
  }
  saveLedger(ledgerPath, ledger);
  return { dryRun: false, rolledBack: true, round: round.round, baseCheckpointId: round.baseCheckpointId, restore: restoreRes };
}

export function formatTrialsMarkdown(data) {
  const lines = [`# PCB 试布与优化记录 · ${data.project || 'Unnamed'}`, ''];
  if (!data.rounds || data.rounds.length === 0) {
    lines.push('_尚无 PCB 试布记录。使用 `pcb-trials.mjs begin-round <project>` 开启第一轮。_', '');
    return lines.join('\n');
  }
  for (const r of data.rounds) {
    const b = r.baseline || {};
    const rMode = r.mode || (r.profile ? 'master' : 'standard');
    const modeTag = rMode === 'master' && r.profile ? `master/${r.profile}` : rMode;
    const routeTag = r.routeMode ? ` · ${r.routeMode}` : '';
    const baseCraft = b.craft ? ` | 工艺分=${b.craft.score} (${b.craft.rawGrade})` : '';
    lines.push(`## Round ${r.round} (${r.status} · ${modeTag}${routeTag})${r.adoptedTrialId ? ` — 已采用 \`${r.adoptedTrialId}\`` : ''}`);
    if (r.note) lines.push(`> ${r.note}`);
    lines.push(
      `- **基线快照**: \`${r.baseCheckpointId}\` | 断点=${b.unroutedBreaks ?? '—'} | 过孔=${b.viaCount ?? '—'} | 线长=${b.totalTraceLengthMm ?? '—'} mm${baseCraft} | Audit Blockers=${b.auditBlockers ?? '—'}`,
    );
    lines.push('');
    lines.push('| 试布 ID | 标签 | 引擎 | 状态 | 断点 (Δ) | 过孔 (Δ) | 线长 mm (Δ) | 工艺分 | DRC / Blocker | 备注 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    if (r.trials.length === 0) {
      lines.push('| _暂无试布_ | | | | | | | | | |');
    } else {
      for (const t of r.trials) {
        const m = t.metrics || {};
        const d = t.deltaVsBase || {};
        const drcText = m.drc ? (m.drc.passed ? 'DRC PASS' : `DRC ${m.drc.total} err`) : `B:${m.auditBlockers ?? '—'} W:${m.auditWarnings ?? '—'}`;
        const craftText = m.craft ? `${m.craft.score} (${m.craft.rawGrade})` : '—';
        const mark = t.status === 'adopted' ? '**adopted**' : t.status;
        const engineCell = t.routeMode ? `\`${t.engine}\` (${t.routeMode})` : `\`${t.engine}\``;
        lines.push(
          `| \`${t.id}\` | ${t.label} | ${engineCell} | ${mark} | ${m.unroutedBreaks ?? '—'} (${fmtDelta(d.breaks)}) | ${m.viaCount ?? '—'} (${fmtDelta(d.vias)}) | ${round2(m.totalTraceLengthMm)} (${fmtDelta(round2(d.lengthMm))}) | ${craftText} | ${drcText} | ${t.note || ''} |`,
        );
      }
    }
    const hints = [];
    if (rMode !== 'master' && !(r.trials || []).some((t) => t.metrics?.craft)) {
      hints.push(
        '> 提示：本轮为标准模式，未开启 6 维工艺评分；可加 `--mode master --profile balanced|hand-solder|smt-compact|exam` 启用 PCB 大师模式评分。',
      );
    }
    if (!r.routeMode && !(r.trials || []).some((t) => t.routeMode)) {
      hints.push(
        '> 提示：本轮未标记布线画法（`--route-mode router|hybrid|manual`）；可选 `router`（布线器：快/省 token/下限高）、`hybrid`（推荐：关键网手绘锁定 + 其余布线器）或 `manual`（AI 手绘：上限高/慢且耗 token）。',
      );
    }
    if (hints.length > 0) {
      lines.push('', ...hints);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const bools = new Set(['json', 'confirm', 'help', 'no-craft']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (bools.has(k)) flags[k] = true;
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

function printUsage() {
  console.log(`Usage:
  node scripts/pcb-trials.mjs begin-round <project> [--note "..."] [--mode standard|master] [--route-mode router|hybrid|manual] [--profile balanced|hand-solder|smt-compact|exam] [--no-craft] [--drc drc.json] [--json]
  node scripts/pcb-trials.mjs record <project> --label <tag> [--engine easyeda-solve|pcb-route|freerouting|official|manual] [--status tentative|candidate] [--mode standard|master] [--route-mode router|hybrid|manual] [--profile <name>] [--no-craft] [--drc drc.json] [--note "..."] [--round N] [--json]
  node scripts/pcb-trials.mjs list <project> [--round N] [--json]
  node scripts/pcb-trials.mjs adopt <project> <trialId> [--confirm] [--json]
  node scripts/pcb-trials.mjs discard <project> <trialId> [--reason "..."] [--json]
  node scripts/pcb-trials.mjs rollback-round <project> [--round N] [--confirm] [--json]
  node scripts/pcb-trials.mjs export-md <project> --out <file.md> [--round N]`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const { positional, flags } = parseArgs(process.argv.slice(2));
    const cmd = positional[0];
    if (!cmd || flags.help) {
      printUsage();
      process.exit(0);
    }
    const common = {
      store: flags.store,
      cpStore: flags['cp-store'],
      roundNo: flags.round !== undefined ? Number(flags.round) : undefined,
      drcPath: flags.drc,
      mode: flags.mode || null,
      routeMode: flags['route-mode'] || null,
      profile: flags.profile || null,
      noCraft: Boolean(flags['no-craft']),
    };
    let res;
    if (cmd === 'begin-round') {
      res = beginRound(positional[1], { ...common, note: flags.note || '' });
    } else if (cmd === 'record') {
      res = recordTrial(positional[1], {
        ...common,
        label: flags.label || 'trial',
        engine: flags.engine || 'manual',
        status: flags.status || 'tentative',
        note: flags.note || '',
      });
    } else if (cmd === 'list') {
      res = listTrials(positional[1], common);
      if (!flags.json) {
        process.stdout.write(formatTrialsMarkdown(res));
        process.exit(0);
      }
    } else if (cmd === 'adopt') {
      res = adoptTrial(positional[1], positional[2], { ...common, confirm: Boolean(flags.confirm) });
    } else if (cmd === 'discard') {
      res = discardTrial(positional[1], positional[2], { ...common, reason: flags.reason || '' });
    } else if (cmd === 'rollback-round') {
      res = rollbackRound(positional[1], { ...common, confirm: Boolean(flags.confirm) });
    } else if (cmd === 'export-md') {
      res = listTrials(positional[1], common);
      const md = formatTrialsMarkdown(res);
      const out = path.resolve(flags.out || 'pcb-trials.md');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, md, 'utf8');
      console.log(`Exported PCB trials Markdown -> ${out}`);
      process.exit(0);
    } else {
      throw new Error(`Unknown command: ${cmd}`);
    }
    console.log(JSON.stringify(res, null, 2));
  } catch (err) {
    console.error(`[pcb-trials] ${err.message}`);
    process.exit(1);
  }
}
