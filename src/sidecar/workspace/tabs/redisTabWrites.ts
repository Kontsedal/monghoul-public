/**
 * The Redis tab's writes, held by `RedisTabModel` for the workspace model.
 * - Open: one keys tab per database (a second open focuses it), under the model's write lock.
 * - The filter bar: pattern, type, list mode and separator only; never keys, a cursor, facts or the
 *   selection.
 * - The console: each open adds one. The text save is checked by revision, as a SQL draft's; a
 *   database change clears the stored result in the same write and returns the run in flight for
 *   the caller to stop. The view save is last write wins.
 */
import {
  REDIS_DEFAULT_KEY_PATTERN,
  type RedisKeysState,
  type RedisTab
} from '@shared/providers/redis/redisTab';
import { broadcastEvent } from '../../platform/eventBus';
import { TabUnavailableError } from '../../providers/providerUnavailable';
import type { WorkspaceRepository } from '../workspaceRepository';
import {
  decodeRedisTabData,
  planConsoleSave,
  type RedisConsoleSave,
  type RedisConsoleViewPatch,
  withConsolePatch,
  withKeysPatch
} from './redisTabData';
import { appendTab } from './tabLifecycle';

/** No open Redis tab has this ID: it is gone, closed, or of another kind or view. */
export class RedisTabNotFoundError extends Error {
  constructor(tabId: string, view: 'tab' | 'console' = 'tab') {
    super(view === 'console' ? `Redis console ${tabId} not found` : `Redis tab ${tabId} not found`);
    this.name = 'RedisTabNotFoundError';
  }
}

/** A console save's answer, with the run the database change stops. */
export type RedisConsoleSaveOutcome = RedisConsoleSave & { runToStop?: string };

export interface OpenRedisKeysParams {
  connectionId: string;
  database: number;
  panelId?: string;
}

/**
 * A console's params: a key browser's, and for an assistant's console its
 * text, its title and its origin. The route's input takes none of the three.
 */
export interface OpenRedisConsoleParams extends OpenRedisKeysParams {
  text?: string;
  title?: string;
  origin?: 'user' | 'mcp';
  /** The favorite the console opens, linked to it. */
  favoriteId?: string;
}

/** The key browser of a database: its open tab brought to the front, else a new one. */
async function openRedisKeysTab(
  repository: WorkspaceRepository,
  activate: (tabId: string) => Promise<void>,
  params: OpenRedisKeysParams
): Promise<{ tab: RedisTab; existed: boolean }> {
  const database = String(params.database);
  // The search reads each decoded row: the tab search reads no `$.database`.
  for (const row of await repository.getOpenTabsByConnectionId(params.connectionId, ['redis'])) {
    const tab = await repository.getTab(row.id);
    // An unreadable row reads as a console with no database, so it never matches.
    if (tab?.type !== 'redis') continue;
    if (tab.view !== 'keys' || tab.database !== database) continue;
    await activate(tab.id);
    return { tab, existed: true };
  }
  const tab = await appendTab(repository, params, (slot) => ({
    ...slot,
    type: 'redis' as const,
    title: `db${database} keys`,
    connectionId: params.connectionId,
    providerId: 'redis' as const,
    database,
    view: 'keys' as const,
    keys: { pattern: REDIS_DEFAULT_KEY_PATTERN, listMode: 'list' as const }
  }));
  return { tab, existed: false };
}

/** The filter bar's save: no revision, and the last write wins, as a SQL view save. */
async function saveRedisKeysView(
  repository: WorkspaceRepository,
  tabId: string,
  keys: RedisKeysState
): Promise<void> {
  await repository.updateProviderTabData(
    tabId,
    (raw) => {
      if (!raw) throw new RedisTabNotFoundError(tabId);
      if (decodeRedisTabData(raw, tabId).unavailable) throw new TabUnavailableError(tabId);
      return { data: withKeysPatch(raw, keys), answer: undefined };
    },
    'redis'
  );
  broadcastEvent({ type: 'workspace:tab-updated', payload: { tabId, changes: { keys } } });
}

/** A new console of a database, always a new tab. */
function openRedisConsoleTab(
  repository: WorkspaceRepository,
  params: OpenRedisConsoleParams
): Promise<RedisTab> {
  const database = String(params.database);
  return appendTab(repository, params, (slot) => ({
    ...slot,
    type: 'redis' as const,
    title: params.title || `db${database} console`,
    connectionId: params.connectionId,
    providerId: 'redis' as const,
    database,
    view: 'console' as const,
    ...(params.origin ? { origin: params.origin } : {}),
    ...(params.favoriteId ? { favoriteId: params.favoriteId } : {}),
    console: { text: params.text ?? '', requestRevision: 1 }
  }));
}

