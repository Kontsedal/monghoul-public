import { describe, expect, it } from 'bun:test';
import { CH_CATALOG_PAGE } from '@shared/providers/clickhouse/clickhouseLimits';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseCatalogPageSchema,
  clickhouseCatalogRequestSchema
} from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSchema';
import { clickhouseLocatorKey } from '@sidecar/providers/clickhouse/catalog/clickhouseLocator';

/** The ClickHouse catalog's request and page schemas. */

const DATABASE = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database: 'shop'
} as const;

const request = (over: Record<string, unknown> = {}) => ({
  connectionId: 'ch-1',
  providerId: 'clickhouse',
  parent: DATABASE,
  pageSize: 200,
  refresh: false,
  showSystem: false,
  ...over
});
const okRequest = (value: unknown) => clickhouseCatalogRequestSchema.safeParse(value).success;

describe('clickhouseCatalogRequestSchema', () => {
  it('takes a root and a database listing', () => {
    expect(okRequest(request({ parent: null }))).toBe(true);
    expect(okRequest(request())).toBe(true);
    expect(okRequest(request({ kinds: ['table', 'view'], nextToken: 'a.b' }))).toBe(true);
  });

  it('refuses an empty connection ID', () => {
    expect(okRequest(request({ connectionId: '' }))).toBe(false);
  });

  it('keeps the page size between 1 and the maximum', () => {
    expect(okRequest(request({ pageSize: CH_CATALOG_PAGE.max }))).toBe(true);
    expect(okRequest(request({ pageSize: CH_CATALOG_PAGE.max + 1 }))).toBe(false);
    expect(okRequest(request({ pageSize: 0 }))).toBe(false);
    expect(okRequest(request({ pageSize: 1.5 }))).toBe(false);
  });

  it('keeps the token between 1 and 4096 characters', () => {
    expect(okRequest(request({ nextToken: 'a'.repeat(4096) }))).toBe(true);
    expect(okRequest(request({ nextToken: 'a'.repeat(4097) }))).toBe(false);
    expect(okRequest(request({ nextToken: '' }))).toBe(false);
  });

  it('refuses kinds on a root listing', () => {
    expect(okRequest(request({ parent: null, kinds: ['table'] }))).toBe(false);
  });

  it('refuses kinds that are not sorted, repeat, are empty or unknown', () => {
    expect(okRequest(request({ kinds: ['view', 'table'] }))).toBe(false);
    expect(okRequest(request({ kinds: ['table', 'table'] }))).toBe(false);
    expect(okRequest(request({ kinds: [] }))).toBe(false);
    expect(okRequest(request({ kinds: ['index'] }))).toBe(false);
    expect(
      okRequest(request({ kinds: ['dictionary', 'materialized-view', 'table', 'view'] }))
    ).toBe(true);
  });

  it('refuses a key that it does not know', () => {
    expect(okRequest(request({ extra: 1 }))).toBe(false);
    expect(okRequest(request({ parent: { ...DATABASE, extra: 1 } }))).toBe(false);
  });
});

const TABLE: ClickhouseLocator = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'shop',
  name: 'orders'
};
const KEY = clickhouseLocatorKey(TABLE);

const item = (over: Record<string, unknown> = {}) => ({
  id: `pr:${KEY}`,
  locator: TABLE,
  kind: 'table',
  name: 'orders',
  parentKey: 'root',
  hasChildren: false,
  metadata: {
    kind: 'table',
    engine: 'MergeTree',
    comment: '',
    totalRows: '10',
    totalBytes: null
  },
  ...over
});
const page = (over: Record<string, unknown> = {}) => ({
  providerId: 'clickhouse',
  items: [item()],
  nextToken: null,
  observedAt: 1,
  complete: true,
  coverage: 'complete',
  listedAt: 1,
  ...over
});
const okPage = (value: unknown) => clickhouseCatalogPageSchema.safeParse(value).success;

describe('clickhouseCatalogPageSchema', () => {
  it('takes a page of items', () => {
    expect(okPage(page())).toBe(true);
    expect(okPage(page({ items: [] }))).toBe(true);
  });

  it('takes every coverage, the stale one too', () => {
    for (const coverage of ['never', 'partial', 'complete', 'stale'])
      expect(okPage(page({ coverage }))).toBe(true);
    expect(okPage(page({ coverage: 'old' }))).toBe(false);
  });

  it('refuses an item ID that is not pr: and exactly 64 hex characters', () => {
    expect(okPage(page({ items: [item({ id: `pr:${KEY}0` })] }))).toBe(false);
    expect(okPage(page({ items: [item({ id: `pr:${KEY}-tail` })] }))).toBe(false);
    expect(okPage(page({ items: [item({ id: `x:${KEY}` })] }))).toBe(false);
  });

  it('refuses an item with an empty parent key', () => {
    expect(okPage(page({ items: [item({ parentKey: '' })] }))).toBe(false);
  });

  it('refuses a key that it does not know', () => {
    expect(okPage(page({ extra: 1 }))).toBe(false);
    expect(okPage(page({ items: [item({ extra: 1 })] }))).toBe(false);
  });
});
