/**
 * The grid mutations of SQL drafts: `prepare`, `discard`, and the claim an apply takes. Prepare
 * checks a change set against the read's edit snapshot, builds the batch (`buildEditBatch`) and
 * rereads the table's catalog facts (a changed fingerprint is `SCHEMA_CHANGED`); it writes nothing
 * and holds no lock. Its preview is single use for 60 s, one per tab. The claim rules are the
 * shared store's (`sql/writes/sqlMutationStore.ts`).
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
import { MutationError, SNAPSHOT_EXPIRED_TEXT } from '../../providerUnavailable';
import {
  SqlMutationStore,
  type SqlPrepareRequest,
  type StoredMutationBatch
} from '../../sql/writes/sqlMutationStore';
import type { PostgresqlEditSnapshots } from './postgresqlEditSnapshots';
import { buildEditBatch, EditInputError, type EditStatement } from './postgresqlEditStatements';

export const SCHEMA_CHANGED_TEXT =
  'The table changed since the read (its columns, key, rules or grants). Run the query again to edit.';
/** A prepared batch, kept in the sidecar until apply, discard, a newer prepare or its time. */
export interface PreparedBatch extends StoredMutationBatch {
  relationOid: string;
  relation: { schema: string; name: string };
  /** The key's attribute names, for the lock statement. */
  keyColumns: string[];
  fingerprint: string;
  statements: EditStatement[];
}

export interface PostgresqlMutationsDeps {
  snapshots: Pick<PostgresqlEditSnapshots, 'snapshot'>;
  /** The table's edit fingerprint now (`PostgresqlCatalog.editFingerprint`). */
  fingerprint(
    connectionId: string,
    database: string,
    relationOid: string,
    signal?: AbortSignal
  ): Promise<string | null>;
  now?: () => number;
}

/** What prepare takes: every engine's request (`SqlPrepareRequest`). */
export type PrepareInput = SqlPrepareRequest;

export class PostgresqlMutations extends SqlMutationStore<PreparedBatch> {
  readonly #deps: PostgresqlMutationsDeps;

  constructor(deps: PostgresqlMutationsDeps) {
    super({
      snapshotIdOf: (operationId) => deps.snapshots.snapshot(operationId)?.snapshotId,
      ...(deps.now ? { now: deps.now } : {})
    });
    this.#deps = deps;
  }

  /** The route adds the connection's name and protection to the answer. */
  async prepare(
    request: PrepareInput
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
    let batch: ReturnType<typeof buildEditBatch>;
    try {
      batch = buildEditBatch(
        { snapshotId: snapshot.snapshotId, capture, rowOf: snapshot.rowOf },
        request.input
      );
    } catch (error) {
      if (error instanceof EditInputError)
        throw new MutationError(EDIT_INPUT_INVALID, error.message);
      throw error;
    }
    const now = await this.#deps.fingerprint(
      snapshot.connectionId,
      snapshot.database,
      capture.relation.oid,
      request.signal
    );
    if (now !== capture.fingerprint) throw new MutationError(SCHEMA_CHANGED, SCHEMA_CHANGED_TEXT);
    const prepared: PreparedBatch = {
      previewId: this.newPreviewId(),
      tabId: request.tabId,
      operationId: request.operationId,
      snapshotId: snapshot.snapshotId,
      connectionId: snapshot.connectionId,
      revision: snapshot.revision,
      database: snapshot.database,
      relationOid: capture.relation.oid,
      relation: { schema: capture.relation.schema, name: capture.relation.name },
      keyColumns: capture.keyAttnums.map(
        (attnum) => capture.attributes.find((attribute) => attribute.attnum === attnum)!.name
      ),
      fingerprint: capture.fingerprint,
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
      relation: { schema: capture.relation.schema, name: capture.relation.name },
      database: snapshot.database,
      statements: batch.statements.map((statement) => statement.preview),
      counts: { updates: count('update'), deletes: count('delete'), inserts: count('insert') }
    };
  }
}
