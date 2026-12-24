import { signal } from '@kontsedal/olas-core';
import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import { RedisBand } from '@renderer/features/redis/inspector/redisBand';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { CHECK_KEYS_TITLE } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The inspector's band: the note in its tone with its own button, the outcome row of a key action
 * or an Apply with Check key, the draft's rows under them, and no space with no row.
 */

afterEach(() => cleanup());

const KEY = btoa('session:42');
const FACT: RedisKeyFact = { key: KEY, state: 'ok', type: 'hash', pttl: '-1' };

type Line = { tone: string; text: string; seq: number; afterRead: number };

function bridge(
  inspector: Partial<RedisInspectorState>,
  {
    keyOutcome = null,
    draftOutcome = null,
    count = 0,
    readCount = 1
  }: {
    keyOutcome?: (Line & { key: string; check?: string[] }) | null;
    draftOutcome?: Line | null;
    count?: number;
    readCount?: number;
  } = {}
) {
  return {
    inspector: { base64: KEY, phase: 'done', goTo: false, ...inspector },
    database: 0,
    readCount,
    moreCount: 0,
    refreshInspector: vi.fn(),
    closeInspector: vi.fn(),
    loadMoreInspector: vi.fn(),
    inspectorCanLoadMore: true,
    inspectorTable: {
      grid: {
        rowSelection: { selected: signal(new Set<number>()) },
        ordered: signal(Array.from({ length: 111 }, (_, i) => i)),
        pageSize: signal(100),
        page: signal(1),
        setPage: vi.fn()
      }
    },
    keyWrites: { outcome: signal(keyOutcome), checkKeys: vi.fn(), clearOutcome: vi.fn() },
    edit: {
      count: signal(count),
      lines: signal(count ? [{ id: 'f:a', text: 'Set field a to "1"', kind: 'change' }] : []),
      stale: signal(null),
      busy: signal(false),
      outcome: signal(draftOutcome),
      dismissOutcome: vi.fn(),
      lastPart: signal(null),
      unchecked: signal(false),
      checking: signal(false),
      checkFailed: signal(null),
      canKeep: signal(false),
      discard: vi.fn(),
      apply: vi.fn(async () => {}),
      unstage: vi.fn()
    }
  } as unknown as RedisBrowserBridge;
}

const note = () => screen.getByTestId('redis-inspector-note');
/** The words of a row, without its buttons. */
const words = (testId: string) => screen.getByTestId(testId).firstElementChild?.textContent;

