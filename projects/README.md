# 用户工程工作区（`projects/`）

所有使用本工作区设计的电路板工程都存放在此目录下。`.gitignore` 会自动忽略 `projects/*`（仅保留本 `README.md`），因此你可以放心在这里存放自己的方案资料、原理图、PCB、仿真日志与打板文件，不会污染仓库 Git 历史。

## 创建新工程

可以直接在 AI 对话框里说「我要画一块 XXX 板子」，或手动运行：

```powershell
# 创建 4 层板工程（自动命名为 projects/<name>_4l_YYYYMMDD/）
node scripts/project-manager.mjs init stm32_car --layers 4

# 导入需求文档 / 数据手册 / 参考图
node scripts/project-manager.mjs import-sources projects/stm32_car_4l_20261219 path\to\spec.pdf

# 如已有画到一半的嘉立创 EDA 工程（.eprj3 目录或 .epro2/.eprj2）
node scripts/project-manager.mjs import-eda projects/stm32_car_4l_20261219 path\to\board.eprj3

# 启动离线 HTML 监督工作台
node scripts/studio-server.mjs projects/stm32_car_4l_20261219 --daemon
```

## 标准目录结构

```text
projects/<slug>_<layers>l_YYYYMMDD/
├── README.md               # 工程简介与常用命令
├── project.json            # 工作区清单（名称、层数、edaPath、创建时间）
├── design-ir.json          # 单一真源（需求、6 阶段状态、模块、供电树、BOM、PCB 约束、延后项）
├── BOM_SPEC.md             # 经取证的立创 BOM 与手册页码依据
├── sources/                # 用户原始资料（PDF、图片、参考原理图、文档）
├── eda/                    # 嘉立创 EDA 原生工程（与外部元数据严格隔离）
│   ├── <slug>/             # .eprj3 目录（嘉立创双向同步目录，勿放无关文件）
│   ├── .lceda-checkpoints/ # 自动快照与回滚存档
│   └── .lceda-trials/      # PCB 试布台账（trials.json）
├── sim/                    # SPICE 网表（.cir / .asc）、仿真日志与波形
├── preview/                # 离线渲染的 SVG、导出的高清 PNG 与可选离线 HTML 快照
├── audit/                  # eprj3-audit.json/.md、craft-score.json/.md、drc.json
├── docs/                   # 四份确定性交付报告（01~04-*.md）
├── exports/
│   ├── draft/              # 未通过审核门的草稿包（release-gate.mjs --tier draft）
│   └── verified/           # 通过审核门的正式打板包（release-gate.mjs --tier verified）
└── studio/                 # HTML 监督工作台运行态（不进入嘉立创 EDA）
    ├── lock.json           # 单实例锁（pid / port）
    ├── server.log          # 后台服务日志
    ├── confirm.json        # 阶段确认卡片与用户提交的决定
    ├── annotations.jsonl   # 用户在 SVG 上点选留下的审图批注
    └── events.jsonl        # Agent 进度时间线（工作台记录）
```

## 嘉立创 EDA 专业版 V4.1 注意事项

嘉立创 EDA V4.1 的 `APP_PROJECT_DIR` 白名单会限制打开/读写目录外的 `.epro2`/`.epro` 文件（否则会误报 `导入的zip格式不符合标准!`）。首次使用前请关闭嘉立创 EDA，运行：

```powershell
.\scripts\doctor.ps1 -Workspace .\projects -FixAppProjectDir
```
