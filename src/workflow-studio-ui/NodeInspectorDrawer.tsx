import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Eye,
  FileText,
  Layers,
  MessageSquarePlus,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { PiSelect, type PiSelectOption } from './PiSelect';
import type {
  ArtifactKind,
  ContractSlot,
  GateRule,
  IconTone,
  NodePhase,
  RunNodeDetail,
  ShowcaseSection,
  WorkflowNodeDef,
} from './types';

const INPUT_KIND_OPTIONS: PiSelectOption[] = [
  { value: 'upstream_artifact', label: '上游产物引用' },
  { value: 'text', label: '文本输入' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'file_ref', label: '文件路径' },
];

const OUTPUT_KIND_OPTIONS: PiSelectOption[] = [
  { value: 'markdown', label: 'Markdown' },
  { value: 'mermaid', label: 'Mermaid 图' },
  { value: 'json_checklist', label: '能力清单' },
  { value: 'file_ref', label: '文件/路径' },
  { value: 'blob', label: '附件/截图' },
  { value: 'text', label: '纯文本' },
];

const PHASE_OPTIONS: PiSelectOption[] = [
  { value: 'plan', label: '规划定界 (plan)' },
  { value: 'design', label: '设计建模 (design)' },
  { value: 'build', label: '研发构建 (build)' },
  { value: 'verify', label: '验证测试 (verify)' },
  { value: 'release', label: '发布汇报 (release)' },
];

const TONE_OPTIONS: PiSelectOption[] = [
  { value: 'ocean', label: '海蓝 (Ocean)' },
  { value: 'teal', label: '青碧 (Teal)' },
  { value: 'violet', label: '靛紫 (Violet)' },
  { value: 'emerald', label: '翠绿 (Emerald)' },
  { value: 'amber', label: '琥珀 (Amber)' },
];

const SHOWCASE_OPTIONS: PiSelectOption[] = [
  { value: 'blueprint', label: '汇报：1. 蓝图架构' },
  { value: 'features', label: '汇报：2. 功能边界' },
  { value: 'progress', label: '汇报：3. 进度剧本' },
];

interface EditProps {
  mode: 'edit';
  node: WorkflowNodeDef;
  allNodes: WorkflowNodeDef[];
  onClose: () => void;
  onChangeNode: (updated: WorkflowNodeDef) => void;
}

interface RunProps {
  mode: 'run';
  runCode: string;
  runTitle: string;
  node: RunNodeDetail;
  allNodes: RunNodeDetail[];
  onClose: () => void;
  onDecide: (decision: 'approve' | 'reject' | 'skip' | 'reopen', comment: string, targetNodeKey?: string) => Promise<void>;
  onSubmitManual: (direction: 'input' | 'output', slotKey: string, contentText: string, fileRef: string) => Promise<void>;
  onAskInTempChat: (nodeTitle: string) => void;
}

type Props = EditProps | RunProps;

const KIND_LABELS: Record<ArtifactKind, string> = {
  text: '纯文本',
  markdown: 'Markdown',
  mermaid: 'Mermaid 图',
  json_checklist: '能力清单',
  file_ref: '文件/路径引用',
  blob: '附件/截图',
  upstream_artifact: '上游产物引用',
};

function summarizeRule(rule: GateRule): string {
  switch (rule.type) {
    case 'minLength': return `≥ ${rule.value ?? 0} 字`;
    case 'maxLength': return `≤ ${rule.value ?? 0} 字`;
    case 'requiredHeadings': return `含 ${(rule.headings || []).join('/')}`;
    case 'containsMermaidDiagram': return '有效 Mermaid 图';
    case 'minItems': return `≥ ${rule.value ?? 1} 项`;
    case 'regex': return rule.message || `正则匹配`;
    default: return rule.type;
  }
}

