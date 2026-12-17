<div align="center">

<img src="assets/logo.svg" alt="JLCEDA Pro PCB Copilot Logo" width="96" height="96" />

# JLCEDA Pro PCB Copilot (`lceda-pcb-copilot`)

**面向嘉立创 EDA 专业版（JLCEDA Pro V4）的六阶段交互式 AI PCB 设计插件（Antigravity / Claude Code / Codex）**

[![Version](https://img.shields.io/badge/version-1.3.0-0ea5e9.svg)](plugin.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981.svg)](LICENSE)
[![MCP Tools](https://img.shields.io/badge/MCP-3_servers_%7C_29_tools-6366f1.svg)](#mcp-兼容性说明为什么需要短键名与桥接)

</div>

---

## 简介

`lceda-pcb-copilot` 将 **选型取证、原理图绘制、三层 SPICE 闭环仿真、有序 PCB 布局布线、严格只读审计与生产文件导出** 整合为一套可复用的插件包与工作流规范，支持 **Antigravity** 作为原生插件加载，并可通过内置脚本一键同步到 **Claude Code** 与 **Codex**。

### 六阶段工作流

1. **Stage 1 — 需求澄清（检查点 1）**：缺失供电、电流、接口、尺寸、叠层或主控约束时先结构化提问，不臆造规格。
2. **Stage 2 — 架构与 BOM 选型（检查点 2）**：阻容/LED/排针优先走零配额本地库（`easyeda blocks`、`standard-parts.json`、`easyeda lib common list`、`lceda-pro`）；有源 IC 使用 `micu-knowledge` 批量查手册并附 `documentId` + 页码，落盘 `<project>/BOM_SPEC.md` 后等待用户确认。
3. **Stage 3 — 模块化原理图与视觉复核**：按功能分区绘制，执行 `sch check` / `bridge-check` / `sch zone-arrange`、`easyeda sch save` → `doc reload` → 回读，导出高清 PNG 复核。
4. **Stage 4 — 三层 SPICE 闭环仿真**：
   - **Tier 1（快速子电路）**：`ngspice`（`ngspice_con.exe -b`）验证分压、RC 复位/滤波、LED 限流、MOS 开关等。
   - **Tier 2（重模拟 / 开关电源环路）**：**LTspice 26.2+**（官方 `ltspice-mcp-bridge.exe` MCP，支持 `.fra` 环路补偿、高阶有源滤波、运放稳定性、音频 THD/FFT 与 ADI/LTC 宏模型）。
   - **Tier 3（可选交互虚拟仪器）**：**NI Multisim**（Windows 下自动探测 `14.3`–`14.0` 与注册表路径，`ngspice` 预检通过后打开 `.cir`）。
5. **Stage 5 — PCB 布局、有序布线、铺铜与 DRC 0**：差分对声明 → fanout → 电源干线 + GND 铺铜/缝合孔 → 差分对 → 普通信号；强调改规则/新建 PCB 后**先 `doc reload` 再 `pcb pour-rebuild`**；默认禁用官方自动布线，除非用户明确要求。
6. **Stage 6 — 独立只读审计与交付导出**：先将 `BOM_SPEC.md`、网表、SPICE 日志、`layout-lint`/`drc` JSON 与 PNG 落盘，再交由严格只读子代理 `pcb-auditor` 审查；导出 `.epro2`/`.eprj3`（单个 `.esch2`/`.epcb2`/`.epan2` 源码可用 `lceda-pro format validate --file` 校验）、Gerber、BOM、PnP、PDF 与 STEP。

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

---

## 目录结构

```text
lceda-pcb-copilot/
├── plugin.json                        # Antigravity 插件清单
├── mcp_config.example.json            # MCP 配置模板（install.ps1 据此生成本机 mcp_config.json）
├── install.ps1                        # Windows 安装脚本
├── assets/logo.svg                    # 插件图标
├── rules/AGENTS.md                    # 工程规则（Antigravity 常驻）
├── agents/pcb-auditor.md              # 严格只读独立审查子代理
├── scripts/
│   ├── micu-knowledge-mcp-bridge.mjs  # MICU 知识库 MCP 桥接（缓存/重试/并发/SSE）
│   ├── lceda-pro-mcp-bridge.mjs       # JLCEDA Pro MCP 工具名清洗桥接
│   └── sync-multi-agent.ps1           # 多端 Skill / Agent 同步脚本
└── skills/pcb-design-workflow/
    ├── SKILL.md                       # 六阶段主工作流
    └── references/
        ├── schematic-style-guide.md   # 原理图蓝灰虚线分区、三层标注与视觉验收门禁
        ├── spice-verification.md      # 三层 SPICE 仿真指南
        └── three-layer-playbook.md    # 工具职责矩阵与避坑清单
```

## 致谢与许可

- 本插件围绕 [JLCEDA Pro (嘉立创 EDA 专业版)](https://pro.lceda.cn/)、[easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent)、MICU Hardware Knowledge MCP、Ngspice、Analog Devices LTspice 与 NI Multisim 构建。
- 本仓库代码与文档采用 [MIT License](LICENSE) 开源；不包含任何第三方专有二进制文件或个人凭据。
