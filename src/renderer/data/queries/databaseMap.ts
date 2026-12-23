/**
 * The `databaseMap` router's two reads: the map, and the hints autocomplete ranks by. One
 * invalidator, the `databaseMap:updated` push (during a scan at most every 250ms per database, and
 * after every verdict or added relationship); the tab's writes wait for it, so MCP and tab writes
 * refresh the same way. `staleTime: 0`, so a remount after a scan never sees the old map; `retry:
 * 0`, because the usual failure is a gone connection that must show at once.
 */
import { defineQuery } from '@kontsedal/olas-core';

export const databaseMapQuery = defineQuery({
  id: 'databaseMap.get',
  key: (connectionId: string, dbName: string) => [connectionId, dbName],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string) =>
    deps.trpc.databaseMap.get.query({ connectionId, dbName }, { signal }),
  staleTime: 0,
  retry: 0,
  structuralShare: true
});

/**
 * The relationships a query tab's editor ranks `$lookup` suggestions by. The same push
 * invalidates it. Fetched when a tab has its database, never on a keystroke, and shared by every
 * tab on that database.
 */
export const databaseMapHintsQuery = defineQuery({
  id: 'databaseMap.getHints',
  key: (connectionId: string, dbName: string) => [connectionId, dbName],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string) =>
    deps.trpc.databaseMap.getHints.query({ connectionId, dbName }, { signal }),
  staleTime: 5 * 60 * 1000,
  retry: 0,
  structuralShare: true
});

/**
 * The newly-seen findings against an earlier scan the user picked. The map's own read
 * compares with the scan before the newest; this one is for any other. Every entry refreshes on
 * the same push, because a new scan changes what "the newest" is.
 */
export const databaseMapCompareQuery = defineQuery({
  id: 'databaseMap.compare',
  key: (connectionId: string, dbName: string, baseline: string) => [connectionId, dbName, baseline],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string, baseline: string) =>
    deps.trpc.databaseMap.compare.query({ connectionId, dbName, baseline }, { signal }),
  staleTime: 0,
  retry: 0,
  structuralShare: true
});

/**
 * The lines of a saved SQL map, for the editor's JOIN completion: `savedOnly`,
 * so a database never mapped answers no line and no catalog read starts.
 */
export const sqlMapLinksQuery = defineQuery({
  id: 'databaseMap.getHints.savedOnly',
  key: (connectionId: string, dbName: string) => [connectionId, dbName],
  fetcher: ({ signal, deps }, connectionId: string, dbName: string) =>
    deps.trpc.databaseMap.getHints.query({ connectionId, dbName, savedOnly: true }, { signal }),
  staleTime: 5 * 60 * 1000,
  retry: 0,
  structuralShare: true
});

/** The App Menu's Offer to scan databases switch, stored by the map. */
export const scanOffersOffQuery = defineQuery({
  id: 'databaseMap.offersOff',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.databaseMap.offersOff.query(undefined, { signal })
});
