import type { CurrentOperationsController } from '@renderer/features/footer/components/currentOperations/currentOperations.view.types';
import type { FooterController } from '@renderer/features/footer/footer.view.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  currentOperations: null as CurrentOperationsController | null
}));

vi.mock('@renderer/features/footer/components/currentOperations/currentOperations.view', () => ({
  CurrentOperationsView: ({ controller }: { controller: CurrentOperationsController }) => {
    mocks.currentOperations = controller;
    return React.createElement('div', { 'data-testid': 'current-operations' });
  }
}));

vi.mock('@renderer/features/footer/components/themeSelector', () => ({
  ThemeSelector: () => React.createElement('div', { 'data-testid': 'theme-selector' })
}));

// Same reason as `ThemeSelector` above: it attaches to the root, which this view test has no tree
// for. What is asserted here is the debloater gate, not the control's own behaviour; that is
// `zoom.view.client.test.tsx` / `zoom.bridge.client.test.tsx`.
vi.mock('@renderer/features/footer/components/zoom', () => ({
  ZoomControl: () => React.createElement('div', { 'data-testid': 'zoom-control' })
}));

import { FooterView } from '@renderer/features/footer/footer.view';

function makeController(overrides: Partial<FooterController> = {}): FooterController {
  const currentOperations: CurrentOperationsController = {
    operations: [],
    runningCount: 0,
    overallProgress: null,
    isExpanded: false,
    onToggleExpanded: vi.fn(),
    onClose: vi.fn(),
    onCancel: vi.fn(),
    onOpenTab: vi.fn(),
    popoverRef: React.createRef<HTMLDivElement>(),
    buttonRef: React.createRef<HTMLButtonElement>()
  };

  return {
    currentOperations,
    appInfo: { version: '1.2.3', onToggle: vi.fn(), onVersionClick: vi.fn() },
    onOpenLogs: vi.fn(),
    onOpenHotkeys: vi.fn(),
    onOpenMCP: vi.fn(),
    mcpEnabled: true,
    mcpFailed: false,
    mcpHasUnread: true,
    mcpPendingCount: 0,
    mcpPendingDestructive: false,
    mcpSessionCount: 0,
    footerVisible: {
      currentOperations: true,
      hotkeys: true,
      themeSelector: true,
      zoom: true,
      logs: true,
      mcp: true
    },
    showProgressDivider: true,
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentOperations = null;
});

