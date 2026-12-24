import { describe, expect, it } from 'bun:test';
import {
  type EditCapture,
  editFingerprint
} from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import { PostgresqlEditSnapshots } from '@sidecar/providers/postgresql/writes/postgresqlEditSnapshots';
import { buildEditBatch } from '@sidecar/providers/postgresql/writes/postgresqlEditStatements';
import {
  mutationBody,
  ROW_CONFLICT_TEXT,
  ROWS_AMBIGUOUS_TEXT
} from '@sidecar/providers/postgresql/writes/postgresqlMutationApply';
import type { PreparedBatch } from '@sidecar/providers/postgresql/writes/postgresqlMutations';
import { RollBack } from '@sidecar/providers/postgresql/writes/postgresqlWrites';
import { rejection } from '@tests/helpers/rejection';

/**
 * The transaction body of a grid batch over a fake client: a change that matches more than one row
 * cannot happen on a real table with its key, so only a fake client can answer it. The body throws
 * `RollBack` with ROW_CONFLICT, the writer rolls the batch back on it, and the read's snapshot ends
 * because it can no longer find its rows.
 */

const RELATION = {
  oid: '16400',
  schema: 'sales',
  name: 'orders',
  relkind: 'r',
  relpersistence: 'p',
  has_rules: false,
  rls: false,
  force_rls: false,
  is_partition: false,
  inherits: false,
  system: false,
  can_select: true,
  can_insert: true,
  can_update: true,
  can_delete: true
};

const ATTRIBUTES = [
  { attnum: 1, name: 'id', type: 'integer', type_oid: 23, typtype: 'b', typcategory: 'N' },
  { attnum: 2, name: 'note', type: 'text', type_oid: 25, typtype: 'b', typcategory: 'S' }
].map((attribute) => ({
  ...attribute,
  typnamespace: 11,
  not_null: attribute.attnum === 1,
  has_default: false,
  default_expr: null,
  identity: '',
  generated: '',
  can_insert: true,
  can_update: true,
  enum_labels: null
}));

const KEY = { attnums: [1], deferrable: false };

const FINGERPRINT = editFingerprint(RELATION as never, ATTRIBUTES as never, KEY);

const CAPTURE: EditCapture = {
  relation: { oid: RELATION.oid, schema: RELATION.schema, name: RELATION.name },
  fingerprint: FINGERPRINT,
  keyAttnums: [1],
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  insert: { fields: [], refusal: 'required-column' },
  canDelete: true,
  rows: [
    { key: ['1'], tableoid: '16400', xmin: '700', ctid: '(0,1)' },
    { key: ['2'], tableoid: '16400', xmin: '701', ctid: '(0,2)' }
  ],
  attributes: ATTRIBUTES.map((a) => ({
    attnum: a.attnum,
    name: a.name,
    type: a.type,
    keyType: a.type,
    typeOid: a.type_oid,
    typtype: a.typtype,
    typcategory: a.typcategory,
    typnamespace: a.typnamespace
  }))
};

function batchOf(): PreparedBatch {
  const built = buildEditBatch(
    {
      snapshotId: 'snap',
      capture: CAPTURE,
      rowOf: new Map([
        ['t0', 0],
        ['t1', 1]
      ])
    },
    {
      snapshotId: 'snap',
      changes: [
        { kind: 'update', rowToken: 't0', values: { c1: { kind: 'value', text: 'a' } } },
        { kind: 'update', rowToken: 't1', values: { c1: { kind: 'value', text: 'b' } } }
      ]
    }
  );
  return {
    previewId: 'p',
    tabId: 'tab',
    operationId: 'read',
    snapshotId: 'snap',
    connectionId: 'pg',
    revision: 1,
    database: 'shop',
    relationOid: RELATION.oid,
    relation: { schema: RELATION.schema, name: RELATION.name },
    keyColumns: ['id'],
    fingerprint: FINGERPRINT,
    digest: built.digest,
    statements: built.statements,
    expiresAt: Date.now() + 60_000
  };
}

/** A client that answers the catalog reads, and each statement with the next row count. */
function fakeClient(rowCounts: number[]) {
  const statements: string[] = [];
  const client = {
    query(arg: any) {
      if (arg && typeof arg === 'object' && typeof arg.submit === 'function') {
        statements.push(arg.text);
        const rowCount = rowCounts[statements.length - 1] ?? 1;
        setTimeout(() => arg.emit('end', { command: 'UPDATE', rowCount, fields: [] }), 1);
        return arg;
      }
      const text = typeof arg === 'string' ? arg : String(arg.text);
      if (text.includes('pg_constraint')) return Promise.resolve({ rows: [KEY] });
      if (text.includes('pg_attribute')) return Promise.resolve({ rows: ATTRIBUTES });
      if (text.includes('pg_class')) return Promise.resolve({ rows: [RELATION] });
      return Promise.resolve({ rows: [] });
    }
  };
  return { client, statements };
}

async function run(rowCounts: number[]) {
  const snapshots = new PostgresqlEditSnapshots();
  const snapshot = snapshots.put(
    { operationId: 'read', connectionId: 'pg', revision: 1, database: 'shop' },
    CAPTURE
  );
  const { client, statements } = fakeClient(rowCounts);
  const body = mutationBody(batchOf(), () => snapshots.end('read'));
  const error = await rejection<RollBack>(
    body(
      client as never,
      (promise) => promise,
      () => 0
    )
  );
  return { error, statements, snapshots, snapshot };
}

describe('mutationBody: a change must match exactly one row', () => {
  it('a change that matches two rows is ROW_CONFLICT, rolls back, and ends the snapshot', async () => {
    const { error, statements, snapshots } = await run([1, 2]);
    expect(error).toBeInstanceOf(RollBack);
    expect(error.providerError).toMatchObject({
      code: 'ROW_CONFLICT',
      message: ROWS_AMBIGUOUS_TEXT,
      changeIndex: 1
    });
    expect(statements).toHaveLength(2);
    // The read's tokens can no longer find their rows.
    expect(snapshots.snapshot('read')).toBeUndefined();
  });

  it('a change that matches no row is ROW_CONFLICT and keeps the snapshot', async () => {
    const { error, statements, snapshots, snapshot } = await run([0]);
    expect(error.providerError).toMatchObject({
      code: 'ROW_CONFLICT',
      message: ROW_CONFLICT_TEXT,
      changeIndex: 0
    });
    // The batch stops at the change: the next one never goes out.
    expect(statements).toHaveLength(1);
    expect(snapshots.snapshot('read')?.snapshotId).toBe(snapshot.snapshotId);
  });
});
