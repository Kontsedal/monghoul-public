/**
 * The scan of one key browser tab as it runs: one `redisScan` action at a time, Scan more, Stop
 * and Retry. The controller (`redisBrowser.controller.ts`) makes one; the state it moves is the
 * pure `redisBrowser.scan.ts`.
 *
 * - The running action is the only one whose answer counts. A new scan, an edit of the profile
 *   and the tab's close end it on the server and abort its request, and its late answer is
 *   dropped.
 * - Stop asks the server to end the action between two calls, and its keys so far are kept.
 * - A profile that saves no password asks once while the action stays `scanning`, then the
 *   action runs again.
 */
import type { Ctx, Signal } from '@kontsedal/olas-core';
import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { RedisScanPage, RedisScanRequest } from '@shared/providers/redis/redisCatalog';
import type { RedisListPort } from './redisBrowser.listPort';
import { addPage, IDLE_SCAN, isCapped, type RedisScanState } from './redisBrowser.scan';

/** The pattern and the type of a scan. */
export interface RedisScanFilters {
  readonly pattern: string;
  readonly type: string;
}

export interface RedisScanRun {
  /**
   * The pattern and the type of the last new scan. Scan more and a save of the filter bar use
   * them, not unsent text, so one list never holds the keys of two filters.
   */
  scanned(): RedisScanFilters;
  /** A new scan from the cursor `0`: the loaded keys go, then one action runs. */
  start(filters: RedisScanFilters): void;
  /** The next action from the saved cursor; nothing while one runs, at the end or at a cap. */
  more(): void;
  stop(): void;
  /** Runs a failed Scan more again from its cursor, or starts a failed new scan again. */
  retry(): void;
  /** An edit of the profile: the action ends and the keys go. Nothing scans by itself. */
  drop(): void;
}

export function createRedisScanRun(
  ctx: Ctx,
  args: {
    scan: Signal<RedisScanState>;
    /** The loaded keys, beside the state. */
    seen: Set<string>;
    /** The pattern and the type the tab opened with. */
    scanned: RedisScanFilters;
    /** One action of the tab's connection and database. */
    read(
      request: Omit<RedisScanRequest, 'connectionId' | 'database'>,
      signal: AbortSignal
    ): Promise<RedisScanPage>;
    /** Asks the server to end an action between two calls; a failure is ignored. */
    stopAction(scanId: string): void;
    askPassword(): Promise<boolean>;
    /** Keeps a key that a key action removed out of the pages in flight. */
    list: Pick<RedisListPort, 'pageKeys' | 'startAction'>;
    /** A new scan starts, before its first action: the list's state of the old keys goes. */
    onNewScan(): void;
    /** A Scan more's page landed; `before` is the number of keys loaded before it. */
    onMorePage(before: number): void;
    /** A new scan from the filter bar's text, as the toolbar's Scan does. */
    rescan(): void;
  }
): RedisScanRun {
  const { scan, seen, list } = args;
  let scanned = args.scanned;
  /** The action in flight; an answer of any other action is late. */
  let running: { scanId: string; abort: AbortController } | null = null;
  let last: 'new' | 'more' = 'new';

  /** Ends the running action here and on the server. */
  function cancel(): void {
    if (!running) return;
    args.stopAction(running.scanId);
    running.abort.abort();
    running = null;
  }

  async function runAction(cursor: string, prompted = false): Promise<void> {
    const action = { scanId: crypto.randomUUID(), abort: new AbortController() };
    running = action;
    const late = () => running !== action;
    list.startAction();
    scan.set({
      ...scan.peek(),
      phase: 'scanning',
      started: true,
      error: undefined,
      changed: false
    });
    try {
      const { pattern, type } = scanned;
      const page = await args.read(
        { scanId: action.scanId, pattern, cursor, ...(type ? { type } : {}) },
        action.abort.signal
      );
      if (late()) return;
      const before = scan.peek().keys.length;
      scan.set(addPage(scan.peek(), seen, { ...page, keys: list.pageKeys(page.keys) }));
      if (last === 'more') args.onMorePage(before);
    } catch (error) {
      if (late()) return;
      if (catalogErrorCode(error) === 'PASSWORD_REQUIRED' && !prompted) {
        // The action stays `scanning` during the prompt; a close, a new action or Stop ends it.
        const answered = await args.askPassword();
        if (late()) return;
        if (answered && scan.peek().phase === 'scanning') return runAction(cursor, true);
      }
      scan.set({
        ...scan.peek(),
        phase: 'idle',
        error: error instanceof Error ? error.message : String(error)
      });
    } finally {
      if (!late()) running = null;
    }
  }

  function more(): void {
    const state = scan.peek();
    if (state.phase !== 'idle' || state.cursor === '0' || isCapped(state)) return;
    last = 'more';
    void runAction(state.cursor);
  }

  // The tab's close, or its move to another window, ends the action.
  ctx.onDispose(cancel);

  return {
    scanned: () => scanned,
    start(filters) {
      cancel();
      seen.clear();
      scan.set(IDLE_SCAN);
      last = 'new';
      scanned = filters;
      args.onNewScan();
      void runAction('0');
    },
    more,
    stop() {
      if (scan.peek().phase !== 'scanning') return;
      scan.set({ ...scan.peek(), phase: 'stopping' });
      if (running) args.stopAction(running.scanId);
    },
    retry() {
      if (last === 'new') {
        args.rescan();
        return;
      }
      scan.set({ ...scan.peek(), error: undefined });
      more();
    },
    drop() {
      cancel();
      seen.clear();
      scan.set({ ...IDLE_SCAN, changed: true });
    }
  };
}
