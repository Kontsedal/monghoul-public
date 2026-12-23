import { describe, expect, it } from 'bun:test';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  postgresqlCatalogPageSchema,
  postgresqlCatalogRequestSchema
} from '@sidecar/providers/postgresql/contract/postgresqlCatalogSchema';
import {
  locatorKey,
  parentKey,
  providerResourceId
} from '@sidecar/providers/postgresql/contract/postgresqlLocator';

/** The PostgreSQL catalog's request and page schemas. */

const DATABASE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database: 'shop'
} as const;
const SCHEMA = { ...DATABASE, kind: 'schema', schema: 'sales' } as const;

const request = (over: Record<string, unknown> = {}) => ({
  connectionId: 'pg-1',
  providerId: 'postgresql',
  parent: SCHEMA,
  pageSize: 200,
  refresh: false,
  showSystem: false,
  ...over
});

const ok = (value: unknown) => postgresqlCatalogRequestSchema.safeParse(value).success;

describe('postgresqlCatalogRequestSchema', () => {
  it('takes a root, a database and a schema listing', () => {
    expect(ok(request({ parent: null }))).toBe(true);
    expect(ok(request({ parent: DATABASE }))).toBe(true);
    expect(ok(request({ kinds: ['table', 'view'], nextToken: 'a.b' }))).toBe(true);
  });

  it('refuses kinds on a root or a database listing', () => {
    expect(ok(request({ parent: null, kinds: ['table'] }))).toBe(false);
    expect(ok(request({ parent: DATABASE, kinds: ['table'] }))).toBe(false);
  });

  it('refuses kinds that are not sorted, repeat, are empty or unknown', () => {
    expect(ok(request({ kinds: ['view', 'table'] }))).toBe(false);
    expect(ok(request({ kinds: ['table', 'table'] }))).toBe(false);
    expect(ok(request({ kinds: [] }))).toBe(false);
    expect(ok(request({ kinds: ['index'] }))).toBe(false);
  });

  it('refuses a page size out of range, an unknown key, an object parent and no provider', () => {
    expect(ok(request({ pageSize: 0 }))).toBe(false);
    expect(ok(request({ pageSize: 501 }))).toBe(false);
    expect(ok(request({ pageSize: 500 }))).toBe(true);
    expect(ok(request({ extra: 1 }))).toBe(false);
    expect(ok(request({ parent: { ...SCHEMA, kind: 'table', name: 'orders' } }))).toBe(false);
    const { providerId: _p, ...noProvider } = request();
    expect(ok(noProvider)).toBe(false);
  });

  it('refuses a NUL in an identifier and an over-long token', () => {
    expect(ok(request({ parent: { ...SCHEMA, schema: 'a\u0000b' } }))).toBe(false);
    expect(ok(request({ nextToken: 'x'.repeat(4097) }))).toBe(false);
  });
});

describe('postgresqlCatalogPageSchema', () => {
  const locator: PostgresqlLocator = { ...SCHEMA, kind: 'table', name: 'orders' };
  const item = {
    id: providerResourceId('pg-1', locatorKey(locator)),
    locator,
    kind: 'table',
    name: 'orders',
    parentKey: parentKey(locator),
    hasChildren: false,
    metadata: { kind: 'table', estimatedRows: null, partitioned: false, canSelectTable: true }
  };
  const page = (items: unknown[]) => ({
    providerId: 'postgresql',
    items,
    nextToken: null,
    observedAt: 1,
    complete: true,
    coverage: 'complete',
    listedAt: 1
  });

  it('takes an item whose locator and metadata name its kind', () => {
    expect(postgresqlCatalogPageSchema.safeParse(page([item])).success).toBe(true);
  });

  it('refuses an item whose kind, locator kind or metadata kind differ', () => {
    expect(postgresqlCatalogPageSchema.safeParse(page([{ ...item, kind: 'view' }])).success).toBe(
      false
    );
    expect(
      postgresqlCatalogPageSchema.safeParse(page([{ ...item, metadata: { kind: 'sequence' } }]))
        .success
    ).toBe(false);
  });

  it('refuses an ID that is not a resource ID and a negative estimate', () => {
    expect(postgresqlCatalogPageSchema.safeParse(page([{ ...item, id: 'db:x' }])).success).toBe(
      false
    );
    expect(
      postgresqlCatalogPageSchema.safeParse(
        page([{ ...item, metadata: { ...item.metadata, estimatedRows: -1 } }])
      ).success
    ).toBe(false);
  });
});
