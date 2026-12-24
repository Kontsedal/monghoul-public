/**
 * The one pin writer: MongoDB pins in `pinned_collections`, the pins of every other engine in
 * `provider_pins`.
 *
 * A pin and its sidebar node commit together. A pin that exists is returned as it is, so a re-pin
 * is not an error. An unpin removes the pin and its node together.
 *
 * The order of the pinned section is its node order; `pinned_collections.sort_order` is still
 * written and has no reader. A pin keeps its names: a dropped or renamed collection leaves the pin
 * as it is.
 */

import type { ClickhousePin } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { MongoLocator } from '@shared/providers/mongodb/mongoCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import type { RedisPin } from '@shared/providers/redis/redisCatalog';
import type { RedisKeyLocator } from '@shared/providers/redis/redisLocator';
import type { SqlitePin } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';
import type {
  PinnedCollection,
  PinnedCollectionsModel
} from '../../sidebar/pinnedCollectionsModel';
import type { SidebarTreeModel } from '../../sidebar/sidebarTreeModel';
import { clickhouseLocatorKey } from '../clickhouse/catalog/clickhouseLocator';
import type { ClickhousePinsRepository } from '../clickhouse/catalog/clickhousePinsRepository';
import { locatorKey } from '../postgresql/contract/postgresqlLocator';
import {
  POSTGRESQL_PIN_PREFIX,
  type PostgresqlPinsRepository,
  postgresqlPinId
} from '../postgresql/contract/postgresqlPinsRepository';
import { redisLocatorKey } from '../redis/catalog/redisLocator';
import type { RedisPinsRepository } from '../redis/catalog/redisPinsRepository';
import { sqliteLocatorKey } from '../sqlite/catalog/sqliteLocator';
import type { SqlitePinsRepository } from '../sqlite/catalog/sqlitePinsRepository';

/** A pin with the locator of its collection. */
export type ProviderPin = PinnedCollection & {
  locator: Extract<MongoLocator, { kind: 'collection' }>;
  /** The pin's creation time. */
  pinnedAt: string;
};

const withLocator = (pin: PinnedCollection): ProviderPin => ({
  ...pin,
  pinnedAt: pin.createdAt,
  locator: {
    providerId: 'mongodb',
    version: 1,
    kind: 'collection',
    database: pin.dbName,
    collection: pin.collectionName
  }
});

/** What an unpin removed: a MongoDB pin, or a SQL engine's. */
export type RemovedPin =
  | { providerId: 'mongodb'; pin: ProviderPin }
  | {
      providerId: 'postgresql' | 'clickhouse' | 'sqlite' | 'redis';
      id: string;
      connectionId: string;
    };

export class ProviderPinsModel {
  private readonly pins: PinnedCollectionsModel;
  private readonly tree: SidebarTreeModel;
  private readonly postgresql: PostgresqlPinsRepository;
  /** The ClickHouse pins; absent where a caller pins no ClickHouse object. */
  private readonly clickhouse: ClickhousePinsRepository | undefined;
  /** The SQLite pins; absent where a caller pins no SQLite object. */
  private readonly sqlite: SqlitePinsRepository | undefined;
  /** The Redis key pins; absent where a caller pins no Redis key. */
  private readonly redis: RedisPinsRepository | undefined;
  /**
   * What the last sized read of a pinned key found, by pin ID. Memory only: a
   * restart lists every Redis pin `unknown` again, and nothing reads a key to learn more.
   */
  private readonly redisStates = new Map<string, 'available' | 'unavailable'>();
  private readonly now: () => number;

  constructor(
    pins: PinnedCollectionsModel,
    tree: SidebarTreeModel,
    postgresql: PostgresqlPinsRepository,
    now: () => number = Date.now,
    clickhouse?: ClickhousePinsRepository,
    sqlite?: SqlitePinsRepository,
    redis?: RedisPinsRepository
  ) {
    this.pins = pins;
    this.tree = tree;
    this.postgresql = postgresql;
    this.now = now;
    this.clickhouse = clickhouse;
    this.sqlite = sqlite;
    this.redis = redis;
  }

  /**
   * Pins a PostgreSQL object by its locator. The pin and its `pinned_resource` node
   * commit together; a pin that exists is returned as it is.
   */
  pinPostgresql(
    connectionId: string,
    locator: PostgresqlLocator
  ): { pinId: string; created: boolean } {
    const repository = this.postgresql;
    return this.pins.rows.inTransaction((tx) => {
      const id = postgresqlPinId(connectionId, locatorKey(locator));
      if (repository.byIdIn(tx, id)) return { pinId: id, created: false };
      repository.insertIn(tx, connectionId, locator, this.now());
      this.tree.addItemNodeIn(tx, 'pinned', id);
      return { pinId: id, created: true };
    });
  }

  /**
   * Pins a ClickHouse object by its locator, as `pinPostgresql` pins a PostgreSQL one.
   */
  pinClickhouse(
    connectionId: string,
    locator: ClickhouseLocator
  ): { pinId: string; created: boolean } {
    const repository = this.clickhouse;
    if (!repository) throw new Error('This pin writer has no ClickHouse pins');
    return this.pins.rows.inTransaction((tx) => {
      const id = postgresqlPinId(connectionId, clickhouseLocatorKey(locator));
      if (repository.byIdIn(tx, id)) return { pinId: id, created: false };
      repository.insertIn(tx, connectionId, locator, this.now());
      this.tree.addItemNodeIn(tx, 'pinned', id);
      return { pinId: id, created: true };
    });
  }

