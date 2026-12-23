/**
 * The grid mutations of SQLite drafts, as PostgreSQL's (`postgresqlMutations.ts`). Prepare checks a change set against the
 * read's edit snapshot and builds the batch (`buildSqliteEditBatch`). It writes nothing and asks no
 * host: the apply checks the table's facts and each row's hash in its own transaction. The preview
 * is single use and lives 60 s; a tab holds one, so a second prepare replaces the first.
 *
 * Apply claims a preview once. The claim, its retry, `MUTATION_CONSUMED` and the snapshot rules
 * are the shared claim store's (`sql/writes/sqlMutationStore.ts`).
 */
import {
  PG_PREVIEW_TTL_MS,
  type PgPreparedMutation
} from '@shared/providers/postgresql/postgresqlEdit';
import { EDIT_INPUT_INVALID, EDIT_SNAPSHOT_EXPIRED } from '@shared/providers/providerErrors';
import { MutationError, SNAPSHOT_EXPIRED_TEXT } from '../../providerUnavailable';
import { EditInputError } from '../../sql/writes/editInputError';
import {
  SqlMutationStore,
  type SqlPrepareRequest,
  type StoredMutationBatch
} from '../../sql/writes/sqlMutationStore';
import type { SqliteEditKey } from './sqliteEditCapture';
import type { SqliteEditSnapshots } from './sqliteEditSnapshots';
import { buildSqliteEditBatch, type SqliteEditStatement } from './sqliteEditStatements';

/** A prepared batch, kept in the sidecar until apply, discard, a newer prepare or its time. */
export interface SqlitePreparedBatch extends StoredMutationBatch {
  table: string;
  key: SqliteEditKey;
  /** The table's facts hash at the capture: the apply refuses a table that changed. */
  factsHash: string;
  statements: SqliteEditStatement[];
}

export interface SqliteMutationsDeps {
  snapshots: Pick<SqliteEditSnapshots, 'snapshot'>;
  now?: () => number;
}

export class SqliteMutations extends SqlMutationStore<SqlitePreparedBatch> {
  readonly #deps: SqliteMutationsDeps;

  constructor(deps: SqliteMutationsDeps) {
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
    let batch: ReturnType<typeof buildSqliteEditBatch>;
    try {
      batch = buildSqliteEditBatch(
        { snapshotId: snapshot.snapshotId, capture, rowOf: snapshot.rowOf },
        request.input
      );
    } catch (error) {
      if (error instanceof EditInputError) {
        throw new MutationError(EDIT_INPUT_INVALID, error.message);
      }
      throw error;
    }
    const prepared: SqlitePreparedBatch = {
      previewId: this.newPreviewId(),
      tabId: request.tabId,
      operationId: request.operationId,
      snapshotId: snapshot.snapshotId,
      connectionId: snapshot.connectionId,
      revision: snapshot.revision,
      database: snapshot.database,
      table: capture.relation.name,
      key: capture.key,
      factsHash: capture.factsHash,
      digest: batch.digest,
      statements: batch.statements,
      expiresAt: this.now() + PG_PREVIEW_TTL_MS
    };
    this.keep(prepared);
    const count = (kind: string) => batch.statements.filter((s) => s.kind === kind).length;
    return {
      previewId: prepared.previewId,
      digest: prepared.digest,
      expiresAt: prepared.expiresAt,
      relation: { schema: 'main', name: capture.relation.name },
      database: snapshot.database,
      statements: batch.statements.map((statement) => statement.preview),
      counts: { updates: count('update'), deletes: count('delete'), inserts: count('insert') }
    };
  }
}
