import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The five `result.*` commands for the palette, through the real dispatcher. The provider set-up is
 * `keybindingProvider.client.test.tsx`'s.
 */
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
      getKeybindingOverrides: { query: vi.fn(async () => ({})) },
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

import {
  type KeybindingContextValue,
  KeybindingProvider
} from '@renderer/keybindings/keybindingProvider';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import {
  CurrentResultViewer,
  RESULT_COMMAND_IDS,
  type ResultCommandId,
  useResultCommands
} from '@renderer/results/views/resultCommands';
import { testHarness } from '@tests/helpers/client/testing';

let keybindings: KeybindingContextValue | null = null;

function View({ run }: { run: (id: ResultCommandId) => boolean }) {
  keybindings = useKeybindings();
  useResultCommands(run);
  return <div data-kb-context="table" tabIndex={-1} data-testid="table" />;
}

async function mount(current: boolean, run: (id: ResultCommandId) => boolean) {
  const { root, wrapper } = testHarness();
  const utils = render(
    <KeybindingProvider>
      <CurrentResultViewer.Provider value={current}>
        <View run={run} />
      </CurrentResultViewer.Provider>
    </KeybindingProvider>,
    { wrapper }
  );
  await act(async () => {
    await root.waitForIdle();
  });
  return { ...utils, root };
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  keybindings = null;
});

describe('useResultCommands', () => {
  it('registers the five only in the current tab’s result viewer', async () => {
    const off = await mount(
      false,
      vi.fn(() => true)
    );
    expect(keybindings?.availableCommands()).toEqual([]);
    off.unmount();
    off.root.dispose();

    const on = await mount(
      true,
      vi.fn(() => true)
    );
    expect([...(keybindings?.availableCommands() ?? [])].sort()).toEqual(
      [...RESULT_COMMAND_IDS].sort()
    );
    on.unmount();
    expect(keybindings?.availableCommands()).toEqual([]);
  });

  it('runs the command when the palette runs it, and reports what the view answered', async () => {
    const run = vi.fn((id: ResultCommandId) => id !== 'result.copy');
    await mount(true, run);

    expect(keybindings?.executeCommand('result.selectAll')).toBe(true);
    expect(keybindings?.executeCommand('result.copy')).toBe(false);
    expect(run.mock.calls).toEqual([['result.selectAll'], ['result.copy']]);
  });

  it('declines a key press, which the focused view handles itself, and still keeps the find bar shut', async () => {
    const run = vi.fn(() => true);
    const { getByTestId } = await mount(true, run);
    const table = getByTestId('table');

    const copy = press(table, { code: 'KeyC', key: 'c', ctrlKey: true });
    const find = press(table, { code: 'KeyF', key: 'f', ctrlKey: true });

    expect(run).not.toHaveBeenCalled();
    expect(copy.defaultPrevented).toBe(false);
    expect(find.defaultPrevented).toBe(true);
  });
});
