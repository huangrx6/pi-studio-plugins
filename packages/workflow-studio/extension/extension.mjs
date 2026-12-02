import { watch } from 'node:fs';
import { validateGraph } from './dag-engine.mjs';
import { createSectionProjector } from './section-projector.mjs';
import { RUN_STATUSES, openWorkflowStore } from './store.mjs';

function jsonResult(value) {
  return { output: [{ type: 'text', text: JSON.stringify(value) }] };
}

function resolveConversationId(api, context) {
  const id = api?.conversationId ?? context?.durableSessionId ?? context?.sessionId ?? null;
  return id === null || id === undefined ? null : String(id);
}

function buildWorkflowTools(store, onMutated) {
  const runRefSchema = {
    type: 'string',
    maxLength: 120,
    description: '流程实例短单号（如 WF-001）或 UUID。若当前会话已挂载流程实例，可省略此参数自动解析。',
  };

  return [
    {
      name: 'workflow_list_templates',
      description: '列出全局通用规范化开发流程模板及其节点概览（不绑定任何项目，常规会话与临时会话均可调用）。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          includeArchived: { type: 'boolean', default: false },
        },
      },
      async execute({ includeArchived = false } = {}) {
        const templates = store.listTemplates({ includeArchived, includeGraph: false });
        return jsonResult({ templates, total: templates.length });
      },
    },
    {
      name: 'workflow_list_runs',
      description: '查询进行中、阻塞、已完成或已归档的独立流程实例（WF-xxx），支持按状态、关键词、标签筛选，用于跨会话快速找回流程。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['all', ...RUN_STATUSES], default: 'all' },
          search: { type: 'string', maxLength: 120 },
          tag: { type: 'string', maxLength: 40 },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          offset: { type: 'integer', minimum: 0, default: 0 },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const page = store.listRuns(args);
        const attachedRunId = convId ? store.getAttachedRunId(convId) : null;
        return jsonResult({ ...page, attachedRunId });
      },
    },
    {
      name: 'workflow_start_run',
      description: '基于某个通用模板初始化一个新的独立流程实例（自动冻结当前模板快照），并默认挂载到当前对话（支持常规对话与临时对话）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          templateRef: { type: 'string', maxLength: 120, description: '模板 slug（如 new-project-0-1）、名称或 UUID。' },
          title: { type: 'string', minLength: 1, maxLength: 160, description: '本次项目或功能的清晰标题。' },
          summary: { type: 'string', maxLength: 1000, description: '可选的一句话目标背景。' },
          tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 40 } },
          workspaceHint: { type: 'string', maxLength: 260, description: '可选的软路径线索（绝不强绑定项目）。' },
          attach: { type: 'boolean', default: true, description: '是否自动挂载到当前对话，默认 true。' },
        },
        required: ['templateRef', 'title'],
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const run = store.startRun({ ...args, conversationId: convId });
        onMutated();
        return jsonResult({
          runId: run.id,
          runCode: run.runCode,
          title: run.title,
          templateName: run.templateName,
          templateVersion: run.templateVersion,
          attached: Boolean(args.attach !== false && convId),
          activeNodes: run.activeNodes,
          nextActionHint: '流程已初始化。请调用 workflow_get_state 查看首节点的输入要求与必填输出契约。',
        });
      },
    },
    {
      name: 'workflow_attach_run',
      description: '将指定流程实例挂载到当前对话（传 runRef: null 可取消挂载），使后续轮次以 ≤180 Tokens 的轻量摘要持续感知流程卡点；未挂载对话零 Token 注入。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runRef: {
            type: ['string', 'null'],
            maxLength: 120,
            description: '目标流程实例单号（如 WF-001）或 UUID；传 null 取消当前对话挂载。',
          },
        },
        required: ['runRef'],
      },
      async execute({ runRef }, api) {
        const convId = resolveConversationId(api);
        if (!convId) throw new Error('当前上下文缺少 conversationId，无法执行会话挂载');
        const result = store.attachSession(convId, runRef);
        onMutated();
        return jsonResult(result);
      },
    },
    {
      name: 'workflow_get_state',
      description: '读取流程实例当前活跃节点（或指定节点）的目标说明、输入要求、输出契约、校验规则、缺失项与上游已验收产物摘要。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runRef: runRefSchema,
          nodeKey: { type: 'string', maxLength: 64, description: '可选；省略时自动聚焦所有活跃节点。' },
          previewChars: { type: 'integer', minimum: 200, maximum: 12000, default: 2000 },
        },
      },
      async execute({ runRef, nodeKey, previewChars = 2000 } = {}, api) {
        const convId = resolveConversationId(api);
        const detail = store.getRunDetail(runRef, { conversationId: convId, previewChars });
        const focusNodes = nodeKey
          ? detail.nodes.filter((n) => n.nodeKey === nodeKey)
          : detail.nodes.filter((n) => ['active', 'awaiting_approval', 'rejected'].includes(n.state.status));
        const selected = focusNodes.length > 0 ? focusNodes : detail.nodes.slice(-1);
        return jsonResult({
          runId: detail.id,
          runCode: detail.runCode,
          title: detail.title,
          status: detail.status,
          revision: detail.revision,
          progress: detail.progress,
          nodes: selected.map((n) => ({
            nodeKey: n.nodeKey,
            title: n.title,
            description: n.description,
            status: n.state.status,
            humanApproval: n.gate.humanApproval,
            inputs: n.inputs,
            outputs: n.outputs,
            gateEvaluation: n.gateEvaluation,
            artifacts: n.artifacts.map((a) => ({
              direction: a.direction,
              slotKey: a.slotKey,
              kind: a.kind,
              version: a.version,
              fileRef: a.fileRef,
              contentPreview: a.contentPreview,
              truncated: a.truncated,
              validation: a.validation,
            })),
            latestDecision: n.decisions[0] || null,
          })),
        });
      },
    },
    {
      name: 'workflow_submit_artifact',
      description: '向当前活跃节点提交输入或输出产物（Markdown、文本、Mermaid 架构图、结构化清单、本地文件路径引用），提交后立即返回声明式门禁预检结果。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runRef: runRefSchema,
          nodeKey: { type: 'string', maxLength: 64, description: '目标节点 key；省略时自动定位当前活跃节点。' },
          direction: { type: 'string', enum: ['input', 'output'], default: 'output' },
          slotKey: { type: 'string', minLength: 1, maxLength: 64, description: '节点契约中声明的槽位 key（如 one_pager、arch_diagram）。' },
          contentText: { type: 'string', maxLength: 200000, description: '产物正文内容（Markdown / 文本 / Mermaid / 清单）。' },
          fileRef: { type: 'string', maxLength: 600, description: '可选本地文件路径引用（如原型 HTML 路径、Excalidraw 导出路径）。' },
          revision: { type: 'integer', minimum: 1, description: '可选乐观锁版本号。' },
        },
        required: ['slotKey'],
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const result = store.submitArtifact({ ...args, conversationId: convId, submittedBy: 'agent' });
        onMutated();
        return jsonResult(result);
      },
    },
    {
      name: 'workflow_advance_node',
      description: '触发当前节点准出门禁校验并尝试流转至下一节点。若缺项或校验失败返回 BLOCKED；若节点开启了人工拍板门禁，仅会置为 AWAITING_HUMAN_APPROVAL，模型无法替人类审批。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runRef: runRefSchema,
          nodeKey: { type: 'string', maxLength: 64 },
          revision: { type: 'integer', minimum: 1 },
        },
      },
      async execute(args = {}, api) {
        const convId = resolveConversationId(api);
        const result = store.advanceNodeByAgent({ ...args, conversationId: convId });
        onMutated();
        return jsonResult(result);
      },
    },
    {
      name: 'workflow_get_overview',
      description: '一键聚合流程实例的 1-2-3 全景成果（1 蓝图与架构、2 核心功能与截止边界、3 进度与验收记录），适合跨会话恢复上下文或面向领导输出汇报。',
      replay: 'safe',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runRef: runRefSchema,
          previewChars: { type: 'integer', minimum: 200, maximum: 8000, default: 1200 },
        },
      },
      async execute({ runRef, previewChars = 1200 } = {}, api) {
        const convId = resolveConversationId(api);
        return jsonResult(store.getRunOverview(runRef, { conversationId: convId, previewChars }));
      },
    },
  ];
}

