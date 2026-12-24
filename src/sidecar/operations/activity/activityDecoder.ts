/**
 * Reads a stored `operation_logs` row as an `OperationActivity`. Nothing here writes: a row reads
 * the same way every time.
 *
 * - A legacy row (`activity_version` NULL) was written before 2.1 by the MongoDB app. Its
 *   category and action come from `operation_type`, its target from the stored names, and its
 *   times from `created_at` (the finish) and `duration_ms`. Its source is `legacy`.
 * - A version 1 row decodes its target and metadata through the strict schemas.
 * - Any other version, or a payload that does not decode, reads as a record whose detail is
 *   unavailable, with the columns that still read. The stored row stays as it is.
 */
import type {
  ActivityRenamed,
  ActivityState,
  OperationActivity,
  SafeActivityTarget
} from '@shared/activity';
import { ACTIVITY_BOUNDS } from '@shared/activity';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { OperationLog } from '../../platform/storage/schema';
import { activityMetadataSchema, safeActivityTargetSchema, truncateUtf8 } from './activitySchema';

/** The category and action of each legacy `operation_type`. */
export const LEGACY_KINDS = {
  query: ['query', 'execute'],
  export: ['transfer', 'export'],
  import: ['transfer', 'import'],
  copy: ['transfer', 'copy'],
  rename: ['administration', 'rename'],
  delete: ['administration', 'drop'],
  create: ['administration', 'create'],
  other: ['administration', 'other']
} as const;

/** The source a legacy row reads with: v1 did not record one. */
const LEGACY_SOURCE = 'legacy';

/** The target of a record whose target does not decode. */
const UNAVAILABLE_TARGET: SafeActivityTarget = { kind: 'app', version: 1, label: 'Unavailable' };

const iso = (value: Date | null | undefined): string | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;

function summaryOf(category: string, action: string, target: SafeActivityTarget): string {
  const label = target.label ? `: ${target.label}` : '';
  return truncateUtf8(`${category}.${action}${label}`, ACTIVITY_BOUNDS.messageBytes).text;
}

const parseJson = (text: string | null): unknown => {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return Symbol.for('unparsable');
  }
};

/**
 * The new name of a legacy rename: 1.x stored a collection rename's answer under
 * `result` and a database rename's name at the top. A name that is not text is left out.
 */
function legacyRenamed(metadata: unknown): ActivityRenamed | undefined {
  if (typeof metadata !== 'object' || metadata === null) return undefined;
  const record = metadata as Record<string, unknown>;
  const result =
    typeof record['result'] === 'object' && record['result'] !== null
      ? (record['result'] as Record<string, unknown>)
      : {};
  const text = (value: unknown) =>
    typeof value === 'string' && value.length > 0
      ? truncateUtf8(value, ACTIVITY_BOUNDS.labelBytes).text
      : undefined;
  const database = text(result['newDbName']) ?? text(record['newDbName']);
  const collection = text(result['newCollectionName']);
  if (database === undefined && collection === undefined) return undefined;
  return {
    ...(database === undefined ? {} : { database }),
    ...(collection === undefined ? {} : { collection })
  };
}

