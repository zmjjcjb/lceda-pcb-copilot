---
name: fab-release
description: >-
  Pre-fabrication release gate for JLCEDA Pro / JLCPCB: takes a release
  checkpoint, enforces strict eprj3-audit + DFM/EMC checks, validates .eprj3
  source files, exports Gerber/BOM/PnP/PDF/STEP/.epro2, runs epro2-verify
  round-trip import checks, inspects rendered artifacts, and cleans up CLI
  sessions. Use before ordering PCBs or cutting a hardware release.
---

# JLCPCB Fabrication Release Gate

Complete **every** gate before declaring a board ready to order or tagging a hardware release.

## Steps

1. **Save Release Checkpoint**:
   ```bash
   node <PLUGIN_DIR>/scripts/checkpoint.mjs save <projectPath> --label pre-release
   ```
2. **Final Pour & Native DRC**:
   - Ensure `easyeda pcb save` -> `easyeda doc reload` -> `easyeda pcb pour-rebuild` -> `easyeda doc reload` ran after the last rule/layout edit.
   - Confirm `sch_Drc` = clean and `pcb_Drc` = `passed` (**0 errors, 0 unconnected nets**).
   - Validate individual edited `.eprj3` text files (`.esch2`, `.epcb2`, `.epan2`) via `cmd /c "lceda-pro format validate --file <file>"` (pass `--no-schema true` only when evaluating legacy V2-imported `ATTR` files, and report that honestly).
3. **Export Fabrication Package**:
   - Remember `eda.sys_FileSystem.saveFileToFileSystem` only writes inside `APP_PROJECT_DIR` and does **not** overwrite existing files—export into a clean subfolder (e.g., `<project>/release/<version>/`) or delete old outputs first.
   - Export: Gerber ZIP (plus raw layers if used for review), BOM (`csv`/`xlsx`), Pick-and-Place (`csv`), Schematic PDF, Schematic + PCB Top/Bottom PNGs, 3D STEP, and project archive (`.epro2`, optionally `.epro`).
4. **Verify Exported `.epro2` Archive & Round-Trip Re-Open**:
   ```bash
   node <PLUGIN_DIR>/scripts/epro2-verify.mjs <release.epro2> --require-pcb --emit-invoke roundtrip.js --import-dir <allowed_tmp_dir>
   ```
   - Confirm ZIP CRC-32 passes, `SCH_PAGE >= 1`, `PCB >= 1`, `POURED == POUR`, and note any `project2.json` `title` vs filename stem mismatch.
   - Run `roundtrip.js` in a temporary headless `lceda-pro` session (both archive and `--import-dir` inside `APP_PROJECT_DIR`) to prove the exported `.epro2` actually imports and opens cleanly, then delete the temporary imported folder and close the CLI session.
5. **Run Strict Audit, Generate 4 Deterministic Reports & Stage Two-Tier Release**:
   ```bash
   node <PLUGIN_DIR>/scripts/eprj3-audit.mjs <projectDir> --bom <BOM_SPEC.md> --gerber <gerberDir> --strict --json --out <project>/review/release-audit.json
   node <PLUGIN_DIR>/scripts/eprj3-audit.mjs <projectDir> --bom <BOM_SPEC.md> --gerber <gerberDir> --out <project>/review/release-audit.md
   # Master mode (recommended before ordering; omit in standard mode only if user declined)
   node <PLUGIN_DIR>/scripts/pcb-craft-score.mjs <projectDir> --profile balanced --json --out <project>/review/craft-score.json
   node <PLUGIN_DIR>/scripts/generate-reports.mjs <project>/design-ir.json --audit <project>/review/release-audit.json --sim-dir <project>/sim --epro2-verify <project>/review/epro2-verify.json [--craft <project>/review/craft-score.json] --out-dir <project>/docs
   ```
   - `generate-reports.mjs` injects all numeric metrics deterministically into `01-selection-rationale.md`, `02-calculations.md`, `03-reliability-risk.md`, and `04-design-report.md` (preserving existing `<!-- AI_NARRATIVE:... -->` prose).
   - Check [dfm-emc-checklist.md](../pcb-design-workflow/references/dfm-emc-checklist.md) and ensure all `blocksRelease: true` deferred items are closed with evidence (`design-ledger.mjs close-deferred`).
   - Run read-only `pcb-auditor` against `<project>/review/` and `<project>/docs/`; confirm **0 unresolved Blockers**.
   - Stage via the two-tier release gate (`draft/` vs `verified/` — `verified/` refuses promotion if any blocker, power-tree error, blocking deferred item, or `craft.blocked` remains; in `master` mode a craft score `< 80` emits a soft warning by default, or fails when `--strict-craft` is passed):
     ```bash
     node <PLUGIN_DIR>/scripts/release-gate.mjs --tier verified --out <project>/release \
       --ir <project>/design-ir.json --audit <project>/review/release-audit.json \
       --epro2-verify <project>/review/epro2-verify.json \
       [--drc <project>/review/drc.json] \
       [--craft <project>/review/craft-score.json --min-craft-score 80] \
       [--strict-craft] \
       --artifacts "<gerber.zip>,<bom.csv>,<pnp.csv>,<board.epro2>,<schematic.pdf>"
     ```
     *(Optional: pass `--webhook-url <url>` to notify Feishu/Slack once staged.)*
   - **Mandatory reminder in `standard` mode**: If `--craft` is omitted, `release-gate.mjs` logs a non-blocking `[WARN]` reminder — **you must also explicitly tell the user before ordering** that optional PCB Master (`pcb-craft-score.mjs` / `pcb-master`, 4 profiles: `balanced`, `hand-solder`, `smt-compact`, `exam`) is available to check routing aesthetics, hand-solderability, screw-head keepouts, and silkscreen.
   - Visually inspect schematic + PCB PNGs (`read_file`) and STEP (`gemcad_viewer_file` when available); render unwatermarked final SVGs only after passing the gate.
6. **Clean Up CLI Sessions**: Run `cmd /c "lceda-pro session list"` and close **only** `origin: "cli"` sessions (`session close --session <id> --destroy`). Never touch `origin: "user"` windows.
