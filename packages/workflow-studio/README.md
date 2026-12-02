# 规范化开发流（`studio.workflow`）

面向 Pi Studio 的独立可视化规范化开发流程引擎插件，通过 **全局拖拽模板 → 独立流程实例（`WF-xxx`）→ 会话轻量挂载（Attach）** 三层解耦架构，解决 AI 辅助研发中“不知何时截止、UI 反复返工、缺架构图、向领导汇报说不出 1-2-3”的痛点。

## 核心能力

1. **Dify 风格拖拽式流程编排画布**：
   - 基于 React Flow (`@xyflow/react`) 与 `@dagrejs/dagre` 自动排版，支持自由拖拽节点、端口 `+` 快速插入、节点与画布右键菜单、并行分支与驳回返工虚线弧线。
   - 每个节点声明输入契约、输出契约、JSON 校验规则（字数、必填章节、Mermaid 架构图检测、能力清单项数）与人类拍板门禁。
2. **独立流程实例与人工拍板隔离**：
   - 启动实例时自动冻结当前模板快照，不强绑定任何代码仓库或目录；
   - 人类决策动作（`拍板通过` / `驳回返工`）仅存在于沙箱 UI 的特权 RPC 通道，**绝不暴露给 LLM Tool**，从底层杜绝模型越权跳步。
3. **跨会话轻量挂载与 8 个正交模型工具**：
   - 未挂载流程的对话 **0 Token** 注入；已挂载对话 `agent.sections` 严格封顶 **≤ 180 Tokens**；
   - 在常规项目会话与无目录的临时对话中均可调用 `workflow_list_templates`、`workflow_list_runs`、`workflow_start_run`、`workflow_attach_run`、`workflow_get_state`、`workflow_submit_artifact`、`workflow_advance_node`、`workflow_get_overview`。
4. **1-2-3 领导汇报视图**：
   - 自动聚合各阶段验收产物为「01 蓝图与架构 / 02 核心功能与截止边界 / 03 实时进度与 3 分钟演示剧本」，支持全屏演示与离线导出单页 HTML 汇报包。

## 数据隔离

所有模板、实例、产物与附件均保存在 Pi Studio 为插件分配的私有数据目录（`~/.pi-studio/data/plugin-data/studio.workflow/studio.workflow/workflow.sqlite` 与 `blobs/`），不触碰任何代码仓库或 `.git` 目录。
