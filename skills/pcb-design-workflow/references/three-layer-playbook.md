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
| PCB placement, tidy, silkscreen, pours, AI routing | `easyeda pcb ...` (`tidy`, `layout-lint`, `silk-plan`, `route`) + `scripts/pcb-route.mjs` / `pcb-trials.mjs` / `pcb-plan.mjs` | `lceda-pro` `PCB_*` APIs | For oblong `ELLIPSE` pads in `easyeda-agent v1.26.x`, use `pcb-route.mjs normalize-board` or `pcb-route.mjs solve` (native `ELLIPSE` SDF, `plan-apply` JSON) |
| Official autorouter / Freerouting / DeepPCB | `easyeda pcb autoroute` / `export-dsn` → Freerouting or DeepPCB → `pcb-route.mjs ses-to-plan` | `lceda-pro` `startAutoRouting` | Only invoke when user explicitly asks (`--user-requested`); run `pcb-route.mjs dsn-audit` first (raw `getDsnFile` drops keepouts) |
| `.eprj3` source text validation | `lceda-pro format validate --file <path>` | `node scripts/eprj3-audit.mjs` | `format validate` takes single `.esch2`/`.epcb2`/`.epan2` files (not `.epro2`/folders); use `--no-schema true` only for legacy V2-imported `ATTR` files |
| Deterministic static audit & DFM/EMC | `node scripts/eprj3-audit.mjs <dir>` (delegates PCB to `pcb-audit.mjs`) | `pcb-auditor` + `dfm-emc-checklist.md` | Checks schematic + deep PCB (pad connectivity/breaks, pad overlap, outline/edge, via-in-pad, acute/dangling, silk-over-pad, decoupling/crystal/diff-pair skew, oblong `ELLIPSE` count, 4L+ stackup, baseline diff) |
| Snapshots / checkpoints & rollback | `node scripts/checkpoint.mjs save/restore` | Manual copy | Stored outside `.eprj3` in sibling `.lceda-checkpoints/`; auto `pre-restore` snapshot |
| Schematic beautification | `node scripts/sch-beautify.mjs <spec.json>` | `easyeda sch zone-arrange` | Auto-splits T-junctions, forces upright labels & safe A4 `Company`/`Version` `showValue: false` |
| Batch Gerber / BOM / PnP / STEP / PDF / `.epro2` | `lceda-pro` (`PCB_ManufactureData`) or `easyeda bom/pcb` | GUI Export | Verify `.epro2` via `node scripts/epro2-verify.mjs` + round-trip `importProjectByProjectFile` |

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
6. **Safe path, `APP_PROJECT_DIR` & export rules (JLCEDA Pro V4.1)**:
   - Keep working projects in short paths inside an allowed `APP_PROJECT_DIR` root (configured in `Documents/LCEDA-Pro/config.json`). Prefer ASCII without spaces (e.g., `<workspace>\<board_name>`).
   - **V4.1 `APP_PROJECT_DIR` read trap**: In JLCEDA Pro 4.1, **both** `saveFileToFileSystem` and `readFileFromFileSystem` (as well as double-clicking `.epro2`/`.epro` in Explorer) are blocked outside `APP_PROJECT_DIR`—reading returns `undefined` and the importer shows a misleading **`导入的zip格式不符合标准!`** error (even on valid archives). Check/fix via `scripts/doctor.ps1 -Workspace <dir> [-FixAppProjectDir]` (close JLCEDA Pro before modifying `config.json`).
   - `saveFileToFileSystem` does **not** overwrite existing files—delete old outputs first or export into a clean subfolder.
   - **`getProjectFile` title quirk**: `eda.sys_FileManager.getProjectFile('NewName', undefined, 'epro2')` keeps the original `project2.json` `title` and `<title>.epru` entry name inside the ZIP, so importing defaults to the original project name. Always verify with `node scripts/epro2-verify.mjs <file.epro2> --require-pcb` and perform a live round-trip import (`--emit-invoke`) before release.
   - **Checkpoint before mutation**: Run `node scripts/checkpoint.mjs save <projectPath> --label pre-<stage>` before Stage 3 schematic rewrites, Stage 5 routing/rule changes, or release exports.
7. **EasyEDA Pro V4 Schematic Rendering Gotchas**:
   - **T-junction dots**: Junction dots are derived, not primitives. A 3-way T-junction renders a dot only when `≥ 3` wire endpoints meet—split the main wire into separate `sch_PrimitiveWire.create` calls at the T-point (`scripts/sch-beautify.mjs` does this automatically).
   - **A4 title-block duplicate text**: In `Drawing-Symbol_A4`, `Company` and `Version` sit outside the frame at `y = -13` and are referenced inside the title-block table. Pass `showValue: false` in `modifySchematicPageTitleBlock` to keep the table populated without duplicate floating text below the bottom border.
   - **V2 `.esym` `FONTSTYLE` indices**: `[6]=italic`, `[10]=vAlign` (`0=TOP, 1=MIDDLE, 2=BOTTOM`), `[11]=hAlign` (`0=LEFT, 1=CENTER, 2=RIGHT`).
   - **MCP profile guardrails**: Set `LCEDA_PROFILE=readonly` for review-only sessions, `edit` to block `stop`/`session.abort`/`mode`/`deleteProject`, and `LCEDA_CONFIRM_WRITE=1` to require `confirmWrite: true` on mutating calls (stripped by `lceda-pro-mcp-bridge.mjs` before forwarding).
8. **Completion Gate (Zero Fake Passes)**:
   A PCB task is complete ONLY when all of the following are verified after the final edit:
   - `saved: true` confirmed;
   - `node scripts/eprj3-audit.mjs <projectDir> --strict` reports 0 blockers (and warnings reviewed against `dfm-emc-checklist.md`);
   - Stage 4 SPICE checks pass with explicit assumptions documented and logs saved under `<project>/sim/`;
   - Schematic DRC / `sch check` clean (every pin intentionally wired or NC-flagged) AND exported schematic PNG passes `schematic-style-guide.md` (populated A4 frame, title-block keep-out, slate-blue dashed zone boxes with 3-tier annotations, PWR-up/GND-down with zero crossings, real symbols, external non-overlapping text, NC `X` markers);
   - PCB `layout-lint` + `pcb drc` report `passed: true` / 0 errors / 0 unconnected nets (after `doc reload` -> `pour-rebuild`);
   - Every BOM line has a valid LCSC C-number and verified stock in `BOM_SPEC.md` (with Basic vs Extended fee impact noted);
   - Independent read-only `pcb-auditor` run against saved `<project>/review/` evidence with no unresolved Blockers;
   - Rendered schematic + PCB top/bottom PNGs visually inspected via `read_file` (and 3D STEP inspected via `gemcad_viewer_file` when exported and available);
   - Exported Gerber ZIP, BOM, PnP, PDF, STEP, and `.epro2` verified non-empty on disk, with `.epro2` passing `epro2-verify.mjs` (plus round-trip `importProjectByProjectFile` check for releases).
