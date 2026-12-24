/**
 * The Map view: the collection rail, the canvas and the inspector, side by side.
 *
 * The whole map is drawn, whatever its size, and a click only selects. A collection's
 * neighbourhood replaces the map only when the inspector's Show only its neighbours asks for it,
 * and the strip above the canvas then says so and leads back. A click never redraws the canvas
 * around the box clicked.
 *
 * The canvas is `lazy()`: React Flow is fetched when a map is first on screen, not at boot.
 */

import { TabToolbar } from '@renderer/components/tabToolbar';
import { type BoxTone, mapHighlight } from '@renderer/features/databaseMap/canvas/mapHighlight';
import { isCatalogMap, mapEngine } from '@renderer/features/databaseMap/databaseMap.sql';
import { INSPECTOR_WIDTH, RAIL_WIDTH } from '@renderer/features/databaseMap/databaseMap.widths';
import type { RailEntry } from '@renderer/features/databaseMap/mapModel';
import { Button } from '@renderer/primitives/form/button';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import { cn } from '@renderer/utils/cn';
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import type { DatabaseMapBridge } from '../databaseMap.bridge';
import { Inspector } from '../inspector/inspector';
import { CollectionStateIcon, collectionState, ScanBoard } from '../scan/scanProgress';

const MapCanvas = lazy(() => import('./mapCanvas'));

const HOPS: SegmentedOption<1 | 2>[] = [
  { key: 1, label: '1 hop' },
  { key: 2, label: '2 hops' }
];

function RailRow({
  entry,
  c,
  showCount,
  tone
}: {
  entry: RailEntry;
  c: DatabaseMapBridge;
  showCount: boolean;
  /** The box's tone on the map, so the rail and the map mark the same collections. */
  tone: BoxTone;
}) {
  const selected = tone === 'selected';
  // While a scan runs, each row says where its collection stands; a gap shows at any time.
  const state = collectionState(entry, c.scan);
  const showState = c.scanning || state === 'unknown';
  return (
    <button
      type="button"
      data-rail-row={entry.name}
      className={cn(
        'w-full h-6 shrink-0 flex items-center gap-2 px-2.5 text-11 text-left hover:bg-hover',
        // The selected collection, with the primary edge the selected box wears on the map; a
        // selected reference marks its two ends the quieter way.
        selected &&
          'bg-selection text-foreground font-medium shadow-[inset_2px_0_0_var(--color-primary)]',
        tone === 'related' && 'text-foreground shadow-[inset_2px_0_0_var(--color-border-control)]',
        c.scanning && state === 'pending' && 'text-foreground-tertiary'
      )}
      // A pick here is a search: it selects the collection and brings it into view.
      onClick={() => c.locateCollection(entry.name)}
      aria-pressed={selected}
      title={entry.name}
    >
      <span className="truncate min-w-0">{entry.name}</span>
      <span className="ml-auto flex items-center gap-1.5 shrink-0">
        {showState && <CollectionStateIcon state={state} />}
        {showCount && (
          <span className="font-mono text-10 tabular-nums text-foreground-tertiary">
            {entry.references}
          </span>
        )}
      </span>
    </button>
  );
}

