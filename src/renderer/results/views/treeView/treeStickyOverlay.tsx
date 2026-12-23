import {
  formatInlineJSON,
  getTypeName,
  TypeBadge
} from '@renderer/results/values/extendedJSONDisplay';
import type { FlatRow } from '@renderer/results/views/treeView/treeView.types';
import type React from 'react';
import { useMemo } from 'react';
import { MdExpandMore } from 'react-icons/md';
import { ROW_HEIGHT, SELECT_COL_WIDTH } from './constants';
import { TypeColumnCell } from './typeColumn';

// Multi-level sticky-header overlay for the tree view, extracted from
// TreeView.view. The three map/chain helpers are pure and unit-tested; the
// component itself is deliberately un-memoized (see note below).

const MAX_STICKY_LEVELS = 5;

export interface StickyItem {
  rowIdx: number;
  offset: number;
}

export function computeStickyChain(
  scrollTop: number,
  flatRows: FlatRow[],
  parentMap: Map<number, number>,
  scopeEndMap: Map<number, number>
): StickyItem[] {
  const firstVisibleIdx = Math.floor(scrollTop / ROW_HEIGHT);
  if (firstVisibleIdx >= flatRows.length) return [];

  // Walk up the parent chain to find ancestors scrolled above the viewport
  const chain: number[] = [];
  let current = firstVisibleIdx;
  while (current !== undefined) {
    const parentIdx = parentMap.get(current);
    if (parentIdx === undefined) break;
    if (parentIdx * ROW_HEIGHT < scrollTop) {
      chain.unshift(parentIdx);
    }
    current = parentIdx;
  }

  // Include partially-scrolled expanded row as innermost sticky
  const firstRow = flatRows[firstVisibleIdx];
  if (firstRow?.expanded && firstVisibleIdx * ROW_HEIGHT < scrollTop) {
    chain.push(firstVisibleIdx);
  }

  // Trim to max levels: keep outermost 2 (doc header + primary field) + deepest
  if (chain.length > MAX_STICKY_LEVELS) {
    const keep = [...chain.slice(0, 2), ...chain.slice(chain.length - (MAX_STICKY_LEVELS - 2))];
    chain.length = 0;
    chain.push(...keep);
  }

  // Filter out headers whose scope ended above their sticky slot
  for (let i = chain.length - 1; i >= 0; i--) {
    const scopeEnd = scopeEndMap.get(chain[i]!) ?? flatRows.length;
    if (scopeEnd * ROW_HEIGHT <= scrollTop + i * ROW_HEIGHT) {
      chain.splice(i, 1);
    }
  }

  // Compute push-up offsets
  return chain.map((rowIdx, i) => {
    let offset = 0;
    const scopeEnd = scopeEndMap.get(rowIdx) ?? flatRows.length;
    if (scopeEnd < flatRows.length) {
      const dist = scopeEnd * ROW_HEIGHT - scrollTop - i * ROW_HEIGHT;
      if (dist < ROW_HEIGHT) {
        offset = dist - ROW_HEIGHT;
      }
    }
    return { rowIdx, offset };
  });
}

export function buildParentMap(flatRows: FlatRow[]): Map<number, number> {
  const map = new Map<number, number>();
  const stack: Array<[number, number]> = [];
  for (let i = 0; i < flatRows.length; i++) {
    const row = flatRows[i]!;
    while (stack.length > 0 && stack[stack.length - 1]![0] >= row.level) {
      stack.pop();
    }
    if (stack.length > 0) {
      map.set(i, stack[stack.length - 1]![1]);
    }
    if (row.expanded) {
      stack.push([row.level, i]);
    }
  }
  return map;
}

export function buildScopeEndMap(flatRows: FlatRow[]): Map<number, number> {
  const map = new Map<number, number>();
  for (let i = 0; i < flatRows.length; i++) {
    if (!flatRows[i]!.expanded) continue;
    for (let j = i + 1; j < flatRows.length; j++) {
      if (flatRows[j]!.level <= flatRows[i]!.level) {
        map.set(i, j);
        break;
      }
    }
    if (!map.has(i)) map.set(i, flatRows.length);
  }
  return map;
}

export interface StickyOverlayProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  flatRows: FlatRow[];
  hideType?: boolean;
  indent?: number;
  keyColWidth: number;
  /** True while documents are selected — reserves the rows' checkbox gutter. */
  selectionMode?: boolean;
  /** Document indices currently selected, so a stuck header keeps its tint. */
  selectedDocs?: ReadonlySet<number>;
  /**
   * What clicking a pinned header does, by its index in `flatRows`.
   *
   * The overlay cannot be pointer-transparent: the pinned rows are ANCESTORS scrolled above the
   * viewport, while the rows underneath them are the first VISIBLE ones. A click in the band would
   * reach a row the user cannot see, focusing it and toggling it if it expands.
   */
  onHeaderClick?: (rowIdx: number) => void;
}