const CHIP_STATUS = Object.freeze({
  active: '进行中',
  awaiting_approval: '待拍板',
  rejected: '待返工',
  passed: '已通过',
  locked: '未解锁',
  skipped: '已跳过',
});

export function activate({ dataDirectory, now }) {
  const store = openWorkflowStore(dataDirectory, now);
  const projector = createSectionProjector(store);
  const subscribers = new Set();
  let watcher = null;
  let watchTimer = null;

  const notifySubscribers = () => {
    for (const refresh of subscribers) {
      try { refresh(); } catch { /* ignore failed UI refresh */ }
    }
  };

  const stopWatcher = () => {
    if (watchTimer) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
  };

  const ensureWatcher = () => {
    if (watcher || subscribers.size === 0) return;
    try {
      watcher = watch(dataDirectory, (_eventType, filename) => {
        if (filename && !String(filename).startsWith('workflow.sqlite')) return;
        if (watchTimer) clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          watchTimer = null;
          try {
            if (store.hasExternalChange()) notifySubscribers();
          } catch { /* ignore transient sqlite lock */ }
        }, 180);
      });
      watcher.on('error', () => stopWatcher());
    } catch {
      stopWatcher();
    }
  };

  const buildMainSnapshot = (context) => {
    const convId = resolveConversationId(null, context);
    const attachedRunId = convId ? store.getAttachedRunId(convId) : null;
    const templates = store.listTemplates({ includeArchived: false, includeGraph: true });
    const runsPage = store.listRuns({ status: 'all', limit: 50, offset: 0 });
    const activeRunRef = context?.viewParams?.selectedRunId || attachedRunId || runsPage.runs[0]?.id || null;
    let selectedRun = null;
    if (activeRunRef) {
      try {
        selectedRun = store.getRunDetail(activeRunRef, { previewChars: 6000 });
      } catch {
        selectedRun = null;
      }
    }
    const attachedSectionPreview = convId ? (projector.renderForConversation(convId) || null) : null;
    return {
      viewData: {
        conversationId: convId,
        cwd: context?.cwd || '',
        attachedRunId,
        attachedSectionPreview,
        templates,
        runs: runsPage.runs,
        selectedRun,
        versionStamp: store.getVersionStamp(),
      },
    };
  };

  const buildChipSnapshot = (context) => {
    const convId = resolveConversationId(null, context);
    const attachedRunId = convId ? store.getAttachedRunId(convId) : null;
    if (!attachedRunId) {
      return [{ kind: 'text', text: '流程：未挂载' }];
    }
    try {
      const detail = store.getRunDetail(attachedRunId, { previewChars: 0 });
      const active = detail.activeNodes[0];
      const suffix = active
        ? `${active.title} · ${CHIP_STATUS[active.status] || active.status}`
        : `${detail.progress.passed}/${detail.progress.total} 已完成`;
      const tone = active?.status === 'awaiting_approval'
        ? 'warning'
        : active?.status === 'rejected'
        ? 'error'
        : detail.status === 'completed'
        ? 'success'
        : 'info';
      return [
        { kind: 'badge', label: detail.runCode, tone },
        { kind: 'text', text: suffix },
      ];
    } catch {
      return [{ kind: 'text', text: '流程：未挂载' }];
    }
  };

  const subscribeWith = (builder) => (context, publish) => {
    const refresh = () => {
      if (!context.signal?.aborted) publish(builder(context));
    };
    refresh();
    subscribers.add(refresh);
    ensureWatcher();
    return () => {
      subscribers.delete(refresh);
      if (subscribers.size === 0) stopWatcher();
    };
  };

  return {
    durableExtension: {
      name: 'studio.workflow',
      tools: buildWorkflowTools(store, notifySubscribers),
      sections: [
        {
          key: 'workflow-active-context',
          tag: false,
          render(input) {
            return projector.renderForConversation(input?.conversationId);
          },
        },
      ],
    },
    dataSources: {
      'workflow-data': {
        read: buildMainSnapshot,
        subscribe: subscribeWith(buildMainSnapshot),
        invoke(context, method, params = {}) {
          context.signal?.throwIfAborted();
          const convId = resolveConversationId(null, context);
          let result;
          let shouldNotify = true;

          switch (method) {
            case 'listTemplates':
              shouldNotify = false;
              result = store.listTemplates(params);
              break;
            case 'getTemplate':
              shouldNotify = false;
              result = store.getTemplate(params?.id || params?.ref);
              break;
            case 'createTemplate':
              result = store.createTemplate(params);
              break;
            case 'duplicateTemplate':
              result = store.duplicateTemplate(params?.id || params?.ref, params?.name);
              break;
            case 'saveTemplate':
              result = store.saveTemplate(params);
              break;
            case 'archiveTemplate':
              result = store.archiveTemplate(params?.id || params?.ref, params?.archived !== false);
              break;
            case 'validateTemplate':
              shouldNotify = false;
              result = validateGraph(params?.graph || store.getTemplate(params?.id || params?.ref).graph);
              break;
            case 'listRuns':
              shouldNotify = false;
              result = store.listRuns(params);
              break;
            case 'getRunDetail':
              shouldNotify = false;
              result = store.getRunDetail(params?.runRef || params?.id, { conversationId: convId, previewChars: params?.previewChars || 6000 });
              break;
            case 'startRun':
              result = store.startRun({
                ...params,
                conversationId: params?.attach === false ? null : convId,
                workspaceHint: params?.workspaceHint ?? (context?.cwd || null),
              });
              break;
            case 'archiveRun':
              result = store.archiveRun(params?.runRef || params?.id, params?.archived !== false);
              break;
            case 'attachSession':
              if (!convId) throw new Error('当前面板未关联活动对话，请在对话中打开或让模型调用 workflow_attach_run');
              result = store.attachSession(convId, params?.runRef ?? null);
              break;
            case 'submitArtifact':
              result = store.submitArtifact({ ...params, conversationId: convId, submittedBy: 'user' });
              break;
            case 'getArtifactFull':
              shouldNotify = false;
              result = store.getArtifactFull(params?.runRef || params?.id, params?.nodeKey, params?.direction || 'output', params?.slotKey, convId);
              break;
            case 'decideNode':
              // PRIVILEGED UI-ONLY HUMAN DECISION CHANNEL
              result = store.decideNode({
                runId: params?.runId || params?.runRef,
                nodeKey: params?.nodeKey,
                decision: params?.decision,
                targetNodeKey: params?.targetNodeKey || null,
                comment: params?.comment || '',
                forceApprove: Boolean(params?.forceApprove),
              });
              break;
            case 'getRunOverview':
              shouldNotify = false;
              result = store.getRunOverview(params?.runRef || params?.id, { conversationId: convId, previewChars: params?.previewChars || 4000 });
              break;
            default:
              throw new Error(`未知规范化开发流方法：${method}`);
          }

          if (shouldNotify) notifySubscribers();
          return result;
        },
      },
      'workflow-chip-data': {
        read: buildChipSnapshot,
        subscribe: subscribeWith(buildChipSnapshot),
      },
    },
    cleanup() {
      subscribers.clear();
      projector.clear();
      stopWatcher();
      store.close();
    },
  };
}
