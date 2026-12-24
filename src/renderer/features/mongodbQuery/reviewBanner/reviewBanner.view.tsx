/**
 * The strip across the top of a query tab an AI assistant asked to run. In the main window it
 * decides nothing: it points to the AI panel, the one decision surface, so no gate is built twice.
 * In a detached window it is the whole decision: that window has no AI panel, and the main window
 * refuses a detached tab's query, because its editor buffer lives in the other webview
 * (`ownsEditorFor`).
 *
 * Both shapes keep three things:
 *
 * - The note of a review that ended with nothing run ("This request timed out"), with `Copy to new
 *   query`.
 * - The red treatment waits for a real hint: the badge says the code runs with database access, and
 *   turns red only when the code names a destructive method or the target is write-protected. The
 *   class in `toolRisk.ts` does not change.
 * - Declining leaves the tab open, so the user can change and run the query themselves.
 */
import type { ReviewEndNote } from '@renderer/features/aiActivity/mcpActivity.types';
import { RISK_LABEL } from '@renderer/features/aiActivity/mcpRiskLabels';
import { Badge } from '@renderer/primitives/display/badge';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { memo, useEffect, useRef, useState } from 'react';
import { MdClose, MdEdit, MdShield, MdWarningAmber } from 'react-icons/md';
import type { ReviewBannerController } from './reviewBanner.view.types';

/**
 * The deciding shape's sentence. "Approving runs what is on screen now" is the invariant
 * `mcpActivity.approvals.ts` keeps: it flushes the editor buffer before resolving, and refuses a
 * buffer in a window it cannot reach.
 */
const proposedTitle = (noun: 'query' | 'command') =>
  `An AI assistant proposed this ${noun} — approving runs what is on screen now.`;

/** The pointing shape's sentence. Says what is true and where to go, and promises nothing. */
const waitingTitle = (noun: 'query' | 'command') =>
  `An AI assistant proposed this ${noun} and is waiting for your answer.`;

/**
 * Once the buffer differs, both sentences change to the past tense, which is what confirms to a
 * user that their edit is what runs. A tab showing this banner in the main window is one the main
 * window owns.
 */
const editedTitle = (noun: 'query' | 'command') =>
  `You edited this ${noun} — approving runs your version, not the assistant’s.`;
const waitingEditedTitle = (noun: 'query' | 'command') =>
  `You edited this ${noun} — your version is what an approval will run.`;

/**
 * Neutral, not warning. An edit is a fact about the buffer, not a risk: the destructive treatment
 * beside it already carries the only colour on this strip that means "be careful", and a second
 * tinted chip would compete with it for exactly the wrong reason.
 */
const EditedBadge = () => (
  <Badge icon={<MdEdit size={11} />} title="Your changes replace what the assistant submitted.">
    Edited
  </Badge>
);

/** What the status region says when the user edits the proposal, and when the edit is undone. */
const editedNews = (noun: 'query' | 'command', edited: boolean) =>
  edited
    ? `You edited this ${noun}. An approval runs your version.`
    : `Your edit is undone. An approval runs the assistant’s ${noun}.`;

/**
 * The edited state, heard as it changes: the badge and the sentence change while the focus stays
 * in the editor, so a screen reader hears nothing of them. The region is polite,
 * and its text changes only when the state does, so a keystroke in an edited text says nothing. It
 * says nothing when the banner opens: the sentence is there to read.
 */
function EditedStatus({ edited, noun }: { edited: boolean; noun: 'query' | 'command' }) {
  const [news, setNews] = useState('');
  const before = useRef(edited);
  useEffect(() => {
    if (before.current === edited) return;
    before.current = edited;
    setNews(editedNews(noun, edited));
  }, [edited, noun]);
  return (
    <span className="sr-only" role="status" aria-live="polite" data-testid="review-banner-status">
      {news}
    </span>
  );
}

/** The badge of a write to a protected target that names nothing destructive. */
const WRITE_PROTECTED_LABEL = 'Write-protected';

/** The note of a review that ended with nothing run, by how it ended. */
const ENDED_TEXT: Record<ReviewEndNote, string> = {
  expired: 'This request timed out — nothing was run.',
  declined: 'You declined this request. Nothing was run.',
  // Monghoul declined it: a narrowed AI Access scope, or a deleted connection.
  cancelled: 'This request was cancelled. Nothing was run.'
};

