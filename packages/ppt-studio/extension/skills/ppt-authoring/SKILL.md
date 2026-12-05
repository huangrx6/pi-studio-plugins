---
name: ppt-authoring
license: MIT
description: >-
  在 Pi Studio「PPT 工坊」插件中制作与迭代 PowerPoint（.pptx）演示文稿的完整规范流程（pptx-studio）：
  前置环境探测、需求澄清、素材梳理与逐页大纲、风格候选对比与 style.json 锁定、12 列网格与 12 原型试做及全量制作、本地构建与三层质检。
  触发：做 PPT、幻灯片、演示稿、路演稿、汇报稿、修改当前 PPT。
  常规项目对话与临时对话均可直接使用，无需向用户仓库写入临时文件。
---

# PPT 工坊制作规范（pptx-studio · 插件版）

本技能与 Pi Studio 内置插件 **`studio.ppt-studio`（PPT 工坊）** 配套使用。所有文稿数据、`style.json`、`content.json`、`.pptx`、PDF 与质检渲染图均由插件在私有目录托管，常规对话与无目录临时对话均可完整运行。

## 0. 工具映射（首选插件工具，不手动拼脚本路径）

| 阶段 | 调用工具 | 说明 |
| --- | --- | --- |
| 查询状态与环境 | `ppt_get_state` | 读取当前关联文稿、全部文稿列表、环境推荐中文字体（如 `PingFang SC`）、LibreOffice/Python 可用性与最新质检 |
| 新建或挂载文稿 | `ppt_create_or_attach` | 新建文稿并关联当前对话，或挂载已有 `PPT-xxx`，自动打开右侧「PPT 工坊」面板 |
| 需求简报与大纲 | `ppt_set_outline` | 写入澄清结果与逐页大纲（每页唯一原型与数据来源），在「大纲」页签展示待确认 |
| 风格候选与锁定 | `ppt_set_style` | 推送最多 3 套风格/配色到「风格」页签可视化对比，或快路径直接锁定 `style.json` |
| 试做、全量与修订 | `ppt_upsert_slides` | 按 12 个标准原型写入/局部修改/重排/删除页面，严格校验槽位上限并实时刷新画布 |
| 构建与三层质检 | `ppt_build_and_qa` | 构建 `.pptx`，运行测量层 + 文案/OOXML 校验 +（本机可用时）LibreOffice PNG 与 2× 四象限图 |

## 1. 启动与前置检查

1. 先调用 `ppt_get_state`：查看当前对话是否已关联文稿，并读取 `env.recommendedFont`（macOS 为 `PingFang SC`，不要默认写不存在的 `Microsoft YaHei`）与 `env.sofficeAvailable` / `env.depsOk`。
2. 若无关联文稿，先调用 `ppt_create_or_attach` 建稿并自动打开面板。
3. 本机缺少 LibreOffice 时**不要停工**，明确告知用户视觉层将降级为「前端实时预览 + 测量层 + 结构校验」，不得假装已完成真实视觉审稿。

## 2. 阶段一：需求澄清（支持快路径）

- **快路径**：用户一次给齐四项——**用途、受众、素材/完整大纲、风格（已指定或明确「你定」）**——则不再追问，直接用默认推荐风格锁定 `style.json` 并生成大纲 + 试做页。
- 否则每轮最多 5 个问题，最多 2 轮。可默认项（简体中文、标题加粗、16:9 `LAYOUT_WIDE`、按时长估算页数）直接采用并列出确认清单。

## 3. 阶段二：素材梳理与逐页大纲

1. 读完全部素材，**严禁编造数字**，缺数据明确向用户索取并在 `dataNote` 标明来源。
2. 调用 `ppt_set_outline` 写入简报与逐页大纲（每页一个核心信息 + 唯一原型 + 数据说明）。
3. 等待用户在对话或插件「大纲」页签确认（快路径可与试做合并展示）。

## 4. 阶段三–五：风格候选与锁定（style.json）

- 用户未确定风格/配色时，调用 `ppt_set_style` 传入**最多 3 套候选方案**（已选风格未定配色：1 风格 × 3 配色；风格未选：最多 3 风格各 1 默认配色，绝不做 3×3）。插件会在「风格」页签用真实主题内容渲染 4 张代表页供用户点选锁定。
- 风格与配色均已明确（或快路径）时，直接调用 `ppt_set_style(..., lock: true)` 锁定 `style.json`。
- **严禁**：渐变、模糊阴影、毛玻璃、装饰色条、标题下划线；所有色值必须为 **6 位 hex 不带 `#`**；已锁定的 `style.json` 不可静默修改。

## 5. 阶段六–八：12 原型试做与全量制作

严格使用 12 个标准原型（详见 [版式系统与构建规范](references/layout-and-build.md)）：
`cover` / `section` / `statement` / `points`（≤4项） / `split`（≤6条） / `stats`（≤4项） / `chart` / `compare`（2–3列） / `process`（≤6步） / `table`（≤8行） / `quote` / `closing`。

- **先试做 4–6 页**（总页数更短则全做），覆盖封面、要点、数据/图表、最难页与结尾；调用 `ppt_upsert_slides` 写入并调用 `ppt_build_and_qa` 验证。
- 收到用户确认后再补全剩余页面（`mode: "replace"` 或 `"append"`），单页微调用 `mode: "patch"`。
- **超限条目严禁静默截断**，必须拆页；反馈按层次修复：美感 → `style.json`，单页版式 → 换原型，文案/数据 → 改槽位。

## 6. 三层质检与退出条件

每次试做或全量完稿后，必须调用 `ppt_build_and_qa`（清单见 [三层质检协议](references/qa-protocol.md)）：

1. **测量层（10.1）**：必须达到 **0 错误**（越界、重叠、间距不足、对齐偏差、字号过小、文字溢出、图片变形）；若有错，先修 `content.json` / `style.json` 再重跑。
2. **视觉层（10.2）**：若返回了整页 PNG 与 `quadrants` 2× 四象限图路径且模型支持读图，逐页核查四象限后汇报具体依据；若未看图或无 LibreOffice，明确标注「视觉层待复核/已降级」，绝不宣称视觉通过。
3. **结构与文案（10.5）**：确保 `validate.py`（OOXML）与 `slide_text.py`（无 TODO/TBD/lorem 占位词）通过。
4. 交付时提醒用户可在右侧「PPT 工坊」右上角一键导出 `.pptx` 或 PDF。
