/**
 * One collection on the map, as a React Flow node. The geometry is `MAP_GEOMETRY`'s, row for row,
 * because a line leaves from the middle of its field's row (`edgePath`) and the exported image
 * draws from the same numbers.
 *
 * Every row is a real button, so a keyboard reaches a field and a screen reader names it. The
 * node itself is not focusable and not draggable: the layout places it, and a drag on it pans.
 *
 * **Colour here marks state, with one exception.** The one primary mark is the selection. The
 * exception is the type name on each row, in the colours the schema view already uses. The
 * finding mark is a triangle, a shape as well as a colour, so it stays distinct in the five
 * themes where the ObjectId colour equals the warning colour.
 *
 * Zoomed far out, a box shows its name large instead of its rows, which would be a few pixels
 * tall. The box keeps its size, so the lines do not move when it changes.
 */

import { MAP_GEOMETRY } from '@renderer/features/databaseMap/canvas/mapGeometry';
import type { BoxTone } from '@renderer/features/databaseMap/canvas/mapHighlight';
import type { MapBox } from '@renderer/features/databaseMap/mapModel';
import { cn } from '@renderer/utils/cn';
import { formatCount } from '@renderer/utils/formatters';
import { FINDING_KIND_LABEL } from '@shared/databaseMap/databaseMapFindings';
import { Handle, type Node, type NodeProps, Position, useViewportStore } from '@xyflow/react';
import { createContext, memo, type ReactNode, useContext } from 'react';
import { MdAdd, MdRemove, MdWarningAmber } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { typeColor } from '../typeColor';

const g = MAP_GEOMETRY;

type CollectionNodeData = {
  box: MapBox;
  tone: BoxTone;
  /** The rows to mark: the ends of the selected reference. */
  rows: readonly string[];
  /** The scan is reading this collection now. */
  scanning: boolean;
};
export type CollectionNode = Node<CollectionNodeData, 'collection'>;

/** What a node can do. Stable for the canvas's life, so a click does not re-render every box. */
export type MapActions = Pick<DatabaseMapBridge, 'select' | 'toggleExpanded' | 'locateCollection'>;
export const MapActionsContext = createContext<MapActions | null>(null);

/** Below this zoom the rows are too small to read, and the box shows its name instead. */
const COMPACT_BELOW = 0.45;
/**
 * The zoom in steps of 0.05, or 0 above `COMPACT_BELOW`. Quantised, so a zoom gesture re-renders
 * a node a few times and not on every frame.
 */
const zoomStep = (s: { transform: [number, number, number] }) => {
  const zoom = s.transform[2];
  return zoom >= COMPACT_BELOW ? 0 : Math.max(0.05, Math.round(zoom * 20) / 20);
};

/** The compact label's line height, as a multiple of its font, and its top padding. */
const LINE = 1.2;
const PAD_TOP = 4;
/** A JetBrains Mono character's width, as a multiple of its font size, rounded up. */
const CHAR = 0.62;

/** The lines a name takes at `perLine` characters, breaking after `_`, `-` and `.` first. */
function linesOf(parts: readonly string[], perLine: number): number {
  let lines = 1;
  let used = 0;
  for (const part of parts) {
    if (used + part.length <= perLine) {
      used += part.length;
      continue;
    }
    // A part longer than a line breaks anywhere, as `overflow-wrap: anywhere` does.
    const start = used === 0 ? 0 : 1;
    const extra = Math.ceil(part.length / perLine);
    lines += start + extra - 1;
    used = part.length - (extra - 1) * perLine;
  }
  return lines;
}

/**
 * The largest font, up to the one that reads 13px on screen, at which the name fits the area a
 * box's rows take. Below 12px it does not wrap: it takes one line, as large as the area allows,
 * and truncates, with the full name in its tooltip.
 */
function compactLabel(name: string, zoom: number, area: number): { font: number; wrap: boolean } {
  const width = g.boxWidth - 16;
  const room = area - PAD_TOP;
  const parts = name.split(/(?<=[_.-])/);
  for (let font = Math.min(48, Math.round(13 / zoom)); font >= 12; font -= 2) {
    const perLine = Math.max(1, Math.floor(width / (font * CHAR)));
    if (linesOf(parts, perLine) * font * LINE <= room) return { font, wrap: true };
  }
  return { font: Math.max(8, Math.min(12, Math.floor(room / LINE))), wrap: false };
}

