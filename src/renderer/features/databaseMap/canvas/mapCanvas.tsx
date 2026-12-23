/**
 * The drawn map, on React Flow: pan by dragging, zoom with the mouse wheel or a pinch, a minimap
 * on a large map, and the zoom controls. Loaded with `lazy()` from `mapWorkspace.tsx`, so the
 * library is fetched when a map is first on screen and not at boot.
 *
 * React Flow draws and moves; it decides nothing. The positions are `layoutMap()`'s, the lines are
 * `edgePath()`'s, and what is lit is `mapHighlight()`'s, so the exported image and a test see the
 * same map this does. Nodes are not draggable, selectable or connectable in React Flow's sense:
 * the selection is the controller's, and a click only changes that.
 *
 * ## The camera
 *
 * It fits the map until the user moves it, so a first scan is watched whole as boxes arrive.
 * After a pan, a zoom or a locate, the camera stays where it was put, across a rescan and across a
 * switch to Collections and back (the controller keeps it). Fit hands it back to the fitting.
 */
import '@xyflow/react/dist/base.css';
import './mapCanvas.css';
import { edgePath } from '@renderer/features/databaseMap/canvas/mapGeometry';
import { type MapHover, mapHighlight } from '@renderer/features/databaseMap/canvas/mapHighlight';
import { isSolid, shownTier } from '@renderer/features/databaseMap/mapModel';
import { cn } from '@renderer/utils/cn';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdAdd, MdRemove } from 'react-icons/md';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { type ReferenceEdge, ReferenceEdgeView } from './mapEdge';
import {
  type CollectionNode,
  CollectionNodeView,
  type MapActions,
  MapActionsContext
} from './mapNode';

const NODE_TYPES = { collection: CollectionNodeView };
const EDGE_TYPES = { reference: ReferenceEdgeView };
// A padding with no unit is pixels in @xyflow/react 13, so the margin is a percent of the view:
// 4% on each side.
const FIT = { padding: '4%', maxZoom: 1 } as const;
/** Above this many boxes the minimap shows and off-screen boxes are not rendered. */
const LARGE = 24;
/**
 * A node takes its tab's visibility. React Flow writes `visibility: visible` on every node it has
 * measured, and an inactive tab is hidden with `visibility: hidden` and stays mounted
 * (`tabPanel.view.tsx`): an explicit `visible` shows through that, so every box of a map would
 * draw over the query tab beside it. React Flow spreads a node's own `style` after its
 * visibility, so this wins. A node it has not measured yet shows too, which is safe: each node
 * has its width and height from the start.
 */
const NODE_STYLE = { visibility: 'inherit' } as const;

function Legend() {
  return (
    <div className="flex items-center gap-3 text-10 text-foreground-tertiary pointer-events-none">
      <span className="flex items-center gap-1.5">
        <svg aria-hidden="true" width="22" height="6">
          <path d="M0 3h22" stroke="var(--color-foreground-tertiary)" strokeWidth="1.5" />
        </svg>
        Verified
      </span>
      <span className="flex items-center gap-1.5">
        <svg aria-hidden="true" width="22" height="6">
          <path
            d="M0 3h22"
            stroke="var(--color-foreground-tertiary)"
            strokeWidth="1.5"
            strokeDasharray="5 4"
          />
        </svg>
        Likely
      </span>
    </div>
  );
}

function ZoomControls({ fitted, onFit }: { fitted: boolean; onFit: () => void }) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <fieldset
      className="m-0 p-0 min-w-0 flex items-center rounded-md border border-[var(--color-border-control)] bg-background-secondary h-6 text-10"
      aria-label="Zoom"
    >
      <button
        type="button"
        className="h-full px-1.5 hover:bg-hover"
        aria-label="Zoom out"
        onClick={() => void flow.zoomOut({ duration: 150 })}
      >
        <MdRemove size={11} />
      </button>
      <span className="px-1 tabular-nums font-mono text-foreground-secondary">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        className="h-full px-1.5 hover:bg-hover"
        aria-label="Zoom in"
        onClick={() => void flow.zoomIn({ duration: 150 })}
      >
        <MdAdd size={11} />
      </button>
      <button
        type="button"
        className={cn(
          'h-full px-1.5 border-l border-border hover:bg-hover',
          fitted && 'text-foreground'
        )}
        onClick={onFit}
        aria-pressed={fitted}
      >
        Fit
      </button>
    </fieldset>
  );
}

