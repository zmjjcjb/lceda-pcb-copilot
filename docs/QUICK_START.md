# 3 分钟快速上手（Quick Start）

这份指南用最直接的 **5 步** 带你在 Windows 上跑通 `lceda-pcb-copilot v2.0` 与离线监督工作台 **PCB Copilot Studio**。

```mermaid
flowchart LR
  S1["1. 安装 Node.js 20+<br/>与嘉立创 EDA 专业版 V4"] --> S2["2. 安装 easyeda-agent<br/>（可选 LTspice / MICU）"]
  S2 --> S3["3. 运行 install.ps1<br/>-WhitelistProjectsDir"]
  S3 --> S4["4. 用 AI IDE<br/>打开仓库文件夹"]
  S4 --> S5["5. 双击 open-studio.cmd<br/>开始画板 & 实时监工"]
```

---

## 第 1 步：安装 Node.js 20+ 与嘉立创 EDA 专业版 V4

- **Node.js 20+**：前往 [nodejs.org](https://nodejs.org/) 下载 LTS 版本（本项目 **零外部 npm 依赖**，不需要 `npm install`）。
- **嘉立创 EDA 专业版 V4**（推荐 V4.1+）：前往 [pro.lceda.cn](https://pro.lceda.cn/) 安装桌面客户端（内含 `lceda-pro.exe` 命令行工具）。

在 PowerShell 中确认版本：

```powershell
node -v          # 需要 >= v20.0.0
```

> **提示**：首次使用建议先在嘉立创 EDA 专业版里完成一次登录并选择「半离线模式」，之后关闭嘉立创 EDA 再继续第 3 步。

---

## 第 2 步：安装 `easyeda-agent`（核心编辑驱动）

按照 [easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent) 文档安装 CLI（建议 `v1.26+`），并在嘉立创 EDA 专业版中启用配套扩展：

```powershell
easyeda --version
```

可选增强（没有也能先跑 Studio 与工程脚本）：
- **LTspice 26.2+**（含官方 `ltspice-mcp-bridge.exe`）：用于 Stage 4 开关电源瞬态 / `.fra` 环路仿真。
- **MICU 知识库 Token**（免费日配额）：将 Bearer Token 写入 `%USERPROFILE%\.easyeda-agent\micu-knowledge.token`，用于有源 IC 手册页码取证（阻容排针默认优先走零配额本地库）。

---

## 第 3 步：一键安装并配置 V4.1 目录白名单

克隆（或下载解压）本仓库到本地目录（路径尽量不含中文与空格），**先关闭嘉立创 EDA 专业版**，然后在仓库根目录的 PowerShell 中执行：

```powershell
git clone https://github.com/zmjjcjb/lceda-pcb-copilot.git
cd lceda-pcb-copilot
powershell -ExecutionPolicy Bypass -File .\install.ps1 -WhitelistProjectsDir -RunDoctor
```

这条命令会自动完成 3 件事：
1. 生成本机专属 `mcp_config.json`（自动探测 `node`、`lceda-pro`、`ltspice-mcp-bridge`）；
2. 将 `.\projects\` 写入嘉立创 EDA V4.1 的 `APP_PROJECT_DIR` 白名单（避免后续打开 `.epro2` 报错）；
3. 运行 `scripts/doctor.ps1` 自检并打印绿/黄/红状态。

> 如果你使用 **Claude Code** 或 **Codex**，可追加 `-SyncClaudeAndCodex -ConfigureClaudeMcp -ConfigureCodexMcp`。

---

## 第 4 步：用 AI IDE 直接打开这个文件夹

使用 **Antigravity / Claude Code / Codex / Cursor / Windsurf** 直接打开 `lceda-pcb-copilot` 目录（根目录 `AGENTS.md` 与 `CLAUDE.md` 会自动生效）。

所有新建或导入的硬件工程都会隔离在 `projects/<slug>_<layers>l_YYYYMMDD/` 下（已在 `.gitignore` 中排除，不会污染 Git）：

```text
lceda-pcb-copilot/
├── AGENTS.md / CLAUDE.md       # AI 自动加载的 6 阶段工作流规则
├── open-studio.cmd             # 双击启动离线 HTML 监督工作台
├── examples/                   # 内置只读示例（carrier-v2）
└── projects/
    └── my_board_2l_20261219/
        ├── design-ir.json      # 单一真源（需求/供电树/BOM/候选对比）
        ├── sources/            # PDF 数据手册（支持网页内 #page=N 预览）
        ├── eda/                # 严格隔离的嘉立创原生 .eprj3 工程
        ├── sim/                # LTspice / ngspice 仿真文件与波形图
        ├── preview/            # 离线 SVG 与 3D 高清 PNG 画廊
        ├── docs/               # 4 份确定性报告
        └── exports/            # draft/ 草稿包 & verified/ 过门禁正式包
```

直接在对话里提需求即可，例如：

```text
帮我设计一块 2 层 ESP32-C3 温湿度记录仪（USB-C 5V 转 3.3V，SHT30 + OLED 接口，50×35mm，方便手焊）。
先进入 Stage 1 确认需求与 PCB 双轴模式，并打开 Studio。
```

---

## 第 5 步：双击 `open-studio.cmd` 启动离线监督工作台

双击仓库根目录的 `open-studio.cmd`（或在终端运行 `npm run studio:open`），浏览器会自动打开 `http://127.0.0.1:5180`（纯本地、零外网 CDN）。

你立刻可以：
- 在 **工程大厅** 点开内置 `carrier-v2` 示例先体验界面；
- 在 **待我确认** 选择 PCB 质量轴（`standard` / `master` + 4 档画像）与布线画法轴（`router` / `hybrid` / `manual`）；
- 在 **方案与 BOM** 查看候选器件对比卡，点击 `P.N` 按钮直接弹窗跳转本地 PDF 手册对应页；
- 在 **原理图 / PCB** 页缩放、切层、单网高亮、点选落针留批注（网页绝不直接改动 `.eprj3` 源文件），并查看 `preview/` 里的 3D PNG 画廊与 6 维大师评分。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="images/studio-hub.png" alt="工程大厅界面" width="100%" /><br/>
      <sub>工程大厅：统一管理 <code>projects/</code> 下的所有硬件工程与内置示例</sub>
    </td>
    <td width="50%" align="center">
      <img src="images/studio-confirm.png" alt="阶段确认闸门" width="100%" /><br/>
      <sub>待我确认：可视化切换 PCB 质量轴、4 档大师画像与布线画法</sub>
    </td>
  </tr>
</table>

---

## 常见 3 个坑与排查

| 现象 | 原因 | 解决方法 |
|---|---|---|
| 嘉立创打开 `.epro2` 提示 `导入的zip格式不符合标准!` | V4.1 强制要求目录在 `APP_PROJECT_DIR` 白名单内 | 关闭嘉立创 EDA 后运行 `.\scripts\doctor.ps1 -Workspace .\projects -FixAppProjectDir` |
| `easyeda health` 提示未就绪 | `easyeda` daemon 未启动或未打开嘉立创 EDA 窗口 | 打开嘉立创 EDA 专业版并确认扩展已启用，再运行 `easyeda daemon start` |
| `open-studio.cmd` 闪退或端口被占用 | Node 版本低于 20 或 5180 端口被其他程序占用 | 确认 `node -v >= 20`；Studio 会自动递增扫描可用端口并打印真实 URL，也可先运行 `npm run studio:stop` |
