/**
 * How fresh each list in the connection tree is, and the one refresh behind the refresh button, F5,
 * the menu's Refresh and the background re-check. The tree is a saved copy in SQLite
 * (`.wiki/flows/sidebar-tree-sync.md`), so a list with rows must still be re-checked, and an empty
 * list must not count as never fetched.
 *
 * Two maps keyed by the tree id of the row that owns the list: `checkedAt` (the last successful
 * listing, shown in the tooltip) and `problems` (the last failed fetch, until one succeeds). A
 * connection's and a database's list take their time from the stored catalog listing's `listedAt`,
 * and are fresh while `complete` and younger than `STALE_AFTER_MS`; a `stale` listing is never
 * fresh. A collection row keeps a time of this session.
 *
 * `refreshList` fetches one list. On a connection it also re-checks every open database, because
 * the database-list sync reconciles names only. A refresh never changes which rows are open.
 *
 * A `quiet` refresh is the background re-check: its spinner waits `QUIET_SPINNER_DELAY_MS`, and it
 * never asks for a password, toasts or connects. A refresh the user asks for spins at once and
 * toasts a failure only for a closed list. It also connects first: the syncs use their own
 * short-lived client, and connected state is pool membership, so a fetch alone would leave the row
 * "not connected".
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { isRefreshCancelled } from '@renderer/data/queries/catalog/providerCatalog';
import type { ConnectionStatusMap } from '@renderer/data/queries/connections/connectionTree';
import { decodeTreeId, encodeTreeId } from '@renderer/utils/treeIds';
import type { CatalogListing } from '@shared/providers/mongodb/mongoCatalog';
import { collectionChildId, parseCollectionChildId } from '@shared/tree/treeChildIds';
import { listingKeyOf, type SidebarCatalog } from './providerTrees/mongodb/sidebar.catalog';

/**
 * How the Connect flow ended. A cancel names the dialog the user
 * cancelled, so the open row says which step was not done: the password, or the SSH host key.
 * `failed` has been reported by a toast already.
 */
export type ConnectOutcome = 'connected' | 'password-cancelled' | 'key-not-trusted' | 'failed';

/** The last failed fetch of one list. */
export interface ListProblem {
  message: string;
  at: number;
}

/** How long a checked list counts as current. An expand after this re-checks in the background. */
export const STALE_AFTER_MS = 5 * 60 * 1000;

/** How long a background re-check runs before its row shows a spinner. */
export const QUIET_SPINNER_DELAY_MS = 500;

/** How many open databases a connection refresh re-checks at the same time. */
const OPEN_DATABASE_CONCURRENCY = 3;

/** The collection ID of an `indexes` row's list, or undefined for another list. */
function indexesListCollection(listId: string): string | undefined {
  const child = parseCollectionChildId(listId);
  return child?.kind === 'indexes' ? child.collectionId : undefined;
}

export interface SidebarFreshnessCollaborators {
  connections: ReadSignal<readonly { id: string; name: string }[]>;
  expandedItems: ReadSignal<string[]>;
  /** Read to decide whether a refresh the user asked for has to connect first. */
  connectionStatuses: ReadSignal<ConnectionStatusMap>;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  /** The listings of the open lists, their details, and their refreshes. */
  catalog: SidebarCatalog;
  connectMutation: { run: (vars: { connectionId: string }) => Promise<unknown> };
  /** `sidebar.connectPrompts.ts`'s pair, passed as wrappers because it is constructed later. */
  needsConnectPrompt: (error: unknown) => boolean;
  connectWithPrompts: (
    connectionId: string,
    connectionName: string,
    treeItemId: string,
    cause?: unknown
  ) => Promise<ConnectOutcome>;
}

export interface SidebarFreshness {
  checkedAt: ReadSignal<Record<string, number>>;
  problems: ReadSignal<Record<string, ListProblem>>;
  markChecked: (listId: string) => void;
  markProblem: (listId: string, error: unknown) => void;
  /** Checked with success less than `STALE_AFTER_MS` ago. */
  isFresh: (listId: string) => boolean;
  /** A listing fresh enough to show with no re-check: `complete` and young. */
  isPageFresh: (page: { listing: CatalogListing } | undefined) => boolean;
  /** Fetch one list now. A no-op for an id that owns no list. Never rejects. */
  refreshList: (listId: string, options?: { quiet?: boolean }) => Promise<void>;
  /** A quiet `refreshList`, unless the list is fresh or already being fetched. */
  revalidateIfStale: (listId: string) => void;
  /** After an explicit connect: a quiet refresh of the connection, if its row is open. */
  recheckAfterConnect: (connectionId: string) => void;
}

/** The toast for a failed refresh the user asked for, by the kind of list. */
function failureLabel(listId: string): string {
  if (listId.startsWith('connection:')) return 'Failed to refresh connection';
  if (listId.startsWith('db:')) return 'Failed to refresh database';
  return 'Failed to refresh indexes';
}

