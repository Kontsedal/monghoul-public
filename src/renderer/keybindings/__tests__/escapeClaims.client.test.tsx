/**
 * Who owns Escape: the innermost open surface (`keybindings/escapeClaims.ts`).
 *
 * The first two blocks pin the stack and the hook. The third drives the REAL chain: the
 * dispatcher's capture-phase `window` listener, the real `app.closeDialog` from
 * `useGlobalCommands`, the real `ModalProvider` and `Modal`, and the real popups. Each case there
 * is a defect that shipped: the global command closed every modal on the first Escape, before any
 * surface inside the modal saw the key.
 */
import { vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => null } },
    snippets: { getAll: { query: async () => [] } },
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    uiState: {
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      },
      updateKeybindingOverrides: { mutate: vi.fn(async () => ({})) }
    }
  }
}));

vi.mock('@renderer/utils/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

vi.mock('@renderer/utils/platform', () => ({ isMac: () => false, IS_MAC: false }));

import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import { Dropdown } from '@renderer/components/dropdown';
import { InfoTip } from '@renderer/components/infoTip';
import { Menu } from '@renderer/components/menu';
import { useGlobalCommands } from '@renderer/hooks/useGlobalCommands';
import {
  __resetEscapeClaimsForTest,
  claimEscape,
  runEscapeClaims
} from '@renderer/keybindings/escapeClaims';
import { KeybindingProvider } from '@renderer/keybindings/keybindingProvider';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Select } from '@renderer/primitives/form/select';
import { Modal, ModalProvider, useModals } from '@renderer/workspace/modals/modalSystem';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

const escapeKey = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });

afterEach(() => {
  __resetEscapeClaimsForTest();
});

describe('the Escape claim stack', () => {
  it('offers the key to the newest claim first', () => {
    const order: string[] = [];
    claimEscape(() => {
      order.push('modal');
      return true;
    });
    claimEscape(() => {
      order.push('popup');
      return true;
    });

    expect(runEscapeClaims(escapeKey())).toBe(true);
    expect(order).toEqual(['popup']);
  });

  it('passes a declined key to the claim below', () => {
    const order: string[] = [];
    claimEscape(() => {
      order.push('modal');
      return true;
    });
    claimEscape(() => {
      order.push('selection');
      return false;
    });

    expect(runEscapeClaims(escapeKey())).toBe(true);
    expect(order).toEqual(['selection', 'modal']);
  });

  it("stops at a claim that answers 'target', and reports that answer", () => {
    const below = vi.fn(() => true);
    claimEscape(below);
    claimEscape(() => 'target');

    expect(runEscapeClaims(escapeKey())).toBe('target');
    expect(below).not.toHaveBeenCalled();
  });

  it('reports false when no claim takes the key', () => {
    expect(runEscapeClaims(escapeKey())).toBe(false);
    claimEscape(() => false);
    expect(runEscapeClaims(escapeKey())).toBe(false);
  });

  it('forgets a released claim, and survives a claim that releases itself while it runs', () => {
    const below = vi.fn(() => true);
    claimEscape(below);
    const release = claimEscape(() => {
      release();
      return false;
    });

    expect(runEscapeClaims(escapeKey())).toBe(true);
    expect(below).toHaveBeenCalledOnce();
    // Released: the next key goes straight to the claim below.
    runEscapeClaims(escapeKey());
    expect(below).toHaveBeenCalledTimes(2);
  });
});

describe('useEscapeClaim', () => {
  it('claims while active, and releases when it turns inactive', () => {
    const claim = vi.fn(() => true);
    const { rerender } = renderHook(({ active }) => useEscapeClaim(active, claim), {
      initialProps: { active: false }
    });
    expect(runEscapeClaims(escapeKey())).toBe(false);

    rerender({ active: true });
    expect(runEscapeClaims(escapeKey())).toBe(true);

    rerender({ active: false });
    expect(runEscapeClaims(escapeKey())).toBe(false);
  });

  /*
   * A new handler must not re-register: that would move the claim to the top, above a popup
   * opened after it, and the outer surface would answer first.
   */
  it('keeps its place in the stack when the handler changes', () => {
    const order: string[] = [];
    const { rerender } = renderHook(
      ({ label }) =>
        useEscapeClaim(true, () => {
          order.push(label);
          return true;
        }),
      { initialProps: { label: 'outer v1' } }
    );
    claimEscape(() => {
      order.push('popup');
      return true;
    });

    rerender({ label: 'outer v2' });
    runEscapeClaims(escapeKey());
    expect(order).toEqual(['popup']);
  });

  it('calls the latest handler', () => {
    const order: string[] = [];
    const { rerender } = renderHook(
      ({ label }) =>
        useEscapeClaim(true, () => {
          order.push(label);
          return true;
        }),
      { initialProps: { label: 'v1' } }
    );
    rerender({ label: 'v2' });
    runEscapeClaims(escapeKey());
    expect(order).toEqual(['v2']);
  });
});

/** The real `app.closeDialog`, with the rest of the options stubbed. */
function GlobalCommands() {
  const { closeAllModals } = useModals();
  useGlobalCommands({
    shell: null,
    onCloseTab: vi.fn(),
    onCloneTab: vi.fn(),
    onRestoreTab: vi.fn(),
    onExecuteQuery: vi.fn(),
    onActivateTab: vi.fn(),
    closeAllModals,
    openAddConnectionModal: vi.fn()
  });
  return null;
}

