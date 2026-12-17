---
name: pcb-design-workflow
description: >-
  Six-stage interactive JLCEDA Pro (EasyEDA Pro) hardware design workflow:
  (1) requirements clarification, (2) quota-smart micu-knowledge LCSC BOM &
  datasheet verification with user approval gate, (3) modular schematic capture & PNG review,
  (4) 3-tier SPICE circuit simulation & tuning (ngspice + LTspice MCP + NI Multisim),
  (5) ordered PCB placement/routing/vias/silkscreen/DRC, and (6) independent read-only pcb-auditor
  review & manufacturing exports. Use for new boards, modifying existing .eprj3/.epro2 projects,
  or verifying schematics/PCBs.
---

# Six-Stage Interactive PCB Design Workflow

Design manufacturable, simulation-verified, DRC-clean PCBs in JLCEDA Pro through a transparent 6-stage workflow with explicit user checkpoints, visual previews, and zero guesswork.

Read [Three-Layer Playbook](./references/three-layer-playbook.md) for the full tool matrix, [Schematic Style Guide](./references/schematic-style-guide.md) before Stage 3, and [SPICE Verification Guide](./references/spice-verification.md) before Stage 4. When `easyeda health` reports `connector` OK, also follow the active `easyeda-agent` stage guides (`easyeda skill read --stage <stage>`).

> **MCP Server Naming**: In Antigravity, call `lceda-pcb-copilot_micu-knowledge`, `lceda-pcb-copilot_lceda-pro` (tools: `lceda_pro_help`, `lceda_pro_discover`, `lceda_pro_call`), and `lceda-pcb-copilot_ltspice`. In Claude Code and Codex, the server names are `micu-knowledge`, `lceda-pro`, and `ltspice`.

---

## Stage 0: Preflight Probe (Silent Check Before Starting)
1. Check `easyeda health` (daemon `:60832` + `.eext` connector + active window; `easyeda-agent` requires JLCEDA Pro V4).
2. Check `cmd /c "lceda-pro doctor"` and `cmd /c "lceda-pro mode query"` (prefer `HALF_OFFLINE` for online LCSC search).
3. Verify `micu-knowledge` MCP, `ngspice` (`ngspice_con.exe` / `ngspice`), and (for analog/SMPS boards) `ltspice` MCP availability. Only probe `multisim.exe` if the user asks for Tier 3 interactive instruments.
4. Ensure workspace/project lives in a short ASCII path without spaces (e.g., `<workspace>\<board_name>`).

---

## Stage 1: Requirements Clarification (Checkpoint 1)
- Extract clear engineering constraints from the user prompt (or inspect an existing `.eprj3`/`.epro2` project first if modifying an existing board).
- Identify missing critical specs:
  - Power input voltage/source, rail currents, battery/charging needs;
  - Target MCU/SoC, wireless/RF needs, external interfaces (USB-C, UART, CAN, RS-485, SPI/I2C, display, motor/LED load);
  - Mechanical size, mounting holes, connector positions, 2-layer vs 4-layer stackup.
- **Stop and ask the user** via concise structured options (`ask_question` when available) for any missing decisions that affect architecture. Do not silently invent critical specs.

---

## Stage 2: Architecture & Evidence-Backed BOM Selection (Checkpoint 2)
1. **Zero-Quota Local Lookup First**:
   - Check reusable proven topologies first: `easyeda blocks search <keyword>`.
   - Pick standard passives (0402/0603 resistors & caps), basic LEDs, headers, and mounting holes from local `easyeda-agent` `standard-parts.json`, `easyeda lib common list`, or `lceda-pro` `lib_Device.search` (zero `micu-knowledge` quota spent).
