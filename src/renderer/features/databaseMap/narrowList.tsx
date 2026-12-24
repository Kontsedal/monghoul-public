/**
 * Below `MAP_FLOOR` the Map view shows what it IS, the references, as a list: a squeezed map
 * would put its boxes on top of the inspector. A pick opens the same inspector in place of the
 * list, with a way back. The measuring ref stays on the tab's root, so widening the panel brings
 * the map back.
 */

import { MAP_FLOOR } from '@renderer/features/databaseMap/databaseMap.widths';
import { shownTier, TIER_LABEL } from '@renderer/features/databaseMap/mapModel';
import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import { formatCount } from '@renderer/utils/formatters';
import { targetLabel } from '@shared/databaseMap/databaseMapText';
import { MdArrowBack } from 'react-icons/md';
import type { DatabaseMapBridge } from './databaseMap.bridge';
import { Inspector } from './inspector/inspector';

export function NarrowList({ c }: { c: DatabaseMapBridge }) {
  if (c.selection) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="px-2 pt-2">
          <Button variant="ghost" size="xs" onClick={() => c.select(null)}>
            <MdArrowBack size={13} />
            <span>All references</span>
          </Button>
        </div>
        <Inspector c={c} />
      </div>
    );
  }
  const sources = [...new Set(c.shown.map((r) => r.source.collection))].sort();
  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3"
      data-testid="map-narrow"
    >
      <div className="text-xs leading-relaxed text-foreground-tertiary">
        The map needs {MAP_FLOOR}px, so a narrower panel shows it as a list. Every reference is
        here; pick one to see its evidence.
      </div>
      {sources.length === 0 && (
        <div className="text-xs text-foreground-tertiary">No references to show yet.</div>
      )}
      {sources.map((source) => {
        const collection = c.map?.collections.find((col) => col.name === source);
        return (
          <div key={source} className="flex flex-col">
            <div className="flex items-baseline gap-2 pb-0.5">
              <span className="font-mono text-11 font-semibold truncate" title={source}>
                {source}
              </span>
              {collection?.documents !== undefined && (
                <span className="text-10 tabular-nums text-foreground-tertiary">
                  {formatCount(collection.documents)}
                </span>
              )}
            </div>
            {c.shown
              .filter((r) => r.source.collection === source)
              .map((r) => {
                const tier = shownTier(r);
                const text = `${r.source.path} → ${targetLabel(r.target)}`;
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={cn(
                      'w-full h-6 flex items-center gap-2 px-1.5 rounded-md text-left hover:bg-hover'
                    )}
                    onClick={() => c.select({ kind: 'relationship', id: r.id })}
                    title={text}
                  >
                    <span className="font-mono text-10 truncate min-w-0">{text}</span>
                    <span className="ml-auto text-10 text-foreground-tertiary shrink-0">
                      {TIER_LABEL[tier]}
                    </span>
                  </button>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}
