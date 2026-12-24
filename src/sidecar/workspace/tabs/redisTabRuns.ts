/**
 * A Redis tab's console runs, as `ProviderTabRuns`: the mark in `tabs.data.execution` and the
 * result in `tab_results.result`, each in one link of the tab's chain, plus the tab events. The
 * differences: the row type is `redis`, nothing is kept apart from disk for the session, and with
 * `storeResultDocs` off the stored copy keeps no reply, table or server words
 * (`storedRedisResult`). A database change records its revision, and a result of an older revision
 * is dropped, as for a SQL draft (`beforeTargetChange`).
 */
import { QUERY_INTERRUPTED } from '@shared/providers/providerErrors';
import { REDIS_RESULT_VERSION, type RedisResult } from '@shared/providers/redis/redisResult';
import type { Tab } from '@shared/types';
import { broadcastEvent } from '../../platform/eventBus';
import { logger, serializeError } from '../../platform/logger';
import { redisReceiptResult } from '../../providers/redis/run/redisReceiptResult';
import type { ProviderTabResults } from '../../providers/run/providerTabResults';
import type { ProviderWriteReceiptsModel } from '../../providers/writes/providerWriteReceiptsModel';
import type { WorkspaceRepository } from '../workspaceRepository';
import { forgetProviderResult, rememberProviderResult } from './providerSessionResults';
import { beforeTargetChange } from './providerTabData';
import { EXECUTION_KEY } from './providerTabRuns';
import { redisRowTarget } from './redisTabData';

/** The words of a stored copy's error when the profile keeps no result data on disk. */
export const WITHHELD_ERROR_TEXT =
  "The server's words are not kept on disk for this connection. Run the command again to see them.";

/** The text of a console run the app's stop interrupted. */
export const INTERRUPTED_COMMAND_TEXT =
  'The app closed while this command ran. Run it again to see the reply.';

type RunsRepository = Pick<
  WorkspaceRepository,
  'updateProviderTabRun' | 'providerRunMarks' | 'findTabIdByResultOperation'
>;

/** A console's stored result of one operation, with the tab's target. */
export interface HeldRedisResult {
  tabId: string;
  connectionId: string;
  database: string;
  result: RedisResult;
}

/** A Redis tab's latest operation: the run in flight, else the run that wrote its result. */
export function redisLatestOperation(tab: {
  execution?: { operationId: string };
  result?: unknown;
}): string | undefined {
  const stored = tab.result as { operationId?: unknown } | undefined;
  return (
    tab.execution?.operationId ??
    (typeof stored?.operationId === 'string' ? stored.operationId : undefined)
  );
}

/** A tab's executing mark, as the row holds it. */
type StoredMark = { operationId?: unknown; startedAt?: unknown; requestRevision?: unknown };

function markOf(data: Record<string, unknown>): StoredMark | undefined {
  const mark = data[EXECUTION_KEY];
  return mark !== null && typeof mark === 'object' ? (mark as StoredMark) : undefined;
}

/** The console's text revision the row holds now. */
function consoleRevision(data: Record<string, unknown>): number | undefined {
  const console = data['console'];
  const revision =
    console !== null && typeof console === 'object'
      ? (console as Record<string, unknown>)['requestRevision']
      : undefined;
  return typeof revision === 'number' ? revision : undefined;
}

/**
 * The disk copy of a result: whole, or with no reply, no table and no server words. A write's
 * error with a `writeOutcome` is Monghoul's own words (not sent, may have run), which name no
 * value, so it stays: it is the only text that says not to run the write again.
 */
export function storedRedisResult(result: RedisResult, keep: boolean): RedisResult {
  if (keep) return result;
  const { reply: _reply, table: _table, ...rest } = result;
  const ownWords = rest.writeOutcome !== undefined;
  return {
    ...rest,
    rowsWithheld: true,
    ...(rest.error && !ownWords ? { error: { ...rest.error, message: WITHHELD_ERROR_TEXT } } : {})
  };
}

