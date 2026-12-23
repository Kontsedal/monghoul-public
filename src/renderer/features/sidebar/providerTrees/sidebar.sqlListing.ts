/**
 * One open catalog listing of a SQL engine's tree (a root's databases, a database's schemas or
 * groups, a group's objects), bound per engine with `createSqlListingMember`. It reads the cache
 * first; when coverage is `never` or `stale` it lists the server once, page by page, and the
 * sidecar writes each page into the cache the read shows. Load more continues the server listing
 * while it has a token, then pages the cache. A superseded listing (`CATALOG_TOKEN_INVALID`) stops,
 * and the newer one's pages arrive through the cache. Dispose cancels only its own request.
 */
import {
  computed,
  createQuery,
  defineController,
  type Query,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  CACHED_PAGE_SIZE,
  type SqlCatalogPage,
  type SqlListing
} from '@renderer/data/queries/catalog/sqlCatalog';
import type { TrpcClient } from '@renderer/platform/deps';
import { refusedPasswordText } from '@renderer/workspace/providers/passwordRefusal';

/** Why a listing has no rows to trust: a refused parent, a gone parent, or a failure. */
export interface SqlListingProblem {
  /** `password`: the profile saves no password and the prompt was cancelled. */
  kind: 'denied' | 'missing' | 'error' | 'password';
  message: string;
}

/** What the rows of a listing show (`sidebar.sqlRows.ts`). */
export interface SqlListingView<Item, Facts = unknown> {
  rowId: string;
  /** The cache's rows, or undefined before the first cached read. */
  listing: SqlListing<Item, Facts> | undefined;
  /** A server page is in flight. */
  refreshing: boolean;
  /** What the server page in flight is for: a Load more, or a refresh from the first page. */
  refreshFor: 'more' | 'first' | null;
  problem: SqlListingProblem | null;
  /** A Load more has rows to bring: a server token, a cached page, or an unfinished listing. */
  canLoadMore: boolean;
}

export interface SqlListingProps<Request> {
  rowId: string;
  request: Request;
  /**
   * Asks for the profile's password and keeps it for the session; true when the user gave one.
   * `refused` is the server's refusal of the last one. The member shares one prompt between its
   * listings.
   */
  askPassword?: (refused?: string) => Promise<boolean>;
  /**
   * True once when a Refresh opened this row: its first listing goes to the server whatever the
   * cache holds.
   */
  takeRefresh?: () => boolean;
}

export interface SqlListingApi<Item, Facts = unknown> {
  readonly rowId: string;
  readonly view: ReadSignal<SqlListingView<Item, Facts>>;
  loadMore(): void;
  /**
   * A new server listing from the first page; resolves when it ends, failed or not. `quiet`: a
   * profile with no password shows its "Password needed" line instead of a prompt.
   */
  refresh(quiet?: boolean): Promise<void>;
}

/**
 * The most waves one Refresh All runs. The tree has three or four levels, so a run needs more only
 * when the user opens rows while it runs, and each such wave takes every row open at its start.
 * The bound ends a run whose open rows change at every wave.
 */
export const MAX_REFRESH_WAVES = 32;

/**
 * Refresh All: every open listing lists the server again, a wave at a time from the top,
 * so a level lists after the level that holds it. `waveOf` gives a row's wave.
 *
 * The open listings are read again before each wave, and the next wave is the lowest wave of an
 * open row this run has not listed yet. So a row that closed is skipped, and a row the user opens
 * during the run is listed too: in its own wave if that wave has not run, or in the next wave if
 * it has.
 */
export async function refreshInWaves(
  apis: () => ReadonlyMap<string, Pick<SqlListingApi<unknown>, 'refresh'>>,
  waveOf: (rowId: string) => number,
  quiet = false
): Promise<void> {
  const listed = new Set<string>();
  for (let run = 0; run < MAX_REFRESH_WAVES; run++) {
    const waiting = [...apis()].filter(([rowId]) => !listed.has(rowId));
    if (waiting.length === 0) return;
    const wave = Math.min(...waiting.map(([rowId]) => waveOf(rowId)));
    const due = waiting.filter(([rowId]) => waveOf(rowId) === wave);
    for (const [rowId] of due) listed.add(rowId);
    await Promise.all(due.map(([, api]) => api.refresh(quiet)));
  }
}

/** What an engine gives its listing member: its cached read and its server page. */
export interface SqlListingIo<Item, Request, Facts = unknown> {
  query: Query<[Request, number], SqlListing<Item, Facts>>;
  refreshPage(
    trpc: TrpcClient,
    request: Request,
    nextToken: string | undefined,
    signal: AbortSignal
  ): Promise<SqlCatalogPage<Item>>;
}

interface RefreshState<Item> {
  running: boolean;
  /** The page in flight continues a listing (`more`) or starts one (`first`). */
  runningFor: 'more' | 'first' | null;
  /** The server listing's next token; null when it ended or never ran. */
  token: string | null;
  problem: SqlListingProblem | null;
  /**
   * A refused database listing: the page holds the profile's own database and the reason, and
   * the cache holds nothing for it.
   */
  refused: { items: Item[]; reason: string } | null;
}

