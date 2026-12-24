import {
  INSPECTOR_SPLIT,
  RedisBrowserView
} from '@renderer/features/redis/browser/redisBrowser.view';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The key browser's view: a gone profile says so, under 240 px the tab shows what it is, under 720
 * px the tab shows one pane, and wider the list and the inspector sit side by side. Ctrl+G opens Go
 * to key. New Key's form takes the inspector's pane. The parts are stand-ins; each has its own
 * test.
 */

const state = vi.hoisted(() => ({
  width: 900,
  missing: false,
  inspector: undefined as { base64: string } | undefined,
  readCount: 0,
  write: 'allowed'
}));

vi.mock('@renderer/hooks/useContainerWidth', () => ({
  useContainerWidth: (breakpoint: number) => ({
    width: state.width,
    isSmall: state.width > 0 && state.width < breakpoint,
    containerRef: () => {}
  })
}));

vi.mock('@renderer/features/redis/browser/redisBrowser.bridge', () => ({
  useRedisBrowserBridge: () => ({
    database: 3,
    loadedCount: 1234,
    line: { kind: 'note', text: '1,234 keys loaded.', link: 'more' },
    missing: state.missing,
    inspector: state.inspector,
    readCount: state.readCount,
    write: state.write
  })
}));

// Each factory imports React itself: a mock factory runs before this file's imports.
const stubs = vi.hoisted(() => async (names: Record<string, string>) => {
  const { createElement } = await import('react');
  return Object.fromEntries(
    Object.entries(names).map(([name, testId]) => [
      name,
      () => createElement('div', { 'data-testid': testId })
    ])
  );
});
vi.mock('@renderer/features/redis/browser/redisFilterBar', async () => {
  const { createElement } = await import('react');
  return {
    RedisFilterBar: ({ onNewKey }: { onNewKey(): void }) =>
      createElement(
        'div',
        { 'data-testid': 'filter-bar' },
        createElement('button', { 'data-testid': 'new-key', onClick: onNewKey })
      ),
    RedisListHead: () => createElement('div', { 'data-testid': 'list-head' }),
    RedisFindBar: ({ onClose }: { onClose?(): void }) =>
      createElement(
        'div',
        { 'data-testid': 'find-bar' },
        createElement('button', { 'data-testid': 'find-close', onClick: onClose })
      )
  };
});
vi.mock('@renderer/features/redis/browser/redisKeyList.view', async () => {
  const { createElement } = await import('react');
  return {
    RedisKeyList: ({ onOpenKey }: { onOpenKey?(): void }) =>
      createElement(
        'div',
        { 'data-testid': 'list' },
        createElement('button', { 'data-testid': 'open-key', onClick: onOpenKey })
      )
  };
});
vi.mock('@renderer/features/redis/keyActions/redisNewKeyForm', () =>
  stubs({ RedisNewKeyForm: 'new-key-form' })
);
vi.mock('@renderer/features/redis/keyActions/redisBulkBar', () =>
  stubs({ RedisBulkBar: 'bulk-bar' })
);
vi.mock('@renderer/features/redis/inspector/redisKeyInspector', async () => {
  const { createElement } = await import('react');
  return {
    RedisKeyInspector: ({ isActive }: { isActive?: boolean }) =>
      createElement('div', { 'data-testid': 'inspector', 'data-active': String(isActive) })
  };
});

const api = {} as never;

beforeEach(() => {
  state.width = 900;
  state.missing = false;
  state.inspector = undefined;
  state.readCount = 0;
  state.write = 'allowed';
});

