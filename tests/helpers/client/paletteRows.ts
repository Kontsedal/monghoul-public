/**
 * Palette rows for the tests, one builder per kind. Each gives the fields a builder in
 * `features/commandPalette/` always sets, so a row a test makes is a row the palette could make; the
 * test passes what it is about.
 */
import type {
  ClosedTabCandidate,
  CommandCandidate,
  ConnectionCandidate,
  FavoriteCandidate,
  MongoCollectionCandidate,
  MongoDatabaseCandidate,
  OpenTabCandidate,
  PaletteCandidate,
  PaletteKind,
  RedisDatabaseCandidate,
  RedisKeyCandidate,
  SqlObjectCandidate
} from '@renderer/features/commandPalette/commandPalette.types';

export const openTabRow = (over: Partial<OpenTabCandidate> = {}): OpenTabCandidate => ({
  id: 'openTab:t1',
  kind: 'openTab',
  category: 'openTab',
  connectionId: '',
  connectionName: '',
  label: 'Tab',
  tabId: 't1',
  tabType: 'query',
  isCurrentTab: false,
  ...over
});

export const closedTabRow = (over: Partial<ClosedTabCandidate> = {}): ClosedTabCandidate => ({
  id: 'closedTab:t1',
  kind: 'closedTab',
  category: 'closedTab',
  connectionId: '',
  connectionName: '',
  label: 'Tab',
  tabId: 't1',
  tabType: 'query',
  ...over
});

export const favoriteRow = (over: Partial<FavoriteCandidate> = {}): FavoriteCandidate => ({
  id: 'favorite:f1',
  kind: 'favorite',
  category: 'favoriteQuery',
  connectionId: '',
  connectionName: '',
  label: 'Favorite',
  dbName: '',
  favorite: { id: 'f1', type: 'query', name: 'Favorite', code: '' } as never,
  ...over
});

export const connectionRow = (over: Partial<ConnectionCandidate> = {}): ConnectionCandidate => ({
  id: 'connection:c1',
  kind: 'connection',
  category: 'connection',
  connectionId: 'c1',
  connectionName: 'Local',
  label: 'Local',
  ...over
});

export const mongoDatabaseRow = (
  over: Partial<MongoDatabaseCandidate> = {}
): MongoDatabaseCandidate => ({
  id: 'db:c1:shop',
  kind: 'mongoDatabase',
  category: 'database',
  connectionId: 'c1',
  connectionName: 'Local',
  label: 'shop',
  dbName: 'shop',
  isUnsynced: false,
  ...over
});

export const mongoCollectionRow = (
  over: Partial<MongoCollectionCandidate> = {}
): MongoCollectionCandidate => ({
  id: 'collection:c1:shop:orders',
  kind: 'mongoCollection',
  category: 'collection',
  connectionId: 'c1',
  connectionName: 'Local',
  label: 'orders',
  dbName: 'shop',
  collectionName: 'orders',
  ...over
});

export const sqlObjectRow = (
  over: Partial<SqlObjectCandidate> & Pick<SqlObjectCandidate, 'object'>
): SqlObjectCandidate => ({
  id: 'object:x',
  kind: 'sqlObject',
  category: 'collection',
  connectionId: 'pg1',
  connectionName: 'Orders',
  label: 'orders',
  dbName: 'shop',
  providerId: over.object.providerId,
  ...over
});

export const redisDatabaseRow = (
  over: Partial<RedisDatabaseCandidate> = {}
): RedisDatabaseCandidate => ({
  id: 'redisDatabase:rd1:0',
  kind: 'redisDatabase',
  category: 'database',
  connectionId: 'rd1',
  connectionName: 'Cache',
  providerId: 'redis',
  label: 'db0',
  dbName: 'db0',
  database: 0,
  ...over
});

export const redisKeyRow = (over: Partial<RedisKeyCandidate> = {}): RedisKeyCandidate => ({
  id: 'redisKey:pin1',
  kind: 'redisKey',
  category: 'collection',
  connectionId: 'rd1',
  connectionName: 'Cache',
  providerId: 'redis',
  label: 'user:1',
  dbName: 'db0',
  isPinned: true,
  key: { database: 0, base64: 'dXNlcjox' },
  ...over
});

export const commandRow = (over: Partial<CommandCandidate> = {}): CommandCandidate => ({
  id: 'command:sidebar.toggle',
  kind: 'command',
  category: 'command',
  connectionId: '',
  connectionName: '',
  commandId: 'sidebar.toggle',
  label: 'Toggle sidebar',
  commandCategory: 'View',
  keys: [],
  ...over
});

/** The rows of one kind, narrowed: `rowsOf(rows, 'sqlObject')[0].object` type-checks. */
export function rowsOf<K extends PaletteKind>(
  rows: readonly PaletteCandidate[],
  kind: K
): Extract<PaletteCandidate, { kind: K }>[] {
  return rows.filter((row): row is Extract<PaletteCandidate, { kind: K }> => row.kind === kind);
}

/** The row narrowed to `kind`, or a thrown error naming what it was. */
export function asKind<K extends PaletteKind>(
  row: PaletteCandidate | null | undefined,
  kind: K
): Extract<PaletteCandidate, { kind: K }> {
  if (row?.kind !== kind) throw new Error(`expected a ${kind} row, got ${row?.kind ?? 'none'}`);
  return row as Extract<PaletteCandidate, { kind: K }>;
}

/** A field of whichever member the row is, for a case that reads one field across kinds. */
export function fieldOf(row: PaletteCandidate | null | undefined, name: string): unknown {
  return row ? (row as unknown as Record<string, unknown>)[name] : undefined;
}
