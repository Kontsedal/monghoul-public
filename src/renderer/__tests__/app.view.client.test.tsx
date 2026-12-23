/**
 * The app shell's landmark structure.
 *
 * Every child is stubbed: the point here is the shell's own markup. The sidebar's `<nav>` and the
 * status bar's `<footer>` are pinned in their own view tests, and this file pins the main region.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/features/sidebar', () => ({
  Sidebar: () => <nav aria-label="Connections and saved queries">sidebar</nav>
}));
vi.mock('@renderer/features/footer', () => ({ Footer: () => <footer>footer</footer> }));
vi.mock('@renderer/features/appMenuDrawer', () => ({ AppMenuDrawer: () => null }));
vi.mock('@renderer/features/themeEditor', () => ({ ThemeEditorPanel: () => null }));
// Both MCP surfaces attach to the olas root, which this landmark test has no tree for, the same
// call the other root-attached children above get. What they render is their own tests' subject.
vi.mock('@renderer/features/aiActivity', () => ({ McpActivityDrawer: () => null }));
vi.mock('@renderer/features/aiActivity/approvalPresence', () => ({
  McpApprovalPresence: () => null
}));
vi.mock('@renderer/workspace/layout', () => ({
  WorkspaceLayout: () => <div data-testid="workspace">workspace</div>
}));
vi.mock('@renderer/components/updateBanner', () => ({ UpdateBanner: () => null }));
vi.mock('@renderer/features/commandPalette', () => ({ CommandPalette: () => null }));

import { AppView } from '@renderer/app.view';
import type { AppController } from '@renderer/app.view.types';

function makeController(overrides: Partial<AppController> = {}): AppController {
  return {
    isLoading: false,
    uiStateLoaded: true,
    isSidebarVisible: true,
    sidebarWidth: 20,
    hasConnections: true,
    onSidebarLayoutChange: undefined,
    sidebarPanelRef: { current: null },
    layout: { type: 'panel', panelId: 'p1' },
    panels: { p1: { id: 'p1', tabIds: [], activeTabId: undefined } },
    tabMeta: {},
    onLayoutSizesChange: vi.fn(),
    activePanelId: 'p1',
    commandPaletteOpen: false,
    onCommandPaletteClose: vi.fn(),
    onCommandPaletteNavigate: vi.fn(),
    updateInfo: null,
    updateExpired: false,
    onInstallUpdate: vi.fn(),
    needsTrafficLightInset: false,
    ...overrides
  } as AppController;
}

describe('AppView — landmarks', () => {
  /**
   * The workspace region is the app's main landmark. It is `role="main"` on the `Panel` rather than
   * a `<main>` element, which the accessibility tree cannot tell apart. The case asserts through
   * the ROLE for that reason, so swapping in a real `<main>` later keeps it green.
   */
  it('marks the workspace region as the main landmark', () => {
    render(<AppView controller={makeController()} />);

    const main = screen.getByRole('main');
    expect(main).toBeInTheDocument();
    expect(main).toContainElement(screen.getByTestId('workspace'));
  });

  it('has exactly one main landmark, alongside the nav and the footer', () => {
    render(<AppView controller={makeController()} />);

    // A second `main` is the failure mode a later refactor introduces, and a
    // screen reader offering two "main content" targets is worse than one.
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  });

  it('still renders the main landmark with the sidebar hidden', () => {
    render(<AppView controller={makeController({ isSidebarVisible: false })} />);

    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  /**
   * **The landmark cases for the no-connections screen live in `sidebar.view.client.test.tsx`,
   * not here.** This file mocks `Sidebar` as a fixed `<nav>` (see the top), so an assertion about
   * which landmark that screen exposes would be an assertion about the mock.
   *
   * This file owns the other branch: the `role="main"` Panel, which `app.view.tsx` renders itself.
   */
  it('gives the populated shell exactly one main landmark, on the content panel', () => {
    render(<AppView controller={makeController({ hasConnections: true })} />);

    expect(screen.getAllByRole('main')).toHaveLength(1);
  });
});
