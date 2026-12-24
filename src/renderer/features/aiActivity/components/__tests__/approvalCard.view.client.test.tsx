/**
 * The one approval card, in the one place it renders: the AI Activity drawer's queue. What is
 * pinned is the words, the decision, the clock, and a way onto the tab.
 *
 * The countdown is NOT computed here: `secondsLeft` and `queued` arrive from the controller, so a
 * case states them rather than mocking a clock.
 */

import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import { ApprovalCard } from '@renderer/features/aiActivity/components/approvalCard';
import type { ApprovalCardData } from '@renderer/features/aiActivity/mcpActivity.types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const approval = (over: Partial<MCPPendingApproval> = {}): MCPPendingApproval =>
  ({
    id: 'ap-1',
    kind: 'tool',
    toolName: 'mongodb_database_copy',
    risk: 'write',
    sessionId: 's-1',
    summary: 'Clone database shop into shop_copy',
    argsPreview: { sourceDb: 'shop', targetDb: 'shop_copy' },
    connectionName: 'Prod-EU',
    dbName: 'shop',
    requestedAt: 1000,
    holdUntil: 56_000,
    expiresAt: 601_000,
    status: 'pending',
    ...over
  }) as MCPPendingApproval;

const card = (over: Partial<ApprovalCardData> = {}): ApprovalCardData => ({
  approval: approval(),
  expirySecondsLeft: 545,
  approveBlockedReason: null,
  hintsInCode: true,
  ...over
});

function renderCard(props: Partial<React.ComponentProps<typeof ApprovalCard>> = {}) {
  const handlers = { onApprove: vi.fn(), onReject: vi.fn() };
  render(<ApprovalCard card={card()} resolving={false} {...handlers} {...(props as object)} />);
  return handlers;
}

describe('ApprovalCard — the risk it is asking about', () => {
  /**
   * The risk WORDS are "Reversible" and "Permanent", not "Write" and "Destructive" — the server's
   * words are accurate and unreadable. They are read to a screen reader and shown to everyone else
   * as the button variant and the border: a card whose title says *Delete saved connection
   * 'Prod-EU'*, whose button says *Delete connection* and whose border is red does not also need a
   * chip saying "Permanent". Three signals for one fact is what made the card cluttered.
   */
  it('offers the ordinary primary Approve for a reversible request', () => {
    renderCard();

    expect(screen.getByText('Clone database shop into shop_copy')).toBeInTheDocument();
    // `bg-action` is the primary variant; the danger one is a bordered error button.
    expect(screen.getByTestId('mcp-approval-approve').className).toContain('bg-action');
    expect(screen.getByTestId('mcp-approval-card')).toHaveAttribute(
      'aria-label',
      'Mongodb database copy, on Prod-EU › shop. Clone database shop into shop_copy'
    );
  });

  it('makes Approve itself the dangerous-looking button for a permanent request', () => {
    // Approving something that cannot be undone IS the destructive act — the variant is the point
    // of this case, not decoration.
    renderCard({ card: card({ approval: approval({ risk: 'destructive' }) }) });

    expect(screen.getByTestId('mcp-approval-approve').className).toContain('text-error');
  });

  it('names the tool in a sentence and keeps the identifier in the title', () => {
    renderCard({ card: card({ approval: approval({ toolName: 'drop_collection' }) }) });

    const name = screen.getByTestId('mcp-approval-title');
    expect(name).toHaveTextContent('Drop collection');
    // The raw name never disappears: it is what a user greps the audit trail for.
    expect(name).toHaveAttribute('title', 'drop_collection');
  });

  /**
   * `query_execute` is classed `destructive` on its worst case — a `dropDatabase()` no argument
   * inspection can rule out — so a card that took the class at face value would put the strongest
   * word and the red border on every query an assistant writes, which is how the word stops being
   * read. The review banner on the tab already waits for a real hint; these pin the card to the
   * same rule, so the two surfaces cannot describe one query differently.
   */
  describe('a query, whose class is destructive because it is arbitrary code', () => {
    const query = (over: Partial<MCPPendingApproval> = {}) =>
      card({
        approval: approval({
          kind: 'query',
          toolName: 'query_execute',
          risk: 'destructive',
          tabId: 't1',
          ...over
        })
      });

    it('keeps the ordinary treatment when the code names nothing destructive', () => {
      renderCard({ card: query() });

      expect(screen.getByTestId('mcp-approval-approve').className).toContain('bg-action');
    });

    it('turns dangerous-looking once the code names a destructive method', () => {
      renderCard({ card: query({ destructiveHints: ['dropDatabase'] }) });

      expect(screen.getByTestId('mcp-approval-approve').className).toContain('text-error');
    });

    /**
     * The softened LABEL must not soften the grant. Session trust reads the class, because the
     * next query on the same session is not the one being read now.
     */
    it('still refuses to offer a standing session grant', () => {
      renderCard({ card: query(), onApproveAndTrust: vi.fn() });

      expect(screen.queryByTestId('mcp-approval-approve-trust')).not.toBeInTheDocument();
    });
  });

  it('renders the destructive hints as identifiers, verbatim', () => {
    renderCard({
      card: card({
        approval: approval({ kind: 'query', risk: 'destructive', destructiveHints: ['deleteMany'] })
      })
    });

    // Not "Deletemany", not "DELETEMANY" — it is a method name.
    expect(screen.getByText('deleteMany')).toBeInTheDocument();
  });
});

