import { signal } from '@kontsedal/olas-core';
import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { RedisValueFooter, tableFooterOf } from '@renderer/features/redis/values/redisValueFooter';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderPagination } from '@renderer/features/sqlQuery/resultArea/providerResultParts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The value's footer: the count shows once, in the footer, with Load more. A string read in parts
 * takes the small footer; a table's pager counts against the key's size and ends with Load more.
 * Load more is off with "Loading…" while it reads, and at a cap a note says where the rest is.
 */

afterEach(() => cleanup());

const MIB = 1024 * 1024;

function stringState(over: Partial<RedisInspectorState> = {}, chunks = 1): RedisInspectorState {
  return {
    base64: btoa('str:big'),
    phase: 'done',
    goTo: false,
    answer: 'ok',
    fact: {
      key: btoa('str:big'),
      state: 'ok',
      type: 'string',
      size: { command: 'STRLEN', count: String(3 * MIB) }
    },
    value: {
      shape: 'string',
      chunks: Array.from({ length: chunks }, () => new Uint8Array(0)),
      length: chunks * MIB
    },
    page: { cursor: '0', next: String(chunks * MIB), unit: 'bytes', kept: 0, cut: null },
    ...over
  } as RedisInspectorState;
}

function hashState(rows: number, next: string | null, size = '6'): RedisInspectorState {
  return {
    base64: btoa('session:42'),
    phase: 'done',
    goTo: false,
    answer: 'ok',
    fact: {
      key: btoa('session:42'),
      state: 'ok',
      type: 'hash',
      size: { command: 'HLEN', count: size }
    },
    value: {
      shape: 'table',
      table: { rows: Array.from({ length: rows }, (_, i) => [`f${i}`, 'v']) }
    },
    page: { cursor: '0', next, unit: 'fields', kept: rows, cut: null }
  } as unknown as RedisInspectorState;
}

/** A grid of one page over `rows` loaded rows. */
const grid = (rows: number) =>
  ({
    page: signal(1),
    pageCount: signal(1),
    pageSize: signal(100),
    rows: signal(Array.from({ length: rows }, (_, i) => i)),
    setPage: vi.fn(),
    setPageSize: vi.fn()
  }) as unknown as ProviderGrid;

describe('the string footer', () => {
  it('says how much is loaded, as a status, and Load more reads the next part', () => {
    const onLoadMore = vi.fn();
    render(<RedisValueFooter state={stringState()} canLoadMore onLoadMore={onLoadMore} />);
    expect(screen.getByRole('status').textContent).toBe('Loaded 1.0 MiB of 3.0 MiB');
    fireEvent.click(screen.getByTestId('redis-value-more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('Load more is off with "Loading…" while it reads', () => {
    render(
      <RedisValueFooter
        state={stringState({ phase: 'more' })}
        canLoadMore={false}
        onLoadMore={vi.fn()}
      />
    );
    const more = screen.getByTestId('redis-value-more') as HTMLButtonElement;
    expect(more.textContent).toBe('Loading…');
    expect(more.disabled).toBe(true);
  });

  it('at the cap Load more goes and the note says where the rest is, in its title too', () => {
    const capped = stringState(
      {
        value: { shape: 'string', chunks: [new Uint8Array(0), new Uint8Array(0)], length: 16 * MIB }
      },
      2
    );
    render(<RedisValueFooter state={capped} canLoadMore={false} onLoadMore={vi.fn()} />);
    expect(screen.queryByTestId('redis-value-more')).toBeNull();
    const note = screen.getByText('The inspector stops here: read the rest with redis-cli.');
    expect(note.getAttribute('title')).toBe(note.textContent);
  });

  it('a value read in one part has no footer; one read in parts keeps it once whole', () => {
    const whole = { cursor: '0', next: null, unit: 'bytes' as const, kept: 0, cut: null };
    const one = render(
      <RedisValueFooter
        state={stringState({ page: whole })}
        canLoadMore={false}
        onLoadMore={vi.fn()}
      />
    );
    expect(screen.queryByTestId('redis-value-footer')).toBeNull();
    one.unmount();
    render(
      <RedisValueFooter
        state={stringState({ page: whole }, 3)}
        canLoadMore={false}
        onLoadMore={vi.fn()}
      />
    );
    expect(screen.getByRole('status').textContent).toBe('Loaded 3.0 MiB of 3.0 MiB');
  });
});

describe("a table's footer", () => {
  it('counts against the key\'s size with Load more, then "1–6 of 6 fields" once whole', () => {
    const onLoadMore = vi.fn();
    const first = render(
      <ProviderPagination
        grid={grid(4)}
        isSmall
        {...tableFooterOf({ state: hashState(4, '17'), canLoadMore: true, onLoadMore })}
      />
    );
    expect(screen.getByTestId('pagination-info').textContent).toBe('1–4of6fields');
    fireEvent.click(screen.getByTestId('redis-value-more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('Loaded 4 of 6 fields');
    first.unmount();
    render(
      <ProviderPagination
        grid={grid(6)}
        isSmall
        {...tableFooterOf({ state: hashState(6, null), canLoadMore: false, onLoadMore })}
      />
    );
    expect(screen.getByTestId('pagination-info').textContent).toBe('1–6of6fields');
    expect(screen.queryByTestId('redis-value-more')).toBeNull();
  });

  it('a key with no size says "loaded" while it has more, as the pager did', () => {
    const state = hashState(4, '17');
    const noSize = { ...state, fact: { ...state.fact, size: undefined } } as RedisInspectorState;
    render(
      <ProviderPagination
        grid={grid(4)}
        isSmall
        {...tableFooterOf({ state: noSize, canLoadMore: true, onLoadMore: vi.fn() })}
      />
    );
    expect(screen.getByTestId('pagination-info').textContent).toBe('1–4of4loaded');
  });
});
