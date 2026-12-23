/** What the parts of one db proxy share: the database, its guard, and the state of the run. */
import type { Db } from 'mongodb';
import type { CursorLimits } from './cursorLimits';
import type { CallRun } from './dbProxyCalls';
import type { DbProxyObservations } from './dbProxyObservations';
import type { WriteGuard } from './writeGuard';

export interface DbProxyOptions {
  /** Strip `.limit()`, `.skip()` and outer `$limit` and `$skip` stages, for "export all". */
  bypassLimits?: boolean;
  /**
   * Refuses a protected write at the call (`writeGuard.ts`); absent when unprotected or confirmed.
   */
  writeGuard?: WriteGuard;
  /** Opens a sibling database on the same client, wrapped; without it `getSiblingDB` throws. */
  openSiblingDb?: (name: string) => Db;
  /** Told before each call that may write is sent (`issueCall`). */
  onWrite?: () => void;
}

/** Shared by `db` and its sibling databases, so settlement and observations cover the script. */
export interface SharedProxyState {
  calledCollections: Set<string>;
  /** The databases of the collections called, for `getCollectionSource`. */
  calledDatabases: Set<string>;
  /** What the proxy answered, for `isAnswer`. */
  answers: WeakSet<object>;
  pending: Set<Promise<unknown>>;
  /** Every cursor and change stream the code opened, for `closeOpened`. */
  opened: Set<{ close(): Promise<void> }>;
  /** The cursors that carry the script's own limit, for `isUserLimited`. */
  limits: CursorLimits;
  observations: DbProxyObservations;
}

/** One wrapped database: `createDbProxy` builds it, and each part of the proxy reads it. */
export interface DbProxyContext {
  db: Db;
  options: DbProxyOptions | undefined;
  /** `options.bypassLimits`, false when absent. */
  bypassLimits: boolean;
  writeGuard: WriteGuard | undefined;
  shared: SharedProxyState;
  /** Every driver call goes through `issueCall` with this, so it takes the signal and is held. */
  run: CallRun;
}
