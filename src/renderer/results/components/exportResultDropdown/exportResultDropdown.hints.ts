/** What the export menu says about its two scopes: the loaded result, and everything matching. */
import { computed, type ReadSignal } from '@kontsedal/olas-core';
import type { ExportScope, SqlExportSource } from './exportResultDropdown.types';

interface ScopeHintInputs {
  sqlSource: ReadSignal<SqlExportSource | undefined>;
  resultIsIterable: ReadSignal<boolean>;
  scope: ReadSignal<ExportScope>;
  documentCount: ReadSignal<number>;
  hasMore: ReadSignal<boolean>;
}

export function createScopeHints(inputs: ScopeHintInputs) {
  const { sqlSource, resultIsIterable, scope, documentCount, hasMore } = inputs;

  /**
   * One sentence for every loaded state: `hasMore` says only whether the app's cap cut the cursor,
   * not whether the query asked for everything.
   */
  const allTooltip = computed(() => {
    const sql = sqlSource.value;
    // A Redis reply has no cursor and no next page.
    if (sql?.engine === 'redis') {
      return 'Redis sends the reply whole and has no next page, so the file holds the reply shown here.';
    }
    if (sql) {
      return sql.exportAll
        ? 'Runs your query again with no row cap and without its own LIMIT and OFFSET, and writes every row. It only reads.'
        : 'Run the query again to export all its rows: this result cannot run again.';
    }
    if (!resultIsIterable.value) {
      return 'Available after a find or aggregate query that returns documents';
    }
    return 'Re-runs your query ignoring .limit(), .skip() and the loaded-result cap, and streams every matching document to disk';
  });

  /** What the chosen scope will write. */
  const scopeHint = computed(() => {
    if (scope.value === 'all') return allTooltip.value;
    const count = documentCount.value.toLocaleString();
    const redis = sqlSource.value?.engine === 'redis' ? sqlSource.value : undefined;
    if (redis) {
      const unit = redis.unit ?? { one: 'item', many: 'items' };
      const noun = documentCount.value === 1 ? unit.one : unit.many;
      const note = redis.formats?.includes('csv')
        ? ' In CSV and TSV, a (nil) is an empty field.'
        : '';
      // A cut reply holds fewer than the header's count, which is the server's.
      return redis.partial
        ? `Writes the ${(redis.kept ?? 0).toLocaleString()} of ${count} ${unit.many} the reply holds; the server cut the rest.${note}`
        : `Writes the ${count} ${noun} in the result panel.${note}`;
    }
    if (sqlSource.value) {
      const rows = documentCount.value === 1 ? 'row' : 'rows';
      // CSV has no NULL: the menu says so.
      const note = ' In CSV and TSV, NULL and empty text are both empty fields.';
      // A result with a window bar writes its window, the first one too.
      if (sqlSource.value.window) {
        const all = sqlSource.value.exportAll ? ' Choose All rows to export every row.' : '';
        return `Writes the ${count} ${rows} of this window.${all}${note}`;
      }
      // All rows writes the rest, when the result can run again.
      const more = sqlSource.value?.exportAll
        ? 'Choose All rows to export every row.'
        : 'The result stopped at its row cap and cannot run again.';
      return hasMore.value
        ? `Writes the ${count} ${rows} loaded here. ${more}${note}`
        : `Writes the ${count} ${rows} in the result panel.${note}`;
    }
    const noun = documentCount.value === 1 ? 'document' : 'documents';
    return hasMore.value
      ? `Writes the ${count} ${noun} loaded here. More match your query — switch to All matching for those.`
      : `Writes the ${count} ${noun} in the result panel.`;
  });

  return { allTooltip, scopeHint };
}
