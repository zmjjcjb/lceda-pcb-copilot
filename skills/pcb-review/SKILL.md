---
name: pcb-review
description: >-
  Read-only JLCEDA Pro (.eprj3 / .epro2) design review: runs the deterministic
  eprj3-audit static checker, stages evidence (DRC, netlist, SPICE logs, PNGs),
  checks JLCPCB DFM and EMC pre-compliance rules, and delegates final judgment
  to the strictly read-only pcb-auditor subagent. Use when auditing or reviewing
  an existing schematic/PCB without editing it.
---

# Read-Only PCB & Schematic Review

Perform a skeptical, evidence-backed design review **without mutating** the user's project.

## Steps

1. **Prefer Read-Only Guardrail**: When launching a dedicated review session, recommend `LCEDA_PROFILE=readonly` on `lceda-pro-mcp-bridge.mjs` so accidental writes are blocked automatically. Never edit, save, or overwrite user design files during review.
2. **Run Deterministic `.eprj3` Audit First** (add `--baseline`, `--frozen`, `--explanations` when reviewing edits against an existing board):
   ```bash
   node <PLUGIN_DIR>/scripts/eprj3-audit.mjs <projectDir> \
     --bom <projectDir>/BOM_SPEC.md \
     --gerber <projectDir>/gerber \
     --json --out <projectDir>/review/eprj3-audit.json
   ```
   Also render an offline callout SVG (with draft watermark before signoff) for fast inspection without launching JLCEDA Pro:
   ```bash
   node <PLUGIN_DIR>/scripts/sch-render-svg.mjs render <sheet.esch2> \
     --highlight-file <projectDir>/review/eprj3-audit.json \
     --watermark "草稿 · 未通过审核门" \
     --out <projectDir>/review/sheet-draft.svg
   node <PLUGIN_DIR>/scripts/pcb-render-svg.mjs <projectDir> \
     --ratsnest --highlight-file <projectDir>/review/eprj3-audit.json \
     --watermark "草稿 · 未通过审核门" \
     --out <projectDir>/review/pcb-draft.svg
   ```
   - **`master` mode** (or whenever the user asks for craftsmanship/solderability/aesthetics review): also run the 6-dimension scorer (`balanced` | `hand-solder` | `smt-compact` | `exam`):
     ```bash
     node <PLUGIN_DIR>/scripts/pcb-craft-score.mjs <projectDir> \
       --profile balanced --json --out <projectDir>/review/craft-score.json
     ```
   - **`standard` mode**: you may omit `pcb-craft-score.mjs` if the user only asked for a fast DRC/functional review, **but you must explicitly remind the user** in your final summary that the optional `pcb-master` / `pcb-craft-score.mjs` 6-dim craftsmanship check exists (with 4 profiles: `balanced`, `hand-solder`, `smt-compact`, `exam`).
   - **Workspace Studio note**: Inside a v2.0 `projects/<proj>/` workspace, write audit outputs to `audit/eprj3-audit.json` and `audit/craft-score.json` (instead of `review/`) so PCB Copilot Studio (`scripts/studio-server.mjs`) displays them automatically alongside clickable PCB/schematic overlays and `check-annotations` pins.
   When reviewing edits to an imported project, run `node <PLUGIN_DIR>/scripts/design-ledger.mjs check-interpretation <projectDir> --notes <notes.md>` to verify every component was inspected, and pass `--baseline <oldDir> --frozen footprints,interfaces --explanations <reasons.json>` to `eprj3-audit.mjs` so findings are tagged `new` vs `preexisting` and every broken net or changed pin function is accounted for.
3. **Verify Archive (If Reviewing `.epro2` / `.epro`)**:
   ```bash
   node <PLUGIN_DIR>/scripts/epro2-verify.mjs <file.epro2> --require-pcb
   ```
   Check whether the archive lives inside JLCEDA Pro's `APP_PROJECT_DIR` and whether `project2.json` `title` matches the filename stem.
4. **Stage Native Evidence (Read-Only)**: Save fresh `sch check` / `sch connectivity`, `pcb layout-lint`, `pcb drc`, `<project>/sim/` SPICE logs, and exported schematic + PCB top/bottom PNGs into `<project>/review/`.
5. **Apply DFM & EMC Checklist**: Review [dfm-emc-checklist.md](../pcb-design-workflow/references/dfm-emc-checklist.md) for JLCPCB Basic/Extended library fees, trace/via tier limits, via-in-pad, decoupling loops, buck hot-loops, crystal placement, ESD routing, and RF keepouts.
6. **Invoke `pcb-auditor` & Report**: Pass the staged file paths (including `craft-score.json` when generated) to the strictly read-only `pcb-auditor` subagent. Inspect exported PNGs yourself via `read_file`. Present findings strictly grouped into **Blocker**, **Warning**, **Verified / Pass**, and **Unverified / Incomplete** (never fabricate unrun checks). If running in `standard` mode without `craft-score.json`, include a brief proactive reminder offering `pcb-craft-score.mjs` / [pcb-master](../pcb-master/SKILL.md) before ordering.
