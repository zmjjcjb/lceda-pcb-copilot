# Schematic Visual Style, Zoning & Readability Guide (Stage 3)

Every schematic generated or modified in Stage 3 must meet this engineering-drawing standard (benchmarked against clean production JLCEDA Pro A4 sheets) so a reviewer can understand topology, power flow, pin functions, and PCB layout intent at a single glance.

> **Style Override vs `easyeda-agent` Default**: `easyeda-agent` (`schematic-layout-conventions.md` §1.5) defaults to pink dashed boxes and omits module notes. For polished deliverables under `lceda-pcb-copilot`, apply the **slate-blue/gray dashed zone + three-tier annotation** specification below unless the user explicitly asks for `easyeda-agent`'s default pink styling.

---

## 1. Drawing Frame, Grid & Title-Block Keep-Out

1. **Standard Sheet Frame**: Always place schematics inside a readable A4 landscape drawing frame (or larger A-series if a single page genuinely cannot hold all zones with proper margins). Never use floating components on a blank canvas without a border.
2. **Coordinate Grid**: Align component anchors, pins, wire endpoints, and zone box corners to the 5-raw-unit hard grid (prefer 10-raw-unit / 100-mil rhythm for visual neatness).
3. **Title-Block Keep-Out (Zero Overlap)**:
   - Query `easyeda sch sheet-geometry --json` when live (default A4 landscape `1170 × 825` / `1188 × 840`; bottom-right title block covers roughly `widthFrac = 0.60`, `heightFrac = 0.24`, i.e., `x ∈ [460, 1160], y ∈ [10, 190]` on `1170 × 825`).
   - Reserve **≥ 25 raw units** of clean white margin above and to the left of the title block. No component, wire, GND symbol, label, or dashed zone box may enter or touch the title block.
4. **Complete Title-Block Fields**: Populate Project Name (`@Project Name`), Board Name (`@Board Name`), Sheet/Page Name (`@Page Name`), Version (`Version`), Page Size (`Page Size` / `A4`), Page Number (`@Page No`), and Company/Title before export.

---

## 2. Functional-Zone Boxes & Three-Tier Annotations

Group every component into a clear functional module enclosed by a **dashed rectangle** (no "floating island" parts outside boxes).

| Element | Visual Specification | Placement & Spacing |
|---|---|---|
| **Zone Border** | Dashed rectangle, engineering slate-blue/gray (`#5C768D` or `#64748B`), stroke width `1`, no fill (or `#F8FAFC` subtle tint if requested) | Inner padding **≥ 20 raw** around all pins/wires/labels/power flags. Inter-box gap **25–40 raw**. Align outer edges of boxes sharing a row or column onto a crisp grid. |
| **Tier 1 — Main Title** | Bold dark slate (`#2C3E50` or `#334155`), concise Chinese or bilingual module name (e.g., `USB 供电`, `ESP32-C3 主控`, `2.4 GHz 射频前端`), height `13–16 raw` | Top-left inside the zone box, offset `(+12, -14)` from the top-left corner. |
| **Tier 2 — Intent Subtitle** | Regular muted gray (`#64748B`), 1 crisp line summarizing topology, voltage/current, or key strap/pull-up specs (e.g., `USB-C 5V → 0.75A 自恢复保险丝 → LDO 3.3V`), height `8–9 raw` | Directly below the main title, `18–22 raw` vertical step, keeping **≥ 15 raw** clearance above the highest component/wire/label in the box. |
| **Tier 3 — PCB / Assembly Note** | Regular near-black (`#1E293B`), concise layout/assembly guidance (e.g., keepout, decoupling distance, strap warnings, connector pin order, DNP/BOM exclusion), height `8–9 raw` | Bottom-left inside the zone box (1–2 short lines), for RF, sensors, power stages, external headers, and mounting holes. Keep **≥ 12 raw** below the lowest wire/GND/label. |

---

## 3. Signal Flow, Direct Wiring & Net Labels

1. **Left-to-Right Flow**: Place power input / RF feed / primary interfaces on the **left** or **top-left**, core MCU / SoC in the **center or top-right**, and secondary sensors / connectors / mounting holes in neat **bottom-left / middle-right** boxes that frame the title block.
2. **Direct Orthogonal Wires Inside Clusters**:
   - Use strictly **90° horizontal/vertical wires** (no 45° or arbitrary diagonal segments; no zero-length wires).
   - Wire tightly-coupled peripheral parts **directly** instead of creating disconnected "net-label soup": decoupling caps directly on their IC's VDD rail, RC reset & BOOT buttons directly to EN/BOOT, TVS directly inline between connector and IC, RF matching components directly in series/shunt (`RF1 → L1 → ANT1` + shunt `C1`).
   - Place an explicit **junction dot** at every 3-way T-intersection (never leave ambiguous wire crossings).
3. **Inter-Zone Net Labels (Single Label Only — Zero Ghosting!)**:
   - Use clean horizontal wire stubs (`40–70 raw`) with net labels aligned **above** the wire (never overlapping pin numbers, pin names, component borders, or vertical wires).
   - **Never stack standalone `_NETLABEL_` records on top of a wire that already carries a `NET` attribute** (JLCEDA Pro renders both, producing double-vision ghost text). When deleting and redrawing wires, always delete orphaned `$$root` `_NETLABEL_` records first (`sch-beautify.mjs` `cleanOrphanNetLabels: true`, verified by `eprj3-audit.mjs` `sch.netlabel.duplicate = 0`).
   - Maintain **≥ 20 raw** vertical pitch between adjacent parallel signal wires (or reduce `NET` font size to `6.5–7` and align away from pin stubs on dense 10-raw-pitch connector/MCU banks).

---

## 4. Power & GND Symbol Discipline (Zero Crossing!)

