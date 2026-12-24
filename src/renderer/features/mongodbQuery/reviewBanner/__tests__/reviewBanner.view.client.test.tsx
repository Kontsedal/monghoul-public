/**
 * The strip on a query tab an AI client asked to run.
 *
 * It has TWO shapes and the window decides which. In the main window it points at the AI panel
 * and decides nothing: the panel docks beside the workspace, and a second decision surface there
 * would have to be kept in step with the panel's card. In a DETACHED window it carries the whole
 * decision, because that window mounts no panel and the main window refuses to answer a detached
 * tab's query at all.
 *
 * Plus the two states that are the same either way: timed out, and nothing at all, which is what
 * it renders on every ordinary tab in the app, so the null case must never regress.
 */

import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import { ReviewBannerView } from '@renderer/features/mongodbQuery/reviewBanner/reviewBanner.view';
import type { ReviewBannerController } from '@renderer/features/mongodbQuery/reviewBanner/reviewBanner.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const approval = (over: Partial<MCPPendingApproval> = {}): MCPPendingApproval =>
  ({
    id: 'ap-q',
    kind: 'query',
    toolName: 'query_execute',
    risk: 'destructive',
    sessionId: 's-1',
    summary: 'Run a query on shop',
    argsPreview: {},
    tabId: 't1',
    requestedAt: 1000,
    holdUntil: 56_000,
    expiresAt: 601_000,
    status: 'pending',
    ...over
  }) as MCPPendingApproval;

function makeController(over: Partial<ReviewBannerController> = {}): ReviewBannerController {
  return {
    approval: approval(),
    resolving: false,
    ended: null,
    edited: false,
    canCopy: true,
    noun: 'query',
    // The main window is the common case, so it is the default a case has to opt OUT of.
    isDetachedWindow: false,
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onReview: vi.fn(),
    onDismiss: vi.fn(),
    onCopyToNewQuery: vi.fn(),
    onRevealHint: vi.fn(),
    ...over
  };
}

function renderBanner(over: Partial<ReviewBannerController> = {}) {
  const controller = makeController(over);
  const utils = render(<ReviewBannerView controller={controller} />);
  return { controller, ...utils };
}

/** The deciding shape — a tab in its own window, with no panel to hand the user to. */
function renderDetached(over: Partial<ReviewBannerController> = {}) {
  return renderBanner({ isDetachedWindow: true, ...over });
}

describe('ReviewBannerView — nothing to say', () => {
  it('renders nothing on an ordinary tab', () => {
    // Every query tab mounts this. If it painted anything without an approval, it would paint
    // it on all of them.
    const { container } = renderBanner({ approval: null });
    expect(container).toBeEmptyDOMElement();
  });
});

/**
 * "You edited this", the CONFIRMATION half. The unconditional sentences answer the doubt in
 * advance ("approving runs what is on screen now"), which is true whether or not anything was
 * typed; what they cannot do is tell a user who has just rewritten a query that the rewrite is
 * what runs.
 *
 * Both shapes carry it. The pointing shape's decision is in the AI panel, but the flush reads THIS
 * window's buffer and the panel refuses a tab whose editor it cannot reach, so a tab showing this
 * banner in the main window is one the main window owns, and the promise holds.
 */
describe('ReviewBannerView — once the user has edited the proposal', () => {
  it('changes the pointing shape to the past tense and marks it', () => {
    renderBanner({ edited: true });

    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent(
      'You edited this query — your version is what an approval will run.'
    );
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'true');
    expect(screen.getByText('Edited')).toBeInTheDocument();
  });

  it('changes the deciding shape too, and says whose version runs', () => {
    renderDetached({ edited: true });

    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent(
      'You edited this query — approving runs your version, not the assistant’s.'
    );
    expect(screen.getByText('Edited')).toBeInTheDocument();
  });

  /** Absent until it means something — this is the default state of every banner. */
  it('says nothing about editing on an untouched proposal', () => {
    renderDetached();

    expect(screen.queryByText('Edited')).toBeNull();
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'false');
    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent(
      'An AI assistant proposed this query — approving runs what is on screen now.'
    );
  });

  /**
   * The edit mark is NEUTRAL and the risk treatment is untouched by it. An edit is a fact about
   * the buffer, not a risk, and a second tinted chip beside the destructive one would compete
   * with the only colour on this strip that means "be careful".
   */
  it('leaves the risk treatment alone', () => {
    renderDetached({ edited: true, approval: approval({ destructiveHints: ['dropDatabase'] }) });

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'destructive');
    expect(screen.getByTestId('review-banner-hint-dropDatabase')).toBeInTheDocument();
  });
});

