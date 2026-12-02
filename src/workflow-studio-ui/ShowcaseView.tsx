import React, { useMemo, useState } from 'react';
import dagre from '@dagrejs/dagre';
import {
  CheckCircle2,
  Code2,
  Download,
  Lock,
  Maximize2,
  Minimize2,
  ShieldCheck,
  X,
  ZoomIn,
} from 'lucide-react';
import { buildShowcaseExportHtml } from './layout';
import type { WorkflowRunDetail } from './types';

interface Props {
  run: WorkflowRunDetail | null;
  scheme: 'light' | 'dark';
  onNotify: (msg: string) => void;
}

interface DiagramGraph {
  direction: 'LR' | 'TB';
  nodes: Array<{ id: string; label: string }>;
  edges: Array<{ from: string; to: string; label?: string }>;
}

function parseMermaidFlow(code: string): DiagramGraph | null {
  const lines = code.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  if (!lines.length) return null;
  const header = lines[0];
  const dirMatch = /^(?:flowchart|graph)\s+(LR|RL|TB|TD|BT)/i.exec(header);
  if (!dirMatch) return null;
  const direction: 'LR' | 'TB' = /LR|RL/i.test(dirMatch[1]) ? 'LR' : 'TB';
  const nodeMap = new Map<string, string>();
  const edges: Array<{ from: string; to: string; label?: string }> = [];

  const registerNode = (token: string): string => {
    const clean = token.trim();
    const m = /^([A-Za-z0-9_-]+)\s*(?:\[\s*"?([^"\]]+)"?\s*\]|\(\s*"?([^")]+)"?\s*\)|\{\s*"?([^"}]+)"?\s*\})?/.exec(clean);
    if (!m) return clean;
    const id = m[1];
    const lbl = (m[2] || m[3] || m[4] || '').trim();
    if (lbl || !nodeMap.has(id)) nodeMap.set(id, lbl || nodeMap.get(id) || id);
    return id;
  };

  for (const line of lines.slice(1)) {
    if (/^(?:subgraph|end|style|classDef|class|linkStyle)\b/i.test(line)) continue;
    const edgeMatch = /^(.+?)\s*(?:-->|-.->|==>)(?:\|([^|]+)\|)?\s*(.+)$/.exec(line);
    if (edgeMatch) {
      const from = registerNode(edgeMatch[1]);
      const to = registerNode(edgeMatch[3]);
      if (from && to) edges.push({ from, to, label: edgeMatch[2]?.trim() });
    } else {
      registerNode(line);
    }
  }
  if (nodeMap.size === 0) return null;
  return {
    direction,
    nodes: [...nodeMap.entries()].map(([id, label]) => ({ id, label })),
    edges,
  };
}

