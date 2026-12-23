/** The Redis catalog as the server reads it. */
import type { RedisDatabaseLocator, RedisLocator } from './redisLocator';

/** `none` shows 0 keys that nobody read. */
export type RedisCountSource = 'info' | 'dbsize' | 'none';

/** What the tree shows of a database. `DBSIZE` gives no expire count, so it is 0 then. */
export interface RedisDatabaseMetadata {
  keys: number;
  expires: number;
  source: RedisCountSource;
}

/** A database as the tree and the cache hold it, with a resource ID as every engine's item. */
export interface RedisDatabaseItem {
  /** `pr:` and the SHA-256 of the profile and the locator key. */
  id: string;
  locator: RedisDatabaseLocator;
  kind: 'database';
  /** The database index as text, such as `0`. */
  name: string;
  parentKey: 'root';
  hasChildren: true;
  metadata: RedisDatabaseMetadata;
}

/** The listing of a profile's databases: one page, read again with `refresh`. */
export interface RedisDatabaseRequest {
  connectionId: string;
  providerId: 'redis';
  refresh: boolean;
}

export interface RedisDatabasePage {
  providerId: 'redis';
  /** By index, under the profile's filter; at most `RD_DATABASE_LIST_MAX`. */
  items: RedisDatabaseItem[];
  /** The server's database count: `CONFIG GET databases`, or 16 or more when it is refused. */
  databases: number;
  /** True when `CONFIG GET databases` was refused: the server may have more databases. */
  databasesAssumed: boolean;
  /** The profile's own database, which the filter never hides. */
  own: number;
  counts: RedisCountSource;
  /** Indexes below this were counted, plus the profile's own. */
  counted: number;
  /** True when the list stopped at `RD_DATABASE_LIST_MAX` rows. */
  cut: boolean;
  /** Server facts read this run; a cached read has none. */
  factsKnown: boolean;
  observedAt: number;
  complete: boolean;
  coverage: 'never' | 'partial' | 'complete' | 'stale';
  listedAt: number | null;
}

/** Why a Scan action ended: cursor `0`, a bound, or Stop. */
export type RedisScanEnd = 'complete' | 'keys' | 'bytes' | 'calls' | 'time' | 'stopped';

/** One Scan action of a database, from a cursor. */
export interface RedisScanRequest {
  connectionId: string;
  database: number;
  /** The client's ID of the action, which `redisScanStop` names. */
  scanId: string;
  /** The `MATCH` pattern; empty or `*` lists every key. */
  pattern: string;
  /** The `TYPE` filter, such as `hash` or `ReJSON-RL`. */
  type?: string;
  /** `0` for a new scan, else the cursor of the last action, as text. */
  cursor: string;
}

/** New base64 keys and the cursor; the client dedupes, and cursor `0` is complete. */
export interface RedisScanPage {
  providerId: 'redis';
  database: number;
  keys: string[];
  cursor: string;
  ended: RedisScanEnd;
  calls: number;
  elapsedMs: number;
}

/** The facts of a page of keys of a database. */
export interface RedisKeyFactsRequest {
  connectionId: string;
  database: number;
  /** The keys as base64, at most `RD_KEY_FACTS_PAGE`. */
  keys: string[];
  /** The size and the memory too, for the one key the inspector shows. */
  sizes: boolean;
}

/** `error` carries the server's words. */
export interface RedisKeyFact {
  /** The key as base64. */
  key: string;
  state: 'ok' | 'gone' | 'denied' | 'error';
  type?: string;
  /** `PTTL` as text: `-1` for no expiry, else milliseconds. */
  pttl?: string;
  /** `OBJECT ENCODING`; null when the server gave none. */
  encoding?: string | null;
  /** The size command of the key's type and its count, as text; with `sizes` only. */
  size?: { command: string; count: string };
  /** `MEMORY USAGE` in bytes, as text; null when the server gave none. With `sizes` only. */
  memory?: string | null;
  error?: string;
}

/** Its state is `unknown`: the cache holds databases, never keys. */
export interface RedisPin {
  id: string;
  connectionId: string;
  providerId: 'redis';
  locator: RedisLocator;
  displayName: string;
  pinnedAt: string;
  state: 'available' | 'unavailable' | 'unknown';
}

/** Readable sections, refused sections (NOPERM), and failures with the server's words. */
export interface RedisServerInfo {
  providerId: 'redis';
  sections: { name: string; rows: [string, string][]; cut: boolean }[];
  denied: string[];
  failed: { name: string; error: string }[];
  observedAt: number;
}
