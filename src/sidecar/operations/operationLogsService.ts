/**
 * The one owner of operation log lifecycles: `begin` (idempotent per id), `phase` (step caps) and
 * `finish` (one terminal compare-and-set that merges metadata). Stored text is redacted per
 * provider. Legacy columns stay NULL on new rows.
 */

import type {
  ActivityCounts,
  ActivityOrigin,
  ActivityReason,
  ActivityRenamed,
  ActivityTransfer,
  ActivityWriteOutcome,
  CaptureState,
  SafeActivityTarget
} from '@shared/activity';
import { ACTIVITY_BOUNDS } from '@shared/activity';
import type { CommandRequest } from '@shared/providers/command/commandRequest';
import type { MongoRequest } from '@shared/providers/queryRun';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { WriteReceiptPhase } from '@shared/providers/writeReceipts';
import { redactQueryText } from '@shared/query/queryRedaction';
import { logger, serializeError } from '../platform/logger';
import {
  clickhouseSecrets,
  redactClickhouseText
} from '../providers/clickhouse/statements/clickhouseRedaction';
import {
  commandSecrets,
  redactCommandText,
  withoutEchoedArgs
} from '../providers/command/commandRedaction';
import { redactSqlText } from '../providers/postgresql/contract/postgresqlRedaction';
import { hideSecrets } from '../providers/profile/secretText';
import { boundValuesOf, hideBoundValues } from '../providers/sql/run/sqlBoundValues';
import { RECORDED_ROLLED_BACK_TEXT, recoveredPhase } from '../providers/writes/writeReceiptResult';
import { toActivity } from './activity/activityDecoder';
import type { ActivityRepository, StepResult } from './activity/activityRepository';
import {
  type ActivityCategory,
  type ActivityMetadata,
  type ActivitySource,
  activityIdentitySchema,
  activityMetadataSchema,
  activityStepSchema,
  connectionStageSchema,
  nativeRequestSchema,
  safeActivityTargetSchema,
  truncateUtf8
} from './activity/activitySchema';
import { newLogId } from './activity/logId';
import { withoutFolders } from './activity/transferFacts';
import type { LogChanges } from './logChanges';
import type { OperationLogsRepository } from './operationLogsRepository';

type NativeRequest = MongoRequest | SqlRequest | CommandRequest;

export interface ActivityBegin {
  operationId: string;
  parentOperationId?: string | null;
  providerId: string | null;
  category: ActivityCategory;
  action: string;
  origin: ActivityOrigin;
  source: ActivitySource;
  connectionId: string | null;
  target: SafeActivityTarget;
  /** The native request, stored redacted. Absent for work that has none. */
  request?: NativeRequest;
  /** An administration write's description; stored redacted and bounded. */
  command?: string;
  state?: 'queued' | 'running';
  /**
   * The values the work's error can echo, such as a connection's host, user and password.
   * The owner holds them until `finish`, which hides them in the message.
   */
  secrets?: readonly string[];
  /** Why the work started, such as a reconnect after a lost connection. */
  reason?: ActivityReason;
  /** A reconnect's number, from 1. */
  attempt?: number;
  /** For work that started before its row, in ms; a later time counts as the begin. */
  startedAt?: number;
}

export interface ActivityFinish {
  state: 'success' | 'error' | 'cancelled' | 'unknown' | 'interrupted';
  durationMs: number;
  error?: { code: string; message: string; sqlState?: string; phase?: string };
  counts?: ActivityCounts;
  writeOutcome?: ActivityWriteOutcome;
  /** The captured response, already reduced by the capture settings. */
  response?: unknown;
  /** Why no response is stored: `suppressed` by a setting, or `unavailable`. */
  responseCapture?: Exclude<CaptureState, 'stored'>;
  reason?: ActivityReason;
  /** The target with what the work observed, such as the collection a query read. */
  target?: SafeActivityTarget;
  transfer?: ActivityTransfer;
  /** A rename's new name; each name is cut to the label bound. */
  renamedTo?: ActivityRenamed;
}

export interface ActivityPhase {
  /** A phase name; `activityStepSchema` checks it. */
  phase: string;
  /** Times in ms. */
  startedAt: number;
  finishedAt?: number;
  outcome?: string;
  metadata?: Record<string, unknown>;
}

