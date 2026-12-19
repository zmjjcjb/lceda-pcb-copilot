#!/usr/bin/env node
/**
 * Deterministic "engine fills numbers, AI writes prose" report generator.
 *
 * Emits 4 engineering deliverables into --out-dir from structured artifacts
 * (design-ir.json, eprj3-audit.json, sim/*.log, epro2-verify.json):
 *   01-selection-rationale.md  (选型依据)
 *   02-calculations.md         (计算过程)
 *   03-reliability-risk.md     (可靠性与风险分析)
 *   04-design-report.md        (设计报告)
 *
 * Re-running preserves any human/AI prose inside:
 *   <!-- AI_NARRATIVE:start:<slot> --> ... <!-- AI_NARRATIVE:end:<slot> -->
 * while refreshing every deterministic number, table, and banner.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeKpis, evaluatePowerTree } from './design-ledger.mjs';
import { formatTrialsMarkdown } from './pcb-trials.mjs';

const PROVENANCE_LABEL = {
  user: '你指定',
  derived: '推导',
  datasheet: '手册',
  agent_proposed: 'Agent 提议',
  assumed: '假设',
};

function escCell(v) {
  return String(v ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function readExistingNarratives(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const text = fs.readFileSync(filePath, 'utf8');
  const re = /<!--\s*AI_NARRATIVE:start:([a-zA-Z0-9._-]+)\s*-->([\s\S]*?)<!--\s*AI_NARRATIVE:end:\1\s*-->/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

function narrativeSlot(existingMap, slot, placeholder) {
  const body = existingMap.has(slot) ? existingMap.get(slot) : placeholder;
  return `<!-- AI_NARRATIVE:start:${slot} -->\n${body}\n<!-- AI_NARRATIVE:end:${slot} -->`;
}

export function scanSimLogs(simDir) {
  if (!simDir || !fs.existsSync(simDir)) return [];
  const results = [];
  const entries = fs.readdirSync(simDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (!ent.isFile() || !/\.(log|txt|out)$/i.test(ent.name)) continue;
    const text = fs.readFileSync(path.join(simDir, ent.name), 'utf8');
    const errors = [];
    for (const pat of [/fatal error/i, /singular matrix/i, /no convergence/i, /\bnan\b/i, /timestep too small/i]) {
      const m = text.match(pat);
      if (m) errors.push(m[0]);
    }
    const measures = [];
    for (const line of text.split(/\r?\n/)) {
      // LTspice/ngspice .meas format: `vout: avg(v(out))=3.301 FROM ...` or `vout = 3.301`
      const m = line.match(/^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*[:=]\s*([^=]+=\s*[^\s,;]+|[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?[a-zA-Z%]*)/);
      if (m && !['date', 'circuit', 'warning', 'error', 'total', 'height', 'width'].includes(m[1].toLowerCase())) {
        const val = m[2].includes('=') ? m[2].split('=').pop().trim() : m[2].trim();
        measures.push({ name: m[1], value: val });
      }
    }
    results.push({
      file: ent.name,
      status: errors.length > 0 ? 'FAIL' : 'OK',
      errors,
      measures: measures.slice(0, 20),
    });
  }
  return results;
}

function buildMermaidDiagram(ir) {
  const lines = ['```mermaid', 'flowchart LR'];
  for (const m of ir.modules || []) {
    const label = `${m.name || m.id}${m.pageNumber ? ` (P${m.pageNumber})` : ''}`.replace(/"/g, "'");
    if (m.kind === 'offboard') lines.push(`  ${m.id}(["${label}"])`);
    else lines.push(`  ${m.id}["${label}"]`);
  }
  for (const c of ir.connections || []) {
    const src = String(c.from || '').split('.')[0];
    const dst = String(c.to || '').split('.')[0];
    if (!src || !dst) continue;
    const lbl = `${c.signal || ''}${c.voltageV ? ` ${c.voltageV}V` : ''}`.trim().replace(/"/g, "'");
    const arrow = c.direction === 'bidi' ? '<-->' : '-->';
    lines.push(lbl ? `  ${src} ${arrow}|"${lbl}"| ${dst}` : `  ${src} ${arrow} ${dst}`);
  }
  lines.push('```');
  return lines.join('\n');
}

export function generateReports(ir, { outDir, audit = null, simLogs = [], epro2Verify = null, trials = null, craft = null, boardQty = 1 } = {}) {
  const pt = evaluatePowerTree(ir);
  const kpi = computeKpis(ir, { boardQty });
  const now = new Date().toISOString();
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const blockers = (audit?.counts?.blocker ?? 0) + pt.errors.length + kpi.openBlockingDeferredCount + (epro2Verify && !epro2Verify.ok ? 1 : 0);
  const isVerified = blockers === 0 && Boolean(audit) && (ir.workflow?.stages?.release?.status === 'done' || kpi.openBlockingDeferredCount === 0);
  const statusBanner =
    audit && blockers === 0
      ? '> [!NOTE]\n> **AUDIT GATE PASSED (Deterministic)**: 0 blockers, 0 power-tree errors, 0 blocking deferred items. Confirm native SCH/PCB DRC and visual PNG renders before ordering.'
      : `> [!WARNING]\n> **DRAFT — NOT PASSED AUDIT GATE**: ${!audit ? 'Deterministic audit not attached; ' : ''}${audit?.counts?.blocker ?? 0} audit blocker(s), ${pt.errors.length} power-tree error(s), ${kpi.openBlockingDeferredCount} blocking deferred item(s).`;

  const allOpenDeferred = [
    ...(ir.deferred || []).filter((d) => (d.status || 'open') === 'open'),
    ...pt.autoDeferred.map((d) => ({ ...d, status: 'open' })),
  ];
  const closedDeferred = (ir.deferred || []).filter((d) => d.status === 'closed');

  const files = {};

  // 1. 01-selection-rationale.md
  {
    const fp = path.join(absOut, '01-selection-rationale.md');
    const prev = readExistingNarratives(fp);
    const bomRows = (ir.bom || []).map((b) => {
      const ds = b.datasheet ? `${b.datasheet.docId || ''} p.${b.datasheet.page || '?'}`.trim() : '—';
      const alts = Array.isArray(b.alternates) && b.alternates.length > 0 ? b.alternates.join(', ') : '—';
      const bomFlag = b.addIntoBom === false ? 'DNP/No' : 'Yes';
      return `| ${escCell(b.refdes)} | ${escCell(b.module)} | ${escCell(b.mpn)} | ${escCell(b.lcsc || '—')} | ${escCell(b.package)} | ${b.qty ?? 1} | ${escCell(b.lcscTier || '—')} | ${b.stock ?? '—'} | ${b.unitPrice ?? '—'} | ${escCell(b.lifecycle || 'active')} | ${bomFlag} | ${escCell(alts)} | ${escCell(ds)} |`;
    });

    const content = [
      `# 选型依据 · ${ir.meta?.name || 'Unnamed'} (${ir.meta?.version || 'V1.0'})`,
      '',
      `_Generated deterministically at ${now}. All numeric metrics are injected from \`design-ir.json\`._`,
      '',
      statusBanner,
      '',
      '## 整机供应链概览（KPI）',
      '',
      '| 指标 | 数值 | 指标 | 数值 |',
      '|---|---:|---|---:|',
      `| 每板 BOM 估算 | ${kpi.bomCostPerBoard} | 批量合计 (${kpi.boardQty} 板) | ${kpi.bomCostTotal} |`,
      `| 有效贴装/BOM 项 | ${kpi.bomLineCount} | 排除/DNP 项 | ${kpi.dnpOrExcludedCount} |`,
      `| 报价缺失 | ${kpi.missingPriceCount} | 嘉立创未收录 (无 C 号) | ${kpi.notInLcscCount} |`,
      `| 扩展库唯一料号 (换料费) | ${kpi.extendedUniqueCount} | 单一渠道 | ${kpi.singleChannelCount} |`,
      `| 单一货源 (关键模块) | ${kpi.singleSourceCriticalCount} | 停产 / NRND | ${kpi.eolCount} / ${kpi.nrndCount} |`,
      `| 库存不足 | ${kpi.outOfStockCount} | 未核对参数 | ${kpi.unverifiedParams} / ${kpi.totalParams} |`,
      '',
      '## 候选与选定 BOM 明细',
      '',
      '| 位号 | 模块 | MPN / 型号 | 立创 C 号 | 封装 | 数量 | 库档 | 库存 | 单价 | 生命周期 | 入 BOM | 替代料 | 手册出处 |',
      '|---|---|---|---|---|---:|---|---:|---:|---|---|---|---|',
      ...(bomRows.length > 0 ? bomRows : ['| _无 BOM 记录_ | | | | | | | | | | | | |']),
      '',
      '## 选型说明与权衡（文字区）',
      '',
      narrativeSlot(prev, 'selection-rationale', '_由工程师或 AI 补充关键 IC 选型对比理由、国产替代考量与库档优化建议（重新生成报告不会覆盖此段）。_'),
      '',
    ].join('\n');
    fs.writeFileSync(fp, content, 'utf8');
    files['01-selection-rationale.md'] = fp;
  }

  // 2. 02-calculations.md
  {
    const fp = path.join(absOut, '02-calculations.md');
    const prev = readExistingNarratives(fp);
    const railRows = pt.rails.map((r) => {
      const conv = r.converterType ? `${r.converterType}${r.efficiency ? ` (η=${Math.round(r.efficiency * 100)}%)` : ''}` : '—';
      const hr = r.headroomPct !== null ? `${r.headroomPct}%` : '—';
      return `| ${escCell(r.id)} | ${escCell(r.parentRailId || 'ROOT')} | ${r.voltageV ?? '?'} | ${escCell(conv)} | ${r.directMaxA} | ${r.reflectedMaxA} | ${r.totalMaxA} | ${r.iMaxRatingA ?? '—'} | ${r.lossMaxW} | ${hr} |`;
    });
    const calcBlocks = (ir.calculations || []).map((c) => {
      const inList = (c.inputs || [])
        .map((inp) => `\`${inp.name}=${inp.value}${inp.unit ? ` ${inp.unit}` : ''}\` (${PROVENANCE_LABEL[inp.provenance] || inp.provenance || '?'})`)
        .join(', ');
      return `### ${c.id || ''}: ${c.name}\n- **公式**: \`${c.formula}\`\n- **输入**: ${inList || '—'}\n- **结果**: **${c.result}**（目标: ${c.spec || '—'}，判定: **${c.pass === false ? 'FAIL' : 'PASS'}**）\n`;
    });
    const simRows = simLogs.map((s) => {
      const meas = s.measures.map((m) => `${m.name}=${m.value}`).join('; ') || '—';
      return `| ${escCell(s.file)} | **${s.status}** | ${escCell(s.errors.join(', ') || '—')} | ${escCell(meas)} |`;
    });
    const reqRows = (ir.requirements?.items || []).map(
      (r) => `| ${escCell(r.id)} | ${escCell(r.category)} | ${escCell(r.text)} | ${escCell(PROVENANCE_LABEL[r.provenance] || r.provenance)} | ${escCell(r.verification)} |`,
    );

    const content = [
      `# 计算过程与仿真核对 · ${ir.meta?.name || 'Unnamed'} (${ir.meta?.version || 'V1.0'})`,
      '',
      `_Generated deterministically at ${now}._`,
      '',
      '## 供电树自底向上折算',
      '',
      `- **总输入功率**：典型 **${pt.totalInputTypW} W** / 峰值 **${pt.totalInputMaxW} W**`,
      `- **电源转换总损耗（峰值）**：**${pt.totalLossMaxW} W**（工作环境温度：${(ir.meta?.ambientTempC || [0, 50]).join('~')} °C）`,
      '',
      '| 电源轨 | 上级轨 | 电压 (V) | 变换器 | 直接负载 (A) | 下级折算 (A) | 合计峰值 (A) | 额定 (A) | 损耗 (W) | 余量 |',
      '|---|---|---:|---|---:|---:|---:|---:|---:|---:|',
      ...(railRows.length > 0 ? railRows : ['| _无电源轨记录_ | | | | | | | | | |']),
      '',
      ...(pt.errors.length > 0 ? ['### 供电树阻断错误', ...pt.errors.map((e) => `- **[ERROR]** ${e}`), ''] : []),
      ...(pt.warnings.length > 0 ? ['### 供电树警告 / 未折算项', ...pt.warnings.map((w) => `- **[WARN]** ${w}`), ''] : []),
      '## 关键电路计算',
      '',
      ...(calcBlocks.length > 0 ? calcBlocks : ['_尚未录入显式计算项。_', '']),
      '## SPICE 仿真日志提取',
      '',
      '| 日志文件 | 状态 | 报错关键字 | 提取的 `.meas` 指标 |',
      '|---|---|---|---|',
      ...(simRows.length > 0 ? simRows : ['| _未提供 `sim/` 日志_ | | | |']),
      '',
      '## 需求追溯矩阵',
      '',
      '| 编号 | 类别 | 需求描述 | 来源 | 验证方式 |',
      '|---|---|---|---|---|',
      ...(reqRows.length > 0 ? reqRows : ['| _无需求条目_ | | | | |']),
      '',
      '## 建模假设与公差说明（文字区）',
      '',
      narrativeSlot(prev, 'calc-assumptions', '_在此注明 SPICE 理想模型/宏模型假设、最坏情况公差角点与热评估限制。_'),
      '',
    ].join('\n');
    fs.writeFileSync(fp, content, 'utf8');
    files['02-calculations.md'] = fp;
  }

  // 3. 03-reliability-risk.md
  {
    const fp = path.join(absOut, '03-reliability-risk.md');
    const prev = readExistingNarratives(fp);
    const openRows = allOpenDeferred.map(
      (d) => `| ${escCell(d.id)} | ${escCell(d.category)} | ${d.blocksRelease ? '**是 (阻断)**' : '否'} | ${escCell(d.summary)} |`,
    );
    const closedRows = closedDeferred.map(
      (d) => `| ${escCell(d.id)} | ${escCell(d.category)} | ${escCell(d.summary)} | ${escCell(d.closeEvidence)} |`,
    );
    const auditLines = audit
      ? [
          `- **Blocker**: ${audit.counts.blocker}`,
          `- **Warning**: ${audit.counts.warning}`,
          `- **Info**: ${audit.counts.info}`,
          `- **Pass**: ${audit.counts.pass}`,
          ...(audit.findings.blocker.slice(0, 15).map((f) => `  - \`[${f.rule}]\` ${f.message}`)),
          ...(audit.findings.warning.slice(0, 15).map((f) => `  - \`[${f.rule}]\` ${f.message}`)),
        ]
      : ['_尚未运行 `scripts/eprj3-audit.mjs` 并传入 `--audit`。_'];

    const content = [
      `# 可靠性与风险分析 · ${ir.meta?.name || 'Unnamed'} (${ir.meta?.version || 'V1.0'})`,
      '',
      `_Generated deterministically at ${now}._`,
      '',
      '## 未关闭延后项（Open Deferred Ledger）',
      '',
      '> 所有未关闭项均强制保留于交付报告中，直至补做核算或写明关闭依据。',
      '',
      '| 编号 | 类别 | 阻断发布 | 说明 |',
      '|---|---|---|---|',
      ...(openRows.length > 0 ? openRows : ['| _无未关闭延后项_ | | | |']),
      '',
      '## 已关闭延后项',
      '',
      '| 编号 | 类别 | 说明 | 关闭依据 |',
      '|---|---|---|---|',
      ...(closedRows.length > 0 ? closedRows : ['| _无_ | | | |']),
      '',
      '## 确定性 `.eprj3` 静态审计摘要',
      '',
      ...auditLines,
      '',
      '## 降额、FMEA、保护与 EMC 审查（文字区）',
      '',
      narrativeSlot(prev, 'fmea-and-emc', '_在此补充全器件降额（电容 ≥ 2× 耐压、电阻 ≥ 2× 功率、电感 ≥ 1.5× 饱和电流）、单点故障 FMEA、ESD/过流/反接保护与 DFM/EMC 评估。_'),
      '',
    ].join('\n');
    fs.writeFileSync(fp, content, 'utf8');
    files['03-reliability-risk.md'] = fp;
  }

  // 4. 04-design-report.md
  {
    const fp = path.join(absOut, '04-design-report.md');
    const prev = readExistingNarratives(fp);
    const stageRows = Object.entries(ir.workflow?.stages || {}).map(
      ([k, v]) => `| \`${k}\` | **${v?.status || 'pending'}** | ${escCell(v?.note || '')} |`,
    );
    const modRows = (ir.modules || []).map(
      (m) => `| \`${m.id}\` | ${escCell(m.name)} | ${escCell(m.kind || 'boardIntegrated')} | ${m.pageNumber ? `P${m.pageNumber}` : '—'} | ${escCell(m.status || '—')} | ${escCell(m.drawModeOverride || ir.meta?.drawMode || 'hybrid')} | ${escCell(m.summary)} |`,
    );
    const pcbRows = (audit?.pcbs || []).map((p) => {
      const m = p.metrics || {};
      const sz = m.boardSizeMm ? `${m.boardSizeMm.width}×${m.boardSizeMm.height}` : '—';
      return `| \`${p.file}\` | ${p.copperLayers}L | ${sz} | ${p.counts?.COMPONENT ?? 0} | ${m.unroutedBreaks ?? 0} | ${p.counts?.VIA ?? 0} (${p.counts?.SUTURE_VIA ?? 0}) | ${m.totalTraceLengthMm ?? 0} | ${m.oblongEllipsePadCount ?? 0} |`;
    });
    const pcbSection = pcbRows.length > 0
      ? [
          '## PCB 几何与连通指标',
          '',
          '| 文件 | 层数 | 尺寸 (mm) | 器件 | 断点 | 过孔 (缝合) | 线长 (mm) | 长椭圆焊盘 |',
          '|---|---|---|---|---|---|---|---|',
          ...pcbRows,
          '',
        ]
      : [];
    const trialsSection = trials?.rounds?.length > 0
      ? ['## PCB 试布与优化对比', '', ...formatTrialsMarkdown(trials).split('\n').slice(2), '']
      : [];
    const craftSection = craft
      ? [
          `## PCB 大师工艺评分（\`${craft.profile}\`）`,
          '',
          `- **综合得分**: **${craft.score} / 100** · **等级**: **${craft.effectiveGrade}**${craft.blocked ? `（硬阻断 ${craft.blockingCount} 项）` : ''}`,
          `- **总评**: ${escCell(craft.verdict)}`,
          '',
          '| 维度 | 权重 | 得分 | 等级 | 扣分项 |',
          '|---|---|---|---|---|',
          ...Object.entries(craft.dimensions || {}).map(([k, v]) => `| \`${k}\` | ${Math.round((v.weight || 0) * 100)}% | **${v.score}** | ${v.grade} | ${(v.deductions || []).length} |`),
          '',
          ...(craft.topFixes?.length > 0
            ? ['**优先改进项（Top 5）**：', ...craft.topFixes.slice(0, 5).map((f) => `- \`[${f.rule}]\` (-${f.points}): ${escCell(f.message)}`), '']
            : []),
        ]
      : [];

    const content = [
      `# 设计报告 · ${ir.meta?.name || 'Unnamed'} (${ir.meta?.version || 'V1.0'})`,
      '',
      statusBanner,
      '',
      `- **质量档**: \`${ir.meta?.qualityTier || 'balanced'}\` · **默认画法**: \`${ir.meta?.drawMode || 'hybrid'}\` · **PCB 模式**: \`${ir.meta?.pcbMode || 'unset'}${ir.meta?.pcbMode === 'master' ? `/${ir.meta?.craftProfile || 'balanced'}` : ''}\` · **PCB 布线画法**: \`${ir.meta?.pcbRouteMode || 'unset'}\` · **阶段**: \`${ir.meta?.lifecycle || 'new'}\``,
      `- **规模**: ${kpi.moduleCount} 个板载模块 · ${kpi.offboardModuleCount} 个板外模块 · ${kpi.railCount} 路电源 · ${kpi.interfaceCount} 个接口`,
      `- **总输入功率（峰值）**: ${kpi.totalInputMaxW} W · **每板 BOM 估算**: ${kpi.bomCostPerBoard} · **未关闭延后项**: ${kpi.openDeferredCount}`,
      ...(epro2Verify ? [`- **导出归档校验**: \`${epro2Verify.format?.toUpperCase()}\` ok=\`${epro2Verify.ok}\` (${epro2Verify.sizeBytes} bytes, SCH_PAGE=${epro2Verify.schematicPageCount}, PCB=${epro2Verify.pcbCount})`] : []),
      '',
      '## 概述（文字区）',
      '',
      narrativeSlot(prev, 'executive-summary', ir.meta?.description || '_在此补充设计背景、目标与变更说明。_'),
      '',
      '## 系统框图',
      '',
      buildMermaidDiagram(ir),
      '',
      '## 模块清单',
      '',
      '| ID | 名称 | 归属 | 图页 | 状态 | 画法 | 摘要 |',
      '|---|---|---|---|---|---|---|',
      ...(modRows.length > 0 ? modRows : ['| _无模块_ | | | | | | |']),
      '',
      '## 流程状态机',
      '',
      '| 阶段 | 状态 | 备注 |',
      '|---|---|---|',
      ...(stageRows.length > 0 ? stageRows : ['| _无_ | | |']),
      '',
      ...pcbSection,
      ...craftSection,
      ...trialsSection,
      '## 配套交付文档',
      '',
      '- [01-selection-rationale.md](01-selection-rationale.md) — 选型依据与供应链 KPI',
      '- [02-calculations.md](02-calculations.md) — 供电树折算、关键计算与 SPICE 提取',
      '- [03-reliability-risk.md](03-reliability-risk.md) — 延后项账本、静态审计与 FMEA/EMC',
      '',
      ...(allOpenDeferred.length > 0
        ? ['## 仍未完成的延后项提醒', '', ...allOpenDeferred.map((d) => `- \`[${d.id}]\` (${d.category}) ${d.summary}`), '']
        : []),
    ].join('\n');
    fs.writeFileSync(fp, content, 'utf8');
    files['04-design-report.md'] = fp;
  }

  return { outDir: absOut, isVerified, blockers, files, kpi };
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'help'].includes(k)) flags[k] = true;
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
    if (!positional[0] || flags.help) {
      console.log(`Usage:
  node scripts/generate-reports.mjs <design-ir.json> --out-dir <docsDir> [options]

Options:
  --audit <eprj3-audit.json>     Inject deterministic audit counts & findings
  --sim-dir <simDir>             Extract .meas metrics & errors from SPICE logs
  --epro2-verify <verify.json>   Inject archive verification summary
  --trials <trials.json>         Inject PCB optimization trial ledger table
  --craft <craft-score.json>     Inject 6-dimension PCB Master craft score table
  --qty <N>                      Board quantity for total BOM cost (default 1)
  --json                         Print JSON summary`);
      process.exit(0);
    }
    const ir = JSON.parse(fs.readFileSync(path.resolve(positional[0]), 'utf8').replace(/^\uFEFF/, ''));
    const audit = flags.audit && fs.existsSync(flags.audit) ? JSON.parse(fs.readFileSync(flags.audit, 'utf8').replace(/^\uFEFF/, '')) : null;
    const epro2Verify = flags['epro2-verify'] && fs.existsSync(flags['epro2-verify']) ? JSON.parse(fs.readFileSync(flags['epro2-verify'], 'utf8').replace(/^\uFEFF/, '')) : null;
    const trials = flags.trials && fs.existsSync(flags.trials) ? JSON.parse(fs.readFileSync(flags.trials, 'utf8').replace(/^\uFEFF/, '')) : null;
    const craft = flags.craft && fs.existsSync(flags.craft) ? JSON.parse(fs.readFileSync(flags.craft, 'utf8').replace(/^\uFEFF/, '')) : null;
    const simLogs = flags['sim-dir'] ? scanSimLogs(path.resolve(flags['sim-dir'])) : [];
    const outDir = flags['out-dir'] || path.join(path.dirname(path.resolve(positional[0])), 'docs');
    const res = generateReports(ir, { outDir, audit, simLogs, epro2Verify, trials, craft, boardQty: Number(flags.qty || 1) });
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`Generated 4 deterministic reports -> ${res.outDir} (blockers=${res.blockers})`);
  } catch (err) {
    console.error(`[generate-reports] ${err.message}`);
    process.exit(1);
  }
}
