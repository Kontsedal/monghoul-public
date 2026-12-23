import { signal } from '@kontsedal/olas-core';
import { RedisConsoleReadResult } from '@renderer/features/redis/console/redisConsoleReadResult';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A console reply in the result frame: the header's count, noun and badges, the view switch that
 * saves the choice, the Table, Tree and Raw views, the notices and the cut strip above them, and
 * the words of an empty wait. The header, the grid, the tree, the JSON view and the pager are
 * stand-ins that show what they were given.
 */

const seen = vi.hoisted(() => ({ look: null as unknown }));

vi.mock('@renderer/results/components/header/resultHeader', async () => {
  const { createElement } = await import('react');
  return {
    ResultHeader: (props: {
      documentCount: number;
      noun: { one: string; many: string };
      supportedViews: string[];
      currentView: string;
      onViewChange: (view: string) => void;
      badges: unknown;
      sqlExport?: unknown;
      exportApi?: unknown;
      tabTitle?: string;
      hideCount?: boolean;
    }) =>
      createElement(
        'div',
        {
          'data-testid': 'header',
          'data-export': JSON.stringify(props.sqlExport ?? null),
          'data-export-api': String(props.exportApi !== undefined),
          'data-title': props.tabTitle
        },
        props.hideCount
          ? null
          : createElement(
              'span',
              { 'data-testid': 'count' },
              `${props.documentCount} ${props.documentCount === 1 ? props.noun.one : props.noun.many}`
            ),
        createElement('span', { 'data-testid': 'current' }, props.currentView),
        ...props.supportedViews.map((view) =>
          createElement(
            'button',
            { key: view, type: 'button', onClick: () => props.onViewChange(view) },
            view
          )
        ),
        props.badges as never
      )
  };
});
vi.mock('@renderer/features/sqlQuery/grid/providerResultGrid', async () => {
  const { createElement } = await import('react');
  return {
    TabularGrid: (props: { operationId: string; look: unknown }) => {
      seen.look = props.look;
      return createElement('div', { 'data-testid': 'grid' }, props.operationId);
    }
  };
});
vi.mock('@renderer/features/sqlQuery/resultArea/providerResultParts', async () => {
  const { createElement } = await import('react');
  return { ProviderPagination: () => createElement('div', { 'data-testid': 'pager' }) };
});
vi.mock('@renderer/results/views/tableView/nestedDataViewer', async () => {
  const { createElement } = await import('react');
  return {
    NestedDataViewer: ({ value }: { value: unknown }) =>
      createElement('div', { 'data-testid': 'tree' }, JSON.stringify(value))
  };
});
vi.mock('@renderer/primitives/display/jsonViewer', async () => {
  const { createElement } = await import('react');
  return {
    JSONViewer: ({ value }: { value: string }) =>
      createElement('div', { 'data-testid': 'json' }, value)
  };
});
vi.mock('@renderer/features/sqlQuery/resultArea/providerChart', async () => {
  const { createElement } = await import('react');
  return {
    ProviderChartView: ({ chart }: { chart: unknown }) =>
      createElement('div', { 'data-testid': 'chart' }, String(chart))
  };
});

import { redisConsoleColumnLook } from '@renderer/features/redis/redisColumnLook';

const bulk = (text: string) =>
  ({ kind: 'bulk', bytes: { base64: btoa(text), size: text.length } }) as const;

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  command: 'LRANGE',
  commandClass: 'read',
  reply: { kind: 'array', items: [bulk('a'), bulk('b')] },
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

function consoleApi(patch: { view?: string; views?: string[]; previous?: boolean } = {}) {
  const view = signal(patch.view ?? 'table');
  return {
    tabId: 'tab-1',
    view,
    views: signal(patch.views ?? ['table', 'tree', 'raw']),
    setView: vi.fn((next: string) => view.set(next)),
    previous: signal(patch.previous ?? false),
    rawText: signal('{"kind":"array"}'),
    exportDropdown: { menu: true },
    tree: signal(['a', 'b']),
    chart: 'the-chart',
    table: {
      payload: signal({ kind: 'tabular', columns: [], rows: [], completeness: {} }),
      resultKey: signal('op-1'),
      menus: {},
      grid: { fullscreen: signal(null), setFullscreen: vi.fn() }
    }
  };
}

