/**
 * A provider tab's run state: the executing mark in `tabs.data` and the result envelope in
 * `tab_results.result`, each written in one link of the tab's chain, plus the tab events the
 * renderer patches its caches from. The mark is a `data` key, not a result field: the MongoDB
 * startup sweep matches `$.executing` in `tab_results` at result version 1, which is also
 * `SQL_RESULT_VERSION`. The disk copy never keeps a server error's detail, hint or constraint; with
 * `storeResultDocs` off it keeps no rows, notices or server message (`storedSqlResult`), while the
 * completion event and the session overlay carry the whole result.
 */

import { QUERY_INTERRUPTED } from '@shared/providers/providerErrors';
import type { ProviderTabExecution } from '@shared/providers/providerTab';
import { PROVIDER_TAB_RESULT_LIMIT, type ProviderQueryTab } from '@shared/providers/providerTab';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import {
  DEFAULT_SQL_PROVIDER_ID,
  isSqlProviderId,
  type SqlProviderId
} from '@shared/providers/sql/sqlRequest';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import { SCRIPT_WRITE_UNKNOWN } from '@shared/providers/sql/sqlScript';
import type { Tab } from '@shared/types';
import { broadcastEvent } from '../../platform/eventBus';
import { logger, serializeError } from '../../platform/logger';
import type { ProviderTabResults } from '../../providers/run/providerTabResults';
import { storedSqlResult } from '../../providers/sql/run/sqlResultSchema';
import type { ProviderWriteReceiptsModel } from '../../providers/writes/providerWriteReceiptsModel';
import { storedReceiptResult } from '../../providers/writes/writeReceiptResult';
import type { WorkspaceRepository } from '../workspaceRepository';
import {
  forgetProviderResult,
  rememberProviderResult,
  withProviderSession
} from './providerSessionResults';
import { beforeTargetChange, decodeProviderTabData } from './providerTabData';

/** The key of the executing mark in a provider tab's `data`. */
export const EXECUTION_KEY = 'execution';

/** Whether the result has fields the disk copy never keeps. */
function hasSessionOnlyFields(result: SqlResult): boolean {
  const error = result.error;
  return (
    (error !== undefined &&
      (error.detail !== undefined || error.hint !== undefined || error.constraint !== undefined)) ||
    // A script's kept results have their own.
    (result.script?.results.some(hasSessionOnlyFields) ?? false)
  );
}

/** A tab's executing mark, as the row holds it. */
type StoredMark = {
  operationId?: unknown;
  startedAt?: unknown;
  requestRevision?: unknown;
  script?: unknown;
};

function markOf(data: Record<string, unknown>): StoredMark | undefined {
  const mark = data[EXECUTION_KEY];
  return mark !== null && typeof mark === 'object' ? (mark as StoredMark) : undefined;
}

/**
 * A provider tab's latest operation: the run in flight,
 * else the run that wrote its result. A result this build cannot read names none.
 */
export function providerLatestOperation(tab: ProviderQueryTab): string | undefined {
  if (tab.execution) return tab.execution.operationId;
  return tab.result && !('unavailable' in tab.result) ? tab.result.operationId : undefined;
}

/** The result an operation wrote, while an open provider tab still holds it. */
export interface HeldProviderResult {
  tabId: string;
  connectionId: string;
  database: string;
  /** The whole result: the session's copy when this session kept the rows the disk did not. */
  result: SqlResult;
  /** True when the result is the session's copy, not the row on disk. */
  session: boolean;
}

type RunsRepository = Pick<
  WorkspaceRepository,
  'updateProviderTabRun' | 'providerRunMarks' | 'findTabIdByResultOperation' | 'getTab'
>;

export class ProviderTabRuns implements ProviderTabResults<SqlResult> {
  private readonly repository: RunsRepository;
  private readonly readTab: (tabId: string) => Promise<Tab | undefined>;
  /** The write receipts the startup sweep reads; absent: none. */
  private receipts: Pick<ProviderWriteReceiptsModel, 'get' | 'recoverAfterRestart'> | undefined;

  constructor(repository: RunsRepository, readTab: (tabId: string) => Promise<Tab | undefined>) {
    this.repository = repository;
    this.readTab = readTab;
  }

  /** Called once at startup, before the sweep: a lost write answers from its receipt. */
  bindWriteReceipts(
    receipts: Pick<ProviderWriteReceiptsModel, 'get' | 'recoverAfterRestart'>
  ): void {
    this.receipts = receipts;
  }

  /**
   * The result `operationId` wrote, while an open provider tab holds it as its current result.
   * `result_get` never reads whichever result later occupies the tab. The target is the tab's own:
   * a move to another connection, database or schema clears
   * the result in the same write, and a result of a target the tab left is never stored,
   * so a tab that holds the run's result still has the run's target.
   */
  async heldResult(operationId: string): Promise<HeldProviderResult | undefined> {
    const tabId = await this.repository.findTabIdByResultOperation(operationId, 'provider-query');
    if (tabId === undefined) return undefined;
    const stored = await this.repository.getTab(tabId);
    // A draft this build cannot read names no readable target.
    if (stored?.type !== 'provider-query' || stored.unavailable) return undefined;
    const tab = withProviderSession(stored);
    if (tab.type !== 'provider-query' || !tab.result || 'unavailable' in tab.result)
      return undefined;
    if (tab.result.operationId !== operationId) return undefined;
    return {
      tabId,
      connectionId: tab.connectionId,
      database: tab.request.database,
      result: tab.result,
      session: tab.result !== stored.result
    };
  }

