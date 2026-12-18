# JLCPCB DFM & EMC Pre-Compliance Checklist

Use this checklist alongside `node scripts/eprj3-audit.mjs` and native JLCEDA Pro DRC during Stage 5/6 reviews (`pcb-review` and `fab-release`). Always confirm current fee tiers on JLCPCB's capabilities page before placing an order.

---

## 1. JLCPCB SMT & BOM Cost / Sourcing DFM

- [ ] **Basic vs Extended / Preferred Parts**: Count unique **Extended** (`扩展库`) parts—each triggers an extra reel-change fee in JLCPCB PCBA. Prefer **Basic** (`基础库`) or **Preferred Extended** equivalents for common resistors, capacitors, LEDs, transistors, and LDOs whenever specs match.
- [ ] **Single-Side vs Double-Side SMT**: Keep all SMT components on Top (`L1`) unless density genuinely demands both sides (double-side assembly adds stencil/setup cost).
- [ ] **Stock & `canPaster`**: Confirm every populated (`Add into BOM = yes`) line has live `stock` covering `buildQty × 1.2 + attrition`, an LCSC `C...` number, and `canPaster: true` (for PCBA).
- [ ] **DNP & Mechanical Exclusion**: Verify unpopulated options (`DNP`/`DNI`), test pads, fiducials, and mounting holes (`H1–H4`, `NPTH`) are set to `Add into BOM = no` so SMT quotes do not stall or overcharge.
- [ ] **Derating**: Ceramic caps rated `≥ 2×` steady-state DC voltage (account for X5R/X7R DC bias drop in 0402/0603); resistors `≥ 2×` steady power; inductors `Isat ≥ 1.5×` peak switching current.
- [ ] **Pin-1 & Polarity Check**: Verify PnP rotation offset and silkscreen pin-1 / cathode markers for diodes, LEDs, polarized caps, SOT-23/QFN/QFP/BGA ICs, and connectors.

---

## 2. PCB Fabrication Geometry (JLCPCB Baseline)

> Always check exact stackup rules in JLCEDA Pro DRC; heuristics below mirror common standard-tier defaults.

| Feature | 1–2 Layer Standard | 4–6 Layer Standard | Watch-Out |
|---|---|---|---|
| Min trace width / space | `5 mil / 5 mil` (prefer `≥ 6 mil` if room) | `3.5 mil / 3.5 mil` (prefer `≥ 5 mil` outside BGA) | `< 5 mil` on 2L or `< 3.5 mil` on 4L incurs higher precision cost |
| Min via drill / OD | `0.30 mm / 0.45 mm` (`~12 / 18 mil`) | `0.20 mm / 0.30 mm` (`~8 / 12 mil`, free on 4L+ `0.15 mm`? verify!) | Small drills (`≤ 0.25 mm`) on 2L add cost |
| Via-in-pad | Avoid on 2L (solder wicking); tent & pull out | POFV (epoxy filled & capped) often included on 6L+; verify on 4L | Confirm via covering option (tented vs plugged vs POFV) at checkout |
| Solder mask bridge | Green mask supports `0.4 mm` pitch IC best (`~0.1 mm` dam) | Same | White/black/matte masks require wider solder mask dams; check QFN/USB-C |
| Copper-to-edge | `≥ 0.3 mm` (`12 mil`) routed, `≥ 0.5 mm` V-cut | Same | Keep pours retracted from board outline and NPTH mounting holes |
| Silkscreen | Line width `≥ 0.15 mm` (`6 mil`), height `≥ 0.8 mm` (`32 mil`) | Same | Zero silkscreen over exposed SMD pads; never place refdes on test pads |
| Copper pours | `POURED == POUR` count; remove dead/floating islands | Same | Always run `save -> doc reload -> pour-rebuild` after editing rules |

---

## 3. EMC & Signal/Power Integrity Pre-Compliance

> Note: This is a pre-compliance layout inspection checklist, **not** certified lab EMC compliance or full-wave EM signoff.

- [ ] **Continuous Reference Plane**: High-speed clocks (SPI, SDIO, I2S, RMII, QSPI) and differential pairs (USB D+/D-, CAN, RS-485, Ethernet) route over an unbroken GND plane without crossing plane splits.
- [ ] **Decoupling Loop Area**: Each IC `VDD` pin has a `100 nF` cap within `≤ 2 mm`, sharing a short wide trace and a low-inductance via straight to the GND plane (avoid skinny daisy-chained traces or shared single vias for multiple caps).
- [ ] **Buck / Boost Hot Loop**: Keep `Cin -> high-side/low-side switch (or diode) -> GND -> Cin` minimal and on the **same layer**; keep the SW node compact (short, wide, away from sensitive analog/FB traces); route the `FB` divider close to the IC `FB` pin and away from the inductor.
- [ ] **Crystal Oscillator**: Place crystal `≤ 5 mm` from MCU OSC pins with matched load caps returning to a quiet local GND; avoid routing high-speed digital lines underneath; add GND guard ring + stitching vias where practical.
- [ ] **Differential Pairs**: Match impedance to the chosen JLCPCB stackup (e.g., USB `90 Ω`, Ethernet/PCIe `100 Ω`), keep pair spacing constant, match length/skew within interface spec, and place a GND return via beside any layer transition.
- [ ] **ESD / TVS Protection**: Place TVS diodes directly at external connectors (USB-C, UART, SWD, CAN, buttons), routing signal **through** the TVS pads into the IC (no long T-stubs), with a short wide via straight to GND/chassis.
- [ ] **RF / Antenna Zone**: Enforce full-layer `COPPER` + `VIA` keepout beneath chip/PCB/module antennas; keep `50 Ω` RF feed short, coplanar-grounded with dense stitching vias (`≤ λ/10`, typically `1.5–2 mm` pitch at `2.4 GHz`); keep matching components tight in-line.
- [ ] **GND Stitching Vias**: Stitch top and bottom GND pours around board perimeter, noisy switching blocks, and RF edges so no large ungrounded copper peninsulas radiate.
- [ ] **Split-Ground Caution**: Avoid splitting AGND/DGND planes unless specifically required by the ADC/codec datasheet; prefer a single solid GND plane with **physical partitioning** of noisy digital vs quiet analog sections.
