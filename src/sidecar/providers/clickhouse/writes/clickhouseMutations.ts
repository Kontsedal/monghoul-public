/**
 * The grid mutations of ClickHouse drafts, on the shared claim store (`sql/writes/sqlMutationStore.ts`) as PostgreSQL's are.
 *
 * Prepare checks a change set against the read's edit snapshot and builds the batch
 * (`buildClickhouseEditBatch`). It then reads the table's facts again on a lease of the profile:
 * a table whose fingerprint changed since the read is `SCHEMA_CHANGED`, and a table whose active
 * parts hold over 10 GiB gets the review's size note, because one mutation rewrites every data
 * part that holds a changed row. A row policy made since the read refuses the batch, and
 * a user who cannot read the policies gets the review's risk note. It writes nothing. The
 * preview is single use, lives 60 s, and a tab holds one, as PostgreSQL's.
 */
import {
  PG_PREVIEW_TTL_MS,
  type PgPreparedMutation
} from '@shared/providers/postgresql/postgresqlEdit';
import {
  EDIT_INPUT_INVALID,
  EDIT_SNAPSHOT_EXPIRED,
  SCHEMA_CHANGED
} from '@shared/providers/providerErrors';
import { RESULT_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import { MutationError, SNAPSHOT_EXPIRED_TEXT } from '../../providerUnavailable';
import { EditInputError } from '../../sql/writes/editInputError';
import {
  SqlMutationStore,
  type SqlPrepareRequest,
  type StoredMutationBatch
} from '../../sql/writes/sqlMutationStore';
import type { ClickhouseLease, ClickhouseTarget } from '../client/clickhouseContexts';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  sendRequest
} from '../client/clickhouseHttp';
import { editQueryOn } from '../run/clickhouseReads';
import {
  type ClickhouseEditCapture,
  type ClickhouseEditQuery,
  readEditTable,
  readRowPolicy
} from './clickhouseEditCapture';
import type { ClickhouseEditSnapshots } from './clickhouseEditSnapshots';
import { buildClickhouseEditBatch, type ClickhouseEditBatch } from './clickhouseEditStatements';
import { stringLiteral } from './clickhouseValueLiteral';

export const CLICKHOUSE_SCHEMA_CHANGED_TEXT =
  'The table changed since the read (its engine, keys or columns). Run the query again to edit.';

/** Above this many bytes of active parts, the review notes the rewrite of whole parts. */
export const LARGE_TABLE_BYTES = 10 * 1024 ** 3;

/** The time the facts read of a prepare may take. */
const FACTS_BUDGET_MS = 5_000;

/** A prepared ClickHouse batch, kept until apply, discard, a newer prepare or its time. */
export interface PreparedClickhouseBatch extends StoredMutationBatch {
  table: string;
  /** The read's capture: the apply compares the rows with it. */
  capture: ClickhouseEditCapture;
  batch: ClickhouseEditBatch;
}

/** The table's facts now: its fingerprint, and the bytes of its active parts when known. */
export interface ClickhouseTableFacts {
  fingerprint: string;
  bytes: number | null;
  /** The table's row policies; absent reads as none. */
  rowPolicy?: 'none' | 'some' | 'unread';
}

export interface ClickhouseMutationsDeps {
  snapshots: Pick<ClickhouseEditSnapshots, 'snapshot'>;
  /** The table's facts now, or null when the server shows no such table. */
  tableFacts(
    connectionId: string,
    database: string,
    table: string,
    signal?: AbortSignal
  ): Promise<ClickhouseTableFacts | null>;
  now?: () => number;
}

const PARTS_SQL = (database: string, table: string) =>
  `SELECT sum(bytes_on_disk) FROM system.parts WHERE database = ${stringLiteral(database)} AND table = ${stringLiteral(table)} AND active`;

/** The table's facts through edit requests: the fingerprint (`readEditTable`) and the size. */
export async function readTableFacts(
  query: ClickhouseEditQuery,
  database: string,
  table: string,
  deadlineAt: number
): Promise<ClickhouseTableFacts | null> {
  const read = await readEditTable(query, database, table, deadlineAt);
  if (!read) return null;
  let bytes: number | null = null;
  try {
    const [row] = await query(PARTS_SQL(database, table), 3, {
      deadlineAt,
      categories: ['integer']
    });
    const value = Number(row?.[0]);
    bytes = Number.isFinite(value) ? value : null;
  } catch {
    // The size only adds a note: a refused read of `system.parts` leaves it out.
  }
  const rowPolicy = await readRowPolicy(query, database, table, deadlineAt, 4);
  return { fingerprint: read.fingerprint, bytes, rowPolicy };
}

