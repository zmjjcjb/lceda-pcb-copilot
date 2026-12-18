---
name: spice-sim
description: >-
  Three-tier SPICE circuit simulation and closed-loop component tuning for
  JLCEDA Pro designs: Tier 1 ngspice batch checks, Tier 2 LTspice 26.2+ MCP
  (.fra SMPS loop, active filters, op-amp stability, audio THD), and Tier 3
  optional NI Multisim handoff. Use when simulating, sizing, or tuning a
  power, analog, filter, or switching subcircuit before PCB layout.
---

# Three-Tier SPICE Verification & Tuning

Follow [spice-verification.md](../pcb-design-workflow/references/spice-verification.md) to validate critical subcircuits and close the loop back to standard in-stock LCSC E24/E96 parts.

## Tier Selection

- **Tier 1 — `ngspice` (`ngspice_con.exe -b` / `ngspice -b`)**: Fast checks for LDO/Buck feedback dividers, RC reset/debounce filters, LED current/power, ADC divider scaling, and basic MOSFET load switches.
- **Tier 2 — `LTspice 26.2+` MCP (`lceda-pcb-copilot_ltspice` / `ltspice`)**: Heavy analog, high-order active filters, op-amp stability, audio THD/FFT, and SMPS transient + `.fra` loop compensation (target `PM ≥ 45°`, `GM ≥ 10 dB`). Read `SCHEMATIC-REFERENCE.md` once before editing `.asc` files.
- **Tier 3 — `NI Multisim` (Optional)**: Interactive virtual oscilloscope/Bode/THD handoff **after** pre-validating a clean `.cir` in `ngspice` (no `.control` blocks; watch SPICE `M` = milli vs `meg` = megaohm, and avoid UTF-8 garbled `Âµ`). Dynamically probe `Circuit Design Suite 14.3`–`14.0` / Windows registry.

## Workflow

1. Save netlists, `.asc` schematics, `.meas` logs, and plots under `<project>/sim/`.
2. Check logs strictly for `Fatal error`, `singular matrix`, `no convergence`, `nan`, or `timestep too small`.
3. State **explicit modeling assumptions** (e.g., ideal switch vs ADI macro model, datasheet `Vf`, ESR/ESL) and never claim full-board EMC/thermal signoff from schematic SPICE alone.
4. If a spec fails, tune values to standard E24/E96 parts verified via zero-quota local libraries first (`standard-parts.json`, `easyeda lib search`, `lceda-pro lib_Device.search`), re-simulate, report before/after metrics, and sync final values back into the JLCEDA Pro schematic and `BOM_SPEC.md`.
