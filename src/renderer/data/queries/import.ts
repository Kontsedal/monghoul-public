/** Queries for the `import` router. `ImportDatabaseModal` is the one reader. */
import { defineQuery } from '@kontsedal/olas-core';
import type { ImportFormat } from '@shared/dataTransfer';

/**
 * How many files in a directory match the chosen import format. Drives both the
 * "found N files" hint and whether importing is possible at all.
 *
 * Keyed by the directory's grant, which the scan redeems. The `enabled` gate
 * belongs to the subscriber, not the query, so it lives at the `createQuery(ctx, ...)` call site.
 */
export const scanDirectoryQuery = defineQuery({
  id: 'import.scanDirectory',
  key: (grant: string, format: ImportFormat) => [grant, format],
  fetcher: ({ signal, deps }, grant: string, format: ImportFormat) =>
    deps.trpc.import.scanDirectory.query({ grant, format }, { signal })
});
