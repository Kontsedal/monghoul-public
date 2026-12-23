/**
 * A Redis tab's `tabs.data` row: the decoder and the row a new
 * or cloned tab writes. The writes that change a stored row (a view patch, a text save) come with
 * the key browser and the console.
 *
 * The decoder needs the payload's version, the `redis` provider, a connection, a database index
 * and one of the two views; without one of them the tab is `unavailable`, and its stored text
 * stays readable. The view state falls back one field at a time, as `providerTabData.ts` does for
 * a SQL draft.
 */

import type { ProviderTabUnavailable } from '@shared/providers/providerTab';
import { RD_KEY_SEPARATORS } from '@shared/providers/redis/redisLimits';
import {
  isRedisDatabaseIndex,
  REDIS_DEFAULT_KEY_PATTERN,
  type RedisConsoleState,
  type RedisKeysState,
  type RedisTab
} from '@shared/providers/redis/redisTab';
import z from 'zod';
import { jsonDepth, STORED_TAB_DEPTH, sameJson } from '../../platform/jsonValues';
import { logger } from '../../platform/logger';
import { chartConfigSchema } from '../../schema/schemas';
import {
  editorSplitSizeSchema,
  editorStateSchema,
  objectOf,
  TARGET_REVISION_KEY
} from './providerTabData';

export const REDIS_TAB_VERSION = 1;

/** The keys a Redis tab keeps in `data`: everything but the row columns and the base fields. */
export type RedisTabFields = Omit<
  RedisTab,
  'id' | 'type' | 'title' | 'panelId' | 'windowId' | 'order' | 'active' | 'result'
>;

/** The most UTF-16 units of a stored pattern; a pattern is typed, so this is generous. */
export const REDIS_PATTERN_LENGTH = 4096;

/**
 * A tab's separator: one of the profile's choices, not the empty one. The grouped list splits on
 * one byte, so a longer text never saves.
 */
export const redisTabSeparatorSchema = z.enum(RD_KEY_SEPARATORS).exclude(['']);

const keysStateSchema: z.ZodType<RedisKeysState> = z.object({
  pattern: z.string().max(REDIS_PATTERN_LENGTH).catch(REDIS_DEFAULT_KEY_PATTERN),
  // A type name: a core type such as `hash`, or a module's, such as `ReJSON-RL`.
  typeFilter: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{1,64}$/)
    .optional()
    .catch(undefined),
  listMode: z.enum(['list', 'grouped']).catch('list'),
  separator: redisTabSeparatorSchema.optional().catch(undefined)
}) as unknown as z.ZodType<RedisKeysState>;

const consoleStateSchema: z.ZodType<RedisConsoleState> = z.object({
  text: z.string().catch(''),
  requestRevision: z.number().int().positive().catch(1),
  editorState: editorStateSchema.optional().catch(undefined),
  editorSplitSize: editorSplitSizeSchema.optional().catch(undefined),
  resultFullscreen: z.enum(['tab', 'window']).optional().catch(undefined),
  resultView: z.enum(['raw', 'tree', 'table', 'chart']).optional().catch(undefined),
  // The chart's configuration; a bad one reads as none.
  chart: chartConfigSchema.optional().catch(undefined)
}) as unknown as z.ZodType<RedisConsoleState>;

/** Each view field falls back alone: a bad one reads as none, or as its default. */
const viewFieldsSchema = z.object({
  origin: z.enum(['user', 'mcp']).optional().catch(undefined),
  keys: keysStateSchema.optional().catch(undefined),
  console: consoleStateSchema.optional().catch(undefined),
  // The console's run in flight.
  execution: z
    .strictObject({
      operationId: z.string().min(1),
      startedAt: z.string().datetime(),
      requestRevision: z.number().int().positive().optional()
    })
    .optional()
    .catch(undefined)
});

/** Why the stored payload cannot be read, or null when it can. Call it on a bounded row. */
function unavailableReason(data: Record<string, unknown> | null): ProviderTabUnavailable | null {
  if (data?.['version'] !== REDIS_TAB_VERSION) return 'version';
  // A build that does not ship Redis reads no Redis row, as its result.
  if (data['providerId'] !== 'redis') return 'provider';
  const connectionId = data['connectionId'];
  if (typeof connectionId !== 'string' || connectionId === '') return 'request';
  if (!isRedisDatabaseIndex(data['database'])) return 'request';
  if (data['view'] !== 'keys' && data['view'] !== 'console') return 'request';
  return null;
}

/**
 * An unreadable payload: the console with its stored text when the row holds one, else the stored
 * payload as JSON, so Copy still gives the source (as `unavailableFields` of a SQL draft).
 */
function unavailableFields(raw: unknown, reason: ProviderTabUnavailable): RedisTabFields {
  const data = objectOf(raw);
  const text = objectOf(data?.['console'])?.['text'];
  const connectionId = data?.['connectionId'];
  return {
    connectionId: typeof connectionId === 'string' ? connectionId : '',
    providerId: 'redis',
    database: '',
    view: 'console',
    console: {
      text: typeof text === 'string' ? text : JSON.stringify(raw ?? null, null, 2),
      requestRevision: 0
    },
    unavailable: reason
  };
}

/** The text an unreadable row shows when it nests too deep to print. */
const TOO_DEEP_TEXT = 'The stored tab nests too deep to show.';

/**
 * The target of a stored row by the decoder's own rules, with no log line: the connection and the
 * database index, or null for a row the decoder reads as unavailable. `tab_search`'s scope reads a
 * row with this, so it trusts no more of a row than `tab_get` does.
 */
