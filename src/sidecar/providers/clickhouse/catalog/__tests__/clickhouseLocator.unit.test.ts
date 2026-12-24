import { describe, expect, it } from 'bun:test';
import {
  clickhouseLocatorKeyText,
  kindOfEngine
} from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhouseLocatorSchema } from '@sidecar/providers/clickhouse/catalog/clickhouseLocator';

/**
 * ClickHouse's locator: the kinds from the engine, the strict schema, and the key text.
 */

describe("ClickHouse's locator", () => {
  it('has a database and four object kinds, from the engine', () => {
    const table = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'db',
      name: 'odd.name é'
    };
    expect(clickhouseLocatorSchema.parse(table)).toEqual(table as never);
    expect(clickhouseLocatorSchema.safeParse({ ...table, schema: 'x' }).success).toBe(false);
    expect(clickhouseLocatorSchema.safeParse({ ...table, kind: 'sequence' }).success).toBe(false);
    expect(
      ['View', 'MaterializedView', 'Dictionary', 'MergeTree', 'Log', 'Memory', 'Distributed'].map(
        kindOfEngine
      )
    ).toEqual(['view', 'materialized-view', 'dictionary', 'table', 'table', 'table', 'table']);
  });

  it('gives equal locators equal key text and others another', () => {
    const a = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'a.b',
      name: 'c'
    } as const;
    const b = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'a',
      name: 'b.c'
    } as const;
    expect(clickhouseLocatorKeyText(a)).toBe(clickhouseLocatorKeyText({ ...a }));
    expect(clickhouseLocatorKeyText(a)).not.toBe(clickhouseLocatorKeyText(b));
    expect(
      clickhouseLocatorKeyText({
        version: 1,
        providerId: 'clickhouse',
        kind: 'database',
        database: 'a'
      })
    ).not.toBe(clickhouseLocatorKeyText({ ...a, kind: 'view' }));
  });
});
