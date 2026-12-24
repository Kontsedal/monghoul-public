/**
 * The approval presence: what remains of the approval corner now that the AI Activity drawer is
 * the decision surface. An arrival opens the drawer.
 *
 * Two things cannot live in a docked panel, and both are here:
 *
 * - the live region, which must EXIST before its content changes or nothing is announced;
 * - the chip, for the one case a drawer cannot answer: a modal's backdrop is above the workspace,
 *   so a docked panel is unreachable while one is open.
 *
 * `ApprovalPresenceBound` is the half under test: `McpApprovalPresence` only reaches into the olas
 * root for the controller, which is `mcpActivity.controller.client.test.ts`'s subject.
 */

import { signal } from '@kontsedal/olas-core';
import { ApprovalPresenceBound } from '@renderer/features/aiActivity/approvalPresence';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One emitter, shaped like the app-events bus the presence subscribes to. `act` because the bus
 * fires from outside React — a real arrival is a server-sent event, not a click.
 */
const listeners: Array<(payload: { risk: string; summary: string }) => void> = [];
const emit = (payload: { risk: string; summary: string }) => {
  act(() => {
    for (const fn of [...listeners]) fn(payload);
  });
};

vi.mock('@renderer/hooks/useAppEvents', () => ({
  useAppEvents: () => ({
    mcpApprovalRequested: {
      on: (fn: (p: { risk: string; summary: string }) => void) => {
        listeners.push(fn);
        return () => {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        };
      }
    }
  })
}));

function renderPresence(
  over: { mcpOn?: boolean; pendingCount?: number; coveredByModal?: boolean } = {}
) {
  const openDrawer = vi.fn();
  const api = {
    mcpOn: signal(over.mcpOn ?? true),
    pendingCount: signal(over.pendingCount ?? 0),
    coveredByModal: signal(over.coveredByModal ?? false),
    openDrawer
  } as unknown as MCPActivityApi;

  render(<ApprovalPresenceBound api={api} />);
  return { api, openDrawer };
}

beforeEach(() => {
  listeners.length = 0;
});

describe('the announcer', () => {
  /**
   * Mounted whether or not anything is waiting. A live region added to the DOM at the same moment
   * as its content is not a CHANGE to a region, and assistive tech announces nothing at all — the
   * failure mode is silence, which is indistinguishable from working.
   */
  it('exists before there is anything to announce', () => {
    renderPresence({ pendingCount: 0 });

    const region = screen.getByTestId('mcp-approval-announcer');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
  });

  it('says the risk in words a person uses, and the request', () => {
    renderPresence();

    emit({ risk: 'destructive', summary: 'Drop collection orders' });

    expect(screen.getByTestId('mcp-approval-announcer')).toHaveTextContent(
      'Permanent request from an AI assistant: Drop collection orders'
    );
  });

  it('calls a reversible request reversible', () => {
    renderPresence();

    emit({ risk: 'write', summary: 'Clone database shop' });

    expect(screen.getByTestId('mcp-approval-announcer')).toHaveTextContent('Reversible request');
  });

  /**
   * Two identical requests are two requests. An unchanged text node is not a live-region change,
   * so the second would be silent — a counter on the `key` forces a fresh node.
   */
  it('re-announces an identical repeat', () => {
    renderPresence();

    emit({ risk: 'write', summary: 'Clone database shop' });
    const first = screen.getByTestId('mcp-approval-announcer').firstElementChild;

    emit({ risk: 'write', summary: 'Clone database shop' });
    const second = screen.getByTestId('mcp-approval-announcer').firstElementChild;

    expect(second).not.toBe(first);
  });

  /** Never the queue length, never the countdown: a per-second change is read out per second. */
  it('carries one sentence, not the state of the queue', () => {
    renderPresence({ pendingCount: 3 });

    emit({ risk: 'write', summary: 'Clone database shop' });

    expect(screen.getByTestId('mcp-approval-announcer')).not.toHaveTextContent('3');
  });
});

describe('the chip', () => {
  /**
   * The one case the drawer cannot cover. A modal backdrop is `z-50` over the whole workspace, so
   * a docked panel is behind it and unclickable — the chip sits above and opens the drawer, which
   * is all it does. Offering the DECISION here would put an approval over a focus-trapped dialog,
   * the exact confusion the z-order exists to prevent.
   */
  it('appears when a modal is covering the drawer and something is waiting', () => {
    const { openDrawer } = renderPresence({ coveredByModal: true, pendingCount: 2 });

    fireEvent.click(screen.getByTestId('mcp-approval-chip'));
    expect(openDrawer).toHaveBeenCalled();
  });

  it('counts what is waiting, in the singular and the plural', () => {
    renderPresence({ coveredByModal: true, pendingCount: 1 });
    expect(screen.getByTestId('mcp-approval-chip')).toHaveTextContent('1 AI request waiting');
  });

  it('pluralises past one', () => {
    renderPresence({ coveredByModal: true, pendingCount: 4 });
    expect(screen.getByTestId('mcp-approval-chip')).toHaveTextContent('4 AI requests waiting');
  });

  it('stays away while the drawer itself is reachable', () => {
    renderPresence({ coveredByModal: false, pendingCount: 2 });
    expect(screen.queryByTestId('mcp-approval-chip')).toBeNull();
  });

  it('stays away with nothing waiting', () => {
    renderPresence({ coveredByModal: true, pendingCount: 0 });
    expect(screen.queryByTestId('mcp-approval-chip')).toBeNull();
  });

  /** Nothing can be waiting on a server that is off, and a stale count must not claim otherwise. */
  it('stays away when AI access is switched off', () => {
    renderPresence({ mcpOn: false, coveredByModal: true, pendingCount: 2 });
    expect(screen.queryByTestId('mcp-approval-chip')).toBeNull();
  });
});