const Opener = ({ onReady }: { onReady: (api: ReturnType<typeof useModals>) => void }) => {
  onReady(useModals());
  return null;
};

async function openInApp(content: ReactNode) {
  const { root, wrapper } = testHarness();
  let api!: ReturnType<typeof useModals>;
  render(
    <KeybindingProvider>
      <ModalProvider>
        <GlobalCommands />
        <Opener
          onReady={(a) => {
            api = a;
          }}
        />
      </ModalProvider>
    </KeybindingProvider>,
    { wrapper }
  );
  await act(async () => {
    await root.waitForIdle();
  });
  act(() => {
    api.openModal({ id: 'form', content });
  });
}

/** One Escape, delivered where the focus is, as the WebView delivers it. */
function pressEscape(): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true
  });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
  return event;
}

const OPTIONS = [{ value: 'users', label: 'users' }];

function FormWithSuggestions() {
  const [value, setValue] = useState('');
  return (
    <Modal title="Create index">
      <AutocompleteInput
        value={value}
        onChange={setValue}
        onSelect={setValue}
        options={OPTIONS}
        data-testid="field"
      />
    </Modal>
  );
}

describe('Escape in the app: the innermost open surface answers', () => {
  it('closes a plain modal on one Escape', async () => {
    await openInApp(<Modal title="Plain">body</Modal>);

    pressEscape();

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes an open suggestion list first, and the modal on the next Escape', async () => {
    await openInApp(<FormWithSuggestions />);
    fireEvent.change(screen.getByTestId('field'), { target: { value: 'us' } });
    expect(screen.getByTestId('autocomplete-dropdown')).toBeInTheDocument();

    pressEscape();
    expect(screen.queryByTestId('autocomplete-dropdown')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    pressEscape();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('claims Escape again for a suggestion list the arrow keys opened', async () => {
    await openInApp(<FormWithSuggestions />);
    const field = screen.getByTestId('field');
    fireEvent.change(field, { target: { value: 'us' } });
    pressEscape();
    expect(screen.queryByTestId('autocomplete-dropdown')).toBeNull();

    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(screen.getByTestId('autocomplete-dropdown')).toBeInTheDocument();

    pressEscape();
    expect(screen.queryByTestId('autocomplete-dropdown')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    pressEscape();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes an open tip first, wherever the focus is', async () => {
    await openInApp(
      <Modal title="Settings">
        <InfoTip text="What this does">Retention</InfoTip>
      </Modal>
    );
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Retention' }));
    expect(screen.getByText('What this does')).toBeInTheDocument();

    pressEscape();

    expect(screen.queryByText('What this does')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes an open select list first', async () => {
    await openInApp(
      <Modal title="Filters">
        <Select options={[{ value: 'a', label: 'Alpha' }]} value="a" onChange={() => {}} />
      </Modal>
    );
    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    pressEscape();

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes an open dropdown list first', async () => {
    await openInApp(
      <Modal title="Copy collection">
        <Dropdown
          options={[{ value: 'a', label: 'Alpha' }]}
          onChange={() => {}}
          placeholder="Pick"
        />
      </Modal>
    );
    fireEvent.click(screen.getByRole('button', { name: /Pick/ }));
    expect(screen.getByText('Alpha')).toBeInTheDocument();

    pressEscape();

    expect(screen.queryByText('Alpha')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closes an open menu first', async () => {
    function FormWithMenu() {
      const [anchor, setAnchor] = useState<HTMLElement | null>(null);
      return (
        <Modal title="Edit Role">
          <button type="button" onClick={(e) => setAnchor(e.currentTarget)}>
            More
          </button>
          <Menu
            open={anchor !== null}
            anchorEl={anchor}
            onClose={() => setAnchor(null)}
            items={[{ id: 'copy', label: 'Copy', onClick: () => {} }]}
          />
        </Modal>
      );
    }
    await openInApp(<FormWithMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    pressEscape();

    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps a locked modal open, and does not fall back to closing every modal', async () => {
    await openInApp(
      <Modal title="Import Collection" dismissable={false}>
        running
      </Modal>
    );

    const event = pressEscape();

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(event.defaultPrevented).toBe(true);
  });

  /*
   * The confirm and the password prompt are `Modal`s on the top layer, opened over a stack modal.
   * The global command must not also close the stack modal under them on the same key press.
   */
  it('closes a confirm opened over a modal, and leaves the modal', async () => {
    function FormWithConfirm() {
      const [confirming, setConfirming] = useState(false);
      return (
        <>
          <Modal title="Logs">
            <button type="button" onClick={() => setConfirming(true)}>
              Delete
            </button>
          </Modal>
          {confirming && (
            <Modal title="Delete entry?" layer="top" onClose={() => setConfirming(false)}>
              sure?
            </Modal>
          )}
        </>
      );
    }
    await openInApp(<FormWithConfirm />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(2);

    pressEscape();

    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Logs' })).toBeInTheDocument();
  });

  it('stops the key it gave to a claim, so no handler further in acts on it', async () => {
    await openInApp(<Modal title="Plain">body</Modal>);
    const further = vi.fn();
    const dialog = screen.getByRole('dialog');
    dialog.addEventListener('keydown', further);

    pressEscape();

    expect(further).not.toHaveBeenCalled();
  });
});