/**
 * The main window's shape. What is pinned is mostly what it does NOT do: every control it offered
 * would have to be kept in step with the panel's card, and if that failed a protected query could
 * be approved from here with the ordinary button.
 */
describe('ReviewBannerView — in the main window, it points', () => {
  it('says what is waiting and hands the user to the panel', () => {
    const { controller } = renderBanner();

    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent(
      'An AI assistant proposed this query and is waiting for your answer.'
    );

    fireEvent.click(screen.getByTestId('review-banner-review'));
    expect(controller.onReview).toHaveBeenCalledOnce();
  });

  it('offers no decision at all', () => {
    renderBanner({ approval: approval({ destructiveHints: ['deleteMany'] }) });

    expect(screen.queryByTestId('review-banner-approve')).toBeNull();
    expect(screen.queryByTestId('review-banner-reject')).toBeNull();
  });

  /**
   * Not even for a write-protected request — especially not. The override tick belongs with the
   * decision, and a tick on a surface that cannot decide is the definition of theatre.
   */
  it('offers no override tick for a write-protected request either', () => {
    renderBanner({
      approval: approval({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' }
      })
    });

    expect(screen.queryByTestId('review-banner-override-protection')).toBeNull();
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'destructive');
  });

  /** One fixed row. Nothing it renders can grow, which would crush the strip. */
  it('stays a single row whatever the request carries', () => {
    renderBanner({
      approval: approval({
        destructiveHints: ['deleteMany', 'drop'],
        writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' }
      })
    });

    expect(screen.getByTestId('review-banner').className).toContain('h-8');
  });

  it('still says what kind of thing is waiting', () => {
    renderBanner();
    expect(screen.getByText('Runs code with database access')).toBeInTheDocument();
  });
});

describe('ReviewBannerView — in a detached window, it decides', () => {
  /** The reason it survives here: there is no panel in this window to point at. */
  it('offers no way out to a panel that does not exist', () => {
    renderDetached();
    expect(screen.queryByTestId('review-banner-review')).toBeNull();
  });

  it('says who asked, promises the edit runs, and offers Approve & Run', () => {
    const { controller } = renderDetached();

    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent(
      'An AI assistant proposed this query — approving runs what is on screen now.'
    );

    fireEvent.click(screen.getByTestId('review-banner-approve'));
    expect(controller.onApprove).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByTestId('review-banner-reject'));
    expect(controller.onReject).toHaveBeenCalledOnce();
  });

  /**
   * `query_execute` is `destructive` as a CLASS, and calling every query an assistant writes
   * "Permanent" is how the word stops being read. The badge says what is always true instead, and
   * the red is kept for code that actually names one.
   */
  it('does not shout Permanent at an ordinary query', () => {
    renderDetached();

    expect(screen.getByText('Runs code with database access')).toBeInTheDocument();
    expect(screen.queryByText('Permanent')).not.toBeInTheDocument();
    // `data-risk`, not the style attribute: the tint is a `color-mix`, which happy-dom drops.
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'write');
    expect(screen.getByTestId('review-banner-approve').className).toContain('bg-action');
  });

  it('turns red and makes Approve dangerous-looking once the code names a destructive method', () => {
    renderDetached({ approval: approval({ destructiveHints: ['deleteMany'] }) });

    expect(screen.getByText('Permanent')).toBeInTheDocument();
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'destructive');
    expect(screen.getByTestId('review-banner-approve').className).toContain('text-error');
  });

  it('names the destructive methods found in the code, verbatim', () => {
    renderDetached({ approval: approval({ destructiveHints: ['deleteMany', 'drop'] }) });

    expect(screen.getByText('deleteMany')).toBeInTheDocument();
    expect(screen.getByText('drop')).toBeInTheDocument();
  });

  /**
   * The hints are buttons, not chips: naming `dropDatabase` and leaving the reader to find it in a
   * query that can be two hundred lines is the one thing a surface built for reading code before
   * approving it must not do.
   */
  it('jumps the editor to a method when its name is pressed', () => {
    const { controller } = renderDetached({
      approval: approval({ destructiveHints: ['deleteMany', 'drop'] })
    });

    fireEvent.click(screen.getByTestId('review-banner-hint-drop'));

    expect(controller.onRevealHint).toHaveBeenCalledWith('drop');
  });

  /**
   * WCAG 2.5.3: the accessible name has to contain the visible text, because the identifier is
   * what a user reading the row would say out loud.
   */
  it('names the jump by the identifier it jumps to', () => {
    renderDetached({ approval: approval({ destructiveHints: ['deleteMany'] }) });

    expect(screen.getByTestId('review-banner-hint-deleteMany')).toHaveAccessibleName(
      'Show deleteMany in the query below'
    );
  });

  /**
   * A Redis console's hints are the review's sentences, which are in no editor, so a button that
   * jumped to one would always fail.
   */
  it("shows a Redis console's hints as plain badges, with nothing to press", () => {
    const { onRevealHint: _jump, ...controller } = makeController({
      isDetachedWindow: true,
      noun: 'command',
      canCopy: false,
      approval: approval({ destructiveHints: ['DEL or UNLINK of more than one key'] })
    });
    render(<ReviewBannerView controller={controller} />);

    expect(screen.getByTestId('review-banner-hint-label')).toHaveTextContent(
      'DEL or UNLINK of more than one key'
    );
    expect(screen.queryByRole('button', { name: /DEL or UNLINK/ })).toBeNull();
    expect(
      screen.queryByTestId('review-banner-hint-DEL or UNLINK of more than one key')
    ).toBeNull();
    expect(screen.getByText('Permanent')).toBeInTheDocument();
  });

  it('withholds permission rather than rejecting the assistant', () => {
    renderDetached();

    expect(screen.getByTestId('review-banner-reject')).toHaveTextContent("Don't allow");
  });

  it('disables both buttons while the decision is on the wire', () => {
    const { controller } = renderDetached({ resolving: true });

    expect(screen.getByTestId('review-banner-approve')).toBeDisabled();
    expect(screen.getByTestId('review-banner-reject')).toBeDisabled();

    fireEvent.click(screen.getByTestId('review-banner-approve'));
    expect(controller.onApprove).not.toHaveBeenCalled();
  });
});

