import {
  copyTextFor,
  pathPart,
  rowActions
} from '@renderer/features/commandPalette/commandPalette.actions';
import { navigateTo } from '@renderer/features/commandPalette/commandPalette.navigate';
import type {
  PaletteCandidate,
  PaletteObject,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';
import { __resetServicesForTest, registerModalService } from '@renderer/platform/services';
import { connectionRow, favoriteRow, mongoCollectionRow } from '@tests/helpers/client/paletteRows';
import { describe, expect, it, vi } from 'vitest';

const collection = (dbName?: string, collectionName?: string): PaletteCandidate =>
  mongoCollectionRow({
    id: 'collection:x',
    label: collectionName ?? '',
    dbName: dbName ?? '',
    collectionName: collectionName ?? ''
  });

describe('the copy path', () => {
  it('keeps a plain name and quotes any other', () => {
    expect(pathPart('orders_2-b')).toBe('orders_2-b');
    expect(pathPart('order.items')).toBe('"order.items"');
    expect(pathPart('a b')).toBe('"a b"');
  });

  it('copies nothing for a collection row with no names', () => {
    expect(copyTextFor(collection('shop', 'orders'))).toBe('shop.orders');
    expect(copyTextFor(collection('shop'))).toBeNull();
    expect(copyTextFor(collection(undefined, 'orders'))).toBeNull();
  });
});

/**
 * A saved query's row offers Assign connection on Mod+Enter; the picker keeps the pick and opens no
 * tab. A note has no connection to assign.
 */
describe('a saved query row in Ctrl+K', () => {
  const KEYS = { enter: 'Enter', modEnter: 'Ctrl+Enter', modC: 'Ctrl+C' };
  const savedRow = (type: 'query' | 'markdown'): PaletteCandidate =>
    favoriteRow({
      id: 'favorite:f1',
      connectionId: '',
      connectionName: 'No connection (was Prod)',
      favorite: { id: 'f1', type, code: 'db.orders.find({})' } as never
    });

  it('offers Open, Assign connection and Copy for a query, and no Assign for a note', () => {
    expect(rowActions(savedRow('query'), KEYS).map((a) => [a.id, a.label])).toEqual([
      ['primary', 'Open query'],
      ['secondary', 'Assign connection'],
      ['copy', 'Copy code']
    ]);
    expect(rowActions(savedRow('markdown'), KEYS).map((a) => a.id)).toEqual(['primary', 'copy']);
  });

  it('Enter in a detached window leaves the picker in front', async () => {
    const openRegistry = vi.fn();
    registerModalService({ close: vi.fn(), closeAll: vi.fn(), openRegistry });
    const env = {
      trpc: { workspace: { get: { query: vi.fn(async () => ({ tabs: {} })) } } },
      events: {},
      focusWindow: vi.fn(async () => {}),
      detachedTabId: 'tab-detached',
      shell: () => undefined,
      defaultCode: () => ''
    };
    const row = { ...savedRow('query'), favorite: { id: 'f1', type: 'query' } as never };
    await navigateTo(env as never, row, 'primary');
    expect(openRegistry).toHaveBeenCalledWith('pick-connection', {
      purpose: 'open',
      favoriteId: 'f1'
    });
    expect(env.focusWindow).not.toHaveBeenCalled();
    __resetServicesForTest();
  });

  it('Mod+Enter opens the picker to assign, and opens no tab', async () => {
    const openRegistry = vi.fn();
    registerModalService({ close: vi.fn(), closeAll: vi.fn(), openRegistry });
    const env = {
      trpc: { workspace: { get: { query: vi.fn() } } },
      events: {},
      focusWindow: vi.fn(),
      detachedTabId: null,
      shell: () => undefined,
      defaultCode: () => ''
    };
    await navigateTo(env as never, savedRow('query'), 'secondary');
    expect(openRegistry).toHaveBeenCalledWith('pick-connection', {
      purpose: 'assign',
      favoriteId: 'f1'
    });
    expect(env.trpc.workspace.get.query).not.toHaveBeenCalled();
    __resetServicesForTest();
  });
});

describe('a SQL row in Ctrl+K', () => {
  const KEYS = { enter: 'Enter', modEnter: 'Ctrl+Enter', modC: 'Ctrl+C' };
  const LOCATOR = {
    version: 1,
    providerId: 'postgresql',
    kind: 'view',
    database: 'warehouse',
    schema: 'sales',
    name: 'order lines'
  } as const;
  const object: SqlObjectCandidate = {
    id: 'sqlObject:pg1:x',
    kind: 'sqlObject',
    category: 'collection',
    connectionId: 'pg1',
    connectionName: 'Analytics',
    dbName: 'warehouse',
    schemaName: 'sales',
    label: 'order lines',
    providerId: 'postgresql',
    object: {
      providerId: 'postgresql',
      kind: 'view',
      locator: LOCATOR,
      locatorKey: 'k',
      coverage: 'complete',
      cachedAt: 5,
      availability: 'available'
    }
  };
  /** The row with another locator. */
  const withLocator = (locator: PaletteObject['locator']): SqlObjectCandidate => ({
    ...object,
    providerId: locator.providerId,
    object: { ...object.object, locator, providerId: locator.providerId }
  });
  const env = () => ({
    trpc: {},
    events: { navigateToConnection: { emit: vi.fn() }, navigateToCollection: { emit: vi.fn() } },
    focusWindow: vi.fn(async () => {}),
    detachedTabId: null,
    shell: () => undefined,
    defaultCode: () => '',
    openSqlObject: vi.fn(async () => 't-new'),
    openSqlDraft: vi.fn(async () => 't-draft'),
    openDetails: vi.fn()
  });

  it('opens a table with Browse, copies its schema and name, and no collection tab opens', async () => {
    expect(rowActions(object, KEYS).map((a) => [a.id, a.label])).toEqual([
      ['primary', 'Open Browse'],
      ['secondary', 'Open SELECT draft'],
      ['copy', 'Copy name']
    ]);
    expect(copyTextFor(object)).toBe('"sales"."order lines"');
    // The engine's own quoting, as the sidebar copies it.
    const mixed = { ...LOCATOR, schema: 'Sales', name: 'Or"ders' };
    expect(copyTextFor(withLocator(mixed))).toBe('"Sales"."Or""ders"');
    const hits = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: 'my-db',
      name: 'hits'
    } as const;
    expect(copyTextFor(withLocator(hits))).toBe('`my-db`.`hits`');
    const e = env();
    await navigateTo(e as never, object, 'primary');
    expect(e.openSqlObject).toHaveBeenCalledWith('pg1', LOCATOR);
    expect(e.openSqlDraft).not.toHaveBeenCalled();
    expect(e.events.navigateToCollection.emit).not.toHaveBeenCalled();
  });

  it('Mod+Enter opens a SELECT draft that does not run: the draft call, never Browse', async () => {
    const e = env();
    await navigateTo(e as never, object, 'secondary');
    expect(e.openSqlDraft).toHaveBeenCalledWith('pg1', LOCATOR);
    expect(e.openSqlObject).not.toHaveBeenCalled();
  });

  it('a routine, a sequence or a type opens its details on Enter and nothing on Mod+Enter', async () => {
    const total = {
      version: 1,
      providerId: 'postgresql',
      kind: 'function',
      database: 'warehouse',
      schema: 'sales',
      name: 'total',
      inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
    } as PaletteObject['locator'];
    const routine = withLocator(total);
    routine.object.kind = 'function';
    expect(rowActions(routine, KEYS).map((a) => [a.id, a.label])).toEqual([
      ['primary', 'View details'],
      ['copy', 'Copy name']
    ]);
    // The quoted name with its input types, as the sidebar's Copy Name has it.
    expect(copyTextFor(routine)).toBe('"sales"."total"("pg_catalog"."int4")');
    const e = env();
    await navigateTo(e as never, routine, 'primary');
    expect(e.openDetails).toHaveBeenCalledWith('pg1', 'Analytics', total);
    await navigateTo(e as never, routine, 'secondary');
    expect(e.openDetails).toHaveBeenCalledTimes(1);
    expect(e.openSqlObject).not.toHaveBeenCalled();
    expect(e.openSqlDraft).not.toHaveBeenCalled();

    const sequence = withLocator({ ...LOCATOR, kind: 'sequence', name: 'ids' });
    sequence.object.kind = 'sequence';
    expect(rowActions(sequence, KEYS).map((a) => a.label)).toEqual(['View details', 'Copy name']);
    expect(copyTextFor(sequence)).toBe('"sales"."ids"');
  });

  it('a pinned object a listing found gone only copies its name, and Enter opens nothing', async () => {
    const gone: SqlObjectCandidate = {
      ...object,
      object: { ...object.object, availability: 'unavailable' }
    };
    expect(rowActions(gone, KEYS).map((a) => [a.id, a.label])).toEqual([['copy', 'Copy name']]);
    const e = env();
    await navigateTo(e as never, gone, 'primary');
    expect(e.openSqlObject).not.toHaveBeenCalled();
  });

  it("a SQL profile's row reveals it, and Mod+Enter refreshes nothing", async () => {
    const connection: PaletteCandidate = connectionRow({
      id: 'connection:ch1',
      connectionId: 'ch1',
      connectionName: 'Events',
      label: 'Events',
      providerId: 'clickhouse'
    });
    expect(rowActions(connection, KEYS).map((a) => a.label)).toEqual(['Reveal in sidebar']);
    const e = env();
    await navigateTo(e as never, connection, 'secondary');
    expect(e.events.navigateToConnection.emit).toHaveBeenCalledWith({ connectionId: 'ch1' });
  });
});
