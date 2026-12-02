import React from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import { RotateCcw } from 'lucide-react';

/**
 * Custom dashed amber loop-back edge curving neatly underneath nodes for review rejection paths.
 */
export function RejectEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  selected,
}: EdgeProps) {
  const drop = Math.max(88, Math.abs(sourceX - targetX) * 0.28);
  const startX = sourceX - 110;
  const startY = sourceY + 54;
  const endX = targetX + 110;
  const endY = targetY + 54;
  const ctrlY = Math.max(startY, endY) + drop;
  const path = `M ${startX} ${startY} C ${startX} ${ctrlY}, ${endX} ${ctrlY}, ${endX} ${endY}`;
  const labelX = (startX + endX) / 2;
  const labelY = ctrlY - 12;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={{
          stroke: 'var(--warning)',
          strokeWidth: selected ? 2.4 : 1.8,
          strokeDasharray: '5 4',
          opacity: 0.9,
        }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            pointerEvents: 'all',
          }}
          className="nodrag nopan"
        >
          <span
            className="wf-pill warning"
            style={{ height: 22, padding: '0 8px', fontSize: 10.5, boxShadow: 'var(--shadow-float)' }}
          >
            <RotateCcw size={10} />
            {String(label || '驳回返工')}
          </span>
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
