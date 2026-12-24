/**
 * The connection delete confirmation. It names what goes with the connection: its pins, its schema
 * curation and Database Map data,
 * its running work, and the monitor, user-management and map tabs that close. It names what
 * stays: its query tabs, open with the connection unavailable, and the history. When the
 * connection has query favorites, it asks what happens to them: keep them with no connection, or
 * move them to another connection of the same provider.
 *
 * The delete sends one `providerProfiles:invalidate`, which re-reads every list this changes, so
 * the dialog re-reads nothing by hand.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { sqlPinsQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { operationsQuery } from '@renderer/data/queries/operations';
import type { FavoritesChoice } from '@shared/providers/mongodb/mongoProfileInput';

export interface DeleteConnectionModalProps {
  connectionId: string;
  connectionName: string;
  /** From the modal system's context; a controller cannot read it itself. */
  modalId: string;
}

/** The tab types a delete closes; the server's rule is the same list. */
const CLOSING_TABS: ReadonlySet<string> = new Set([
  'cluster-monitor',
  'user-management',
  'database-map'
]);

/** One open tab of the connection, as the dialog lists it. */
export interface ConnectionTab {
  id: string;
  type: string;
  title: string;
}

/** The value of the favorites choice that keeps them with no connection. */
export const KEEP_FAVORITES = 'keep';

/** `1 pinned collection`, `2 pinned collections`. */
export function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The tab titles a list line names: five at most, then how many more. */
export function titlesText(tabs: readonly ConnectionTab[]): string {
  const names = tabs.slice(0, 5).map((t) => t.title);
  const more = tabs.length - names.length;
  return more > 0 ? `${names.join(', ')} and ${more} more` : names.join(', ');
}

/** The favorites choice the delete route takes, from the selector's value. */
export function favoritesChoiceOf(value: string): FavoritesChoice {
  return value === KEEP_FAVORITES ? 'keep' : { moveTo: value };
}

export const deleteConnectionModalController = defineController(
  (ctx, props: DeleteConnectionModalProps) => {
    const { connectionId } = props;

    const pinsSub = createQuery(ctx, pinnedCollectionsQuery, { key: () => [] });
    /** The PostgreSQL pins: the delete removes them too. */
    const resourcePinsSub = createQuery(ctx, sqlPinsQuery, { key: () => [] });
    const favoritesSub = createQuery(ctx, favoriteQueriesQuery, { key: () => [] });
    const operationsSub = createQuery(ctx, operationsQuery, { key: () => [] });
    const summariesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

    /** The connection's open tabs, in a panel or detached; `null` until they are read. */
    const tabs = signal<readonly ConnectionTab[] | null>(null);
    /** The tab read failed: the dialog says so and the delete can still go on. */
    const tabsFailed = signal(false);
    void ctx.deps.trpc.tab.search.query({ connectionId, status: 'active', limit: 500 }).then(
      (rows) => tabs.set(rows.map(({ id, type, title }) => ({ id, type, title }))),
      () => {
        tabs.set([]);
        tabsFailed.set(true);
      }
    );

    const pins = computed(
      () =>
        (pinsSub.data.value ?? []).filter((pin) => pin.connectionId === connectionId).length +
        (resourcePinsSub.data.value ?? []).filter((pin) => pin.connectionId === connectionId).length
    );
    const favorites = computed(
      () =>
        (favoritesSub.data.value ?? []).filter((fav) => fav.connectionId === connectionId).length
    );
    const runningWork = computed(
      () =>
        (operationsSub.data.value ?? []).filter(
          (op) =>
            op.status === 'running' &&
            (op.connectionId === connectionId || op.targetConnectionId === connectionId)
        ).length
    );
    const closingTabs = computed(() => (tabs.value ?? []).filter((t) => CLOSING_TABS.has(t.type)));
    const keptTabs = computed(() => (tabs.value ?? []).filter((t) => t.type === 'query'));

    /**
     * Where the favorites can go: every other available connection of the same provider.
     * Keep comes first and is the default.
     */
    const favoritesOptions = computed(() => {
      const rows = summariesSub.data.value ?? [];
      const self = rows.find((row) => row.id === connectionId);
      const targets = rows.filter(
        (row) =>
          row.id !== connectionId &&
          // A profile that needs its password typed takes favorites as well.
          row.availability !== 'unsupported' &&
          row.providerId === self?.providerId
      );
      return [
        { value: KEEP_FAVORITES, label: 'Keep them with no connection' },
        ...targets.map((row) => ({ value: row.id, label: `Move them to ${row.name}` }))
      ];
    });
    /** What the user picked; `chosenFavorites` is what the delete sends. */
    const favoritesChoice = signal(KEEP_FAVORITES);
    /**
     * The pick while it is still offered, else Keep: a move target deleted while the dialog is
     * open leaves the list, and the selector and the delete then both say Keep.
     */
    const chosenFavorites = computed(() => {
      const choice = favoritesChoice.value;
      return favoritesOptions.value.some((option) => option.value === choice)
        ? choice
        : KEEP_FAVORITES;
    });

    /** The connection left the list while the dialog was open: another window deleted it. */
    const connectionGone = computed(() => {
      const rows = summariesSub.data.value;
      return rows !== undefined && !rows.some((row) => row.id === connectionId);
    });

    const settled = (sub: { data: { value: unknown }; error: { value: unknown } }) =>
      sub.data.value !== undefined || sub.error.value !== undefined;
    /** A count could not be read: the dialog says so and the delete can still go on. */
    const countsFailed = computed(() =>
      [pinsSub, resourcePinsSub, favoritesSub, operationsSub].some(
        (sub) => sub.data.value === undefined && sub.error.value !== undefined
      )
    );

    /** The counts and the tab list are read: the dialog shows them before Delete is on. */
    const ready = computed(
      () =>
        tabs.value !== null &&
        settled(pinsSub) &&
        settled(resourcePinsSub) &&
        settled(favoritesSub) &&
        settled(operationsSub) &&
        !connectionGone.value
    );
    const deleting = signal(false);

    async function submit(): Promise<void> {
      if (deleting.peek() || !ready.peek()) return;
      deleting.set(true);
      try {
        await ctx.deps.trpc.providerProfiles.delete.mutate({
          connectionId,
          favorites: favoritesChoiceOf(chosenFavorites.peek())
        });
        ctx.deps.modals.close(props.modalId);
        ctx.deps.toast.success(`Connection "${props.connectionName}" deleted successfully`);
      } catch (error) {
        ctx.deps.toast.error('Failed to delete connection', {
          detail: errorMessage(error, 'Unknown error')
        });
      } finally {
        deleting.set(false);
      }
    }

    return {
      connectionName: props.connectionName,
      ready,
      pins,
      favorites,
      runningWork,
      closingTabs,
      keptTabs,
      tabsFailed,
      countsFailed,
      connectionGone,
      favoritesOptions,
      favoritesChoice,
      chosenFavorites,
      deleting,
      submit,
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