export class RedisTabRuns implements ProviderTabResults<RedisResult> {
  private readonly repository: RunsRepository;
  private readonly readTab: (tabId: string) => Promise<Tab | undefined>;
  /** The write receipts the startup sweep reads; absent: none. */
  private receipts: Pick<ProviderWriteReceiptsModel, 'get'> | undefined;

  constructor(repository: RunsRepository, readTab: (tabId: string) => Promise<Tab | undefined>) {
    this.repository = repository;
    this.readTab = readTab;
  }

  /** Called once at startup, before the sweep: a lost write answers from its receipt. */
  bindWriteReceipts(receipts: Pick<ProviderWriteReceiptsModel, 'get'>): void {
    this.receipts = receipts;
  }

  /** The result a lost write's receipt holds, or undefined for a run with no Redis receipt. */
  private recordedResult(mark: StoredMark): RedisResult | undefined {
    try {
      const receipt = this.receipts?.get(mark.operationId as string) ?? null;
      if (receipt?.providerId !== 'redis') return undefined;
      return redisReceiptResult(
        receipt,
        typeof mark.requestRevision === 'number' ? { requestRevision: mark.requestRevision } : {}
      );
    } catch (error) {
      logger.warn({ error: serializeError(error) }, 'A lost write receipt could not be read');
      return undefined;
    }
  }

  /**
   * The stored result of `operationId` in an open console, for `result_get` after the registry
   * dropped the outcome. A closed tab, a key browser, an unreadable
   * tab and a result of another operation answer nothing.
   */
  async heldResult(operationId: string): Promise<HeldRedisResult | undefined> {
    const tabId = await this.repository.findTabIdByResultOperation(operationId, 'redis');
    if (tabId === undefined) return undefined;
    const tab = await this.readTab(tabId);
    if (tab?.type !== 'redis' || tab.unavailable || tab.view !== 'console') return undefined;
    const result = tab.result as RedisResult | undefined;
    if (!result || result.operationId !== operationId) return undefined;
    return { tabId, connectionId: tab.connectionId, database: tab.database, result };
  }

  /** The run in flight is the tab's: its mark, then `tab:execute-start` with the tab. */
  async setExecuting(tabId: string, operationId: string): Promise<void> {
    const written = await this.repository.updateProviderTabRun(
      tabId,
      (data, open) => {
        if (data === null || !open) return { data: null };
        const revision = consoleRevision(data);
        const mark = {
          operationId,
          startedAt: new Date().toISOString(),
          // The text revision the run reads, for the result a restart writes.
          ...(revision === undefined ? {} : { requestRevision: revision })
        };
        return { data: { ...data, [EXECUTION_KEY]: mark } };
      },
      'redis'
    );
    if (!written) return;
    const tab = await this.readTab(tabId);
    broadcastEvent({
      type: 'tab:execute-start',
      payload: { tabId, operationId, ...(tab ? { tab } : {}) }
    });
  }

  /**
   * The run's result, and the end of its own mark: a mark of another run stays. A closed tab loses
   * the mark and takes no result. False for a tab that is gone, closed or of another kind.
   */
  async setResult(
    tabId: string,
    result: RedisResult,
    options: { storeDocuments?: boolean; operationId: string }
  ): Promise<boolean> {
    const stored = storedRedisResult(result, options.storeDocuments !== false);
    let dropped = false;
    const written = await this.repository.updateProviderTabRun(
      tabId,
      (data) => {
        if (data === null) return { data: null };
        dropped = beforeTargetChange(data, result.requestRevision);
        const kept = dropped ? {} : { result: stored };
        if (markOf(data)?.operationId !== options.operationId) return { data: null, ...kept };
        const { [EXECUTION_KEY]: _mark, ...rest } = data;
        return { data: rest, ...kept };
      },
      'redis'
    );
    if (!written) return false;
    // The session holds the reply the disk does not keep, so every read of the tab shows it and
    // Export writes it; a copy that stores normally drops what the tab held.
    if (!dropped) {
      if (options.storeDocuments === false) rememberProviderResult(tabId, result);
      else forgetProviderResult(tabId);
    }
    const tab = await this.readTab(tabId);
    // The event carries the whole result, the reply the disk did not keep too, and no result of
    // a database the tab left.
    const shown = tab?.type === 'redis' && !dropped ? { ...tab, result } : tab;
    broadcastEvent({
      type: 'tab:execute-complete',
      payload: { tabId, operationId: options.operationId, ...(shown ? { tab: shown } : {}) }
    });
    return true;
  }

