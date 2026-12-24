/**
 * One approval in the AI Activity drawer's "Waiting for you" queue: a 280px column where everything
 * must change the decision.
 *
 * - No risk badge, target row or argument preview: the title, button and border carry the risk, and
 *   the panel below lists every argument.
 * - No countdown for the 55-second hold, which is transport behaviour; the card counts the
 *   ten-minute expiry.
 * - No generic consequence sentence on a query approval: the Open the query button says it. A tool
 *   approval keeps its per-tool consequence.
 * - No nested box around write protection.
 * - "Nothing runs if you ignore this" is on the queue heading, not on every card.
 *
 * The buttons are full width and stacked, because two side by side truncate at 280px.
 * Presentational only: the countdown comes from `mcpActivityController`, and the words from
 * `sidecar/mcp/toolInfo/toolPresenters.ts`, so the card, banner and audit row agree.
 */
import type { ApprovalCardData } from '@renderer/features/aiActivity/mcpActivity.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { memo, useState } from 'react';
import { MdWarningAmber } from 'react-icons/md';

export interface ApprovalCardProps {
  card: ApprovalCardData;
  /** A decision for this approval is on the wire — every control is inert until it lands. */
  resolving: boolean;
  /**
   * `overrideWriteProtection` is the tick below, and the controller refuses a protected approval
   * without it — so this argument is load-bearing rather than a display detail.
   */
  onApprove: (overrideWriteProtection?: boolean) => void;
  /** Approve, and stop asking about this tool for the rest of the client's session. */
  onApproveAndTrust?: () => void;
  onReject: () => void;
  /**
   * Bring this approval's tab to the front. Passed only for a `query` approval, which is the only
   * kind that HAS a tab — and the kind whose decision cannot be made from this card at all,
   * because it is about code the card does not contain.
   */
  onOpenTab?: () => void;
  /**
   * Bring the tab forward and jump its editor to one of the method names below. Passed for the
   * same kind and for the same reason `onOpenTab` is: only a `query` approval has code to point
   * into. Absent, the names render as plain text.
   */
  onRevealHint?: (hint: string) => void;
}

/**
 * `drop_collection` to `Drop collection`: the fallback title for a tool `toolPresenters.ts` has no
 * copy for. The raw name stays in the element's `title`.
 */
