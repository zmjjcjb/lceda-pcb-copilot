# 示例工程与配置（`examples/`）

本目录包含可直接预览与参考的示例文件（已纳入 Git）：

| 文件 | 说明 |
|---|---|
| `carrier-v2-design-ir.json` | 完整的 `design-ir.json` 示例（nRF52840 无线 DAPLink 无源载板：模块划分、供电树折算、BOM、PCB 约束、热耗计算与延后项） |
| `carrier-v2-beautify.json` | A4 四分区蓝灰虚线原理图美化配置示例（配合 `scripts/sch-beautify.mjs` 使用） |

## 在 HTML 监督工作台中预览

运行仓库根目录的 `open-studio.cmd` 或：

```powershell
npm run studio:open
```

在工作台大厅中点击 **`carrier-v2 (示例)`**，即可在创建第一个板子前先体验只读系统框图、供电树折算、BOM、供应链 KPI 与延后项账本界面。