const show = (api: ReturnType<typeof consoleApi>, stored: RedisResult = result()) =>
  render(
    <RedisConsoleReadResult
      api={api as never}
      result={stored}
      title="db0 console"
      tabFullscreenTarget={null}
    />
  );

describe('a console reply in the result frame', () => {
  it('counts the items and names the command; the grid draws (nil) for a null item', () => {
    show(consoleApi());
    expect(screen.getByTestId('count').textContent).toBe('2 items');
    expect(screen.getByTestId('redis-result-command').textContent).toBe('LRANGE');
    expect(screen.getByTestId('grid').textContent).toBe('op-1');
    expect(screen.getByTestId('pager')).toBeTruthy();
    expect(seen.look).toBe(redisConsoleColumnLook);
    expect(screen.queryByTestId('redis-result-cut')).toBeNull();
    expect(screen.queryByTestId('previous-result')).toBeNull();
  });

  it('switches to the tree and the raw text, saving the choice, with no pager', () => {
    const api = consoleApi();
    show(api);
    fireEvent.click(screen.getByText('tree'));
    expect(api.setView).toHaveBeenLastCalledWith('tree');
    expect(screen.getByTestId('tree').textContent).toBe('["a","b"]');
    expect(screen.queryByTestId('pager')).toBeNull();
    fireEvent.click(screen.getByText('raw'));
    expect(api.setView).toHaveBeenLastCalledWith('raw');
    expect(screen.getByTestId('json').textContent).toBe('{"kind":"array"}');
    fireEvent.click(screen.getByText('table'));
    expect(api.setView).toHaveBeenLastCalledWith('table');
  });

  it("a map counts its entries; a cut reply has the badge and the strip with the server's total", () => {
    const { unmount } = show(
      consoleApi({ view: 'tree', views: ['tree', 'raw'] }),
      result({ command: 'HGETALL', reply: { kind: 'map', entries: [[bulk('k'), bulk('v')]] } })
    );
    expect(screen.getByTestId('count').textContent).toBe('1 entry');
    unmount();
    show(
      consoleApi(),
      result({
        completeness: { complete: false, reason: 'item-limit' },
        reply: { kind: 'array', items: [bulk('a')], cut: { kept: 10000, total: 120000 } }
      })
    );
    expect(screen.getByTestId('count').textContent).toBe('120000 items');
    expect(screen.getByTestId('redis-result-cut').textContent).toBe('item limit');
    expect(screen.getByTestId('redis-console-cut').textContent).toBe(
      'Showing the first 10,000 of 120,000 items.'
    );
  });

  it('says a write committed, or that a command of its block failed', () => {
    const { unmount } = show(
      consoleApi(),
      result({ command: 'HSET', commandClass: 'write', writeOutcome: 'committed' })
    );
    expect(screen.getByTestId('redis-result-write').textContent).toBe('Committed');
    expect(screen.getByTestId('count').textContent).toBe('2 items');
    unmount();
    // A write answered from its receipt keeps no reply: no "0 values" beside Committed.
    const receipt = show(
      consoleApi(),
      result({
        command: 'HSET',
        commandClass: 'write',
        writeOutcome: 'committed',
        reply: undefined
      })
    );
    expect(screen.getByTestId('redis-result-write').textContent).toBe('Committed');
    expect(screen.queryByTestId('count')).toBeNull();
    receipt.unmount();
    const block = show(
      consoleApi(),
      result({
        command: 'MULTI',
        commandClass: 'write',
        writeOutcome: 'committed',
        notices: [
          {
            code: 'block-failed',
            text: 'At least one command in the block failed; the others ran.'
          }
        ]
      })
    );
    expect(screen.getByTestId('redis-result-write').textContent).toBe('Partly failed');
    expect(screen.getByTestId('redis-notice-block-failed').textContent).toBe(
      'At least one command in the block failed; the others ran.'
    );
    // A failed command is a warning, in the warning's color.
    const strip = screen.getByTestId('redis-notice-block-failed').firstElementChild as HTMLElement;
    expect(strip.style.color).toBe('var(--color-warning)');
    block.unmount();
    // A read has no write badge.
    show(consoleApi(), result());
    expect(screen.queryByTestId('redis-result-write')).toBeNull();
  });

  it('names each cut in the badge', () => {
    for (const [reason, text] of [
      ['byte-limit', 'size limit'],
      ['value-limit', 'cut values'],
      ['depth-limit', 'depth limit']
    ] as const) {
      const { unmount } = show(consoleApi(), result({ completeness: { complete: false, reason } }));
      expect(screen.getByTestId('redis-result-cut').textContent).toBe(text);
      unmount();
    }
  });

  it('marks a previous result, and draws the notices above the reply', () => {
    show(
      consoleApi({ previous: true }),
      result({ notices: [{ code: 'count-cut', text: 'COUNT 100000 was cut to 5000' }] })
    );
    expect(screen.getByTestId('previous-result')).toBeTruthy();
    expect(screen.getByTestId('redis-notice-count-cut').textContent).toBe(
      'COUNT 100000 was cut to 5000'
    );
  });

  it('says why a cut wait is empty, in place of the null', () => {
    show(
      consoleApi({ view: 'raw', views: ['raw'] }),
      result({
        command: 'XREAD',
        reply: { kind: 'null' },
        notices: [{ code: 'block-cut', text: 'BLOCK 0 was cut to 1000 ms.' }]
      })
    );
    expect(screen.getByTestId('count').textContent).toBe('0 values');
    expect(screen.queryByTestId('redis-console-scalar')).toBeNull();
    expect(screen.getByTestId('redis-console-empty').textContent).toBe(
      'The server returned no entries before the time ran out.'
    );
    expect(screen.queryByTestId('json')).toBeNull();
  });

  it("hands the header the Export menu with the reply's source and the tab title", () => {
    const { unmount } = show(consoleApi());
    const header = screen.getByTestId('header');
    expect(header.getAttribute('data-export-api')).toBe('true');
    expect(header.getAttribute('data-title')).toBe('db0 console');
    expect(JSON.parse(header.getAttribute('data-export') ?? 'null')).toEqual({
      engine: 'redis',
      hasCut: false,
      formats: ['json'],
      unit: { one: 'item', many: 'items' }
    });
    unmount();
    // A cut reply says the file holds part of what the server sent.
    show(
      consoleApi(),
      result({
        completeness: { complete: false, reason: 'item-limit' },
        reply: { kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 9 } }
      })
    );
    expect(
      JSON.parse(screen.getByTestId('header').getAttribute('data-export') ?? 'null')
    ).toMatchObject({ partial: true });
  });

  it("shows a table's chart with no pager, and the switch saves the choice (SO.S07d3b)", () => {
    const api = consoleApi({ view: 'chart', views: ['table', 'tree', 'raw', 'chart'] });
    show(api);
    expect(screen.getByTestId('chart').textContent).toBe('the-chart');
    expect(screen.queryByTestId('pager')).toBeNull();
    expect(screen.getByTestId('current').textContent).toBe('chart');
    fireEvent.click(screen.getByText('table'));
    expect(api.setView).toHaveBeenLastCalledWith('table');
    fireEvent.click(screen.getByText('chart'));
    expect(api.setView).toHaveBeenLastCalledWith('chart');
  });

  it('shows a scalar as redis-cli prints it, counted as one value', () => {
    show(
      consoleApi({ view: 'raw', views: ['raw'] }),
      result({ command: 'LLEN', reply: { kind: 'integer', text: '9007199254740993' } })
    );
    expect(screen.getByTestId('count').textContent).toBe('1 value');
    const line = screen.getByTestId('redis-console-scalar');
    expect(line.textContent).toBe('(integer) 9007199254740993');
    expect(line.getAttribute('title')).toBe('(integer) 9007199254740993');
  });
});
