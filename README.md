<div align="center">

<img src="assets/logo.svg" alt="JLCEDA Pro PCB Copilot Logo" width="96" height="96" />

# JLCEDA Pro PCB Copilot (`lceda-pcb-copilot`)

**面向嘉立创 EDA 专业版（JLCEDA Pro V4）的六阶段交互式 AI PCB 设计插件（Antigravity / Claude Code / Codex）**

[![Version](https://img.shields.io/badge/version-1.8.0-0ea5e9.svg)](plugin.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](LICENSE)
[![MCP Tools](https://img.shields.io/badge/MCP-3_servers_%7C_29_tools-6366f1.svg)](#mcp-兼容性说明为什么需要短键名与桥接)
[![Skills](https://img.shields.io/badge/skills-8_modular-8b5cf6.svg)](#模块化-skill-一览)

</div>

---

## 简介

`lceda-pcb-copilot` 将 **选型取证、原理图绘制、三层 SPICE 闭环仿真、有序 PCB 布局布线、严格只读审计与生产文件导出** 整合为一套可复用的插件包与工作流规范，支持 **Antigravity** 作为原生插件加载，并可通过内置脚本一键同步到 **Claude Code** 与 **Codex**。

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
| **`hybrid`（混合，推荐）** | 中等偏快（较手绘省 ~70–80% token） | **兼顾下限与上限** | 关键网（电源干线、Buck 热回路、去耦、晶振、差分对、`pcb.criticalNets`）先精控/手绘并**锁定**，其余普通网走 `pcb-route.mjs solve --skip-critical-from design-ir.json`（自动跳过已锁铜皮/过孔） |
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
| `scripts/design-ledger.mjs` | `design-ir.json` 状态机与脏失效、供电树折算、供应链 KPI、延后项账本、旧图解读反查漏提器件 | `node scripts/design-ledger.mjs power-tree design-ir.json` |
| `scripts/sch-render-svg.mjs` | 离线 `.esch2`→SVG 渲染（含 `草稿 · 未通过审核门` 水印与审计高亮）及第 1 页 `系统框图` 编译 | `node scripts/sch-render-svg.mjs system-diagram design-ir.json --out page1.svg --emit-invoke page1.js` |
| `scripts/generate-reports.mjs` | 生成 4 份确定性报告（选型依据 / 计算过程 / 可靠性与风险 / 设计报告），重跑保留 `AI_NARRATIVE` 文字槽 | `node scripts/generate-reports.mjs design-ir.json --audit audit.json --sim-dir sim --out-dir docs` |
| `scripts/release-gate.mjs` | `draft/` vs `verified/` 双层发布门禁（存在 Blocker / 过流 / 阻断延后项 / `craft.blocked` 时拒绝晋级 `verified/`；支持 `--craft` / `--min-craft-score` / `--strict-craft` 与可选飞书 Webhook；未附 `--craft` 时输出标准模式提醒） | `node scripts/release-gate.mjs --tier verified --out release --ir design-ir.json --audit audit.json --craft craft-score.json --artifacts ...` |
| `scripts/checkpoint.mjs` | 完整源码快照与回滚（存于 `.eprj3` 同级 `.lceda-checkpoints/`，恢复前自动留 `pre-restore`） | `node scripts/checkpoint.mjs save <proj> --label pre-stage3` |
| `scripts/epro2-verify.mjs` | `.epro2`/`.epro` ZIP CRC-32、图纸/PCB 计数、`title` 偏差与 `APP_PROJECT_DIR` 检查；可生成回读导入 JS | `node scripts/epro2-verify.mjs board.epro2 --require-pcb --emit-invoke rt.js` |
| `scripts/eprj3-audit.mjs` | 确定性 `.eprj3`/`.esch2`/`.epcb2` 静态审查器（穿本体、压线/压框、标题栏避让、T 节点、悬空脚/NC、SCH↔PCB、DFM/EMC、Gerber）+ `--baseline` 语义 Diff（`new` vs `preexisting`、断网/换件引脚变化、冻结约束） | `node scripts/eprj3-audit.mjs <proj> --baseline <old> --frozen footprints,interfaces --strict` |
| `scripts/sch-beautify.mjs` | 原理图美化 JSON 校验、`decouplingBanks`/`arrays` 批量排版、自动 T 节点拆线与 JLCEDA Pro 4.1 `invoke` JS 生成器 | `node scripts/sch-beautify.mjs examples/carrier-v2-beautify.json --out apply.js` |
| `scripts/pcb-model.mjs` / `pcb-audit.mjs` | 统一 `.epcb2`/`board.json` 几何模型（精确 `ELLIPSE`/`OVAL`/`RECT` SDF、4L+ 叠层识别）与深度 PCB 静态检查（断网、焊盘重叠、板边净空、盘中孔、锐角、悬空线、丝印压焊盘、去耦/晶振距离、差分等长、长椭圆焊盘计数） | `node scripts/pcb-audit.mjs <proj> --json` |
| `scripts/pcb-route.mjs` | `normalize-board`（无损将长椭圆 `ELLIPSE` 外包为 `OVAL` 解决 `easyeda-agent v1.26.2` 报错）、`solve`（零依赖离线多层 45° A* + PathFinder 拆线重布，原生 `ELLIPSE` SDF，默认跳过已锁铜皮/过孔并支持 `--skip-critical-from`）、`dsn-audit`、`ses-to-plan` | `node scripts/pcb-route.mjs solve <proj> --skip-critical-from design-ir.json --out plan.json` |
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

## 快速安装（Windows / Antigravity）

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

编辑本仓库并重新安装后，运行 `scripts/sync-multi-agent.ps1` 可从单一真源同步到 Claude Code 与 Codex：
- `~/.claude/skills/pcb-design-workflow`
- `~/.claude/agents/pcb-auditor.md`（自动转换为 Claude 兼容的 `tools: Read`）
- `~/.codex/skills/pcb-design-workflow`
- 默认移除 `~/.agents/skills/pcb-design-workflow` 以避免 Antigravity 重复加载同名 Skill（如其他客户端需要，可加 `-IncludeDotAgents`）。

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
├── plugin.json                        # Antigravity 插件清单 (v1.8.0)
├── package.json                       # 零依赖 Node.js 测试脚本入口
├── .gitattributes                     # 统一 LF/CRLF 换行与二进制规则
├── .github/workflows/ci.yml           # 跨平台 Node 测试 + PowerShell 语法 CI
├── mcp_config.example.json            # MCP 配置模板（install.ps1 据此生成本机 mcp_config.json）
├── install.ps1                        # Windows 安装脚本（支持合并写入 Claude/Codex MCP 与 doctor）
├── assets/logo.svg                    # 插件图标
├── agents/pcb-auditor.md              # 严格只读独立审查子代理
├── agents/pcb-master.md               # PCB 大师级布局/走线/焊接工艺专职子代理
├── rules/AGENTS.md                    # 工程规则（Antigravity 常驻）
├── examples/
│   ├── carrier-v2-beautify.json       # A4 四分区原理图美化配置示例
│   └── carrier-v2-design-ir.json      # 完整 design-ir.json 示例（模块/供电树/BOM/延后项）
├── scripts/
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
│   ├── sch-beautify/                  # 原理图美化重组 Skill
│   ├── spice-sim/                     # 三层 SPICE 仿真调参 Skill
│   ├── datasheet-to-lib/              # PDF 手册建库与 CBB 复用 Skill
│   └── fab-release/                   # 嘉立创打板发布门禁 Skill
└── tests/                             # 零依赖 Node 单元测试与 mock MCP 桥接测试
```

## 致谢与许可

- 本插件围绕 [JLCEDA Pro (嘉立创 EDA 专业版)](https://pro.lceda.cn/)、[easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent)、MICU Hardware Knowledge MCP、Ngspice、Analog Devices LTspice 与 NI Multisim 构建。
- 本仓库代码与文档采用 [MIT License](LICENSE) 开源；不包含任何第三方专有二进制文件或个人凭据。