export function redisRowTarget(raw: unknown): { connectionId: string; database: string } | null {
  if (jsonDepth(raw, STORED_TAB_DEPTH) > STORED_TAB_DEPTH) return null;
  const data = objectOf(raw);
  if (data === null || unavailableReason(data) !== null) return null;
  return { connectionId: data['connectionId'] as string, database: data['database'] as string };
}

/** Decode one Redis tab row's `data`. The row itself is never rewritten here. */
export function decodeRedisTabData(raw: unknown, tabId: string): RedisTabFields {
  // A row past the bound is unavailable before any reader recurses into it.
  if (jsonDepth(raw, STORED_TAB_DEPTH) > STORED_TAB_DEPTH) {
    logger.warn({ tabId }, 'A Redis tab row nests too deep to read; it shows as unavailable');
    return unavailableFields({ console: { text: TOO_DEEP_TEXT } }, 'request');
  }
  const data = objectOf(raw);
  const reason = unavailableReason(data);
  if (reason !== null || data === null) {
    logger.warn({ tabId, reason }, 'A Redis tab row cannot be read; it shows as unavailable');
    return unavailableFields(raw, reason ?? 'version');
  }
  const view = viewFieldsSchema.parse(data);
  // Key order is no change: a stored object in another order is the same value.
  const dropped = ['origin', 'keys', 'console', 'execution'].filter(
    (key) => key in data && !sameJson(data[key], (view as Record<string, unknown>)[key])
  );
  if (dropped.length > 0) {
    logger.warn(
      { tabId, tabType: 'redis', fields: dropped },
      'Tab row held values that do not match its type; those fields fell back to their defaults'
    );
  }
  return {
    connectionId: data['connectionId'] as string,
    providerId: 'redis',
    database: data['database'] as string,
    view: data['view'] as RedisTab['view'],
    ...(view.origin ? { origin: view.origin } : {}),
    ...(view.keys ? { keys: view.keys } : {}),
    ...(view.console ? { console: view.console } : {}),
    ...(view.execution ? { execution: view.execution } : {})
  };
}

/**
 * The stored row with the filter bar's four fields in its `keys`. The stored object is
 * the base, not the decoded one, so a field a newer build wrote stays; a field the patch leaves
 * out (no type, no separator) goes.
 */
export function withKeysPatch(
  raw: Record<string, unknown>,
  keys: RedisKeysState
): Record<string, unknown> {
  const { typeFilter: _type, separator: _separator, ...kept } = objectOf(raw['keys']) ?? {};
  return { ...raw, keys: { ...kept, ...keys } };
}

/** The `data` a new or cloned Redis tab writes. A run in flight stays with its own tab. */
export function encodeRedisTabData(tab: RedisTabFields): Record<string, unknown> {
  return {
    version: REDIS_TAB_VERSION,
    connectionId: tab.connectionId,
    providerId: 'redis',
    database: tab.database,
    view: tab.view,
    ...(tab.origin ? { origin: tab.origin } : {}),
    ...(tab.keys ? { keys: tab.keys } : {}),
    ...(tab.console ? { console: tab.console } : {})
  };
}

/** The console's view fields a view save takes: no revision, the last write wins. */
export type RedisConsoleViewPatch = Partial<
  Pick<
    RedisConsoleState,
    'resultView' | 'editorSplitSize' | 'resultFullscreen' | 'editorState' | 'chart'
  >
>;

/** A console text save's answer. */
export type RedisConsoleSave =
  | { status: 'saved'; requestRevision: number }
  | {
      status: 'conflict';
      code: 'REQUEST_CONFLICT';
      requestRevision: number;
      text: string;
      database: string;
    };

/**
 * The stored row with a console view patch merged into its `console`. The stored object is the
 * base, so a field a newer build wrote stays, as it does for `keys`.
 */
export function withConsolePatch(
  raw: Record<string, unknown>,
  patch: RedisConsoleViewPatch
): Record<string, unknown> {
  return { ...raw, console: { ...(objectOf(raw['console']) ?? {}), ...patch } };
}

/**
 * The plan of a console text save. A save based on another revision conflicts and
 * answers the stored text and database. A change of the text or the database raises the revision
 * by one; a database change also says so, for the caller to clear the result and stop the run.
 * The row's stored object is the base.
 */
export function planConsoleSave(
  raw: Record<string, unknown>,
  stored: RedisTabFields,
  expectedRequestRevision: number,
  text: string,
  database?: string
): { data: Record<string, unknown> | null; answer: RedisConsoleSave; databaseChanged: boolean } {
  const revision = stored.console?.requestRevision ?? 1;
  const storedText = stored.console?.text ?? '';
  if (expectedRequestRevision !== revision) {
    return {
      data: null,
      answer: {
        status: 'conflict',
        code: 'REQUEST_CONFLICT',
        requestRevision: revision,
        text: storedText,
        database: stored.database
      },
      databaseChanged: false
    };
  }
  const nextDatabase = database ?? stored.database;
  const databaseChanged = nextDatabase !== stored.database;
  if (!databaseChanged && text === storedText) {
    return { data: null, answer: { status: 'saved', requestRevision: revision }, databaseChanged };
  }
  const next = revision + 1;
  return {
    data: {
      ...raw,
      database: nextDatabase,
      console: { ...(objectOf(raw['console']) ?? {}), text, requestRevision: next },
      // A run of the database the tab left stores no result (`beforeTargetChange`).
      ...(databaseChanged ? { [TARGET_REVISION_KEY]: next } : {})
    },
    answer: { status: 'saved', requestRevision: next },
    databaseChanged
  };
}
