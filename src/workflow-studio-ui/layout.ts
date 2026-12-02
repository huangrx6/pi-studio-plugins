import dagre from '@dagrejs/dagre';
import type { WorkflowEdgeDef, WorkflowGraph, WorkflowNodeDef, WorkflowRunDetail } from './types';

const NODE_WIDTH = 244;
const NODE_HEIGHT = 128;

export function autoLayoutGraph(graph: WorkflowGraph): WorkflowGraph {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', ranksep: 72, nodesep: 56, marginx: 40, marginy: 60 });

  for (const node of graph.nodes) {
    g.setNode(node.nodeKey, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  for (const edge of graph.edges) {
    if (edge.type === 'next') {
      g.setEdge(edge.from, edge.to);
    }
  }
  dagre.layout(g);

  return {
    ...graph,
    nodes: graph.nodes.map((n) => {
      const pos = g.node(n.nodeKey);
      if (!pos) return n;
      return {
        ...n,
        position: {
          x: Math.round(pos.x - NODE_WIDTH / 2),
          y: Math.round(pos.y - NODE_HEIGHT / 2),
        },
      };
    }),
  };
}

export function wouldCreateForwardCycle(nodes: WorkflowNodeDef[], edges: WorkflowEdgeDef[], from: string, to: string): boolean {
  if (from === to) return true;
  const nextEdges = [...edges.filter((e) => e.type === 'next'), { from, to }];
  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.nodeKey, []);
    indeg.set(n.nodeKey, 0);
  }
  for (const e of nextEdges) {
    if (adj.has(e.from) && indeg.has(e.to)) {
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
    }
  }
  const q: string[] = [];
  indeg.forEach((deg, key) => { if (deg === 0) q.push(key); });
  let visited = 0;
  while (q.length) {
    const cur = q.shift()!;
    visited += 1;
    for (const nxt of adj.get(cur) || []) {
      const d = (indeg.get(nxt) || 0) - 1;
      indeg.set(nxt, d);
      if (d === 0) q.push(nxt);
    }
  }
  return visited !== nodes.length;
}

export function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STATUS_LABELS: Record<string, string> = {
  passed: '已拍板通过',
  active: '进行中',
  awaiting_approval: '待人工拍板',
  rejected: '已驳回返工',
  locked: '未解锁',
  skipped: '已跳过',
};

export function buildShowcaseExportHtml(run: WorkflowRunDetail): string {
  const blueprintNodes = run.nodes.filter((n) => n.showcaseSection === 'blueprint');
  const featureNodes = run.nodes.filter((n) => n.showcaseSection === 'features');
  const humanCount = run.decisions.filter((d) => d.decision === 'approve').length;
  const artifactCount = run.nodes.reduce((sum, n) => sum + n.artifacts.length, 0);

  const renderArtifacts = (nodes: typeof run.nodes) =>
    nodes
      .map((n) => {
        const outs = n.artifacts.filter((a) => a.direction === 'output');
        return `<div class="block">
          <div class="block-h"><strong>${escapeHtml(n.title)}</strong> <span class="badge">${escapeHtml(STATUS_LABELS[n.state.status] || n.state.status)}</span></div>
          ${outs.length === 0
            ? '<p class="muted">暂无已提交产出</p>'
            : outs.map((o) => `<div class="art"><div class="art-k">${escapeHtml(o.slotKey)} · v${o.version}</div>${o.fileRef ? `<div class="ref">文件引用：${escapeHtml(o.fileRef)}</div>` : ''}${o.contentPreview ? `<pre>${escapeHtml(o.contentPreview)}</pre>` : ''}</div>`).join('')}
        </div>`;
      })
      .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(run.runCode)} · ${escapeHtml(run.title)} — 1-2-3 汇报包</title>
<style>
  *{box-sizing:border-box}body{margin:0;padding:32px 20px;background:#ffffff;color:#202022;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.6}
  .wrap{max-width:1040px;margin:0 auto;display:flex;flex-direction:column;gap:20px}
  .hero{padding:22px 24px;border-radius:16px;background:#fafafa;border:1px solid rgba(0,0,0,.12)}
  .hero h1{margin:0 0 6px;font-size:21px;font-weight:600}.muted{color:#5f5f64;font-size:13px;margin:0}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:16px}
  .kpi{padding:12px 14px;border-radius:12px;background:#fff;border:1px solid rgba(0,0,0,.08)}.kpi b{font-size:20px;display:block;margin-top:4px;color:#3b6ed3}
  section{padding:20px 22px;border-radius:14px;background:#fafafa;border:1px solid rgba(0,0,0,.1)}
  section h2{margin:0 0 12px;font-size:16px;font-weight:600}
  .block{padding:12px 14px;border-radius:10px;background:#fff;border:1px solid rgba(0,0,0,.08);margin-bottom:10px}
  .block-h{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
  .badge{font-size:11px;padding:2px 8px;border-radius:999px;background:#eef7f0;color:#267044;border:1px solid #bddac5}
  .art{margin-top:8px}.art-k{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#5f5f64}
  .ref{font-size:12px;color:#3b6ed3;margin-top:4px}
  pre{margin:6px 0 0;padding:10px;border-radius:8px;background:#fafafa;border:1px solid rgba(0,0,0,.08);white-space:pre-wrap;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .timeline{display:flex;flex-direction:column;gap:8px}.row{display:flex;justify-content:space-between;padding:9px 12px;border-radius:8px;background:#fff;border:1px solid rgba(0,0,0,.08);font-size:13px}
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <p class="muted">${escapeHtml(run.runCode)} · ${escapeHtml(run.templateName)} v${run.templateVersion} · 离线导出于 ${escapeHtml(new Date().toLocaleString())}</p>
    <h1>${escapeHtml(run.title)}</h1>
    <p class="muted">${escapeHtml(run.summary || '由 Pi Studio 规范化开发流插件基于已验收节点产物自动聚合生成。')}</p>
    <div class="kpis">
      <div class="kpi"><span class="muted">整体达成率</span><b>${run.progress.percent}% (${run.progress.passed}/${run.progress.total})</b></div>
      <div class="kpi"><span class="muted">已沉淀产物</span><b>${artifactCount} 份</b></div>
      <div class="kpi"><span class="muted">人工拍板闭环</span><b>${humanCount} 次</b></div>
      <div class="kpi"><span class="muted">当前活跃阶段</span><b>${escapeHtml(run.activeNodes[0]?.title || '已全部完成')}</b></div>
    </div>
  </div>
  <section><h2>01 · 蓝图与系统架构</h2>${renderArtifacts(blueprintNodes.length ? blueprintNodes : run.nodes.slice(0, 2))}</section>
  <section><h2>02 · 核心功能与截止边界</h2>${renderArtifacts(featureNodes.length ? featureNodes : run.nodes.slice(0, 1))}</section>
  <section>
    <h2>03 · 实时进度与人工拍板时间线</h2>
    <div class="timeline">
      ${run.nodes.map((n, i) => `<div class="row"><span>${i + 1}. ${escapeHtml(n.title)} ${n.decisions[0] ? `<span class="muted">· ${escapeHtml(n.decisions[0].comment)}</span>` : ''}</span><span class="badge">${escapeHtml(STATUS_LABELS[n.state.status] || n.state.status)}</span></div>`).join('')}
    </div>
  </section>
</div>
</body>
</html>`;
}
