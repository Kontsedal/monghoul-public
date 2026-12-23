/**
 * One read of the Redis key inspector: the key's facts and one page of its value, answered by
 * `redisInspector.read`. `ok`: fact, value and page. `gone`: expired or deleted. `denied`: not
 * readable. `changed`: the type differs from the earlier pages (`fact` is the new type's; no value
 * read). `error`: the server refused with its words, or a cursor no longer fits. `too-large`: every
 * attempt passed the 64 MiB reply bound, or a JSON document over 1 MiB has no top-level keys
 * (`fact` holds size and memory; the console or a JSON path reads a part). Connection failures,
 * deadlines and password prompts are thrown.
 */
import type { TabularPayload } from '../tabular';
import type { RedisKeyFact } from './redisCatalog';
import type { RedisReplyJson } from './redisReply';

export interface RedisInspectorRequest {
  connectionId: string;
  database: number;
  /** The key as base64. */
  key: string;
  /** The type the earlier pages came from; set with every cursor other than `0`. */
  expect?: string;
  /**
   * Where the page starts, as text: a byte offset of a string, the `HSCAN` or `SSCAN` cursor of a
   * hash or a set, an index or a rank of a list or a sorted set, the last entry ID of a stream.
   * `0` is the first page of every type.
   */
  cursor: string;
  /** The items of a page; `RD_INSPECTOR_PAGE.items` when not set. */
  pageSize?: number;
  /** A JSON path that reads one part of a large JSON document. */
  path?: string;
}

/** Why the page holds less than the server sent: items, bytes, or values cut in their cells. */
type RedisInspectorCut = null | 'items' | 'bytes' | 'values';

export interface RedisInspectorPage {
  cursor: string;
  /** The cursor of the next page, or null on the last page. */
  next: string | null;
  unit: 'bytes' | 'fields' | 'items' | 'members' | 'entries';
  /** The items, or the bytes of a string, in this page. */
  kept: number;
  cut: RedisInspectorCut;
}

/** The facts of a value that a type adds next to its page. */
export interface RedisInspectorExtra {
  /**
   * Hash: whether the `ttl` column was read, and why not: the server has no field TTLs
   * (`unavailable`), the user may not read them (`denied`), the field names pass 1 MiB
   * (`skipped`), or the page has no fields (`none`).
   */
  fieldTtls?: 'read' | 'unavailable' | 'denied' | 'skipped' | 'none';
  /** Stream: `XINFO STREAM`, its groups and their consumers. */
  info?: RedisReplyJson;
  groups?: TabularPayload | null;
  consumers?: TabularPayload | null;
  groupsState?: 'read' | 'denied' | 'unavailable';
  /** Whether `XINFO CONSUMERS` was read; `consumers` is null when it was not. */
  consumersState?: 'read' | 'denied' | 'unavailable';
  groupsCut?: boolean;
  /**
   * JSON: the type of the root and `JSON.DEBUG MEMORY`. A document over 1 MiB is a `table` of its
   * top-level keys, not its text.
   */
  jsonType?: string | null;
  memory?: string | null;
}

export type RedisInspectorValue =
  | { shape: 'table'; table: TabularPayload; extra?: RedisInspectorExtra }
  | { shape: 'reply'; reply: RedisReplyJson; extra?: RedisInspectorExtra }
  /** A type with no reader: the info command a console draft can run, or null. */
  | { shape: 'none'; infoCommand: string | null };

/**
 * Whether the inspector may stage changes, by the profile's access mode. `unknown`: the route could
 * not read the profile, the profile is not a Redis profile, or the window has no answer yet. An
 * edit stays refused while the mode is `unknown`.
 */
export type RedisInspectorWrite = 'allowed' | 'read-only' | 'unknown';

export type RedisInspectorRead =
  | {
      state: 'ok';
      fact: RedisKeyFact;
      value: RedisInspectorValue;
      page: RedisInspectorPage;
      observedAt: number;
      write?: RedisInspectorWrite;
    }
  | { state: 'gone' | 'denied'; fact: RedisKeyFact; error?: string; observedAt: number }
  | { state: 'changed'; was: string; fact: RedisKeyFact; observedAt: number }
  | { state: 'error'; fact: RedisKeyFact; error: string; observedAt: number }
  | { state: 'too-large'; fact: RedisKeyFact; observedAt: number };