describe('the key browser view', () => {
  it('shows the summary under 240 px, with the line as its title', () => {
    state.width = 200;
    render(<RedisBrowserView api={api} />);
    const summary = screen.getByText('db3, 1,234 keys loaded');
    expect(summary.getAttribute('title')).toBe('1,234 keys loaded.');
    expect(screen.queryByTestId('list')).toBeNull();
  });

  it('shows two panes from 720 px, with the list head in the list pane', () => {
    render(<RedisBrowserView api={api} />);
    expect(document.querySelectorAll('[data-panel]').length).toBe(2);
    expect(screen.getByTestId('list-head')).toBeTruthy();
    expect(screen.getByTestId('list')).toBeTruthy();
    expect(screen.getByTestId('inspector')).toBeTruthy();
    expect(screen.queryByTestId('redis-one-pane')).toBeNull();
  });

  it('shows one pane under 720 px: the list first, the details once a key is open, and Keys goes back', () => {
    state.width = 700;
    const { unmount } = render(<RedisBrowserView api={api} />);
    expect(screen.getByTestId('list')).toBeTruthy();
    expect(screen.queryByTestId('inspector')).toBeNull();
    expect(document.querySelector('[data-panel]')).toBeNull();
    unmount();
    // A key is open in the bridge: the details take the pane, with Keys above them.
    state.inspector = { base64: 'a' };
    state.readCount = 1;
    render(<RedisBrowserView api={api} />);
    expect(screen.getByTestId('inspector')).toBeTruthy();
    expect(screen.queryByTestId('list')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-back-to-keys'));
    expect(screen.getByTestId('list')).toBeTruthy();
    expect(screen.queryByTestId('inspector')).toBeNull();
    // The list's open-key call turns the pane to the details again.
    fireEvent.click(screen.getByTestId('open-key'));
    expect(screen.getByTestId('inspector')).toBeTruthy();
    expect(screen.queryByTestId('list')).toBeNull();
  });

  it('keeps the list when the list opens a key and the bridge has no inspector', () => {
    state.width = 700;
    render(<RedisBrowserView api={api} />);
    fireEvent.click(screen.getByTestId('open-key'));
    expect(screen.getByTestId('list')).toBeTruthy();
    expect(screen.queryByTestId('inspector')).toBeNull();
  });

  it('opens Go to key with Ctrl+G or Cmd+G, and its close hides it', () => {
    render(<RedisBrowserView api={api} />);
    expect(screen.queryByTestId('find-bar')).toBeNull();
    fireEvent.keyDown(document, { key: 'g', ctrlKey: true });
    expect(screen.getByTestId('find-bar')).toBeTruthy();
    fireEvent.click(screen.getByTestId('find-close'));
    expect(screen.queryByTestId('find-bar')).toBeNull();
    fireEvent.keyDown(document, { key: 'g', metaKey: true });
    expect(screen.getByTestId('find-bar')).toBeTruthy();
  });

  it('opens no Go to key row with Ctrl+G while its tab is not active', () => {
    render(<RedisBrowserView api={api} isActive={false} />);
    fireEvent.keyDown(document, { key: 'g', ctrlKey: true });
    expect(screen.queryByTestId('find-bar')).toBeNull();
  });

  it("puts New Key's form in the inspector's pane, and the list stays", () => {
    render(<RedisBrowserView api={api} />);
    expect(screen.getByTestId('inspector')).toBeTruthy();
    fireEvent.click(screen.getByTestId('new-key'));
    expect(screen.getByTestId('new-key-form')).toBeTruthy();
    expect(screen.queryByTestId('inspector')).toBeNull();
    expect(screen.getByTestId('list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('new-key'));
    expect(screen.getByTestId('inspector')).toBeTruthy();
  });

  it("shows New Key's form in the one pane under 720 px, and Keys closes it", () => {
    state.width = 700;
    render(<RedisBrowserView api={api} />);
    fireEvent.click(screen.getByTestId('new-key'));
    expect(screen.getByTestId('new-key-form')).toBeTruthy();
    expect(screen.queryByTestId('list')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-back-to-keys'));
    expect(screen.getByTestId('list')).toBeTruthy();
    expect(screen.queryByTestId('new-key-form')).toBeNull();
  });

  it('gives the inspector the larger part, up to three quarters, with no saved split', () => {
    expect(INSPECTOR_SPLIT).toEqual({
      listMin: '25%',
      inspectorDefault: '55%',
      inspectorMin: '20%',
      inspectorMax: '75%'
    });
    // The list's floor and the inspector's ceiling meet, so the handle cannot pass either.
    expect(Number.parseFloat(INSPECTOR_SPLIT.listMin)).toBe(
      100 - Number.parseFloat(INSPECTOR_SPLIT.inspectorMax)
    );
    render(<RedisBrowserView api={api} />);
    expect(document.querySelectorAll('[data-panel]').length).toBe(2);
  });

  it('passes whether its tab shows to the inspector, shown when nobody says', () => {
    const { unmount } = render(<RedisBrowserView api={api} />);
    expect(screen.getByTestId('inspector').dataset['active']).toBe('true');
    unmount();
    render(<RedisBrowserView api={api} isActive={false} />);
    expect(screen.getByTestId('inspector').dataset['active']).toBe('false');
  });

  it('says a gone profile is gone and draws no list', () => {
    state.missing = true;
    render(<RedisBrowserView api={api} />);
    expect(screen.getByText('The connection was deleted')).toBeTruthy();
    expect(screen.getByText('Close this tab.')).toBeTruthy();
    expect(screen.queryByTestId('list')).toBeNull();
  });
});
