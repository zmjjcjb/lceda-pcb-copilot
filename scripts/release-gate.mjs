#!/usr/bin/env node
/**
 * Two-tier `draft/` vs `verified/` fabrication release gate.
 *
 * Refuses to stage into `verified/` if any mandatory gate fails:
 *   - deterministic eprj3-audit blockers > 0 (or audit JSON omitted)
 *   - power-tree errors > 0 (over-current / impossible regulator topology)
 *   - open deferred items marked `blocksRelease: true`
 *   - epro2-verify archive failure
 *   - missing or empty (0-byte) release artifact
 *
 * Writes `release-manifest.json` with SHA-256 checksums of every staged file.
 * Optionally POSTs a concise summary to `--webhook-url` (e.g., Feishu/Slack/custom)
 * ONLY when explicitly requested.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeKpis, evaluatePowerTree } from './design-ledger.mjs';

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function evaluateReleaseGate({
  tier = 'draft',
  ir = null,
  audit = null,
  epro2Verify = null,
  drc = null,
  craft = null,
  minCraftScore = 80,
  strictCraft = false,
  artifacts = [],
} = {}) {
  if (!['draft', 'verified'].includes(tier)) {
    throw new Error(`Invalid tier "${tier}" (expected "draft" or "verified")`);
  }
  const failures = [];
  const warnings = [];

  if (tier === 'verified' && !audit) {
    failures.push('Missing deterministic eprj3-audit.json report (required for verified release).');
  }
  if (audit && (audit.counts?.blocker ?? 0) > 0) {
    failures.push(`eprj3-audit reports ${audit.counts.blocker} unresolved Blocker(s).`);
  }
  if (audit && (audit.counts?.warning ?? 0) > 0) {
    warnings.push(`eprj3-audit reports ${audit.counts.warning} Warning(s) — confirm manual review.`);
  }

  let openDeferred = [];
  if (ir) {
    const pt = evaluatePowerTree(ir);
    const kpi = computeKpis(ir);
    if (pt.errors.length > 0) {
      failures.push(`Power tree has ${pt.errors.length} error(s): ${pt.errors[0]}`);
    }
    const blocking = (ir.deferred || []).filter((d) => (d.status || 'open') === 'open' && d.blocksRelease === true);
    if (blocking.length > 0) {
      failures.push(`${blocking.length} blocking deferred item(s) still open: ${blocking.map((d) => d.id).join(', ')}`);
    }
    openDeferred = [
      ...(ir.deferred || []).filter((d) => (d.status || 'open') === 'open'),
      ...pt.autoDeferred,
    ];
    if (openDeferred.length > 0) {
      warnings.push(`${openDeferred.length} open deferred item(s) remain recorded in manifest.`);
    }
    if (kpi.outOfStockCount > 0) {
      warnings.push(`${kpi.outOfStockCount} BOM item(s) report insufficient stock.`);
    }
  }

  if (epro2Verify && !epro2Verify.ok) {
    failures.push(`epro2-verify failed: ${(epro2Verify.blockers || []).join('; ')}`);
  }
  if (drc) {
    const rows = Array.isArray(drc.violations) ? drc.violations : Array.isArray(drc.errors) ? drc.errors : [];
    const errCount = rows.length || Number(drc.errorCount ?? drc.count ?? 0);
    if (drc.passed === false || errCount > 0) {
      failures.push(`Native PCB DRC failed with ${errCount} violation(s).`);
    }
  }
  if (craft) {
    if (craft.blocked === true) {
      const nBlock = craft.blockingCount ?? (Array.isArray(craft.blocking) ? craft.blocking.length : 1);
      failures.push(`PCB Master craft-score reports ${nBlock} hard blocker(s).`);
    }
    if (typeof craft.score === 'number' && craft.score < minCraftScore) {
      const msg = strictCraft
        ? `PCB Master craft score (${craft.score}/100, ${craft.effectiveGrade}, profile=${craft.profile}) is below required ${minCraftScore} (--strict-craft).`
        : `PCB Master craft score (${craft.score}/100, ${craft.effectiveGrade}, profile=${craft.profile}) is below recommended ${minCraftScore}; run pcb-master polish or pass --strict-craft to enforce.`;
      if (strictCraft) failures.push(msg);
      else warnings.push(msg);
    }
  } else if (strictCraft) {
    failures.push('PCB Master craft-score JSON is required when --strict-craft is enabled.');
  } else if (ir?.meta?.pcbMode === 'master') {
    warnings.push(
      'PCB mode is "master" in design-ir.json, but craft-score JSON is not attached — run scripts/pcb-craft-score.mjs and pass --craft <craft-score.json> before ordering (or pass --strict-craft to enforce).',
    );
  } else {
    warnings.push(
      'PCB Master craft-score not attached (standard mode) — optional: run scripts/pcb-craft-score.mjs --profile balanced|hand-solder|smt-compact|exam (or invoke pcb-master) to inspect routing aesthetics, hand-solderability, screw-head keepouts, and silkscreen before ordering.',
    );
  }

  const checkedArtifacts = [];
  for (const a of artifacts) {
    const abs = path.resolve(a);
    if (!fs.existsSync(abs)) {
      failures.push(`Artifact not found: ${abs}`);
      continue;
    }
    const st = fs.statSync(abs);
    if (st.isFile() && st.size === 0) {
      failures.push(`Artifact is empty (0 bytes): ${path.basename(abs)}`);
      continue;
    }
    checkedArtifacts.push({ src: abs, name: path.basename(abs), size: st.size, sha256: st.isFile() ? sha256(abs) : null });
  }

  const allowed = tier === 'draft' ? checkedArtifacts.length === artifacts.length : failures.length === 0;
  return { allowed, tier, passed: failures.length === 0, failures, warnings, openDeferred, artifacts: checkedArtifacts };
}

export function stageRelease({
  tier = 'draft',
  outDir,
  ir = null,
  audit = null,
  epro2Verify = null,
  drc = null,
  craft = null,
  minCraftScore = 80,
  strictCraft = false,
  artifacts = [],
}) {
  const gate = evaluateReleaseGate({ tier, ir, audit, epro2Verify, drc, craft, minCraftScore, strictCraft, artifacts });
  const absOut = path.resolve(outDir);
  const tierDir = path.join(absOut, tier);
  fs.mkdirSync(absOut, { recursive: true });

  if (!gate.allowed) {
    const failReport = path.join(absOut, `${tier}-gate-blocked.json`);
    fs.writeFileSync(failReport, `${JSON.stringify({ generatedAt: new Date().toISOString(), ...gate }, null, 2)}\n`, 'utf8');
    return { staged: false, gate, reportPath: failReport };
  }

  if (fs.existsSync(tierDir)) fs.rmSync(tierDir, { recursive: true, force: true });
  fs.mkdirSync(tierDir, { recursive: true });

  for (const art of gate.artifacts) {
    fs.copyFileSync(art.src, path.join(tierDir, art.name));
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    project: ir?.meta?.name || path.basename(absOut),
    version: ir?.meta?.version || 'V1.0',
    tier,
    watermarked: tier === 'draft' || !gate.passed,
    gatePassed: gate.passed,
    failures: gate.failures,
    warnings: gate.warnings,
    openDeferred: gate.openDeferred.map((d) => ({ id: d.id, category: d.category, summary: d.summary })),
    pcbMode: ir?.meta?.pcbMode || (craft ? 'master' : 'standard'),
    pcbRouteMode: ir?.meta?.pcbRouteMode || null,
    craftSummary: craft
      ? {
          profile: craft.profile,
          score: craft.score,
          rawGrade: craft.rawGrade,
          effectiveGrade: craft.effectiveGrade,
          blocked: Boolean(craft.blocked),
        }
      : null,
    pcbMetrics: (audit?.pcbs || []).map((p) => ({ file: p.file, copperLayers: p.copperLayers, ...(p.metrics || {}) })),
    files: gate.artifacts.map((a) => ({ name: a.name, size: a.size, sha256: a.sha256 })),
  };
  const manifestPath = path.join(tierDir, 'release-manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { staged: true, tierDir, manifestPath, manifest, gate };
}

async function sendWebhook(url, manifest, staged) {
  const title = staged
    ? `[lceda-pcb-copilot] ${manifest.project} ${manifest.version} staged to ${manifest.tier}/`
    : `[lceda-pcb-copilot] Release gate BLOCKED`;
  const text = `${title} | gatePassed=${manifest.gatePassed} | warnings=${manifest.warnings.length} | openDeferred=${manifest.openDeferred.length}`;
  // Compatible with Feishu custom bot (`msg_type: text`) and generic JSON consumers (`text`)
  const payload = { msg_type: 'text', content: { text }, text };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { ok: res.ok, status: res.status };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'help', 'strict-craft'].includes(k)) flags[k] = true;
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
    const { flags } = parseArgs(process.argv.slice(2));
    if (!flags.out || flags.help) {
      console.log(`Usage:
  node scripts/release-gate.mjs --tier draft|verified --out <releaseDir> [options]

Options:
  --ir <design-ir.json>         Design IR for power-tree & deferred-item gates
  --audit <eprj3-audit.json>    Deterministic audit JSON (required for --tier verified)
  --epro2-verify <verify.json>  Archive verification JSON
  --drc <pcb-drc.json>          Optional native PCB DRC JSON (blocks verified if failed)
  --craft <craft-score.json>    Optional PCB Master 6-dim craft-score JSON (blocks on hard blockers)
  --min-craft-score <N>         Recommended minimum craft score (default: 80)
  --strict-craft                Fail gate if craft score < --min-craft-score (or --craft omitted)
  --artifacts <f1,f2,...>       Comma-separated deliverable files to verify & copy
  --webhook-url <url>           Optional Feishu/generic webhook notification
  --json                        Output JSON`);
      process.exit(0);
    }
    const ir = flags.ir && fs.existsSync(flags.ir) ? JSON.parse(fs.readFileSync(flags.ir, 'utf8').replace(/^\uFEFF/, '')) : null;
    const audit = flags.audit && fs.existsSync(flags.audit) ? JSON.parse(fs.readFileSync(flags.audit, 'utf8').replace(/^\uFEFF/, '')) : null;
    const epro2Verify = flags['epro2-verify'] && fs.existsSync(flags['epro2-verify']) ? JSON.parse(fs.readFileSync(flags['epro2-verify'], 'utf8').replace(/^\uFEFF/, '')) : null;
    const drc = flags.drc && fs.existsSync(flags.drc) ? JSON.parse(fs.readFileSync(flags.drc, 'utf8').replace(/^\uFEFF/, '')) : null;
    if (flags.craft && !fs.existsSync(flags.craft)) {
      throw new Error(`Craft score file not found: ${path.resolve(flags.craft)}`);
    }
    const craft = flags.craft ? JSON.parse(fs.readFileSync(flags.craft, 'utf8').replace(/^\uFEFF/, '')) : null;
    const minCraftScore = flags['min-craft-score'] !== undefined ? Number(flags['min-craft-score']) : 80;
    if (!Number.isFinite(minCraftScore) || minCraftScore < 0 || minCraftScore > 100) {
      throw new Error(`Invalid --min-craft-score "${flags['min-craft-score']}" (expected 0..100)`);
    }
    const strictCraft = Boolean(flags['strict-craft']);
    const artifacts = flags.artifacts ? flags.artifacts.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const res = stageRelease({ tier: flags.tier || 'draft', outDir: flags.out, ir, audit, epro2Verify, drc, craft, minCraftScore, strictCraft, artifacts });

    if (flags['webhook-url']) {
      res.webhook = await sendWebhook(flags['webhook-url'], res.manifest || { project: '', version: '', tier: flags.tier, gatePassed: false, warnings: res.gate.warnings, openDeferred: res.gate.openDeferred }, res.staged);
    }

    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.staged) {
      console.log(`Staged ${res.manifest.files.length} artifact(s) -> ${res.tierDir} (watermarked=${res.manifest.watermarked})`);
      for (const w of res.gate.warnings) console.log(`  [WARN] ${w}`);
    } else {
      console.error(`BLOCKED (${res.gate.tier}):`);
      for (const f of res.gate.failures) console.error(`  - ${f}`);
      for (const w of res.gate.warnings) console.error(`  [WARN] ${w}`);
      console.error(`See ${res.reportPath}`);
    }
    if (!res.staged) process.exit(1);
  } catch (err) {
    console.error(`[release-gate] ${err.message}`);
    process.exit(1);
  }
}