// No memo — the virtualizer already re-renders the parent on scroll,
// so StickyOverlay piggybacks on that and reads scrollTop from the ref.
export const StickyOverlay = ({
  scrollRef,
  flatRows,
  keyColWidth,
  hideType,
  indent = 16,
  selectionMode = false,
  selectedDocs,
  onHeaderClick
}: StickyOverlayProps) => {
  const parentMap = useMemo(() => buildParentMap(flatRows), [flatRows]);
  const scopeEndMap = useMemo(() => buildScopeEndMap(flatRows), [flatRows]);

  const scrollTop = scrollRef.current?.scrollTop ?? 0;
  const items = computeStickyChain(scrollTop, flatRows, parentMap, scopeEndMap);

  if (items.length === 0) return null;

  return (
    // `aria-hidden`, because every row in here is a second copy of a row the treegrid already
    // exposes: a screen reader that read the overlay would hear the ancestor twice, once pinned and
    // once in place. The rows stay reachable the only way they ever were — the container's arrow
    // keys. `pointerEvents: 'none'` stays on the wrapper so the gaps between pinned rows still pass
    // clicks through to the list; each row turns it back on for itself.
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 5,
        pointerEvents: 'none'
      }}
    >
      {items.map(({ rowIdx, offset }, i) => {
        const row = flatRows[rowIdx]!;
        const isDoc = row.kind === 'document-header';
        const label = isDoc ? `Document ${row.documentIndex + 1}` : String(row.keyName);
        const previewValue = isDoc ? row.document : row.value;
        const typeName = isDoc ? 'Object' : getTypeName(row.value);
        const isSelected = isDoc && (selectedDocs?.has(row.documentIndex) ?? false);

        return (
          // A real <button>, not a div with a handler: it IS a control — it collapses the row it
          // names — and the element brings its own semantics rather than borrowing four ARIA
          // attributes. `tabIndex={-1}` because it sits inside an `aria-hidden` subtree, so it
          // must not be a tab stop; the keyboard equivalent is collapsing the row itself, which
          // the treegrid's own ArrowLeft already does.
          <button
            type="button"
            key={rowIdx}
            tabIndex={-1}
            title={`Collapse ${label}`}
            onClick={onHeaderClick ? () => onHeaderClick(rowIdx) : undefined}
            className={`tree-row tree-row--doc-header${isSelected ? ' tree-row--selected' : ''}`}
            style={{
              height: ROW_HEIGHT,
              width: '100%',
              textAlign: 'left',
              borderBottom: '1px solid var(--color-border)',
              boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
              pointerEvents: 'auto',
              // A selected header takes its tint from .tree-row--selected, so the
              // opaque default must step aside — the stuck header stays opaque via
              // the class's own solid background.
              backgroundColor: isSelected ? undefined : 'var(--color-background-secondary)',
              transform: `translateY(${offset}px)`,
              zIndex: items.length - i
            }}
          >
            {/* Spacer matching the rows' checkbox gutter, so the pinned header's key column lines
                up with the rows below it. No checkbox in here: selecting a document is the real
                row's job, and a second one on a duplicate row would be one more thing to keep in
                sync. */}
            {selectionMode && <div style={{ width: SELECT_COL_WIDTH, flexShrink: 0 }} />}

            <div
              style={{
                width: keyColWidth,
                paddingLeft: isDoc ? 4 : row.level * indent + 4,
                borderRight: '1px solid var(--color-border)',
                display: 'flex',
                alignItems: 'center',
                overflow: 'hidden',
                flexShrink: 0
              }}
            >
              <div
                style={{
                  width: 20,
                  height: 20,
                  marginRight: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                <MdExpandMore
                  size={14}
                  style={{ color: `var(--color-${isDoc ? 'primary' : 'foreground-secondary'})` }}
                />
              </div>
              <div className="py-1 pr-2 overflow-hidden flex-1 min-w-0">
                <span
                  className="text-12"
                  style={{
                    color: `var(--color-${isDoc ? 'primary' : 'section-resultViewer-jsonKeyColor'})`
                  }}
                >
                  {label}
                </span>
              </div>
            </div>
            <div className="flex-1 py-1 px-2 overflow-hidden min-w-0">
              <span className="text-11 truncate block font-mono">
                {formatInlineJSON(previewValue, 80)}
              </span>
            </div>
            {!hideType && (
              <TypeColumnCell className="py-1">
                <TypeBadge type={typeName} compact />
              </TypeColumnCell>
            )}
          </button>
        );
      })}
    </div>
  );
};
