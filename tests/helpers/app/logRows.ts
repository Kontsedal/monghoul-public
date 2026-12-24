import type { Database } from 'bun:sqlite';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import type {
  ActivityBegin,
  ActivityFinish,
  OperationLogsService
} from '@sidecar/operations/operationLogsService';
import type { DrizzleDB } from '@sidecar/platform/storage/database';
import * as schema from '@sidecar/platform/storage/schema';
import { eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';

/**
 * Writes one ended log row through the log owner, the one writer of `operation_logs`. A test that
 * needs a row of its own uses this, so the row has the shape the owner writes. `createdAt` sets the
 * row's time after `begin` and before `finish`, because `finish` runs retention.
 */
export async function logThroughOwner(
  owner: Pick<OperationLogsService, 'begin' | 'finish'>,
  sqlite: Database,
  fields: {
    operationId?: string;
    category?: ActivityBegin['category'];
    action?: string;
    origin?: ActivityBegin['origin'];
    source?: ActivityBegin['source'];
    connectionId?: string | null;
    database?: string;
    state?: ActivityFinish['state'];
    response?: unknown;
    createdAt?: Date;
  } = {}
): Promise<{ id: string; operationId: string }> {
  const operationId = fields.operationId ?? nanoid();
  const connectionId = fields.connectionId ?? null;
  const { logId } = owner.begin({
    operationId,
    providerId: 'mongodb',
    category: fields.category ?? 'query',
    action: fields.action ?? 'execute',
    origin: fields.origin ?? 'user',
    source: fields.source ?? 'editor',
    connectionId,
    target:
      connectionId === null
        ? { kind: 'app', version: 1 }
        : {
            kind: 'saved',
            version: 1,
            profileId: connectionId,
            label: connectionId,
            native: {
              providerId: 'mongodb',
              ...(fields.database === undefined ? {} : { database: fields.database })
            }
          },
    state: 'running'
  });
  if (fields.createdAt) {
    sqlite
      .query('UPDATE operation_logs SET created_at = ? WHERE operation_id = ?')
      .run(Math.floor(fields.createdAt.getTime() / 1000), operationId);
  }
  await owner.finish(operationId, {
    state: fields.state ?? 'success',
    durationMs: 100,
    ...(fields.response === undefined ? {} : { response: fields.response })
  });
  return { id: logId, operationId };
}

/** One row a recording owner holds: what `begin` got, and what `finish` got once it ended. */
export type RecordedLog = ActivityBegin & { end?: ActivityFinish };

/**
 * An owner that records what a unit under test begins and ends, for a suite with no store.
 * `failFinish` makes an end throw, as a log store that fails does.
 */
export function recordingOwner(options: { failFinish?: () => boolean } = {}) {
  const logs: RecordedLog[] = [];
  const owner = {
    begin(input: ActivityBegin) {
      logs.push({ ...input });
      return { logId: `log-${logs.length}` };
    },
    async finish(operationId: string, input: ActivityFinish) {
      if (options.failFinish?.()) throw new Error('database is locked');
      const row = logs.find((log) => log.operationId === operationId && log.end === undefined);
      if (!row) return false;
      row.end = input;
      return true;
    }
  };
  return { owner, logs };
}

/** A stored row as the activity readers see it, through the decoder. */
export function activityOf(db: DrizzleDB, logId: string) {
  const row = db
    .select()
    .from(schema.operationLogs)
    .where(eq(schema.operationLogs.id, logId))
    .get();
  if (!row) throw new Error(`No log row ${logId}`);
  return toActivity(row);
}
