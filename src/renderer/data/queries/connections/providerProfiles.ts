import { defineQuery } from '@kontsedal/olas-core';
import { profileRecordOf } from '@renderer/data/queries/connections/profileRecords';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type {
  MongoProfileRecord,
  MongoProfileView
} from '@shared/providers/mongodb/mongoProfileInput';

/**
 * `providerProfiles.list`: every saved profile as a safe summary (id, provider, name, colour,
 * order, revision, availability), with no configuration or secret. Read by the sidebar's navigation
 * host, the connection modal and the delete modal. `profilesQuery`'s fetcher reads it first and
 * writes it here, so a profile change costs one list read.
 *
 * Never invalidate this entry; invalidate `profilesQuery`. An invalidation starts a catch-up read
 * Olas never cancels, and an older list could land over a newer one.
 */
export const providerProfilesListQuery = defineQuery({
  id: 'providerProfiles.list',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.providerProfiles.list.query(undefined, { signal }),
  staleTime: 5 * 60 * 1000
});

/**
 * `providerProfiles.providers`: the engines this build registers, for the connection modal's
 * Database type. The registry does not change while the app runs.
 */
export const providerChoicesQuery = defineQuery({
  id: 'providerProfiles.providers',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.providerProfiles.providers.query(undefined, { signal }),
  staleTime: Number.POSITIVE_INFINITY
});

/** One profile as the renderer reads it: the safe view's configuration, no secret field. */
export type ProfileRecord = MongoProfileRecord;

/**
 * Every profile the renderer can open, in the sidebar's order: the safe summaries, then the safe
 * view of each available one (`providerProfiles.get`), as `ProfileRecord`s. No secret reaches the
 * renderer. A profile of an unregistered provider, or one deleted between the reads, is left out.
 * Many readers share this entry; React reads it off the root (`connections`,
 * `isConnectionsLoading`, `refetchConnections`).
 *
 * `structuralShare: true` matters: an equal refetch must keep the array's identity, or every
 * reader's derivations re-run.
 *
 * Invalidated by the `providerProfiles:invalidate` push (every profile write), the
 * `providerCatalog:invalidate` push of a databases listing (it writes the server version), and the
 * connection modal's save and the SSH host-key trust and forget. A `get` failing with anything but
 * NOT_FOUND fails the whole read, so readers keep the last good list.
 */
export const profilesQuery = defineQuery({
  id: 'providerProfiles.records',
  key: () => [],
  fetcher: async ({ signal, deps }): Promise<ProfileRecord[]> => {
    const rows = await deps.trpc.providerProfiles.list.query(undefined, { signal });
    // The summaries' readers get the same list, read once. `replace`,
    // not `setData`: the list is the server's whole answer, not an optimistic guess left pending,
    // and it supersedes an older read of the summaries still in flight, which would otherwise
    // land over it and bring a deleted profile back.
    bindFor(deps.trpc, providerProfilesListQuery).replace(rows);
    const views = await Promise.all(
      rows
        .filter((row) => row.availability === 'available')
        .map((row) =>
          deps.trpc.providerProfiles.get
            .query({ connectionId: row.id }, { signal })
            .catch((error: unknown) => {
              // Deleted between the list and this read: the next push reads the list again.
              if ((error as { data?: { code?: string } } | null)?.data?.code === 'NOT_FOUND') {
                return null;
              }
              throw error;
            })
        )
    );
    // Only a MongoDB view maps to a MongoDB record; a provider registered later reads its own.
    return views.flatMap((view) =>
      view?.availability === 'available' && view.providerId === 'mongodb'
        ? [profileRecordOf(view as MongoProfileView)]
        : []
    );
  },
  staleTime: 5 * 60 * 1000,
  structuralShare: true
});

/**
 * The summaries hold a connection the sidebar lists, of any engine. This is the "any connection"
 * gate of the app's layout and the sidebar: it reads the summaries, not `profilesQuery`, because
 * `profilesQuery` holds MongoDB records only, and a user whose every connection is SQLite,
 * PostgreSQL, ClickHouse or Redis would get the get-started panel instead of the sidebar. A
 * profile of a provider this build does not register (`unsupported`) is not listed, as the
 * engine trees leave it out. `false` while the list loads.
 */
export function hasListedProfile(rows: readonly { availability: string }[] | undefined): boolean {
  return !!rows?.some((row) => row.availability !== 'unsupported');
}

/**
 * The loaded profile list lacks the profile `id`: it was deleted, or its provider is not in this
 * build. `false` while the list loads, so nothing reads as gone on open,
 * and `false` for no id.
 */
export function profileMissing(
  list: readonly { id: string }[] | undefined,
  id: string | undefined
): boolean {
  return !!id && list !== undefined && !list.some((profile) => profile.id === id);
}
