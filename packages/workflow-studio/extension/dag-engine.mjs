export const MAX_NODES = 60;
export const MAX_EDGES = 120;
export const MAX_REJECT_LOOPS = 10;

export const NODE_PHASES = Object.freeze(['plan', 'design', 'build', 'verify', 'release']);
export const SHOWCASE_SECTIONS = Object.freeze(['blueprint', 'features', 'progress']);
export const NODE_STATUSES = Object.freeze([
  'locked',
  'active',
  'awaiting_approval',
  'passed',
  'rejected',
  'skipped',
]);
export const EDGE_TYPES = Object.freeze(['next', 'reject']);
export const ARTIFACT_KINDS = Object.freeze([
  'text',
  'markdown',
  'mermaid',
  'json_checklist',
  'file_ref',
  'blob',
  'upstream_artifact',
]);

const NODE_KEY_RE = /^[a-z][a-z0-9_-]{1,47}$/;
const SLOT_KEY_RE = /^[a-z][a-z0-9_-]{1,47}$/;

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value, maxLen = 2000) {
  return String(value ?? '').trim().slice(0, maxLen);
}

export function normalizeSlot(raw, direction) {
  if (!isObject(raw)) throw new Error(`${direction} 契约项必须是对象`);
  const key = cleanString(raw.key, 64);
  if (!SLOT_KEY_RE.test(key)) {
    throw new Error(`${direction} 契约 key "${key}" 格式无效（需小写字母开头，2-48 位字母/数字/_/-）`);
  }
  const label = cleanString(raw.label || key, 120);
  const kind = ARTIFACT_KINDS.includes(raw.kind)
    ? raw.kind
    : direction === 'input' ? 'text' : 'markdown';
  const required = raw.required !== false;
  const rules = Array.isArray(raw.rules) ? raw.rules.filter(isObject).slice(0, 12) : [];
  const normalized = { key, label, kind, required, rules };
  if (raw.fromNodeKey) normalized.fromNodeKey = cleanString(raw.fromNodeKey, 64);
  if (raw.fromSlotKey) normalized.fromSlotKey = cleanString(raw.fromSlotKey, 64);
  if (raw.description) normalized.description = cleanString(raw.description, 500);
  return normalized;
}

export function normalizeNode(raw, index = 0) {
  if (!isObject(raw)) throw new Error(`节点[${index}] 格式无效`);
  const nodeKey = cleanString(raw.nodeKey, 64);
  if (!NODE_KEY_RE.test(nodeKey)) {
    throw new Error(`节点 key "${nodeKey}" 格式无效（需小写字母开头，2-48 位字母/数字/_/-）`);
  }
  const title = cleanString(raw.title, 120);
  if (!title) throw new Error(`节点 "${nodeKey}" 缺少标题`);

  const phase = NODE_PHASES.includes(raw.phase) ? raw.phase : 'build';
  const showcaseSection = SHOWCASE_SECTIONS.includes(raw.showcaseSection)
    ? raw.showcaseSection
    : 'progress';
  const iconTone = ['ocean', 'teal', 'violet', 'emerald', 'amber'].includes(raw.iconTone)
    ? raw.iconTone
    : phase === 'plan' ? 'ocean'
    : phase === 'design' ? 'teal'
    : phase === 'build' ? 'emerald'
    : phase === 'verify' ? 'violet'
    : 'amber';

  const inputs = Array.isArray(raw.inputs) ? raw.inputs.map((s) => normalizeSlot(s, 'input')) : [];
  const outputs = Array.isArray(raw.outputs) ? raw.outputs.map((s) => normalizeSlot(s, 'output')) : [];

  const seenIn = new Set();
  for (const s of inputs) {
    if (seenIn.has(s.key)) throw new Error(`节点 "${nodeKey}" 存在重复输入 key "${s.key}"`);
    seenIn.add(s.key);
  }
  const seenOut = new Set();
  for (const s of outputs) {
    if (seenOut.has(s.key)) throw new Error(`节点 "${nodeKey}" 存在重复输出 key "${s.key}"`);
    seenOut.add(s.key);
  }

  const rawGate = isObject(raw.gate) ? raw.gate : {};
  const humanApproval = rawGate.humanApproval === 'required' || rawGate.humanApproval === true
    ? 'required'
    : 'auto';
  const mode = rawGate.mode === 'soft' ? 'soft' : 'strict';
  const allowSkip = Boolean(rawGate.allowSkip);
  const allowRejectTo = Array.isArray(rawGate.allowRejectTo)
    ? [...new Set(rawGate.allowRejectTo.map((k) => cleanString(k, 64)).filter((k) => NODE_KEY_RE.test(k)))]
    : [];
  const approvalPrompt = cleanString(rawGate.approvalPrompt || '', 400);

  const pos = isObject(raw.position) ? raw.position : {};
  const x = Number.isFinite(Number(pos.x)) ? Math.round(Number(pos.x)) : 60 + index * 290;
  const y = Number.isFinite(Number(pos.y)) ? Math.round(Number(pos.y)) : 180;

  return {
    nodeKey,
    title,
    phase,
    iconTone,
    description: cleanString(raw.description || '', 1000),
    showcaseSection,
    position: { x, y },
    inputs,
    outputs,
    gate: {
      mode,
      humanApproval,
      approvalPrompt,
      allowRejectTo,
      allowSkip,
    },
  };
}