function LightweightTopologySvg({ graph }: { graph: DiagramGraph }) {
  const layout = useMemo(() => {
    const g = new dagre.graphlib.Graph();
    g.setDefaultEdgeLabel(() => ({}));
    g.setGraph({ rankdir: graph.direction, ranksep: 56, nodesep: 32, marginx: 24, marginy: 24 });
    const NW = 156;
    const NH = 44;
    for (const n of graph.nodes) g.setNode(n.id, { width: NW, height: NH, label: n.label });
    for (const e of graph.edges) g.setEdge(e.from, e.to);
    dagre.layout(g);

    let maxX = 320;
    let maxY = 140;
    const positionedNodes = graph.nodes.map((n) => {
      const p = g.node(n.id) || { x: 100, y: 60 };
      maxX = Math.max(maxX, p.x + NW / 2 + 28);
      maxY = Math.max(maxY, p.y + NH / 2 + 28);
      return { id: n.id, label: n.label, x: p.x - NW / 2, y: p.y - NH / 2, cx: p.x, cy: p.y, w: NW, h: NH };
    });
    const byId = new Map(positionedNodes.map((n) => [n.id, n]));
    const positionedEdges = graph.edges
      .map((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        if (!a || !b) return null;
        const x1 = graph.direction === 'LR' ? a.x + a.w : a.cx;
        const y1 = graph.direction === 'LR' ? a.cy : a.y + a.h;
        const x2 = graph.direction === 'LR' ? b.x : b.cx;
        const y2 = graph.direction === 'LR' ? b.cy : b.y;
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        const d = graph.direction === 'LR'
          ? `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
        return { d, label: e.label, midX, midY };
      })
      .filter(Boolean) as Array<{ d: string; label?: string; midX: number; midY: number }>;

    return { width: Math.ceil(maxX), height: Math.ceil(maxY), nodes: positionedNodes, edges: positionedEdges };
  }, [graph]);

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      style={{ width: '100%', height: 'auto', maxHeight: 320, display: 'block' }}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <marker id="wf-sc-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
        </marker>
      </defs>
      {layout.edges.map((e, idx) => (
        <g key={idx}>
          <path d={e.d} fill="none" stroke="var(--accent)" strokeWidth="1.6" markerEnd="url(#wf-sc-arrow)" opacity="0.85" />
          {e.label && (
            <text x={e.midX} y={e.midY - 6} textAnchor="middle" fill="var(--text-3)" fontSize="10">
              {e.label}
            </text>
          )}
        </g>
      ))}
      {layout.nodes.map((n) => (
        <g key={n.id}>
          <rect
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx={10}
            fill="var(--surface-floating, var(--surface-canvas))"
            stroke="var(--border-strong)"
            strokeWidth="1.1"
          />
          <text
            x={n.cx}
            y={n.cy + 4}
            textAnchor="middle"
            fill="var(--text-1)"
            fontSize="11.5"
            fontWeight="600"
          >
            {n.label.length > 14 ? `${n.label.slice(0, 13)}…` : n.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

function parseScopeLists(run: WorkflowRunDetail): { inScope: string[]; outScope: string[] } {
  const featureArtifact = run.nodes
    .flatMap((n) => n.artifacts)
    .find((a) => a.slotKey === 'feature_matrix' || a.kind === 'json_checklist');
  if (featureArtifact?.contentPreview) {
    const lines = featureArtifact.contentPreview.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const inScope: string[] = [];
    const outScope: string[] = [];
    let bucket: 'in' | 'out' = 'in';
    for (const line of lines) {
      if (/out[-_\s]?of[-_\s]?scope|明确不做|截止线/i.test(line)) {
        bucket = 'out';
        continue;
      }
      if (/in[-_\s]?scope|本期必做/i.test(line)) {
        bucket = 'in';
        continue;
      }
      const cleaned = line.replace(/^[-*+•\d.)\s]+/, '').trim();
      if (!cleaned) continue;
      if (bucket === 'out') outScope.push(cleaned);
      else inScope.push(cleaned);
    }
    if (inScope.length > 0 || outScope.length > 0) {
      return { inScope, outScope };
    }
  }
  return {
    inScope: run.nodes.map((n) => `${n.title}（${n.outputs.map((o) => o.label).join(' / ') || '阶段验收'}）`),
    outScope: [
      '不做云端多人实时协同编辑（所有实例与产物保存在插件私有本地数据目录，不污染项目工作区）',
      '不强制绑定 Git 仓库或项目目录，支持临时会话随时挂载',
      '不允许模型绕过人类拍板门禁自动放行关键节点',
    ],
  };
}

export function ShowcaseView({ run, onNotify }: Props) {
  const [fullscreen, setFullscreen] = useState(false);
  const [zoomDiagram, setZoomDiagram] = useState(false);
  const [showRawMermaid, setShowRawMermaid] = useState(false);

  const { rawCode, parsedGraph } = useMemo(() => {
    if (!run) return { rawCode: '', parsedGraph: null as DiagramGraph | null };
    const mmdArt = run.nodes
      .flatMap((n) => n.artifacts)
      .find((a) => a.kind === 'mermaid' && a.contentPreview.trim());
    if (mmdArt) {
      const code = mmdArt.contentPreview.trim();
      return { rawCode: code, parsedGraph: parseMermaidFlow(code) };
    }
    const fallbackGraph: DiagramGraph = {
      direction: 'LR',
      nodes: run.nodes.map((n) => ({ id: n.nodeKey, label: n.title })),
      edges: run.graph.edges.filter((e) => e.type === 'next').map((e) => ({ from: e.from, to: e.to })),
    };
    const fallbackCode = [
      'flowchart LR',
      ...fallbackGraph.nodes.map((n) => `  ${n.id}["${n.label}"]`),
      ...fallbackGraph.edges.map((e) => `  ${e.from} --> ${e.to}`),
    ].join('\n');
    return { rawCode: fallbackCode, parsedGraph: fallbackGraph };
  }, [run]);

  if (!run) {
    return (
      <div className="wf-showcase-scroll">
        <div className="wf-showcase-inner" style={{ alignItems: 'center', paddingTop: 80 }}>
          <div className="wf-showcase-card" style={{ maxWidth: 460, textAlign: 'center', alignItems: 'center' }}>
            <strong style={{ fontSize: 15 }}>暂无可汇报的流程实例</strong>
            <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>
              请先在「编排画布」点击右上角「发起实例」，随着各阶段产出验收通过，本页会自动聚合 1-2-3 领导汇报视图。
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { inScope, outScope } = parseScopeLists(run);
  const artifactCount = run.nodes.reduce((sum, n) => sum + n.artifacts.length, 0);
  const humanApprovals = run.decisions.filter((d) => d.decision === 'approve').length;
  const currentBlocker = run.activeNodes[0]?.title || '全部节点已完成';

  function handleExportHtml() {
    if (!run) return;
    const html = buildShowcaseExportHtml(run);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${run.runCode}-123汇报包.html`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify(`已离线导出 ${run.runCode}-123汇报包.html`);
  }

  return (
    <div
      className="wf-showcase-scroll"
      style={fullscreen ? { position: 'fixed', inset: 0, zIndex: 80, background: 'var(--surface-canvas)', paddingTop: 24 } : undefined}
    >
      <div className="wf-showcase-inner">
        <div className="wf-exec-header">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="wf-tag wf-mono">{run.runCode}</span>
                <span style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.2px' }}>{run.title}</span>
                <span className={`wf-pill ${run.status === 'completed' ? 'success' : 'warning'}`} style={{ height: 24 }}>
                  {run.status === 'completed' ? '已完成封版' : `进行中 · ${run.progress.percent}% (${run.progress.passed}/${run.progress.total})`}
                </span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 12.5, color: 'var(--text-2)' }}>
                {run.summary || `基于「${run.templateName} v${run.templateVersion}」各门禁节点留痕自动聚合，面向管理层与干系人清晰呈现蓝图、功能边界与进度。`}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="wf-btn" onClick={() => setFullscreen((v) => !v)}>
                {fullscreen ? <><Minimize2 size={13} /> 退出全屏</> : <><Maximize2 size={13} /> 全屏演示</>}
              </button>
              <button type="button" className="wf-btn wf-btn-primary" onClick={handleExportHtml}>
                <Download size={13} /> 导出单页 HTML 汇报包
              </button>
            </div>
          </div>

          <div className="wf-kpi-grid">
            <div className="wf-kpi">
              <div className="wf-kpi-label">整体达成率</div>
              <div className="wf-kpi-val">{run.progress.percent}%</div>
            </div>
            <div className="wf-kpi">
              <div className="wf-kpi-label">已沉淀验收产物</div>
              <div className="wf-kpi-val">{artifactCount} 份</div>
            </div>
            <div className="wf-kpi">
              <div className="wf-kpi-label">人工拍板闭环</div>
              <div className="wf-kpi-val">{humanApprovals} 次</div>
            </div>
            <div className="wf-kpi">
              <div className="wf-kpi-label">当前阶段 / 卡点</div>
              <div className="wf-kpi-val" style={{ fontSize: 14, marginTop: 8, color: 'var(--warning)' }}>{currentBlocker}</div>
            </div>
          </div>
        </div>

        {/* 01 · 蓝图与系统架构 */}
        <div>
          <div className="wf-showcase-sec-head">
            <span className="wf-showcase-sec-title">01 · 蓝图与系统架构</span>
            <span className="wf-mono" style={{ color: 'var(--text-3)' }}>来源：blueprint 阶段节点产物</span>
          </div>
          <div className="wf-two-col">
            <div className="wf-showcase-card">
              <strong style={{ fontSize: 13.5 }}>核心里程碑与阶段路线</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {run.nodes.map((n, idx) => (
                  <div
                    key={n.nodeKey}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--surface-canvas)',
                      border: '1px solid var(--divider)',
                    }}
                  >
                    <span className="wf-tag wf-mono">M{idx + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 12.5 }}>{n.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {n.description || '规范化阶段门禁'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="wf-showcase-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 13.5 }}>系统架构 / 流程拓扑图</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="wf-btn" style={{ height: 26, fontSize: 11 }} onClick={() => setShowRawMermaid((v) => !v)}>
                    <Code2 size={12} /> {showRawMermaid ? '拓扑图' : 'Mermaid 源码'}
                  </button>
                  <button type="button" className="wf-btn" style={{ height: 26, fontSize: 11 }} onClick={() => setZoomDiagram(true)}>
                    <ZoomIn size={12} /> 放大查看
                  </button>
                </div>
              </div>
              <div className="wf-mermaid-box">
                {!showRawMermaid && parsedGraph ? (
                  <LightweightTopologySvg graph={parsedGraph} />
                ) : (
                  <pre className="wf-mono" style={{ margin: 0, width: '100%', whiteSpace: 'pre-wrap', fontSize: 11, color: 'var(--text-2)' }}>
                    {rawCode}
                  </pre>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 02 · 核心功能与截止边界 */}
        <div>
          <div className="wf-showcase-sec-head">
            <span className="wf-showcase-sec-title">02 · 核心功能与截止边界</span>
            <span className="wf-mono" style={{ color: 'var(--text-3)' }}>来源：scope_lock / feature_matrix</span>
          </div>
          <div className="wf-two-col">
            <div className="wf-showcase-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 13 }}>
                <span className="wf-dot live" /> 本期必做（In-Scope）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {inScope.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--surface-canvas)',
                      border: '1px solid var(--divider)',
                      fontSize: 12,
                    }}
                  >
                    <span>{idx + 1}. {item}</span>
                    <span className="wf-pill success" style={{ height: 20, fontSize: 10 }}>已定界</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="wf-showcase-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 13 }}>
                <span className="wf-dot" style={{ background: 'var(--error)' }} /> 明确不做（截止线 Out-of-Scope）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {outScope.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--surface-canvas)',
                      border: '1px solid var(--divider)',
                      fontSize: 12,
                      color: 'var(--text-2)',
                    }}
                  >
                    {item}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* 03 · 实时进度与 3 分钟演示剧本 */}
        <div>
          <div className="wf-showcase-sec-head">
            <span className="wf-showcase-sec-title">03 · 实时进度与 3 分钟演示剧本</span>
            <span className="wf-mono" style={{ color: 'var(--text-3)' }}>来源：{run.runCode} 运行态快照</span>
          </div>
          <div className="wf-two-col">
            <div className="wf-showcase-card">
              <strong style={{ fontSize: 13.5 }}>节点验收与拍板时间线</strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {run.nodes.map((n, i) => (
                  <div
                    key={n.nodeKey}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '9px 11px',
                      borderRadius: 8,
                      background: n.state.status === 'awaiting_approval' ? 'var(--warning-soft)' : 'var(--surface-canvas)',
                      border: `1px solid ${n.state.status === 'awaiting_approval' ? 'var(--warning-border)' : 'var(--divider)'}`,
                      fontSize: 12,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      {n.state.status === 'passed' ? <CheckCircle2 size={13} style={{ color: 'var(--success)' }} />
                        : n.state.status === 'awaiting_approval' ? <ShieldCheck size={13} style={{ color: 'var(--warning)' }} />
                        : <Lock size={13} style={{ color: 'var(--text-3)' }} />}
                      <strong>{i + 1}. {n.title}</strong>
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {n.state.status === 'passed' ? `已拍板 ${n.state.passedAt ? n.state.passedAt.slice(11, 16) : ''}`
                        : n.state.status === 'awaiting_approval' ? '待人工拍板'
                        : n.state.status === 'active' ? '进行中'
                        : '未解锁'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="wf-showcase-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13.5 }}>Demo 演示提词卡（3 分钟）</strong>
                <span className="wf-tag wf-mono">总计 03:00</span>
              </div>
              {[
                { time: '0:45', title: '第 1 步：讲痛点与蓝图', desc: `打开「编排画布」，展示「${run.templateName}」的 ${run.nodes.length} 阶段契约与截止线，说明如何从根源杜绝无边界返工。` },
                { time: '1:30', title: '第 2 步：现场演示门禁拦截与拍板', desc: `切到「运行与门禁」，展示当前阶段（${currentBlocker}）的产物校验清单与人类拍板权隔离，演示点击放行后自动解锁下游。` },
                { time: '0:45', title: '第 3 步：跨会话续接与导出汇报', desc: '说明任意常规/临时对话轻量挂载（≤180 Tokens）的能力，并现场点击右上角导出本页单文件 HTML 发给干系人。' },
              ].map((step, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'flex',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 9,
                    background: 'var(--surface-canvas)',
                    border: '1px solid var(--divider)',
                  }}
                >
                  <span className="wf-pill accent wf-mono" style={{ height: 22, padding: '0 8px', flexShrink: 0 }}>{step.time}</span>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>{step.title}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 2 }}>{step.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {zoomDiagram && (
        <div className="wf-modal-scrim" onClick={() => setZoomDiagram(false)}>
          <div className="wf-modal wf-modal-lg" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>架构拓扑高清预览</strong>
              <button type="button" className="wf-icon-btn" onClick={() => setZoomDiagram(false)}><X size={15} /></button>
            </div>
            <div className="wf-mermaid-box" style={{ minHeight: 280 }}>
              {parsedGraph ? <LightweightTopologySvg graph={parsedGraph} /> : <pre className="wf-mono">{rawCode}</pre>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
