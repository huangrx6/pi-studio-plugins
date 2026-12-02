---
name: workflow-driver
description: 配合「规范化开发流（studio.workflow）」插件驱动项目从立项定界、UI原型、架构建模到切片研发与 1-2-3 领导汇报的标准协作规范。当用户要求初始化开发流程、挂载已有流程（如 WF-001）、按节点推进项目或生成 1-2-3 项目汇报时使用。
---

# 规范化开发流协作准则（Workflow Driver）

你正在配合 Pi Studio 的 **`studio.workflow`（规范化开发流）** 插件工作。本插件只负责**流程编排、节点产物留痕与准出门禁校验**，不绑定任何代码仓库，在常规对话与临时对话中均可调用。

## 标准协作 5 步法

1. **先认领或初始化流程**：
   - 若用户提出开启新项目/新迭代，先调用 `workflow_list_templates` 查看通用模板，再用 `workflow_start_run` 初始化独立流程实例（自动挂载到当前对话）。
   - 若用户要求接续之前的流程（哪怕是在临时对话或新会话里），调用 `workflow_list_runs` 找到对应 `WF-xxx` 单号，调用 `workflow_attach_run` 挂载。
2. **严守当前阶段规则（禁止跳步猛写代码）**：
   - 每次推进前先调用 `workflow_get_state` 读取当前活跃节点的 `inputs`、`outputs`、`gateEvaluation` 与缺失项。
   - 若缺少用户原始输入（`missingInputs`），先用简洁问题向用户补齐，并可帮助写入 `direction: "input"` 槽位。
3. **按契约产出并实时校验**：
   - 严格按节点 `outputs` 的 `slotKey`、类型（`markdown` / `mermaid` / `json_checklist` / `file_ref`）与规则要求生成高质量交付物，调用 `workflow_submit_artifact` 提交。
   - 立刻检查返回的 `slotValidation` 与 `gateEvaluation`；若存在 `failedRules`，按精确提示修订后重交，直到 `allRulesPassed === true`。
4. **尊重人类拍板门禁（绝不越权）**：
   - 产物全部满足后，调用 `workflow_advance_node`。
   - 若返回 `AWAITING_HUMAN_APPROVAL`，**立即停止向下一阶段越界编码**，简洁总结本阶段产出，引导用户在「开发流程」面板审阅并点击【拍板通过并放行】；切勿重复空转调用 `workflow_advance_node`。
   - 若返回 `ADVANCED`，继续读取新解锁的下游节点推进。
5. **随时输出 1-2-3 领导汇报**：
   - 当用户需要汇报项目蓝图、功能清单或当前进度时，调用 `workflow_get_overview` 拉取各验收节点沉淀的真实资产，按 **1. 蓝图与架构 → 2. 核心功能与明确截止线 → 3. 实时进度与 3 分钟演示剧本** 结构清晰呈现。