/**
 * The reason a query approval is tab-shaped in the first place: the decision is about CODE, and
 * the code is on a tab. The card must bring that tab forward, or the request could sit behind
 * whatever was already open.
 */
describe('ApprovalCard — getting to the code', () => {
  it('offers a way onto the tab when the approval has one', () => {
    const onOpenTab = vi.fn();
    renderCard({ card: card({ approval: approval({ kind: 'query', tabId: 't1' }) }), onOpenTab });

    fireEvent.click(screen.getByTestId('mcp-approval-open-tab'));
    expect(onOpenTab).toHaveBeenCalledOnce();
  });

  it('offers nothing when there is no tab to open', () => {
    renderCard();

    expect(screen.queryByTestId('mcp-approval-open-tab')).toBeNull();
  });
});

/**
 * ONE clock, and the words around it are the point.
 *
 * Two timers, the 55-second hold (during which answering returns the result on the assistant's
 * original call) and then the TTL, would both be true and only one is actionable: the hold is
 * transport behaviour and the decision is identical either side of it. A second-by-second timer
 * on a destructive request would manufacture urgency about nothing.
 */
describe('ApprovalCard — the countdown', () => {
  it('counts the deadline as what it does, not as a bare number', () => {
    // "9:05" alone reads as "hurry". Naming the auto-decline puts the clock on the side of doing
    // nothing, which is what it is actually for, and carries the reassurance a separate line would
    // otherwise give.
    renderCard({ card: card({ expirySecondsLeft: 545 }) });

    expect(screen.getByTestId('mcp-approval-countdown')).toHaveTextContent('Auto-declines in 9:05');
  });

  it('pads the seconds so the width does not jump', () => {
    renderCard({ card: card({ expirySecondsLeft: 65 }) });
    expect(screen.getByTestId('mcp-approval-countdown')).toHaveTextContent('1:05');
  });

  it('is hidden from assistive tech, which would re-read it once a second', () => {
    renderCard();
    expect(screen.getByTestId('mcp-approval-countdown')).toHaveAttribute('aria-hidden', 'true');
  });

  /** The queue heading says it once; five cards each saying it is how it stops being read. */
  it('carries no safe-default line of its own', () => {
    renderCard();
    expect(screen.queryByTestId('mcp-approval-safe-default')).toBeNull();
  });
});

/**
 * The per-tool copy `sidecar/mcp/toolInfo/toolPresenters.ts` builds. What is pinned is the SWAP: with a
 * presentation the card stops repeating itself, and without one it renders the humanised tool name
 * plus the gate's generic sentence.
 */