/** The name with a break allowed after each `_`, `-` and `.`, so it wraps between its words. */
function breakable(name: string): ReactNode[] {
  return name
    .split(/(?<=[_.-])/)
    .flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

function Rows({
  box,
  rows,
  actions
}: {
  box: MapBox;
  rows: readonly string[];
  actions: MapActions;
}) {
  return (
    <>
      {box.rows.map((row) => {
        const highlighted = rows.includes(row.path);
        const findingText = row.findings.map((f) => FINDING_KIND_LABEL[f]).join('. ');
        return (
          <button
            key={row.path}
            type="button"
            className={cn(
              'w-full flex items-center gap-2 px-2 text-left hover:bg-hover',
              highlighted && 'bg-selection'
            )}
            style={{ height: g.rowHeight }}
            onClick={() =>
              actions.select(
                row.relationshipId
                  ? { kind: 'relationship', id: row.relationshipId }
                  : { kind: 'collection', name: box.name }
              )
            }
            aria-label={
              row.relationshipId
                ? `Relationship from ${box.name}.${row.path}`
                : `${box.name}.${row.path}${row.type ? `, ${row.type}` : ''}`
            }
            title={`${box.name}.${row.path}`}
          >
            <span
              className={cn(
                // The name keeps its width up to 65% of the row; the type truncates first.
                'font-mono text-10 truncate shrink-0 max-w-[65%]',
                row.relationshipId || row.isTarget
                  ? 'text-foreground font-semibold'
                  : 'text-foreground-secondary'
              )}
              style={{ paddingLeft: row.depth * g.indent }}
            >
              {row.label}
              {row.optional && <span className="text-foreground-tertiary">?</span>}
            </span>
            {/* The type gives way first, so the field's name stays readable: a long type such as
                `timestamp with time zone` would cut the name to `plac...`. The type keeps its full
                text in a tooltip, the name in the row's. */}
            <span className="ml-auto flex items-center gap-1 min-w-0 shrink">
              <span
                className="font-mono text-10 truncate min-w-0"
                style={{ color: typeColor(row.type) }}
                title={row.type ?? undefined}
              >
                {row.type}
              </span>
              {row.findings.length > 0 && (
                <MdWarningAmber
                  size={11}
                  className="shrink-0 text-warning"
                  role="img"
                  aria-label={findingText}
                />
              )}
            </span>
          </button>
        );
      })}
      {(box.hidden > 0 || box.collapsible) && (
        <button
          type="button"
          className="w-full flex items-center gap-1 px-2 border-t border-border text-10 text-foreground-tertiary hover:bg-hover hover:text-foreground-secondary"
          style={{ height: g.moreRowHeight }}
          onClick={() => actions.toggleExpanded(box.name)}
          aria-expanded={box.collapsible}
        >
          {box.collapsible ? <MdRemove size={11} /> : <MdAdd size={11} />}
          <span>{box.collapsible ? 'Fewer fields' : `${box.hidden} more fields`}</span>
        </button>
      )}
    </>
  );
}

export const CollectionNodeView = memo(function CollectionNodeView({
  data
}: NodeProps<CollectionNode>) {
  const actions = useContext(MapActionsContext);
  const zoom = useViewportStore(zoomStep);
  const { box, tone, rows, scanning } = data;
  if (!actions) return null;
  const rowsArea =
    box.rows.length * g.rowHeight + (box.hidden > 0 || box.collapsible ? g.moreRowHeight : 0);
  const label = zoom > 0 ? compactLabel(box.name, zoom, rowsArea) : null;
  return (
    <div
      className={cn(
        'map-node rounded-lg border bg-background-secondary overflow-hidden transition-opacity',
        tone === 'selected'
          ? 'border-primary'
          : tone === 'related'
            ? 'border-[var(--color-border-control)]'
            : 'border-border',
        tone === 'dim' && 'opacity-35',
        tone === 'selected' && 'map-node--selected',
        scanning && 'map-node--scanning'
      )}
      style={{ width: g.boxWidth }}
      data-testid={`map-box-${box.name}`}
      data-tone={tone}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className="map-handle" />
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="map-handle"
      />
      <button
        type="button"
        className="w-full flex items-center gap-1.5 px-2 border-b border-border hover:bg-hover text-left"
        style={{ height: g.headerHeight }}
        onClick={() => actions.select({ kind: 'collection', name: box.name })}
        onDoubleClick={() => actions.locateCollection(box.name)}
        aria-label={`Select collection ${box.name}`}
        aria-pressed={tone === 'selected'}
        title={`${box.name}. Double-click to bring it and its neighbours into view.`}
      >
        <span className="font-mono text-11 font-semibold truncate">{box.name}</span>
        {scanning ? (
          <span className="ml-auto text-10 text-primary shrink-0">Scanning…</span>
        ) : (
          box.documents !== undefined && (
            <span className="ml-auto text-10 tabular-nums text-foreground-tertiary shrink-0">
              {formatCount(box.documents)}
            </span>
          )
        )}
      </button>
      {label ? (
        // The name, large, where the rows were. A button still, so a click on it selects.
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className="w-full flex items-start px-2 text-left font-mono font-semibold text-foreground overflow-hidden"
          style={{
            height: rowsArea,
            paddingTop: PAD_TOP,
            fontSize: label.font,
            lineHeight: LINE
          }}
          onClick={() => actions.select({ kind: 'collection', name: box.name })}
          title={label.wrap ? undefined : box.name}
        >
          {label.wrap ? (
            <span className="min-w-0 [overflow-wrap:anywhere]">{breakable(box.name)}</span>
          ) : (
            <span className="min-w-0 truncate">{box.name}</span>
          )}
        </button>
      ) : (
        <Rows box={box} rows={rows} actions={actions} />
      )}
      <div style={{ height: g.bottomPad }} />
    </div>
  );
});
