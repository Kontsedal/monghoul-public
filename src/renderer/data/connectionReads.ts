/**
 * The derivation many controllers make from `profilesQuery`: the connection the feature is scoped
 * to, and a label that falls back to the raw id, for modals and views opened against one connection
 * (`SchemaModal`, `GenerateDataModal`, the import and export modals, `ResultViewer`). A plain
 * factory on the caller's `ctx`. Only for a `connectionId` fixed at construction; features whose
 * connection can change subscribe themselves. olas dedupes every subscription onto one entry either
 * way.
 */
import {
  type Computed,
  type Ctx,
  computed,
  createQuery,
  type ReadSignal
} from '@kontsedal/olas-core';
import {
  type ProfileRecord,
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';

/** One profile record of `profilesQuery`. */
export type ConnectionRecord = ProfileRecord[][number];

export type ConnectionRead = {
  /** The whole tree, for the rare caller that needs its siblings too. */
  connections: ReadSignal<ProfileRecord[] | undefined>;
  /** This feature's connection, or `undefined` before the read lands / if it is gone. */
  connection: Computed<ConnectionRecord | undefined>;
  /**
   * The display label — the connection's name, falling back to the raw id. The fallback covers the
   * pre-load frame *and* a connection deleted from under an open modal, and the two cases are not
   * distinguished.
   */
  connectionName: Computed<string>;
};

export function connectionRead(ctx: Ctx, connectionId: string): ConnectionRead {
  const sub = createQuery(ctx, profilesQuery, { key: () => [] });
  const connection = computed(() => sub.data.value?.find((c) => c.id === connectionId));
  return {
    connections: sub.data,
    connection,
    connectionName: computed(() => connection.value?.name || connectionId)
  };
}

/**
 * The display label of a profile of any engine: its name from every engine's safe summaries, or
 * the raw id. `profilesQuery` holds MongoDB's profiles only, so a window opened on a SQL table
 * reads this one.
 */
export function anyProfileName(ctx: Ctx, connectionId: string): Computed<string> {
  const profile = anyProfileOf(ctx, connectionId);
  return computed(() => profile.value?.name || connectionId);
}

/** A profile of any engine, from every engine's safe summaries; undefined until they load. */
export function anyProfileOf(ctx: Ctx, connectionId: string): Computed<ProfileSummary | undefined> {
  const sub = createQuery(ctx, providerProfilesListQuery, { key: () => [] as [] });
  return computed(() => sub.data.value?.find((profile) => profile.id === connectionId));
}
