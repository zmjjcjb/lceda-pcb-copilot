---
name: pcb-layout
description: >-
  Focused JLCEDA Pro Stage-5 PCB layout, placement, ordered routing, trial
  tracking, and DFM/EMC convergence workflow: covers declarative constraint
  validation (pcb-plan.mjs), ELLIPSE pad workaround & offline multi-layer
  routing (pcb-route.mjs), MICU-style trial comparison & rollback
  (pcb-trials.mjs), offline 2D PCB SVG preview (pcb-render-svg.mjs), optional
  Freerouting/DeepPCB DSN-SES handoff, silkscreen, pour-rebuild reload trap,
  and DRC 0 convergence. Use for PCB-only layout or routing optimization.
---

# Stage-5 PCB Layout, Ordered Routing & Trial Optimization

Optimize placement, route incrementally with trial checkpoints, work around the `easyeda-agent v1.26.2` oblong `ELLIPSE` pad limit, and converge cleanly to **DRC 0**.

> **Hard Safety Rules**
> - Never edit concurrently with `easyeda` CLI and `lceda-pro` on the same open project. Save (`saved: true`) before switching tools.
> - **Never** call `easyeda pcb autoroute`, `import-autoroute`, or `lceda-pro` `startAutoRouting` unless the user explicitly asks in this conversation (pass `--user-requested "<用户原话>"`).
> - After creating a PCB or modifying DRC/stackup rules, always run `easyeda pcb save` → `easyeda doc reload` **before** `easyeda pcb pour-rebuild`, then reload again before final `pcb drc`.
> - Never overwrite raw `board.json` dump snapshots when normalizing `ELLIPSE` pads.

---

## 0. Choose PCB Quality Mode & Routing Method (Mandatory Reminder)

**Never silently skip `master` mode or pick a routing method without explaining speed/token trade-offs.** If `design-ir.json` `meta.pcbMode` or `meta.pcbRouteMode` is unset (or not confirmed in this session), present **both orthogonal axes** and ask before editing:

### Axis A — Quality / Craft Mode (`meta.pcbMode`)
| Mode | Goal | When to Choose |
|---|---|---|
| **`standard`（标准模式）** | Fast path to functional connectivity, basic DFM/EMC, and DRC 0 (still retains `pcb-route.mjs` aesthetic bias & `eprj3-audit.mjs`; no forced multi-round polish) | Quick bring-up prototype or user asks for fastest route to DRC 0 |
| **`master`（大师模式）** | Adds curated P0–P7 doctrine ([master-craftsmanship.md](./references/master-craftsmanship.md)), 6-dim `pcb-craft-score.mjs` scoring, `pcb-master` subagent polish, 20-second visual card, and `--craft` report/gate checks | Hand-soldering, display/production boards, contests, or when user cares about aesthetics & reworkability |

For `master` mode, also confirm the craft profile: `balanced` *(default)*, `hand-solder`, `smt-compact`, or `exam`.

### Axis B — Routing Execution Method (`meta.pcbRouteMode`)
| Method | Speed / Token | Floor / Ceiling | How It Runs |
|---|---|---|---|
| **`router`（布线器）** | **Fast, low token** | **High floor** (deterministic clearance), lower custom aesthetics | Batch-solve unrouted non-GND nets (`pcb-route.mjs solve` / `easyeda pcb route solve`), preview SVG, then `plan-apply` |
| **`hybrid`（混合，推荐）** | Medium-fast (~70–80% fewer tokens than `manual`) | **Balanced floor + high ceiling** | Hand-route/precision-route critical nets (~15–20%) & **lock** them first, then batch-route remaining nets via `pcb-route.mjs solve --skip-critical-from design-ir.json` |
| **`manual`（AI 手绘）** | **Slow, high token** | **Highest ceiling**, less predictable floor | AI plans corridors & writes `pcb track` / `pcb via` net-by-net; **requires** 2–3 attempt per-net stop-loss & offline `pcb route check` |

**Common combinations**: `standard` + `router` (fastest/cheapest bring-up) · `master` + `hybrid` (best daily default) · `master` + `manual` (showcase/exam boards, with stop-loss).