1. **Strict Orientation**:
   - **Power symbols** (`3V3`, `5V`, `VBUS`, `VBAT`, etc.) **ALWAYS point UP**.
   - **GND symbols** **ALWAYS point DOWN**.
2. **Never Stack or Cross Adjacent Wires**:
   - Never drop a downward `GND` triangle onto a signal wire `20 raw` directly below it, and never point an upward `3V3` flag into a signal wire `20 raw` directly above it.
   - When multiple `GND` pins are adjacent (e.g., connector or MCU `GND` rows), merge them onto a **single shared vertical bus** that runs cleanly to an open lane and terminates in **one** downward `GND` symbol (or clear staggered lanes with **≥ 25 raw** horizontal spacing from shorter signal stubs).
   - Place decoupled capacitor groups (`10µF` + `100nF`) side-by-side in aligned vertical columns hanging from a shared horizontal power rail down to aligned `GND` symbols.

---

## 5. Symbols, Text Placement & Unused Pins (`NC`)

1. **Real Schematic Symbols Only**: Never represent resistors, capacitors, inductors, diodes, TVS, RF pads, coaxial launches, or mounting holes with bare undifferentiated rectangles. Use standard LCSC/EasyEDA Pro symbols (or authentic vector graphics: parallel plates for capacitors, multi-arc coils for inductors, IEC/IEEE resistor bodies, diode/TVS triangles, circular NPTH rings with crosshairs for mounting holes).
2. **External Text Placement**:
   - Place `Designator` (`U1`, `R1`, `C1`, `J1`) and `Value` / `Name` (`100nF`, `0R 0402`, `SGM2212-3.3`) **outside** the component body rectangle with consistent offsets, zero overlap with pins, wires, neighboring parts, or zone borders.
   - Space repeated mechanical/passive parts (such as mounting holes `H1–H4`) wide enough (typically **≥ 90–120 raw** center-to-center) so their value labels never touch.
3. **Explicit `NC` Markers**: Place an explicit green `X` (`NO_CONNECT`) marker on **every** intentionally unused IC, header, or mounting-hole pin. Leave zero unexplained dangling pins.
4. **Honest Topology & BOM Naming**: Label matching networks accurately (e.g., 1 series + 1 shunt = **L-match**, not π-match), mark unpopulated parts as `DNP`, and flag mechanical-only items (`H1–H4`) as excluded from SMT BOM.

---

## 6. Stage 3 Visual Acceptance Gate (Inspect Exported PNG!)

Before leaving Stage 3, export a high-resolution PNG of each schematic sheet and inspect it via `read_file` against every item below. **Fix and re-export if any item fails:**

- [ ] A4 (or appropriate) frame present; title block populated and **0 overlap** (≥ 25 raw margin).
- [ ] Every component resides inside an aligned **dashed functional-zone box** with a crisp main title + 1-line subtitle (and bottom PCB note where applicable).
- [ ] **0 wires crossing component bodies** (`sch.wire.crosses-body` = 0) and **0 labels overlapping wires/bodies** (`sch.text.overlaps-wire` / `overlaps-body` = 0).
- [ ] **0 duplicate/ghost net labels** (`sch.netlabel.duplicate` = 0 — never mix `_NETLABEL_` on top of wire `NET`).
- [ ] **0 text collisions** (designators/values/NET labels/free notes outside bodies, no overlapping `H1–H4`/pin labels, no label crossing a wire or dashed zone border — `sch.text.overlap`, `sch.text.overlaps-wire`, `sch.text.overlaps-zone-border` = 0).
- [ ] **0 power/GND collisions** (all `PWR` point UP, all `GND` point DOWN, none touching/crossing adjacent signal wires).
- [ ] Closely-coupled passives (decoupling, RC reset, TVS, RF match) are **directly wired** with 90° orthogonal segments and explicit T-junction dots.
- [ ] **0 bare placeholder rectangles** used for standard passives/RF/mounting holes.
- [ ] **Every unused pin** has an explicit green `X` (`NC`) marker.
- [ ] `easyeda sch check` / `bridge-check` (or native ERC/format validation) reports no unresolved electrical errors.

---

## 7. Multi-Page Hierarchy, Page-1 System Diagram & Draft Watermark

When a design cannot fit cleanly on a single A4/A3 sheet with proper whitespace and `≥ 25` raw title-block clearance (typically `≥ 3` substantial subsystems), split into **one cohesive module per sheet**:

1. **Page 1 = Dedicated `系统框图` (System Block Diagram)**:
   - Place a real A4/A3 frame on Page 1 listing every board-integrated module box (title, short summary, target sheet cross-reference `详图 P2 · mcu`, key ports with voltage domain) and off-board modules (dashed gray boxes, placed clear of the title block).
   - Route orthogonal arrows between modules labeled with signal/bus name and voltage domain (e.g., `I2C1 · 3.3V`, `VM · 7.4V`).
   - Generate directly from `design-ir.json` via `node scripts/sch-render-svg.mjs system-diagram design-ir.json --out page1.svg --emit-invoke page1.js`.
2. **Hundred-Series Refdes Numbering (Recommended on Multi-Page Boards)**:
   - Group reference designators by module/sheet (`1xx` on Page 2, `2xx` on Page 3, `3xx` on Page 4, e.g., `U101/R101/C101`, `U201/R201/C201`) so a reviewer or technician immediately knows which sheet a part belongs to.
3. **Draft Watermark & Two-Tier Preview**:
   - Any preview SVG/PDF exported **before** passing the deterministic + `pcb-auditor` release gate must carry a visible diagonal watermark (`草稿 · 未通过审核门`) via `sch-render-svg.mjs render ... --watermark "草稿 · 未通过审核门"` and stay under `release/draft/` rather than `release/verified/`.

