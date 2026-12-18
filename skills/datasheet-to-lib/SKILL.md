---
name: datasheet-to-lib
description: >-
  Evidence-backed custom JLCEDA Pro component library creation from PDF
  datasheets or mechanical drawings (Symbol + Footprint + Device + optional 3D),
  pin-to-pad mapping verification, and reusable CBB/circuit block lookup.
  Use when a component is missing from LCSC/EasyEDA libraries or when building
  and auditing custom symbols, footprints, or reusable circuit blocks.
---

# Datasheet-to-Library & Reusable Module Workflow

Create verifiable custom JLCEDA Pro assets (`Symbol`, `Footprint`, `Device`) from PDF datasheets/dimension drawings—or reuse proven circuit blocks—without guessing pinouts or pad sizes.

## 1. Check Reusable Blocks & Existing Libraries First

1. Search local blocks first (zero `micu-knowledge` quota): `easyeda blocks search <keyword>` and `easyeda lib common list` / `standard-parts.json`.
2. Search LCSC/EasyEDA devices (`lceda-pro` `lib_Device.search`, `easyeda lib by-lcsc`, or `micu-knowledge` `parts_search` for active ICs).
3. Check whether an existing verified CBB / reuse block in the user's personal/team library already covers the subcircuit; verify voltage levels and interface pinouts before placing.

## 2. Extract Datasheet Evidence Before Drawing

1. Fetch the datasheet PDF (`micu-knowledge` batched `datasheet_search`/`datasheet_read`, or free `easyeda lib datasheet --lcsc C...`, or user-supplied local PDF).
2. Record exact **documentId / PDF path + physical page numbers** in `<project>/BOM_SPEC.md` for:
   - Pinout table (pin number, exact pin name, direction/type, exposed pad / EPAD);
   - Recommended land pattern (pad width/length/pitch, courtyard, body outline, pin-1 chamfer/dot, drill sizes & NPTH vs PTH, tolerance units `mm` vs `mil`);
   - Height (`Z`) for optional 3D model envelope and assembly clearance.

## 3. Build & Verify Custom Assets

1. **Snapshot** the project first if importing into an existing `.eprj3` (`checkpoint.mjs save`).
2. Follow `schematic-style-guide.md` for custom symbols: real vector graphics (parallel plates, multi-arc coils, standard diode/TVS triangles, circular NPTH rings with crosshairs—never bare undifferentiated rectangles), crisp 10-raw pin grid, pin names readable inside the body.
   - *Note (EasyEDA Pro V2 `.esym` `FONTSTYLE`)*: index `[10]` is `vAlign` (`0=TOP, 1=MIDDLE, 2=BOTTOM`) and `[11]` is `hAlign` (`0=LEFT, 1=CENTER, 2=RIGHT`).
3. Validate and build via `easyeda lib device validate` -> `easyeda lib device build` (or native `lceda-pro` library APIs).
4. **Mandatory Verification Table**: Present a complete `Pin # | Pin Name | Pad # | Datasheet Page` mapping table, confirm pin-1 alignment, confirm `Add into BOM` (`no` for mechanical/NPTH/DNP) and `Convert to PCB`, and verify rendered symbol/footprint PNGs before placing in the schematic.

## 4. Importing Existing KiCad Symbol / Footprint Libraries

When a component is missing from LCSC/EasyEDA libraries and the user (or vendor like SnapMagic/UltraLibrarian) supplies KiCad `.kicad_sym` / `.kicad_mod` files:
1. Prefer importing/converting the KiCad library over redrawing from scratch (via JLCEDA Pro `File -> Import -> KiCad` or `easyeda lib` conversion).
2. Always normalize symbol graphics and upright `Designator`/`Name` text to match `schematic-style-guide.md`.
3. Never blindly trust converted pads—still verify pad pitch, drill sizes (PTH vs NPTH), pin-1 orientation, solder mask expansion, and the full `Pin # | Pin Name | Pad # | Datasheet Page` mapping table against the manufacturer datasheet PDF.

