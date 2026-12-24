import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import { RedisStringValue } from '@renderer/features/redis/values/redisStringValue';
import { valueLines } from '@renderer/features/redis/values/redisValue.bytes';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A string value in the inspector: the Text tab's lines with the escapes colored, the Hex tab's
 * rows, the tab switch, and the copies of the exact bytes.
 */

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 18
      })),
    getTotalSize: () => options.count * 18
  })
}));

afterEach(() => cleanup());

const BYTES = Uint8Array.from([0xff, 0x00, ...new TextEncoder().encode('ok\nnext')]);

function bridge(
  tab: 'text' | 'hex',
  { textCut = false, size }: { textCut?: boolean; size?: string } = {}
) {
  const keyActions = {
    copyValue: vi.fn(),
    copyValueBase64: vi.fn(),
    copyValueEscaped: vi.fn()
  };
  const setInspectorTab = vi.fn();
  const c = {
    inspectorString: {
      bytes: BYTES,
      // The bytes Copy Value takes: here the whole value less its last byte.
      shown: BYTES.subarray(0, BYTES.length - 1),
      rows: valueLines(BYTES),
      textCut,
      binary: true
    },
    inspector: size === undefined ? null : { fact: { size: { command: 'STRLEN', count: size } } },
    inspectorTab: tab,
    setInspectorTab,
    keyActions
  } as unknown as RedisBrowserBridge;
  return { c, keyActions, setInspectorTab };
}

describe('RedisStringValue', () => {
  it('draws the Text tab: a row a line, each escape in the binary colour', () => {
    render(<RedisStringValue c={bridge('text').c} />);
    const lines = screen.getAllByTestId('redis-value-line');
    expect(lines.map((line) => line.textContent)).toEqual(['\\xff\\x00ok', 'next']);
    const escapes = [...(lines[0]?.querySelectorAll('[data-escape="true"]') ?? [])];
    expect(escapes.map((span) => span.textContent)).toEqual(['\\xff', '\\x00']);
    expect((escapes[0] as HTMLElement).style.color).toContain('mongo-type-binary');
  });

  it('draws the Hex tab, and the tab switch asks the controller', () => {
    const { c, setInspectorTab } = bridge('hex');
    render(<RedisStringValue c={c} />);
    const [row] = screen.getAllByTestId('hex-row');
    expect(row?.textContent).toContain('00000000');
    expect(row?.textContent).toContain('ff 00 6f 6b 0a 6e 65 78 74');
    expect(row?.textContent).toContain('..ok.next');
    fireEvent.click(screen.getByTestId('redis-value-tab-text'));
    expect(setInspectorTab).toHaveBeenCalledWith('text');
  });

  it('copies the bytes on view three ways from the Copy menu, with the size of the whole value', () => {
    const { c, keyActions } = bridge('text', { size: '4096' });
    render(<RedisStringValue c={c} />);
    const copy = screen.getByRole('button', { name: 'Copy' });
    expect(copy.getAttribute('aria-haspopup')).toBe('menu');
    expect(copy.getAttribute('aria-expanded')).toBe('false');
    // The menu is portaled: each item is in the document's body once the menu is open.
    for (const name of ['Copy Value', 'Copy Value as Base64', 'Copy Value Escaped']) {
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      fireEvent.click(screen.getByRole('menuitem', { name }));
    }
    const shown = BYTES.subarray(0, BYTES.length - 1);
    expect(keyActions.copyValue).toHaveBeenCalledWith(shown, 4096);
    expect(keyActions.copyValueBase64).toHaveBeenCalledWith(shown, 4096);
    expect(keyActions.copyValueEscaped).toHaveBeenCalledWith(shown, 4096);
  });

  it('says when the Text tab shows only the first 2 MiB', () => {
    render(<RedisStringValue c={bridge('text').c} />);
    expect(screen.queryByText(/first 2 MiB/)).toBeNull();
    cleanup();
    render(<RedisStringValue c={bridge('text', { textCut: true }).c} />);
    expect(screen.getByText(/The Text tab shows the first 2 MiB/)).toBeTruthy();
    cleanup();
    render(<RedisStringValue c={bridge('hex', { textCut: true }).c} />);
    expect(screen.queryByText(/first 2 MiB/)).toBeNull();
  });
});