/** `begin` named an operation ID that a row of another identity holds. */
export class ActivityConflictError extends Error {
  constructor(operationId: string) {
    super(`Operation ${operationId} already has a log row of another kind.`);
    this.name = 'ActivityConflictError';
  }
}

const IDENTITY_COLUMNS = ['providerId', 'category', 'action', 'origin', 'source'] as const;

const EMPTY_METADATA: ActivityMetadata = {
  version: 1,
  capture: { request: 'unavailable', response: 'unavailable' }
};

function boundedTarget(target: SafeActivityTarget): { target: SafeActivityTarget; cut: boolean } {
  if (target.label === undefined) return { target, cut: false };
  const { text, truncated } = truncateUtf8(target.label, ACTIVITY_BOUNDS.labelBytes);
  return { target: { ...target, label: text } as SafeActivityTarget, cut: truncated };
}

/** Redacted text; parameters keep name and type, never the value. */
function storedRequest(request: NativeRequest): NativeRequest {
  if (request.kind === 'command') {
    return { ...request, text: redactCommandText(request.providerId, request.text) };
  }
  if (request.kind === 'sql') {
    return {
      ...request,
      text:
        request.providerId === 'clickhouse'
          ? redactClickhouseText(request.text)
          : redactSqlText(request.text),
      parameters: request.parameters.map((parameter) => ({
        ...(parameter.name == null ? {} : { name: parameter.name }),
        typeOid: parameter.typeOid,
        text: null
      }))
    };
  }
  return { ...request, text: redactQueryText(request.text) };
}

/** The most operations whose request secrets the service holds until they finish. */
const SECRETS_HELD = 1000;

/**
 * A redacted, bounded message; ClickHouse's echo of the statement is hidden by the known values.
 */
function storedMessage(
  message: string,
  providerId?: string | null,
  secrets?: string[],
  values: readonly string[] = []
) {
  // The run's bound values first, so a value a server error quotes never stays.
  // Redis's echo of a command's arguments goes first: its cut form escapes `hideSecrets`.
  const redacted = redactSqlText(
    redactQueryText(hideSecrets(hideBoundValues(withoutEchoedArgs(message), values), secrets ?? []))
  );
  return truncateUtf8(
    withoutFolders(
      providerId === 'clickhouse' && secrets === undefined
        ? redactClickhouseText(redacted)
        : redacted
    ),
    ACTIVITY_BOUNDS.messageBytes
  );
}

/**
 * A transfer's facts with the file name and the destination's label cut to the label bound:
 * a long name is cut and flagged, never refused, so the end is stored.
 */
function boundedTransfer(transfer: ActivityTransfer): { transfer: ActivityTransfer; cut: boolean } {
  const fileName =
    transfer.fileName === undefined
      ? undefined
      : truncateUtf8(transfer.fileName, ACTIVITY_BOUNDS.labelBytes);
  const label =
    transfer.destination?.label === undefined
      ? undefined
      : truncateUtf8(transfer.destination.label, ACTIVITY_BOUNDS.labelBytes);
  return {
    transfer: {
      ...transfer,
      ...(fileName ? { fileName: fileName.text } : {}),
      ...(transfer.destination && label
        ? { destination: { ...transfer.destination, label: label.text } }
        : {})
    },
    cut: fileName?.truncated === true || label?.truncated === true
  };
}

/** A rename's new names cut to the label bound, as a target's label is. */
function boundedRenamed(renamed: ActivityRenamed): { renamedTo: ActivityRenamed; cut: boolean } {
  const database =
    renamed.database === undefined
      ? undefined
      : truncateUtf8(renamed.database, ACTIVITY_BOUNDS.labelBytes);
  const collection =
    renamed.collection === undefined
      ? undefined
      : truncateUtf8(renamed.collection, ACTIVITY_BOUNDS.labelBytes);
  return {
    renamedTo: {
      ...(database ? { database: database.text } : {}),
      ...(collection ? { collection: collection.text } : {})
    },
    cut: database?.truncated === true || collection?.truncated === true
  };
}

