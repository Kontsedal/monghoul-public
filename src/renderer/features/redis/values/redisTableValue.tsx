/**
 * A table value in the key inspector: a hash, a
 * list, a set or a sorted set in the result grid itself (`TabularGrid`), with its pagination over
 * the loaded rows and the Redis cell look. A note says why a page is short or a column is missing:
 * a page cut at 8 MiB, values cut at 1 MiB, or a hash's field TTLs that the server has not or the
 * user may not read. The pager of the key's own value counts against the key's size and ends with
 * Load more, which reads the next page. On a key the tab may write, the rows' menus hold
 * their edits, and the pager says so. The key's own table edits a value in its cell
 * through the SQL grid's anchored editor (`table.edit`). The pager's page-size picker shows
 * when the table is wide enough; the size pages the loaded rows, and Load more reads more.
 */
import { useValue } from '@kontsedal/olas-react';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import type { RedisTable } from '@renderer/features/redis/redisTable';
import { TabularGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { ProviderPagination } from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import { ResultStrip } from '@renderer/features/sqlQuery/resultArea/resultStrip';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { tableFooterOf } from './redisValueFooter';

/** Why a hash has no `ttl` column, in words; nothing when it has one or the page is empty. */
const FIELD_TTL_NOTES: Record<string, string> = {
  unavailable: 'This server cannot read field TTLs (Redis 7.4 and later can).',
  denied: 'No permission to read the field TTLs.',
  skipped: 'The field names are too long to read their TTLs here.'
};

/** The same reasons when other pages read their TTLs. */
const SOME_FIELD_TTL_NOTES: Record<string, string> = {
  denied: 'No permission to read the TTLs of some fields; their rows show Not read.',
  skipped: 'Some field names are too long to read their TTLs here; their rows show Not read.'
};

/** The notes of a page, in words. */
export function tableNotes(state: RedisInspectorState): string[] {
  const notes: string[] = [];
  if (state.page?.cut === 'bytes') {
    notes.push('This page stops at 8 MiB. Load more goes on after the last row shown.');
  }
  const table = state.value?.shape === 'table' ? state.value.table : null;
  if (state.page?.cut === 'items') {
    notes.push(`Showing the first ${state.page.kept.toLocaleString('en-US')} rows.`);
  }
  if (state.page?.cut === 'values' || table?.completeness.valuesComplete === false) {
    notes.push('Some values are cut at 1 MiB: they show a cut badge.');
  }
  notes.push(...fieldTtlNotes(state));
  return notes;
}

/**
 * The field TTL notes of a hash: one for each reason a page read no TTLs, over every page loaded,
 * not only the last. When some pages read them, the note says which rows show
 * Not read.
 */
function fieldTtlNotes(state: RedisInspectorState): string[] {
  const value = state.value?.shape === 'table' ? state.value : null;
  const reads = value?.fieldTtlReads;
  if (!reads) {
    const words = value?.extra?.fieldTtls ? FIELD_TTL_NOTES[value.extra.fieldTtls] : undefined;
    return words ? [words] : [];
  }
  const reasons = new Set(reads.flatMap((read) => ('unread' in read ? [read.unread] : [])));
  const some = reads.some((read) => 'readAt' in read);
  const notes = [...reasons].flatMap((reason) => {
    const words = (some ? SOME_FIELD_TTL_NOTES[reason] : undefined) ?? FIELD_TTL_NOTES[reason];
    return words ? [words] : [];
  });
  return notes;
}

/** The footer's hint on a key whose rows have edits in their menu only. */
export const ROW_MENU_HINT = 'Right-click a row to edit it.';
/** The footer's hint on a key whose values edit in their cells: a hash and a list. */
export const CELL_EDIT_HINT = 'Double-click a value to edit it; right-click a row for more.';
/** The footer's hint on a sorted set, whose score edits in its cell. */
export const SCORE_EDIT_HINT = 'Double-click a score to edit it; right-click a row for more.';

/** The footer's hint on a stream or a set, whose only row action deletes. */
const ROW_DELETE_HINT = 'Right-click a row to delete it.';

const HINTS = {
  cell: CELL_EDIT_HINT,
  score: SCORE_EDIT_HINT,
  row: ROW_MENU_HINT,
  delete: ROW_DELETE_HINT
} as const;

export function RedisTableValue({
  table,
  state,
  more,
  hint = null
}: {
  table: RedisTable;
  state: RedisInspectorState;
  /**
   * The key's own value: the pager counts against the key's size, says the table has more
   * and ends with Load more. The groups and the consumers take none.
   */
  more?: { canLoadMore: boolean; onLoadMore(): void };
  /**
   * The key may be written: the footer says how its rows edit, a value or a score in its cell
   * (`cell`, `score`) or in their menu only (`row`).
   */
  hint?: keyof typeof HINTS | null;
}) {
  const payload = useValue(table.payload);
  const resultKey = useValue(table.resultKey);
  const look = useValue(table.look);
  // The table's own width: the compact grid and no page-size picker in a narrow panel, as the
  // other grids do.
  const { isSmall, containerRef } = useContainerWidth();
  if (!payload || !resultKey) return null;
  const notes = tableNotes(state);
  const pager = more ? tableFooterOf({ state, ...more }) : { hasMore: false };
  const own = 'trailing' in pager ? pager.trailing : null;
  const words = hint === null ? null : HINTS[hint];
  // Nothing on screen says a cell or a row edits, so a muted line says it after the count. It
  // truncates first, so the page-size picker after it stays whole.
  const footer = words
    ? {
        ...pager,
        trailing: (
          <>
            {own}
            <span className="truncate min-w-0" title={words}>
              {words}
            </span>
          </>
        )
      }
    : pager;
  return (
    <div
      ref={containerRef}
      className="flex flex-col min-h-72 flex-1 rounded border overflow-hidden"
      style={{ borderColor: 'var(--color-border)' }}
      data-testid="redis-table-value"
    >
      {notes.length > 0 ? (
        <ResultStrip tone="warning" data-testid="redis-table-notes">
          {notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </ResultStrip>
      ) : null}
      <div className="flex-1 min-h-0">
        <TabularGrid
          grid={table.grid}
          menus={table.menus}
          {...(table.edit ? { edit: table.edit } : {})}
          payload={payload}
          operationId={resultKey}
          look={look}
          fitColumns="all"
          isSmall={isSmall}
          emptyBlock={
            <div className="p-3 text-xs text-foreground-tertiary">This page has no rows.</div>
          }
        />
      </div>
      <ProviderPagination grid={table.grid} isSmall={isSmall} {...footer} />
    </div>
  );
}
