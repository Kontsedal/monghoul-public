import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIVITY_BOUNDS, CONNECTION_STAGES } from '@shared/activity';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { LEGACY_KINDS, toActivity } from '@sidecar/operations/activity/activityDecoder';
import {
  activityMetadataSchema,
  activityStepSchema,
  connectionStageSchema,
  nativeRequestSchema,
  truncateUtf8
} from '@sidecar/operations/activity/activitySchema';
import { runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import {
  locatorKey,
  locatorKeyText,
  parentKey,
  postgresqlLocatorSchema,
  providerResourceId
} from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The activity contracts: the PostgreSQL locator and its keys, the PostgreSQL request, the
 * activity metadata, and the decoder of legacy, version 1 and unknown rows.
 */

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const TABLE: PostgresqlLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'Orders.v2'
};

describe('the PostgreSQL locator', () => {
  it('takes each kind and refuses an unknown key, an empty or a NUL identifier', () => {
    const ok: PostgresqlLocator[] = [
      { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' },
      { version: 1, providerId: 'postgresql', kind: 'schema', database: 'shop', schema: 'a.b' },
      TABLE,
      { ...TABLE, kind: 'materialized-view' },
      {
        version: 1,
        providerId: 'postgresql',
        kind: 'function',
        database: 'shop',
        schema: 'public',
        name: 'f',
        inputTypes: [{ schema: 'pg_catalog', name: '_int4' }]
      }
    ];
    for (const locator of ok) expect(postgresqlLocatorSchema.safeParse(locator).success).toBe(true);
    for (const bad of [
      { ...TABLE, extra: 1 },
      { ...TABLE, name: '' },
      { ...TABLE, schema: 'pub\u0000lic' },
      { ...TABLE, kind: 'index' },
      { ...TABLE, version: 2 },
      {
        version: 1,
        providerId: 'postgresql',
        kind: 'function',
        database: 'shop',
        schema: 'p',
        name: 'f'
      },
      { version: 1, providerId: 'postgresql', kind: 'schema', database: 'shop' }
    ]) {
      expect(postgresqlLocatorSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('keys hash the canonical JSON, with identifiers exactly as stored', () => {
    expect(locatorKeyText(TABLE)).toBe('[1,"postgresql","table","shop","public","Orders.v2"]');
    expect(locatorKey(TABLE)).toBe(sha('[1,"postgresql","table","shop","public","Orders.v2"]'));
    expect(
      locatorKeyText({ version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' })
    ).toBe('[1,"postgresql","database","shop",null,null]');
    expect(locatorKey({ ...TABLE, name: 'orders.v2' })).not.toBe(locatorKey(TABLE));
    expect(locatorKey({ ...TABLE, kind: 'view' })).not.toBe(locatorKey(TABLE));
  });

  it('a routine key holds its input types in order, so overloads differ', () => {
    const routine = (inputTypes: { schema: string; name: string }[]): PostgresqlLocator => ({
      version: 1,
      providerId: 'postgresql',
      kind: 'function',
      database: 'shop',
      schema: 'public',
      name: 'total',
      inputTypes
    });
    expect(locatorKeyText(routine([]))).toBe(
      '[1,"postgresql","function","shop","public","total",[]]'
    );
    const a = routine([
      { schema: 'pg_catalog', name: 'int4' },
      { schema: 'public', name: 'money_t' }
    ]);
    const b = routine([
      { schema: 'public', name: 'money_t' },
      { schema: 'pg_catalog', name: 'int4' }
    ]);
    expect(locatorKeyText(a)).toBe(
      '[1,"postgresql","function","shop","public","total",[["pg_catalog","int4"],["public","money_t"]]]'
    );
    expect(locatorKey(a)).not.toBe(locatorKey(b));
    expect(locatorKey({ ...a, kind: 'procedure' } as PostgresqlLocator)).not.toBe(locatorKey(a));
  });

  it('a resource ID is pr: and the hash of the profile and the key; a parent key goes one up', () => {
    const key = locatorKey(TABLE);
    expect(providerResourceId('c1', key)).toBe(`pr:${sha(JSON.stringify(['c1', key]))}`);
    expect(providerResourceId('c2', key)).not.toBe(providerResourceId('c1', key));
    expect(
      parentKey({ version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' })
    ).toBe('root');
    expect(
      parentKey({
        version: 1,
        providerId: 'postgresql',
        kind: 'schema',
        database: 'shop',
        schema: 'x'
      })
    ).toBe(
      locatorKey({ version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' })
    );
    expect(parentKey(TABLE)).toBe(
      locatorKey({
        version: 1,
        providerId: 'postgresql',
        kind: 'schema',
        database: 'shop',
        schema: 'public'
      })
    );
  });
});

describe('the PostgreSQL request', () => {
  const REQUEST = {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'Shop',
    schema: null,
    text: '  select 1  ',
    parameters: []
  };

  it('takes a request as it is, and the native request union takes both providers', () => {
    expect(postgresqlRequestSchema.parse(REQUEST)).toEqual(REQUEST as never);
    expect(nativeRequestSchema.safeParse(REQUEST).success).toBe(true);
    expect(
      nativeRequestSchema.safeParse({
        version: 1,
        providerId: 'mongodb',
        kind: 'javascript',
        database: 'shop',
        text: 'db.x.find()'
      }).success
    ).toBe(true);
  });

  it('refuses a NUL, an empty schema, a negative OID, an unknown key and a source over 1 MiB', () => {
    for (const bad of [
      { ...REQUEST, database: 'sh\u0000op' },
      { ...REQUEST, database: '' },
      { ...REQUEST, schema: '' },
      { ...REQUEST, parameters: [{ typeOid: -1, text: '1' }] },
      { ...REQUEST, extra: true },
      { ...REQUEST, kind: 'javascript' },
      // 524,289 two-byte characters: one byte over the limit.
      { ...REQUEST, text: 'é'.repeat(524_289) }
    ]) {
      expect(postgresqlRequestSchema.safeParse(bad).success).toBe(false);
    }
    expect(
      postgresqlRequestSchema.safeParse({ ...REQUEST, text: 'é'.repeat(524_288) }).success
    ).toBe(true);
  });
});

describe('the activity metadata and the byte bounds', () => {
  it('takes the versioned fields and refuses the rest', () => {
    const base = { version: 1, capture: { request: 'stored', response: 'suppressed' } };
    expect(activityMetadataSchema.safeParse(base).success).toBe(true);
    expect(
      activityMetadataSchema.safeParse({
        ...base,
        counts: { returned: '18446744073709551616', affected: '0' },
        error: { code: 'QUERY_FAILED', sqlState: '23505', phase: 'executing' },
        writeOutcome: 'unknown',
        reason: 'restart',
        stepsTruncated: true
      }).success
    ).toBe(true);
    for (const bad of [
      { ...base, version: 2 },
      { ...base, sql: 'select 1' },
      { ...base, counts: { returned: '-1' } },
      { ...base, counts: { returned: 12 } },
      { ...base, error: { code: 'X', sqlState: '2350' } },
      { ...base, capture: { request: 'kept', response: 'stored' } },
      { ...base, stepsTruncated: false },
      { ...base, error: { code: 'X'.repeat(65) } }
    ]) {
      expect(activityMetadataSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('the step schema refuses a key it does not name', () => {
    expect(activityStepSchema.safeParse({ phase: 'tcp', startedAt: 1 }).success).toBe(true);
    expect(
      activityStepSchema.safeParse({ phase: 'tcp', startedAt: 1, sql: 'select 1' }).success
    ).toBe(false);
  });

  it('the steps take connect and identity; the metadata a reason and an attempt', () => {
    for (const phase of ['connect', 'identity', 'tunnel', 'select-target']) {
      expect(activityStepSchema.safeParse({ phase, startedAt: 1 }).success).toBe(true);
    }
    expect(activityStepSchema.safeParse({ phase: 'handshake', startedAt: 1 }).success).toBe(false);
    const base = { version: 1, capture: { request: 'unavailable', response: 'unavailable' } };
    for (const reason of ['superseded', 'restart', 'connection-lost', 'retry']) {
      expect(activityMetadataSchema.safeParse({ ...base, reason, attempt: 3 }).success).toBe(true);
    }
    for (const bad of [
      { ...base, reason: 'lost' },
      { ...base, attempt: 0 },
      { ...base, attempt: 1001 },
      { ...base, attempt: 1.5 }
    ]) {
      expect(activityMetadataSchema.safeParse(bad).success).toBe(false);
    }
    // A connection row's stage is a word of the closed list; any older row's stays free text.
    for (const stage of CONNECTION_STAGES) {
      expect(connectionStageSchema.safeParse(stage).success).toBe(true);
    }
    expect(connectionStageSchema.safeParse('executing').success).toBe(false);
    expect(
      activityMetadataSchema.safeParse({ ...base, error: { code: 'X', phase: 'executing' } })
        .success
    ).toBe(true);
  });

  it('refuses metadata over 32 KiB', () => {
    const base = { version: 1, capture: { request: 'stored', response: 'stored' } };
    const fits = { ...base, counts: { returned: '9'.repeat(32 * 1024 - 100) } };
    const over = { ...base, counts: { returned: '9'.repeat(32 * 1024) } };
    expect(activityMetadataSchema.safeParse(fits).success).toBe(true);
    expect(activityMetadataSchema.safeParse(over).success).toBe(false);
  });

  it('cuts UTF-8 text at a character boundary', () => {
    expect(truncateUtf8('abc', 3)).toEqual({ text: 'abc', truncated: false });
    expect(truncateUtf8('abé', 3)).toEqual({ text: 'ab', truncated: true });
    expect(truncateUtf8('a😀b', 4)).toEqual({ text: 'a', truncated: true });
    expect(truncateUtf8('a😀b', 5)).toEqual({ text: 'a😀', truncated: true });
  });
});

describe('the decoder', () => {
  const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
  const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
    fixtures: { file: string; kind: string }[];
  };
  const { db, sqlite, path } = createTestDatabase('activity-decoder');
  afterAll(() => {
    sqlite.close();
    cleanupTestDatabase(path);
  });
  const read = (id: string) =>
    toActivity(
      db
        .select()
        .from(schema.operationLogs)
        .all()
        .find((row) => row.id === id)!
    );

  it('reads the log rows of every seeded v1 fixture as MongoDB activity, with no rewrite', () => {
    for (const fixture of manifest.fixtures.filter((f) => f.kind === 'seeded')) {
      const store = new Database(':memory:');
      store.exec('PRAGMA foreign_keys = OFF');
      store.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture.file), 'utf8')}\nCOMMIT;`);
      runStages(store, {
        stages: STAGES,
        appVersion: '2.1.0-test',
        detectedFormat: 'v1:unmatched',
        backupFile: 'monghoul.db'
      });
      const before = store.query('SELECT * FROM operation_logs ORDER BY id').all();
      const rows = drizzle(store, { schema }).select().from(schema.operationLogs).all();
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const activity = toActivity(row);
        expect(activity).toMatchObject({
          version: 1,
          logId: row.id,
          operationId: row.id,
          providerId: 'mongodb',
          state: row.status,
          durationMs: row.durationMs
        });
        expect(activity.detailUnavailable).toBeUndefined();
        expect(activity.finishedAt).toBe(row.createdAt.toISOString());
      }
      expect(store.query('SELECT * FROM operation_logs ORDER BY id').all()).toEqual(before);
    }
  });

  it('maps each legacy type and reads the names, the times, the counts and the capture', () => {
    const types = Object.keys(LEGACY_KINDS);
    types.forEach((type, n) => {
      sqlite
        .query(
          `INSERT INTO operation_logs (id, operation_type, connection_id, connection_name, db_name,
             collection_name, query_code, query_response, duration_ms, status, error, result_metadata,
             origin, created_at)
           VALUES (?, ?, NULL, 'Gone profile', 'shop', 'orders', ?, ?, 1500, ?, ?, ?, ?, 1700000000)`
        )
        .run(
          `legacy-${n}`,
          type,
          n === 0 ? 'db.orders.find()' : null,
          n === 0 ? '[{"a":1}]' : null,
          n === 1 ? 'error' : 'success',
          n === 1 ? 'boom' : null,
          n === 0 ? '{"documentCount":3}' : null,
          n === 2 ? 'mcp' : null
        );
    });

    // The taxonomy written out here, so a change to the decoder's own table fails.
    const expected: Record<string, [string, string]> = {
      query: ['query', 'execute'],
      export: ['transfer', 'export'],
      import: ['transfer', 'import'],
      copy: ['transfer', 'copy'],
      rename: ['administration', 'rename'],
      delete: ['administration', 'drop'],
      create: ['administration', 'create'],
      other: ['administration', 'other']
    };
    expect(types.sort()).toEqual(Object.keys(expected).sort());
    for (const type of types) {
      const [category, action] = expected[type] as [string, string];
      expect({ type, ...read(`legacy-${Object.keys(LEGACY_KINDS).indexOf(type)}`) }).toMatchObject({
        type,
        category,
        action
      });
    }
    expect(read('legacy-0')).toMatchObject({
      origin: 'user',
      source: 'legacy',
      connectionId: null,
      targetSnapshot: {
        kind: 'saved',
        profileId: null,
        label: 'Gone profile',
        native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
      },
      startedAt: '2023-11-14T22:13:18.500Z',
      finishedAt: '2023-11-14T22:13:20.000Z',
      counts: { returned: '3' },
      capture: { request: 'stored', response: 'stored' },
      summary: 'query.execute: Gone profile'
    });
    expect(read('legacy-1')).toMatchObject({
      state: 'error',
      error: { code: 'OPERATION_FAILED', message: 'boom' },
      capture: { request: 'unavailable', response: 'unavailable' }
    });
    expect(read('legacy-2')).toMatchObject({ origin: 'mcp', source: 'mcp' });
  });

  it('bounds a legacy message and says so', () => {
    sqlite
      .query(
        `INSERT INTO operation_logs (id, operation_type, duration_ms, status, error, created_at)
         VALUES ('legacy-long', 'query', 1, 'error', ?, 1700000000)`
      )
      .run('é'.repeat(ACTIVITY_BOUNDS.messageBytes));
    const activity = read('legacy-long');
    const message = activity.error?.message ?? '';
    expect(message.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(message, 'utf8')).toBeLessThanOrEqual(ACTIVITY_BOUNDS.messageBytes);
    expect(activity.truncated).toEqual({ message: true });
  });

  it('reads a version 1 row through the schemas, and an unknown one as unavailable, kept', () => {
    const insert = (id: string, version: number, target: string, metadata: string) =>
      sqlite
        .query(
          `INSERT INTO operation_logs (id, operation_id, activity_version, provider_id, category, action,
             origin, source, target_snapshot, activity_metadata, status, error, duration_ms, created_at,
             started_at, finished_at)
           VALUES (?, ?, ?, 'postgresql', 'query', 'execute', 'system', 'background', ?, ?, 'unknown',
             'lost reply', 40, 1700000010, 1700000009, 1700000010)`
        )
        .run(id, `op-${id}`, version, target, metadata);
    const target = JSON.stringify({
      kind: 'saved',
      version: 1,
      profileId: 'pg1',
      label: 'Warehouse',
      native: { providerId: 'postgresql', locator: TABLE }
    });
    const metadata = JSON.stringify({
      version: 1,
      capture: { request: 'suppressed', response: 'unavailable' },
      error: { code: 'WRITE_OUTCOME_UNKNOWN', sqlState: '08006' },
      writeOutcome: 'unknown',
      counts: { affected: '7' }
    });
    insert('v1', 1, target, metadata);
    insert('v9', 9, target, metadata);
    insert('broken', 1, '{"kind":"saved"', metadata);

    expect(read('v1')).toMatchObject({
      operationId: 'op-v1',
      providerId: 'postgresql',
      origin: 'system',
      state: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', sqlState: '08006', message: 'lost reply' },
      counts: { affected: '7' },
      targetSnapshot: { native: { providerId: 'postgresql', locator: TABLE } },
      startedAt: '2023-11-14T22:13:29.000Z'
    });
    expect(read('v1').detailUnavailable).toBeUndefined();
    expect(read('v9')).toMatchObject({ detailUnavailable: true, state: 'unknown' });
    expect(read('broken')).toMatchObject({
      detailUnavailable: true,
      targetSnapshot: { kind: 'app', label: 'Unavailable' }
    });
    // The stored rows stay as they were written.
    expect(
      sqlite.query("SELECT target_snapshot FROM operation_logs WHERE id = 'broken'").get()
    ).toEqual({ target_snapshot: '{"kind":"saved"' });
  });

  it('reads a reconnect row with its stage, reason and number; an older row has none', () => {
    sqlite
      .query(
        `INSERT INTO operation_logs (id, operation_id, activity_version, provider_id, category, action,
           origin, source, target_snapshot, activity_metadata, status, error, duration_ms, created_at,
           started_at, finished_at)
         VALUES ('rc', 'reconnect:pg1:x', 1, 'postgresql', 'connection', 'reconnect', 'system',
           'background', ?, ?, 'error', 'refused', 12, 1700000020, 1700000020, 1700000020)`
      )
      .run(
        JSON.stringify({ kind: 'saved', version: 1, profileId: 'pg1', label: 'Warehouse' }),
        JSON.stringify({
          version: 1,
          capture: { request: 'unavailable', response: 'unavailable' },
          error: { code: 'CONNECTION_REFUSED', phase: 'tcp' },
          reason: 'connection-lost',
          attempt: 2
        })
      );
    expect(read('rc')).toMatchObject({
      category: 'connection',
      action: 'reconnect',
      origin: 'system',
      reason: 'connection-lost',
      attempt: 2,
      error: { code: 'CONNECTION_REFUSED', phase: 'tcp', message: 'refused' }
    });
    expect(read('rc').detailUnavailable).toBeUndefined();
    expect(read('v1').reason).toBeUndefined();
    expect(read('v1').attempt).toBeUndefined();
    expect(read('legacy-0').reason).toBeUndefined();
  });
});
