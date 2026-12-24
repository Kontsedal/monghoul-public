import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ isMac: false, executeCommand: vi.fn() }));

vi.mock('@renderer/utils/platform', () => ({ isMac: () => mocks.isMac }));
/**
 * The dispatcher is mocked rather than provided, matching `keyCaptureField.client.test.tsx`: the claim
 * under test is that the button reaches `executeCommand` with the palette's command id, and the
 * real provider would only add a keyboard listener to assert nothing about.
 */
vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ executeCommand: mocks.executeCommand })
}));

/**
 * The shortcut hint is computed once at module scope, so the platform has to be arranged
 * before the module is imported — a fresh import per case.
 */
const loadEmptyState = async () => {
  vi.resetModules();
  const mod = await import('@renderer/workspace/tabPanel/emptyTabState');
  return mod.EmptyTabState;
};

describe('EmptyTabState', () => {
  afterEach(() => {
    mocks.isMac = false;
    mocks.executeCommand.mockClear();
  });

  it('explains how to open a tab', async () => {
    const EmptyTabState = await loadEmptyState();
    render(<EmptyTabState />);

    expect(screen.getByRole('heading', { name: 'No editor tabs open' })).toBeInTheDocument();
    expect(screen.getByText('Double-click')).toBeInTheDocument();
    expect(screen.getByText(/a collection to open a new editor tab/)).toBeInTheDocument();
    expect(screen.getByText('Or right-click a collection for more options')).toBeInTheDocument();
  });

  /*
   * The `+` new-tab affordance lives in the tab strip, and the tab strip is absent here, so this
   * state needs its own way in: a button, not only a `⌘K` hint about a shortcut.
   */
  it('offers a way in, not only a shortcut to read', async () => {
    const EmptyTabState = await loadEmptyState();
    render(<EmptyTabState />);

    fireEvent.click(screen.getByTestId('empty-tab-search'));
    expect(mocks.executeCommand).toHaveBeenCalledWith('app.toggleCommandPalette');
  });

  /*
   * On one unbreakable line the button would run past a 280px window. Below a 320px panel the key
   * cap goes and the label may shorten, with the whole label and key as the title. The scene
   * `Workspace/No Tabs Open` at 280px is the proof; this holds the classes it stands on.
   */
  it('keeps its one action inside a narrow panel', async () => {
    const EmptyTabState = await loadEmptyState();
    render(<EmptyTabState />);

    const button = screen.getByTestId('empty-tab-search');
    // The title is on the cut span, so the button's name is read once.
    expect(button).not.toHaveAttribute('title');
    expect(button.className).toContain('max-w-full');
    const label = screen.getByText('Find a collection or query');
    expect(label.className).toContain('truncate');
    expect(label).toHaveAttribute('title', 'Find a collection or query (Ctrl+K)');
    expect(button.querySelector('kbd')?.className).toContain('@max-[320px]:hidden');
    expect(button.closest('[class~="@container"]')).not.toBeNull();
  });

  it('spells the shortcut for the platform, inside the button', async () => {
    const Windows = await loadEmptyState();
    const { unmount } = render(<Windows />);
    expect(screen.getByTestId('empty-tab-search')).toHaveTextContent('Ctrl+K');
    unmount();

    mocks.isMac = true;
    const Mac = await loadEmptyState();
    render(<Mac />);
    expect(screen.getByTestId('empty-tab-search')).toHaveTextContent('⌘K');
  });
});