2. **Quota-Smart `micu-knowledge` Verification (Active ICs & Critical Parts)**:
   - Use `micu-knowledge` (`selection_context`, `parts_search(source="lceda", filters=...)`, `datasheet_search` with batched `queries: [...]`, `datasheet_read` with batched `pages: [...]`) for MCUs, regulators, sensors, transceivers, and alternates. The local bridge caches results atomically on disk across sessions (`~/.easyeda-agent/micu-cache/`; `parts_search` 6h, `part_detail` 24h; set `MICU_CACHE_BYPASS=1` for live refresh).
   - If `micu-knowledge` hits its daily quota (resets UTC 00:00 / Beijing 08:00), immediately switch to free local fallback: `easyeda lib search` / `easyeda lib by-lcsc` + `easyeda lib datasheet --lcsc C... --grep ...` (or `lceda-pro` `lib_Device.search`).
   - Verify in-stock (`stock > 0`), SMT-capable (`canPaster: true`), physical pinouts, absolute maximum ratings, feedback formulas, crystal $C_L$, ESD/TVS clamping, and decoupling requirements; cite `documentId` and physical page numbers.
   - Persist all verified C-numbers, pin tables, and datasheet citations into `<project>/BOM_SPEC.md` so Stages 3–6 and `pcb-auditor` do not re-query the MCP.
   - If a part does not exist in LCSC/EasyEDA libraries, check if user can provide a KiCad symbol/footprint or build a custom asset via `easyeda lib device validate` -> `build`.
3. Present to the user:
   - **Mermaid System Block Diagram & Power Tree** (`flowchart LR`);
   - **Selected BOM & Alternates Table** (Ref/Role, MPN, LCSC `C...`, Package, Stock, Unit Price, Datasheet `documentId` + Page, Selection Rationale);
   - **Key Design Calculations** (regulator feedback resistors, LED current, RC time constants, crystal load caps).
4. **Pause for User Approval**: Ask the user to confirm the architecture and BOM (or request substitutions) before generating schematics.

---

