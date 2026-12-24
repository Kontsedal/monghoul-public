/**
 * The Redis limits and defaults of a profile. The strict config schema (`sidecar/providers/redis/redisConfigSchema.ts`) reads the ranges.
 */

/** The port: 6379 with TLS or without, because Redis has no fixed TLS port. */
export const RD_PORT = { min: 1, max: 65_535, default: 6379 } as const;

/**
 * 0 to 65,535: Valkey and managed services allow more than 16; the server's error is the real
 * bound.
 */
export const RD_DATABASE = { min: 0, max: 65_535, default: 0 } as const;

export const RD_CONNECT_TIMEOUT_MS = { min: 1_000, max: 120_000, default: 10_000 } as const;

/** The command time limit, in milliseconds. At the limit the app ends the command. */
export const RD_QUERY_TIMEOUT_MS = { min: 1_000, max: 600_000, default: 30_000 } as const;

/** The longest browse read; the profile's limit wins when shorter. */
export const RD_BROWSE_READ_TIMEOUT_MS = 15_000;

/** Connections of one profile in use at once; a fifth caller waits in the lease queue with Stop. */
export const RD_PROFILE_REQUESTS = 4;

/** Databases counted with `SELECT` and `DBSIZE` when `INFO keyspace` is refused. */
export const RD_DBSIZE_PROBE_MAX = 256;

/** The database rows a listing shows at most; Valkey can have thousands. */
export const RD_DATABASE_LIST_MAX = 1_024;

/** One Scan action ends after the call that passes any bound. */
export const RD_SCAN_ACTION = {
  newKeys: 1_000,
  keyBytes: 4 * 1024 * 1024,
  calls: 200,
  ms: 2_000
} as const;

/** A Scan action's bounds: new keys, key bytes, calls and milliseconds. */
export interface RedisScanBounds {
  newKeys: number;
  keyBytes: number;
  calls: number;
  ms: number;
}

/** `redis_scan_keys` bounds, so the answer stays under the 1 MiB MCP budget. */
export const RD_MCP_SCAN = {
  newKeys: 1_000,
  defaultKeys: 200,
  countCap: 100,
  bounds: { keyBytes: 256 * 1024, calls: 200, ms: 2_000 }
} as const;

/**
 * The keys one browser tab holds, and their bytes: one action can bring 4 MiB, so a key count alone
 * would not bound memory.
 */
export const RD_BROWSER_LOADED_KEYS = 50_000;
export const RD_BROWSER_KEY_BYTES = 32 * 1024 * 1024;

/** The longest `MATCH` pattern of the key browser, in bytes; a longer one needs the console. */
export const RD_SCAN_PATTERN_BYTES = 4_096;

/** The keys one key facts read takes: three commands a key in one write. */
export const RD_KEY_FACTS_PAGE = 200;

/** The longest key a pin takes, in bytes: a pin keeps its locator in the store. */
export const RD_PIN_KEY_BYTES = 8 * 1024;

/** The `COUNT` of one `SCAN` call of the key browser. */
export const RD_SCAN_COUNT = { min: 100, max: 5_000, default: 500 } as const;

/** The key separators the grouped key list splits on; `''` is none. `:` is the default. */
export const RD_KEY_SEPARATORS = [':', '/', '.', '|', '_', '#', ''] as const;

/** A separator a tab can save: one of the list, not the empty one. */
export type RedisTabSeparator = Exclude<(typeof RD_KEY_SEPARATORS)[number], ''>;

export const isRedisTabSeparator = (text: string | undefined): text is RedisTabSeparator =>
  text !== '' && (RD_KEY_SEPARATORS as readonly (string | undefined)[]).includes(text);

/** A key read's bounds: the inspector uses `RD_INSPECTOR_PAGE`, MCP `RD_MCP_READ`. */
export interface RedisReaderBounds {
  items: number;
  payloadBytes: number;
  cellBytes: number;
  stringBytes: number;
}

/**
 * Under the 1 MiB MCP budget; over it the tool retries with half the byte bounds, up to 3 times.
 */
export const RD_MCP_READ = {
  defaultPage: 100,
  minPage: 10,
  maxPage: 1_000,
  rereads: 3,
  bounds: { payloadBytes: 512 * 1024, cellBytes: 32 * 1024, stringBytes: 128 * 1024 }
} as const;

/** One inspector read. An over-bound `HSCAN` or `SSCAN` batch retries with a smaller `COUNT`. */
export const RD_INSPECTOR_PAGE = {
  items: 1_000,
  minItems: 10,
  payloadBytes: 8 * 1024 * 1024,
  cellBytes: 1024 * 1024,
  stringBytes: 1024 * 1024,
  groups: 100,
  consumers: 100,
  streamColumns: 128,
  shrink: [1_000, 100, 10, 1]
} as const;

/** One console reply, so a stored result stays under about 17 MiB. */
export const RD_CONSOLE_REPLY = {
  items: 10_000,
  payloadBytes: 8 * 1024 * 1024,
  cellBytes: 1024 * 1024,
  depth: 64
} as const;

/**
 * Export keys. A larger key is skipped. Seen keys cost their base64 name plus 64 bytes, so
 * millions of short keys stay bounded.
 */
export const RD_EXPORT = {
  keyBytes: 32 * 1024 * 1024,
  page: 500,
  facts: 200,
  maxKeys: 1_000_000,
  seenKeyBytes: 128 * 1024 * 1024,
  seenEntryBytes: 64,
  ms: 4 * 60 * 60 * 1000
} as const;

/** The notices of one console result: at most this many, each of at most this many characters. */
export const RD_CONSOLE_NOTICES = { items: 8, textChars: 256 } as const;