function Rail({ c }: { c: DatabaseMapBridge }) {
  const total = c.map?.collections.length ?? 0;
  // The map's own rule for what a selection lights, without the pointer: the rail marks the
  // selected collection, or a selected reference's two ends, as the map does.
  const highlight = useMemo(
    () => mapHighlight(c.shown, c.selection, c.selectedRelationship, null),
    [c.shown, c.selection, c.selectedRelationship]
  );
  // A selection made on the map scrolls the rail to it: on a database of 90 collections the row
  // is usually off screen, and the rail would look as if it had not followed.
  const list = useRef<HTMLDivElement>(null);
  const scrollTo =
    c.selection?.kind === 'collection'
      ? c.selection.name
      : (c.selectedRelationship?.source.collection ?? null);
  useEffect(() => {
    if (!scrollTo) return;
    list.current
      ?.querySelector<HTMLElement>(`[data-rail-row="${CSS.escape(scrollTo)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [scrollTo]);
  const railTone = (name: string): BoxTone => {
    const tone = highlight.box(name);
    return tone === 'dim' || tone === 'normal' ? 'normal' : tone;
  };
  return (
    <aside
      aria-label="Collections"
      className="shrink-0 flex flex-col min-h-0 border-r border-border bg-background-secondary"
      style={{ width: RAIL_WIDTH }}
    >
      <div className="p-2">
        <SearchInput
          searchSize="xs"
          aria-label="Filter collections"
          placeholder={`Filter ${total} ${
            !isCatalogMap(c.map)
              ? 'collections'
              : mapEngine(c.map) === 'postgresql'
                ? 'relations'
                : 'tables'
          }`}
          value={c.railFilter}
          onChange={(e) => c.setRailFilter(e.target.value)}
          onClear={() => c.setRailFilter('')}
        />
      </div>
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto pb-2">
        <div className="px-2.5 pt-1 pb-1 flex justify-between text-10 font-mono uppercase text-foreground-tertiary">
          <span className="flex gap-1.5">
            <span className="font-semibold">Connected</span>
            <span>{c.rail.connected.length}</span>
          </span>
          <span>refs</span>
        </div>
        {c.rail.connected.map((entry) => (
          <RailRow key={entry.name} entry={entry} c={c} showCount tone={railTone(entry.name)} />
        ))}
        {c.rail.notConnected.length > 0 && (
          <>
            <div className="px-2.5 pt-3 pb-1 flex gap-1.5 text-10 font-mono uppercase text-foreground-tertiary">
              <span className="font-semibold">Not connected</span>
              <span>{c.rail.notConnected.length}</span>
            </div>
            {c.rail.notConnected.map((entry) => (
              <RailRow
                key={entry.name}
                entry={entry}
                c={c}
                showCount={false}
                tone={railTone(entry.name)}
              />
            ))}
          </>
        )}
      </div>
    </aside>
  );
}

/** Says the map is narrowed, to what, and leads back to the whole of it. */
function FocusStrip({ c, focus }: { c: DatabaseMapBridge; focus: string }) {
  const neighbours = Math.max(0, c.boxes.length - 1);
  return (
    <TabToolbar
      nested
      right={
        <Button variant="secondary" size="xs" onClick={() => c.setFocus(null)}>
          Show the whole map
        </Button>
      }
    >
      <span className="text-11 min-w-0 truncate" title={focus}>
        <span className="font-mono font-semibold">{focus}</span>
        <span className="text-foreground-tertiary">
          {' '}
          and its {neighbours} {neighbours === 1 ? 'neighbour' : 'neighbours'}
        </span>
      </span>
      <SegmentedGroup options={HOPS} value={c.hops} onChange={c.setHops} ariaLabel="Distance" />
    </TabToolbar>
  );
}

export function MapWorkspace({ c }: { c: DatabaseMapBridge }) {
  return (
    <div className="flex-1 min-h-0 flex">
      <Rail c={c} />
      <main aria-label="Map" className="flex-1 min-w-0 min-h-0 flex flex-col">
        {c.focus && <FocusStrip c={c} focus={c.focus} />}
        {c.scanning && c.scan && c.boxes.length === 0 ? (
          <ScanBoard c={c} scan={c.scan} />
        ) : (
          <Suspense
            fallback={
              <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-foreground-tertiary">
                Laying out the map…
              </div>
            }
          >
            <MapCanvas c={c} />
          </Suspense>
        )}
      </main>
      <aside
        aria-label="Inspector"
        className="shrink-0 min-h-0 overflow-y-auto border-l border-border bg-background-secondary"
        style={{ width: INSPECTOR_WIDTH }}
      >
        <Inspector c={c} />
      </aside>
    </div>
  );
}