## Stage 3: Modular Schematic Capture & Visual Review
Follow [Schematic Style Guide](./references/schematic-style-guide.md) strictly on every sheet:
1. Report progress per functional module as you build (Power -> MCU/Clock/Boot -> Peripherals -> Connectors -> Mechanical).
2. Place verified LCSC parts inside a **populated A4 (or larger) drawing frame**, leaving **≥ 25 raw units** clear around the bottom-right title block (`easyeda sch sheet-geometry --json`). Use real standard symbols (never bare placeholder rectangles for passives, RF pads, coax launches, or mounting holes).
3. Enclose every module in an aligned **slate-blue/gray dashed functional-zone box** (`#5C768D`/`#64748B`, overriding `easyeda-agent`'s default pink unless requested) with three-tier annotations: bold main title + muted gray 1-line design-intent subtitle + bottom-left near-black PCB/assembly note.
4. Wire tightly-coupled peripherals directly with non-zero 90° orthogonal wires matching pin geometry (plus explicit T-junction dots); use clean horizontal stubs with labels above wires for inter-zone nets. Keep all `PWR` flags pointing **UP** and `GND` flags pointing **DOWN** in open lanes (merge adjacent GND pins onto a shared vertical bus; never cross/drop onto adjacent wires). Place `Designator`/`Value` **outside** component bodies with zero overlap, and put explicit green `X` (`NC`) markers on **every** unused pin.
5. Run `easyeda sch check` / `bridge-check` and `sch zone-arrange` (review plan before `--apply`), then `easyeda sch save` -> `easyeda doc reload` (note: `doc reload` saves, closes, and reopens) -> fresh readback.
6. Export high-resolution schematic PNG(s), **visually inspect them** (`read_file`) against the Stage 3 Visual Acceptance Gate in `schematic-style-guide.md` (fix and re-export if any box, title block, wire, power flag, or label fails), then present the schematic overview + any warnings to the user.

---

## Stage 4: SPICE Circuit Simulation & Closed-Loop Tuning
Before locking schematic values for PCB layout, simulate critical power/analog/interface subcircuits using the **3-Tier Simulation Stack** (see [SPICE Verification Guide](./references/spice-verification.md)):
- **Tier 1 (`ngspice_con.exe` / `ngspice` + optional `gemcad_power_and_spice_calc`)**: Fast subcircuit checks (LDO/Buck feedback dividers, RC reset/debounce, LED current & power, ADC scaling, MOSFET load switches).
- **Tier 2 (`LTspice` via `ltspice` MCP or optional `ltspice_run_simulation`)**: Heavy analog, high-order active filters, op-amp stability, audio THD/FFT, and SMPS buck/boost transient & `.fra` loop compensation (phase/gain margin, ripple, efficiency). Read `SCHEMATIC-REFERENCE.md` (`ltspice-ref:///` resource or `get_ltspice_reference`, not both) before editing `.asc`.
- **Tier 3 (`NI Multisim`)**: Optional interactive handoff (`ngspice`-verified `.cir` opened in `multisim.exe`) when the user wants virtual oscilloscope, Bode plotter, or THD analyzer instruments. Dynamically probe `14.3`–`14.0` / Windows registry rather than hardcoding a single version path.
- **Closed-loop tuning**: If a simulation scenario fails target specs, tune passive R/C values to **standard in-stock LCSC E24/E96 parts** (checked via zero-quota local libs first: `standard-parts.json`, `easyeda lib search`, or `lceda-pro lib_Device.search`), re-run SPICE, report before/after numbers and **explicit modeling assumptions**, save logs/results under `<project>/sim/`, and sync updated values back to the schematic.

---

## Stage 5: PCB Floorplan, Ordered Routing, Pour, Silkscreen & DRC 0
1. **Board Setup**: Import schematic changes, color power nets (`easyeda pcb config net-color --role power --color '#FF8000'`), configure JLCPCB stackup (`L1/In1(GND)/In2(PWR)/L4` for 4-layer) and DRC rules, draw board outline + rounded corners + mounting holes + origin.
   - Note: On a freshly created PCB or after changing DRC/clearance rules, run `easyeda pcb save` -> `easyeda doc reload` **before** rebuilding copper pours so reflow honors the updated rules snapshot.
2. **Critical-Path Placement**:
   - Edge connectors/buttons/LEDs aligned to mechanical boundaries;
   - Decoupling caps <= 2 mm from IC power pins;
   - Crystal <= 5 mm from MCU OSC pins with guard ring;
   - Buck hot-loop ($C_{in}$ -> IC -> $L$ -> $C_{out}$) minimized on the same layer;
   - Full-layer keepout under RF module antennas.
   - Run `pcb tidy` + `pcb layout-lint` (zero overlaps / out-of-bounds).
3. **Strict Ordered Routing**:
   - Declare differential pairs -> fine-pitch IC fanout -> power trunks + GND planes & stitching vias (route GND only for buck/LDO return & crystal guard; use `--ignore-net GND` for auto-assist) -> differential pairs + skew check -> high-speed clocks/SPI/I2C -> remaining signals.
   - Only call official autorouting (`pcb autoroute` / `startAutoRouting`) if explicitly requested by the user.
4. **Silkscreen & Final DRC**:
   - Run `pcb silk-plan`: align reference designators, keep clear of pads/vias/board edge, add pin-1 markers, LED `+`/`-` polarity, and connector pin labels;
   - Run `easyeda pcb save` -> `easyeda doc reload` -> `easyeda pcb pour-rebuild` -> `easyeda doc reload`, then `easyeda pcb drc` until **0 errors and 0 unconnected nets**.

---

## Stage 6: Independent Audit, 3D/Visual Inspection & Delivery
1. **Stage Audit Evidence & Invoke `pcb-auditor`**: `pcb-auditor` is strictly read-only (`read_file`). Before calling it, save/export fresh `<project>/BOM_SPEC.md`, `easyeda sch connectivity` (and `sch check`) output, `<project>/sim/` SPICE logs/metrics, `easyeda pcb layout-lint` and `pcb drc` JSON outputs, and schematic + PCB top/bottom PNGs into `<project>/review/` (or standard project paths), then pass those paths to `pcb-auditor`.
2. **Visual & 3D Inspection**: Visually inspect exported schematic PNG + PCB top/bottom PNGs (`read_file`); inspect exported 3D STEP via `gemcad_viewer_file` (when the `cad` MCP plugin is installed) or a local STEP viewer.
3. **Export & Verify Non-Empty Disk Artifacts** (via `lceda-pro` or `easyeda`):
   - Project archive (`.epro2`) and/or `.eprj3` folder; validate any generated/edited `.eprj3` **individual source text files** (e.g., `.esch2`, `.epcb2`, `.epan2`) with `cmd /c "lceda-pro format validate --file <file>"` (do not pass a zipped `.epro2` or folder to `format validate`);
   - Gerber ZIP, BOM (`csv`/`xlsx`), Pick-and-Place (`csv`), Schematic PDF, 3D STEP.
4. **Clean Up Sessions**: Check `cmd /c "lceda-pro session list"` first; close only CLI-opened sessions (`origin: "cli"`) with `session close --session <id> --destroy`, never touching user GUI windows (`origin: "user"`). Summarize verified artifacts + any manual pre-fab checks.
