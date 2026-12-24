/**
 * The key browser's contract with its view: the props `redisTab.controller.ts` gives
 * `redisBrowser.controller.ts`, and the api the bridge and the view read.
 */
import type { ReadSignal } from '@kontsedal/olas-core';
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import type { RedisKeyListMode, RedisKeysState } from '@shared/providers/redis/redisTab';
import type {
  RedisInspectorState,
  RedisJsonView,
  RedisStringView,
  RedisValueTab
} from '../inspector/redisBrowser.inspector';
import type { RedisDirect } from '../inspector/redisInspector.direct';
import type { RedisInspectorEdit } from '../inspector/redisInspector.edit';
import type { RedisEditForm } from '../inspector/redisInspector.editForm';
import type { RedisBulk } from '../keyActions/redisBrowser.bulk';
import type { RedisKeyRequests } from '../keyActions/redisBrowser.keyRequests';
import type { RedisKeyWrites } from '../keyActions/redisBrowser.keyWrites';
import type { RedisTable } from '../redisTable';
import type { RedisFactEntry } from './redisBrowser.facts';
import type { RedisKeyActions } from './redisBrowser.menu';
import type { CursorKey, RedisKeyText, RedisListItem } from './redisBrowser.rows';
import type { RedisScanLine, RedisScanState } from './redisBrowser.scan';
import type { RedisKeySelection, RedisSelectMode } from './redisBrowser.selection';

export interface RedisBrowserProps {
  tabId: string;
  connectionId: string;
  database: number;
  /** The filter bar the row saved, as the tab opened. */
  keys: RedisKeysState | undefined;
}

export interface RedisBrowserApi {
  readonly tabId: string;
  readonly connectionId: string;
  readonly database: number;
  readonly pattern: ReadSignal<string>;
  /** The `TYPE` filter; empty is every type. */
  readonly typeFilter: ReadSignal<string>;
  /** Why the pattern cannot be scanned, or null. */
  readonly patternError: ReadSignal<string | null>;
  /** Why the Other type cannot be scanned, shown under its field. */
  readonly typeError: ReadSignal<string | null>;
  readonly scan: ReadSignal<RedisScanState>;
  readonly line: ReadSignal<RedisScanLine>;
  readonly items: ReadSignal<readonly RedisListItem[]>;
  readonly listMode: ReadSignal<RedisKeyListMode>;
  /** The separator the grouped mode splits on; empty when the profile has none. */
  readonly separator: ReadSignal<string>;
  readonly openGroups: ReadSignal<ReadonlySet<string>>;
  /** The facts read so far, by the key's base64. */
  readonly facts: ReadSignal<ReadonlyMap<string, RedisFactEntry>>;
  /** The keyboard cursor's row. */
  readonly cursorId: ReadSignal<string | null>;
  /** The profile's colour, for the key icons. */
  readonly color: ReadSignal<string | undefined>;
  /** The connection's name, which the find bar shows beside the database. */
  readonly profileName: ReadSignal<string>;
  /** The profile is gone: the tab shows so and scans nothing. */
  readonly missing: ReadSignal<boolean>;
  setPattern(text: string): void;
  setTypeFilter(type: string): void;
  /**
   * The Export Keys window with the tab's pattern and type, or the pattern's
   * own error.
   */
  exportKeys(): void;
  /** A new scan from the cursor `0`: the loaded keys go. */
  startScan(): void;
  /** The next action from the saved cursor. */
  scanMore(): void;
  stop(): void;
  /** The status line's link. */
  runLine(): void;
  textOf(base64: string): RedisKeyText;
  /** Moves the cursor; `extend` (Shift) selects from the anchor to the new row. */
  moveCursor(key: CursorKey, extend?: boolean): void;
  /** The key list's selection for the bulk actions. */
  readonly selection: RedisKeySelection;
  /** A Ctrl or Shift click, or Space: the selection and the cursor change, not the inspector. */
  selectKey(id: string, mode: RedisSelectMode): void;
  setCursor(id: string | null): void;
  setListMode(mode: RedisKeyListMode): void;
  setSeparator(separator: string): void;
  toggleGroup(id: string): void;
  /** The keys the view shows now, as base64: their facts are read. */
  showKeys(keys: readonly string[]): void;
  /** F5: the facts of the rows in view are read again. */
  refreshFacts(): void;
  /** The selected key's facts with its size and memory. */
  readonly inspector: ReadSignal<RedisInspectorState | null>;
  /** The profile's access mode is read-only: the header says so. */
  readonly readOnly: ReadSignal<boolean>;
  /** The filter of loaded keys, as typed. */
  readonly filterText: ReadSignal<string>;
  /** Why Go to key's text is no key, or null. */
  readonly goToError: ReadSignal<string | null>;
  readonly keyActions: RedisKeyActions;
  /** Selects a row: a key opens in the inspector, a group opens or closes. */
  select(id: string): void;
  goToKey(text: string): void;
  setFilter(text: string): void;
  refreshInspector(): void;
  /** Close on a gone key: the inspector empties; the list and its cursor stay. */
  closeInspector(): void;
  /** Whether Load more of the inspector reads a next page of the value. */
  readonly inspectorCanLoadMore: ReadSignal<boolean>;
  /** How many reads the inspector started: a later read ends a success line. */
  readonly readCount: ReadSignal<number>;
  /** How many of them were a Load more: it keeps an Apply's added-part note. */
  readonly moreCount: ReadSignal<number>;
  /** A string value's bytes and rows, and its tab. */
  readonly inspectorString: ReadSignal<RedisStringView | null>;
  readonly inspectorTab: ReadSignal<RedisValueTab>;
  /** The grid and menus of a table value. */
  readonly inspectorTable: RedisTable;
  /** A stream's groups and consumers tables. */
  readonly inspectorGroups: RedisTable;
  readonly inspectorConsumers: RedisTable;
  /** The JSON of a JSON key or a string that holds JSON. */
  readonly inspectorJson: ReadSignal<RedisJsonView | null>;
  /** Reads one part of a JSON key by its path; null reads the whole key again. */
  readInspectorPath(path: string | null): void;
  setInspectorTab(tab: RedisValueTab): void;
  loadMoreInspector(): void;
  stopInspector(): void;
  /** The inspector's draft of the key on view. */
  readonly edit: RedisInspectorEdit;
  /** New key, Set TTL, Persist, Rename and Delete. */
  readonly keyWrites: RedisKeyWrites;
  /** Set TTL, Rename and Delete from the key list's menu and keys. */
  readonly keyRequests: RedisKeyRequests;
  /** Delete and Set TTL on the selected keys, and Delete Keys Matching Pattern. */
  readonly bulk: RedisBulk;
  /** Whether New Key may write. */
  readonly write: ReadSignal<RedisInspectorWrite>;
  /** Why the key on view takes no change now, in words for a `title`, or null. */
  readonly editRefusal: ReadSignal<string | null>;
  /** The open edit form, from the value toolbar or a row's menu. */
  readonly rowEdit: RedisEditForm;
  /** The edits that write at once while the Stage edits setting is off, and their Undo. */
  readonly direct: RedisDirect;
}
