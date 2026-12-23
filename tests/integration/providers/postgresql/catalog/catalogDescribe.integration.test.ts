import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type {
  PostgresqlRelationDescription,
  PostgresqlResourceDescription,
  PostgresqlRoutineDescription,
  PostgresqlTypeDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import {
  PG_DEFINITION_CAP_BYTES,
  PG_DESCRIPTION_TEXT_CAP
} from '@shared/providers/postgresql/postgresqlDescription';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { definitionOf } from '@sidecar/providers/postgresql/catalog/postgresqlDescribe';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureRole,
  type FixtureServer,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * PostgreSQL descriptions on the fixture through `providerCatalog.describe`, with the generated
 * browse query. A description reads metadata only: no routine runs, no sequence advances and no
 * materialized view fills.
 */

const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-describe-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

/** An admin client on 18, to observe what a description must not change. */
let observer: pg.Client;
beforeAll(async () => {
  if (!up) return;
  observer = new pg.Client(fixtureConfig('pg18', 'admin'));
  await observer.connect();
});
afterAll(async () => {
  // A case that timed out never reached its own DROP: its schema would show in other files'
  // listings of the shared fixture.
  if (observer) {
    const left = await observer.query<{ name: string }>(
      `SELECT nspname AS name FROM pg_namespace WHERE nspname ~ '^ud1(00|01|43)_[a-z0-9]+$'`
    );
    for (const { name } of left.rows) await observer.query(`DROP SCHEMA "${name}" CASCADE`);
  }
  await observer?.end();
});

type TrpcError = { code: string; message: string; cause?: { code?: string } };

async function profile(server: FixtureServer = 'pg18', role: FixtureRole = 'reader') {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES[role].user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `describe-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES[role].password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const at = (kind: string, schema: string, name: string, inputTypes?: [string, string][]) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind,
    database: FIXTURE_DATABASE,
    schema,
    name,
    ...(inputTypes ? { inputTypes: inputTypes.map(([s, n]) => ({ schema: s, name: n })) } : {})
  }) as Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>;

async function describeOf(connectionId: string, locator: PostgresqlLocator) {
  const described = (await app.caller.providerCatalog.describe({
    connectionId,
    providerId: 'postgresql',
    locator
  })) as PostgresqlResourceDescription;
  expect(described.providerId).toBe('postgresql');
  return described;
}

/**
 * The calls of the described routines (track_functions is on). A backend reports its calls at the
 * latest when it ends, so the cases close their connections first.
 */
async function calls(): Promise<Record<string, number>> {
  await observer.query('SELECT pg_stat_clear_snapshot()');
  const { rows } = await observer.query(
    "SELECT funcname, calls::int AS calls FROM pg_stat_user_functions WHERE schemaname = 'describe'"
  );
  return Object.fromEntries(rows.map((row) => [row.funcname, row.calls]));
}

/** Waits until no session of the app is open on 18, and the statistics of the last one are in. */
async function settled() {
  for (let i = 0; i < 50; i++) {
    const { rows } = await observer.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'Monghoul%'"
    );
    if (rows[0]?.n === 0) break;
    await Bun.sleep(100);
  }
  await Bun.sleep(500);
}

const relation = async (id: string, kind: string, schema: string, name: string) =>
  (await describeOf(id, at(kind, schema, name))) as PostgresqlRelationDescription;

describe.skipIf(!up)('a relation', () => {
  it('columns: identity, generated, default, nullability and the role privileges', async () => {
    const keyed = await relation(await profile(), 'table', 'describe', 'keyed');
    const byName = new Map(keyed.columns.map((c) => [c.name, c]));
    expect(keyed.columns.map((c) => c.name)).toEqual([
      'id',
      'region',
      'code',
      'email',
      'total',
      'doubled',
      'pa',
      'pb'
    ]);
    expect(byName.get('id')).toMatchObject({
      identity: 'always',
      nullable: false,
      type: 'integer'
    });
    expect(byName.get('doubled')).toMatchObject({ generated: 'stored', default: null });
    expect(byName.get('total')).toMatchObject({ type: 'numeric(12,2)', default: '0' });
    expect(byName.get('email')).toMatchObject({ nullable: true });
    expect(byName.get('code')?.privileges).toEqual({ select: true, insert: false, update: false });
    expect(keyed.canDelete).toBe(false);
  });

  it('keys, indexes, constraints and the composite foreign key', async () => {
    const keyed = await relation(await profile(), 'table', 'describe', 'keyed');
    expect(keyed.primaryKey).toEqual({
      name: 'keyed_pkey',
      columns: ['region', 'id'],
      deferrable: false
    });
    // Unique keys: valid, ready, not partial, plain columns; INCLUDE columns are not key columns.
    expect(keyed.uniqueKeys).toEqual([
      {
        name: 'keyed_email_key',
        columns: ['email'],
        nullable: true,
        nullsNotDistinct: false,
        deferrable: false
      },
      {
        name: 'keyed_include',
        columns: ['code'],
        nullable: true,
        nullsNotDistinct: false,
        deferrable: false
      }
    ]);
    const indexes = new Map(keyed.indexes.map((i) => [i.name, i]));
    // Unique but no identity: partial, and an expression entry.
    expect(indexes.get('keyed_unique_partial')).toMatchObject({ unique: true, partial: true });
    expect(indexes.get('keyed_unique_lower')).toMatchObject({
      unique: true,
      keyColumns: [null, 'id']
    });
    expect(indexes.get('keyed_include')).toMatchObject({
      keyColumns: ['code'],
      includeColumns: ['email']
    });
    expect(indexes.get('keyed_expression')).toMatchObject({ keyColumns: [null], unique: false });
    expect(indexes.get('keyed_partial')).toMatchObject({ partial: true });
    expect(indexes.get('keyed_pkey')).toMatchObject({
      primary: true,
      keyColumns: ['region', 'id']
    });
    expect(keyed.foreignKeys).toEqual([
      {
        name: 'keyed_parent_fk',
        columns: ['pa', 'pb'],
        references: { schema: 'describe', name: 'parent_keys', columns: ['a', 'b'] },
        deferrable: true
      }
    ]);
    const check = keyed.constraints.find((c) => c.name === 'keyed_total_check');
    expect(check).toMatchObject({ type: 'check', validated: true });
    expect(check?.definition).toContain('total >=');
  });

  it('Browse: the readable columns, the primary key order, quoted names and no LIMIT', async () => {
    const id = await profile();
    const keyed = await relation(id, 'table', 'describe', 'keyed');
    expect(keyed.browse).toEqual({
      state: 'available',
      sql: 'SELECT "id", "region", "code", "email", "total", "doubled", "pa", "pb" FROM "describe"."keyed" ORDER BY "region", "id"',
      ordered: true
    });
    const secret = await relation(id, 'table', 'describe', 'secret_columns');
    expect(secret.columns.find((c) => c.name === 'hidden')?.privileges.select).toBe(false);
    expect(secret.browse).toMatchObject({
      sql: 'SELECT "id", "visible" FROM "describe"."secret_columns" ORDER BY "id"'
    });
    const quoted = await relation(id, 'table', 'a.b', 'has space "and quote"');
    expect(quoted.browse).toMatchObject({
      sql: 'SELECT "id" FROM "a.b"."has space ""and quote"""',
      ordered: false
    });
  });

  it('inheritance, partitions and persistence', async () => {
    const reader = await profile();
    expect((await relation(reader, 'table', 'describe', 'child')).inherits).toEqual([
      { schema: 'describe', name: 'no_key' }
    ]);
    expect((await relation(reader, 'table', 'describe', 'scratch')).persistence).toBe('unlogged');
    expect((await relation(reader, 'table', 'catalog', 'parted')).partitioned).toBe(true);
    const admin = await profile('pg18', 'admin');
    const partition = await relation(admin, 'table', 'catalog', 'parted_2026');
    expect(partition).toMatchObject({
      partitionOf: { schema: 'catalog', name: 'parted' },
      inherits: []
    });
  });

  it('a partitioned target, unique key flags, an invalid index, dropped columns', async () => {
    const id = await profile();
    // One row for the key, not one for each partition of the target; the target's column order.
    const refers = await relation(id, 'table', 'describe', 'refers');
    expect(refers.foreignKeys).toEqual([
      {
        name: 'refers_fk',
        columns: ['y', 'x'],
        references: { schema: 'describe', name: 'parted_target', columns: ['b', 'a'] },
        deferrable: false
      }
    ]);
    const uniques = await relation(id, 'table', 'describe', 'uniques');
    expect(uniques.columns.map((c) => c.name)).toEqual(['id', 'late', 'single', 'broken', 'kept']);
    expect(uniques.uniqueKeys).toEqual([
      {
        name: 'uniques_late',
        columns: ['late'],
        nullable: true,
        nullsNotDistinct: false,
        deferrable: true
      },
      {
        name: 'uniques_single',
        columns: ['single'],
        nullable: true,
        nullsNotDistinct: true,
        deferrable: false
      }
    ]);
    expect(uniques.indexes.find((i) => i.name === 'uniques_broken')).toMatchObject({
      unique: true,
      valid: false
    });
  });

  it('PostgreSQL 18: a virtual generated column and a NOT NULL constraint row', async () => {
    const id = await profile();
    const virtual = await relation(id, 'table', 'describe', 'virtual_gen');
    expect(virtual.columns.find((c) => c.name === 'b')).toMatchObject({
      generated: 'virtual',
      default: null
    });
    const keyed = await relation(id, 'table', 'describe', 'keyed');
    expect(keyed.constraints.find((c) => c.name === 'keyed_region_not_null')?.type).toBe(
      'not-null'
    );
  });

  it('Browse of a relation with no column and of an unpopulated view', async () => {
    const id = await profile();
    const mat = await relation(id, 'materialized-view', 'describe', 'lazy_mat');
    expect(mat.browse).toEqual({
      state: 'unavailable',
      reason: 'The materialized view has no data until it is refreshed.'
    });
    const empty = await relation(id, 'table', 'describe', 'no_column');
    expect(empty.browse).toEqual({ state: 'unavailable', reason: 'This relation has no column.' });
  });

  it('a view and a materialized view: the definition, no rows, and no refresh', async () => {
    const id = await profile();
    const view = await relation(id, 'view', 'describe', 'keyed_view');
    expect(view.definition).toMatchObject({ state: 'available', truncated: false });
    if (view.definition?.state === 'available')
      expect(view.definition.text).toContain('describe.keyed');
    expect(view.canDelete).toBeNull();
    expect(view.browse).toMatchObject({ ordered: false });
    const mat = await relation(id, 'materialized-view', 'describe', 'lazy_mat');
    expect(mat.populated).toBe(false);
    const { rows } = await observer.query(
      "SELECT relispopulated FROM pg_class WHERE oid = 'describe.lazy_mat'::regclass"
    );
    expect(rows[0]).toEqual({ relispopulated: false });
  });
});

describe.skipIf(!up)('other kinds', () => {
  it('a sequence: exact int8 settings and no value read or advanced', async () => {
    const before = (await observer.query('SELECT last_value, is_called FROM describe.big')).rows[0];
    const seq = await describeOf(await profile(), at('sequence', 'describe', 'big'));
    expect(seq).toMatchObject({
      kind: 'sequence',
      dataType: 'bigint',
      start: '9007199254740993',
      increment: '7',
      min: '9007199254740993',
      max: '9223372036854775807',
      cache: '5',
      cycle: true
    });
    const after = (await observer.query('SELECT last_value, is_called FROM describe.big')).rows[0];
    expect(after).toEqual(before);
    expect(after).toMatchObject({ is_called: false });
  });

  it('a function and a procedure: signature, arguments, result, flags and definition, never called', async () => {
    const before = await calls();
    const id = await profile();
    const fn = (await describeOf(
      id,
      at('function', 'describe', 'counted', [['pg_catalog', 'int4']])
    )) as PostgresqlRoutineDescription;
    expect(fn).toMatchObject({
      signature: 'integer',
      result: 'integer',
      language: 'plpgsql',
      volatility: 'stable',
      securityDefiner: true,
      strict: true
    });
    expect(fn.definition).toMatchObject({ state: 'available', truncated: false });
    if (fn.definition.state === 'available') expect(fn.definition.text).toContain('RETURN $1');
    const proc = (await describeOf(
      id,
      at('procedure', 'describe', 'proc', [['pg_catalog', 'int4']])
    )) as PostgresqlRoutineDescription;
    expect(proc.result).toBeNull();
    expect(proc.arguments).toBe('INOUT x integer DEFAULT 1');
    await describeOf(id, at('function', 'describe', 'huge', []));
    // A call from a session of its own, which the statistics must show (the control).
    const control = new pg.Client(fixtureConfig('pg18', 'reader'));
    await control.connect();
    await control.query('SELECT describe.counted(1)');
    await control.end();
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    await settled();
    expect(await calls()).toEqual({ ...before, counted: (before['counted'] ?? 0) + 1 });
  });

  it('overloads resolve by their input types', async () => {
    const id = await profile();
    const one = (await describeOf(
      id,
      at('function', 'catalog', 'area', [['pg_catalog', 'int4']])
    )) as PostgresqlRoutineDescription;
    const two = (await describeOf(
      id,
      at('function', 'catalog', 'area', [
        ['pg_catalog', 'int4'],
        ['pg_catalog', 'int4']
      ])
    )) as PostgresqlRoutineDescription;
    expect(one.signature).toBe('integer');
    expect(two.signature).toBe('integer, integer');
    const quoted = (await describeOf(
      id,
      at('function', 'catalog', 'area', [['catalog', 'Quoted Type']])
    )) as PostgresqlRoutineDescription;
    expect(quoted.signature).toBe('catalog."Quoted Type"');
  });

  it('a definition over 1 MiB is cut and marked', async () => {
    const huge = (await describeOf(
      await profile(),
      at('function', 'describe', 'huge', [])
    )) as PostgresqlRoutineDescription;
    expect(huge.definition.state).toBe('available');
    if (huge.definition.state !== 'available') return;
    expect(huge.definition.truncated).toBe(true);
    expect(Buffer.byteLength(huge.definition.text, 'utf8')).toBeLessThanOrEqual(
      PG_DEFINITION_CAP_BYTES
    );
  });

  it('an enum column gives its labels in order, also through a domain; others none', async () => {
    const id = await profile();
    const schema = `ud100_${Math.random().toString(36).slice(2, 8)}`;
    await observer.query(`CREATE SCHEMA ${schema};
      CREATE TYPE ${schema}.state AS ENUM ('open', 'it''s', 'closed');
      ALTER TYPE ${schema}.state ADD VALUE 'held' BEFORE 'closed';
      CREATE DOMAIN ${schema}.state_d AS ${schema}.state;
      CREATE TYPE ${schema}.wide AS ENUM (${Array.from({ length: 501 }, (_, i) => `'v${i}'`).join(', ')});
      CREATE TABLE ${schema}.t (id integer PRIMARY KEY, s ${schema}.state, d ${schema}.state_d,
        many ${schema}.state[], label text, w ${schema}.wide);
      GRANT USAGE ON SCHEMA ${schema} TO ${FIXTURE_ROLES.reader.user};
      GRANT SELECT ON ${schema}.t TO ${FIXTURE_ROLES.reader.user};`);
    try {
      const described = await describeOf(id, at('table', schema, 't'));
      if (described.kind !== 'table') throw new Error('not a table');
      const labels = Object.fromEntries(
        described.columns.map((column) => [column.name, column.enumLabels ?? null])
      );
      expect(labels).toEqual({
        id: null,
        s: ['open', "it's", 'held', 'closed'],
        d: ['open', "it's", 'held', 'closed'],
        // An array of an enum compares with arrays, so it gives no labels.
        many: null,
        label: null,
        // More than PG_ENUM_LABELS_MAX labels: none.
        w: null
      });
    } finally {
      await observer.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  });

  it('the relation and column comments; none where no comment is set', async () => {
    const id = await profile();
    const schema = `ud101_${Math.random().toString(36).slice(2, 8)}`;
    await observer.query(`CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.t (id integer PRIMARY KEY, note text, plain text);
      CREATE VIEW ${schema}.v AS SELECT id FROM ${schema}.t;
      COMMENT ON TABLE ${schema}.t IS 'One row a placed order.';
      COMMENT ON COLUMN ${schema}.t.note IS 'Who''s note: free text.';
      COMMENT ON VIEW ${schema}.v IS 'The ids.';
      GRANT USAGE ON SCHEMA ${schema} TO ${FIXTURE_ROLES.reader.user};
      GRANT SELECT ON ${schema}.t, ${schema}.v TO ${FIXTURE_ROLES.reader.user};`);
    try {
      const table = await describeOf(id, at('table', schema, 't'));
      if (table.kind !== 'table') throw new Error('not a table');
      expect(table.comment).toBe('One row a placed order.');
      expect(
        Object.fromEntries(table.columns.map((column) => [column.name, column.comment ?? null]))
      ).toEqual({ id: null, note: "Who's note: free text.", plain: null });
      // No comment: the field is absent, as in a description stored by an older build. The value
      // and not `'comment' in`, because the direct caller keeps a key set to `undefined` and the
      // HTTP link drops it.
      expect(table.columns[0]?.name).toBe('id');
      expect(table.columns[0]?.comment).toBeUndefined();
      const view = await describeOf(id, at('view', schema, 'v'));
      if (view.kind !== 'view') throw new Error('not a view');
      expect(view.comment).toBe('The ids.');
    } finally {
      await observer.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  });

  it('types: enum labels in order, a domain with its constraint, composite fields', async () => {
    const id = await profile();
    expect(await describeOf(id, at('type', 'describe', 'status'))).toMatchObject({
      typeKind: 'enum',
      labels: ['new', 'started', 'done']
    });
    const domain = await describeOf(id, at('type', 'describe', 'percent'));
    expect(domain).toMatchObject({
      typeKind: 'domain',
      baseType: 'numeric(5,2)',
      notNull: true,
      default: '0'
    });
    if (domain.kind === 'type' && domain.typeKind === 'domain') {
      // PostgreSQL 17 and later keep the domain's NOT NULL as a constraint row too.
      expect(domain.constraints.map((c) => c.name)).toContain('percent_range');
    }
    expect(await describeOf(id, at('type', 'describe', 'point3'))).toMatchObject({
      fields: [
        { name: 'x', type: 'integer' },
        { name: 'z', type: 'integer' }
      ]
    });
    // USAGE alone allows a sequence's description.
    expect(await describeOf(id, at('sequence', 'describe', 'usage_only'))).toMatchObject({
      kind: 'sequence',
      dataType: 'bigint'
    });
    expect(await describeOf(id, at('type', 'describe', 'point2'))).toMatchObject({
      typeKind: 'composite',
      fields: [
        { name: 'x', type: 'double precision' },
        { name: 'y', type: 'double precision' }
      ]
    });
  });

  it('the same description on 15, 18 and the pooler', async () => {
    for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
      const keyed = await relation(await profile(server), 'table', 'describe', 'keyed');
      expect(keyed.primaryKey?.columns).toEqual(['region', 'id']);
      expect(keyed.uniqueKeys.map((k) => k.name)).toEqual(['keyed_email_key', 'keyed_include']);
    }
  });
});

describe.skipIf(!up)('refusals', () => {
  it('a denied routine, a missing table, a schema with no USAGE, and a schema locator', async () => {
    const id = await profile();
    const denied = await rejection<TrpcError>(
      describeOf(id, at('function', 'catalog', 'denied', []))
    );
    expect(denied).toMatchObject({ code: 'FORBIDDEN' });
    expect(denied.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const missing = await rejection<TrpcError>(describeOf(id, at('table', 'describe', 'nope')));
    expect(missing.code).toBe('NOT_FOUND');
    expect(missing.cause?.code).toBe('CATALOG_NOT_FOUND');
    const hidden = await rejection<TrpcError>(describeOf(id, at('table', 'hidden', 't')));
    expect(hidden.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    // A routine everyone may execute, in a schema the reader has no USAGE on.
    const noUsage = await rejection<TrpcError>(
      describeOf(
        id,
        at('function', 'trap', 'convert_to', [
          ['pg_catalog', 'text'],
          ['pg_catalog', 'name']
        ])
      )
    );
    expect(noUsage.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const sequence = await rejection<TrpcError>(
      describeOf(id, at('sequence', 'catalog', 'hidden_counter'))
    );
    expect(sequence.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const kind = await rejection<TrpcError>(describeOf(id, at('view', 'describe', 'keyed')));
    expect(kind.code).toBe('NOT_FOUND');
    const level = await rejection<TrpcError>(
      app.caller.providerCatalog.describe({
        connectionId: id,
        providerId: 'postgresql',
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'schema',
          database: FIXTURE_DATABASE,
          schema: 'describe'
        }
      })
    );
    expect(level.code).toBe('BAD_REQUEST');
  });

  it('the locator database, a refused and a missing database, a type schema, a MongoDB profile', async () => {
    const id = await profile();
    const inDatabase = (database: string) => ({ ...at('table', 'describe', 'keyed'), database });
    // The description reads the locator's database, not the profile's.
    const other = await rejection<TrpcError>(describeOf(id, inDatabase('monghoul_koi8_test')));
    expect(other.cause?.code).toBe('CATALOG_NOT_FOUND');
    const refused = await rejection<TrpcError>(
      describeOf(id, inDatabase('monghoul_provider_other'))
    );
    expect(refused.code).toBe('FORBIDDEN');
    expect(refused.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const gone = await rejection<TrpcError>(describeOf(id, inDatabase('monghoul_no_database')));
    expect(gone.code).toBe('NOT_FOUND');
    expect(gone.cause?.code).toBe('CATALOG_NOT_FOUND');
    const listing = await rejection<TrpcError>(
      app.caller.providerCatalog.listChildren({
        connectionId: id,
        providerId: 'postgresql',
        parent: {
          version: 1,
          providerId: 'postgresql',
          kind: 'database',
          database: 'monghoul_no_database'
        },
        pageSize: 50,
        refresh: true,
        showSystem: false
      })
    );
    expect(listing.code).toBe('NOT_FOUND');
    // An input type matches by its schema too.
    const wrongSchema = await rejection<TrpcError>(
      describeOf(id, at('function', 'catalog', 'area', [['public', 'int4']]))
    );
    expect(wrongSchema.code).toBe('NOT_FOUND');
    const mongo = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const onMongo = await rejection<TrpcError>(
      app.caller.providerCatalog.describe({
        connectionId: mongo,
        providerId: 'postgresql',
        locator: at('table', 'describe', 'keyed')
      })
    );
    expect(onMongo.code).toBe('BAD_REQUEST');
  });

  it('a relation the role cannot read at all is refused', async () => {
    const partial = await profile('pg18', 'partial');
    const error = await rejection<TrpcError>(describeOf(partial, at('table', 'catalog', 'plain')));
    expect(error.cause?.code).toBe('CATALOG_ACCESS_DENIED');
  });
});

describe.skipIf(!up)('a refused definition', () => {
  it('is an unavailable section, and the transaction goes on', async () => {
    await observer.query('BEGIN');
    try {
      // A definition call that fails on the server.
      const failed = await definitionOf(observer, '(1 / ($1::int - $1::int))::text', '1');
      expect(failed.state).toBe('unavailable');
      if (failed.state === 'unavailable') expect(failed.reason).toContain('division by zero');
      expect((await observer.query('SELECT 1 AS one')).rows[0]).toEqual({ one: 1 });
    } finally {
      await observer.query('ROLLBACK');
    }
  });
});

describe.skipIf(!up)('the bound of every other text', () => {
  it('a default, a comment, an index, a constraint and an argument text are cut and marked', async () => {
    const id = await profile();
    const schema = `ud143_${Math.random().toString(36).slice(2, 8)}`;
    const long = `'${'x'.repeat(PG_DESCRIPTION_TEXT_CAP + 100)}'`;
    await observer.query(`CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.t (id integer PRIMARY KEY, v text DEFAULT ${long} CHECK (v <> ${long}));
      COMMENT ON TABLE ${schema}.t IS ${long};
      COMMENT ON COLUMN ${schema}.t.v IS ${long};
      CREATE INDEX t_v ON ${schema}.t (v) WHERE v <> ${long};
      CREATE FUNCTION ${schema}.f(a text DEFAULT ${long}) RETURNS text LANGUAGE sql AS 'SELECT a';
      CREATE DOMAIN ${schema}.d AS text DEFAULT ${long} CHECK (VALUE <> ${long});
      GRANT USAGE ON SCHEMA ${schema} TO ${FIXTURE_ROLES.reader.user};
      GRANT SELECT ON ${schema}.t TO ${FIXTURE_ROLES.reader.user};`);
    try {
      const cut = (text: string | null | undefined) => ({
        length: [...(text ?? '')].length,
        marked: text?.endsWith('…') ?? false
      });
      const capped = { length: PG_DESCRIPTION_TEXT_CAP + 1, marked: true };
      const table = await relation(id, 'table', schema, 't');
      const v = table.columns.find((column) => column.name === 'v');
      expect(cut(v?.default)).toEqual(capped);
      expect(cut(v?.comment)).toEqual(capped);
      expect(cut(table.comment)).toEqual(capped);
      expect(cut(table.indexes.find((index) => index.name === 't_v')?.definition)).toEqual(capped);
      const check = table.constraints.find((constraint) => constraint.type === 'check');
      expect(cut(check?.definition)).toEqual(capped);
      // A short text stays whole, with no mark.
      expect(table.indexes.find((index) => index.primary)?.definition).toMatch(/\(id\)$/);
      const routine = (await describeOf(
        id,
        at('function', schema, 'f', [['pg_catalog', 'text']])
      )) as PostgresqlRoutineDescription;
      expect(cut(routine.arguments)).toEqual(capped);
      expect(routine.signature).toBe('a text');
      // The definition keeps its own cap of 1 MiB, so it holds the whole default.
      if (routine.definition.state !== 'available') throw new Error('no definition');
      expect(routine.definition.truncated).toBe(false);
      expect(routine.definition.text).toContain(long);
      const domain = (await describeOf(id, at('type', schema, 'd'))) as PostgresqlTypeDescription;
      if (domain.typeKind !== 'domain') throw new Error('not a domain');
      expect(cut(domain.default)).toEqual(capped);
      expect(cut(domain.constraints[0]?.definition)).toEqual(capped);
    } finally {
      await observer.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  });
});

/**
 * A database in EUC_TW on 15. `万` is 4 bytes there and 3 in UTF-8. The case makes the database once
 * and keeps it: it is a template, so no listing shows it, and another case that lists the databases
 * exactly does not see it come and go.
 */
const EUC_TW_DATABASE = 'monghoul_euc_tw_test';

describe.skipIf(!up)('a definition in a database of another encoding', () => {
  it('is cut only when the server text has more characters than the cap', async () => {
    const admin = new pg.Client(fixtureConfig('pg15', 'admin'));
    await admin.connect();
    try {
      const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        EUC_TW_DATABASE
      ]);
      if (rows.length === 0) {
        await admin
          .query(
            `CREATE DATABASE ${EUC_TW_DATABASE} TEMPLATE template0 ENCODING 'EUC_TW' LOCALE 'C'
              IS_TEMPLATE true`
          )
          // Another run made it first.
          .catch((error: { code?: string }) => {
            if (error.code !== '42P04') throw error;
          });
      }
    } finally {
      await admin.end();
    }
    const client = new pg.Client({ ...fixtureConfig('pg15', 'admin'), database: EUC_TW_DATABASE });
    await client.connect();
    await client.query('BEGIN');
    try {
      const encoding = await client.query('SHOW server_encoding');
      expect(encoding.rows[0]?.server_encoding).toBe('EUC_TW');
      // `chr` takes only an ASCII code in EUC_TW, so the character is a literal.
      const call = "repeat('万', $1::int)";
      // 300 000 characters: 1 200 000 bytes in EUC_TW, 900 000 in UTF-8, so the text is whole.
      const whole = await definitionOf(client, call, '300000');
      if (whole.state !== 'available') throw new Error('no definition');
      expect(whole.truncated).toBe(false);
      expect(whole.text.length).toBe(300_000);
      // 400 000 characters fit the read, but not the 1 MiB of UTF-8: cut and marked.
      const wide = await definitionOf(client, call, '400000');
      if (wide.state !== 'available') throw new Error('no definition');
      expect(wide.truncated).toBe(true);
      expect(Buffer.byteLength(wide.text, 'utf8')).toBeLessThanOrEqual(PG_DEFINITION_CAP_BYTES);
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
});
