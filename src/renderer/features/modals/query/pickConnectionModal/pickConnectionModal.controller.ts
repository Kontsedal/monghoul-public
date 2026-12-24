/**
 * The connection picker of a saved query whose connection was deleted, for Open and Assign
 * Connection. `open` opens a tab on the picked connection and database and never runs it (the user
 * has not seen it there); "Keep this connection" (on by default) also assigns the pick. `assign`
 * assigns and opens nothing. Cancel writes nothing. The list holds the connections of the query's
 * provider (`providerProfilesListQuery`).
 */

import { computed, createField, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { refreshSidebarSection } from '@renderer/data/queries/sidebarTree';
import { type FavoriteQueryRecord, openFavoriteOn } from '@renderer/data/writes/favorites';
import { MAIN_WINDOW_LABEL } from '@renderer/features/commandPalette/commandPalette.navigate';
import { RD_DATABASE } from '@shared/providers/redis/redisLimits';
import { isRedisDatabaseIndex } from '@shared/providers/redis/redisTab';

const NO_CONNECTIONS: readonly PickableConnection[] = [];

export interface PickableConnection {
  id: string;
  name: string;
  color?: string;
}

export interface PickConnectionModalProps {
  purpose: 'open' | 'assign';
  favoriteId: string;
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
}

/** The database types whose saved queries this build opens. */
const OPENS = new Set(['mongodb', 'postgresql', 'clickhouse', 'sqlite', 'redis']);

/**
 * A typed Redis database as its number: the sidebar names a database `db3`, so `db3` reads as
 * `3`.
 */
export function redisIndexOf(typed: string): string {
  return typed.trim().replace(/^db/i, '');
}

export const pickConnectionModalController = defineController(
  (ctx, props: PickConnectionModalProps) => {
    const { purpose } = props;
    // The sidebar and Ctrl+K both read this list, so it is in the cache when the picker opens.
    const favoritesSub = createQuery(ctx, favoriteQueriesQuery, { key: () => [] as [] });
    const favorite = computed<FavoriteQueryRecord | undefined>(() =>
      (favoritesSub.data.value as readonly FavoriteQueryRecord[] | undefined)?.find(
        (entry) => entry.id === props.favoriteId
      )
    );
    // The summaries of every engine, so a PostgreSQL saved query lists its own connections.
    const profilesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] as [] });
    const connections = computed<readonly PickableConnection[]>(() => {
      const current = favorite.value;
      // A saved query moves only to a connection of its own database type, and one of a
      // type this build cannot read moves nowhere.
      const providerId = current?.providerId ?? 'mongodb';
      if (!current || current.unavailable || !OPENS.has(providerId)) return NO_CONNECTIONS;
      return (profilesSub.data.value ?? [])
        .filter((profile) => profile.providerId === providerId)
        .map((profile) => ({
          id: profile.id,
          name: profile.name,
          ...(profile.color ? { color: profile.color } : {})
        }));
    });

    const connectionId = createField<string>(ctx, '');
    // The saved database until the user types one, so a list that arrives late still fills it.
    const typedDbName = signal<string | null>(null);
    const dbName = computed(() => typedDbName.value ?? favorite.value?.dbName ?? '');
    const keepConnection = createField<boolean>(ctx, true);
    const submitting = signal(false);

    /** The connection the saved query runs on now, for an Assign of one that has one. */
    const currentConnection = computed(() =>
      connections.value.find((connection) => connection.id === favorite.value?.connectionId)
    );
    /**
     * The user's pick; before one, the connection the query runs on now, or the one connection
     * there is.
     */
    const pickedConnection = computed(() => {
      const list = connections.value;
      const id =
        connectionId.value ||
        currentConnection.value?.id ||
        (list.length === 1 ? (list[0]?.id ?? '') : '');
      return list.find((connection) => connection.id === id);
    });
    /** Where the saved query runs now, and what the picker asks. */
    const intro = computed(() => {
      const current = favorite.value;
      if (!current) return 'The saved query is gone.';
      const now = currentConnection.value;
      const where = now
        ? `"${current.name}" runs on ${now.name}.`
        : current.formerConnectionName
          ? `"${current.name}" has no connection. It was saved on ${current.formerConnectionName}.`
          : `"${current.name}" has no connection.`;
      // A Redis favorite is a saved command in every word.
      const what = current.providerId === 'redis' ? 'command' : 'query';
      const ask =
        purpose === 'open'
          ? `Choose a connection to open it on. The ${what} does not run until you run it.`
          : 'Choose the connection it runs on.';
      return `${where} ${ask}`;
    });
    /** Why there is nothing to choose, or `null`. */
    const emptyText = computed(() => {
      const current = favorite.value;
      if (!current || connections.value.length > 0) return null;
      return OPENS.has(current.providerId ?? 'mongodb') && !current.unavailable
        ? 'There is no connection to choose. Add a connection first.'
        : 'This version of Monghoul cannot open a saved query of this database type.';
    });
    // A SQL saved query names its database in its request, which needs one; a Redis
    // one names a database index.
    const canSubmit = computed(() => {
      const current = favorite.value;
      if (!current || !pickedConnection.value || submitting.value) return false;
      const providerId = current.providerId ?? 'mongodb';
      if (providerId === 'redis') {
        const index = redisIndexOf(dbName.value);
        return isRedisDatabaseIndex(index) && Number(index) <= RD_DATABASE.max;
      }
      return providerId === 'mongodb' || dbName.value.trim() !== '';
    });

    const assign = trpcMutation(ctx, ctx.deps.trpc.favoriteQueries.assignConnection, {
      name: 'favoriteQueries.assignConnection',
      errorFallback: 'Unknown error',
      errorPrefix: 'Failed to assign the connection'
    });

    async function submit(): Promise<void> {
      const connection = pickedConnection.peek();
      const current = favorite.peek();
      if (!connection || !current || submitting.peek()) return;
      const database =
        current.providerId === 'redis' ? redisIndexOf(dbName.peek()) : dbName.peek().trim();
      submitting.set(true);
      try {
        const moved = purpose === 'assign' || keepConnection.peek();
        if (moved) {
          await assign.run({ id: current.id, connectionId: connection.id, dbName: database });
          await bindFor(ctx.deps.trpc, favoriteQueriesQuery).invalidate();
          await refreshSidebarSection(ctx.deps.trpc, 'favorites');
        }
        if (purpose === 'open') {
          // A moved favorite opens linked: the record read before the move named its old
          // connection, and a Redis console links only on the favorite's own.
          const opened = moved ? { ...current, connectionId: connection.id } : current;
          await openFavoriteOn(ctx.deps.trpc, opened, connection.id, database);
          // From a detached window the tab opens in the main one, so it comes forward.
          if (ctx.deps.detachedTabId) {
            await ctx.deps.platform.focusWindow(MAIN_WINDOW_LABEL).catch(() => {});
          }
        } else {
          ctx.deps.toast.success(`"${current.name}" now runs on ${connection.name}`);
        }
        ctx.deps.modals.close(props.modalId);
      } catch {
        // The write and the tab open toast their own failure; the picker stays open.
      } finally {
        submitting.set(false);
      }
    }

    return {
      purpose,
      favorite,
      connections,
      connectionId,
      pickedConnection,
      intro,
      emptyText,
      dbName,
      setDbName: (value: string) => typedDbName.set(value),
      keepConnection,
      canSubmit,
      submitting,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
