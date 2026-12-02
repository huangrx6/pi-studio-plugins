import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type NodeChange,
} from '@xyflow/react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GitBranch,
  Hand,
  HelpCircle,
  LayoutGrid,
  Map as MapIcon,
  Maximize2,
  MessageSquarePlus,
  Minus,
  MousePointer2,
  Play,
  Plus,
  Redo2,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react';
import {
  invoke,
  notifyHost,
  openTemporaryChatForRun,
  queryView,
  useWorkflowBridge,
} from './bridge';
import { CanvasContextMenu, type ContextMenuState } from './CanvasContextMenu';
import { autoLayoutGraph, wouldCreateForwardCycle } from './layout';
import { NodeInspectorDrawer } from './NodeInspectorDrawer';
import { PiSelect } from './PiSelect';
import { RejectEdge } from './RejectEdge';
import { ShowcaseView } from './ShowcaseView';
import type {
  ActiveTab,
  WorkflowEdgeDef,
  WorkflowGraph,
  WorkflowNodeDef,
  WorkflowRunDetail,
  WorkflowTemplate,
} from './types';
import { WorkflowNodeCard, type StudioFlowNode } from './WorkflowNodeCard';

const nodeTypes = { studioNode: WorkflowNodeCard };
const edgeTypes = { rejectEdge: RejectEdge };

function uniqueNodeKey(nodes: WorkflowNodeDef[], base: string): string {
  const existing = new Set(nodes.map((n) => n.nodeKey));
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+/, '') || 'stage';
  if (!existing.has(clean)) return clean;
  let i = 2;
  while (existing.has(`${clean}_${i}`)) i += 1;
  return `${clean}_${i}`;
}

function estimateTokens(text: string | null): number {
  if (!text) return 0;
  return Math.min(180, Math.max(24, Math.round(text.length * 0.55)));
}