describe('FooterView', () => {
  /**
   * The status bar is a `<footer>`, not a `div`, so a screen reader has structure to jump around
   * by. Pinned because the element is invisible in every other assertion here: a revert to `div`
   * changes nothing anyone can see and everything a screen reader can.
   */
  it('is a footer landmark', () => {
    render(<FooterView controller={makeController()} />);
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  });

  it('wires the fully visible footer', () => {
    const controller = makeController();
    const { container } = render(<FooterView controller={controller} />);

    fireEvent.click(screen.getByTestId('footer-app-info-btn'));
    fireEvent.click(screen.getByTitle('View keyboard shortcuts'));
    fireEvent.click(screen.getByTestId('footer-logs-btn'));
    fireEvent.click(screen.getByTestId('footer-mcp-btn'));

    expect(controller.appInfo.onToggle).toHaveBeenCalledOnce();
    expect(controller.onOpenHotkeys).toHaveBeenCalledOnce();
    expect(controller.onOpenLogs).toHaveBeenCalledOnce();
    expect(controller.onOpenMCP).toHaveBeenCalledOnce();
    expect(screen.getByText('v1.2.3')).toBeInTheDocument();
    expect(screen.getByTestId('current-operations')).toBeInTheDocument();
    expect(mocks.currentOperations).toBe(controller.currentOperations);
    expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
    expect(screen.getByTestId('zoom-control')).toBeInTheDocument();
    expect(screen.getByTestId('footer-mcp-btn')).toHaveClass('footer-btn--active');
    expect(screen.getByRole('status', { name: 'New activity' })).toBeInTheDocument();
    expect(container.querySelectorAll('.w-px')).toHaveLength(1);
  });

  it('renders selective controls without active or unread MCP state', () => {
    const controller = makeController({
      mcpEnabled: false,
      mcpHasUnread: false,
      footerVisible: {
        currentOperations: false,
        hotkeys: false,
        themeSelector: true,
        zoom: false,
        logs: false,
        mcp: true
      },
      showProgressDivider: false
    });
    render(<FooterView controller={controller} />);

    expect(screen.queryByTestId('current-operations')).not.toBeInTheDocument();
    expect(screen.queryByText('Hotkeys')).not.toBeInTheDocument();
    expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
    // Hidden on its own, with the theme selector next to it still shown: the two share the
    // `hidden sm:flex` group, so a gate that keyed off the group would show both or neither.
    expect(screen.queryByTestId('zoom-control')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footer-logs-btn')).not.toBeInTheDocument();
    expect(screen.getByTestId('footer-mcp-btn')).not.toHaveClass('footer-btn--active');
    expect(screen.getByTestId('footer-mcp-btn')).toHaveAttribute(
      'title',
      'AI access is off — click to set it up'
    );
    expect(screen.queryByRole('status', { name: 'New activity' })).not.toBeInTheDocument();
  });

  it('keeps only app information when every optional item is hidden', () => {
    render(
      <FooterView
        controller={makeController({
          footerVisible: {
            currentOperations: false,
            hotkeys: false,
            themeSelector: false,
            zoom: false,
            logs: false,
            mcp: false
          },
          showProgressDivider: false
        })}
      />
    );

    expect(screen.getByTestId('footer-app-info-btn')).toBeInTheDocument();
    expect(screen.queryByText('Hotkeys')).not.toBeInTheDocument();
    expect(screen.queryByTestId('theme-selector')).not.toBeInTheDocument();
    expect(screen.queryByTestId('zoom-control')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footer-logs-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('footer-mcp-btn')).not.toBeInTheDocument();
  });
});

describe('FooterView — the MCP pill badge', () => {
  /**
   * The count is NOT a live region. The corner stack has a polite announcer of its own, fed by
   * the arrival event, and a second live region on the number reads the same event out again as
   * a bare digit. The label is what a screen reader gets when the button is reached, which is
   * what a badge on a control is for.
   */
  it('labels the count without announcing it, and pluralises', () => {
    render(<FooterView controller={makeController({ mcpEnabled: true, mcpPendingCount: 1 })} />);

    const badge = screen.getByTestId('footer-mcp-pending');
    expect(badge).toHaveAttribute('aria-label', '1 approval waiting');
    expect(badge).not.toHaveAttribute('role', 'status');
    expect(screen.queryByRole('status', { name: /approval/ })).not.toBeInTheDocument();
  });

  it('says approvals for anything but one', () => {
    render(<FooterView controller={makeController({ mcpEnabled: true, mcpPendingCount: 3 })} />);

    expect(screen.getByTestId('footer-mcp-pending')).toHaveAttribute(
      'aria-label',
      '3 approvals waiting'
    );
  });

  it('says AI access could not start, never that it is on, while its server is not running', () => {
    render(
      <FooterView
        controller={makeController({ mcpEnabled: true, mcpFailed: true, mcpHasUnread: true })}
      />
    );

    const pill = screen.getByTestId('footer-mcp-btn');
    expect(pill).toHaveAttribute(
      'title',
      'AI access could not start — click for the reason and Retry'
    );
    expect(pill).not.toHaveClass('footer-btn--active');
    expect(screen.getByTestId('footer-mcp-failed')).toHaveAttribute(
      'aria-label',
      'AI access could not start'
    );
    expect(screen.queryByRole('status', { name: 'New activity' })).not.toBeInTheDocument();
  });

  /** A count outranks a dot: the two never show together. */
  it('replaces the unread dot rather than sitting beside it', () => {
    render(
      <FooterView
        controller={makeController({ mcpEnabled: true, mcpHasUnread: true, mcpPendingCount: 2 })}
      />
    );

    expect(screen.getByTestId('footer-mcp-pending')).toHaveTextContent('2');
    expect(screen.queryByRole('status', { name: 'New activity' })).not.toBeInTheDocument();
  });
});
