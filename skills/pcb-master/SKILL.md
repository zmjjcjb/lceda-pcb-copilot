---
name: pcb-master
description: >-
  Master-grade PCB layout, routing aesthetics, and solderability workflow for
  JLCEDA Pro: elevates boards beyond DRC 0 using four craft profiles (balanced,
  hand-solder, smt-compact, exam), the curated master-craftsmanship handbook
  (Hartley/Phil's Lab/Bogatin/IPC-7351/JLCEDA), the 6-dimension quantitative
  scorer (pcb-craft-score.mjs), aesthetic-biased offline routing, and the
  pcb-master specialist subagent. Use when the user asks to make a PCB look
  clean/professional, easier to hand-solder/rework, follow senior hardware
  engineer habits, or score/review PCB craftsmanship.
---

# PCB Master — Craftsmanship, Aesthetics & Solderability

Elevate a JLCEDA Pro PCB from **"DRC 0 / barely works"** to **senior-engineer craftsmanship**: low-inductance return paths, easy hand-soldering & rework, intuitive human ergonomics, and clean "5-second test" visuals.

This skill powers **`master`（大师模式）**, distinct from **`standard`（标准模式）** (fast path to DRC 0). It is **orthogonal** to the routing execution method `meta.pcbRouteMode` (`router` / `hybrid` / `manual`): `master` + `hybrid` (hand-route & lock critical nets, batch-route the rest, then polish) is the recommended daily default; `master` + `manual` maximizes aesthetics at higher time/token cost (always enforce the 2–3 attempt per-net stop-loss). Users can switch from `standard` to `master` at any time, including a one-shot `pcb-craft-score.mjs` check right before ordering.

> **Honest Scope**: This skill combines deterministic geometry scoring (`pcb-craft-score.mjs`), curated domain doctrine ([master-craftsmanship.md](../pcb-layout/references/master-craftsmanship.md)), aesthetic-biased routing (`pcb-route.mjs`), and the dedicated `pcb-master` specialist subagent ([agents/pcb-master.md](../../agents/pcb-master.md)). It does **not** replace native JLCEDA Pro DRC or the strictly read-only `pcb-auditor` release gate.

## 1. Choose a Craft Profile

Ask the user (or infer from project context) which profile governs the scoring weights and thresholds:
- `balanced` *(default)*: prototype / JLCPCB SMT with occasional hand rework (`≥ 0.5 mm` tall-to-tiny, `≥ 28 mil` silkscreen).
- `hand-solder`: manual soldering iron / hot-plate / contest debugging (`≥ 0603` preferred, `≥ 1.0 mm` tall-to-tiny, strict thermal relief, strong single-side SMT penalty).
- `smt-compact`: dense production PCBA (`0402`/`0201` allowed, double-side SMT allowed, tighter spacing).
- `exam`: JLCEDA layout exam / strict rubric (`≥ 45 mil` silkscreen, top-only SMT, stricter 90° bend penalty, teardrops + repour).

## 2. Run the 6-Dimension Craft Score & Overlay

```bash
node <PLUGIN_DIR>/scripts/pcb-craft-score.mjs <projectDir> \
  --profile hand-solder \
  --out <projectDir>/review/craft-score.md

node <PLUGIN_DIR>/scripts/pcb-craft-score.mjs <projectDir> \
  --profile hand-solder --json \
  --out <projectDir>/review/craft-score.json

node <PLUGIN_DIR>/scripts/pcb-render-svg.mjs <projectDir> \
  --ratsnest \
  --highlight-file <projectDir>/review/craft-score.json \
  --out <projectDir>/review/pcb-craft-overlay.svg
```

- Hard DRC/audit blockers (`unrouted`, `pad-overlap`, `out-of-bounds`, `unpoured`) are **never** masked by a high craft score; they populate `blocking[]` and force `effectiveGrade = F (BLOCKED)`.
- The 6 scored dimensions are: `routing` (5-second pad exits, 45° bends, anti-staircase, detour ratio, via count, neckdown, adjacent-pad bridge), `returnPath` (2L bottom GND slicing, 4L plane, companion GND return vias, decoupling/crystal/diff-pair), `solderability` (single-side SMT, package size, thermal relief, tombstoning width symmetry, tall-to-tiny gaps, trace under passive, via tenting), `placement` (90° rotations, orientation consistency, screw-head keepout, MLCC edge flex orientation, rounded corners), `viaDiscipline` (`≤ 3` via specs, spacing, annular/drill), and `silkscreen` (`0°/90°` 2-orientation, uniform height, off pads/vias/bodies, board version, functional labels).

## 3. Delegate Deep Critique or Polish to `pcb-master`

When optimizing a real board, read [master-craftsmanship.md](../pcb-layout/references/master-craftsmanship.md) and invoke the `pcb-master` subagent (or execute its iterative loop directly):
1. `pcb-trials.mjs begin-round <projectDir> --mode master --route-mode <router|hybrid|manual> --profile <profile> --note "Master polish round"`
2. Fix hard blockers and `P0 → P6` before `P7` cosmetics (consult the 7 conflict resolutions in `master-craftsmanship.md` §1).
3. When using `easyeda-agent`, pair `pcb-craft-score.mjs` with `easyeda pcb layout-score --all`, `pcb check`, `neckdown-plan`, `teardrop-plan` (exclude RF/XTAL, then repour!), `beautify`, `via-stitch`, and `silk-plan`.
4. When routing via `pcb-route.mjs solve`, note it enables H/V orthogonal layer bias, 2L bottom-GND protection, bend/staircase-jog penalties, and straight centerline rectangular SMD pad exits by default (override with `--no-prefer-hv` / `--no-protect-bottom` only if needed).
5. Record each attempt with `pcb-trials.mjs record <projectDir> --label <tag> --mode master --route-mode <router|hybrid|manual> --profile <profile> --drc <drc.json>` so `list` compares `breaks`, `vias`, `lengthMm`, `DRC`, and `craftScore` side by side.
6. Run the **20-Second Master Visual Inspection Card** (`master-craftsmanship.md` §8) on exported top/bottom PCB PNGs via `read_file`.
7. Inject `--craft <projectDir>/review/craft-score.json` into `generate-reports.mjs` and `release-gate.mjs` so the design report and release manifest capture the final grade and remaining trade-offs, then hand off to read-only `pcb-auditor` before fabrication.
