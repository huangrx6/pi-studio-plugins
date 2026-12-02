import React, { useEffect } from 'react';
import {
  Check,
  Copy,
  GitBranch,
  Hash,
  LayoutGrid,
  Maximize2,
  PlayCircle,
  PlusCircle,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { WorkflowNodeDef } from './types';

export interface ContextMenuState {
  kind: 'node' | 'pane';
  x: number;
  y: number;
  nodeKey?: string;
}

interface Props {
  menu: ContextMenuState | null;
  node?: WorkflowNodeDef;
  onClose: () => void;
  onInsertAfter: (nodeKey: string) => void;
  onAddParallelBranch: (nodeKey: string) => void;
  onToggleHumanGate: (nodeKey: string) => void;
  onDuplicateNode: (nodeKey: string) => void;
  onCopyNodeKey: (nodeKey: string) => void;
  onValidateNode: (nodeKey: string) => void;
  onDeleteNode: (nodeKey: string) => void;
  onAddNodeAt: (clientX: number, clientY: number) => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onValidateDag: () => void;
}

export function CanvasContextMenu({
  menu,
  node,
  onClose,
  onInsertAfter,
  onAddParallelBranch,
  onToggleHumanGate,
  onDuplicateNode,
  onCopyNodeKey,
  onValidateNode,
  onDeleteNode,
  onAddNodeAt,
  onAutoLayout,
  onFitView,
  onValidateDag,
}: Props) {
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onDown = () => onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const clampedLeft = Math.min(menu.x, window.innerWidth - 230);
  const clampedTop = Math.min(menu.y, window.innerHeight - 290);

  return (
    <div
      className="wf-popover"
      style={{ left: Math.max(8, clampedLeft), top: Math.max(8, clampedTop) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {menu.kind === 'node' && node ? (
        <>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onInsertAfter(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><PlusCircle size={13} /> 在后方插入节点</span>
            <span className="wf-menu-kbd">Tab</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onAddParallelBranch(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><GitBranch size={13} /> 添加并行分支</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onToggleHumanGate(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><ShieldCheck size={13} /> 设为人工拍板门禁</span>
            {node.gate.humanApproval === 'required' && <Check size={13} style={{ color: 'var(--accent)' }} />}
          </button>
          <div className="wf-menu-sep" />
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onDuplicateNode(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><Copy size={13} /> 复制节点</span>
            <span className="wf-menu-kbd">⌘D</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onCopyNodeKey(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><Hash size={13} /> 复制 nodeKey</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onValidateNode(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><PlayCircle size={13} /> 从此节点试跑校验</span>
          </button>
          <div className="wf-menu-sep" />
          <button
            type="button"
            className="wf-menu-item danger"
            onClick={() => { onDeleteNode(node.nodeKey); onClose(); }}
          >
            <span className="wf-menu-item-left"><Trash2 size={13} /> 删除节点</span>
            <span className="wf-menu-kbd">⌫</span>
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onAddNodeAt(menu.x, menu.y); onClose(); }}
          >
            <span className="wf-menu-item-left"><PlusCircle size={13} /> 在此新建阶段节点</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onAutoLayout(); onClose(); }}
          >
            <span className="wf-menu-item-left"><LayoutGrid size={13} /> 一键自动排版</span>
          </button>
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onFitView(); onClose(); }}
          >
            <span className="wf-menu-item-left"><Maximize2 size={13} /> 适应画布视角</span>
          </button>
          <div className="wf-menu-sep" />
          <button
            type="button"
            className="wf-menu-item"
            onClick={() => { onValidateDag(); onClose(); }}
          >
            <span className="wf-menu-item-left"><PlayCircle size={13} /> 校验当前 DAG</span>
          </button>
        </>
      )}
    </div>
  );
}