  /** The run in flight is the tab's: its mark, then `tab:execute-start` with the tab. */
  async setExecuting(
    tabId: string,
    operationId: string,
    extra?: Pick<ProviderTabExecution, 'script'>
  ): Promise<void> {
    const written = await this.repository.updateProviderTabRun(tabId, (data, open) => {
      if (data === null || !open) return { data: null };
      const revision = data['requestRevision'];
      const mark = {
        operationId,
        startedAt: new Date().toISOString(),
        // The revision the run reads now, for the result a restart writes.
        ...(typeof revision === 'number' ? { requestRevision: revision } : {}),
        ...(extra?.script ? { script: extra.script } : {})
      };
      return { data: { ...data, [EXECUTION_KEY]: mark } };
    });
    if (!written) return;
    const tab = await this.readTab(tabId);
    broadcastEvent({
      type: 'tab:execute-start',
      payload: { tabId, operationId, ...(tab ? { tab } : {}) }
    });
  }

  /**
   * The run's result, and the end of its own mark: a mark of another run stays. A closed tab
   * loses the mark too, so a restore does not bring back a run that ended, and takes
   * no result. False for a tab that is gone, closed or of another kind.
   */
  async setResult(
    tabId: string,
    result: SqlResult,
    options: { storeDocuments?: boolean; operationId: string }
  ): Promise<boolean> {
    // Never a server error's detail; no rows, notices or server message when the profile keeps
    // result data off disk.
    const keep = options.storeDocuments !== false;
    const stored = storedSqlResult(result, keep);
    // A result of a target the tab left stores nothing; the run's mark still goes.
    let dropped = false;
    const written = await this.repository.updateProviderTabRun(tabId, (data) => {
      if (data === null) return { data: null };
      dropped = beforeTargetChange(data, result.requestRevision);
      const mark = markOf(data);
      if (mark?.operationId !== options.operationId) {
        return { data: null, ...(dropped ? {} : { result: stored }) };
      }
      const { [EXECUTION_KEY]: _mark, ...rest } = data;
      return { data: rest, ...(dropped ? {} : { result: stored }) };
    });
    // The session holds what the disk does not: the rows of a withheld copy, or an error's
    // session-only fields in every mode.
    if (written && !dropped && (!keep || hasSessionOnlyFields(result))) {
      rememberProviderResult(tabId, result);
    } else if (!dropped) forgetProviderResult(tabId);
    if (!written) return false;
    const tab = await this.readTab(tabId);
    // The event carries the whole result, the rows the disk did not keep too, and no result
    // of a target the tab left.
    const shown = tab?.type === 'provider-query' && !dropped ? { ...tab, result } : tab;
    broadcastEvent({
      type: 'tab:execute-complete',
      payload: { tabId, operationId: options.operationId, ...(shown ? { tab: shown } : {}) }
    });
    return true;
  }

  /**
   * The end of the run's own mark when its result could not be stored. The tab keeps the result it
   * had; the run's answer carries `_text` to the renderer.
   */
  async setUnsaved(tabId: string, operationId: string, _text: string): Promise<void> {
    try {
      await this.repository.updateProviderTabRun(tabId, (data) => {
        if (data === null || markOf(data)?.operationId !== operationId) return { data: null };
        const { [EXECUTION_KEY]: _mark, ...rest } = data;
        return { data: rest };
      });
    } finally {
      broadcastEvent({ type: 'tab:execute-complete', payload: { tabId, operationId } });
    }
  }