describe('ApprovalCard — the presenter copy', () => {
  const presented = () =>
    card({
      approval: approval({
        toolName: 'profile_delete',
        risk: 'destructive',
        summary: 'An AI assistant wants to delete connection on Prod-EU.',
        presentation: {
          title: "Delete saved connection 'Prod-EU'",
          consequence: 'Removes it from Monghoul. The database it points at is not touched.',
          verb: 'Delete connection'
        }
      })
    });

  it('shows the action in the title row and the consequence below it', () => {
    renderCard({ card: presented() });

    expect(screen.getByTestId('mcp-approval-title')).toHaveTextContent(
      "Delete saved connection 'Prod-EU'"
    );
    expect(screen.getByTestId('mcp-approval-consequence')).toHaveTextContent(
      'Removes it from Monghoul. The database it points at is not touched.'
    );
  });

  /** The defect this registry exists for: the same words, twice, six pixels apart. */
  it('never renders the tool name twice', () => {
    renderCard({ card: presented() });

    expect(screen.queryByText('Delete connection', { selector: 'span' })).not.toBeInTheDocument();
    expect(screen.queryByText(/An AI assistant wants to/)).not.toBeInTheDocument();
  });

  it('keeps the raw identifier in the title attribute', () => {
    renderCard({ card: presented() });

    expect(screen.getByTestId('mcp-approval-title')).toHaveAttribute('title', 'profile_delete');
  });

  it('labels the confirming button with the presenter verb', () => {
    renderCard({ card: presented() });

    expect(screen.getByTestId('mcp-approval-approve')).toHaveTextContent('Delete connection');
  });

  it('withholds permission rather than rejecting the assistant', () => {
    renderCard({ card: presented() });

    expect(screen.getByTestId('mcp-approval-reject')).toHaveTextContent("Don't allow");
  });

  it('reads the action, where it lands and the consequence to a screen reader', () => {
    renderCard({ card: presented() });

    expect(screen.getByTestId('mcp-approval-card')).toHaveAttribute(
      'aria-label',
      "Delete saved connection 'Prod-EU', on Prod-EU › shop. Removes it from Monghoul. The database it points at is not touched."
    );
  });

  it('falls back to the humanised name and the gate sentence with no presenter', () => {
    renderCard();

    expect(screen.getByTestId('mcp-approval-title')).toHaveTextContent('Mongodb database copy');
    expect(screen.getByTestId('mcp-approval-consequence')).toHaveTextContent(
      'Clone database shop into shop_copy'
    );
    expect(screen.getByTestId('mcp-approval-approve')).toHaveTextContent('Approve');
  });
});

/**
 * The panel below this queue renders every argument of every call in full, so a card repeating a
 * truncated preview of them would spend its most-read space on a worse copy.
 */
describe('ApprovalCard — what the trim removed', () => {
  it('no longer previews the arguments', () => {
    renderCard();

    expect(screen.queryByTestId('mcp-approval-args')).toBeNull();
    expect(screen.queryByText('sourceDb')).toBeNull();
  });

  /**
   * The target sits in one muted line under the title, sharing it with the destructive methods the
   * scanner found, so where it lands and what it will do read as one fact instead of two rows.
   */
  it('names where it lands, and the evidence, on one line', () => {
    renderCard({
      card: card({ approval: approval({ kind: 'query', destructiveHints: ['deleteMany'] }) })
    });

    const line = screen.getByTestId('mcp-approval-target');
    expect(line).toHaveTextContent('Prod-EU › shop');
    expect(line).toHaveTextContent('deleteMany');
  });

  /**
   * The names are where to look first, and the code is one click away on the tab, so the reader
   * should not have to search by eye a buffer that can be two hundred lines. Still one line rather
   * than a row of chips: a 280px column cannot hold a wrapping row of them, so the names are inline
   * buttons inside the comma-joined list.
   */
  it('jumps to a method when its name is pressed', () => {
    const onRevealHint = vi.fn();
    renderCard({
      card: card({
        approval: approval({ kind: 'query', destructiveHints: ['deleteMany', 'drop'] })
      }),
      onRevealHint
    });

    fireEvent.click(screen.getByTestId('mcp-approval-hint-drop'));

    expect(onRevealHint).toHaveBeenCalledWith('drop');
    // WCAG 2.5.3 — the accessible name contains the identifier a reader would say out loud.
    expect(screen.getByTestId('mcp-approval-hint-drop')).toHaveAccessibleName(
      'Show drop in the query'
    );
  });

  /**
   * A tool approval has no tab to point into, so the drawer passes no handler and the names stay
   * text. A button that cannot do anything is worse than a label.
   */
  it('leaves the names as text when there is no tab to jump into', () => {
    renderCard({
      card: card({ approval: approval({ kind: 'tool', destructiveHints: ['deleteMany'] }) })
    });

    expect(screen.getByTestId('mcp-approval-target')).toHaveTextContent('deleteMany');
    expect(screen.queryByTestId('mcp-approval-hint-deleteMany')).toBeNull();
  });

  /**
   * A Redis card's hints are the review's sentences, which are in no editor, so a button would
   * always toast that it could not jump. The drawer still passes the handler, because the card has
   * a tab.
   */
  it("leaves a Redis card's hints as plain text, even with a tab to jump into", () => {
    const onRevealHint = vi.fn();
    const hint = 'DEL or UNLINK of more than one key';
    renderCard({
      card: card({
        approval: approval({ kind: 'query', destructiveHints: [hint] }),
        hintsInCode: false
      }),
      onRevealHint
    });

    expect(screen.getByTestId('mcp-approval-target')).toHaveTextContent(hint);
    expect(screen.queryByTestId(`mcp-approval-hint-${hint}`)).toBeNull();
    expect(screen.queryByRole('button', { name: /DEL or UNLINK/ })).toBeNull();
  });

  it('omits the line entirely for a tool that names no target', () => {
    renderCard({
      card: card({ approval: approval({ connectionName: undefined, dbName: undefined }) })
    });

    expect(screen.queryByTestId('mcp-approval-target')).toBeNull();
  });

  it('no longer offers a Details button into the panel it is already inside', () => {
    renderCard();

    expect(screen.queryByTestId('mcp-approval-details')).toBeNull();
  });

  /** Focus still lands here: the `mcp.focusApprovals` chord opens the drawer ON a row. */
  it('stays a programmatic focus target', () => {
    renderCard();

    expect(screen.getByTestId('mcp-approval-card')).toHaveAttribute('tabindex', '-1');
  });
});