function legacyActivity(row: OperationLog): OperationActivity {
  const kind = row.operationType === null ? undefined : LEGACY_KINDS[row.operationType];
  const [category, action] = kind ?? ['unknown', 'unknown'];
  const native =
    row.dbName || row.collectionName
      ? {
          providerId: 'mongodb' as const,
          ...(row.dbName ? { database: row.dbName } : {}),
          ...(row.collectionName ? { collection: row.collectionName } : {})
        }
      : undefined;
  const target: SafeActivityTarget = {
    kind: 'saved',
    version: 1,
    profileId: row.connectionId,
    label: truncateUtf8(row.connectionName ?? '', ACTIVITY_BOUNDS.labelBytes).text,
    ...(native ? { native } : {})
  };
  const finishedAt = row.createdAt;
  // A legacy message had no bound; the read applies the activity bound.
  const message =
    row.error === null ? undefined : truncateUtf8(row.error, ACTIVITY_BOUNDS.messageBytes);
  const startedAt = new Date(finishedAt.getTime() - (row.durationMs ?? 0));
  const documentCount = (row.resultMetadata as { documentCount?: unknown } | null)?.documentCount;
  const renamedTo = row.operationType === 'rename' ? legacyRenamed(row.resultMetadata) : undefined;
  return {
    version: 1,
    logId: row.id,
    operationId: row.id,
    parentOperationId: null,
    providerId: MONGODB_PROVIDER_ID,
    category,
    action,
    origin: row.origin ?? 'user',
    source: row.origin === 'mcp' ? 'mcp' : LEGACY_SOURCE,
    connectionId: row.connectionId,
    targetSnapshot: target,
    state: row.status,
    startedAt: iso(startedAt) ?? '',
    finishedAt: iso(finishedAt),
    durationMs: row.durationMs,
    summary: summaryOf(category, action, target),
    ...(message?.text ? { error: { code: 'OPERATION_FAILED', message: message.text } } : {}),
    ...(message?.truncated ? { truncated: { message: true } } : {}),
    ...(Number.isSafeInteger(documentCount) && (documentCount as number) >= 0
      ? { counts: { returned: String(documentCount) } }
      : {}),
    capture: {
      request: row.queryCode ? 'stored' : 'unavailable',
      response: row.queryResponse != null ? 'stored' : 'unavailable'
    },
    ...(renamedTo ? { renamedTo } : {}),
    ...(kind ? {} : { detailUnavailable: true })
  };
}

function canonicalActivity(row: OperationLog): OperationActivity {
  const target = safeActivityTargetSchema.safeParse(parseJson(row.targetSnapshot));
  const metadata = activityMetadataSchema.safeParse(parseJson(row.activityMetadata));
  const known = row.activityVersion === 1 && target.success && metadata.success;
  const snapshot = target.success ? target.data : UNAVAILABLE_TARGET;
  const meta = metadata.success ? metadata.data : undefined;
  const category = row.category ?? 'unknown';
  const action = row.action ?? 'unknown';
  return {
    version: 1,
    logId: row.id,
    operationId: row.operationId ?? row.id,
    parentOperationId: row.parentOperationId,
    providerId: row.providerId,
    category,
    action,
    origin: row.origin ?? 'user',
    source: row.source ?? 'unknown',
    connectionId: row.connectionId,
    targetSnapshot: snapshot,
    state: row.status as ActivityState,
    startedAt: iso(row.startedAt) ?? iso(row.createdAt) ?? '',
    finishedAt: iso(row.finishedAt),
    durationMs: row.durationMs,
    ...(meta?.writeOutcome ? { writeOutcome: meta.writeOutcome } : {}),
    summary: summaryOf(category, action, snapshot),
    ...(row.error || meta?.error
      ? {
          error: {
            code: meta?.error?.code ?? 'OPERATION_FAILED',
            ...(meta?.error?.sqlState ? { sqlState: meta.error.sqlState } : {}),
            ...(meta?.error?.phase ? { phase: meta.error.phase } : {}),
            message: row.error ?? ''
          }
        }
      : {}),
    ...(meta?.counts ? { counts: meta.counts } : {}),
    capture: meta?.capture ?? { request: 'unavailable', response: 'unavailable' },
    ...(meta?.stepsTruncated ? { stepsTruncated: true } : {}),
    ...(meta?.truncated ? { truncated: { ...meta.truncated } } : {}),
    ...(meta?.command === undefined ? {} : { command: meta.command }),
    ...(meta?.transfer ? { transfer: meta.transfer } : {}),
    ...(meta?.renamedTo ? { renamedTo: meta.renamedTo } : {}),
    // Why a run ended or an attempt started, and a reconnect's number.
    ...(meta?.reason ? { reason: meta.reason } : {}),
    ...(meta?.attempt === undefined ? {} : { attempt: meta.attempt }),
    ...(known ? {} : { detailUnavailable: true })
  };
}

/** One stored row as an activity record. */
export function toActivity(row: OperationLog): OperationActivity {
  return row.activityVersion === null ? legacyActivity(row) : canonicalActivity(row);
}