function WorkflowWorkspaceInner() {
  const { snapshot, loading, error, scheme } = useWorkflowBridge();
  const rf = useReactFlow();

  const [activeTab, setActiveTab] = useState<ActiveTab>('canvas');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [draftTemplateId, setDraftTemplateId] = useState<string>('');
  const [draftGraph, setDraftGraph] = useState<WorkflowGraph | null>(null);
  const [draftRevision, setDraftRevision] = useState<number>(1);
  const [undoStack, setUndoStack] = useState<WorkflowGraph[]>([]);
  const [redoStack, setRedoStack] = useState<WorkflowGraph[]>([]);

  const [selectedEditNodeKey, setSelectedEditNodeKey] = useState<string | null>(null);
  const [selectedRunNodeKey, setSelectedRunNodeKey] = useState<string | null>(null);
  const [optimisticRun, setOptimisticRun] = useState<WorkflowRunDetail | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toolMode, setToolMode] = useState<'select' | 'pan'>('select');
  const [showMiniMap, setShowMiniMap] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);

  const [openDropdown, setOpenDropdown] = useState<'left' | 'attach' | 'help' | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [startTemplateId, setStartTemplateId] = useState('');
  const [newRunTitle, setNewRunTitle] = useState('');
  const [newRunSummary, setNewRunSummary] = useState('');
  const [newRunTags, setNewRunTags] = useState('');
  const [newRunAttach, setNewRunAttach] = useState(true);
  const [startingRun, setStartingRun] = useState(false);
  const [startError, setStartError] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2800);
  }, []);

  const templates = snapshot?.templates || [];
  const runs = snapshot?.runs || [];
  const selectedRun: WorkflowRunDetail | null = useMemo(() => {
    const serverRun = snapshot?.selectedRun || null;
    if (optimisticRun && (!serverRun || serverRun.id !== optimisticRun.id)) {
      return optimisticRun;
    }
    return serverRun;
  }, [snapshot?.selectedRun, optimisticRun]);

  // Clear optimistic run once host snapshot reflects it
  useEffect(() => {
    if (optimisticRun && snapshot?.selectedRun?.id === optimisticRun.id) {
      setOptimisticRun(null);
    }
  }, [optimisticRun, snapshot?.selectedRun]);

  const activeTemplate: WorkflowTemplate | null = useMemo(() => {
    if (!templates.length) return null;
    return templates.find((t) => t.id === selectedTemplateId) || templates[0];
  }, [templates, selectedTemplateId]);

  const loadTemplateIntoCanvas = useCallback(
    (tpl: WorkflowTemplate) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setSelectedTemplateId(tpl.id);
      setDraftTemplateId(tpl.id);
      setDraftGraph(tpl.graph);
      setDraftRevision(tpl.revision);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedEditNodeKey(null);
      window.setTimeout(() => {
        try {
          rf.fitView({ padding: 0.24, duration: 220 });
        } catch {
          /* ignore before mount */
        }
      }, 40);
    },
    [rf],
  );

  // Sync draft graph when switching templates or receiving newer server revision
  useEffect(() => {
    if (!activeTemplate) return;
    if (draftTemplateId !== activeTemplate.id) {
      loadTemplateIntoCanvas(activeTemplate);
    } else if (!draftGraph || activeTemplate.revision > draftRevision) {
      setDraftGraph(activeTemplate.graph);
      setDraftRevision(activeTemplate.revision);
    }
  }, [activeTemplate, draftTemplateId, draftGraph, draftRevision, loadTemplateIntoCanvas]);

  const openStartRunModal = useCallback(
    (preferredTpl?: WorkflowTemplate | null) => {
      const tpl = preferredTpl || activeTemplate || templates[0] || null;
      setStartTemplateId(tpl?.id || '');
      setNewRunTitle(tpl ? `${tpl.name} · 新项目` : '新研发流程实例');
      setNewRunSummary('');
      setNewRunTags('');
      setNewRunAttach(Boolean(snapshot?.conversationId));
      setStartError('');
      setStartModalOpen(true);
    },
    [activeTemplate, templates, snapshot?.conversationId],
  );

  useEffect(() => {
    if (!startModalOpen && !openDropdown) return;
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (startModalOpen) setStartModalOpen(false);
        else setOpenDropdown(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [startModalOpen, openDropdown]);

  // Auto-select active run node when entering run mode
  useEffect(() => {
    if (activeTab === 'runner' && selectedRun && !selectedRunNodeKey) {
      const focus = selectedRun.nodes.find((n) => ['awaiting_approval', 'rejected', 'active'].includes(n.state.status));
      if (focus) setSelectedRunNodeKey(focus.nodeKey);
    }
  }, [activeTab, selectedRun, selectedRunNodeKey]);

  const scheduleSaveTemplate = useCallback(
    (nextGraph: WorkflowGraph, templateId: string, revision: number, bumpVersion = false) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(async () => {
        try {
          const res = await invoke<{ template: WorkflowTemplate }>('saveTemplate', {
            id: templateId,
            revision,
            graph: nextGraph,
            bumpVersion,
          });
          if (res?.template) {
            setDraftRevision(res.template.revision);
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : '保存模板失败');
        }
      }, 300);
    },
    [showToast],
  );

  const commitGraphEdit = useCallback(
    (updater: (prev: WorkflowGraph) => WorkflowGraph, pushUndo = true) => {
      if (!activeTemplate) return;
      setDraftGraph((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        if (pushUndo) {
          setUndoStack((u) => [...u.slice(-24), prev]);
          setRedoStack([]);
        }
        scheduleSaveTemplate(next, activeTemplate.id, draftRevision, false);
        return next;
      });
    },
    [activeTemplate, draftRevision, scheduleSaveTemplate],
  );

  const handleUndo = useCallback(() => {
    if (!undoStack.length || !draftGraph || !activeTemplate) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, draftGraph]);
    setDraftGraph(prev);
    scheduleSaveTemplate(prev, activeTemplate.id, draftRevision, false);
    showToast('已撤销上一步画布修改');
  }, [undoStack, draftGraph, activeTemplate, draftRevision, scheduleSaveTemplate, showToast]);

  const handleRedo = useCallback(() => {
    if (!redoStack.length || !draftGraph || !activeTemplate) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, draftGraph]);
    setDraftGraph(next);
    scheduleSaveTemplate(next, activeTemplate.id, draftRevision, false);
    showToast('已重做画布修改');
  }, [redoStack, draftGraph, activeTemplate, draftRevision, scheduleSaveTemplate, showToast]);

  const addNodeAfter = useCallback(
    (sourceKey: string) => {
      commitGraphEdit((prev) => {
        const src = prev.nodes.find((n) => n.nodeKey === sourceKey);
        const key = uniqueNodeKey(prev.nodes, 'stage');
        const newNode: WorkflowNodeDef = {
          nodeKey: key,
          title: `新阶段 ${prev.nodes.length + 1}`,
          phase: 'build',
          iconTone: 'teal',
          description: '请补充本阶段的目标说明与验收标准。',
          showcaseSection: 'progress',
          position: { x: (src?.position.x ?? 80) + 290, y: src?.position.y ?? 180 },
          inputs: src
            ? [{ key: 'upstream', label: `${src.title} 产出`, kind: 'upstream_artifact', fromNodeKey: src.nodeKey, fromSlotKey: src.outputs[0]?.key || '', required: true, rules: [] }]
            : [],
          outputs: [{ key: 'deliverable', label: '阶段交付物', kind: 'markdown', required: true, rules: [{ type: 'minLength', value: 40 }] }],
          gate: { mode: 'strict', humanApproval: 'required', approvalPrompt: '', allowRejectTo: src ? [src.nodeKey] : [], allowSkip: false },
        };
        const edges = [...prev.edges];
        if (src) {
          edges.push({ id: `e-${src.nodeKey}-${key}`, from: src.nodeKey, to: key, type: 'next', label: '' });
        }
        setSelectedEditNodeKey(key);
        return { ...prev, nodes: [...prev.nodes, newNode], edges };
      });
      showToast('已在后方插入新节点');
    },
    [commitGraphEdit, showToast],
  );

  const addParallelBranch = useCallback(
    (sourceKey: string) => {
      commitGraphEdit((prev) => {
        const src = prev.nodes.find((n) => n.nodeKey === sourceKey);
        if (!src) return prev;
        const key = uniqueNodeKey(prev.nodes, `${sourceKey}_branch`);
        const newNode: WorkflowNodeDef = {
          nodeKey: key,
          title: `${src.title} · 并行分支`,
          phase: src.phase,
          iconTone: 'violet',
          description: '并行推进任务，完成后与主链路汇合解锁下游。',
          showcaseSection: src.showcaseSection,
          position: { x: src.position.x + 290, y: src.position.y + 165 },
          inputs: [{ key: 'upstream', label: `${src.title} 产出`, kind: 'upstream_artifact', fromNodeKey: src.nodeKey, fromSlotKey: src.outputs[0]?.key || '', required: true, rules: [] }],
          outputs: [{ key: 'branch_out', label: '分支交付物', kind: 'markdown', required: true, rules: [{ type: 'minLength', value: 40 }] }],
          gate: { mode: 'strict', humanApproval: 'auto', approvalPrompt: '', allowRejectTo: [], allowSkip: false },
        };
        const edges = [...prev.edges, { id: `e-${src.nodeKey}-${key}`, from: src.nodeKey, to: key, type: 'next' as const, label: '' }];
        setSelectedEditNodeKey(key);
        return { ...prev, nodes: [...prev.nodes, newNode], edges };
      });
      showToast('已添加并行分支节点');
    },
    [commitGraphEdit, showToast],
  );

  const duplicateNode = useCallback(
    (nodeKey: string) => {
      commitGraphEdit((prev) => {
        const src = prev.nodes.find((n) => n.nodeKey === nodeKey);
        if (!src) return prev;
        const key = uniqueNodeKey(prev.nodes, `${src.nodeKey}_copy`);
        const clone: WorkflowNodeDef = {
          ...JSON.parse(JSON.stringify(src)),
          nodeKey: key,
          title: `${src.title} (副本)`,
          position: { x: src.position.x + 48, y: src.position.y + 150 },
        };
        setSelectedEditNodeKey(key);
        return { ...prev, nodes: [...prev.nodes, clone] };
      });
      showToast('已复制节点');
    },
    [commitGraphEdit, showToast],
  );

  const toggleHumanGate = useCallback(
    (nodeKey: string) => {
      commitGraphEdit((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.nodeKey === nodeKey
            ? { ...n, gate: { ...n.gate, humanApproval: n.gate.humanApproval === 'required' ? 'auto' : 'required' } }
            : n,
        ),
      }));
    },
    [commitGraphEdit],
  );

  const deleteNode = useCallback(
    (nodeKey: string) => {
      commitGraphEdit((prev) => {
        if (prev.nodes.length <= 1) {
          showToast('模板至少保留 1 个节点');
          return prev;
        }
        if (selectedEditNodeKey === nodeKey) setSelectedEditNodeKey(null);
        return {
          ...prev,
          nodes: prev.nodes.filter((n) => n.nodeKey !== nodeKey),
          edges: prev.edges.filter((e) => e.from !== nodeKey && e.to !== nodeKey),
        };
      });
      showToast(`已删除节点 ${nodeKey}`);
    },
    [commitGraphEdit, selectedEditNodeKey, showToast],
  );

  const handleValidateDag = useCallback(async (focusNodeKey?: string) => {
    if (!draftGraph) return;
    try {
      const res = await invoke<{ valid: boolean; errors: string[]; warnings: string[]; topologicalOrder: string[] }>(
        'validateTemplate',
        { graph: draftGraph },
      );
      if (res.valid) {
        const prefix = focusNodeKey ? `节点 ${focusNodeKey} 及` : '';
        showToast(`✓ ${prefix} DAG 校验通过（共 ${res.topologicalOrder.length} 节点，无环路）`);
      } else {
        showToast(`✗ DAG 校验未通过：${res.errors[0]}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '校验失败');
    }
  }, [draftGraph, showToast]);

  const handleAutoLayout = useCallback(() => {
    commitGraphEdit((prev) => autoLayoutGraph(prev));
    window.setTimeout(() => rf.fitView({ padding: 0.22, duration: 220 }), 40);
    showToast('已按拓扑序自动排版');
  }, [commitGraphEdit, rf, showToast]);

  const addNodeAtPosition = useCallback(
    (clientX: number, clientY: number) => {
      const flowPos = rf.screenToFlowPosition({ x: clientX, y: clientY });
      commitGraphEdit((prev) => {
        const key = uniqueNodeKey(prev.nodes, 'stage');
        const newNode: WorkflowNodeDef = {
          nodeKey: key,
          title: `新阶段 ${prev.nodes.length + 1}`,
          phase: 'build',
          iconTone: 'ocean',
          description: '请填写该阶段的目标说明与交付物契约。',
          showcaseSection: 'progress',
          position: { x: Math.round(flowPos.x - 120), y: Math.round(flowPos.y - 55) },
          inputs: [],
          outputs: [{ key: 'output_1', label: '阶段交付物', kind: 'markdown', required: true, rules: [{ type: 'minLength', value: 40 }] }],
          gate: { mode: 'strict', humanApproval: 'required', approvalPrompt: '', allowRejectTo: [], allowSkip: false },
        };
        setSelectedEditNodeKey(key);
        return { ...prev, nodes: [...prev.nodes, newNode] };
      });
      showToast('已新建阶段节点');
    },
    [rf, commitGraphEdit, showToast],
  );

  // Keyboard shortcuts for canvas edit mode
  useEffect(() => {
    if (activeTab !== 'canvas') return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selectedEditNodeKey) {
        e.preventDefault();
        duplicateNode(selectedEditNodeKey);
      } else if (e.key === 'Tab' && selectedEditNodeKey) {
        e.preventDefault();
        addNodeAfter(selectedEditNodeKey);
      } else if ((e.key === 'Backspace' || e.key === 'Delete') && selectedEditNodeKey) {
        e.preventDefault();
        deleteNode(selectedEditNodeKey);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, selectedEditNodeKey, handleUndo, handleRedo, duplicateNode, addNodeAfter, deleteNode]);

  // Build React Flow nodes & edges for active view
  const flowNodes: StudioFlowNode[] = useMemo(() => {
    if (activeTab === 'canvas' && draftGraph) {
      const hasIncoming = new Set(draftGraph.edges.filter((e) => e.type === 'next').map((e) => e.to));
      return draftGraph.nodes.map((nodeDef) => ({
        id: nodeDef.nodeKey,
        type: 'studioNode',
        position: nodeDef.position,
        selected: nodeDef.nodeKey === selectedEditNodeKey,
        data: {
          mode: 'edit',
          nodeDef,
          isEntry: !hasIncoming.has(nodeDef.nodeKey),
          onQuickAddNext: addNodeAfter,
          onQuickValidate: (k) => handleValidateDag(k),
          onQuickDuplicate: duplicateNode,
          onOpenContextMenu: (k, x, y) => setContextMenu({ kind: 'node', nodeKey: k, x, y }),
        },
      }));
    }
    if (activeTab === 'runner' && selectedRun) {
      return selectedRun.nodes.map((rn) => ({
        id: rn.nodeKey,
        type: 'studioNode',
        position: rn.position,
        draggable: false,
        selected: rn.nodeKey === selectedRunNodeKey,
        data: {
          mode: 'run',
          nodeDef: rn,
          runStatus: rn.state.status,
          passedAt: rn.state.passedAt,
          gateEval: rn.gateEvaluation,
        },
      }));
    }
    return [];
  }, [
    activeTab,
    draftGraph,
    selectedEditNodeKey,
    selectedRun,
    selectedRunNodeKey,
    addNodeAfter,
    handleValidateDag,
    duplicateNode,
  ]);

  const flowEdges: Edge[] = useMemo(() => {
    const rawEdges: WorkflowEdgeDef[] =
      activeTab === 'canvas' ? (draftGraph?.edges || [])
      : activeTab === 'runner' ? (selectedRun?.graph.edges || [])
      : [];

    const runNodeStatus = new Map(
      (selectedRun?.nodes || []).map((n) => [n.nodeKey, n.state.status]),
    );

    return rawEdges.map((e) => {
      if (e.type === 'reject') {
        return {
          id: e.id,
          source: e.from,
          target: e.to,
          type: 'rejectEdge',
          label: e.label || '驳回返工',
        };
      }
      const srcPassed = activeTab === 'runner' && (runNodeStatus.get(e.from) === 'passed' || runNodeStatus.get(e.from) === 'skipped');
      const tgtActive = activeTab === 'runner' && ['active', 'awaiting_approval'].includes(runNodeStatus.get(e.to) || '');
      const stroke = activeTab === 'runner'
        ? srcPassed ? 'var(--success)' : 'var(--border-strong)'
        : 'var(--accent)';
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        type: 'default',
        animated: Boolean(srcPassed && tgtActive),
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: stroke },
        style: { stroke, strokeWidth: 1.8 },
      };
    });
  }, [activeTab, draftGraph, selectedRun]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<StudioFlowNode>[]) => {
      if (activeTab !== 'canvas') return;
      const posUpdates = new Map<string, { x: number; y: number }>();
      let dragEnded = false;
      for (const ch of changes) {
        if (ch.type === 'position' && ch.position) {
          posUpdates.set(ch.id, { x: Math.round(ch.position.x), y: Math.round(ch.position.y) });
          if (ch.dragging === false) dragEnded = true;
        }
      }
      if (posUpdates.size === 0) return;
      setDraftGraph((prev) => {
        if (!prev) return prev;
        const next: WorkflowGraph = {
          ...prev,
          nodes: prev.nodes.map((n) =>
            posUpdates.has(n.nodeKey) ? { ...n, position: posUpdates.get(n.nodeKey)! } : n,
          ),
        };
        if (dragEnded && activeTemplate) {
          scheduleSaveTemplate(next, activeTemplate.id, draftRevision, false);
        }
        return next;
      });
    },
    [activeTab, activeTemplate, draftRevision, scheduleSaveTemplate],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (activeTab !== 'canvas' || !conn.source || !conn.target || !draftGraph) return;
      if (conn.source === conn.target) return;
      if (draftGraph.edges.some((e) => e.from === conn.source && e.to === conn.target && e.type === 'next')) {
        showToast('这两个节点间已存在连线');
        return;
      }
      if (wouldCreateForwardCycle(draftGraph.nodes, draftGraph.edges, conn.source, conn.target)) {
        showToast('DAG 环检测拦截：前进边不能形成环路');
        return;
      }
      commitGraphEdit((prev) => ({
        ...prev,
        edges: [
          ...prev.edges,
          { id: `e-${conn.source}-${conn.target}`, from: conn.source!, to: conn.target!, type: 'next', label: '' },
        ],
      }));
      showToast(`已连接 ${conn.source} → ${conn.target}`);
    },
    [activeTab, draftGraph, commitGraphEdit, showToast],
  );

  // Actions (sandbox-safe: never relies on <form onSubmit>)
  async function handleStartRunSubmit() {
    const tplId = startTemplateId || activeTemplate?.id || templates[0]?.id;
    const cleanTitle = newRunTitle.trim();
    if (!tplId) {
      setStartError('当前没有可用模板，请先新建或选择一个模板。');
      return;
    }
    if (!cleanTitle) {
      setStartError('请填写流程实例标题。');
      return;
    }
    setStartingRun(true);
    setStartError('');
    try {
      const created = await invoke<WorkflowRunDetail>('startRun', {
        templateRef: tplId,
        title: cleanTitle,
        summary: newRunSummary.trim(),
        tags: newRunTags.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
        attach: newRunAttach && Boolean(snapshot?.conversationId),
      });
      setStartModalOpen(false);
      setNewRunTitle('');
      setNewRunSummary('');
      setNewRunTags('');
      setOptimisticRun(created);
      queryView({ selectedRunId: created.id });
      const firstKey = created.activeNodes[0]?.nodeKey || created.nodes[0]?.nodeKey || null;
      setSelectedRunNodeKey(firstKey);
      setActiveTab('runner');
      window.setTimeout(() => {
        try {
          rf.fitView({ padding: 0.24, duration: 220 });
        } catch {
          /* ignore */
        }
      }, 60);
      showToast(`已发起实例 ${created.runCode}（冻结模板 v${created.templateVersion} 快照）`);
      notifyHost(`已发起规范化开发流 ${created.runCode}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发起实例失败';
      setStartError(msg);
      showToast(msg);
    } finally {
      setStartingRun(false);
    }
  }

  async function handleAttachToggle(runId: string | null) {
    try {
      await invoke('attachSession', { runRef: runId });
      setOpenDropdown(null);
      showToast(runId ? '已挂载到当前对话（≤180 Tokens 上下文投影已生效）' : '已取消挂载（恢复 0 Token 注入）');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '切换挂载失败');
    }
  }

  async function handleCreateTemplate() {
    try {
      const created = await invoke<WorkflowTemplate>('createTemplate', {
        name: `自定义通用流 #${templates.length + 1}`,
        category: 'general',
        description: '可跨项目与临时会话复用的自定义流程模板。',
        graph: {
          nodes: [
            {
              nodeKey: 'scope_init',
              title: '1. 需求与边界确认',
              phase: 'plan',
              iconTone: 'ocean',
              description: '明确本次目标与截止线。',
              showcaseSection: 'features',
              position: { x: 80, y: 180 },
              inputs: [{ key: 'brief', label: '需求背景', kind: 'text', required: true, rules: [] }],
              outputs: [{ key: 'scope_doc', label: '边界清单', kind: 'markdown', required: true, rules: [{ type: 'minLength', value: 40 }] }],
              gate: { mode: 'strict', humanApproval: 'required', approvalPrompt: '', allowRejectTo: [], allowSkip: false },
            },
            {
              nodeKey: 'final_delivery',
              title: '2. 交付验收与汇报',
              phase: 'release',
              iconTone: 'emerald',
              description: '汇总交付成果并完成封版。',
              showcaseSection: 'progress',
              position: { x: 400, y: 180 },
              inputs: [{ key: 'from_scope', label: '边界清单', kind: 'upstream_artifact', fromNodeKey: 'scope_init', fromSlotKey: 'scope_doc', required: true, rules: [] }],
              outputs: [{ key: 'summary_doc', label: '交付总结', kind: 'markdown', required: true, rules: [{ type: 'minLength', value: 40 }] }],
              gate: { mode: 'strict', humanApproval: 'required', approvalPrompt: '', allowRejectTo: ['scope_init'], allowSkip: false },
            },
          ],
          edges: [{ id: 'e-init-del', from: 'scope_init', to: 'final_delivery', type: 'next', label: '' }],
        },
      });
      loadTemplateIntoCanvas(created);
      setOpenDropdown(null);
      showToast(`已新建模板「${created.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建模板失败');
    }
  }

  const attachedRunSummary = runs.find((r) => r.id === snapshot?.attachedRunId) || null;
  const tokenEstimate = estimateTokens(snapshot?.attachedSectionPreview || null);
  const selectedEditNode = draftGraph?.nodes.find((n) => n.nodeKey === selectedEditNodeKey) || null;
  const selectedRunNode = selectedRun?.nodes.find((n) => n.nodeKey === selectedRunNodeKey) || null;
  const contextNode = contextMenu?.nodeKey ? draftGraph?.nodes.find((n) => n.nodeKey === contextMenu.nodeKey) : undefined;

  if (loading && !snapshot) {
    return (
      <div className="wf-root" style={{ display: 'grid', placeItems: 'center', color: 'var(--text-3)' }}>
        正在加载规范化开发流…
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="wf-root" style={{ display: 'grid', placeItems: 'center', color: 'var(--error)' }}>
        加载失败：{error}
      </div>
    );
  }

  return (
    <div className="wf-root" onPointerDown={() => setOpenDropdown(null)}>
      {/* ==================== FLOATING TOP CHROME ==================== */}
      <header className="wf-topbar">
        {/* Top-Left Switcher */}
        <div style={{ position: 'relative' }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="wf-chrome-card">
            {activeTab === 'canvas' ? (
              <>
                <button
                  type="button"
                  className="wf-selector-btn"
                  onClick={() => setOpenDropdown(openDropdown === 'left' ? null : 'left')}
                >
                  <GitBranch size={14} style={{ color: 'var(--accent)' }} />
                  <span>{activeTemplate?.name || '选择模板'}</span>
                  <span className="wf-tag wf-mono">v{activeTemplate?.version ?? 1}</span>
                  <span className="wf-tag">{templates.length} 模板</span>
                  <ChevronDown size={13} style={{ color: 'var(--text-3)' }} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="wf-selector-btn"
                onClick={() => setOpenDropdown(openDropdown === 'left' ? null : 'left')}
              >
                <span className={`wf-dot ${selectedRun?.status === 'completed' ? 'live' : 'warn'}`} />
                <span>
                  {selectedRun
                    ? `${selectedRun.runCode} · ${selectedRun.title} · 进度 ${selectedRun.progress.passed}/${selectedRun.progress.total}`
                    : '暂无运行实例'}
                </span>
                <span className="wf-tag">无项目强绑定</span>
                <ChevronDown size={13} style={{ color: 'var(--text-3)' }} />
              </button>
            )}
          </div>

          {openDropdown === 'left' && (
            <div className="wf-dropdown-panel">
              {activeTab === 'canvas' ? (
                <>
                  {templates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`wf-dropdown-item ${t.id === activeTemplate?.id ? 'active' : ''}`}
                      onClick={() => {
                        loadTemplateIntoCanvas(t);
                        setOpenDropdown(null);
                        showToast(`已切换模板「${t.name}」`);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12.5 }}>{t.name}</strong>
                        <span className="wf-tag wf-mono">v{t.version}</span>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {t.nodeCount} 节点 · {t.humanGateCount} 处人工拍板
                      </span>
                    </button>
                  ))}
                  <div className="wf-menu-sep" />
                  <div style={{ display: 'flex', gap: 6, padding: '2px 4px' }}>
                    <button type="button" className="wf-btn" style={{ flex: 1, height: 28 }} onClick={handleCreateTemplate}>
                      <Plus size={12} /> 新建模板
                    </button>
                    {activeTemplate && (
                      <button
                        type="button"
                        className="wf-btn"
                        style={{ flex: 1, height: 28 }}
                        onClick={async () => {
                          const dup = await invoke<WorkflowTemplate>('duplicateTemplate', { id: activeTemplate.id });
                          loadTemplateIntoCanvas(dup);
                          setOpenDropdown(null);
                          showToast(`已复制为「${dup.name}」`);
                        }}
                      >
                        <Copy size={12} /> 复制当前
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {runs.length === 0 && (
                    <div style={{ padding: 12, fontSize: 12, color: 'var(--text-3)', textAlign: 'center' }}>
                      暂无运行实例，点击下方按钮发起
                    </div>
                  )}
                  {runs.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      className={`wf-dropdown-item ${r.id === selectedRun?.id ? 'active' : ''}`}
                      onClick={() => {
                        queryView({ selectedRunId: r.id });
                        setSelectedRunNodeKey(r.activeNodes[0]?.nodeKey || null);
                        setOpenDropdown(null);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 12.5 }}>{r.runCode} · {r.title}</strong>
                        <span className="wf-tag">{r.progress.passed}/{r.progress.total}</span>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{r.templateName}</span>
                    </button>
                  ))}
                  <div className="wf-menu-sep" />
                  <button
                    type="button"
                    className="wf-btn wf-btn-primary"
                    style={{ height: 30 }}
                    onClick={() => { setOpenDropdown(null); openStartRunModal(); }}
                  >
                    <Plus size={13} /> 发起新流程实例
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Top-Center Segmented Mode Switch */}
        <nav className="wf-segmented" role="tablist">
          <button type="button" className={`wf-seg-btn ${activeTab === 'canvas' ? 'active' : ''}`} onClick={() => setActiveTab('canvas')}>
            编排画布
          </button>
          <button type="button" className={`wf-seg-btn ${activeTab === 'runner' ? 'active' : ''}`} onClick={() => setActiveTab('runner')}>
            运行与门禁
          </button>
          <button type="button" className={`wf-seg-btn ${activeTab === 'showcase' ? 'active' : ''}`} onClick={() => setActiveTab('showcase')}>
            1-2-3 汇报
          </button>
        </nav>

        {/* Top-Right Actions & Session Attach Pill */}
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8 }} onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={`wf-pill wf-pill-btn ${attachedRunSummary ? 'success' : ''}`}
            style={{ height: 32, padding: '0 11px', background: attachedRunSummary ? undefined : 'var(--surface-floating)', boxShadow: 'var(--shadow-float)' }}
            onClick={() => setOpenDropdown(openDropdown === 'attach' ? null : 'attach')}
          >
            <span className={`wf-dot ${attachedRunSummary ? 'live' : 'idle'}`} />
            <span>
              {attachedRunSummary
                ? `已挂载 ${attachedRunSummary.runCode} (约 ${tokenEstimate} Tokens)`
                : '未挂载流程 (0 Tokens)'}
            </span>
            <ChevronDown size={12} />
          </button>

          {activeTab === 'canvas' && (
            <>
              <button type="button" className="wf-btn" style={{ boxShadow: 'var(--shadow-float)' }} onClick={() => handleValidateDag()}>
                校验 DAG
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                style={{ boxShadow: 'var(--shadow-float)' }}
                onClick={() => openStartRunModal(activeTemplate)}
              >
                <Play size={12} /> 发起实例
              </button>
            </>
          )}

          <button
            type="button"
            className={`wf-icon-btn wf-help-btn ${openDropdown === 'help' ? 'active' : ''}`}
            title="使用指南"
            aria-label="使用指南"
            onClick={() => setOpenDropdown(openDropdown === 'help' ? null : 'help')}
          >
            <HelpCircle size={15} />
          </button>

          {openDropdown === 'help' && (
            <div className="wf-dropdown-panel right wf-help-panel">
              <div style={{ fontWeight: 600, fontSize: 12.5, padding: '2px 4px 6px' }}>3 步上手规范化开发流</div>
              <div className="wf-help-step">
                <span className="wf-step-num">1</span>
                <div>
                  <strong>选模板并编排门禁</strong>
                  <p>左上角切换通用模板，点击节点可在右侧配置输出契约与人工拍板开关，双击画布可新增节点。</p>
                </div>
              </div>
              <div className="wf-help-step">
                <span className="wf-step-num">2</span>
                <div>
                  <strong>发起独立流程实例（WF-001）</strong>
                  <p>点击右上角「发起实例」冻结当前模板快照，不强绑定代码仓库，可随时跨会话接续。</p>
                </div>
              </div>
              <div className="wf-help-step">
                <span className="wf-step-num">3</span>
                <div>
                  <strong>对话驱动 + 人工拍板 + 1-2-3 汇报</strong>
                  <p>在任意对话挂载该实例（或直接点「在临时对话中推进」），AI 提交产物后由你在运行台亲自拍板放行，最终在「1-2-3 汇报」一键导出。</p>
                </div>
              </div>
            </div>
          )}

          {openDropdown === 'attach' && (
            <div className="wf-dropdown-panel right">
              <div style={{ padding: '6px 8px', fontSize: 11, color: 'var(--text-3)' }}>
                会话级轻量挂载（仅影响当前对话，不绑定代码仓库）
              </div>
              {selectedRun && (
                <button
                  type="button"
                  className="wf-menu-item"
                  onClick={() => handleAttachToggle(selectedRun.id)}
                >
                  <span className="wf-menu-item-left">
                    <ShieldCheck size={13} style={{ color: 'var(--accent)' }} />
                    挂载 {selectedRun.runCode} 到当前对话
                  </span>
                  {snapshot?.attachedRunId === selectedRun.id && <Check size={13} style={{ color: 'var(--success)' }} />}
                </button>
              )}
              {selectedRun && (
                <button
                  type="button"
                  className="wf-menu-item"
                  onClick={() => {
                    openTemporaryChatForRun(selectedRun.runCode, selectedRun.title, selectedRun.activeNodes[0]?.title);
                    setOpenDropdown(null);
                  }}
                >
                  <span className="wf-menu-item-left">
                    <MessageSquarePlus size={13} /> 在临时对话中推进 {selectedRun.runCode}
                  </span>
                </button>
              )}
              <div className="wf-menu-sep" />
              <button
                type="button"
                className="wf-menu-item danger"
                disabled={!snapshot?.attachedRunId}
                onClick={() => handleAttachToggle(null)}
              >
                <span className="wf-menu-item-left"><X size={13} /> 取消挂载（恢复 0 Token 注入）</span>
              </button>
              {snapshot?.attachedSectionPreview && (
                <>
                  <div className="wf-menu-sep" />
                  <pre className="wf-mono" style={{ margin: '4px 6px', fontSize: 10.5, whiteSpace: 'pre-wrap', color: 'var(--text-3)' }}>
                    {snapshot.attachedSectionPreview}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      {/* ==================== CANVAS / RUNNER VIEW ==================== */}
      {activeTab !== 'showcase' ? (
        <div className="wf-canvas-host">
          {activeTab === 'runner' && !selectedRun ? (
            <div className="wf-empty-stage">
              <div className="wf-empty-card">
                <div className="wf-empty-badge">
                  <GitBranch size={16} />
                </div>
                <strong style={{ fontSize: 15, color: 'var(--text-1)' }}>还没有运行中的流程实例</strong>
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.55 }}>
                  规范化开发流分为「编排模板 → 发起实例 → 人工拍板」三步。先发起一个实例（如 WF-001），即可在任意对话里让 AI 按阶段交付并接受你的门禁验收。
                </p>
                <div className="wf-empty-steps">
                  <div className="wf-empty-step"><span>1</span><span>选择模板发起 WF-001</span></div>
                  <div className="wf-empty-step"><span>2</span><span>在对话中挂载或点「临时对话推进」</span></div>
                  <div className="wf-empty-step"><span>3</span><span>审阅产物并点击「拍板通过」</span></div>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <button type="button" className="wf-btn" onClick={() => setActiveTab('canvas')}>
                    先看编排模板
                  </button>
                  <button type="button" className="wf-btn wf-btn-primary" onClick={() => openStartRunModal()}>
                    <Play size={12} /> 立即发起流程实例
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={handleNodesChange}
              onConnect={handleConnect}
              onNodeClick={(_ev, node) => {
                setContextMenu(null);
                if (activeTab === 'canvas') setSelectedEditNodeKey(node.id);
                else setSelectedRunNodeKey(node.id);
              }}
              onPaneClick={() => {
                setContextMenu(null);
                if (activeTab === 'canvas') setSelectedEditNodeKey(null);
                else setSelectedRunNodeKey(null);
              }}
              onDoubleClick={(ev) => {
                if (activeTab !== 'canvas') return;
                const target = ev.target as HTMLElement;
                if (target.closest('.react-flow__node')) return;
                addNodeAtPosition(ev.clientX, ev.clientY);
              }}
              onNodeContextMenu={(ev, node) => {
                if (activeTab !== 'canvas') return;
                ev.preventDefault();
                setSelectedEditNodeKey(node.id);
                setContextMenu({ kind: 'node', nodeKey: node.id, x: ev.clientX, y: ev.clientY });
              }}
              onPaneContextMenu={(ev) => {
                if (activeTab !== 'canvas') return;
                ev.preventDefault();
                setContextMenu({ kind: 'pane', x: ev.clientX, y: ev.clientY });
              }}
              onMoveEnd={(_ev, vp) => setZoomPct(Math.round(vp.zoom * 100))}
              panOnDrag={toolMode === 'pan' ? true : [1, 2]}
              selectionOnDrag={toolMode === 'select'}
              fitView
              fitViewOptions={{ padding: 0.24 }}
              minZoom={0.35}
              maxZoom={1.8}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color="var(--dot-color)" />
              {showMiniMap && (
                <MiniMap
                  position="bottom-right"
                  style={{ right: (selectedEditNode || selectedRunNode) ? 420 : 14, bottom: 14 }}
                  maskColor={scheme === 'dark' ? 'rgba(20,20,20,0.65)' : 'rgba(255,255,255,0.65)'}
                />
              )}
            </ReactFlow>
          )}

          {/* Floating Bottom Canvas Dock (Edit mode) */}
          {activeTab === 'canvas' && (
            <>
              <div className="wf-bottom-dock">
                <button type="button" className={`wf-icon-btn ${toolMode === 'select' ? 'active' : ''}`} title="指针选择" onClick={() => setToolMode('select')}>
                  <MousePointer2 size={14} />
                </button>
                <button type="button" className={`wf-icon-btn ${toolMode === 'pan' ? 'active' : ''}`} title="抓手平移画布" onClick={() => setToolMode('pan')}>
                  <Hand size={14} />
                </button>
                <span className="wf-dock-sep" />
                <button type="button" className="wf-icon-btn" title="缩小" onClick={() => rf.zoomOut({ duration: 150 })}>
                  <Minus size={14} />
                </button>
                <span className="wf-dock-zoom">{zoomPct}%</span>
                <button type="button" className="wf-icon-btn" title="放大" onClick={() => rf.zoomIn({ duration: 150 })}>
                  <Plus size={14} />
                </button>
                <button type="button" className="wf-icon-btn" title="适应画布" onClick={() => rf.fitView({ padding: 0.22, duration: 200 })}>
                  <Maximize2 size={13} />
                </button>
                <span className="wf-dock-sep" />
                <button type="button" className="wf-icon-btn" title="一键自动排版" onClick={handleAutoLayout}>
                  <LayoutGrid size={14} />
                </button>
                <button type="button" className="wf-icon-btn" title="撤销 (⌘Z)" disabled={!undoStack.length} onClick={handleUndo}>
                  <Undo2 size={14} />
                </button>
                <button type="button" className="wf-icon-btn" title="重做 (⌘⇧Z)" disabled={!redoStack.length} onClick={handleRedo}>
                  <Redo2 size={14} />
                </button>
                <button type="button" className={`wf-icon-btn ${showMiniMap ? 'active' : ''}`} title="小地图" onClick={() => setShowMiniMap((v) => !v)}>
                  <MapIcon size={14} />
                </button>
              </div>

              <button
                type="button"
                className="wf-bottom-center-add"
                onClick={() => addNodeAtPosition(window.innerWidth * 0.45, window.innerHeight * 0.5)}
              >
                <Plus size={14} style={{ color: 'var(--accent)' }} />
                添加节点
                <span className="hint">双击画布或右键任意位置</span>
              </button>
            </>
          )}

          {/* Collapsible Bottom-Left AI Audit Pill (Run mode) */}
          {activeTab === 'runner' && selectedRun && (
            <div className="wf-audit-pill">
              <button type="button" className="wf-audit-trigger" onClick={() => setAuditOpen((v) => !v)}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                  <span className="wf-dot warn" />
                  {selectedRun.auditEvents[0]
                    ? `最近调用: ${selectedRun.auditEvents[0].action} → ${selectedRun.auditEvents[0].status}${selectedRun.auditEvents[0].nodeKey ? ` (${selectedRun.auditEvents[0].nodeKey})` : ''}`
                    : '暂无模型调用记录'}
                </span>
                {auditOpen ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              </button>
              {auditOpen && (
                <div className="wf-audit-list">
                  {selectedRun.auditEvents.map((ev) => (
                    <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11 }}>
                      <span className="wf-mono" style={{ color: 'var(--text-1)' }}>
                        [{ev.actor}] {ev.action} {ev.nodeKey ? `@${ev.nodeKey}` : ''} → {ev.status}
                      </span>
                      <span className="wf-mono" style={{ color: 'var(--text-3)' }}>{ev.createdAt.slice(11, 19)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Detached Floating Slide-Over Inspector Drawer */}
          {activeTab === 'canvas' && selectedEditNode && draftGraph && (
            <NodeInspectorDrawer
              mode="edit"
              node={selectedEditNode}
              allNodes={draftGraph.nodes}
              onClose={() => setSelectedEditNodeKey(null)}
              onChangeNode={(updated) =>
                commitGraphEdit((prev) => ({
                  ...prev,
                  nodes: prev.nodes.map((n) => (n.nodeKey === updated.nodeKey ? updated : n)),
                }))
              }
            />
          )}

          {activeTab === 'runner' && selectedRun && selectedRunNode && (
            <NodeInspectorDrawer
              mode="run"
              runCode={selectedRun.runCode}
              runTitle={selectedRun.title}
              node={selectedRunNode}
              allNodes={selectedRun.nodes}
              onClose={() => setSelectedRunNodeKey(null)}
              onAskInTempChat={(nodeTitle) => openTemporaryChatForRun(selectedRun.runCode, selectedRun.title, nodeTitle)}
              onSubmitManual={async (direction, slotKey, contentText, fileRef) => {
                try {
                  await invoke('submitArtifact', {
                    runRef: selectedRun.id,
                    nodeKey: selectedRunNode.nodeKey,
                    direction,
                    slotKey,
                    contentText,
                    fileRef,
                  });
                  showToast(`已提交 ${slotKey} 并完成即时门禁校验`);
                } catch (err) {
                  showToast(err instanceof Error ? err.message : '提交产物失败');
                }
              }}
              onDecide={async (decision, comment, targetNodeKey) => {
                try {
                  const res = await invoke<{ run: WorkflowRunDetail; unlockedNodes: string[]; loopWarning?: string | null }>(
                    'decideNode',
                    {
                      runId: selectedRun.id,
                      nodeKey: selectedRunNode.nodeKey,
                      decision,
                      targetNodeKey,
                      comment,
                    },
                  );
                  if (res.loopWarning) showToast(res.loopWarning);
                  else if (decision === 'approve') {
                    showToast(res.unlockedNodes.length ? `已拍板通过，解锁：${res.unlockedNodes.join(', ')}` : '已拍板通过！');
                    if (res.unlockedNodes[0]) setSelectedRunNodeKey(res.unlockedNodes[0]);
                  } else if (decision === 'reject') {
                    showToast('已驳回并记录审计意见');
                  } else {
                    showToast('已更新节点状态');
                  }
                } catch (err) {
                  showToast(err instanceof Error ? err.message : '决策执行失败');
                }
              }}
            />
          )}
        </div>
      ) : (
        <ShowcaseView run={selectedRun} scheme={scheme} onNotify={showToast} />
      )}

      {/* Right-Click Context Menu */}
      <CanvasContextMenu
        menu={contextMenu}
        node={contextNode}
        onClose={() => setContextMenu(null)}
        onInsertAfter={addNodeAfter}
        onAddParallelBranch={addParallelBranch}
        onToggleHumanGate={toggleHumanGate}
        onDuplicateNode={duplicateNode}
        onCopyNodeKey={(k) => {
          navigator.clipboard?.writeText(k).catch(() => {});
          showToast(`已复制 nodeKey：${k}`);
        }}
        onValidateNode={(k) => handleValidateDag(k)}
        onDeleteNode={deleteNode}
        onAddNodeAt={addNodeAtPosition}
        onAutoLayout={handleAutoLayout}
        onFitView={() => rf.fitView({ padding: 0.22, duration: 200 })}
        onValidateDag={() => handleValidateDag()}
      />

      {/* Start New Run Dialog (Pi Studio settings-dialog aligned, sandbox-safe without <form>) */}
      {startModalOpen && (
        <div className="wf-modal-scrim" onClick={() => !startingRun && setStartModalOpen(false)}>
          <div
            className="wf-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wf-start-dialog-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wf-dialog-header">
              <div>
                <h2 id="wf-start-dialog-title">发起独立流程实例</h2>
                <p>冻结选定模板快照并生成独立单号（WF-xxx），不强绑定代码仓库，随时跨会话挂载推进。</p>
              </div>
              <button
                type="button"
                className="wf-icon-btn"
                aria-label="关闭"
                disabled={startingRun}
                onClick={() => setStartModalOpen(false)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="wf-dialog-body">
              <div>
                <div className="wf-section-label"><span>选用流程模板</span></div>
                <PiSelect
                  ariaLabel="选用流程模板"
                  style={{ width: '100%' }}
                  value={startTemplateId || activeTemplate?.id || ''}
                  options={templates.map((t) => ({
                    value: t.id,
                    label: `${t.name} (v${t.version})`,
                    description: `${t.nodeCount} 节点 · ${t.humanGateCount} 处人工拍板`,
                  }))}
                  onChange={(val) => {
                    setStartTemplateId(val);
                    const picked = templates.find((t) => t.id === val);
                    if (picked && (!newRunTitle.trim() || newRunTitle.endsWith('· 新项目'))) {
                      setNewRunTitle(`${picked.name} · 新项目`);
                    }
                  }}
                />
              </div>

              <div>
                <div className="wf-section-label"><span>实例标题（必填）</span></div>
                <input
                  className="wf-field"
                  autoFocus
                  value={newRunTitle}
                  onChange={(e) => {
                    setNewRunTitle(e.target.value);
                    if (startError) setStartError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !startingRun) {
                      e.preventDefault();
                      handleStartRunSubmit();
                    }
                  }}
                  placeholder="例如：订单中心重构 / 会员积分 V2 迭代"
                />
              </div>

              <div>
                <div className="wf-section-label"><span>一句话背景目标（可选）</span></div>
                <textarea
                  className="wf-field"
                  value={newRunSummary}
                  onChange={(e) => setNewRunSummary(e.target.value)}
                  placeholder="将显示在 1-2-3 汇报视图页头…"
                />
              </div>

              <div>
                <div className="wf-section-label"><span>软标签（可选，空格或逗号分隔）</span></div>
                <input
                  className="wf-field"
                  value={newRunTags}
                  onChange={(e) => setNewRunTags(e.target.value)}
                  placeholder="如：Q4重点, v1.0, 后端"
                />
              </div>

              <div className="wf-dialog-switch-row">
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-1)' }}>
                    自动挂载到当前对话（仅占 ≤180 Tokens）
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                    {snapshot?.conversationId
                      ? '开启后当前对话的 AI 会立即感知本流程的当前阶段与准出要求。'
                      : '当前从左侧全局栏打开，暂无活动对话；发起后可点击「在临时对话中推进」或在任意会话里挂载。'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={newRunAttach && Boolean(snapshot?.conversationId)}
                  disabled={!snapshot?.conversationId}
                  className={`wf-switch ${newRunAttach && snapshot?.conversationId ? 'is-on' : ''}`}
                  onClick={() => setNewRunAttach((v) => !v)}
                />
              </div>

              {startError && <div className="wf-dialog-error">{startError}</div>}
            </div>

            <div className="wf-dialog-footer">
              <button
                type="button"
                className="wf-dialog-outline"
                disabled={startingRun}
                onClick={() => setStartModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="wf-dialog-save"
                disabled={startingRun || !newRunTitle.trim()}
                onClick={handleStartRunSubmit}
              >
                {startingRun ? '正在发起…' : '立即发起实例'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMsg && <div className="wf-toast">{toastMsg}</div>}
    </div>
  );
}

export function WorkflowApp() {
  return (
    <ReactFlowProvider>
      <WorkflowWorkspaceInner />
    </ReactFlowProvider>
  );
}
