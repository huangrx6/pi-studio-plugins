const MAX_CACHE_ENTRIES = 256;

const STATUS_ZH = Object.freeze({
  locked: '未解锁',
  active: '进行中',
  awaiting_approval: '待人工拍板',
  passed: '已通过',
  rejected: '已驳回返工',
  skipped: '已跳过',
});

/**
 * Projects a strictly bounded (<= 180 tokens) active workflow pointer for attached conversations.
 * Unattached conversations ALWAYS receive `undefined` (0 tokens injected).
 */
export function createSectionProjector(store) {
  const cache = new Map();

  function setCache(key, entry) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function renderForConversation(conversationId) {
    const convKey = String(conversationId ?? '').trim();
    if (!convKey) return undefined;

    const stamp = store.getVersionStamp();
    const cached = cache.get(convKey);
    if (cached && cached.stamp === stamp) {
      return cached.text;
    }

    const runId = store.getAttachedRunId(convKey);
    if (!runId) {
      setCache(convKey, { stamp, text: undefined });
      return undefined;
    }

    let detail;
    try {
      detail = store.getRunDetail(runId, { previewChars: 0 });
    } catch {
      setCache(convKey, { stamp, text: undefined });
      return undefined;
    }

    if (detail.status === 'archived') {
      setCache(convKey, { stamp, text: undefined });
      return undefined;
    }

    const focusNodes = detail.nodes.filter((n) =>
      ['active', 'awaiting_approval', 'rejected'].includes(n.state.status),
    );
    const primary = focusNodes[0] || detail.nodes[detail.nodes.length - 1];
    if (!primary) {
      setCache(convKey, { stamp, text: undefined });
      return undefined;
    }

    const gate = primary.gateEvaluation;
    const missingItems = [
      ...(gate?.missingInputs || []).map((i) => `输入:${i.slotKey}`),
      ...(gate?.missingOutputs || []).map((o) => `输出:${o.slotKey}`),
      ...(gate?.failedRules || []).map((f) => `校验:${f.slotKey}`),
    ];
    const gateLine = missingItems.length > 0
      ? `待补齐 [${missingItems.slice(0, 4).join(', ')}]`
      : gate?.requiresHumanApproval && primary.state.status !== 'passed'
      ? '机器校验已全绿，等待用户在「开发流程」面板点击【人工拍板】'
      : '门禁已满足，可调用 workflow_advance_node 流转';

    const statusLabel = STATUS_ZH[primary.state.status] || primary.state.status;
    const titleShort = detail.title.slice(0, 40);
    const text = [
      `[Active Workflow] ${detail.runCode}「${titleShort}」| 模板: ${detail.templateName}(v${detail.templateVersion}) | 进度: ${detail.progress.passed}/${detail.progress.total}`,
      `当前活跃节点: ${primary.nodeKey} (${primary.title}) | 状态: ${statusLabel}${focusNodes.length > 1 ? ` (+${focusNodes.length - 1} 并行节点)` : ''}`,
      `门禁状态: ${gateLine}`,
      '操作规范: 查规则调 workflow_get_state，交产物调 workflow_submit_artifact，流转调 workflow_advance_node；禁止绕过当前阶段直接进入下游开发，人类拍板门禁须由用户在面板点击放行。',
    ].join('\n');

    try { store.touchSessionAttachment(convKey); } catch { /* ignore read-only race */ }
    setCache(convKey, { stamp, text });
    return text;
  }

  function clear() {
    cache.clear();
  }

  return { renderForConversation, clear };
}
