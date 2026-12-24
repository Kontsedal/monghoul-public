import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisKeyInspector } from '@renderer/features/redis/inspector/redisKeyInspector';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { redisPinId } from '@shared/providers/redis/redisNavigation';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The key inspector's states: a gone key offers Close in the band under the head, whose icons keep
 * Refresh, Copy Name and a pressed Pin when it is pinned; a changed key says both types over the
 * new type's facts, with Refresh in the band; the fact line is not read out as the TTL ticks.
 */

afterEach(() => cleanup());

const KEY = btoa('session:44');
const FACT: RedisKeyFact = {
  key: KEY,
  state: 'ok',
  type: 'string',
  pttl: '60000',
  encoding: 'embstr',
  size: { command: 'STRLEN', count: '24' }
};

function bridge(inspector: Partial<RedisInspectorState>, pinned = false) {
  const closeInspector = vi.fn();
  const c = {
    inspector: { base64: KEY, phase: 'done', goTo: false, ...inspector },
    database: 0,
    separator: ':',
    connectionId: 'rd1',
    write: 'unknown',
    pinIds: new Set(
      pinned
        ? [
            redisPinId('rd1', {
              version: 1,
              providerId: 'redis',
              kind: 'key',
              database: 0,
              key: { base64: KEY }
            })
          ]
        : []
    ),
    inspectorCanLoadMore: false,
    readCount: 1,
    closeInspector,
    refreshInspector: vi.fn(),
    stopInspector: vi.fn(),
    loadMoreInspector: vi.fn(),
    keyActions: { copyName: vi.fn(), copyBase64: vi.fn(), togglePin: vi.fn() },
    // No draft and no write: the strip and the edit bar draw nothing.
    edit: {
      count: signal(0),
      lines: signal([]),
      stale: signal(null),
      busy: signal(false),
      outcome: signal(null),
      lastPart: signal(null),
      unchecked: signal(false),
      checking: signal(false),
      checkFailed: signal(null),
      canKeep: signal(false)
    },
    editRefusal: "This connection's access mode is not known. Reopen the tab to read it again.",
    // The key actions: none run.
    keyWrites: { busy: signal(false), outcome: signal(null) },
    inspectorTable: {
      payload: signal(null),
      grid: {
        selection: signal(null),
        rowSelection: { selected: signal(new Set<number>()) },
        ordered: signal([]),
        pageSize: signal(100),
        page: signal(1)
      }
    },
    // No form is open.
    rowEdit: { opened: signal(null), refused: signal(null), locked: signal(null) }
  } as unknown as RedisBrowserBridge;
  return { c, closeInspector };
}

/** The buttons by their names: the head's icons have a name and no text. */
const buttons = () =>
  screen
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);

describe('RedisKeyInspector', () => {
  it("a gone key offers Close in the band under the head's Refresh, Copy Name, Pin and menu", () => {
    const { c, closeInspector } = bridge(
      { answer: 'gone', fact: { key: KEY, state: 'gone' } },
      true
    );
    render(<RedisKeyInspector c={c} />);
    expect(screen.getByText('This key no longer exists.')).toBeTruthy();
    expect(buttons()).toEqual(['Rename', 'Refresh', 'Copy Name', 'Pin', 'More actions', 'Close']);
    // A pinned key's Pin keeps its name and is pressed; its title says what a click does.
    const pin = screen.getByRole('button', { name: 'Pin' });
    expect(pin.getAttribute('aria-pressed')).toBe('true');
    expect(pin.title).toBe('Unpin');
    // The Close is the band's, in the note's row.
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close.closest('[data-testid="redis-inspector-note"]')).toBeTruthy();
    fireEvent.click(close);
    expect(closeInspector).toHaveBeenCalledOnce();
  });

  it('Close puts the focus on the key list, as its button goes', () => {
    const { c } = bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } });
    render(
      <div data-testid="redis-key-browser">
        <div role="tree" tabIndex={0} aria-label="Keys" data-testid="tree" />
        <RedisKeyInspector c={c} />
      </div>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(screen.getByTestId('tree'));
  });

  it('a gone key that is not pinned has Pin off with its reason; Go to key says its own words', () => {
    render(
      <RedisKeyInspector
        c={bridge({ answer: 'gone', goTo: true, fact: { key: KEY, state: 'gone' } }).c}
      />
    );
    expect(screen.getByText('No key with this name in db0.')).toBeTruthy();
    const pin = screen.getByRole('button', { name: 'Pin' }) as HTMLButtonElement;
    expect(pin.disabled).toBe(true);
    expect(pin.title).toBe('This key no longer exists.');
    expect(buttons()).toContain('Close');
  });

  it('no Close while a read runs, or on a key that is there or refused', () => {
    render(<RedisKeyInspector c={bridge({ answer: 'gone', phase: 'reading' }).c} />);
    expect(buttons()).not.toContain('Close');
    cleanup();
    render(<RedisKeyInspector c={bridge({ answer: 'ok', fact: FACT, readAt: 1 }).c} />);
    expect(buttons()).not.toContain('Close');
    cleanup();
    render(<RedisKeyInspector c={bridge({ answer: 'denied', fact: FACT, readAt: 1 }).c} />);
    expect(buttons()).not.toContain('Close');
  });

  it("a changed key says both types over the new type's facts, which are not a live region", () => {
    render(
      <RedisKeyInspector
        c={bridge({ answer: 'changed', was: 'hash', fact: FACT, readAt: Date.now() }).c}
      />
    );
    // The note's own button is the Refresh, so its words do not point at one.
    expect(screen.getByText('This key is now a string. It was a hash.')).toBeTruthy();
    expect(screen.getByTestId('redis-band-refresh').textContent).toBe('Refresh');
    const ttl = screen.getByTestId('redis-ttl');
    expect(ttl.textContent).toMatch(/^Expires in (1m 0s|59s)$/);
    // The fact line turns the live region off for itself.
    expect(ttl.closest('[aria-live]')?.getAttribute('aria-live')).toBe('off');
    expect(screen.getByText('embstr')).toBeTruthy();
  });

  it('the band sits under the head, which holds the key actions; the count is in the footer only', () => {
    const value = { shape: 'none', infoCommand: null };
    render(
      <RedisKeyInspector
        c={
          bridge({
            answer: 'ok',
            fact: FACT,
            readAt: 1,
            value: value as never,
            changedWhilePaging: true,
            page: { cursor: '0', next: null, unit: 'bytes', kept: 0, cut: null }
          }).c
        }
      />
    );
    const order = [...screen.getByTestId('redis-key-inspector').children].map((one) =>
      one.getAttribute('data-testid')
    );
    expect(order.slice(0, 2)).toEqual(['redis-inspector-head', 'redis-inspector-band']);
    expect(screen.queryByTestId('redis-inspector-loaded')).toBeNull();
    expect(screen.queryByText(/^Loaded /)).toBeNull();
    expect(screen.getByText('The key changed while you paged.')).toBeTruthy();
  });
});