export function normalizeEdge(raw, index = 0) {
  if (!isObject(raw)) throw new Error(`连线[${index}] 格式无效`);
  const from = cleanString(raw.from, 64);
  const to = cleanString(raw.to, 64);
  const type = EDGE_TYPES.includes(raw.type) ? raw.type : 'next';
  const id = cleanString(raw.id || `${from}__${type}__${to}`, 140);
  const label = cleanString(raw.label || (type === 'reject' ? '驳回返工' : ''), 80);
  return { id, from, to, type, label };
}

/**
 * Pure DAG validator using Kahn's topological sort on forward ('next') edges.
 * Reject edges ('reject') are validated separately so review loops are allowed safely.
 */
export function validateGraph(rawGraph) {
  const errors = [];
  const warnings = [];
  if (!isObject(rawGraph)) {
    return { valid: false, errors: ['图结构必须是对象'], warnings, normalized: null, topologicalOrder: [], entryNodes: [], terminalNodes: [] };
  }
  const rawNodes = Array.isArray(rawGraph.nodes) ? rawGraph.nodes : [];
  const rawEdges = Array.isArray(rawGraph.edges) ? rawGraph.edges : [];

  if (rawNodes.length === 0) {
    errors.push('流程模板至少需要 1 个节点');
  }
  if (rawNodes.length > MAX_NODES) {
    errors.push(`节点数量超出上限（当前 ${rawNodes.length}，上限 ${MAX_NODES}）`);
  }
  if (rawEdges.length > MAX_EDGES) {
    errors.push(`连线数量超出上限（当前 ${rawEdges.length}，上限 ${MAX_EDGES}）`);
  }

  const nodes = [];
  const nodeMap = new Map();
  rawNodes.forEach((raw, idx) => {
    try {
      const node = normalizeNode(raw, idx);
      if (nodeMap.has(node.nodeKey)) {
        errors.push(`存在重复节点 key "${node.nodeKey}"`);
      } else {
        nodeMap.set(node.nodeKey, node);
        nodes.push(node);
      }
    } catch (err) {
      errors.push(err.message);
    }
  });

  const edges = [];
  const seenEdgeKeys = new Set();
  rawEdges.forEach((raw, idx) => {
    try {
      const edge = normalizeEdge(raw, idx);
      if (!nodeMap.has(edge.from)) {
        errors.push(`连线起点 "${edge.from}" 不存在`);
        return;
      }
      if (!nodeMap.has(edge.to)) {
        errors.push(`连线终点 "${edge.to}" 不存在`);
        return;
      }
      if (edge.from === edge.to) {
        errors.push(`节点 "${edge.from}" 不能连接到自身`);
        return;
      }
      const dedupeKey = `${edge.from}->${edge.to}:${edge.type}`;
      if (seenEdgeKeys.has(dedupeKey)) {
        warnings.push(`已忽略重复连线 ${edge.from} -> ${edge.to} (${edge.type})`);
        return;
      }
      seenEdgeKeys.add(dedupeKey);
      edges.push(edge);
    } catch (err) {
      errors.push(err.message);
    }
  });

  // Kahn's topological sort on forward ('next') edges
  const inDegree = new Map();
  const outDegree = new Map();
  const adj = new Map();
  for (const node of nodes) {
    inDegree.set(node.nodeKey, 0);
    outDegree.set(node.nodeKey, 0);
    adj.set(node.nodeKey, []);
  }
  const nextEdges = edges.filter((e) => e.type === 'next');
  for (const edge of nextEdges) {
    adj.get(edge.from).push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) || 0) + 1);
    outDegree.set(edge.from, (outDegree.get(edge.from) || 0) + 1);
  }

  const queue = [];
  for (const node of nodes) {
    if (inDegree.get(node.nodeKey) === 0) queue.push(node.nodeKey);
  }
  const entryNodes = [...queue];
  const terminalNodes = nodes.filter((n) => outDegree.get(n.nodeKey) === 0).map((n) => n.nodeKey);

  const topologicalOrder = [];
  while (queue.length > 0) {
    const current = queue.shift();
    topologicalOrder.push(current);
    for (const target of adj.get(current) || []) {
      const deg = inDegree.get(target) - 1;
      inDegree.set(target, deg);
      if (deg === 0) queue.push(target);
    }
  }

  if (nodes.length > 0 && topologicalOrder.length !== nodes.length) {
    const cyclic = nodes.filter((n) => !topologicalOrder.includes(n.nodeKey)).map((n) => n.nodeKey);
    errors.push(`前进边存在环路，违反 DAG 约束（涉及节点：${cyclic.join(', ')}）`);
  }

  if (nodes.length > 0 && entryNodes.length === 0) {
    errors.push('流程缺少入度为 0 的起始节点');
  }

  // Validate upstream_artifact references and reject edges
  const ancestorsCache = new Map();
  const findAncestors = (key) => {
    if (ancestorsCache.has(key)) return ancestorsCache.get(key);
    const visited = new Set();
    const stack = [key];
    while (stack.length) {
      const cur = stack.pop();
      for (const e of nextEdges) {
        if (e.to === cur && !visited.has(e.from)) {
          visited.add(e.from);
          stack.push(e.from);
        }
      }
    }
    ancestorsCache.set(key, visited);
    return visited;
  };

  for (const edge of edges.filter((e) => e.type === 'reject')) {
    const ancestors = findAncestors(edge.from);
    if (!ancestors.has(edge.to)) {
      warnings.push(`驳回边 ${edge.from} -> ${edge.to} 未指向其上游祖先节点`);
    }
  }

  for (const node of nodes) {
    for (const input of node.inputs) {
      if (input.kind === 'upstream_artifact' && input.fromNodeKey) {
        if (!nodeMap.has(input.fromNodeKey)) {
          errors.push(`节点 "${node.nodeKey}" 的上游引用 "${input.fromNodeKey}" 不存在`);
        }
      }
    }
  }

  const viewport = isObject(rawGraph.viewport)
    ? {
        x: Number.isFinite(Number(rawGraph.viewport.x)) ? Number(rawGraph.viewport.x) : 0,
        y: Number.isFinite(Number(rawGraph.viewport.y)) ? Number(rawGraph.viewport.y) : 0,
        zoom: Number.isFinite(Number(rawGraph.viewport.zoom)) ? Number(rawGraph.viewport.zoom) : 1,
      }
    : { x: 0, y: 0, zoom: 1 };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized: { nodes, edges, viewport },
    topologicalOrder,
    entryNodes,
    terminalNodes,
  };
}