export const ReviewBannerView = memo(function ReviewBannerView({
  controller
}: {
  controller: ReviewBannerController;
}) {
  const {
    approval,
    resolving,
    ended,
    edited,
    isDetachedWindow,
    onApprove,
    onReject,
    onReview,
    onDismiss,
    onCopyToNewQuery,
    canCopy,
    noun,
    onRevealHint
  } = controller;

  /**
   * The tick that unlocks a write into write-protected scope. Above the early return because a
   * hook must be, and component-local on purpose: it is a gesture made against THIS request, and
   * a banner that re-renders for a new approval must start locked again.
   */
  const [overrideProtection, setOverrideProtection] = useState(false);

  if (approval === null) {
    if (ended === null) return null;
    // The wait is over and nothing happened — the one thing a user cannot work out from a tab
    // that looks exactly as it did a minute ago.
    return (
      <div
        data-testid="review-banner-ended"
        data-ended={ended}
        className="shrink-0 flex items-center gap-2 h-8 px-2 border-b text-11"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--color-info) 8%, var(--color-background))',
          borderColor: 'var(--color-border)',
          color: 'var(--color-foreground-secondary)'
        }}
      >
        <span className="flex-1 min-w-0 truncate" title={ENDED_TEXT[ended]}>
          {ENDED_TEXT[ended]}
        </span>
        {/* The old approval runs nothing, so the query goes to a new tab of the user's own. A
            Redis console has no copy. */}
        {canCopy && (
          <Button
            size="xs"
            variant="secondary"
            className="shrink-0"
            onClick={onCopyToNewQuery}
            data-testid="review-banner-copy"
          >
            Copy to new query
          </Button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          title="Dismiss"
          data-testid="review-banner-dismiss"
          className="p-1 rounded transition-colors text-foreground-tertiary hover:bg-hover"
        >
          <MdClose size={14} />
        </button>
      </div>
    );
  }

  const hints = approval.destructiveHints ?? [];
  const protection = approval.writeProtection;
  const dangerous = hints.length > 0 || protection !== undefined;
  // A protected write with no destructive hint is not permanent: the badge names the protection,
  // and the red tint stays.
  const protectedOnly = hints.length === 0 && protection !== undefined;
  const dangerLabel = protectedOnly ? WRITE_PROTECTED_LABEL : RISK_LABEL.destructive;
  const dangerIcon = protectedOnly ? <MdShield size={11} /> : <MdWarningAmber size={11} />;
  const lockedByProtection = protection !== undefined && !overrideProtection;

  const tint = {
    backgroundColor: dangerous
      ? 'color-mix(in srgb, var(--color-error) 8%, var(--color-background))'
      : 'color-mix(in srgb, var(--color-warning) 8%, var(--color-background))',
    borderColor: 'var(--color-border)'
  };

  const riskBadge = (
    <Badge variant={dangerous ? 'error' : 'warning'} icon={dangerous ? dangerIcon : undefined}>
      {dangerous ? (
        // Below 300px the icon carries the risk, so the row keeps its button; a screen reader
        // still reads the label.
        <span className="@max-[300px]:sr-only" title={dangerLabel}>
          {dangerLabel}
        </span>
      ) : (
        // Below 360px the label says what the risk is in two words, so the row keeps its button.
        <>
          <span className="@max-[360px]:hidden">Runs code with database access</span>
          <span className="hidden @max-[360px]:inline" title="Runs code with database access">
            Database access
          </span>
        </>
      )}
    </Badge>
  );

  // The tint is a `color-mix`, which happy-dom drops from the style attribute entirely — so the
  // TREATMENT it encodes is stated in `data-risk` as well, where a test can see it. It names what
  // is on screen; `approval.risk` is still the class, and the two differ on purpose.
  if (!isDetachedWindow) {
    const sentence = edited ? waitingEditedTitle(noun) : waitingTitle(noun);
    return (
      <div
        data-testid="review-banner"
        data-risk={dangerous ? 'destructive' : 'write'}
        data-edited={edited ? 'true' : 'false'}
        data-shape="pointer"
        className="@container shrink-0 flex items-center gap-2 h-8 px-2 border-b"
        style={tint}
      >
        {riskBadge}
        {edited && <EditedBadge />}
        <EditedStatus edited={edited} noun={noun} />
        <span
          className="flex-1 truncate text-11"
          style={{ color: 'var(--color-foreground-secondary)' }}
          title={sentence}
          data-testid="review-banner-sentence"
        >
          {sentence}
        </span>
        {/* One row, always — the decision and everything gating it are in the panel, so nothing
            here can grow and crush this into a column of one-word lines. */}
        <Button size="sm" variant="secondary" onClick={onReview} data-testid="review-banner-review">
          Review
        </Button>
      </div>
    );
  }

  return (
    // A column, not a wrapping row: on a protected request this carries a notice and a checkbox,
    // and `flex-wrap` put them in 90px columns beside the buttons. Rows that mean different
    // things get their own line.
    <div
      data-testid="review-banner"
      data-risk={dangerous ? 'destructive' : 'write'}
      data-edited={edited ? 'true' : 'false'}
      data-shape="decision"
      className="shrink-0 flex flex-col gap-1 py-1 px-2 border-b"
      style={tint}
    >
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-x-2 gap-y-1 min-h-6">
        {riskBadge}
        {edited && <EditedBadge />}
        <EditedStatus edited={edited} noun={noun} />
        <span
          className="flex-1 truncate text-11"
          style={{ color: 'var(--color-foreground-secondary)' }}
          title={edited ? editedTitle(noun) : proposedTitle(noun)}
          data-testid="review-banner-sentence"
        >
          {edited ? editedTitle(noun) : proposedTitle(noun)}
        </span>
        {/*
          Method names from the code, each a button that jumps to it in the live buffer (the scan
          has names, not positions). `aria-label` contains the visible text (WCAG 2.5.3). A Redis
          console's hints are the review's sentences, so they are plain badges.
        */}
        {hints.map((hint) =>
          onRevealHint === undefined ? (
            <span key={hint} className="min-w-0 max-w-full" data-testid="review-banner-hint-label">
              <Badge variant="error" title={hint} className="max-w-full">
                <span className="truncate">{hint}</span>
              </Badge>
            </span>
          ) : (
            <button
              key={hint}
              type="button"
              onClick={() => onRevealHint(hint)}
              aria-label={`Show ${hint} in the query below`}
              title={`Show ${hint} in the query below`}
              className="rounded transition-opacity hover:opacity-80 focus:outline-none focus:ring-1 focus:ring-offset-1"
              data-testid={`review-banner-hint-${hint}`}
            >
              <Badge variant="error" mono>
                {hint}
              </Badge>
            </button>
          )
        )}
      </div>

      {/* Its own row, beside the buttons it gates rather than above the sentence. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {protection && (
          <div
            className="flex flex-wrap items-center gap-x-2 gap-y-1"
            data-testid="review-banner-write-protection"
          >
            <span
              className="text-11 leading-snug flex items-center gap-1"
              style={{ color: 'var(--color-warning)' }}
            >
              <MdShield size={12} aria-hidden="true" />
              {protection.connectionName} is write-protected, and that protection covers{' '}
              {protection.scope === 'database' ? 'database' : 'collection'} {protection.target}.
            </span>
            <Checkbox
              size="sm"
              checked={overrideProtection}
              onChange={setOverrideProtection}
              disabled={resolving}
              label="Override write protection for this run"
              data-testid="review-banner-override-protection"
            />
          </div>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {/* `danger` follows the TREATMENT, not the class: approving a `find()` should not look
              like approving a `dropDatabase()`. */}
          <Button
            size="sm"
            variant={dangerous ? 'danger' : 'primary'}
            disabled={resolving || lockedByProtection}
            title={lockedByProtection ? 'Tick the override to allow this write.' : undefined}
            onClick={() => onApprove(overrideProtection)}
            data-testid="review-banner-approve"
          >
            {protection ? 'Override & Run' : 'Approve & Run'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={resolving}
            onClick={onReject}
            data-testid="review-banner-reject"
          >
            Don&apos;t allow
          </Button>
        </div>
      </div>
    </div>
  );
});