  /**
   * At startup: every mark a stopped sidecar left goes, on a closed tab too, and an open
   * tab whose stored result is not that run's gets an interrupted read. Nothing runs again.
   * The unfinished write receipts settle first, and a write's tab gets the result its receipt
   * holds: committed, rolled back, not sent or unknown, never "Run it again".
   * Answers how many marks it cleared.
   */
  async sweep(): Promise<number> {
    let cleared = 0;
    try {
      const settled = this.receipts?.recoverAfterRestart() ?? [];
      if (settled.length > 0) logger.info({ count: settled.length }, 'Settled lost write receipts');
    } catch (error) {
      logger.warn({ error: serializeError(error) }, 'The lost write receipts were not settled');
    }
    // It never throws, so a failure here leaves MongoDB's sweep to run.
    const marks = await this.repository.providerRunMarks().catch((error: unknown) => {
      logger.warn({ error: serializeError(error) }, 'The provider tab marks could not be read');
      return [];
    });
    for (const { tabId, result } of marks) {
      const stored = result as { operationId?: unknown; version?: unknown } | null;
      const ranBefore = stored?.operationId;
      // A result of a version this build cannot read stays as it is.
      const readable = !stored || stored.version === SQL_RESULT_VERSION;
      try {
        await this.repository.updateProviderTabRun(tabId, (data, open) => {
          const mark = data ? markOf(data) : undefined;
          if (!data || !mark) return { data: null };
          // A row this build cannot read is never written.
          if (decodeProviderTabData(data, tabId).unavailable) return { data: null };
          cleared++;
          const { [EXECUTION_KEY]: _mark, ...rest } = data;
          const interrupted =
            open &&
            readable &&
            typeof mark.operationId === 'string' &&
            ranBefore !== mark.operationId &&
            // A run of a target the tab left is no result of it.
            !beforeTargetChange(data, mark.requestRevision)
              ? (this.recordedResult(mark, rest) ??
                (mark.script === 'write'
                  ? interruptedScriptResult(mark, rest)
                  : interruptedResult(mark, rest)))
              : undefined;
          return { data: rest, ...(interrupted ? { result: interrupted } : {}) };
        });
      } catch (error) {
        // One tab that fails does not keep the others' marks.
        logger.warn({ tabId, error: serializeError(error) }, 'A provider tab mark was not cleared');
      }
    }
    return cleared;
  }

  /** The result a lost write's receipt holds, or undefined for a run with no receipt. */
  private recordedResult(
    mark: { operationId?: unknown; requestRevision?: unknown },
    data: Record<string, unknown>
  ): SqlResult | undefined {
    let receipt: ReturnType<ProviderWriteReceiptsModel['get']> = null;
    try {
      receipt = this.receipts?.get(mark.operationId as string) ?? null;
    } catch (error) {
      logger.warn({ error: serializeError(error) }, 'A lost write receipt could not be read');
    }
    if (!receipt) return undefined;
    const fallback = interruptedResult(mark, data);
    // A receipt of an engine this build does not know: the run reads as interrupted.
    return (
      storedReceiptResult(receipt, {
        resultLimit: fallback.resultLimit,
        ...(fallback.requestRevision === undefined
          ? {}
          : { requestRevision: fallback.requestRevision })
      }) ?? undefined
    );
  }
}

/** The text of a script that can write, which the app's stop interrupted. */
export const INTERRUPTED_SCRIPT_TEXT =
  'The app closed while this script ran. A statement that writes may have committed. Check the database before you run the script again.';

/**
 * The result of a script that can write, which a stopped sidecar left: its
 * statements' receipts name no script, so it says the outcome is not known, and the window offers
 * Inspect database and Copy SQL, never a run again.
 */
function interruptedScriptResult(mark: StoredMark, data: Record<string, unknown>): SqlResult {
  const { payload: _payload, ...base } = interruptedResult(mark, data);
  return {
    ...base,
    error: { code: SCRIPT_WRITE_UNKNOWN, message: INTERRUPTED_SCRIPT_TEXT, retryable: false }
  };
}

/** The text of a read the app's stop interrupted. */
export const INTERRUPTED_TEXT =
  'The app closed while this query ran. Run it again to see the results.';

/** The result of a run a stopped sidecar left: an error, with no rows and no rerun. */
function interruptedResult(
  mark: { operationId?: unknown; startedAt?: unknown; requestRevision?: unknown },
  data: Record<string, unknown>
): SqlResult {
  const limit = data['resultLimit'];
  // The run's own revision when the mark keeps it, else the tab's.
  const revision =
    typeof mark.requestRevision === 'number' ? mark.requestRevision : data['requestRevision'];
  const startedAt = mark.startedAt;
  const operationId = mark.operationId as string;
  const stored = data['providerId'];
  return {
    version: SQL_RESULT_VERSION,
    // The tab's engine; a row with no engine is PostgreSQL's, the first SQL engine.
    providerId: isSqlProviderId(typeof stored === 'string' ? stored : undefined)
      ? (stored as SqlProviderId)
      : DEFAULT_SQL_PROVIDER_ID,
    operationId,
    // The digest of the run is not kept with the mark; the result answers no repeated ID.
    requestDigest: 'interrupted',
    status: 'error',
    // An ISO time only, as the strict schema reads it.
    executedAt:
      typeof startedAt === 'string' &&
      !Number.isNaN(Date.parse(startedAt)) &&
      startedAt.includes('T')
        ? startedAt
        : new Date().toISOString(),
    executionTimeMs: 0,
    connectionTimeMs: 0,
    resultLimit:
      typeof limit === 'number' &&
      Number.isInteger(limit) &&
      limit >= SQL_RESULT_CAP.min &&
      limit <= SQL_RESULT_CAP.max
        ? limit
        : PROVIDER_TAB_RESULT_LIMIT,
    statementClass: 'read',
    ...(typeof revision === 'number' ? { requestRevision: revision } : {}),
    error: { code: QUERY_INTERRUPTED, message: INTERRUPTED_TEXT, retryable: true }
  };
}
