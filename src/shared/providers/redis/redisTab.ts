/**
 * The `redis` tab: one tab type for the key browser and the console. `view` says which one the tab shows;
 * the two share the profile and the database, so the row holds one copy of each. The server
 * decodes the row in `sidecar/workspace/tabs/redisTabData.ts`.
 *
 * The key browser's state is the pattern, the type and the list mode, never keys or a cursor.
 * The console's run request is built at the run from `database` and `console.text`, so the
 * database is never stored twice.
 */

import type { ChartConfig } from '../../chart/chartConfig';
import type { BaseTab } from '../../tabTypes';
import type {
  ProviderEditorState,
  ProviderTabExecution,
  ProviderTabUnavailable,
  UnavailableProviderResult
} from '../providerTab';
import type { RedisResult } from './redisResult';

type RedisTabView = 'keys' | 'console';

/** The key list: a flat list, or groups by the separator's prefixes. */
export type RedisKeyListMode = 'list' | 'grouped';

/** The pattern a new key browser scans. */
export const REDIS_DEFAULT_KEY_PATTERN = '*';

/** The key browser's filter bar. */
export interface RedisKeysState {
  /** The SCAN MATCH pattern. */
  pattern: string;
  /** The SCAN TYPE filter, such as `hash`; none scans every type. */
  typeFilter?: string;
  listMode: RedisKeyListMode;
  /** The separator the grouped list splits on, such as `:`. */
  separator?: string;
}

/** The console's result views: the reply as text, as a tree, as a table, or as a chart. */
export type RedisConsoleResultView = 'raw' | 'tree' | 'table' | 'chart';

/** The console's text and view state. */
export interface RedisConsoleState {
  /** The commands, in the engine's own quoting. */
  text: string;
  /** Each saved change of the text raises it by one, as a SQL draft's `requestRevision`. */
  requestRevision: number;
  editorState?: ProviderEditorState;
  /** The editor's share of the tab in percent, set by a drag only. */
  editorSplitSize?: number;
  resultFullscreen?: 'tab' | 'window';
  resultView?: RedisConsoleResultView;
  /** The chart of a flat reply's table; it applies to the next reply too. */
  chart?: ChartConfig;
}

/** The console's run in flight: its operation, its start and the text revision it read. */
type RedisTabExecution = Pick<
  ProviderTabExecution,
  'operationId' | 'startedAt' | 'requestRevision'
>;

export type RedisTab = BaseTab & {
  type: 'redis';
  connectionId: string;
  providerId: 'redis';
  /** The database index, as text (`RedisResult.database`). */
  database: string;
  view: RedisTabView;
  /** An assistant opened it. Write-once, like `QueryTab.origin`. */
  origin?: 'user' | 'mcp';
  /** The favorite the console is linked to, a row-level field. */
  favoriteId?: string;
  keys?: RedisKeysState;
  console?: RedisConsoleState;
  /** The console's run in flight (`RedisTabRuns`). */
  execution?: RedisTabExecution;
  /**
   * Set when the stored row cannot be read. `console.text` then holds the stored text, or the
   * stored row as JSON, and no write changes the row.
   */
  unavailable?: ProviderTabUnavailable;
  /** The console's last stored result; `tab.get` carries it, the workspace shell does not. */
  result?: RedisResult | UnavailableProviderResult;
};

/** Whether a text is a database index as Redis names one: `0` to `99999`, no leading zero. */
export function isRedisDatabaseIndex(text: unknown): text is string {
  return typeof text === 'string' && /^(?:0|[1-9][0-9]{0,4})$/.test(text);
}

/** What `redisTabs.execute` answers: the run's outcome and the span the Run took. */
export interface RedisRunAnswer {
  operationId: string;
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'rejected';
  result: RedisResult;
  /** The picked statement's half-open range in the saved text, in UTF-16 units. */
  statement: { startUtf16: number; endUtf16: number };
}