  /**
   * Pins a collection. Returns the pin and whether it is new.
   */
  pin(
    connectionId: string,
    locator: Extract<MongoLocator, { kind: 'collection' }>
  ): { pin: ProviderPin; created: boolean } {
    const rows = this.pins.rows;
    return rows.inTransaction((tx) => {
      const existing = rows.findIn(tx, connectionId, locator.database, locator.collection);
      if (existing) return { pin: withLocator(existing), created: false };
      const pin = rows.insertIn(tx, connectionId, locator.database, locator.collection);
      this.tree.addItemNodeIn(tx, 'pinned', pin.id);
      return { pin: withLocator(pin), created: true };
    });
  }

  /**
   * Removes a pin of either table and its node; the ID tells the table. Returns what it removed,
   * or undefined when there was none. Unpin works offline.
   */
  unpin(pinId: string): RemovedPin | undefined {
    const rows = this.pins.rows;
    return rows.inTransaction((tx): RemovedPin | undefined => {
      if (pinId.startsWith(POSTGRESQL_PIN_PREFIX)) {
        const pin = this.postgresql.byIdIn(tx, pinId);
        if (!pin) return undefined;
        this.postgresql.deleteIn(tx, pinId);
        this.tree.removeItemNodesIn(tx, 'pinned', [pinId]);
        // The row names its engine: every SQL engine's pin shares the table.
        const providerId =
          pin.providerId === 'clickhouse' ||
          pin.providerId === 'sqlite' ||
          pin.providerId === 'redis'
            ? pin.providerId
            : 'postgresql';
        return { providerId, id: pin.id, connectionId: pin.connectionId };
      }
      const pin = rows.byIdIn(tx, pinId);
      if (!pin) return undefined;
      rows.deleteIn(tx, pinId);
      this.tree.removeItemNodesIn(tx, 'pinned', [pinId]);
      return { providerId: 'mongodb', pin: withLocator(pin) };
    });
  }

  /** The pin of one collection, for a caller that names the collection (MCP pin_set). */
  async find(
    connectionId: string,
    dbName: string,
    collectionName: string
  ): Promise<ProviderPin | undefined> {
    const pin = (await this.pins.getAll()).find(
      (p) =>
        p.connectionId === connectionId &&
        p.dbName === dbName &&
        p.collectionName === collectionName
    );
    return pin && withLocator(pin);
  }

  /** Every MongoDB pin with its locator. No database is read. */
  async listPins(): Promise<ProviderPin[]> {
    return (await this.pins.getAll()).map(withLocator);
  }

  /** Every PostgreSQL pin with its state from the cache. No server is read. */
  listPostgresqlPins(): PostgresqlPin[] {
    return this.postgresql.list();
  }

  /** Every ClickHouse pin with its state from the cache. No server is read. */
  listClickhousePins(): ClickhousePin[] {
    return this.clickhouse?.list() ?? [];
  }

  /** Pins a SQLite object, as `pinClickhouse` does. */
  pinSqlite(connectionId: string, locator: SqliteLocator): { pinId: string; created: boolean } {
    const repository = this.sqlite;
    if (!repository) throw new Error('This pin writer has no SQLite pins');
    return this.pins.rows.inTransaction((tx) => {
      const id = postgresqlPinId(connectionId, sqliteLocatorKey(locator));
      if (repository.byIdIn(tx, id)) return { pinId: id, created: false };
      repository.insertIn(tx, connectionId, locator, this.now());
      this.tree.addItemNodeIn(tx, 'pinned', id);
      return { pinId: id, created: true };
    });
  }

  listSqlitePins(): SqlitePin[] {
    return this.sqlite?.list() ?? [];
  }

  /** Pins a Redis key, as `pinSqlite` does. */
  pinRedis(connectionId: string, locator: RedisKeyLocator): { pinId: string; created: boolean } {
    const repository = this.redis;
    if (!repository) throw new Error('This pin writer has no Redis pins');
    return this.pins.rows.inTransaction((tx) => {
      const id = postgresqlPinId(connectionId, redisLocatorKey(locator));
      if (repository.byIdIn(tx, id)) return { pinId: id, created: false };
      repository.insertIn(tx, connectionId, locator, this.now());
      this.tree.addItemNodeIn(tx, 'pinned', id);
      // An unpinned key pinned again has the same ID: its old state is not this pin's.
      this.redisStates.delete(id);
      return { pinId: id, created: true };
    });
  }

  /**
   * Every Redis key pin. Its state is what the last sized read of its key found, else `unknown`.
   * No server is read.
   */
  listRedisPins(): RedisPin[] {
    return (this.redis?.list() ?? []).map((pin) => ({
      ...pin,
      state: this.redisStates.get(pin.id) ?? 'unknown'
    }));
  }

  /**
   * Marks the pin of a key that a sized read found (`available`) or did not (`unavailable`). A
   * key with no pin changes nothing. True when the pin's state changed, for one broadcast.
   */
  markRedisKey(
    connectionId: string,
    locator: RedisKeyLocator,
    state: 'available' | 'unavailable'
  ): boolean {
    const id = postgresqlPinId(connectionId, redisLocatorKey(locator));
    if (!this.redis?.ids().includes(id)) return false;
    if (this.redisStates.get(id) === state) return false;
    this.redisStates.set(id, state);
    return true;
  }
}