/**
 * The prepare's facts read on a lease of the profile: its own query IDs, its own budget, and the
 * lease given back at the end.
 */
export function clickhouseTableFactsReader(deps: {
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  lease(target: ClickhouseTarget, signal?: AbortSignal): Promise<ClickhouseLease>;
  send?(endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput): Promise<ClickhouseAnswer>;
}): ClickhouseMutationsDeps['tableFacts'] {
  return async (connectionId, database, table, signal) => {
    const target = await deps.targetOf(connectionId);
    const budget = AbortSignal.timeout(FACTS_BUDGET_MS);
    const both = signal ? AbortSignal.any([signal, budget]) : budget;
    const lease = await deps.lease(target, both);
    try {
      const prefix = `prepare-${crypto.randomUUID()}`;
      const query = editQueryOn(deps.send ?? sendRequest, lease, {
        database,
        queryIdOf: (step) => `${prefix}:${step}`,
        signal: both
      });
      return await readTableFacts(query, database, table, Date.now() + FACTS_BUDGET_MS);
    } finally {
      lease.release();
    }
  };
}

export class ClickhouseMutations extends SqlMutationStore<PreparedClickhouseBatch> {
  readonly #deps: ClickhouseMutationsDeps;

  constructor(deps: ClickhouseMutationsDeps) {
    super({
      snapshotIdOf: (operationId) => deps.snapshots.snapshot(operationId)?.snapshotId,
      ...(deps.now ? { now: deps.now } : {})
    });
    this.#deps = deps;
  }

  /** The route adds the connection's name and protection to the answer. */
  async prepare(
    request: SqlPrepareRequest
  ): Promise<Omit<PgPreparedMutation, 'connectionName' | 'writeProtected'>> {
    // A newer prepare of the tab replaces the older one, whatever this one answers.
    this.beginPrepare(request.tabId);
    const snapshot = this.#deps.snapshots.snapshot(request.operationId);
    if (
      !snapshot ||
      snapshot.connectionId !== request.connectionId ||
      snapshot.revision !== request.revision
    ) {
      throw new MutationError(EDIT_SNAPSHOT_EXPIRED, SNAPSHOT_EXPIRED_TEXT);
    }
    this.beginPrepare(request.tabId, snapshot.snapshotId);
    const { capture } = snapshot;
    let batch: ClickhouseEditBatch;
    try {
      batch = buildClickhouseEditBatch(
        { snapshotId: snapshot.snapshotId, capture, rowOf: snapshot.rowOf },
        request.input
      );
    } catch (error) {
      if (error instanceof EditInputError) {
        throw new MutationError(EDIT_INPUT_INVALID, error.message);
      }
      throw error;
    }
    const facts = await this.#deps.tableFacts(
      snapshot.connectionId,
      capture.database,
      capture.table,
      request.signal
    );
    if (facts?.fingerprint !== capture.fingerprint) {
      throw new MutationError(SCHEMA_CHANGED, CLICKHOUSE_SCHEMA_CHANGED_TEXT);
    }
    // A policy made since the read: the draft goes stale, and the next read refuses the edit.
    if (facts.rowPolicy === 'some') {
      throw new MutationError(SCHEMA_CHANGED, RESULT_EDIT_REFUSAL_TEXT['row-policy']);
    }
    const rowPolicyUnread = facts.rowPolicy === 'unread' || capture.rowPolicy === 'unread';
    const prepared: PreparedClickhouseBatch = {
      previewId: this.newPreviewId(),
      tabId: request.tabId,
      operationId: request.operationId,
      snapshotId: snapshot.snapshotId,
      connectionId: snapshot.connectionId,
      revision: snapshot.revision,
      database: capture.database,
      table: capture.table,
      digest: batch.digest,
      capture,
      batch,
      expiresAt: this.now() + PG_PREVIEW_TTL_MS
    };
    this.keep(prepared);
    const count = (kind: string) => batch.changes.filter((c) => c.kind === kind).length;
    return {
      previewId: prepared.previewId,
      digest: prepared.digest,
      expiresAt: prepared.expiresAt,
      // ClickHouse has no schema: the review names the table by its database.
      relation: { schema: capture.database, name: capture.table },
      database: capture.database,
      statements: batch.previews,
      // A statement is a stage of many changes: the review lists each change from here.
      changes: batch.changes.map(({ changeIndex, kind, target, cells }) => ({
        changeIndex,
        kind,
        target,
        cells
      })),
      counts: { updates: count('update'), deletes: count('delete'), inserts: count('insert') },
      ...(facts.bytes !== null && facts.bytes > LARGE_TABLE_BYTES ? { largeTable: true } : {}),
      ...(rowPolicyUnread ? { rowPolicyUnread: true } : {})
    };
  }
}