describe('ApprovalCard — a decision on the wire', () => {
  it('calls back once per click', () => {
    const { onApprove, onReject } = renderCard();

    fireEvent.click(screen.getByTestId('mcp-approval-approve'));
    fireEvent.click(screen.getByTestId('mcp-approval-reject'));

    expect(onApprove).toHaveBeenCalledOnce();
    expect(onReject).toHaveBeenCalledOnce();
  });

  it('disables every control while resolving', () => {
    // The overlay window: the click has gone to the sidecar and the row has not left the queue
    // yet. A second click would be a second decision for the same approval.
    const { onApprove } = renderCard({ resolving: true });

    expect(screen.getByTestId('mcp-approval-approve')).toBeDisabled();
    expect(screen.getByTestId('mcp-approval-reject')).toBeDisabled();

    fireEvent.click(screen.getByTestId('mcp-approval-approve'));
    expect(onApprove).not.toHaveBeenCalled();
  });
});

describe('a query whose editor is in another window', () => {
  const BLOCKED = 'This query is open in a detached window. Approve it there.';

  it('makes Approve inert and says why', () => {
    renderCard({ card: card({ approveBlockedReason: BLOCKED }) });

    expect(screen.getByTestId('mcp-approval-approve')).toBeDisabled();
    expect(screen.getByTestId('mcp-approval-blocked')).toHaveTextContent(BLOCKED);
  });

  it('leaves Reject live — declining needs no editor buffer', () => {
    renderCard({ card: card({ approveBlockedReason: BLOCKED }) });

    expect(screen.getByTestId('mcp-approval-reject')).not.toBeDisabled();
  });

  it('shows no block, and keeps Approve live, when this window owns the tab', () => {
    renderCard({ card: card({ approveBlockedReason: null }) });

    expect(screen.queryByTestId('mcp-approval-blocked')).toBeNull();
    expect(screen.getByTestId('mcp-approval-approve')).not.toBeDisabled();
  });
});

/**
 * "Allow for session" — the cure for a run of reversible calls, and deliberately not offered for
 * the calls where a standing grant would be regretted.
 */
describe('the session-trust control', () => {
  it('is offered when a handler is given', () => {
    const onApproveAndTrust = vi.fn();
    renderCard({ onApproveAndTrust });

    fireEvent.click(screen.getByTestId('mcp-approval-approve-trust'));
    expect(onApproveAndTrust).toHaveBeenCalled();
  });

  it('is absent when no handler is given', () => {
    renderCard();

    expect(screen.queryByTestId('mcp-approval-approve-trust')).toBeNull();
  });

  /**
   * The whole point. "Stop asking me before you drop things" is a standing grant no card should
   * hand out under a countdown — the per-tool policy in AI Access is where that belongs.
   */
  it('is never offered for a destructive tool', () => {
    renderCard({
      onApproveAndTrust: vi.fn(),
      card: card({ approval: approval({ risk: 'destructive' }) })
    });

    expect(screen.queryByTestId('mcp-approval-approve-trust')).toBeNull();
  });

  /** A card this window may not approve at all must not offer a stronger form of approving. */
  it('is absent while approval is blocked to another window', () => {
    renderCard({
      onApproveAndTrust: vi.fn(),
      card: card({ approveBlockedReason: 'Open in its window.' })
    });

    expect(screen.queryByTestId('mcp-approval-approve-trust')).toBeNull();
  });
});

/**
 * A write into write-protected scope. It is the ONE case where an assistant crosses a setting the
 * user made deliberately somewhere else, so the card asks for more than the gesture that answers
 * an ordinary approval: it states the protection, and holds the confirming button inert behind a
 * separate tick.
 */
