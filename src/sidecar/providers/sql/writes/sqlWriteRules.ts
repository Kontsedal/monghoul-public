/**
 * The rules every SQL engine's executor checks before a write: the class, the build, the profile's access mode,
 * the review, and the final recheck of the profile's revision. The route checked them already;
 * the executor checks them again, because every execution revalidates.
 */
import {
  CAPABILITY_UNAVAILABLE,
  STATEMENT_NOT_SUPPORTED,
  WRITE_DISABLED
} from '@shared/providers/providerErrors';
import {
  type SqlStatementClass,
  WRITE_NOT_AVAILABLE_TEXT
} from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { sqlSubmissionDigest } from '../../run/requestDigest';

/** A write on an engine whose executor cannot write. */
export const WRITES_UNAVAILABLE_TEXT = 'Writes are not available for this engine.';
/** A write on a read-only profile. */
export const READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to run a write.';
/** A write on a write-protected profile that came with no review. */
export const PROTECTED_WRITE_TEXT = 'This connection is write-protected. Confirm the write first.';
/** A destructive write that came with no review. */
export const UNREVIEWED_WRITE_TEXT =
  'This statement can drop data or change every row. Confirm it first.';
/** The final recheck before the point of no return: the profile is gone. */
export const PROFILE_DELETED_TEXT = 'The connection was deleted while the write ran.';
/** The final recheck before the point of no return: the profile has a new revision. */
export const PROFILE_CHANGED_TEXT = 'The connection settings changed while the write ran.';

/** What the rules read of one write. */
export interface SqlWriteFacts {
  statementClass: SqlStatementClass;
  accessMode: string;
  /** The route consumed the user's review of this write. */
  reviewed?: boolean;
  writeProtection: boolean;
  destructive?: boolean;
}

/** What the executor has: a write executor and receipts. */
export interface SqlWriteAbility {
  canWrite: boolean;
}

/** Why the executor refuses a write, as a code and a text, or null when it may run. */
export function sqlWriteRefusal(
  facts: SqlWriteFacts,
  ability: SqlWriteAbility
): { code: string; message: string } | null {
  if (facts.statementClass !== 'dml' && facts.statementClass !== 'ddl') {
    return { code: STATEMENT_NOT_SUPPORTED, message: WRITE_NOT_AVAILABLE_TEXT };
  }
  if (!ability.canWrite) {
    return { code: CAPABILITY_UNAVAILABLE, message: WRITES_UNAVAILABLE_TEXT };
  }
  if (facts.accessMode === 'read-only') return { code: WRITE_DISABLED, message: READ_ONLY_TEXT };
  // The route consumed the user's review; any other way in is refused.
  if (!facts.reviewed) {
    if (facts.writeProtection) return { code: WRITE_DISABLED, message: PROTECTED_WRITE_TEXT };
    if (facts.destructive) return { code: STATEMENT_NOT_SUPPORTED, message: UNREVIEWED_WRITE_TEXT };
  }
  return null;
}

/** Why a write must not go out now, read with no await, or null. */
export function profileRecheck(
  currentRevision: ((connectionId: string) => number | null) | undefined,
  connectionId: string,
  configRevision: number
): string | null {
  const now = currentRevision?.(connectionId);
  if (now === undefined) return null;
  if (now === null) return PROFILE_DELETED_TEXT;
  return now === configRevision ? null : PROFILE_CHANGED_TEXT;
}

/** What the helpers below read of a run's input. */
interface SubmittedRun {
  profile: { id: string };
  request: SqlRequest;
  tabId?: string;
  publication: string;
  owner: { kind: string };
  authorization: { kind: string };
  policy: {
    submittedDigest?: string;
    requestedResultLimit?: number | null;
    requestedOffset?: number;
    requestRevision?: number;
  };
}

/** Who asked: any assistant is `mcp`, also when the user approved its review. */
export const requesterOf = (input: SubmittedRun): 'user' | 'mcp' =>
  input.owner.kind === 'mcp' || input.authorization.kind === 'mcp' ? 'mcp' : 'user';

/** What the caller sent, unchanged by a profile edit: a receipt keeps it. */
export function submissionOf(input: SubmittedRun): string {
  if (input.policy.submittedDigest !== undefined) return input.policy.submittedDigest;
  return sqlSubmissionDigest({
    connectionId: input.profile.id,
    request: input.request,
    requestedResultLimit: input.policy.requestedResultLimit ?? null,
    ...(input.policy.requestedOffset ? { requestedOffset: input.policy.requestedOffset } : {}),
    presentation: input.publication,
    tabId: input.tabId ?? null,
    requestRevision: input.policy.requestRevision ?? null
  });
}
