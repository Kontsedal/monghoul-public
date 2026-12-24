import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The palette's own keys through the real dispatcher. The provider set-up is
 * `keybindingProvider.client.test.tsx`'s; `overrides` is what the user's stored bindings are.
 */
const stored = vi.hoisted(() => ({ overrides: {} as Record<string, string[] | null> }));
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
      getKeybindingOverrides: { query: async () => stored.overrides },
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

import type { CommandPaletteController } from '@renderer/features/commandPalette/commandPalette.types';
import { usePaletteKeys } from '@renderer/features/commandPalette/usePaletteKeys';
import { KeybindingProvider } from '@renderer/keybindings/keybindingProvider';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { testHarness } from '@tests/helpers/client/testing';

function fakeController() {
  return {
    cycleCategory: vi.fn(),
    togglePreview: vi.fn(),
    runAction: vi.fn(),
    runNoteAction: vi.fn(() => true),
    cycleTypeFilter: vi.fn(() => true)
  };
}

function Palette({ controller, onRun }: { controller: object; onRun: () => void }) {
  usePaletteKeys(controller as CommandPaletteController);
  // The window's Run, also on Mod+Enter: the palette's key must win while the focus is in it.
  useCommand('query.execute', onRun);
  return (
    <div data-kb-context="palette">
      <input data-testid="input" defaultValue="users" />
      <div data-testid="list" tabIndex={-1} />
    </div>
  );
}

async function mount(overrides: Record<string, string[] | null> = {}) {
  stored.overrides = overrides;
  const controller = fakeController();
  const onRun = vi.fn();
  const { root, wrapper } = testHarness();
  const utils = render(
    <KeybindingProvider>
      <Palette controller={controller} onRun={onRun} />
    </KeybindingProvider>,
    { wrapper }
  );
  await act(async () => {
    await root.waitForIdle();
  });
  const input = utils.getByTestId('input') as HTMLInputElement;
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => {
      input.dispatchEvent(event);
    });
    return event;
  };
  const pressOn = (target: Element, init: KeyboardEventInit) => {
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      );
    });
  };
  return { controller, onRun, input, press, pressOn, root, utils };
}

describe('usePaletteKeys', () => {
  it('runs the palette’s keys while the focus is in it, before the window’s own commands', async () => {
    const { controller, onRun, press } = await mount();

    press({ key: 'Tab', code: 'Tab' });
    press({ key: 'Tab', code: 'Tab', shiftKey: true });
    press({ key: 'y', code: 'KeyY', ctrlKey: true });
    press({ key: 'Enter', code: 'Enter', ctrlKey: true });
    press({ key: 'c', code: 'KeyC', ctrlKey: true });

    expect(controller.cycleCategory.mock.calls).toEqual([[1], [-1]]);
    expect(controller.togglePreview).toHaveBeenCalledOnce();
    expect(controller.runAction.mock.calls).toEqual([['secondary'], ['copy']]);
    expect(onRun).not.toHaveBeenCalled();
  });

  it('runs the note’s action on Mod+O, which Tab never reaches', async () => {
    const { controller, press } = await mount();

    const taken = press({ key: 'o', code: 'KeyO', ctrlKey: true });

    expect(controller.runNoteAction).toHaveBeenCalledOnce();
    expect(taken.defaultPrevented).toBe(true);
    expect(controller.cycleCategory).not.toHaveBeenCalled();
  });

  it('moves to the next database type on Alt+T, which Tab never reaches', async () => {
    const { controller, press } = await mount();

    press({ key: 't', code: 'KeyT', altKey: true });

    expect(controller.cycleTypeFilter).toHaveBeenCalledOnce();
    expect(controller.cycleCategory).not.toHaveBeenCalled();
  });

  it('outranks the window’s Run outside the search box too, where Run may fire', async () => {
    const { controller, onRun, pressOn, utils } = await mount();

    pressOn(utils.getByTestId('list'), { key: 'Enter', code: 'Enter', ctrlKey: true });

    expect(controller.runAction).toHaveBeenCalledWith('secondary');
    expect(onRun).not.toHaveBeenCalled();
  });

  it('leaves Mod+C to the box when the user selected text in it', async () => {
    const { controller, input, press } = await mount();
    input.setSelectionRange(0, 3);

    const copy = press({ key: 'c', code: 'KeyC', ctrlKey: true });

    expect(controller.runAction).not.toHaveBeenCalled();
    expect(copy.defaultPrevented).toBe(false);
  });

  it('waits while an IME composition is open', async () => {
    const { controller, press } = await mount();

    press({ key: 'Tab', code: 'Tab', isComposing: true });

    expect(controller.cycleCategory).not.toHaveBeenCalled();
  });

  it('follows the user’s bindings', async () => {
    const { controller, press } = await mount({
      'palette.category.next': ['mod+BracketRight'],
      'palette.row.secondary': null
    });

    press({ key: 'Tab', code: 'Tab' });
    press({ key: ']', code: 'BracketRight', ctrlKey: true });
    press({ key: 'Enter', code: 'Enter', ctrlKey: true });

    expect(controller.cycleCategory.mock.calls).toEqual([[1]]);
    expect(controller.runAction).not.toHaveBeenCalled();
  });
});