function humanizeToolName(toolName: string): string {
  const words = toolName.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `0:42`. Whole seconds, already floored at zero by the controller. */
function formatCountdown(secondsLeft: number): string {
  const minutes = Math.floor(secondsLeft / 60);
  const seconds = secondsLeft % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * The deadline, phrased as what it DOES rather than as a bare number.
 *
 * "9:08" alone reads as "hurry". *Auto-declines in 9:08* says the clock is on the side of doing
 * nothing, which is true and is the opposite of pressure — the safe default and the countdown
 * become one line instead of a number plus a reassurance underneath it.
 */
const EXPIRY_TITLE =
  'An unanswered request is declined automatically and nothing runs. ' +
  'The assistant is told it expired.';

export const ApprovalCard = memo(function ApprovalCard({
  card,
  resolving,
  onApprove,
  onApproveAndTrust,
  onReject,
  onOpenTab,
  onRevealHint
}: ApprovalCardProps) {
  const { approval, expirySecondsLeft, approveBlockedReason } = card;
  const hints = approval.destructiveHints ?? [];

  /**
   * The tick that unlocks a write into write-protected scope.
   *
   * Component-local, deliberately: it is a gesture made against THIS card and must not survive
   * anything. A card that leaves the queue and comes back — or a second request for the same tool
   * — starts locked again, which is the whole point of asking.
   */
  const protection = approval.writeProtection;
  const [overrideProtection, setOverrideProtection] = useState(false);
  const lockedByProtection = protection !== undefined && !overrideProtection;

  /**
   * The strong treatment is not simply `risk === 'destructive'`. Every `query_execute` is classed
   * destructive on its worst case, and a warning on everything stops being read, so a query turns
   * red only with a real `destructiveHints` entry, as the tab's review banner does. A
   * write-protected target counts on its own. This decides the treatment, never the gate.
   */
  const dangerous =
    protection !== undefined ||
    (approval.risk === 'destructive' && (approval.kind !== 'query' || hints.length > 0));

  /**
   * The per-tool copy, or nothing. Where it exists the title names the ACTION and the sentence
   * below names the CONSEQUENCE; where it does not, both fall back to the humanised tool name and
   * the gate's generic sentence.
   */
  const presentation = approval.presentation;
  const actionTitle = presentation?.title ?? humanizeToolName(approval.toolName);
  /** A query's consequence is the code, and `Open the query` is how you read it. See the header. */
  const sentence =
    approval.kind === 'query' ? null : (presentation?.consequence ?? approval.summary);

  /**
   * `demo › shop`, or `demo › shop · public` for a SQL draft with a schema. Each
   * part is omitted when it is absent; a meta tool has none.
   */
  const place = [approval.connectionName, approval.dbLabel ?? approval.dbName]
    .filter(Boolean)
    .join(' › ');
  const target = approval.schema && place !== '' ? `${place} · ${approval.schema}` : place;

  return (
    // `<article>` rather than a `role="group"` div: it IS a self-contained request, the element
    // carries the role without spelling it (which `useSemanticElements` would answer with
    // `<fieldset>`), and `tabIndex={-1}` gives a programmatic focus somewhere to land — the
    // `mcp.focusApprovals` chord and the drawer's own scroll-into-view both aim here.
    <article
      data-testid="mcp-approval-card"
      data-approval-card={approval.id}
      tabIndex={-1}
      aria-label={`${actionTitle}${target ? `, on ${target}` : ''}.${sentence ? ` ${sentence}` : ''}`}
      className="rounded-md border p-2.5 flex flex-col gap-2 focus:outline-none"
      style={{
        backgroundColor: 'var(--color-background-secondary)',
        borderColor: dangerous
          ? 'color-mix(in srgb, var(--color-error) 40%, var(--color-border))'
          : 'var(--color-border)'
      }}
    >
      <div className="flex flex-col gap-0.5">
        {/* The raw tool name stays in `title`: it is the identifier a bug report needs, and the
            activity trail below renders it in full. */}
        <span
          className="text-11 font-medium"
          style={{ color: 'var(--color-foreground)' }}
          title={approval.toolName}
          data-testid="mcp-approval-title"
        >
          {actionTitle}
        </span>

        {/* Where it lands, and the evidence — one line rather than a row of chips under the
            sentence. The method names are identifiers lifted out of the submitted code, so they
            are mono and untransformed; they read exactly as they do in the query. */}
        {(target !== '' || hints.length > 0) && (
          <span className="text-10 leading-snug" data-testid="mcp-approval-target">
            <span style={{ color: 'var(--color-foreground-tertiary)' }}>{target}</span>
            {target !== '' && hints.length > 0 && (
              <span style={{ color: 'var(--color-foreground-tertiary)' }}> · </span>
            )}
            {/*
              Each name jumps to itself in the query. One line of inline buttons, not chips, because
              a 280px column cannot hold a wrapping row. A Redis card's hints are the review's
              sentences, so they are plain text and jump nowhere.
            */}
            {hints.length > 0 && (
              <span
                className={card.hintsInCode ? 'font-mono' : undefined}
                style={{ color: 'var(--color-error)' }}
              >
                {hints.map((hint, index) => (
                  <span key={hint}>
                    {index > 0 && ', '}
                    {onRevealHint && card.hintsInCode ? (
                      <button
                        type="button"
                        onClick={() => onRevealHint(hint)}
                        aria-label={`Show ${hint} in the query`}
                        title={`Show ${hint} in the query`}
                        className="font-mono underline decoration-dotted underline-offset-2 hover:decoration-solid focus:outline-none focus:ring-1 rounded"
                        style={{ color: 'var(--color-error)' }}
                        data-testid={`mcp-approval-hint-${hint}`}
                      >
                        {hint}
                      </button>
                    ) : (
                      hint
                    )}
                  </span>
                ))}
              </span>
            )}
          </span>
        )}
      </div>

      {sentence && (
        <p
          className="text-xs leading-snug"
          style={{ color: 'var(--color-foreground-secondary)' }}
          data-testid="mcp-approval-consequence"
        >
          {sentence}
        </p>
      )}

      {/* Inline, not a bordered box: a frame inside a frame, in a 280px column, is two containers
          for one warning. The colour and the icon carry it. */}
      {protection && (
        <div className="flex flex-col gap-1" data-testid="mcp-approval-write-protection">
          <p className="text-11 leading-snug" style={{ color: 'var(--color-warning)' }}>
            <MdWarningAmber size={12} className="inline mb-px mr-1" aria-hidden="true" />
            {protection.connectionName} is write-protected, and that protection covers{' '}
            {protection.scope === 'database' ? 'database' : 'collection'} {protection.target}.
            Running this overrides it once.
          </p>
          {/* The gesture that unlocks the confirming button. Not a nicety: it is the ONLY way an
              MCP call crosses a setting the user made deliberately somewhere else, so it must not
              be reachable by the muscle memory that answers ordinary approvals. */}
          <Checkbox
            size="sm"
            checked={overrideProtection}
            onChange={setOverrideProtection}
            disabled={resolving}
            label="Override write protection"
            data-testid="mcp-approval-override-protection"
          />
        </div>
      )}

      {/* The reason the confirming button is inert, when it is not the protection tick. */}
      {approveBlockedReason !== null && (
        <p
          className="text-10 leading-snug"
          data-testid="mcp-approval-blocked"
          style={{ color: 'var(--color-warning)' }}
        >
          {approveBlockedReason}
        </p>
      )}

      {/* Full width and stacked. Two buttons side by side at this width truncate their own
          labels, and "Override and run" beside "Don't allow" would be unreadable. */}
      <div className="flex flex-col gap-1">
        {/* The whole reason a query approval is tab-shaped: the decision is about code, and the
            code is on the tab. Bringing the tab forward stops the request sitting behind
            whatever was already open while a card asks about it. */}
        {onOpenTab && (
          <Button
            size="sm"
            variant="secondary"
            className="w-full"
            onClick={onOpenTab}
            data-testid="mcp-approval-open-tab"
          >
            Open the tab
          </Button>
        )}
        {/* `danger` follows the TREATMENT: approving one IS the destructive act, so the button a
            hurried user reaches for should look like what it does. */}
        <Button
          size="sm"
          variant={dangerous ? 'danger' : 'primary'}
          className="w-full"
          // Inert while a decision is on the wire, while this window cannot see the tab's live
          // editor buffer (`approveBlockedReason`), and until a protected write is acknowledged.
          // Declining stays live in all three: it needs nothing from any of them.
          disabled={resolving || approveBlockedReason !== null || lockedByProtection}
          title={lockedByProtection ? 'Tick the override above to allow this write.' : undefined}
          onClick={() => onApprove(overrideProtection)}
          data-testid="mcp-approval-approve"
        >
          {protection ? 'Override and run' : (presentation?.verb ?? 'Approve')}
        </Button>
        {/* "Don't allow", not "Reject": rejecting sounds like a judgement on the assistant, and
            what the button does is withhold permission. */}
        <Button
          size="sm"
          variant="secondary"
          className="w-full"
          disabled={resolving}
          onClick={onReject}
          data-testid="mcp-approval-reject"
        >
          Don&apos;t allow
        </Button>
        {/* Reads the CLASS, not the softened treatment above: a query whose code names nothing
            destructive still gets no standing grant, because the next one on the same session
            might. Never offered for a permanent tool or a protected target — the fatigue worth
            curing is a run of reversible calls, and "stop asking me before you drop things" is a
            standing grant no card should hand out under a countdown. */}
        {onApproveAndTrust &&
          approval.risk !== 'destructive' &&
          protection === undefined &&
          approveBlockedReason === null && (
            <Button
              size="xs"
              variant="ghost"
              className="w-full"
              disabled={resolving}
              onClick={onApproveAndTrust}
              data-testid="mcp-approval-approve-trust"
              title={`Approve, and stop asking about ${approval.toolName} until this assistant disconnects. Not saved — it is forgotten when the session ends.`}
            >
              Allow for session
            </Button>
          )}
      </div>

      {/* The deadline and the safe default in one line. `aria-hidden` deliberately: the card's own
          label already says what is being asked, and a value that changes once a second would have
          a screen reader re-read it once a second. */}
      <span
        aria-hidden="true"
        title={EXPIRY_TITLE}
        data-testid="mcp-approval-countdown"
        className="text-10 font-mono tabular-nums"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Auto-declines in {formatCountdown(expirySecondsLeft)}
      </span>
    </article>
  );
});