export function getPredecessors(graph, nodeKey) {
  return (graph.edges || [])
    .filter((e) => e.type === 'next' && e.to === nodeKey)
    .map((e) => e.from);
}

export function getSuccessors(graph, nodeKey) {
  return (graph.edges || [])
    .filter((e) => e.type === 'next' && e.from === nodeKey)
    .map((e) => e.to);
}

export function getAncestors(graph, nodeKey) {
  const visited = new Set();
  const stack = [nodeKey];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const pred of getPredecessors(graph, cur)) {
      if (!visited.has(pred)) {
        visited.add(pred);
        stack.push(pred);
      }
    }
  }
  return [...visited];
}

export function getDescendants(graph, nodeKey) {
  const visited = new Set();
  const stack = [nodeKey];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const succ of getSuccessors(graph, cur)) {
      if (!visited.has(succ)) {
        visited.add(succ);
        stack.push(succ);
      }
    }
  }
  return [...visited];
}

export function computeInitialNodeStates(graph) {
  const check = validateGraph(graph);
  const entrySet = new Set(check.entryNodes);
  const states = new Map();
  for (const node of graph.nodes || []) {
    states.set(node.nodeKey, entrySet.has(node.nodeKey) ? 'active' : 'locked');
  }
  return states;
}

/**
 * AND-Join unlock: returns nodeKeys currently 'locked' whose ALL 'next' predecessors are passed or skipped.
 */
export function computeUnlockableNodes(graph, statusByNode) {
  const unlockable = [];
  for (const node of graph.nodes || []) {
    const currentStatus = statusByNode.get(node.nodeKey);
    if (currentStatus !== 'locked') continue;
    const preds = getPredecessors(graph, node.nodeKey);
    if (preds.length === 0) {
      unlockable.push(node.nodeKey);
      continue;
    }
    const allDone = preds.every((p) => {
      const st = statusByNode.get(p);
      return st === 'passed' || st === 'skipped';
    });
    if (allDone) unlockable.push(node.nodeKey);
  }
  return unlockable;
}

export function computeRunStatus(graph, statusByNode) {
  const nodes = graph.nodes || [];
  if (nodes.length === 0) return 'active';
  const statuses = nodes.map((n) => statusByNode.get(n.nodeKey) || 'locked');
  if (statuses.every((s) => s === 'passed' || s === 'skipped')) return 'completed';
  if (statuses.some((s) => s === 'rejected')) return 'blocked';
  return 'active';
}
