# JLCEDA Pro (`lceda-pcb-copilot`) Engineering Rules

When working on a JLCEDA Pro / EasyEDA Pro (`.eprj3` / `.epro2`) schematic or PCB task, follow this **interactive 6-stage, multi-tool architecture**:

> **MCP Server Names**: Antigravity prefixes plugin servers as `lceda-pcb-copilot_micu-knowledge`, `lceda-pcb-copilot_lceda-pro` (tools: `lceda_pro_help`, `lceda_pro_discover`, `lceda_pro_call`), and `lceda-pcb-copilot_ltspice`. Claude Code and Codex expose them as `micu-knowledge`, `lceda-pro`, and `ltspice`.

1. **Interactive Checkpoints (Clarify & Confirm Before Mutating)**:
   - **Stage 1 (Clarify)**: If power supply voltage/current, load power, interfaces, mechanical size, or MCU family are ambiguous, stop and ask structured questions (never fabricate requirements).
   - **Stage 2 (Confirm Architecture & BOM)**: Present a system block diagram + LCSC selection table (C-number, package, stock, SMT `canPaster`, datasheet `documentId` + page) + key math, and wait for user approval before drawing schematics.
   - If modifying an existing half-finished `.eprj3`/`.epro2` project, read and summarize the existing netlist/parts first and confirm the change list before editing.

2. **Four-Tool Division of Responsibility**:
   - **Parts & Datasheet Truth (`micu-knowledge` MCP — Quota-Aware)**:
     Use `micu-knowledge` (`selection_context`, `parts_search`, `part_detail`, `datasheet_search`, `datasheet_read`, `parameter_lookup`, `datasheet_jobs`) selectively to conserve its daily free quota (resets UTC 00:00 / Beijing 08:00):
     1. Look up common passives, LEDs, headers, and standard blocks locally FIRST (`easyeda blocks search`, `standard-parts.json`, `easyeda lib common list`, `lceda-pro` `lib_Device.search`) with zero MCP quota cost.
     2. Reserve `micu-knowledge` for active ICs (MCU, Buck/LDO, IMU/sensors, USB/PHY), replacement searches, and datasheet pinout/table verification; batch queries (`datasheet_search.queries`, `datasheet_read.pages`) instead of one-by-one calls, and persist verified facts into `<project>/BOM_SPEC.md`. (The local bridge caches results in `~/.easyeda-agent/micu-cache/`; set `MICU_CACHE_BYPASS=1` when forcing live stock/price refresh.)
     3. If `micu-knowledge` hits its daily limit / 429, stop calling it immediately and fall back seamlessly to `easyeda lib search` / `easyeda lib by-lcsc` / `easyeda lib datasheet --lcsc C...` / `lceda-pro` `lib_Device.search`.
     Cite `documentId` (or local PDF path) and physical page numbers. Never guess component values from MPN digits or memory.
   - **Circuit Simulation (`ngspice` + `LTspice 26.2` + `NI Multisim`)**:
     - Tier 1 (`ngspice_con.exe -b` / `ngspice -b` or `gemcad_power_and_spice_calc` when available): fast subcircuit checks (feedback dividers, RC reset/filters, LED current, basic MOSFET switching).
     - Tier 2 (`LTspice` via `ltspice` MCP or `ltspice_run_simulation` when available): heavy analog, high-order active filters, op-amp stability, audio THD, and SMPS buck/boost transient & `.fra` loop compensation. Always read `SCHEMATIC-REFERENCE.md` (via `ltspice-ref:///SCHEMATIC-REFERENCE.md` resource or `get_ltspice_reference`, not both) before editing `.asc` schematics.
     - Tier 3 (`NI Multisim`): optional interactive virtual lab instruments after SPICE pre-check. Do not hardcode a single version path—probe `Circuit Design Suite 14.3`–`14.0` / Windows registry first (and ask the user if not found).
     Tune R/C values if specs fail and document modeling assumptions honestly.
   - **Authoring, Layout, Silkscreen & Checks (`easyeda` CLI / `easyeda-agent` Skill)**: Primary driver for `blocks`, `sch check` / `zone-arrange`, `pcb config net-color`, `pcb tidy` / `layout-lint`, ordered routing (diff-pair declare -> fanout -> power trunk + GND pour/stitching vias -> diff pairs -> signals), `pcb silk-plan`, and `easyeda sch save` / `easyeda pcb save` -> `easyeda doc reload` -> readback (note `doc reload` saves first; after creating a PCB or editing rules, run `doc reload` **before** `pcb pour-rebuild`).
   - **Schematic Visual Standard (`references/schematic-style-guide.md`)**: Every schematic must use a populated A4 (or larger) frame with ≥ 25 raw clearance from the bottom-right title block, aligned slate-blue/gray dashed functional-zone boxes (overriding `easyeda-agent`'s default pink boxes unless asked) with bold Chinese/bilingual title + 1-line design-intent subtitle + bottom PCB layout note, direct 90° wires inside coupled clusters with explicit junction dots, `PWR` pointing UP and `GND` pointing DOWN (never crossing/dropping onto adjacent wires), standard schematic symbols (no bare placeholder rectangles for passives/RF/mounting holes), external non-overlapping designators/values, and explicit green `X` (`NC`) markers on every unused pin.
   - **Native Validation & Batch Delivery (`lceda-pro` MCP / `lceda-pro` CLI)**: Use `format validate --file <path>` on individual `.eprj3` source text files (e.g., `.esch2`/`.epcb2`/`.epan2`, not `.epro2` archives or folders), live `eda.*` API lookups (`doc api`/`doc format`), headless exports (Gerber, BOM, PnP, STEP, PDF, order URLs), or native fallback when `.eext` connector is absent. Never call official autorouting unless explicitly requested by the user.

3. **Concurrency, Shell & Verification Guardrails**:
   - **Never write concurrently** with `easyeda` and `lceda-pro` to the same open project. Save (`saved: true`) before switching tools.
   - **Never close/abort user-opened JLCEDA windows** (`origin: "user"`). Check `lceda-pro session list` first and only run `session close --destroy` on CLI-opened sessions.
   - **Windows PowerShell stdout quirk**: Wrap `lceda-pro` calls with `cmd /c "lceda-pro ..."` or `| Out-String`, or prefer the `lceda-pro` MCP (`lceda_pro_help` / `lceda_pro_discover` / `lceda_pro_call`).
   - **Read-Only Audit & Visual/Disk Proof**: Before invoking `pcb-auditor` (strictly `read_file`), save `BOM_SPEC.md`, netlist, SPICE logs, `layout-lint`/`drc` JSON, and rendered PNGs to disk. Always inspect exported schematic/PCB PNGs (`read_file`) and STEP models (`gemcad_viewer_file` when available) and verify non-empty artifacts on disk before reporting completion.
