/**
 * The Redis catalog of a saved profile, read on the browse connection with no lease. Without
 * `refresh` it answers the cache. A refused typed password is forgotten before the throw.
 */
import type { AtomicEvent } from '@shared/events';
import type { RedisPartsCheck } from '@shared/providers/redis/redisApply';
import type {
  RedisCountSource,
  RedisDatabaseItem,
  RedisDatabasePage,
  RedisDatabaseRequest,
  RedisKeyFact,
  RedisKeyFactsRequest,
  RedisScanPage,
  RedisScanRequest,
  RedisServerInfo
} from '@shared/providers/redis/redisCatalog';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type {
  RedisInspectorRead,
  RedisInspectorRequest
} from '@shared/providers/redis/redisInspector';
import {
  RD_DATABASE_LIST_MAX,
  type RedisReaderBounds,
  type RedisScanBounds
} from '@shared/providers/redis/redisLimits';
import type { RedisDatabaseLocator } from '@shared/providers/redis/redisLocator';
import { providerResourceId } from '../../postgresql/contract/postgresqlLocator';
import { PasswordRequiredError } from '../../profile/sessionPasswords';
import {
  type CatalogScope,
  ListingSuperseded,
  type ScopeState,
  type SqlCatalogCache
} from '../../sql/catalog/sqlCatalogCache';
import { isRedisAuthenticationFailure } from '../client/redisConnect';
import type { RedisConnections } from '../client/redisConnections';
import type { RedisTarget } from '../client/redisEndpoint';
import { RedisConnectionError } from '../client/redisErrors';
import { redisConnectError } from '../client/redisTest';
import { checkPlanParts } from '../inspector/redisApplyCheck';
import { readRedisKey } from '../inspector/redisInspectorReads';
import { type RedisDatabaseFacts, readRedisDatabases } from './redisCatalog';
import { readRedisKeyFacts } from './redisKeyFacts';
import { redisLocatorKey } from './redisLocator';
import { RedisScans, runRedisScan } from './redisScan';
import { readRedisServerInfo } from './redisServerInfo';

export interface RedisCatalogDeps {
  connections: Pick<RedisConnections, 'read'>;
  targetOf: (connectionId: string) => Promise<RedisTarget>;
  /** The profile's revision and config, read with no secret check: a cached read's. */
  profileOf: (connectionId: string) => Promise<{ revision: number; config: RedisConfig }>;
  /** True if a typed password was held; a refused stored one gets no prompt. */
  forgetPassword: (connectionId: string, revision: number) => boolean;
  cache: SqlCatalogCache<RedisDatabaseItem>;
  broadcast: (event: AtomicEvent) => void;
}

/** The one scope of a profile: its databases. */
const scopeOf = (connectionId: string): CatalogScope => ({
  connectionId,
  parentKey: 'root',
  kinds: ['database'],
  showSystem: false
});

/** What the cache does not hold, for the revision that read it. */
interface ServerFacts {
  revision: number;
  databases: number;
  assumed: boolean;
  counts: RedisCountSource;
  counted: number;
  /** More databases had keys than the list shows. */
  cut: boolean;
}

export class RedisCatalog {
  readonly #deps: RedisCatalogDeps;
  readonly #facts = new Map<string, ServerFacts>();
  readonly #scans = new RedisScans();

  constructor(deps: RedisCatalogDeps) {
    this.#deps = deps;
  }

