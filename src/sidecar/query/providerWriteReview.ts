/**
 * The user's review of a SQL write in the draft routes. A destructive write, and any write on a
 * write-protected profile, runs only with a single-use token that `providerTabs.prepareWriteReview`
 * issued after the client showed MongoDB's confirm. `providerTabs.execute` consumes it against the
 * same binding, so a direct route call without the token, a changed source, target or revision,
 * and a second use are refused before anything registers.
 */

import { StatementNotSupportedError } from '../providers/providerUnavailable';
import type { SqlRun, SqlRunPlan, SqlRunProfile } from '../providers/sql/run/sqlProviders';
import {
  reviewTextDigest,
  type WriteReviewBinding,
  type WriteReviews
} from '../providers/writes/writeReviews';

/** A Run of a write that needs a review and brings no token. */
export const WRITE_REVIEW_REQUIRED_TEXT = 'This write needs your confirmation before it runs.';
/** A token that does not review this Run: spent, expired, or of another source or target. */
export const WRITE_REVIEW_INVALID_TEXT =
  'The confirmation of this write is no longer valid. Run it again to confirm it.';

/** Whether a Run of `plan` on `profile` needs the user's review. */
export function needsWriteReview(
  plan: Pick<SqlRunPlan, 'facts'>,
  profile: Pick<SqlRunProfile, 'target' | 'writeProtection'>
): boolean {
  if (plan.facts.statementClass === 'read') return false;
  // A read-only profile refuses the write before any review (WRITE_DISABLED).
  if (profile.target.config.accessMode === 'read-only') return false;
  return plan.facts.destructive || profile.writeProtection;
}

/** What a review token is bound to, for this tab, plan and profile. */
export function reviewBindingOf(
  tab: {
    id: string;
    requestRevision: number;
    request: { database: string; schema: string | null };
  },
  plan: SqlRunPlan,
  profile: Pick<SqlRunProfile, 'id' | 'target'>
): WriteReviewBinding {
  return {
    tabId: tab.id,
    requestRevision: tab.requestRevision,
    subject: null,
    startUtf16: plan.sourceStartUtf16,
    endUtf16: plan.sourceEndUtf16,
    textDigest: reviewTextDigest(plan.text),
    connectionId: profile.id,
    database: tab.request.database,
    schema: tab.request.schema,
    statementClass: plan.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
    configRevision: profile.target.revision
  };
}

/**
 * What a tree action's token is bound to: no tab, the action and its target
 * as the subject, the whole statement, the profile and its revision. A token for one table cannot
 * run on another, nor as a draft's Run.
 */
export function actionBindingOf(
  subject: string,
  plan: SqlRunPlan,
  target: { database: string; schema: string | null },
  profile: Pick<SqlRunProfile, 'id' | 'target'>
): WriteReviewBinding {
  return {
    tabId: null,
    requestRevision: null,
    subject,
    startUtf16: plan.sourceStartUtf16,
    endUtf16: plan.sourceEndUtf16,
    textDigest: reviewTextDigest(plan.text),
    connectionId: profile.id,
    database: target.database,
    schema: target.schema,
    statementClass: plan.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
    configRevision: profile.target.revision
  };
}

/**
 * The schema a write's confirm names: the schemas of the plans'
 * targets, in order and once each, with the tab's schema for a name with no schema. It is null,
 * so the confirm names no schema, when the engine cannot name a target, or when a name with no
 * schema has no tab schema. An engine with no `targetSchemas` names the tab's schema.
 */
export function reviewSchemaOf(
  run: Pick<SqlRun, 'targetSchemas'>,
  plans: readonly SqlRunPlan[],
  tabSchema: string | null
): string | null {
  if (!run.targetSchemas) return tabSchema;
  const schemas = new Set<string>();
  for (const plan of plans) {
    const targets = run.targetSchemas(plan);
    if (targets === undefined) return null;
    for (const schema of targets) {
      const named = schema ?? tabSchema;
      if (named === null) return null;
      schemas.add(named);
    }
  }
  return schemas.size === 0 ? null : [...schemas].join(', ');
}

/**
 * Consumes the Run's token for `binding`. Throws `StatementNotSupportedError` with the reason
 * `write-review-required` when there is no token, and `write-review-invalid` when it does not
 * review this Run; the route answers BAD_REQUEST with the reason.
 */
export function requireWriteReview(
  reviews: Pick<WriteReviews, 'consume'> | undefined,
  token: string | undefined,
  binding: WriteReviewBinding
): void {
  if (token === undefined) {
    throw new StatementNotSupportedError('write-review-required', WRITE_REVIEW_REQUIRED_TEXT);
  }
  if (!reviews?.consume(token, binding)) {
    throw new StatementNotSupportedError('write-review-invalid', WRITE_REVIEW_INVALID_TEXT);
  }
}