/** The stored row of an open, readable console; a keys tab or an unreadable row throws. */
function consoleRow(raw: Record<string, unknown> | null, tabId: string) {
  if (!raw) throw new RedisTabNotFoundError(tabId, 'console');
  const stored = decodeRedisTabData(raw, tabId);
  if (stored.unavailable) throw new TabUnavailableError(tabId);
  if (stored.view !== 'console') throw new RedisTabNotFoundError(tabId, 'console');
  return stored;
}

/**
 * The console's text save, checked by its revision. A database change clears the stored result
 * in the same write, renames the tab and answers the run in flight for the caller to stop.
 */
async function saveRedisConsole(
  repository: WorkspaceRepository,
  tabId: string,
  expectedRequestRevision: number,
  text: string,
  database?: string
): Promise<RedisConsoleSaveOutcome> {
  let changed = false;
  let databaseChanged = false;
  let runToStop: string | undefined;
  /** The whole stored console the save writes, for the event. */
  let console: unknown;
  // A database change renames a console whose title is still its default; a favorite's name or
  // the user's stays.
  const title = (await repository.getTab(tabId))?.title;
  let renamed: string | undefined;
  const answer = await repository.updateProviderTabData(
    tabId,
    (raw) => {
      const stored = consoleRow(raw, tabId);
      const plan = planConsoleSave(raw ?? {}, stored, expectedRequestRevision, text, database);
      changed = plan.data !== null;
      databaseChanged = plan.databaseChanged;
      console = plan.data?.['console'];
      if (databaseChanged && stored.execution) runToStop = stored.execution.operationId;
      renamed =
        databaseChanged && title === `db${stored.database} console`
          ? `db${database} console`
          : undefined;
      return {
        data: plan.data,
        answer: plan.answer,
        ...(databaseChanged ? { clearResult: true } : {}),
        ...(renamed ? { title: renamed } : {})
      };
    },
    'redis'
  );
  if (changed && answer.status === 'saved') {
    // The whole console, so a window's shallow merge keeps its view, chart and split.
    broadcastEvent({
      type: 'workspace:tab-updated',
      payload: {
        tabId,
        changes: databaseChanged
          ? { ...(renamed ? { title: renamed } : {}), database, console }
          : { console }
      }
    });
    // A database change cleared the result: each window reads the tab again. A text save keeps
    // the result, so no window reads it again.
    if (databaseChanged) broadcastEvent({ type: 'tab:invalidate', payload: { tabId } });
  }
  return runToStop === undefined ? answer : { ...answer, runToStop };
}

/** The console's view save: no revision, the last write of a field wins. */
async function saveRedisConsoleView(
  repository: WorkspaceRepository,
  tabId: string,
  patch: RedisConsoleViewPatch
): Promise<void> {
  await repository.updateProviderTabData(
    tabId,
    (raw) => {
      consoleRow(raw, tabId);
      return { data: withConsolePatch(raw ?? {}, patch), answer: undefined };
    },
    'redis'
  );
}

/** The Redis tab's writes, as the workspace model holds them. */
export class RedisTabModel {
  private readonly repository: WorkspaceRepository;
  private readonly activate: (tabId: string) => Promise<void>;
  private readonly lock: <T>(work: () => Promise<T>) => Promise<T>;

  constructor(
    repository: WorkspaceRepository,
    activate: (tabId: string) => Promise<void>,
    lock: <T>(work: () => Promise<T>) => Promise<T>
  ) {
    this.repository = repository;
    this.activate = activate;
    this.lock = lock;
  }

  /** A database's key browser, or its open one in front, under the write lock. */
  openKeys(params: OpenRedisKeysParams): Promise<{ tab: RedisTab; existed: boolean }> {
    return this.lock(() => openRedisKeysTab(this.repository, this.activate, params));
  }

  /** The key browser's filter bar. */
  saveKeysView(tabId: string, keys: RedisKeysState): Promise<void> {
    return saveRedisKeysView(this.repository, tabId, keys);
  }

  /** A new console of a database, under the write lock. */
  openConsole(params: OpenRedisConsoleParams): Promise<RedisTab> {
    return this.lock(() => openRedisConsoleTab(this.repository, params));
  }

  saveConsole(
    tabId: string,
    expectedRequestRevision: number,
    text: string,
    database?: string
  ): Promise<RedisConsoleSaveOutcome> {
    return saveRedisConsole(this.repository, tabId, expectedRequestRevision, text, database);
  }

  saveConsoleView(tabId: string, patch: RedisConsoleViewPatch): Promise<void> {
    return saveRedisConsoleView(this.repository, tabId, patch);
  }
}
