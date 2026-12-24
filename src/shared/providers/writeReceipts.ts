/**
 * A write's durable receipt. One row per write operation records who asked,
 * the target, both digests and the commit phase. It never holds SQL text, parameters, row keys or
 * values.
 */

/** Where a write is on its way to the server's COMMIT. */
export type WriteReceiptPhase =
  | 'registered'
  | 'executing'
  | 'commit-pending'
  | 'not-dispatched'
  | 'committed'
  | 'rolled-back'
  | 'unknown';

/** The phases a write can still leave; a restart reads these. */
export const UNFINISHED_WRITE_PHASES = ['registered', 'executing', 'commit-pending'] as const;

/** A write's last phase: the outcome a receipt keeps for good. */
export type WriteOutcomePhase = Exclude<
  WriteReceiptPhase,
  (typeof UNFINISHED_WRITE_PHASES)[number]
>;

/**
 * Who asked, as a server-owned principal: the app's user, or any assistant. MCP has one
 * access token and a client name the client declares, so neither a session nor a name is one.
 */
type WriteRequester = 'user' | 'mcp';

export interface WriteReceipt {
  operationId: string;
  /** The profile while it exists; `null` after its deletion. */
  connectionId: string | null;
  providerId: string;
  /** The digest of what ran: the edited text when the user edited a review. */
  requestDigest: string;
  /** The digest of what the requester sent. */
  submittedDigest: string;
  modifiedByUser: boolean;
  requesterId: WriteRequester;
  /** The original target; it stays when the profile is deleted. */
  targetConnectionId: string;
  configRevision: number;
  targetDatabase: string;
  sourceTabId: string | null;
  origin: 'user' | 'mcp';
  phase: WriteReceiptPhase;
  /** The command tag, such as `UPDATE`; never statement text. */
  command: string | null;
  /** A decimal count as text: it can pass a JavaScript number. */
  affectedRows: string | null;
  /**
   * The receipt covers a whole transaction of several statements, such as a script in one
   * transaction: a restart reads an `executing` one as rolled back. Absent: one write.
   */
  transaction?: true;
  createdAt: number;
  updatedAt: number;
}