---

## 1. Snapshot, Baseline & Constraint Plan

1. **Start an optimization round** (automatically takes a baseline checkpoint outside `.eprj3` in sibling `.lceda-checkpoints/` and records baseline breaks/vias/length/blockers):
   ```bash
   # Standard + router (fast, low-token; prints reminder about master craft scoring in list/export-md)
   node <PLUGIN_DIR>/scripts/pcb-trials.mjs begin-round <projectDir> --mode standard --route-mode router --note "Initial layout & routing round"

   # Master + hybrid (tracks 6-dim craft score per trial; --mode master defaults to --profile balanced; add --no-craft to skip scoring)
   node <PLUGIN_DIR>/scripts/pcb-trials.mjs begin-round <projectDir> --mode master --route-mode hybrid --profile balanced --note "Master layout & routing round"
   ```
2. **Validate declarative PCB constraints** (if `design-ir.json` includes a `pcb` block):
   ```bash
   node <PLUGIN_DIR>/scripts/pcb-plan.mjs validate <projectDir>/design-ir.json
   node <PLUGIN_DIR>/scripts/pcb-plan.mjs emit <projectDir>/design-ir.json --out-cli <projectDir>/review/pcb-plan.ps1 --out-invoke <projectDir>/review/pcb-plan.js
   ```
3. **Run deep deterministic PCB audit & inspect ratsnest SVG**:
   ```bash
   node <PLUGIN_DIR>/scripts/eprj3-audit.mjs <projectDir> --json --out <projectDir>/review/pcb-baseline-audit.json
   node <PLUGIN_DIR>/scripts/pcb-render-svg.mjs <projectDir> --ratsnest --highlight-file <projectDir>/review/pcb-baseline-audit.json --out <projectDir>/review/pcb-baseline.svg
   ```

---

## 2. Placement & Pre-Route Gate

1. Color power nets first: `easyeda pcb config net-color --role power`.
2. Establish in order: board outline + corner fillets → mounting holes → origin → mechanical/edge connectors (then `easyeda pcb lock`) → active ICs → decoupling caps (`≤ 2 mm` ideal, `≤ 3 mm` audit warning) → crystal (`≤ 5 mm` + guard ring) → buck hot-loop (same layer) → ESD/TVS directly at connectors → RF chain + full-layer keepout.
3. Run `easyeda pcb tidy` (review dry-run before `--apply`), then `easyeda pcb layout-lint`.
4. **Mandatory placement collision gate**: run `node <PLUGIN_DIR>/scripts/pcb-audit.mjs <projectDir> --json` (or against `review/board.json`) and confirm **0** `pcb.place.pad-overlap`, `pcb.place.pad-clearance`, `pcb.place.comp-overlap`, and `pcb.place.pad-crowding` findings before starting any routing.
5. Capture a fresh dump and verify pin escapes before committing copper:
   ```bash
   easyeda pcb dump --include-copper --out <projectDir>/review/board.json
   easyeda pcb routability --board <projectDir>/review/board.json --out <projectDir>/review/routability.json
   ```
   Fix any `trapped` pads by adjusting placement before routing.

---

## 3. Routing Order & Engine Decision Tree

Always route in strict priority order:
1. Declare differential pairs (`easyeda pcb diff-pair create ...`) before drawing any trace on them.
2. Fine-pitch MCU fanout (`easyeda pcb escape-plan` → `easyeda pcb fanout`, auto-locked).
3. Power trunks (`easyeda pcb route-critical` or `pcb route solve` / `pcb-route.mjs`, width `≥ 16–20 mil` for trunks; **do not** wrap a ring around QFN pins).
4. **GND strategy**: route GND **only** for (a) SMPS/LDO input/output cap local return loops and (b) crystal guard rings. Leave all other GND pads to short stub vias + copper pours / inner GND plane + stitching vias. Exclude GND during automated solving.
5. Differential pairs (match skew within spec, e.g. `≤ 50 mil` for USB; stop after 2 attempts and defer if blocked).
6. Remaining signals (incremental: only route nets in `Connection Error`; never wipe the whole board).

