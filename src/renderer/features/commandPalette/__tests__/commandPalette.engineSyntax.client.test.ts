/**
 * The preview names each engine's own syntax, and Copy gives the engine's own quoted name (a name
 * with a quote or a space and a Unicode name too), so a paste reads the same object.
 */
import { copyTextFor } from '@renderer/features/commandPalette/commandPalette.actions';
import type {
  PaletteCandidate,
  PaletteObject,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { objectPreview } from '@renderer/features/commandPalette/preview/commandPalette.objectPreview';
import { buildPreview } from '@renderer/features/commandPalette/preview/commandPalette.preview';
import {
  favoriteRow,
  mongoCollectionRow,
  openTabRow,
  sqlObjectRow
} from '@tests/helpers/client/paletteRows';
import { describe, expect, it } from 'vitest';

const preview = (result: PaletteCandidate) =>
  buildPreview(result, [], { resources: [] }, () => '', 'Ctrl+Enter');

const tab = (tabType: string, code: string): PaletteCandidate =>
  openTabRow({
    id: `openTab:${tabType}`,
    connectionId: 'c1',
    connectionName: 'Local',
    tabType,
    code
  });

type ObjectLocator = PaletteObject['locator'];

function object(
  providerId: 'postgresql' | 'clickhouse' | 'sqlite',
  locator: ObjectLocator
): SqlObjectCandidate {
  return sqlObjectRow({
    id: `object:${providerId}`,
    connectionId: 'c1',
    connectionName: 'Local',
    label: 'name',
    providerId,
    object: {
      providerId,
      kind: 'table',
      locator,
      locatorKey: 'k',
      coverage: 'complete',
      cachedAt: Date.now(),
      availability: 'available'
    }
  });
}

describe('the syntax each engine`s code previews in', () => {
  it('MongoDB code as JavaScript, a SQL draft as SQL, a Redis console as plain text', () => {
    expect(preview(tab('query', 'db.orders.find({})'))?.code?.language).toBe('javascript');
    expect(preview(tab('provider-query', 'SELECT 1'))?.code?.language).toBe('sql');
    expect(preview(tab('redis', 'GET k'))?.code?.language).toBe('plaintext');
  });

  it('a saved query by its engine: MongoDB, SQL and a Redis command', () => {
    const favorite = (fav: Record<string, unknown>): PaletteCandidate =>
      favoriteRow({
        id: 'favorite:f',
        connectionId: 'c1',
        connectionName: 'Local',
        favorite: { code: 'x', ...fav } as never
      });
    expect(preview(favorite({ type: 'query' }))?.code?.language).toBe('javascript');
    expect(preview(favorite({ type: 'query', providerId: 'postgresql' }))?.code?.language).toBe(
      'sql'
    );
    expect(preview(favorite({ type: 'query', request: { kind: 'command' } }))?.code?.language).toBe(
      'plaintext'
    );
  });

  it('a SQL object names its engine`s parent: a schema, a database, a file', () => {
    const words = (result: SqlObjectCandidate) =>
      objectPreview(result, undefined, '').sections?.[0]?.lines;
    expect(
      words(
        object('postgresql', {
          version: 1,
          providerId: 'postgresql',
          kind: 'table',
          database: 'shop',
          schema: 'sales',
          name: 'orders'
        } as ObjectLocator)
      )
    ).toContain('The cached list of this schema is complete.');
    expect(
      words(
        object('clickhouse', {
          version: 1,
          providerId: 'clickhouse',
          kind: 'table',
          database: 'events',
          name: 'hits'
        } as ObjectLocator)
      )
    ).toContain('The cached list of this database is complete.');
    expect(
      words(
        object('sqlite', {
          version: 1,
          providerId: 'sqlite',
          kind: 'table',
          name: 'orders'
        } as ObjectLocator)
      )
    ).toContain('The cached list of this file is complete.');
  });
});

describe('Copy gives the engine`s own quoted name', () => {
  const QUOTED = 'Order "Items"';
  const UNICODE = 'Заказы_日本';

  it('PostgreSQL doubles a quote, and keeps a Unicode name as it is', () => {
    const pg = (schema: string, name: string) =>
      copyTextFor(
        object('postgresql', {
          version: 1,
          providerId: 'postgresql',
          kind: 'table',
          database: 'shop',
          schema,
          name
        } as ObjectLocator)
      );
    expect(pg('sales', QUOTED)).toBe('"sales"."Order ""Items"""');
    expect(pg('продажи', UNICODE)).toBe('"продажи"."Заказы_日本"');
  });

  it('ClickHouse quotes with backticks and escapes one, and keeps a Unicode name', () => {
    const ch = (database: string, name: string) =>
      copyTextFor(
        object('clickhouse', {
          version: 1,
          providerId: 'clickhouse',
          kind: 'table',
          database,
          name
        } as ObjectLocator)
      );
    expect(ch('events', 'hits `raw`')).toBe('`events`.`hits \\`raw\\``');
    expect(ch('события', UNICODE)).toBe('`события`.`Заказы_日本`');
  });

  it('SQLite doubles a quote, and keeps a Unicode name', () => {
    const lite = (name: string) =>
      copyTextFor(
        object('sqlite', {
          version: 1,
          providerId: 'sqlite',
          kind: 'table',
          name
        } as ObjectLocator)
      );
    expect(lite(QUOTED)).toBe('"Order ""Items"""');
    expect(lite(UNICODE)).toBe('"Заказы_日本"');
  });

  it('MongoDB keeps a plain path and quotes a name with a quote or a Unicode letter', () => {
    const mongo = (collectionName: string) =>
      copyTextFor(
        mongoCollectionRow({
          id: 'collection:c',
          connectionId: 'c1',
          connectionName: 'Local',
          label: collectionName,
          dbName: 'shop',
          collectionName
        })
      );
    expect(mongo('orders')).toBe('shop.orders');
    expect(mongo(QUOTED)).toBe('shop."Order \\"Items\\""');
    expect(mongo(UNICODE)).toBe('shop."Заказы_日本"');
  });
});