describe('the band', () => {
  it('a changed key says both types, in the warning tone, with Refresh', () => {
    const c = bridge({ answer: 'changed', was: 'hash', fact: { ...FACT, type: 'string' } });
    render(<RedisBand c={c} />);
    expect(note().textContent).toBe('This key is now a string. It was a hash.Refresh');
    expect(note().getAttribute('role')).toBe('status');
    expect(
      screen.getByText('This key is now a string. It was a hash.').parentElement?.style.color
    ).toBe('var(--color-warning)');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(c.refreshInspector).toHaveBeenCalledOnce();
  });

  it('an error answer is an alert with Refresh, and the server words in its title', () => {
    const c = bridge({ answer: 'error', words: 'ERR odd' });
    render(<RedisBand c={c} />);
    expect(note().getAttribute('role')).toBe('alert');
    const words = screen.getByText('The read failed. Redis said: ERR odd.');
    expect(words.getAttribute('title')).toBe('ERR odd');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(c.refreshInspector).toHaveBeenCalledOnce();
  });

  it('Close on a gone key empties the inspector and puts the focus on the key list', () => {
    const c = bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } });
    render(
      <div data-testid="redis-key-browser">
        <div role="tree" tabIndex={0} aria-label="Keys" data-testid="tree" />
        <RedisBand c={c} />
      </div>
    );
    expect(screen.getByText('This key no longer exists.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(c.closeInspector).toHaveBeenCalledOnce();
    expect(c.refreshInspector).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByTestId('tree'));
  });

  it('a key too large to read, a refused key and a read in flight have no button', () => {
    for (const state of [
      { answer: 'too-large', fact: FACT },
      { answer: 'denied', fact: FACT },
      { phase: 'reading' }
    ] as const) {
      const { unmount } = render(<RedisBand c={bridge(state)} />);
      expect(note()).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
    }
  });

  it('a key changed while paged says so with Refresh, in place of the line under the head', () => {
    const c = bridge({ answer: 'ok', fact: FACT, changedWhilePaging: true });
    render(<RedisBand c={c} />);
    expect(screen.getByText('The key changed while you paged.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('redis-band-refresh'));
    expect(c.refreshInspector).toHaveBeenCalledOnce();
  });

  it('a key on view with nothing to say leaves an empty band that takes no space', () => {
    render(<RedisBand c={bridge({ answer: 'ok', fact: FACT })} />);
    const band = screen.getByTestId('redis-inspector-band');
    expect(band.childElementCount).toBe(0);
    // happy-dom computes no layout, so the class that takes it out of the flow is what is checked.
    expect(band.className).toMatch(/\bempty:absolute\b/);
  });

  it('the newer outcome is the one row: a key action, then an Apply', () => {
    const keyOutcome = {
      tone: 'success',
      text: 'The TTL was set.',
      key: KEY,
      seq: 1,
      afterRead: 1
    };
    const draftOutcome = { tone: 'success', text: '1 change applied.', seq: 2, afterRead: 1 };
    const { unmount } = render(
      <RedisBand c={bridge({ answer: 'ok', fact: FACT }, { keyOutcome, draftOutcome })} />
    );
    expect(words('redis-draft-outcome')).toBe('1 change applied.');
    expect(screen.queryByTestId('redis-key-outcome')).toBeNull();
    unmount();
    render(
      <RedisBand
        c={bridge(
          { answer: 'ok', fact: FACT },
          { keyOutcome: { ...keyOutcome, seq: 3 }, draftOutcome }
        )}
      />
    );
    expect(words('redis-key-outcome')).toBe('The TTL was set.');
    expect(screen.queryByTestId('redis-draft-outcome')).toBeNull();
  });

  it('Dismiss of a newer outcome does not show the older one', () => {
    // A conflict's error, then a newer Set TTL: the row shows the TTL, over the draft's error.
    const draftOutcome = { tone: 'error', text: 'Nothing was written.', seq: 2, afterRead: 1 };
    const keyOutcome = {
      tone: 'success',
      text: 'The TTL was set.',
      key: KEY,
      seq: 3,
      afterRead: 1
    };
    const c = bridge({ answer: 'ok', fact: FACT }, { keyOutcome, draftOutcome });
    const keyLine = c.keyWrites.outcome as ReturnType<typeof signal<unknown>>;
    const draftLine = c.edit.outcome as ReturnType<typeof signal<unknown>>;
    vi.mocked(c.keyWrites.clearOutcome).mockImplementation(() => keyLine.set(null));
    vi.mocked(c.edit.dismissOutcome).mockImplementation(() => draftLine.set(null));
    render(<RedisBand c={c} />);
    expect(words('redis-key-outcome')).toBe('The TTL was set.');
    fireEvent.click(screen.getByTestId('redis-outcome-dismiss'));
    expect(screen.queryByTestId('redis-key-outcome')).toBeNull();
    expect(screen.queryByTestId('redis-draft-outcome')).toBeNull();
  });

  it('a success goes once a later read starts', () => {
    const keyOutcome = {
      tone: 'success',
      text: 'The TTL was set.',
      key: KEY,
      seq: 1,
      afterRead: 1
    };
    render(<RedisBand c={bridge({ answer: 'ok', fact: FACT }, { keyOutcome, readCount: 2 })} />);
    expect(screen.queryByTestId('redis-key-outcome')).toBeNull();
  });

  it('the line of a key action shows over the key it names only', () => {
    const keyOutcome = {
      tone: 'success',
      text: 'The TTL was set.',
      key: KEY,
      seq: 1,
      afterRead: 1
    };
    const { unmount } = render(
      <RedisBand c={bridge({ answer: 'ok', fact: FACT }, { keyOutcome })} />
    );
    expect(screen.getByTestId('redis-key-outcome').getAttribute('role')).toBe('status');
    unmount();
    render(
      <RedisBand c={bridge({ base64: btoa('other'), answer: 'ok', fact: FACT }, { keyOutcome })} />
    );
    expect(screen.queryByTestId('redis-key-outcome')).toBeNull();
  });

  it('an unknown outcome offers Check keys with the keys it names', () => {
    const keyOutcome = {
      tone: 'error',
      text: 'Outcome unknown.',
      key: KEY,
      check: [KEY, btoa('n')],
      seq: 1,
      afterRead: 1
    };
    const c = bridge({ answer: 'ok', fact: FACT }, { keyOutcome });
    render(<RedisBand c={c} />);
    expect(screen.getByTestId('redis-key-outcome').getAttribute('role')).toBe('alert');
    fireEvent.click(screen.getByTestId('redis-key-check'));
    expect(c.keyWrites.checkKeys).toHaveBeenCalledWith([KEY, btoa('n')]);
  });

  it('an unknown line stays over a key the action may have deleted, with Check key', () => {
    const keyOutcome = {
      tone: 'error',
      text: 'Outcome unknown.',
      key: KEY,
      check: [KEY],
      seq: 1,
      afterRead: 1
    };
    render(
      <RedisBand
        c={bridge({ answer: 'gone', fact: { key: KEY, state: 'gone' } }, { keyOutcome })}
      />
    );
    expect(screen.getByTestId('redis-key-outcome').textContent).toContain('Outcome unknown.');
    expect(screen.getByTestId('redis-key-check').textContent).toBe('Check key');
    expect(screen.getByTestId('redis-key-check').getAttribute('title')).toBe(CHECK_KEYS_TITLE);
    // The gone note keeps its Close beside the line.
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('the draft rows follow the note and the outcome, in the order of the band', () => {
    const draftOutcome = { tone: 'error', text: 'WRONGTYPE', seq: 1, afterRead: 1 };
    render(
      <RedisBand c={bridge({ answer: 'too-large', fact: FACT }, { draftOutcome, count: 1 })} />
    );
    const band = screen.getByTestId('redis-inspector-band');
    expect([...band.children].map((row) => row.getAttribute('data-testid'))).toEqual([
      'redis-inspector-note',
      'redis-draft-outcome',
      'redis-draft-strip'
    ]);
  });

  it('a new note is heard: the note row stays one status as its words change', () => {
    const state = signal<Partial<RedisInspectorState>>({ phase: 'reading' });
    function Live() {
      return <RedisBand c={bridge(state.value)} />;
    }
    const { rerender } = render(<Live />);
    const row = note();
    act(() => state.set({ answer: 'gone', fact: { key: KEY, state: 'gone' } }));
    rerender(<Live />);
    expect(note()).toBe(row);
    expect(row.getAttribute('role')).toBe('status');
    expect(row.textContent).toContain('This key no longer exists.');
  });

  it('an added part on another page offers Show it, and one past the rows Load more', () => {
    const tableOf = (count: number) =>
      ({
        shape: 'table',
        table: {
          kind: 'tabular',
          columns: ['field', 'value'].map((name, ordinal) => ({
            id: `c${ordinal}`,
            ordinal,
            name
          })),
          rows: Array.from({ length: count }, (_, i) => [`f${i}`, 'v'])
        }
      }) as unknown as RedisInspectorState['value'];
    const draftOutcome = {
      tone: 'success',
      text: '1 change applied.',
      seq: 1,
      afterRead: 1,
      moreAt: 0,
      added: { column: 'field', nouns: ['field', 'fields'], names: ['f110'] }
    } as Line;
    const page = { cursor: '0', unit: 'fields', kept: 111, cut: null } as const;
    const onPage = bridge(
      { answer: 'ok', fact: FACT, value: tableOf(111), page: { ...page, next: null } },
      { draftOutcome }
    );
    const { unmount } = render(<RedisBand c={onPage} />);
    expect(words('redis-draft-outcome')).toBe('1 change applied. The new field is on page 2.');
    fireEvent.click(screen.getByTestId('redis-outcome-show'));
    expect(onPage.inspectorTable.grid.setPage).toHaveBeenCalledWith(2);
    unmount();
    const past = bridge(
      { answer: 'ok', fact: FACT, value: tableOf(100), page: { ...page, next: '7' } },
      { draftOutcome }
    );
    render(<RedisBand c={past} />);
    expect(words('redis-draft-outcome')).toBe(
      '1 change applied. The new field is not in the loaded rows.'
    );
    fireEvent.click(screen.getByTestId('redis-outcome-show'));
    expect(past.loadMoreInspector).toHaveBeenCalledTimes(1);
  });

  it('one live mechanism, the rows own roles, and no live region around them', () => {
    const draftOutcome = { tone: 'error', text: 'WRONGTYPE', seq: 1, afterRead: 1 };
    render(
      <RedisBand c={bridge({ answer: 'too-large', fact: FACT }, { draftOutcome, count: 1 })} />
    );
    const band = screen.getByTestId('redis-inspector-band');
    expect(band.hasAttribute('aria-live')).toBe(false);
    expect(band.closest('[aria-live]')).toBeNull();
    expect(note().getAttribute('role')).toBe('status');
    expect(screen.getByTestId('redis-draft-outcome').getAttribute('role')).toBe('alert');
  });
});