function problemOf(error: unknown): SqlListingProblem {
  const code = catalogErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  if (code === 'CATALOG_ACCESS_DENIED' || code === 'FORBIDDEN') return { kind: 'denied', message };
  if (code === 'CATALOG_NOT_FOUND' || code === 'NOT_FOUND') return { kind: 'missing', message };
  if (code === 'PASSWORD_REQUIRED') return { kind: 'password', message };
  return { kind: 'error', message };
}

/** The listing member of one engine. */
export function createSqlListingMember<Item, Request, Facts = unknown>(
  io: SqlListingIo<Item, Request, Facts>
) {
  return defineController((ctx, props: SqlListingProps<Request>): SqlListingApi<Item, Facts> => {
    const pages = signal(1);
    const cached = createQuery(ctx, io.query, {
      key: () => [props.request, pages.value] as [Request, number]
    });
    const idle: RefreshState<Item> = {
      running: false,
      runningFor: null,
      token: null,
      problem: null,
      refused: null
    };
    const refresh = signal<RefreshState<Item>>(idle);

    /** The newest server request; an older answer is dropped. */
    let generation = 0;
    let controller: AbortController | undefined;
    ctx.onDispose(() => {
      generation++;
      controller?.abort();
    });

    async function listServer(token: string | undefined, prompted = false): Promise<void> {
      const mine = ++generation;
      controller?.abort();
      const abort = new AbortController();
      controller = abort;
      const before = refresh.peek();
      refresh.set({
        ...before,
        running: true,
        runningFor: token === undefined ? 'first' : 'more',
        problem: null
      });
      try {
        const page = await io.refreshPage(ctx.deps.trpc, props.request, token, abort.signal);
        if (mine !== generation) return;
        // A Load more shows the rows it brought: the cached read grows to hold them.
        if (token !== undefined) {
          const shown = cached.data.peek()?.items.length ?? 0;
          const needed = Math.ceil((shown + page.items.length) / CACHED_PAGE_SIZE);
          if (needed > pages.peek()) pages.set(needed);
        }
        refresh.set({
          running: false,
          runningFor: null,
          token: page.nextToken,
          problem: null,
          refused: page.listingError ? { items: page.items, reason: page.listingError } : null
        });
      } catch (error) {
        if (mine !== generation) return;
        const code = catalogErrorCode(error);
        // A profile that saves no password asks once, then lists again.
        if (code === 'PASSWORD_REQUIRED' && !prompted && props.askPassword) {
          refresh.set({ ...refresh.peek(), running: false, runningFor: null });
          if (await props.askPassword(refusedPasswordText(error))) return listServer(token, true);
        }
        // A newer listing of this parent started, or the user stopped this one: neither is a
        // failure, and the cache shows what is there.
        const quiet = code === 'CATALOG_TOKEN_INVALID' || code === 'OPERATION_CANCELLED';
        refresh.set({
          running: false,
          runningFor: null,
          token: null,
          problem: quiet ? null : problemOf(error),
          refused: refresh.peek().refused
        });
      }
      // The cache changed, or a failed page marked it stale: read it again. The refresh ends when
      // the rows show the new cache, so Refresh All's next level reads what the server listed: a
      // database dropped on the server no longer lists its schemas. A stopped listing
      // and a disposed member returned above.
      await cached.refetch().catch(() => {});
    }

    /** The first cached read decides whether the server is listed (only an open row asks). */
    let decided = false;
    ctx.effect(() => {
      const listing = cached.data.value;
      if (decided || !listing) return;
      decided = true;
      const asked = props.takeRefresh?.() === true;
      if (asked || listing.coverage === 'never' || listing.coverage === 'stale') {
        void listServer(undefined);
      }
    });

    const view = computed<SqlListingView<Item, Facts>>(() => {
      const state = refresh.value;
      const cacheError = cached.error.value;
      // A refused database listing shows the page's own database and its reason.
      const listing: SqlListing<Item, Facts> | undefined =
        state.refused && (cached.data.value?.items.length ?? 0) === 0
          ? {
              items: state.refused.items,
              hasMore: false,
              coverage: 'complete',
              listedAt: cached.data.value?.listedAt ?? null,
              listingError: state.refused.reason
            }
          : cached.data.value;
      return {
        rowId: props.rowId,
        listing,
        refreshing: state.running,
        refreshFor: state.runningFor,
        problem: state.problem ?? (cacheError === undefined ? null : problemOf(cacheError)),
        canLoadMore:
          !state.running &&
          (state.token !== null ||
            listing?.hasMore === true ||
            (listing?.coverage === 'partial' && state.problem === null))
      };
    });

    return {
      rowId: props.rowId,
      view,
      loadMore(): void {
        const state = refresh.peek();
        if (state.running) return;
        // The rows the cache holds come first: a server page is only the next 200 rows, so a
        // shown 500 would not grow for several clicks.
        if (cached.data.peek()?.hasMore) pages.set(pages.peek() + 1);
        else if (state.token !== null) void listServer(state.token);
        // A listing nobody finished: list it again from its first page.
        else void listServer(undefined);
      },
      /** Retry and the refresh button: a new server listing from its first page. */
      refresh(quiet = false): Promise<void> {
        // A quiet listing counts as already prompted, so it asks for no password.
        return listServer(undefined, quiet);
      }
    };
  });
}