  /** The end of the run's own mark when its result could not be stored, as for a SQL tab. */
  async setUnsaved(tabId: string, operationId: string, _text: string): Promise<void> {
    try {
      await this.repository.updateProviderTabRun(
        tabId,
        (data) => {
          if (data === null || markOf(data)?.operationId !== operationId) return { data: null };
          const { [EXECUTION_KEY]: _mark, ...rest } = data;
          return { data: rest };
        },
        'redis'
      );
    } finally {
      broadcastEvent({ type: 'tab:execute-complete', payload: { tabId, operationId } });
    }
  }

  /**
   * At startup: every mark a stopped sidecar left goes, on a closed tab too, and an open tab whose
   * stored result is not that run's gets an interrupted result. Nothing runs again. It never
   * throws. Answers how many marks it cleared.
   */
  async sweep(): Promise<number> {
    let cleared = 0;
    const marks = await this.repository.providerRunMarks('redis').catch((error: unknown) => {
      logger.warn({ error: serializeError(error) }, 'The Redis tab marks could not be read');
      return [];
    });
    for (const { tabId, result } of marks) {
      const stored = result as { operationId?: unknown; version?: unknown } | null;
      // A result of a version this build cannot read stays as it is.
      const readable = !stored || stored.version === REDIS_RESULT_VERSION;
      try {
        await this.repository.updateProviderTabRun(
          tabId,
          (data, open) => {
            const mark = data ? markOf(data) : undefined;
            if (!data || !mark) return { data: null };
            // A row this build cannot read is never written.
            const target = redisRowTarget(data);
            if (target === null) return { data: null };
            cleared++;
            const { [EXECUTION_KEY]: _mark, ...rest } = data;
            const interrupted =
              open &&
              readable &&
              typeof mark.operationId === 'string' &&
              stored?.operationId !== mark.operationId
                ? // A write answers from its receipt: unknown, never "Run it again" (rd22 B1).
                  (this.recordedResult(mark) ?? interruptedResult(mark, target.database))
                : undefined;
            return { data: rest, ...(interrupted ? { result: interrupted } : {}) };
          },
          'redis'
        );
      } catch (error) {
        // One tab that fails does not keep the others' marks.
        logger.warn({ tabId, error: serializeError(error) }, 'A Redis tab mark was not cleared');
      }
    }
    return cleared;
  }
}

/** The result of a console run a stopped sidecar left: an error, with no reply. */
function interruptedResult(mark: StoredMark, database: string): RedisResult {
  const startedAt = mark.startedAt;
  return {
    version: REDIS_RESULT_VERSION,
    providerId: 'redis',
    operationId: mark.operationId as string,
    // The digest of the run is not kept with the mark; the result answers no repeated ID.
    requestDigest: 'interrupted',
    status: 'error',
    executedAt:
      typeof startedAt === 'string' &&
      !Number.isNaN(Date.parse(startedAt)) &&
      startedAt.includes('T')
        ? startedAt
        : new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    database,
    ...(typeof mark.requestRevision === 'number' ? { requestRevision: mark.requestRevision } : {}),
    commandClass: 'read',
    completeness: { complete: true, reason: 'complete' },
    error: { code: QUERY_INTERRUPTED, message: INTERRUPTED_COMMAND_TEXT, retryable: true }
  };
}
