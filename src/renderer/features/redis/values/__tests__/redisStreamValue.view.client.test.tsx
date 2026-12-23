import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisStreamValue } from '@renderer/features/redis/values/redisStreamValue';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A stream's tabs: Entries, Groups and Info in the value toolbar, where they keep their own width.
 * Info is `XINFO STREAM` in the tree, in place of a fold under the grid, and it shows only when
 * the read has it.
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

const INFO = {
  kind: 'map',
  entries: [
    [
      { kind: 'simple', bytes: { base64: btoa('length') } },
      { kind: 'integer', text: '3' }
    ]
  ]
};

const state = (info: boolean) =>
  ({
    base64: btoa('events'),
    phase: 'done',
    goTo: false,
    answer: 'ok',
    fact: { key: btoa('events'), state: 'ok', type: 'stream' },
    value: { shape: 'table', table: {}, extra: info ? { info: INFO } : {} }
  }) as unknown as RedisInspectorState;

function bridge(tab: string) {
  const setInspectorTab = vi.fn();
  // No payload: the entries grid draws nothing, which keeps the test on the tabs.
  const table = { payload: signal(null), resultKey: signal(null), look: signal(null) };
  const c = {
    inspectorTab: tab,
    setInspectorTab,
    inspectorSmall: true,
    inspectorCanLoadMore: false,
    loadMoreInspector: vi.fn(),
    inspectorTable: table,
    inspectorGroups: table,
    inspectorConsumers: table
  } as unknown as RedisBrowserBridge;
  return { c, setInspectorTab };
}

describe('RedisStreamValue', () => {
  it('the Info tab shows the stream info in the tree, with no fold of its own', () => {
    const { c, setInspectorTab } = bridge('info');
    render(<RedisStreamValue c={c} state={state(true)} />);
    const panel = screen.getByTestId('redis-stream-info');
    expect(panel.tagName).not.toBe('DETAILS');
    expect(panel.textContent).toContain('length');
    expect(document.querySelector('details')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-value-tab-entries'));
    expect(setInspectorTab).toHaveBeenCalledWith('entries');
  });

  it('a read with no info has no Info tab, and a chosen Info shows the entries', () => {
    render(<RedisStreamValue c={bridge('info').c} state={state(false)} />);
    expect(screen.queryByTestId('redis-value-tab-info')).toBeNull();
    expect(screen.queryByTestId('redis-stream-info')).toBeNull();
    expect(screen.getByTestId('redis-value-tab-entries')).toBeTruthy();
  });

  it('the tabs sit in the toolbar row, so they keep their own width', () => {
    render(<RedisStreamValue c={bridge('entries').c} state={state(true)} />);
    const toolbar = screen.getByTestId('redis-value-toolbar');
    const tabs = screen.getByRole('radiogroup', { name: 'Stream view' });
    expect(toolbar.contains(tabs)).toBe(true);
    expect(toolbar.className).toMatch(/\bflex\b/);
    expect(tabs.className).not.toMatch(/\bw-full\b/);
    expect(screen.getByTestId('redis-value-tab-info')).toBeTruthy();
  });
});
