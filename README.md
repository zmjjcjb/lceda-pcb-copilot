<div align="center">

<img src="assets/logo.svg" alt="JLCEDA Pro PCB Copilot Logo" width="96" height="96" />

# JLCEDA Pro PCB Copilot (`lceda-pcb-copilot`)

**面向嘉立创 EDA 专业版（JLCEDA Pro V4）的开源 AI PCB 设计工作区与插件（Antigravity / Claude Code / Codex / Cursor）**

[![Version](https://img.shields.io/badge/version-2.2.1-0ea5e9.svg)](plugin.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](LICENSE)
[![MCP Tools](https://img.shields.io/badge/MCP-3_servers_%7C_29_tools-6366f1.svg)](#mcp-兼容性说明为什么需要短键名与桥接)
[![Skills](https://img.shields.io/badge/skills-9_modular-8b5cf6.svg)](#模块化-skill-一览)
[![Zero Deps](https://img.shields.io/badge/deps-0_npm_packages_(Node_20%2B)-14b8a6.svg)](#前置依赖)

**[3 分钟快速上手（5 步图文版 Quick Start）→](docs/QUICK_START.md)**

[效果一览](#效果一览动态演示实拍界面与真实工程产出) · [离线监督工作台](#离线-html-监督工作台pcb-copilot-studio) · [六阶段工作流](#六阶段工作流) · [PCB 双轴模式](#pcb-双轴模式质量轴--布线画法轴必须主动提醒) · [快速开始](#快速开始windows) · [目录结构](#目录结构)

</div>

<p align="center">
  <img src="docs/images/promo-cover.jpg" alt="JLCEDA Pro PCB Copilot v2.0 宣传主视觉" width="96%" />
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/demo-sch-assembly.gif" alt="新版零遮挡原理图四模块 3D 拆解磁吸合体与 Before/After 对比" width="100%" /><br/>
      <sub><b>模块化原理图 3D 拆解合体 & Before/After 重绘</b> · A4 蓝灰虚线四分区、原生 <code>.esch2</code> 零叠字</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/demo-pcb-3d-stack.gif" alt="4 层 PCB 真 3D 等轴爆炸视图与 3V3 网络高亮" width="100%" /><br/>
      <sub><b>4 层 PCB 立体爆炸透视 & 离线寻路</b> · 零 npm 依赖多层 A*、原生精确 <code>ELLIPSE</code> 焊盘避让</sub>
    </td>
  </tr>
</table>

---

## 效果一览（动态演示、实拍界面与真实工程产出）

> 以下所有动图、截图与渲染图均由本仓库内置脚本、`PCB Copilot Studio v2.0`、LTspice 26.2 与嘉立创 EDA 专业版 V4.1 真实工程产出。

### 1. 阶段确认闸门、供电树折算与手册页码取证

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/studio-confirm.png" alt="Stage 1 确认闸门与 PCB 双轴选择" width="100%" /><br/>
      <sub><b>Stage 1 确认闸门</b>：可视化选择 PCB 质量轴（<code>standard</code> / <code>master</code> + 4 档画像）与布线画法轴（<code>router</code> / <code>hybrid</code> / <code>manual</code>）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/studio-bom-candidates.png" alt="供电树折算与核心器件候选对比" width="100%" /><br/>
      <sub><b>供电树自底向上折算 + 候选对比卡</b>：实时计算损耗与余量，展示立创 C 号、实时库存与选型依据</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>展开查看：离线工程大厅 & 浏览器内置 PDF 数据手册原页弹窗（<code>#page=N</code>）</b></summary>
<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/studio-hub.png" alt="PCB Copilot Studio 工程大厅" width="100%" /><br/>
      <sub><b>PCB Copilot Studio v2.0 工程大厅</b>：集中管理本地 <code>projects/</code> 多板工程，零外网 CDN</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/studio-pdf-modal.png" alt="SY8088AAC 数据手册第 2 页弹窗预览" width="100%" /><br/>
      <sub><b>离线 PDF 手册原页直达</b>：点击 <code>查看手册 P.2</code> 直接在弹窗内定位本地 PDF 引脚图与公式</sub>
    </td>
  </tr>
</table>
</details>

### 2. 原理图美化 Before / After 对比 & 新版零遮挡原生原理图

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/sch-before.png" alt="原理图优化前" width="100%" /><br/>
      <sub><b>优化前</b>：AI 零散布局、矩形占位符号、无分区框、未标 NC、文本与导线遮挡</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/sch-after.png" alt="原理图优化后" width="100%" /><br/>
      <sub><b>优化后</b>：A4 蓝灰虚线四分区、标准电路符号、绿色 NC 标全、T 节点自动拆线、<code>eprj3-audit</code> 0 Blocker / 0 Warning</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/studio-sch-p1.png" alt="P1 系统框图离线矢量预览" width="100%" /><br/>
      <sub><b>P1 系统框图（<code>design-ir.json</code> 自动编译）</b>：多行自适应标签防贴边、滚轮缩放与草稿水印切换</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/esp32-sch-native.png" alt="ESP32-C3 记录仪原生原理图" width="100%" /><br/>
      <sub><b>ESP32-C3 温湿度记录仪原生原理图（27 器件）</b>：内置 <code>sch.netlabel.duplicate</code> 阻断防重影，四区清晰零叠字</sub>
    </td>
  </tr>
</table>

### 3. 三层 SPICE 仿真闭环 & 离线 PCB 分层 / 网络高亮

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/demo-spice-live.gif" alt="LTspice 26.2 5V 转 3.3V 瞬态与 EN 延时实测波形动图" width="100%" /><br/>
      <sub><b>Stage 4 LTspice 26.2 瞬态验证</b>：350 mA Wi-Fi TX 突跌 <code>3.178 V &gt; 3.00 V</code>、EN 复位延时 <code>2.45 ms</code> 全项达标</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/studio-pcb-net.png" alt="离线 2D PCB 矢量预览与 3V3 网络高亮" width="100%" /><br/>
      <sub><b>离线 2D PCB 矢量预览</b>：支持全层 / 顶层 / 底层 / 内层 / 丝印过滤、飞线开关与 <code>3V3</code> 单网高亮</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>展开查看：LTspice 26.2 原始高分辨率仿真报告图</b></summary>
<p align="center">
  <img src="docs/images/spice-buck-en.png" alt="LTspice 5V 转 3.3V 同步降压瞬态与 EN 复位验证原图" width="90%" /><br/>
  <sub>包含主电源轨、350 mA 突发瞬间局部放大与动态负载电流激励实测结果</sub>
</p>
</details>

### 4. PCB 大师 6 维工艺评分 & 副屏落针实改闭环

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/studio-craft-score.png" alt="PCB 大师 6 维工艺评分" width="100%" /><br/>
      <sub><b>PCB 大师 6 维定量评分（94.2 / 100 · A 级）</b>：覆盖走线美学、回流、焊接友好、布局、过孔与丝印，支持 4 档画像切换</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/demo-pin-fix.gif" alt="网页 3D 落针批注与 AI 实改原生 .epcb2 动图" width="100%" /><br/>
      <sub><b>副屏落针审图闭环</b>：网页落针留批注（不改源文件）→ AI 实改原生 <code>.epcb2</code> 挪移 J1 丝印 → 丝印 100/100，总分 <code>94.2 → 94.5 A</code></sub>
    </td>
  </tr>
</table>

<details>
<summary><b>展开查看：修改完成后的 Studio 审图闭环高清原图</b></summary>
<p align="center">
  <img src="docs/images/studio-pin-resolved.png" alt="网页点选落针批注与 AI 闭环修改高清截图" width="92%" />
</p>
</details>

### 5. 双示例板 3D 实物渲染与门禁交付（2 层新建 & 4 层成熟验证）

<p align="center">
  <img src="docs/images/demo-dual-3d.gif" alt="双示例板 WebGPU 3D 旋转展示与交付产物" width="92%" /><br/>
  <sub><b>双板 WebGPU 真实 3D 成品预览</b> · 过门禁才放行 <code>exports/verified/</code>（Gerber / BOM / PnP / STEP / 4 份确定性报告 / 离线 HTML 快照）</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/esp32-3d-hero.png" alt="ESP32-C3 温湿度记录仪 2L 3D 渲染" width="100%" /><br/>
      <sub><b>ESP32-C3 温湿度记录仪（2L · 50×35 mm）</b>：USB-C + SY8088AAC + SHT30 + OLED 排母（<code>hand-solder</code> + <code>hybrid</code>）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/carrier-3d-iso.png" alt="nRF52840 无线 DAPLink 4L 载板 3D 渲染" width="100%" /><br/>
      <sub><b>nRF52840 DAPLink 载板（4L · 26.4×44 mm）</b>：87 颗地孔、0 Blocker / 0 Warning、94.5 分通过门禁放行 <code>exports/verified/</code></sub>
    </td>
  </tr>
</table>

---

## 简介

`lceda-pcb-copilot` 将 **选型取证、原理图绘制、三层 SPICE 闭环仿真、有序 PCB 布局布线、严格只读审计与生产文件导出** 整合为一套 **零外部 npm 依赖（Node.js 20+）** 的硬件设计工作区与插件包。

从 **v2.0.0** 开始，支持两种无缝兼容的使用形态（借鉴 [PPT Master](https://github.com/hugohe3/ppt-master) 的开箱即用工作区理念）：

1. **方式 A — 直接打开本文件夹画板子（推荐）**：`git clone` 或下载 ZIP 后，用 **Antigravity / Claude Code / Codex / Cursor / Windsurf / Trae** 直接打开本目录（根目录 `AGENTS.md` 与 `CLAUDE.md` 自动生效）。所有板子工程统一存放在 [`projects/`](projects/README.md)（已 `.gitignore`，不污染 Git），嘉立创原生 `.eprj3` 严格隔离在 `eda/<slug>/` 内；双击 `open-studio.cmd` 或由 AI 启动 **离线 HTML 监督工作台（PCB Copilot Studio）**，在浏览器里实时监督进度、点击确认、缩放看图与落针留批注。
2. **方式 B — 全局安装为插件 / Skill（兼容 v1.x）**：运行 `.\install.ps1` 安装为 Antigravity 原生插件，并一键 SHA-256 同步 9 个模块化 Skill 与 2 个子代理到 Claude Code / Codex；在任意外部硬件目录中同样可调用全部脚本与 Studio。

### 离线 HTML 监督工作台（PCB Copilot Studio）

零 npm 依赖、零外网 CDN、仅监听 `127.0.0.1`、单实例锁防重复启动（支持 SSE 实时推送）：

- **工程大厅**：集中浏览 `projects/` 下所有板子（阶段进度条、待确认/批注徽章、Blocker、工艺分），支持一键新建工程，并可直接以只读模式打开 `examples/` 中的 `carrier-v2` 示例体验。
- **待我确认（Confirm Gate）**：可视化选择 Stage 1 的 **PCB 双轴模式**（`standard`/`master` + 4 档画像、`router`/`hybrid`/`manual`）与原理图画法，或批准 Stage 2 BOM / 授权「先画初版」。决定写入 `studio/confirm.json`，**网页绝不直接改动 `.eprj3` 或 `design-ir.json`**。
- **方案与 BOM**：自底向上供电树折算表（含余量/损耗）、BOM（立创 C 号/库存/档位/替代料）、板载/板外模块卡片与延后项账本。
- **原理图 & PCB 矢量预览 + 点选批注**：支持滚轮缩放/拖拽平移、第 1 页系统框图与 `.esch2` 多页切换、草稿水印、PCB 分层过滤（全部/顶/底/内/丝印）、飞线、网络高亮、审计/工艺扣分叠加，以及**点击图面落针留批注**（`studio/annotations.jsonl`）。
- **审查、试布、报告与导出**：一键触发 `eprj3-audit.mjs` + 6 维大师工艺分查看、试布台账对比、安全 Markdown 阅读 `BOM_SPEC.md` / `docs/01~04-*.md` / SPICE 日志，以及下载 `exports/draft/` & `exports/verified/` 产物。
- **单文件离线 HTML 快照**：运行 `export-html` 可将整个工程状态、SVG 与报告打包成单个只读 `.html` 文件，脱离服务直接双击 `file://` 分享或归档。

### 六阶段工作流

1. **Stage 1 — 需求澄清（检查点 1）**：缺失供电、电流、接口、尺寸、叠层或主控约束时先结构化提问，不臆造规格；**同时必须主动告知并确认 PCB 双轴选择**——质量轴 `meta.pcbMode`（`standard` vs `master` 及 4 档画像）与布线画法轴 `meta.pcbRouteMode`（`router` 布线器 / `hybrid` 混合 / `manual` AI 手绘，含耗时与 token 差异）。
2. **Stage 2 — 架构与 BOM 选型（检查点 2）**：阻容/LED/排针优先走零配额本地库（`easyeda blocks`、`standard-parts.json`、`easyeda lib common list`、`lceda-pro`）；有源 IC 使用 `micu-knowledge` 批量查手册并附 `documentId` + 页码，落盘 `<project>/BOM_SPEC.md` 后等待用户确认。
3. **Stage 3 — 模块化原理图与视觉复核**：按功能分区绘制，执行 `sch check` / `bridge-check` / `sch zone-arrange`、`easyeda sch save` → `doc reload` → 回读，导出高清 PNG 复核。
4. **Stage 4 — 三层 SPICE 闭环仿真**：
   - **Tier 1（快速子电路）**：`ngspice`（`ngspice_con.exe -b`）验证分压、RC 复位/滤波、LED 限流、MOS 开关等。
   - **Tier 2（重模拟 / 开关电源环路）**：**LTspice 26.2+**（官方 `ltspice-mcp-bridge.exe` MCP，支持 `.fra` 环路补偿、高阶有源滤波、运放稳定性、音频 THD/FFT 与 ADI/LTC 宏模型）。
   - **Tier 3（可选交互虚拟仪器）**：**NI Multisim**（Windows 下自动探测 `14.3`–`14.0` 与注册表路径，`ngspice` 预检通过后打开 `.cir`）。
5. **Stage 5 — PCB 布局、有序布线、铺铜与 DRC 0**：差分对声明 → fanout → 电源干线 + GND 铺铜/缝合孔 → 差分对 → 普通信号；强调改规则/新建 PCB 后**先 `doc reload` 再 `pcb pour-rebuild`**；默认禁用官方自动布线，除非用户明确要求。支持 **质量轴 × 布线画法轴** 自由组合（见下表）。
6. **Stage 6 — 确定性检查、独立只读审计与交付导出**：先运行 `scripts/eprj3-audit.mjs`（原理图几何/NC/T 节点/BOM/SCH↔PCB/DFM/EMC）并落盘 `BOM_SPEC.md`、网表、SPICE 日志、`layout-lint`/`drc` JSON 与 PNG（`master` 模式附加 `pcb-craft-score.mjs` 评分并传入 `generate-reports.mjs` 与 `release-gate.mjs`），再交由严格只读子代理 `pcb-auditor` 审查；导出 `.epro2`/`.eprj3`、Gerber、BOM、PnP、PDF 与 STEP，并用 `scripts/epro2-verify.mjs` 验证归档完整性及重导入回读。

### PCB 双轴模式（质量轴 × 布线画法轴，必须主动提醒）

对应原理图的 `qualityTier`（质量档）与 `drawMode`（画法），PCB 同样拆分为**两个正交维度**。Agent **不会**静默跳过大师模式或隐瞒耗时/token 差异：在 **Stage 1 澄清**、**Stage 5 进出**（未设置时进入前先问；标准模式 DRC 0 完成后 1 行提示）以及 **Stage 6 审查/下单前**三个检查点均会主动提醒，且 `design-ledger.mjs` / `pcb-trials.mjs` / `release-gate.mjs` 会输出对应的非阻断提醒。

**轴 A — 质量/工艺轴（`meta.pcbMode`）**

| 模式 | 定位 | 启用内容 |
|---|---|---|
| **`standard`（标准模式）** | 快速跑通连通性、基础 DFM/EMC 与 DRC 0 | 保留 `pcb-route.mjs` 轻度美观偏置与 `eprj3-audit.mjs`；不强制多轮大师抛光，完成后提示可随时一键评分/切换 |
| **`master`（大师模式）** | 超越 DRC 0，兼顾回流路径、美观、人体工学与焊接友好 | 按 4 档画像（`balanced` 默认 / `hand-solder` / `smt-compact` / `exam`）启用 `master-craftsmanship.md`、`pcb-craft-score.mjs` 6 维评分、`pcb-trials.mjs --mode master`、`pcb-master` 子代理抛光、20 秒视觉卡及发布门禁 `--craft` 检查（`< 80` 软提醒，`blocked` 或 `--strict-craft` 硬阻断） |

**轴 B — 布线画法轴（`meta.pcbRouteMode`）**

| 画法 | 速度 / Token | 下限 / 上限 | 执行方式与护栏 |
|---|---|---|---|
| **`router`（布线器）** | **快、极省 token** | **下限高** | `pcb-route.mjs solve`（或 `normalize-board` + `easyeda pcb route solve`）批量求解，SVG 预览后 `plan-apply` 回读对账 |
| **`hybrid`（混合，推荐）** | 中等偏快（较手绘省 ~70–80% token） | **兼顾下限与上限** | 关键网（电源干线、Buck 热回路、去耦、晶振、差分对、`pcb.criticalNets`）先精控/手绘并**锁定**，其余普通网走 `pcb-route.mjs solve --skip-critical-from design-ir.json`（保留已锁铜皮/过孔，同时补齐同网断点） |
| **`manual`（AI 手绘）** | **慢、耗 token** | **上限最高** | 逐网/逐段规划 `pcb track` / `pcb via`；**强制单网 2–3 次止损**（回布局或转交求解器）并先做 `pcb route check` 离线复验 |

> 常见搭配：`standard` + `router`（最快最省验证板） · `master` + `hybrid`（日常主力推荐） · `master` + `manual`（比赛/展示板，带止损）。

### 模块化 Skill 一览

除全流程总编排外，单环节任务可直接按需加载独立小 Skill（节省上下文，均由 `sync-multi-agent.ps1` 自动同步到 Claude Code 与 Codex）：

| Skill | 适用场景 |
|---|---|
| `pcb-design-workflow` | 端到端六阶段主流程编排 |
| `pcb-layout` | Stage 5 PCB 布局、有序布线、`ELLIPSE` 焊盘绕过、试布台账/回滚与离线 SVG 预览 |
| `pcb-master` | PCB 大师级工艺评审与抛光（4 档画像、6 维 `pcb-craft-score.mjs`、工艺手册与 `pcb-master` 专职子代理） |
| `pcb-review` | 只读设计审查（`eprj3-audit.mjs` + DFM/EMC + `pcb-auditor`） |
| `pcb-studio` | v2.0 `projects/` 工程管理、离线 HTML 监督工作台启停、确认回读、批注处理与快照导出 |
| `sch-beautify` | 现有/AI 原理图美化重组（快照 + `sch-beautify.mjs` + 8 项 PNG 门禁） |
| `spice-sim` | 三层 SPICE 仿真与闭环调参（`ngspice` / LTspice MCP / Multisim） |
| `datasheet-to-lib` | 从 PDF 手册/尺寸图取证建库（Symbol/Footprint/Device/3D）与 CBB 复用 |
| `fab-release` | 嘉立创打板前发布门禁（快照、严格审计、导出与 `.epro2` 回读验证） |

### 核心工程架构（`design-ir.json` 驱动）

```text
design-ir.json（单一真源：需求/状态机/模块/供电树/BOM/延后项/参数溯源）
   ├── design-ledger.mjs     → 脏状态失效、供电树自底向上折算、供应链 KPI、旧图解读取证
   ├── sch-render-svg.mjs    → 第 1 页「系统框图」编译 + 离线 .esch2→SVG 渲染（草稿水印 & 高亮）
   ├── sch-beautify.mjs      → 蓝灰虚线分区 + decouplingBanks/arrays 批量排版 + T 节点自动拆线
   ├── pcb-plan.mjs          → PCB 叠层/规则/差分对/禁布区/地孔声明式校验与命令编译
   ├── pcb-route.mjs         → ELLIPSE 焊盘保守规范化 + 离线多层 A* 寻路 + DSN/SES 桥接
   ├── pcb-trials.mjs        → 对标 MICU「本轮记录」的暂存试布、指标对比、采用与撤销本轮
   ├── pcb-render-svg.mjs    → 离线 2D PCB→SVG 渲染（分层/飞线/方案叠加/网络高亮/审计标注）
   ├── eprj3-audit.mjs       → 确定性静态审查（原理图 + 深度 PCB 连通/DFM/EMC）+ --baseline Diff
   ├── generate-reports.mjs  → 四份交付文档（引擎填数字，AI 仅写 AI_NARRATIVE 文字槽）
   └── release-gate.mjs      → draft/ 与 verified/ 双层发布门禁 + SHA-256 清单 + 可选 Webhook
```

### 内置工程工具脚本（零外部 npm 依赖，Node.js 20+）

| 脚本 | 用途 | 示例 |
|---|---|---|
| `scripts/project-manager.mjs` | v2.0 工作区工程管理（`init` / `import-sources` / `import-eda` / `list` / `info` / `validate` / `log-event` / `render-previews` / `check-annotations` / `resolve-annotation` / `request-confirm` / `check-confirm`） | `node scripts/project-manager.mjs init stm32_car --layers 4` |
| `scripts/studio-server.mjs` | 零依赖离线 HTML 监督工作台（`127.0.0.1` + SSE + 单实例锁 + `--daemon` / `--wait-confirm` / `--status` / `--shutdown` / `export-html`），前端位于 `scripts/studio-ui/` | `node scripts/studio-server.mjs projects/<proj> --daemon` |
| `scripts/design-ledger.mjs` | `design-ir.json` 状态机与脏失效、供电树折算、供应链 KPI、延后项账本、旧图解读反查漏提器件 | `node scripts/design-ledger.mjs power-tree design-ir.json` |
| `scripts/sch-render-svg.mjs` | 离线 `.esch2`→SVG 渲染（含 `草稿 · 未通过审核门` 水印与审计高亮）及第 1 页 `系统框图` 编译 | `node scripts/sch-render-svg.mjs system-diagram design-ir.json --out page1.svg --emit-invoke page1.js` |
| `scripts/generate-reports.mjs` | 生成 4 份确定性报告（选型依据 / 计算过程 / 可靠性与风险 / 设计报告），重跑保留 `AI_NARRATIVE` 文字槽 | `node scripts/generate-reports.mjs design-ir.json --audit audit.json --sim-dir sim --out-dir docs` |
| `scripts/release-gate.mjs` | `draft/` vs `verified/` 双层发布门禁（存在 Blocker / 过流 / 阻断延后项 / `craft.blocked` 时拒绝晋级 `verified/`；支持 `--craft` / `--min-craft-score` / `--strict-craft` 与可选飞书 Webhook；未附 `--craft` 时输出标准模式提醒） | `node scripts/release-gate.mjs --tier verified --out release --ir design-ir.json --audit audit.json --craft craft-score.json --artifacts ...` |
| `scripts/checkpoint.mjs` | 完整源码快照与回滚（存于 `.eprj3` 同级 `.lceda-checkpoints/`，恢复前自动留 `pre-restore`） | `node scripts/checkpoint.mjs save <proj> --label pre-stage3` |
| `scripts/epro2-verify.mjs` | `.epro2`/`.epro` ZIP CRC-32、图纸/PCB 计数、`title` 偏差与 `APP_PROJECT_DIR` 检查；可生成回读导入 JS | `node scripts/epro2-verify.mjs board.epro2 --require-pcb --emit-invoke rt.js` |
| `scripts/eprj3-audit.mjs` | 确定性 `.eprj3`/`.esch2`/`.epcb2` 静态审查器（穿本体、压线/压框、标题栏避让、T 节点、悬空脚/NC、SCH↔PCB、DFM/EMC、Gerber）+ `--baseline` 语义 Diff（`new` vs `preexisting`、断网/换件引脚变化、冻结约束） | `node scripts/eprj3-audit.mjs <proj> --baseline <old> --frozen footprints,interfaces --strict` |
| `scripts/sch-beautify.mjs` | 原理图美化 JSON 校验、`decouplingBanks`/`arrays` 批量排版、自动 T 节点拆线与 JLCEDA Pro 4.1 `invoke` JS 生成器 | `node scripts/sch-beautify.mjs examples/carrier-v2-beautify.json --out apply.js` |
| `scripts/pcb-model.mjs` / `pcb-audit.mjs` | 统一 `.epcb2`/`board.json` 几何模型（精确 `ELLIPSE`/`OVAL`/`RECT` SDF、4L+ 叠层识别）与深度 PCB 静态检查（断网、焊盘重叠、板边净空、盘中孔、锐角、悬空线、丝印压焊盘、去耦/晶振距离、差分等长、长椭圆焊盘计数） | `node scripts/pcb-audit.mjs <proj> --json` |
| `scripts/pcb-route.mjs` | `normalize-board`（无损将长椭圆 `ELLIPSE` 外包为 `OVAL` 解决 `easyeda-agent v1.26.2` 报错）、`solve`（零依赖离线多层 45° A* + PathFinder 拆线重布，原生 `ELLIPSE` SDF，增量模式保留已锁铜皮/过孔并补齐同网断点，输出几何预检结果，支持 `--skip-critical-from`）、`dsn-audit`、`ses-to-plan` | `node scripts/pcb-route.mjs solve <proj> --skip-critical-from design-ir.json --out plan.json` |
| `scripts/pcb-trials.mjs` | PCB 试布与回滚台账（`begin-round` / `record` / `list` / `adopt` / `discard` / `rollback-round` / `export-md`，存于 `.lceda-trials/`；支持 `--mode standard|master`、`--route-mode router|hybrid|manual`、`--profile` 与 `--no-craft`） | `node scripts/pcb-trials.mjs list <proj>` |
| `scripts/pcb-render-svg.mjs` | 离线 2D PCB→SVG 渲染（暗/亮主题、分层过滤、`--ratsnest`、`--plan`、`--highlight-net`、`--highlight-file`、`--watermark`） | `node scripts/pcb-render-svg.mjs <proj> --ratsnest --out pcb.svg` |
| `scripts/pcb-plan.mjs` | `design-ir.json` `pcb` 约束块校验与 `easyeda` CLI / `invoke` JS 计划编译器 | `node scripts/pcb-plan.mjs validate design-ir.json` |
| `scripts/pcb-craft-score.mjs` | PCB 大师 6 维工艺/美观/焊接友好评分器（`balanced`/`hand-solder`/`smt-compact`/`exam`，硬阻断单独隔离不掩盖） | `node scripts/pcb-craft-score.mjs <proj> --profile hand-solder` |
| `scripts/doctor.ps1` | Windows 一键环境自检（Node、`lceda-pro`、`easyeda`、`APP_PROJECT_DIR`、SPICE、MICU token/缓存、Skill 同步） | `.\scripts\doctor.ps1 -Workspace "<workspace>\board" [-FixAppProjectDir]` |

---

## 前置依赖

| 组件 | 用途 | 必需性 |
|---|---|---|
| **Node.js 20+**（需内置 `fetch`） | 运行两个 stdio MCP 桥接脚本 | 必需 |
| **JLCEDA Pro V4**（含 `lceda-pro` CLI/MCP） | 宿主编辑器、原生校验与导出 | 必需 |
| **[easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent)**（CLI + `.eext` 连接器 + Skill） | 原理图/PCB 类型化操作、布局布线、DRC | 必需 |
| **MICU Knowledge Token** | 有源 IC 选型与数据手册检索（超出日配额自动降级到本地 `easyeda lib`） | 推荐 |
| **Ngspice**（`ngspice_con.exe` / `ngspice`） | Stage 4 Tier 1 批处理仿真 | 推荐 |
| **LTspice 26.2+**（含 `ltspice-mcp-bridge.exe`） | Stage 4 Tier 2 环路/滤波/THD MCP 仿真 | 可选 |
| **NI Multisim**（14.0–14.3） | Stage 4 Tier 3 交互式虚拟仪器 | 可选 |

---

## 快速开始（Windows）

### 方式 A：直接打开本文件夹画板子（推荐，仿 PPT Master）

```powershell
git clone https://github.com/zmjjcjb/lceda-pcb-copilot.git
cd lceda-pcb-copilot

# 1. 安装/配置 MCP（首次运行；-WhitelistProjectsDir 会在嘉立创 EDA 关闭时将 .\projects 加入 APP_PROJECT_DIR）
.\install.ps1 -SyncClaudeAndCodex -WhitelistProjectsDir -RunDoctor

# 2. 双击根目录 open-studio.cmd，或运行以下命令打开 HTML 监督工作台
npm run studio:open
```

随后在 **Antigravity / Claude Code / Codex / Cursor / Windsurf / Trae** 中通过 **文件 → 打开文件夹** 打开 `lceda-pcb-copilot`（CLI 工具直接 `cd lceda-pcb-copilot` 启动），把需求告诉 AI 即可。所有工程自动保存在 [`projects/`](projects/README.md)。

> **提示**：如已安装过插件且只想更新 `APP_PROJECT_DIR` 白名单，可先关闭嘉立创 EDA 再运行 `.\scripts\doctor.ps1 -Workspace .\projects -FixAppProjectDir`（否则 V4.1 打开白名单外的 `.epro2` 会误报 ZIP 格式错误）。

### 方式 B：作为 Antigravity / Claude Code / Codex 插件安装

```powershell
git clone https://github.com/zmjjcjb/lceda-pcb-copilot.git
cd lceda-pcb-copilot
.\install.ps1
```

`install.ps1` 会自动：
1. 将插件文件复制到 `%USERPROFILE%\.gemini\config\plugins\lceda-pcb-copilot`；
2. 探测本机 `node.exe`、`lceda-pro.exe`、`ltspice-mcp-bridge.exe` 路径；
3. 基于 [mcp_config.example.json](mcp_config.example.json) 生成本机 `mcp_config.json`（若已存在会先备份为 `mcp_config.json.bak`）。

常用参数：

```powershell
# 指定自定义安装路径，并同步到 Claude Code 与 Codex
.\install.ps1 `
  -LcedaProBin "D:\Tools\lceda-pro\lceda-pro.exe" `
  -LtspiceBridgeBin "C:\Program Files\ADI\LTspice\ltspice-mcp-bridge.exe" `
  -SyncClaudeAndCodex

# 仅更新文档/脚本，保留现有 mcp_config.json
.\install.ps1 -SkipMcpConfig

# 自动同步 Skill 并备份/合并写入 Claude .mcp.json 与 Codex config.toml，最后跑环境自检
.\install.ps1 -SyncClaudeAndCodex -ConfigureClaudeMcp -ClaudeMcpPath ".\.mcp.json" -ConfigureCodexMcp -RunDoctor

# 只读审查专用档位（可选 full / edit / readonly）
.\install.ps1 -LcedaProfile readonly
```

### 配置 MICU Knowledge Token

将 Bearer Token 写入本机文件（**切勿提交到 Git**）：

```text
~/.easyeda-agent/micu-knowledge.token
```

或设置环境变量 `MICU_KNOWLEDGE_TOKEN`。桥接脚本支持按文件修改时间主动热重载与 `HTTP 401` 被动重试，更换 token 后无需重启客户端。

---

## 多端 MCP 名称与同步

编辑本仓库并重新安装后，运行 `scripts/sync-multi-agent.ps1` 可从单一真源同步全部 **9 个 Skill** 与 **2 个子代理** 到 Claude Code 与 Codex：
- `~/.claude/skills/{pcb-design-workflow,pcb-layout,pcb-master,pcb-review,pcb-studio,sch-beautify,spice-sim,datasheet-to-lib,fab-release}`
- `~/.claude/agents/pcb-auditor.md`（自动转换为 Claude 兼容的 `tools: Read`）
- `~/.claude/agents/pcb-master.md`（自动转换为 Claude 兼容的 `tools: Read, Write, Edit, Bash`）
- `~/.codex/skills/*`（同上全部 9 个 Skill，带递归 SHA-256 校验）
- 仓库根目录亦提供 `.claude-plugin/marketplace.json` 与 `.claude-plugin/plugin.json` 以兼容 Claude Code 插件生态。
- 默认移除 `~/.agents/skills/` 下的同名副本以避免 Antigravity 重复加载（如其他客户端需要，可加 `-IncludeDotAgents`）。

| 功能 | Antigravity Server 名 | Claude Code / Codex Server 名 |
|---|---|---|
| 器件与手册取证 | `lceda-pcb-copilot_micu-knowledge` | `micu-knowledge` |
| 嘉立创 EDA 原生 | `lceda-pcb-copilot_lceda-pro` | `lceda-pro` |
| LTspice 仿真 | `lceda-pcb-copilot_ltspice` | `ltspice` |

<details>
<summary><b>Claude Code（<code>.mcp.json</code>）与 Codex（<code>~/.codex/config.toml</code>）配置示例</b></summary>

**Claude Code 项目 `.mcp.json`**：

```json
{
  "mcpServers": {
    "micu-knowledge": {
      "type": "stdio",
      "command": "node",
      "args": ["<PLUGIN_DIR>/scripts/micu-knowledge-mcp-bridge.mjs"],
      "env": {
        "MICU_KNOWLEDGE_URL": "https://agent.micuapi.ai/_micu/knowledge/mcp"
      }
    },
    "lceda-pro": {
      "type": "stdio",
      "command": "node",
      "args": ["<PLUGIN_DIR>/scripts/lceda-pro-mcp-bridge.mjs"],
      "env": {
        "LCEDA_PRO_BIN": "<PATH_TO_LCEDA_PRO_EXE>"
      }
    }
  }
}
```

**Codex `~/.codex/config.toml`**：

```toml
[mcp_servers.micu-knowledge]
type = "stdio"
command = 'node'
args = ['<PLUGIN_DIR>\scripts\micu-knowledge-mcp-bridge.mjs']

[mcp_servers.micu-knowledge.env]
MICU_KNOWLEDGE_URL = "https://agent.micuapi.ai/_micu/knowledge/mcp"

[mcp_servers.lceda-pro]
type = "stdio"
command = 'node'
args = ['<PLUGIN_DIR>\scripts\lceda-pro-mcp-bridge.mjs']

[mcp_servers.lceda-pro.env]
LCEDA_PRO_BIN = '<PATH_TO_LCEDA_PRO_EXE>'

[mcp_servers.ltspice]
type = "stdio"
command = '<PATH_TO_LTSPICE_MCP_BRIDGE_EXE>'
args = []
```

</details>

---

## MCP 兼容性说明（为什么需要短键名与桥接）

1. **64 字符工具名上限**：Antigravity 会将插件 MCP 工具拼成 `mcp_<plugin>_<server>_<tool>`；若 `mcp_config.json` 键名重复带 `lceda-pcb-copilot-` 前缀，总长度会超过 64 字符导致工具被禁用（`parameters: null`）。使用短键名 `micu-knowledge`、`lceda-pro`、`ltspice` 后，全部 29 个工具均 ≤ 57 字符。
2. **严格工具名字符集**：`lceda-pro --mcp stdio` 原生暴露 `lceda-pro.help`、`lceda-pro.discover`、`lceda-pro.call`，含 `-` 和 `.` 会被 Antigravity 的 `[a-zA-Z0-9_]` 校验拦截。[lceda-pro-mcp-bridge.mjs](scripts/lceda-pro-mcp-bridge.mjs) 透明映射为 `lceda_pro_help` / `lceda_pro_discover` / `lceda_pro_call`，并在 `tools/call` 时同时接受新旧名称。
3. **`micu-knowledge` 桥接加固**：[micu-knowledge-mcp-bridge.mjs](scripts/micu-knowledge-mcp-bridge.mjs) 提供跨客户端原子磁盘缓存（`~/.easyeda-agent/micu-cache/`，不缓存 `ok: false` 或未完成抓取）、结构化配额检测（避免手册正文 `slew rate limit` 等词误杀）、`404`/`400` 会话自动重建、token 热重载、本地 `ping`、流式 SSE 解析以及并发防队头阻塞。

---

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `MICU_KNOWLEDGE_TOKEN` | — | 直接提供 Bearer Token（优先于文件） |
| `MICU_KNOWLEDGE_TOKEN_FILE` | `~/.easyeda-agent/micu-knowledge.token` | Token 文件路径（支持热重载） |
| `MICU_KNOWLEDGE_URL` | `https://agent.micuapi.ai/_micu/knowledge/mcp` | 上游 Streamable HTTP MCP 地址 |
| `MICU_CACHE_DIR` | `~/.easyeda-agent/micu-cache` | 跨客户端共享缓存目录 |
| `MICU_CACHE_BYPASS` | `0` | 设为 `1` 时跳过本地缓存拉取实时库存/价格 |
| `MICU_KNOWLEDGE_TIMEOUT_MS` | `260000` | 上游请求超时（毫秒；`datasheet_jobs` 自动延展） |
| `MICU_MAX_CONCURRENCY` | `6` | 最大并发上游请求数 |
| `LCEDA_PRO_BIN` | `lceda-pro.exe` / `lceda-pro` | `lceda-pro` 可执行文件路径 |
| `LCEDA_PROFILE` | `full` | `lceda-pro-mcp-bridge.mjs` 权限档位：`readonly`（拦截写操作/开关窗/改模式）、`edit`（拦截 `stop`/`session.abort`/`mode`/`deleteProject`）、`full` |
| `LCEDA_CONFIRM_WRITE` | `0` | 设为 `1` 时要求受控写操作/高危命令携带 `confirmWrite: true`（转发上游前自动剥离） |

---

## 测试

```bash
npm test
```

无需启动真实嘉立创 EDA 或 MICU 在线服务，使用内置 mock 服务器与合成 `.eprj3`/`.epro2` 夹具验证两个 MCP 桥接、权限档位、快照回滚、归档校验、确定性静态审查、美化拆线及仓库完整性。

---

## 目录结构

```text
lceda-pcb-copilot/
├── AGENTS.md                          # 工作区根目录入口（Antigravity / Codex / Cursor 等自动加载）
├── CLAUDE.md                          # Claude Code 入口（单行 @AGENTS.md，单一真源）
├── index.html                         # 离线静态启动/介绍页（探测本地 Studio 5180 端口）
├── open-studio.cmd                    # Windows 一键双击启动 HTML 监督工作台
├── plugin.json                        # Antigravity 插件清单 (v2.2.1)
├── .claude-plugin/                    # Claude Code 插件与 marketplace 清单 (v2.2.1)
├── package.json                       # 零依赖 Node.js 测试与 studio/project 脚本入口
├── .gitattributes                     # 统一 LF/CRLF 换行与二进制规则
├── .github/workflows/ci.yml           # 跨平台 Node 测试 + PowerShell 语法 CI
├── mcp_config.example.json            # MCP 配置模板（install.ps1 据此生成本机 mcp_config.json）
├── install.ps1                        # Windows 安装脚本（支持 -WhitelistProjectsDir / Claude / Codex / doctor）
├── projects/                          # 用户硬件工程工作区（.gitignore 忽略子目录，仅保留 README.md）
├── docs/                              # 快速上手文档（QUICK_START.md）与 README 实拍效果图（images/）
├── examples/                          # 内置只读示例（carrier-v2 design-ir 与 beautify 配置）
├── assets/logo.svg                    # 插件图标
├── agents/pcb-auditor.md              # 严格只读独立审查子代理
├── agents/pcb-master.md               # PCB 大师级布局/走线/焊接工艺专职子代理
├── rules/AGENTS.md                    # 完整工程规则（Antigravity 常驻）
├── scripts/
│   ├── project-manager.mjs            # v2.0 工程初始化、资料/EDA 导入、事件/批注/确认与预览生成
│   ├── studio-server.mjs              # 零依赖离线 HTML 监督服务器（SSE / 单实例锁 / 快照导出）
│   ├── studio-ui/                     # Studio 纯原生离线前端（index.html / style.css / app.js，零 CDN）
│   ├── micu-knowledge-mcp-bridge.mjs  # MICU 知识库 MCP 桥接（缓存/重试/并发/SSE）
│   ├── lceda-pro-mcp-bridge.mjs       # JLCEDA Pro MCP 工具名清洗与权限档位桥接
│   ├── lceda-pro-policy.mjs           # readonly / edit / full 与 confirmWrite 策略模块
│   ├── design-ledger.mjs              # design-ir 状态机、脏失效、供电树折算、KPI 与解读反查
│   ├── sch-render-svg.mjs             # 离线 .esch2→SVG 渲染（水印/高亮）与系统框图编译
│   ├── generate-reports.mjs           # 四份确定性交付报告（保留 AI_NARRATIVE 文字槽）
│   ├── release-gate.mjs               # draft/ vs verified/ 双层发布门禁与可选 Webhook
│   ├── checkpoint.mjs                 # 完整源码快照、校验、回滚与清理
│   ├── epro2-verify.mjs               # .epro2/.epro 完整性校验与回读脚本生成
│   ├── eprj3-audit.mjs                # 确定性 .eprj3/.esch2/.epcb2 静态审查器
│   ├── eprj3-diff.mjs                 # Union-Find 语义网表 Diff 与回归标记模块
│   ├── sch-beautify.mjs               # 原理图美化校验、批量阵列、T 节点拆线与 invoke 生成器
│   ├── pcb-model.mjs                  # .epcb2 / board.json 统一几何模型与精确 ELLIPSE SDF
│   ├── pcb-audit.mjs                  # 深度 PCB 静态检查（断网/重叠/板边/丝印/去耦/差分/ELLIPSE）
│   ├── pcb-route.mjs                  # ELLIPSE 规范化 + 离线多层 A* 寻路 + DSN/SES 桥接
│   ├── pcb-trials.mjs                 # PCB 试布台账（暂存/对比/采用/撤销本轮）
│   ├── pcb-render-svg.mjs             # 离线 2D PCB→SVG 渲染器（分层/飞线/方案/高亮/水印）
│   ├── pcb-plan.mjs                   # 声明式 PCB 叠层/规则/约束校验与计划编译器
│   ├── pcb-craft-score.mjs            # 6 维 PCB 大师工艺/美观/焊接友好评分器
│   ├── doctor.ps1                     # Windows 一键环境与 APP_PROJECT_DIR 自检
│   └── sync-multi-agent.ps1           # 多端全量 Skill / Agent SHA-256 同步脚本
├── skills/
│   ├── pcb-design-workflow/           # 六阶段总编排 + references/ (playbook/style/spice/dfm-emc)
│   ├── pcb-layout/                    # Stage 5 PCB 布局、有序布线、试布对比与 master-craftsmanship.md 手册
│   ├── pcb-master/                    # PCB 大师级工艺评审、抛光与 4 档画像 Skill
│   ├── pcb-review/                    # 只读设计审查 Skill
│   ├── pcb-studio/                    # v2.0 工作区工程管理与 HTML 监督工作台 Skill
│   ├── sch-beautify/                  # 原理图美化重组 Skill
│   ├── spice-sim/                     # 三层 SPICE 仿真调参 Skill
│   ├── datasheet-to-lib/              # PDF 手册建库与 CBB 复用 Skill
│   └── fab-release/                   # 嘉立创打板发布门禁 Skill
└── tests/                             # 零依赖 Node 单元测试与 mock MCP 桥接测试
```

## 致谢与许可

- 本插件围绕 [JLCEDA Pro (嘉立创 EDA 专业版)](https://pro.lceda.cn/)、[easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent)、MICU Hardware Knowledge MCP、Ngspice、Analog Devices LTspice 与 NI Multisim 构建。
- 本仓库代码与文档采用 [MIT License](LICENSE) 开源；不包含任何第三方专有二进制文件或个人凭据。
