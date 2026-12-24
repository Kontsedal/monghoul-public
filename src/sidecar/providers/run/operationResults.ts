import {
  ROW_CHANGES_COMMAND,
  TABLE_IMPORT_COMMAND
} from '@shared/providers/postgresql/postgresqlEdit';
import { PROVIDER_TAB_RESULT_LIMIT } from '@shared/providers/providerTab';
import { MONGODB_PROVIDER_ID, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { RESULT_API_VERSION, type ResultEnvelope } from '@shared/providers/resultEnvelope';
import { isSqlProviderId, type SqlProviderId } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { restoreResultDocuments } from '@shared/query/queryResultStorage';
import type { QueryResult } from '@shared/types';
import type { ProviderTabRuns } from '../../workspace/tabs/providerTabRuns';
import type { RedisTabRuns } from '../../workspace/tabs/redisTabRuns';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { projectRedisResult, projectResult, projectSqlResult } from '../assistant/resultProjection';
import { assistantRedisResult } from '../redis/assistant/redisAssistantResult';
import { redisReceiptResult } from '../redis/run/redisReceiptResult';
import { storedSqlResult } from '../sql/run/sqlResultSchema';
import { scrubSqliteResult } from '../sqlite/run/sqlitePathGuard';
import type { ProviderWriteReceiptsModel } from '../writes/providerWriteReceiptsModel';
import { storedReceiptResult } from '../writes/writeReceiptResult';
import type { CoordinatedOutcome, QueryRunCoordinator } from './queryRunCoordinator';

/**
 * An operation's own result by id, never a later one in the same tab: the kept outcome, else the
 * tab's copy, else a write's durable receipt, else `expired`. It never runs or writes anything. The
 * answer names its target, so the MCP tool checks scope first.
 */

interface ResultTarget {
  connectionId: string;
  database?: string;
  /** Absent for a provider tab's stored result, which does not keep it. */
  configRevision?: number;
  tabId?: string;
}

/** How a run ended, when its outcome is still kept. */
type ReadStatus = Extract<CoordinatedOutcome, { state: 'completed' }>['status'] | 'rejected';

interface AvailableBase {
  kind: 'available';
  operationId: string;
  target: ResultTarget;
  /** `expired` is a write's receipt: its outcome, with no rows. */
  payloadAvailability: 'live' | 'stored' | 'suppressed' | 'expired';
  /** How the run ended: its kept outcome, or what its stored result says. */
  status?: ReadStatus;
  /** No `executedDigest` for a user-edited write: it can hold the user's values. */
  receipt?: { submittedDigest: string; executedDigest?: string; modifiedByUser: boolean };
}

/** A result to read. `result` is absent when `suppressed`. */
export type AvailableRead = AvailableBase &
  (
    | { providerId: typeof MONGODB_PROVIDER_ID; result?: QueryResult }
    | { providerId: SqlProviderId; result?: SqlResult }
    | { providerId: typeof REDIS_PROVIDER_ID; result?: RedisResult }
  );

type OperationResultRead =
  /** In flight; `target` is the run's own, for the scope check. */
  | { kind: 'running'; operationId: string; target?: ResultTarget }
  /** A query review waits for the user: nothing runs under its ID yet. */
  | { kind: 'awaiting-review'; operationId: string }
  /** An ID this process never admitted and no tab holds: nothing to say about it. */
  | { kind: 'unknown'; operationId: string }
  /** Admitted once, and nothing holds its result any more. */
  | { kind: 'expired'; operationId: string }
  | AvailableRead;

/** The reads an envelope can describe. */
type EnvelopeRead = Extract<OperationResultRead, { kind: 'available' | 'expired' }>;

/** The text an assistant reads in place of the error of a run that bound a value. */
export const BOUND_ERROR_TEXT =
  'The server refused the statement. Its message can quote a query parameter value, so only the app shows it.';

/**
 * A run that bound values gets a fixed error with no detail, hint or constraint, which could quote
 * them.
 */
export function assistantResult(result: SqlResult): SqlResult {
  // Rows of an open transaction are not the database's yet.
  if (result.inTransaction) {
    const withheld = storedSqlResult(result, false);
    if (!result.boundValues) return withheld;
    const { inTransaction: _inTransaction, ...plain } = withheld;
    return { ...assistantResult(plain), inTransaction: true };
  }
  if (!result.boundValues) return result;
  // The request digest holds the values too: a short one can be found by trial.
  const hidden: SqlResult = {
    ...result,
    requestDigest: '',
    ...(result.script
      ? {
          script: {
            steps: result.script.steps.map((step) =>
              step.error ? { ...step, error: { ...step.error, message: BOUND_ERROR_TEXT } } : step
            ),
            results: result.script.results.map((kept) =>
              assistantResult({ ...kept, boundValues: true })
            )
          }
        }
      : {})
  };
  if (!result.error) return hidden;
  const { detail: _detail, hint: _hint, constraint: _constraint, ...error } = result.error;
  return { ...hidden, error: { ...error, message: BOUND_ERROR_TEXT } };
}

/** The failure text of a read's result: MongoDB's error text, or a SQL engine's safe message. */
export function resultErrorText(read: AvailableRead): string | undefined {
  if (read.providerId !== MONGODB_PROVIDER_ID) return read.result?.error?.message;
  return read.result?.error;
}

/** How a settled run ended, for an answer that names its outcome. */
export function resultOutcome(read: AvailableRead): 'success' | 'error' | 'cancelled' | 'unknown' {
  if (read.status !== undefined && read.status !== 'rejected') return read.status;
  return resultErrorText(read) === undefined ? 'success' : 'error';
}

export interface OperationResults {
  read(operationId: string): Promise<OperationResultRead>;
  /** Where a run ran, for the MCP scope check, while it runs or is kept. */
  targetOf(operationId: string): ResultTarget | undefined;
  /** The v2 envelope within the MCP budget; a running or unknown operation has none. */
  envelope(read: EnvelopeRead, budget?: number): ResultEnvelope;
}

type StoredReceipt = ReturnType<ProviderWriteReceiptsModel['get']>;

/**
 * Requester and edit from a write's receipt; none for a user's own write. A user-edited write keeps
 * no executed digest. The receipt's own `requestDigest` is another encoding and is never shown.
 */
function identityOf(receipt: StoredReceipt | undefined): Pick<AvailableBase, 'receipt'> {
  if (!receipt || receipt.requesterId === 'user') return {};
  return {
    receipt: {
      submittedDigest: receipt.submittedDigest,
      ...(receipt.modifiedByUser ? {} : { executedDigest: receipt.submittedDigest }),
      modifiedByUser: receipt.modifiedByUser
    }
  };
}

function resultTarget(target: {
  connectionId: string;
  database?: string;
  configRevision?: number;
  tabId?: string;
}): ResultTarget {
  return {
    connectionId: target.connectionId,
    ...(target.database === undefined ? {} : { database: target.database }),
    ...(target.configRevision === undefined ? {} : { configRevision: target.configRevision }),
    ...(target.tabId === undefined ? {} : { tabId: target.tabId })
  };
}

export function createOperationResults(deps: {
  queryRunCoordinator: Pick<QueryRunCoordinator, 'registry' | 'runningTarget'>;
  workspaceModel: Pick<WorkspaceModel, 'findResultOfOperation'> & {
    providerTabRuns: Pick<ProviderTabRuns, 'heldResult'>;
    /** A console's stored result; absent in a test with no Redis. */
    redisTabRuns?: Pick<RedisTabRuns, 'heldResult'>;
  };
  /** The write receipts; absent: no write answers from its receipt. */
  writeReceipts?: Pick<ProviderWriteReceiptsModel, 'get'>;
  /** A SQLite profile's file path, which only scrubs a result; absent: none. */
  sqlitePathOf?: (connectionId: string) => Promise<string | null>;
}): OperationResults {
  /** The read, with a SQLite result scrubbed of the file's path. */
  async function read(operationId: string): Promise<OperationResultRead> {
    const found = await readResult(operationId);
    if (found.kind !== 'available' || found.providerId !== 'sqlite' || !deps.sqlitePathOf) {
      return found;
    }
    const path = await deps.sqlitePathOf(found.target.connectionId).catch(() => null);
    return found.result === undefined
      ? found
      : { ...found, result: scrubSqliteResult(found.result, path) };
  }

  async function readResult(operationId: string): Promise<OperationResultRead> {
    const kept = deps.queryRunCoordinator.registry.lookup(operationId);
    if (kept.kind === 'active') {
      const running = deps.queryRunCoordinator.runningTarget(operationId);
      return {
        kind: 'running',
        operationId,
        ...(running === undefined ? {} : { target: resultTarget(running) })
      };
    }
    if (kept.kind === 'pending') return { kind: 'awaiting-review', operationId };
    if (kept.kind === 'settled') {
      const providerId = kept.outcome.target.providerId;
      const status: ReadStatus =
        kept.outcome.state === 'completed' ? kept.outcome.status : 'rejected';
      const base = {
        kind: 'available',
        operationId,
        target: resultTarget(kept.outcome.target),
        payloadAvailability: 'live',
        status
      } as const;
      if (providerId === MONGODB_PROVIDER_ID) {
        return { ...base, providerId, result: (kept.outcome as CoordinatedOutcome).result };
      }
      if (isSqlProviderId(providerId)) {
        const result = kept.outcome.result as SqlResult;
        // Grid and import batches hold the user's values: only the outcome answers.
        if (result.command === ROW_CHANGES_COMMAND || result.command === TABLE_IMPORT_COMMAND) {
          return { ...base, providerId, payloadAvailability: 'suppressed' };
        }
        return { ...base, providerId, result: assistantResult(result) };
      }
      // No request digest and no password hash.
      if (providerId === REDIS_PROVIDER_ID) {
        const result = kept.outcome.result as RedisResult | undefined;
        return {
          ...base,
          providerId,
          ...(result === undefined ? {} : { result: assistantRedisResult(result) }),
          ...identityOf(deps.writeReceipts?.get(operationId))
        };
      }
      return { kind: 'unknown', operationId };
    }

    const held = await deps.workspaceModel.findResultOfOperation(operationId);
    if (held) {
      const target = resultTarget(held);
      const providerId = MONGODB_PROVIDER_ID;
      if (held.session) {
        return {
          kind: 'available',
          operationId,
          providerId,
          target,
          payloadAvailability: 'live',
          result: restoreResultDocuments(held.stored, held.session)
        };
      }
      if (held.stored.documentsWithheld) {
        return {
          kind: 'available',
          operationId,
          providerId,
          target,
          payloadAvailability: 'suppressed'
        };
      }
      return {
        kind: 'available',
        operationId,
        providerId,
        target,
        payloadAvailability: 'stored',
        result: held.stored
      };
    }
    // A write's receipt names who sent what, and the edit, wherever its result is.
    const receipt = deps.writeReceipts?.get(operationId);
    const identity = identityOf(receipt);
    // A profile that keeps no result data stored none of the reply.
    const heldRedis = await deps.workspaceModel.redisTabRuns?.heldResult(operationId);
    if (heldRedis) {
      const target = {
        providerId: REDIS_PROVIDER_ID,
        connectionId: heldRedis.connectionId,
        database: heldRedis.database
      };
      if (heldRedis.result.rowsWithheld) {
        return {
          kind: 'available',
          operationId,
          providerId: REDIS_PROVIDER_ID,
          target,
          payloadAvailability: 'suppressed',
          status: heldRedis.result.status,
          ...identity
        };
      }
      return {
        kind: 'available',
        operationId,
        providerId: REDIS_PROVIDER_ID,
        target,
        payloadAvailability: 'stored',
        status: heldRedis.result.status,
        result: assistantRedisResult(heldRedis.result),
        ...identity
      };
    }
    const heldSql = await deps.workspaceModel.providerTabRuns.heldResult(operationId);
    // No digest of the user's values goes to an assistant: a short value can be found by trial.
    const userValues =
      receipt !== null &&
      receipt !== undefined &&
      (receipt.requesterId === 'user' || receipt.modifiedByUser);
    // The restart sweep rebuilds a lost write's result from its receipt.
    const shownSql = (result: SqlResult) =>
      assistantResult(userValues ? { ...result, requestDigest: '' } : result);
    // A write whose profile is gone answers nothing.
    const orphanWrite = receipt?.connectionId === null;
    if (heldSql && !orphanWrite) {
      const target = resultTarget(heldSql);
      // A withheld copy still says how the run ended, with no rows.
      if (heldSql.result.rowsWithheld) {
        return {
          kind: 'available',
          operationId,
          providerId: heldSql.result.providerId,
          target,
          payloadAvailability: 'suppressed',
          status: heldSql.result.status,
          ...identity
        };
      }
      return {
        kind: 'available',
        operationId,
        providerId: heldSql.result.providerId,
        target,
        payloadAvailability: heldSql.session ? 'live' : 'stored',
        status: heldSql.result.status,
        result: shownSql(heldSql.result),
        ...identity
      };
    }
    // A receipt outlives the outcome, the tab and a restart, but answers nothing for a deleted
    // profile or unknown engine. Redis reads as its own result.
    if (receipt && receipt.connectionId !== null && receipt.providerId === REDIS_PROVIDER_ID) {
      const result = assistantRedisResult(redisReceiptResult(receipt));
      return {
        kind: 'available',
        operationId,
        providerId: REDIS_PROVIDER_ID,
        target: { connectionId: receipt.targetConnectionId, database: receipt.targetDatabase },
        payloadAvailability: 'expired',
        status: result.status,
        result,
        ...identity
      };
    }
    const stored =
      receipt && receipt.connectionId !== null
        ? storedReceiptResult(receipt, { resultLimit: PROVIDER_TAB_RESULT_LIMIT })
        : null;
    // A user's own or edited write keeps no digest of its values here either.
    const result = stored ? shownSql(stored) : stored;
    if (receipt && result) {
      return {
        kind: 'available',
        operationId,
        providerId: result.providerId,
        target: { connectionId: receipt.targetConnectionId, database: receipt.targetDatabase },
        // The outcome outlives the rows: they are gone, never empty.
        payloadAvailability: 'expired',
        status: result.status,
        result,
        ...identity
      };
    }
    return kept.kind === 'expired'
      ? { kind: 'expired', operationId }
      : { kind: 'unknown', operationId };
  }

  function targetOf(operationId: string): ResultTarget | undefined {
    const kept = deps.queryRunCoordinator.registry.lookup(operationId);
    const target =
      kept.kind === 'active'
        ? deps.queryRunCoordinator.runningTarget(operationId)
        : kept.kind === 'settled'
          ? kept.outcome.target
          : undefined;
    return target === undefined ? undefined : resultTarget(target);
  }

  function envelope(view: EnvelopeRead, budget?: number): ResultEnvelope {
    const base = { apiVersion: RESULT_API_VERSION, operationId: view.operationId };
    if (view.kind !== 'available') {
      return projectResult({ ...base, payloadAvailability: 'expired' }, undefined, budget);
    }
    const shown = {
      ...base,
      providerId: view.providerId,
      payloadAvailability: view.payloadAvailability
    };
    if (view.providerId === MONGODB_PROVIDER_ID) return projectResult(shown, view.result, budget);
    if (view.providerId === REDIS_PROVIDER_ID) {
      return projectRedisResult(shown, view.result, budget);
    }
    return projectSqlResult(shown, view.result, budget);
  }

  return { read, targetOf, envelope };
}
