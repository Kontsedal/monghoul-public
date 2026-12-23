/**
 * A tab's open transaction: what the window shows of it and how its
 * COMMIT ended. PostgreSQL has them; an engine with none has no `SqlRun.session`.
 */
import type { ProviderError } from './sqlResult';

/** Why a tab's transaction ended. */
export type SqlSessionEnd =
  'committed' | 'rolled-back' | 'unknown' | 'idle' | 'lost' | 'closed' | 'shutdown' | 'tab-closed';

/** A tab's transaction: open, or none with how the last one ended. */
export type SqlSessionSnapshot =
  | { state: 'none'; ended?: SqlSessionEnd; manual?: true }
  | {
      state: 'open';
      /** The tab is in Manual commit: the sidecar keeps the mode. */
      manual?: true;
      openedAt: number;
      busy: boolean;
      connectionId: string;
      database: string;
      /** A write ran in it: closing the tab asks Commit or Roll back. */
      wrote: boolean;
      /** The rows its data changes changed, as decimal text; null when a count was not known. */
      affectedRows: string | null;
    };

/** How a COMMIT of a tab's transaction ended. */
export interface SqlSessionCommitAnswer {
  outcome: 'committed' | 'rolled-back' | 'unknown';
  /** The sum of the transaction's DML counts, as decimal text; null when not known. */
  affectedRows: string | null;
  error?: ProviderError;
  /** A note beside a committed outcome, such as one that could not be recorded. */
  notice?: string;
}

/** The codes of a session's refusals, which the routes map. */
export const SQL_SESSION_ERROR_CODES = [
  'SESSION_OPEN',
  'SESSION_LIMIT',
  'SESSION_NONE',
  'SESSION_BUSY'
] as const;

export type SqlSessionErrorCode = (typeof SQL_SESSION_ERROR_CODES)[number];