function Canvas({ c }: { c: DatabaseMapBridge }) {
  const flow = useReactFlow();
  const [hover, setHover] = useState<MapHover>(null);
  const layout = c.layout;

  const highlight = useMemo(
    () => mapHighlight(c.shown, c.selection, c.selectedRelationship, hover),
    [c.shown, c.selection, c.selectedRelationship, hover]
  );
  const scanningName = c.scanning ? (c.scan?.progress.current?.collection ?? null) : null;

  // A node object is kept while nothing it draws changed, so React Flow re-renders only the
  // boxes a click or a hover touched.
  const nodeCache = useRef(new Map<string, CollectionNode>());
  const nodes = useMemo<CollectionNode[]>(() => {
    if (!layout) return [];
    const next = new Map<string, CollectionNode>();
    const out: CollectionNode[] = [];
    for (const box of c.boxes) {
      const p = layout.positions[box.name];
      if (!p) continue;
      const tone = highlight.box(box.name);
      const rows = highlight.rows(box.name);
      const scanning = box.name === scanningName;
      const old = nodeCache.current.get(box.name);
      const same =
        old &&
        old.data.box === box &&
        old.data.tone === tone &&
        old.data.rows === rows &&
        old.data.scanning === scanning &&
        old.position.x === p.x &&
        old.position.y === p.y;
      const node: CollectionNode = same
        ? old
        : {
            id: box.name,
            type: 'collection',
            position: { x: p.x, y: p.y },
            width: p.width,
            height: p.height,
            style: NODE_STYLE,
            data: { box, tone, rows, scanning },
            draggable: false,
            selectable: false,
            connectable: false,
            focusable: false
          };
      next.set(box.name, node);
      out.push(node);
    }
    nodeCache.current = next;
    return out;
  }, [c.boxes, layout, highlight, scanningName]);

  const edges = useMemo<ReferenceEdge[]>(() => {
    if (!layout) return [];
    const byName = new Map(c.boxes.map((box) => [box.name, box]));
    const out: ReferenceEdge[] = [];
    for (const r of c.shown) {
      const source = byName.get(r.source.collection);
      const target = byName.get(r.target.collection);
      const sp = layout.positions[r.source.collection];
      const tp = layout.positions[r.target.collection];
      if (!source || !target || !sp || !tp) continue;
      const sourceRow = source.rows.findIndex((row) => row.path === r.source.path);
      const targetRow = target.rows.findIndex((row) => row.path === r.target.path);
      const path = edgePath(sp, sourceRow, tp, targetRow, source === target);
      out.push({
        id: r.id,
        type: 'reference',
        source: r.source.collection,
        target: r.target.collection,
        selectable: false,
        focusable: false,
        data: {
          d: path.d,
          arrow: path.arrow,
          solid: isSolid(shownTier(r)),
          tone: highlight.edge(r.id)
        }
      });
    }
    // The lit lines last, so they draw over the dimmed ones.
    const rank = (e: ReferenceEdge) =>
      e.data?.tone === 'selected' ? 2 : e.data?.tone === 'strong' ? 1 : 0;
    return out.sort((a, b) => rank(a) - rank(b));
  }, [c.boxes, c.shown, layout, highlight]);

  const fitted = c.viewport === null;
  /**
   * Set before each fit the canvas makes by itself, so its move is not taken for the user's.
   * Every other move is the user's: a drag, the wheel, the minimap, a zoom button, a locate.
   * The mount's own `fitView` is one of these, hence the initial value.
   */
  const automatic = useRef(fitted);
  const onMoveEnd = useCallback(
    (_: MouseEvent | TouchEvent | null, viewport: { x: number; y: number; zoom: number }) => {
      if (automatic.current) {
        automatic.current = false;
        return;
      }
      c.setViewport(viewport);
    },
    [c.setViewport]
  );
  // While the user has not moved it, the camera follows the map as it grows.
  const size = layout ? `${layout.width}x${layout.height}:${nodes.length}` : '';
  useEffect(() => {
    if (!size || !fitted) return;
    const frame = requestAnimationFrame(() => {
      automatic.current = true;
      void flow.fitView({ ...FIT, duration: 0 });
    });
    return () => cancelAnimationFrame(frame);
  }, [size, fitted, flow]);
  // A fitted map fits again when its panel is resized: a dragged splitter, a wider window.
  const wrapper = useRef<HTMLDivElement>(null);
  const drawn = layout !== null;
  useEffect(() => {
    const el = wrapper.current;
    if (!el || !fitted || !drawn) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        automatic.current = true;
        void flow.fitView({ ...FIT, duration: 0 });
      });
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [fitted, drawn, flow]);
  const onFit = useCallback(() => {
    c.setViewport(null);
    automatic.current = true;
    void flow.fitView({ ...FIT, duration: 200 });
  }, [c.setViewport, flow]);

  // A locate: the collection and its neighbours brought into view.
  const locateSeq = c.locate?.seq;
  const locateName = c.locate?.name;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `locateSeq` is the TRIGGER, one move per request. `c.shown` and `layout` are read to pick the nodes; listing them would move the camera again on every rescan that changes a line.
  useEffect(() => {
    if (locateSeq === undefined || !locateName || !size) return;
    if (!layout?.positions[locateName]) return;
    const ids = new Set([locateName]);
    for (const r of c.shown) {
      if (r.source.collection === locateName) ids.add(r.target.collection);
      if (r.target.collection === locateName) ids.add(r.source.collection);
    }
    const frame = requestAnimationFrame(() => {
      void flow.fitView({
        nodes: [...ids].filter((id) => layout.positions[id]).map((id) => ({ id })),
        // A tenth of the view on each side.
        padding: '10%',
        maxZoom: 1,
        duration: 300
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [locateSeq, locateName, size, flow]);

  const actions = useMemo<MapActions>(
    () => ({
      select: c.select,
      toggleExpanded: c.toggleExpanded,
      locateCollection: c.locateCollection
    }),
    [c.select, c.toggleExpanded, c.locateCollection]
  );

  if (!layout) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-foreground-tertiary p-6 text-center">
        {c.boxes.length === 0
          ? c.show === 'dismissed'
            ? 'No relationship is dismissed.'
            : 'No references to draw yet. The scan adds them as it finds them.'
          : 'Laying out the map…'}
      </div>
    );
  }

  const large = nodes.length > LARGE;
  return (
    <MapActionsContext.Provider value={actions}>
      <div
        ref={wrapper}
        className="map-canvas relative flex-1 min-h-0 min-w-0"
        data-testid="map-canvas"
      >
        <ReactFlow<CollectionNode, ReferenceEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          defaultViewport={c.viewport ?? undefined}
          fitView={fitted}
          fitViewOptions={FIT}
          minZoom={0.05}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          disableKeyboardA11y
          onlyRenderVisibleElements={large}
          proOptions={{ hideAttribution: true }}
          onMoveEnd={onMoveEnd}
          onPaneClick={() => c.select(null)}
          onEdgeClick={(_, edge) => c.select({ kind: 'relationship', id: edge.id })}
          onEdgeMouseEnter={(_, edge) => setHover({ kind: 'edge', id: edge.id })}
          onEdgeMouseLeave={() => setHover(null)}
          onNodeMouseEnter={(_, node) => setHover({ kind: 'box', name: node.id })}
          onNodeMouseLeave={() => setHover(null)}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
          {large && (
            <MiniMap
              pannable
              zoomable
              position="top-right"
              ariaLabel="Overview of the map"
              nodeClassName={(node) =>
                (node as CollectionNode).data.tone === 'selected' ? 'map-minimap-selected' : ''
              }
            />
          )}
          <Panel position="bottom-left">
            <Legend />
          </Panel>
          <Panel position="bottom-right">
            <ZoomControls fitted={fitted} onFit={onFit} />
          </Panel>
        </ReactFlow>
      </div>
    </MapActionsContext.Provider>
  );
}

function MapCanvas({ c }: { c: DatabaseMapBridge }) {
  return (
    <ReactFlowProvider>
      <Canvas c={c} />
    </ReactFlowProvider>
  );
}

export default MapCanvas;
