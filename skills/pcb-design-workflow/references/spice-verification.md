# Three-Tier SPICE Simulation & Verification Guide (Stage 4)

Use real SPICE simulations during Stage 4 to verify electrical behavior before PCB layout, providing closed-loop verification across both light digital/power checks and heavy analog/SMPS designs.

## 1. Three-Tier Solver Routing

| Tier | Engine & Path / Tool | Best Suited For | Automation Mode |
|---|---|---|---|
| **Tier 1 (Fast Subcircuits)** | `ngspice` (`ngspice_con.exe -b` on Windows, `ngspice -b` on Linux/macOS; optional `gemcad_power_and_spice_calc`) | Feedback dividers, RC reset/debounce, LED current & power, basic LDO/MOSFET switch checks | Full headless CLI closed-loop |
| **Tier 2 (Heavy Analog & SMPS Loop)** | **LTspice 26.2+**: `ltspice` MCP (`lceda-pcb-copilot_ltspice` in Antigravity, `ltspice-mcp-bridge.exe`) & optional `ltspice_run_simulation` (`LTspice.exe -b`) | SMPS buck/boost transient & `.fra` loop compensation (phase/gain margin), op-amp stability, high-order active filters, audio THD/FFT (`.four`), ADI/LTC vendor macro models | Full headless or GUI-attached MCP closed-loop |
| **Tier 3 (Interactive Virtual Lab)** | **NI Multisim** (optional; auto-probe `Circuit Design Suite 14.3`–`14.0` / Windows registry) | User interactive inspection with virtual oscilloscope, Bode Plotter, THD analyzer, parameter sweeps | Pre-check `.cir` in ngspice, launch Multisim for user F5 |

> Tip: If `ngspice_con.exe` is not on `PATH`, check `%USERPROFILE%\.agents\skills\multisim-spice\vendor\Spice64\bin\ngspice_con.exe` (when using the `multisim-spice` skill) or your local Ngspice installation directory.

## 2. Subcircuits & Metrics to Verify Before PCB Layout

| Subcircuit | Tier | Analysis | Pass Criteria to Check |
|---|---|---|---|
| LDO / Buck Feedback Divider & Ripple | Tier 1 / Tier 2 | `.op` / `.tran` | $V_{out}$ within tolerance, $I_{div}$ vs $I_{FB}$, startup monotonicity, $V_{pp}$ ripple |
| SMPS Loop Compensation (Type II/III) | **Tier 2 (LTspice)** | `.fra` / `.ac` | Crossover frequency $f_c$, phase margin ($\ge 45^\circ$), gain margin ($\ge 10\text{ dB}$) |
| High-Order Active Filter / Op-Amp | **Tier 2 (LTspice)** | `.ac` / `.tran` | $-3\text{ dB}$ cutoff, passband ripple, stopband attenuation, step overshoot / ringing |
| Audio Amplifier Stage | **Tier 2 (LTspice)** | `.tran` + `.four` / `.ac` | Clipping headroom, THD at rated power, bias stability, quiescent current |
| Power-On Reset / RC Delay / Debounce | Tier 1 | `.tran` | Reset pulse meets IC datasheet `t_RST` min (`datasheet_read` citation) |
| LED / Opto Current & ADC Divider | Tier 1 | `.op` / `.dc` | $I_{LED}$ & $P_R \le 0.5\cdot P_{rated}$; ADC input $\le V_{DD}+0.3\text{ V}$ |

## 3. LTspice MCP & Batch Usage Rules