  /** The profile's databases: the cache with no `refresh`, else the server. */
  async listDatabases(
    request: RedisDatabaseRequest,
    signal?: AbortSignal
  ): Promise<RedisDatabasePage> {
    const { connectionId } = request;
    const { cache } = this.#deps;
    const scope = scopeOf(connectionId);
    if (!request.refresh) {
      const profile = await this.#deps.profileOf(connectionId);
      const page = { connectionId, ...profile };
      return this.#page(scope, page, this.#factsOf(connectionId, profile.revision));
    }
    const target = await this.#deps.targetOf(connectionId);
    const { revision } = target;
    const listing = cache.beginListing(scope, revision);
    let read: RedisDatabaseFacts;
    try {
      read = await this.#asking(target, () =>
        readRedisDatabases(
          (database, commands) =>
            this.#deps.connections.read(target, { database, commands }, signal),
          target.config.database
        )
      );
    } catch (error) {
      cache.failListing(scope, listing);
      throw error;
    }
    const own = target.config.database;
    const listed = read.listed.some((db) => db.index === own)
      ? read.listed
      : [...read.listed, { index: own, keys: 0, expires: 0 }];
    // With `all`, empty databases are cached too, for reads after a restart.
    if (target.config.databaseFilter === 'all') {
      const has = new Set(listed.map((db) => db.index));
      const shown = Math.min(read.databases, RD_DATABASE_LIST_MAX + 1);
      for (let index = 0; index < shown; index++) {
        if (!has.has(index)) listed.push({ index, keys: 0, expires: 0 });
      }
    }
    listed.sort((a, b) => a.index - b.index);
    const kept: ServerFacts = {
      revision,
      databases: read.databases,
      assumed: read.assumed,
      counts: read.counts,
      counted: read.counted,
      cut: listed.length > RD_DATABASE_LIST_MAX
    };
    try {
      const { changed } = cache.writePage(
        scope,
        revision,
        listing,
        rowsWithOwn(listed, own).map((db) => {
          const item = itemOf(connectionId, db.index, {
            keys: db.keys,
            expires: db.expires,
            // A database past the counted bound shows 0 keys that nothing read.
            source:
              db.keys > 0 || db.index < read.counted || db.index === own ? read.counts : 'none'
          });
          return { item, locatorKey: redisLocatorKey(item.locator), oid: '0' };
        }),
        true
      );
      if (changed) {
        this.#deps.broadcast({
          type: 'providerCatalog:invalidate',
          payload: { connectionId, listing: 'redis', parentKey: 'root' }
        });
      }
    } catch (error) {
      // A newer listing writes the rows; this one answers the cache.
      if (!(error instanceof ListingSuperseded)) throw error;
    }
    this.#facts.set(connectionId, kept);
    return this.#page(scope, target, kept);
  }

  /** One Scan action until a bound or Stop; `options` carries an MCP scan's smaller bounds. */
  async scan(
    request: RedisScanRequest,
    signal?: AbortSignal,
    options: {
      bounds?: RedisScanBounds;
      countCap?: number;
      keyCost?: (size: number) => number;
    } = {}
  ): Promise<RedisScanPage> {
    const { database, pattern, type, cursor, scanId } = request;
    // Registered before the profile read, so an early Stop ends it.
    const page = await this.#scans.run(scanId, async (stop) => {
      const target = await this.#deps.targetOf(request.connectionId);
      return this.#asking(target, () =>
        runRedisScan({
          read: (at, commands) =>
            this.#deps.connections.read(target, { database: at, commands }, signal),
          database,
          pattern,
          ...(type === undefined ? {} : { type }),
          cursor,
          count: Math.min(target.config.scanCount, options.countCap ?? Number.POSITIVE_INFINITY),
          ...(options.bounds ? { bounds: options.bounds } : {}),
          ...(options.keyCost ? { keyCost: options.keyCost } : {}),
          stop
        })
      );
    });
    return { providerId: 'redis', database, ...page };
  }

  /** The facts of a page of keys: one read, and a second for the sizes. */
  async keyFacts(request: RedisKeyFactsRequest, signal?: AbortSignal): Promise<RedisKeyFact[]> {
    const target = await this.#deps.targetOf(request.connectionId);
    return this.#asking(target, () =>
      readRedisKeyFacts(
        (database, commands) => this.#deps.connections.read(target, { database, commands }, signal),
        request.database,
        request.keys,
        request.sizes
      )
    );
  }

  /**
   * Facts and a value page in two to four bounded reads; an error reply is state, never a throw.
   */
  async inspect(
    request: RedisInspectorRequest,
    signal?: AbortSignal,
    bounds?: RedisReaderBounds
  ): Promise<RedisInspectorRead> {
    const target = await this.#deps.targetOf(request.connectionId);
    return this.#asking(target, () =>
      readRedisKey(
        (database, commands) => this.#deps.connections.read(target, { database, commands }, signal),
        request,
        Date.now,
        // An MCP read's smaller bounds; the inspector's route passes none.
        ...(bounds ? [bounds] : [])
      )
    );
  }

  /** Check them: reread staged parts with no WATCH and no write, and compare. */
  async checkParts(
    request: { connectionId: string; database: number; plan: RedisChangePlan },
    signal?: AbortSignal
  ): Promise<RedisPartsCheck> {
    const target = await this.#deps.targetOf(request.connectionId);
    return this.#asking(target, () =>
      checkPlanParts(
        (commands, keep) =>
          this.#deps.connections.read(
            target,
            { database: request.database, commands, keep },
            signal
          ),
        request.plan
      )
    );
  }

  /** The server's information, read on the profile's own database. */
  async serverInfo(connectionId: string, signal?: AbortSignal): Promise<RedisServerInfo> {
    const target = await this.#deps.targetOf(connectionId);
    const info = await this.#asking(target, () =>
      readRedisServerInfo(
        (database, commands) => this.#deps.connections.read(target, { database, commands }, signal),
        target.config.database
      )
    );
    return { providerId: 'redis', ...info };
  }

  /**
   * A refused typed password is forgotten and asked for again; connection errors use Test's words.
   */
  async #asking<T>(target: RedisTarget, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (
        isRedisAuthenticationFailure(error) &&
        this.#deps.forgetPassword(target.connectionId, target.revision)
      ) {
        throw new PasswordRequiredError(target.connectionId);
      }
      if (error instanceof RedisConnectionError) {
        throw new RedisConnectionError(error.failure, redisConnectError(error, target).message);
      }
      throw error;
    }
  }

  /** The server facts of the revision this run read, or undefined. */
  #factsOf(connectionId: string, revision: number): ServerFacts | undefined {
    const known = this.#facts.get(connectionId);
    return known?.revision === revision ? known : undefined;
  }

  /** Stops a running Scan action between two calls; false when none runs with that ID. */
  stopScan(scanId: string): boolean {
    return this.#scans.stop(scanId);
  }

  /**
   * Cached databases under the profile's filter, always with its own; at most
   * `RD_DATABASE_LIST_MAX`.
   */
  #page(
    scope: CatalogScope,
    target: Pick<RedisTarget, 'connectionId' | 'revision' | 'config'>,
    facts: ServerFacts | undefined
  ): RedisDatabasePage {
    const { cache } = this.#deps;
    const { connectionId, revision, config } = target;
    const state: ScopeState = cache.stateOf(scope, revision);
    const own = config.database;
    const cached = cache
      .readPage(scope, revision, null, RD_DATABASE_LIST_MAX + 1)
      .map((row) => row.item);
    const byIndex = new Map(cached.map((item) => [item.locator.database, item]));
    const empty = (index: number): RedisDatabaseItem =>
      itemOf(connectionId, index, {
        keys: 0,
        expires: 0,
        // A database past the counted bound shows 0 keys that nothing read.
        source: facts && (index < facts.counted || index === own) ? facts.counts : 'none'
      });
    let items: RedisDatabaseItem[];
    if (config.databaseFilter === 'all' && facts) {
      items = [];
      const shown = Math.min(facts.databases, RD_DATABASE_LIST_MAX + 1);
      for (let index = 0; index < shown; index++) items.push(byIndex.get(index) ?? empty(index));
      for (const item of cached) if (item.locator.database >= shown) items.push(item);
    } else if (config.databaseFilter === 'all') {
      items = [...cached];
    } else {
      items = cached.filter((item) => item.metadata.keys > 0 || item.locator.database === own);
    }
    if (!items.some((item) => item.locator.database === own)) {
      items.push(byIndex.get(own) ?? empty(own));
    }
    items.sort((a, b) => a.locator.database - b.locator.database);
    const kept = rowsWithOwn(items, own, (item) => item.locator.database);
    return {
      providerId: 'redis',
      items: kept,
      databases: facts?.databases ?? 16,
      databasesAssumed: facts?.assumed ?? true,
      own,
      counts: facts?.counts ?? 'none',
      counted: facts?.counted ?? 0,
      cut: (facts?.cut ?? false) || kept.length < items.length,
      factsKnown: facts !== undefined,
      observedAt: state.listedAt ?? Date.now(),
      complete: state.coverage === 'complete',
      coverage: state.coverage,
      listedAt: state.listedAt
    };
  }
}

/** Keeps the own database past the bound. */
function rowsWithOwn<T>(
  rows: readonly T[],
  own: number,
  indexOf: (row: T) => number = (row) => (row as { index: number }).index
): T[] {
  if (rows.length <= RD_DATABASE_LIST_MAX) return [...rows];
  const first = rows.slice(0, RD_DATABASE_LIST_MAX);
  if (first.some((row) => indexOf(row) === own)) return first;
  const ownRow = rows.find((row) => indexOf(row) === own);
  return ownRow ? [...rows.slice(0, RD_DATABASE_LIST_MAX - 1), ownRow] : first;
}

/** A database's item, with its resource ID. */
function itemOf(
  connectionId: string,
  index: number,
  metadata: RedisDatabaseItem['metadata']
): RedisDatabaseItem {
  const locator: RedisDatabaseLocator = {
    version: 1,
    providerId: 'redis',
    kind: 'database',
    database: index
  };
  return {
    id: providerResourceId(connectionId, redisLocatorKey(locator)),
    locator,
    kind: 'database',
    name: String(index),
    parentKey: 'root',
    hasChildren: true,
    metadata
  };
}
