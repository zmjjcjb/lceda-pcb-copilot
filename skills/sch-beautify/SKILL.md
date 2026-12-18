---
name: sch-beautify
description: >-
  Reorganize and visually polish a JLCEDA Pro schematic to the A4 slate-blue
  dashed functional-zone standard: saves a checkpoint first, audits geometry,
  validates a JSON layout spec with automatic T-junction wire splitting via
  sch-beautify.mjs, applies via lceda-pro invoke, and inspects exported PNGs.
  Use when cleaning up messy or AI-generated schematics without changing netlists.
---

# Schematic Beautification & Visual Polish

Upgrade scattered or unlabeled JLCEDA Pro schematics to match [schematic-style-guide.md](../pcb-design-workflow/references/schematic-style-guide.md) while **preserving electrical connectivity and PCB `Channel ID` / `Unique ID` bindings**.

## Steps

1. **Snapshot First (Mandatory Before Mutating)**:
   ```bash
   node <PLUGIN_DIR>/scripts/checkpoint.mjs save <projectPath> --label pre-beautify
   ```
   *(Checkpoints are stored outside the `.eprj3` folder in a sibling `.lceda-checkpoints/` directory.)*
2. **Audit Baseline Geometry**:
   ```bash
   node <PLUGIN_DIR>/scripts/eprj3-audit.mjs <projectPath>
   ```
   Record all component `Designator`s, `Name`s (keep PCB-linked `Name` strings intact if you must not trigger PCB netlist diffs!), pin coordinates, and existing `NC` markers.
3. **Author & Validate Beautify Spec**:
   - Start from `node <PLUGIN_DIR>/scripts/sch-beautify.mjs --init-example --out beautify.json` (or `<PLUGIN_DIR>/examples/carrier-v2-beautify.json`).
   - Use `mode: "polish"` to style labels, fix the title block, draw slate-blue dashed zone boxes + 3-tier annotations, and optionally add `NC` markers **without moving parts or wires**.
   - Use `mode: "layout"` when repositioning parts, wires, and native `Power`/`Ground` flags; `sch-beautify.mjs` supports declarative `decouplingBanks` and 2D `arrays` (hybrid layout mode for regular cap banks / LED & key matrices) and automatically splits orthogonal wires at interior T-junctions so JLCEDA Pro renders junction dots reliably.
   - For multi-page schematics (`≥ 3` pages), generate Page 1 (`系统框图`) from `design-ir.json` via `node <PLUGIN_DIR>/scripts/sch-render-svg.mjs system-diagram design-ir.json --out page1.svg --emit-invoke page1.js`.
   - Validate first: `node <PLUGIN_DIR>/scripts/sch-beautify.mjs beautify.json --validate-only`.
4. **Dry-Run & Apply**:
   - Generate `--dry-run` first to verify counts, then generate `--out apply.js` and run via `lceda-pro invoke --session <id> --code-file apply.js`.
   - Keep `Company` and `Version` `showValue: false` (handled automatically by `sch-beautify.mjs`) so `Drawing-Symbol_A4` does not render duplicate floating text below the bottom border.
5. **Re-Verify & Visual Gate**:
   - Run `eda.sch_Drc.check(false, false)`, `checkComponentOverlaps()`, and `eda.pcb_Drc.checkDetailed(false, false)` (confirm 0 unintended netlist diffs!).
   - Re-run `eprj3-audit.mjs` (0 blockers/warnings for layout rules).
   - Export a high-resolution PNG (`width: 2800`) and inspect every item of the 8-item Visual Acceptance Gate via `read_file`. Fix and re-export until clean; if anything breaks, restore with `checkpoint.mjs restore <projectPath> <id> --confirm`.