export function NodeInspectorDrawer(props: Props) {
  const [editTab, setEditTab] = useState<'contract' | 'gate' | 'preview'>('contract');
  const [comment, setComment] = useState('');
  const [rejectTarget, setRejectTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [expandedSlot, setExpandedSlot] = useState<string | null>(null);
  const [editingSlot, setEditingSlot] = useState<{ direction: 'input' | 'output'; slotKey: string; label: string } | null>(null);
  const [manualText, setManualText] = useState('');
  const [manualFileRef, setManualFileRef] = useState('');

  useEffect(() => {
    setComment('');
    setEditingSlot(null);
    setExpandedSlot(null);
    if (props.mode === 'run') {
      setRejectTarget(props.node.gate.allowRejectTo[0] || '');
    }
  }, [props.node.nodeKey, props.mode]);

  if (props.mode === 'edit') {
    const { node, allNodes, onClose, onChangeNode } = props;
    const otherNodes = allNodes.filter((n) => n.nodeKey !== node.nodeKey);

    const updateSlot = (direction: 'inputs' | 'outputs', idx: number, patch: Partial<ContractSlot>) => {
      const list = [...node[direction]];
      list[idx] = { ...list[idx], ...patch };
      onChangeNode({ ...node, [direction]: list });
    };

    const removeSlot = (direction: 'inputs' | 'outputs', idx: number) => {
      const list = node[direction].filter((_, i) => i !== idx);
      onChangeNode({ ...node, [direction]: list });
    };

    const addInput = () => {
      const idx = node.inputs.length + 1;
      const upstream = otherNodes[0];
      const next: ContractSlot = upstream
        ? {
            key: `upstream_${idx}`,
            label: `${upstream.title} 产出`,
            kind: 'upstream_artifact',
            fromNodeKey: upstream.nodeKey,
            fromSlotKey: upstream.outputs[0]?.key || '',
            required: true,
            rules: [],
          }
        : { key: `input_${idx}`, label: `背景输入 #${idx}`, kind: 'text', required: true, rules: [] };
      onChangeNode({ ...node, inputs: [...node.inputs, next] });
    };

    const addOutput = () => {
      const idx = node.outputs.length + 1;
      const next: ContractSlot = {
        key: `artifact_${idx}`,
        label: `阶段交付物 #${idx}`,
        kind: 'markdown',
        required: true,
        rules: [{ type: 'minLength', value: 60 }],
      };
      onChangeNode({ ...node, outputs: [...node.outputs, next] });
    };

    return (
      <aside className="wf-drawer" onPointerDown={(e) => e.stopPropagation()}>
        <div className="wf-drawer-head">
          <div className={`wf-node-tile ${node.iconTone || 'ocean'}`} style={{ width: 28, height: 28 }}>
            <Layers size={14} />
          </div>
          <input
            className="wf-drawer-title-input"
            value={node.title}
            onChange={(e) => onChangeNode({ ...node, title: e.target.value })}
            aria-label="节点标题"
          />
          <span className="wf-tag wf-mono">{node.nodeKey}</span>
          <button type="button" className="wf-icon-btn" onClick={onClose} title="关闭抽屉">
            <X size={15} />
          </button>
        </div>

        <div className="wf-drawer-tabs" role="tablist">
          <button type="button" className={editTab === 'contract' ? 'active' : ''} onClick={() => setEditTab('contract')}>契约</button>
          <button type="button" className={editTab === 'gate' ? 'active' : ''} onClick={() => setEditTab('gate')}>门禁</button>
          <button type="button" className={editTab === 'preview' ? 'active' : ''} onClick={() => setEditTab('preview')}>规则预览</button>
        </div>

        <div className="wf-drawer-body">
          {editTab === 'contract' && (
            <>
              <div>
                <div className="wf-section-label">
                  <span>阶段目标说明</span>
                  <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>注入模型上下文</span>
                </div>
                <textarea
                  className="wf-field"
                  value={node.description}
                  onChange={(e) => onChangeNode({ ...node, description: e.target.value })}
                  placeholder="清晰描述本阶段需要产出什么、做到什么程度算完成..."
                />
              </div>

              <div>
                <div className="wf-section-label">
                  <span>输入引用 (Inputs)</span>
                  <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>{node.inputs.length} 项</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {node.inputs.map((inp, idx) => (
                    <div key={`${inp.key}-${idx}`} className="wf-mini-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          className="wf-field"
                          style={{ minHeight: 28, padding: '3px 8px', flex: 1 }}
                          value={inp.label}
                          onChange={(e) => updateSlot('inputs', idx, { label: e.target.value })}
                        />
                        <PiSelect
                          compact
                          ariaLabel="输入类型"
                          style={{ width: 118, flex: 'none' }}
                          value={inp.kind}
                          options={INPUT_KIND_OPTIONS}
                          onChange={(val) => updateSlot('inputs', idx, { kind: val as ArtifactKind })}
                        />
                        <button type="button" className="wf-icon-btn" onClick={() => removeSlot('inputs', idx)} title="移除">
                          <Trash2 size={13} />
                        </button>
                      </div>
                      {inp.kind === 'upstream_artifact' && otherNodes.length > 0 && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <PiSelect
                            compact
                            ariaLabel="选择上游节点"
                            style={{ flex: 1 }}
                            value={inp.fromNodeKey || ''}
                            placeholder="选择上游节点"
                            options={[
                              { value: '', label: '选择上游节点' },
                              ...otherNodes.map((n) => ({
                                value: n.nodeKey,
                                label: n.title,
                                description: n.nodeKey,
                              })),
                            ]}
                            onChange={(val) => {
                              const target = otherNodes.find((n) => n.nodeKey === val);
                              updateSlot('inputs', idx, {
                                fromNodeKey: val,
                                fromSlotKey: target?.outputs[0]?.key || '',
                              });
                            }}
                          />
                          <input
                            className="wf-field wf-mono"
                            style={{ minHeight: 28, width: 120, padding: '2px 8px', fontSize: 11 }}
                            value={inp.fromSlotKey || ''}
                            placeholder="slotKey"
                            onChange={(e) => updateSlot('inputs', idx, { fromSlotKey: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                  <button type="button" className="wf-dashed-btn" onClick={addInput}>
                    <Plus size={13} /> 引用上游或文本输入
                  </button>
                </div>
              </div>

              <div>
                <div className="wf-section-label">
                  <span>必填输出与校验 (Outputs)</span>
                  <span style={{ fontWeight: 400, color: 'var(--text-3)' }}>{node.outputs.length} 项契约</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {node.outputs.map((out, idx) => (
                    <div key={`${out.key}-${idx}`} className="wf-mini-card">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <input
                          className="wf-field"
                          style={{ minHeight: 28, padding: '3px 8px', flex: 1, fontWeight: 600 }}
                          value={out.label}
                          onChange={(e) => updateSlot('outputs', idx, { label: e.target.value })}
                        />
                        <PiSelect
                          compact
                          ariaLabel="输出类型"
                          style={{ width: 114, flex: 'none' }}
                          value={out.kind}
                          options={OUTPUT_KIND_OPTIONS}
                          onChange={(val) => updateSlot('outputs', idx, { kind: val as ArtifactKind })}
                        />
                        <button type="button" className="wf-icon-btn" onClick={() => removeSlot('outputs', idx)} title="移除">
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
                        <span className="wf-tag wf-mono">{out.key}</span>
                        <span className="wf-tag">{out.required ? '必填' : '可选'}</span>
                        {(out.rules || []).map((r, rIdx) => (
                          <span key={rIdx} className="wf-tag" style={{ color: 'var(--accent)' }}>
                            {summarizeRule(r)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                  <button type="button" className="wf-dashed-btn" onClick={addOutput}>
                    <Plus size={13} /> 添加输出项
                  </button>
                </div>
              </div>
            </>
          )}

          {editTab === 'gate' && (
            <>
              <div className="wf-mini-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>人类拍板门禁（UI 独占审批权）</div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      开启后，模型调用推进 API 仅可进入「待拍板」，必须由你在面板点击放行。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={node.gate.humanApproval === 'required'}
                    className={`wf-switch ${node.gate.humanApproval === 'required' ? 'is-on' : ''}`}
                    onClick={() =>
                      onChangeNode({
                        ...node,
                        gate: {
                          ...node.gate,
                          humanApproval: node.gate.humanApproval === 'required' ? 'auto' : 'required',
                        },
                      })
                    }
                  />
                </div>
              </div>

              <div className="wf-mini-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>允许人工跳过此节点</div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>仅在特殊加急情况下由人工在运行台跳过并留痕。</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={node.gate.allowSkip}
                    className={`wf-switch ${node.gate.allowSkip ? 'is-on' : ''}`}
                    onClick={() =>
                      onChangeNode({
                        ...node,
                        gate: { ...node.gate, allowSkip: !node.gate.allowSkip },
                      })
                    }
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <div className="wf-section-label"><span>阶段分类</span></div>
                  <PiSelect
                    ariaLabel="阶段分类"
                    style={{ width: '100%' }}
                    value={node.phase}
                    options={PHASE_OPTIONS}
                    onChange={(val) => onChangeNode({ ...node, phase: val as NodePhase })}
                  />
                </div>
                <div>
                  <div className="wf-section-label"><span>图标色系</span></div>
                  <PiSelect
                    ariaLabel="图标色系"
                    style={{ width: '100%' }}
                    value={node.iconTone}
                    options={TONE_OPTIONS}
                    onChange={(val) => onChangeNode({ ...node, iconTone: val as IconTone })}
                  />
                </div>
              </div>

              <div>
                <div className="wf-section-label"><span>拍板审阅提示语</span></div>
                <textarea
                  className="wf-field"
                  value={node.gate.approvalPrompt}
                  onChange={(e) => onChangeNode({ ...node, gate: { ...node.gate, approvalPrompt: e.target.value } })}
                  placeholder="提醒自己在拍板前重点核查哪些风险..."
                />
              </div>
            </>
          )}

          {editTab === 'preview' && (
            <div className="wf-mini-card">
              <div className="wf-section-label">
                <span>声明式节点契约 JSON（供模型读取）</span>
              </div>
              <pre
                className="wf-mono"
                style={{
                  margin: 0,
                  whiteSpace: 'pre-wrap',
                  fontSize: 11,
                  color: 'var(--text-2)',
                  maxHeight: 460,
                  overflowY: 'auto',
                }}
              >
                {JSON.stringify(
                  {
                    nodeKey: node.nodeKey,
                    title: node.title,
                    showcaseSection: node.showcaseSection,
                    inputs: node.inputs,
                    outputs: node.outputs,
                    gate: node.gate,
                  },
                  null,
                  2,
                )}
              </pre>
            </div>
          )}
        </div>

        <div className="wf-drawer-footer">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className={`wf-pill ${node.gate.humanApproval === 'required' ? 'warning' : ''}`} style={{ height: 24 }}>
              <ShieldCheck size={12} />
              {node.gate.humanApproval === 'required' ? '人工拍板门禁已开启' : '机器自动校验放行'}
            </span>
            <PiSelect
              compact
              ariaLabel="1-2-3 汇报归属分区"
              style={{ width: 146, flex: 'none' }}
              value={node.showcaseSection}
              options={SHOWCASE_OPTIONS}
              onChange={(val) => onChangeNode({ ...node, showcaseSection: val as ShowcaseSection })}
            />
          </div>
        </div>
      </aside>
    );
  }

  // ==================== RUN MODE: REVIEW & HUMAN APPROVAL DRAWER ====================
  const { node, allNodes, onClose, onDecide, onSubmitManual, onAskInTempChat } = props;
  const gate = node.gateEvaluation;
  const isLocked = node.state.status === 'locked';
  const isPassed = node.state.status === 'passed' || node.state.status === 'skipped';
  const rejectCandidates = allNodes.filter((n) => n.nodeKey !== node.nodeKey);

  async function runDecision(decision: 'approve' | 'reject' | 'skip' | 'reopen') {
    setBusy(true);
    try {
      await onDecide(decision, comment, decision === 'reject' ? rejectTarget || undefined : undefined);
      setComment('');
    } finally {
      setBusy(false);
    }
  }

  async function submitManualSlot() {
    if (!editingSlot) return;
    setBusy(true);
    try {
      await onSubmitManual(editingSlot.direction, editingSlot.slotKey, manualText, manualFileRef);
      setEditingSlot(null);
      setManualText('');
      setManualFileRef('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="wf-drawer" onPointerDown={(e) => e.stopPropagation()}>
      <div className="wf-drawer-head">
        <div className={`wf-node-tile ${node.iconTone || 'teal'}`} style={{ width: 28, height: 28 }}>
          <Layers size={14} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{node.title}</div>
          <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {node.gate.humanApproval === 'required' ? '模型无权跳过此门禁，仅你可点击放行' : '规则通过后支持自动放行'}
          </div>
        </div>
        <span
          className={`wf-pill ${
            node.state.status === 'passed' ? 'success'
            : node.state.status === 'awaiting_approval' ? 'warning'
            : node.state.status === 'rejected' ? 'error'
            : node.state.status === 'active' ? 'accent'
            : ''
          }`}
          style={{ height: 24, fontSize: 11 }}
        >
          {node.state.status === 'passed' ? '已拍板'
            : node.state.status === 'awaiting_approval' ? '待人工拍板'
            : node.state.status === 'rejected' ? '已驳回'
            : node.state.status === 'active' ? '进行中'
            : node.state.status === 'skipped' ? '已跳过'
            : '未解锁'}
        </span>
        <button type="button" className="wf-icon-btn" onClick={onClose} title="关闭">
          <X size={15} />
        </button>
      </div>

      <div className="wf-drawer-body">
        {/* Compact Gate Check Pills */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {node.outputs.map((out) => {
            const art = node.artifacts.find((a) => a.direction === 'output' && a.slotKey === out.key);
            const ok = Boolean(art && art.validation?.valid !== false);
            return (
              <span key={out.key} className={`wf-pill ${ok ? 'success' : 'error'}`} style={{ height: 24, fontSize: 11 }}>
                {ok ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                {out.label}
              </span>
            );
          })}
          {gate.missingInputs.map((mi) => (
            <span key={mi.slotKey} className="wf-pill warning" style={{ height: 24, fontSize: 11 }}>
              缺输入：{mi.label}
            </span>
          ))}
        </div>

        {/* Inputs requiring user entry */}
        {node.inputs.filter((i) => i.kind !== 'upstream_artifact').length > 0 && (
          <div>
            <div className="wf-section-label">
              <span>阶段输入 (Inputs)</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {node.inputs.filter((i) => i.kind !== 'upstream_artifact').map((inp) => {
                const art = node.artifacts.find((a) => a.direction === 'input' && a.slotKey === inp.key);
                return (
                  <div key={inp.key} className="wf-mini-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: 12 }}>{inp.label}</strong>
                      {!isLocked && !isPassed && (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost"
                          style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                          onClick={() => {
                            setEditingSlot({ direction: 'input', slotKey: inp.key, label: inp.label });
                            setManualText(art?.contentPreview || '');
                            setManualFileRef(art?.fileRef || '');
                          }}
                        >
                          <Upload size={11} /> {art ? '修改' : '填写'}
                        </button>
                      )}
                    </div>
                    {art ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-2)', whiteSpace: 'pre-wrap' }}>
                        {art.contentPreview || art.fileRef}
                      </div>
                    ) : (
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>等待提交输入背景…</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Submitted Outputs Preview Cards */}
        <div>
          <div className="wf-section-label">
            <span>阶段交付产物 (Outputs)</span>
            <button
              type="button"
              className="wf-btn wf-btn-ghost"
              style={{ height: 24, padding: '0 8px', fontSize: 11, color: 'var(--accent)' }}
              onClick={() => onAskInTempChat(node.title)}
            >
              <MessageSquarePlus size={12} /> 临时会话协作此节点
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {node.outputs.map((out) => {
              const art = node.artifacts.find((a) => a.direction === 'output' && a.slotKey === out.key);
              const isExpanded = expandedSlot === out.key;
              return (
                <div key={out.key} className="wf-mini-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <FileText size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                      <strong style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {out.label}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      {art && (
                        <span className="wf-tag wf-mono">
                          v{art.version} · {art.submittedBy === 'agent' ? 'AI 提交' : '人工提交'}
                        </span>
                      )}
                      {!isLocked && !isPassed && (
                        <button
                          type="button"
                          className="wf-btn wf-btn-ghost"
                          style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                          onClick={() => {
                            setEditingSlot({ direction: 'output', slotKey: out.key, label: out.label });
                            setManualText(art?.contentPreview || '');
                            setManualFileRef(art?.fileRef || '');
                          }}
                        >
                          {art ? '修订' : '手工提交'}
                        </button>
                      )}
                    </div>
                  </div>

                  {art ? (
                    <>
                      {art.fileRef && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 8px',
                            borderRadius: 6,
                            background: 'var(--surface-canvas)',
                            border: '1px solid var(--divider)',
                          }}
                        >
                          <span className="wf-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-2)' }}>
                            {art.fileRef}
                          </span>
                          <span className="wf-tag" style={{ flexShrink: 0 }}>
                            <Eye size={10} /> 已引用
                          </span>
                        </div>
                      )}
                      {art.contentPreview && (
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--text-2)',
                            whiteSpace: 'pre-wrap',
                            maxHeight: isExpanded ? 360 : 88,
                            overflow: 'auto',
                            padding: '6px 8px',
                            borderRadius: 6,
                            background: 'var(--surface-canvas)',
                            border: '1px solid var(--divider)',
                          }}
                        >
                          {art.contentPreview}
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--text-3)' }}>
                        <span>{KIND_LABELS[out.kind]} · {art.byteSize} B</span>
                        {art.contentPreview && art.contentPreview.length > 100 && (
                          <button
                            type="button"
                            style={{ color: 'var(--accent)', fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}
                            onClick={() => setExpandedSlot(isExpanded ? null : out.key)}
                          >
                            {isExpanded ? <>收起 <ChevronUp size={12} /></> : <>展开全文 <ChevronDown size={12} /></>}
                          </button>
                        )}
                      </div>
                      {art.validation && !art.validation.valid && (
                        <div style={{ fontSize: 11, color: 'var(--error)', padding: '5px 8px', borderRadius: 6, background: 'var(--error-soft)' }}>
                          {art.validation.failures.map((f) => `${f.expected}（当前：${f.actual}）`).join('；')}
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                      尚未提交（等待模型调用 <span className="wf-mono">workflow_submit_artifact</span> 或点击右上角手工提交）
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Manual Submit Inline Editor (sandbox-safe: no <form> submit) */}
        {editingSlot && (
          <div className="wf-mini-card" style={{ borderColor: 'var(--accent-border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 12 }}>提交：{editingSlot.label} ({editingSlot.slotKey})</strong>
              <button type="button" className="wf-icon-btn" onClick={() => setEditingSlot(null)}><X size={13} /></button>
            </div>
            <textarea
              className="wf-field"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder="输入 Markdown / 文本 / Mermaid 代码..."
            />
            <input
              className="wf-field wf-mono"
              value={manualFileRef}
              onChange={(e) => setManualFileRef(e.target.value)}
              placeholder="可选：本地文件路径引用（如原型 HTML 或架构图路径）"
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button type="button" className="wf-btn" onClick={() => setEditingSlot(null)}>取消</button>
              <button type="button" className="wf-btn wf-btn-primary" disabled={busy} onClick={submitManualSlot}>
                {busy ? '提交中…' : '保存提交'}
              </button>
            </div>
          </div>
        )}

        {/* Recent Decision Audit */}
        {node.decisions.length > 0 && (
          <div className="wf-mini-card" style={{ background: 'var(--success-soft)', borderColor: 'var(--success-border)' }}>
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--success)' }}>
              最近人类决策：{node.decisions[0].decision.toUpperCase()}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-1)' }}>{node.decisions[0].comment}</div>
          </div>
        )}
      </div>

      {/* Sticky Bottom Human Decision Dock */}
      <div className="wf-drawer-footer">
        {!isLocked && !isPassed ? (
          <>
            <input
              className="wf-field"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="可选：写下拍板意见或驳回修改建议…"
            />
            {rejectCandidates.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-3)' }}>
                <span style={{ flex: 'none' }}>驳回目标：</span>
                <PiSelect
                  compact
                  ariaLabel="选择驳回目标节点"
                  style={{ flex: 1 }}
                  value={rejectTarget}
                  options={[
                    { value: '', label: '默认退回本节点或上游' },
                    ...rejectCandidates.map((c) => ({
                      value: c.nodeKey,
                      label: c.title,
                      description: c.nodeKey,
                    })),
                  ]}
                  onChange={setRejectTarget}
                />
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="wf-btn wf-btn-danger"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => runDecision('reject')}
              >
                <CornerUpLeft size={13} /> 驳回返工
              </button>
              <button
                type="button"
                className="wf-btn wf-btn-primary"
                style={{ flex: 1.5 }}
                disabled={busy || !gate.allRulesPassed}
                title={gate.allRulesPassed ? '确认拍板并解锁下游阶段' : gate.nextActionHint}
                onClick={() => runDecision('approve')}
              >
                <Check size={14} /> 拍板通过并放行
              </button>
            </div>
          </>
        ) : isPassed ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11.5, color: 'var(--success)', fontWeight: 600 }}>该阶段已完成验收</span>
            <button type="button" className="wf-btn" disabled={busy} onClick={() => runDecision('reopen')}>
              重新打开节点
            </button>
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--text-3)', textAlign: 'center' }}>
            该节点尚未解锁，请先完成并拍板上游阶段。
          </div>
        )}
      </div>
    </aside>
  );
}
