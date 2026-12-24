/**
 * One reference on the map, as a React Flow edge. The path is `edgePath()`'s, computed from the
 * layout, not from React Flow's handle positions: it leaves from the middle of the field's row and
 * reaches the target field's row, and the exported image draws the same path.
 *
 * Lines are grey. A solid line is Verified or Confirmed and a dashed one is Likely or Possible, so
 * the style carries the confidence and colour does not. The one primary line is the selection.
 */
import type { EdgeTone } from '@renderer/features/databaseMap/canvas/mapHighlight';
import { BaseEdge, type Edge, type EdgeProps } from '@xyflow/react';
import { memo } from 'react';

type ReferenceEdgeData = {
  d: string;
  arrow: string;
  solid: boolean;
  tone: EdgeTone;
};
export type ReferenceEdge = Edge<ReferenceEdgeData, 'reference'>;

const STROKE: Record<EdgeTone, string> = {
  selected: 'var(--color-primary)',
  strong: 'var(--color-foreground-secondary)',
  normal: 'var(--color-foreground-tertiary)',
  dim: 'var(--color-foreground-tertiary)'
};

export const ReferenceEdgeView = memo(function ReferenceEdgeView({
  id,
  data
}: EdgeProps<ReferenceEdge>) {
  if (!data) return null;
  const stroke = STROKE[data.tone];
  const opacity = data.tone === 'dim' ? 0.3 : 1;
  return (
    <>
      <BaseEdge
        id={id}
        path={data.d}
        interactionWidth={14}
        style={{
          stroke,
          strokeWidth: data.tone === 'selected' ? 2 : data.tone === 'strong' ? 1.6 : 1.25,
          strokeDasharray: data.solid ? undefined : '5 4',
          opacity
        }}
      />
      <path d={data.arrow} fill={stroke} opacity={opacity} pointerEvents="none" />
    </>
  );
});