1. **Using `ltspice` MCP (`ltspice-mcp-bridge.exe`)**:
   - Server name: `lceda-pcb-copilot_ltspice` in Antigravity, `ltspice` in Claude Code and Codex.
   - Supports both **GUI-ATTACHED** (live user window) and **BACKGROUND (HEADLESS)**.
   - Always check `SCHEMATIC-REFERENCE.md` **before** creating or editing `.asc` schematic files—either via MCP resource (`list_resources` / `read_resource` for `ltspice-ref:///SCHEMATIC-REFERENCE.md`) or via `list_ltspice_reference_docs` / `get_ltspice_reference` (they expose the exact same docs; do not call both for the same doc). Never guess `.asc` syntax.
   - After editing `.asc` (`set_design_content` replaces the entire file), call `get_schematic_netlist` + `get_design_content(include_issues=true)` to catch overlapping labels, dangling wires, unconnected pins, or overlapping text before `start_simulation`.
   - After `start_simulation`, poll `is_simulation_running`, then inspect `get_spice_log` + `get_raw_info` + `read_raw_waveforms` (small explicit `signals` list) or `export_raw_waveforms` (SQLite `db_path` for large datasets) to verify numeric `.meas` targets.
2. **Using `ltspice_run_simulation` (optional, from `cad` MCP plugin)**:
   - Ideal for rapid `.cir` batch verification (`-b -ascii` by default) with automatic `.meas` extraction from `.log` and waveform stats from `.raw`.
3. **Closed-Loop Tuning & Honest Assumptions**:
   - When a metric misses target (e.g., phase margin $< 45^\circ$ or $V_{out}$ off-spec), adjust R/C compensation or divider values to **standard in-stock LCSC E24/E96 parts**—check **zero-quota local libraries first** (`standard-parts.json`, `easyeda lib common list`, `easyeda lib search`, or `lceda-pro lib_Device.search`; only use `micu-knowledge` if needed for specialty/active parts or fallback, and set `MICU_CACHE_BYPASS=1` to bypass the 6h/24h cache for fresh stock).
   - Re-run SPICE, persist netlists and logs under `<project>/sim/` (so `pcb-auditor` can read them in Stage 6), and sync tuned values back to the JLCEDA Pro schematic before Stage 5.
   - Fail immediately on `Fatal error`, `singular matrix`, `no convergence`, `nan`, or `timestep too small`.
   - **Always state modeling assumptions explicitly** (e.g., ideal switch vs ADI macro model, datasheet $V_f$). Never claim full-board EMC/thermal signoff from schematic SPICE alone.
   - Optional waveform visualization: export `.wrdata` / CSV / SQLite and plot clean PNGs with Python `matplotlib`, then inspect with `read_file`.
4. **NI Multisim Interactive Handoff (When Requested, Windows)**:
   - Generate a clean SPICE netlist (no ngspice-only `.control` blocks; remember SPICE `M` = milli, use `meg` for Megaohm, and avoid UTF-8 garbled `Âµ` in place of `u`!), pre-validate with `ngspice_con.exe -b`, then probe and launch `multisim.exe` dynamically (do not hardcode a single version—some machines may contain empty/docs-only `Circuit Design Suite` folders alongside the active install):
     ```powershell
     $cands = @(
       "C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.3\multisim.exe",
       "C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.2\multisim.exe",
       "C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.1\multisim.exe",
       "C:\Program Files (x86)\National Instruments\Circuit Design Suite 14.0\multisim.exe",
       "D:\Program Files (x86)\National Instruments\Circuit Design Suite 14.3\multisim.exe",
       "D:\Program Files (x86)\National Instruments\Circuit Design Suite 14.0\multisim.exe"
     )
     $exe = $cands | Where-Object { Test-Path $_ } | Select-Object -First 1
     if (-not $exe) {
       $exe = Get-ChildItem "HKLM:\SOFTWARE\WOW6432Node\National Instruments\Circuit Design Suite" -ErrorAction SilentlyContinue |
         Sort-Object PSChildName -Descending | ForEach-Object {
           $dir = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).InstallDir
           if ($dir) { Join-Path $dir "multisim.exe" }
         } | Where-Object { Test-Path $_ } | Select-Object -First 1
     }
     if ($exe) { Start-Process $exe -ArgumentList "`"<path>\circuit.cir`"" } else { Write-Error "multisim.exe not found" }
     ```
   - Remind the user to press **F5** inside Multisim to run interactive instruments.
