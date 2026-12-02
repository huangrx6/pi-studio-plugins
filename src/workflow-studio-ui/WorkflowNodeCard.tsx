import React from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  CheckCircle2,
  Compass,
  Copy,
  GitBranch,
  Layers,
  Lock,
  MoreHorizontal,
  Play,
  Plus,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { GateEvaluation, IconTone, NodePhase, NodeStatus, WorkflowNodeDef } from './types';

export interface WorkflowNodeData extends Record<string, unknown> {
  mode: 'edit' | 'run';
  nodeDef: WorkflowNodeDef;
  runStatus?: NodeStatus;
  passedAt?: string | null;
  gateEval?: GateEvaluation;
  isEntry?: boolean;
  onQuickAddNext?: (nodeKey: string) => void;
  onQuickValidate?: (nodeKey: string) => void;
  onQuickDuplicate?: (nodeKey: string) => void;
  onOpenContextMenu?: (nodeKey: string, clientX: number, clientY: number) => void;
}

export type StudioFlowNode = Node<WorkflowNodeData, 'studioNode'>;

function PhaseIcon({ phase }: { phase: NodePhase }) {
  switch (phase) {
    case 'plan': return <Compass size={14} />;
    case 'design': return <Layers size={14} />;
    case 'build': return <Wrench size={14} />;
    case 'verify': return <GitBranch size={14} />;
    case 'release': return <Rocket size={14} />;
    default: return <Layers size={14} />;
  }
}

export function WorkflowNodeCard({ data, selected }: NodeProps<StudioFlowNode>) {
  const {
    mode,
    nodeDef,
    runStatus = 'locked',
    passedAt,
    gateEval,
    isEntry,
    onQuickAddNext,
    onQuickValidate,
    onQuickDuplicate,
    onOpenContextMenu,
  } = data;

  const tone: IconTone = nodeDef.iconTone || 'ocean';
  const outputLabels = nodeDef.outputs.map((o) => o.label).slice(0, 2).join(' · ') || '无必填输出';
  const totalOutputs = nodeDef.outputs.filter((o) => o.required).length;
  const satisfiedOutputs = gateEval
    ? Math.max(0, totalOutputs - gateEval.missingOutputs.length - gateEval.failedRules.length)
    : 0;

  const statusClass = mode === 'run'
    ? runStatus === 'passed' || runStatus === 'skipped'
      ? 'run-passed'
      : runStatus === 'awaiting_approval'
      ? 'run-awaiting'
      : runStatus === 'rejected'
      ? 'run-rejected'
      : runStatus === 'locked'
      ? 'run-locked'
      : ''
    : '';

  return (
    <div className={`wf-node-card ${selected ? 'selected' : ''} ${statusClass}`}>
      {/* Selected floating quick-action bar (edit mode, Dify style) */}
      {mode === 'edit' && selected && (
        <div
          className="wf-node-quickbar nodrag nopan"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title="试跑此节点校验"
            onClick={(e) => {
              e.stopPropagation();
              onQuickValidate?.(nodeDef.nodeKey);
            }}
          >
            <Play size={11} />
            试跑校验
          </button>
          <button
            type="button"
            title="复制节点 (⌘D)"
            onClick={(e) => {
              e.stopPropagation();
              onQuickDuplicate?.(nodeDef.nodeKey);
            }}
          >
            <Copy size={11} />
          </button>
          <button
            type="button"
            title="更多操作"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              onOpenContextMenu?.(nodeDef.nodeKey, rect.left, rect.bottom + 6);
            }}
          >
            <MoreHorizontal size={12} />
          </button>
        </div>
      )}

      <Handle type="target" position={Position.Left} className="wf-handle" />
      <Handle type="source" position={Position.Right} className="wf-handle" />

      {mode === 'edit' && (
        <button
          type="button"
          className="wf-port-plus nodrag nopan"
          title="在后方快速插入节点"
          onClick={(e) => {
            e.stopPropagation();
            onQuickAddNext?.(nodeDef.nodeKey);
          }}
        >
          <Plus size={12} />
        </button>
      )}

      <div className="wf-node-head">
        <div className={`wf-node-tile ${tone}`}>
          <PhaseIcon phase={nodeDef.phase} />
        </div>
        <div className="wf-node-titles">
          <div className="wf-node-title" title={nodeDef.title}>{nodeDef.title}</div>
          <div className="wf-node-key">{nodeDef.nodeKey}</div>
        </div>
        {mode === 'run' && runStatus === 'locked' && (
          <Lock size={13} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
        )}
      </div>

      <div className="wf-node-body">
        {mode === 'edit' ? (
          <>
            <div className="wf-node-summary" title={outputLabels}>
              输出：{outputLabels}
            </div>
            <div className="wf-node-footer-row">
              {nodeDef.gate.humanApproval === 'required' ? (
                <span className="wf-pill warning" style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}>
                  <ShieldCheck size={11} />
                  需人工拍板
                </span>
              ) : (
                <span className="wf-tag">自动校验放行</span>
              )}
              <span className="wf-tag">
                {isEntry ? `起始 · ${nodeDef.inputs.length} 输入` : `${nodeDef.inputs.length} 入 / ${nodeDef.outputs.length} 出`}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="wf-node-footer-row">
              {runStatus === 'passed' && (
                <span className="wf-pill success" style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}>
                  <CheckCircle2 size={11} />
                  已拍板{passedAt ? ` · ${passedAt.slice(11, 16)}` : ''}
                </span>
              )}
              {runStatus === 'skipped' && (
                <span className="wf-tag">已跳过</span>
              )}
              {runStatus === 'awaiting_approval' && (
                <span className="wf-pill warning" style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}>
                  <span className="wf-dot warn" />
                  待你拍板
                </span>
              )}
              {runStatus === 'active' && (
                <span className="wf-pill accent" style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}>
                  进行中
                </span>
              )}
              {runStatus === 'rejected' && (
                <span className="wf-pill error" style={{ height: 22, padding: '0 8px', fontSize: 10.5 }}>
                  <RotateCcw size={10} />
                  已驳回返工
                </span>
              )}
              {runStatus === 'locked' && (
                <span className="wf-tag">等待上游门禁放行</span>
              )}
            </div>
            {(runStatus === 'active' || runStatus === 'awaiting_approval' || runStatus === 'rejected') && (
              <div className="wf-node-summary">
                {gateEval?.allRulesPassed
                  ? `${totalOutputs}/${totalOutputs} 机器校验已通过`
                  : `${satisfiedOutputs}/${totalOutputs} 输出已就绪`}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