describe('ReviewBannerView — the request ended with nothing run', () => {
  it('replaces the decision with a dismissible note', () => {
    // The tab looks exactly as it did a minute ago, so this line is the only thing that says
    // the AI stopped waiting — and that nothing ran.
    const { controller } = renderBanner({ approval: null, ended: 'expired' });

    expect(screen.getByTestId('review-banner-ended')).toHaveTextContent(
      'This request timed out — nothing was run.'
    );
    expect(screen.queryByTestId('review-banner-approve')).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(controller.onDismiss).toHaveBeenCalledOnce();
  });

  /** The rejected state on the tab, in both windows. */
  it.each([
    ['declined', 'You declined this request. Nothing was run.'],
    ['cancelled', 'This request was cancelled. Nothing was run.']
  ] as const)('says a %s request ran nothing', (ended, text) => {
    renderBanner({ approval: null, ended });
    expect(screen.getByTestId('review-banner-ended')).toHaveTextContent(text);
    expect(screen.getByTestId('review-banner-ended')).toHaveAttribute('data-ended', ended);
  });

  it.each(['expired', 'declined', 'cancelled'] as const)(
    'offers Copy to new query on a %s request',
    (ended) => {
      const { controller } = renderBanner({ approval: null, ended });
      fireEvent.click(screen.getByRole('button', { name: 'Copy to new query' }));
      expect(controller.onCopyToNewQuery).toHaveBeenCalledOnce();
      expect(controller.onDismiss).not.toHaveBeenCalled();
    }
  );

  it('offers no copy on a Redis console, whose copy is not a query', () => {
    renderBanner({ approval: null, ended: 'expired', canCopy: false });
    expect(screen.getByTestId('review-banner-ended')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy to new query' })).not.toBeInTheDocument();
  });

  it('keeps showing the decision when a new approval arrives on a tab with an old note', () => {
    // A live request outranks a stale note: the note is history, the approval is a question.
    renderBanner({ ended: 'expired' });
    expect(screen.getByTestId('review-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('review-banner-ended')).not.toBeInTheDocument();
  });
});

/**
 * The write-protection gate on this strip. The drawer card carries the write-protection tick, so
 * this surface must too: otherwise a protected query could be approved from the tab with the
 * ordinary button, and the tick on the other surface would be theatre.
 *
 * There are exactly two surfaces that can approve. Both are gated, and the controller refuses a
 * protected approval that arrives without the override, so a third one that forgets fails closed
 * rather than bypassing (`mcpActivity.controller.client.test.ts` owns that half).
 */
describe('ReviewBannerView — a write-protected target, in a detached window', () => {
  const protectedApproval = (over: Partial<MCPPendingApproval> = {}) =>
    approval({
      writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' },
      ...over
    });

  it('names the connection and the target separately', () => {
    renderDetached({ approval: protectedApproval() });

    const notice = screen.getByTestId('review-banner-write-protection');
    expect(notice).toHaveTextContent('Prod-EU is write-protected');
    expect(notice).toHaveTextContent('database shop');
  });

  it('says collection when the protection covers one', () => {
    renderDetached({
      approval: protectedApproval({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop.orders', scope: 'collection' }
      })
    });

    expect(screen.getByTestId('review-banner-write-protection')).toHaveTextContent(
      'collection shop.orders'
    );
  });

  /** The defect, stated as a test: the ordinary button must not answer a protected request. */
  it('holds Approve inert until the override is ticked', () => {
    const { controller } = renderDetached({ approval: protectedApproval() });

    const approve = screen.getByTestId('review-banner-approve');
    expect(approve).toBeDisabled();
    fireEvent.click(approve);
    expect(controller.onApprove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('review-banner-override-protection'));

    expect(approve).not.toBeDisabled();
    fireEvent.click(approve);
    // The tick travels WITH the decision — the controller refuses one that arrives without it.
    expect(controller.onApprove).toHaveBeenCalledWith(true);
  });

  it('says what the button will do', () => {
    renderDetached({ approval: protectedApproval() });

    expect(screen.getByTestId('review-banner-approve')).toHaveTextContent('Override & Run');
  });

  /** A protected target is a stronger statement than anything the code scanner found. */
  it('takes the red treatment even when the code names nothing destructive', () => {
    renderDetached({ approval: protectedApproval({ destructiveHints: [] }) });

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'destructive');
  });

  /**
   * A protected write that names nothing destructive is not permanent: the badge names the
   * protection and keeps the red. Hints still say Permanent.
   */
  it('says Write-protected, not Permanent, when the code names nothing destructive', () => {
    renderDetached({ approval: protectedApproval({ destructiveHints: [] }) });

    expect(screen.getByText('Write-protected')).toBeInTheDocument();
    expect(screen.queryByText('Permanent')).not.toBeInTheDocument();
    expect(screen.getByTestId('review-banner-approve').className).toContain('text-error');
  });

  it('says Write-protected in the main window too', () => {
    renderBanner({ approval: protectedApproval() });

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-risk', 'destructive');
    expect(screen.getByText('Write-protected')).toBeInTheDocument();
    expect(screen.queryByText('Permanent')).not.toBeInTheDocument();
  });

  it('keeps Permanent for a protected write whose code names a destructive method', () => {
    renderDetached({ approval: protectedApproval({ destructiveHints: ['deleteMany'] }) });

    expect(screen.getByText('Permanent')).toBeInTheDocument();
    expect(screen.queryByText('Write-protected')).not.toBeInTheDocument();
  });

  it('leaves declining alone, which needs no tick', () => {
    const { controller } = renderDetached({ approval: protectedApproval() });

    fireEvent.click(screen.getByTestId('review-banner-reject'));
    expect(controller.onReject).toHaveBeenCalledOnce();
  });

  it('shows none of it, and sends a bare false, on an unprotected request', () => {
    const { controller } = renderDetached();

    expect(screen.queryByTestId('review-banner-write-protection')).toBeNull();
    const approve = screen.getByTestId('review-banner-approve');
    expect(approve).not.toBeDisabled();
    expect(approve).toHaveTextContent('Approve & Run');

    fireEvent.click(approve);
    expect(controller.onApprove).toHaveBeenCalledWith(false);
  });
});

describe('ReviewBannerView — the edited state is heard as it changes', () => {
  for (const isDetachedWindow of [false, true]) {
    it(`${isDetachedWindow ? 'decision' : 'pointer'} shape: an edit and its undo are said once each`, () => {
      const controller = makeController({ isDetachedWindow });
      const { rerender } = render(<ReviewBannerView controller={controller} />);
      const status = () => screen.getByTestId('review-banner-status');
      // The banner opens with nothing said: its sentence is there to read.
      expect(status()).toHaveAttribute('role', 'status');
      expect(status()).toHaveAttribute('aria-live', 'polite');
      expect(status()).toHaveTextContent('');
      rerender(<ReviewBannerView controller={{ ...controller, edited: true }} />);
      expect(status()).toHaveTextContent('You edited this query. An approval runs your version.');
      // Another keystroke in the edited text changes nothing the region says.
      const node = status().firstChild;
      rerender(<ReviewBannerView controller={{ ...controller, edited: true, resolving: false }} />);
      expect(status().firstChild).toBe(node);
      rerender(<ReviewBannerView controller={{ ...controller, edited: false }} />);
      expect(status()).toHaveTextContent(
        'Your edit is undone. An approval runs the assistant’s query.'
      );
      // The review goes: the banner and its region go with it, and nothing is said.
      rerender(<ReviewBannerView controller={{ ...controller, approval: null }} />);
      expect(screen.queryByTestId('review-banner-status')).toBeNull();
    });
  }
});
