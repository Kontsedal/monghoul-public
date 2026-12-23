/**
 * The shape of a server-side operation as the renderer sees it.
 *
 * Every in-progress action on the sidecar registers in `OperationsModel` and is described by
 * exactly one `OperationInfo` — exports and imports, but also query executions, connection
 * attempts and stats reads. There is no second class of "invisible" operation, and "reports
 * progress" is expressed by `progress: number | null` (null renders as a spinner, not as 0%).
 */

export type OperationKind =
  // Long-running background work (workers)
  | 'export'
  | 'import'
  | 'generate'
  | 'copy'
  | 'schemaAnalysis'
  | 'databaseMap'
  // Query execution service
  | 'query'
  | 'preview'
  | 'explain'
  | 'generatedWrite'
  // Connection lifecycle
  | 'connect'
  | 'testConnection'
  // Short request-path work
  | 'stats'
  | 'sync'
  // A collection, index or validation write
  | 'admin';

/** What a run that waits for an admission slot says, on its row and its tab. */
export const WAITING_FOR_SLOT_TEXT = 'Waiting for a slot';

/** `unknown`: a write went out and the run cannot say whether it was saved. */
export type OperationStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';

export interface OperationInfo {
  /** Unique identifier — the id `cancelTask` takes. */
  id: string;
  kind: OperationKind;
  status: OperationStatus;
  /** 0-100 for determinate work; `null` means indeterminate (spinner). */
  progress: number | null;
  /** Human-readable title, e.g. "Export orders". */
  title: string;
  /** Detailed progress line; a failure message lands here too. */
  progressDescription: string;
  /** ISO timestamp — the renderer's 500ms show-delay is measured from it. */
  createdAt: string;
  /** Which connection the operation belongs to, when it has one. */
  connectionId?: string;
  /**
   * The connection a copy writes into, when it is another one. A delete of either connection
   * stops the copy, so the delete confirmation counts it for both.
   */
  targetConnectionId?: string;
  /**
   * The tab the operation belongs to, when it has one. Closing that tab stops it, and the tab
   * strip shows a Database Map tab as busy while its scan runs, from this field.
   */
  tabId?: string;
  /** `false` hides the Cancel affordance — the operation has no real stop path. */
  cancellable: boolean;
  /**
   * The run waits for an admission slot of its connection. It is absent once the run
   * takes a slot, and on a settled row.
   */
  waitingForSlot?: true;
}
