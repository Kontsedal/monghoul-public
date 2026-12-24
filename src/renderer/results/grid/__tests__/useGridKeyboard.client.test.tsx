import { typesCharacter, useGridKeyboard } from '@renderer/results/grid/useGridKeyboard';
import type { FocusedCell } from '@renderer/results/views/tableView/tableView.types';
import { fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A typed character on a result grid: the grid hands it to the engine's `onTypeChar` with the
 * focused cell, and takes the key from the browser only when the engine took it. A key with Ctrl,
 * Cmd or Alt, a key of a composition and a key in a field are not a typed character.
 */

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));

function Harness({
  onTypeChar,
  focused
}: {
  onTypeChar: (cell: FocusedCell, e: React.KeyboardEvent) => boolean;
  focused: FocusedCell | null;
}) {
  const [focusedCell, setFocusedCell] = useState<FocusedCell | null>(focused);
  const { handleKeyDown } = useGridKeyboard({
    focusedCell,
    setFocusedCell,
    colCount: 3,
    startIndex: 0,
    maxDisplayIndex: 1,
    selection: { add: vi.fn(), clear: vi.fn() },
    displayToOriginalIndex: new Map(),
    displayToVirtualIndex: new Map(),
    virtualizer: { scrollToIndex: vi.fn() },
    runResultCommand: () => false,
    onActivate: vi.fn(),
    onTypeChar
  });
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a stand-in for ResultGridShell's keyboard host, which carries the same suppression with its reason
    <div data-testid="host" tabIndex={0} onKeyDown={handleKeyDown}>
      <input aria-label="a field in the grid" data-testid="field" />
    </div>
  );
}

function mount(answer = true, focused: FocusedCell | null = { row: 1, col: 2 }) {
  const onTypeChar = vi.fn(() => answer);
  render(<Harness onTypeChar={onTypeChar} focused={focused} />);
  return { onTypeChar, host: screen.getByTestId('host') };
}

describe('useGridKeyboard: a typed character', () => {
  it('goes to the engine with the focused cell; a taken key is not typed again', () => {
    const { onTypeChar, host } = mount(true);
    // fireEvent answers false when the handler took the key from the browser.
    expect(fireEvent.keyDown(host, { key: 'x' })).toBe(false);
    expect(onTypeChar).toHaveBeenCalledWith({ row: 1, col: 2 }, expect.anything());
    expect(fireEvent.keyDown(host, { key: 'X', shiftKey: true })).toBe(false);
    expect(onTypeChar).toHaveBeenCalledTimes(2);
  });

  it('a key the engine declines stays the browser one', () => {
    const { onTypeChar, host } = mount(false);
    expect(fireEvent.keyDown(host, { key: 'x' })).toBe(true);
    expect(onTypeChar).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+C, Cmd+V, Alt+X, a composition, a named key and a field are no typed character', () => {
    const { onTypeChar, host } = mount(true);
    fireEvent.keyDown(host, { key: 'c', ctrlKey: true });
    fireEvent.keyDown(host, { key: 'v', metaKey: true });
    fireEvent.keyDown(host, { key: 'x', altKey: true });
    fireEvent.keyDown(host, { key: 'x', isComposing: true });
    fireEvent.keyDown(host, { key: 'Process' });
    fireEvent.keyDown(host, { key: 'Delete' });
    fireEvent.keyDown(screen.getByTestId('field'), { key: 'x' });
    expect(onTypeChar).not.toHaveBeenCalled();
  });

  it('with no focused cell nothing is typed', () => {
    const { onTypeChar, host } = mount(true, null);
    fireEvent.keyDown(host, { key: 'x' });
    expect(onTypeChar).not.toHaveBeenCalled();
  });

  it('AltGr types a character on many layouts: it counts, though it reports Ctrl and Alt', () => {
    const event = (altGraph: boolean) =>
      ({
        key: 'ą',
        ctrlKey: true,
        altKey: true,
        metaKey: false,
        nativeEvent: { isComposing: false },
        getModifierState: (key: string) => altGraph && key === 'AltGraph'
      }) as unknown as React.KeyboardEvent;
    expect(typesCharacter(event(true))).toBe(true);
    expect(typesCharacter(event(false))).toBe(false);
  });
});