### Executing by `pcbRouteMode` (`router` / `hybrid` / `manual`)

- **`router`（布线器）**: Run `pcb-route.mjs solve` (or `normalize-board` + `easyeda pcb route solve` for single pairs), preview via `pcb-render-svg.mjs --plan`, then `plan-apply --dry-run` → apply.
- **`hybrid`（混合 — 关键网锁定 + 其余批量布）**:
  1. Route steps 1–5 (diff-pairs, fanout, power trunks, Buck hot-loop, decoupling, crystal, and any `pcb.criticalNets`) carefully using `route-critical` / `pcb route solve` / `pcb track` + `via`, then **lock** those nets' tracks/vias so `plan-apply` and rip-up never disturb them.
  2. Batch-route all remaining unrouted non-GND signals — `pcb-route.mjs solve` **preserves** locked copper/vias while filling any remaining same-net gaps. Pass `--allow-locked` together with `--reroute-all` only when replacing protected geometry is intentional. `--skip-critical-from` also protects declared `pcb.criticalNets` & `pcb.diffPairs`:
     ```bash
     node <PLUGIN_DIR>/scripts/pcb-route.mjs solve <projectDir> \
       --skip-critical-from <projectDir>/design-ir.json \
       --out <projectDir>/review/plan.json --step-mil 10
     ```
- **`manual`（AI 手绘 — 强制护栏）**:
  1. Remind the user up front that AI hand-routing is significantly slower and consumes more tokens than `router` / `hybrid`.
  2. **Per-net stop-loss (2–3 attempts)**: If a single net fails or causes new DRC clearance conflicts after 2–3 hand-route attempts, **stop** retrying blind coordinates — either adjust placement to open a channel or delegate that net to `pcb-route.mjs solve --nets <NET>` / `easyeda pcb route solve`.
  3. **Offline pre-check before writing**: Verify proposed polylines/vias with `easyeda pcb route check` (or `pcb-render-svg.mjs`) before committing bulk `pcb track` / `pcb via` edits, minimizing slow `save → reload → DRC` cycles.

### Choosing the Routing Engine

| Situation | Recommended Engine | Command |
|---|---|---|
| Single/few nets, no oblong `ELLIPSE` pads | `easyeda pcb route solve` (2L exact Go A*) | `easyeda pcb route solve --board board.json --from req.json` |
| Blocked by `exact clearance for ELLIPSE is unsupported` (`easyeda-agent v1.26.2`) | **`pcb-route.mjs normalize-board`** (wraps oblong `ELLIPSE` in strictly enclosing `OVAL`; keeps raw `board.json` untouched) → re-run `easyeda pcb route solve` | `node <PLUGIN_DIR>/scripts/pcb-route.mjs normalize-board board.json --out board.norm.json` |
| Many remaining nets (e.g. 10–60), 4L+ inner signal layers, or tight oblong `ELLIPSE` pads | **`pcb-route.mjs solve`** (zero-dep octilinear A* + PathFinder rip-up-and-reroute, native exact `ELLIPSE` SDF, multi-layer, emits `plan-apply` JSON) | `node <PLUGIN_DIR>/scripts/pcb-route.mjs solve <projectDir> --out plan.json --step-mil 10` |
| Dense 2L/4L whole-board rip-up & push-shove (**requires explicit user consent**) | **Freerouting 2.x** (local) or **DeepPCB** (cloud RL AI, JLCEDA extension) via Specctra DSN/SES | `easyeda pcb export-dsn` (re-injects keepouts!) → `pcb-route.mjs dsn-audit` → external router → `pcb-route.mjs ses-to-plan` (or `import-autoroute --user-requested "..."`) |
| Simple/loose board (**requires explicit user consent**) | Official JLCEDA autorouter (`--timeout` stop-loss) | `easyeda pcb autoroute --user-requested "<用户原话>"` |

### Previewing & Applying a `plan.json`

