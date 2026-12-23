/**
 * The tabs whose query awaits the user's review, as a signal any tab controller can read:
 * `mcpActivityController` publishes them here (the `modalStack.ts` shape), per window. A tab under
 * review, in both engines, runs nothing (Run is off with its reason; keys and menus show
 * `blockRunUnderReview`'s hint), and its toolbar target stays where the review put it; the sidecar
 * refuses a moved target anyway, so the lock only saves a refused click.
 */
import { signal } from '@kontsedal/olas-core';
import type { AppDeps } from '@renderer/platform/deps';

const NONE: ReadonlySet<string> = new Set();

const reviewed = signal<ReadonlySet<string>>(NONE);

/** The IDs of the tabs whose query waits for a review in this window's queue. */
export function readReviewedTabs() {
  return reviewed;
}

/** Called by `mcpActivityController` whenever its queue changes. */
export function publishReviewedTabs(next: ReadonlySet<string>): void {
  const current = reviewed.peek();
  if (current.size === next.size && [...next].every((id) => current.has(id))) return;
  reviewed.set(next.size === 0 ? NONE : next);
}

/** Run's title, and the hint a Run of a tab under review shows. */
export const UNDER_REVIEW_RUN_HINT =
  'This request waits for your review. Use Approve & Run to run it.';

/**
 * What a tab under review was asked with: the confirmation digest of the submitted text and the
 * profile's revision then (`MCPApprovalSummary.reviewDigest`, `configRevision`). A Redis console
 * compares its text's digest with it for "You edited this", because the card's preview is
 * redacted.
 */
export interface ReviewedRequest {
  reviewDigest: string;
  configRevision: number;
}

const NO_REQUESTS: ReadonlyMap<string, ReviewedRequest> = new Map();

const requests = signal<ReadonlyMap<string, ReviewedRequest>>(NO_REQUESTS);

/** The review's request of each tab under review that names one. */
export function readReviewedRequests() {
  return requests;
}

/** Called by `mcpActivityController` with `publishReviewedTabs`. */
export function publishReviewedRequests(next: ReadonlyMap<string, ReviewedRequest>): void {
  const current = requests.peek();
  const same =
    current.size === next.size &&
    [...next].every(([tabId, request]) => {
      const was = current.get(tabId);
      return (
        was?.reviewDigest === request.reviewDigest && was.configRevision === request.configRevision
      );
    });
  if (!same) requests.set(next.size === 0 ? NO_REQUESTS : next);
}

/** The title of the toolbar's locked connection, database and schema. */
export const UNDER_REVIEW_TARGET_HINT =
  'The target stays as the assistant asked while its request waits for your review.';

/**
 * The Run guard of a tab under review: it shows the hint and answers true, so the run sends
 * nothing. False for any other tab.
 */
export function blockRunUnderReview(deps: Pick<AppDeps, 'toast'>, tabId: string): boolean {
  if (!reviewed.peek().has(tabId)) return false;
  deps.toast.info(UNDER_REVIEW_RUN_HINT);
  return true;
}