describe('ApprovalCard — a write-protected target', () => {
  const protectedCard = (over: Partial<MCPPendingApproval> = {}) =>
    card({
      approval: approval({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' },
        ...over
      })
    });

  it('names the connection and the target separately', () => {
    // Two nouns, both labelled: a connection and a database very often share a name, and one
    // unlabelled noun beside another reads as a typo rather than a sentence.
    renderCard({ card: protectedCard() });

    const notice = screen.getByTestId('mcp-approval-write-protection');
    expect(notice).toHaveTextContent('Prod-EU is write-protected');
    expect(notice).toHaveTextContent('database shop');
  });

  it('says collection when the protection covers one', () => {
    renderCard({
      card: protectedCard({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop.orders', scope: 'collection' }
      })
    });

    expect(screen.getByTestId('mcp-approval-write-protection')).toHaveTextContent(
      'collection shop.orders'
    );
  });

  /** The usual gesture is not enough on its own. */
  it('holds the confirming button inert until the override is ticked', () => {
    const { onApprove } = renderCard({ card: protectedCard() });

    const approve = screen.getByTestId('mcp-approval-approve');
    expect(approve).toBeDisabled();
    fireEvent.click(approve);
    expect(onApprove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('mcp-approval-override-protection'));

    expect(approve).not.toBeDisabled();
    fireEvent.click(approve);
    expect(onApprove).toHaveBeenCalledOnce();
  });

  it('says what the button will do, and that it is an override', () => {
    renderCard({ card: protectedCard() });

    expect(screen.getByTestId('mcp-approval-approve')).toHaveTextContent('Override and run');
    // The tooltip answers "why can I not click this", which the disabled state alone does not.
    expect(screen.getByTestId('mcp-approval-approve')).toHaveAttribute(
      'title',
      'Tick the override above to allow this write.'
    );
  });

  /** Approving one IS the thing the protection existed to stop, so it looks like it. */
  it('takes the danger treatment even for a query naming nothing destructive', () => {
    renderCard({
      card: protectedCard({ kind: 'query', toolName: 'query_execute', tabId: 't1' })
    });

    expect(screen.getByTestId('mcp-approval-approve').className).toContain('text-error');
  });

  /**
   * "Stop asking me this session" is for a run of routine calls. A protected write is by
   * definition not routine, and a standing grant covering one would undo the setting for every
   * later call without the user seeing another card.
   */
  it('never offers a standing session grant', () => {
    renderCard({
      card: protectedCard({ risk: 'write' }),
      onApproveAndTrust: vi.fn()
    });

    expect(screen.queryByTestId('mcp-approval-approve-trust')).toBeNull();
  });

  it('leaves Don’t allow live, so declining needs no tick', () => {
    const { onReject } = renderCard({ card: protectedCard() });

    fireEvent.click(screen.getByTestId('mcp-approval-reject'));
    expect(onReject).toHaveBeenCalledOnce();
  });

  it('shows nothing of any of this on an unprotected call', () => {
    renderCard();

    expect(screen.queryByTestId('mcp-approval-write-protection')).toBeNull();
    expect(screen.queryByTestId('mcp-approval-override-protection')).toBeNull();
    expect(screen.getByTestId('mcp-approval-approve')).not.toBeDisabled();
  });
});

/** A SQL draft's review names `connection › database · schema` and its class. */
describe('ApprovalCard — a SQL review', () => {
  it('names the schema after the database, and the class in the title', () => {
    renderCard({
      card: card({
        approval: approval({
          kind: 'query',
          toolName: 'query_execute',
          schema: 'sales',
          destructiveHints: ['every row (no WHERE)'],
          presentation: {
            title: 'Run a write (UPDATE) on Prod-EU / shop',
            consequence: 'Runs code with database access.',
            verb: 'Approve & Run'
          }
        })
      })
    });

    expect(screen.getByTestId('mcp-approval-target')).toHaveTextContent(
      'Prod-EU › shop · sales · every row (no WHERE)'
    );
    expect(screen.getByTestId('mcp-approval-title')).toHaveTextContent(
      'Run a write (UPDATE) on Prod-EU / shop'
    );
  });

  it('names no schema for MongoDB, or a SQL draft on the search path', () => {
    renderCard({ card: card({ approval: approval({ kind: 'query' }) }) });
    expect(screen.getByTestId('mcp-approval-target')).toHaveTextContent(/^Prod-EU › shop$/);
  });
});