1. Preview proposed routes on top of the current PCB before mutating:
   ```bash
   node <PLUGIN_DIR>/scripts/pcb-render-svg.mjs <projectDir> --plan <projectDir>/review/plan.json --out <projectDir>/review/pcb-plan-preview.svg
   ```
2. Apply with per-net readback reconciliation (`--dry-run` first):
   ```bash
   easyeda pcb plan-apply --plan <projectDir>/review/plan.json --layer-map "0=1,1=2" --project-uuid <uuid> --dry-run
   easyeda pcb plan-apply --plan <projectDir>/review/plan.json --layer-map "0=1,1=2" --project-uuid <uuid>
   ```
   *(If `easyeda-agent` connector is offline, pass `--emit-invoke apply.js` to `pcb-route.mjs solve` and review carefully before invoking via `lceda-pro`.)*

---

## 4. MICU-Style Trial Tracking, Comparison & Rollback

After each tentative routing attempt, save → reload → DRC, then record a trial snapshot (`暂存试布`):

```bash
easyeda pcb save
easyeda doc reload
easyeda pcb drc --json > <projectDir>/review/drc-t1.json
node <PLUGIN_DIR>/scripts/pcb-trials.mjs record <projectDir> --label t1-astar --engine pcb-route --route-mode hybrid --status tentative --drc <projectDir>/review/drc-t1.json
```

Compare trials across the round (`本轮记录` — breaks, vias, total trace length, DRC/Blockers):
```bash
node <PLUGIN_DIR>/scripts/pcb-trials.mjs list <projectDir>
```

Adopt the winner, discard a dead end, or roll back the entire round (`撤销本轮`; dry-run by default, add `--confirm` to write):
```bash
node <PLUGIN_DIR>/scripts/pcb-trials.mjs adopt <projectDir> R1-T1 --confirm
node <PLUGIN_DIR>/scripts/pcb-trials.mjs discard <projectDir> R1-T2 --reason "excess vias"
node <PLUGIN_DIR>/scripts/pcb-trials.mjs rollback-round <projectDir> --confirm
```

---

## 5. Silkscreen, Pours & Final Stage-5 Gate

1. Add GND stitching vias (`easyeda pcb via-stitch` / `via-fence` around RF/switching zones).
2. Run `easyeda pcb silk-plan` to place non-overlapping designators off pads.
3. Run the **mandatory reload & pour sequence**:
   ```bash
   easyeda pcb save
   easyeda doc reload
   easyeda pcb pour-rebuild
   easyeda doc reload
   easyeda pcb drc --json
   easyeda pcb check --strict
   ```
4. Re-run `eprj3-audit.mjs <projectDir> --baseline <baseCheckpoint> --strict`, then close according to the chosen mode:
   - **`master` mode**: Evaluate craftsmanship beyond DRC 0 with `pcb-craft-score.mjs <projectDir> --profile balanced|hand-solder|smt-compact|exam` (see [master-craftsmanship.md](./references/master-craftsmanship.md) and the [pcb-master](../pcb-master/SKILL.md) skill / `pcb-master` subagent for deep polishing: `neckdown-plan`, `teardrop-plan` excluding RF/XTAL + repour, `beautify`, `silk-plan`). Inspect exported top/bottom PCB PNGs (`read_file`) against the 20-second visual inspection card, plus 3D STEP (`gemcad_viewer_file` when available).
   - **`standard` mode (mandatory exit reminder)**: Inspect exported top/bottom PCB PNGs (`read_file`) and 3D STEP, **and explicitly append a 1-line reminder** telling the user they can run a one-shot `pcb-craft-score.mjs` check or switch to `master` mode (`balanced` / `hand-solder` / `smt-compact` / `exam`) to polish routing aesthetics, hand-solderability, screw-head keepouts, and silkscreen before ordering.
5. **Studio Sync (when using `projects/` + HTML Studio)**: Save `audit/eprj3-audit.json` (and `audit/craft-score.json` in `master` mode), run `project-manager.mjs render-previews <project>` + `log-event --stage pcb`, and resolve any open user review pins from `check-annotations <project>` before closing Stage 5.