/** Run `task` over `items`, at most `limit` at a time. */
async function runBounded<T>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export function createSidebarFreshness(
  ctx: Ctx,
  deps: SidebarFreshnessCollaborators
): SidebarFreshness {
  const {
    connections,
    expandedItems,
    connectionStatuses,
    addLoadingKey,
    removeLoadingKey,
    catalog,
    connectMutation,
    needsConnectPrompt,
    connectWithPrompts
  } = deps;

  /** The times of this session: a collection row's refresh. */
  const sessionCheckedAt = signal<Record<string, number>>({});

  /** Each open database's collections' indexes listings, by the `indexes` row's ID. */
  const indexListings = computed<ReadonlyMap<string, CatalogListing>>(() => {
    const byRow = new Map<string, CatalogListing>();
    for (const [listId, page] of catalog.descriptions.value) {
      const key = listingKeyOf(listId);
      if (!key || key.database === null) continue;
      for (const d of page.items) {
        if (d.kind !== 'collection') continue;
        const collectionId = encodeTreeId(
          'collection',
          key.connectionId,
          key.database,
          d.locator.collection
        );
        byRow.set(collectionChildId('indexes', collectionId), d.listing);
      }
    }
    return byRow;
  });
  const problems = signal<Record<string, ListProblem>>({});

  /** A listing's time wins: it is stored, so it survives a restart. */
  const checkedAt = computed<Record<string, number>>(() => {
    const pages = catalog.pages.value;
    const indexes = indexListings.value;
    const session = sessionCheckedAt.value;
    if (pages.size === 0 && indexes.size === 0) return session;
    const merged = { ...session };
    const apply = (listId: string, { state, listedAt }: CatalogListing) => {
      if ((state === 'complete' || state === 'stale') && listedAt !== null) {
        merged[listId] = listedAt;
      } else {
        delete merged[listId];
      }
    };
    for (const [listId, page] of pages) apply(listId, page.listing);
    for (const [listId, listing] of indexes) apply(listId, listing);
    return merged;
  });

  function markChecked(listId: string): void {
    sessionCheckedAt.set({ ...sessionCheckedAt.peek(), [listId]: Date.now() });
    if (listId in problems.peek()) {
      const { [listId]: _cleared, ...rest } = problems.peek();
      problems.set(rest);
    }
  }

  function markProblem(listId: string, error: unknown): void {
    problems.set({
      ...problems.peek(),
      [listId]: { message: errorMessage(error, 'Unknown error'), at: Date.now() }
    });
  }

  function isPageFresh(page: { listing: CatalogListing } | undefined): boolean {
    const listedAt = page?.listing.listedAt ?? null;
    return (
      page?.listing.state === 'complete' &&
      listedAt !== null &&
      Date.now() - listedAt < STALE_AFTER_MS
    );
  }

  function isFresh(listId: string): boolean {
    if (listingKeyOf(listId)) return isPageFresh(catalog.pages.peek().get(listId));
    if (indexesListCollection(listId) !== undefined) {
      const listing = indexListings.peek().get(listId);
      return isPageFresh(listing && { listing });
    }
    const at = sessionCheckedAt.peek()[listId];
    return at !== undefined && Date.now() - at < STALE_AFTER_MS;
  }

  /** The connection a list belongs to, whatever kind of list it is. */
  function connectionIdOf(listId: string): string {
    if (listId.startsWith('connection:')) return decodeTreeId(listId, 'connection')[0] ?? '';
    if (listId.startsWith('db:')) return decodeTreeId(listId, 'db')[0] ?? '';
    return decodeTreeId(indexesListCollection(listId) ?? '', 'collection')[0] ?? '';
  }

  /**
   * The fetch of one list, or `null` for an id that owns no list. It answers `replaced` when a
   * newer refresh of the same listing started meanwhile; that one reports.
   */
  function syncFor(listId: string): (() => Promise<unknown>) | null {
    if (listingKeyOf(listId)) return () => catalog.refreshListing(listId);
    if (indexesListCollection(listId) !== undefined) return () => catalog.refreshIndexes(listId);
    return null;
  }

  /**
   * The spinner on a row, shown at once or after the quiet delay. `hide` removes the loading key
   * only if `show` added it, so a quiet check that ends early cannot remove a key that another
   * action on the same row added.
   */
  function spinnerFor(listId: string, quiet: boolean) {
    let shown = false;
    const show = () => {
      if (shown) return;
      shown = true;
      addLoadingKey(listId);
    };
    const timer = quiet ? setTimeout(show, QUIET_SPINNER_DELAY_MS) : undefined;
    if (!quiet) show();
    return {
      show,
      hide: () => {
        clearTimeout(timer);
        if (!shown) return;
        shown = false;
        removeLoadingKey(listId);
      }
    };
  }

  /**
   * Re-check every open database of a connection. A failure marks that database only. Each
   * database's details are re-read before its spinner stops.
   */
  async function recheckOpenDatabases(connectionId: string, quiet: boolean): Promise<void> {
    const page = catalog.pages.peek().get(encodeTreeId('connection', connectionId));
    const names = new Set<string>(page?.items.map((item) => item.name) ?? []);
    const openIds = expandedItems.peek().filter((id) => {
      if (!id.startsWith('db:')) return false;
      const [owner, dbName] = decodeTreeId(id, 'db');
      return owner === connectionId && dbName !== undefined && names.has(dbName);
    });
    await runBounded(openIds, OPEN_DATABASE_CONCURRENCY, async (dbId) => {
      const spinner = spinnerFor(dbId, quiet);
      try {
        if ((await syncFor(dbId)?.()) === 'replaced') return;
        markChecked(dbId);
        await catalog.rereadDetails(dbId);
      } catch (error) {
        if (!needsConnectPrompt(error) && !isRefreshCancelled(error)) markProblem(dbId, error);
      } finally {
        spinner.hide();
      }
    });
  }

  const connectionNameOf = (connectionId: string): string =>
    connections.peek().find((c) => c.id === connectionId)?.name ?? 'This connection';

  /**
   * Put a client for the connection in the pool, if there is none. `false` when the user
   * cancelled the password prompt. Any other failure rejects, and the refresh reports it.
   */
  async function ensureConnected(connectionId: string): Promise<boolean> {
    if (connectionStatuses.peek()[connectionId] === 'online') return true;
    try {
      await connectMutation.run({ connectionId });
      return true;
    } catch (error) {
      if (!needsConnectPrompt(error)) throw error;
      const outcome = await connectWithPrompts(
        connectionId,
        connectionNameOf(connectionId),
        encodeTreeId('connection', connectionId),
        error
      );
      return outcome === 'connected';
    }
  }

  /** In-flight refreshes, so a second request for a list joins the first. */
  const inFlight = new Map<
    string,
    { promise: Promise<void>; report: boolean; spinner: { show: () => void } }
  >();

  function refreshList(listId: string, options: { quiet?: boolean } = {}): Promise<void> {
    const sync = syncFor(listId);
    if (!sync) return Promise.resolve();
    const quiet = options.quiet === true;

    const running = inFlight.get(listId);
    if (running) {
      // The user asked while a background check was already running: it now reports, and its
      // spinner shows at once instead of after the delay.
      if (!quiet) {
        running.report = true;
        running.spinner.show();
      }
      return running.promise;
    }

    const spinner = spinnerFor(listId, quiet);
    const entry = { promise: Promise.resolve(), report: !quiet, spinner };
    entry.promise = (async () => {
      try {
        if (!quiet && listId.startsWith('connection:')) {
          if (!(await ensureConnected(connectionIdOf(listId)))) return;
        }
        // A newer refresh of this listing replaced this one: the newer one reports.
        if ((await sync()) === 'replaced') return;
        markChecked(listId);
        // The list's details land before its spinner stops. A connection's open
        // databases are read from the NEW database list, which the refresh already applied.
        await catalog.rereadDetails(listId);
        if (listId.startsWith('connection:')) {
          await recheckOpenDatabases(connectionIdOf(listId), quiet);
        }
      } catch (error) {
        // A stopped refresh wrote nothing: the list keeps its rows, and nothing failed.
        if (isRefreshCancelled(error)) return;
        if (needsConnectPrompt(error)) {
          // A background check never asks. A refresh the user asked for asks, and runs again once.
          if (!entry.report) return;
          const connectionId = connectionIdOf(listId);
          spinner.hide();
          const outcome = await connectWithPrompts(
            connectionId,
            connectionNameOf(connectionId),
            encodeTreeId('connection', connectionId),
            error
          );
          if (outcome !== 'connected') return;
          inFlight.delete(listId);
          await refreshList(listId);
          return;
        }
        markProblem(listId, error);
        const listIsOpen = expandedItems.peek().includes(listId);
        // An open connection or database shows the failure as its status line. An `indexes`
        // row has no status line, and a closed row shows nothing, so those two still toast.
        const showsStatusLine = listIsOpen && indexesListCollection(listId) === undefined;
        if (entry.report && !showsStatusLine) {
          ctx.deps.toast.error(failureLabel(listId), {
            detail: errorMessage(error, 'Unknown error')
          });
        }
      } finally {
        spinner.hide();
        if (inFlight.get(listId) === entry) inFlight.delete(listId);
      }
    })();
    inFlight.set(listId, entry);
    return entry.promise;
  }

  function revalidateIfStale(listId: string): void {
    if (inFlight.has(listId) || isFresh(listId)) return;
    void refreshList(listId, { quiet: true });
  }

  function recheckAfterConnect(connectionId: string): void {
    const listId = encodeTreeId('connection', connectionId);
    if (!expandedItems.peek().includes(listId)) return;
    void refreshList(listId, { quiet: true });
  }

  return {
    checkedAt,
    problems,
    markChecked,
    markProblem,
    isFresh,
    isPageFresh,
    refreshList,
    revalidateIfStale,
    recheckAfterConnect
  };
}
