import {
  isCatalogMap,
  joinSql,
  mapEngine,
  nodeRelation,
  openSqlDraft
} from '@renderer/features/databaseMap/databaseMap.sql';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { describe, expect, it, vi } from 'vitest';

/**
 * A SQL map's drafts in its engine (PostgreSQL and ClickHouse): a node's Browse locator, a line's
 * join and a finding's draft take the map's engine, its quoting and, for ClickHouse, no schema.
 */

const mapOf = (providerId: 'postgresql' | 'clickhouse'): DatabaseMap =>
  ({
    connectionId: 'c1',
    dbName: 'shop',
    providerId,
    collections: [
      {
        name: providerId === 'clickhouse' ? 'events' : 'sales.events',
        relation: { schema: providerId === 'clickhouse' ? 'shop' : 'sales', name: 'events' },
        kind: 'table',
        status: 'done',
        fields: []
      },
      {
        name: providerId === 'clickhouse' ? 'odd`name' : 'sales.users',
        relation: { schema: providerId === 'clickhouse' ? 'shop' : 'sales', name: 'odd`name' },
        kind: 'view',
        status: 'done',
        fields: []
      }
    ],
    relationships: [],
    findings: []
  }) as unknown as DatabaseMap;

const line = (source: string, target: string): DatabaseMapRelationship =>
  ({
    id: 'l1',
    source: { collection: source, path: 'user_id' },
    target: { collection: target, path: 'id' }
  }) as DatabaseMapRelationship;

describe("a SQL map's drafts by engine", () => {
  it("a ClickHouse node's Browse locator names its database and no schema", () => {
    const map = mapOf('clickhouse');
    expect(isCatalogMap(map)).toBe(true);
    expect(mapEngine(map)).toBe('clickhouse');
    expect(nodeRelation(map, 'odd`name')).toEqual({
      version: 1,
      providerId: 'clickhouse',
      kind: 'view',
      database: 'shop',
      name: 'odd`name'
    });
    expect(nodeRelation(mapOf('postgresql'), 'sales.events')).toMatchObject({
      providerId: 'postgresql',
      schema: 'sales'
    });
  });

  it("a line's join quotes by the engine", () => {
    expect(joinSql(mapOf('clickhouse'), line('events', 'odd`name'))).toBe(
      [
        'SELECT *',
        'FROM `shop`.`events` AS s',
        'JOIN `shop`.`odd\\`name` AS t',
        '  ON s.`user_id` = t.`id`',
        'LIMIT 100'
      ].join('\n')
    );
    expect(joinSql(mapOf('postgresql'), line('sales.events', 'sales.users'))).toContain(
      'FROM "sales"."events" AS s'
    );
  });

  it("a draft takes the map's engine, and ClickHouse's has no schema", async () => {
    const mutate = vi.fn(async (_input: { request: unknown }) => ({ id: 't1' }));
    const deps = {
      trpc: { providerTabs: { create: { mutate } } },
      toast: { error: vi.fn() },
      editorBuffer: { requestFocus: vi.fn() },
      platform: {}
    };
    await openSqlDraft(
      deps as never,
      { connectionId: 'c1', dbName: 'shop', providerId: 'clickhouse' },
      'ignored',
      'events + users',
      'SELECT 1'
    );
    await openSqlDraft(
      deps as never,
      { connectionId: 'c1', dbName: 'shop' },
      'sales',
      't',
      'SELECT 2'
    );
    expect(mutate.mock.calls.map(([input]) => input.request)).toEqual([
      expect.objectContaining({ providerId: 'clickhouse', schema: null, text: 'SELECT 1' }),
      expect.objectContaining({ providerId: 'postgresql', schema: 'sales', text: 'SELECT 2' })
    ]);
  });

  it('a SQLite node is a table or view of main; its join and draft have no schema', async () => {
    const map = {
      connectionId: 'c1',
      dbName: 'main',
      providerId: 'sqlite',
      collections: [
        {
          name: 'orders',
          relation: { schema: 'main', name: 'orders' },
          kind: 'table',
          status: 'done',
          fields: []
        },
        {
          name: 'my"users',
          relation: { schema: 'main', name: 'my"users' },
          kind: 'view',
          status: 'done',
          fields: []
        }
      ],
      relationships: [],
      findings: []
    } as unknown as DatabaseMap;
    expect(mapEngine(map)).toBe('sqlite');
    expect(nodeRelation(map, 'my"users')).toEqual({
      version: 1,
      providerId: 'sqlite',
      kind: 'view',
      name: 'my"users'
    });
    expect(joinSql(map, line('orders', 'my"users'))).toBe(
      [
        'SELECT *',
        'FROM "orders" AS s',
        'JOIN "my""users" AS t',
        '  ON s."user_id" = t."id"',
        'LIMIT 100'
      ].join('\n')
    );
    const mutate = vi.fn(async (_input: { request: unknown }) => ({ id: 't1' }));
    const deps = {
      trpc: { providerTabs: { create: { mutate } } },
      toast: { error: vi.fn() },
      editorBuffer: { requestFocus: vi.fn() },
      platform: {}
    };
    await openSqlDraft(
      deps as never,
      { connectionId: 'c1', dbName: 'main', providerId: 'sqlite' },
      'main',
      'orders',
      'SELECT 1'
    );
    expect(mutate.mock.calls[0]?.[0].request).toEqual(
      expect.objectContaining({ providerId: 'sqlite', database: 'main', schema: null })
    );
  });
});