/** The stored metadata, or undefined when it does not decode (another version, or corrupt). */
const decodedMetadata = (stored: string | null): ActivityMetadata | undefined => {
  try {
    const parsed = activityMetadataSchema.safeParse(JSON.parse(stored ?? 'null'));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

const parseMetadata = (stored: string | null): ActivityMetadata =>
  decodedMetadata(stored) ?? EMPTY_METADATA;

export class OperationLogsService {
  private activity: ActivityRepository;
  private logs: Pick<OperationLogsRepository, 'capResponse' | 'cleanupOldEntries'>;
  private now: () => Date;
  /** The secret values of each running ClickHouse operation's request, for its error. */
  private secrets = new Map<string, string[]>();
  /** The bound values of each running operation, until it finishes. */
  private values = new Map<string, string[]>();
  /** The `operationLogs:changed` event of each write; none in a test. */
  private changes: Pick<LogChanges, 'changed'> | null = null;
  constructor(
    activity: ActivityRepository,
    logs: Pick<OperationLogsRepository, 'capResponse' | 'cleanupOldEntries'>,
    now: () => Date = () => new Date()
  ) {
    this.activity = activity;
    this.logs = logs;
    this.now = now;
  }

  /** Sends `operationLogs:changed` for each row this owner writes from now. */
  watch(changes: Pick<LogChanges, 'changed'>): void {
    this.changes = changes;
  }

  /** Records the start of an operation and answers its log ID. */
  begin(input: ActivityBegin): { logId: string } {
    const identity = activityIdentitySchema.parse({
      operationId: input.operationId,
      parentOperationId: input.parentOperationId ?? null,
      providerId: input.providerId,
      category: input.category,
      action: input.action,
      origin: input.origin,
      source: input.source,
      connectionId: input.connectionId
    });
    const { target, cut } = boundedTarget(input.target);
    safeActivityTargetSchema.parse(target);
    const request =
      input.request === undefined
        ? undefined
        : nativeRequestSchema.parse(storedRequest(input.request));
    // A request the tokenizer cannot read has no known secrets: its error takes the SQL rules. A
    // command's arguments are its secrets, because a server can echo them.
    // A connection's own secrets come from its opener.
    const secrets =
      input.request?.providerId === 'clickhouse'
        ? clickhouseSecrets(input.request.text)
        : input.request?.kind === 'command'
          ? commandSecrets(input.request.providerId, input.request.text)
          : input.secrets
            ? [...input.secrets]
            : null;
    if (secrets) {
      // The oldest go first: a row that never finishes does not hold its secrets for ever.
      if (this.secrets.size >= SECRETS_HELD) {
        this.secrets.delete(this.secrets.keys().next().value as string);
      }
      this.secrets.set(input.operationId, secrets);
    }
    // The run's bound values, both engines: the finish hides them in its message.
    const values =
      input.request && input.request.kind === 'sql' ? boundValuesOf(input.request.parameters) : [];
    if (values.length > 0) {
      if (this.values.size >= SECRETS_HELD) {
        this.values.delete(this.values.keys().next().value as string);
      }
      this.values.set(input.operationId, values);
    }
    const command =
      input.command === undefined
        ? undefined
        : truncateUtf8(redactQueryText(input.command), ACTIVITY_BOUNDS.messageBytes).text;
    const metadata: ActivityMetadata = activityMetadataSchema.parse({
      version: 1,
      capture: { request: request ? 'stored' : 'unavailable', response: 'unavailable' },
      ...(command === undefined ? {} : { command }),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(cut ? { truncated: { label: true } } : {})
    });
    // `created_at` is the start: the row exists from then on, and the lists order by it.
    const now = this.now();
    const startedAt =
      input.startedAt === undefined || input.startedAt >= now.getTime()
        ? now
        : new Date(input.startedAt);
    const { row, inserted } = this.activity.insertOrGet(newLogId(now.getTime()), {
      operationId: identity.operationId,
      parentOperationId: identity.parentOperationId,
      activityVersion: 1,
      providerId: identity.providerId,
      category: identity.category,
      action: identity.action,
      origin: identity.origin,
      source: identity.source,
      connectionId: identity.connectionId,
      targetSnapshot: JSON.stringify(target),
      providerRequest: request ? JSON.stringify(request) : null,
      status: input.state ?? 'running',
      startedAt,
      createdAt: startedAt,
      activityMetadata: JSON.stringify(metadata)
    });
    if (!inserted) {
      const stored = toActivity(row).targetSnapshot;
      const same =
        IDENTITY_COLUMNS.every((column) => row[column] === identity[column]) &&
        row.parentOperationId === identity.parentOperationId &&
        row.activityVersion === 1 &&
        stored.kind === target.kind &&
        (target.kind !== 'saved' ||
          (stored.kind === 'saved' &&
            stored.profileId === target.profileId &&
            identity.connectionId === stored.profileId)) &&
        (target.kind !== 'unsaved-test' ||
          (stored.kind === 'unsaved-test' && stored.providerId === target.providerId));
      if (!same) throw new ActivityConflictError(input.operationId);
    }
    this.changes?.changed(input.operationId);
    return { logId: row.id };
  }

  /**
   * Marks a running row as one that sent a call that may write, before the call goes out. Only a
   * run with no write receipt needs it: MongoDB's. A failure is logged and changes nothing else.
   */
  markWriteSent(operationId: string): void {
    try {
      const marked = this.activity.mergeActiveMetadata(operationId, (stored) =>
        JSON.stringify(activityMetadataSchema.parse({ ...parseMetadata(stored), writeSent: true }))
      );
      if (marked) this.changes?.changed(operationId);
    } catch (error) {
      logger.warn({ operationId, error: serializeError(error) }, 'The sent write was not recorded');
    }
  }

  /**
   * End rows a stopped sidecar left running as `interrupted` (`restart`). A write ends as its
   * receipt says. Returns how many.
   */
  interruptActive(writeOutcomeOf?: (operationId: string) => ActivityWriteOutcome | null): number {
    const finishedAt = this.now();
    // A receipt answers first. A row with none that sent a write may have saved it.
    const outcomeOf = (operationId: string | null, stored: string | null) =>
      (operationId === null ? null : (writeOutcomeOf?.(operationId) ?? null)) ??
      (decodedMetadata(stored)?.writeSent ? 'unknown' : null);
    return this.activity.endAllActive(
      (operationId, stored) => {
        const writeOutcome = outcomeOf(operationId, stored);
        return {
          status: stateOfLostRun(writeOutcome),
          durationMs: null,
          finishedAt,
          // A write the receipt says rolled back is an error with words.
          error: writeOutcome === 'rolled-back' ? RECORDED_ROLLED_BACK_TEXT : null
        };
      },
      (stored, operationId) => {
        const decoded = decodedMetadata(stored);
        if (!decoded && stored !== null) return stored;
        const writeOutcome = outcomeOf(operationId, stored);
        return JSON.stringify(
          activityMetadataSchema.parse({
            ...(decoded ?? EMPTY_METADATA),
            reason: 'restart',
            ...(writeOutcome ? { writeOutcome } : {})
          })
        );
      }
    );
  }

  /** Records one observed phase. Past the caps, or with no row, it stores nothing. */
  phase(operationId: string, step: ActivityPhase): StepResult {
    const checked = activityStepSchema.parse({
      phase: step.phase,
      startedAt: step.startedAt,
      ...(step.finishedAt === undefined ? {} : { finishedAt: step.finishedAt }),
      ...(step.outcome === undefined ? {} : { outcome: step.outcome }),
      ...(step.metadata === undefined ? {} : { metadata: step.metadata })
    });
    const result = this.activity.insertStep(
      operationId,
      {
        phase: checked.phase,
        startedAt: checked.startedAt,
        finishedAt: checked.finishedAt ?? null,
        outcome: checked.outcome ?? null,
        metadata: checked.metadata === undefined ? null : JSON.stringify(checked.metadata)
      },
      (stored) => JSON.stringify({ ...parseMetadata(stored), stepsTruncated: true })
    );
    if (result === 'no-parent') {
      logger.warn({ operationId }, 'A log phase had no log row; it was not stored');
    } else this.changes?.changed(operationId);
    return result;
  }

  /**
   * Records the end of an operation once. False when the row is already terminal or missing:
   * the first end stands.
   */
  async finish(operationId: string, finish: ActivityFinish): Promise<boolean> {
    // The held values go first, so no check below can keep them.
    const secrets = this.secrets.get(operationId);
    this.secrets.delete(operationId);
    const values = this.values.get(operationId) ?? [];
    this.values.delete(operationId);
    const row = this.activity.findByOperationId(operationId);
    if (!row) return false;
    const input = row.category === 'connection' ? knownStage(operationId, finish) : finish;
    const message =
      input.error === undefined
        ? undefined
        : storedMessage(input.error.message, row.providerId, secrets, values);
    const refined = input.target === undefined ? undefined : boundedTarget(input.target);
    const transfer = input.transfer === undefined ? undefined : boundedTransfer(input.transfer);
    const renamed = input.renamedTo === undefined ? undefined : boundedRenamed(input.renamedTo);
    if (refined) safeActivityTargetSchema.parse(refined.target);
    const response =
      input.response === undefined ? undefined : await this.logs.capResponse(input.response);
    // The metadata is merged with the row's own inside the compare-and-set: a phase
    // that marked `stepsTruncated` during the await above keeps its mark.
    const merge = (stored: string | null): string => {
      const base = parseMetadata(stored);
      return JSON.stringify(
        activityMetadataSchema.parse({
          ...base,
          capture: {
            request: base.capture.request,
            response: response !== undefined ? 'stored' : (input.responseCapture ?? 'unavailable')
          },
          ...(input.counts ? { counts: input.counts } : {}),
          ...(input.error
            ? {
                error: {
                  code: input.error.code,
                  ...(input.error.sqlState ? { sqlState: input.error.sqlState } : {}),
                  ...(input.error.phase ? { phase: input.error.phase } : {})
                }
              }
            : {}),
          ...(input.writeOutcome ? { writeOutcome: input.writeOutcome } : {}),
          ...(input.reason ? { reason: input.reason } : {}),
          ...(transfer ? { transfer: transfer.transfer } : {}),
          ...(renamed ? { renamedTo: renamed.renamedTo } : {}),
          ...(message?.truncated || refined?.cut || transfer?.cut || renamed?.cut || base.truncated
            ? {
                truncated: {
                  ...base.truncated,
                  ...(message?.truncated ? { message: true as const } : {}),
                  ...(refined?.cut || transfer?.cut || renamed?.cut ? { label: true as const } : {})
                }
              }
            : {})
        })
      );
    };
    const changed = this.activity.finishIfActive(
      operationId,
      {
        status: input.state,
        durationMs: Math.max(0, Math.round(input.durationMs)),
        finishedAt: this.now(),
        error: message?.text ?? null,
        ...(response === undefined ? {} : { queryResponse: response }),
        ...(refined ? { targetSnapshot: JSON.stringify(refined.target) } : {})
      },
      merge
    );
    if (changed) {
      this.changes?.changed(operationId, true);
      await this.logs.cleanupOldEntries();
    }
    return changed;
  }
}

/** A stage outside the list ends `unknown` with a warning, never left running. */
function knownStage(operationId: string, input: ActivityFinish): ActivityFinish {
  const phase = input.error?.phase;
  if (!input.error || phase === undefined || connectionStageSchema.safeParse(phase).success) {
    return input;
  }
  logger.warn({ operationId, phase }, 'A connection log row named a stage outside the list');
  return { ...input, error: { ...input.error, phase: 'unknown' } };
}

/** The state a log row a stopped sidecar left ends in: a write's from its receipt. */
function stateOfLostRun(writeOutcome: ActivityWriteOutcome | null): ActivityFinish['state'] {
  if (writeOutcome === 'committed') return 'success';
  if (writeOutcome === 'rolled-back') return 'error';
  if (writeOutcome === 'unknown') return 'unknown';
  return 'interrupted';
}

/**
 * The startup sweep: a log row still active is work of a sidecar that
 * stopped, and it ends `interrupted`. A failure is logged; the app starts all the same.
 */
export function endInterruptedLogs(
  owner: Pick<OperationLogsService, 'interruptActive'>,
  receipts?: { get(operationId: string): { phase: WriteReceiptPhase } | null }
): void {
  try {
    // An unfinished receipt reads as the recovery table says.
    const count = owner.interruptActive(
      receipts &&
        ((operationId) => {
          // A receipt that cannot be read leaves its row interrupted, and the other rows end too.
          try {
            const receipt = receipts.get(operationId);
            return receipt ? recoveredPhase(receipt.phase) : null;
          } catch {
            return null;
          }
        })
    );
    if (count > 0) logger.info({ count }, 'Ended interrupted operation logs');
  } catch (error) {
    logger.warn({ error: serializeError(error) }, 'Failed to end interrupted operation logs');
  }
}
