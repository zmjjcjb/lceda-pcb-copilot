# Three-Layer Playbook & Failure Prevention

## 1. Responsibility Matrix (Four-Tool Stack)

> **MCP Server Names**: Antigravity exposes `lceda-pcb-copilot_micu-knowledge`, `lceda-pcb-copilot_lceda-pro` (tools: `lceda_pro_help`, `lceda_pro_discover`, `lceda_pro_call`), and `lceda-pcb-copilot_ltspice`. Claude Code and Codex expose `micu-knowledge`, `lceda-pro`, and `ltspice`.

| Stage / Task | Primary Tool | Fallback / Complement | Notes |
|---|---|---|---|
| Standard passives, LEDs, headers, common blocks | `easyeda blocks search` + `standard-parts.json` + `lceda-pro` `lib_Device.search` | `micu-knowledge` `parts_search` | **Zero `micu-knowledge` quota**; use local/half-offline library first |
| Active IC selection, stock, pricing, alternates | `micu-knowledge` (`parts_search`, `part_detail`) | `easyeda lib search` / `easyeda lib by-lcsc` / `lceda-pro` `getByLcscIds` | Filter `canPaster: true`; bridge caches atomically (`parts_search` 6h, `part_detail` 24h) |
| Datasheet pinout, ratings, app-circuit math | `micu-knowledge` (`selection_context`, batched `datasheet_search`/`read`) | `easyeda lib datasheet --lcsc C...` (unlimited local PDF cache) | Always cite `documentId` + physical page; save to `BOM_SPEC.md` |
| Reusable subcircuits (buck, USB-C, ESP32, CH340) | `easyeda blocks search/show` | Build from verified datasheet | Check voltage levels & pinouts against target MCU |
| Custom symbol/footprint/device creation | `easyeda lib device validate` -> `build` | `lceda-pro` API | Always verify pin<->pad map & pin-1 |
| Schematic drawing & net/geometry checks | `easyeda sch ...` (`check`, `zone-arrange`, `apply`) | `lceda-pro` `SCH_Source*` APIs | Source writes do not snap wires; match pin coords |
| Circuit simulation (light/fast subcircuits) | `ngspice_con.exe -b` / `ngspice -b` (Stage 4 Tier 1) | `gemcad_power_and_spice_calc` (optional) | State behavioral assumptions; verify E24/E96 stock via local libs first |
| Heavy analog, active filters, audio THD, SMPS loop | **LTspice 26.2+** (`ltspice` MCP / optional `ltspice_run_simulation`) | `ngspice` + NI Multisim interactive F5 (auto-probe `14.3`–`14.0`) | Read `SCHEMATIC-REFERENCE.md` before editing `.asc`; `.fra` for SMPS loop |
| PCB placement, tidy, silkscreen, pours, AI routing | `easyeda pcb ...` (`tidy`, `layout-lint`, `silk-plan`, `route`) | `lceda-pro` `PCB_*` APIs | Keep connector `.eext` active & window visible for snapshots |
| Official ultra-fast autorouter | `lceda-pro` `startAutoRouting({ optimization: 2 })` | `easyeda pcb route` | Only invoke official autorouter if user explicitly asks |
| `.eprj3` source text validation | `lceda-pro format validate --file <path>` | `easyeda sch/pcb check` | Only for single `.eprj3` source files (`.esch2`/`.epcb2`/`.epan2`), not `.epro2` archives or folders |
| Batch Gerber / BOM / PnP / STEP / PDF / Order URL | `lceda-pro` (`PCB_ManufactureData`) or `easyeda bom/pcb` | GUI Export | Inspect STEP via `gemcad_viewer_file` (when available); verify disk files |

## 2. Existing Project Import & Modification Protocol

When the user brings an existing half-finished `.eprj3` or `.epro2` board:
1. Never clear or overwrite the existing board first.
2. Read the current project snapshot (`easyeda project`, `sch connectivity`, `pcb dump` or `lceda-pro` readback).
3. Summarize existing modules, missing decoupling/protection, ERC/DRC issues, or unverified C-numbers to the user.
4. Confirm the incremental edit plan before mutating.

## 3. Critical Guardrails Against Common Agent Failure Modes

1. **Never edit concurrently from both `easyeda` and `lceda-pro`**:
   - Finish a stage, explicitly save (`easyeda sch save` / `easyeda pcb save`, `saved: true`), verify readback, and only then invoke `lceda-pro` for validation/export (or vice versa).
2. **Windows PowerShell `lceda-pro` stdout trap**:
   - Calling `lceda-pro doctor` directly in PowerShell 5.1 drops stdout. Wrap with `cmd /c "lceda-pro ..."` or `| Out-String`, or call the `lceda-pro` MCP (`lceda_pro_help` / `lceda_pro_discover` / `lceda_pro_call`).
3. **PCB copper-pour rules reload trap**:
   - A freshly created PCB (or one whose DRC rules were just updated) keeps pouring against the old rules snapshot until closed and reopened. Always run `easyeda pcb save` -> `easyeda doc reload` **before** `easyeda pcb pour-rebuild`, then reload again before running final `pcb drc`.
4. **No blind parameter guessing**:
   - Never extract resistance/capacitance/voltage from MPN digits alone (`330L` vs `330`, `mOhm` vs `MOhm`, capacitor DC bias derating, inductor saturation current suffix differences).
   - Read exact `MIN / TYP / MAX / UNIT` headers via `datasheet_read`.
5. **Physical pinout vs GPIO confusion**:
   - Always map schematic symbol pin numbers -> package physical pad numbers -> IC datasheet pin table.
6. **Safe path & export rules**:
   - Keep working projects in short ASCII paths without spaces (e.g., `<workspace>\<board_name>`).
   - `eda.sys_FileSystem.saveFileToFileSystem` only writes inside `APP_PROJECT_DIR` roots and does **not** overwrite existing files—delete old output files first or export to a clean subfolder.
7. **Completion Gate (Zero Fake Passes)**:
   A PCB task is complete ONLY when all of the following are verified after the final edit:
   - `saved: true` confirmed;
   - Stage 4 SPICE checks pass with explicit assumptions documented and logs saved under `<project>/sim/`;
   - Schematic DRC / `sch check` clean (every pin intentionally wired or NC-flagged) AND exported schematic PNG passes `schematic-style-guide.md` (populated A4 frame, title-block keep-out, slate-blue dashed zone boxes with 3-tier annotations, PWR-up/GND-down with zero crossings, real symbols, external non-overlapping text, NC `X` markers);
   - PCB `layout-lint` + `pcb drc` report `passed: true` / 0 errors / 0 unconnected nets (after `doc reload` -> `pour-rebuild`);
   - Every BOM line has a valid LCSC C-number and verified stock in `BOM_SPEC.md`;
   - Independent read-only `pcb-auditor` run against saved `<project>/review/` evidence with no unresolved Blockers;
   - Rendered schematic + PCB top/bottom PNGs visually inspected via `read_file` (and 3D STEP inspected via `gemcad_viewer_file` when exported and available);
   - Exported Gerber ZIP, BOM, PnP, PDF, and STEP files verified non-empty on disk.
